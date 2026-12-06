'use strict';
// Label editor client. Boxes are held in YOLO form (normalised cx,cy,w,h) and
// only converted to pixels for drawing, so what gets saved is exactly what is
// shown on screen.
//
// Input goes through Pointer Events, so a mouse, a finger and a stylus all take
// the same path. The canvas has touch-action:none, which stops the browser from
// treating a drag as a scroll or a pinch and hands every movement to us.

const PAL = ['#4f9cf9', '#e4572e', '#f2b705', '#2ea86a', '#b06cf0',
             '#00bcd4', '#ff7043', '#5c6bc0', '#9e9d24', '#ec407a'];
const SAVE_MS = 120;
const COARSE = matchMedia('(pointer: coarse)');   // finger-sized targets wanted
// must match the phone @media query in index.html
const PHONE = matchMedia('(max-width: 899px), (pointer: coarse) and (max-height: 520px)');

let META = { names: [], thai: [], items: [] };
let view = [];      // the filtered list
let cur = -1;       // index into view
let boxes = [];
let sel = -1;
let drag = null;    // {mode:'new'|'move'|'resize', ...}
let activeId = null;   // the one pointer we are tracking; extra fingers are ignored
let lastCls = 0;    // class given to the next box drawn
let loadSeq = 0;    // guards against out-of-order image loads
let CW = 0, CH = 0; // displayed image size in CSS px
let raf = 0;

const $ = id => document.getElementById(id);
const img = $('img'), ov = $('ov'), ctx = ov.getContext('2d'), stage = $('stage');
const acts = name => document.querySelectorAll('[data-act="' + name + '"]');

