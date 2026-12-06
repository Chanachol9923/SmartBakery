// Compare: models on the same test data (detection metrics, checkout accuracy,
// speed, per-class AP, training curves), datasets side by side, and every
// selected model run on one photo.
import { $, $$, api, S, esc, icon, fmt, toast, modal, shrink, blobToDataURL, sizeCanvas, fitSize,
         drawDetections, counts, PAL, on } from '../core.js';
import { groupedBars, lineChart, SERIES } from '../charts.js';
import { confusion, topConfusions } from '../evalviz.js';
import { camButton, camView } from '../cam.js';

const METRICS = [['precision', 'Precision'], ['recall', 'Recall'], ['f1', 'F1'], ['map50', 'mAP50'], ['map', 'mAP50-95'], ['tray_acc', 'นับถูกทั้งถาด']];

export default async function compare(view, params, { setTitle, setActions }) {
  setTitle('โมเดล', 'วัดทุกโมเดลบนข้อมูลชุดเดียวกัน เทียบชุดข้อมูล และลองภาพเดียวกัน');
  let tab = params.tab || 'models';
  let M = [], DS = [];
  let sel = params.sel ? [params.sel] : JSON.parse(localStorage.getItem('studio-cmp') || '[]');
  let evDs = localStorage.getItem('studio-cmp-ds') || S.datasets[0];
  let evSplit = localStorage.getItem('studio-cmp-split') || '';
  let dsSel = [...S.datasets];
  let sortKey = 'map', alive = true;
  const stops = [];

  async function load() {
    const [m, d] = await Promise.all([api('/api/models'), api('/api/datasets')]);
    M = m.models; DS = d.datasets;
    sel = sel.filter(n => M.some(x => x.name === n)).slice(0, 4);
    if (!sel.length) sel = M.slice(0, Math.min(2, M.length)).map(x => x.name);
    if (!S.datasets.includes(evDs)) evDs = S.datasets[0];
    const splits = DS.find(x => x.name === evDs)?.yaml_splits || ['val'];
    if (!splits.includes(evSplit)) evSplit = splits.includes('test') ? 'test' : 'val';
    render();
  }

  function render() {
    stops.splice(0).forEach(f => f());
    localStorage.setItem('studio-cmp', JSON.stringify(sel));
    view.innerHTML = `<div class="tabs">${[['models', 'โมเดล', 'cpu'], ['datasets', 'ชุดข้อมูล', 'db'], ['image', 'ลองภาพเดียวกัน', 'image']].map(([k, t, ic]) =>
      `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${icon(ic)}${t}</button>`).join('')}</div><div id="tb"></div>`;
    $$('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; render(); });
    ({ models, datasets, image })[tab]($('#tb'));
  }

  const ev = m => m.evals.find(e => e.dataset === evDs && e.split === evSplit && !e.stale);
  const color = name => SERIES[sel.indexOf(name)] || 'var(--muted)';

  /* ------------------------------------------------------------ models */
  function models(el) {
    const splits = DS.find(x => x.name === evDs)?.yaml_splits || ['val'];
    const rows = [...M].sort((a, b) => ((ev(b) || {})[sortKey] ?? -1) - ((ev(a) || {})[sortKey] ?? -1));
    const best = {};
    METRICS.concat([['ms', '']]).forEach(([k]) => {
      const vals = rows.map(m => ev(m)?.[k]).filter(v => v != null);
      if (vals.length > 1) best[k] = k === 'ms' ? Math.min(...vals) : Math.max(...vals);
    });
    const missing = sel.filter(n => !ev(M.find(m => m.name === n)));
    const leak = splits.includes('test') ? '' : `<div class="note warn" style="margin-bottom:12px">${icon('alert')}<span><b>${esc(evDs)}</b> ไม่มีชุด test — ผลบน val จะดีเกินจริงเล็กน้อย เพราะ val ถูกใช้เลือก epoch และอาจมีขนมชิ้นเดียวกับ train · เพิ่ม test ได้ที่ <a href="#/data?tab=upload">ชุดข้อมูล</a></span></div>`;
    el.innerHTML = `
      <div class="card pad row wrap" style="gap:10px;margin-bottom:14px">
        <b>วัดผลบน</b>
        <select class="input" id="evDs" style="width:auto">${S.datasets.map(n => `<option ${n === evDs ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
        <div class="seg" id="evSp">${splits.map(s => `<button data-v="${s}" class="${s === evSplit ? 'on' : ''}">${s}</button>`).join('')}</div>
        <span class="grow"></span>
        <span class="small muted">conf ${S.settings.conf} · iou ${S.settings.iou}</span>
        <button class="btn pri" id="bEval" ${missing.length ? '' : 'disabled'}>${icon('play')} ประเมิน${missing.length ? ` ${missing.length} โมเดลที่เลือก` : 'ครบแล้ว'}</button>
      </div>
      ${leak}
      <div id="evalJobs"></div>
      <div class="card"><div class="card-b tbl-wrap" style="padding:6px 8px">
        <table class="tbl"><thead><tr><th></th><th>โมเดล</th><th>เทรนด้วย</th><th class="r">epoch</th><th class="r">เวลาเทรน</th>
          ${METRICS.map(([k, t]) => `<th class="r sortable" data-sort="${k}">${t}${sortKey === k ? ' ↓' : ''}</th>`).join('')}<th class="r">ms/ภาพ</th><th></th></tr></thead>
        <tbody>${rows.map(m => {
          const e = ev(m), on = sel.includes(m.name);
          return `<tr><td><input type="checkbox" data-sel="${esc(m.name)}" ${on ? 'checked' : ''} aria-label="เลือกเทียบ" style="width:18px;height:18px;accent-color:${on ? color(m.name) : ''}"></td>
            <td style="min-width:270px"><div class="row" style="gap:6px">${on ? `<span class="serie" style="background:${color(m.name)}"></span>` : ''}<a class="mlink" href="#/model?name=${encodeURIComponent(m.name)}" title="${esc(m.name)}"><b style="word-break:break-word">${esc(m.name.replace(/(_best)?\.pt$/, ''))}</b></a>
              ${m.active ? '<span class="badge good">ใช้งาน</span>' : ''}</div>
              <div class="xs muted">${esc((m.size || '').toUpperCase())} · ${m.imgsz}px · ${m.mb} MB · ${esc(m.created)}</div></td>
            <td class="small">${esc(m.dataset || '–')}</td>
            <td class="r small">${m.best_epoch ? `${m.best_epoch}/${m.epochs_done}` : '–'}</td>
            <td class="r small">${m.train_seconds ? fmt.dur(m.train_seconds) : '–'}</td>
            ${METRICS.map(([k]) => { const v = e?.[k]; return `<td class="r ${v != null && v === best[k] ? 'best' : ''}">${v == null ? '<span class="muted">–</span>' : k === 'tray_acc' ? fmt.pct(v) : v.toFixed(3)}</td>`; }).join('')}
            <td class="r ${e?.ms != null && e.ms === best.ms ? 'best' : ''}">${e?.ms ?? '–'}</td>
            <td>${m.active ? '' : `<button class="btn sm" data-use="${esc(m.name)}">ใช้งาน</button>`}</td></tr>`;
        }).join('')}</tbody></table>
        <div class="xs muted" style="padding:8px 10px">เลือกได้สูงสุด 4 โมเดลเพื่อดูกราฟเทียบ · ตัวหนาสีเขียว = ดีที่สุดในคอลัมน์ · "–" = ยังไม่ได้ประเมินบน ${esc(evDs)}/${esc(evSplit)}</div>
      </div></div>
      <div id="sel"></div>`;

    $('#evDs').onchange = e => { evDs = e.target.value; localStorage.setItem('studio-cmp-ds', evDs); evSplit = ''; load(); };
    $$('#evSp button').forEach(b => b.onclick = () => { evSplit = b.dataset.v; localStorage.setItem('studio-cmp-split', evSplit); render(); });
    $$('[data-sort]').forEach(th => th.onclick = () => { sortKey = th.dataset.sort; render(); });
    $$('[data-sel]').forEach(c => c.onchange = () => {
      const n = c.dataset.sel;
      if (c.checked) { if (sel.length >= 4) { c.checked = false; return toast('เลือกได้สูงสุด 4 โมเดล', 'bad'); } sel.push(n); }
      else sel = sel.filter(x => x !== n);
      render();
    });
    $$('[data-use]').forEach(b => b.onclick = async () => {
      await api('/api/settings', { json: { active_model: b.dataset.use } });
      await S.load(); toast('ใช้งาน ' + b.dataset.use, 'good'); load();
    });
    $('#bEval').onclick = async () => {
      await api('/api/eval', { json: { models: missing, dataset: evDs, split: evSplit } });
      toast(`เพิ่มงานประเมิน ${missing.length} งาน`, 'good');
      watchEvals();
    };
    selected();
    watchEvals();
  }

  let watching = false;
  async function watchEvals() {
    if (watching) return;
    watching = true;
    let had = false;
    while (alive) {
      const d = await api('/api/jobs').catch(() => ({ jobs: [] }));
      const js = d.jobs.filter(j => j.kind === 'eval' && (j.state === 'running' || j.state === 'queued'));
      const el = $('#evalJobs');
      if (el) el.innerHTML = js.length ? `<div class="card pad stack" style="gap:8px;margin-bottom:14px">${js.map(j => `
        <div><div class="row small"><span class="dot ${j.state === 'running' ? 'live' : ''}"></span><span class="grow">${esc(j.title)}</span>
          <span class="muted">${j.state === 'running' ? ({ eval_val: 'คำนวณ mAP', eval_count: 'นับถาด ' + (j.status?.i || 0) + '/' + (j.status?.n || '?') }[j.status?.phase] || 'เริ่ม') : 'รอคิว'}</span></div>
          <div class="prog thin" style="margin-top:5px"><i style="width:${Math.round(100 * (j.progress || 0))}%"></i></div></div>`).join('')}</div>` : '';
      if (js.length) had = true;
      if (!js.length) { if (had) { toast('ประเมินเสร็จแล้ว', 'good'); watching = false; return load(); } break; }
      await new Promise(r => setTimeout(r, 1200));
    }
    watching = false;
  }

  async function selected() {
    const el = $('#sel');
    const S2 = sel.map(n => M.find(m => m.name === n)).filter(Boolean);
    if (!S2.length) { el.innerHTML = ''; return; }
    const withEv = S2.filter(m => ev(m));
    el.innerHTML = `
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>ตั้งค่าที่ต่างกัน</h3><span class="sub">ช่องสีส้ม = ไม่เหมือนกัน · ช่วยดูว่าผลต่างมาจากอะไร</span></div><div class="card-b tbl-wrap" id="cDiff"><div class="skel" style="height:120px"></div></div></div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><div class="card-h"><h3>ตัวชี้วัดหลัก</h3><span class="sub">${esc(evDs)} / ${esc(evSplit)}</span></div><div class="card-b"><div id="cM"></div></div></div>
        <div class="card"><div class="card-h"><h3>เส้นการเรียนรู้</h3><span class="sub">mAP50-95 บน val ระหว่างเทรน</span></div><div class="card-b"><div id="cCurve"></div></div></div>
        <div class="card"><div class="card-h"><h3>Precision–Recall</h3><span class="sub">เฉลี่ยทุกสินค้า · ${esc(evDs)}/${esc(evSplit)}</span></div><div class="card-b"><div id="cPR"></div></div></div>
        <div class="card"><div class="card-h"><h3>F1 ตามค่า conf</h3><span class="sub">เส้นประ = conf ที่ใช้อยู่</span></div><div class="card-b"><div id="cF1"></div></div></div>
        <div class="card"><div class="card-h"><h3>Val loss</h3><span class="sub">box + cls + dfl · ขึ้นกลับ = overfit</span></div><div class="card-b"><div id="cLoss"></div></div></div>
        <div class="card"><div class="card-h"><h3>Precision / Recall ที่ conf ร้าน</h3><span class="sub">เกิน vs ขาด</span></div><div class="card-b"><div id="cPRk"></div></div></div>
      </div>
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>แยกตามสินค้า</h3><span class="sub">mAP50-95 · ต่ำ = คลาสที่ควรเพิ่มข้อมูล</span></div><div class="card-b"><div id="cCls"></div></div></div>
      <div class="mhead"><h2>Confusion matrix</h2><span class="small muted">${esc(evDs)}/${esc(evSplit)} · สัดส่วนต่อแถว · ชี้เพื่อดูตัวเลข</span></div>
      <div class="cmp-grid wide" id="cCM"></div>
      <div class="cmp-grid" style="margin-top:16px" id="cards"></div>`;

    // classes of the evaluated dataset, in its own order (models of other shops have other classes)
    const clsNames = [...new Set(withEv.flatMap(m => Object.keys(ev(m).per_class || {})))];
    const order = (DS.find(d => d.name === evDs)?.classes || []).map(c => c.name);
    clsNames.sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
    const sname = m => m.name.replace('.pt', '');
    if (withEv.length) {
      stops.push(groupedBars($('#cM'), { height: 250, min: 0, max: 1, fmt: v => (+v).toFixed(2),
        groups: METRICS.map(([, t]) => t), series: withEv.map(m => ({ name: sname(m), color: color(m.name), values: METRICS.map(([k]) => ev(m)[k]) })) }));
      stops.push(groupedBars($('#cCls'), { height: 290, min: 0, max: 1, rotate: true, fmt: v => (+v).toFixed(3),
        groups: clsNames.map(n => S.label(n)),
        series: withEv.map(m => ({ name: sname(m), color: color(m.name), values: clsNames.map(n => ev(m).per_class?.[n]?.ap ?? null) })) }));
    } else {
      $('#cM').innerHTML = $('#cCls').innerHTML = `<div class="empty small">ยังไม่ได้ประเมินบน ${esc(evDs)}/${esc(evSplit)} — กด "ประเมิน" ด้านบน</div>`;
    }

    // full details (curves, confusion matrix, training config) per selected model
    const F = await Promise.all(S2.map(m => api('/api/models/' + encodeURIComponent(m.name)).catch(() => null)));
    if (!$('#cDiff')) return;
    const fev = (i) => F[i]?.evals.find(e => e.dataset === evDs && e.split === evSplit && !e.stale);

    // ---- what differs
    const val = (f, k) => {
      if (!f) return '–';
      const c = f.config || {}, a = f.args || {}, sn = f.meta?.snapshot;
      return ({
        base: f.base || a.model, dataset: f.dataset, imgsz: f.imgsz, batch: f.batch ?? a.batch,
        epochs: f.epochs_done ? `${f.best_epoch}/${f.epochs_done} (ตั้ง ${f.epochs_set})` : '–', patience: f.patience,
        optimizer: a.optimizer || c.optimizer, lr0: a.lr0 || c.lr0, aug: c.aug_preset || (c.aug ? 'custom' : a.mosaic != null ? `mosaic ${a.mosaic}` : '–'),
        pretrained: c.pretrained === false ? 'ไม่' : 'ใช่', freeze: c.freeze || a.freeze || '–',
        train_img: sn?.train ? sn.train.images : '?', val_img: sn?.val ? sn.val.images : '?',
        time: f.train_seconds ? fmt.dur(f.train_seconds) : '–', params: f.meta?.params ? (f.meta.params / 1e6).toFixed(2) + 'M' : '–',
        mb: f.mb + ' MB', note: f.note || '',
      })[k] ?? '–';
    };
    const ROWS = [['base', 'โมเดลตั้งต้น'], ['pretrained', 'pretrained'], ['dataset', 'ชุดข้อมูล'], ['train_img', 'ภาพ train (ตอนเทรน)'], ['val_img', 'ภาพ val (ตอนเทรน)'],
      ['imgsz', 'ขนาดภาพ'], ['batch', 'batch'], ['epochs', 'best / epoch'], ['patience', 'patience'], ['optimizer', 'optimizer'], ['lr0', 'lr0'],
      ['aug', 'augment'], ['freeze', 'freeze'], ['time', 'เวลาเทรน'], ['params', 'พารามิเตอร์'], ['mb', 'ขนาดไฟล์'], ['note', 'บันทึก']];
    $('#cDiff').innerHTML = `<table class="tbl diff"><thead><tr><th></th>${S2.map(m => `<th><span class="serie" style="background:${color(m.name)}"></span><a class="mlink" href="#/model?name=${encodeURIComponent(m.name)}"><b>${esc(sname(m))}</b></a></th>`).join('')}</tr></thead><tbody>
      ${ROWS.map(([k, t]) => {
        const vs = F.map(f => String(val(f, k)));
        if (k === 'note' && vs.every(v => !v)) return '';
        const differ = S2.length > 1 && new Set(vs).size > 1;
        return `<tr><td class="small t2">${t}</td>${vs.map(v => `<td class="small ${differ ? 'd' : ''}">${esc(v)}</td>`).join('')}</tr>`;
      }).join('')}</tbody></table>`;

    // ---- curves
    const line = (sel_, o) => { const n = $(sel_); if (n) stops.push(lineChart(n, { height: 230, endLabels: S2.length <= 4, ...o })); };
    const empty = (sel_, t) => { const n = $(sel_); if (n) n.innerHTML = `<div class="empty small">${t}</div>`; };
    const tr = S2.map((m, i) => F[i]?.curve?.epoch?.length && { m, c: F[i].curve }).filter(Boolean);
    if (tr.length) {
      line('#cCurve', { yMin: 0, yMax: 1, xName: 'epoch', fmt: v => (+v).toFixed(3), series: tr.map(({ m, c }) => ({ name: sname(m), color: color(m.name), pts: c.epoch.map((e, k) => [e, c['mAP50-95'][k]]) })) });
      line('#cLoss', { xName: 'epoch', fmt: v => (+v).toFixed(3), series: tr.map(({ m, c }) => ({ name: sname(m), color: color(m.name),
        pts: c.epoch.map((e, k) => [e, (c['val/box_loss']?.[k] ?? 0) + (c['val/cls_loss']?.[k] ?? 0) + (c['val/dfl_loss']?.[k] ?? 0)]) })) });
    } else { empty('#cCurve', 'ไม่พบข้อมูลการเทรน'); empty('#cLoss', 'ไม่พบข้อมูลการเทรน'); }
    const cv = S2.map((m, i) => fev(i)?.curves?.pr?.x && { m, e: fev(i) }).filter(Boolean);
    const need = `ยังไม่มีกราฟนี้ — ประเมินใหม่บน ${esc(evDs)}/${esc(evSplit)} (ผลรุ่นเก่าไม่มีเส้นโค้ง)`;
    if (cv.length) {
      line('#cPR', { yMin: 0, yMax: 1, xName: 'recall', xFmt: v => (+v).toFixed(1), fmt: v => (+v).toFixed(3), series: cv.map(({ m, e }) => ({ name: sname(m), color: color(m.name), pts: e.curves.pr.x.map((x, k) => [x, e.curves.pr.mean[k]]) })) });
      line('#cF1', { yMin: 0, yMax: 1, xName: 'conf', xFmt: v => (+v).toFixed(1), fmt: v => (+v).toFixed(3), bands: [{ x: S.settings.conf, label: 'ตอนนี้' }],
        series: cv.map(({ m, e }) => ({ name: sname(m), color: color(m.name), pts: e.curves.f1.x.map((x, k) => [x, e.curves.f1.mean[k]]) })) });
    } else { empty('#cPR', need); empty('#cF1', need); }
    if (withEv.length) stops.push(groupedBars($('#cPRk'), { height: 230, min: 0, max: 1, fmt: v => (+v).toFixed(3), groups: ['Precision', 'Recall', 'ชิ้นถูก', 'นับถูกทั้งถาด'],
      series: withEv.map(m => ({ name: sname(m), color: color(m.name), values: [ev(m).precision, ev(m).recall, ev(m).item_acc, ev(m).tray_acc] })) }));
    else empty('#cPRk', `ยังไม่ได้ประเมินบน ${esc(evDs)}/${esc(evSplit)}`);

    // ---- confusion matrices side by side
    $('#cCM').innerHTML = S2.map((m, i) => `<div class="card"><div class="card-h"><span class="serie" style="background:${color(m.name)}"></span><h3 style="word-break:break-all">${esc(sname(m))}</h3></div>
      <div class="card-b">${fev(i)?.confusion ? `<div data-cm="${i}"></div><div class="xs t2" style="margin-top:6px">${topConfusions(fev(i).confusion, fev(i).names).map(t => `${esc(t.from)} → ${esc(t.to)} ×${t.v}`).join(' · ') || 'ไม่มีกล่องที่ทายผิด'}</div>`
        : `<div class="empty small">${ev(m) ? 'ผลรุ่นเก่า — ประเมินใหม่เพื่อดู' : 'ยังไม่ได้ประเมิน'}</div>`}</div></div>`).join('');
    $$('[data-cm]').forEach(n => { const e = fev(+n.dataset.cm); confusion(n, e.confusion, e.names, { norm: true, compact: true }); });

    $('#cards').innerHTML = S2.map((m, i) => {
      const e = ev(m);
      return `<div class="card"><div class="card-h"><span class="serie" style="background:${color(m.name)}"></span><h3 style="word-break:break-all">${esc(sname(m))}</h3></div>
        <div class="card-b small stack" style="gap:8px">
          <div class="t2">${esc(m.base || '?')} → ${esc(m.dataset || '?')} · ${m.imgsz}px${m.config ? ` · aug ${esc(m.config.aug_preset || '')}` : ''}${m.patience ? ` · patience ${m.patience}` : ''}</div>
          ${e ? `<div>นับถูก ${e.tray_ok}/${e.images} ถาด · ชิ้นถูก ${e.item_ok}/${e.boxes} · นับเกิน ${e.extra} · ขาด ${e.missed}</div>
            <button class="btn sm" data-wrong="${esc(m.name)}" ${e.tray_ok === e.images ? 'disabled' : ''}>${icon('eye')} ดูถาดที่นับผิด (${e.images - e.tray_ok})</button>` : '<div class="muted">ยังไม่ได้ประเมิน</div>'}
          <a class="btn sm pri" href="#/model?name=${encodeURIComponent(m.name)}&ev=${encodeURIComponent(evDs + '/' + evSplit)}">${icon('arrowR')} ดูรายละเอียดทั้งหมด</a>
        </div></div>`;
    }).join('');
    $$('[data-wrong]').forEach(b => b.onclick = () => showWrong(b.dataset.wrong));
  }

  async function showWrong(name) {
    const e = await api(`/api/eval/${encodeURIComponent(name)}/${evDs}/${evSplit}`);
    const fmtc = o => Object.entries(o).map(([k, v]) => `${esc(S.label(k))} ×${v}`).join(', ') || 'ไม่มี';
    modal({ title: 'ถาดที่นับผิด · ' + name.replace('.pt', ''), wide: true, body: `<div class="cmp-grid">${e.wrong.map(w => `
      <div class="card flat"><a href="#/label?ds=${evDs}&open=${evSplit}/${w.name}"><img src="/thumb/${evDs}/${evSplit}/${w.name}" style="width:100%;border-radius:12px 12px 0 0;display:block;aspect-ratio:9/12;object-fit:cover"></a>
        <div class="card-b small"><b>${esc(w.name)}</b><div class="t2">จริง: ${fmtc(w.true)}</div><div style="color:var(--bad)">ทาย: ${fmtc(w.pred)}</div></div></div>`).join('')}</div>` });
  }

  /* ------------------------------------------------------------ datasets */
  function datasets(el) {
    const L = DS.filter(d => dsSel.includes(d.name));
    const row = (t, f) => `<tr><td class="small t2">${t}</td>${L.map(d => `<td class="r">${f(d)}</td>`).join('')}</tr>`;
    el.innerHTML = `
      <div class="chips" style="margin-bottom:14px">${DS.map(d => `<button class="chip ${dsSel.includes(d.name) ? 'on' : ''}" data-ds="${esc(d.name)}">${esc(d.name)}</button>`).join('')}</div>
      <div class="grid g-side">
        <div class="card"><div class="card-h"><h3>กล่องต่อสินค้า (train+val+test)</h3></div><div class="card-b"><div id="cDs"></div></div></div>
        <div class="card"><div class="card-b tbl-wrap"><table class="tbl"><thead><tr><th></th>${L.map((d, i) => `<th class="r"><span class="serie" style="background:${SERIES[i] || 'var(--muted)'}"></span>${esc(d.name)}</th>`).join('')}</tr></thead><tbody>
          ${row('ภาพ train', d => d.splits.train.images)}${row('ภาพ val', d => d.splits.val.images)}${row('ภาพ test', d => d.splits.test.images)}
          ${row('inbox (ยังไม่ใช้)', d => d.inbox)}${row('กล่องทั้งหมด', d => d.boxes)}${row('ชิ้นต่อภาพ', d => (d.boxes / Math.max(1, d.images)).toFixed(2))}
          ${row('ถาด 3 ชิ้นขึ้นไป', d => fmt.pct(d.multi / Math.max(1, d.images), 0))}${row('คลาสน้อยสุด (train)', d => Math.min(...d.splits.train.per_class))}
          ${row('ตรวจแล้ว', d => fmt.pct(d.reviewed / Math.max(1, d.images), 0))}
          ${row('ข้อควรระวัง', d => { const n = d.checks.filter(c => c.level !== 'ok').length; return n ? `<span class="badge warn">${n}</span>` : '<span class="badge good">0</span>'; })}
        </tbody></table></div></div>
      </div>
      <div class="note info" style="margin-top:14px">${icon('info')}<span>อยากรู้ว่าข้อมูลที่เพิ่มช่วยจริงไหม: เทรนโมเดลขนาดเดียวกัน ตั้งค่าเหมือนกัน บนแต่ละชุด แล้ววัดผลบน <b>test ชุดเดียวกัน</b> ในแท็บ "โมเดล"</span></div>`;
    $$('[data-ds]').forEach(c => c.onclick = () => {
      const n = c.dataset.ds;
      dsSel = dsSel.includes(n) ? dsSel.filter(x => x !== n) : [...dsSel, n].slice(-4);
      render();
    });
    const dsNames = [...new Set(L.flatMap(d => d.classes.map(c => c.name)))];
    if (L.length) stops.push(groupedBars($('#cDs'), { height: 290, rotate: true, fmt: v => fmt.n0(v),
      groups: dsNames.map(n => S.label(n)), series: L.map((d, i) => ({ name: d.name, color: SERIES[i] || 'var(--muted)',
        values: dsNames.map(n => { const k = d.classes.findIndex(c => c.name === n); return k < 0 ? null : d.per_class[k]; }) })) }));
  }

  /* ------------------------------------------------------------ same image */
  // Picture size = one zoom level z: each card is at least 300·z px wide and 360·z px tall
  // (capped by the window). Ctrl+scroll (or a trackpad pinch) changes it; the buttons are presets.
  const SIZES = { m: { t: 'กลาง', z: 1 }, l: { t: 'ใหญ่', z: 1.6 }, xl: { t: 'เต็มจอ', z: 4 } };
  const ZMIN = 0.55, ZMAX = 4;
  let zoom = 1.6, lastRun = null, runCache = {}, views = [], zSave = 0;
  try { const v = +localStorage.getItem('studio-cmp-zoom'); if (v >= ZMIN && v <= ZMAX) zoom = v; } catch (e) { /* ignore */ }
  const maxH = () => Math.max(160, Math.min(360 * zoom, innerHeight - 140));
  function applyZoom() {
    const g = $('#iRes');
    if (!g) return;
    g.style.setProperty('--cmp-min', `${Math.round(300 * zoom)}px`);
    document.querySelectorAll('[data-isz]').forEach(b => b.classList.toggle('on', Math.abs(SIZES[b.dataset.isz].z - zoom) < 0.01));
    const t = $('#iZoom'); if (t) t.textContent = Math.round(zoom * 100) + '%';
    requestAnimationFrame(() => views.forEach(v => v()));
    clearTimeout(zSave);
    zSave = setTimeout(() => { try { localStorage.setItem('studio-cmp-zoom', zoom); } catch (e) { /* ignore */ } }, 300);
  }
  const setZoom = z => { zoom = Math.min(ZMAX, Math.max(ZMIN, z)); applyZoom(); };

  function image(el) {
    const list = sel.length ? sel : M.slice(0, 3).map(m => m.name);
    // default to the data the chosen models were trained on, and to photos they never trained on
    const trainedOn = list.map(n => M.find(m => m.name === n)?.dataset).find(d => S.datasets.includes(d));
    const ds0 = trainedOn || evDs;
    el.innerHTML = `
      <div class="card pad row wrap" style="gap:10px;margin-bottom:14px">
        <b>ภาพ</b>
        <select class="input" id="iDs" style="width:auto">${S.datasets.map(n => `<option value="${esc(n)}" ${n === ds0 ? 'selected' : ''}>${esc(n)}${n === trainedOn ? ' (ใช้เทรน)' : ''}</option>`).join('')}</select>
        <button class="btn" id="iRand" title="สุ่มจากชุด test (ถ้าไม่มีใช้ val) — ภาพที่โมเดลไม่ได้ใช้เทรน">${icon('shuffle')} <span id="iRandT">สุ่มภาพ test</span></button>
        <button class="btn" id="iUp">${icon('upload')} อัปโหลดภาพ</button><input type="file" id="iFile" accept="image/*" hidden>
        ${camButton('')}
        <span class="seg" role="group" aria-label="ขนาดภาพ">${Object.entries(SIZES).map(([k, o]) => `<button type="button" data-isz="${k}">${o.t}</button>`).join('')}</span>
        <span class="small muted tnum" title="Ctrl + เลื่อนเมาส์บนภาพ เพื่อซูมเข้า/ออก"><b id="iZoom"></b> · Ctrl+เลื่อน เพื่อซูม</span>
        <span class="grow"></span><span class="small muted">โมเดล: ${list.map(n => `<span class="serie" style="background:${color(n)}"></span>${esc(n.replace('.pt', ''))}`).join(' · ')}</span>
      </div>
      <div class="cmp-grid cmp-img" id="iRes"><div class="card"><div class="empty"><div class="ic">${icon('image')}</div><b>เลือกภาพเพื่อเริ่ม</b><span>ทุกโมเดลที่เลือกในแท็บ "โมเดล" จะทำนายภาพเดียวกัน</span></div></div></div>`;
    let items = null;
    el.querySelectorAll('[data-isz]').forEach(b => b.onclick = () => setZoom(SIZES[b.dataset.isz].z));
    $('#iRes').addEventListener('wheel', e => {
      if (!e.ctrlKey) return;                       // plain scrolling still scrolls the page
      e.preventDefault();                           // ...and Ctrl+scroll zooms the pictures, not the browser
      setZoom(zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
    }, { passive: false });
    applyZoom();
    $('#iRand').onclick = async () => {
      const ds = $('#iDs').value;
      if (!items || items.ds !== ds) {
        const d = await api('/api/datasets/' + ds);
        const ok = d.items.filter(x => x.labelled !== false && x.split !== 'inbox');
        const split = ['test', 'val'].find(sp => ok.some(x => x.split === sp));
        items = { ds, classes: d.classes, list: split ? ok.filter(x => x.split === split) : ok };
        $('#iRandT').textContent = 'สุ่มภาพ ' + (split || 'ทุกชุด');
      }
      const it = items.list[Math.floor(Math.random() * items.list.length)];
      const gt = (await api(`/api/datasets/${ds}/labels/${it.split}/${it.name}`)).boxes
        .map(b => ({ ...b, name: items.classes[b.cls]?.name }));
      run(list, `/img/${ds}/${it.split}/${it.name}`, m => api(`/api/predict?model=${encodeURIComponent(m)}&ds=${ds}&split=${it.split}&name=${it.name}`, { method: 'POST' }), gt, it.split + '/' + it.name,
        { ds, split: it.split, name: it.name });
    };
    $('#iUp').onclick = () => $('#iFile').click();
    $('#iFile').onchange = async e => {
      const f = e.target.files[0];
      if (!f) return;
      const b = await shrink(f, 1600);
      run(list, await blobToDataURL(b), m => api('/api/predict?model=' + encodeURIComponent(m), { body: b }), null, f.name, { blob: b, srcKey: f.name + f.size + Date.now() });
      e.target.value = '';
    };
  }

  async function run(...args) {
    const [list, src, pred, gt, title, camSrc] = args;
    if (lastRun?.[1] !== src) runCache = {};          // same photo again (size change): reuse predictions
    lastRun = args;
    stops.splice(0).forEach(f => f());
    views = [];
    const box = $('#iRes');
    const gtC = gt && counts(gt);
    box.innerHTML = (gt ? card('gt', 'ค่าจริง (label)', 'var(--text-2)') : '') + list.map(n => card(n, n.replace('.pt', ''), color(n))).join('');
    const img = new Image();
    await new Promise(r => { img.onload = r; img.src = src; });
    const show = (id, o) => {
      const holder = box.querySelector(`[data-cv="${CSS.escape(id)}"]`).parentElement;
      holder.style.display = 'block'; holder.style.background = 'transparent';
      const v = camView(holder, { url: src, maxH, ...o });
      stops.push(v.stop); views.push(v.repaint);
    };
    const list2 = (boxes, names) => { const c = counts(boxes); return Object.keys(c).sort((a, b) => a - b).map(k => `<span class="chip"><span class="sw" style="background:${PAL[k % PAL.length]}"></span>${esc(S.label(names?.[+k]))} ×${c[k]}</span>`).join('') || '<span class="muted small">ไม่พบ</span>'; };
    if (gt) {
      const g = gt.map(b => ({ cls: b.cls, x1: b.cx - b.w / 2, y1: b.cy - b.h / 2, x2: b.cx + b.w / 2, y2: b.cy + b.h / 2 }));
      const gtN = Object.fromEntries(gt.map(b => [b.cls, b.name]));
      show('gt', { boxes: g, names: gtN, caption: false });
      box.querySelector('[data-info="gt"]').innerHTML = `<div class="chips">${list2(g, gtN)}</div><div class="xs muted" style="margin-top:6px">${esc(title)}</div>`;
    }
    await Promise.all(list.map(async n => {
      try {
        const r = await (runCache[n] ||= pred(n).catch(e => { delete runCache[n]; throw e; }));
        show(n, { src: { ...camSrc, model: n }, boxes: r.boxes, names: r.names });
        const ok = gtC && JSON.stringify(counts(r.boxes)) === JSON.stringify(gtC);
        box.querySelector(`[data-info="${CSS.escape(n)}"]`).innerHTML = `<div class="chips">${list2(r.boxes, r.names)}</div>
          <div class="row small" style="margin-top:8px;gap:10px">${gtC ? (ok ? '<span class="badge good">' + icon('check') + ' นับถูก</span>' : '<span class="badge bad">นับผิด</span>') : ''}<span class="muted">${Math.round(r.ms)} ms</span></div>`;
      } catch (e) { box.querySelector(`[data-info="${CSS.escape(n)}"]`).innerHTML = `<span style="color:var(--bad)">${esc(e.message)}</span>`; }
    }));
  }
  const card = (id, title, c) => `<div class="card"><div class="card-h"><span class="serie" style="background:${c}"></span><h3 style="word-break:break-all">${esc(title)}</h3></div>
    <div class="card-b"><div style="display:grid;place-items:center;background:#0f0e0d;border-radius:10px;min-height:120px"><canvas data-cv="${esc(id)}"></canvas></div><div data-info="${esc(id)}" style="margin-top:10px"><div class="skel" style="height:24px"></div></div></div></div>`;

  setActions(`<a class="btn sm" href="#/train">${icon('cpu')}<span class="lbl-t">เทรนเพิ่ม</span></a>`);
  await load();
  return () => { alive = false; stops.forEach(f => f()); };
}
