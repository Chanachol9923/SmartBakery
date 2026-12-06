# -*- coding: utf-8 -*-
"""Bakery Studio - one local web app for the whole project.

    python studio/server.py            # this computer only
    python studio/server.py --lan      # phones / teammates on the same Wi-Fi

Scan and checkout, sales stats, datasets (upload, auto-label, review, split),
training with live progress, model comparison and settings. Training and
evaluation run in a separate worker process (studio/worker.py); this server
only starts them and reads the files they write.

--lan binds every interface and prints a link with a random token. The token
is set as a cookie on first visit; requests without it are refused. It is a
lock on an unlocked door, not real security - keep it on your own network.
"""
import os, sys, io, re, json, time, math, random, socket, secrets, shutil, sqlite3
import hashlib, platform, subprocess, threading, webbrowser, mimetypes, statistics, contextlib
from pathlib import Path
from collections import Counter
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, unquote, parse_qs

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (ROOT, MODELS, RUNS, DSROOT, DATA, NAMES, THAI, SPLITS, ALL_SPLITS,  # noqa: E402
                    IMG_RE, NAME_RE, jload, jsave, datasets, ds_dir, images, label_path,
                    read_boxes, write_boxes, write_yaml, yaml_splits, sync_yaml_path, count_split,
                    run_of, run_args, run_curve, model_imgsz, eval_path,
                    ds_classes, parse_names, CLS_RE, split_index, touch_labels, datasets_reset)

from PIL import Image, ImageOps   # noqa: E402
import power                      # noqa: E402

try:
    import psutil
except ImportError:                # optional - only for nicer host stats
    psutil = None

WEB = Path(__file__).resolve().parent / "web"
WORKER = Path(__file__).resolve().parent / "worker.py"
PORT = 8740
MAX_UPLOAD = 25 * 1024 * 1024
LONG_SIDE = 1600                   # same as the original shoot (normalize_images.py)
TOKEN = ""
LAN_URLS = []

_gpu_lock = threading.Lock()       # one GPU: one inference at a time in this process
_state_lock = threading.Lock()     # review_state.json / settings.json / jobs index
_models = {}                       # name -> (mtime, YOLO)
_names_cache = {}                  # name -> (mtime, [class names])


# ================================================================ settings

SETTINGS_PATH = DATA / "settings.json"
DEFAULTS = {
    "store_name": "Smart Bakery",
    "prices": {},
    "active_model": "",
    "conf": 0.5,
    "iou": 0.5,
    "auto_capture": True,
    "sound": True,
    "split_ratio": [80, 10, 10],
}


def settings():
    s = dict(DEFAULTS)
    s.update(jload(SETTINGS_PATH, {}) or {})
    models = bakery_models()
    if s["active_model"] not in models:
        s["active_model"] = "yolo11n_v2_best.pt" if "yolo11n_v2_best.pt" in models else (models[0] if models else "")
    # prices are keyed by class name, so every shop's products keep their own price
    prices = {n: 0 for n in catalog(s["active_model"])}
    old = jload(ROOT / "prices.json", {}) or {}          # from the old model tester
    prices.update({k: v for k, v in old.items() if k in prices})
    prices.update(s.get("prices") or {})
    s["prices"] = prices
    return s


def save_settings(patch):
    with _state_lock:
        s = settings()
        for k in ("store_name",):
            if k in patch:
                s[k] = str(patch[k])[:40] or DEFAULTS[k]
        if "prices" in patch:
            for n, v in patch["prices"].items():
                if CLS_RE.match(n):
                    v = float(v or 0)
                    if not 0 <= v <= 100000:
                        raise ValueError("price")
                    s["prices"][n] = round(v, 2)
        if "active_model" in patch:
            if patch["active_model"] not in bakery_models():
                raise ValueError("model")
            s["active_model"] = patch["active_model"]
        for k, lo, hi in (("conf", 0.05, 0.95), ("iou", 0.1, 0.95)):
            if k in patch:
                s[k] = round(min(hi, max(lo, float(patch[k]))), 2)
        for k in ("auto_capture", "sound"):
            if k in patch:
                s[k] = bool(patch[k])
        if "split_ratio" in patch:
            r = [max(0, int(x)) for x in patch["split_ratio"]][:3]
            if len(r) != 3 or sum(r) != 100 or r[0] < 50:
                raise ValueError("split_ratio")
            s["split_ratio"] = r
        jsave(SETTINGS_PATH, s)
        return s


# ================================================================ host

_host_static = None
_gpu_live = {"t": 0, "v": None}


def _cpu_name():
    if sys.platform == "win32":
        try:
            import winreg
            k = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
            return winreg.QueryValueEx(k, "ProcessorNameString")[0].strip()
        except OSError:
            pass
    return platform.processor() or platform.machine()


def _nvsmi(query):
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=" + query, "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=3,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return [x.strip() for x in out.stdout.strip().splitlines()[0].split(",")]
    except (OSError, IndexError, subprocess.SubprocessError):
        return None


def host_info():
    global _host_static
    if _host_static is None:
        import torch, ultralytics
        gpu = None
        if torch.cuda.is_available():
            p = torch.cuda.get_device_properties(0)
            drv = _nvsmi("driver_version")
            gpu = {"name": p.name, "vram_gb": round(p.total_memory / 1024 ** 3, 1),
                   "cc": "%d.%d" % (p.major, p.minor), "cuda": torch.version.cuda,
                   "driver": drv[0] if drv else None}
        ram = psutil.virtual_memory().total if psutil else None
        _host_static = {
            "hostname": socket.gethostname(),
            "os": "%s %s" % (platform.system(), platform.release()),
            "cpu": _cpu_name(),
            "cores": psutil.cpu_count(logical=False) if psutil else None,
            "threads": os.cpu_count(),
            "ram_gb": round(ram / 1024 ** 3, 1) if ram else None,
            "gpu": gpu,
            "python": platform.python_version(),
            "torch": torch.__version__, "ultralytics": ultralytics.__version__,
            "root": str(ROOT),
        }
    out = dict(_host_static)
    du = shutil.disk_usage(ROOT)
    out["disk_free_gb"] = round(du.free / 1024 ** 3, 1)
    out["disk_total_gb"] = round(du.total / 1024 ** 3, 1)
    if psutil:
        vm = psutil.virtual_memory()
        out["ram_used_gb"] = round(vm.used / 1024 ** 3, 1)
        out["cpu_pct"] = psutil.cpu_percent(None)
    if out["gpu"] and time.time() - _gpu_live["t"] > 2:
        v = _nvsmi("utilization.gpu,memory.used,memory.total,temperature.gpu")
        _gpu_live.update(t=time.time(), v=v)
    v = _gpu_live["v"]
    if v:
        try:
            out["gpu_live"] = {"util": round(float(v[0])), "mem_used_gb": round(float(v[1]) / 1024, 1),
                               "mem_total_gb": round(float(v[2]) / 1024, 1), "temp": round(float(v[3]))}
        except ValueError:
            pass
    return out


# ================================================================ models

BASES = [  # Ultralytics YOLO11 detection family (COCO-pretrained starters)
    {"file": "yolo11n.pt", "size": "n", "label": "Nano", "params": "2.6M", "gflops": 6.5, "mb": 5.4},
    {"file": "yolo11s.pt", "size": "s", "label": "Small", "params": "9.4M", "gflops": 21.5, "mb": 18.4},
    {"file": "yolo11m.pt", "size": "m", "label": "Medium", "params": "20.1M", "gflops": 68.0, "mb": 38.8},
    {"file": "yolo11l.pt", "size": "l", "label": "Large", "params": "25.3M", "gflops": 86.9, "mb": 49.0},
    {"file": "yolo11x.pt", "size": "x", "label": "XLarge", "params": "56.9M", "gflops": 194.9, "mb": 109.3},
]
SIZE_TIME = {"n": 1.0, "s": 1.7, "m": 3.0, "l": 3.9, "x": 6.5}         # relative s/epoch
SIZE_VRAM = {"n": 0.17, "s": 0.27, "m": 0.5, "l": 0.65, "x": 1.0}      # GB per image at 640
SIZE_GAIN = {"n": 0.0, "s": 0.015, "m": 0.025, "l": 0.03, "x": 0.035}   # mAP50-95 vs nano, small data


def size_of(name):
    m = re.search(r"yolo\D*\d*([nsmlx])\b", Path(str(name)).stem.lower()) or \
        re.search(r"yolo\D*\d*([nsmlx])", str(name).lower())
    return m.group(1) if m else "n"


def class_names(name):
    p = MODELS / name
    mt = p.stat().st_mtime
    hit = _names_cache.get(name)
    if hit and hit[0] == mt:
        return hit[1]
    try:
        names = get_model(name).names
        names = [names[i] for i in sorted(names)]
    except Exception:
        names = []
    _names_cache[name] = (mt, names)
    return names


BASE_FILES = {b["file"] for b in BASES}


def bakery_models():
    """Weights in models/ trained on a shop's own products (not the COCO starters), newest first."""
    files = sorted(MODELS.glob("*.pt"), key=lambda p: -p.stat().st_mtime)
    out = []
    for p in files:
        if p.name in BASE_FILES:
            continue
        n = class_names(p.name)
        if n and not (len(n) == 80 and n[0] == "person"):
            out.append(p.name)
    return out


def catalog(model):
    """The products a model can sell = its class names."""
    return class_names(model) if model and (MODELS / model).exists() else []


def labels_map():
    """class name -> display label, from every dataset's data.yaml (plus the original list)."""
    out = dict(THAI)
    for ds in datasets():
        try:
            for c in ds_classes(ds):
                out[c["name"]] = c["label"]
        except OSError:
            pass
    return out


def model_for(ds, prefer=None):
    """A model whose classes are exactly this dataset's, for AI pre-labelling (or None)."""
    want = [c["name"] for c in ds_classes(ds)]
    cands = ([prefer] if prefer else []) + [settings()["active_model"]] + bakery_models()
    return next((m for m in cands if m and (MODELS / m).exists() and class_names(m) == want), None)


def get_model(name):
    from ultralytics import YOLO
    p = MODELS / name
    mt = p.stat().st_mtime
    hit = _models.get(name)
    if not hit or hit[0] != mt:
        hit = (mt, YOLO(str(p)))
        _models[name] = hit
    return hit[1]


HEAVY = ("wrong", "curves", "confusion", "conf_hist")


def model_info(name, active, full=False):
    p = MODELS / name
    meta = jload(DATA / "meta" / (p.stem + ".json"), {}) or {}
    run = run_of(name)
    args = run_args(run) if run else {}
    curve = run_curve(run) if run else {}
    info = {"name": name, "mb": round(p.stat().st_size / 1024 ** 2, 1),
            "created": time.strftime("%Y-%m-%d %H:%M", time.localtime(p.stat().st_mtime)),
            "active": name == active, "run": run.name if run else None,
            "base": meta.get("base") or (Path(args.get("model", "")).name or None),
            "dataset": meta.get("dataset") or (Path(args["data"]).parent.name if args.get("data") else None),
            "imgsz": int(args.get("imgsz", 640) or 640), "epochs_set": int(args.get("epochs", 0) or 0),
            "patience": int(args.get("patience", 0) or 0), "batch": args.get("batch"),
            "config": meta.get("config"), "note": meta.get("note", ""), "evals": []}
    info["size"] = size_of(info["base"] or name)
    if curve.get("epoch"):
        fit = [0.1 * (a or 0) + 0.9 * (b or 0) for a, b in zip(curve["mAP50"], curve["mAP50-95"])]
        bi = max(range(len(fit)), key=fit.__getitem__)
        info.update(epochs_done=len(curve["epoch"]), best_epoch=int(curve["epoch"][bi]),
                    train_seconds=round(curve["time"][-1]) if curve.get("time") else None,
                    train_val={"precision": curve["precision"][bi], "recall": curve["recall"][bi],
                               "map50": curve["mAP50"][bi], "map": curve["mAP50-95"][bi]})
    for f in sorted((DATA / "evals").glob(p.stem + "__*.json")):
        e = jload(f)
        if e and e.get("model") == name:
            e = {k: v for k, v in e.items() if k != "wrong" and (full or k not in HEAVY)}
            e["stale"] = abs(e.get("model_mtime", 0) - p.stat().st_mtime) > 1
            info["evals"].append(e)
    if full:
        info.update(meta={k: meta.get(k) for k in ("snapshot", "env", "params", "classes", "train_seconds")},
                    classes=class_names(name), curve=curve, args=args,
                    files=sorted(f.name for f in run.iterdir() if f.suffix.lower() in (".png", ".jpg")) if run else [])
    return info


def predict(model_name, img, conf, iou):
    img = ImageOps.exif_transpose(img).convert("RGB")    # phone photos are stored sideways
    W, H = img.size
    with _gpu_lock:
        m = get_model(model_name)
        t = time.perf_counter()
        r = m.predict(img, conf=conf, iou=iou, imgsz=model_imgsz(m), verbose=False)[0]
        ms = (time.perf_counter() - t) * 1000
    boxes = []
    for (x1, y1, x2, y2), c, p in zip(r.boxes.xyxy.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist()):
        boxes.append({"cls": int(c), "conf": round(p, 3),
                      "x1": x1 / W, "y1": y1 / H, "x2": x2 / W, "y2": y2 / H})
    boxes.sort(key=lambda b: -b["conf"])
    return {"w": W, "h": H, "ms": round(ms, 1), "boxes": boxes, "model": model_name, "names": class_names(model_name)}


# ================================================================ datasets

_rs_cache = {}       # ds -> (mtime_ns, state); a big dataset's file is >1 MB of JSON


def review_state(ds):
    p = ds_dir(ds) / "review_state.json"
    try:
        mt = os.stat(p).st_mtime_ns
    except OSError:
        mt = 0
    hit = _rs_cache.get(ds)
    if hit and hit[0] == mt:
        return hit[1]
    s = jload(p, {}) or {}
    for k in ("done", "by", "auto", "hash"):
        s.setdefault(k, {})
    _rs_cache[ds] = (mt, s)
    return s


