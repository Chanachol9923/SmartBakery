# -*- coding: utf-8 -*-
"""A small local tool for fixing the auto-generated labels by hand.

    python scripts/label_editor.py                  # just you, on this machine
    python scripts/label_editor.py --lan            # teammates on the same network

Serves dataset_v2 straight off disk and writes the YOLO .txt files back as you
work, so whatever you fix here is immediately what training will see. Review
progress is kept in dataset_v2/review_state.json, together with who checked
each image.

--lan binds every interface and prints the URL to share. Because this tool
writes files, that URL carries a random token and requests without it are
refused - otherwise anyone on the network could rewrite the labels. The token
is not real security, just a lock on an unlocked door; do not put this on the
open internet.

Stdlib only - no Flask, no extra install.
"""
import os, sys, json, re, socket, secrets, threading, webbrowser
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, unquote, parse_qs

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from classes import NAMES, THAI

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "dataset_v2")
STATE = os.path.join(DATA, "review_state.json")
WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "editor")
PORT = 8732
SPLITS = ("train", "val")
NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+\.jpg$")

TOKEN = ""          # set in main() when serving beyond localhost
STATE_LOCK = threading.Lock()


def load_state():
    if os.path.exists(STATE):
        try:
            s = json.load(open(STATE, encoding="utf-8"))
            s.setdefault("done", {})
            s.setdefault("by", {})
            return s
        except (ValueError, OSError):
            pass
    return {"done": {}, "by": {}}


def save_state(s):
    json.dump(s, open(STATE, "w", encoding="utf-8"), indent=1, ensure_ascii=False)


def flags():
    """filename -> why the auto-labeller was unsure."""
    out = {}
    p = os.path.join(DATA, "review_list.txt")
    if os.path.exists(p):
        for line in open(p, encoding="utf-8"):
            parts = line.split()
            if parts and parts[0].endswith(".jpg"):
                out[parts[0]] = line.split("idx=", 1)[-1].split(None, 1)[-1].strip()
    return out


def label_path(split, name):
    return os.path.join(DATA, "labels", split, os.path.splitext(name)[0] + ".txt")


def read_boxes(split, name):
    p = label_path(split, name)
    out = []
    if os.path.exists(p):
        for line in open(p):
            f = line.split()
            if len(f) == 5:
                out.append({"cls": int(f[0]), "cx": float(f[1]), "cy": float(f[2]),
                            "w": float(f[3]), "h": float(f[4])})
    return out


def write_boxes(split, name, boxes):
    lines = []
    for b in boxes:
        cls = int(b["cls"])
        vals = [float(b["cx"]), float(b["cy"]), float(b["w"]), float(b["h"])]
        if not (0 <= cls < len(NAMES)):
            continue
        if vals[2] <= 0 or vals[3] <= 0:
            continue
        vals = [min(1.0, max(0.0, v)) for v in vals]
        lines.append("%d %.6f %.6f %.6f %.6f" % (cls, *vals))
    with open(label_path(split, name), "w") as fh:
        fh.write("\n".join(lines) + ("\n" if lines else ""))
    return len(lines)


