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
# A template that renders the final assistant turn differently from an earlier one, as Qwen's does: an empty thinking
# block before the last answer only, and an end mark after the whole conversation.
LAST_TURN_DIFFERS = (
    "{% for m in messages %}<|im_start|> {{ m['role'] }} "
    "{% if loop.last and m['role'] == 'assistant' %}<think> </think> {% endif %}"
    "{{ m['content'] }} <|im_end|> {% endfor %}"
    "{% if add_generation_prompt %}<|im_start|> assistant {% else %}<|endoftext|>{% endif %}"
)
# A template that does not render a message's text as it was written.
REWRITES = "{% for m in messages %}<|im_start|> {{ m['role'] }} {{ m['content'] | upper }} <|im_end|> {% endfor %}"
# A template that renders a message differently depending on what its text says.
DEPENDS_ON_TEXT = (
    "{% for m in messages %}{% if 'done' not in m['content'] %}<|im_start|> {{ m['role'] }} {{ m['content'] }} <|im_end|> {% endif %}{% endfor %}"
)
# A template that leaves the system message out.
NO_SYSTEM = "{% for m in messages %}{% if m['role'] != 'system' %}<|im_start|> {{ m['role'] }} {{ m['content'] }} <|im_end|> {% endif %}{% endfor %}"
# A template that raises on a conversation with no user message.
NEEDS_USER = (
    "{% if messages | selectattr('role', 'equalto', 'user') | list | length == 0 %}{{ raise_exception('no user message') }}{% endif %}"
    "{% for m in messages %}<|im_start|> {{ m['role'] }} {{ m['content'] }} <|im_end|> {% endfor %}"
)
# No space between the role and the text: the first word of a turn is one token with the header.
GLUED = "{% for m in messages %}<|im_start|> {{ m['role'] }}:{{ m['content'] }} <|im_end|> {% endfor %}"
# The template writes a word of its own after each message's text, before the end mark.
WORD_AFTER = "{% for m in messages %}<|im_start|> {{ m['role'] }} {{ m['content'] }} a <|im_end|> {% endfor %}"
SPECIALS = ["<|im_start|>", "<|im_end|>", "<|endoftext|>", "<think>", "</think>"]
WORDS = "system user assistant tool you are helpful fix the import keep name done reading file it works now secret words a b c d e".split()


def tokenizer(template=CHATML):
    from tokenizers import Tokenizer
    from tokenizers.models import WordLevel
    from tokenizers.pre_tokenizers import WhitespaceSplit
    from transformers import PreTrainedTokenizerFast

    vocab = {w: i for i, w in enumerate(["<unk>", "<pad>"] + SPECIALS + WORDS)}
    tok = Tokenizer(WordLevel(vocab, unk_token="<unk>"))
    tok.pre_tokenizer = WhitespaceSplit()
    # The turn marks are special tokens, as in a real chat model's tokenizer: matched whole, and known as marks.
    fast = PreTrainedTokenizerFast(tokenizer_object=tok, unk_token="<unk>", pad_token="<pad>", additional_special_tokens=SPECIALS)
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


def test_a_template_that_renders_the_last_turn_differently_is_masked_rightly_in_both_modes():
    """The review of 2026-12-23: placed by rendering prefixes, every row with two assistant turns was left out here."""
    tok = tokenizer(LAST_TURN_DIFFERS)
    f = sd.features(tok, CONV, max_len=200)
    assert learned(tok, f) == ["reading", "the", "file", "<|im_end|>", "done", "it", "works", "now", "<|im_end|>"]
    # The thinking block the template writes before the last answer, and the mark after the whole, are not learned.
    last = sd.features(tok, CONV, max_len=200, targets="last")
    assert learned(tok, last) == ["done", "it", "works", "now", "<|im_end|>"]
    for mark in ("<think>", "</think>", "<|endoftext|>", "<|im_start|>"):
        assert mark not in learned(tok, f) and mark not in learned(tok, last)