def save_review_state(ds, s):
    p = ds_dir(ds) / "review_state.json"
    jsave(p, s)
    _rs_cache[ds] = (os.stat(p).st_mtime_ns, s)


def flags(ds):
    out = {}
    p = ds_dir(ds) / "review_list.txt"
    if p.exists():
        for line in open(p, encoding="utf-8"):
            parts = line.split()
            if parts and parts[0].endswith(".jpg"):
                out[parts[0]] = line.split("idx=", 1)[-1].split(None, 1)[-1].strip()
    return out


def ds_items(ds):
    st = review_state(ds)
    fl = flags(ds)
    out = []
    for split in ALL_SPLITS:
        for f, ids in split_index(ds, split):
            key = split + "/" + f
            out.append({"split": split, "name": f, "n": len(ids or []), "labelled": ids is not None,
                        "cls": sorted(set(ids or [])),
                        "done": bool(st["done"].get(key)), "by": st["by"].get(key, ""),
                        "auto": bool(st["auto"].get(key)), "flag": fl.get(f, "")})
    return out


def ds_summary(ds):
    d = ds_dir(ds)
    try:
        sync_yaml_path(ds)          # renamed/copied folder: keep data.yaml pointing at itself
    except OSError:
        pass
    st = review_state(ds)
    splits = {s: count_split(ds, s) for s in ALL_SPLITS}
    in_yaml = yaml_splits(ds)
    classes = ds_classes(ds)
    nc = len(classes)
    per_class = [sum(splits[s]["per_class"][i] for s in SPLITS) for i in range(nc)]
    total = sum(splits[s]["images"] for s in SPLITS)
    multi = sum(v for s in SPLITS for k, v in splits[s]["per_image"].items() if int(k) >= 3)
    keys = {s + "/" + f for s in SPLITS for f in images(ds, s)}
    reviewed = sum(1 for k in keys if st["done"].get(k))
    inbox_done = sum(1 for f in images(ds, "inbox") if st["done"].get("inbox/" + f))
    max_items = max([int(k) for s in SPLITS for k in splits[s]["per_image"]] or [0])

    checks = []

    def chk(level, title, detail):
        checks.append({"level": level, "title": title, "detail": detail})

    tr = splits["train"]["per_class"]
    low = [classes[i]["label"] for i in range(nc) if tr[i] < 30]
    chk("ok" if not low else ("bad" if min(tr or [0]) < 10 else "warn"),
        "กล่องต่อคลาสใน train", "ทุกคลาสมีอย่างน้อย 30 กล่อง" if not low
        else "น้อยกว่า 30 กล่อง: " + ", ".join(low))
    nv = splits["val"]["images"]
    chk("ok" if nv >= 30 else "warn", "ขนาดชุด val",
        "%d ภาพ" % nv + ("" if nv >= 30 else " - น้อย ผลจะแกว่งมาก (ผิด 1 ภาพ = %.0f%%)" % (100 / max(1, nv))))
    nt = splits["test"]["images"]
    chk("ok" if nt >= 20 else "warn", "ชุด test แยก",
        "%d ภาพ" % nt if nt else "ยังไม่มี - ถ่ายขนมชุดใหม่ที่ไม่ซ้ำกับ train แล้วจัดเข้า test")
    chk("ok" if multi >= total * 0.2 else "warn", "ถาดหลายชิ้น (3+)",
        "%d ภาพ (%.0f%%)" % (multi, 100 * multi / max(1, total)) +
        ("" if multi >= total * 0.2 else " - หน้าร้านจริงมักมีหลายชิ้น ควรเพิ่มถาดที่ขนมติด/ซ้อนกัน"))
    unrev = total - reviewed
    chk("ok" if unrev == 0 else "warn", "ตรวจ label แล้ว",
        "ครบทุกภาพ" if unrev == 0 else "ยังไม่ตรวจ %d ภาพ" % unrev)
    ni = splits["inbox"]["images"]
    if ni:
        chk("warn", "รูปใหม่ใน inbox", "%d ภาพ (ตรวจแล้ว %d) ยังไม่ได้จัดเข้าชุด - ยังไม่ถูกใช้เทรน" % (ni, inbox_done))
    if "test" not in in_yaml and nt:
        chk("warn", "data.yaml", "มีรูป test แต่ data.yaml ยังไม่รู้จัก")
    oor = sum(splits[s]["out_of_range"] for s in ALL_SPLITS)
    max_cls = max(splits[s]["max_cls"] for s in ALL_SPLITS)
    if oor:
        chk("bad", "รหัสสินค้าเกินรายการ", "%d กล่องใช้รหัสถึง %d แต่ตั้งไว้ %d ชนิด - เพิ่มชนิดขนมให้ครบก่อนเทรน" % (oor, max_cls, nc))
    loose = loose_info(ds)
    if loose:
        chk("bad", "ไฟล์วางไว้นอกโฟลเดอร์ย่อย", "%d รูปอยู่ใน images/ ตรง ๆ ระบบยังไม่ใช้ - กด \"จัดการไฟล์\" เพื่อย้ายเข้า inbox" % loose["images"])

    return {"name": ds, "path": str(d), "splits": splits, "per_class": per_class,
            "images": total, "boxes": sum(per_class), "reviewed": reviewed,
            "inbox": splits["inbox"]["images"], "inbox_done": inbox_done,
            "multi": multi, "max_items": max_items, "yaml_splits": in_yaml, "checks": checks,
            "classes": classes, "locked": ds in LOCKED, "assist_model": model_for(ds),
            "out_of_range": oor, "max_cls": max_cls, "loose": loose, "dups": dup_info(ds),
            "placeholder": [i for i, c in enumerate(classes) if is_placeholder(c)],
            "editable_note": ds in LOCKED, "importing": _imports.get(ds)}


LOCKED = {"dataset_v2"}      # the team's reviewed set: class ids/structure must not change


def ds_steps(ds):
    """The 6 preparation steps, how far this dataset is along each, and the one
    button that finishes a step when the app can do it (AI boxes, tick all, split)."""
    sm = ds_summary(ds)
    st = review_state(ds)
    nc = len(sm["classes"])
    sp = sm["splits"]
    total = sm["images"] + sm["inbox"]
    target = max(60, 20 * nc)
    unlab = len(unlabelled_images(ds))
    keys = [(s_, f, ids) for s_ in ALL_SPLITS for f, ids in split_index(ds, s_)]
    not_done = [k for k in keys if not st["done"].get(k[0] + "/" + k[1])]
    tickable = sum(1 for k in not_done if k[2] is not None)
    tick_empty = sum(1 for k in not_done if k[2] is not None and not k[2])
    reviewed = total - len(not_done)
    mods = [m for m in bakery_models() if model_info(m, "")["dataset"] == ds]
    active = settings()["active_model"]
    act_ds = model_info(active, active)["dataset"] if active else None
    min_tr = min(sp["train"]["per_class"] or [0])
    helper = sm["assist_model"]
    al = _autolabel.get(ds) or {}
    imp = _imports.get(ds) or {}
    ratio = settings()["split_ratio"]

    def step(key, title, state, metric, desc, href, action=None):
        return {"key": key, "title": title, "state": state, "metric": metric, "desc": desc,
                "href": href, "action": action}

    ph = sm["placeholder"]
    lmax = (sm["loose"] or {}).get("max_cls", -1)
    over = sm["out_of_range"] or lmax >= nc
    cls_ok = nc and not over and not ph
    label_url = "#/label?ds=%s&f=todo" % ds

    # 2 - photos in, each with boxes (the AI draws them as photos arrive)
    hint = "" if total >= target else " · แนะนำอย่างน้อย %d รูป (~20 ต่อชนิด)" % target
    if imp.get("running"):
        photos = step("photos", "เพิ่มรูป", "part", "กำลังนำเข้า %d/%d" % (imp["done"], imp["total"]),
                      "กำลังนำเข้ารูปจากโฟลเดอร์ เสร็จแล้ว AI จะตีกล่องให้เอง", "#/data")
    elif al.get("running"):
        photos = step("photos", "เพิ่มรูป", "part", "AI ตีกล่อง %d/%d" % (al["done"], al["total"]),
                      "AI กำลังวาดกล่องให้ทีละรูป เสร็จแล้วไปตรวจในขั้นถัดไป", "#/data")
    elif not total:
        photos = step("photos", "เพิ่มรูป", "todo", "ยังไม่มีรูป",
                      "เลือกโฟลเดอร์รูป หรือเลือก/ถ่ายรูปจากมือถือ ถ่ายถาดขนมหลายมุม หลายแสง หลายจำนวนชิ้น" + hint,
                      "#/data")
    elif unlab:
        photos = step("photos", "เพิ่มรูป", "part", "ยังไม่มีกล่อง %d รูป" % unlab,
                      ("ให้ AI (%s) ตีกล่องรูปที่เหลือ แล้วค่อยตรวจแก้ในขั้นถัดไป" % helper.replace(".pt", ""))
                      if helper else
                      "ยังไม่มีโมเดลที่รู้จักขนมชุดนี้ ตีกล่องเองไปก่อน ~20 รูปต่อชนิด แล้วเทรนรอบแรก "
                      "จากนั้น AI จะตีกล่องรูปที่เหลือให้",
                      "#/data" if helper else label_url,
                      {"do": "autolabel", "label": "ให้ AI ตีกล่อง %d รูป" % unlab} if helper else None)
    else:
        photos = step("photos", "เพิ่มรูป", "done", "%d รูป มีกล่องครบ" % total,
                      "ทุกรูปมีกล่องแล้ว เพิ่มรูปได้อีกเรื่อย ๆ" + hint, "#/data")
    if sm["loose"]:
        photos.update(state="part", metric="ไฟล์ค้าง %d" % sm["loose"]["images"], action=None,
                      desc="มีรูปวางไว้นอกโฟลเดอร์ย่อย กด \"จัดการไฟล์\" ในหน้าชุดข้อมูล")

    steps = [
        step("classes", "ชนิดขนม", "done" if cls_ok else ("part" if nc else "todo"),
             ("%d ชนิด" % nc) if cls_ok else ("label ใช้รหัสถึง %d" % max(lmax, sm["max_cls"])) if over
             else ("ยังไม่ตั้งชื่อ %d" % len(ph)) if ph else "ยังไม่ตั้ง",
             "ตั้งชื่อขนมทุกชนิดที่ร้านขาย ลำดับต้องตรงกับรหัสใน label (0, 1, 2 …) แก้/เพิ่มทีหลังได้",
             "#classes"),
        photos,
        step("review", "ตรวจกล่อง", "done" if total and not not_done else ("todo" if not total else "part"),
             "ตรวจแล้ว %d/%d" % (reviewed, total),
             "เปิดดูทีละรูป แก้ชนิด/ขนาด เพิ่มชิ้นที่ขาด ลบที่เกิน แล้วกด Enter = ตรวจแล้ว "
             "ถ้าเชื่อ AI แล้วจะกดตรวจแล้วทั้งหมดทีเดียวก็ได้",
             label_url,
             {"do": "review_all", "label": "ตรวจแล้วทั้งหมด %d รูป" % tickable,
              "confirm": "ทำเครื่องหมายตรวจแล้ว %d รูปที่มีกล่องอยู่ โดยไม่เปิดดูทีละรูป%s"
                         % (tickable, (" (มี %d รูปที่ไม่มีกล่องเลย จะนับเป็นรูปไม่มีขนม)" % tick_empty) if tick_empty else "")}
             if tickable and not al.get("running") else None),
        step("split", "แบ่งชุด",
             "done" if not sm["inbox"] and sp["train"]["images"] and sp["val"]["images"]
             else ("part" if sp["train"]["images"] or sm["inbox"] else "todo"),
             ("รอแบ่ง %d" % sm["inbox"]) if sm["inbox"] else "train %d · val %d · test %d" % (
                 sp["train"]["images"], sp["val"]["images"], sp["test"]["images"]),
             "ย้ายรูปที่ตรวจแล้วออกจาก inbox เข้า train / val / test (รูปที่ยังไม่ตรวจจะรออยู่ที่เดิม)",
             "#/data?tab=upload",
             {"do": "split", "label": "แบ่งอัตโนมัติ %s (%d รูป)" % ("/".join(map(str, ratio)), sm["inbox_done"])}
             if sm["inbox_done"] and sm["inbox_done"] == sm["inbox"] else None),
        step("train", "เทรน", "done" if mods else "todo", "%d โมเดล" % len(mods),
             "เลือกขนาดโมเดลและค่าต่าง ๆ ดูเวลาที่คาดไว้ก่อนกดเริ่ม", "#/train?ds=%s" % ds),
        step("pick", "เลือกใช้", "done" if act_ds == ds else ("part" if mods else "todo"),
             ("ใช้ " + active.replace(".pt", "")) if act_ds == ds else "ยังไม่ได้เลือก",
             "เทียบ mAP ความแม่นนับถาด ความเร็ว แล้วกด \"ใช้งาน\" โมเดลที่ดีที่สุด", "#/compare"),
    ]
    cur = next((i for i, x in enumerate(steps) if x["state"] != "done"), len(steps))
    return {"dataset": ds, "steps": steps, "current": cur, "classes": nc,
            "busy": bool(al.get("running") or imp.get("running"))}


def thumb(ds, split, name):
    src = ds_dir(ds) / "images" / split / name
    dst = DATA / "thumbs" / ds / split / name
    if not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
        dst.parent.mkdir(parents=True, exist_ok=True)
        im = Image.open(src).convert("RGB")
        im.thumbnail((360, 360))
        im.save(dst, quality=82)
    return dst.read_bytes()


