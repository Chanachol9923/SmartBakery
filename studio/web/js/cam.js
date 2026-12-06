// Grad-CAM overlay, shared by every page that shows predictions.
// One global switch (remembered per browser) + opacity; each page puts a
// camButton() where it fits and repaints on the 'cam' event.
import { api, emit, on, icon, esc, sizeCanvas, fitSize, drawDetections, S, toast, isStatic } from './core.js';

const KEY = 'studio-cam';
let st = { on: false, alpha: 0.6 };
try { Object.assign(st, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* ignore */ }

export const cam = {
  get on() { return !!st.on && !isStatic(); },
  get alpha() { return st.alpha; },
  set(patch) {
    Object.assign(st, patch);
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* ignore */ }
    document.querySelectorAll('[data-cam-toggle]').forEach(b => { b.classList.toggle('on', st.on); b.setAttribute('aria-pressed', st.on); });
    document.querySelectorAll('[data-cam-alpha]').forEach(r => { r.hidden = !st.on; if (+r.value !== st.alpha) r.value = st.alpha; });
    emit('cam', { ...st });
  },
};

// The switch. Put it anywhere; wireCam() (or the document listener below) makes it work.
export function camButton(cls = 'sm') {
  if (isStatic()) return `<button type="button" class="btn ${cls}" disabled title="Grad-CAM ต้องใช้เครื่อง host">${icon('lock')}<span class="lbl-t">Grad-CAM</span></button>`;
  return `<span class="cam-ctl"><button type="button" class="btn ${cls} cam-tg ${st.on ? 'on' : ''}" data-cam-toggle aria-pressed="${st.on}"
      title="Grad-CAM: ระบายสีส่วนของภาพที่ทำให้โมเดลตัดสินใจ · แดง = มีผลมาก">${icon('target')}<span class="lbl-t">Grad-CAM</span></button>
    <input type="range" class="cam-alpha" data-cam-alpha min="0.15" max="0.95" step="0.05" value="${st.alpha}" ${st.on ? '' : 'hidden'} aria-label="ความเข้มของ Grad-CAM" title="ความเข้ม"></span>`;
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-cam-toggle]');
  if (b) { e.preventDefault(); cam.set({ on: !st.on }); }
});
document.addEventListener('input', e => {
  if (e.target.matches?.('[data-cam-alpha]')) cam.set({ alpha: +e.target.value });
});

export const onCam = fn => on('cam', fn);

// ---- fetching (cached: the same model + photo + target is computed once)
const cache = new Map();
export function getCam({ model, ds, split, name, blob, srcKey, boxes }) {
  const box = (boxes || []).map(b => [b.cls, b.x1, b.y1, b.x2, b.y2].map(v => +(+v).toFixed(4)).join(',')).join(';');
  const key = [model, ds ? `${ds}/${split}/${name}` : srcKey, box].join('|');
  if (cache.has(key)) return cache.get(key);
  const q = new URLSearchParams({ model: model || '' });
  if (ds) Object.entries({ ds, split, name }).forEach(([k, v]) => q.set(k, v));
  if (box) q.set('box', box);
  const p = (blob ? api('/api/gradcam?' + q, { body: blob }) : api('/api/gradcam?' + q, { method: 'POST' }))
    .then(r => new Promise((res, rej) => { const im = new Image(); im.onload = () => res({ ...r, img: im }); im.onerror = rej; im.src = r.png; }));
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  if (cache.size > 120) cache.delete(cache.keys().next().value);
  return p;
}

// Paint a heatmap on a canvas. behind: under what is already drawn (e.g. boxes).
export function paintCam(ctx, w, h, im, { behind = false } = {}) {
  if (!im) return;
  ctx.save();
  if (behind) ctx.globalCompositeOperation = 'destination-over';
  ctx.globalAlpha = st.alpha;
  ctx.drawImage(im, 0, 0, w, h);
  ctx.restore();
}

export function boxAt(boxes, nx, ny) {
  // smallest box under the point, so nested boxes stay clickable
  return (boxes || []).filter(b => nx >= b.x1 && nx <= b.x2 && ny >= b.y1 && ny <= b.y2)
    .sort((a, b) => (a.x2 - a.x1) * (a.y2 - a.y1) - (b.x2 - b.x1) * (b.y2 - b.y1))[0] || null;
}

// A self-contained "photo + detections + Grad-CAM" canvas. Click a box to see
// Grad-CAM for that box only; click again (or outside) for all detections.
// src: {model, ds, split, name} or {model, blob, srcKey}; url: image URL.
export function camView(el, { url, src, boxes, names, maxH = 360, caption = true }) {
  let im = new Image(), focus = null, camImg = null, stopped = false, seq = 0, err = '';
  el.classList.add('camview');
  el.innerHTML = `<div class="cv-stage"><canvas></canvas><span class="cv-busy" hidden></span></div>${caption ? '<div class="cv-cap xs muted"></div>' : ''}`;
  const cv = el.querySelector('canvas'), busy = el.querySelector('.cv-busy'), cap = el.querySelector('.cv-cap');
  const nm = i => S.label(names?.[i]) || i;
  const paint = () => {
    if (stopped || !im.naturalWidth) return;
    const { w, h } = fitSize(el.clientWidth || 320, typeof maxH === 'function' ? maxH() : maxH, im.naturalWidth, im.naturalHeight);
    const ctx = sizeCanvas(cv, w, h);
    const shown = focus ? [focus] : boxes || [];
    drawDetections(ctx, w, h, shown, { names: nm });
    if (st.on && camImg) paintCam(ctx, w, h, camImg, { behind: true });
    ctx.save(); ctx.globalCompositeOperation = 'destination-over'; ctx.drawImage(im, 0, 0, w, h); ctx.restore();
    if (cap) cap.innerHTML = !st.on ? '' : err ? `<span style="color:var(--bad)">${esc(err)}</span>`
      : focus ? `Grad-CAM ของ <b>${esc(nm(focus.cls))}</b> ชิ้นนี้ · แตะอีกครั้งเพื่อดูทั้งภาพ`
      : (boxes || []).length ? 'Grad-CAM ของทุกชิ้นที่ตรวจพบ · แตะกรอบเพื่อดูทีละชิ้น' : 'Grad-CAM (ไม่พบขนม — แสดงจุดที่โมเดลสนใจที่สุด)';
  };
  const load = async () => {
    if (!st.on || !src?.model) { camImg = null; paint(); return; }
    const my = ++seq;
    busy.hidden = false;
    try {
      const r = await getCam({ ...src, boxes: focus ? [focus] : [] });
      if (my !== seq) return;
      camImg = r.img; err = '';
    } catch (e) { if (my === seq) { camImg = null; err = e.message; } }
    if (my === seq) { busy.hidden = true; paint(); }
  };
  cv.addEventListener('click', e => {
    if (!st.on) return;
    const r = cv.getBoundingClientRect();
    const b = boxAt(boxes, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    focus = b && b !== focus ? b : null;
    load();
  });
  const off = onCam(() => { if (!el.isConnected) return api_stop(); if (!st.on) focus = null; load(); });
  const ro = new ResizeObserver(paint);
  ro.observe(el);
  function api_stop() { stopped = true; off(); ro.disconnect(); }
  im.onload = () => { paint(); load(); };
  im.src = url;
  return {
    stop: api_stop,
    repaint: () => paint(),
    update(o) { if (o.boxes) boxes = o.boxes; if (o.names) names = o.names; focus = null; paint(); load(); },
  };
}

export function camLegend() {
  return `<span class="cam-legend xs muted"><i></i>น้อย → มาก</span>`;
}