def test_a_template_that_does_not_render_the_text_as_written_is_refused_by_name_not_masked_by_guess():
    assert sd.features(tokenizer(REWRITES), CONV, max_len=200) == sd.NOT_AS_WRITTEN
    # A template whose rendering depends on what a text says (here: it drops a message that says "done") is one too.
    assert sd.features(tokenizer(DEPENDS_ON_TEXT), CONV, max_len=200) == sd.NOT_AS_WRITTEN
    # And one that leaves a message out altogether.
    assert sd.features(tokenizer(NO_SYSTEM), CONV, max_len=200) == sd.NOT_AS_WRITTEN


def test_a_token_that_starts_before_the_turn_s_text_is_not_learned():
    tok = tokenizer(GLUED)
    f = sd.features(tok, CONV, max_len=200)
    # "assistant:reading" is one token that holds the header too: it is not the assistant's alone.
    assert learned(tok, f) == ["the", "file", "<|im_end|>", "it", "works", "now", "<|im_end|>"]


def test_what_the_template_writes_after_a_turn_is_learned_only_when_it_is_the_end_mark_right_after_it():
    tok = tokenizer(WORD_AFTER)
    f = sd.features(tok, CONV, max_len=200)
    # The template's own word after the text is not the assistant's, and the mark behind it does not end the text.
    assert learned(tok, f) == ["reading", "the", "file", "done", "it", "works", "now"]


def test_an_answer_that_is_the_template_s_own_word_or_a_single_letter_is_learned_where_it_stands():
    """The second review of 2026-12-23: found by searching, the answer "assistant" matched the role header before it,
    so the header was learned and the answer was not, and a one-letter answer was found inside an end mark."""
    tok = tokenizer()
    for answer in ("assistant", "user", "a", "e"):
        conv = [{"role": "user", "content": "name it"}, {"role": "assistant", "content": answer}]
        f = sd.features(tok, conv, max_len=200)
        assert learned(tok, f) == [answer, "<|im_end|>"], answer
        # It is the answer's own token that is learned: the one before the end mark, after the role header.
        first = next(k for k, x in enumerate(f["labels"]) if x != sd.IGNORE)
        assert tok.convert_ids_to_tokens(f["input_ids"][first - 1]) == "assistant"
        assert tok.convert_ids_to_tokens(f["input_ids"][first + 1]) == "<|im_end|>"


def test_sub_word_tokens_of_a_turn_are_all_learned_and_none_of_its_neighbours():
    from tokenizers import Tokenizer
    from tokenizers.models import WordPiece
    from tokenizers.pre_tokenizers import WhitespaceSplit
    from transformers import PreTrainedTokenizerFast

    pieces = ["read", "##ing", "work", "##s", "do", "##ne", "fix", "##ed"]
    vocab = {w: i for i, w in enumerate(["<unk>", "<pad>"] + SPECIALS + WORDS + pieces)}
    for whole in ("reading", "works", "done"):
        vocab.pop(whole, None)
    vocab = {w: i for i, w in enumerate(vocab)}
    inner = Tokenizer(WordPiece(vocab, unk_token="<unk>"))
    inner.pre_tokenizer = WhitespaceSplit()
    tok = PreTrainedTokenizerFast(tokenizer_object=inner, unk_token="<unk>", pad_token="<pad>", additional_special_tokens=SPECIALS)
    tok.chat_template = CHATML
    f = sd.features(tok, CONV, max_len=200)
    assert learned(tok, f) == ["read", "##ing", "the", "file", "<|im_end|>", "do", "##ne", "it", "work", "##s", "now", "<|im_end|>"]


