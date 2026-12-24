"""
Unsloth SFT training script for CynCo personalized adapter.

Trains a QLoRA adapter on successful coding trajectories from CynCo's
trajectory store. Uses rejection sampling: only trajectories with
reward >= threshold become training examples.

Usage:
    python train_sft.py --data ~/.cynco/datasets/sft.jsonl \
                        --output ~/.cynco/adapters/sft-v1 \
                        --base unsloth/Qwen2.5-Coder-14B-Instruct

Hardware: RTX 5090 (32GB) — 14B QLoRA fits in ~8.5GB, 27B in ~17GB.

Changed on 2026-12-20 (the owner's brief, section 3B; the data side is `sft_data.py`, which is tested):
  - every row of the dataset is checked before anything is loaded, and a row that cannot be trained on stops the run
    with its line number and the kind of problem; the dry run does the same check and loads nothing;
  - nothing of the dataset's text is printed: counts and token totals only (it used to print the start of a row);
  - the loss is on the assistant's tokens only, built from the model's own tokenizer and chat template; a row longer
    than `--max-seq-len` is left out and counted, never cut; rows are no longer packed together.
The training itself (below the dry run) needs Unsloth and the parent's trainable weights and has not been run on this
PC: what was tested is the data path up to the batch the trainer is handed.
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sft_data  # noqa: E402


def main(argv=None):
    parser = argparse.ArgumentParser(description="CynCo SFT training via Unsloth")
    parser.add_argument("--data", required=True, help="Path to SFT JSONL dataset")
    parser.add_argument("--output", required=True, help="Output directory for adapter")
    parser.add_argument("--base", default="unsloth/Qwen2.5-Coder-14B-Instruct",
                        help="Base model (HuggingFace ID or local path)")
    parser.add_argument("--epochs", type=int, default=2, help="Training epochs")
    parser.add_argument("--batch-size", type=int, default=4, help="Per-device batch size")
    parser.add_argument("--grad-accum", type=int, default=8, help="Gradient accumulation steps")
    parser.add_argument("--lr", type=float, default=2e-4, help="Learning rate")
    parser.add_argument("--max-seq-len", type=int, default=4096, help="Max sequence length")
    parser.add_argument("--lora-r", type=int, default=64, help="LoRA rank")
    parser.add_argument("--lora-alpha", type=int, default=64, help="LoRA alpha")
    parser.add_argument("--targets", choices=["all", "last"], default="all",
                        help="Which assistant turns carry the loss: every one, or the final one only")
    parser.add_argument("--dry-run", action="store_true", help="Just validate data, don't train")
    args = parser.parse_args(argv)

    # Validate data file
    if not os.path.exists(args.data):
        print(f"ERROR: Data file not found: {args.data}")
        return 1

    # The dataset is written as UTF-8 by exportDatasets (sft_data opens it so): the platform default codec crashes on
    # any non-ASCII byte in a trajectory — cp1252 on Windows, which is where this pipeline runs.
    examples, problems = sft_data.load_rows(args.data)
    print(f"Loaded {len(examples)} training examples from {args.data}")
    if problems:
        for line_no, why in problems[:20]:
            print(f"ERROR: row {line_no} {why}")
        if len(problems) > 20:
            print(f"ERROR: and {len(problems) - 20} more rows")
        print(f"{len(problems)} row(s) cannot be trained on. Export the dataset again (--stage dataset); nothing was trained.")
        return 1

    if len(examples) < 10:
        print(f"WARNING: Only {len(examples)} examples — recommend 300+ for meaningful SFT")

    if args.dry_run:
        print(f"Dry run: every one of the {len(examples)} rows was checked. Nothing was loaded or trained.")
        return 0

    # ── Unsloth Training ──
    try:
        from unsloth import FastLanguageModel
    except ImportError:
        print("ERROR: Unsloth not installed. Install with:")
        print("  pip install unsloth")
        print("  # Or for RTX 50-series: pip install unsloth[blackwell]")
        return 1

    from datasets import Dataset
    from transformers import Trainer, TrainingArguments

    print(f"Loading base model: {args.base}")
    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base,
        max_seq_length=args.max_seq_len,
        dtype=None,  # auto-detect
        load_in_4bit=True,
    )

    # The loss mask needs the tokenizer, so it is built before the adapter is attached: a dataset that leaves nothing to
    # learn stops here, before any training step.
    feats, left_out = sft_data.build(tokenizer, examples, args.max_seq_len, args.targets)
    stats = sft_data.mask_stats(feats)
    for why, n in sorted(left_out.items()):
        print(f"Left out: {n} row(s), each {why}")
    print(f"Dataset: {stats['rows']} rows, {stats['tokens']} tokens, {stats['target_tokens']} of them learned from "
          f"({stats['target_share'] * 100:.1f} %: the assistant's turns)")
    if not feats:
        print("ERROR: no row is left to train on. Nothing was trained.")
        return 1

    # Apply LoRA
    model = FastLanguageModel.get_peft_model(
        model,
        r=args.lora_r,
        target_modules=[
            "q_proj", "k_proj", "v_proj", "o_proj",
            "gate_proj", "up_proj", "down_proj",
        ],
        lora_alpha=args.lora_alpha,
        lora_dropout=0,
        bias="none",
        use_gradient_checkpointing="unsloth",
    )

    dataset = Dataset.from_list(feats)
    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else tokenizer.eos_token_id

    # Training config
    training_args = TrainingArguments(
        output_dir=args.output,
        per_device_train_batch_size=args.batch_size,
        gradient_accumulation_steps=args.grad_accum,
        num_train_epochs=args.epochs,
        learning_rate=args.lr,
        warmup_ratio=0.1,
        bf16=True,
        optim="adamw_8bit",
        weight_decay=0.01,
        logging_steps=10,
        save_strategy="epoch",
        report_to=[],
    )

    trainer = Trainer(
        model=model,
        train_dataset=dataset,
        args=training_args,
        data_collator=lambda batch: sft_data.collate(batch, pad_id),
    )

    print("Starting training...")
    trainer.train()

    # Save adapter
    os.makedirs(args.output, exist_ok=True)
    model.save_pretrained(args.output)
    tokenizer.save_pretrained(args.output)
    print(f"Adapter saved to {args.output}")

    # Save training metadata
    meta = {
        "base_model": args.base,
        "examples": len(examples),
        "rows_trained": stats["rows"],
        "rows_left_out": left_out,
        "tokens": stats["tokens"],
        "target_tokens": stats["target_tokens"],
        "targets": args.targets,
        "epochs": args.epochs,
        "lora_r": args.lora_r,
        "lora_alpha": args.lora_alpha,
        "lr": args.lr,
        "max_seq_len": args.max_seq_len,
    }
    with open(os.path.join(args.output, "training_meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)

    print("Training complete!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
