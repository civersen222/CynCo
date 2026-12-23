"""The data side of SFT training, apart from any model (the owner's brief of 2026-12-20, section 3B).

Three things `train_sft.py` used to get wrong or leave out:

  - every row is checked, the last one included, and a problem is said by its line number and kind, never by its text
    (the script used to look at five rows and print the start of the first);
  - the loss is on the assistant's tokens only: the labels are built from the model's own tokenizer and chat template,
    -100 everywhere but the tokens of the assistant turns (their text and the end-of-turn token the template writes),
    so the model is never taught to write the user's words, a tool's output or the system prompt;
  - a row longer than the sequence length is left out and counted, never cut: a cut row is a target the model sees
    only the start of.

Where a chat template does not render a conversation's start as a prefix of the whole conversation, the mask cannot be
placed and the row is refused by name rather than masked by guess.

Pure of any model: a tokenizer with a chat template in, lists of token ids out. Tested with a tokenizer built in the
test (`test_sft_data.py`; `python -m pytest engine/training/scripts -q`).
"""
from __future__ import annotations

import json

ROLES = ("system", "user", "assistant", "tool")
IGNORE = -100


def row_problem(row) -> str | None:
    """Why a row cannot be trained on, or None. Says the kind of problem, never the row's text."""
    if not isinstance(row, dict) or not isinstance(row.get("messages"), list):
        return "has no messages list"
    msgs = row["messages"]
    if len(msgs) < 2:
        return "has fewer than two messages"
    for m in msgs:
        if not isinstance(m, dict) or m.get("role") not in ROLES or not isinstance(m.get("content"), str):
            return "has a message that is not a role and a text"
    if not any(m["role"] == "assistant" and m["content"].strip() for m in msgs):
        return "has no assistant text to learn"
    return None


def load_rows(path: str):
    """Every row of a JSONL dataset, checked: (rows that can be trained on, [(line number, why)] for the others)."""
    rows, problems = [], []
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                problems.append((n, "is not JSON"))
                continue
            why = row_problem(row)
            if why:
                problems.append((n, why))
            else:
                rows.append(row)
    return rows, problems


def _ids(tokenizer, messages, generation_prompt: bool) -> list[int]:
    out = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=generation_prompt)
    if hasattr(out, "keys"):
        out = out["input_ids"]
    if len(out) and isinstance(out[0], (list, tuple)):
        out = out[0]
    return [int(x) for x in out]


def features(tokenizer, messages, max_len: int, targets: str = "all"):
    """One row as input ids and labels, or the reason it is left out (a string).

    `targets`: "all" learns every assistant turn, "last" only the final one (the decision the row was kept for).
    """
    if targets not in ("all", "last"):
        raise ValueError("targets is 'all' or 'last'")
    full = _ids(tokenizer, messages, False)
    if len(full) > max_len:
        return f"is {len(full)} tokens, more than the {max_len} of a sequence: its target would be cut"
    turns = [i for i, m in enumerate(messages) if m["role"] == "assistant" and m["content"].strip()]
    if not turns:
        return "has no assistant text to learn"
    if targets == "last":
        turns = turns[-1:]
    labels = [IGNORE] * len(full)
    for i in turns:
        before = _ids(tokenizer, messages[:i], True)
        through = _ids(tokenizer, messages[: i + 1], False)
        if through[: len(before)] != before or full[: len(through)] != through:
            return "cannot be masked: the chat template does not render the start of a conversation as a prefix of the whole"
        labels[len(before): len(through)] = full[len(before): len(through)]
    if all(x == IGNORE for x in labels):
        return "has no assistant token to learn"
    return {"input_ids": full, "attention_mask": [1] * len(full), "labels": labels}


def build(tokenizer, rows, max_len: int, targets: str = "all"):
    """Features for every row that can be used, and how many were left out for each reason."""
    kept, left_out = [], {}
    for row in rows:
        f = features(tokenizer, row["messages"], max_len, targets)
        if isinstance(f, str):
            key = f.split(":")[0] if f.startswith("cannot") else ("is longer than a sequence" if f.startswith("is ") else f)
            left_out[key] = left_out.get(key, 0) + 1
        else:
            kept.append(f)
    return kept, left_out


def mask_stats(feats) -> dict:
    """How much of the corpus is learned from: the counts the training record keeps."""
    total = sum(len(f["input_ids"]) for f in feats)
    target = sum(1 for f in feats for x in f["labels"] if x != IGNORE)
    return {"rows": len(feats), "tokens": total, "target_tokens": target, "target_share": (target / total) if total else 0.0}


def collate(batch, pad_id: int):
    """Pads a batch to its longest row: ids with the pad token, the mask with 0, the labels with -100."""
    import torch

    width = max(len(f["input_ids"]) for f in batch)
    def pad(key, fill):
        return torch.tensor([list(f[key]) + [fill] * (width - len(f[key])) for f in batch], dtype=torch.long)
    return {"input_ids": pad("input_ids", pad_id), "attention_mask": pad("attention_mask", 0), "labels": pad("labels", IGNORE)}
