// One model, everything we kept about it: how it was trained (settings,
// data snapshot, machine), the training curves, and every evaluation with its
// confusion matrix, per-class table, PR / F1-confidence curves and the
// Ultralytics plot images (handy for a report).
import { $, $$, api, S, esc, icon, fmt, toast, modal } from '../core.js';
import { lineChart, groupedBars, SERIES } from '../charts.js';
import { confusion, perClassTable, topConfusions, bestConf } from '../evalviz.js';
import { camButton, camView, cam, onCam } from '../cam.js';

const KEY = [['map', 'mAP50-95'], ['map50', 'mAP50'], ['precision', 'Precision'], ['recall', 'Recall'], ['f1', 'F1'], ['tray_acc', 'นับถูกทั้งถาด']];

export default async function model(view, params, { setTitle, setActions }) {
  const name = params.name;
  let M, evKey = params.ev || '', norm = true, alive = true;
  const stops = [];
  if (!name) { location.hash = '#/compare'; return; }

  async function load() {
    const [m, d] = await Promise.all([api('/api/models/' + encodeURIComponent(name)), api('/api/datasets').catch(() => ({ datasets: [] }))]);
    M = m;
    M.splits = d.datasets.find(x => x.name === M.dataset)?.yaml_splits?.filter(s => s !== 'train') || [];
    if (!M.evals.some(k => k.dataset + '/' + k.split === evKey)) {
      // default: test of its own dataset, then val, then anything fresh
      const own = M.evals.filter(e => e.dataset === M.dataset && !e.stale);
      const pick = own.find(e => e.split === 'test') || own[0] || M.evals.find(e => !e.stale) || M.evals[0];
      evKey = pick ? pick.dataset + '/' + pick.split : '';
    }
    render();
  }

  const short = n => n.replace(/\.pt$/, '');
  const cur = () => M.evals.find(e => e.dataset + '/' + e.split === evKey);

  function render() {
    stops.splice(0).forEach(f => f());
    setTitle(short(name), `${M.base || '?'} → ${M.dataset || '?'} · ${M.created}`);
    setActions(`${M.active ? '<span class="badge good">กำลังใช้งาน</span>' : `<button class="btn sm pri" id="bUse">${icon('check')}<span class="lbl-t">ใช้งานโมเดลนี้</span></button>`}
      <a class="btn sm" href="#/compare?sel=${encodeURIComponent(name)}">${icon('compare')}<span class="lbl-t">เทียบ</span></a>
      <a class="btn sm" href="/api/models/${encodeURIComponent(name)}/download" download>${icon('download')}<span class="lbl-t">.pt</span></a>`);
    $('#bUse')?.addEventListener('click', async () => {
      await api('/api/settings', { json: { active_model: name } });
      await S.load(); toast('ใช้งาน ' + short(name), 'good'); load();
    });
    const e = cur();
    view.innerHTML = `
      <div class="row wrap" style="gap:8px;margin-bottom:12px"><a class="btn sm ghost" href="#/compare">${icon('arrowL')} โมเดลทั้งหมด</a>
        <span class="grow"></span>${evalPicker()}</div>
      <div id="evJobs"></div>
      ${e ? kpis(e) : noEval()}
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><div class="card-h"><h3>${icon('cpu')} การเทรน</h3>${M.epochs_done ? `<span class="sub">best epoch ${M.best_epoch}/${M.epochs_done}</span>` : ''}</div><div class="card-b">${trainInfo()}</div></div>
        <div class="card"><div class="card-h"><h3>${icon('db')} ข้อมูลที่ใช้เทรน</h3><span class="sub">${M.meta?.snapshot ? 'บันทึกไว้ตอนเทรน' : ''}</span></div><div class="card-b">${dataInfo()}</div></div>
      </div>
      ${M.curve?.epoch?.length ? `<div class="mhead" style="margin-top:22px"><h2>ระหว่างเทรน</h2><span class="small muted">ค่าบน val ทุก epoch · เส้นประ = epoch ที่ดีที่สุด (ที่บันทึกเป็นโมเดลนี้)</span></div>
      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>ความแม่นยำ</h3></div><div class="card-b"><div id="cMet"></div></div></div>
        <div class="card"><div class="card-h"><h3>Box loss</h3><span class="sub">ตำแหน่งกรอบ</span></div><div class="card-b"><div id="cBox"></div></div></div>
        <div class="card"><div class="card-h"><h3>Class loss</h3><span class="sub">ทายชนิด</span></div><div class="card-b"><div id="cCls"></div></div></div>
        <div class="card"><div class="card-h"><h3>DFL loss · Learning rate</h3></div><div class="card-b"><div id="cDfl"></div><div id="cLr" style="margin-top:10px"></div></div></div>
      </div>
      <div id="overfit"></div>` : ''}
      ${e ? evalSection(e) : ''}
      ${e ? camSection(e) : ''}
      ${gallery()}`;
    wire();
    charts();
    if (e) fillCam(e);
  }

  function evalPicker() {
    if (!M.evals.length) return '';
    const missing = M.splits.filter(s => !M.evals.some(e => e.dataset === M.dataset && e.split === s));
    return `<span class="small t2">ผลประเมินบน</span><div class="seg" id="evSeg">${M.evals.map(k => {
      const kk = k.dataset + '/' + k.split;
      return `<button data-ev="${esc(kk)}" class="${kk === evKey ? 'on' : ''}" title="${k.stale ? 'โมเดลถูกแก้หลังประเมิน' : esc(k.created)}">${esc(k.dataset === M.dataset ? k.split : kk)}${k.stale ? ' ⚠' : ''}</button>`;
    }).join('')}</div>${missing.map(s => `<button class="btn sm" data-runev="${esc(M.dataset)}/${s}">${icon('plus')} ประเมินบน ${s}</button>`).join('')}`;
  }

  function noEval() {
    const sp = M.splits;
    return `<div class="card pad"><div class="empty"><div class="ic">${icon('target')}</div><b>ยังไม่ได้ประเมินโมเดลนี้</b>
      <span>ประเมินเพื่อดู confusion matrix, precision/recall รายสินค้า และกราฟ PR</span>
      <div class="row" style="gap:8px;margin-top:10px">${M.dataset ? sp.map(s => `<button class="btn pri sm" data-runev="${esc(M.dataset)}/${s}">${icon('play')} ประเมินบน ${esc(s)}</button>`).join('') : ''}</div></div></div>`;
  }

  function kpis(e) {
    const bc = bestConf(e);
    const val = e.split === 'val';
    return `${e.stale ? `<div class="note warn" style="margin-bottom:12px">${icon('alert')}<span>ไฟล์โมเดลเปลี่ยนหลังประเมินครั้งนี้ — ตัวเลขอาจไม่ตรง <button class="btn sm" data-runev="${esc(e.dataset)}/${esc(e.split)}">ประเมินใหม่</button></span></div>` : ''}
      ${val && M.evals.every(x => x.split !== 'test') ? `<div class="note info" style="margin-bottom:12px">${icon('info')}<span>นี่คือผลบน <b>val</b> ซึ่งใช้เลือก epoch ระหว่างเทรน ตัวเลขจึงดีกว่าความจริงเล็กน้อย ถ้าชุดข้อมูลมี test ให้ประเมินบน test ด้วย</span></div>` : ''}
      <div class="grid g3 kpis6">${KEY.map(([k, t]) => `<div class="card kpi"><span class="k">${t}</span><span class="v">${k === 'tray_acc' ? fmt.pct(e[k]) : (e[k] ?? 0).toFixed(3)}</span>
        <span class="d">${k === 'tray_acc' ? `${e.tray_ok}/${e.images} ถาด` : k === 'map' ? `mAP75 ${e.map75 != null ? e.map75.toFixed(3) : '–'}` : k === 'precision' ? `เกิน ${e.extra} กล่อง` : k === 'recall' ? `ขาด ${e.missed} กล่อง` : k === 'f1' && bc ? `สูงสุด ${bc.f1.toFixed(3)} ที่ conf ${bc.conf.toFixed(2)}` : `${e.images} ภาพ · ${e.boxes} กล่อง`}</span></div>`).join('')}</div>
      <div class="xs muted" style="margin-top:6px">${esc(e.dataset)}/${esc(e.split)} · conf ${e.conf} · iou ${e.iou} · ${e.imgsz}px · ${e.ms ?? '–'} ms/ภาพ${e.mean_iou ? ` · IoU เฉลี่ยของกล่องที่ถูก ${e.mean_iou.toFixed(3)}` : ''} · ประเมินเมื่อ ${esc(e.created)}</div>`;
  }

  const kv = rows => `<table class="tbl kv"><tbody>${rows.filter(r => r[1] != null && r[1] !== '').map(([k, v]) => `<tr><td class="t2 small">${k}</td><td>${v}</td></tr>`).join('')}</tbody></table>`;

  function trainInfo() {
    const c = M.config || {}, a = M.args || {}, env = M.meta?.env || {};
    const aug = c.aug ? Object.entries(c.aug).map(([k, v]) => `${k}=${v}`).join(' · ') : '';
    return kv([
      ['โมเดลตั้งต้น', esc(M.base || a.model || '?') + (c.pretrained === false ? ' <span class="badge">เริ่มจากศูนย์</span>' : '')],
      ['Epoch', M.epochs_done ? `${M.epochs_done} จาก ${M.epochs_set || a.epochs} · ดีสุดที่ ${M.best_epoch}${M.epochs_done < M.epochs_set ? ' <span class="badge">หยุดก่อน (patience)</span>' : ''}` : null],
      ['Patience', M.patience || null],
      ['ขนาดภาพ · batch', `${M.imgsz}px · ${esc(String(M.batch ?? a.batch ?? '?'))}`],
      ['Optimizer · lr0', `${esc(a.optimizer || c.optimizer || 'auto')} · ${esc(a.lr0 || c.lr0 || '')}`],
      ['Augment', esc(c.aug_preset || '') + (aug ? `<div class="xs muted">${esc(aug)}</div>` : '')],
      ['Freeze', c.freeze || null],
      ['เวลาเทรน', M.train_seconds ? fmt.dur(M.train_seconds) : null],
      ['พารามิเตอร์', M.meta?.params ? (M.meta.params / 1e6).toFixed(2) + ' ล้าน' : null],
      ['ไฟล์', `${M.mb} MB · ${M.classes?.length || '?'} คลาส`],
      ['เครื่อง', env.gpu || env.device ? esc((env.gpu || env.device) + (env.torch ? ` · torch ${env.torch}` : '') + (env.ultralytics ? ` · ultralytics ${env.ultralytics}` : '')) : null],
      ['Run', M.run ? `<code>runs/${esc(M.run)}</code>` : null],
    ]) + `<label class="field" style="margin-top:10px"><span class="small t2">บันทึก (เช่น เปลี่ยนอะไรจากรอบก่อน)</span>
      <textarea class="input" id="note" rows="2" placeholder="เช่น เพิ่มรูปครัวซองต์ 40 รูป, ลอง imgsz 800">${esc(M.note || '')}</textarea></label>`;
  }

  function dataInfo() {
    const snap = M.meta?.snapshot, cls = M.meta?.classes || (M.classes || []).map(n => ({ name: n }));
    if (!snap) return `<p class="small t2" style="margin-top:0">โมเดลนี้เทรนก่อนที่ studio จะบันทึกข้อมูลชุดฝึกไว้ — จำนวนด้านล่างคือของชุดข้อมูล <b>${esc(M.dataset || '?')}</b> ณ ตอนนี้ ไม่ใช่ตอนเทรน</p>
      <div class="xs muted">คลาส: ${(M.classes || []).map(n => esc(S.label(n))).join(', ')}</div>`;
    const sp = ['train', 'val', 'test'].filter(s => snap[s]);
    return `<div class="row wrap small" style="gap:14px;margin-bottom:8px">${sp.map(s => `<span><b class="tnum">${snap[s].images}</b> ภาพ ${s} <span class="muted">(${snap[s].boxes} กล่อง)</span></span>`).join('')}</div>
      <div class="tbl-wrap" style="max-height:300px;overflow:auto"><table class="tbl"><thead><tr><th>สินค้า</th>${sp.map(s => `<th class="r">${s}</th>`).join('')}</tr></thead><tbody>
      ${cls.map((c, i) => `<tr><td class="small">${i} · ${esc(c.label || S.label(c.name))}</td>${sp.map(s => { const v = snap[s].per_class?.[i] ?? 0; return `<td class="r ${s === 'train' && v < 20 ? 'warn' : ''}">${v}</td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div><div class="xs muted" style="margin-top:6px">จำนวนกล่องต่อสินค้า · สีส้ม = train น้อยกว่า 20 กล่อง</div>`;
  }

  function evalSection(e) {
    if (!e.confusion) return `<div class="note info" style="margin-top:16px">${icon('info')}<span>ผลประเมินนี้ทำด้วย studio รุ่นเก่า จึงยังไม่มี confusion matrix และกราฟ PR — <button class="btn sm pri" data-runev="${esc(e.dataset)}/${esc(e.split)}">${icon('play')} ประเมินใหม่</button></span></div>
      <div class="card" style="margin-top:12px"><div class="card-h"><h3>แยกตามสินค้า</h3></div><div class="card-b">${perClassTable(e)}</div></div>`;
    const top = topConfusions(e.confusion, e.names);
    return `<div class="mhead" style="margin-top:22px"><h2>ผลประเมิน · ${esc(e.dataset)}/${esc(e.split)}</h2>
        ${e.images > e.tray_ok ? `<button class="btn sm" id="bWrong">${icon('eye')} ดูถาดที่นับผิด (${e.images - e.tray_ok})</button>` : ''}</div>
      <div class="grid g-cm">
        <div class="card"><div class="card-h"><h3>Confusion matrix</h3>
          <div class="seg sm" id="cmMode"><button data-n="1" class="${norm ? 'on' : ''}">สัดส่วน</button><button data-n="0" class="${norm ? '' : 'on'}">จำนวน</button></div></div>
          <div class="card-b"><div id="cm"></div>
          <div class="small t2" style="margin-top:8px">${top.length ? 'สับสนบ่อยสุด: ' + top.map(t => `<b>${esc(t.from)}</b> → ${esc(t.to)} <span class="muted">×${t.v}</span>`).join(' · ') : `${icon('check')} ไม่มีกล่องที่ทายผิดเลยที่ conf ${e.conf}`}</div>
          <div class="xs muted" style="margin-top:4px">แถว = ของจริง · คอลัมน์ = โมเดลทาย · BG = พื้นหลัง (คอลัมน์ BG = มองไม่เห็น, แถว BG = ทายเกิน) · ชี้ที่ช่องเพื่อดูรายละเอียด</div></div></div>
        <div class="stack" style="gap:16px">
          <div class="card"><div class="card-h"><h3>Precision–Recall</h3><span class="sub">ยิ่งโค้งชิดมุมขวาบนยิ่งดี</span></div><div class="card-b"><div id="cPR"></div></div></div>
          <div class="card"><div class="card-h"><h3>F1 ตามค่า conf</h3><span class="sub">ใช้เลือก conf ในหน้าตั้งค่า</span></div><div class="card-b"><div id="cF1"></div></div></div>
        </div>
      </div>
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>แยกตามสินค้า</h3></div><div class="card-b" style="padding-top:4px">${perClassTable(e)}</div></div>
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>ความมั่นใจของกล่องที่ทาย</h3><span class="sub">ถ้ากล่องผิดกองอยู่ conf ต่ำ การขยับ conf ขึ้นจะช่วย</span></div><div class="card-b"><div id="cHist"></div></div></div>`;
  }

  // ---- Grad-CAM on real photos of the evaluated split: wrong trays first
  const camPicks = {}, preds = new Map();
  function camSection(e) {
    return `<div class="mhead"><h2>Grad-CAM</h2><span class="small muted">โมเดลมองตรงไหนตอนตัดสินใจ · แดง = มีผลมาก · แตะกรอบเพื่อดูทีละชิ้น</span>
        <span class="row" style="gap:8px;margin-left:auto">${camButton()}<button class="btn sm" id="camMore">${icon('shuffle')} สุ่มภาพใหม่</button></span></div>
      ${cam.on ? '' : `<div class="note info" style="margin-bottom:10px">${icon('info')}<span>กดปุ่ม <b>Grad-CAM</b> เพื่อระบายสีจุดที่โมเดลใช้ตัดสินใจ — ใช้เช็กว่าโมเดลดูที่ตัวขนมจริง ไม่ใช่ดูถาด/พื้นหลัง</span></div>`}
      <div class="cmp-grid" id="camGrid"><div class="skel" style="height:260px"></div></div>`;
  }
  async function fillCam(e) {
    const el = $('#camGrid');
    if (!el) return;
    const k = e.dataset + '/' + e.split;
    if (!camPicks[k]) {
      try {
        const [full, d] = await Promise.all([api(`/api/eval/${encodeURIComponent(name)}/${e.dataset}/${e.split}`), api('/api/datasets/' + e.dataset)]);
        const wrong = (full.wrong || []).slice(0, 3);
        const rest = d.items.filter(x => x.split === e.split && !wrong.some(w => w.name === x.name)).sort(() => Math.random() - .5).slice(0, 6 - wrong.length);
        camPicks[k] = [...wrong.map(w => ({ name: w.name, wrong: w })), ...rest.map(x => ({ name: x.name }))];
      } catch (err) { el.innerHTML = `<div class="empty small">${esc(err.message)}</div>`; return; }
    }
    if (!$('#camGrid')) return;
    const fmtc = o => Object.entries(o).map(([c, v]) => `${esc(S.label(c))} ×${v}`).join(', ') || 'ไม่มี';
    el.innerHTML = camPicks[k].map((p, i) => `<div class="card"><div class="card-b" style="padding:10px"><div data-camv="${i}"></div>
      <div class="xs" style="margin-top:6px">${p.wrong ? `<span class="badge bad">นับผิด</span> จริง: ${fmtc(p.wrong.true)} · <span style="color:var(--bad)">ทาย: ${fmtc(p.wrong.pred)}</span>` : `<span class="muted">${esc(p.name)}</span>`}</div></div></div>`).join('');
    camPicks[k].forEach(async (p, i) => {
      const pk = [k, p.name].join('|');
      if (!preds.has(pk)) preds.set(pk, api(`/api/predict?model=${encodeURIComponent(name)}&ds=${e.dataset}&split=${e.split}&name=${encodeURIComponent(p.name)}`, { method: 'POST' }));
      try {
        const r = await preds.get(pk);
        const holder = el.querySelector(`[data-camv="${i}"]`);
        if (holder) stops.push(camView(holder, { url: `/img/${e.dataset}/${e.split}/${p.name}`, src: { model: name, ds: e.dataset, split: e.split, name: p.name }, boxes: r.boxes, names: r.names, maxH: 300 }).stop);
      } catch (err) { preds.delete(pk); }
    });
    $('#camMore').onclick = () => { delete camPicks[k]; fillCam(e); };
  }
  const offCamNote = onCam(() => { const n = $('#camGrid')?.previousElementSibling; if (n?.classList.contains('note') && cam.on) n.remove(); });

  function gallery() {
    const e = cur();
    const ev = (e?.plots || []).map(f => ({ src: `/evalimg/${encodeURIComponent(short(name) + '__' + e.dataset + '__' + e.split)}/${f}`, f, g: `ประเมิน ${e.split}` }));
    const rn = (M.files || []).map(f => ({ src: `/runimg/${encodeURIComponent(M.run)}/${f}`, f, g: 'ตอนเทรน' }));
    const all = [...ev, ...rn];
    if (!all.length) return '';
    const nice = f => f.replace(/\.(png|jpg)$/, '').replace('confusion_matrix_normalized', 'confusion matrix (normalized)').replace('confusion_matrix', 'confusion matrix')
      .replace(/^Box/, '').replace('_curve', ' curve').replace('results', 'กราฟรวม').replace('labels', 'การกระจาย label').replace(/_/g, ' ');
    return `<div class="mhead" style="margin-top:22px"><h2>ภาพจาก Ultralytics</h2><span class="small muted">กดเพื่อขยาย · คลิกขวาบันทึกไปใส่รายงานได้</span></div>
      <div class="plot-grid">${all.map((x, i) => `<button class="plot" data-pi="${i}"><img loading="lazy" src="${x.src}" alt=""><span><b>${esc(nice(x.f))}</b><small>${esc(x.g)}</small></span></button>`).join('')}</div>`;
  }

  function wire() {
    $$('#evSeg [data-ev]').forEach(b => b.onclick = () => { evKey = b.dataset.ev; render(); });
    $$('#cmMode [data-n]').forEach(b => b.onclick = () => { norm = b.dataset.n === '1'; render(); });
    $$('[data-runev]').forEach(b => b.onclick = () => runEval(...b.dataset.runev.split('/')));
    $('#bWrong')?.addEventListener('click', showWrong);
    const note = $('#note');
    if (note) note.onchange = async () => { await api(`/api/models/${encodeURIComponent(name)}/note`, { json: { note: note.value } }); M.note = note.value; toast('บันทึกแล้ว', 'good', 1200); };
    const e = cur();
    const ev = (e?.plots || []).map(f => `/evalimg/${encodeURIComponent(short(name) + '__' + e.dataset + '__' + e.split)}/${f}`);
    const all = [...ev, ...(M.files || []).map(f => `/runimg/${encodeURIComponent(M.run)}/${f}`)];
    $$('[data-pi]').forEach(b => b.onclick = () => modal({ title: b.querySelector('b').textContent, wide: true,
      body: `<img src="${all[+b.dataset.pi]}" style="width:100%;border-radius:10px;background:#fff"><div class="row" style="margin-top:8px"><a class="btn sm" href="${all[+b.dataset.pi]}" download>${icon('download')} บันทึกภาพ</a></div>` }));
  }

  function charts() {
    const c = M.curve;
    if (c?.epoch?.length && $('#cMet')) {
      const ep = c.epoch, band = [{ x: M.best_epoch, label: 'best' }];
      const P = k => ep.map((x, i) => [x, c[k]?.[i]]);
      const base = { height: 220, xName: 'epoch', bands: band };
      stops.push(lineChart($('#cMet'), { ...base, yMin: 0, yMax: 1, fmt: v => (+v).toFixed(3), series: [
        { name: 'mAP50-95', color: SERIES[0], pts: P('mAP50-95') }, { name: 'mAP50', color: SERIES[1], pts: P('mAP50') },
        { name: 'Precision', color: SERIES[2], pts: P('precision') }, { name: 'Recall', color: SERIES[3], pts: P('recall') }] }));
      const loss = (el, k) => stops.push(lineChart(el, { ...base, fmt: v => (+v).toFixed(3), series: [
        { name: 'train', color: SERIES[0], pts: P('train/' + k) }, { name: 'val', color: SERIES[1], pts: P('val/' + k), dash: true }] }));
      loss($('#cBox'), 'box_loss'); loss($('#cCls'), 'cls_loss'); loss($('#cDfl'), 'dfl_loss');
      if (c['lr/pg0']) stops.push(lineChart($('#cLr'), { height: 110, xName: 'epoch', fmt: v => (+v).toExponential(1), series: [{ name: 'lr', color: SERIES[2], pts: P('lr/pg0') }] }));
      // val loss climbing while train loss keeps falling = memorising the training photos
      const vl = c['val/cls_loss'] || [], n = vl.length;
      if (n > 8) {
        const minI = vl.indexOf(Math.min(...vl.filter(v => v != null)));
        if (minI < n - 5 && vl[n - 1] > vl[minI] * 1.15)
          $('#overfit').innerHTML = `<div class="note warn" style="margin-top:12px">${icon('alert')}<span>val class loss ต่ำสุดที่ epoch ${ep[minI]} แล้วสูงขึ้น ${Math.round(100 * (vl[n - 1] / vl[minI] - 1))}% ขณะที่ train loss ยังลด — เริ่ม overfit · โมเดลนี้เก็บ epoch ที่ดีที่สุดไว้แล้ว แต่ถ้าจะเทรนใหม่ลองเพิ่มรูปหรือ augment</span></div>`;
      }
    }
    const e = cur();
    if (!e?.confusion) return;
    confusion($('#cm'), e.confusion, e.names, { norm });
    const cv = e.curves || {};
    const names = Object.keys(cv.pr?.cls || {});
    const clsSeries = key => names.length <= 12 ? names.map(n => ({ name: S.label(n), ghost: true, color: 'var(--muted)', pts: cv[key].x.map((x, i) => [x, cv[key].cls[n][i]]) })) : [];
    if (cv.pr?.x) stops.push(lineChart($('#cPR'), { height: 220, yMin: 0, yMax: 1, xName: 'recall', xFmt: v => (+v).toFixed(1), fmt: v => (+v).toFixed(3),
      series: [...clsSeries('pr'), { name: `เฉลี่ยทุกสินค้า (mAP50 ${e.map50.toFixed(3)}) · เส้นจาง = รายสินค้า`, color: SERIES[0], pts: cv.pr.x.map((x, i) => [x, cv.pr.mean[i]]) }] }));
    const bc = bestConf(e);
    if (cv.f1?.x) stops.push(lineChart($('#cF1'), { height: 220, yMin: 0, yMax: 1, xName: 'conf', xFmt: v => (+v).toFixed(1), fmt: v => (+v).toFixed(3),
      bands: [{ x: e.conf, label: 'ตอนนี้ ' + e.conf }, ...(bc && Math.abs(bc.conf - e.conf) > .04 ? [{ x: bc.conf, label: 'ดีสุด ' + bc.conf.toFixed(2) }] : [])],
      series: [...clsSeries('f1'), { name: 'F1 เฉลี่ย (เส้นจาง = รายสินค้า)', color: SERIES[0], pts: cv.f1.x.map((x, i) => [x, cv.f1.mean[i]]) }] }));
    if (e.conf_hist) {
      const lo = Math.floor(e.conf * 20);
      const g = e.conf_hist.tp.map((_, i) => i).filter(i => i >= lo);
      stops.push(groupedBars($('#cHist'), { height: 200, fmt: v => fmt.n0(v),
        groups: g.map(i => `${(i / 20).toFixed(2)}–${((i + 1) / 20).toFixed(2)}`),
        series: [{ name: 'ทายถูก', color: SERIES[0], values: g.map(i => e.conf_hist.tp[i]) }, { name: 'ทายผิด / เกิน', color: SERIES[1], values: g.map(i => e.conf_hist.fp[i]) }] }));
    }
  }

  async function runEval(ds, split) {
    await api('/api/eval', { json: { models: [name], dataset: ds, split } });
    toast('เริ่มประเมินแล้ว', 'good');
    evKey = ds + '/' + split;
    watch();
  }

  async function watch() {
    while (alive) {
      const d = await api('/api/jobs').catch(() => ({ jobs: [] }));
      const js = d.jobs.filter(j => j.kind === 'eval' && j.config?.model === name && (j.state === 'running' || j.state === 'queued'));
      const el = $('#evJobs');
      if (!js.length) { if (el) el.innerHTML = ''; return load(); }
      if (el) el.innerHTML = `<div class="card pad stack" style="gap:8px;margin-bottom:14px">${js.map(j => `<div><div class="row small"><span class="dot ${j.state === 'running' ? 'live' : ''}"></span><span class="grow">${esc(j.title)}</span>
        <span class="muted">${j.state === 'running' ? ({ eval_val: 'คำนวณ mAP', eval_count: 'นับถาด ' + (j.status?.i || 0) + '/' + (j.status?.n || '?') }[j.status?.phase] || 'เริ่ม') : 'รอคิว'}</span></div>
        <div class="prog thin" style="margin-top:5px"><i style="width:${Math.round(100 * (j.progress || 0))}%"></i></div></div>`).join('')}</div>`;
      await new Promise(r => setTimeout(r, 1200));
    }
  }

  async function showWrong() {
    const e = cur();
    const w = await api(`/api/eval/${encodeURIComponent(name)}/${e.dataset}/${e.split}`);
    const fmtc = o => Object.entries(o).map(([k, v]) => `${esc(S.label(k))} ×${v}`).join(', ') || 'ไม่มี';
    modal({ title: 'ถาดที่นับผิด · ' + short(name), wide: true, body: `<div class="cmp-grid">${w.wrong.map(x => `
      <div class="card flat"><a href="#/label?ds=${e.dataset}&open=${e.split}/${x.name}"><img src="/thumb/${e.dataset}/${e.split}/${x.name}" style="width:100%;border-radius:12px 12px 0 0;display:block;aspect-ratio:9/12;object-fit:cover"></a>
        <div class="card-b small"><b>${esc(x.name)}</b><div class="t2">จริง: ${fmtc(x.true)}</div><div style="color:var(--bad)">ทาย: ${fmtc(x.pred)}</div></div></div>`).join('')}</div>` });
  }

  await load();
  // a training/eval job for this model may already be running
  api('/api/jobs').then(d => { if (d.jobs.some(j => j.kind === 'eval' && j.config?.model === name && (j.state === 'running' || j.state === 'queued'))) watch(); }).catch(() => {});
  return () => { alive = false; offCamNote(); stops.forEach(f => f()); };
}