def safe_stem(s, n=40):
    s = re.sub(r"[^A-Za-z0-9_-]+", "_", os.path.splitext(os.path.basename(s or ""))[0]).strip("_")
    return s[:n] or time.strftime("%Y%m%d_%H%M%S")


def group_key(name):
    """Photos that are copies of one shot share a key, so a split never puts
    one in train and its twin in val/test. Roboflow exports name augmented
    copies <shot>_jpg.rf.<hash> (here sanitised to <shot>_jpg_rf_<hash>)."""
    stem = os.path.splitext(name)[0]
    stem = re.sub(r"_\d+$", "", stem) if re.search(r"_rf_[0-9a-f]+_\d+$", stem) else stem
    m = re.match(r"^(.+?)[._](?:jpe?g|png|bmp|webp)[._]rf[._][0-9a-f]+$", stem, re.I)
    return m.group(1) if m else stem


def _dhash(img, n=16):
    g = img.convert("L").resize((n + 1, n), Image.BILINEAR).tobytes()
    bits = 0
    for r in range(n):
        row = g[r * (n + 1):(r + 1) * (n + 1)]
        for c in range(n):
            bits = bits << 1 | (row[c] > row[c + 1])
    return bits


def same_photo(ds, filename, img):
    """The same photo can arrive as different bytes: the upload page shrinks it in the
    browser, folder import reads the original. SHA misses that, so also treat a file
    with the same name (or name_2, name_3 …) that looks the same as a duplicate."""
    stem = safe_stem(filename)
    rx = re.compile(re.escape(stem) + r"(?:_\d+)?\.jpg$", re.I)
    h = None
    for sp in ALL_SPLITS:
        for f in images(ds, sp):
            if not rx.match(f):
                continue
            try:
                with Image.open(ds_dir(ds) / "images" / sp / f) as o:
                    o.draft("RGB", (256, 256))
                    ho = _dhash(o)
            except OSError:
                continue
            h = _dhash(img) if h is None else h
            if bin(h ^ ho).count("1") <= 24:      # same photo re-encoded: ~0-15 of 256 bits
                return sp + "/" + f
    return None


def save_upload(ds, raw, filename):
    sha = hashlib.sha1(raw).hexdigest()
    with _state_lock:
        st = review_state(ds)
        if sha in st["hash"]:
            return {"dup": True, "name": st["hash"][sha]}
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    twin = same_photo(ds, filename, img)
    if twin:
        return {"dup": True, "name": twin}
    w, h = img.size
    s = LONG_SIDE / float(max(w, h))
    if s < 1:
        img = img.resize((round(w * s), round(h * s)), Image.LANCZOS)
    d = ds_dir(ds) / "images" / "inbox"
    d.mkdir(parents=True, exist_ok=True)
    stem = safe_stem(filename)
    existing = {f for sp in ALL_SPLITS for f in images(ds, sp)}
    name, k = stem + ".jpg", 2
    while name in existing:
        name, k = "%s_%d.jpg" % (stem, k), k + 1
    img.save(d / name, quality=92)
    with _state_lock:
        st = review_state(ds)
        st["hash"][sha] = "inbox/" + name
        save_review_state(ds, st)
    return {"dup": False, "name": name, "w": img.size[0], "h": img.size[1]}


def move_image(ds, split, name, to, st=None):
    """Move one image + label. Pass a review state to batch many moves into
    one save (the state file of a 10k-image set is over a megabyte)."""
    d = ds_dir(ds)
    (d / "images" / to).mkdir(parents=True, exist_ok=True)
    (d / "labels" / to).mkdir(parents=True, exist_ok=True)
    if (d / "images" / to / name).exists():
        raise ValueError("exists")
    shutil.move(str(d / "images" / split / name), str(d / "images" / to / name))
    lp = label_path(ds, split, name)
    if lp.exists():
        shutil.move(str(lp), str(label_path(ds, to, name)))
    touch_labels(ds)
    batch = st is not None
    with contextlib.nullcontext() if batch else _state_lock:
        st = st if batch else review_state(ds)
        a, b = split + "/" + name, to + "/" + name
        for k in ("done", "by", "auto"):
            if a in st[k]:
                st[k][b] = st[k].pop(a)
        rev = st.setdefault("_rev", None)
        if not batch or rev is None:
            st["_rev"] = {v: h for h, v in st["hash"].items()}
        h = st["_rev"].pop(a, None)
        if h:
            st["hash"][h] = b
            st["_rev"][b] = h
        if not batch:
            st.pop("_rev", None)
            save_review_state(ds, st)


def trash_image(ds, split, name):
    d = ds_dir(ds)
    t = d / "_trash"
    t.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d%H%M%S_")
    shutil.move(str(d / "images" / split / name), str(t / (stamp + split + "_" + name)))
    lp = label_path(ds, split, name)
    if lp.exists():
        shutil.move(str(lp), str(t / (stamp + split + "_" + lp.name)))
    with _state_lock:
        st = review_state(ds)
        key = split + "/" + name
        for k in ("done", "by", "auto"):
            st[k].pop(key, None)
        st["hash"] = {h: v for h, v in st["hash"].items() if v != key}
        save_review_state(ds, st)


def distribute(ds, mode, only_done=True, ratio=None):
    st = review_state(ds)
    files = [f for f in images(ds, "inbox") if not only_done or st["done"].get("inbox/" + f)]
    if mode in SPLITS:
        plan = [(f, mode) for f in files]
    else:
        # whole groups (a shot and its augmented copies) go to one split
        r = ratio or settings()["split_ratio"]
        groups = {}
        for f in files:
            groups.setdefault(group_key(f), []).append(f)
        keys = list(groups)
        random.Random().shuffle(keys)
        n = len(files)
        want = {"val": round(n * r[1] / 100), "test": round(n * r[2] / 100)}
        plan, got = [], Counter()
        for k in keys:
            to = next((s for s in ("val", "test") if got[s] < want[s]), "train")
            got[to] += len(groups[k])
            plan += [(f, to) for f in groups[k]]
    moved = Counter()
    with _state_lock:
        st = review_state(ds)
        for f, to in plan:
            move_image(ds, "inbox", f, to, st)
            moved[to] += 1
        st.pop("_rev", None)
        save_review_state(ds, st)
    write_yaml(ds)
    return dict(moved)


def clean_classes(classes):
    out, seen = [], set()
    for i, c in enumerate(classes or []):
        label = str(c.get("label") or "").strip()[:60]
        name = str(c.get("name") or "").strip()
        if not name:
            name = re.sub(r"[^A-Za-z0-9]+", "_", label.lower()).strip("_")[:40] or "item_%d" % (i + 1)
        if not CLS_RE.match(name):
            raise ValueError("รหัสสินค้า '%s' ใช้ได้แค่ a-z 0-9 _ -" % name)
        base, k = name, 2
        while name in seen:
            name, k = "%s_%d" % (base, k), k + 1
        seen.add(name)
        out.append({"name": name, "label": label or name})
    return out


def create_dataset(name, copy_from=None, classes=None, import_from=None):
    if not NAME_RE.match(name or "") or name in datasets():
        raise ValueError("name")
    classes = clean_classes(classes)
    if not classes and copy_from:
        classes = ds_classes(copy_from)
    if not classes:
        raise ValueError("ต้องมีสินค้าอย่างน้อย 1 ชนิด")
    if import_from:
        scan_folder(import_from)             # fail before creating anything
    d = DSROOT / name
    for s in ALL_SPLITS:
        (d / "images" / s).mkdir(parents=True, exist_ok=True)
        (d / "labels" / s).mkdir(parents=True, exist_ok=True)
    (d / "data.yaml").write_text("path: %s\n" % d.as_posix(), encoding="utf-8")
    datasets_reset()
    write_yaml(name, classes)
    if import_from:
        start_import(name, import_from, classes)
        return name
    if copy_from:
        src = ds_dir(copy_from)
        for s in ALL_SPLITS:
            for f in images(copy_from, s):
                shutil.copy2(src / "images" / s / f, d / "images" / s / f)
                lp = label_path(copy_from, s, f)
                if lp.exists():
                    shutil.copy2(lp, d / "labels" / s / lp.name)
        st = review_state(copy_from)
        save_review_state(name, st)
    write_yaml(name, classes)
    return name


def set_classes(ds, new, remove=None):
    """Rename/relabel/add classes, or remove one (its boxes are deleted and the
    ids above it shift down in every label file)."""
    old = ds_classes(ds)
    if remove is not None:
        if ds in LOCKED:
            raise ValueError("ชุดหลักของทีม ล็อกรายการสินค้าไว้ แก้ได้แค่ชื่อที่แสดง")
        k = int(remove)
        if not 0 <= k < len(old) or len(old) < 2:
            raise ValueError("class")
        for sp in ALL_SPLITS:
            for f in images(ds, sp):
                if label_path(ds, sp, f).exists():
                    bx = [dict(b, cls=b["cls"] - (b["cls"] > k)) for b in read_boxes(ds, sp, f) if b["cls"] != k]
                    _write_raw(ds, sp, f, bx)
        write_yaml(ds, old[:k] + old[k + 1:])
        return ds_classes(ds)
    new = clean_classes(new)
    if ds in LOCKED and [c["name"] for c in new] != [c["name"] for c in old]:
        raise ValueError("ชุดหลักของทีม แก้ได้แค่ชื่อที่แสดง")
    if len(new) < len(old):
        raise ValueError("ลบสินค้าได้ทีละชนิดด้วยปุ่มลบ")
    write_yaml(ds, new)
    return ds_classes(ds)


def _write_raw(ds, split, name, boxes):
    touch_labels(ds)
    lines = ["%d %.6f %.6f %.6f %.6f" % (b["cls"], b["cx"], b["cy"], b["w"], b["h"]) for b in boxes]
    label_path(ds, split, name).write_text("\n".join(lines) + ("\n" if lines else ""))


def class_usage(ds):
    n = Counter()
    for sp in ALL_SPLITS:
        for f, ids in split_index(ds, sp):
            n.update(ids or [])
    return [n[i] for i in range(len(ds_classes(ds)))]


def is_placeholder(c):
    return bool(re.match(r"^class_\d+$", c["name"])) and (c["label"] == c["name"] or c["label"].startswith("ยังไม่ตั้งชื่อ"))


_loose_cache = {}


def loose_info(ds):
    """Images dropped straight into images/ (and labels into labels/) instead of
    a split folder - e.g. a Roboflow export copied in by hand. None if clean."""
    d = ds_dir(ds)
    j = _imports.get(ds)
    if j and j["running"] and ds in _loose_cache:      # files are moving; keep the last answer
        return _loose_cache[ds][1]
    key = (os.stat(d / "images").st_mtime_ns if (d / "images").is_dir() else 0,
           os.stat(d / "labels").st_mtime_ns if (d / "labels").is_dir() else 0)
    hit = _loose_cache.get(ds)
    if hit and hit[0] == key:
        return hit[1]
    imgs = [e.name for e in os.scandir(d / "images") if e.is_file() and e.name.lower().endswith(IMG_EXT)] \
        if (d / "images").is_dir() else []
    labs = {e.name for e in os.scandir(d / "labels") if e.is_file() and e.name.endswith(".txt")} \
        if (d / "labels").is_dir() else set()
    out = None
    if imgs or labs:
        stems = {os.path.splitext(f)[0] for f in imgs}
        with_lab = [f for f in imgs if os.path.splitext(f)[0] + ".txt" in labs]
        inbox = set(images(ds, "inbox"))
        inbox_lab = {f for f, ids in split_index(ds, "inbox") if ids is not None}
        match = sum(1 for f in with_lab if safe_stem(f) + ".jpg" in inbox and safe_stem(f) + ".jpg" not in inbox_lab)
        maxc = -1
        for t in labs:
            try:
                with open(d / "labels" / t, errors="replace") as fh:
                    for line in fh:
                        x = line.split()
                        if len(x) == 5:
                            try:
                                maxc = max(maxc, int(float(x[0])))
                            except ValueError:
                                pass
            except OSError:          # being moved by adopt_loose right now
                pass
        out = {"images": len(imgs), "labelled": len(with_lab), "labels": len(labs),
               "orphan_labels": sum(1 for t in labs if os.path.splitext(t)[0] not in stems),
               "inbox_match": match, "max_cls": maxc,
               "groups": len({group_key(f) for f in imgs})}
    _loose_cache[ds] = (key, out)
    return out


