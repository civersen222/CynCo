"""Tiny, real CPU training for the learning loop (the owner's brief of 2026-12-20, sections 8 and 2): a LoRA on a small
model initialised from a fixed seed, trained by a real loss and optimizer, with no weights downloaded and no package
beyond PyTorch. It proves on this PC what a larger run would rest on:

  - supervised fine-tuning: loss only on the target tokens (the mask), the base frozen and bit-for-bit unchanged, the
    adapter's parameters changed, the loss down; save, reload, and neutral restoration (the adapter at scale 0 gives
    the base's logits exactly);
  - GRPO (the TRACE paper's optimiser): groups of attempts at one identical start sampled from a frozen behaviour
    policy with their old log-probabilities recorded, advantages centred and divided by the group's spread plus
    epsilon, flat groups skipped and counted (all flat: zero optimiser steps), the clipped ratio objective over the
    sampled action tokens only, the gradient norm bounded, and refusals for a non-finite reward, a stale sample, an
    empty action mask.

It is not a recipe for the served model: that is a supervised run on the exact parent, owed on hardware. Run:

    python engine/learning/py/tiny_trainer.py --demo sft  [--out <folder>]
    python engine/learning/py/tiny_trainer.py --demo grpo [--out <folder>]
    python -m pytest engine/learning/py -q
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
from dataclasses import dataclass, field

import torch
from torch import nn

# ── The model ─────────────────────────────────────────────────────────────────


class TinyLM(nn.Module):
    """A next-token model small enough for a test: embedding, two tanh blocks, an output layer."""

    def __init__(self, vocab: int = 24, dim: int = 32, seed: int = 0):
        super().__init__()
        g = torch.Generator().manual_seed(seed)
        self.vocab = vocab
        self.emb = nn.Embedding(vocab, dim)
        self.block1 = nn.Linear(dim, dim)
        self.block2 = nn.Linear(dim, dim)
        self.out = nn.Linear(dim, vocab)
        with torch.no_grad():
            for p in self.parameters():
                p.copy_(torch.randn(p.shape, generator=g) * 0.3)

    def forward(self, tokens: torch.Tensor) -> torch.Tensor:
        """tokens [batch, length] -> logits [batch, length, vocab]: each position predicts the next token."""
        h = self.emb(tokens)
        # A causal running mean, so a position sees only what came before it.
        steps = torch.arange(1, tokens.shape[1] + 1, dtype=h.dtype).view(1, -1, 1)
        h = h.cumsum(dim=1) / steps
        h = torch.tanh(self.block1(h))
        h = torch.tanh(self.block2(h)) + h
        return self.out(h)


class LoRALinear(nn.Module):
    """A frozen linear layer plus a low-rank update B·A, scaled by alpha/rank and by `scale` (0: the base exactly)."""

    def __init__(self, base: nn.Linear, rank: int, alpha: float, seed: int):
        super().__init__()
        self.base = base
        for p in self.base.parameters():
            p.requires_grad_(False)
        g = torch.Generator().manual_seed(seed)
        self.A = nn.Parameter(torch.randn(rank, base.in_features, generator=g) * (1.0 / math.sqrt(base.in_features)))
        self.B = nn.Parameter(torch.zeros(base.out_features, rank))
        self.rank, self.alpha, self.scale = rank, alpha, 1.0

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        y = self.base(x)
        if self.scale == 0.0:
            return y
        return y + (x @ self.A.T @ self.B.T) * (self.alpha / self.rank) * self.scale


TARGETS = ("block1", "block2", "out")


def inject_lora(model: TinyLM, targets=TARGETS, rank: int = 4, alpha: float = 8.0, seed: int = 1) -> list[str]:
    """Wraps the named linear layers; every other parameter is frozen. Refuses a target that is not a linear layer."""
    for p in model.parameters():
        p.requires_grad_(False)
    done = []
    for i, name in enumerate(targets):
        layer = getattr(model, name, None)
        if not isinstance(layer, nn.Linear):
            raise ValueError(f"target {name} is not a linear layer of this model")
        setattr(model, name, LoRALinear(layer, rank, alpha, seed + i))
        done.append(name)
    return done


def lora_layers(model: nn.Module) -> dict[str, LoRALinear]:
    return {n: m for n, m in model.named_modules() if isinstance(m, LoRALinear)}


def set_scale(model: nn.Module, scale: float) -> None:
    for m in lora_layers(model).values():
        m.scale = scale


def adapter_state(model: nn.Module) -> dict[str, torch.Tensor]:
    return {f"{n}.{k}": getattr(m, k).detach().clone() for n, m in lora_layers(model).items() for k in ("A", "B")}


def base_state(model: nn.Module) -> dict[str, torch.Tensor]:
    return {k: v.detach().clone() for k, v in model.state_dict().items() if not (k.endswith(".A") or k.endswith(".B"))}


def base_fingerprint(model: nn.Module) -> str:
    h = hashlib.sha256()
    for k, v in sorted(base_state(model).items()):
        h.update(k.encode())
        h.update(v.numpy().tobytes())
    return h.hexdigest()[:16]


def save_adapter(model: nn.Module, folder: str, manifest: dict) -> None:
    os.makedirs(folder, exist_ok=True)
    torch.save(adapter_state(model), os.path.join(folder, "adapter.pt"))
    with open(os.path.join(folder, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({**manifest, "base": base_fingerprint(model)}, f, indent=2)


def load_adapter(model: nn.Module, folder: str) -> dict:
    """Loads an adapter saved for this exact base; refuses one saved for another."""
    with open(os.path.join(folder, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    if manifest["base"] != base_fingerprint(model):
        raise ValueError("the adapter was trained on another base; it is not loaded")
    state = torch.load(os.path.join(folder, "adapter.pt"))
    layers = lora_layers(model)
    for key, value in state.items():
        name, part = key.rsplit(".", 1)
        with torch.no_grad():
            getattr(layers[name], part).copy_(value)
    return manifest


# ── Supervised fine-tuning ────────────────────────────────────────────────────


def masked_loss(model: nn.Module, tokens: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    """Cross-entropy of each next token where `mask` is 1 (the target's tokens); nothing else is learned from."""
    if mask[:, 1:].sum().item() == 0:
        raise ValueError("the mask selects no target token: nothing to learn")
    logits = model(tokens[:, :-1])
    flat = nn.functional.cross_entropy(logits.reshape(-1, logits.shape[-1]), tokens[:, 1:].reshape(-1), reduction="none")
    m = mask[:, 1:].reshape(-1).to(flat.dtype)
    return (flat * m).sum() / m.sum()


@dataclass
class SftRecord:
    steps: int
    first_loss: float
    last_loss: float
    trainable: int
    frozen: int
    base_unchanged: bool
    adapter_changed: bool


def train_sft(model: nn.Module, tokens: torch.Tensor, mask: torch.Tensor, steps: int = 60, lr: float = 0.05) -> SftRecord:
    trainable = [p for p in model.parameters() if p.requires_grad]
    if not trainable:
        raise ValueError("no trainable parameter: inject an adapter first")
    before_base, before_adapter = base_state(model), adapter_state(model)
    opt = torch.optim.Adam(trainable, lr=lr)
    losses = []
    for _ in range(steps):
        loss = masked_loss(model, tokens, mask)
        if not torch.isfinite(loss):
            raise ValueError("the loss is not finite; the run stops")
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(trainable, 1.0)
        opt.step()
        losses.append(loss.item())
    after_base, after_adapter = base_state(model), adapter_state(model)
    return SftRecord(
        steps=steps, first_loss=losses[0], last_loss=losses[-1],
        trainable=sum(p.numel() for p in trainable),
        frozen=sum(p.numel() for p in model.parameters() if not p.requires_grad),
        base_unchanged=all(torch.equal(before_base[k], after_base[k]) for k in before_base),
        adapter_changed=any(not torch.equal(before_adapter[k], after_adapter[k]) for k in before_adapter),
    )


# ── GRPO ──────────────────────────────────────────────────────────────────────

EPS = 1e-6


def group_advantages(rewards: list[float]) -> list[float] | None:
    """Centred rewards over the group's spread plus epsilon; None for a flat group (nothing to learn from it)."""
    for r in rewards:
        if not math.isfinite(r):
            raise ValueError("a reward is not finite; the run stops")
    mean = sum(rewards) / len(rewards)
    std = math.sqrt(sum((r - mean) ** 2 for r in rewards) / len(rewards))
    if std == 0.0:
        return None
    return [(r - mean) / (std + EPS) for r in rewards]


def clipped_objective(new_logp: torch.Tensor, old_logp: torch.Tensor, adv: torch.Tensor, mask: torch.Tensor, clip: float = 0.2) -> torch.Tensor:
    """The clipped ratio objective (to be maximised) averaged over the action tokens the mask selects, and only those."""
    if mask.sum().item() == 0:
        raise ValueError("the action mask selects no token")
    ratio = torch.exp(new_logp - old_logp)
    unclipped = ratio * adv
    clipped = torch.clamp(ratio, 1.0 - clip, 1.0 + clip) * adv
    per_token = torch.minimum(unclipped, clipped) * mask
    return per_token.sum() / mask.sum()


@dataclass
class Sample:
    prompt: list[int]
    action: list[int]
    old_logp: list[float]
    policy_version: int
    reward: float = 0.0


@dataclass
class GrpoRecord:
    groups: int = 0
    flat_groups: int = 0
    optimizer_steps: int = 0
    rewards: list[float] = field(default_factory=list)


def sequence_logp(model: nn.Module, prompt: list[int], action: list[int]) -> torch.Tensor:
    """Log-probabilities of each action token given the prompt and the actions before it (assistant tokens only)."""
    tokens = torch.tensor([prompt + action])
    logits = model(tokens[:, :-1])
    logp = torch.log_softmax(logits, dim=-1)
    targets = tokens[:, 1:]
    picked = logp.gather(-1, targets.unsqueeze(-1)).squeeze(-1)[0]
    return picked[len(prompt) - 1:]


def sample_group(model: nn.Module, prompt: list[int], size: int, length: int, seed: int, version: int) -> list[Sample]:
    """`size` attempts at one identical start, from the policy as it is now (no gradient), with their log-probabilities."""
    g = torch.Generator().manual_seed(seed)
    out = []
    with torch.no_grad():
        for _ in range(size):
            action: list[int] = []
            logps: list[float] = []
            for _ in range(length):
                logits = model(torch.tensor([prompt + action]))[0, -1]
                probs = torch.softmax(logits, dim=-1)
                tok = int(torch.multinomial(probs, 1, generator=g).item())
                logps.append(math.log(probs[tok].item()))
                action.append(tok)
            out.append(Sample(prompt, action, logps, version))
    return out


def grpo_update(model: nn.Module, groups: list[list[Sample]], opt: torch.optim.Optimizer, version: int, clip: float = 0.2, max_grad: float = 1.0, record: GrpoRecord | None = None) -> GrpoRecord:
    """One update over sampled groups. Flat groups are skipped and counted; when every group is flat no step is taken."""
    rec = record or GrpoRecord()
    terms = []
    for group in groups:
        rec.groups += 1
        if any(s.policy_version != version for s in group):
            raise ValueError("a sample was drawn from another policy version (stale); the update stops")
        adv = group_advantages([s.reward for s in group])
        rec.rewards.extend(s.reward for s in group)
        if adv is None:
            rec.flat_groups += 1
            continue
        for s, a in zip(group, adv):
            new_logp = sequence_logp(model, s.prompt, s.action)
            old = torch.tensor(s.old_logp)
            terms.append(clipped_objective(new_logp, old, torch.full_like(old, a), torch.ones_like(old), clip))
    if not terms:
        return rec
    loss = -torch.stack(terms).mean()
    if not torch.isfinite(loss):
        raise ValueError("the objective is not finite; the update stops")
    opt.zero_grad()
    loss.backward()
    torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], max_grad)
    opt.step()
    rec.optimizer_steps += 1
    return rec


