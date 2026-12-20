# Picture batches on the image box, with LoRAs

Date: 2026-12-18. Status: decided by the owner the same day (three answers below); building.

## What was asked

The owner, 2026-12-17, once the chat model could see pictures itself (F334): "we can come up with a comfy UI skill, because that's going to be more useful for the image box now. If I need to create a whole bunch of images and have this box send off and manage the creation of that through the LoRa adapters, etc., I think that'll be a better experience." Then, 2026-12-18: "Start the skill".

Until now a project chat made pictures one way: an `Image` with a `prompt` in a RenderUI surface (F174), at most 18 a call, 48 waiting, on one checkpoint with a fixed sampler and no LoRA. Every picture of the GTA 6 project, on 2026-12-12 and 2026-12-16, failed with `ComfyUI did not answer` because the image box was asleep, and nothing woke it.

The owner's three answers (2026-12-18, asked once, each with a recommendation):

1. **Wake the box on demand: yes.** When a picture needs the image box and ComfyUI does not answer, the engine asks the doorman to wake it and waits up to five minutes, and again if it drops away in the middle of a batch.
2. **Which LoRAs and base model: "do some research on this and report back on the best ones for this use case".** The engine uses what is on the box (it lists checkpoints and LoRAs from ComfyUI and reads each LoRA's base model and trigger words from the file); which files to put there is the research report's, and the owner's to download (CynCo cannot write files on that PC).
3. **When a batch finishes: review it automatically.** The chat that asked starts one turn by itself, looks at the pictures and says which to keep and which to redo, with at most one redo round per batch.

## What the owner can do afterwards

In a project chat: "make 60 pictures of a robot figure for printing, three designs, with the clay-render LoRA". The chat lists what the box has, starts a batch, and answers at once with a gallery that fills in on the desk and the phone as pictures land. The owner can go on talking meanwhile. When the batch ends, the same chat looks at the pictures by itself, in contact sheets of sixteen, says which are good and which are not, and redoes the bad ones once. Every picture lands in the project's `images/` with how it was made: prompt, seed, checkpoint, sampler, steps and each LoRA with its strength.

On the board: this does not change CynCo's score on the Harness Leaderboard (nothing here is on a board run's path). It is useful to the owner for their projects.

## The viable system

