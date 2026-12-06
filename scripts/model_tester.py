# -*- coding: utf-8 -*-
"""Try a trained model on any photo - the checkout demo.

    python scripts/model_tester.py           # just you, on this machine
    python scripts/model_tester.py --lan     # phones / teammates on the same network

Upload a photo (or take one with the phone camera) and see the boxes, the
count per class and how long inference took. Every trained weight in models/
that knows the 10 bakery classes shows up in the model menu. Prices per piece
are set in the page's settings and kept in prices.json, so the checkout total
is the same on every device.

--lan works like label_editor.py: binds every interface and hands out a URL
with a random token. Uploaded photos are never written to disk.
"""
import os, sys, io, re, json, time, socket, secrets, threading, webbrowser
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, unquote, parse_qs

from PIL import Image, ImageOps
from ultralytics import YOLO

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from classes import NAMES, THAI

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "models")
DATA = os.path.join(ROOT, "dataset_v2")
WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tester")
PRICES = os.path.join(ROOT, "prices.json")      # baht per piece, shared by every device
PORT = 8733
MAX_UPLOAD = 25 * 1024 * 1024
NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+$")

TOKEN = ""
_cache = {}
_lock = threading.Lock()       # one GPU, one inference at a time


def bakery_models():
    """Weights in models/ trained on our classes (skips COCO-pretrained starters)."""
    out = []
    for f in sorted(os.listdir(MODELS), key=lambda f: -os.path.getmtime(os.path.join(MODELS, f))):
        if not f.endswith(".pt"):
            continue
        try:
            names = load(f).names
        except Exception:
            continue
        if [names[i] for i in sorted(names)] == NAMES:
            out.append(f)
    return out


def load(name):
    if name not in _cache:
        _cache[name] = YOLO(os.path.join(MODELS, name))
    return _cache[name]


def load_prices():
    try:
        p = json.load(open(PRICES, encoding="utf-8"))
        return {n: float(p.get(n, 0)) for n in NAMES}
    except (OSError, ValueError):
        return {n: 0.0 for n in NAMES}


