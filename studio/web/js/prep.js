// The 7 dataset-preparation steps as one slim strip under the page header,
// shown on every data/label/train/compare page so you can see where a dataset
// stands without opening the guide. Click a step for what it means and a link.
import { $, api, esc, icon, on, emit, S, toast, confirmBox } from './core.js';
import { openClassEditor } from './classes.js';

const ROUTES = new Set(['data', 'label', 'train', 'compare']);
let el, ds, data, timer, fast = 0, openKey = null, route = '', reqSeq = 0, acting = false;

// The one button that finishes a step: AI boxes / tick everything / split.
// Shared with the data and label pages so every place does the same thing.
export async function doStep(name, a) {
  if (!a || acting) return false;
  acting = true;
  try {
    const base = `/api/datasets/${encodeURIComponent(name)}`;
    if (a.do === 'autolabel') {
      const j = await api(base + '/autolabel', { json: {} });
      toast(`AI เริ่มตีกล่อง ${j.total} รูป ดูความคืบหน้าที่แถบขั้นตอน`, 'good');
    } else if (a.do === 'review_all') {
      if (!await confirmBox('ตรวจแล้วทั้งหมด', esc(a.confirm || ''), 'ตรวจแล้วทั้งหมด')) return false;
      const r = await api(base + '/review_all', { json: {} });
      toast(`ทำเครื่องหมายตรวจแล้ว ${r.marked} รูป`, 'good');
    } else if (a.do === 'split') {
      if (!await confirmBox('แบ่งชุดอัตโนมัติ', `ย้ายรูปที่ตรวจแล้วจาก inbox เข้า train / val / test ตามสัดส่วน ${esc(S.settings.split_ratio.join('/'))} (เปลี่ยนสัดส่วนได้ที่ ตั้งค่า) รูปจากภาพถ่ายเดียวกันจะอยู่ชุดเดียวกัน`, 'แบ่งเลย')) return false;
      const r = await api(base + '/distribute', { json: { mode: 'ratio' } });
      toast('แบ่งแล้ว: ' + Object.entries(r.moved).map(([k, v]) => `${k} ${v}`).join(' · '), 'good');
    }
    emit('ds-changed', name);
    emit('prep-refresh');
    return true;
  } catch (e) { toast(e.message, 'bad'); return false; }
  finally { acting = false; }
}

export function currentDs() {
  let d = new URLSearchParams(location.hash.split('?')[1] || '').get('ds');
  if (S.datasets.includes(d)) { try { localStorage.setItem('studio-ds', d); } catch (e) { /* ignore */ } return d; }
  try { d = localStorage.getItem('studio-ds'); } catch (e) { /* ignore */ }
  return S.datasets.includes(d) ? d : S.datasets[0];
}