def adopt_loose(ds):
    """Move loose images/ + labels/ files into the inbox. A loose photo whose
    unlabelled twin was already uploaded to the inbox gives that twin its label
    instead of being added again. Nothing is deleted: replaced copies and
    orphan labels go to _trash/."""
    info = loose_info(ds)
    if not info:
        raise ValueError("ไม่มีไฟล์ค้าง")
    job = {"running": True, "kind": "adopt", "done": 0, "total": info["images"], "labelled": 0,
           "matched": 0, "dup": 0, "skipped": 0, "error": None, "src": "images/ + labels/ ในชุดนี้"}
    _imports[ds] = job

    def run():
        try:
            d = ds_dir(ds)
            classes = ds_classes(ds)
            if info["max_cls"] >= len(classes):          # keep every box: add placeholder names
                classes = classes + [{"name": "class_%d" % i, "label": "ยังไม่ตั้งชื่อ #%d" % i}
                                     for i in range(len(classes), info["max_cls"] + 1)]
                write_yaml(ds, classes)
            trash = d / "_trash" / ("loose_" + time.strftime("%Y%m%d%H%M%S"))
            (d / "images" / "inbox").mkdir(parents=True, exist_ok=True)
            (d / "labels" / "inbox").mkdir(parents=True, exist_ok=True)
            inbox = set(images(ds, "inbox"))
            inbox_lab = {f for f, ids in split_index(ds, "inbox") if ids is not None}
            taken = set(inbox) | {f for sp in SPLITS for f in images(ds, sp)}
            loose = sorted(e.name for e in os.scandir(d / "images") if e.is_file() and e.name.lower().endswith(IMG_EXT))
            with _state_lock:
                st = review_state(ds)
            known = set(st["hash"])
            done_keys = {}
            for f in loose:
                src = d / "images" / f
                lab = d / "labels" / (os.path.splitext(f)[0] + ".txt")
                lab = lab if lab.exists() else None
                try:
                    twin = safe_stem(f) + ".jpg"
                    if lab and twin in inbox and twin not in inbox_lab:
                        # uploaded earlier without its label: label the twin, retire this copy
                        shutil.move(str(lab), str(d / "labels" / "inbox" / (os.path.splitext(twin)[0] + ".txt")))
                        trash.mkdir(parents=True, exist_ok=True)
                        shutil.move(str(src), str(trash / f))
                        inbox_lab.add(twin)
                        done_keys["inbox/" + twin] = True
                        job["matched"] += 1
                        job["labelled"] += 1
                    else:
                        raw = src.read_bytes()
                        sha = hashlib.sha1(raw).hexdigest()
                        if sha in known:
                            trash.mkdir(parents=True, exist_ok=True)
                            shutil.move(str(src), str(trash / f))
                            if lab:
                                shutil.move(str(lab), str(trash / lab.name))
                            job["dup"] += 1
                        else:
                            stem = safe_stem(f, 90)
                            name, k = stem + ".jpg", 2
                            while name in taken:
                                name, k = "%s_%d.jpg" % (stem, k), k + 1
                            if f.lower().endswith((".jpg", ".jpeg")):
                                shutil.move(str(src), str(d / "images" / "inbox" / name))
                            else:
                                Image.open(io.BytesIO(raw)).convert("RGB").save(d / "images" / "inbox" / name, quality=92)
                                trash.mkdir(parents=True, exist_ok=True)
                                shutil.move(str(src), str(trash / f))
                            taken.add(name)
                            known.add(sha)
                            st["hash"][sha] = "inbox/" + name
                            if lab:
                                shutil.move(str(lab), str(d / "labels" / "inbox" / (os.path.splitext(name)[0] + ".txt")))
                                done_keys["inbox/" + name] = True
                                job["labelled"] += 1
                except (OSError, Image.UnidentifiedImageError):
                    job["skipped"] += 1
                job["done"] += 1
            # labels whose image never existed
            for e in list(os.scandir(d / "labels")):
                if e.is_file() and e.name.endswith(".txt"):
                    trash.mkdir(parents=True, exist_ok=True)
                    shutil.move(e.path, str(trash / e.name))
            touch_labels(ds)
            with _state_lock:
                st2 = review_state(ds)
                st2["hash"].update(st["hash"])
                for k in done_keys:          # labelled in the tool they came from
                    st2["done"][k] = True
                    st2["by"][k] = "import"
                save_review_state(ds, st2)
            write_yaml(ds)
        except Exception as e:
            import traceback
            traceback.print_exc()
            job["error"] = "%s: %s" % (type(e).__name__, e)
        finally:
            job["running"] = False

    threading.Thread(target=run, daemon=True).start()
    return job


# ---- importing a folder from the host's disk

_imports = {}       # ds -> {"running", "done", "total", "labelled", "dup", "skipped", "error"}
IMG_EXT = (".jpg", ".jpeg", ".png", ".bmp", ".webp")
SPLIT_ALIAS = {"train": "train", "training": "train", "val": "val", "valid": "val",
               "validation": "val", "test": "test", "testing": "test"}


def is_local(h):
    return h.client_address[0] in ("127.0.0.1", "::1")


def scan_folder(src):
    """What is in a folder: YOLO style (images/<split> + labels/<split>, or
    <split>/images + <split>/labels, or images + labels) or just photos.
    Returns [(image path, label path or None, split)] and class names if any."""
    src = Path(str(src or "").strip().strip('"'))
    if not str(src) or not src.is_dir():
        raise ValueError("ไม่พบโฟลเดอร์")
    names = []
    for y in list(src.glob("*.yaml")) + list(src.glob("*.yml")):
        try:
            names = [n for n, _ in parse_names(y.read_text(encoding="utf-8", errors="replace"))]
        except OSError:
            continue
        if names:
            break
    if not names and (src / "classes.txt").exists():         # LabelImg style
        names = [ln.strip() for ln in (src / "classes.txt").read_text(encoding="utf-8", errors="replace").splitlines()
                 if ln.strip()]
    pairs = []

    def add_dir(img_dir, lab_dir, split):
        for f in sorted(img_dir.iterdir()):
            if f.suffix.lower() in IMG_EXT and f.is_file():
                lp = lab_dir / (f.stem + ".txt") if lab_dir else None
                pairs.append((f, lp if lp and lp.exists() else None, split))

    layouts = 0
    for sub in sorted(src.iterdir()):
        if not sub.is_dir():
            continue
        key = sub.name.lower()
        if key == "images":
            kids = [k for k in sub.iterdir() if k.is_dir()]
            for k in kids:
                add_dir(k, src / "labels" / k.name, SPLIT_ALIAS.get(k.name.lower(), "inbox"))
            add_dir(sub, src / "labels", "inbox")       # files straight in images/ too
            layouts += 1
        elif key in SPLIT_ALIAS and (sub / "images").is_dir():
            add_dir(sub / "images", sub / "labels", SPLIT_ALIAS[key])
            layouts += 1
    if not layouts:                     # plain folder of photos (recursive), labels next to them if any
        for f in sorted(src.rglob("*")):
            if f.suffix.lower() in IMG_EXT and f.is_file() and "_trash" not in f.parts:
                lp = f.with_suffix(".txt")
                pairs.append((f, lp if lp.exists() else None, "inbox"))
            if len(pairs) > 20000:
                raise ValueError("โฟลเดอร์นี้มีรูปมากเกินไป (>20,000) เลือกโฟลเดอร์ที่แคบลง")
    return pairs, names


def inspect_folder(src):
    pairs, names = scan_folder(src)
    by = Counter(sp for _, _, sp in pairs)
    lab = sum(1 for _, lp, _ in pairs if lp)
    maxc = -1
    for _, lp, _ in pairs:
        if lp:
            for line in open(lp, errors="replace"):
                f = line.split()
                if len(f) == 5 and f[0].isdigit():
                    maxc = max(maxc, int(f[0]))
    if not names and maxc >= 0:
        names = ["class_%d" % i for i in range(maxc + 1)]
    lm = labels_map()
    return {"path": str(Path(str(src).strip().strip('"'))), "images": len(pairs), "labelled": lab,
            "splits": dict(by), "names": names, "labels": [lm.get(n, n) for n in names], "max_cls": maxc}


def start_import(ds, src, classes):
    pairs, _ = scan_folder(src)
    job = {"running": True, "done": 0, "total": len(pairs), "labelled": 0, "dup": 0, "skipped": 0,
           "error": None, "src": str(src)}
    _imports[ds] = job
    nc = len(classes)

    def run():
        try:
            d = ds_dir(ds)
            for img_p, lp, split in pairs:
                try:
                    raw = img_p.read_bytes()
                    if lp is None:
                        r = save_upload(ds, raw, img_p.name)        # resize + dedupe into inbox
                        job["dup"] += int(r.get("dup", False))
                    else:
                        sha = hashlib.sha1(raw).hexdigest()
                        with _state_lock:
                            seen = sha in review_state(ds)["hash"]
                        if seen:
                            job["dup"] += 1
                            job["done"] += 1
                            continue
                        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
                        if same_photo(ds, img_p.name, img):
                            job["dup"] += 1
                            job["done"] += 1
                            continue
                        w, hh = img.size
                        sc = LONG_SIDE / float(max(w, hh))
                        if sc < 1:
                            img = img.resize((round(w * sc), round(hh * sc)), Image.LANCZOS)
                        (d / "images" / split).mkdir(parents=True, exist_ok=True)
                        existing = {f for sp in ALL_SPLITS for f in images(ds, sp)}
                        stem = safe_stem(img_p.name, 90)
                        name, k = stem + ".jpg", 2
                        while name in existing:
                            name, k = "%s_%d.jpg" % (stem, k), k + 1
                        img.save(d / "images" / split / name, quality=92)
                        boxes = []
                        for line in open(lp, errors="replace"):
                            f = line.split()
                            if len(f) == 5:
                                try:
                                    boxes.append({"cls": int(float(f[0])), "cx": float(f[1]), "cy": float(f[2]),
                                                  "w": float(f[3]), "h": float(f[4])})
                                except ValueError:
                                    pass
                        job["skipped"] += sum(1 for b in boxes if not 0 <= b["cls"] < nc)
                        write_boxes(ds, split, name, boxes)
                        with _state_lock:
                            st = review_state(ds)
                            key = split + "/" + name
                            st["hash"][sha] = key
                            if split != "inbox":       # it came from someone's finished dataset
                                st["done"][key] = True
                                st["by"][key] = "import"
                            save_review_state(ds, st)
                        job["labelled"] += 1
                except (OSError, Image.UnidentifiedImageError):
                    job["skipped"] += 1
                job["done"] += 1
            write_yaml(ds)
        except Exception as e:
            job["error"] = "%s: %s" % (type(e).__name__, e)
        finally:
            job["running"] = False
        # photos without labels: let the model draw boxes straight away, like the upload page does
        try:
            if not job["error"] and model_for(ds) and unlabelled_images(ds):
                autolabel(ds)
        except Exception:
            pass

    threading.Thread(target=run, daemon=True).start()
    return job


def pick_folder():
    """Native folder dialog on the host (in its own process: Tk wants the main thread)."""
    code = ("import tkinter as t, tkinter.filedialog as f; r=t.Tk(); r.withdraw(); "
            "r.attributes('-topmost', True); print(f.askdirectory(title='Choose a folder of photos or a dataset') or '')")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, timeout=900,
                         env=dict(os.environ, PYTHONIOENCODING="utf-8"))
    return out.stdout.decode("utf-8", "replace").strip()


_autolabel = {}     # ds -> {"running", "done", "total", "boxes"}


def unlabelled_images(ds):
    """(split, file) of every photo that has no label file yet, inbox first."""
    return [(sp, f) for sp in ("inbox",) + SPLITS for f, ids in split_index(ds, sp) if ids is None]


def autolabel(ds, redo=False):
    """Let the model draw boxes on every photo without a label file. With redo,
    also redraw photos the AI boxed earlier - never ones a person checked or edited."""
    job = _autolabel.get(ds)
    if job and job["running"]:
        return job
    model = model_for(ds)
    if not model:
        raise ValueError("no model")
    files = unlabelled_images(ds)
    if redo:
        st = review_state(ds)
        have = set(files)
        files += [(sp, f) for sp in ("inbox",) + SPLITS for f in images(ds, sp)
                  if (sp, f) not in have and st["auto"].get(sp + "/" + f) and not st["done"].get(sp + "/" + f)]
    job = {"running": True, "done": 0, "total": len(files), "boxes": 0, "model": model, "error": None}
    _autolabel[ds] = job

    def run():
        s = settings()
        try:
            for sp, f in files:
                with Image.open(ds_dir(ds) / "images" / sp / f) as im:
                    r = predict(model, im, s["conf"], s["iou"])
                boxes = [{"cls": b["cls"], "cx": (b["x1"] + b["x2"]) / 2, "cy": (b["y1"] + b["y2"]) / 2,
                          "w": b["x2"] - b["x1"], "h": b["y2"] - b["y1"]} for b in r["boxes"]]
                write_boxes(ds, sp, f, boxes)
                with _state_lock:
                    st = review_state(ds)
                    st["auto"][sp + "/" + f] = True
                    st["done"].pop(sp + "/" + f, None)
                    save_review_state(ds, st)
                job["done"] += 1
                job["boxes"] += len(boxes)
        except Exception as e:
            job["error"] = "%s: %s" % (type(e).__name__, e)
        finally:
            job["running"] = False

    threading.Thread(target=run, daemon=True).start()
    return job


def mark_all_reviewed(ds, scope="all", by=""):
    """Tick "checked" on every photo that has a label file (a photo with no file
    has not been boxed at all, so it stays). scope: "all" or "inbox"."""
    splits = ("inbox",) if scope == "inbox" else ALL_SPLITS
    n = empty = 0
    with _state_lock:
        st = review_state(ds)
        for sp in splits:
            for f, ids in split_index(ds, sp):
                key = sp + "/" + f
                if ids is None or st["done"].get(key):
                    continue
                st["done"][key] = True
                st["by"][key] = (by or "ตรวจทั้งหมด")[:24]
                n += 1
                empty += not ids
        save_review_state(ds, st)
    return {"marked": n, "empty": empty}


# ================================================================ training estimate

def history():
    """What past runs on this machine tell us about speed and accuracy."""
    out = []
    dsets = datasets()
    for run in sorted(RUNS.glob("*/")):
        curve = run_curve(run)
        args = run_args(run)
        if not curve.get("epoch") or not args.get("data") or not curve.get("time"):
            continue
        ds = Path(args["data"]).parent.name
        if ds not in dsets:
            continue
        ntr = len(images(ds, "train"))
        nval = len(images(ds, "val"))
        size = size_of(args.get("model", ""))
        imgsz = int(args.get("imgsz", 640))
        ep = len(curve["epoch"])
        per_epoch = curve["time"][-1] / ep
        fit = [0.1 * (a or 0) + 0.9 * (b or 0) for a, b in zip(curve["mAP50"], curve["mAP50-95"])]
        bi = max(range(ep), key=fit.__getitem__)
        out.append({"run": run.name, "dataset": ds, "size": size, "imgsz": imgsz,
                    "fine_tune": "_best" in args.get("model", ""),
                    "k": per_epoch / ((ntr + 0.35 * nval) * SIZE_TIME[size] * (imgsz / 640) ** 2),
                    "best_epoch": bi + 1, "epochs": ep, "map": curve["mAP50-95"][bi],
                    "map50": curve["mAP50"][bi]})
    return out