def test_a_tokenizer_with_no_offsets_or_a_template_that_raises_leaves_the_row_out_and_never_crashes():
    class NoOffsets:
        """A tokenizer written in Python: it renders and tokenizes, and raises when asked for character offsets."""
        def __init__(self, inner):
            self.inner = inner
        def apply_chat_template(self, *a, **k):
            return self.inner.apply_chat_template(*a, **k)
        def __call__(self, text, **k):
            if k.get("return_offsets_mapping"):
                raise NotImplementedError("return_offset_mapping is not available when using Python tokenizers")
            return self.inner(text, **k)

    why = sd.features(NoOffsets(tokenizer()), CONV, max_len=200)
    assert why == "cannot be masked: the tokenizer gives no character offsets (NotImplementedError); a fast tokenizer is needed"
    no_user = [{"role": "system", "content": "you are helpful"}, {"role": "assistant", "content": "done"}]
    assert sd.features(tokenizer(NEEDS_USER), no_user, max_len=200) == "cannot be rendered by the chat template (TemplateError)"
    # Counted by its own reason, so the training record says which.
    kept, left_out = sd.build(tokenizer(NEEDS_USER), [{"messages": no_user}, {"messages": CONV}], max_len=200)
    assert len(kept) == 1 and left_out == {"cannot be rendered by the chat template (TemplateError)": 1}
    kept, left_out = sd.build(tokenizer(REWRITES), [{"messages": CONV}], max_len=200)
    assert kept == [] and left_out == {sd.NOT_AS_WRITTEN: 1}


def test_the_same_words_said_earlier_by_the_user_are_not_taken_for_the_assistant_s_turn():
    tok = tokenizer()
    conv = [{"role": "user", "content": "done it works now"}, {"role": "assistant", "content": "done it works now"}]
    f = sd.features(tok, conv, max_len=200)
    assert learned(tok, f) == ["done", "it", "works", "now", "<|im_end|>"]
    first = f["labels"].index(next(x for x in f["labels"] if x != sd.IGNORE))
    assert tok.convert_ids_to_tokens(f["input_ids"][:first]).count("done") == 1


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


def test_a_row_that_starts_with_the_assistant_is_refused_as_a_row_never_as_a_crash():
    """The review of 2026-12-23: such a row passed the check and then raised inside the template, after the base was loaded."""
    row = {"messages": [{"role": "assistant", "content": "done"}, {"role": "user", "content": "a"}]}
    assert sd.row_problem(row) == "starts with the assistant's turn: there is nothing it answers"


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


def test_the_masked_loss_reads_the_assistant_s_positions_and_no_other():
    """A real loss over the labels: moving the model's output where the user spoke changes nothing, where the assistant
    spoke it does."""
    import torch

    tok = tokenizer()
    f = sd.features(tok, CONV, 200)
    labels = torch.tensor([f["labels"]])
    torch.manual_seed(0)
    logits = torch.randn(1, labels.shape[1], len(tok))
    loss = lambda lg: torch.nn.functional.cross_entropy(lg.view(-1, lg.shape[-1]), labels.view(-1), ignore_index=sd.IGNORE).item()
    base = loss(logits)
    target = [k for k, x in enumerate(f["labels"]) if x != sd.IGNORE]
    other = [k for k, x in enumerate(f["labels"]) if x == sd.IGNORE]
    assert len(target) == 9 and len(other) > 9
    moved_elsewhere = logits.clone()
    moved_elsewhere[0, other] += torch.randn(len(other), len(tok)) * 5
    assert loss(moved_elsewhere) == base
    moved_on_target = logits.clone()
    moved_on_target[0, target[0]] += torch.randn(len(tok)) * 5
    assert loss(moved_on_target) != base


def test_the_trainer_hands_the_masked_rows_and_their_padding_to_the_training_loop():
    """The training below the dry run cannot be run here (it needs Unsloth); what it is handed is pinned by its text."""
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "train_sft.py"), encoding="utf-8") as fh:
        src = fh.read()
    assert "feats, left_out = sft_data.build(tokenizer, examples, args.max_seq_len, args.targets)" in src
    assert "dataset = Dataset.from_list(feats)" in src
    assert "data_collator=lambda batch: sft_data.collate(batch, pad_id)" in src
    # Nothing of the dataset's text is printed, and rows are not packed together.
    assert "Sample (first" not in src and "packing=True" not in src and "['text']" not in src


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