// The dataset every data/label/train page works on - chosen here, once.
function dsPicker() {
  return `<label class="prep-ds" title="ชุดข้อมูลที่ใช้ในทุกหน้า">${icon('db')}<select id="prepDs" aria-label="ชุดข้อมูล">${S.datasets.map(n => `<option ${n === ds ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
}
function bindPicker() {
  const sel = el.querySelector('#prepDs');
  if (sel) sel.onchange = () => {
    try { localStorage.setItem('studio-ds', sel.value); } catch (e) { /* ignore */ }
    emit('ds', sel.value);
  };
}

export function initPrep() {
  el = $('#prep');
  on('ds', name => { if (name && name !== ds) { ds = name; data = null; openKey = null; refresh(); } });
  on('prep-refresh', () => refresh());
  on('jobs-changed', () => refresh());
  document.addEventListener('click', e => {
    if (openKey && !e.target.closest('#prep')) { openKey = null; draw(); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && openKey) { openKey = null; draw(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && route) refresh(); });
}

export function prepRoute(r) {
  route = ROUTES.has(r) ? r : '';
  clearInterval(timer);
  openKey = null;
  document.body.classList.toggle('has-prep', !!route && S.datasets.length > 0);
  if (!route || !S.datasets.length) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  ds = currentDs();
  draw();
  refresh();
  timer = setInterval(() => { if (!document.hidden) refresh(); }, 12000);
}

async function refresh() {
  if (!route || !ds) return;
  const my = ++reqSeq, want = ds;
  try {
    const d = await api(`/api/datasets/${encodeURIComponent(want)}/steps`);
    if (my !== reqSeq || want !== ds) return;
    const wasBusy = data?.busy;
    data = d;
    draw();
    // while the AI is boxing (or a folder import runs) follow it closely, then tell the pages
    clearTimeout(fast);
    if (d.busy) fast = setTimeout(refresh, 1500);
    else if (wasBusy) emit('ds-changed', ds);
  } catch (e) { /* dataset gone or server restarting - keep what we have */ }
}

function draw() {
  if (!route) return;
  if (!data || data.dataset !== ds) {
    el.innerHTML = `<div class="prep">${dsPicker()}<span class="prep-load"></span></div>`;
    bindPicker();
    return;
  }
  const cur = data.current, steps = data.steps;
  const allDone = cur >= steps.length;
  const show = openKey ? steps.find(s => s.key === openKey) : null;
  el.innerHTML = `<div class="prep" role="group" aria-label="ขั้นตอนเตรียมชุดข้อมูล">
    ${dsPicker()}
    <ol class="prep-steps">${steps.map((s, i) => `
      <li class="ps ${s.state} ${i === cur ? 'cur' : ''} ${s.key === openKey ? 'open' : ''}">
        <button type="button" data-k="${s.key}" aria-expanded="${s.key === openKey}" title="${esc(s.title + ' · ' + s.metric)}">
          <span class="n">${s.state === 'done' ? icon('check') : i + 1}</span>
          <span class="t">${esc(s.title)}</span>${i === cur ? `<span class="m">${esc(s.metric)}</span>` : ''}
        </button>${i === cur && s.action ? `<button type="button" class="ps-go" data-go="${s.key}" title="${esc(s.action.label)}">${icon(s.action.do === 'autolabel' ? 'wand' : s.action.do === 'split' ? 'move' : 'check')}<span>${esc(s.action.label)}</span></button>` : ''}</li>`).join('')}
    </ol>
    ${allDone ? `<span class="prep-ok">${icon('check')}พร้อมใช้งาน</span>` : ''}
    ${show ? `<div class="prep-pop" role="dialog" aria-label="${esc(show.title)}">
      <div class="row between" style="gap:10px"><b>${steps.indexOf(show) + 1}. ${esc(show.title)}</b>
        <span class="badge ${show.state === 'done' ? 'good' : show.state === 'part' ? 'warn' : ''}">${show.state === 'done' ? 'เสร็จ' : show.state === 'part' ? 'ทำไปบางส่วน' : 'ยังไม่เริ่ม'}</span></div>
      <div class="small" style="margin:4px 0 2px"><b class="tnum">${esc(show.metric)}</b></div>
      <p class="small t2" style="margin:0 0 10px">${esc(show.desc)}</p>
      <div class="row wrap" style="gap:8px">
        ${show.action ? `<button type="button" class="btn sm pri" id="stepAct">${icon(show.action.do === 'autolabel' ? 'wand' : show.action.do === 'split' ? 'move' : 'check')} ${esc(show.action.label)}</button>` : ''}
        <a class="btn sm ${show.state === 'done' || show.action ? '' : 'pri'}" href="${show.href}">${show.state === 'done' ? 'ดู' : show.action ? 'ทำเอง' : 'ไปทำ'} ${icon('arrowR')}</a>
      </div>
    </div>` : ''}
  </div>`;
  bindPicker();
  el.querySelectorAll('[data-go]').forEach(b => b.onclick = async e => {
    e.stopPropagation();
    b.disabled = true;
    await doStep(ds, steps.find(x => x.key === b.dataset.go).action);
    draw();
  });
  el.querySelectorAll('[data-k]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    openKey = openKey === b.dataset.k ? null : b.dataset.k;
    draw();
  });
  el.querySelector('#stepAct')?.addEventListener('click', async e => {
    e.stopPropagation();
    e.currentTarget.disabled = true;
    const a = show.action;
    openKey = null;
    await doStep(ds, a);
    draw();
  });
  el.querySelector('.prep-pop a')?.addEventListener('click', e => {
    openKey = null;
    if (show?.href === '#classes') { e.preventDefault(); draw(); openClassEditor(ds); }
  });
}
