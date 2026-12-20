# Per-request LoRA adapters on the running model

Date: 2026-12-20. Asked for by the owner ("Switch local LoRAs per request without disrupting the running agent"), for the
dndai game and for ordinary adapters alike. Built on `main` at `f321fc86`. **Not seen with a real adapter:** none is on
this PC, and no converter. What was run is listed under "What is shown".

## What the owner can do

Put LoRA files beside a model with a registry (`adapters.yaml`), start the engine with `LOCALCODE_LLAMA_ADAPTERS=on`,
and from then on an app on this PC asks the one running model server for an answer with one adapter, another, or none,
request by request: no restart, no second server, no global change, no slot saved or restored for it. CynCo's own chats
on the same server are answered by the neutral model as before. Off (the default), nothing here is read and the launch is
byte for byte what it was.

On the leaderboard: off its path (a board run is one task through `openai-compat`, with no llama.cpp server of CynCo's).

## The viable system

S1 is the model server, now carrying several adapters it applies per request. The decision which adapter a request gets
is the app's, made per request and never kept as state (no "current character"). S3 is the process manager: it holds
what the server was checked to hold, bound to that one child, and nothing else may say so. S3* is the check before each
adapted request (`GET /lora-adapters`): the server's adapters and their global scales are still what was checked. The
algedonic path is the refusal: a server whose adapters were changed under it stops taking adapted requests until it is
started again, and says why. S5's rule is the owner's registry: only files the owner named, qualified for this exact
weights file, may be loaded; nothing in a request can add one.

## The six questions

1. **Problem.** The game wants several characters played by one local model, and the owner wants ordinary task adapters
   too. Today the only adapter path (`restartWithAdapter`) restarts the server with one global adapter: seconds of
   reload, the slot saved and restored, and every request of CynCo's own adapted too.
2. **Why the existing thing is not enough.** A global adapter changes every request and needs a restart to change.
   llama.cpp b13267 loads several adapters with `--lora` (one flag a file) and `--lora-init-without-apply` (every scale
   zero), and takes `"lora": [{"id": n, "scale": s}]` per request.
3. **What it adds.** A registry file per model (read only), a switch (`LOCALCODE_LLAMA_ADAPTERS`), the adapters' files in
   the launch and their size in the memory floor, a check after every start, two dashboard routes, and a request's own
   activity entry while it runs. No store, no process, no new kind of activity, no new protocol frame.
4. **How it is verified.** `engine/__tests__/llama/adapterDispatch.test.ts` (the real process manager start against a
   stand-in llama-server: the launch, the bodies of neutral, A, B, neutral on one child, the shared contract with the ids
   reordered as `g8`, every refusal, the slot), `adapterRegistry.test.ts` (the registry against real files),
   `engine/__tests__/dashboard/adapterRoutes.test.ts` (the gate over HTTP), three cases in `bootstrapDescriptor.test.ts`
   (the real launch plan: off changes nothing, on plans and counts, an unusable registry still starts the model).
5. **How it is disabled.** Unset `LOCALCODE_LLAMA_ADAPTERS` (or delete `adapters.yaml`) and restart the engine: the
   launch is the one of before. Removing the feature is a revert of its commit; nothing stored changes.
6. **Who maintains it.** The llama package (`engine/llama/CLAUDE.md`, "Per-request adapters"); the routes' gate is the
   dashboard package's (`engine/dashboard/CLAUDE.md`).

## How it works

**Registry and launch** (`engine/llama/adapterRegistry.ts`). `adapters.yaml` beside the model (sample:
`docs/serving/adapters.sample.yaml`) names the base it was qualified with (`base.id`, the public identity apps are
shown; `base.revision`, the upstream revision, recorded; `base.weights_file` and `base.weights_bytes`, compared with the
file served) and its adapters (`key` a versioned name, `file` under `adapters/`, `sha256`, `scale` above 0 and at most 2).
The registry as a whole is refused for bad YAML, an unknown key, another version, another weights file or size, a key
used twice or not versioned, two keys for one file, a scale or a digest that is not one, more than 16 entries, or a file
name that is not a plain relative `adapters/…gguf` (no `..`, drive, colon, comma, leading or trailing space, trailing
dot). One file is refused on its own, and the rest load, when it is missing, reached through a link or a junction, of the
wrong digest, not GGUF, not `general.type: adapter` with `adapter.type: lora`, made for another architecture, or when a
tensor it changes is not one of the base's or does not fit its shape (the base's own tensor table is read from its
header). The launch gets one `--lora <file>` a file and `--lora-init-without-apply`; never beside a global adapter
(`restartWithAdapter` keeps working, and such a launch has only its one `--lora`). The files' size joins the card floor.

