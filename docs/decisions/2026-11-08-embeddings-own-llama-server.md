# Embeddings on CynCo's own llama-server; Ollama leaves the PC

**Date:** 2026-11-08 · **Status:** built and live · **Owner's decision:** "Let's just do the --embeddings route, no reason to do this [repair Ollama] if we're just ripping out later." · **Closes:** the third fault of F187.

## Problem
Project and code search embed with `nomic-embed-text`. On the GPU PC that model was served by Ollama, which the engine otherwise does not use (chat runs on CynCo's own llama-server). Ollama's self-update was interrupted on 2026-11-03 and left its install without runner binaries; every embedding failed for five days, and a docx attached from the phone was unsearchable (F187). An Ollama repair would have restored a dependency that exists for one small model.

## Decision
A second, tiny llama-server — the same binary the engine already resolves (`~/.cynco/bin/llama-server.exe`) — serves the nomic GGUF with `--embeddings` on `127.0.0.1:9165`, CPU only. It is a logon task like the other CynCo services:

- `scripts/run-embed-server.cmd` — the one command line (`--embeddings --pooling mean -c 2048 -b 2048 -ub 2048 -ngl 0 --threads 4 --no-webui`), log `~/.cynco/embed-server.log`. Since 2026-11-30 the script sets `CUDA_VISIBLE_DEVICES=-1` before that line: with `-ngl 0` alone the CUDA runtime of the build still started on the graphics card and held 662 MiB of it, on a card the chat model fills to within 1 GiB (F268).
- `scripts/cynco-services.ps1` row `embed` (task "CynCo embed server"; `register embed` creates it).
- The model file is Ollama's own blob copied out of its store (`~/.cynco/models/nomic-embed-text-v1.5.f16.gguf`, a plain GGUF, 274 MB); nothing was downloaded.
- Every engine finds it through three permanent user variables: `LOCALCODE_EMBED_BASE_URL=http://127.0.0.1:9165`, `LOCALCODE_EMBED_API=openai`, `LOCALCODE_EMBED_MODEL=nomic-embed-text`. The model name is kept so every existing project store (`embed_model` = `nomic-embed-text`) is reused, not rebuilt.

## The six questions
- **Problem:** embeddings depended on a second runtime (Ollama) with its own updater and failure modes. **Why the existing thing is insufficient:** the chat llama-server runs one model; it cannot also embed. **What it adds:** one more process on the PC (a Task Scheduler task), one port (9165), one model file; no engine code. **Verified:** `/health` and `/v1/embeddings` answer (768 dims); the engine indexed the phone's docx on rescan with no `[embed]` failure; `engine/__tests__/guards/embedServiceScript.test.ts` pins the command line and the services row. **Disabled / removed:** `cynco-services.ps1 stop embed`, unregister the task, unset the three variables — the engine falls back to today's probe order. **Maintained by:** `engine/llama` (binary) and `scripts/` (service), as for the headless engine.

## Why CPU
A 137M-parameter model embeds a chunk in milliseconds on the CPU; on the GPU it would hold VRAM and count as activity against the wakefulness design's cold-GPU-when-idle rule, and the lazy path's "is the GPU free" reading would have to learn to ignore it.

## Not done
Ollama is still installed on the PC. Removing it is the owner's step; nothing of CynCo's points at it any more. (2026-12-14, F330: it was neither broken nor idle. Its app starts at every logon and updates itself, and its installer ends every `llama-server.exe` on the PC by name, this server with them. The server now runs as `cynco-embed-server.exe`; see the addendum.) The 4070 Ti Super box's Ollama is unaffected — it is the slice-2b fallback and lives on another machine.

## Addendum, 2026-12-14 (F330): it stays on
- **Its own image name.** The launcher runs a copy of the build's `llama-server.exe` (a 10 KB stub) as `cynco-embed-server.exe`, in the same folder.
- **The daemon starts it again** (`engine/daemon/embedWatch.ts`), because Task Scheduler does not. *Why not a trigger that repeats every minute:* it would undo every `stop`. *Why not a loop in the launcher:* it would not see a launcher that died with its server (a closed console window), and it cannot page. *Removed by:* taking one line out of `engine/daemon/main.ts`.
- **A key in a file** (`.cynco\embed-server.key`), made by the launcher and read by every engine of the user. *Why not in `tokens.json`:* that file belongs to one CynCo home, is written by engines, and a batch file cannot read it; llama-server reads a key file by itself. *Why not a key per start, as for the chat model's server:* the engines that ask did not start this server. *Removed by:* deleting the file and the launcher's lines that make it.
- **The build** is still the pinned `b9529` of `~/.cynco/bin`. `b12973` and `b13267` were measured beside it: the same vectors (cosine 0.9999995 or more on four texts), so a move needs no re-index.

## Found on the way (NOW.md backlog)
`POST /api/projects/:slug/rescan` exceeds Bun.serve's default 10 s `idleTimeout` on a project with a few files; the work completes server-side but the client sees the connection drop.