The system in focus is **one batch**. One level up is the project chat that commissioned it (its purpose is the project's). One level down is one picture: a ComfyUI prompt, where recursion stops, because ComfyUI's own graph runner is the box's and not CynCo's.

| Function | What performs it |
|---|---|
| S1, the work | Each picture: a job of the image service, one ComfyUI prompt. |
| S2, coordination | The box's one line (`onBox`): one thing on the 16 GB card at a time, and a picture a person waits on in the chat goes before a batch picture. |
| S3, the batch's management | The batch runner: its count and time are said at the start, a picture lost because the box went away is tried again after a wake, and a batch is stopped when three pictures in a row fail for the same reason. |
| S3*, audit | The review turn: the chat model looks at every picture, in contact sheets, and at single ones up close. The sidecar records every parameter. |
| S4, the environment | What the box holds (checkpoints, LoRAs, the base model and trigger words each LoRA's file names), and whether the box is awake (the doorman). |
| S5, identity | The batch's name and brief, kept in its record and in every picture's prompt. |
| Algedonic | Three failures in a row stop the batch and the chat says so at once, instead of two hundred silent failures in sidecars. |

The channels between the chat and the batch: command (start, stop, resume), audit (the review's looks), environment (the models list), upward variety (the batch's status: counts, failures, the time left; never each picture), algedonic (the stop).

What would show this wrong: with the wake on, a picture fails with `did not answer` only when the doorman could not wake the box (the sidecars count them); and a batch's review names pictures by number that the owner, looking at the same gallery, agrees are the bad ones.

## The mechanism

- **LoRAs** go into the graph as a chain after its model loader: `LoraLoader` after a `CheckpointLoaderSimple` (model and clip each pass through every LoRA), `LoraLoaderModelOnly` after a `UNETLoader` or `UnetLoaderGGUF` (the model only). A graph with neither refuses them by name. A picture's key names its LoRAs and their strengths, in the order of their names, only when it has any, so every key made before is unchanged and the same LoRAs named in another order are one picture. Before the POST the job checks each LoRA is still on the server.
- **What the box holds**: `GET /models/checkpoints`, `GET /models/loras`, and each LoRA's own header through `GET /view_metadata/loras?filename=…` (the base model from `ss_base_model_version` or `modelspec.architecture`, trigger words from `modelspec.trigger_phrase` or the most frequent training tags). Kept ten minutes for a start's check; MakePictures `models` always asks the box again, so a LoRA copied there since is seen.
- **A batch** is one record, `images/batches/<id>.json`, and its pictures are ordinary jobs of the image service, behind any picture a chat surface asked for; a picture a chat asks for that a batch had queued already is moved ahead with the chat's, and a stop of that batch no longer drops it. A picture a batch asks for that is already painting for a chat or another batch is waited for and not painted twice; the batch ends when every picture it waits for has. Per batch: prompts with a number of takes each, a checkpoint, LoRAs with strengths, the size, steps, cfg, sampler and scheduler (a speed LoRA needs its own). At most 200 pictures a batch.
- **The tool** is `MakePictures` in project chats, with six actions: `models`, `start`, `status`, `stop`, `resume` and `look` (contact sheets of sixteen, shown to a model that sees). `resume` never paints a picture whose settings no longer give its key (the picture workflow or its checkpoint changed since): it says how many and to start a new batch. A CynCo skill file was not the shape: project chats load no skills (F173), and a skill would only have told the model to call a tool that did not exist.
- **The gallery** is a new RenderUI element, `Gallery` with a `batch`: the engine turns it into a grid of that batch's pictures, each filling in as it lands, live and after a reload.
- **The wake** is one GET to `LOCALCODE_COMFYUI_WAKE_URL` (the doorman's `/wake?target=image`), then a look at ComfyUI every ten seconds for up to five minutes. It is asked only of a box that may be asleep: a refused connection means the PC is up, and so does a doorman whose answer says `up`, and neither is waited for. A picture that fails because the box went away clears the trusted probe, so the next job looks again and wakes it in the middle of a batch. A Stop ends a chat's wait. Unset, nothing is woken.
- **The review** is a turn the engine starts in the chat that asked, when its batch has ended and nothing is running there; behind a running turn it waits for that turn to end; and when another chat is open, it starts when that chat is next opened. The record says reviewed only when the turn starts. A redo batch starts no review of its own, and a batch started inside a review turn is that batch's redo whatever the model says, so the engine itself bounds the turns it starts: one review, one redo.

## What it costs

A new tool, a new RenderUI element, a new variable, and a turn the engine starts by itself (a review trigger of `AGENTS.md`: autonomous action in a chat). The image box is woken more often. A batch of 200 pictures holds the box for about half an hour at ten seconds a picture.

## Not covered

The model per batch: a batch paints with the engine's one picture workflow (the built-in SDXL graph, or the operator's file), and its `checkpoint` only changes a graph with `{{checkpoint}}`. The research the owner asked for (`docs/research/2026-12-18-image-models-and-loras.md`) recommends Z-Image-Turbo first, which loads its model, text encoder and VAE apart: a built-in graph per family, chosen per batch, is the next slice, once the files and a current ComfyUI are on the box. LoRAs already follow a model loaded apart (`LoraLoaderModelOnly`).


The image box's own sleep timer is not known (it reports to no watcher); a batch longer than it is carried over by the wake and the retry, not prevented. A batch does not survive an engine restart: its pictures read `failed: interrupted`, and `resume` queues them again. Training LoRAs is not part of this.

## The independent review (2026-12-18)

A reviewer given the diff and this record as claims to check found thirteen defects; each was checked against the code and fixed in the same change, with a test that fails when the fix is taken out. The ones that changed what this record says: the wake fired only at a batch's start (a good probe cached for ten minutes vouched for a box that had gone to sleep since); a picture a chat asked for that a batch had queued waited behind every batch, and a stop of the batch failed it; a batch whose pictures were already painting for a chat ended at once and was never told; "one redo round" was only words in the review text; a batch was marked reviewed before any review started; `resume` could paint a picture under a key its settings no longer gave (F179); MakePictures ignored Stop, and the shape's new wake did too; the models list could not be refreshed for ten minutes; and the wake waited five minutes for a box that was up with ComfyUI closed. Also fixed: two jobs for one key in a narrow window, the batch record and contact sheet read less carefully than a sidecar, gallery ids that could replace the model's own elements, LoRA order and prompt whitespace changing keys, and document line references this change had moved without updating.

## How it is removed

Leave `LOCALCODE_COMFYUI_WAKE_URL` unset to stop the wakes. `MakePictures` and `Gallery` are taken out of `PROJECT_TOOL_NAMES` and the catalog; a picture asked through an `Image` is unchanged by all of this.