# ── Demonstrations ────────────────────────────────────────────────────────────


def demo_sft(out: str | None) -> dict:
    """A tiny copy task: after the marker token 1, repeat the two tokens before it. Loss on the copied tokens only."""
    torch.manual_seed(0)
    model = TinyLM(seed=7)
    base_logits = model(torch.tensor([[3, 4, 1]])).detach()
    inject_lora(model)
    rows = [[a, b, 1, a, b] for a in range(2, 12) for b in range(12, 22)]
    tokens = torch.tensor(rows)
    mask = torch.tensor([[0, 0, 0, 1, 1]] * len(rows))
    rec = train_sft(model, tokens, mask, steps=80, lr=0.05)
    set_scale(model, 0.0)
    neutral = torch.equal(model(torch.tensor([[3, 4, 1]])).detach(), base_logits)
    set_scale(model, 1.0)
    result = {"demo": "sft", **rec.__dict__, "neutral_equals_base": neutral}
    if out:
        save_adapter(model, out, {"demo": "sft", "rank": 4, "alpha": 8.0, "targets": list(TARGETS), "steps": rec.steps})
        result["saved"] = out
    return result


def demo_grpo(out: str | None) -> dict:
    """A tiny bandit: for each prompt token p, the reward is 1 when the one sampled action is (p + 3) mod vocab."""
    model = TinyLM(seed=11)
    inject_lora(model, rank=4, alpha=8.0)
    opt = torch.optim.Adam([p for p in model.parameters() if p.requires_grad], lr=0.05)
    prompts = [[0, p] for p in range(2, 10)]
    target = lambda p: (p + 3) % model.vocab
    def prob_right() -> float:
        with torch.no_grad():
            return sum(torch.softmax(model(torch.tensor([pr]))[0, -1], -1)[target(pr[-1])].item() for pr in prompts) / len(prompts)
    before = prob_right()
    rec = GrpoRecord()
    for step in range(40):
        groups = []
        for i, pr in enumerate(prompts):
            group = sample_group(model, pr, size=4, length=1, seed=1000 * step + i, version=step)
            for s in group:
                s.reward = 1.0 if s.action[0] == target(pr[-1]) else 0.0
            groups.append(group)
        grpo_update(model, groups, opt, version=step, record=rec)
    after = prob_right()
    result = {"demo": "grpo", "groups": rec.groups, "flat_groups": rec.flat_groups, "optimizer_steps": rec.optimizer_steps, "p_right_before": before, "p_right_after": after}
    if out:
        save_adapter(model, out, {"demo": "grpo", "rank": 4, "alpha": 8.0, "targets": list(TARGETS)})
        result["saved"] = out
    return result


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--demo", choices=["sft", "grpo"], required=True)
    ap.add_argument("--out", default=None, help="a folder for the adapter and its manifest (nothing is written without it)")
    a = ap.parse_args(argv)
    print(json.dumps(demo_sft(a.out) if a.demo == "sft" else demo_grpo(a.out), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
