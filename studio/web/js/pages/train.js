// Train: pick data, model size(s) and settings; see time, memory and a rough
// accuracy forecast before starting; queue several configs to compare; watch
// progress live. Jobs run in a separate worker process, one at a time.
import { $, $$, api, S, esc, icon, fmt, toast, confirmBox, modal, on, emit } from '../core.js';
import { lineChart } from '../charts.js';
import { hostCard } from '../host.js';

const AUG = {
  none: { label: 'ไม่ใช้', d: 'ภาพตามจริง ไม่ดัดแปลง — ใช้เป็น baseline เทียบ', v: { fliplr: 0, flipud: 0, degrees: 0, mosaic: 0, scale: 0, translate: 0, hsv_h: 0, hsv_s: 0, hsv_v: 0, mixup: 0 } },
  light: { label: 'เบา', d: 'พลิกซ้ายขวา ย่อขยายนิดหน่อย', v: { fliplr: 0.5, flipud: 0, degrees: 0, mosaic: 0.5, scale: 0.3, translate: 0.1, hsv_h: 0.015, hsv_s: 0.5, hsv_v: 0.3, mixup: 0 } },
  standard: { label: 'มาตรฐาน', d: 'แบบที่ใช้ใน train.ipynb: พลิกขึ้นลง/ซ้ายขวา หมุน ±15° (ภาพถ่ายจากบน)', v: { fliplr: 0.5, flipud: 0.5, degrees: 15, mosaic: 1, scale: 0.5, translate: 0.1, hsv_h: 0.015, hsv_s: 0.7, hsv_v: 0.4, mixup: 0 } },
  strong: { label: 'หนัก', d: 'หมุนมากขึ้น เปลี่ยนแสงแรง ผสมภาพ — ช่วยเมื่อข้อมูลน้อยและหลากหลายต่ำ', v: { fliplr: 0.5, flipud: 0.5, degrees: 30, mosaic: 1, scale: 0.6, translate: 0.15, hsv_h: 0.02, hsv_s: 0.8, hsv_v: 0.5, mixup: 0.15 } },
};
const AUG_FIELDS = [['fliplr', 'พลิกซ้าย↔ขวา', 0, 1, 0.05], ['flipud', 'พลิกบน↔ล่าง', 0, 1, 0.05], ['degrees', 'หมุน (±องศา)', 0, 90, 1],
  ['mosaic', 'mosaic (ต่อ 4 ภาพ)', 0, 1, 0.05], ['scale', 'ย่อ/ขยาย', 0, 0.9, 0.05], ['translate', 'เลื่อนภาพ', 0, 0.5, 0.05],
  ['hsv_v', 'ความสว่าง', 0, 1, 0.05], ['hsv_s', 'ความอิ่มสี', 0, 1, 0.05], ['mixup', 'mixup (ซ้อนภาพ)', 0, 0.5, 0.05]];
const PRESETS = {
  quick: { label: 'ทดลองเร็ว', epochs: 30, patience: 10, imgsz: 640 },
  std: { label: 'มาตรฐาน', epochs: 100, patience: 30, imgsz: 640 },
  fine: { label: 'ละเอียด', epochs: 200, patience: 50, imgsz: 800 },
};
const PHASE = { setup: 'กำลังเตรียม', download: 'ดาวน์โหลด weights', train: 'กำลังเทรน', val: 'วัดผลบน val', save: 'บันทึกโมเดล',
  eval_val: 'ประเมิน mAP', eval_count: 'ประเมินการนับถาด', done: 'เสร็จ', failed: 'ล้มเหลว' };
const STATE = { queued: ['รอคิว', ''], running: ['กำลังรัน', 'good'], done: ['เสร็จ', 'good'], failed: ['ล้มเหลว', 'bad'], stopped: ['หยุดแล้ว', 'warn'], cancelled: ['ยกเลิก', ''] };

