"""The data side of SFT training, apart from any model (the owner's brief of 2026-12-20, section 3B).

Three things `train_sft.py` used to get wrong or leave out:

  - every row is checked, the last one included, and a problem is said by its line number and kind, never by its text
    (the script used to look at five rows and print the start of the first);
  - the loss is on the assistant's tokens only: the labels are built from the model's own tokenizer and chat template,
    -100 everywhere but the tokens of the assistant turns (their text and the end-of-turn token the template writes),
    so the model is never taught to write the user's words, a tool's output or the system prompt;
  - a row longer than the sequence length is left out and counted, never cut: a cut row is a target the model sees
    only the start of.

The mask is placed by where each assistant turn's text stands in the rendered conversation, known from the template
itself and not searched for (`_spans`), so a template that renders the last turn differently from an earlier one is
masked rightly and an answer cannot be taken for the template's own words. Where that cannot be known (a template that
changes a message's text or depends on what it says, tokens that are not the tokens of the text, a tokenizer with no
character offsets, a template that raises) the row is left out with the reason, never masked by guess and never a
crash. One thing is by rule and not a refusal: a token that crosses a turn's boundary is not learned.

Pure of any model: a tokenizer with a chat template in, lists of token ids out. Tested with a tokenizer built in the
test (`test_sft_data.py`; `python -m pytest engine/training/scripts -q`).
"""
from __future__ import annotations

import json

ROLES = ("system", "user", "assistant", "tool")
IGNORE = -100
NOT_AS_WRITTEN = "cannot be masked: the chat template does not render every message's text once, in order, as it was written"


def row_problem(row) -> str | None:
    """Why a row cannot be trained on, or None. Says the kind of problem, never the row's text."""
    if not isinstance(row, dict) or not isinstance(row.get("messages"), list):
        return "has no messages list"
    msgs = row["messages"]
    if len(msgs) < 2:
        return "has fewer than two messages"
    if isinstance(msgs[0], dict) and msgs[0].get("role") == "assistant":
        return "starts with the assistant's turn: there is nothing it answers"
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


def _ids(tokenizer, messages) -> list[int]:
    out = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=False)
    if hasattr(out, "keys"):
        out = out["input_ids"]
    if len(out) and isinstance(out[0], (list, tuple)):
        out = out[0]
    return [int(x) for x in out]


def _end_marks(tokenizer) -> set[int]:
    """The ids a template can end a turn with: the tokenizer's special and added tokens.

    Wider than "the end-of-turn token", which a tokenizer does not name; it is used only for the one token right after
    an assistant turn's text, which for rows of {role, content} is the template's end of that turn.
    """
    ids = set(getattr(tokenizer, "all_special_ids", []) or [])
    ids.update((getattr(tokenizer, "added_tokens_encoder", {}) or {}).values())
    return ids


def _stand_in(i: int) -> str:
    """A text of its own for message i: plain letters and digits, so a template passes it through as it would any text."""
    return f"zqcyncomessage{i}xjqcynco{i}zq"


def _spans(tokenizer, messages, text: str):
    """Where each message's text stands in the rendered conversation, exactly: [(start, end), ...], or why not (a string).

    The template is rendered a second time with every message's text replaced by a stand-in of its own. That shows the
    template's own text around each message; the real rendering must be exactly that with the real texts put back. So
    the position of a text is known from the template, never searched for: an answer that is the word "assistant", a
    single letter, or the same words as an earlier message cannot be taken for the template's own text or for another
    message. A template that changes a message's text (trims it, upper-cases it), leaves a message out, or renders
    differently depending on what a text says does not rebuild, and the row is refused by name.
    """
    marks = [_stand_in(i) for i in range(len(messages))]
    blank = tokenizer.apply_chat_template([{**m, "content": marks[i]} for i, m in enumerate(messages)], tokenize=False, add_generation_prompt=False)
    pieces, cursor = [], 0
    for mark in marks:
        at = blank.find(mark, cursor)
        if at < 0 or blank.count(mark) != 1:
            return NOT_AS_WRITTEN
        pieces.append(blank[cursor:at])
        cursor = at + len(mark)
    tail = blank[cursor:]
    spans, built = [], ""
    for piece, m in zip(pieces, messages):
        built += piece
        spans.append((len(built), len(built) + len(m["content"])))
        built += m["content"]
    if built + tail != text:
        return NOT_AS_WRITTEN
    return spans


