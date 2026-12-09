# dsh-photo-organizer

<img src="assets/icon-180.png" width="88" align="right" alt="dsh-photo-organizer icon">

**English** · [简体中文](README.zh-CN.md)

Give a photo folder to the chat and let the plugin do the work: a local VLM reads each
picture, then the files are physically sorted into category folders.
**One sentence in, one line out** — the chat model spends one tool call worth of tokens,
while all the vision work happens on your own machine.

```
you: tidy up D:\Photos\2024-trip
it : ✅ sorted D:\Photos\2024-trip · 1284 files · 96.4s · ollama:qwen3-vl:4b-instruct · 1284 calls, 160ms each
     人物 412 · 风景 388 · 美食 96 · 动物 44 · 建筑 132 · 文档 76 · 活动 88 · 物品 20 · 其他 28
     duplicates 12 (similar 3) → 重复/
     undo: photo_organize(dir:"D:\Photos\2024-trip", undo:true)
```

(Category folder names are localized — Chinese by default; set `language` in the config.)

## Install

```bash
dsh plugin --profile <your-profile> add https://github.com/XQXZ1028/dsh-photo-organizer/releases/latest/download/dsh-photo-organizer.tgz
```

That is the prebuilt tarball from the GitHub release — same package as the source tree, no
build step, no `allowBuilds` prompt. (Once the package is on npm,
`dsh plugin --profile <your-profile> add dsh-photo-organizer` works too.)

Or have the assistant install a local checkout: `plugin_manager install_bundle target:"<dir>"`.
The `photo_organize` tool shows up immediately, no restart.

## Look first, then move

`action=move` is the default and it really moves files. Preview once:

> preview D:\Photos\2024-trip first, don't touch anything

(that is `dryRun: true`). Drop the sentence when the plan looks right. Every run is undoable.

## What it does

- **Categories**: 人物 people / 风景 scenery / 美食 food / 动物 animals / 建筑 buildings / 文档 documents / 活动 events / 物品 objects / 其他 other.
- **Two-level dedupe**: identical bytes (sha256) → `重复/`; perceptual near-dupes (crop, re-encode, rename, dHash) → `重复/相似/` for human review — bursts are never swallowed silently. Keeps the larger-pixel, larger-byte copy; `copy-of-*` style names are demoted.
- **People**: insightface detection + 512-d embeddings; the same face in ≥3 photos opens `人物01/`, `人物02/`…; group shots go to `合影/`.
- **By date**: `mode: date` → `2024/2024-05/`, EXIF capture time first, file mtime as fallback.
- **Undoable**: every run writes `_整理记录/<ts>-move.json`; `undo: true` restores everything, including pruning the folders it created.
- **No repeated GPU work**: classifications are cached by `size+mtime`, so a second pass costs milliseconds.

## Parameters

| param | default | meaning |
| --- | --- | --- |
| `dir` | — | photo folder (scanned recursively, 8 levels) |
| `mode` | `category` | `category` / `date` / `category+date` |
| `action` | `move` | `move` sorts in place, `copy` keeps originals |
| `dryRun` | `false` | plan only, touch nothing |
| `useVlm` | `true` | off = metadata + heuristics only |
| `faces` | `false` | face detection/clustering (CPU, 0.1–0.3 s/image) |
| `limit` | — | process only the first N (trial run) |
| `undo` | `false` | restore the last run |
| `model` | `auto` | pick the classifier backend, **in plain words** |

### Switching models by talking

`model` accepts the user's own phrasing, no enum to memorize:

