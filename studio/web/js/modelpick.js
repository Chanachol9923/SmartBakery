// "Which model does the shop use?" - a picker anyone can find: a button that
// shows the current model, and a dialog listing every model with its scores.
import { api, S, esc, icon, modal, toast, emit } from './core.js';

const short = n => String(n || '').replace(/\.pt$/, '').replace(/_best$/, '');

// The button. Put it in a page header (setActions) or anywhere; wire with bindModelButton.
export function modelButton(cls = 'sm') {
  const m = S.settings?.active_model;
  return `<button type="button" class="btn ${cls} model-btn" data-model-pick title="เปลี่ยนโมเดลที่ใช้ตรวจ">
    ${icon('cpu')}<span class="mb-t"><span class="xs mb-k">โมเดล</span><b>${esc(short(m) || 'ยังไม่ได้เลือก')}</b></span>${icon('chevD')}</button>`;
}

export function bindModelButton(root, onChange) {
  root.querySelectorAll('[data-model-pick]').forEach(b => { b.onclick = () => pickModel(onChange); });
}

export async function pickModel(onChange) {
  const m = modal({ title: 'เลือกโมเดลที่ใช้ตรวจ', wide: true, body: '<div class="skel" style="height:160px"></div>' });
  let d;
  try { d = await api('/api/models'); } catch (e) { m.close(); return toast(e.message, 'bad'); }
  const score = x => x.train_val?.map;
  const best = Math.max(...d.models.map(x => score(x) ?? -1));
  m.body.innerHTML = `<div class="mpick">${d.models.map(x => {
    const sc = score(x);
    return `<button type="button" class="mp-row ${x.active ? 'on' : ''}" data-name="${esc(x.name)}" ${x.active ? 'aria-current="true"' : ''}>
      <span class="mp-radio">${x.active ? icon('check') : ''}</span>
      <span class="mp-main"><b>${esc(short(x.name))}</b>
        <span class="xs muted">${esc([x.dataset, x.size ? 'YOLO11' + x.size : '', x.imgsz ? x.imgsz + 'px' : '', x.created].filter(Boolean).join(' · '))}</span>
        ${x.note ? `<span class="xs">${esc(x.note)}</span>` : ''}</span>
      <span class="mp-score">${sc != null ? `<b class="tnum">${sc.toFixed(3)}</b><span class="xs muted">mAP50-95</span>` : '<span class="xs muted">ไม่มีคะแนน</span>'}
        ${sc != null && sc === best && d.models.length > 1 ? '<span class="badge good">ดีสุด</span>' : ''}</span>
      ${x.active ? '<span class="badge good">ใช้อยู่</span>' : ''}
    </button>`;
  }).join('')}</div>
  <div class="xs muted" style="margin-top:10px">คะแนนจากชุด val ตอนเทรน · ดูละเอียด/เทียบกันได้ที่หน้า <a href="#/compare">เปรียบเทียบ</a></div>`;
  m.body.querySelectorAll('.mp-row').forEach(r => r.onclick = async () => {
    const name = r.dataset.name;
    if (name === d.active) return m.close();
    r.disabled = true;
    try {
      await api('/api/settings', { json: { active_model: name } });
      await S.load();
      m.close();
      toast('ใช้โมเดล ' + short(name) + ' แล้ว', 'good');
      document.querySelectorAll('[data-model-pick] .mb-t b').forEach(b => { b.textContent = short(name); });
      emit('model', name);
      onChange?.(name);
    } catch (e) { r.disabled = false; toast(e.message, 'bad'); }
  });
}
