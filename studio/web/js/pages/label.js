// Label editor for any dataset - the old scripts/editor tool, brought in-app.
// Boxes stay in YOLO form (normalised cx,cy,w,h) and are only converted to
// pixels for drawing, so what is saved is exactly what is on screen. Input is
// Pointer Events, so mouse, finger and stylus share one path.
import { $, $$, api, S, esc, icon, toast, confirmBox, PAL, clamp, emit, on } from '../core.js';
import { doStep } from '../prep.js';
import { openClassEditor } from '../classes.js';
import { cam, camButton, getCam, onCam } from '../cam.js';

const SAVE_MS = 150;

export default async function label(view, params, { setTitle, setActions }) {
  let ds = params.ds || localStorage.getItem('studio-ds') || S.datasets[0];
  if (!S.datasets.includes(ds)) await S.load();      // created since the app loaded?
  if (!S.datasets.includes(ds)) ds = S.datasets[0];
  setTitle('ตีกล่อง & ตรวจ', 'ให้ AI ตีกล่องให้ก่อน แล้วดูทีละรูป แก้ที่ผิด กด Enter = ตรวจแล้ว');
  view.className = 'full';
  const COARSE = matchMedia('(pointer: coarse)');
  const PHONE = matchMedia('(max-width: 900px)');

  let ME = localStorage.getItem('reviewer') || '';
  let items = [], vlist = [], cur = -1, boxes = [], sel = -1, drag = null, activeId = null, lastCls = 0;
  let loadSeq = 0, CW = 0, CH = 0, raf = 0, filter = params.f || 'todo', splitF = 'all', touched = false;
  let undo = [];
  let CLS = [], ASSIST = null, prepT = 0, clsIssue = '', askedCls = false, maxCls = -1;
  const isPh = c => /^class_\d+$/.test(c.name) && (c.label === c.name || c.label.startsWith('ยังไม่ตั้งชื่อ'));
  const issueOf = () => maxCls >= CLS.length ? `label ใช้รหัสถึง ${maxCls} แต่ตั้งไว้ ${CLS.length} ชนิด`
    : !CLS.length ? 'ยังไม่ได้ตั้งชนิดขนม — พิมพ์ชื่อด้านล่างแล้วกด Enter'
    : CLS.filter(isPh).length ? `ยังไม่ได้ตั้งชื่อ ${CLS.filter(isPh).length} ชนิด — พิมพ์ชื่อในช่องได้เลย` : '';     // this dataset's classes and the model that knows them
  const lab = i => CLS[i]?.label ?? ('#' + i);

  view.innerHTML = `
  <div class="editor" id="ed">
    <div class="pane l">
      <div class="ph">
        <div class="row"><select class="input" id="dsSel" hidden>${S.datasets.map(n => `<option ${n === ds ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
          <button class="icon-btn only-phone" id="closeList" aria-label="ปิดรายการ">${icon('x')}</button></div>
        <div class="chips" id="fChips">${[['todo', 'ยังไม่ตรวจ'], ['inbox', 'inbox'], ['auto', 'AI ตี'], ['flag', 'ควรดู'], ['done', 'ตรวจแล้ว'], ['all', 'ทั้งหมด']].map(([k, t]) =>
          `<button class="chip ${filter === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>
        <div class="row"><select class="input" id="splitSel" style="height:34px"><option value="all">ทุก split</option>${['train', 'val', 'test', 'inbox'].map(s => `<option>${s}</option>`).join('')}</select></div>
        <div class="small muted" id="progress"></div>
        <button class="btn sm ghost" id="me" style="justify-content:flex-start"></button>
      </div>
      <div class="files" id="files"></div>
    </div>
    <div class="center">
      <div class="ebar">
        <button class="icon-btn sm only-phone" id="openList" aria-label="รายการภาพ">${icon('list')}</button>
        <span class="t grow" id="ttl">–</span>
        <span class="saved" id="saved">${icon('check')} บันทึกแล้ว</span>
        <span class="badge" id="nb">0 ชิ้น</span>
        <button class="btn sm" id="bAI" title="ให้โมเดลตีกล่องให้ภาพนี้">${icon('wand')}<span class="lbl-t">AI ช่วยตี</span></button>
        <span id="camSlot">${camButton()}</span>
        <select class="input" id="moveSel" style="width:auto;height:32px;font-size:13px" title="ย้ายไป split อื่น"><option value="">ย้ายไป…</option>${['train', 'val', 'test', 'inbox'].map(s => `<option>${s}</option>`).join('')}</select>
        <button class="icon-btn sm" id="bDelImg" title="ลบภาพนี้ (ย้ายไป _trash)">${icon('trash')}</button>
      </div>
      <div class="note warn hidden" id="warn" style="border-radius:0"></div>
      <div class="estage" id="stage"><div class="wrap"><img id="img" alt="" draggable="false"><canvas id="ov"></canvas></div>
        <div class="empty hidden" id="emptyMsg" style="position:absolute;color:#bbb"><b style="color:#fff">ไม่มีภาพตามตัวกรองนี้</b><span>ลองเลือก "ทั้งหมด"</span></div></div>
      <div class="class-chips" id="chips"></div>
      <div class="efoot">
        <button class="btn" data-act="prev" title="ภาพก่อนหน้า (←)">${icon('arrowL')}</button>
        <button class="btn danger" data-act="del" disabled title="ลบกล่องที่เลือก (Delete)">${icon('trash')}<span class="lbl-t">ลบกล่อง</span></button>
        <span class="grow"></span>
        <button class="btn" data-act="next" title="ภาพถัดไป (→)">${icon('arrowR')}</button>
        <button class="btn pri" data-act="done" title="Enter">${icon('check')} ตรวจแล้ว · ถัดไป</button>
      </div>
    </div>
    <div class="pane r">
      <div class="ph"><b>ชนิดขนม</b><span class="xs muted">กดเลข 0–9 · เลือกกล่องแล้วกดเพื่อเปลี่ยนชนิด</span></div>
      <div class="cls-list" id="classes"></div>
      <div class="ph xs muted" style="border-top:1px solid var(--line);border-bottom:0;line-height:1.7">
        <b class="small" style="color:var(--text)">ทางลัด</b>
        ลากบนพื้นที่ว่าง = กล่องใหม่<br>ลากกล่อง = ย้าย · ลากมุม = ปรับขนาด<br>
        Delete = ลบ · Ctrl+Z = ย้อนกลับ<br>← → = เปลี่ยนภาพ · Enter = ตรวจแล้ว</div>
    </div>
  </div>`;

  const img = $('#img'), ov = $('#ov'), ctx = ov.getContext('2d'), stage = $('#stage'), ed = $('#ed');
  const keyOf = it => it.split + '/' + it.name;

  function showName() { $('#me').innerHTML = icon('box') + (ME ? ' ผู้ตรวจ: ' + esc(ME) : ' ใส่ชื่อผู้ตรวจ'); }
  function askName() {
    const v = (prompt('ชื่อผู้ตรวจ (บันทึกว่าใครตรวจภาพไหน)', ME) || '').trim();
    if (v) { ME = v.slice(0, 24); localStorage.setItem('reviewer', ME); }
    showName();
  }

  async function loadList(openKey) {
    const d = await api('/api/datasets/' + ds);
    items = d.items;
    emit('ds', ds);
    maxCls = d.max_cls;
    if (JSON.stringify(d.classes) !== JSON.stringify(CLS) || issueOf() !== clsIssue) { CLS = d.classes; renderClasses(); }
    ASSIST = d.assist_model;
    $('#bAI').disabled = !ASSIST;
    $('#camSlot').hidden = !ASSIST;
    $('#bAI').title = ASSIST ? 'ให้โมเดล ' + ASSIST + ' ตีกล่องให้' : 'ยังไม่มีโมเดลที่รู้จักสินค้าของชุดนี้';
    // flagged & unreviewed first, then by split/name
    const order = { inbox: 0, train: 1, val: 2, test: 3 };
    items.sort((a, b) => (a.done - b.done) || (!a.flag - !b.flag) || (order[a.split] - order[b.split]) || a.name.localeCompare(b.name));
    applyFilter(openKey);
  }

  function applyFilter(openKey) {
    const keep = openKey || (cur >= 0 && vlist[cur] ? keyOf(vlist[cur]) : null);
    vlist = items.filter(it => (splitF === 'all' || it.split === splitF) && (
      filter === 'all' || (filter === 'todo' && !it.done) || (filter === 'done' && it.done) ||
      (filter === 'inbox' && it.split === 'inbox') || (filter === 'auto' && it.auto) || (filter === 'flag' && it.flag && !it.done)));
    cur = keep ? vlist.findIndex(it => keyOf(it) === keep) : -1;
    renderList();
    const done = items.filter(x => x.done).length;
    $('#progress').textContent = `ตรวจแล้ว ${done}/${items.length} · แสดง ${vlist.length}`;
    $('#emptyMsg').classList.toggle('hidden', vlist.length > 0);
    if (cur < 0 && vlist.length) open(0); else if (!vlist.length) { img.removeAttribute('src'); boxes = []; CW = 0; ctx.clearRect(0, 0, ov.width, ov.height); }
  }

  function renderList() {
    $('#files').innerHTML = vlist.map((it, i) => `<div class="frow ${i === cur ? 'sel' : ''}" data-i="${i}">
      <span class="dot ${it.done ? 'good' : it.flag ? 'warn' : ''}"></span>
      <span class="nm">${esc(it.name.replace('.jpg', ''))}</span>
      <span class="meta">${it.auto ? '<span class="badge info">AI</span>' : ''}<span class="badge">${it.split}</span>${it.n}</span></div>`).join('');
    $$('#files .frow').forEach(r => r.onclick = () => { ed.classList.remove('list-open'); open(+r.dataset.i); });
  }

  // The class list doubles as the place to name them: type into a row, Enter/blur saves.
  function renderClasses() {
    clsIssue = issueOf();
    const focused = document.activeElement?.dataset?.ci;
    $('#classes').innerHTML = (clsIssue ? `<div class="note warn small" style="margin-bottom:6px">${icon('alert')}<span>${esc(clsIssue)}</span></div>` : '') +
      CLS.map((c, i) => `<div class="clsb ${isPh(c) ? 'ph' : ''}" data-cls="${i}" role="button" title="คลิกเพื่อเลือกชนิด · พิมพ์ในช่องเพื่อตั้งชื่อ">
        <span class="k">${i}</span><span class="sw" style="background:${PAL[i % PAL.length]}"></span>
        <span class="cn"><input class="cname" data-ci="${i}" value="${esc(isPh(c) ? '' : c.label)}" placeholder="พิมพ์ชื่อขนม…" aria-label="ชื่อขนมรหัส ${i}" autocomplete="off" spellcheck="false"><small>${esc(c.name)}</small></span></div>`).join('') +
      `<div class="clsb add"><span class="k">${icon('plus')}</span><span></span><span class="cn"><input class="cname" id="clsNew" placeholder="เพิ่มชนิดใหม่ แล้วกด Enter" aria-label="เพิ่มชนิดขนม" autocomplete="off"></span></div>` +
      `<button class="btn sm ghost" id="clsEdit" style="margin-top:6px">${icon('image')} ดูรูปตัวอย่าง / แก้รหัส</button>`;
    $('#clsEdit').onclick = () => openClassEditor(ds, { onSaved: () => loadList() });
    $$('#classes .cname[data-ci]').forEach(inp => {
      const i = +inp.dataset.ci;
      inp.onclick = e => e.stopPropagation();
      inp.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); inp.blur(); $(`#classes .cname[data-ci="${i + 1}"]`)?.focus(); }
        else if (e.key === 'Escape') { inp.value = isPh(CLS[i]) ? '' : CLS[i].label; inp.blur(); }
      };
      inp.onchange = () => renameClass(i, inp.value.trim());
    });
    $('#clsNew').onclick = e => e.stopPropagation();
    $('#clsNew').onkeydown = e => { if (e.key === 'Enter' && e.target.value.trim()) { e.preventDefault(); addClass(e.target.value.trim()); } };
    if (focused != null) $(`#classes .cname[data-ci="${focused}"]`)?.focus();
    $('#chips').innerHTML = CLS.map((c, i) => `<button class="chip" data-cls="${i}"><span class="sw" style="background:${PAL[i % PAL.length]}"></span>${i} ${esc(c.label)}</button>`).join('');
    if (lastCls >= CLS.length) lastCls = 0;
    $$('[data-cls]').forEach(b => b.onclick = () => pickClass(+b.dataset.cls));
  }

  async function saveClasses(rows, msg) {
    try {
      const r = await api(`/api/datasets/${ds}/classes`, { json: { classes: rows } });
      CLS = r.classes;
      renderClasses();
      draw();
      toast(msg, 'good', 1400);
      S.load();
      emit('prep-refresh');
    } catch (e) { toast(e.message, 'bad'); renderClasses(); }
  }
  function renameClass(i, label) {
    const c = CLS[i];
    if (!c || label === (isPh(c) ? '' : c.label)) return;
    if (!label) { if (!isPh(c)) toast('ชื่อว่างไม่ได้', 'bad'); renderClasses(); return; }
    const rows = CLS.map(x => ({ name: x.name, label: x.label }));
    rows[i] = { name: isPh(c) ? '' : c.name, label };      // a placeholder's code follows its new name
    saveClasses(rows, `ตั้งชื่อรหัส ${i} = ${label}`);
  }
  function addClass(label) {
    saveClasses([...CLS.map(x => ({ name: x.name, label: x.label })), { name: '', label }], `เพิ่ม "${label}" เป็นรหัส ${CLS.length}`)
      .then(() => $('#clsNew')?.focus());
  }

  function pickClass(i) {
    lastCls = i;
    if (sel >= 0 && boxes[sel]) { snapshot(); boxes[sel].cls = i; save(); }
    draw();
  }

  function snapshot() { undo.push(JSON.stringify(boxes)); if (undo.length > 50) undo.shift(); }

  async function open(i) {
    if (i < 0 || i >= vlist.length) return;
    await flushSave();
    const seq = ++loadSeq;
    cur = i; sel = -1; drag = null; undo = []; touched = false;
    const it = vlist[cur];
    const r = await api(`/api/datasets/${ds}/labels/${it.split}/${it.name}`);
    if (seq !== loadSeq) return;
    boxes = r.boxes;
    it.n = boxes.length;
    $('#ttl').textContent = (PHONE.matches ? '' : it.split + ' / ') + it.name.replace('.jpg', '');
    const w = $('#warn');
    w.classList.toggle('hidden', !it.flag && !it.auto);
    w.innerHTML = it.auto ? icon('wand') + '<span>AI ตีกล่องให้ ยังไม่มีคนตรวจ — ดูทุกกล่องให้ถูกต้องก่อนกด "ตรวจแล้ว"</span>' : icon('alert') + '<span>' + esc(it.flag) + '</span>';
    $('#moveSel').value = '';
    const src = `/img/${ds}/${it.split}/${it.name}`;
    const show = () => { if (seq === loadSeq) { fit(); draw(); } };
    img.onload = show;
    if (img.getAttribute('src') === src) show();
    else { img.src = src; if (img.complete && img.naturalWidth) show(); }
    renderList();
    $('#files').children[cur]?.scrollIntoView({ block: 'nearest' });
  }

  /* ---- saving: snapshot the payload now, never read live state in the timer */
  let saveTimer = null, pending = null;
  function save(done) {
    const target = vlist[cur];
    if (!target) return;
    touched = true;
    target.n = boxes.length;
    if (done) target.done = true;
    pending = { target, snap: boxes.map(b => ({ cls: b.cls, cx: b.cx, cy: b.cy, w: b.w, h: b.h })), done: !!target.done, touched };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, SAVE_MS);
  }
  async function flushSave() {
    if (!pending) return;
    clearTimeout(saveTimer);
    const job = pending;
    pending = null;
    try {
      await api(`/api/datasets/${ds}/labels/${job.target.split}/${job.target.name}`,
        { json: { boxes: job.snap, done: job.done, by: ME, touched: job.touched } });
    } catch (e) { toast('บันทึกไม่สำเร็จ: ' + e.message, 'bad'); return; }
    if (job.done) job.target.by = ME;
    clearTimeout(prepT);
    prepT = setTimeout(() => emit('prep-refresh'), 1500);
    if (job.touched) job.target.auto = false;
    $('#saved').classList.add('show');
    setTimeout(() => $('#saved')?.classList.remove('show'), 700);
    renderList();
    $('#progress').textContent = `ตรวจแล้ว ${items.filter(x => x.done).length}/${items.length} · แสดง ${vlist.length}`;
  }
  const onHide = () => { if (document.hidden) flushSave(); };
  document.addEventListener('visibilitychange', onHide);

  /* ---- geometry */
  function fit() {
    const nw = img.naturalWidth, nh = img.naturalHeight;
    if (!nw) return;
    const pad = PHONE.matches ? 4 : 12;
    const sw = stage.clientWidth - pad * 2, sh = stage.clientHeight - pad * 2;
    if (sw <= 0 || sh <= 0) return;
    const s = Math.min(sw / nw, sh / nh);
    CW = Math.max(1, Math.floor(nw * s)); CH = Math.max(1, Math.floor(nh * s));
    img.style.width = CW + 'px'; img.style.height = CH + 'px';
    const dpr = devicePixelRatio || 1;
    ov.width = Math.round(CW * dpr); ov.height = Math.round(CH * dpr);
    ov.style.width = CW + 'px'; ov.style.height = CH + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const ro = new ResizeObserver(() => { if (img.naturalWidth) { fit(); draw(); } });
  ro.observe(stage);

  const toPx = b => ({ x: (b.cx - b.w / 2) * CW, y: (b.cy - b.h / 2) * CH, w: b.w * CW, h: b.h * CH });
  const fromPx = (x, y, w, h) => ({ cx: (x + w / 2) / CW, cy: (y + h / 2) / CH, w: w / CW, h: h / CH });
  function tidy(x, y, w, h) {
    let x1 = clamp(Math.min(x, x + w), 0, CW), x2 = clamp(Math.max(x, x + w), 0, CW);
    let y1 = clamp(Math.min(y, y + h), 0, CH), y2 = clamp(Math.max(y, y + h), 0, CH);
    return { x: x1, y: y1, w: Math.max(2, x2 - x1), h: Math.max(2, y2 - y1) };
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };

  // Grad-CAM of the assist model: the whole photo, or the selected box only
  let camImg = null, camKey = '', camWant = '';
  function camFor() {
    const it = vlist[cur];
    if (!cam.on || !ASSIST || !it) return null;
    const b = sel >= 0 ? boxes[sel] : null;
    const bb = b ? [{ cls: b.cls, x1: b.cx - b.w / 2, y1: b.cy - b.h / 2, x2: b.cx + b.w / 2, y2: b.cy + b.h / 2 }] : [];
    return { model: ASSIST, ds, split: it.split, name: it.name, boxes: bb, key: [it.split, it.name, b ? [b.cls, b.cx, b.cy, b.w, b.h].join() : ''].join('|') };
  }
  function syncCam() {
    const w = camFor();
    if (!w) { if (camImg) { camImg = null; camKey = ''; } return; }
    if (w.key === camKey || w.key === camWant || drag) return;
    camWant = w.key;
    getCam(w).then(r => { if (camWant !== w.key) return; camImg = r.img; camKey = w.key; draw(); })
      .catch(e => { if (camWant === w.key) { camWant = ''; toast('Grad-CAM: ' + e.message, 'bad'); } });
  }
  const offCam = onCam(() => { camKey = camWant = ''; if (!cam.on) camImg = null; draw(); });

  function draw() {
    if (!CW) return;
    ctx.clearRect(0, 0, CW, CH);
    syncCam();
    if (cam.on && camImg && camKey === camFor()?.key) { ctx.save(); ctx.globalAlpha = cam.alpha; ctx.drawImage(camImg, 0, 0, CW, CH); ctx.restore(); }
    const big = COARSE.matches, hs = big ? 13 : 8;
    ctx.font = '600 ' + (big ? 14 : 13) + 'px "IBM Plex Sans Thai","Leelawadee UI",sans-serif';
    boxes.forEach((b, i) => {
      const p = toPx(b), c = PAL[b.cls % PAL.length], on = i === sel;
      if (on) { ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(p.x, p.y, p.w, p.h); }
      ctx.lineWidth = on ? 3.5 : 2.5;
      ctx.strokeStyle = c;
      ctx.setLineDash(on ? [8, 5] : []);
      ctx.strokeRect(p.x, p.y, p.w, p.h);
      ctx.setLineDash([]);
      const label = b.cls + ' ' + (CLS[b.cls] && isPh(CLS[b.cls]) ? '?' : lab(b.cls));
      const tw = ctx.measureText(label).width + 10, th = big ? 21 : 19;
      let ty = p.y - th;
      if (ty < 0) ty = p.y + p.h + 2 + th <= CH ? p.y + p.h + 2 : p.y + 2;
      const tx = clamp(p.x, 0, Math.max(0, CW - tw));
      ctx.fillStyle = c; ctx.fillRect(tx, ty, tw, th);
      ctx.fillStyle = '#08101c'; ctx.fillText(label, tx + 5, ty + th - 5);
      if (on) [[p.x, p.y], [p.x + p.w, p.y], [p.x, p.y + p.h], [p.x + p.w, p.y + p.h]].forEach(pt => {
        ctx.fillStyle = '#fff'; ctx.fillRect(pt[0] - hs / 2 - 1.5, pt[1] - hs / 2 - 1.5, hs + 3, hs + 3);
        ctx.fillStyle = c; ctx.fillRect(pt[0] - hs / 2, pt[1] - hs / 2, hs, hs);
      });
    });
    if (drag && drag.mode === 'new' && (drag.w || drag.h)) {
      const r = tidy(drag.x, drag.y, drag.w, drag.h);
      ctx.strokeStyle = PAL[lastCls % PAL.length]; ctx.lineWidth = 2.5; ctx.setLineDash([7, 5]);
      ctx.strokeRect(r.x, r.y, r.w, r.h); ctx.setLineDash([]);
    }
    const active = sel >= 0 && boxes[sel] ? boxes[sel].cls : lastCls;
    $$('[data-cls]').forEach(el => el.classList.toggle('on', +el.dataset.cls === active));
    $$('[data-act="del"]').forEach(b => { b.disabled = sel < 0; });
    $('#nb').textContent = boxes.length + ' ชิ้น';
  }

  function hit(mx, my, tol) {
    const order = boxes.map((_, i) => i).reverse();
    if (sel >= 0) { order.splice(order.indexOf(sel), 1); order.unshift(sel); }
    for (const i of order) {
      const p = toPx(boxes[i]);
      if (i === sel) {
        for (const c of [[p.x, p.y, 'nw'], [p.x + p.w, p.y, 'ne'], [p.x, p.y + p.h, 'sw'], [p.x + p.w, p.y + p.h, 'se']]) {
          if (Math.abs(mx - c[0]) <= tol && Math.abs(my - c[1]) <= tol) return { i, mode: 'resize', corner: c[2] };
        }
      }
      const slop = tol / 3;
      if (mx >= p.x - slop && mx <= p.x + p.w + slop && my >= p.y - slop && my <= p.y + p.h + slop) return { i, mode: 'move' };
    }
    return null;
  }

  /* ---- pointer input */
  const local = e => { const r = ov.getBoundingClientRect(); return { x: clamp(e.clientX - r.left, 0, CW), y: clamp(e.clientY - r.top, 0, CH) }; };
  function onDown(e) {
    if (activeId !== null || (e.pointerType === 'mouse' && e.button !== 0) || !CW) return;
    activeId = e.pointerId;
    try { ov.setPointerCapture(e.pointerId); } catch (err) { /* old browsers */ }
    e.preventDefault();
    const finger = e.pointerType !== 'mouse', p = local(e), h = hit(p.x, p.y, finger ? 26 : 9);
    if (h) {
      sel = h.i; lastCls = boxes[sel].cls;
      drag = { mode: h.mode, corner: h.corner, sx: p.x, sy: p.y, start: toPx(boxes[sel]), orig: { ...boxes[sel] }, moved: false, before: JSON.stringify(boxes) };
    } else {
      sel = -1;
      drag = { mode: 'new', x: p.x, y: p.y, w: 0, h: 0, finger };
    }
    schedule();
  }
  function onMove(e) {
    if (e.pointerId !== activeId || !drag) return;
    e.preventDefault();
    const p = local(e);
    if (drag.mode === 'new') { drag.w = p.x - drag.x; drag.h = p.y - drag.y; return schedule(); }
    const dx = p.x - drag.sx, dy = p.y - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
    const s = drag.start;
    let r;
    if (drag.mode === 'move') r = { x: clamp(s.x + dx, 0, CW - s.w), y: clamp(s.y + dy, 0, CH - s.h), w: s.w, h: s.h };
    else {
      let x = s.x, y = s.y, w = s.w, h = s.h;
      if (drag.corner.includes('w')) { x += dx; w -= dx; }
      if (drag.corner.includes('e')) w += dx;
      if (drag.corner.includes('n')) { y += dy; h -= dy; }
      if (drag.corner.includes('s')) h += dy;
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
    const cancelled = e.type === 'pointercancel', d = drag;
    drag = null;
    if (!d) return;
    if (d.mode === 'new') {
      const min = d.finger ? 14 : 6;
      if (!cancelled && Math.abs(d.w) > min && Math.abs(d.h) > min) {
        snapshot();
        const r = tidy(d.x, d.y, d.w, d.h), nb = fromPx(r.x, r.y, r.w, r.h);
        nb.cls = lastCls;
        boxes.push(nb);
        sel = boxes.length - 1;
        save();
        if (d.finger && navigator.vibrate) navigator.vibrate(8);
      }
    } else if (cancelled) boxes[sel] = d.orig;
    else if (d.moved) { undo.push(d.before); save(); }
    draw();
  }
  ov.addEventListener('pointerdown', onDown);
  ov.addEventListener('pointermove', onMove);
  ov.addEventListener('pointerup', onUp);
  ov.addEventListener('pointercancel', onUp);
  ov.addEventListener('lostpointercapture', e => { if (e.pointerId === activeId) onUp(e); });
  ov.addEventListener('contextmenu', e => e.preventDefault());

  function deleteSel() { if (sel < 0) return; snapshot(); boxes.splice(sel, 1); sel = -1; save(); draw(); }
  function doUndo() { if (!undo.length) return; boxes = JSON.parse(undo.pop()); sel = -1; save(); draw(); }

  async function aiAssist() {
    const it = vlist[cur];
    if (!it) return;
    if (boxes.length && !await confirmBox('ให้ AI ตีกล่องใหม่', `แทนที่ ${boxes.length} กล่องเดิมด้วยผลของโมเดล ${esc(ASSIST)}? (กด Ctrl+Z ย้อนได้)`, 'แทนที่')) return;
    const r = await api(`/api/predict?ds=${ds}&split=${it.split}&name=${it.name}`, { method: 'POST' });
    snapshot();
    boxes = r.boxes.map(b => ({ cls: b.cls, cx: (b.x1 + b.x2) / 2, cy: (b.y1 + b.y2) / 2, w: b.x2 - b.x1, h: b.y2 - b.y1 }));
    sel = -1;
    save();
    draw();
    toast(`AI พบ ${boxes.length} ชิ้น ตรวจดูอีกครั้ง`, 'good');
  }

  async function moveTo(to) {
    const it = vlist[cur];
    if (!it || !to) return;
    await flushSave();
    await api(`/api/datasets/${ds}/image/${it.split}/${it.name}/move`, { json: { to } });
    toast(`ย้ายไป ${to} แล้ว`, 'good');
    await loadList(to + '/' + it.name);
  }

  async function deleteImage() {
    const it = vlist[cur];
    if (!it) return;
    if (!await confirmBox('ลบภาพนี้', `ย้าย ${esc(it.name)} และ label ไปไว้ที่ ${esc(ds)}/_trash (กู้คืนเองได้จากโฟลเดอร์)`, 'ลบภาพ', true)) return;
    await flushSave();
    await api(`/api/datasets/${ds}/image/${it.split}/${it.name}/delete`, { json: {} });
    const nextKey = vlist[cur + 1] ? keyOf(vlist[cur + 1]) : null;
    cur = -1;
    await loadList(nextKey);
  }

  /* ---- wiring */
  $('#dsSel').onchange = async e => { await flushSave(); askedCls = false; ds = e.target.value; localStorage.setItem('studio-ds', ds); cur = -1; await loadList(); };
  $$('#fChips .chip').forEach(b => b.onclick = () => { filter = b.dataset.f; $$('#fChips .chip').forEach(x => x.classList.toggle('on', x === b)); cur = -1; applyFilter(); });
  $('#splitSel').onchange = e => { splitF = e.target.value; cur = -1; applyFilter(); };
  $('#me').onclick = askName;
  $('#openList').onclick = () => ed.classList.add('list-open');
  $('#closeList').onclick = () => ed.classList.remove('list-open');
  $('#bAI').onclick = () => aiAssist().catch(e => toast(e.message, 'bad'));
  $('#moveSel').onchange = e => moveTo(e.target.value).catch(err => toast(err.message, 'bad'));
  $('#bDelImg').onclick = () => deleteImage().catch(e => toast(e.message, 'bad'));
  $$('[data-act="prev"]').forEach(b => b.onclick = () => open(cur - 1));
  $$('[data-act="next"]').forEach(b => b.onclick = () => open(cur + 1));
  $$('[data-act="done"]').forEach(b => b.onclick = () => { save(true); const n = cur + (filter === 'todo' || filter === 'auto' ? 0 : 1); afterDone(n); });
  $$('[data-act="del"]').forEach(b => b.onclick = deleteSel);

  // with a "not reviewed" filter the finished image drops out of the list,
  // so the next one slides into the same slot
  async function afterDone(n) {
    await flushSave();
    if (filter === 'todo' || filter === 'auto' || filter === 'flag') {
      const doneKey = keyOf(vlist[cur]);
      vlist = vlist.filter(it => keyOf(it) !== doneKey);
      cur = -1;
      renderList();
      if (vlist.length) open(Math.min(n, vlist.length - 1));
      else { toast('ตรวจครบทุกภาพในตัวกรองนี้แล้ว 🎉', 'good'); applyFilter(); }
      $('#progress').textContent = `ตรวจแล้ว ${items.filter(x => x.done).length}/${items.length} · เหลือ ${vlist.length}`;
    } else open(n);
  }

  const onKey = e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || document.querySelector('.modal-bg')) return;
    if (e.key >= '0' && e.key <= '9' && +e.key < CLS.length) { pickClass(+e.key); e.preventDefault(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0) { deleteSel(); e.preventDefault(); }
    else if (e.key === 'z' && (e.ctrlKey || e.metaKey)) { doUndo(); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { open(cur + 1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { open(cur - 1); e.preventDefault(); }
    else if (e.key === 'Enter') { $('[data-act="done"]').click(); e.preventDefault(); }
    else if (e.key === 'Escape') { sel = -1; ed.classList.remove('list-open'); draw(); }
  };
  window.addEventListener('keydown', onKey);
  const onUnload = e => { if (pending) { flushSave(); e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', onUnload);

  // the same one-click steps as the bar above: AI boxes every photo / tick everything
  async function drawActs() {
    let P;
    try { P = await api(`/api/datasets/${encodeURIComponent(ds)}/steps`); } catch (e) { return; }
    const acts = ['photos', 'review'].map(k => P.steps.find(x => x.key === k)).filter(x => x?.action);
    const bar = setActions(acts.map(x => `<button class="btn sm ${x.key === 'photos' ? 'pri' : ''}" data-step="${x.key}">${icon(x.key === 'photos' ? 'wand' : 'check')}<span class="lbl-t">${esc(x.action.label)}</span></button>`).join(''));
    bar.querySelectorAll('[data-step]').forEach(b => b.onclick = async () => {
      flushSave();
      b.disabled = true;
      if (!await doStep(ds, acts.find(x => x.key === b.dataset.step).action)) b.disabled = false;
    });
  }
  const offDs = on('ds-changed', async name => {
    if (name !== ds) return;
    flushSave();
    const k = vlist[cur] ? keyOf(vlist[cur]) : undefined;
    await loadList(k);
    drawActs();
  });
  // the dataset picker in the steps strip switches this page too
  const offPick = on('ds', async name => {
    if (!name || name === ds || !S.datasets.includes(name)) return;
    await flushSave();
    askedCls = false; ds = name; cur = -1;
    $('#dsSel').value = name;
    await loadList();
    drawActs();
  });
  drawActs();
  showName();
  if (params.open) { filter = 'all'; $$('#fChips .chip').forEach(x => x.classList.toggle('on', x.dataset.f === 'all')); }
  await loadList(params.open);

  return () => {
    flushSave(); ro.disconnect(); offCam(); offDs(); offPick();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('beforeunload', onUnload);
    document.removeEventListener('visibilitychange', onHide);
  };
}
