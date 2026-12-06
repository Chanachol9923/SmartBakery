// Datasets: health overview, upload (with the model pre-drawing boxes), moving
// reviewed photos out of the inbox into train/val/test, and a shooting guide.
import { $, $$, api, S, esc, icon, fmt, toast, modal, confirmBox, shrink, PAL, sleep, emit, on } from '../core.js';
import { barChart, hbars } from '../charts.js';
import { classEditor, openClassEditor, cleanRows } from '../classes.js';
import { doStep } from '../prep.js';

// Explorer opens on the host's screen, so only offer it when browsing on the host.
const LOCAL = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
const SPLIT_TH = { train: 'train', val: 'val', test: 'test', inbox: 'inbox (รอตรวจ)' };

export default async function data(view, params, { setTitle, setActions }) {
  setTitle('ชุดข้อมูล', 'ทำตามแถบขั้นตอนทีละขั้น: เพิ่มรูป → AI ตีกล่อง → ตรวจ → แบ่งชุด → เทรน');
  let ds = params.ds || localStorage.getItem('studio-ds') || S.datasets[0];
  if (!S.datasets.includes(ds)) await S.load();      // created since the app loaded?
  if (!S.datasets.includes(ds)) ds = S.datasets[0];
  let D = null;            // current dataset detail
  const stops = [];
  let alive = true;

  setActions(`<button class="btn sm" id="bNew">${icon('plus')}<span class="lbl-t">สร้างชุดข้อมูลใหม่</span></button>`);
  $('#bNew').onclick = createDialog;

  async function load() {
    if (!ds) {                       // nothing yet: one button to start
      view.innerHTML = `<div class="empty" style="margin-top:40px"><div class="ic">${icon('db')}</div><b>ยังไม่มีชุดข้อมูล</b>
        <span>สร้างชุดใหม่ แล้วเลือกโฟลเดอร์รูปหรือถ่ายรูปขนมของร้าน</span>
        <button class="btn pri" id="bNew0">${icon('plus')} สร้างชุดข้อมูลใหม่</button></div>`;
      $('#bNew0').onclick = createDialog;
      emit('prep-refresh');
      return;
    }
    D = await api('/api/datasets/' + ds);
    localStorage.setItem('studio-ds', ds);
    emit('ds', ds);
    render();
    if (D.importing?.running) pollImport();
  }

  function render() {
    stops.splice(0).forEach(f => f());
    view.innerHTML = `
      <div class="dsbar">
        <span class="path" title="${esc(D.path)}">${icon('folder')} ${esc(D.path)}</span>
        ${LOCAL ? `<button class="btn sm ghost" id="bReveal">${icon('folder')}<span class="lbl-t">เปิดโฟลเดอร์</span></button>
          ${D.locked ? '' : `<button class="btn sm ghost danger" id="bDel" title="ย้ายชุดนี้ไปถังขยะ">${icon('trash')}<span class="lbl-t">ลบชุดนี้</span></button>`}` : ''}
      </div>
      <div id="impBox"></div>
      <div id="fixBox"></div>
      <div id="tabBody"></div>`;
    if (LOCAL) $('#bReveal').onclick = async () => {
      try {
        await api(`/api/datasets/${ds}/reveal`, { json: { split: '' } });
        toast('เปิดโฟลเดอร์แล้ว', 'good');
      } catch (e) { toast(e.message, 'bad'); }
    };
    $('#bDel')?.addEventListener('click', deleteDialog);
    drawImport();
    drawFixes();
    page($('#tabBody'));
  }

  /* ------------------------------------------------------------ the page */
  // Only what is needed: add photos, finish the new ones, see which bread needs more.
  function page(el) {
    const sp = D.splits;
    const warns = D.checks.filter(c => c.level !== 'ok');
    el.innerHTML = `
      ${D.editable_note ? `<div class="note info" style="margin-bottom:14px">${icon('info')}<span><b>${esc(ds)}</b> เป็นชุดหลักที่ทีมตรวจแล้ว ถ้าจะทดลองเพิ่มรูป แนะนำ <a href="#" id="lnkCopy">คัดลอกเป็นชุดใหม่</a></span></div>` : ''}
      <div class="grid g-side">
        <div class="stack" style="gap:16px">
          <div class="card"><div class="card-h"><h3>${icon('upload')} เพิ่มรูป</h3></div>
            <div class="card-b stack" style="gap:10px">
              <div class="addbar">
                ${LOCAL ? `<button class="btn pri" id="bImpDir">${icon('folder')} เลือกโฟลเดอร์</button>` : ''}
                <button class="btn ${LOCAL ? '' : 'pri'}" id="bPick">${icon('image')} เลือกรูป</button>
                ${matchMedia('(pointer: coarse)').matches ? `<button class="btn" id="bCam">${icon('camera')} ถ่ายรูป</button>` : ''}
              </div>
              <div class="xs muted">หรือลากรูปมาวางตรงไหนของหน้านี้ก็ได้ · ${D.assist_model ? 'AI จะตีกล่องให้ทันที' : 'ยังไม่มีโมเดลที่รู้จักขนมชุดนี้ ต้องตีกล่องเองรอบแรก'}</div>
              <input type="file" id="fIn" accept="image/*" multiple hidden>
              <input type="file" id="fCam" accept="image/*" capture="environment" hidden>
              <div class="hidden" id="qCard"><div class="row between small"><b>กำลังอัปโหลด</b><span class="muted tnum" id="qInfo"></span></div>
                <div class="prog" id="qProg" style="margin-top:6px"><i style="width:0"></i></div>
                <div id="q" style="margin-top:8px;max-height:220px;overflow:auto"></div></div>
            </div></div>
          <div class="card"><div class="card-h"><h3>ขนม ${D.classes.length} ชนิด</h3><span class="sub">กล่องใน train · val · test</span><span class="grow"></span>
              <button class="btn sm ghost" id="bCls">${icon('list')} แก้รายการ</button></div>
            <div class="card-b">${D.classes.length ? hbars(D.classes.map((c, i) => ({
              label: c.label, value: D.per_class[i],
              text: `${sp.train.per_class[i]} · ${sp.val.per_class[i]} · ${sp.test.per_class[i]}`,
              color: sp.train.per_class[i] < 30 ? 'var(--warn)' : undefined,
            }))) : '<div class="small muted">ยังไม่มีขนม กด "แก้รายการ" เพื่อเพิ่ม</div>'}
              <div class="xs muted" style="margin-top:8px">สีเหลือง = train น้อยกว่า 30 กล่อง ควรถ่ายเพิ่ม · <a href="#" id="lnkGuide">ถ่ายยังไงให้โมเดลแม่น</a></div></div></div>
        </div>
        <div class="stack" style="gap:16px">
          <div class="card"><div class="card-h"><h3>${icon('folder')} รูปใหม่ (inbox)</h3></div>
            <div class="card-b stack" id="inbox"></div></div>
          ${warns.length ? `<div class="card"><div class="card-h"><h3>${icon('alert')} ควรแก้ก่อนเทรน</h3></div>
            <div class="card-b"><div class="checks">${warns.map(c => `<div class="check"><span class="st ${c.level}">${icon('alert')}</span><div><b>${esc(c.title)}</b><p>${esc(c.detail)}</p></div></div>`).join('')}</div></div></div>` : ''}
        </div>
      </div>`;
    $('#lnkCopy')?.addEventListener('click', e => { e.preventDefault(); createDialog(ds); });
    $('#bCls').onclick = classesDialog;
    $('#bImpDir')?.addEventListener('click', importIntoDialog);
    $('#bPick').onclick = () => $('#fIn').click();
    $('#bCam')?.addEventListener('click', () => $('#fCam').click());
    $('#fIn').onchange = e => { go([...e.target.files]); e.target.value = ''; };
    $('#fCam').onchange = e => { go([...e.target.files]); e.target.value = ''; };
    $('#lnkGuide').onclick = e => {
      e.preventDefault();
      const m = modal({ title: 'ถ่ายรูปยังไงให้โมเดลแม่น', wide: true, body: '<div id="gBody"></div>', actions: [{ label: 'ปิด', cls: 'pri' }] });
      guide(m.body.querySelector('#gBody'));
    };
    inboxCard();
  }

  // drop photos anywhere on the page
  let dragN = 0;
  const isFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  const onDragEnter = e => { if (isFiles(e)) { dragN++; document.body.classList.add('dropping'); } };
  const onDragLeave = e => { if (isFiles(e) && --dragN <= 0) { dragN = 0; document.body.classList.remove('dropping'); } };
  const onDragOver = e => { if (isFiles(e)) e.preventDefault(); };
  const onDrop = e => {
    if (!isFiles(e)) return;
    e.preventDefault(); dragN = 0; document.body.classList.remove('dropping');
    if (!document.querySelector('.modal-bg')) go([...e.dataTransfer.files]);
  };
  document.addEventListener('dragenter', onDragEnter);
  document.addEventListener('dragleave', onDragLeave);
  document.addEventListener('dragover', onDragOver);
  document.addEventListener('drop', onDrop);
  const offDrop = () => {
    document.removeEventListener('dragenter', onDragEnter); document.removeEventListener('dragleave', onDragLeave);
    document.removeEventListener('dragover', onDragOver); document.removeEventListener('drop', onDrop);
    document.body.classList.remove('dropping');
  };

  // What to do with the new photos, in order, each with the button that does it.
  async function inboxCard() {
    const el = $('#inbox');
    if (!el) return;
    const al = D.autolabel;
    const unlab = D.items.filter(it => !it.labelled).length;
    let P = null;
    try { P = await api(`/api/datasets/${ds}/steps`); } catch (e) { /* keep the counts */ }
    if (!$('#inbox')) return;
    const st = k => P?.steps.find(x => x.key === k);
    const btn = (k, ic, cls = 'pri') => st(k)?.action ? `<button class="btn ${cls} block" data-act="${k}">${icon(ic)} ${esc(st(k).action.label)}</button>` : '';
    el.innerHTML = `<div class="row" style="gap:18px">
        <div><div class="xs muted">รอแบ่งชุด</div><b style="font-size:24px" class="tnum">${D.inbox}</b></div>
        <div><div class="xs muted">ยังไม่มีกล่อง</div><b style="font-size:24px" class="tnum">${unlab}</b></div>
        <div><div class="xs muted">ตรวจแล้ว</div><b style="font-size:24px" class="tnum">${D.inbox_done}</b></div></div>
      ${al && al.running ? `<div><div class="small t2">AI กำลังตีกล่อง ${al.done}/${al.total}</div><div class="prog" style="margin-top:6px"><i style="width:${100 * al.done / Math.max(1, al.total)}%"></i></div></div>` : ''}
      ${!D.inbox && !unlab ? '<div class="small muted">ไม่มีรูปค้าง รูปใหม่จะมารอที่นี่ก่อนแบ่งเข้าชุด</div>' : `
      <ol class="nextsteps">
        <li class="${unlab ? 'now' : 'ok'}"><div><b>ตีกล่อง</b> <span class="small muted">${unlab ? `เหลือ ${unlab} รูป` : 'ครบแล้ว'}</span></div>
          ${al && al.running ? '' : btn('photos', 'wand') || (unlab && !D.assist_model ? '<div class="xs muted">ยังไม่มีโมเดลที่รู้จักขนมชุดนี้ ตีกล่องเองก่อน ~20 รูปต่อชนิด แล้วเทรนรอบแรก</div>' : '')}</li>
        <li class="${!unlab && D.inbox > D.inbox_done ? 'now' : D.inbox && D.inbox === D.inbox_done ? 'ok' : ''}"><div><b>ตรวจกล่อง</b> <span class="small muted">ตรวจแล้ว ${D.inbox_done}/${D.inbox}</span></div>
          <a class="btn block" href="#/label?ds=${encodeURIComponent(ds)}&f=todo">${icon('box')} เปิดตรวจทีละรูป</a>${btn('review', 'check', '')}</li>
        <li class="${D.inbox_done && !unlab && D.inbox_done === D.inbox ? 'now' : ''}"><div><b>แบ่งชุด</b> <span class="small muted">ย้ายรูปที่ตรวจแล้วเข้า train / val / test</span></div>
          ${btn('split', 'move')}<button class="btn sm ghost block" id="bDist" ${D.inbox_done ? '' : 'disabled'}>เลือกสัดส่วนหรือชุดเอง…</button></li>
      </ol>`}`;
    $('#bDist')?.addEventListener('click', distributeDialog);
    el.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      const k = b.dataset.act;
      if (await doStep(ds, st(k).action)) { if (k === 'photos') pollAuto(); }
      else b.disabled = false;
    });
  }

  async function pollAuto() {
    while (alive) {
      D = await api('/api/datasets/' + ds);
      if (!D.autolabel?.running) break;
      const bar = $('#inbox .prog i');
      if (bar) bar.style.width = (100 * D.autolabel.done / Math.max(1, D.autolabel.total)) + '%';
      else await inboxCard();
      await sleep(900);
    }
    await inboxCard();
    emit('prep-refresh');
  }

  async function go(files) {
    files = files.filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|heic|webp)$/i.test(f.name));
    if (!files.length) return;
    $('#qCard').classList.remove('hidden');
    const q = $('#q');
    q.innerHTML = files.map((f, i) => `<div class="upl" id="u${i}"><img alt=""><span class="small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(f.name)}</span><span class="badge">รอ</span></div>`).join('');
    let done = 0, dup = 0, bad = 0;
    const upd = () => {
      $('#qInfo').textContent = `${done}/${files.length}` + (dup ? ` · ซ้ำ ${dup}` : '') + (bad ? ` · พลาด ${bad}` : '');
      $('#qProg i').style.width = (100 * done / files.length) + '%';
    };
    let next = 0;
    async function worker() {
      while (next < files.length && alive) {
        const i = next++, f = files[i], row = $('#u' + i);
        try {
          const blob = await shrink(f, 1600, 0.92);
          row.querySelector('img').src = URL.createObjectURL(blob);
          row.querySelector('.badge').textContent = 'กำลังส่ง';
          const r = await api(`/api/datasets/${ds}/upload?filename=${encodeURIComponent(f.name)}`, { body: blob });
          row.querySelector('.badge').outerHTML = r.dup ? '<span class="badge warn">ซ้ำ ข้าม</span>' : '<span class="badge good">เข้า inbox</span>';
          if (r.dup) dup++;
        } catch (e) {
          bad++;
          row.querySelector('.badge').outerHTML = `<span class="badge bad" title="${esc(e.message)}">พลาด</span>`;
        }
        done++; upd();
      }
    }
    upd();
    await Promise.all([worker(), worker()]);
    toast(`อัปโหลด ${done - dup - bad} รูป${dup ? ` (ซ้ำ ${dup})` : ''}`, bad ? 'bad' : 'good');
    setTimeout(() => $('#qCard')?.classList.add('hidden'), 2500);
    emit('prep-refresh');
    if (D.assist_model && done - dup - bad > 0) {
      await api(`/api/datasets/${ds}/autolabel`, { json: {} });
      await pollAuto();
      toast('AI ตีกล่องเสร็จแล้ว ไปตรวจได้เลย', 'good');
    } else {
      D = await api('/api/datasets/' + ds);
      inboxCard();
    }
  }

  function distributeDialog() {
    const n = D.inbox_done;
    let r = [...S.settings.split_ratio];
    // a dataset with nothing trained on yet should be split, not dumped into test
    const fresh = !D.splits.train.images;
    const PRE = [[80, 10, 10], [70, 20, 10], [70, 15, 15], [90, 10, 0]];
    const opt = (k, t, d, on) => `<label class="card pad dmopt" style="cursor:pointer;padding:12px 14px">
      <span class="row" style="gap:12px"><input type="radio" name="dm" value="${k}" ${on ? 'checked' : ''}><span><b>${t}</b><br><span class="small muted">${d}</span></span></span>
      ${k === 'ratio' ? `<div class="ratio" id="rBox">
        <div class="ratio-in">${['train', 'val', 'test'].map((s, i) => `<label class="rf"><span>${s}</span><input class="input" type="number" min="0" max="100" step="5" data-r="${i}" value="${r[i]}"><span class="pct">%</span></label>`).join('')}</div>
        <div class="ratio-bar" id="rBar"></div>
        <div class="row wrap" style="gap:6px;margin-top:8px">${PRE.map(p => `<button type="button" class="chip" data-pre="${p.join(',')}">${p.join('/')}</button>`).join('')}
          <label class="row small t2" style="gap:6px;margin-left:auto"><input type="checkbox" id="rKeep"> จำเป็นค่าเริ่มต้น</label></div>
        <div class="xs muted" id="rNote" style="margin-top:6px"></div>
      </div>` : ''}</label>`;
    const m = modal({
      title: 'จัดรูปจาก inbox เข้าชุด',
      body: `<p class="small t2" style="margin-top:0">ย้าย ${n} ภาพที่ตรวจแล้วออกจาก inbox ภาพที่ยังไม่ตรวจจะอยู่ที่เดิม</p>
        <div class="stack" style="gap:8px">
          ${opt('ratio', 'สุ่มแบ่งตามสัดส่วน', 'รูปที่มาจากภาพถ่ายเดียวกัน (augment) จะอยู่ชุดเดียวกันเสมอ', fresh)}
          ${opt('test', 'test ทั้งหมด', 'แนะนำถ้าเป็นขนมชุดใหม่ที่ไม่เคยถ่าย — ใช้วัดผลจริงที่ไม่โกง', !fresh)}
          ${opt('train', 'train ทั้งหมด', 'เพิ่มข้อมูลให้โมเดลเรียน', false)}
          ${opt('val', 'val ทั้งหมด', 'ใช้เลือก epoch ที่ดีที่สุดตอนเทรน', false)}
        </div>`,
      actions: [{ label: 'ยกเลิก', cls: 'ghost' }, {
        label: 'ย้าย', cls: 'pri', onClick: async body => {
          const mode = body.querySelector('input[name=dm]:checked').value;
          const payload = { mode };
          if (mode === 'ratio') {
            if (r[0] + r[1] + r[2] !== 100) { toast('สัดส่วนต้องรวมกันได้ 100%', 'bad'); return false; }
            Object.assign(payload, { ratio: r, remember: body.querySelector('#rKeep').checked });
          }
          const res = await api(`/api/datasets/${ds}/distribute`, { json: payload });
          toast('ย้ายแล้ว: ' + Object.entries(res.moved).map(([k, v]) => `${k} ${v}`).join(', '), 'good');
          if (payload.remember) await S.load();
          await load();
          emit('prep-refresh');
        },
      }],
    });
    const b = m.body;
    const ins = [...b.querySelectorAll('[data-r]')];
    const paint = () => {
      const sum = r[0] + r[1] + r[2];
      const cols = ['var(--accent)', '#2a78d6', '#1baf7a'];
      b.querySelector('#rBar').innerHTML = r.map((v, i) => v ? `<i style="flex:${v};background:${cols[i]}" title="${['train', 'val', 'test'][i]} ${v}%">${v >= 8 ? ['train', 'val', 'test'][i] + ' ~' + Math.round(n * v / 100) : ''}</i>` : '').join('');
      const note = sum !== 100 ? `<span style="color:var(--bad)">รวมได้ ${sum}% — ต้องเป็น 100%</span>`
        : r[1] && n * r[1] / 100 < 30 ? `val ได้แค่ ~${Math.round(n * r[1] / 100)} ภาพ ผลจะแกว่ง ลองเพิ่ม val`
        : !r[2] ? 'ไม่มี test — ตัวเลขที่ได้จะวัดบน val ที่ใช้เลือก epoch (สูงกว่าจริงนิดหน่อย)'
        : `train ~${Math.round(n * r[0] / 100)} · val ~${Math.round(n * r[1] / 100)} · test ~${Math.round(n * r[2] / 100)} ภาพ (ประมาณ เพราะแบ่งทีละกลุ่มภาพถ่าย)`;
      b.querySelector('#rNote').innerHTML = note;
      ins.forEach((inp, i) => { if (document.activeElement !== inp) inp.value = r[i]; });
    };
    // editing val or test gives/takes from train, so the total stays 100
    ins.forEach((inp, i) => inp.oninput = () => {
      const v = Math.max(0, Math.min(100, Math.round(+inp.value || 0)));
      r[i] = v;
      if (i > 0) r[0] = Math.max(0, 100 - r[1] - r[2]);
      paint();
    });
    b.querySelectorAll('[data-pre]').forEach(c => c.onclick = e => { e.preventDefault(); r = c.dataset.pre.split(',').map(Number); b.querySelector('input[value=ratio]').checked = true; paint(); });
    b.querySelector('#rBox').addEventListener('focusin', () => { b.querySelector('input[value=ratio]').checked = true; });
    paint();
  }

  /* ------------------------------------------------------------ guide */
  function guide(el) {
    const sp = D.splits;
    const target = 50;
    el.innerHTML = `
        <div class="stack" style="gap:16px">
          <div class="card"><div class="card-h"><h3>ถ่ายแบบนี้ ✓</h3></div><div class="card-b"><div class="dodont">
            ${tip('do', 'ถ่ายตรงจากด้านบน', 'กล้องขนานกับถาด ระยะเดียวกับตอนใช้งานจริงที่เคาน์เตอร์', art('top'))}
            ${tip('do', 'หลายชิ้นในถาดเดียว', 'ผสมหลายชนิด 3–8 ชิ้น ให้ตรงกับลูกค้าจริง', art('many'))}
            ${tip('do', 'ขนมติดกัน / ซ้อนกัน', 'เคสที่โมเดลพลาดบ่อยที่สุด ต้องมีในข้อมูล', art('touch'))}
            ${tip('do', 'หลายแสง หลายพื้นหลัง', 'ไฟร้าน แสงธรรมชาติ ถาดหลายสี กระดาษรองต่างแบบ', art('light'))}
            ${tip('do', 'ภาพที่ไม่มีขนม', 'ถาดเปล่า ถุง กระดาษ มือ — ตรวจแล้วไม่ต้องตีกล่อง ช่วยลดการนับเกิน', art('empty'))}
            ${tip('do', 'ขนมคนละชิ้น', 'ซื้อหลายรอบ แต่ละชิ้นหน้าตาไม่เหมือนกันเป๊ะ', art('many'))}
          </div></div></div>
          <div class="card"><div class="card-h"><h3>อย่าทำแบบนี้ ✗</h3></div><div class="card-b"><div class="dodont">
            ${tip('dont', 'ถ่ายเอียงมาก / ไกลเกิน', 'ขนมเล็กในภาพ รายละเอียดหาย', art('far'))}
            ${tip('dont', 'ขนมโดนตัดขอบ', 'ถ้าจำเป็นให้ตีกล่องเฉพาะส่วนที่เห็น', art('cut'))}
            ${tip('dont', 'ภาพเบลอ / ย้อนแสง', 'ถ่ายใหม่ดีกว่า label ผิด', art('blur'))}
            ${tip('dont', 'ชิ้นเดิมทั้งใน train และ test', 'ทำให้ผลสูงเกินจริง (data leakage)', art('leak'))}
          </div></div></div>
          <div class="card"><div class="card-h"><h3>ต้องมีอีกเท่าไร</h3><span class="sub">เป้าหมาย ${target} กล่องต่อสินค้าใน train</span></div><div class="card-b">
            ${hbars(D.classes.map((c, i) => ({ label: c.label, value: Math.min(target, sp.train.per_class[i]),
              text: sp.train.per_class[i] >= target ? 'ครบ ✓' : `${sp.train.per_class[i]} / ${target} (ขาด ${target - sp.train.per_class[i]})`,
              color: sp.train.per_class[i] >= target ? 'var(--good)' : undefined })), target)}
          </div></div>
        </div>
`;
  }

  function tip(kind, h, p, a) {
    return `<div class="tipcard ${kind}">${a}<div class="h">${icon(kind === 'do' ? 'check' : 'x')}${h}</div><p>${p}</p></div>`;
  }

  // tiny illustrations of a tray seen from above
  function art(k) {
    const bun = (x, y, rx, ry, c, op = 1) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}" opacity="${op}"/>`;
    const tray = '<rect x="40" y="12" width="140" height="86" rx="8" fill="#e9dcc6" stroke="#cdbb9c"/>';
    const body = {
      top: tray + bun(85, 55, 26, 18, '#c98a4b') + bun(140, 55, 22, 22, '#8c5a3c'),
      many: tray + bun(70, 38, 16, 12, '#c98a4b') + bun(110, 34, 14, 14, '#8c5a3c') + bun(150, 40, 16, 12, '#e0b062') +
        bun(80, 72, 18, 13, '#b06cf0', .7) + bun(125, 74, 16, 12, '#d4a373') + bun(160, 76, 12, 10, '#7a4a2a'),
      touch: tray + bun(95, 55, 26, 20, '#c98a4b') + bun(128, 55, 26, 20, '#d4a373') + bun(110, 48, 22, 16, '#e0b062', .85),
      light: '<rect x="40" y="12" width="70" height="86" rx="8" fill="#f3e7d3"/><rect x="110" y="12" width="70" height="86" rx="8" fill="#7d6a55"/>' +
        bun(80, 55, 22, 16, '#c98a4b') + bun(145, 55, 22, 16, '#e0b062'),
      empty: tray + '<path d="M80 40h60v30H80z" fill="#fff" opacity=".7"/><path d="M150 30l15 40" stroke="#bbb" stroke-width="5" stroke-linecap="round"/>',
      far: '<rect x="80" y="40" width="60" height="36" rx="4" fill="#e9dcc6" stroke="#cdbb9c" transform="skewX(-20)"/>' + bun(100, 58, 8, 6, '#c98a4b') + bun(118, 58, 7, 6, '#8c5a3c'),
      cut: tray + bun(45, 55, 26, 20, '#c98a4b') + bun(130, 55, 22, 18, '#8c5a3c'),
      blur: '<defs><filter id="bl"><feGaussianBlur stdDeviation="4"/></filter></defs><g filter="url(#bl)">' + tray + bun(95, 55, 24, 18, '#c98a4b') + bun(140, 55, 20, 18, '#8c5a3c') + '</g>',
      leak: '<rect x="22" y="22" width="80" height="66" rx="8" fill="#e9dcc6"/><rect x="118" y="22" width="80" height="66" rx="8" fill="#e9dcc6"/>' +
        bun(62, 55, 22, 16, '#c98a4b') + bun(158, 55, 22, 16, '#c98a4b') + '<text x="62" y="102" font-size="10" text-anchor="middle" fill="#888">train</text><text x="158" y="102" font-size="10" text-anchor="middle" fill="#888">test</text>',
    }[k];
    return `<svg class="art" viewBox="0 0 220 110" aria-hidden="true">${body}</svg>`;
  }

  /* ------------------------------------------------------------ import progress */
  function drawImport() {
    const box = $('#impBox');
    const j = D?.importing;
    if (!box) return;
    if (!j) { box.innerHTML = ''; return; }
    const pct = 100 * j.done / Math.max(1, j.total);
    box.innerHTML = `<div class="card pad" style="margin-bottom:14px;padding:12px 16px">
      <div class="row between" style="gap:10px"><b>${icon('folder')} ${j.kind === 'adopt' ? (j.running ? 'กำลังย้ายไฟล์เข้า inbox' : j.error ? 'ย้ายไฟล์ไม่สำเร็จ' : 'ย้ายไฟล์เสร็จแล้ว') : j.running ? 'กำลังนำเข้าจากโฟลเดอร์' : j.error ? 'นำเข้าไม่สำเร็จ' : 'นำเข้าเสร็จแล้ว'}</b>
        <span class="small muted tnum">${j.done}/${j.total} รูป</span></div>
      <div class="xs muted" style="margin:2px 0 8px;word-break:break-all">${esc(j.src)}</div>
      <div class="prog"><i style="width:${pct}%"></i></div>
      <div class="small t2" style="margin-top:6px">มี label ${j.labelled}${j.matched ? ` · ใส่ label ให้รูปที่อัปโหลดไว้แล้ว ${j.matched}` : ''}${j.dup ? ` · ซ้ำ ข้าม ${j.dup}` : ''}${j.skipped ? ` · ข้าม ${j.skipped} (อ่านไม่ได้/คลาสเกินรายการ)` : ''}${j.error ? ` · <span style="color:var(--bad)">${esc(j.error)}</span>` : ''}</div></div>`;
  }

  let importPolling = false;
  async function pollImport() {
    if (importPolling) return;
    importPolling = true;
    try {
      while (alive) {
        await sleep(900);
        if (!alive) break;
        const d = await api('/api/datasets/' + ds);
        D = d;
        if (!d.importing?.running) { render(); emit('prep-refresh'); toast('นำเข้าเสร็จแล้ว', 'good'); break; }
        drawImport();
      }
    } finally { importPolling = false; }
  }

  function classesDialog() { return openClassEditor(ds, { onSaved: load }); }

  // Delete = move the folder to _trash/datasets/, typed name to confirm.
  function deleteDialog() {
    const name = ds, n = D.images + D.inbox;
    const m = modal({
      title: 'ลบชุดข้อมูล ' + name,
      body: `<div class="stack" style="gap:10px">
        <p class="t2" style="margin:0">ย้ายทั้งโฟลเดอร์ (รูป ${fmt.n0(n)} ภาพ, label และสถานะการตรวจ) ไปไว้ที่ <code>_trash/datasets/</code> ของโปรเจกต์ — ยังกู้คืนได้โดยย้ายโฟลเดอร์กลับ</p>
        <div class="xs muted" style="word-break:break-all">${esc(D.path)}</div>
        <p class="small t2" style="margin:0">โมเดลที่เทรนจากชุดนี้ไม่ถูกลบ ยังใช้ขายต่อได้</p>
        <div class="field"><label for="delName">พิมพ์ <b>${esc(name)}</b> เพื่อยืนยัน</label><input class="input" id="delName" autocomplete="off"></div>
      </div>`,
      actions: [{ label: 'ยกเลิก', cls: 'ghost' }, {
        label: icon('trash') + ' ลบชุดนี้', cls: 'danger', onClick: async body => {
          if (body.querySelector('#delName').value.trim() !== name) { toast('พิมพ์ชื่อชุดให้ตรงก่อน', 'bad'); return false; }
          try { await api(`/api/datasets/${encodeURIComponent(name)}/delete`, { json: {} }); }
          catch (e) { toast(e.message, 'bad'); return false; }
          toast(`ย้าย ${name} ไปถังขยะแล้ว`, 'good');
          await S.load();
          ds = S.datasets[0];
          if (ds) localStorage.setItem('studio-ds', ds); else localStorage.removeItem('studio-ds');
          emit('ds', ds);
          await load();
        },
      }],
    });
    const inp = m.body.querySelector('#delName'), ok = m.el.querySelector('.modal-f .danger');
    if (ok) { ok.disabled = true; inp.oninput = () => { ok.disabled = inp.value.trim() !== name; }; }
    inp.focus();
  }

  /* ------------------------------------------------------------ things to fix first */
  // Problems that block training, each with the one button that fixes it.
  function drawFixes() {
    const box = $('#fixBox');
    if (!box || D.importing?.running) { if (box) box.innerHTML = ''; return; }
    const out = [];
    const L = D.loose;
    if (L) out.push(`<div class="fix bad">${icon('folder')}<div><b>มีไฟล์วางไว้ตรง images/ และ labels/ (${fmt.n0(L.images)} รูป · label ${fmt.n0(L.labelled)})</b>
      <p>ระบบใช้เฉพาะรูปในโฟลเดอร์ย่อย train / val / test / inbox — กดเพื่อย้ายเข้า inbox พร้อม label${L.inbox_match ? ` · ${fmt.n0(L.inbox_match)} รูปเคยอัปโหลดเข้า inbox แบบไม่มี label แล้ว จะเอา label ไปใส่ให้รูปนั้นแทนการเพิ่มซ้ำ` : ''}${L.orphan_labels ? ` · label ไม่มีรูป ${L.orphan_labels} ไฟล์ → _trash` : ''} · ไฟล์ที่ถูกแทนไปอยู่ใน _trash ไม่ได้ลบ</p></div>
      <button class="btn pri sm" id="fxAdopt">${icon('move')} จัดการไฟล์</button></div>`);
    const maxc = Math.max(D.max_cls, L ? L.max_cls : -1);
    if (maxc >= D.classes.length || D.placeholder.length) out.push(`<div class="fix warn">${icon('list')}<div><b>${maxc >= D.classes.length ? `label ใช้รหัสถึง ${maxc} แต่ตั้งชนิดขนมไว้ ${D.classes.length} ชนิด` : `ยังไม่ได้ตั้งชื่อขนม ${D.placeholder.length} ชนิด`}</b>
      <p>ตั้งชื่อให้ครบก่อนตีกล่อง/เทรน — ในหน้าตั้งชื่อมีรูปตัวอย่างของแต่ละรหัสให้ดูว่าเป็นขนมอะไร</p></div>
      <button class="btn pri sm" id="fxCls">${icon('list')} ตั้งชนิดขนม</button></div>`);
    const du = D.dups;
    if (du && du.groups && du.images >= du.groups * 1.5 && du.images > 300) out.push(`<div class="fix info">${icon('layers')}<div><b>${fmt.n0(du.images)} รูปมาจากภาพถ่ายจริงแค่ ${fmt.n0(du.groups)} ภาพ (augment ซ้ำ ~${(du.images / du.groups).toFixed(1)} เท่า)</b>
      <p>ตอนเทรนระบบ augment ให้เองทุก epoch อยู่แล้ว รูปซ้ำทำให้เทรนช้าลงหลายเท่าแต่ได้ผลเพิ่มน้อย · การแบ่ง train/val/test จะเก็บรูปจากภาพเดียวกันไว้ชุดเดียวกันเสมอ (ไม่รั่ว)</p></div>
      <div class="row" style="gap:6px"><select class="input" id="fxKeep" style="width:auto;height:32px">${[1, 2, 3].filter(k => k < du.max_per_group).map(k => `<option value="${k}">เก็บภาพละ ${k} รูป (~${fmt.n0(Math.min(du.images, du.groups * k))})</option>`).join('')}</select>
      <button class="btn sm" id="fxTrim">${icon('trash')} ตัดรูปซ้ำ</button></div></div>`);
    box.innerHTML = out.length ? `<div class="fixes">${out.join('')}</div>` : '';
    $('#fxAdopt')?.addEventListener('click', async () => {
      await api(`/api/datasets/${ds}/adopt`, { json: {} });
      D = await api('/api/datasets/' + ds);
      box.innerHTML = '';
      drawImport(); pollImport();
    });
    $('#fxCls')?.addEventListener('click', classesDialog);
    $('#fxTrim')?.addEventListener('click', async () => {
      const k = +$('#fxKeep').value;
      if (!await confirmBox('ตัดรูปซ้ำ', `เก็บไว้ภาพถ่ายละ ${k} รูป (เลือกรูปที่ตรวจแล้วก่อน) จาก ${fmt.n0(du.images)} จะเหลือประมาณ <b>${fmt.n0(Math.min(du.images, du.groups * k))}</b> รูป<br>รูปที่ตัดย้ายไป <code>_trash/trim_…</code> ไม่ได้ลบถาวร`, 'ตัด')) return;
      const r = await api(`/api/datasets/${ds}/trim`, { json: { keep: k } });
      toast(`ย้ายออก ${fmt.n0(r.removed)} รูปไป _trash`, 'good');
      await load();
      emit('prep-refresh');
    });
  }

  /* ------------------------------------------------------------ folders */
  async function pickDir(btn) {
    const old = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `${icon('folder')} รอเลือกในหน้าต่างของเครื่อง…`;
    try { return (await api('/api/pickdir', { json: {} })).path; }
    finally { btn.disabled = false; btn.innerHTML = old; }
  }

  function folderSummary(f) {
    const sp = Object.entries(f.splits).map(([k, v]) => `${k} ${v}`).join(' · ');
    return `<div class="note ${f.images ? 'info' : 'warn'}" style="margin:0">${icon(f.images ? 'image' : 'alert')}<span>
      ${f.images ? `พบ <b>${f.images}</b> รูป (${sp})${f.labelled ? ` · มีไฟล์ label <b>${f.labelled}</b> รูป` : ' · ยังไม่มี label → เข้า inbox รอตีกล่อง'}
      ${f.names.length ? `<br>พบรายชื่อสินค้า ${f.names.length} ชนิดในโฟลเดอร์ — ใส่ให้ด้านล่างแล้ว` : ''}` : 'ไม่พบรูปในโฟลเดอร์นี้ (jpg, png, bmp, webp)'}</span></div>`;
  }

  async function importIntoDialog() {
    const m = modal({
      title: 'นำเข้ารูปจากโฟลเดอร์เข้า ' + ds,
      body: `<div class="stack">
        <div class="field"><label for="iPath">โฟลเดอร์</label>
          <div class="row" style="gap:8px"><input class="input" id="iPath" placeholder="เช่น D:\\photos\\bakery_day3"><button type="button" class="btn" id="iPick">${icon('folder')} เลือก…</button></div></div>
        <div id="iInfo"></div>
        <div class="small muted">รูปที่ไม่มี label เข้า inbox · ถ้าเป็นชุด YOLO (images/train …) จะเข้า split ตามเดิมและนับว่าตรวจแล้ว · รูปซ้ำจะถูกข้าม · ไฟล์ต้นฉบับไม่ถูกแก้</div></div>`,
      actions: [{ label: 'ยกเลิก', cls: 'ghost' }, {
        label: 'นำเข้า', cls: 'pri', onClick: async body => {
          const path = body.querySelector('#iPath').value.trim();
          if (!path) { toast('เลือกโฟลเดอร์ก่อน', 'bad'); return false; }
          await api(`/api/datasets/${ds}/import`, { json: { path } });
          D = await api('/api/datasets/' + ds);
          drawImport(); pollImport();
        },
      }],
    });
    const b = m.body, inp = b.querySelector('#iPath');
    const inspect = async () => {
      if (!inp.value.trim()) return;
      try {
        const f = await api('/api/inspectdir', { json: { path: inp.value } });
        let warn = '';
        if (f.labelled && f.max_cls >= D.classes.length)
          warn = `<div class="note warn" style="margin-top:8px">${icon('alert')}<span>label ในโฟลเดอร์ใช้รหัสถึง ${f.max_cls} แต่ชุดนี้มีสินค้า ${D.classes.length} ชนิด กล่องที่เกินจะถูกข้าม</span></div>`;
        b.querySelector('#iInfo').innerHTML = folderSummary(f) + warn;
      } catch (e) { b.querySelector('#iInfo').innerHTML = `<div class="note warn" style="margin:0">${icon('alert')}<span>${esc(e.message)}</span></div>`; }
    };
    inp.onchange = inspect;
    b.querySelector('#iPick').onclick = async e => { const p = await pickDir(e.currentTarget); if (p) { inp.value = p; inspect(); } };
  }

  /* ------------------------------------------------------------ create */
  function createDialog(copyFrom) {
    let mode = typeof copyFrom === 'string' ? 'copy' : 'blank';
    let folder = null;
    const rows = [];
    const suggestion = 'dataset_v' + (S.datasets.length + 2);
    const wrap = document.createElement('div');
    wrap.className = 'stack';
    wrap.innerHTML = `
      <div class="field"><label for="nName">ชื่อชุดข้อมูล</label><input class="input" id="nName" value="${suggestion}" autocomplete="off">
        <span class="hint">a-z, 0-9, _ - · จะสร้างที่ datasets/&lt;ชื่อ&gt;/</span></div>
      <div class="field"><span class="lbl">เริ่มจาก</span>
        <div class="seg" id="nMode">
          <button type="button" data-m="blank">${icon('plus')} ชุดว่าง</button>
          <button type="button" data-m="copy">${icon('copy')} คัดลอกชุดเดิม</button>
          ${LOCAL ? `<button type="button" data-m="folder">${icon('folder')} นำเข้าจากโฟลเดอร์</button>` : ''}
        </div></div>
      <div id="nSrc"></div>
      <div class="field"><span class="lbl">สินค้าในชุดนี้ <span class="muted" style="font-weight:400" id="nCount"></span></span>
        <span class="hint" id="nClsHint">ใส่ชื่อขนมของร้านคุณ กด Enter เพื่อเพิ่มบรรทัดถัดไป · รหัสภาษาอังกฤษเว้นว่างได้ จะสร้างให้</span>
        <div id="nCls"></div></div>`;
    let ed;
    const setRows = list => { rows.splice(0, rows.length, ...list.map(c => ({ name: c.name, label: c.label }))); ed.redraw(); count(); };
    const drawSrc = async () => {
      wrap.querySelectorAll('#nMode button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
      const src = wrap.querySelector('#nSrc');
      if (mode === 'blank') {
        src.innerHTML = '';
      } else if (mode === 'copy') {
        const from = typeof copyFrom === 'string' ? copyFrom : ds;
        src.innerHTML = `<div class="field"><label for="nFrom">คัดลอกจาก</label><select class="input" id="nFrom">${S.datasets.map(n => `<option ${n === from ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
          <span class="hint">คัดลอกรูปและ label ทั้งหมด (ชุดเดิมไม่ถูกแก้) ใช้รายการสินค้าเดียวกัน แล้วเพิ่มรูปต่อได้ — ใช้เทียบว่าข้อมูลที่เพิ่มช่วยแค่ไหน</span></div>`;
        const sel = src.querySelector('#nFrom');
        const fill = async () => setRows((await api(`/api/datasets/${sel.value}/classes`)).classes);
        sel.onchange = fill;
        await fill();
      } else {
        src.innerHTML = `<div class="field"><label for="nPath">โฟลเดอร์รูป หรือชุดข้อมูล YOLO</label>
          <div class="row" style="gap:8px"><input class="input" id="nPath" placeholder="เช่น D:\\photos\\my_bakery" value="${esc(folder?.path || '')}"><button type="button" class="btn" id="nPick">${icon('folder')} เลือกโฟลเดอร์…</button></div>
          <span class="hint">รองรับรูปล้วน (รวมโฟลเดอร์ย่อย) หรือโฟลเดอร์ที่มี images/ + labels/ + data.yaml (เช่น export จาก Roboflow) ไฟล์ต้นฉบับไม่ถูกแก้</span></div>
          <div id="nInfo">${folder ? folderSummary(folder) : ''}</div>`;
        const inp = src.querySelector('#nPath');
        const inspect = async () => {
          if (!inp.value.trim()) return;
          try {
            folder = await api('/api/inspectdir', { json: { path: inp.value } });
            src.querySelector('#nInfo').innerHTML = folderSummary(folder);
            if (folder.names.length) setRows(folder.names.map((n, i) => ({ name: n, label: folder.labels[i] })));
            const nm = wrap.querySelector('#nName');
            if (nm.value === suggestion) {
              const base = folder.path.split(/[\\/]/).filter(Boolean).pop().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
              if (base && !S.datasets.includes(base)) nm.value = base;
            }
          } catch (e) { folder = null; src.querySelector('#nInfo').innerHTML = `<div class="note warn" style="margin:0">${icon('alert')}<span>${esc(e.message)}</span></div>`; }
        };
        inp.onchange = inspect;
        src.querySelector('#nPick').onclick = async e => { const p = await pickDir(e.currentTarget); if (p) { inp.value = p; inspect(); } };
      }
    };
    ed = classEditor(wrap.querySelector('#nCls'), rows);
    const count = () => { wrap.querySelector('#nCount').textContent = `· ${rows.filter(r => r.label.trim() || r.name.trim()).length} ชนิด`; };
    wrap.addEventListener('input', count);
    wrap.addEventListener('click', () => setTimeout(count));
    wrap.querySelectorAll('#nMode button').forEach(b => b.onclick = () => { mode = b.dataset.m; drawSrc(); });
    modal({
      title: 'สร้างชุดข้อมูลใหม่', wide: true, body: wrap, sticky: true,
      actions: [{ label: 'ยกเลิก', cls: 'ghost' }, {
        label: 'สร้าง', cls: 'pri', onClick: async body => {
          const name = body.querySelector('#nName').value.trim();
          const classes = cleanRows(rows);
          if (!classes.length) { toast('ใส่สินค้าอย่างน้อย 1 ชนิด', 'bad'); return false; }
          const payload = { name, classes };
          if (mode === 'copy') payload.copy_from = body.querySelector('#nFrom').value;
          if (mode === 'folder') {
            const path = body.querySelector('#nPath').value.trim();
            if (!path) { toast('เลือกโฟลเดอร์ก่อน', 'bad'); return false; }
            if (folder?.labelled && folder.max_cls >= classes.length &&
                !await confirmBox('จำนวนสินค้าไม่ตรงกับ label', `label ในโฟลเดอร์ใช้รหัสถึง ${folder.max_cls} แต่ใส่สินค้าไว้ ${classes.length} ชนิด กล่องที่เกินจะถูกข้าม ทำต่อไหม?`)) return false;
            payload.import_from = path;
          }
          const r = await api('/api/datasets', { json: payload });
          await S.load();
          ds = r.name;
          toast('สร้าง ' + r.name + ' แล้ว' + (mode === 'folder' ? ' กำลังนำเข้ารูป…' : ''), 'good');
          await load();
        },
      }],
    });
    drawSrc();
    count();
  }

  const offDs = on('ds-changed', name => { if (alive && name === ds) load(); });
  const offPick = on('ds', name => { if (alive && name && name !== ds && S.datasets.includes(name)) { ds = name; load(); } });
  await load();
  if (D.autolabel?.running) pollAuto();
  return () => { alive = false; offDs(); offPick(); offDrop(); stops.forEach(f => f()); };
}