def save_prices(payload):
    out = {}
    for n in NAMES:
        v = float(payload.get(n, 0) or 0)
        if not (0 <= v <= 100000):
            raise ValueError(n)
        out[n] = round(v, 2)
    with _lock:
        json.dump(out, open(PRICES, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    return out


def samples():
    out = []
    for split in ("val", "train"):
        d = os.path.join(DATA, "images", split)
        if os.path.isdir(d):
            out += [split + "/" + f for f in sorted(os.listdir(d)) if f.endswith(".jpg")]
    return out


def predict(model_name, img, conf, iou):
    img = ImageOps.exif_transpose(img).convert("RGB")   # phone photos are stored sideways
    W, H = img.size
    with _lock:
        m = load(model_name)
        t = time.perf_counter()
        r = m.predict(img, conf=conf, iou=iou, verbose=False)[0]
        ms = (time.perf_counter() - t) * 1000
    boxes = []
    for (x1, y1, x2, y2), c, p in zip(r.boxes.xyxy.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist()):
        boxes.append({"cls": int(c), "conf": round(p, 3),
                      "x1": x1 / W, "y1": y1 / H, "x2": x2 / W, "y2": y2 / H})
    boxes.sort(key=lambda b: -b["conf"])
    return {"w": W, "h": H, "ms": round(ms, 1), "boxes": boxes}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _authed(self):
        if not TOKEN:
            return True
        q = parse_qs(urlparse(self.path).query)
        if secrets.compare_digest(q.get("t", [""])[0], TOKEN):
            return True
        ref = self.headers.get("Referer") or ""
        return secrets.compare_digest(parse_qs(urlparse(ref).query).get("t", [""])[0], TOKEN)

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _sample_path(self, key):
        split, _, name = key.partition("/")
        if split not in ("train", "val") or not NAME_RE.match(name):
            return None
        p = os.path.join(DATA, "images", split, name)
        return p if os.path.exists(p) else None

    def do_GET(self):
        url = urlparse(self.path)
        path = unquote(url.path)
        if not self._authed():
            return self._send(403, "ต้องเปิดด้วยลิงก์ที่มี token นะ", "text/plain; charset=utf-8")
        if path in ("/", "/index.html"):
            return self._send(200, open(os.path.join(WEB, "index.html"), "rb").read(),
                              "text/html; charset=utf-8")
        if path == "/api/meta":
            return self._send(200, json.dumps({
                "models": bakery_models(), "names": NAMES,
                "thai": [THAI[n] for n in NAMES], "samples": samples(),
                "prices": load_prices()}, ensure_ascii=False))
        if path.startswith("/sample/"):
            p = self._sample_path(path[len("/sample/"):])
            if not p:
                return self._send(404, b"not found", "text/plain")
            return self._send(200, open(p, "rb").read(), "image/jpeg")
        self._send(404, '{"error":"not found"}')

    def do_POST(self):
        url = urlparse(self.path)
        if not self._authed():
            return self._send(403, '{"error":"token required"}')
        if unquote(url.path) == "/api/prices":
            n = int(self.headers.get("Content-Length") or 0)
            try:
                prices = save_prices(json.loads(self.rfile.read(min(n, 65536)) or b"{}"))
            except (ValueError, TypeError, AttributeError):
                return self._send(400, '{"error":"ราคาไม่ถูกต้อง"}')
            return self._send(200, json.dumps({"prices": prices}))
        if unquote(url.path) != "/api/predict":
            return self._send(404, '{"error":"not found"}')
        q = parse_qs(url.query)
        model = q.get("model", [""])[0]
        if model not in bakery_models():
            return self._send(400, '{"error":"unknown model"}')
        try:
            conf = min(0.99, max(0.01, float(q.get("conf", ["0.5"])[0])))
            iou = min(0.95, max(0.1, float(q.get("iou", ["0.5"])[0])))
        except ValueError:
            return self._send(400, '{"error":"bad conf/iou"}')

        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_UPLOAD:
            return self._send(413, '{"error":"ไฟล์ใหญ่เกิน 25 MB"}')
        sample = q.get("sample", [""])[0]
        try:
            if sample:
                p = self._sample_path(sample)
                if not p:
                    return self._send(404, '{"error":"no such sample"}')
                img = Image.open(p)
            else:
                img = Image.open(io.BytesIO(self.rfile.read(n)))
            out = predict(model, img, conf, iou)
        except (OSError, Image.UnidentifiedImageError):
            return self._send(400, '{"error":"อ่านไฟล์ภาพไม่ได้"}')
        self._send(200, json.dumps(out))


def lan_addresses():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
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
    models = bakery_models()
    if not models:
        sys.exit("no trained bakery model in models/ - run train.ipynb first")
    lan = "--lan" in sys.argv
    if lan:
        TOKEN = secrets.token_urlsafe(9)
    srv = ThreadingHTTPServer(("0.0.0.0" if lan else "127.0.0.1", PORT), Handler)

    # warm up so the first real photo is not slow
    load(models[0]).predict(Image.new("RGB", (640, 640)), verbose=False)

    local = "http://127.0.0.1:%d/" % PORT + ("?t=" + TOKEN if TOKEN else "")
    print("model tester - %s" % ", ".join(models))
    print("  you:  %s" % local)
    if lan:
        print("\n  open on a phone / share with teammates:")
        for ip in lan_addresses():
            print("    http://%s:%d/?t=%s" % (ip, PORT, TOKEN))
        print("\n  Windows Firewall may block it; in an ADMIN PowerShell:")
        print('    New-NetFirewallRule -DisplayName "bakery model tester" '
              '-Direction Inbound -LocalPort %d -Protocol TCP -Action Allow' % PORT)
        print('  and later:  Remove-NetFirewallRule -DisplayName "bakery model tester"')
    print("\nCtrl+C to stop")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.7, lambda: webbrowser.open(local)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
