// Shared helpers for every page: API calls, app state, icons, dialogs, the
// cart, image shrinking and detection-box drawing.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------------------------------------------------------- api */

// Online mode (e.g. Vercel): no Python server, so /api/state is not JSON. Then the
// storefront API is answered in the browser by static.js.
let STATIC = null;
export const isStatic = () => STATIC === true;
async function detectStatic() {
  if (STATIC === null) {
    try {
      const r = await fetch('/api/state');
      STATIC = !(r.headers.get('content-type') || '').includes('json') && r.status !== 401 && r.status !== 403;
    } catch (e) { STATIC = true; }
  }
  return STATIC;
}

export async function api(path, opts = {}) {
  if (await detectStatic()) return (await import('./static.js')).staticApi(path, opts);
  const init = { method: opts.method || (opts.json !== undefined || opts.body ? 'POST' : 'GET'), headers: {} };
  // An empty {} is sent as no body at all: a handler that never reads its body
  // would leave those bytes on the keep-alive connection for the next request.
  const json = opts.json && typeof opts.json === 'object' && !Object.keys(opts.json).length ? undefined : opts.json;
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else if (opts.body) {
    init.body = opts.body;
  }
  let r = await fetch(path, init);
  // 501 "Unsupported method" = the connection got out of step (older server); the
  // server closes it, so one retry goes out on a fresh connection.
  if (r.status === 501) r = await fetch(path, init);
  let d = {};
  try { d = await r.json(); } catch (e) { /* not json */ }
  if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
  return d;
}

/* ---------------------------------------------------------------- state */

export const S = {
  settings: null, names: [], thai: [], models: [], datasets: [], bases: [], lan: [], token: false,
  async load() {
    const d = await api('/api/state');
    Object.assign(this, d);
    emit('state');
    return this;
  },
  thaiOf(i) { return this.thai[i] || this.names[i] || ('#' + i); },
  // by class name - works for any dataset/model, not just the active one
  label(name) { return this.labels?.[name] || name || '?'; },
  colorOf(name) {
    const i = this.names.indexOf(name);
    if (i >= 0) return PAL[i % PAL.length];
    let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PAL[h % PAL.length];
  },
  price(i) { return +(this.settings?.prices?.[this.names[i]] || 0); },
};

const subs = {};
export function on(ev, fn) { (subs[ev] = subs[ev] || new Set()).add(fn); return () => subs[ev].delete(fn); }
export function emit(ev, data) { (subs[ev] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } }); }

/* ---------------------------------------------------------------- format */

const nf = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 0 });
export const fmt = {
  n: v => nf.format(+v || 0),
  n0: v => nf0.format(+v || 0),
  money: v => '฿' + nf.format(+v || 0),
  money0: v => '฿' + nf0.format(+v || 0),
  pct: (v, d = 1) => v == null ? '–' : (v * 100).toFixed(d) + '%',
  f3: v => v == null ? '–' : (+v).toFixed(3),
  dur(s) {
    if (s == null) return '–';
    s = Math.round(s);
    if (s < 60) return s + ' วินาที';
    const m = Math.round(s / 60);
    if (m < 60) return m + ' นาที';
    return Math.floor(m / 60) + ' ชม. ' + (m % 60) + ' นาที';
  },
  ago(t) {
    const s = Date.now() / 1000 - t;
    if (s < 60) return 'เมื่อสักครู่';
    if (s < 3600) return Math.floor(s / 60) + ' นาทีที่แล้ว';
    if (s < 86400) return Math.floor(s / 3600) + ' ชม.ที่แล้ว';
    return new Date(t * 1000).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
  },
  time: t => new Date(t * 1000).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
};

/* ---------------------------------------------------------------- icons */

