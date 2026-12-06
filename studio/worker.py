# -*- coding: utf-8 -*-
"""Runs one training or evaluation job in its own process.

    python studio/worker.py studio_data/jobs/<id>

The server launches this and only watches files: status.json here, and the
run's results.csv. That keeps the web server responsive during a long
training, lets a job survive a server restart, and makes Stop a plain
process kill (Ultralytics saves last.pt after every epoch, so a stopped run
can be resumed).
"""
import os, sys, time, shutil, traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import MODELS, RUNS, DATA, NAMES, jload, jsave, ds_dir, yaml_splits, evaluate, count_split, ds_classes, sync_yaml_path  # noqa: E402

JOB = Path(sys.argv[1]).resolve()
STATUS = JOB / "status.json"
_st = {"state": "running", "phase": "setup", "pid": os.getpid(), "started": time.time()}
_last = 0.0


def status(force=False, **kw):
    global _last
    _st.update(kw)
    _st["updated"] = time.time()
    if force or time.time() - _last > 0.7:      # batch callbacks fire many times a second
        try:
            jsave(STATUS, _st)
        except OSError:
            if force:          # a skipped progress tick is harmless; never kill training over it
                raise
        _last = time.time()


def eval_progress(phase, i, n):
    status(phase="eval_" + phase, i=i, n=n)


def unique_model_name(stem):
    name = stem + "_best.pt"
    k = 2
    while (MODELS / name).exists():
        name = "%s_best-%d.pt" % (stem, k)
        k += 1
    return name


def snapshot(ds):
    out = {}
    for sp in ("train", "val", "test"):
        try:
            d = count_split(ds, sp)
            out[sp] = {"images": d["images"], "boxes": d["boxes"], "per_class": d["per_class"]}
        except OSError:
            pass
    return out


def environment(tr):
    import platform, torch, ultralytics
    dev = str(getattr(tr, "device", ""))
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() and "cpu" not in dev else None
    return {"python": platform.python_version(), "torch": torch.__version__,
            "ultralytics": ultralytics.__version__, "device": dev, "gpu": gpu,
            "os": platform.platform(terse=True)}


def n_params(model):
    try:
        return int(sum(p.numel() for p in model.model.parameters()))
    except Exception:
        return None


def do_train(job):
    from ultralytics import YOLO
    c = job["config"]
    ds = c["dataset"]
    if sync_yaml_path(ds):
        print("data.yaml: path fixed to", ds_dir(ds), flush=True)
    data = ds_dir(ds) / "data.yaml"

    if c.get("resume_run"):
        model = YOLO(str(RUNS / c["resume_run"] / "weights" / "last.pt"))
    elif c.get("pretrained", True):
        status(phase="download" if not (MODELS / c["base"]).exists() else "setup", force=True)
        model = YOLO(str(MODELS / c["base"]))
    else:
        model = YOLO(c["base"].replace(".pt", ".yaml"))     # same architecture, random weights

    state = {"b": 0}

    def on_epoch_start(tr):
        state["b"] = 0
        status(phase="train", epoch=tr.epoch + 1, epochs=tr.epochs, batch=0,
               nb=len(tr.train_loader), run=Path(tr.save_dir).name, force=True)

    def on_batch_end(tr):
        state["b"] += 1
        status(batch=state["b"])

    def on_train_epoch_end(tr):
        status(phase="val", force=True)

    def on_fit_epoch_end(tr):
        status(phase="train", best_fitness=float(tr.best_fitness or 0), force=True)

    model.add_callback("on_train_epoch_start", on_epoch_start)
    model.add_callback("on_train_batch_end", on_batch_end)
    model.add_callback("on_train_epoch_end", on_train_epoch_end)
    model.add_callback("on_fit_epoch_end", on_fit_epoch_end)

    if c.get("resume_run"):
        model.train(resume=True, workers=0)
    else:
        args = dict(data=str(data), epochs=int(c["epochs"]), patience=int(c["patience"]),
                    imgsz=int(c["imgsz"]), batch=c["batch"], project=str(RUNS), name=c["name"],
                    workers=0, seed=int(c.get("seed", 0)), plots=True,
                    optimizer=c.get("optimizer", "auto"), cache=c.get("cache") or False)
        if c.get("lr0"):
            args["lr0"] = float(c["lr0"])
        if c.get("freeze"):
            args["freeze"] = int(c["freeze"])
        args.update(c.get("aug", {}))
        model.train(**args)

    tr = model.trainer
    run = Path(tr.save_dir)
    status(phase="save", run=run.name, force=True)
    best = run / "weights" / "best.pt"
    if not best.exists():
        raise RuntimeError("training finished without best.pt")
    out = unique_model_name(run.name)
    shutil.copy2(best, MODELS / out)
    os.utime(MODELS / out)        # newest file = top of the model list
    jsave(DATA / "meta" / (Path(out).stem + ".json"), {
        "run": run.name, "dataset": ds, "base": c.get("base"), "config": c,
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
        "train_seconds": round(time.time() - _st["started"]),
        # what the model was trained on, frozen now - the dataset keeps changing afterwards
        "classes": ds_classes(ds), "snapshot": snapshot(ds),
        "env": environment(tr), "params": n_params(model),
    })
    status(model_out=out, run=run.name, force=True)

    for split in ("val", "test"):
        if split in yaml_splits(ds):
            status(phase="eval_val", eval_split=split, force=True)
            evaluate(out, ds, split, c.get("conf", 0.5), c.get("iou", 0.5), eval_progress)


def do_eval(job):
    c = job["config"]
    evaluate(c["model"], c["dataset"], c["split"], c.get("conf", 0.5), c.get("iou", 0.5), eval_progress)


def main():
    job = jload(JOB / "job.json")
    status(kind=job["kind"], force=True)
    try:
        (do_train if job["kind"] == "train" else do_eval)(job)
        status(state="done", phase="done", ended=time.time(), force=True)
    except BaseException as e:                  # KeyboardInterrupt included
        traceback.print_exc()
        status(state="failed", phase="failed", ended=time.time(),
               error="%s: %s" % (type(e).__name__, e), force=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