// When the server is shared on the LAN it issues a token, which arrives as
// ?t=... on the page URL. Relative fetches do not inherit it, so carry it
// explicitly on every request and on the <img> src.
const TOKEN = new URLSearchParams(location.search).get('t') || '';
const q = u => TOKEN ? u + (u.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(TOKEN) : u;

const keyOf = it => it.split + '/' + it.name;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Who is reviewing - kept per browser so each teammate types it once.
// Asked on tap, never on load: a prompt() during boot freezes the page.
let ME = '';
try { ME = localStorage.getItem('reviewer') || ''; } catch (e) { /* private mode */ }
function showName() {
  $('me').textContent = ME ? '✎ ผู้ตรวจ: ' + ME : '✎ แตะเพื่อใส่ชื่อผู้ตรวจ';
}
function askName() {
  const v = (prompt('ชื่อผู้ตรวจ (ไว้ดูว่าใครตรวจภาพไหน)', ME) || '').trim();
  if (v) {
    ME = v.slice(0, 24);
    try { localStorage.setItem('reviewer', ME); } catch (e) { /* ignore */ }
  }
  showName();
}

/* ---------- data ---------- */

async function boot() {
  META = await (await fetch(q('/api/meta'))).json();
  renderClasses();
  renderChips();
  showName();
  wire();
  applyFilter();
  if (view.length) open(0);
}

function applyFilter() {
  // keep the open file selected across a filter change - otherwise cur would
  // keep pointing at a slot that now holds a different image
  const openKey = (cur >= 0 && view[cur]) ? keyOf(view[cur]) : null;
  const term = $('filter').value.trim().toLowerCase();
  view = META.items.filter(it => {
    if (!term) return true;
    if (term === 'flag') return !!it.flag;
    if (term === 'done') return it.done;
    if (term === 'todo') return !it.done;
    return keyOf(it).toLowerCase().includes(term) ||
           (it.flag || '').toLowerCase().includes(term);
  });
  cur = openKey ? view.findIndex(it => keyOf(it) === openKey) : -1;
  renderList();
  updateProgress();
}

function renderList() {
  const box = $('files');
  box.innerHTML = '';
  view.forEach((it, i) => {
    const row = document.createElement('div');
    row.className = 'row' + (i === cur ? ' sel' : '');
    const dot = it.done ? 'done' : (it.flag ? 'flag' : '');
    row.innerHTML = '<span class="dot ' + dot + '"></span>' +
      '<span class="nm">' + it.name.replace('.jpg', '') + '</span>' +
      (it.by ? '<span class="who">' + it.by + '</span>' : '') +
      '<span class="cnt">' + it.n + '</span>';
    row.onclick = () => { closeDrawer(); open(i); };
    box.appendChild(row);
  });
}

function updateProgress() {
  const done = META.items.filter(x => x.done).length;
  const flag = META.items.filter(x => x.flag && !x.done).length;
  $('progress').textContent =
    'ตรวจแล้ว ' + done + '/' + META.items.length + ' · ค้าง flag ' + flag;
}

function renderClasses() {
  const box = $('classes');
  box.innerHTML = '';
  META.names.forEach((n, i) => {
    const el = document.createElement('div');
    el.className = 'cls';
    el.dataset.cls = i;
    el.innerHTML = '<span class="key">' + i + '</span>' +
      '<span class="sw" style="background:' + PAL[i] + '"></span>' +
      '<span><div>' + n + '</div><div class="th">' + META.thai[i] + '</div></span>';
    el.onclick = () => pickClass(i);
    box.appendChild(el);
  });
}

function renderChips() {
  const box = $('chips');
  box.innerHTML = '';
  META.names.forEach((n, i) => {
    const el = document.createElement('button');
    el.className = 'chip';
    el.dataset.cls = i;
    el.style.setProperty('--chip', PAL[i]);
    el.innerHTML = '<span class="sw" style="background:' + PAL[i] + '"></span>' +
      i + ' ' + META.thai[i];
    el.onclick = () => pickClass(i);
    box.appendChild(el);
  });
}

// With a box selected this retargets it; with nothing selected it picks the
// class the next drawn box will get. On a phone that gives the natural flow:
// tap a class, then draw.
function pickClass(i) {
  lastCls = i;
  if (sel >= 0 && boxes[sel]) {
    boxes[sel].cls = i;
    save();
  }
  draw();
}

function deleteSel() {
  if (sel < 0) return;
  boxes.splice(sel, 1);
  sel = -1;
  save();
  draw();
}

async function open(i) {
  if (i < 0 || i >= view.length) return;
  // anything changed on the current image must land in ITS file, not the next
  await flushSave();

  const seq = ++loadSeq;
  cur = i;
  sel = -1;
  drag = null;
  const it = view[cur];
  const r = await (await fetch(q('/api/labels/' + it.split + '/' + it.name))).json();
  if (seq !== loadSeq) return;          // a newer open() overtook this one

  boxes = r.boxes;
  it.n = boxes.length;
  $('title').textContent = (PHONE.matches ? '' : it.split + ' / ') + it.name.replace('.jpg', '');
  $('warn').textContent = it.flag ? '⚠ ' + it.flag : '';

  const src = q('/img/' + it.split + '/' + it.name);
  const show = () => { if (seq === loadSeq) { fit(); draw(); } };
  img.onload = show;
  if (img.getAttribute('src') === src) {
    show();                              // same file: no load event will fire
  } else {
    img.src = src;
    if (img.complete && img.naturalWidth) show();   // already cached
  }

  renderList();
  const row = $('files').children[cur];
  if (row) row.scrollIntoView({ block: 'nearest' });
}

/* ---------- saving ---------- */
// The payload is snapshotted at call time. Reading the live `boxes` inside the
// debounce timer would post whatever image happens to be open when the timer
// fires, writing one image's boxes into another image's file.

let saveTimer = null;
let pending = null;     // {target, snap, done}

function save(done) {
  const target = view[cur];
  if (!target) return;
  target.n = boxes.length;
  if (done) target.done = true;
  pending = {
    target: target,
    snap: boxes.map(b => ({ cls: b.cls, cx: b.cx, cy: b.cy, w: b.w, h: b.h })),
    done: !!target.done
  };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, SAVE_MS);
}