const I = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"/>',
  cart: '<path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.3a1 1 0 0 0 1-.8L20 8H6.2"/><circle cx="9" cy="20" r="1.3"/><circle cx="18" cy="20" r="1.3"/>',
  chart: '<path d="M4 20V11M10 20V5M16 20v-7M21 20H3"/>',
  db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  box: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 9h5V4"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  compare: '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7M11 18H8a2 2 0 0 1-2-2V9"/>',
  sliders: '<path d="M4 6h9M19 6h1M4 12h3M13 12h7M4 18h11M21 18h-1"/><circle cx="16" cy="6" r="2.2"/><circle cx="10" cy="12" r="2.2"/><circle cx="18" cy="18" r="2.2"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  video: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  receipt: '<path d="M5 3v18l2-1.5L9 21l2-1.5L13 21l2-1.5L17 21l2-1.5V3l-2 1.5L15 3l-2 1.5L11 3 9 4.5 7 3z"/><path d="M9 9h6M9 13h6"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  arrowR: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowL: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  chevD: '<path d="m6 9 6 6 6-6"/>',
  chevR: '<path d="m9 6 6 6-6 6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  power: '<path d="M12 3v8"/><path d="M6.6 6.6a8 8 0 1 0 10.8 0"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  gpu: '<rect x="2" y="7" width="20" height="10" rx="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="12" r="2"/><path d="M6 17v3M10 17v3"/>',
  wand: '<path d="M15 4V2M15 10V8M11 6h2M17 6h2M4 20 14 10"/><path d="m18 14 .7 1.3L20 16l-1.3.7L18 18l-.7-1.3L16 16l1.3-.7z"/>',
  book: '<path d="M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-6a3 3 0 0 0-3 3M20 4v14h-7"/>',
  folder: '<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  printer: '<path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2"/><rect x="6" y="14" width="12" height="7"/>',
  wifi: '<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  move: '<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
  store: '<path d="M4 10v10h16V10M3 4h18l-1 6H4zM9 20v-6h6v6"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
};
export function icon(name, cls = '') {
  return '<svg class="i ' + cls + '" viewBox="0 0 24 24" aria-hidden="true">' + (I[name] || '') + '</svg>';
}

/* ---------------------------------------------------------------- feedback */

export function toast(msg, kind = '', ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = (kind === 'good' ? icon('check') : kind === 'bad' ? icon('alert') : '') + '<span>' + esc(msg) + '</span>';
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, ms);
  setTimeout(() => el.remove(), ms + 350);
}

// modal({title, body, actions:[{label, cls, onClick -> false keeps it open}], wide})
export function modal(o) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = '<div class="modal ' + (o.wide ? 'wide' : '') + '" role="dialog" aria-modal="true">' +
    '<div class="modal-h"><h3>' + esc(o.title || '') + '</h3><button class="icon-btn sm" data-x aria-label="ปิด">' + icon('x') + '</button></div>' +
    '<div class="modal-b"></div>' + (o.actions?.length ? '<div class="modal-f"></div>' : '') + '</div>';
  const body = $('.modal-b', bg);
  if (typeof o.body === 'string') body.innerHTML = o.body; else if (o.body) body.appendChild(o.body);
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); o.onClose?.(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  $('[data-x]', bg).onclick = close;
  bg.addEventListener('mousedown', e => { if (e.target === bg && !o.sticky) close(); });
  const foot = $('.modal-f', bg);
  (o.actions || []).forEach(a => {
    const b = document.createElement('button');
    b.className = 'btn ' + (a.cls || '');
    b.innerHTML = a.label;
    b.onclick = async () => {
      if (a.onClick) {
        b.disabled = true;
        try { if ((await a.onClick(body, b)) === false) { b.disabled = false; return; } }
        catch (e) { toast(e.message, 'bad'); b.disabled = false; return; }
      }
      close();
    };
    foot.appendChild(b);
  });
  document.body.appendChild(bg);
  setTimeout(() => ($('input,select,textarea', body) || $('.modal-f .pri', bg))?.focus(), 30);
  return { el: bg, body, close };
}

export function confirmBox(title, text, okLabel = 'ยืนยัน', danger = false) {
  return new Promise(res => {
    let done = false;
    modal({
      title, body: '<p class="t2" style="margin:4px 0 8px">' + text + '</p>',
      onClose: () => { if (!done) res(false); },
      actions: [{ label: 'ยกเลิก', cls: 'ghost' },
                { label: okLabel, cls: danger ? 'danger' : 'pri', onClick: () => { done = true; res(true); } }],
    });
  });
}

/* ---------------------------------------------------------------- cart */

