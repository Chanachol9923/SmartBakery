# -*- coding: utf-8 -*-
"""Grad-CAM for Ultralytics YOLO detectors.

Which parts of the photo made the model say "this is a croissant here"?
We take the three feature maps that feed the Detect head (P3/P4/P5 - small,
medium and large objects), back-propagate the class score of the detections
we want explained, weight each channel by its mean gradient, keep the
positive part (classic Grad-CAM, Selvaraju et al. 2017), upsample every scale
to the input size and add them up.

The target is either one detection (its class score on the anchors that
predicted that box) or, by default, every confident detection in the image.
"""
import io, copy, base64, threading
import numpy as np
from PIL import Image

_nets = {}                 # model key -> (mtime, net, device)
_lock = threading.Lock()

# a perceptual-ish "turbo" style ramp: dark blue -> cyan -> green -> yellow -> red
_STOPS = np.array([[48, 18, 59], [65, 105, 225], [27, 207, 212], [97, 252, 108],
                   [210, 233, 53], [254, 155, 45], [217, 56, 6], [122, 4, 3]], dtype=np.float32)


def _net(yolo, key, mtime):
    import torch
    hit = _nets.get(key)
    if not hit or hit[0] != mtime:
        src = yolo.model
        dev = next(src.parameters()).device
        net = copy.deepcopy(src).float().eval().to(dev)
        for p in net.parameters():
            p.requires_grad_(False)
        det = net.model[-1]
        if getattr(det, "end2end", False):        # end-to-end heads: explain the one-to-many branch
            try:
                det.end2end = False
            except Exception:
                pass
        hit = (mtime, net, dev)
        _nets[key] = hit
    return hit[1], hit[2]


def letterbox(img, size):
    W, H = img.size
    r = min(size / W, size / H)
    nw, nh = max(1, round(W * r)), max(1, round(H * r))
    px, py = (size - nw) // 2, (size - nh) // 2
    canvas = Image.new("RGB", (size, size), (114, 114, 114))
    canvas.paste(img.resize((nw, nh), Image.BILINEAR), (px, py))
    return canvas, r, px, py, nw, nh


def _box_iou(boxes, b):
    """boxes (N,4) xyxy tensor vs one xyxy box."""
    import torch
    ix = (torch.minimum(boxes[:, 2], b[2]) - torch.maximum(boxes[:, 0], b[0])).clamp(min=0)
    iy = (torch.minimum(boxes[:, 3], b[3]) - torch.maximum(boxes[:, 1], b[1])).clamp(min=0)
    inter = ix * iy
    area = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
    return inter / (area + (b[2] - b[0]) * (b[3] - b[1]) - inter + 1e-9)


def colorize(cam):
    """cam (H,W) in [0,1] -> RGBA uint8; weak areas fade out so the photo stays visible."""
    x = cam * (len(_STOPS) - 1)
    i = np.clip(np.floor(x).astype(int), 0, len(_STOPS) - 2)
    f = (x - i)[..., None]
    rgb = _STOPS[i] * (1 - f) + _STOPS[i + 1] * f
    a = (np.clip(cam, 0, 1) ** 0.6) * 235
    return np.dstack([rgb, a]).astype(np.uint8)


def gradcam(yolo, key, mtime, img, imgsz, targets=None, conf=0.25, max_side=720):
    """img: PIL RGB. targets: [(cls, (x1, y1, x2, y2) normalised to the image)] or None/[] for
    all detections. Returns {"png": data-URL of an RGBA heatmap the size of the image (capped
    at max_side), "w", "h", "peak"}."""
    import torch
    import torch.nn.functional as F

    W, H = img.size
    lb, r, px, py, nw, nh = letterbox(img, imgsz)
    with _lock:
        net, dev = _net(yolo, key, mtime)
        x = torch.from_numpy(np.asarray(lb, dtype=np.float32) / 255.0).permute(2, 0, 1)[None].to(dev)
        x.requires_grad_(True)
        feats = []

        def grab(mod, inp):
            xs = inp[0]
            for t in xs:
                t.retain_grad()
            feats.extend(xs)

        h = net.model[-1].register_forward_pre_hook(grab)
        try:
            with torch.enable_grad():
                out = net(x)
                if isinstance(out, dict):
                    out = out.get("one2many", next(iter(out.values())))
                if isinstance(out, (list, tuple)):
                    out = out[0]
                if isinstance(out, dict):
                    out = out.get("one2many", next(iter(out.values())))
                out = out[0]                                  # (4+nc, N): xywh in input pixels, then class scores
                nc = out.shape[0] - 4
                xywh, cls = out[:4].T, out[4:]
                xyxy = torch.cat([xywh[:, :2] - xywh[:, 2:] / 2, xywh[:, :2] + xywh[:, 2:] / 2], 1)
                score = out.new_zeros(())
                used = 0
                for c, (x1, y1, x2, y2) in (targets or []):
                    if not 0 <= int(c) < nc:
                        continue
                    b = torch.tensor([x1 * nw + px, y1 * nh + py, x2 * nw + px, y2 * nh + py], device=dev)
                    with torch.no_grad():
                        iou = _box_iou(xyxy.detach(), b)
                        sel = (iou > 0.5) & (cls[int(c)].detach() > conf * 0.5)
                        if not sel.any():
                            sel = iou >= iou.max() * 0.9
                    score = score + (cls[int(c)][sel] * iou[sel]).sum()
                    used += 1
                if not used:                                  # explain every confident prediction
                    best = cls.max(0).values
                    sel = best.detach() > conf
                    if not sel.any():
                        sel = best.detach() >= best.detach().topk(min(10, best.numel())).values[-1]
                    score = best[sel].sum()
                net.zero_grad(set_to_none=True)
                score.backward()
            cam = torch.zeros((imgsz, imgsz), device=dev)
            for a in feats:
                if a.grad is None:
                    continue
                w = a.grad.mean(dim=(2, 3), keepdim=True)
                m = F.relu((w * a).sum(1, keepdim=True))
                cam += F.interpolate(m, size=(imgsz, imgsz), mode="bilinear", align_corners=False)[0, 0].detach()
        finally:
            h.remove()
    cam = cam[py:py + nh, px:px + nw]
    peak = float(cam.max())
    cam = (cam / peak).cpu().numpy() if peak > 0 else cam.cpu().numpy() * 0
    s = min(1.0, max_side / max(W, H))
    ow, oh = max(1, round(W * s)), max(1, round(H * s))
    heat = Image.fromarray((cam * 255).astype(np.uint8)).resize((ow, oh), Image.BILINEAR)
    rgba = Image.fromarray(colorize(np.asarray(heat, dtype=np.float32) / 255.0), "RGBA")
    buf = io.BytesIO()
    rgba.save(buf, "PNG", optimize=True)
    return {"png": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode(), "w": ow, "h": oh,
            "peak": round(peak, 6)}