def estimate(c):
    import torch
    ds = c["dataset"]
    ntr, nval = len(images(ds, "train")), len(images(ds, "val"))
    ntest = len(images(ds, "test"))
    epochs, patience, imgsz = int(c["epochs"]), int(c["patience"]), int(c["imgsz"])
    base = c["base"]
    fine = base not in [b["file"] for b in BASES]
    size = size_of(model_info(base, "")["base"] if fine and (MODELS / base).exists() else base)
    s2 = (imgsz / 640) ** 2
    cuda = torch.cuda.is_available()
    vram = host_info()["gpu"]["vram_gb"] if cuda else 0
    hist = history()
    warnings = []

    # ---- time
    ks = [h["k"] for h in hist]
    k = statistics.median(ks) if ks and cuda else (0.0166 if cuda else 0.0166 * 25)
    per_epoch = k * (ntr + 0.35 * nval) * SIZE_TIME[size] * s2 + 0.3
    if c.get("cache") == "ram":
        per_epoch *= 0.88
    same = [h for h in hist if h["dataset"] == ds and not h["fine_tune"]]
    typical_best = statistics.median([h["best_epoch"] for h in same]) if same else None
    if fine:
        typical_best = 15
    if typical_best and patience and patience < epochs:
        exp_epochs = int(min(epochs, typical_best * (1.1 if size != "n" else 1.0) + patience))
    else:
        exp_epochs = epochs
    overhead = 25 + (nval + ntest) * 0.06 * SIZE_TIME[size] + 10
    t_exp = exp_epochs * per_epoch + overhead
    t_max = epochs * per_epoch + overhead

    # ---- memory
    per_img = SIZE_VRAM[size] * s2
    batch = c["batch"]
    if batch in (-1, "-1", "auto"):
        batch_eff = max(1, min(64, int((vram * 0.6 - 0.8) / per_img))) if vram else 8
        auto = True
    else:
        batch_eff, auto = int(batch), False
    mem = 0.8 + batch_eff * per_img

    # ---- accuracy
    ref = [h for h in hist if h["dataset"] == ds]
    if ref:
        best = max(ref, key=lambda h: h["map"] - SIZE_GAIN[h["size"]])
        base_map = best["map"] - SIZE_GAIN[best["size"]]
        gap = best["map50"] - best["map"]
        band, basis = 0.02, "อิงจากผลเทรน %d รอบบนชุดข้อมูลนี้" % len(ref)
    elif hist:
        best = max(hist, key=lambda h: h["map"])
        base_map, gap = best["map"] - SIZE_GAIN[best["size"]] - 0.05, best["map50"] - best["map"]
        band, basis = 0.06, "ชุดข้อมูลนี้ยังไม่เคยเทรน - อิงจากชุดอื่นแบบหยาบ"
    else:
        base_map, gap, band, basis = 0.6, 0.15, 0.15, "ยังไม่มีประวัติการเทรน - เป็นค่าเดาทั่วไป"
    m = base_map + SIZE_GAIN[size]
    m += {320: -0.07, 416: -0.04, 480: -0.025, 512: -0.015, 640: 0, 800: 0.004, 960: 0.006, 1280: 0.008}.get(imgsz, 0)
    if typical_best and exp_epochs < typical_best and not fine:
        m -= 0.15 * (typical_best - exp_epochs) / typical_best
        warnings.append({"level": "warn", "text": "epoch น้อยกว่าที่รอบก่อน ๆ ใช้จนดีที่สุด (~%d) อาจยังเรียนไม่อิ่ม" % typical_best})
    aug = c.get("aug_preset", "standard")
    m += {"none": -0.03, "light": -0.01, "standard": 0, "strong": 0.003}.get(aug, 0)
    if not c.get("pretrained", True) and not fine:
        m -= 0.25
        band *= 2
        warnings.append({"level": "bad", "text": "เทรนจากศูนย์ (ไม่ใช้ pretrained) กับข้อมูลน้อยแบบนี้ ผลจะแย่ลงมาก"})
    if fine:
        m += 0.005
    m = max(0.05, min(0.97, m))
    m50 = min(0.995, m + gap)

    # ---- warnings
    if not ntr or not nval:
        warnings.append({"level": "bad", "block": True,
                         "text": "ชุดนี้ไม่มีภาพ %s - จัดรูปจาก inbox เข้า train และ val ก่อน" % ("train" if not ntr else "val")})
    if not cuda:
        warnings.append({"level": "bad", "text": "ไม่พบ GPU - จะเทรนบน CPU ช้ามาก"})
    if vram and mem > vram * 0.92:
        warnings.append({"level": "bad", "block": True,
                         "text": "batch นี้น่าจะใช้ VRAM ~%.1f GB เกินการ์ด (%.0f GB) - ลด batch หรือใช้ auto" % (mem, vram)})
    elif vram and mem > vram * 0.75:
        warnings.append({"level": "warn", "text": "VRAM ใกล้เต็ม (~%.1f/%.0f GB)" % (mem, vram)})
    if ntr < 150:
        warnings.append({"level": "warn", "text": "train มีแค่ %d ภาพ - เพิ่มข้อมูลจะได้ผลมากกว่าเพิ่มขนาดโมเดล" % ntr})
    if not ntest:
        warnings.append({"level": "info", "text": "ชุดข้อมูลนี้ไม่มี test - ตัวเลขที่ได้วัดบน val ที่ใช้เลือก epoch (มองโลกในแง่ดีไปนิด)"})
    if not fine and not (MODELS / base).exists() and c.get("pretrained", True):
        mb = next((b["mb"] for b in BASES if b["file"] == base), 0)
        warnings.append({"level": "info", "text": "ต้องดาวน์โหลด %s (~%.0f MB) ครั้งแรก ต้องต่ออินเทอร์เน็ต" % (base, mb)})
    if size in "lx" and ntr < 500:
        warnings.append({"level": "info", "text": "โมเดล %s ใหญ่เกินข้อมูล %d ภาพ มักได้ผลใกล้ s/m แต่ช้ากว่ามาก" % (size.upper(), ntr)})

    return {"seconds": round(t_exp), "seconds_max": round(t_max), "per_epoch": round(per_epoch, 1),
            "expected_epochs": exp_epochs, "batch": batch_eff, "batch_auto": auto,
            "vram_gb": round(mem, 1), "vram_total": vram,
            "map": round(m, 3), "map50": round(m50, 3), "band": round(band, 3), "basis": basis,
            "infer_ms": round(9 * SIZE_TIME[size] * s2, 0) if cuda else round(120 * SIZE_TIME[size] * s2),
            "warnings": warnings, "history_runs": len(hist), "train_images": ntr}


# ================================================================ jobs

JOBS = DATA / "jobs"
INDEX = JOBS / "index.json"
_procs = {}            # job id -> Popen (only for jobs started by this server process)


def jobs():
    return jload(INDEX, []) or []


def save_jobs(js):
    jsave(INDEX, js)


def update_job(jid, **kw):
    with _state_lock:
        js = jobs()
        for j in js:
            if j["id"] == jid:
                j.update(kw)
        save_jobs(js)


def new_job(kind, config, title):
    jid = time.strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(2)
    d = JOBS / jid
    d.mkdir(parents=True)
    job = {"id": jid, "kind": kind, "title": title, "config": config, "state": "queued",
           "created": time.time()}
    jsave(d / "job.json", job)
    with _state_lock:
        js = jobs()
        js.append(job)
        save_jobs(js)
    return job


def pid_alive(pid):
    if not pid:
        return False
    if psutil:
        try:
            p = psutil.Process(pid)
            return p.is_running() and p.status() != psutil.STATUS_ZOMBIE
        except psutil.Error:
            return False
    return False


