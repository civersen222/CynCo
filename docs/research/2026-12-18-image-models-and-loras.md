# Update ComfyUI, then batch on Z-Image-Turbo

Make **Z-Image-Turbo** the image box's everyday batch model, but update ComfyUI first. The box's 0.26 is 23 releases behind the current 0.49.2. The compressed "int8" files that let 2026 models fit in 16 GB arrived after 0.26, and so did FLUX 3 Klein, Qwen-Image-2.1 and Krea 2. Z-Image-Turbo's int8 file is 6.20 GB, plus a 5.63 GB text encoder and a 0.34 GB VAE. It is Apache 2.0, downloads without an account and has the largest counted LoRA pool among the 2026 models (Krea 2 and FLUX 3 Klein have no published count). It has also been timed in ComfyUI on this exact card: **6.75 s a picture** in its larger bf16 form. That suggests an estimated 3–5 s, or 6–9 minutes per 100 pictures, in int8. Around it, the first round of downloads (about **38 GB**) is:

- six small Z-Image-Turbo LoRAs, one or two for each project;
- **Qwen-Image-Edit-2511** with its 4-step Lightning LoRA and a multiple-angles LoRA, in place of the box's 2509. This keeps the two GTA characters the same from picture to picture and turns robots to a three-quarter view;
- **FLUX 3 Image Klein** int8 as a second model, because Z-Image-Turbo repeats itself across seeds;
- a 4-step speed LoRA for the SDXL/Juggernaut already on the box, for 1–2 s drafts.

Speed LoRAs matter only for SDXL and the 20B Qwen models, because the 2026 models already come trained to finish in 8–16 steps. Three limits apply:

- No GTA 6 or food-photography LoRA with real adoption exists on any 2026 model.
- Almost every speed figure for the newer models is an estimate scaled from other cards, not a measurement on this one.
- Many 2026 LoRAs will show CynCo's batch tool no base model or trigger words in their file headers, so it will often fall back to other sources.

## Five downloads, about 38 GB, cover all four projects

Every picture on the image box needs three files working together:

- the **model**, the large file that does the drawing;
- a **text encoder**, a small language model that reads the prompt;
- a **VAE**, which turns the model's result into pixels.

