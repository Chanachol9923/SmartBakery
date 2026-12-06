# -*- coding: utf-8 -*-
"""What to do once the job queue is empty: sleep, hibernate, shut down, or quit Studio.

It is one-shot: armed from the Train page, it fires once (after a cancellable
countdown) and then resets to "nothing", so nobody's computer turns off days
later because of a setting they forgot about.

Set STUDIO_POWER_DRYRUN=1 to only print what would have happened.
"""
import os, sys, time, subprocess, threading

ACTIONS = {
    "none": "ไม่ทำอะไร",
    "sleep": "พักเครื่อง (Sleep)",
    "hibernate": "ไฮเบอร์เนต (Hibernate)",
    "shutdown": "ปิดเครื่อง",
    "exit": "ปิดโปรแกรม Studio",
}
WHEN = {"any": "เสร็จหรือล้มเหลว", "done": "เมื่อเสร็จเท่านั้น", "failed": "เมื่อล้มเหลวเท่านั้น"}
DELAYS = (30, 60, 120, 300)
DRYRUN = os.environ.get("STUDIO_POWER_DRYRUN") == "1"

_lock = threading.Lock()
_cfg = {"action": "none", "when": "any", "delay": 60}
_pending = None            # {"action", "at", "reason", "delay"}
_fired = None              # last thing done, for the UI: {"action", "t", "reason", "dry"}


def view():
    with _lock:
        p = dict(_pending) if _pending else None
        if p:
            p["left"] = max(0, round(p["at"] - time.time()))
        return {"after": dict(_cfg), "pending": p, "fired": _fired, "dryrun": DRYRUN,
                "actions": ACTIONS, "when": WHEN, "delays": DELAYS}


def configure(patch):
    with _lock:
        if "action" in patch:
            if patch["action"] not in ACTIONS:
                raise ValueError("action")
            _cfg["action"] = patch["action"]
        if "when" in patch:
            if patch["when"] not in WHEN:
                raise ValueError("when")
            _cfg["when"] = patch["when"]
        if "delay" in patch:
            _cfg["delay"] = int(min(600, max(10, int(patch["delay"]))))
    return view()


def cancel():
    global _pending
    with _lock:
        _pending = None
    return view()


def queue_idle(finished):
    """Called by the job loop when the last running/queued job has ended.
    finished: [(state, title)] of the jobs that ended since the queue was last busy."""
    global _pending
    with _lock:
        a = _cfg["action"]
        if a == "none" or not finished or _pending:
            return
        states = {s for s, _ in finished}
        if states <= {"stopped", "cancelled"}:     # the user stopped it by hand: they are here
            return
        if _cfg["when"] == "done" and "failed" in states:
            return
        if _cfg["when"] == "failed" and "failed" not in states:
            return
        bad = [t for s, t in finished if s == "failed"]
        reason = (f"งานล้มเหลว: {bad[-1]}" if bad else f"งานเสร็จ: {finished[-1][1]}")
        _pending = {"action": a, "at": time.time() + _cfg["delay"], "delay": _cfg["delay"], "reason": reason}
        _cfg["action"] = "none"                    # one-shot


def queue_busy():
    """New work arrived during a countdown: hold off, but keep the choice armed."""
    global _pending
    with _lock:
        if _pending:
            _cfg["action"] = _pending["action"]
            _pending = None


def now():
    """Skip the rest of the countdown."""
    with _lock:
        if _pending:
            _pending["at"] = time.time()
    return view()


def tick():
    """Called about once a second; runs the action when its countdown ends."""
    global _pending, _fired
    with _lock:
        if not _pending or time.time() < _pending["at"]:
            return
        p, _pending = _pending, None
        _fired = {"action": p["action"], "t": time.time(), "reason": p["reason"], "dry": DRYRUN}
    if not DRYRUN:
        threading.Thread(target=_run, args=(p["action"],), daemon=True).start()
    _log(f"{p['action']} ({p['reason']}){' - dry run' if DRYRUN else ''}")


def _log(msg):
    try:                                       # a cp1252 console cannot print Thai; never let that stop us
        print("[after-jobs]", msg, flush=True)
    except Exception:
        pass


def _run(action):
    time.sleep(1.0)                            # let the last HTTP replies go out
    try:
        if action == "exit":
            os._exit(0)
        if sys.platform == "win32":
            if action in ("sleep", "hibernate"):
                import ctypes
                # SetSuspendState(hibernate, force, wakeupEventsDisabled)
                ctypes.windll.powrprof.SetSuspendState(action == "hibernate", False, False)
            elif action == "shutdown":
                subprocess.run(["shutdown", "/s", "/t", "0"], check=False)
        elif sys.platform == "darwin":
            cmd = {"sleep": ["pmset", "sleepnow"], "hibernate": ["pmset", "sleepnow"],
                   "shutdown": ["osascript", "-e", 'tell app "System Events" to shut down']}[action]
            subprocess.run(cmd, check=False)
        else:
            cmd = {"sleep": "suspend", "hibernate": "hibernate", "shutdown": "poweroff"}[action]
            subprocess.run(["systemctl", cmd], check=False)
    except Exception as e:
        _log("failed: %s" % e)