**The check after a start** (`ProcessManager.verifyAdapters`). After health, the template check and the slot restore, the
manager reads `GET /lora-adapters` with its key and holds it against the registry: one native adapter for each entry, by
path and never by place, each id once, every global scale zero. Only then is there a generation: an opaque random id
bound to that child. A stop, a crash, a new start, a model switch or the idle unload retire it, and a request running
under it is cancelled. Before it, each registered file is read again and held to its size and SHA-256, because a
reload or a crash restart reuses the plan of the engine's start: a file replaced since then is no adapter.
**Whether `--lora-init-without-apply` leaves the global scales at zero is the server's to say, and is not assumed:**
the help text says so; a reading of the build's source by the independent review could not confirm it. A scale that
is not zero refuses the route, and the ids the server reported are kept either way, so CynCo's own requests name
each at zero on that server (above). Which of the two the card does is owed to the live check. A mismatch leaves the ordinary model serving and the route `unavailable`, with the reason.

**One request** (`engine/llama/adapterChat.ts`, `createAdapterService`). The strict v1 allowlist; then not ready (503),
the generation (409), the key (404, or 422 for a key the registry refused); then busy (429) when another adapted request
runs or the engine has a turn, a one-shot or a model request open; then, holding its own `request` activity: the
generation again, the slot (`GET /slots`: another app's request), and the server's adapters and global scales again (a
change retires the generation: 503, and nothing is changed back). The body is built afresh: the served model, the
messages, `max_tokens`, `temperature`, `stream: false`, the model's own thinking-off words, the schema, `cache_prompt:
false`, and `lora` naming every resident id, the chosen one at its scale and the rest at zero. Deadline 120 s (504). A
server lost while it ran, or a generation ended, is 502 and never retried. The receipt is the contract's; the model's
reasoning, the server's error text, paths and keys are never passed on. One `[adapter-chat]` log line a request: a
random id, key, generation, status, time, prompt tokens evaluated and from cache, completion tokens. No content.

**The slot.** A request through this route leaves its own state in slot 0. It is not saved as the conversation: the
periodic save and the idle unload's save skip it, so the next load restores nothing, as after a failed save (F278). The
next turn of CynCo's own makes the slot the conversation's again. llama.cpp also drops a slot's cached prompt when the
next request's adapters differ, so after an adapted request CynCo's next turn processes its whole prompt again: a cost,
measured by the live command, never assumed to be zero.

**The routes** (`engine/dashboard/server.ts`). `GET /api/models/adapters` and `POST /api/models/adapter-chat`, exact
method and path, before `/api/models`: a request with an `Origin` is refused (403); then the apps' key from a client on
this PC opens them, and nothing else does (the desk page's token and a paired device get 403, anyone else 401, as
everywhere). The key opens no other route. A body must say `application/json` and be at most 256 KiB. `GET /api/models`
shows the owner the status (`adapters`), with refused keys and why, and whether the registry on disk is the one the
launch read (`fingerprint.pendingReload`).

**What the gate does not change, and what loading adapters does change.** The apps' key already opens the model
server's own port (F328), so an app can post to `/lora-adapters` there and set a global scale. Before this change no
adapter was loaded for such a post to act on; with adapters loaded, a global scale above zero would adapt every
request that names no adapter. So CynCo's own requests name every loaded adapter at zero (`neutralLora`: the
provider's requests and the loop's side query), the adapter route refuses after such a change, and only an app's
own direct requests to the port, which name nothing, would take the changed scale: that app's doing.

## The shared contract: local adapter requests v1

As the owner's prompt gives it, implemented with these names: `GET /api/models/adapters` →
`{v, state, generation, baseId, adapters: [{key, scale}]}`; `POST /api/models/adapter-chat` with
`{v, generation, adapterKey, chat: {messages, max_tokens, temperature, stream: false, chat_template_kwargs:
{enable_thinking: false, reasoning_effort: "off"}, response_format: {type: "json_schema", json_schema: {name, strict,
schema}}}}` → the receipt `{v, generation, baseId, adapterKey, scale, content, usage}` or `{v: 1, error: {code}}` with
400 `invalid_request`, 404 `unknown_adapter`, 409 `stale_generation`, 422 `incompatible_adapter`, 429 `busy`, 502
`inference_failed`, 503 `not_ready`, 504 `deadline_exceeded`. The four examples are
`engine/__tests__/fixtures/adapter-contract-v1.json`. Implemented limits: messages system and user only, 1 to 64, each
at most 65,536 characters; `max_tokens` 1 to 4,096; temperature 0 to 2; the schema without `$ref` outside itself, `$id`,
`$anchor`, `$dynamicRef` or `$recursiveRef`, at most 32 deep and 4,096 nodes.

## How the owner turns it on, and off

1. Copy the adapters into `<models folder>/<model>/adapters/` and write `adapters.yaml` from the sample.
2. `bun --no-install scripts/cynco-adapters.mjs check <profile>`: what a launch would load or refuse, and why; starts
   nothing.
3. Between sessions (nothing running), add `set LOCALCODE_LLAMA_ADAPTERS=on` to the phone engine's launcher, or set it
   as a user variable, and restart the engine (`scripts\cynco-services.ps1 stop engine`, `start engine`). A change to the
   registry later is read at the next engine start or model switch; until then `status` says `pendingReload`.
4. `bun --no-install scripts/cynco-adapters.mjs status` (no token printed), `discover`, `chat neutral`, `chat <key>`.
5. Off: unset the variable and restart the engine. Rollback of the code: revert the commit.

## The compatibility check (Qwen4-35B-A3B, 2026-12-20)

The served file is `Qwen4-35B-A3B-uncensored-Q4_K_M.gguf` (34,861,730,528 bytes, architecture `qwen4exp`), read from its
header without loading it: 912 tensors; full attention every fourth block (`attn_q` 2048×8192, `attn_k` and `attn_v`
2048×512, `attn_output` 4096×2048); the other three blocks of four are linear attention with one fused
`attn_qkv_gate.weight` (2048×12288) and `ssm_out.weight` (4096×2048); the experts are three-dimensional
(`ffn_*_exps`), the shared expert two-dimensional (`ffn_*_shexp`). So an adapter trained with PEFT on separate
`q_proj`/`k_proj`/`v_proj` reaches the linear-attention blocks only if its conversion fuses its matrices into the
`attn_qkv_gate` shape, which is what llama.cpp issue 33843 and PR 33869 are about; an adapter whose GGUF names
`attn_q` in a linear-attention block is refused here by name ("changes blk.0.attn_q.weight, which the model does not
have"). Adapters on the experts are refused as not two-dimensional: llama.cpp's support for them was not checked, and it
is an unverified combination. The fit check is stricter than llama.cpp's own loader in three more places, on purpose for
a first rollout: `token_embd`, whose pair llama.cpp lays out the other way round, is refused; a tensor that is not one
half of a LoRA pair (a `_norm.weight` that llama.cpp would skip) refuses the file; and the base's tensor table is read
from the weights file alone, so a target that lives in a shard is refused. **Unverified:** any converter (none is installed: `convert_lora_to_gguf.py` comes with a
llama.cpp source checkout of the build's commit), and any load on the card. Train a tiny pilot (a few targets: the full
attention blocks' `attn_q`/`attn_v` and `ssm_out`), convert it with the converter of the build's own commit, run `check`,
then the live command, before training at scale. Keep the PEFT adapter apart from its GGUF, and its base revision in the
registry.

## What is shown, and what is owed

Shown by tests on the branch, against stand-ins: the arguments; the bodies of neutral, A, B, neutral on one child with no
global change; the contract's four examples; `g7` refused before inference after a restart with the ids reordered, one
rediscovery, Borin still Borin under `g8`; each refusal code; a crash and a deadline during inference; a changed global
scale; four kinds of native mismatch; the slot; the gate over HTTP; the launch with the switch off identical to before.

**Owed, on the card:** two real compatible adapters on the served base, with the engine started on the switch, between
sessions: `bun --no-install scripts/cynco-adapters.mjs acceptance <keyA> <keyB> --repeat 5 --out <file>`. It reports the
generation from start to end (no restart), every request's status and routing, the latency median and p95 by mode, and
whether answers differ between modes; the engine log's `[adapter-chat]` lines give the prompt evaluated and from cache
(the cost of a switch), and its `[llama-cpp]` start line the launch. What the model takes on the card is read at the first finished task of a load (the F268 card line in the engine log). Nothing of this has been run.

## Not covered

- An app cannot stream an adapted answer (v1 is non-streamed), and CynCo's own chats cannot pick an adapter (no internal
  caller asks for one; the same resolver would serve it).
- A registry change needs an engine start or a model switch; the idle unload's reload uses the plan of the start.
- An image LoRA, a merged character model, a control vector: other artifacts, refused.
- A character card is the game's content and never reaches the registry; the engine never chooses an adapter from words.
- The adapters' files join the card floor only for a model with a descriptor (`model.yaml`), whose launch has a placement;
  without one the floor is the weights file and 2 GiB, as before.
- The model's folder must have no comma in its path (llama-server splits a `--lora` value on commas): such a registry is
  refused as a whole. A GGUF header that asks for a value over 64 MiB is refused at once, never buffered.

## For the game's client (the integration note)

- **Version:** v1 of "local adapter requests", as above; the four examples in `engine/__tests__/fixtures/adapter-contract-v1.json`
  are the ones the client tests against. Server to server on `CYNCO_URL` (default `http://127.0.0.1:9161`), the apps' key
  in `Authorization: Bearer`, no `Origin` header, `Content-Type: application/json`, no redirects.
- **Base identity:** whatever the owner writes as `base.id` in the registry; none is written yet, so discovery answers
  `disabled` (switch off) today. Never hard-code it: take it from discovery and hold each receipt to it.
- **Keys:** none are registered yet. The fixture keys `borin.v1` and `lyra.v1` are test data.
- **Capabilities:** one non-streamed completion; system and user text messages; JSON-schema output; thinking off; no
  tools, no sampler extras, no streaming. 429 `busy` while CynCo itself is working (a turn, a scheduled task, another
  adapted request): back off and ask again. 503 `not_ready` with discovery `cold`: ask `POST /api/models/load` first
  (the existing app load), then rediscover. 409: one rediscovery and one resubmission, only for the same base, key and
  scale.
- **Pending activation:** adapters for the served base, the registry, and an engine start with
  `LOCALCODE_LLAMA_ADAPTERS=on`, all the owner's, between sessions.
- **Live proof still owed:** everything on the card (see "What is shown, and what is owed").
