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

- **LoRAs** go into the built-in graph as a chain of `LoraLoader` nodes after the checkpoint (model and clip each pass through every LoRA). A picture's key names its LoRAs and their strengths, only when it has any, so every key made before is unchanged. LoRAs need a graph with a `CheckpointLoaderSimple`: the edit and outline graphs have none and refuse them by name. Before the POST the job checks each LoRA is still on the server.
- **What the box holds**: `GET /models/checkpoints`, `GET /models/loras`, and each LoRA's own header through `GET /view_metadata/loras?filename=…` (the base model from `ss_base_model_version` or `modelspec.architecture`, trigger words from `modelspec.trigger_phrase` or the most frequent training tags). Cached for ten minutes.
- **A batch** is one record, `images/batches/<id>.json`, and its pictures are ordinary jobs of the image service, behind any picture a chat surface asked for. Per batch: prompts with a number of takes each, a checkpoint, LoRAs with strengths, the size, steps, cfg, sampler and scheduler (a speed LoRA needs its own). At most 200 pictures a batch.
- **The tool** is `MakePictures` in project chats, with five actions: `models`, `start`, `status`, `stop` and `look` (contact sheets of sixteen, shown to a model that sees). A CynCo skill file was not the shape: project chats load no skills (F173), and a skill would only have told the model to call a tool that did not exist.
- **The gallery** is a new RenderUI element, `Gallery` with a `batch`: the engine turns it into a grid of that batch's pictures, each filling in as it lands, live and after a reload.
- **The wake** is one GET to `LOCALCODE_COMFYUI_WAKE_URL` (the doorman's `/wake?target=image`), then a look at ComfyUI every ten seconds for up to five minutes. Unset, nothing is woken.
- **The review** is a turn the engine starts in the chat that asked, when its batch has ended and nothing is running there; behind a running turn it waits for that turn to end. A redo batch starts no review of its own.

## What it costs

A new tool, a new RenderUI element, a new variable, and a turn the engine starts by itself (a review trigger of `AGENTS.md`: autonomous action in a chat). The image box is woken more often. A batch of 200 pictures holds the box for about half an hour at ten seconds a picture.

## Not covered

The model per batch: a batch paints with the engine's one picture workflow (the built-in SDXL graph, or the operator's file), and its `checkpoint` only changes a graph with `{{checkpoint}}`. The research the owner asked for (`docs/research/2026-12-18-image-models-and-loras.md`) recommends Z-Image-Turbo first, which loads its model, text encoder and VAE apart: a built-in graph per family, chosen per batch, is the next slice, once the files and a current ComfyUI are on the box. LoRAs already follow a model loaded apart (`LoraLoaderModelOnly`).


The image box's own sleep timer is not known (it reports to no watcher); a batch longer than it is carried over by the wake and the retry, not prevented. A batch does not survive an engine restart: its pictures read `failed: interrupted`, and `resume` queues them again. Training LoRAs is not part of this.

## How it is removed

Leave `LOCALCODE_COMFYUI_WAKE_URL` unset to stop the wakes. `MakePictures` and `Gallery` are taken out of `PROJECT_TOOL_NAMES` and the catalog; a picture asked through an `Image` is unchanged by all of this.