A **LoRA** is a small add-on file, tens to hundreds of MB, that teaches a model a style, a look or a speed-up. It works only on the model family it was trained for. ComfyUI does not refuse a LoRA for the wrong model: it writes a "lora key not loaded" warning to its log and carries on as if the LoRA were not there ([ComfyUI lora.py](https://github.com/comfyanonymous/ComfyUI/blob/master/comfy/lora.py#L102)).

**int8**, **fp8** and **GGUF Q4** are compressed copies of a model. On a 40-series (Ada) card like the 4070 Ti Super, **int8 is the one to get**. It is about 1.8–2× faster than the full-size file and the closest to it in quality. The **NVFP4** files on the same download pages speed up only 50-series cards and are slower than int8 on Ada ([note.com, 2026-11-13](https://note.com/himeragi_dojin/n/ne05b1a41f58e?hl=en)). Measured on this card, a Qwen-Image picture took **145.4 s in NVFP4 against 102.2 s in NF4** ([efraingaray.com, 2026-10-15](https://efraingaray.com/en/blog/qwen-image-nvfp4-ada/)), so never download an `nvfp4` file for the image box.

The list below is in the order to fetch it. The file sizes were read from the Hugging Face Hub on 2026-12-18. The Civitai LoRAs are listed with their file names in the project section further down.

| # | What it is for | Exact file (repository path) | Size | Download |
|---|---|---|---|---|
| 0 | Prerequisite: update ComfyUI 0.26 → 0.49.x | — | — | [ComfyUI releases](https://github.com/comfyanonymous/ComfyUI/releases) |
| 1 | Everyday model for all four projects | `split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors` | 6.20 GB | [Comfy-Org/z_image_turbo](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors) |
| 1 | Its text encoder | `split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors` | 5.63 GB | [same repository](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors) |
| 1 | Its VAE | `split_files/vae/ae.safetensors` | 0.34 GB | [same repository](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors) |
| 2 | Six Z-Image-Turbo LoRAs: GTA look, film look, tilt-shift, miniature, clay, film grain | listed in the project section | 0.78 GB total | Civitai |
| 3 | Keeping characters consistent, editing, turning objects | `qwen-image-edit-2511-Q4_K_S.gguf` | 12.47 GB | [unsloth/Qwen-Image-Edit-2511-GGUF](https://huggingface.co/unsloth/Qwen-Image-Edit-2511-GGUF/resolve/main/qwen-image-edit-2511-Q4_K_S.gguf) |
| 3 | Its 4-step speed LoRA | `Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors` | 0.85 GB | [lightx2v/Qwen-Image-Edit-2511-Lightning](https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors) |
| 3 | Camera-angle LoRA (96 named angles) | `qwen-image-edit-2511-multiple-angles-lora.safetensors` | 0.30 GB | [fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA](https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA/resolve/main/qwen-image-edit-2511-multiple-angles-lora.safetensors) |
| 4 | Second model: more variety, short text, multi-reference | `diffusion_models/flux3-image-klein-int8-convrot.safetensors` | 5.83 GB | [black-forest-labs/flux-3-image-klein-comfy](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy) (gated: sign in and accept the licence) |
| 4 | Its text encoder | `text_encoders/qwen3vl_4b_int8_convrot.safetensors` | 4.86 GB | same repository |
| 4 | Its VAE | `vae/flux2-vae.safetensors` | 0.34 GB | same repository |
| 5 | 4-step drafts on the box's SDXL / Juggernaut XL | `dmd2_sdxl_4step_lora_fp16.safetensors` (non-commercial), or `sdxl_lightning_4step_lora.safetensors` / `sdxl_lightning_8step_lora.safetensors` | 0.39 GB each | [tianweiy/DMD2](https://huggingface.co/tianweiy/DMD2/resolve/main/dmd2_sdxl_4step_lora_fp16.safetensors), [ByteDance/SDXL-Lightning](https://huggingface.co/ByteDance/SDXL-Lightning/resolve/main/sdxl_lightning_4step_lora.safetensors) |

**The update comes first because almost everything else depends on it.**

- **The version gap.** ComfyUI's own changelog dates 0.26.0 to 23–25 June 2026, not November, and lists v0.49.2 on 16 December 2026 ([ComfyUI changelog](https://docs.comfy.org/changelog.md)).
- **int8 files.** Native support for the int8 "ConvRot" files reportedly arrived in 0.27.0. That claim comes from one secondary source and was not checked against the release notes ([note.com](https://note.com/hirorohi03/n/n047a8c5f7f8b?hl=en)).
- **LoRAs on the new models.** The current LoRA code has key-mapping rules for Flux3, Krea2 and MOSSImage ([ComfyUI lora.py](https://github.com/comfyanonymous/ComfyUI/blob/master/comfy/lora.py)). Without such a rule, a LoRA for one of these models is ignored in the same silent way as a LoRA for the wrong model.
- **Version the published timings used.** The October 2026 ComfyUI timings on this card ran 0.41.3 ([efraingaray.com](https://efraingaray.com/en/blog/comfyui-vs-forge-16gb/)).

On 0.26, the fallback for Z-Image-Turbo is its 12.31 GB bf16 file, which is the one measured at 6.75 s. Two risks come with the update:

- No source tested it against the box's Hunyuan3D 2.1 and BiRefNet custom nodes, so check both after updating.
- Since March 2026 ComfyUI manages VRAM dynamically by default. One open issue reports every prompt reloading the models, about 8× slower, on a 16 GB Windows card whose model files were **symbolic links**. Keep model files as real files or junctions ([ComfyUI #14276](https://github.com/Comfy-Org/ComfyUI/issues/14276)).

**Why the rest come in that order:**

- **Z-Image-Turbo** serves all four projects alone.
- **The LoRAs** are small and give each project its look.
- **Qwen-Image-Edit-2511** is a straight upgrade of a model family the box already runs. The Q4_K_S file matches the quantization level of the 2509 file that already fits. Comfy lists better identity preservation and "high-fidelity fusion of multiple person images into coherent group shots" as gains over 2509 ([docs.comfy.org](https://docs.comfy.org/tutorials/image/qwen/qwen-image-edit-2511)). It should run on the Qwen2.5-VL-7B text encoder the box's 2509 setup already uses. That pairing comes from general knowledge, so check it in the official 2511 template. If the encoder is missing, `qwen_2.5_vl_7b_fp8_scaled.safetensors` is 9.38 GB in [Comfy-Org/Qwen-Image_ComfyUI](https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI).
- **FLUX 3 Klein** comes fourth because it needs a Hugging Face account and has few community LoRAs yet.
- **The SDXL speed LoRA** is a cheap way to keep the old checkpoint useful for fast drafts.

## Z-Image-Turbo beats the newer 2026 models on this card

The picture changed in the second half of 2026. FLUX 3 Image Klein, Qwen-Image-2.1, Krea 2, MOSS-Image, MiniMax-H3-Image and Ideogram 4.6 dev all came out between June and December. For a 16 GB card the practical field is the **5–7 billion-parameter models**, whose int8 files are 5.4–7.3 GB. Each also needs a 4–9B text encoder, which ComfyUI moves out to system RAM after reading the prompt ([runaihome, 2026-08-26](https://runaihome.com/blog/z-image-turbo-16gb-vram-home-lab-image-gen-2026/)).

| Model | Out | Files that fit 16 GB (model + encoder + VAE) | Licence | LoRA pool | Role on the box |
|---|---|---|---|---|---|
| **Z-Image-Turbo** (6.2B) | Nov 2025, updated Jan 2026 | 6.20 + 5.63 + 0.34 GB | Apache 2.0, no account | Civitai "8K+" | **First: everyday batches** |
| **FLUX 3 Image Klein** (5.6B) | 15 Oct 2026 | 5.83 + 4.86 + 0.34 GB | FLUX Kommunity, gated | very few yet | **Second: variety, references** |
| **Qwen-Image-Edit-2511** (20B) | Dec 2025 | GGUF Q4_K_S 12.47 GB + Qwen2.5-VL-7B encoder | Apache 2.0 | Lightning, angles, turnaround LoRAs | **Editing and consistency** |
| Qwen-Image-2.1-Turbo (7.1B) | Sep–Oct 2026 | 7.26 + 6.31 (w4a8) + 0.68 GB | Qwen Research License | "1K+" Qwen, older ones likely incompatible | Later: lettering, transparent cut-outs |
| Krea 2 Turbo (12.8B) | Jun 2026 | 13.14 (fp8) + 5.24 + 0.25 GB | Krea 2 Community, gated | many new style LoRAs, 9 official | Later, after a speed test |
| FLUX.2 Klein 4B | Jan 2026 | 7.75 + 3.85 + 0.34 GB | Apache 2.0 | some | Fallback for faces (PuLID) and product cut-outs |
| MOSS-Image / Kromoss (5.1B) | Oct–Dec 2026 | 5.41 + 7.34 + 0.34 GB | Apache 2.0 | few | Watch |
| SDXL base / Juggernaut XL | 2023 on | on the box | — | SDXL "40K+", Illustrious "209K+" | Fast drafts only |
| MiniMax-H3, Ideogram 4.6 dev, FLUX.2 dev | 2026 | 14–21 GB smallest usable | various | — | Too big for this card |

Sources for the table: [Comfy-Org/z_image_turbo](https://huggingface.co/Comfy-Org/z_image_turbo), [black-forest-labs/flux-3-image-klein-comfy](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy), [Comfy-Org/Qwen-Image-2.1](https://huggingface.co/Comfy-Org/Qwen-Image-2.1), [Comfy-Org/Krea-2](https://huggingface.co/Comfy-Org/Krea-2), [Comfy-Org/MOSS-Image](https://huggingface.co/Comfy-Org/MOSS-Image), [Comfy-Org/Flux-2-Klein-4B](https://huggingface.co/Comfy-Org/Flux-2-Klein-4B), [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image), [Ideogram-4.6-dev](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev), [Civitai Z-Image ecosystem](https://civitai.com/ecosystems/z-image), [Civitai Illustrious ecosystem](https://civitai.com/ecosystems/illustrious).

**Z-Image-Turbo wins on four counts at once:**

- **Fit.** Its int8 file fits whole in VRAM, unlike the bf16 file that was timed.
- **Licence.** It is Apache 2.0 and needs no account.
- **Tested speed.** It is the only one of the recommended models timed in ComfyUI on a 4070 Ti Super. Qwen-Image-2.1 was timed on this card too, but outside ComfyUI or in a 4-bit format.
- **LoRAs.** It has the biggest counted 2026 LoRA pool, and almost every LoRA picked below has a Z-Image-Turbo version.

Its makers claim it matches leading models in **8 steps** and fits "within 16G VRAM consumer devices". Their own table also rates its **diversity "Low"** ([Tongyi-MAI/Z-Image-Turbo](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo)). For batches that weakness is real: 100 pictures from one prompt with different seeds will look alike, so the batch has to vary the prompts.

**FLUX 3 Image Klein** is the counterweight:

- **Variety.** In a 428-render comparison it "varies pose and framing across seeds" and was more literal on details and short text ([stuubzzz.studio, Oct 2026](https://stuubzzz.studio/blog/flux-3-klein-vs-qwen-image-2-1-comfyui/)).
- **Speed and size.** Black Forest Labs gives **8.9 s per 1-megapixel picture on the slower, 12 GB RTX 4070** with the int8 build at 16 steps, which runs in "as little as 8 GB VRAM" ([BFL blog](https://bfl.ai/blog/flux-3-image-klein)).
- **References.** Its ComfyUI repository ships official multi-image workflows (`flux3_klein_int8_mi2i.json`), so it can also take reference pictures ([HF repository, read 2026-12-18](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy)).
- **The catch.** Its LoRA scene barely exists: one "Flux.3" LoRA had 59 downloads in Civitai's monthly filter. No independent quality comparison against Z-Image-Turbo was found.

**Why the other 2026 models wait:**

- **Qwen-Image-2.1-Turbo** has the only measured text-rendering advantage on this card: **13 of 18 requested texts exact against 7 of 18 for FLUX.1-dev**, at 8.4 s a picture ([efraingaray.com, 2026-10-10](https://efraingaray.com/en/blog/qwen-image-vs-flux/)). It can also produce pictures with a transparent background directly ([Qwen-Image-2.1 card](https://huggingface.co/Qwen/Qwen-Image-2.1)). Three things hold it back: it repeats the same frame across seeds, its licence is research-only, and the box already has BiRefNet to cut out backgrounds.
- **Krea 2 Turbo** is where many new style LoRAs ship first. But its smallest usable file (13.14 GB fp8) leaves about 2.5 GB for working memory, and nobody has timed it on a 40-series card. It is worth a measured trial, not a first download.
- **MiniMax-H3-Image and Ideogram 4.6 dev** are 24 GB-class models. Ideogram's own card says its fp8 and nf4 bundles "fit on a single 24 GB GPU" ([Ideogram-4.6-dev](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev)).

**Why the older models step back:**

- **FLUX.1-dev with one LoRA took 61 s a picture** on this card ([efraingaray.com](https://efraingaray.com/en/blog/qwen-image-vs-flux/)). It is not worth adding for any of the four projects.
- **SDXL** keeps the biggest LoRA catalogue, but most of it is anime (Illustrious, Pony) and its GTA and food LoRAs date from 2023–2024. Its role on the box is speed.

## A hundred pictures take 3 to 15 minutes, mostly by estimate

Only a handful of numbers were measured on an RTX 4070 Ti Super. Almost all come from one blogger in October 2026, on ComfyUI 0.41.3 or in diffusers, not on the box's 0.26. The table marks which numbers are measured and which are scaled estimates. "100 pictures" means 100 times the per-picture time plus one model load at the start. The measured cold starts were 10–23 s for SDXL, 24–29 s for Z-Image and 100–121 s for the 20B Qwen ([efraingaray.com, 2026-10-18](https://efraingaray.com/en/blog/comfyui-vs-forge-16gb/)).

| Pipeline on the 4070 Ti Super, 1024×1024 unless noted | Per picture | 100 pictures | Measured or estimated |
|---|---|---|---|
| SDXL base, 30 steps, CFG 7 | **6.71 s** | ~11.5 min | Measured, ComfyUI 0.41.3, 2026-10-18 |
| SDXL / Juggernaut + DMD2 or Lightning, 4 steps | ~1.2–1.5 s | ~2.5–3 min | Estimate (≈0.2 s per step from the row above) |
| SDXL + Lightning 8 steps | ~2.0–2.4 s | ~4 min | Estimate |
| Z-Image-Turbo bf16, 8 steps | **6.75 s** | ~11.7 min | Measured, same run; the model did not fully fit in VRAM |
| **Z-Image-Turbo int8, 8 steps** | ~3–5 s | ~6–9 min | Estimate (fits whole in VRAM) |
| FLUX 3 Klein int8, 16 steps | ≤8.9 s | ≤~15 min | Vendor figure for the slower RTX 4070 |
| FLUX 3 Klein int8, 8 steps | ~4–5 s | ~7–9 min | Estimate from the 5090's 16-to-8-step ratio |
| Qwen-Image-2.1-Turbo, 8 steps | **8.4 s** (NF4, 1344×768, diffusers); ~5–7 s int8 | ~9–14 min | NF4 measured 2026-10-10; int8 estimate |
| Qwen-Image-Edit-2511 Q4 + Lightning, 4 steps | ~10–20 s | ~17–35 min | Estimate; edits with reference pictures were never timed |
| Qwen-Image-2512 (20B) fp8, 20 steps, 1328² | **75.7 s** | ~2 h 8 min | Measured |
| FLUX.1-dev Q6_K + 1 LoRA, 30 steps, 1344×768 | **61 s** | ~1 h 42 min | Measured (diffusers) |
| Krea 2 Turbo fp8, 8 steps | no figure anywhere | — | Unmeasured |

Sources: [efraingaray.com ComfyUI vs Forge](https://efraingaray.com/en/blog/comfyui-vs-forge-16gb/), [efraingaray.com Qwen vs FLUX](https://efraingaray.com/en/blog/qwen-image-vs-flux/), [BFL blog](https://bfl.ai/blog/flux-3-image-klein), [stuubzzz.studio](https://stuubzzz.studio/blog/flux-3-klein-vs-qwen-image-2-1-comfyui/). Qwen-Image-2.1 in a faster 4-bit "Nunchaku" format measured 15.5 s at 25 steps on this card ([mesmer.tools](https://mesmer.tools/benchmarks/qwen-image-2-1)), which supports the 5–7 s estimate for 8 steps.

**When a speed-up LoRA earns its place:**

- **SDXL: yes.** The **DMD2 4-step LoRA** is the community default for fine-tunes like Juggernaut and for stacking with style LoRAs: lcm sampler, CFG 1 to about 2.5, strength about 1, "smaller for community models" ([DMD2 card](https://huggingface.co/tianweiy/DMD2); [Civitai DMD2](https://civitai.com/models/1850983/dmd2-or-1-cfg-scale-or-fewer-steps-or-sdxl-or-pony-or-illustrious)). One test measured **1.94 s at 8 DMD2 steps against 5.57 s for 28 normal steps**, on an unnamed GPU ([note.com](https://note.com/kazu_fuwa/n/na0500767362c?hl=en)). DMD2 is licensed CC-BY-NC-4.0 (non-commercial). **SDXL-Lightning** is the alternative without that restriction: Euler with sgm_uniform, using the file that matches the step count ([SDXL-Lightning card](https://huggingface.co/ByteDance/SDXL-Lightning)).
- **20B Qwen models: yes.** Lightning cuts Edit-2511 from 40 steps at CFG 4 to **4 steps at CFG 1** ([docs.comfy.org](https://docs.comfy.org/tutorials/image/qwen/qwen-image-edit-2511)).
- **Z-Image-Turbo, FLUX 3 Klein, Qwen-2.1-Turbo: no.** These are already "Turbo" versions trained for few steps. Caching tricks such as TeaCache have little left to skip at 8 steps; that is an inference, untested.

**Settings matter more than any add-on.** Nearly all of these run at **CFG 1**, which halves the work per step but also means **negative prompts do nothing**. Raising Z-Image-Turbo's CFG to 8 "burns the image" ([tenitsky.com](https://tenitsky.com/guides/z-image-thousands-of-images/)), and FLUX 3 Klein's output "changed noticeably" at 4 steps ([stuubzzz.studio](https://stuubzzz.studio/blog/flux-3-klein-vs-qwen-image-2-1-comfyui/)).

| Model | Steps | CFG | Sampler |
|---|---|---|---|
| Z-Image-Turbo | 8 | 1 | res_multistep, shift 3 (the measured run); euler/simple also used |
| FLUX 3 Image Klein | 16 (8 usable) | 1 (the reference code refuses others) | euler, from the official workflow |
| Qwen-Image-Edit-2511 + Lightning | 4 | 1 | official template |
| SDXL + DMD2 | 4–8 | 1–2.5 | lcm + sgm_uniform |
| SDXL + Lightning | match the file (4 or 8) | 1 | euler + sgm_uniform |

## Each project gets its own LoRAs and prompts

All LoRA facts below were read from Civitai's public API on 2026-12-18: file names, sizes, trigger words, download counts and the authors' suggested strengths. A trigger word is the word or phrase the LoRA's author says to put in the prompt to switch the LoRA's effect on. "dl" is the download count.

### GTA previz: style LoRAs exist, but the GTA 6 ones are on old models

No GTA-style LoRA is popular in absolute terms; the best have 1–3 thousand downloads. The only LoRAs aimed at **GTA 6 key art** are for FLUX.1-dev, which costs a minute a picture on this card, or for NoobAI/Illustrious anime models. The best known is `aidmaGTA6-FLUX-v0.2.safetensors`, 73.1 MB, 2,205 dl, from May 2025 ([Civitai 688840](https://civitai.com/models/688840?modelVersionId=1775782)).

On Z-Image there are four usable LoRAs:

- **GTA San Andreas loading-screen** style, the closest well-rated substitute. Its look is a 2000s poster, not GTA 6.
- **GTAV artstyle**.
- **GTA "cinematic + artwork"**, trained on Z-Image Base. LoRAs trained on Base work on Turbo, sometimes at a higher strength ([comfyui-wiki](https://comfyui-wiki.com/en/news/2026-01-28-alibaba-z-image-base-release)).
- **Cinematic Shot**, the most adopted film-still LoRA. Its author notes the base model already "does great cinematic shots".

| LoRA (Z-Image) | Exact file | Size | Trigger / start of prompt | Strength (author) | Link |
|---|---|---|---|---|---|
| **GTA San Andreas posters/loadscreens v1.2** (first download) | `GTA_SA_Style-z-imagev2-460-4.safetensors` | 133.7 MB | `gta_sa_style. Digital illustration of a` | 0.7–0.9, "best results with 0.8 and Euler"; 1.1+ alongside a character LoRA | [Civitai 974189](https://civitai.com/models/974189?modelVersionId=2747515) |
| **Cinematic Shot** (first download) | `zy_CinematicShot_zit.safetensors` | 162.2 MB | none; "cinematic, cinematic still image" helps | not stated; 65,609 dl | [Civitai 432586](https://civitai.com/models/432586) |
| GTAV artstyle | `GTA_Z_v1.safetensors` | 162.2 MB | `GTA` | not stated | [Civitai 1891318](https://civitai.com/models/1891318?modelVersionId=2513561) |
| GTA Cinematic + Artwork (Base-trained) | `GTA style zib v1.safetensors` | 162.2 MB | `cinematic`, `GTA style` | "lower or rise weight" | [Civitai 558832](https://civitai.com/models/558832?modelVersionId=3070799) |
| Facial Expressions, for acting beats | `facial expression style v2.1.safetensors` | 162.2 MB | `cinematic style`, `worried`, `surprised`… | not stated; 24,632 dl | [Civitai 541620](https://civitai.com/models/541620) |

A batch should carry **at most one style LoRA plus one utility LoRA**. Authors of detail and style LoRAs advise lowering weights when combining.

The fal multiple-angles LoRA in the download list has a second use for a cutscene previz: shot coverage. Its prompt format is `<sks> [azimuth] [elevation] [distance]`, for example `<sks> back view low-angle shot wide shot`, over 96 named camera positions ([fal LoRA card](https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA)). It was trained on 3D renders. Whether it keeps a person's face through a camera move is untested.

### The two characters stay consistent through reference pictures, not LoRAs

No LoRA of GTA 6's Lucia or Jason exists on Civitai, and Civitai bans real-person likeness LoRAs on both its sites ([spicyapi.ai, 2026-10](https://spicyapi.ai/blog/civitai-alternatives)). In December 2026 the supported way to keep a character the same across many pictures is an **edit model fed reference pictures**. The old SDXL identity add-ons are no longer the route: IP-Adapter FaceID's ComfyUI node has been "maintenance only" since April 2025 ([cubiq/ComfyUI_IPAdapter_plus](https://github.com/cubiq/ComfyUI_IPAdapter_plus)).

The recipe, in order:

1. Make one clean, full-body reference picture of each character with Z-Image-Turbo.
2. Generate each two-person frame with **Qwen-Image-Edit-2511**, feeding both references and a scene prompt. Its official templates take two input pictures ([docs.comfy.org](https://docs.comfy.org/tutorials/image/qwen/qwen-image-edit-2511)). One unconfirmed community report says three or more references stay stable only at Lightning settings.
3. Use **FLUX 3 Klein's multi-image workflow** as the faster alternative for single-character frames. Nobody has measured how well it keeps identity.
4. If faces drift, add **PuLID-Flux2** on FLUX.2 Klein 4B. It is face-only, recommended at about 1.4 strength, and needs InsightFace and EVA-CLIP downloads ([comfy.icu](https://comfy.icu/extension/iFayens__ComfyUI-PuLID-Flux2)).

Krea 2's official reference workflow transfers style and mood, not identity ([docs.comfy.org Krea 2](https://docs.comfy.org/tutorials/image/krea/krea-2)).

The strongest long-term option is a **character LoRA trained on Z-Image Base**. A 12–16 GB setup uses fp8, rank 16 and 512–768 px ([RunComfy guide](https://www.runcomfy.com/trainer/ai-toolkit/z-image-base-lora-training)). One report puts 2,000 steps at 1–2 hours on an unstated GPU ([Z-Image issue 36](https://github.com/Tongyi-MAI/Z-Image/issues/36)), so expect roughly 2–4 hours on this card. That figure is extrapolated, and the run holds the card the whole time.

### Diorama: miniature looks are covered, garden layouts are not

The front yard needs two kinds of picture, and only one has LoRAs:

- **What it will look like as a miniature.** This is well covered on 2026 models.
- **Garden layouts and plants.** No layout LoRA with real adoption exists; the ones found have under 200 downloads ([Civitai API, "landscaping"](https://civitai.com/api/v1/models?types=LORA&query=landscaping)). Prompt the base model instead, for example "top-down garden plan, front yard with flagstone path…".

| LoRA (Z-Image) | Exact file | Size | Trigger | Notes | Link |
|---|---|---|---|---|---|
| **V67 Tilt-Shift and Diorama** (first download) | `V67_Tilt-Shift_and_Diorama_zimageturbo_3424558_epoch_1.safetensors` | 162.2 MB | none listed for this version (others use "tilt-shift, miniature effect, selective focus, diorama blur…") | author's FLUX advice 0.6–0.8; Oct 2026; selling allowed | [Civitai 2560633](https://civitai.com/models/2560633?modelVersionId=3385333) |
| **Handpainted Miniature** (first download) | `Handpainted Miniature Z-Image.safetensors` | 162.2 MB | `Handpainted Miniature` | painted scale-model surfaces | [Civitai 685433](https://civitai.com/models/685433?modelVersionId=3084509) |
| Isometric Diorama (Krea 2 only, for later) | `Isometric_Diorama_Krea2.safetensors` | 218.0 MB | `isometric_diorama` | strength 1.0 | [Civitai 2786400](https://civitai.com/models/2786400?modelVersionId=3139463) |

Avoid the similarly named "Z Image DIORAMA" (loonalone), which makes paper cut-outs composited into real scenes, not scale models ([Civitai 2318236](https://civitai.com/models/2318236?modelVersionId=2608073)).

### Robots and creatures: render cleanly, cut out, then turn

The image box already holds BiRefNet for cutting out backgrounds, so the chain for a figure headed to Hunyuan3D 2.1 is short:

1. **Generate** on Z-Image-Turbo with a plain prompt such as "full body, front three-quarter view, centered, plain light grey background".
2. **Cut out** the subject with BiRefNet.
3. **Turn it** if the angle is wrong: Qwen-Image-Edit-2511 with the multiple-angles LoRA, prompted `<sks> front-left quarter view eye-level shot medium shot`. That LoRA is Apache 2.0 and has 118,390 Hub downloads ([fal](https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA)).

For a sculpted look, use one of the clay LoRAs:

- **ClayAnimationRedmond:** `[ZImage.Turbo]ClayAnimation_Redmond.safetensors`, 81.2 MB, triggers `Clay animation` and `Clay` ([Civitai 143769](https://civitai.com/models/143769?modelVersionId=2717100)).
- **British Claymation:** `claymation_000000384.safetensors`, 40.6 MB, prompt "A claymation scene of…" ([Civitai 2294777](https://civitai.com/models/2294777?modelVersionId=2689803)).

Three tempting LoRAs are worse fits than they look:

- **Turnaround and character-sheet LoRAs** put several views in one picture. "Character Design Sheet" is the most adopted, at 104,952 dl ([Civitai 100435](https://civitai.com/models/100435?modelVersionId=2500612)). These sheets suit design work, but they are not the single subject an image-to-3D model takes unless they are cut apart (untested).
- **Octane Render** has a Z-Image version, but its author says it "leans toward close-up portraits" ([Civitai 1883576](https://civitai.com/models/1883576)).
- **3D Render Style** (`3d render of`, 0.7–1) has no Z-Image version, only Krea 2 ([Civitai 742211](https://civitai.com/models/742211?modelVersionId=3392854)).

Qwen-Image-2.1's built-in transparent-background output could skip the cut-out step entirely, but nobody has confirmed that ComfyUI's nodes pass the transparency through.

### Cooking: no food LoRA worth having on a 2026 model

Food-photography LoRAs are a thin niche. The rated ones are on FLUX.1-dev (2024–2025), for example "Delicious Food" (`1qqq`, 0.8–1) ([Civitai 733117](https://civitai.com/models/733117?modelVersionId=819810)), plus one SDXL "Food Photography – Dark" ([Civitai 348067](https://civitai.com/models/348067?modelVersionId=389408)). Searches on Krea 2 and Z-Image turned up uniforms, anime and "kawaii food art", not photography.

Use Z-Image-Turbo alone with a photographer's prompt ("overhead shot, natural window light, shallow depth of field, ceramic plate, linen"). Add **GrainScape** for film texture: `grainscape_zimage.safetensors`, 81.2 MB, no trigger, 0.85–0.9, 31,753 dl, selling allowed ([Civitai 1332651](https://civitai.com/models/1332651)).

## Licences allow private use; GTA pictures should stay private

For pictures made for the owner's own projects, **every licence below permits the use**. The differences matter only if pictures or models are sold or hosted for others.

| File | Licence | Account to download | Selling pictures |
|---|---|---|---|
| Z-Image-Turbo / Base | Apache 2.0 | no | allowed |
| Qwen-Image-Edit-2511, fal angles LoRA | Apache 2.0 | no | allowed |
| FLUX 3 Image Klein | FLUX Kommunity License v1.0 | yes, accept terms (a token for automated download) | allowed under US$5M annual revenue |
| FLUX.2 Klein 4B / MOSS-Image / Kromoss | Apache 2.0 | no | allowed |
| Krea 2 | Krea 2 Community License | yes | allowed under US$1M trailing revenue |
| Qwen-Image-2.1 / Turbo | Qwen Research License | no | research use; commercial needs an agreement (secondary sources) |
| DMD2 SDXL LoRA | CC-BY-NC-4.0 | no | not allowed |
| Each Civitai LoRA | the uploader's flags | sometimes | GTA SA: "Image, RentCivit, Rent"; GrainScape and V67: also "Sell" |

Sources: [Z-Image-Turbo](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo), [Qwen-Image-Edit-2511](https://hf.co/Qwen/Qwen-Image-Edit-2511), [FLUX 3 Klein card](https://huggingface.co/black-forest-labs/flux-3-image-klein), [Krea 2 licensing](https://krea.ai/krea-2-licensing), [Qwen-Image-2.1 card](https://huggingface.co/Qwen/Qwen-Image-2.1), [DMD2](https://huggingface.co/tianweiy/DMD2), [MOSS-Image-SFT](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT).

The legal exposure in this project is not any model licence: it is GTA itself. LoRAs that copy Rockstar's art style, and pictures of GTA 6's characters, are fan derivatives of Take-Two's property. No LoRA licence clears that, so private previz is fine and publishing is not. GTA 6's leads are officially **Jason Duval and Lucia Caminos** ([GamesRadar](https://www.gamesradar.com/games/grand-theft-auto/gta-6s-lucia-and-jason-get-full-names-and-backstories-as-trailer-2-drops-and-rockstar-shares-loads-more-details-about-its-protagonists)). If the project's male lead ("Nate") is the owner's own character, that is the lower-risk path.

## The batch tool will meet silent LoRAs and a sleeping box

CynCo's batch tool reads each LoRA's base model and trigger words from its file header, through ComfyUI's `GET /view_metadata/loras`. That route returns the header's metadata block, or a bare 404 for any of five reasons, including a header over 1 MiB ([ComfyUI server.py](https://github.com/comfyanonymous/ComfyUI/blob/master/server.py#L753)). Expect it to come back empty or wrong more often for 2026 LoRAs, for three reasons:

- **Architecture names.** The kohya trainer's list of names, read in December 2026, covers SDXL, FLUX.1, Chroma, Lumina 2, Hunyuan Image 2.1 and MOSS-Image base. It does not include Z-Image, Krea 2, FLUX.2/3 Klein or Qwen ([sai_model_spec.py](https://github.com/kohya-ss/sd-scripts/blob/main/library/sai_model_spec.py#L70)).
- **Trigger words live on Civitai, not in the file.** Civitai's trigger words are the uploader's entries on the website. In a sample of 1,772 LoRA versions taken for this research, only **72% of 2026-model versions and 47% of Qwen versions** list any trigger at all. Some "triggers" are whole 40-word prompts ([Civitai API](https://civitai.com/api/v1/models?types=LORA&sort=Most%20Downloaded)).
- **A wrong answer is invisible.** A LoRA for the wrong model loads without error and changes nothing.

Civitai's public `GET /api/v1/model-versions/by-hash/{sha256}` returns `baseModel` and `trainedWords` for a known file ([Civitai API docs](https://developer.civitai.com/site/reference/model-versions.md)). **This research did not open the headers of the files recommended here**, so the trigger words in the tables above are the reliable record for them.

Two cautions apply to the model formats:

- **GGUF and LoRAs.** LoRAs on GGUF models are "experimental" ([ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF)). One custom Krea 2 GGUF format silently ignored a style LoRA ([HF discussion](https://huggingface.co/molbal/krea2-gguf/discussions/2)). The box's existing Qwen-Edit GGUF plus Lightning setup shows the standard Q4 path works.
- **Nunchaku 4-bit files.** These offer more speed on 40-series cards, but they load through their own loader nodes. The batch tool as described (UNETLoader or UnetLoaderGGUF) would not drive them. That is an inference from the tool's description.

Three habits keep a long batch fast:

- **Memory.** The 16 GB card must hold nothing else during a batch. ComfyUI already keeps about 700 MiB in reserve on a 16 GB Windows card ([model_management.py](https://github.com/comfyanonymous/ComfyUI/blob/master/comfy/model_management.py#L874)), and an 8B vision model left loaded in Ollama will push the model into streaming from system RAM. Under dynamic VRAM that shows up as slower pictures, not as a crash ([Comfy blog](https://blog.comfy.org/p/dynamic-vram-in-comfyui-saving-local)).
- **One prompt per picture.** Send each picture as its own prompt with its own seed. ComfyUI's cache returned a repeated prompt and seed in 0.05 s ([efraingaray.com](https://efraingaray.com/en/blog/comfyui-vs-forge-16gb/)).
- **Order.** Sort the batch by model, then by LoRA set, so loads and LoRA patches happen once.

The box can still fall asleep mid-batch. GPU work does not keep Windows awake: Microsoft's documentation lists "disk or CPU activity and video display" among activities the idle timer does not detect ([SetThreadExecutionState](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setthreadexecutionstate)). ComfyUI has no keep-awake code of its own, and its queue lives in memory only, so a restart loses every pending job ([ComfyUI execution.py](https://github.com/comfyanonymous/ComfyUI/blob/master/execution.py#L1416)). A wake knock therefore starts a batch but does not guarantee it finishes. Something on the image box must hold a "system required" request while ComfyUI's queue has work.

## Conclusion

The limit on the image box is its software version more than its card. The 2026 models were packaged for 16 GB cards: int8 files of 5–7 GB that ComfyUI 0.26 reportedly cannot load (or, for the newest models, cannot run at all), leaving only their slower full-size form. The one update unlocks a model that is roughly as fast per picture as SDXL at 30 steps and far stronger, plus a LoRA scene that has largely moved off SDXL and FLUX.1. Character consistency, the hard part of a two-person cutscene, has also changed: it is now a reference-picture editing job, which makes the Qwen-Image-Edit-2511 swap worth more than any character LoRA the owner could download.

The weakest part of this recommendation is speed. On a 4070 Ti Super, only SDXL, bf16 Z-Image-Turbo, FLUX.1-dev and some Qwen models in other formats were timed. Every per-100 figure for the recommended int8 setup is an estimate. The box can settle this itself: a 10-picture run of each new model after the update gives real seconds per picture, and that is the number to plan batches with. The same caution applies to LoRA metadata. File headers will often be silent on 2026 LoRAs, so the base model and trigger words recorded at download time are worth more than anything the header reader finds later.