def listing():
    fl = flags()
    state = load_state()
    items = []
    for split in SPLITS:
        d = os.path.join(DATA, "images", split)
        if not os.path.isdir(d):
            continue
        for f in sorted(os.listdir(d)):
            if not f.lower().endswith(".jpg"):
                continue
            key = split + "/" + f
            items.append({"split": split, "name": f,
                          "flag": fl.get(f, ""),
                          "n": len(read_boxes(split, f)),
                          "done": bool(state["done"].get(key)),
                          "by": state["by"].get(key, "")})
    # unreviewed-and-flagged first, then the rest
    items.sort(key=lambda it: (it["done"], not it["flag"], it["split"], it["name"]))
    return items


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _authed(self):
        """No token configured means localhost-only, so nothing to check."""
        if not TOKEN:
            return True
        q = parse_qs(urlparse(self.path).query)
        if secrets.compare_digest(q.get("t", [""])[0], TOKEN):
            return True
        ref = self.headers.get("Referer") or ""
        return secrets.compare_digest(
            parse_qs(urlparse(ref).query).get("t", [""])[0], TOKEN)

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _safe(self, split, name):
        return split in SPLITS and bool(NAME_RE.match(name))

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if not self._authed():
            return self._send(403, "ต้องเปิดด้วยลิงก์ที่มี token นะ",
                              "text/plain; charset=utf-8")
        if path in ("/", "/index.html"):
            return self._send(200, open(os.path.join(WEB, "index.html"), "rb").read(),
                              "text/html; charset=utf-8")
        if path == "/app.js":
            return self._send(200, open(os.path.join(WEB, "app.js"), "rb").read(),
                              "application/javascript; charset=utf-8")
        if path == "/api/meta":
            return self._send(200, json.dumps(
                {"names": NAMES, "thai": [THAI[n] for n in NAMES], "items": listing()},
                ensure_ascii=False))
        if path.startswith("/api/labels/"):
            _, _, _, split, name = path.split("/", 4)
            if not self._safe(split, name):
                return self._send(400, '{"error":"bad path"}')
            return self._send(200, json.dumps({"boxes": read_boxes(split, name)}))
        if path.startswith("/img/"):
            _, _, split, name = path.split("/", 3)
            if not self._safe(split, name):
                return self._send(400, b"bad path", "text/plain")
            p = os.path.join(DATA, "images", split, name)
            if not os.path.exists(p):
                return self._send(404, b"not found", "text/plain")
            return self._send(200, open(p, "rb").read(), "image/jpeg")
        self._send(404, '{"error":"not found"}')

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if not self._authed():
            return self._send(403, '{"error":"token required"}')
        n = int(self.headers.get("Content-Length") or 0)
        try:
            payload = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return self._send(400, '{"error":"bad json"}')

        if path.startswith("/api/labels/"):
            _, _, _, split, name = path.split("/", 4)
            if not self._safe(split, name):
                return self._send(400, '{"error":"bad path"}')
            count = write_boxes(split, name, payload.get("boxes", []))
            who = str(payload.get("by") or "")[:24]
            key = split + "/" + name
            # several people may be saving at once
            with STATE_LOCK:
                state = load_state()
                if payload.get("done"):
                    state["done"][key] = True
                    state["by"][key] = who
                else:
                    state["done"].pop(key, None)
                    state["by"].pop(key, None)
                save_state(state)
            return self._send(200, json.dumps({"ok": True, "n": count}))
        self._send(404, '{"error":"not found"}')


def lan_addresses():
    """Best-effort list of this machine's LAN IPs."""
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))          # no packet is actually sent
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith(("127.", "169.254.")):
                ips.add(ip)
    except socket.gaierror:
        pass
    return sorted(ips)


def main():
    global TOKEN
    if not os.path.isdir(os.path.join(DATA, "images")):
        sys.exit("dataset_v2/images not found - run scripts/build_dataset.py first")

    lan = "--lan" in sys.argv
    host = "0.0.0.0" if lan else "127.0.0.1"
    if lan:
        TOKEN = secrets.token_urlsafe(9)

    srv = ThreadingHTTPServer((host, PORT), Handler)
    total = len(listing())
    local = "http://127.0.0.1:%d/" % PORT + ("?t=" + TOKEN if TOKEN else "")
    print("label editor - %d images" % total)
    print("  you:  %s" % local)
    if lan:
        print("\n  share one of these with your teammates:")
        for ip in lan_addresses():
            print("    http://%s:%d/?t=%s" % (ip, PORT, TOKEN))
        print("\n  the ?t=... part IS the password - the link does not work without it.")
        print("  Windows Firewall will probably block this until you allow the port;")
        print("  in an ADMIN PowerShell, run:")
        print('    New-NetFirewallRule -DisplayName "bakery label editor" '
              '-Direction Inbound -LocalPort %d -Protocol TCP -Action Allow' % PORT)
        print("  and when you are done:")
        print('    Remove-NetFirewallRule -DisplayName "bakery label editor"')
    print("\nCtrl+C to stop")
    threading.Timer(0.7, lambda: webbrowser.open(local)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
