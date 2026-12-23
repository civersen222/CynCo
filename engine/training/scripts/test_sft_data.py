"""The SFT data path (sft_data.py): every row checked, the loss on the assistant's tokens only, nothing cut.

The tokenizer is built here from a small word list with a ChatML template, so nothing is downloaded: it is a real
`transformers` tokenizer with a real chat template, which is what the mask is made from.
"""
import json
import os
import tempfile

import pytest

import sft_data as sd

CHATML = (
    "{% for m in messages %}<|im_start|> {{ m['role'] }} {{ m['content'] }} <|im_end|> {% endfor %}"
    "{% if add_generation_prompt %}<|im_start|> assistant {% endif %}"
)
# The same, but it writes an end mark after the whole conversation only: a start is then not a prefix of the whole.
NOT_PREFIX = (
    "{% for m in messages %}<|im_start|> {{ m['role'] }} {{ m['content'] }} <|im_end|> {% endfor %}"
    "{% if add_generation_prompt %}<|im_start|> assistant {% else %}<|endoftext|>{% endif %}"
)
WORDS = "system user assistant tool you are helpful fix the import keep name done reading file it works now secret words a b c d e".split()


def tokenizer(template=CHATML):
    from tokenizers import Tokenizer
    from tokenizers.models import WordLevel
    from tokenizers.pre_tokenizers import WhitespaceSplit
    from transformers import PreTrainedTokenizerFast

    vocab = {w: i for i, w in enumerate(["<unk>", "<pad>", "<|im_start|>", "<|im_end|>", "<|endoftext|>"] + WORDS)}
    tok = Tokenizer(WordLevel(vocab, unk_token="<unk>"))
    tok.pre_tokenizer = WhitespaceSplit()
    fast = PreTrainedTokenizerFast(tokenizer_object=tok, unk_token="<unk>", pad_token="<pad>")
    fast.chat_template = template
    return fast


CONV = [
    {"role": "system", "content": "you are helpful"},
    {"role": "user", "content": "fix the import"},
    {"role": "assistant", "content": "reading the file"},
    {"role": "tool", "content": "secret words"},
    {"role": "user", "content": "keep the name"},
    {"role": "assistant", "content": "done it works now"},
]


def learned(tok, f):
    return tok.convert_ids_to_tokens([x for x in f["labels"] if x != sd.IGNORE])


def test_the_loss_is_on_the_assistant_turns_and_their_end_marks_only():
    tok = tokenizer()
    f = sd.features(tok, CONV, max_len=200)
    assert learned(tok, f) == ["reading", "the", "file", "<|im_end|>", "done", "it", "works", "now", "<|im_end|>"]
    # Every label that is not ignored is the token at its own place: the model learns what stands there.
    assert all(l == sd.IGNORE or l == i for i, l in zip(f["input_ids"], f["labels"]))
    # Nothing of the system prompt, the user's words or a tool's output is learned.
    for word in ("helpful", "fix", "import", "secret", "words", "keep", "name", "user", "system", "tool"):
        assert word not in learned(tok, f)


def test_targets_last_learns_the_final_answer_only():
    tok = tokenizer()
    f = sd.features(tok, CONV, max_len=200, targets="last")
    assert learned(tok, f) == ["done", "it", "works", "now", "<|im_end|>"]
    with pytest.raises(ValueError):
        sd.features(tok, CONV, max_len=200, targets="some")


def test_a_row_longer_than_a_sequence_is_left_out_never_cut():
    tok = tokenizer()
    whole = len(sd.features(tok, CONV, max_len=200)["input_ids"])
    why = sd.features(tok, CONV, max_len=whole - 1)
    assert isinstance(why, str) and "its target would be cut" in why
    assert isinstance(sd.features(tok, CONV, max_len=whole), dict)


def test_a_template_whose_start_is_not_a_prefix_is_refused_by_name_not_masked_by_guess():
    tok = tokenizer(NOT_PREFIX)
    why = sd.features(tok, CONV, max_len=200)
    assert isinstance(why, str) and why.startswith("cannot be masked")
    # The last turn alone ends where the whole conversation ends, so it can still be placed.
    f = sd.features(tok, CONV, max_len=200, targets="last")
    assert learned(tok, f) == ["done", "it", "works", "now", "<|im_end|>", "<|endoftext|>"]


