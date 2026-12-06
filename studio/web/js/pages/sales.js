// Sales: revenue, orders, best sellers, busy hours, and how often the cashier
// had to correct the model - the real-world accuracy figure.
import { $, $$, api, S, esc, icon, fmt, toast, confirmBox, download, PAL, isStatic } from '../core.js';
import { barChart, hbars } from '../charts.js';

const PAY = { cash: 'เงินสด', qr: 'QR', card: 'บัตร' };

export default async function sales(view, params, { setTitle, setActions }) {
  setTitle('ยอดขาย', 'ยอดขาย สินค้าขายดี และความแม่นยำของระบบหน้างานจริง');
  let days = +(params.days || 7), demo = true;
  const stops = [];

  setActions(`<a class="btn sm" href="/api/sales/export.csv" download id="bCsv">${icon('download')}<span class="lbl-t">ส่งออก CSV</span></a>`);
  if (isStatic()) $('#bCsv').onclick = async e => {
    e.preventDefault();
    const { salesCsv } = await import('../static.js');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([await salesCsv()], { type: 'text/csv' }));
    a.download = 'sales.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  async function load() {
    stops.splice(0).forEach(f => f());
    const d = await api(`/api/sales/stats?days=${days}&demo=${demo ? 1 : 0}`);
    const rangeTxt = { 1: 'วันนี้', 7: '7 วัน', 30: '30 วัน', 0: 'ทั้งหมด' }[days];
    view.innerHTML = `
      <div class="row wrap between" style="margin:6px 0 16px">
        <div class="seg lg" id="range">${[[1, 'วันนี้'], [7, '7 วัน'], [30, '30 วัน'], [0, 'ทั้งหมด']].map(([v, t]) =>
          `<button data-d="${v}" class="${v === days ? 'on' : ''}">${t}</button>`).join('')}</div>
        <label class="row small t2" style="gap:8px">${d.demo_orders ? `<span class="switch"><input type="checkbox" id="demo" ${demo ? 'checked' : ''}><span></span></span> รวมข้อมูลตัวอย่าง (${fmt.n0(d.demo_orders)} บิล)` : ''}</label>
      </div>
      ${!d.all_orders ? emptyState() : `
      <div class="grid g4">
        ${kpi('ยอดขาย', fmt.money0(d.revenue), rangeTxt, 'cash')}
        ${kpi('จำนวนบิล', fmt.n0(d.orders), d.items ? fmt.n0(d.items) + ' ชิ้น' : '', 'receipt')}
        ${kpi('เฉลี่ยต่อบิล', fmt.money(d.avg), d.orders ? (d.items / d.orders).toFixed(1) + ' ชิ้น/บิล' : '', 'cart')}
        ${kpi('ระบบนับถูกทั้งบิล', d.field_acc == null ? '–' : fmt.pct(d.field_acc),
              d.scanned ? `แก้ไข ${d.corrected} จาก ${d.scanned} บิลที่สแกน` : 'ยังไม่มีบิลที่สแกน', 'target')}
      </div>
      <div class="grid g-side" style="margin-top:16px">
        <div class="card"><div class="card-h"><h3>ยอดขายรายวัน</h3><span class="sub">บาท</span></div><div class="card-b"><div id="cDaily"></div></div></div>
        <div class="card"><div class="card-h"><h3>ช่วงเวลาขายดี</h3><span class="sub">จำนวนบิลตามชั่วโมง</span></div><div class="card-b"><div id="cHour"></div></div></div>
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><div class="card-h"><h3>สินค้าขายดี</h3><span class="sub">ตามยอดเงิน</span></div><div class="card-b" id="prodBars"></div></div>
        <div class="card"><div class="card-h"><h3>ระบบพลาดตรงไหน</h3><span class="sub">จากบิลที่สแกน: คนต้องแก้จำนวน</span></div><div class="card-b" id="miss"></div></div>
      </div>
      <div class="card" style="margin-top:16px"><div class="card-h"><h3>บิลล่าสุด</h3><span class="sub">${d.recent.length} รายการ</span></div>
        <div class="card-b tbl-wrap" style="padding-top:6px">${recentTable(d.recent)}</div></div>
      `}
      <div class="row wrap" style="margin-top:20px;gap:8px">
        <button class="btn sm" id="bDemo">${icon('wand')} สร้างข้อมูลตัวอย่าง 30 วัน</button>
        ${d.demo_orders ? `<button class="btn sm danger" id="bClearDemo">${icon('trash')} ลบข้อมูลตัวอย่าง</button>` : ''}
        <span class="xs muted">ข้อมูลตัวอย่างใช้ทดลองหน้าสถิติ แยกจากยอดขายจริงและลบทิ้งได้</span>
      </div>`;

    $$('#range [data-d]').forEach(b => b.onclick = () => { days = +b.dataset.d; load(); });
    $('#demo')?.addEventListener('change', e => { demo = e.target.checked; load(); });
    $('#bDemo').onclick = async e => {
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = icon('wand') + ' กำลังสร้าง…';
      const r = await api('/api/sales/demo', { json: { days: 30 } });
      toast(`เพิ่มบิลตัวอย่าง ${r.added} บิล`, 'good');
      load();
    };
    $('#bClearDemo')?.addEventListener('click', async () => {
      if (!await confirmBox('ลบข้อมูลตัวอย่าง', `ลบบิลตัวอย่าง ${d.demo_orders} บิล ยอดขายจริงจะไม่ถูกลบ`, 'ลบ', true)) return;
      await api('/api/sales/clear_demo', { json: {} });
      toast('ลบข้อมูลตัวอย่างแล้ว');
      load();
    });
    if (!d.all_orders) return;

    const short = s => { const [, m, dd] = s.split('-'); return +dd + '/' + +m; };
    stops.push(barChart($('#cDaily'), {
      height: 230, fmt: v => fmt.money0(v), yFmt: v => v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : fmt.n0(v),
      data: d.daily.map(x => ({ label: x.d, short: short(x.d), value: x.rev,
        tip: `<b>${new Date(x.d).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' })}</b>${fmt.money(x.rev)} · ${x.n} บิล` })),
    }));
    const hrs = d.hourly.filter(x => x.h >= 6 && x.h <= 21);
    stops.push(barChart($('#cHour'), {
      height: 230, fmt: v => fmt.n0(v) + ' บิล', yFmt: v => fmt.n0(v), xEvery: 3,
      data: hrs.map(x => ({ label: x.h + ':00', short: x.h, value: x.n, tip: `<b>${x.h}:00–${x.h}:59</b>${x.n} บิล · ${fmt.money0(x.rev)}` })),
    }));

    const prods = d.products;
    $('#prodBars').innerHTML = prods.length ? hbars(prods.map(p => ({
      label: S.label(p.name), value: p.rev, text: fmt.money0(p.rev) + ' · ' + p.qty + ' ชิ้น',
    }))) : '<div class="muted small">ไม่มีข้อมูล</div>';

    const miss = prods.filter(p => p.scanned_qty).map(p => ({ ...p, err: (p.missed + p.extra) / p.scanned_qty }))
      .sort((a, b) => b.err - a.err);
    $('#miss').innerHTML = miss.length ? `<table class="tbl"><thead><tr><th>สินค้า</th><th class="r">นับขาด</th><th class="r">นับเกิน</th><th class="r">ผิดต่อชิ้น</th></tr></thead><tbody>` +
      miss.map(p => `<tr><td><span class="serie" style="background:${S.colorOf(p.name)}"></span>${esc(S.label(p.name))}</td><td class="r">${p.missed}</td><td class="r">${p.extra}</td>
        <td class="r"><span class="badge ${p.err > 0.08 ? 'bad' : p.err > 0.03 ? 'warn' : 'good'}">${fmt.pct(p.err)}</span></td></tr>`).join('') + '</tbody></table>' +
      `<p class="xs muted" style="margin:10px 0 0">สินค้าที่ผิดบ่อยควรถ่ายรูปเพิ่มในชุดข้อมูล (โดยเฉพาะถาดที่ขนมติด/ซ้อนกัน) แล้วเทรนใหม่</p>`
      : '<div class="muted small">ยังไม่มีบิลที่มาจากการสแกน</div>';

    $$('[data-order]').forEach(tr => tr.onclick = () => {
      const nx = tr.nextElementSibling;
      nx.classList.toggle('hidden');
    });
  }

  function kpi(k, v, d, ic) {
    return `<div class="card kpi"><span class="k">${icon(ic)}${esc(k)}</span><span class="v">${v}</span><span class="d">${esc(d)}</span></div>`;
  }

  function recentTable(rows) {
    if (!rows.length) return '<div class="muted small">ไม่มีบิลในช่วงนี้</div>';
    return `<table class="tbl"><thead><tr><th>เลขที่</th><th>เวลา</th><th class="r">ชิ้น</th><th>ชำระ</th><th>ระบบ</th><th class="r">ยอด</th></tr></thead><tbody>` +
      rows.map(r => `<tr data-order="${r.id}" style="cursor:pointer"><td class="tnum">#${String(r.id).padStart(5, '0')}${r.demo ? ' <span class="badge">ตัวอย่าง</span>' : ''}</td>
        <td class="tnum small">${esc(r.ts.slice(5, 16).replace('-', '/'))}</td><td class="r">${r.n_items}</td><td>${PAY[r.payment] || r.payment}</td>
        <td>${!r.scanned ? '<span class="badge">กรอกเอง</span>' : r.corrected ? '<span class="badge warn">มีแก้ไข</span>' : '<span class="badge good">ถูกต้อง</span>'}</td>
        <td class="r"><b>${fmt.money(r.total)}</b></td></tr>
        <tr class="hidden"><td colspan="6" style="background:var(--surface-2)"><div class="small">${r.items.map(i =>
          `${esc(S.label(i.name))} × ${i.qty}${r.scanned && i.detected !== i.qty ? ` <span style="color:var(--warn)">(ระบบนับ ${i.detected})</span>` : ''} — ${fmt.money(i.qty * i.price)}`).join('<br>')}</div></td></tr>`).join('') +
      '</tbody></table>';
  }

  function emptyState() {
    return `<div class="card"><div class="empty"><div class="ic">${icon('chart')}</div><b>ยังไม่มียอดขาย</b>
      <span>ขายผ่านหน้า "สแกนสินค้า" → "ชำระเงิน" แล้วสถิติจะขึ้นที่นี่<br>หรือกดสร้างข้อมูลตัวอย่างด้านล่างเพื่อดูหน้าตา</span>
      <a class="btn pri" href="#/scan">${icon('scan')} เริ่มขาย</a></div></div>`;
  }

  await load();
  return () => stops.forEach(f => f());
}