| you say | result |
| --- | --- |
| "use yourself" / "current model" | classify with the model this chat is using (through DSH's `llm` service — works with no local VLM installed) |
| "local" / "ollama" | local ollama, best available vision model |
| "local 7b" / "switch to qwen2.5vl:7b" | that model; if missing it falls back and the result line says `未装"7b"` |
| "lmstudio" / "vllm" | any OpenAI-compatible endpoint |
| "off" / "don't use the VLM" | EXIF + dimensions + filename heuristics only, fastest |

## Measured (15 images: 7 portraits, 4 furniture renders, 2 documents, 1 skyline, 1 notice board; RTX 4070)

Same `classify()` the pipeline uses: 448px box thumbnail, temperature 0, `num_predict 48`.
Reproduce: `node dev/ab.mjs --dir <dir> --truth dev/truth15.json`.

| model | load | per image (4-way) | 15 images | accuracy | note |
| --- | --- | --- | --- | --- | --- |
| `qwen2.5vl:3b` (3.2 GB) | 0.3 s | 587 ms | 8.8 s | 14/15 = 93% | fastest; called a resume-with-headshot a portrait |
| **`qwen3-vl:4b-instruct` (3.3 GB)** | 19.7 s | 840 ms | 12.6 s | **15/15 = 100%** | **default** |
| `mimo-v2.6-heretic:9b-q8_0` (10 GB) | 21.8 s | 3120 ms | 46.8 s | 15/15 = 100% | 3.7× slower; thinking model, 2–19 s latency jitter |

All three agreed on the 7 portraits and the 4 furniture renders — the taxonomy is easy for
them; the discriminating cases are documents with faces and extreme aspect ratios.
Default is `qwen3-vl:4b-instruct`: same 3.3 GB, +250 ms/image for 100%.
Say "local 3b" for speed, `qwen3-vl:8b-instruct` (6.2 GB, ~2×) for accuracy.

### Three backends

| backend | per call | 8 images | token cost | when |
| --- | --- | --- | --- | --- |
| local `ollama` VLM | ~0.8 s | 1.8 s | 0 | **default**, fastest and cheapest |
| chat model ("yourself") | ~1.4 s | 2.9 s | one image request per photo | zero-deploy fallback; also works once the chat model itself is local, but adds a reasoning turn per image |
| VLM off | — | 0.65 s | 0 | metadata only, visibly less accurate |

## Speed (RTX 4070 + qwen3-vl:4b-instruct)

| stage | measured |
| --- | --- |
| ffmpeg decode + dHash + thumbnail | ~95 ms/image (6-way, 1000×1800 JPEG) |
| VLM classification (6-way throughput) | **~250–330 ms/image** |
| faces (optional) | 100–300 ms/image (CPU) |
| 15 mixed images end-to-end (warm model) | **4.9 s** |
| 120 images end-to-end (cold cache) | ~20–30 s |
| same batch again (cache hit) | 0.7 s |

Cold start is a one-off ~20 s model load (then `keep_alive 30m`). Concurrency 1→6 scales
linearly, 6→8 saturates: the GPU forward pass is the bottleneck, not ffmpeg.

## Resulting layout

```
D:\Photos\2024-trip\
├─ 人物\  人物01\  人物02\  合影\
├─ 风景\  美食\  动物\  建筑\  文档\  活动\  物品\  其他\
├─ 重复\  重复\相似\
└─ _整理记录\20261207123456-move.json
```

## Dependencies and graceful degradation

| missing | what happens |
| --- | --- |
| **ffmpeg** (required for thumbnails) | falls back to **metadata-only**: EXIF/dimensions/filename categories, no perceptual dedupe, no VLM. The result line says `提示 未找到 ffmpeg → 仅元数据模式` |
| **local VLM** (optional) | heuristic categories, result line notes `无本地VLM响应` |
| **Python + insightface** (only for `faces:true`) | the face stage is skipped silently, everything else runs |

ffmpeg is discovered via PATH then the usual per-OS homes (Windows: WinGet Links, choco,
scoop, `C:\ffmpeg`; macOS: Homebrew; Linux: `/usr/bin`, snap, `~/.local/bin`).
Override with `DSH_PHOTO_FFMPEG` / `DSH_PHOTO_PYTHON` or the config keys.

Optional face model: `pip install insightface onnxruntime`, weights in
`~/.insightface/models/buffalo_l/` (`w600k_r50.onnx` is required for identity, detection alone
still works without it).

## Privacy

- The only network egress lives in `lib/vlm.js` and defaults to **loopback**
  (`127.0.0.1:11434` / `:1234` / `:8080` / `:8000`, or your `ollamaUrl`/`openaiUrl`).
- What leaves is a **480px q4 thumbnail (~20–40 KB)** — no filename, no path, no EXIF GPS.
- Only `model:"yourself"` sends that thumbnail to the chat provider. Disable with `vlm: off`.
- Two write locations: `<photo dir>/_整理记录/*.json` (undo manifest) and
  `%LOCALAPPDATA%\dsh\cache\photo-organizer\*.json` (classification cache, safe to delete).

## Config

```yaml
vlm: auto                 # auto | ollama:<model> | off
model: ''                 # default backend: auto / agent / local7b / off
serveMaxTokens: 512       # output cap when the chat model reads images
ollamaUrl: http://127.0.0.1:11434
openaiUrl: http://127.0.0.1:1234/v1
concurrency: 6            # probe + VLM concurrency
nearDistance: 6           # near-duplicate dHash Hamming threshold (0–64, lower = stricter)
vlmTimeout: 30000
ffmpeg: auto
python: auto
detSize: 480              # face detector input size
faceThreshold: 0.45       # same-person cosine threshold
faceMinCluster: 3
```

## Limits

- Only image extensions are touched (jpg/jpeg/png/webp/gif/bmp/tif/tiff/heic/heif/avif/jfif);
  nothing else is read or moved, and existing category folders are not re-scanned.
- Name collisions get ` (2)`; cross-volume or read-only targets fall back to copy+unlink and
  report `失败 N`.
- A 3–4B model gets the big picture right; it will not separate "hotpot" from "barbecue".
  Ambiguous cases land in `其他` — rerun with `faces` or a bigger model.
- Face clustering runs on CPU; trial `limit` first on libraries with thousands of photos.

## License

MIT
