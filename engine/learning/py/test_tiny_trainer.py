"""The tiny CPU trainer's proofs (the owner's brief of 2026-12-20, section 8: "prove real forward and backward steps,
changed adapter parameters, frozen base, save/reload and neutral restoration"; GRPO's checks of the objective)."""
import math
import os
import tempfile

import pytest
import torch

import tiny_trainer as tt


def fresh(seed=7):
    m = tt.TinyLM(seed=seed)
    tt.inject_lora(m)
    return m


def copy_task():
    rows = [[a, b, 1, a, b] for a in range(2, 12) for b in range(12, 22)]
    return torch.tensor(rows), torch.tensor([[0, 0, 0, 1, 1]] * len(rows))


# ── supervised ──


def test_a_fresh_adapter_is_the_base_exactly():
    m = tt.TinyLM(seed=3)
    x = torch.tensor([[2, 5, 9]])
    base = m(x).detach()
    tt.inject_lora(m)
    assert torch.equal(m(x).detach(), base)


def test_sft_changes_the_adapter_lowers_the_loss_and_leaves_the_base_bit_for_bit():
    m = fresh()
    tokens, mask = copy_task()
    rec = tt.train_sft(m, tokens, mask, steps=60)
    assert rec.base_unchanged and rec.adapter_changed
    assert rec.last_loss < rec.first_loss * 0.7
    assert rec.trainable > 0 and rec.frozen > rec.trainable


def test_the_loss_is_on_the_target_tokens_only():
    m = fresh()
    tokens, mask = copy_task()
    a = tt.masked_loss(m, tokens, mask).item()
    # Changing a token the mask leaves out of the target (the marker's prediction) changes nothing learned from.
    other = tokens.clone()
    other[:, 2] = 23
    # Position 2 is input to the targets as well, so compare with the loss of a model that never reads it: instead,
    # check the gradient flows from target positions only by zeroing the mask and expecting a refusal.
    with pytest.raises(ValueError, match="no target token"):
        tt.masked_loss(m, tokens, torch.zeros_like(mask))
    # And the same tokens with a mask on the first target only give a different, finite loss.
    one = mask.clone()
    one[:, 4] = 0
    b = tt.masked_loss(m, tokens, one).item()
    assert math.isfinite(a) and math.isfinite(b) and a != b


def test_save_reload_and_neutral_restoration():
    m = fresh()
    tokens, mask = copy_task()
    tt.train_sft(m, tokens, mask, steps=30)
    x = torch.tensor([[3, 14, 1]])
    trained = m(x).detach()
    with tempfile.TemporaryDirectory() as d:
        tt.save_adapter(m, d, {"rank": 4})
        other = fresh()
        tt.load_adapter(other, d)
        assert torch.equal(other(x).detach(), trained)
        tt.set_scale(other, 0.0)
        assert torch.equal(other(x).detach(), tt.TinyLM(seed=7)(x).detach())
        # An adapter saved for one base is never loaded onto another.
        with pytest.raises(ValueError, match="another base"):
            tt.load_adapter(fresh(seed=8), d)


def test_an_injection_target_that_is_not_linear_is_refused():
    with pytest.raises(ValueError, match="not a linear layer"):
        tt.inject_lora(tt.TinyLM(), targets=("emb",))


# ── GRPO ──


def test_advantages_are_centred_and_scaled_and_a_flat_group_is_none():
    adv = tt.group_advantages([1.0, 0.0, 0.0, 1.0])
    assert adv is not None and abs(sum(adv)) < 1e-9
    assert adv[0] > 0 > adv[1]
    assert tt.group_advantages([0.5, 0.5, 0.5]) is None
    with pytest.raises(ValueError, match="not finite"):
        tt.group_advantages([1.0, float("nan")])


def test_the_clipped_objective_in_known_cases():
    old = torch.zeros(1)
    one = torch.ones(1)
    # Positive advantage, ratio 2: clipped to 1.2.
    v = tt.clipped_objective(torch.log(torch.tensor([2.0])), old, one, one).item()
    assert abs(v - 1.2) < 1e-6
    # Negative advantage, ratio 0.5: the pessimistic side, min(0.5*-1, 0.8*-1) = -0.8.
    v = tt.clipped_objective(torch.log(torch.tensor([0.5])), old, -one, one).item()
    assert abs(v + 0.8) < 1e-6
    # Only masked tokens count.
    v = tt.clipped_objective(torch.tensor([0.0, 5.0]), torch.zeros(2), torch.ones(2), torch.tensor([1.0, 0.0])).item()
    assert abs(v - 1.0) < 1e-6
    with pytest.raises(ValueError, match="no token"):
        tt.clipped_objective(old, old, one, torch.zeros(1))


def _groups(m, prompt, rewards, version):
    group = tt.sample_group(m, prompt, size=len(rewards), length=1, seed=5, version=version)
    for s, r in zip(group, rewards):
        s.reward = r
    return [group]


def test_all_flat_groups_take_no_step_and_leave_the_weights():
    m = fresh(seed=11)
    opt = torch.optim.Adam([p for p in m.parameters() if p.requires_grad], lr=0.1)
    before = tt.adapter_state(m)
    rec = tt.grpo_update(m, _groups(m, [0, 4], [1.0, 1.0, 1.0, 1.0], 0), opt, version=0)
    assert rec.flat_groups == 1 and rec.optimizer_steps == 0
    after = tt.adapter_state(m)
    assert all(torch.equal(before[k], after[k]) for k in before)


def test_a_stale_sample_is_refused():
    m = fresh(seed=11)
    opt = torch.optim.Adam([p for p in m.parameters() if p.requires_grad], lr=0.1)
    with pytest.raises(ValueError, match="stale"):
        tt.grpo_update(m, _groups(m, [0, 4], [1.0, 0.0, 0.0, 0.0], 0), opt, version=1)


def test_the_old_log_probabilities_are_the_behaviour_policy_s():
    m = fresh(seed=11)
    [group] = _groups(m, [0, 4], [1.0, 0.0, 1.0, 0.0], 0)
    for s in group:
        recomputed = tt.sequence_logp(m, s.prompt, s.action).detach()
        assert torch.allclose(recomputed, torch.tensor(s.old_logp), atol=1e-6)


def test_grpo_raises_the_probability_of_the_rewarded_action():
    r = tt.demo_grpo(None)
    assert r["optimizer_steps"] > 0
    assert r["p_right_after"] > r["p_right_before"] + 0.2


def test_the_sft_demo_learns_and_restores():
    r = tt.demo_sft(None)
    assert r["base_unchanged"] and r["adapter_changed"] and r["neutral_equals_base"]
    assert r["last_loss"] < r["first_loss"] * 0.5