async function flushSave() {
  if (!pending) return;
  clearTimeout(saveTimer);
  const job = pending;
  pending = null;
  await fetch(q('/api/labels/' + job.target.split + '/' + job.target.name), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ boxes: job.snap, done: job.done, by: ME }),
    keepalive: true                     // survives the tab being closed
  });
  if (job.done) job.target.by = ME;
  $('saved').classList.add('show');
  setTimeout(() => $('saved').classList.remove('show'), 700);
  renderList();
  updateProgress();
}

// phones background a tab without firing beforeunload, so flush on hide too
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', () => flushSave());
window.addEventListener('beforeunload', e => {
  if (pending) { flushSave(); e.preventDefault(); e.returnValue = ''; }
});

/* ---------- geometry ---------- */

// Fit the photo inside the stage, then size the canvas to match it exactly.
// Done in JS rather than CSS because percentage heights on an <img> inside a
// flex item do not resolve the same way in every browser. The canvas backing
// store is scaled by devicePixelRatio so lines stay crisp on phone screens.
function fit() {
  const nw = img.naturalWidth, nh = img.naturalHeight;
  if (!nw || !nh) return;
  const pad = PHONE.matches ? 4 : 10;
  const sw = stage.clientWidth - pad * 2, sh = stage.clientHeight - pad * 2;
  if (sw <= 0 || sh <= 0) return;
  const s = Math.min(sw / nw, sh / nh);
  CW = Math.max(1, Math.floor(nw * s));
  CH = Math.max(1, Math.floor(nh * s));
  img.style.width = CW + 'px';
  img.style.height = CH + 'px';
  const dpr = window.devicePixelRatio || 1;
  ov.width = Math.round(CW * dpr);
  ov.height = Math.round(CH * dpr);
  ov.style.width = CW + 'px';
  ov.style.height = CH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// rotating a phone, opening the keyboard, or resizing a window all land here
new ResizeObserver(() => { if (img.naturalWidth) { fit(); draw(); } }).observe(stage);

function toPx(b) {
  return {
    x: (b.cx - b.w / 2) * CW,
    y: (b.cy - b.h / 2) * CH,
    w: b.w * CW,
    h: b.h * CH
  };
}

function fromPx(x, y, w, h) {
  return { cx: (x + w / 2) / CW, cy: (y + h / 2) / CH, w: w / CW, h: h / CH };
}

// normalise a rectangle that may have been dragged "inside out", and keep it on the photo
function tidy(x, y, w, h) {
  let x1 = Math.min(x, x + w), x2 = Math.max(x, x + w);
  let y1 = Math.min(y, y + h), y2 = Math.max(y, y + h);
  x1 = clamp(x1, 0, CW); x2 = clamp(x2, 0, CW);
  y1 = clamp(y1, 0, CH); y2 = clamp(y2, 0, CH);
  return { x: x1, y: y1, w: Math.max(2, x2 - x1), h: Math.max(2, y2 - y1) };
}

function schedule() {
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); });
}