export default async function train(view, params, { setTitle, setActions }) {
  setTitle('โมเดล', 'ตั้งค่า ดูเวลาและผลที่คาดไว้ก่อนเริ่ม เทรนหลายแบบเพื่อเปรียบเทียบ');
  const [sys, modelsRes] = await Promise.all([api('/api/system'), api('/api/models')]);
  const activeModel = modelsRes.models.find(m => m.active);

  const cfg = {
    dataset: S.datasets.includes(params.ds) ? params.ds : localStorage.getItem('studio-ds') && S.datasets.includes(localStorage.getItem('studio-ds')) ? localStorage.getItem('studio-ds') : S.datasets[0],
    mode: 'base', bases: ['yolo11n.pt'], finetune: S.models[0] || '',
    preset: 'std', epochs: 100, patience: 30, imgsz: 640, batch: 16,
    augPreset: 'standard', aug: { ...AUG.standard.v },
    optimizer: 'auto', lr0: '', seed: 0, cache: '', freeze: '', pretrained: true, name: '',
  };
  let estimates = {}, estSeq = 0, stops = [], alive = true, openLog = null;

  view.innerHTML = `
  <div class="grid g-side">
    <div class="stack" style="gap:16px">
      <div class="card"><div class="card-h"><h3>1 · ชุดข้อมูล</h3><span class="sub">เปลี่ยนชุดได้ที่แถบขั้นตอนด้านบน</span></div><div class="card-b">
        <b id="ds" style="font-size:16px">${esc(cfg.dataset)}</b>
        <div class="small muted" id="dsInfo" style="margin-top:4px"></div></div></div>

      <div class="card"><div class="card-h"><h3>2 · โมเดลตั้งต้น</h3><span class="grow"></span>
          <div class="seg" id="mode"><button data-v="base" class="on">มาตรฐาน (COCO)</button><button data-v="ft">ต่อยอดจากที่เทรนแล้ว</button></div></div>
        <div class="card-b">
          <div id="baseBox"><div class="modelcards" id="mcards"></div>
            <div class="xs muted" style="margin-top:8px">เลือกได้หลายขนาด → ระบบจะเพิ่มเข้าคิวทีละงาน เพื่อเทียบกันในหน้า "เปรียบเทียบ"</div></div>
          <div id="ftBox" class="hidden"><select class="input" id="ft">${S.models.map(m => `<option>${esc(m)}</option>`).join('')}</select>
            <div class="xs muted" style="margin-top:8px">เริ่มจากโมเดลขนมปังที่เทรนแล้ว ใช้ epoch น้อยลงมาก เหมาะกับตอนเพิ่มรูปใหม่เข้าชุดข้อมูล</div></div>
        </div></div>

      <div class="card"><div class="card-h"><h3>3 · การเทรน</h3><span class="grow"></span>
          <div class="seg" id="preset">${Object.entries(PRESETS).map(([k, p]) => `<button data-v="${k}" class="${k === cfg.preset ? 'on' : ''}">${p.label}</button>`).join('')}</div></div>
        <div class="card-b grid g2" style="gap:16px">
          <div class="field"><label>Epochs <b class="tnum" id="epV"></b></label><input type="range" id="epochs" min="5" max="300" step="5">
            <span class="hint">จำนวนรอบที่เห็นข้อมูลทั้งหมด</span></div>
          <div class="field"><label>Patience <b class="tnum" id="paV"></b></label><input type="range" id="patience" min="0" max="100" step="5">
            <span class="hint">หยุดเองถ้า val ไม่ดีขึ้นกี่ epoch (0 = ไม่หยุด)</span></div>
          <div class="field"><label>ขนาดภาพ (imgsz)</label><div class="seg" id="imgsz">${[320, 480, 640, 800, 960].map(v => `<button data-v="${v}">${v}</button>`).join('')}</div>
            <span class="hint">ใหญ่ = เห็นละเอียด แต่ช้าลงตามพื้นที่ภาพ</span></div>
          <div class="field"><label for="batch">Batch</label><select class="input" id="batch">${['auto', 4, 8, 16, 32, 64].map(v => `<option value="${v === 'auto' ? -1 : v}">${v === 'auto' ? 'auto (ใช้ VRAM ~60%)' : v}</option>`).join('')}</select>
            <span class="hint">ภาพต่อการอัปเดตหนึ่งครั้ง ถ้า out of memory ให้ลด</span></div>
        </div></div>

      <div class="card"><div class="card-h"><h3>4 · Augmentation</h3><span class="sub">ดัดแปลงภาพตอนเทรน</span><span class="grow"></span>
          <div class="seg" id="augp">${Object.entries(AUG).map(([k, a]) => `<button data-v="${k}">${a.label}</button>`).join('')}</div></div>
        <div class="card-b"><div class="small t2" id="augD"></div>
          <details class="adv" style="margin-top:8px"><summary>${icon('chevR')} ปรับละเอียด</summary>
            <div class="grid g3" style="gap:12px;margin-top:8px">${AUG_FIELDS.map(([k, t, lo, hi, st]) =>
              `<div class="field"><label class="xs">${t} <b class="tnum" data-av="${k}"></b></label><input type="range" data-aug="${k}" min="${lo}" max="${hi}" step="${st}"></div>`).join('')}</div>
          </details></div></div>

      <div class="card"><div class="card-b">
        <details class="adv"><summary>${icon('chevR')} ตั้งค่าขั้นสูง</summary>
          <div class="grid g3" style="gap:14px;margin-top:10px">
            <div class="field"><label for="opt">Optimizer</label><select class="input" id="opt">${['auto', 'SGD', 'AdamW', 'Adam'].map(v => `<option>${v}</option>`).join('')}</select></div>
            <div class="field"><label for="lr0">Learning rate (lr0)</label><input class="input" id="lr0" placeholder="auto" inputmode="decimal"></div>
            <div class="field"><label for="seed">Seed</label><input class="input" id="seed" value="0" inputmode="numeric"></div>
            <div class="field"><label for="cache">Cache ภาพ</label><select class="input" id="cache"><option value="">ไม่ cache</option><option value="ram">RAM (เร็วขึ้น)</option><option value="disk">ดิสก์</option></select></div>
            <div class="field"><label for="freeze">Freeze layers</label><input class="input" id="freeze" placeholder="0" inputmode="numeric"><span class="hint">แช่แข็ง N ชั้นแรก (ต่อยอด/ข้อมูลน้อย)</span></div>
            <div class="field"><label for="rname">ชื่อรอบ</label><input class="input" id="rname" placeholder="ตั้งให้อัตโนมัติ"></div>
          </div>
          <div class="toggle-row"><div><b>ใช้ pretrained weights</b><div class="small muted">ปิด = เทรนจากศูนย์ (ใช้เทียบเพื่อดูว่า transfer learning ช่วยแค่ไหน)</div></div>
            <label class="switch"><input type="checkbox" id="pre" checked><span></span></label></div>
        </details></div></div>
    </div>

    <div class="stack sticky" style="gap:16px">
      <div class="card hl"><div class="card-h"><h3>${icon('clock')} คาดการณ์</h3></div>
        <div class="xs muted" id="estBasis" style="padding:2px 18px 0"></div>
        <div class="card-b" id="est"><div class="skel" style="height:180px"></div></div>
        <div class="card-b" style="padding-top:0"><button class="btn pri lg block" id="go">${icon('play')} เริ่มเทรน</button>
          <div class="xs muted" style="margin-top:6px;text-align:center" id="goNote"></div></div></div>
      <div class="card"><div class="card-h"><h3>${icon('gpu')} เครื่องที่ใช้เทรน</h3></div><div class="card-b" id="host">${hostCard(sys.host, true)}</div></div>
    </div>
  </div>
  <div class="row wrap between" style="margin-top:28px;gap:10px;align-items:flex-end"><div class="sec-title" style="margin:0">งานเทรน</div><div id="afterJobs" class="after-jobs"></div></div>
  <div class="card" id="jobs"><div class="card-b"><div class="skel" style="height:60px"></div></div></div>`;

  /* ---------------------------------------------------------------- form */
  function sync() {
    $('#epochs').value = cfg.epochs; $('#epV').textContent = cfg.epochs;
    $('#patience').value = cfg.patience; $('#paV').textContent = cfg.patience || 'ไม่หยุด';
    $$('#imgsz button').forEach(b => b.classList.toggle('on', +b.dataset.v === cfg.imgsz));
    $('#batch').value = cfg.batch;
    $$('#preset button').forEach(b => b.classList.toggle('on', b.dataset.v === cfg.preset));
    $$('#augp button').forEach(b => b.classList.toggle('on', b.dataset.v === cfg.augPreset));
    $('#augD').textContent = AUG[cfg.augPreset]?.d || 'ปรับเอง';
    AUG_FIELDS.forEach(([k]) => { $(`[data-aug="${k}"]`).value = cfg.aug[k] ?? 0; $(`[data-av="${k}"]`).textContent = cfg.aug[k] ?? 0; });
    $$('#mode button').forEach(b => b.classList.toggle('on', b.dataset.v === cfg.mode));
    $('#baseBox').classList.toggle('hidden', cfg.mode !== 'base');
    $('#ftBox').classList.toggle('hidden', cfg.mode !== 'ft');
    renderCards();
    const n = targets().length;
    $('#go').innerHTML = icon('play') + (n > 1 ? ` เพิ่ม ${n} งานเข้าคิว` : ' เริ่มเทรน');
  }

  function renderCards() {
    $('#mcards').innerHTML = S.bases.map(b => {
      const on = cfg.bases.includes(b.file);
      const have = (S.have_bases || []).includes(b.file);
      return `<button class="mcard ${on ? 'on' : ''}" data-b="${b.file}"><span class="ck">${on ? icon('check') : ''}</span>
        <b>${b.size.toUpperCase()}</b><span class="s">${b.label}</span><span class="s tnum">${b.params} · ${b.gflops} GFLOPs</span>
        <span class="xs ${have ? 'muted' : ''}" style="${have ? '' : 'color:var(--info)'}">${have ? 'มีในเครื่อง' : '↓ ' + b.mb + ' MB'}</span></button>`;
    }).join('');
    $$('#mcards .mcard').forEach(c => c.onclick = () => {
      const f = c.dataset.b;
      cfg.bases = cfg.bases.includes(f) ? cfg.bases.filter(x => x !== f) : [...cfg.bases, f];
      if (!cfg.bases.length) cfg.bases = [f];
      sync(); estimate();
    });
  }

  const targets = () => cfg.mode === 'ft' ? [cfg.finetune] : cfg.bases;
  function config(base) {
    const c = {
      dataset: cfg.dataset, base, epochs: cfg.epochs, patience: cfg.patience, imgsz: cfg.imgsz, batch: cfg.batch,
      aug: cfg.aug, aug_preset: cfg.augPreset, optimizer: cfg.optimizer, seed: +cfg.seed || 0, pretrained: cfg.pretrained,
    };
    if (cfg.lr0) c.lr0 = +cfg.lr0;
    if (cfg.cache) c.cache = cfg.cache;
    if (+cfg.freeze) c.freeze = +cfg.freeze;
    const stem = base.replace('.pt', '').replace('_best', '-ft');
    c.name = (cfg.name ? cfg.name + (targets().length > 1 ? '_' + stem.slice(-1) : '') : `${stem}_${cfg.dataset}_e${cfg.epochs}_${cfg.imgsz}${cfg.augPreset !== 'standard' ? '_' + cfg.augPreset : ''}${cfg.pretrained ? '' : '_scratch'}`).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
    return c;
  }

  function dsInfo() {
    api('/api/datasets').then(r => {
      const d = r.datasets.find(x => x.name === cfg.dataset);
      if (!d || !$('#dsInfo')) return;
      $('#dsInfo').innerHTML = `train <b>${d.splits.train.images}</b> · val <b>${d.splits.val.images}</b> · test <b>${d.splits.test.images}</b> ภาพ · ${d.boxes} กล่อง` +
        (d.inbox ? ` · <span style="color:var(--warn)">inbox ${d.inbox} ภาพยังไม่ถูกใช้</span>` : '') +
        (d.reviewed < d.images ? ` · <span style="color:var(--warn)">ยังไม่ตรวจ ${d.images - d.reviewed}</span>` : '');
    });
  }

  let estTimer = null;
  function estimate() {
    clearTimeout(estTimer);
    estTimer = setTimeout(async () => {
      const seq = ++estSeq;
      try {
        const list = targets();
        const res = await Promise.all(list.map(b => api('/api/train/estimate', { json: config(b) })));
        if (seq !== estSeq) return;
        estimates = Object.fromEntries(list.map((b, i) => [b, res[i]]));
        renderEstimate();
      } catch (e) { $('#est').innerHTML = `<div class="note bad">${icon('alert')}<span>${esc(e.message)}</span></div>`; }
    }, 250);
  }

  function renderEstimate() {
    const list = targets(), E = list.map(b => estimates[b]).filter(Boolean);
    if (!E.length) return;
    const e = E[0];
    const ref = activeModel && (activeModel.evals.find(x => x.split === 'val' && !x.stale) || activeModel.train_val);
    const total = E.reduce((a, x) => a + x.seconds, 0), totalMax = E.reduce((a, x) => a + x.seconds_max, 0);
    $('#estBasis').textContent = e.basis;
    const lo = 0.5, hi = 1.0, pos = v => (100 * (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)).toFixed(1) + '%';
    const warns = [...new Map(E.flatMap(x => x.warnings).map(w => [w.text, w])).values()];
    $('#est').innerHTML = `
      <div class="xs muted">เวลาที่ใช้ (โดยประมาณ)</div>
      <div class="est-big">${fmt.dur(total)}</div>
      <div class="small t2">${list.length > 1 ? `${list.length} งานต่อกัน · ` : ''}สูงสุด ${fmt.dur(totalMax)} ถ้าไม่หยุดก่อน${list.length === 1 ? ` · ~${e.per_epoch} วินาที/epoch · คาดหยุดราว epoch ${e.expected_epochs}` : ''}</div>
      <hr class="sep">
      ${E.map((x, i) => `
        <div class="row between"><span class="xs muted">${list.length > 1 ? `<b>${esc(list[i].replace('.pt', ''))}</b> · ` : ''}mAP50-95 ที่คาด</span><b class="tnum">${x.map.toFixed(2)} <span class="xs muted">± ${x.band.toFixed(2)}</span></b></div>
        <div class="range" title="ช่วงที่คาด · เส้นเทา = โมเดลที่ใช้งานอยู่">
          <div class="rail"></div><div class="band" style="left:${pos(x.map - x.band)};width:calc(${pos(x.map + x.band)} - ${pos(x.map - x.band)})"></div>
          <div class="mk" style="left:${pos(x.map)}"></div>${ref ? `<div class="ref" style="left:${pos(ref.map)}"></div>` : ''}</div>
        <div class="row between xs muted" style="margin-bottom:8px"><span>0.5</span><span>mAP50 ~${x.map50.toFixed(2)} · ${list.length > 1 ? fmt.dur(x.seconds) + ' · ' : ''}~${x.infer_ms} ms/ภาพ</span><span>1.0</span></div>`).join('')}
      ${ref ? `<div class="xs muted">เส้นเทา = ${esc(activeModel.name.replace('.pt', ''))} ที่ใช้อยู่ (${ref.map.toFixed(3)})</div>` : ''}
      <hr class="sep">
      <div class="row between"><span class="xs muted">หน่วยความจำ GPU</span><b class="tnum small">~${Math.max(...E.map(x => x.vram_gb))} / ${e.vram_total || '–'} GB${e.batch_auto ? ` · batch ${e.batch}` : ''}</b></div>
      <div class="prog ${Math.max(...E.map(x => x.vram_gb)) > e.vram_total * 0.92 ? 'bad' : Math.max(...E.map(x => x.vram_gb)) > e.vram_total * 0.75 ? 'warn' : 'good'}" style="margin-top:6px">
        <i style="width:${Math.min(100, 100 * Math.max(...E.map(x => x.vram_gb)) / (e.vram_total || 1))}%"></i></div>
      ${warns.length ? `<div class="stack" style="gap:6px;margin-top:12px">${warns.map(w => `<div class="note ${w.level === 'bad' ? 'bad' : w.level === 'warn' ? 'warn' : 'info'}" style="padding:8px 11px">${icon(w.level === 'info' ? 'info' : 'alert')}<span class="small">${esc(w.text)}</span></div>`).join('')}</div>` : ''}
      <div class="xs muted" style="margin-top:10px">คาดการณ์คร่าว ๆ จากประวัติการเทรนบนเครื่องนี้ (${e.history_runs} รอบ) ไม่ใช่การรับประกัน</div>`;
    const blocked = warns.some(w => w.block);
    $('#go').disabled = blocked;
    $('#goNote').textContent = blocked ? 'แก้ปัญหาสีแดงด้านบนก่อนเริ่ม' : 'รันทีละงานตามคิว · ปิดหน้านี้ได้ งานยังรันต่อ';
  }

  const offPick = on('ds', name => { if (alive && name && name !== cfg.dataset && S.datasets.includes(name)) { cfg.dataset = name; $('#ds').textContent = name; dsInfo(); estimate(); } });
  $$('#mode button').forEach(b => b.onclick = () => {
    cfg.mode = b.dataset.v;
    if (cfg.mode === 'ft') { cfg.epochs = 40; cfg.patience = 15; cfg.preset = ''; }
    sync(); estimate();
  });
  $('#ft').onchange = e => { cfg.finetune = e.target.value; estimate(); };
  $$('#preset button').forEach(b => b.onclick = () => { const p = PRESETS[b.dataset.v]; Object.assign(cfg, { preset: b.dataset.v, epochs: p.epochs, patience: p.patience, imgsz: p.imgsz }); sync(); estimate(); });
  $('#epochs').oninput = e => { cfg.epochs = +e.target.value; cfg.preset = ''; sync(); estimate(); };
  $('#patience').oninput = e => { cfg.patience = +e.target.value; cfg.preset = ''; sync(); estimate(); };
  $$('#imgsz button').forEach(b => b.onclick = () => { cfg.imgsz = +b.dataset.v; cfg.preset = ''; sync(); estimate(); });
  $('#batch').onchange = e => { cfg.batch = +e.target.value; estimate(); };
  $$('#augp button').forEach(b => b.onclick = () => { cfg.augPreset = b.dataset.v; cfg.aug = { ...AUG[b.dataset.v].v }; sync(); estimate(); });
  $$('[data-aug]').forEach(r => r.oninput = () => { cfg.aug[r.dataset.aug] = +r.value; cfg.augPreset = 'custom'; sync(); estimate(); });
  $('#opt').onchange = e => { cfg.optimizer = e.target.value; };
  $('#lr0').oninput = e => { cfg.lr0 = e.target.value; };
  $('#seed').oninput = e => { cfg.seed = e.target.value; };
  $('#cache').onchange = e => { cfg.cache = e.target.value; estimate(); };
  $('#freeze').oninput = e => { cfg.freeze = e.target.value; };
  $('#rname').oninput = e => { cfg.name = e.target.value.trim(); };
  $('#pre').onchange = e => { cfg.pretrained = e.target.checked; estimate(); };

  $('#go').onclick = async () => {
    const list = targets();
    if (!list.length || !list[0]) return toast('เลือกโมเดลก่อน', 'bad');
    const d = list.map(config);
    const e = list.map(b => estimates[b]).filter(Boolean);
    const sum = e.reduce((a, x) => a + x.seconds, 0);
    if (!await confirmBox(list.length > 1 ? `เพิ่ม ${list.length} งานเข้าคิว` : 'เริ่มเทรน',
      d.map(c => `<b>${esc(c.name)}</b>`).join('<br>') + `<br><br>${esc(cfg.dataset)} · ${cfg.epochs} epochs · imgsz ${cfg.imgsz} · aug ${esc(AUG[cfg.augPreset]?.label || 'ปรับเอง')}<br>ใช้เวลาประมาณ <b>${fmt.dur(sum)}</b> · GPU จะถูกใช้เต็มระหว่างนี้ (หน้าร้านยังสแกนได้ แต่ช้าลงเล็กน้อย)`, 'เริ่ม')) return;
    try {
      const r = await api('/api/train', { json: { configs: d } });
      toast(`เพิ่ม ${r.jobs.length} งานแล้ว`, 'good');
      loadJobs();
      $('#jobs').scrollIntoView({ behavior: 'smooth' });
    } catch (err) { toast(err.message, 'bad'); }
  };

  /* ---------------------------------------------------------------- jobs */
  let jobsCache = [];
  async function loadJobs() {
    if (!alive) return;
    let d;
    try { d = await api('/api/jobs'); } catch (e) { return; }
    jobsCache = d.jobs;
    renderAfter(d.power);
    renderJobs();
  }

  // "when the queue is done": sleep / hibernate / shut down / quit, one-shot
  function renderAfter(p) {
    const el = $('#afterJobs');
    if (!el || !p || el.contains(document.activeElement)) return;
    const a = p.after, armed = a.action !== 'none';
    const opt = (o, v) => Object.entries(o).map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(t)}</option>`).join('');
    el.classList.toggle('armed', armed);
    el.innerHTML = `${icon('power')}<span class="small">เมื่องานในคิวจบหมด</span>
      <select class="input sm" id="afAct" aria-label="ทำอะไรเมื่องานจบ">${opt(p.actions, a.action)}</select>
      ${armed ? `<select class="input sm" id="afWhen" aria-label="เงื่อนไข">${opt(p.when, a.when)}</select>
        <select class="input sm" id="afDelay" aria-label="นับถอยหลัง" title="นับถอยหลังก่อนทำ (กดยกเลิกได้)">${p.delays.map(s => `<option value="${s}" ${s === a.delay ? 'selected' : ''}>รอ ${s >= 60 ? s / 60 + ' นาที' : s + ' วิ'}</option>`).join('')}</select>` : ''}
      <span class="xs muted" title="ทำครั้งเดียวแล้วกลับเป็น 'ไม่ทำอะไร' · หยุดงานเองจะไม่นับ · มีนับถอยหลังให้ยกเลิกได้ทุกหน้า">${armed ? 'ครั้งเดียว' : ''}</span>
      ${p.dryrun ? '<span class="badge">ทดสอบ</span>' : ''}`;
    const save = async patch => {
      try { renderAfter(await api('/api/power', { json: patch })); } catch (e) { toast(e.message, 'bad'); }
    };
    el.querySelector('#afAct').onchange = e => {
      const v = e.target.value;
      if (v !== 'none' && !jobsCache.some(j => j.state === 'running' || j.state === 'queued'))
        toast('ตั้งไว้แล้ว — จะทำหลังงานถัดไปที่เริ่มจบ', '', 3500);
      e.target.blur(); save({ action: v });
    };
    el.querySelector('#afWhen')?.addEventListener('change', e => { e.target.blur(); save({ when: e.target.value }); });
    el.querySelector('#afDelay')?.addEventListener('change', e => { e.target.blur(); save({ delay: +e.target.value }); });
  }

  function renderJobs() {
    const el = $('#jobs');
    if (!el) return;
    stops.splice(0).forEach(f => f());
    const js = jobsCache.filter(j => j.kind === 'train' || j.state === 'running' || j.state === 'queued');
    if (!js.length) {
      el.innerHTML = `<div class="empty"><div class="ic">${icon('cpu')}</div><b>ยังไม่มีงานเทรน</b><span>ตั้งค่าด้านบนแล้วกด "เริ่มเทรน"</span></div>`;
      return;
    }
    el.innerHTML = js.slice(0, 30).map(j => {
      const st = j.status || {}, [stText, stCls] = STATE[j.state] || [j.state, ''];
      const c = j.config || {};
      const running = j.state === 'running';
      const sub = j.kind === 'train'
        ? `${esc(c.dataset || '')} · ${esc((c.base || '').replace('.pt', ''))} · ${c.epochs} ep · ${c.imgsz}px${c.resume_run ? ' · ต่อจากเดิม' : ''}`
        : esc(`${c.dataset}/${c.split}`);
      let body = '';
      if (running) {
        const ph = PHASE[st.phase] || st.phase || 'กำลังเริ่ม';
        const ep = st.epoch ? `epoch ${st.epoch}/${st.epochs || c.epochs}` : '';
        const bt = st.phase === 'train' && st.nb ? ` · batch ${st.batch || 0}/${st.nb}` : '';
        body = `<div class="row wrap small t2" style="gap:14px"><span><span class="dot live"></span> ${esc(ph)} ${ep}${bt}</span>
            ${j.eta != null ? `<span>${icon('clock')} เหลือ ~${fmt.dur(j.eta)}</span>` : ''}
            ${j.best ? `<span>${icon('trophy')} ดีสุด epoch ${j.best.epoch}: mAP50-95 <b class="tnum">${j.best.map.toFixed(3)}</b></span>` : ''}
            ${j.patience_left != null && c.patience ? `<span title="ถ้า val ไม่ดีขึ้นอีกเท่านี้ epoch จะหยุดเอง">อดทนอีก ${j.patience_left} ep</span>` : ''}</div>
          <div class="prog ${j.progress == null ? 'indet' : ''}"><i style="width:${Math.round(100 * (j.progress || 0))}%"></i></div>
          ${j.curve?.epoch?.length > 1 ? `<div class="grid g2" style="gap:12px"><div><div class="xs muted">ความแม่น (val) ต่อ epoch</div><div data-c1="${j.id}"></div></div><div><div class="xs muted">loss ต่อ epoch</div><div data-c2="${j.id}"></div></div></div>` : ''}`;
      } else if (j.state === 'done' && j.kind === 'train') {
        body = `<div class="row wrap small t2" style="gap:14px">${j.best ? `<span>${icon('trophy')} best epoch ${j.best.epoch}/${j.curve?.epoch?.length || '?'} · mAP50-95 <b class="tnum">${j.best.map.toFixed(3)}</b> · mAP50 <b class="tnum">${j.best.map50.toFixed(3)}</b></span>` : ''}
          ${j.ended && j.started ? `<span>${icon('clock')} ${fmt.dur(j.ended - j.started)}</span>` : ''}${j.model_out ? `<span>${icon('folder')} models/${esc(j.model_out)}</span>` : ''}</div>`;
      } else if (j.state === 'failed') {
        body = `<div class="note bad" style="padding:8px 11px">${icon('alert')}<span class="small err-txt">${esc(j.error || st.error || 'ไม่ทราบสาเหตุ')} · กด log เพื่อดูรายละเอียด</span></div>`;
      }
      const acts = [];
      if (running || j.state === 'queued') acts.push(`<button class="btn sm danger" data-stop="${j.id}">${icon('stop')} ${running ? 'หยุด' : 'ยกเลิก'}</button>`);
      if (j.state === 'done' && j.model_out) {
        acts.push(S.settings.active_model === j.model_out ? '<span class="badge good">ใช้งานอยู่</span>' : `<button class="btn sm pri" data-use="${esc(j.model_out)}">${icon('check')} ใช้งาน</button>`);
        acts.push(`<a class="btn sm" href="#/model?name=${encodeURIComponent(j.model_out)}">${icon('chart')} ดูผลละเอียด</a>`);
        acts.push(`<a class="btn sm ghost" href="#/compare?sel=${encodeURIComponent(j.model_out)}">${icon('compare')} เทียบ</a>`);
      }
      if ((j.state === 'stopped' || j.state === 'failed') && j.run) acts.push(`<button class="btn sm" data-resume="${j.id}">${icon('play')} เทรนต่อ</button>`);
      if (j.state !== 'queued') acts.push(`<button class="btn sm ghost" data-log="${j.id}">${icon('list')} log</button>`);
      if (!running) acts.push(`<button class="icon-btn sm" data-rm="${j.id}" title="ลบออกจากรายการ (ไม่ลบโมเดล)">${icon('x')}</button>`);
      return `<div class="job"><div class="row wrap" style="gap:10px"><span class="badge ${stCls}">${stText}</span>
          <b class="grow" style="min-width:160px;word-break:break-all">${esc(j.title)}</b><span class="xs muted">${fmt.ago(j.created)}</span></div>
        <div class="xs muted" style="margin-top:-6px">${sub}</div>${body}<div class="row wrap" style="gap:6px">${acts.join('')}</div></div>`;
    }).join('');
    $$('[data-flog]').forEach(b => { const y = flogScroll[b.dataset.flog]; b.scrollTop = y ?? b.scrollHeight; b.onscroll = () => { flogScroll[b.dataset.flog] = b.scrollTop; }; });

    js.filter(j => j.state === 'running' && j.curve?.epoch?.length > 1).forEach(j => {
      const c = j.curve, ep = c.epoch;
      const pts = k => ep.map((e, i) => [e, c[k][i]]);
      stops.push(lineChart($(`[data-c1="${j.id}"]`), { height: 170, yMin: 0, yMax: 1, xName: 'epoch', fmt: v => (+v).toFixed(3), endLabels: true,
        series: [{ name: 'mAP50', color: 'var(--s1)', pts: pts('mAP50') }, { name: 'mAP50-95', color: 'var(--s2)', pts: pts('mAP50-95') }],
        bands: j.best ? [{ x: j.best.epoch, label: 'best' }] : [] }));
      stops.push(lineChart($(`[data-c2="${j.id}"]`), { height: 170, yMin: 0, xName: 'epoch', fmt: v => (+v).toFixed(3), endLabels: true,
        series: [{ name: 'train box', color: 'var(--s1)', pts: pts('train/box_loss') }, { name: 'val box', color: 'var(--s3)', pts: pts('val/box_loss') }] }));
    });

    $$('[data-stop]').forEach(b => b.onclick = async () => {
      if (!await confirmBox('หยุดงาน', 'หยุดตอนนี้? ถ้าเทรนไปแล้วอย่างน้อย 1 epoch จะกด "เทรนต่อ" จากจุดเดิมได้', 'หยุด', true)) return;
      await api(`/api/jobs/${b.dataset.stop}/stop`, { json: {} }); loadJobs();
    });
    $$('[data-resume]').forEach(b => b.onclick = async () => { try { await api(`/api/jobs/${b.dataset.resume}/resume`, { json: {} }); toast('เพิ่มงานเทรนต่อเข้าคิวแล้ว', 'good'); loadJobs(); } catch (e) { toast(e.message, 'bad'); } });
    $$('[data-rm]').forEach(b => b.onclick = async () => { await api(`/api/jobs/${b.dataset.rm}/remove`, { json: {} }); loadJobs(); });
    $$('[data-use]').forEach(b => b.onclick = async () => {
      await api('/api/settings', { json: { active_model: b.dataset.use } });
      await S.load(); toast('ใช้งาน ' + b.dataset.use + ' แล้ว', 'good'); renderJobs();
    });
    $$('[data-log]').forEach(b => b.onclick = () => showLog(b.dataset.log));
  }

  const flogScroll = {};   // keep where the user scrolled an inline error log across refreshes
  async function showLog(id) {
    const m = modal({ title: 'log', wide: true, body: '<div class="log tall" id="logBox">กำลังโหลด…</div>', onClose: () => { openLog = null; } });
    openLog = async () => {
      const j = await api('/api/jobs/' + id);
      const box = m.el.querySelector('#logBox');
      if (!box) return;
      const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
      box.textContent = j.log || '(ว่าง)';
      if (atEnd) box.scrollTop = box.scrollHeight;
      m.el.querySelector('.modal-h h3').textContent = 'log · ' + j.title;
    };
    openLog();
  }

  sync();
  dsInfo();
  estimate();
  await loadJobs();
  const iv = setInterval(() => {
    if (document.hidden) return;
    if (jobsCache.some(j => j.state === 'running' || j.state === 'queued')) loadJobs();
    if (openLog) openLog();
  }, 2000);
  const offSys = on('system', d => { const h = $('#host'); if (h) h.innerHTML = hostCard(d.host, true); });
  const offJobs = on('jobs-changed', loadJobs);
  return () => { alive = false; clearInterval(iv); offSys(); offJobs(); offPick(); stops.forEach(f => f()); };
}
