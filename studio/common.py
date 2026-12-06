# -*- coding: utf-8 -*-
"""Paths, dataset helpers and model evaluation shared by the server and the
training worker. Nothing here starts threads or holds global state beyond a
small cache, so both processes can import it.
"""
import os, sys, json, re, time, shutil, tempfile
from pathlib import Path
from collections import Counter

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from classes import NAMES, THAI          # noqa: E402  (the original 10 Yamazaki classes)

MODELS = ROOT / "models"
RUNS = ROOT / "runs"
DSROOT = ROOT / "datasets"               # datasets created from the studio
DATA = ROOT / "studio_data"              # settings, sales db, jobs, evals, caches
SPLITS = ("train", "val", "test")
ALL_SPLITS = SPLITS + ("inbox",)         # inbox = uploaded, not yet in any split
IMG_RE = re.compile(r"^[A-Za-z0-9_.-]+\.jpg$")
NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")

for _d in ("evals", "jobs", "meta", "thumbs", "cache"):
    (DATA / _d).mkdir(parents=True, exist_ok=True)


def jload(p, default=None):
    try:
        with open(p, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def jsave(p, obj):
    """Write via a temp file so a reader never sees half a file."""
    p = Path(p)
    tmp = p.with_suffix(p.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)
    # Windows refuses to replace a file another process has open (the server
    # polling status.json, an antivirus scan...). Usually that lasts a few ms;
    # if it does not clear, write in place (readers already tolerate a torn file).
    for i in range(12):
        try:
            os.replace(tmp, p)
            return
        except PermissionError:
            time.sleep(0.01 * (1 + i))
    with open(p, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)
    try:
        os.remove(tmp)
    except OSError:
        pass


# ---------------------------------------------------------------- datasets

_ds_cache = {"t": 0.0, "v": None}


def datasets_reset():
    _ds_cache["t"] = 0.0


def datasets():
    """name -> folder, for every folder holding a data.yaml. Cached for 2 s:
    label_path() calls this once per file, and a 12k-image dataset made that
    a directory scan 12k times per request."""
    if _ds_cache["v"] is not None and time.time() - _ds_cache["t"] < 2:
        return _ds_cache["v"]
    out = {}
    for base in (ROOT, DSROOT):
        if not base.is_dir():
            continue
        for p in sorted(base.iterdir()):
            if p.is_dir() and (p / "data.yaml").exists() and NAME_RE.match(p.name):
                out.setdefault(p.name, p)
    _ds_cache.update(t=time.time(), v=out)
    return out


def ds_dir(name):
    d = datasets().get(name)
    if d is None:
        raise KeyError(name)
    return d


def images(ds, split):
    d = ds_dir(ds) / "images" / split
    return sorted(f for f in os.listdir(d) if IMG_RE.match(f)) if d.is_dir() else []


def label_path(ds, split, name):
    return ds_dir(ds) / "labels" / split / (os.path.splitext(name)[0] + ".txt")


def read_boxes(ds, split, name):
    p = label_path(ds, split, name)
    out = []
    if p.exists():
        for line in open(p):
            f = line.split()
            if len(f) == 5:
                out.append({"cls": int(float(f[0])), "cx": float(f[1]), "cy": float(f[2]),
                            "w": float(f[3]), "h": float(f[4])})
    return out


def write_boxes(ds, split, name, boxes):
    nc = len(ds_classes(ds))
    lines = []
    for b in boxes:
        cls = int(b["cls"])
        vals = [float(b["cx"]), float(b["cy"]), float(b["w"]), float(b["h"])]
        if not (0 <= cls < nc) or vals[2] <= 0 or vals[3] <= 0:
            continue
        vals = [min(1.0, max(0.0, v)) for v in vals]
        lines.append("%d %.6f %.6f %.6f %.6f" % (cls, *vals))
    p = label_path(ds, split, name)
    p.parent.mkdir(parents=True, exist_ok=True)
    touch_labels(ds)
    with open(p, "w") as fh:
        fh.write("\n".join(lines) + ("\n" if lines else ""))
    return len(lines)


CLS_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def parse_names(txt):
    """[(name, label)] from a data.yaml. Handles the block form `  0: name  # label`,
    `  - name` and the inline `names: [a, b]`. The comment after a name is the
    shop's display label (Thai etc.), which Ultralytics simply ignores."""
    out = []
    m = re.search(r"^names\s*:\s*\[(.*?)\]", txt, re.M | re.S)
    if m:
        for part in m.group(1).split(","):
            n = part.strip().strip("'\"")
            if n:
                out.append((n, n))
        return out
    lines = txt.splitlines()
    for k, line in enumerate(lines):
        if re.match(r"^names\s*:\s*(#.*)?$", line):
            for ln in lines[k + 1:]:
                if not ln.strip():
                    continue
                if not ln.startswith((" ", "	", "-")):
                    break
                body, _, com = ln.partition("#")
                body = body.strip()
                mm = re.match(r"^(?:-\s*|\d+\s*:\s*)(.+)$", body)
                if mm:
                    n = mm.group(1).strip().strip("'\"")
                    out.append((n, com.strip() or THAI.get(n, n)))
            break
    return out


_cls_cache = {}


def ds_classes(ds):
    """[{"name", "label"}] for a dataset, read from its data.yaml (cached by mtime)."""
    p = ds_dir(ds) / "data.yaml"
    mt = p.stat().st_mtime
    hit = _cls_cache.get(str(p))
    if hit and hit[0] == mt:
        return hit[1]
    cl = [{"name": n, "label": lab} for n, lab in parse_names(p.read_text(encoding="utf-8"))]
    _cls_cache[str(p)] = (mt, cl)
    return cl


def write_yaml(ds, classes=None):
    """(Re)write data.yaml. A split is listed only once it has images, because
    Ultralytics refuses a split folder that is empty."""
    d = ds_dir(ds)
    classes = ds_classes(ds) if classes is None else classes
    lines = ["# %s - written by Bakery Studio" % ds,
             "path: %s" % d.as_posix()]
    for s in SPLITS:
        if images(ds, s) or s in ("train", "val"):
            lines.append("%s: images/%s" % (s, s))
    lines += ["", "nc: %d" % len(classes), "names:"]
    lines += ["  %d: %s   # %s" % (i, c["name"], " ".join(c["label"].replace("#", "").split()) or c["name"])
              for i, c in enumerate(classes)]
    (d / "data.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def sync_yaml_path(ds):
    """A dataset folder that was renamed, moved or copied keeps the old `path:` in its
    data.yaml, and Ultralytics then looks for images in the old place. Point it at the
    folder it is actually in; only that one line changes. Returns True if it was fixed."""
    p = ds_dir(ds) / "data.yaml"
    txt = p.read_text(encoding="utf-8")
    want = ds_dir(ds).resolve().as_posix()
    m = re.search(r"^path:[ \t]*(.*?)[ \t]*$", txt, re.M)
    if m and Path(m.group(1).strip("'\"")).resolve() == Path(want):
        return False
    line = "path: %s" % want
    txt = txt[:m.start()] + line + txt[m.end():] if m else line + "\n" + txt
    p.write_text(txt, encoding="utf-8")
    return True


def yaml_splits(ds):
    """Splits data.yaml actually declares (val on an undeclared split fails)."""
    txt = (ds_dir(ds) / "data.yaml").read_text(encoding="utf-8")
    return [s for s in SPLITS if re.search(r"^%s\s*:" % s, txt, re.M)]


_LABEL_VER = Counter()      # bumped on every label write in this process
_split_cache = {}


def touch_labels(ds):
    _LABEL_VER[ds] += 1


def _mt(p):
    try:
        return os.stat(p).st_mtime_ns
    except OSError:
        return 0


def split_index(ds, split):
    """[(image name, [class ids] or None if it has no label file)] for one split,
    reading each label file once and caching until something changes. File
    edits do not change a folder's mtime, so writes also bump _LABEL_VER."""
    d = ds_dir(ds)
    key = (_mt(d / "images" / split), _mt(d / "labels" / split), _LABEL_VER[ds])
    hit = _split_cache.get((ds, split))
    if hit and hit[0] == key:
        return hit[1]
    ld = d / "labels" / split
    have = set(os.listdir(ld)) if ld.is_dir() else set()
    out = []
    for f in images(ds, split):
        t = os.path.splitext(f)[0] + ".txt"
        if t not in have:
            out.append((f, None))
            continue
        ids = []
        with open(ld / t) as fh:
            for line in fh:
                x = line.split()
                if len(x) == 5:
                    try:
                        ids.append(int(float(x[0])))
                    except ValueError:
                        pass
        out.append((f, ids))
    _split_cache[(ds, split)] = (key, out)
    return out


def count_split(ds, split):
    """Images, boxes per class and items per image for one split."""
    cls = Counter()
    per_img = Counter()
    labelled = 0
    idx = split_index(ds, split)
    for f, ids in idx:
        if ids is not None:
            labelled += 1
        ids = ids or []
        per_img[len(ids)] += 1
        cls.update(ids)
    nc = len(ds_classes(ds))
    return {"images": len(idx), "labelled": labelled, "boxes": sum(cls.values()),
            "per_class": [cls[i] for i in range(nc)],
            "out_of_range": sum(v for k, v in cls.items() if not 0 <= k < nc),
            "max_cls": max(cls) if cls else -1,
            "per_image": {str(k): v for k, v in sorted(per_img.items())}}


# ---------------------------------------------------------------- models

def run_of(model_file):
    """The runs/ folder a weight came from, if we can tell."""
    meta = jload(DATA / "meta" / (Path(model_file).stem + ".json"), {}) or {}
    if meta.get("run") and (RUNS / meta["run"]).is_dir():
        return RUNS / meta["run"]
    stem = Path(model_file).stem
    if stem.endswith("_best") and (RUNS / stem[:-5]).is_dir():
        return RUNS / stem[:-5]
    return None


def run_args(run_dir):
    """args.yaml as a flat dict (simple key: value lines only)."""
    out = {}
    p = Path(run_dir) / "args.yaml"
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            if ":" in line and not line.startswith(" "):
                k, v = line.split(":", 1)
                out[k.strip()] = v.strip()
    return out


def run_curve(run_dir):
    """results.csv as {column: [values]} with short column names."""
    p = Path(run_dir) / "results.csv"
    if not p.exists():
        return {}
    rows = [l.split(",") for l in p.read_text().strip().splitlines()]
    if len(rows) < 2:
        return {}
    head = [h.strip().replace("metrics/", "").replace("(B)", "") for h in rows[0]]
    cols = {h: [] for h in head}
    for r in rows[1:]:
        if len(r) != len(head):
            continue
        for h, v in zip(head, r):
            try:
                cols[h].append(float(v))
            except ValueError:
                cols[h].append(None)
    return cols


def model_imgsz(yolo):
    try:
        return int(yolo.ckpt.get("train_args", {}).get("imgsz", 640))
    except Exception:
        return 640


def eval_path(model_name, ds, split):
    return DATA / "evals" / ("%s__%s__%s.json" % (Path(model_name).stem, ds, split))


def eval_plot_dir(model_name, ds, split):
    """Ultralytics' own plots for one evaluation (confusion matrix, PR curve...), for reports."""
    return DATA / "evals" / ("%s__%s__%s" % (Path(model_name).stem, ds, split))


def _iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / u if u > 0 else 0.0


def match_boxes(gt, pred, thr=0.5):
    """Greedy and class-agnostic: the most confident prediction takes the GT box
    it overlaps most. gt = [(cls, xyxy)], pred = [(cls, conf, xyxy)].
    Returns [(gt_cls | None, pred_cls | None, conf, iou)], None = background."""
    used, out = set(), []
    for pc, conf, pb in sorted(pred, key=lambda x: -x[1]):
        best, bi = thr, None
        for k, (gc, gb) in enumerate(gt):
            if k not in used:
                v = _iou(gb, pb)
                if v >= best:
                    best, bi = v, k
        if bi is None:
            out.append((None, pc, conf, 0.0))
        else:
            used.add(bi)
            out.append((gt[bi][0], pc, conf, best))
    out += [(gc, None, 0.0, 0.0) for k, (gc, gb) in enumerate(gt) if k not in used]
    return out


def _thin(xs, n=101):
    """n evenly spaced points of a 1000-point Ultralytics curve, rounded."""
    xs = [float(v) for v in xs]
    if len(xs) > n:
        step = (len(xs) - 1) / (n - 1)
        xs = [xs[round(i * step)] for i in range(n)]
    return [round(v, 4) for v in xs]


def evaluate(model_name, ds, split, conf=0.5, iou=0.5, progress=None):
    """Standard detection metrics plus the checkout view (was every tray
    counted exactly right?), a confusion matrix at the shop's own conf/iou,
    per-class precision/recall, PR and F1-confidence curves, and speed.
    Saved next to the other evals (with Ultralytics' plot images) and returned."""
    from ultralytics import YOLO
    sync_yaml_path(ds)

    mpath = MODELS / model_name
    m = YOLO(str(mpath))
    imgsz = model_imgsz(m)
    yaml = ds_dir(ds) / "data.yaml"
    names = [c["name"] for c in ds_classes(ds)]
    nc = len(names)
    tmp = tempfile.mkdtemp(dir=str(DATA / "cache"))
    if progress:
        progress("val", 0, 1)
    plots = eval_plot_dir(model_name, ds, split)
    try:
        r = m.val(data=str(yaml), split=split, imgsz=imgsz, workers=0, plots=True,
                  verbose=False, project=tmp, name="v")
        shutil.rmtree(plots, ignore_errors=True)
        plots.mkdir(parents=True, exist_ok=True)
        for f in Path(tmp, "v").glob("*.*"):
            if f.suffix.lower() in (".png", ".jpg"):
                shutil.copy2(f, plots / f.name)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    box = r.box
    p, rr = float(box.mp), float(box.mr)
    idx = [int(c) for c in box.ap_class_index]
    per_class = {}
    for i, c in enumerate(idx):
        if c < nc:
            per_class[names[c]] = {"ap50": round(float(box.ap50[i]), 4), "ap": round(float(box.ap[i]), 4)}
    curves = {}
    try:
        # [x, y (one row per class), xlabel, ylabel] for PR, F1-conf, P-conf, R-conf
        for key, item in zip(("pr", "f1", "p", "r"), r.curves_results):
            x, y = item[0], [list(v) for v in item[1]]
            mean = [sum(col) / len(col) for col in zip(*y)] if y else []
            curves[key] = {"x": _thin(x), "mean": _thin(mean),
                           "cls": {names[c]: _thin(v) for c, v in zip(idx, y) if c < nc} if len(y) == len(idx) else {}}
    except Exception as e:                       # curves are a bonus; never fail the eval over them
        curves = {"error": str(e)}

    files = images(ds, split)
    tray_ok = item_ok = n_true = n_pred = extra = missed = 0
    cm = [[0] * (nc + 1) for _ in range(nc + 1)]     # rows = true, cols = predicted, last = background
    hist = {"tp": [0] * 20, "fp": [0] * 20}          # confidence of right / wrong boxes
    ious, times, wrong = [], [], []
    for k, f in enumerate(files):
        if progress:
            progress("count", k, len(files))
        gtb = read_boxes(ds, split, f)
        true = Counter(b["cls"] for b in gtb)
        t = time.perf_counter()
        res = m.predict(str(ds_dir(ds) / "images" / split / f), conf=conf, iou=iou,
                        imgsz=imgsz, verbose=False)[0]
        if k:                                   # the first call includes warm-up
            times.append((time.perf_counter() - t) * 1000)
        pcls = [int(c) for c in res.boxes.cls.tolist()]
        pred = Counter(pcls)
        item_ok += sum((true & pred).values())
        n_true += sum(true.values())
        n_pred += sum(pred.values())
        extra += sum((pred - true).values())
        missed += sum((true - pred).values())
        gt = [(b["cls"], (b["cx"] - b["w"] / 2, b["cy"] - b["h"] / 2, b["cx"] + b["w"] / 2, b["cy"] + b["h"] / 2))
              for b in gtb]
        pr = [(c, float(s), tuple(float(v) for v in xy))
              for c, s, xy in zip(pcls, res.boxes.conf.tolist(), res.boxes.xyxyn.tolist())]
        for gc, pc, s, v in match_boxes(gt, pr):
            a = nc if gc is None or not 0 <= gc < nc else gc
            b = nc if pc is None or not 0 <= pc < nc else pc
            cm[a][b] += 1
            if pc is not None:
                hist["tp" if gc == pc else "fp"][min(19, int(s * 20))] += 1
                if gc == pc:
                    ious.append(v)
        if true == pred:
            tray_ok += 1
        elif len(wrong) < 60:
            nm = lambda c: names[c] if c < len(names) else "#%d" % c
            wrong.append({"name": f, "true": {nm(c): v for c, v in true.items()},
                          "pred": {nm(c): v for c, v in pred.items()}})
    for i, name in enumerate(names):            # precision / recall at the shop's own threshold
        tp = cm[i][i]
        fp = sum(cm[j][i] for j in range(nc + 1)) - tp
        fn = sum(cm[i]) - tp
        d = per_class.setdefault(name, {"ap50": None, "ap": None})
        d.update(support=sum(cm[i]), tp=tp, fp=fp, fn=fn,
                 precision=round(tp / (tp + fp), 4) if tp + fp else None,
                 recall=round(tp / (tp + fn), 4) if tp + fn else None)
    n = max(1, len(files))
    out = {
        "model": model_name, "model_mtime": os.path.getmtime(mpath),
        "dataset": ds, "split": split, "images": len(files), "boxes": n_true,
        "precision": round(p, 4), "recall": round(rr, 4),
        "f1": round(2 * p * rr / (p + rr), 4) if p + rr else 0.0,
        "map50": round(float(box.map50), 4), "map": round(float(box.map), 4),
        "map75": round(float(box.map75), 4),
        "per_class": per_class, "names": names,
        "confusion": cm, "curves": curves, "conf_hist": hist,
        "mean_iou": round(sum(ious) / len(ious), 4) if ious else None,
        "tray_acc": round(tray_ok / n, 4), "tray_ok": tray_ok,
        "item_acc": round(item_ok / max(1, n_true), 4), "item_ok": item_ok,
        "pred_items": n_pred, "extra": extra, "missed": missed,
        "ms": round(sum(times) / len(times), 1) if times else None,
        "conf": conf, "iou": iou, "imgsz": imgsz,
        "plots": sorted(f.name for f in plots.glob("*.*")) if plots.is_dir() else [],
        "created": time.strftime("%Y-%m-%d %H:%M:%S"), "wrong": wrong,
    }
    jsave(eval_path(model_name, ds, split), out)
    return out