const CART_KEY = 'studio-cart';
export const cart = {
  lines: [],       // {cls, qty, detected}
  photo: null,     // dataURL of the scanned tray (shown on the checkout page)
  boxes: [],
  model: '', ms: null,
  load() {
    try { Object.assign(this, JSON.parse(localStorage.getItem(CART_KEY) || '{}')); } catch (e) { /* ignore */ }
    this.lines = this.lines || [];
  },
  save() {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify({ lines: this.lines, photo: this.photo, boxes: this.boxes, model: this.model, ms: this.ms }));
    } catch (e) {
      // a big photo may overflow storage - keep the lines at least
      try { localStorage.setItem(CART_KEY, JSON.stringify({ lines: this.lines, model: this.model })); } catch (e2) { /* ignore */ }
    }
    emit('cart');
  },
  count() { return this.lines.reduce((a, l) => a + l.qty, 0); },
  total() { return this.lines.reduce((a, l) => a + l.qty * S.price(l.cls), 0); },
  line(cls) {
    let l = this.lines.find(x => x.cls === cls);
    if (!l) { l = { cls, qty: 0, detected: 0 }; this.lines.push(l); }
    return l;
  },
  addDetections(boxes, meta = {}) {
    boxes.forEach(b => { const l = this.line(b.cls); l.qty++; l.detected++; });
    Object.assign(this, meta);
    this.lines.sort((a, b) => a.cls - b.cls);
    this.save();
  },
  set(cls, qty) {
    const l = this.line(cls);
    l.qty = Math.max(0, qty);
    this.lines = this.lines.filter(x => x.qty > 0 || x.detected > 0);
    this.lines.sort((a, b) => a.cls - b.cls);
    this.save();
  },
  clear() { this.lines = []; this.photo = null; this.boxes = []; this.model = ''; this.ms = null; this.save(); },
};
cart.load();

/* ---------------------------------------------------------------- images */

// Downscale before upload: a 4000px phone photo is 4-8 MB, the model sees
// 640px anyway. createImageBitmap applies the EXIF rotation for us.
export async function shrink(file, max = 1600, q = 0.9) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) { return file; }
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return await new Promise(r => c.toBlob(b => r(b || file), 'image/jpeg', q));
}

export function blobToDataURL(b) {
  return new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
}

// Size a canvas over an <img>/<video> shown at (w,h) CSS px, crisp on HiDPI.
export function sizeCanvas(cv, w, h) {
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = w + 'px';
  cv.style.height = h + 'px';
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

// Largest (w,h) with the media's aspect that fits in the box.
export function fitSize(boxW, boxH, nw, nh) {
  const s = Math.min(boxW / nw, boxH / nh);
  return { w: Math.max(1, Math.floor(nw * s)), h: Math.max(1, Math.floor(nh * s)) };
}

// Class colours on photos: identity only, the same everywhere in the app.
export const PAL = ['#4f9cf9', '#e4572e', '#f2b705', '#2ea86a', '#b06cf0',
                    '#00bcd4', '#ff7043', '#5c6bc0', '#9e9d24', '#ec407a'];

// boxes: [{cls, conf?, x1,y1,x2,y2}] normalised 0..1
export function drawDetections(ctx, W, H, boxes, opt = {}) {
  ctx.clearRect(0, 0, W, H);
  const fs = clamp(Math.round(W / 34), 12, 16);
  ctx.font = '600 ' + fs + 'px "IBM Plex Sans Thai","Leelawadee UI",sans-serif';
  ctx.lineJoin = 'round';
  boxes.forEach(b => {
    const x = b.x1 * W, y = b.y1 * H, w = (b.x2 - b.x1) * W, h = (b.y2 - b.y1) * H;
    const c = PAL[b.cls % PAL.length];
    ctx.lineWidth = 3;
    ctx.strokeStyle = c;
    ctx.strokeRect(x, y, w, h);
    const label = (opt.names ? opt.names(b.cls) : b.cls) + (b.conf != null && opt.conf !== false ? '  ' + Math.round(b.conf * 100) + '%' : '');
    const tw = ctx.measureText(label).width + 12, th = fs + 9;
    let ty = y - th;
    if (ty < 0) ty = y + 2;
    const tx = clamp(x - 1.5, 0, Math.max(0, W - tw));
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(tx, ty, tw, th, 5) : ctx.rect(tx, ty, tw, th);
    ctx.fill();
    ctx.fillStyle = '#0b0b0b';
    ctx.fillText(label, tx + 6, ty + th - 6);
  });
}

export function beep(ok = true) {
  try {
    const a = new (window.AudioContext || window.webkitAudioContext)();
    const o = a.createOscillator(), g = a.createGain();
    o.frequency.value = ok ? 1180 : 360;
    g.gain.setValueAtTime(0.08, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.16);
    o.connect(g).connect(a.destination);
    o.start();
    o.stop(a.currentTime + 0.17);
  } catch (e) { /* no audio */ }
}

export function counts(boxes) {
  const c = {};
  boxes.forEach(b => { c[b.cls] = (c[b.cls] || 0) + 1; });
  return c;
}

export function download(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
