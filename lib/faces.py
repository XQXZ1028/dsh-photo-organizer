#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Face sidecar for dsh-plugin-photo-organizer.

Protocol: JSON array of {"id": int, "path": str} on stdin -> one JSON line per
image on stdout: {"id": int, "n": int, "emb": [b64(float32[512])], "boxes": [[x,y,w,h,score]]}

Detection + recognition only (landmarks/genderage are skipped for speed).
If the recognition model is unavailable, `emb` is empty and only counts are
returned, which still supports 单人/合影 bucketing.
"""
import sys
import json
import base64

MAX_SIDE = 1280
MODEL = "buffalo_l"
DET = int(__import__("os").environ.get("DSH_PHOTO_DET", "480"))


def load_app():
    from insightface.app import FaceAnalysis

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
    try:
        app = FaceAnalysis(name=MODEL, providers=providers, allowed_modules=["detection", "recognition"])
    except Exception:
        app = FaceAnalysis(name=MODEL, providers=["CPUExecutionProvider"], allowed_modules=["detection", "recognition"])
    ctx_id = 0
    app.prepare(ctx_id=ctx_id, det_size=(DET, DET))
    return app


def read_bgr(path):
    import numpy as np
    from PIL import Image, ImageOps

    img = Image.open(path)
    img = ImageOps.exif_transpose(img)
    if img.mode != "RGB":
        img = img.convert("RGB")
    w, h = img.size
    scale = min(1.0, MAX_SIDE / float(max(w, h)))
    if scale < 1.0:
        img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.BILINEAR)
    arr = np.asarray(img)
    return arr[:, :, ::-1].copy()


def main():
    # insightface/onnxruntime chat on stdout; keep the JSONL protocol clean.
    real_stdout = sys.stdout
    sys.stdout = sys.stderr

    raw = sys.stdin.buffer.read().decode("utf-8", "replace")
    jobs = json.loads(raw or "[]")
    out = real_stdout

    if not jobs:
        return

    try:
        app = load_app()
    except Exception as exc:  # pragma: no cover - environment dependent
        out.write(json.dumps({"error": "load: %s" % str(exc)[:200]}) + "\n")
        out.flush()
        return

    for job in jobs:
        item = {"id": job.get("id"), "n": 0, "emb": [], "boxes": []}
        try:
            import numpy as np

            img = read_bgr(job["path"])
            faces = app.get(img)
            item["n"] = len(faces)
            for f in faces[:8]:
                box = [float(v) for v in f["bbox"].tolist()]
                score = float(f.get("det_score", 0.0))
                item["boxes"].append([box[0], box[1], box[2] - box[0], box[3] - box[1], score])
                emb = f.get("normed_embedding")
                if emb is None:
                    emb = f.get("embedding")
                if emb is not None:
                    vec = np.asarray(emb, dtype=np.float32)
                    norm = float(np.linalg.norm(vec)) or 1.0
                    vec = (vec / norm).astype(np.float32)
                    item["emb"].append(base64.b64encode(vec.tobytes()).decode("ascii"))
        except Exception as exc:
            item["error"] = str(exc)[:160]
        out.write(json.dumps(item) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
