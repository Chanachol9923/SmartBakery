# -*- coding: utf-8 -*-
"""Burn the labels into the images so they can be checked by eye.

    python scripts/render_for_check.py                 # train split (default)
    python scripts/render_for_check.py val             # another split
    python scripts/render_for_check.py train val       # both

Each output file keeps the original name and carries every box with its class
id, English name and Thai name, so a reviewer only needs a file browser.
"""
import os, sys, colorsys, collections
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from classes import NAMES, THAI

DATA = "dataset_v2"
OUT = "WaitForCheck"
LINE = 6
FONT_DIR = r"C:\Windows\Fonts"


def palette(n):
    """Evenly spaced, saturated hues - adjacent class ids stay far apart."""
    out = []
    for i in range(n):
        r, g, b = colorsys.hsv_to_rgb((i * 0.37) % 1.0, 0.85, 0.95)
        out.append((int(r * 255), int(g * 255), int(b * 255)))
    return out


COLORS = palette(len(NAMES))


def font(sz, bold=False):
    name = "leelawdb.ttf" if bold else "LeelawUI.ttf"
    try:
        return ImageFont.truetype(os.path.join(FONT_DIR, name), sz)
    except OSError:
        return ImageFont.load_default()


# short Thai renderings of the reasons build_dataset writes, so the banner
# stays inside the frame and reads at a glance
REASON_TH = [
    ("boxes - no tray",        "เจอกล่องเกิน 2 ชิ้น"),
    ("no box found",           "ไม่เจอขนมเลย"),
    ("boxes overlap",          "กล่องชนกัน อาจเป็นชิ้นเดียวถูกตัดครึ่ง"),
    ("CV fallback",            "กล่องมาจากตัวสำรอง"),
    ("weak detection",         "ตัวตรวจจับไม่มั่นใจ"),
    ("uncertain class",        "ไม่มั่นใจว่าเป็นคลาสนี้"),
]


def thai_reason(text):
    hits = [th for key, th in REASON_TH if key in text]
    return " + ".join(dict.fromkeys(hits)) or "ตรวจซ้ำ"


def load_flags():
    """Reasons the auto-labeller itself was unsure, keyed by filename."""
    flags = {}
    path = os.path.join(DATA, "review_list.txt")
    if not os.path.exists(path):
        return flags
    for line in open(path, encoding="utf-8"):
        parts = line.split()
        if parts and parts[0].endswith(".jpg"):
            raw = line.split("idx=", 1)[-1].split(None, 1)[-1].strip()
            flags[parts[0]] = thai_reason(raw)
    return flags


def render(split, flags):
    img_dir = os.path.join(DATA, "images", split)
    lbl_dir = os.path.join(DATA, "labels", split)
    dst = os.path.join(OUT, split)
    os.makedirs(dst, exist_ok=True)

    files = sorted(f for f in os.listdir(img_dir) if f.lower().endswith(".jpg"))
    f_tag, f_hdr = font(30, True), font(26, True)

    for n, f in enumerate(files):
        img = Image.open(os.path.join(img_dir, f)).convert("RGB")
        W, H = img.size
        dr = ImageDraw.Draw(img)

        lbl = os.path.join(lbl_dir, os.path.splitext(f)[0] + ".txt")
        rows = []
        if os.path.exists(lbl):
            for line in open(lbl):
                if line.strip():
                    rows.append(line.split())

        for cid, cx, cy, bw, bh in [(int(r[0]),) + tuple(float(v) for v in r[1:]) for r in rows]:
            x1, y1 = (cx - bw / 2) * W, (cy - bh / 2) * H
            x2, y2 = (cx + bw / 2) * W, (cy + bh / 2) * H
            col = COLORS[cid]
            dr.rectangle([x1, y1, x2, y2], outline=col, width=LINE)

            tag = "%d %s" % (cid, NAMES[cid])
            tw = dr.textlength(tag, f_tag)
            # keep the tag on screen when the box sits at the very top
            ty = y1 - 38 if y1 > 40 else y2 + 4
            dr.rectangle([x1, ty, x1 + tw + 16, ty + 36], fill=col)
            dr.text((x1 + 8, ty + 2), tag, font=f_tag, fill="white")
            dr.text((x1 + 8, ty + 38), THAI[NAMES[cid]], font=f_tag,
                    fill=col, stroke_width=4, stroke_fill="white")

        # header: filename and total, then one line per class with its count -
        # the count is the thing a reviewer actually has to agree with
        tally = collections.Counter(int(r[0]) for r in rows)
        lines = [("%s   |   \u0e23\u0e27\u0e21 %d \u0e0a\u0e34\u0e49\u0e19"
                  % (os.path.splitext(f)[0], len(rows)), (255, 255, 255))]
        for cid, k in sorted(tally.items()):
            lines.append(("  %d %s / %s  x%d"
                          % (cid, NAMES[cid], THAI[NAMES[cid]], k), COLORS[cid]))
        if f in flags:
            lines.append(("  ⚠ ตรวจภาพนี้: " + flags[f], (255, 215, 0)))
        pw = max(dr.textlength(t, f_hdr) for t, _ in lines) + 24
        dr.rectangle([0, 0, pw, 8 + 34 * len(lines)], fill=(0, 0, 0))
        for i, (t, c) in enumerate(lines):
            dr.text((12, 5 + 34 * i), t, font=f_hdr, fill=c)
        if f in flags:
            # a border the reviewer cannot miss while scrolling a folder
            dr.rectangle([0, 0, W - 1, H - 1], outline=(255, 190, 0), width=14)

        img.save(os.path.join(dst, f), quality=90)
        if n % 50 == 0:
            print("  %3d/%d" % (n, len(files)))
    print("%s: wrote %d images to %s/" % (split, len(files), dst))
    return len(files)


if __name__ == "__main__":
    total = 0
    flags = load_flags()
    for s in (sys.argv[1:] or ["train"]):
        total += render(s, flags)
    print("done - %d images in %s/" % (total, OUT))
