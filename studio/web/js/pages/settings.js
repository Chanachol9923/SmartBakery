// Settings: store, prices, detection, dataset split, phone access, machine.
// Every field saves itself a moment after it changes.
import { $, $$, api, S, esc, icon, fmt, toast, PAL, isStatic } from '../core.js';
import { hostCard } from '../host.js';

export default async function settings(view, params, { setTitle }) {
  setTitle('ตั้งค่า','ราคา โมเดล การตรวจจับ และการเข้าใช้งานจากมือถือ');
  const [sys] = await Promise.all([api('/api/system'), S.load()]);
  const s = S.settings;
  const conn = location.origin;
  const ON = isStatic();

  view.innerHTML = `
  <div class="grid g-side">
    <div class="stack" style="gap:16px">
      <div class="card"><div class="card-h"><h3>${icon('store')} ร้านค้า</h3></div><div class="card-b">
        <div class="field"><label for="store">ชื่อร้าน (แสดงบนใบเสร็จ)</label><input class="input" id="store" maxlength="40" value="${esc(s.store_name)}"></div>
      </div></div>

      <div class="card"><div class="card-h"><h3>${icon('cash')} ราคาสินค้า</h3><span class="sub">บาท / ชิ้น</span></div><div class="card-b">
        <div class="grid g2" style="gap:10px 16px">${S.names.map((n, i) => `
          <div class="field"><label for="p${i}" class="row" style="gap:8px"><span class="serie" style="background:${PAL[i]}"></span>${esc(S.thaiOf(i))}</label>
            <div class="input-group"><span>฿</span><input class="input tnum" id="p${i}" data-price="${n}" inputmode="decimal" value="${s.prices[n] || ''}" placeholder="0"></div></div>`).join('')}
        </div></div></div>

      <div class="card"><div class="card-h"><h3>${icon('target')} การตรวจจับ</h3></div><div class="card-b stack" style="gap:16px">
        <div class="field"><label for="model">โมเดลที่ใช้งาน</label>
          <select class="input" id="model">${S.models.map(m => `<option ${m === s.active_model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
          <span class="hint">${ON ? 'เวอร์ชันออนไลน์มี 2 โมเดล รันในเบราว์เซอร์' : 'เทียบความแม่นของแต่ละโมเดลได้ที่ <a href="#/compare">หน้าเปรียบเทียบ</a>'}</span></div>
        <div class="field"><label>ความมั่นใจขั้นต่ำ (conf) <b class="tnum" id="confV">${s.conf}</b></label>
          <input type="range" id="conf" min="0.05" max="0.95" step="0.05" value="${s.conf}">
          <span class="hint">ต่ำ = เห็นมากขึ้นแต่นับเกินง่าย · สูง = มั่นใจกว่าแต่อาจนับขาด · แนะนำ 0.4–0.6</span></div>
        <div class="field"><label>การรวมกล่องซ้อน (iou) <b class="tnum" id="iouV">${s.iou}</b></label>
          <input type="range" id="iou" min="0.1" max="0.95" step="0.05" value="${s.iou}">
          <span class="hint">ต่ำ = รวมกล่องที่ทับกันเป็นชิ้นเดียว (กันนับซ้ำ) · สูง = แยกขนมที่ติดกันได้ดีกว่า · 0.5 นับถาดถูกมากที่สุดในการทดสอบ</span></div>
        <div class="toggle-row"><div><b>ล็อกภาพอัตโนมัติ</b><div class="small muted">กล้องสด: เมื่อจำนวนนิ่ง ~1 วินาที จะหยุดภาพให้เอง</div></div>
          <label class="switch"><input type="checkbox" id="auto" ${s.auto_capture ? 'checked' : ''}><span></span></label></div>
        <div class="toggle-row" style="padding-top:0"><div><b>เสียงตอบรับ</b><div class="small muted">ดังเมื่อสแกนเสร็จและชำระเงิน</div></div>
          <label class="switch"><input type="checkbox" id="sound" ${s.sound ? 'checked' : ''}><span></span></label></div>
      </div></div>

      ${ON ? '' : `<div class="card"><div class="card-h"><h3>${icon('db')} แบ่งชุดข้อมูลอัตโนมัติ</h3><span class="sub">ใช้ตอนจัดรูปจาก inbox แบบ "สุ่มตามสัดส่วน"</span></div><div class="card-b">
        <div class="grid g3" style="gap:10px">
          ${['train', 'val', 'test'].map((k, i) => `<div class="field"><label>${k}</label><div class="input-group"><input class="input tnum" data-split="${i}" inputmode="numeric" value="${s.split_ratio[i]}"><span>%</span></div></div>`).join('')}
        </div><div class="hint xs muted" style="margin-top:6px">รวมต้องได้ 100 · train อย่างน้อย 50%</div>
      </div></div>`}
    </div>

    <div class="stack sticky" style="gap:16px">
      ${ON ? `<div class="card"><div class="card-h"><h3>${icon('lock')} เวอร์ชันออนไลน์</h3></div><div class="card-b stack" style="gap:8px">
        <p class="small t2" style="margin:0">ใช้ได้แค่หน้าร้าน โมเดลรันในเบราว์เซอร์ ราคา การตั้งค่า และยอดขายเก็บไว้ในเบราว์เซอร์นี้เท่านั้น</p>
        <p class="small t2" style="margin:0">เทรนโมเดล ชุดข้อมูล ตีกล่อง เปรียบเทียบโมเดล และ Grad-CAM ต้องรันบนเครื่อง host:</p>
        <code class="small">python studio/server.py</code>
        <a class="small" href="https://github.com/Chanachol9923/SmartBakery" target="_blank" rel="noopener">github.com/Chanachol9923/SmartBakery</a>
      </div></div>` : `
      <div class="card"><div class="card-h"><h3>${icon('wifi')} ใช้งานจากมือถือ</h3></div><div class="card-b stack" style="gap:10px">
        ${S.lan.length ? `<p class="small t2" style="margin:0">เปิดลิงก์นี้บนมือถือที่ต่อ Wi-Fi เดียวกัน (มีรหัสในลิงก์ อย่าแชร์ออกนอกวง)</p>
          ${S.lan.map(u => `<div class="row"><code class="small grow" style="word-break:break-all">${esc(u)}</code><button class="icon-btn sm" data-copy="${esc(u)}" title="คัดลอก">${icon('copy')}</button></div>`).join('')}
          <p class="xs muted" style="margin:0">ถ้ามือถือเข้าไม่ได้ ให้เปิด port ใน PowerShell (Admin):</p>
          <div class="row"><code class="xs grow" style="word-break:break-all">New-NetFirewallRule -DisplayName "bakery studio" -Direction Inbound -LocalPort ${S.port} -Protocol TCP -Action Allow</code>
            <button class="icon-btn sm" data-copy='New-NetFirewallRule -DisplayName "bakery studio" -Direction Inbound -LocalPort ${S.port} -Protocol TCP -Action Allow'>${icon('copy')}</button></div>`
        : `<p class="small t2" style="margin:0">ตอนนี้เปิดให้ใช้เฉพาะเครื่องนี้ (${esc(conn)}) ถ้าจะใช้จากมือถือ ให้ปิด server แล้วเปิดใหม่ด้วย:</p>
          <div class="row"><code class="small grow">python studio/server.py --lan</code><button class="icon-btn sm" data-copy="python studio/server.py --lan">${icon('copy')}</button></div>`}
        <div class="note">${icon('camera')}<span class="small">มือถือผ่าน Wi-Fi ใช้ "ถ่ายรูป" ได้ แต่ "กล้องสด" เปิดได้เฉพาะบนเครื่องนี้ (เบราว์เซอร์อนุญาตกล้องสดเฉพาะ https หรือ localhost)</span></div>
      </div></div>
      <div class="card"><div class="card-h"><h3>${icon('cpu')} เครื่องที่รัน server</h3></div><div class="card-b">${hostCard(sys.host)}
        <div class="xs muted" style="margin-top:10px;word-break:break-all">โฟลเดอร์โปรเจกต์: ${esc(sys.host.root)}</div></div></div>`}
    </div>
  </div>`;

  let timer = null, patch = {};
  function queue(p) {
    Object.assign(patch, p);
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
  }
  async function flush() {
    const p = patch;
    patch = {};
    try {
      const r = await api('/api/settings', { json: p });
      S.settings = r.settings;
      toast('บันทึกแล้ว', 'good', 1200);
      if (p.store_name !== undefined || p.active_model) await S.load();
    } catch (e) { toast(e.message, 'bad'); }
  }

  $('#store').oninput = e => queue({ store_name: e.target.value.trim() });
  $$('[data-price]').forEach(inp => inp.oninput = () => {
    const v = parseFloat(inp.value);
    if (inp.value && (isNaN(v) || v < 0)) return inp.style.borderColor = 'var(--bad)';
    inp.style.borderColor = '';
    queue({ prices: { ...(patch.prices || {}), [inp.dataset.price]: v || 0 } });
  });
  $('#model').onchange = e => queue({ active_model: e.target.value });
  $('#conf').oninput = e => { $('#confV').textContent = e.target.value; queue({ conf: +e.target.value }); };
  $('#iou').oninput = e => { $('#iouV').textContent = e.target.value; queue({ iou: +e.target.value }); };
  $('#auto').onchange = e => queue({ auto_capture: e.target.checked });
  $('#sound').onchange = e => queue({ sound: e.target.checked });
  $$('[data-split]').forEach(inp => inp.oninput = () => {
    const r = $$('[data-split]').map(x => parseInt(x.value) || 0);
    const ok = r.reduce((a, b) => a + b, 0) === 100 && r[0] >= 50;
    $$('[data-split]').forEach(x => x.parentElement.style.borderColor = ok ? '' : 'var(--bad)');
    if (ok) queue({ split_ratio: r });
  });
  $$('[data-copy]').forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('คัดลอกแล้ว', 'good', 1200); }
    catch (e) { toast('คัดลอกไม่ได้ ลองเลือกข้อความเอง', 'bad'); }
  });
  return () => { if (Object.keys(patch).length) flush(); };
}