function draw() {
  if (!CW) return;
  ctx.clearRect(0, 0, CW, CH);
  const big = COARSE.matches;
  const hs = big ? 13 : 8;                 // corner handle size
  ctx.font = '600 ' + (big ? 14 : 13) + 'px "Leelawadee UI","Noto Sans Thai",sans-serif';

  boxes.forEach((b, i) => {
    const p = toPx(b), c = PAL[b.cls % PAL.length], on = i === sel;
    if (on) {                              // dim the outside a touch so the target is obvious
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(p.x, p.y, p.w, p.h);
    }
    ctx.lineWidth = on ? 3.5 : 2.5;
    ctx.strokeStyle = c;
    ctx.setLineDash(on ? [8, 5] : []);
    ctx.strokeRect(p.x, p.y, p.w, p.h);
    ctx.setLineDash([]);

    const label = b.cls + ' ' + META.names[b.cls];
    const tw = ctx.measureText(label).width + 10, th = big ? 20 : 18;
    // keep the tag on the photo: above the box if there is room, else below,
    // else tucked inside the top edge; and slid left when the box hugs the right side
    let ty = p.y - th;
    if (ty < 0) ty = p.y + p.h + 2 + th <= CH ? p.y + p.h + 2 : p.y + 2;
    const tx = clamp(p.x, 0, Math.max(0, CW - tw));
    ctx.fillStyle = c;
    ctx.fillRect(tx, ty, tw, th);
    ctx.fillStyle = '#08101c';
    ctx.fillText(label, tx + 5, ty + th - 5);

    if (on) {
      [[p.x, p.y], [p.x + p.w, p.y], [p.x, p.y + p.h], [p.x + p.w, p.y + p.h]].forEach(pt => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(pt[0] - hs / 2 - 1.5, pt[1] - hs / 2 - 1.5, hs + 3, hs + 3);
        ctx.fillStyle = c;
        ctx.fillRect(pt[0] - hs / 2, pt[1] - hs / 2, hs, hs);
      });
    }
  });

  if (drag && drag.mode === 'new' && (drag.w || drag.h)) {
    const r = tidy(drag.x, drag.y, drag.w, drag.h);
    ctx.strokeStyle = PAL[lastCls];
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 5]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);
  }
  updateClassUI();
}

function updateClassUI() {
  const active = (sel >= 0 && boxes[sel]) ? boxes[sel].cls : lastCls;
  document.querySelectorAll('.cls, .chip').forEach(el =>
    el.classList.toggle('on', +el.dataset.cls === active));
  acts('del').forEach(b => { b.disabled = sel < 0; });
  $('count').textContent = boxes.length + ' ชิ้น';
}

// The selected box is tested first so its handles win over a neighbour's body.
function hit(mx, my, tol) {
  const order = boxes.map((_, i) => i).reverse();
  if (sel >= 0) { order.splice(order.indexOf(sel), 1); order.unshift(sel); }
  for (const i of order) {
    const p = toPx(boxes[i]);
    const corners = [[p.x, p.y, 'nw'], [p.x + p.w, p.y, 'ne'],
                     [p.x, p.y + p.h, 'sw'], [p.x + p.w, p.y + p.h, 'se']];
    // only the selected box offers handles; otherwise a tap near a corner of a
    // small box would start a resize when the user meant to select it
    if (i === sel) {
      for (const c of corners) {
        if (Math.abs(mx - c[0]) <= tol && Math.abs(my - c[1]) <= tol) {
          return { i: i, mode: 'resize', corner: c[2] };
        }
      }
    }
    const slop = tol / 3;
    if (mx >= p.x - slop && mx <= p.x + p.w + slop && my >= p.y - slop && my <= p.y + p.h + slop) {
      return { i: i, mode: 'move' };
    }
  }
  return null;
}

/* ---------- pointer input ---------- */

function local(e) {
  const r = ov.getBoundingClientRect();
  return { x: clamp(e.clientX - r.left, 0, CW), y: clamp(e.clientY - r.top, 0, CH) };
}

function onDown(e) {
  if (activeId !== null) return;               // a second finger - leave it alone
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  activeId = e.pointerId;
  try { ov.setPointerCapture(e.pointerId); } catch (err) { /* old browsers */ }
  e.preventDefault();

  const finger = e.pointerType !== 'mouse';
  const p = local(e);
  const h = hit(p.x, p.y, finger ? 26 : 9);
  if (h) {
    sel = h.i;
    lastCls = boxes[sel].cls;
    drag = { mode: h.mode, corner: h.corner, sx: p.x, sy: p.y,
             start: toPx(boxes[sel]), orig: Object.assign({}, boxes[sel]), moved: false };
  } else {
    sel = -1;
    drag = { mode: 'new', x: p.x, y: p.y, w: 0, h: 0, finger: finger };
  }
  schedule();
}

