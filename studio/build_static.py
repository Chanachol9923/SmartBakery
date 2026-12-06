"""Build the files the online (Vercel) version needs, into studio/web/demo/:
  models/*.onnx      the models, run in the browser with onnxruntime-web
  state.json         class names, Thai labels, default prices, model info, sample list
  img/<ds>/test/     a few test photos for the "random sample" button

Run from the project root after training:  python studio/build_static.py
"""
import json
import random
import shutil
import sys
from pathlib import Path

from PIL import Image, ImageOps

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402  (reads settings, models and datasets the same way the app does)

OUT = HERE / "web" / "demo"
MODELS = ["yolo11s_NionDataset_e100_640_best.pt", "yolo11n_YamazakiDataset_e100_640_best.pt"]
N_SAMPLES = 40
YAMAZAKI_PRICES = {"zebra_croissant": 35, "chocolate_messy": 39, "cream_cheese_garlic_bread": 45, "cheese_wiener_roll": 35,
                   "orange_sweet_potato_bun": 30, "chocolate_snack": 25, "yamazaki_waffle": 29, "dorayaki": 25,
                   "sweet_potato_bread": 30, "five_beans_bun": 32}


def export_onnx(name):
    dst = OUT / "models" / name.replace(".pt", ".onnx")
    if dst.exists() and dst.stat().st_mtime > (server.MODELS / name).stat().st_mtime:
        return dst
    from ultralytics import YOLO
    p = YOLO(str(server.MODELS / name)).export(format="onnx", imgsz=640, simplify=False, dynamic=False, opset=17)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(p, dst)
    return dst


def main():
    s = server.settings()
    prices = {k: v for k, v in s["prices"].items() if v}
    for k, v in YAMAZAKI_PRICES.items():
        prices.setdefault(k, v)
    state = {"settings": {"store_name": s.get("store_name") or "Smart Bakery", "prices": prices,
                          "active_model": MODELS[0], "conf": 0.5, "iou": 0.5, "auto_capture": True, "sound": True,
                          "split_ratio": [80, 10, 10]},
             "labels": server.labels_map(), "models": {}, "samples": {}}
    if (OUT / "img").exists():
        shutil.rmtree(OUT / "img")
    for name in MODELS:
        onnx = export_onnx(name)
        info = server.model_info(name, MODELS[0])
        info = {k: v for k, v in info.items() if k not in ("run", "config", "evals")}
        ds, why = server.model_dataset(name)
        state["models"][name] = {"names": server.catalog(name), "dataset": ds,
                                 "onnx": "/demo/models/" + onnx.name, "info": info}
        items = [x["name"] for x in server.ds_items(ds) if x["split"] == "test" and x["labelled"] and x["n"]]
        random.Random(0).shuffle(items)
        items = sorted(items[:N_SAMPLES])
        for f in items:
            im = ImageOps.exif_transpose(Image.open(server.ds_dir(ds) / "images" / "test" / f)).convert("RGB")
            im.thumbnail((1280, 1280))
            d = OUT / "img" / ds / "test"
            d.mkdir(parents=True, exist_ok=True)
            im.save(d / f, quality=85)
        state["samples"][name] = {"dataset": ds, "split": "test", "items": items, "why": why}
    (OUT / "state.json").write_text(json.dumps(state, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    size = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print("ok", OUT, round(size / 1e6, 1), "MB")


if __name__ == "__main__":
    main()