def start_job(j):
    d = JOBS / j["id"]
    log = open(d / "log.txt", "ab")
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
    p = subprocess.Popen([sys.executable, "-u", str(WORKER), str(d)], cwd=str(DATA / "cache"),
                         stdout=log, stderr=subprocess.STDOUT, env=env,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    _procs[j["id"]] = p
    update_job(j["id"], state="running", started=time.time(), pid=p.pid)


_ended = []      # [(state, title)] of jobs that ended since the queue was last busy


def job_loop():
    while True:
        try:
            for j in jobs():
                if j["state"] != "running":
                    continue
                st = jload(JOBS / j["id"] / "status.json", {}) or {}
                p = _procs.get(j["id"])
                alive = p.poll() is None if p else pid_alive(j.get("pid"))
                if st.get("state") in ("done", "failed"):
                    if not alive:
                        update_job(j["id"], state=st["state"], ended=st.get("ended", time.time()),
                                   error=st.get("error"), model_out=st.get("model_out"), run=st.get("run"))
                        _ended.append((st["state"], j["title"]))
                elif not alive:
                    update_job(j["id"], state="failed", ended=time.time(), run=st.get("run"),
                               error="worker หยุดทำงานกลางคัน (ดู log)")
                    _ended.append(("failed", j["title"]))
            js = jobs()
            for lane in (("train",), ("eval",)):
                if any(j["state"] == "running" and j["kind"] in lane for j in js):
                    continue
                q = [j for j in js if j["state"] == "queued" and j["kind"] in lane]
                if q:
                    start_job(q[0])
            if any(j["state"] in ("running", "queued") for j in jobs()):
                power.queue_busy()
            elif _ended:
                power.queue_idle(list(_ended))
                _ended.clear()
            power.tick()
        except Exception as e:      # keep the loop alive whatever happens
            print("job loop:", e)
        time.sleep(1.0)


def stop_job(jid):
    j = next((x for x in jobs() if x["id"] == jid), None)
    if not j:
        raise KeyError(jid)
    if j["state"] == "queued":
        update_job(jid, state="cancelled", ended=time.time())
        return
    if j["state"] != "running":
        return
    pid = j.get("pid")
    st = jload(JOBS / jid / "status.json", {}) or {}
    if psutil and pid:
        try:
            parent = psutil.Process(pid)
            for ch in parent.children(recursive=True):
                ch.kill()
            parent.kill()
        except psutil.Error:
            pass
    elif _procs.get(jid):
        _procs[jid].kill()
    update_job(jid, state="stopped", ended=time.time(), run=st.get("run"))
    _ended.append(("stopped", j["title"]))


def job_view(j, full=False):
    st = jload(JOBS / j["id"] / "status.json", {}) or {}
    v = dict(j)
    v["status"] = st
    run = st.get("run") or j.get("run")
    frac, eta = None, None
    if j["kind"] == "train" and run and (RUNS / run).is_dir():
        curve = run_curve(RUNS / run)
        v["curve"] = curve
        done_ep = len(curve.get("epoch", []))
        E = st.get("epochs") or j["config"].get("epochs") or 1
        b, nb = st.get("batch", 0), max(1, st.get("nb", 1))
        cur = (st.get("epoch", done_ep + 1) - 1) + (b / nb if st.get("phase") == "train" else 1)
        frac = min(1.0, max(done_ep, cur) / E)
        if done_ep and curve.get("time"):
            per = curve["time"][-1] / done_ep
            eta = max(0, (E - max(done_ep, cur)) * per)
        if done_ep:
            fit = [0.1 * (a or 0) + 0.9 * (b2 or 0) for a, b2 in zip(curve["mAP50"], curve["mAP50-95"])]
            bi = max(range(done_ep), key=fit.__getitem__)
            v["best"] = {"epoch": bi + 1, "map": curve["mAP50-95"][bi], "map50": curve["mAP50"][bi]}
            pat = j["config"].get("patience") or 0
            if pat:
                v["patience_left"] = max(0, pat - (done_ep - (bi + 1)))
    elif str(st.get("phase", "")).startswith("eval") and st.get("n"):
        frac = st.get("i", 0) / st["n"]
    if j["state"] == "done":
        frac = 1.0
    v["progress"], v["eta"] = frac, eta
    v["run"] = run
    if full or j["state"] == "failed":
        try:
            raw = (JOBS / j["id"] / "log.txt").read_bytes()[-(400000 if full else 12000):].decode("utf-8", "replace")
            raw = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", raw)
            # \r\n line ends, and \r-redrawn progress bars: keep the last redraw of each line
            lines = [ln.rstrip("\r").split("\r")[-1].rstrip() for ln in raw.split("\n")]
            lines = [ln for i, ln in enumerate(lines) if ln or (i and lines[i - 1])]
            v["log"] = "\n".join(lines[-3000:] if full else lines[-40:])
        except OSError:
            v["log"] = ""
    return v


# ================================================================ sales

DB = DATA / "sales.db"


def db():
    c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


def init_db():
    with db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS orders(
          id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, total REAL, n_items INT,
          payment TEXT, cash REAL, model TEXT, scanned INT, corrected INT, demo INT DEFAULT 0);
        CREATE TABLE IF NOT EXISTS order_items(
          order_id INT, cls INT, qty INT, detected INT, price REAL, name TEXT);
        CREATE INDEX IF NOT EXISTS ix_orders_ts ON orders(ts);
        CREATE INDEX IF NOT EXISTS ix_items_order ON order_items(order_id);
        """)
        cols = [r[1] for r in c.execute("PRAGMA table_info(order_items)")]
        if "name" not in cols:          # older db: items were stored by index of the 10 fixed classes
            c.execute("ALTER TABLE order_items ADD COLUMN name TEXT")
        for i, n in enumerate(NAMES):
            c.execute("UPDATE order_items SET name=? WHERE name IS NULL AND cls=?", (n, i))


def add_order(p, demo=False, ts=None, conn=None):
    s = settings()
    prices = s["prices"]
    names = catalog(p.get("model")) or catalog(s["active_model"])
    items = []
    for it in p.get("items", []):
        cls, qty, det = int(it.get("cls", -1)), int(it.get("qty", 0)), int(it.get("detected", 0))
        name = str(it.get("name") or (names[cls] if 0 <= cls < len(names) else ""))
        if not CLS_RE.match(name) or not 0 <= qty <= 999 or not 0 <= det <= 999:
            raise ValueError("item")
        if qty or det:
            price = float(it["price"]) if demo else float(prices.get(name) or 0)
            items.append((cls, qty, det, price, name))
    if not any(it[1] for it in items):
        raise ValueError("empty")
    total = round(sum(it[1] * it[3] for it in items), 2)
    scanned = int(any(it[2] for it in items))
    corrected = int(scanned and any(it[1] != it[2] for it in items))
    payment = p.get("payment") if p.get("payment") in ("cash", "qr", "card") else "cash"
    # a caller-supplied connection is one big transaction it commits itself
    with (contextlib.nullcontext(conn) if conn else db()) as c:
        cur = c.execute("INSERT INTO orders(ts,total,n_items,payment,cash,model,scanned,corrected,demo)"
                        " VALUES(?,?,?,?,?,?,?,?,?)",
                        (ts or time.strftime("%Y-%m-%d %H:%M:%S"), total, sum(it[1] for it in items),
                         payment, float(p.get("cash") or 0), str(p.get("model") or "")[:80],
                         scanned, corrected, int(demo)))
        oid = cur.lastrowid
        c.executemany("INSERT INTO order_items(order_id,cls,qty,detected,price,name) VALUES(?,?,?,?,?,?)",
                      [(oid,) + it for it in items])
    return {"id": oid, "total": total, "ts": ts}


def sales_stats(days, include_demo):
    where, args = ["1=1"], []
    if days:
        start = time.strftime("%Y-%m-%d 00:00:00", time.localtime(time.time() - (days - 1) * 86400))
        where.append("o.ts >= ?")
        args.append(start)
    if not include_demo:
        where.append("o.demo = 0")
    w = " AND ".join(where)
    with db() as c:
        k = c.execute("SELECT COUNT(*) n, COALESCE(SUM(total),0) rev, COALESCE(SUM(n_items),0) items,"
                      " COALESCE(SUM(scanned),0) scanned, COALESCE(SUM(corrected),0) corrected"
                      " FROM orders o WHERE " + w, args).fetchone()
        daily = c.execute("SELECT substr(ts,1,10) d, SUM(total) rev, COUNT(*) n FROM orders o WHERE " + w +
                          " GROUP BY d ORDER BY d", args).fetchall()
        hourly = c.execute("SELECT CAST(substr(ts,12,2) AS INT) h, SUM(total) rev, COUNT(*) n FROM orders o"
                           " WHERE " + w + " GROUP BY h", args).fetchall()
        prod = c.execute("SELECT i.name, SUM(i.qty) qty, SUM(i.qty*i.price) rev,"
                         " SUM(CASE WHEN o.scanned AND i.qty>i.detected THEN i.qty-i.detected ELSE 0 END) missed,"
                         " SUM(CASE WHEN o.scanned AND i.detected>i.qty THEN i.detected-i.qty ELSE 0 END) extra,"
                         " SUM(CASE WHEN o.scanned THEN i.qty ELSE 0 END) scanned_qty"
                         " FROM order_items i JOIN orders o ON o.id=i.order_id WHERE " + w +
                         " GROUP BY i.name", args).fetchall()
        pay = c.execute("SELECT payment, COUNT(*) n, SUM(total) rev FROM orders o WHERE " + w +
                        " GROUP BY payment", args).fetchall()
        recent = c.execute("SELECT * FROM orders o WHERE " + w + " ORDER BY ts DESC, id DESC LIMIT 40", args).fetchall()
        items = {}
        if recent:
            ids = [r["id"] for r in recent]
            for r in c.execute("SELECT * FROM order_items WHERE order_id IN (%s)" % ",".join("?" * len(ids)), ids):
                items.setdefault(r["order_id"], []).append(dict(r))
        ndemo = c.execute("SELECT COUNT(*) FROM orders WHERE demo=1").fetchone()[0]
        nall = c.execute("SELECT COUNT(*) FROM orders").fetchone()[0]

    # fill empty days so the chart has a continuous axis
    series = []
    if daily:
        first = days and time.time() - (days - 1) * 86400 or time.mktime(time.strptime(daily[0]["d"], "%Y-%m-%d"))
        by = {r["d"]: r for r in daily}
        t = first
        while time.strftime("%Y-%m-%d", time.localtime(t)) <= time.strftime("%Y-%m-%d"):
            d = time.strftime("%Y-%m-%d", time.localtime(t))
            r = by.get(d)
            series.append({"d": d, "rev": round(r["rev"], 2) if r else 0, "n": r["n"] if r else 0})
            t += 86400
    return {
        "orders": k["n"], "revenue": round(k["rev"], 2), "items": k["items"],
        "avg": round(k["rev"] / k["n"], 2) if k["n"] else 0,
        "scanned": k["scanned"], "corrected": k["corrected"],
        "field_acc": round(1 - k["corrected"] / k["scanned"], 4) if k["scanned"] else None,
        "daily": series,
        "hourly": [{"h": h, "rev": next((round(r["rev"], 2) for r in hourly if r["h"] == h), 0),
                    "n": next((r["n"] for r in hourly if r["h"] == h), 0)} for h in range(24)],
        "products": sorted([dict(r) for r in prod], key=lambda r: -(r["rev"] or 0)),
        "payments": [dict(r) for r in pay],
        "recent": [dict(r, items=items.get(r["id"], [])) for r in recent],
        "demo_orders": ndemo, "all_orders": nall,
    }


def make_demo(days=30):
    s = settings()
    prices = s["prices"]
    names = catalog(s["active_model"]) or NAMES
    rnd = random.Random(len(names))
    pop = [rnd.uniform(0.5, 1.5) for _ in names]
    rnd = random.Random()
    hours = [(7, .6), (8, 1.2), (9, 1.0), (10, .7), (11, .8), (12, 1.3), (13, .9),
             (14, .6), (15, .8), (16, 1.0), (17, 1.2), (18, .9), (19, .5)]
    n = 0
    conn = db()          # one transaction for the whole batch - a commit per order is ~80 ms on disk
    for d in range(days, -1, -1):
        day = time.localtime(time.time() - d * 86400)
        weekend = day.tm_wday >= 5
        for _ in range(int(rnd.gauss(24 if weekend else 17, 4))):
            h = rnd.choices([x for x, _ in hours], [w for _, w in hours])[0]
            ts = time.strftime("%Y-%m-%d", day) + " %02d:%02d:%02d" % (h, rnd.randint(0, 59), rnd.randint(0, 59))
            if d == 0 and ts > time.strftime("%Y-%m-%d %H:%M:%S"):
                continue
            picks = Counter(rnd.choices(range(len(names)), pop, k=max(1, int(rnd.expovariate(1 / 2.2)) + 1)))
            items = []
            for cls, q in picks.items():
                det = q
                r = rnd.random()
                if r < 0.04:
                    det = max(0, q - 1)       # missed one (stacked / touching)
                elif r < 0.06:
                    det = q + 1               # counted one twice
                price = prices.get(names[cls]) or [32, 29, 35, 32, 27, 25, 22, 30, 27, 25][cls % 10]
                items.append({"cls": cls, "name": names[cls], "qty": q, "detected": det, "price": price})
            add_order({"items": items, "payment": rnd.choices(["cash", "qr", "card"], [5, 4, 1])[0],
                       "model": s["active_model"]}, demo=True, ts=ts, conn=conn)
            n += 1
    conn.commit()
    conn.close()
    return n


# ================================================================ http

def lan_addresses():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))              # no packet is sent
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            if not info[4][0].startswith(("127.", "169.254.")):
                ips.add(info[4][0])
    except socket.gaierror:
        pass
    return sorted(ips)


ROUTES = []


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


class _Server(ThreadingHTTPServer):
    """Refuse a port another server already holds (instead of silently sharing it)."""
    allow_reuse_address = sys.platform != "win32"     # on Windows SO_REUSEADDR means "steal/share"

    def server_bind(self):
        if sys.platform == "win32" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    # ---- helpers
    def send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def json(self, obj, code=200):
        try:
            body = json.dumps(obj, ensure_ascii=False, allow_nan=False)
        except ValueError:
            # a diverged epoch leaves NaN/inf in the curves; browsers cannot parse those, so send null
            body = json.dumps(_finite(obj), ensure_ascii=False)
        self.send(code, body)

    def err(self, code, msg):
        self.json({"error": msg}, code)

    def raw(self, limit=MAX_UPLOAD):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise OverflowError
        self._body_read = True
        return self.rfile.read(n)

    def _drain(self):
        """Keep-alive: a body the handler never read would be parsed as the start of the
        next request on this connection (-> 501 'Unsupported method'). Read it away."""
        if getattr(self, "_body_read", False):
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = -1
        if n < 0 or n > MAX_UPLOAD:
            self.close_connection = True
        elif n:
            self.rfile.read(n)

    def body(self):
        return json.loads(self.raw(1024 * 1024) or b"{}")

    def _authed(self):
        if not TOKEN:
            return True, None
        q = parse_qs(urlparse(self.path).query)
        if secrets.compare_digest(q.get("t", [""])[0], TOKEN):
            return True, "studio_t=%s; Path=/; HttpOnly; SameSite=Strict" % TOKEN
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "studio_t" and secrets.compare_digest(v, TOKEN):
                return True, None
        return False, None

    def handle_any(self, method):
        self._body_read = False
        try:
            self._handle(method)
        finally:
            self._drain()

    def _handle(self, method):
        url = urlparse(self.path)
        path = unquote(url.path)
        ok, cookie = self._authed()
        if not ok:
            return self.send(403, "<meta charset=utf-8><p style='font:16px sans-serif;padding:24px'>"
                                  "ต้องเปิดด้วยลิงก์ที่มี token (?t=...) ที่แสดงตอนเปิด server</p>",
                             "text/html; charset=utf-8")
        self.q = {k: v[0] for k, v in parse_qs(url.query).items()}
        if method == "GET" and (path == "/" or path == "/index.html"):
            return self.send(200, (WEB / "index.html").read_bytes(), "text/html; charset=utf-8",
                             {"Set-Cookie": cookie} if cookie else None)
        if method == "GET" and path.startswith("/static/"):
            p = (WEB / path[len("/static/"):]).resolve()
            if WEB.resolve() not in p.parents or not p.is_file():
                return self.err(404, "not found")
            ctype = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            return self.send(200, p.read_bytes(), ctype)
        for m, rx, fn in ROUTES:
            if m == method:
                mt = rx.match(path)
                if mt:
                    try:
                        return fn(self, *mt.groups())
                    except KeyError as e:
                        return self.err(404, "ไม่พบ %s" % e)
                    except OverflowError:
                        return self.err(413, "ไฟล์ใหญ่เกิน 25 MB")
                    except (ValueError, TypeError) as e:
                        return self.err(400, "ข้อมูลไม่ถูกต้อง (%s)" % e)
                    except Exception as e:
                        import traceback
                        traceback.print_exc()
                        return self.err(500, "%s: %s" % (type(e).__name__, e))
        self.err(404, "not found")

    def do_GET(self):
        self.handle_any("GET")

    def do_POST(self):
        self.handle_any("POST")


def safe_split(split, name, splits=ALL_SPLITS):
    if split not in splits or not IMG_RE.match(name):
        raise ValueError("path")


# ---- app state

@route("GET", r"/api/state")
def r_state(h):
    s = settings()
    names = catalog(s["active_model"])
    lab = labels_map()
    h.json({"settings": s, "names": names, "thai": [lab.get(n, n) for n in names], "labels": lab,
            "models": bakery_models(), "datasets": list(datasets()), "lan": LAN_URLS,
            "token": bool(TOKEN), "port": PORT, "bases": BASES,
            "have_bases": [b["file"] for b in BASES if (MODELS / b["file"]).exists()]})


@route("POST", r"/api/settings")
def r_settings(h):
    h.json({"settings": save_settings(h.body())})


@route("GET", r"/api/system")
def r_system(h):
    js = jobs()
    running = [job_view(j) for j in js if j["state"] == "running"]
    h.json({"host": host_info(), "running": running,
            "queued": sum(1 for j in js if j["state"] == "queued"), "power": power.view()})


def model_dataset(model):
    """The dataset a model learned from: its training record, else a dataset with the same classes."""
    meta = jload(DATA / "meta" / (Path(model).stem + ".json"), {}) or {}
    if meta.get("dataset") in datasets():
        return meta["dataset"], "trained"
    names = catalog(model)
    for ds in datasets():
        try:
            if [c["name"] for c in ds_classes(ds)] == names:
                return ds, "classes"
        except OSError:
            pass
    return None, None


@route("GET", r"/api/samples")
def r_samples(h):
    """Photos for "random sample" on the scan page: images the model never trained on
    (test, else val) from the model's own dataset, so the result is a fair preview."""
    model = h.q.get("model") or settings()["active_model"]
    ds, why = model_dataset(model)
    if not ds:
        return h.json({"dataset": None, "split": None, "items": [], "why": None})
    items = [x for x in ds_items(ds) if x["labelled"] and x["n"]]
    for split in ("test", "val"):
        pick = [x["name"] for x in items if x["split"] == split]
        if pick:
            break
    else:
        split, pick = None, []
    h.json({"dataset": ds, "split": split, "items": pick, "why": why})


@route("POST", r"/api/power")
def r_power(h):
    h.json(power.configure(h.body()))


@route("POST", r"/api/power/(cancel|now)")
def r_power_op(h, op):
    h.json(power.cancel() if op == "cancel" else power.now())


# ---- models / predict

@route("GET", r"/api/models")
def r_models(h):
    active = settings()["active_model"]
    h.json({"models": [model_info(n, active) for n in bakery_models()], "active": active})


@route("GET", r"/api/models/([A-Za-z0-9_.-]+\.pt)")
def r_model(h, name):
    if name not in bakery_models():
        raise KeyError(name)
    h.json(model_info(name, settings()["active_model"], full=True))


@route("POST", r"/api/models/([A-Za-z0-9_.-]+\.pt)/note")
def r_model_note(h, name):
    if name not in bakery_models():
        raise KeyError(name)
    p = DATA / "meta" / (Path(name).stem + ".json")
    meta = jload(p, {}) or {}
    meta["note"] = str(h.body().get("note", ""))[:2000]
    jsave(p, meta)
    h.json({"ok": True})


@route("GET", r"/api/models/([A-Za-z0-9_.-]+\.pt)/download")
def r_model_dl(h, name):
    if name not in bakery_models():
        raise KeyError(name)
    h.send(200, (MODELS / name).read_bytes(), "application/octet-stream",
           {"Content-Disposition": 'attachment; filename="%s"' % name})


@route("GET", r"/evalimg/([A-Za-z0-9_.-]+__[A-Za-z0-9_-]+__\w+)/([A-Za-z0-9_.-]+\.(?:png|jpg))")
def r_evalimg(h, d, f):
    p = DATA / "evals" / d / f
    if not p.is_file():
        raise KeyError(f)
    h.send(200, p.read_bytes(), "image/png" if f.endswith(".png") else "image/jpeg",
           {"Cache-Control": "max-age=60"})


@route("POST", r"/api/predict")
def r_predict(h):
    s = settings()
    model = h.q.get("model") or (model_for(h.q["ds"]) if h.q.get("ds") else s["active_model"])
    if h.q.get("ds") and not model:
        return h.err(400, "ยังไม่มีโมเดลที่รู้จักสินค้าของชุดนี้ - ตีกล่องเองแล้วเทรนรอบแรกก่อน")
    if model not in bakery_models():
        return h.err(400, "ไม่รู้จักโมเดล")
    conf = min(0.95, max(0.01, float(h.q.get("conf", s["conf"]))))
    iou = min(0.95, max(0.1, float(h.q.get("iou", s["iou"]))))
    if h.q.get("ds"):
        safe_split(h.q.get("split", ""), h.q.get("name", ""))
        img = Image.open(ds_dir(h.q["ds"]) / "images" / h.q["split"] / h.q["name"])
    else:
        try:
            img = Image.open(io.BytesIO(h.raw()))
            img.load()
        except (OSError, Image.UnidentifiedImageError):
            return h.err(400, "อ่านไฟล์ภาพไม่ได้")
    h.json(predict(model, img, conf, iou))


@route("POST", r"/api/gradcam")
def r_gradcam(h):
    """Grad-CAM heatmap (RGBA PNG data-URL) for one model on a dataset photo or an uploaded one.
    box=cls,x1,y1,x2,y2 (normalised) explains one detection; without it, all of them."""
    from gradcam import gradcam
    s = settings()
    model = h.q.get("model") or (model_for(h.q["ds"]) if h.q.get("ds") else s["active_model"])
    if not model or model not in bakery_models():
        return h.err(400, "ไม่รู้จักโมเดล")
    if h.q.get("ds"):
        safe_split(h.q.get("split", ""), h.q.get("name", ""))
        img = Image.open(ds_dir(h.q["ds"]) / "images" / h.q["split"] / h.q["name"])
    else:
        try:
            img = Image.open(io.BytesIO(h.raw()))
            img.load()
        except (OSError, Image.UnidentifiedImageError):
            return h.err(400, "อ่านไฟล์ภาพไม่ได้")
    img = ImageOps.exif_transpose(img).convert("RGB")
    targets = []
    for part in filter(None, h.q.get("box", "").split(";")):
        v = [float(x) for x in part.split(",")]
        if len(v) == 5:
            targets.append((int(v[0]), tuple(min(1.0, max(0.0, x)) for x in v[1:])))
    conf = min(0.95, max(0.01, float(h.q.get("conf", s["conf"]))))
    with _gpu_lock:
        m = get_model(model)
        t = time.perf_counter()
        out = gradcam(m, model, (MODELS / model).stat().st_mtime, img, model_imgsz(m), targets, conf)
    out.update(model=model, ms=round((time.perf_counter() - t) * 1000, 1), target="box" if targets else "all")
    h.json(out)


@route("GET", r"/runimg/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+\.(?:png|jpg))")
def r_runimg(h, run, f):
    p = RUNS / run / f
    if not p.is_file():
        raise KeyError(f)
    h.send(200, p.read_bytes(), "image/png" if f.endswith(".png") else "image/jpeg",
           {"Cache-Control": "max-age=60"})


# ---- datasets

@route("GET", r"/api/datasets")
def r_datasets(h):
    h.json({"datasets": [ds_summary(n) for n in datasets()]})


@route("POST", r"/api/datasets")
def r_ds_create(h):
    b = h.body()
    if b.get("copy_from") and b["copy_from"] not in datasets():
        raise KeyError(b["copy_from"])
    if b.get("import_from") and not is_local(h):
        return h.err(403, "นำเข้าจากโฟลเดอร์ได้จากเครื่อง host เท่านั้น")
    h.json({"name": create_dataset(b.get("name", ""), b.get("copy_from") or None,
                                   b.get("classes"), b.get("import_from") or None)})


def _finite(o):
    """Copy of o with NaN / inf floats replaced by None (valid JSON)."""
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {k: _finite(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_finite(v) for v in o]
    return o


def delete_dataset(ds):
    """Move a dataset folder to <project>/_trash/datasets/ - never a hard delete,
    so it can be put back by moving the folder home again."""
    d = ds_dir(ds)
    if ds in LOCKED:
        raise ValueError("%s เป็นชุดหลักของทีม ลบจากที่นี่ไม่ได้" % ds)
    if any(j["state"] in ("running", "queued") and (j.get("config") or {}).get("dataset") == ds for j in jobs()):
        raise ValueError("มีงานเทรน/ประเมินที่ใช้ชุดนี้อยู่ หยุดงานก่อนแล้วค่อยลบ")
    for busy in (_imports.get(ds), _autolabel.get(ds)):
        if busy and busy.get("running"):
            raise ValueError("ชุดนี้กำลังนำเข้ารูปหรือ AI กำลังตีกล่อง รอให้เสร็จก่อน")
    dst = ROOT / "_trash" / "datasets" / ("%s_%s" % (ds, time.strftime("%Y%m%d%H%M%S")))
    dst.parent.mkdir(parents=True, exist_ok=True)
    with _state_lock:
        shutil.move(str(d), str(dst))
        _rs_cache.pop(ds, None)
        _imports.pop(ds, None)
        _autolabel.pop(ds, None)
        datasets_reset()
    shutil.rmtree(DATA / "thumbs" / ds, ignore_errors=True)    # cache only, rebuilt on demand
    return {"ok": True, "trash": str(dst)}


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/delete")
def r_ds_delete(h, ds):
    if not is_local(h):
        return h.err(403, "ลบชุดข้อมูลได้จากเครื่อง host เท่านั้น")
    try:
        h.json(delete_dataset(ds))
    except ValueError as e:
        h.err(409, str(e))


@route("POST", r"/api/pickdir")
def r_pickdir(h):
    if not is_local(h):
        return h.err(403, "เลือกโฟลเดอร์ได้จากเครื่อง host เท่านั้น")
    h.json({"path": pick_folder()})


@route("POST", r"/api/inspectdir")
def r_inspectdir(h):
    if not is_local(h):
        return h.err(403, "ดูโฟลเดอร์ได้จากเครื่อง host เท่านั้น")
    h.json(inspect_folder(h.body().get("path", "")))


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/import")
def r_import(h, ds):
    if not is_local(h):
        return h.err(403, "นำเข้าจากโฟลเดอร์ได้จากเครื่อง host เท่านั้น")
    j = _imports.get(ds)
    if j and j["running"]:
        return h.json(j)
    h.json(start_import(ds, h.body().get("path", ""), ds_classes(ds)))


_crop_cache = {}


def class_crops(ds, cls, n=4):
    """A few cut-outs of one class, so a person can tell what id N really is
    (exports from other tools often number classes in another order)."""
    key = (ds, cls, n, tuple(split_index(ds, sp) is not None and len(split_index(ds, sp)) for sp in ALL_SPLITS))
    if key in _crop_cache:
        return _crop_cache[key]
    d = ds_dir(ds)
    picks = []
    srcs = [(sp, f) for sp in ALL_SPLITS for f, ids in split_index(ds, sp) if ids and cls in ids]
    if not srcs:                                    # not adopted yet: look at the loose files
        if (d / "labels").is_dir():
            for e in os.scandir(d / "labels"):
                if len(srcs) >= 200 or not e.name.endswith(".txt"):
                    continue
                with open(e.path, errors="replace") as fh:
                    if any(l.split()[:1] and l.split()[0] in (str(cls), "%d.0" % cls) for l in fh):
                        stem = e.name[:-4]
                        for ext in IMG_EXT:
                            if (d / "images" / (stem + ext)).exists():
                                srcs.append((None, stem + ext))
                                break
    rnd = random.Random(cls)
    rnd.shuffle(srcs)
    for sp, f in srcs[:n * 3]:
        img_p = d / "images" / sp / f if sp else d / "images" / f
        lab = label_path(ds, sp, f) if sp else d / "labels" / (os.path.splitext(f)[0] + ".txt")
        try:
            im = Image.open(img_p).convert("RGB")
        except OSError:
            continue
        W, H = im.size
        for line in open(lab, errors="replace"):
            x = line.split()
            if len(x) == 5 and int(float(x[0])) == cls:
                cx, cy, w, h = map(float, x[1:])
                pad = 0.08
                box = (max(0, (cx - w / 2 - pad * w) * W), max(0, (cy - h / 2 - pad * h) * H),
                       min(W, (cx + w / 2 + pad * w) * W), min(H, (cy + h / 2 + pad * h) * H))
                if box[2] - box[0] > 8 and box[3] - box[1] > 8:
                    c = im.crop(box)
                    c.thumbnail((160, 160))
                    picks.append(c)
                break
        if len(picks) >= n:
            break
    if not picks:
        _crop_cache[key] = None
        return None
    sheet = Image.new("RGB", (len(picks) * 164 + 4, 168), (240, 236, 230))
    for i, c in enumerate(picks):
        sheet.paste(c, (4 + i * 164 + (160 - c.size[0]) // 2, 4 + (160 - c.size[1]) // 2))
    buf = io.BytesIO()
    sheet.save(buf, "JPEG", quality=82)
    _crop_cache[key] = buf.getvalue()
    return _crop_cache[key]


@route("GET", r"/api/datasets/([A-Za-z0-9_-]+)/crops/(\d+)\.jpg")
def r_crops(h, ds, cls):
    b = class_crops(ds, int(cls))
    if not b:
        return h.err(404, "ยังไม่มีกล่องของรหัสนี้")
    h.send(200, b, "image/jpeg", {"Cache-Control": "max-age=30"})


def dup_info(ds):
    """How many photos are augmented copies of the same shot (see group_key)."""
    names = [(sp, f) for sp in ALL_SPLITS for f in images(ds, sp)]
    groups = Counter(group_key(f) for _, f in names)
    return {"images": len(names), "groups": len(groups), "max_per_group": max(groups.values() or [0])}


def trim_groups(ds, keep):
    """Keep at most `keep` photos per shot; the rest go to _trash/trim_<time>/
    (labels too), so it can be undone by hand. Reviewed photos are kept first."""
    keep = max(1, int(keep))
    d = ds_dir(ds)
    trash = d / "_trash" / ("trim_" + time.strftime("%Y%m%d%H%M%S"))
    with _state_lock:
        st = review_state(ds)
        groups = {}
        for sp in ("train", "val", "test", "inbox"):
            for f in images(ds, sp):
                groups.setdefault(group_key(f), []).append((sp, f))
        moved = 0
        rev = {v: h for h, v in st["hash"].items()}
        for items in groups.values():
            if len(items) <= keep:
                continue
            items.sort(key=lambda x: (not st["done"].get(x[0] + "/" + x[1]), x[0] == "inbox", x[1]))
            for sp, f in items[keep:]:
                (trash / sp).mkdir(parents=True, exist_ok=True)
                shutil.move(str(d / "images" / sp / f), str(trash / sp / f))
                lp = label_path(ds, sp, f)
                if lp.exists():
                    shutil.move(str(lp), str(trash / sp / lp.name))
                key = sp + "/" + f
                for k in ("done", "by", "auto"):
                    st[k].pop(key, None)
                h = rev.get(key)
                if h:
                    st["hash"].pop(h, None)
                moved += 1
        save_review_state(ds, st)
    touch_labels(ds)
    write_yaml(ds)
    return {"removed": moved, "trash": str(trash)}


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/trim")
def r_trim(h, ds):
    j = _imports.get(ds)
    if j and j["running"]:
        return h.err(409, "รอให้การนำเข้าเสร็จก่อน")
    h.json(trim_groups(ds, h.body().get("keep", 1)))


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/adopt")
def r_adopt(h, ds):
    j = _imports.get(ds)
    if j and j["running"]:
        return h.json(j)
    h.json(adopt_loose(ds))


@route("GET", r"/api/datasets/([A-Za-z0-9_-]+)/classes")
def r_classes_get(h, ds):
    sm = ds_summary(ds)
    lmax = (sm["loose"] or {}).get("max_cls", -1)
    h.json({"classes": ds_classes(ds), "usage": class_usage(ds), "locked": ds in LOCKED,
            "max_cls": max(sm["max_cls"], lmax), "placeholder": sm["placeholder"]})


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/classes")
def r_classes(h, ds):
    b = h.body()
    set_classes(ds, b.get("classes"), b.get("remove"))
    h.json({"classes": ds_classes(ds), "usage": class_usage(ds), "locked": ds in LOCKED})


@route("GET", r"/api/datasets/([A-Za-z0-9_-]+)/steps")
def r_steps(h, ds):
    h.json(ds_steps(ds))


@route("GET", r"/api/datasets/([A-Za-z0-9_-]+)")
def r_ds(h, ds):
    out = ds_summary(ds)
    out["items"] = ds_items(ds)
    al = _autolabel.get(ds)
    out["autolabel"] = al
    h.json(out)


@route("GET", r"/api/datasets/([A-Za-z0-9_-]+)/labels/(\w+)/([^/]+)")
def r_labels(h, ds, split, name):
    safe_split(split, name)
    h.json({"boxes": read_boxes(ds, split, name)})


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/labels/(\w+)/([^/]+)")
def r_labels_save(h, ds, split, name):
    safe_split(split, name)
    b = h.body()
    if not (ds_dir(ds) / "images" / split / name).exists():
        raise KeyError(name)
    n = write_boxes(ds, split, name, b.get("boxes", []))
    key = split + "/" + name
    with _state_lock:
        st = review_state(ds)
        if b.get("done"):
            st["done"][key] = True
            st["by"][key] = str(b.get("by") or "")[:24]
        else:
            st["done"].pop(key, None)
            st["by"].pop(key, None)
        if b.get("touched"):
            st["auto"].pop(key, None)
        save_review_state(ds, st)
    h.json({"ok": True, "n": n})


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/upload")
def r_upload(h, ds):
    ds_dir(ds)
    raw = h.raw()
    try:
        out = save_upload(ds, raw, h.q.get("filename", ""))
    except (OSError, Image.UnidentifiedImageError):
        return h.err(400, "อ่านไฟล์ภาพไม่ได้")
    h.json(out)


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/autolabel")
def r_autolabel(h, ds):
    ds_dir(ds)
    if not model_for(ds):
        return h.err(400, "ยังไม่มีโมเดลที่รู้จักสินค้าของชุดนี้ - ตีกล่องเองแล้วเทรนรอบแรกก่อน")
    b = h.body()
    h.json(autolabel(ds, bool(b.get("redo") or b.get("overwrite"))))


@route("GET", r"/api/datasets/([A-Za-z0-9_-]+)/autolabel")
def r_autolabel_get(h, ds):
    ds_dir(ds)
    h.json(_autolabel.get(ds) or {"running": False})


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/review_all")
def r_review_all(h, ds):
    ds_dir(ds)
    al = _autolabel.get(ds)
    if al and al["running"]:
        return h.err(409, "รอให้ AI ตีกล่องเสร็จก่อน")
    b = h.body()
    h.json(mark_all_reviewed(ds, "inbox" if b.get("scope") == "inbox" else "all", b.get("by")))


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/reveal")
def r_reveal(h, ds):
    # Opens the folder in Explorer on the host's own screen, so only the host may ask.
    if not is_local(h):
        return h.err(403, "เปิดโฟลเดอร์ได้จากเครื่อง host เท่านั้น")
    p = ds_dir(ds)
    sub = h.body().get("split")
    if sub:
        if sub not in ALL_SPLITS:
            raise ValueError("split")
        p = p / "images" / sub
        p.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(str(p))
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(p)])
    h.json({"ok": True, "path": str(p)})


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/distribute")
def r_distribute(h, ds):
    b = h.body()
    if b.get("mode") not in SPLITS + ("ratio",):
        raise ValueError("mode")
    ratio = None
    if b.get("ratio") is not None:
        ratio = [max(0, int(x)) for x in b["ratio"]][:3]
        if len(ratio) != 3 or sum(ratio) != 100 or ratio[0] < 1:
            raise ValueError("สัดส่วนต้องรวมกันได้ 100 และ train ต้องมากกว่า 0")
        if b.get("remember"):
            save_settings({"split_ratio": ratio}) if ratio[0] >= 50 else None
    h.json({"moved": distribute(ds, b["mode"], b.get("only_done", True), ratio)})


@route("POST", r"/api/datasets/([A-Za-z0-9_-]+)/image/(\w+)/([^/]+)/(move|delete)")
def r_image_op(h, ds, split, name, op):
    safe_split(split, name)
    if not (ds_dir(ds) / "images" / split / name).exists():
        raise KeyError(name)
    if op == "delete":
        trash_image(ds, split, name)
    else:
        to = h.body().get("to")
        if to not in ALL_SPLITS or to == split:
            raise ValueError("to")
        move_image(ds, split, name, to)
        write_yaml(ds) if to == "test" or split == "test" else None
    h.json({"ok": True})


@route("GET", r"/img/([A-Za-z0-9_-]+)/(\w+)/([^/]+)")
def r_img(h, ds, split, name):
    safe_split(split, name)
    p = ds_dir(ds) / "images" / split / name
    if not p.exists():
        raise KeyError(name)
    h.send(200, p.read_bytes(), "image/jpeg", {"Cache-Control": "max-age=300"})


@route("GET", r"/thumb/([A-Za-z0-9_-]+)/(\w+)/([^/]+)")
def r_thumb(h, ds, split, name):
    safe_split(split, name)
    if not (ds_dir(ds) / "images" / split / name).exists():
        raise KeyError(name)
    h.send(200, thumb(ds, split, name), "image/jpeg", {"Cache-Control": "max-age=300"})


# ---- training / jobs

def check_train_config(c):
    if c.get("dataset") not in datasets():
        raise ValueError("dataset")
    base = c.get("base", "")
    if base not in [b["file"] for b in BASES] and base not in bakery_models():
        raise ValueError("base")
    c["epochs"] = min(1000, max(1, int(c.get("epochs", 100))))
    c["patience"] = min(1000, max(0, int(c.get("patience", 30))))
    c["imgsz"] = int(c.get("imgsz", 640))
    if c["imgsz"] % 32 or not 160 <= c["imgsz"] <= 1920:
        raise ValueError("imgsz")
    b = c.get("batch", 16)
    c["batch"] = -1 if b in (-1, "-1", "auto") else min(256, max(1, int(b)))
    if c.get("name") and not NAME_RE.match(c["name"]):
        raise ValueError("name")
    if c.get("optimizer", "auto") not in ("auto", "SGD", "AdamW", "Adam"):
        raise ValueError("optimizer")
    aug = {}
    for k, lo, hi in (("fliplr", 0, 1), ("flipud", 0, 1), ("degrees", 0, 180), ("mosaic", 0, 1),
                      ("mixup", 0, 1), ("scale", 0, 0.9), ("translate", 0, 0.9), ("hsv_h", 0, 1),
                      ("hsv_s", 0, 1), ("hsv_v", 0, 1), ("close_mosaic", 0, 100)):
        if k in (c.get("aug") or {}):
            aug[k] = min(hi, max(lo, float(c["aug"][k])))
            if k == "close_mosaic":
                aug[k] = int(aug[k])
    c["aug"] = aug
    if c.get("cache") not in (None, False, "ram", "disk"):
        raise ValueError("cache")
    return c


@route("POST", r"/api/train/estimate")
def r_estimate(h):
    h.json(estimate(check_train_config(h.body())))


@route("POST", r"/api/train")
def r_train(h):
    b = h.body()
    s = settings()
    made = []
    for c in b.get("configs", []):
        c = check_train_config(c)
        if not images(c["dataset"], "train") or not images(c["dataset"], "val"):
            return h.err(400, "ชุดข้อมูลต้องมีภาพทั้ง train และ val")
        c.setdefault("name", "%s_%s" % (Path(c["base"]).stem.replace("_best", "-ft"), c["dataset"]))
        c["conf"], c["iou"] = s["conf"], s["iou"]
        made.append(new_job("train", c, c["name"]))
    h.json({"jobs": made})


@route("GET", r"/api/jobs")
def r_jobs(h):
    h.json({"jobs": [job_view(j) for j in reversed(jobs())], "power": power.view()})


@route("GET", r"/api/jobs/([\w-]+)")
def r_job(h, jid):
    j = next((x for x in jobs() if x["id"] == jid), None)
    if not j:
        raise KeyError(jid)
    h.json(job_view(j, full=True))


@route("POST", r"/api/jobs/([\w-]+)/(stop|resume|remove)")
def r_job_op(h, jid, op):
    j = next((x for x in jobs() if x["id"] == jid), None)
    if not j:
        raise KeyError(jid)
    if op == "stop":
        stop_job(jid)
    elif op == "resume":
        run = j.get("run")
        if j["kind"] != "train" or not run or not (RUNS / run / "weights" / "last.pt").exists():
            return h.err(400, "รอบนี้ไม่มี last.pt ให้เทรนต่อ")
        c = dict(j["config"], resume_run=run)
        new_job("train", c, j["title"] + " (ต่อ)")
    else:
        if j["state"] == "running":
            return h.err(400, "หยุดงานก่อนแล้วค่อยลบ")
        with _state_lock:
            save_jobs([x for x in jobs() if x["id"] != jid])
        shutil.rmtree(JOBS / jid, ignore_errors=True)
    h.json({"ok": True})


@route("POST", r"/api/eval")
def r_eval(h):
    b = h.body()
    s = settings()
    made = []
    for m in b.get("models", []):
        if m not in bakery_models():
            raise ValueError("model")
        if b.get("split") not in yaml_splits(b.get("dataset", "")):
            raise ValueError("split")
        c = {"model": m, "dataset": b["dataset"], "split": b["split"], "conf": s["conf"], "iou": s["iou"]}
        made.append(new_job("eval", c, "ประเมิน %s บน %s/%s" % (m, b["dataset"], b["split"])))
    h.json({"jobs": made})


@route("GET", r"/api/eval/([A-Za-z0-9_.-]+)/([A-Za-z0-9_-]+)/(\w+)")
def r_eval_get(h, model, ds, split):
    e = jload(eval_path(model, ds, split))
    if not e:
        raise KeyError("eval")
    h.json(e)


@route("GET", r"/api/curve/([A-Za-z0-9_.-]+)")
def r_curve(h, run):
    if not (RUNS / run).is_dir():
        raise KeyError(run)
    files = [f.name for f in sorted((RUNS / run).glob("*.png"))]
    h.json({"curve": run_curve(RUNS / run), "args": run_args(RUNS / run), "files": files})


# ---- sales

@route("POST", r"/api/sales")
def r_sale(h):
    h.json(add_order(h.body()))


@route("GET", r"/api/sales/stats")
def r_sales_stats(h):
    h.json(sales_stats(int(h.q.get("days", 7)), h.q.get("demo", "1") == "1"))


@route("POST", r"/api/sales/demo")
def r_sales_demo(h):
    h.json({"added": make_demo(min(90, max(1, int(h.body().get("days", 30)))))})


@route("POST", r"/api/sales/clear_demo")
def r_sales_clear(h):
    with db() as c:
        c.execute("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE demo=1)")
        n = c.execute("DELETE FROM orders WHERE demo=1").rowcount
    h.json({"deleted": n})


@route("GET", r"/api/sales/export\.csv")
def r_sales_csv(h):
    import csv
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["order_id", "time", "product", "thai", "qty", "detected_by_ai", "price", "line_total",
                "payment", "demo"])
    with db() as c:
        lab = labels_map()
        for r in c.execute("SELECT o.id, o.ts, i.name, i.qty, i.detected, i.price, o.payment, o.demo"
                           " FROM orders o JOIN order_items i ON i.order_id=o.id ORDER BY o.ts"):
            n = r["name"] or "?"
            w.writerow([r["id"], r["ts"], n, lab.get(n, n), r["qty"], r["detected"], r["price"],
                        r["qty"] * r["price"], r["payment"], r["demo"]])
    h.send(200, "﻿" + buf.getvalue(), "text/csv; charset=utf-8",
           {"Content-Disposition": 'attachment; filename="sales_%s.csv"' % time.strftime("%Y%m%d")})


# ================================================================ main

def main():
    global TOKEN, LAN_URLS, PORT
    lan = "--lan" in sys.argv
    if "--port" in sys.argv:
        PORT = int(sys.argv[sys.argv.index("--port") + 1])
    init_db()
    # a server restart must not orphan running jobs: the worker keeps writing
    # its files, so just keep watching (or mark it failed if it died)
    threading.Thread(target=job_loop, daemon=True).start()
    if lan:
        # same token across restarts, so links already on phones keep working
        # (delete studio_data/lan_token.txt to issue a new one)
        tp = DATA / "lan_token.txt"
        TOKEN = tp.read_text().strip() if tp.exists() else ""
        if not re.match(r"^[A-Za-z0-9_-]{8,}$", TOKEN):
            TOKEN = secrets.token_urlsafe(9)
            tp.write_text(TOKEN)
    try:
        srv = _Server(("0.0.0.0" if lan else "127.0.0.1", PORT), Handler)
    except OSError:
        # Windows otherwise lets a 2nd server bind the same port, and the OLD one keeps answering
        print("Port %d is already in use - an older Bakery Studio may still be running." % PORT)
        print("  stop it:  Get-NetTCPConnection -LocalPort %d -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }" % PORT)
        print("  or use another port:  python studio/server.py --port %d" % (PORT + 1))
        sys.exit(1)
    s = settings()
    if s["active_model"]:
        from PIL import Image as _I
        predict(s["active_model"], _I.new("RGB", (640, 640)), 0.5, 0.5)    # warm-up
    host_info()
    local = "http://127.0.0.1:%d/" % PORT + ("?t=" + TOKEN if TOKEN else "")
    print("Bakery Studio")
    print("  this computer: %s" % local)
    if lan:
        LAN_URLS = ["http://%s:%d/?t=%s" % (ip, PORT, TOKEN) for ip in lan_addresses()]
        print("\n  phones / teammates on the same Wi-Fi:")
        for u in LAN_URLS:
            print("    " + u)
        print("\n  if a phone cannot connect, allow the port in an ADMIN PowerShell:")
        print('    New-NetFirewallRule -DisplayName "bakery studio" -Direction Inbound '
              '-LocalPort %d -Protocol TCP -Action Allow' % PORT)
    print("\nCtrl+C to stop")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(local)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