function onMove(e) {
  if (e.pointerId !== activeId || !drag) return;
  e.preventDefault();
  const p = local(e);
  if (drag.mode === 'new') {
    drag.w = p.x - drag.x;
    drag.h = p.y - drag.y;
    schedule();
    return;
  }
  const dx = p.x - drag.sx, dy = p.y - drag.sy;
  if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
  const s = drag.start;
  let r;
  if (drag.mode === 'move') {
    r = { x: clamp(s.x + dx, 0, CW - s.w), y: clamp(s.y + dy, 0, CH - s.h), w: s.w, h: s.h };
  } else {
    let x = s.x, y = s.y, w = s.w, h = s.h;
    if (drag.corner.indexOf('w') >= 0) { x += dx; w -= dx; }
    if (drag.corner.indexOf('e') >= 0) { w += dx; }
    if (drag.corner.indexOf('n') >= 0) { y += dy; h -= dy; }
    if (drag.corner.indexOf('s') >= 0) { h += dy; }
    r = tidy(x, y, w, h);
  }
  const nb = fromPx(r.x, r.y, r.w, r.h);
  nb.cls = boxes[sel].cls;
  boxes[sel] = nb;
  schedule();
}

function onUp(e) {
  if (e.pointerId !== activeId) return;
  activeId = null;
  try { ov.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const cancelled = e.type === 'pointercancel';
  const d = drag;
  drag = null;
  if (!d) return;

  if (d.mode === 'new') {
    const min = d.finger ? 14 : 6;           // a tap is not a box
    if (!cancelled && Math.abs(d.w) > min && Math.abs(d.h) > min) {
      const r = tidy(d.x, d.y, d.w, d.h);
      const nb = fromPx(r.x, r.y, r.w, r.h);
      nb.cls = lastCls;
      boxes.push(nb);
      sel = boxes.length - 1;
      save();
      if (d.finger && navigator.vibrate) navigator.vibrate(8);
    }
  } else if (cancelled) {
    boxes[sel] = d.orig;                     // the OS took the gesture - undo it
  } else if (d.moved) {
    save();
  }
  draw();
}

/* ---------- wiring ---------- */

function openDrawer() { document.body.classList.add('drawer'); }
function closeDrawer() { document.body.classList.remove('drawer'); }

function wire() {
  $('filter').oninput = applyFilter;
  $('me').onclick = askName;
  $('menu').onclick = openDrawer;
  $('closeList').onclick = closeDrawer;
  $('backdrop').onclick = closeDrawer;

  acts('prev').forEach(b => { b.onclick = () => open(cur - 1); });
  acts('next').forEach(b => { b.onclick = () => open(cur + 1); });
  acts('done').forEach(b => { b.onclick = () => { save(true); open(cur + 1); }; });
  acts('del').forEach(b => { b.onclick = deleteSel; });

  ov.addEventListener('pointerdown', onDown);
  ov.addEventListener('pointermove', onMove);
  ov.addEventListener('pointerup', onUp);
  ov.addEventListener('pointercancel', onUp);
  ov.addEventListener('lostpointercapture', e => { if (e.pointerId === activeId) onUp(e); });
  ov.addEventListener('contextmenu', e => e.preventDefault());   // long-press menu

  PHONE.addEventListener('change', () => { closeDrawer(); if (view[cur]) open(cur); });

  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key >= '0' && e.key <= '9') { pickClass(+e.key); e.preventDefault(); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0) {
      deleteSel(); e.preventDefault(); return;
    }
    if (e.key === 'ArrowRight') { open(cur + 1); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { open(cur - 1); e.preventDefault(); }
    if (e.key === 'Enter') { save(true); open(cur + 1); e.preventDefault(); }
    if (e.key === 'Escape') { sel = -1; closeDrawer(); draw(); }
  });
}

boot();