def features(tokenizer, messages, max_len: int, targets: str = "all"):
    """One row as input ids and labels, or the reason it is left out (a string).

    `targets`: "all" learns every assistant turn, "last" only the final one (the decision the row was kept for).

    The mask is placed by where each assistant turn's own text stands in the rendered conversation (`_spans`) and the
    tokenizer's character offsets, so it holds for a template that renders the final turn differently from an earlier
    one (an empty thinking block before the last answer, an end mark after the whole): only the turn's text and the end
    mark right after it are learned, never what the template wrote around them. A token that starts before the turn's
    text or ends after it (a merge across the boundary) is not learned; with a tokenizer whose tokens carry the space a
    template writes before a turn, that is the first token of each turn. A tokenizer or template that cannot do its
    part (no character offsets, a template that raises on this conversation) leaves the row out with the reason.
    """
    if targets not in ("all", "last"):
        raise ValueError("targets is 'all' or 'last'")
    try:
        text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
        template_ids = _ids(tokenizer, messages)
    except Exception as e:  # a template may raise on a conversation it has no branch for
        return f"cannot be rendered by the chat template ({type(e).__name__})"
    try:
        enc = tokenizer(text, add_special_tokens=False, return_offsets_mapping=True)
        ids, offsets = enc["input_ids"], enc["offset_mapping"]
    except Exception as e:  # a tokenizer written in Python gives no offsets
        return f"cannot be masked: the tokenizer gives no character offsets ({type(e).__name__}); a fast tokenizer is needed"
    if len(ids) and isinstance(ids[0], (list, tuple)):  # a tokenizer that answers one text as a batch of one
        ids, offsets = ids[0], offsets[0]
    ids = [int(x) for x in ids]
    offsets = [(int(o[0]), int(o[1])) for o in offsets]
    if ids != template_ids:
        return "cannot be masked: the chat template's own tokens are not the tokens of its text"
    if len(ids) > max_len:
        return f"is {len(ids)} tokens, more than the {max_len} of a sequence: its target would be cut"
    turns = [i for i, m in enumerate(messages) if m["role"] == "assistant" and m["content"].strip()]
    if not turns:
        return "has no assistant text to learn"
    if targets == "last":
        turns = turns[-1:]
    spans = _spans(tokenizer, messages, text)
    if isinstance(spans, str):
        return spans
    marks = _end_marks(tokenizer)
    labels = [IGNORE] * len(ids)
    for a, b in (spans[i] for i in turns):
        last = None
        for k, (start, end) in enumerate(offsets):
            if end > start and start >= a and end <= b:
                labels[k] = ids[k]
                last = k
        if last is None:
            return "has an assistant turn with no token of its own"
        nxt = last + 1
        if nxt < len(ids) and ids[nxt] in marks and text[b: offsets[nxt][0]].strip() == "":
            labels[nxt] = ids[nxt]
    return {"input_ids": ids, "attention_mask": [1] * len(ids), "labels": labels}


def build(tokenizer, rows, max_len: int, targets: str = "all"):
    """Features for every row that can be used, and how many were left out for each reason."""
    kept, left_out = [], {}
    for row in rows:
        f = features(tokenizer, row["messages"], max_len, targets)
        if isinstance(f, str):
            # A reason names no row and no text, so it is its own key; the one with a row's own count is folded.
            key = "is longer than a sequence" if f.startswith("is ") else f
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