def test_every_row_is_checked_and_a_problem_names_its_line_never_its_text():
    good = json.dumps({"messages": CONV[:3]})
    lines = [good, "", "{not json", json.dumps({"messages": [{"role": "user", "content": "secret words"}]}),
             json.dumps({"messages": [{"role": "user", "content": "a"}, {"role": "assistant", "content": "  "}]}),
             json.dumps({"messages": [{"role": "user", "content": "a"}, {"role": "narrator", "content": "b"}]}), good,
             json.dumps({"messages": "secret words"})]
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "sft.jsonl")
        with open(p, "w", encoding="utf-8") as f:
            f.write("\n".join(lines))
        rows, problems = sd.load_rows(p)
    assert len(rows) == 2
    assert problems == [(3, "is not JSON"), (4, "has fewer than two messages"), (5, "has no assistant text to learn"),
                        (6, "has a message that is not a role and a text"), (8, "has no messages list")]
    assert "secret" not in json.dumps(problems)


def test_build_counts_what_it_leaves_out_and_the_stats_say_how_much_is_learned():
    tok = tokenizer()
    rows = [{"messages": CONV}, {"messages": CONV[:3]}, {"messages": CONV + CONV[1:]}]
    whole = len(sd.features(tok, CONV, max_len=200)["input_ids"])
    kept, left_out = sd.build(tok, rows, max_len=whole)
    assert len(kept) == 2 and left_out == {"is longer than a sequence": 1}
    s = sd.mask_stats(kept)
    assert s["rows"] == 2 and s["target_tokens"] == 9 + 4 and 0 < s["target_share"] < 1


def test_a_batch_is_padded_with_the_pad_token_and_ignored_labels():
    tok = tokenizer()
    batch = [sd.features(tok, CONV, 200), sd.features(tok, CONV[:3], 200)]
    out = sd.collate(batch, pad_id=tok.pad_token_id)
    assert out["input_ids"].shape == out["labels"].shape == out["attention_mask"].shape
    short = len(batch[1]["input_ids"])
    assert out["input_ids"][1, short:].tolist() == [tok.pad_token_id] * (out["input_ids"].shape[1] - short)
    assert set(out["labels"][1, short:].tolist()) == {sd.IGNORE}
    assert out["attention_mask"][1].sum().item() == short


def test_the_masked_loss_does_not_move_when_what_the_user_said_changes_its_label():
    """A real loss over the labels: only the assistant's positions carry it."""
    import torch

    tok = tokenizer()
    f = sd.features(tok, CONV, 200)
    ids, labels = torch.tensor([f["input_ids"]]), torch.tensor([f["labels"]])
    torch.manual_seed(0)
    logits = torch.randn(1, ids.shape[1], len(tok))
    loss = torch.nn.functional.cross_entropy(logits.view(-1, logits.shape[-1]), labels.view(-1), ignore_index=sd.IGNORE)
    counted = (labels != sd.IGNORE).sum().item()
    assert counted == 9 and torch.isfinite(loss)
    # The same logits scored against every token (the old way) is another number: the mask changes what is learned.
    everything = torch.nn.functional.cross_entropy(logits.view(-1, logits.shape[-1]), ids.view(-1))
    assert abs(loss.item() - everything.item()) > 1e-6


# ── The trainer script up to its dry run (the part that needs no model) ──


def _dataset(lines):
    d = tempfile.mkdtemp()
    p = os.path.join(d, "sft.jsonl")
    with open(p, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return d, p


def test_the_dry_run_checks_every_row_loads_nothing_and_prints_no_text(capsys):
    import shutil
    import train_sft

    d, p = _dataset([json.dumps({"messages": CONV})] * 12)
    try:
        assert train_sft.main(["--data", p, "--output", os.path.join(d, "out"), "--dry-run"]) == 0
        said = capsys.readouterr().out
        assert "every one of the 12 rows was checked" in said
        for word in ("helpful", "secret", "reading"):
            assert word not in said
        assert not os.path.exists(os.path.join(d, "out"))
    finally:
        shutil.rmtree(d, ignore_errors=True)


def test_a_bad_last_row_stops_the_run_by_line_number_before_anything_is_loaded(capsys):
    import shutil
    import train_sft

    d, p = _dataset([json.dumps({"messages": CONV})] * 11 + [json.dumps({"messages": [{"role": "user", "content": "secret words"}]})])
    try:
        for extra in ([], ["--dry-run"]):
            assert train_sft.main(["--data", p, "--output", os.path.join(d, "out"), *extra]) == 1
            said = capsys.readouterr().out
            assert "ERROR: row 12 has fewer than two messages" in said
            assert "secret" not in said
            assert "Unsloth" not in said
    finally:
        shutil.rmtree(d, ignore_errors=True)
