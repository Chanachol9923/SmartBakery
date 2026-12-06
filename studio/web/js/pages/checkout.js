// Checkout: fix counts the model got wrong, add what it missed, take payment,
// print a receipt. Every sale is stored with what the model saw versus what
// was actually sold, which is how the sales page measures accuracy in the field.
import { $, $$, api, S, esc, icon, fmt, cart, toast, modal, sizeCanvas, fitSize, drawDetections, PAL, on, beep } from '../core.js';

export default async function checkout(view, params, { setTitle, setActions }) {
  setTitle('ขาย', 'ตรวจรายการ แก้จำนวนถ้าระบบนับผิด แล้วรับเงิน');
  let pay = 'cash', received = null;

  view.innerHTML = `
  <div class="grid g-side">
    <div class="stack">
      <div class="card">
        <div class="card-h"><h3>รายการในตะกร้า</h3><span class="sub" id="cnt"></span><span class="grow"></span>
          <button class="btn sm ghost danger" id="bClear">${icon('trash')} ล้าง</button></div>
        <div class="card-b" style="padding:8px 0 4px">
          <div id="trayRow" class="hidden" style="padding:0 18px 10px">
            <div class="row" style="align-items:flex-start;gap:14px">
              <div class="stage" style="width:120px;height:160px;flex:none;border-radius:10px"><div class="wrap"><img id="trayImg" alt=""><canvas class="ov" id="trayOv"></canvas></div></div>
              <div class="small t2" id="trayInfo"></div>
            </div>
          </div>
          <div id="lines"></div>
        </div>
      </div>
      <div class="card">
        <div class="card-h"><h3>เพิ่มสินค้าเอง</h3><span class="sub">แตะเพื่อเพิ่ม 1 ชิ้น · ใช้เมื่อระบบมองไม่เห็น</span></div>
        <div class="card-b"><div class="products" id="prods"></div></div>
      </div>
    </div>
    <div class="sticky">
      <div class="card">
        <div class="card-b stack" style="gap:14px">
          <div>
            <div class="total-row"><span class="t2">ยอดรวม</span><span class="xs muted" id="nItems"></span></div>
            <div class="big tnum" id="total" style="font-size:42px;font-weight:700;letter-spacing:-.02em;line-height:1.1">฿0</div>
          </div>
          <div class="note warn hidden" id="noPrice">${icon('alert')}<span>มีสินค้าที่ยังไม่ตั้งราคา <a href="#/settings">ตั้งราคา</a></span></div>
          <div>
            <div class="lbl" style="margin-bottom:6px">วิธีชำระ</div>
            <div class="paygrid">
              <button class="payopt on" data-pay="cash">${icon('cash')}เงินสด</button>
              <button class="payopt" data-pay="qr">${icon('qr')}QR พร้อมเพย์</button>
              <button class="payopt" data-pay="card">${icon('card')}บัตร</button>
            </div>
          </div>
          <div id="payBox"></div>
          <button class="btn go xl block" id="bPay" disabled>${icon('check')} ยืนยันการชำระเงิน</button>
          <a class="btn block" href="#/scan">${icon('scan')} สแกนถาดเพิ่ม</a>
        </div>
      </div>
    </div>
  </div>`;

  function renderLines() {
    const L = cart.lines.filter(l => l.qty > 0 || l.detected > 0);
    $('#cnt').textContent = cart.count() ? cart.count() + ' ชิ้น' : '';
    $('#lines').innerHTML = L.length ? L.map(l => {
      const pr = S.price(l.cls);
      const diff = l.detected && l.qty !== l.detected;
      const sub = !l.detected ? 'เพิ่มเอง' : diff ? `แก้จากที่ระบบนับได้ ${l.detected}` : 'ระบบนับ';
      return `<div class="line" style="grid-template-columns:12px minmax(0,1fr) auto auto">
        <span class="sw" style="background:${PAL[l.cls]}"></span>
        <div style="min-width:0"><div class="nm">${esc(S.thaiOf(l.cls))}</div>
          <div class="sub ${diff ? 'fix' : ''}">${pr ? fmt.money(pr) : '<span style="color:var(--warn)">ไม่มีราคา</span>'} · ${sub}</div></div>
        <div class="qty"><button data-d="-1" data-c="${l.cls}" aria-label="ลด">${icon('minus')}</button><b>${l.qty}</b><button data-d="1" data-c="${l.cls}" aria-label="เพิ่ม">${icon('plus')}</button></div>
        <b class="tnum" style="min-width:72px;text-align:right">${fmt.money(pr * l.qty)}</b></div>`;
    }).join('') : `<div class="empty"><div class="ic">${icon('cart')}</div><b>ตะกร้าว่าง</b><span>สแกนถาดขนม หรือแตะสินค้าด้านล่าง</span><a class="btn pri" href="#/scan">${icon('scan')} ไปสแกน</a></div>`;
    $$('#lines [data-d]').forEach(b => b.onclick = () => {
      const l = cart.line(+b.dataset.c);
      cart.set(l.cls, l.qty + +b.dataset.d);
    });

    const tray = !!cart.photo;
    $('#trayRow').classList.toggle('hidden', !tray);
    if (tray) {
      const img = $('#trayImg');
      img.onload = () => {
        const { w, h } = fitSize(120, 160, img.naturalWidth, img.naturalHeight);
        img.style.width = w + 'px'; img.style.height = h + 'px';
        drawDetections(sizeCanvas($('#trayOv'), w, h), w, h, cart.boxes || [], { names: () => '', conf: false });
      };
      if (img.getAttribute('src') !== cart.photo) img.src = cart.photo;
      const fixed = cart.lines.filter(l => l.detected && l.qty !== l.detected).length;
      $('#trayInfo').innerHTML = `ภาพถาดล่าสุด<br><b class="tnum">${(cart.boxes || []).length}</b> กล่องจาก ${esc((cart.model || '').replace('.pt', ''))}` +
        (cart.ms ? ` · ${Math.round(cart.ms)} ms` : '') + (fixed ? `<br><span style="color:var(--warn)">แก้ไข ${fixed} รายการ</span>` : '<br>ตรวจดูว่ารายการตรงกับภาพ');
    }
    renderTotal();
  }

  function renderProds() {
    $('#prods').innerHTML = S.names.map((n, i) => {
      const inCart = cart.lines.find(l => l.cls === i)?.qty || 0;
      return `<button class="prod" data-add="${i}"><span class="sw" style="background:${PAL[i]}"></span><b>${esc(S.thaiOf(i))}</b>
        <span class="pr">${S.price(i) ? fmt.money(S.price(i)) : 'ไม่มีราคา'}</span>${inCart ? `<span class="badge accent n">${inCart}</span>` : ''}</button>`;
    }).join('');
    $$('#prods [data-add]').forEach(b => b.onclick = () => {
      const l = cart.line(+b.dataset.add);
      cart.set(l.cls, l.qty + 1);
    });
  }

  function renderPay() {
    const total = cart.total();
    $$('.payopt').forEach(b => b.classList.toggle('on', b.dataset.pay === pay));
    const box = $('#payBox');
    if (pay === 'cash') {
      const bills = [20, 50, 100, 500, 1000].filter(v => v >= total * 0.2 || v === 1000);
      if (!box.querySelector('#cashIn')) {
        box.innerHTML = `<div class="field"><label for="cashIn">รับเงินมา</label>
          <div class="input-group"><span>฿</span><input class="input tnum" id="cashIn" inputmode="decimal" placeholder="0" style="font-size:18px;height:46px"></div></div>
          <div class="bills" id="bills" style="margin-top:8px"></div>
          <div class="total-row" style="margin-top:10px"><span class="t2">เงินทอน</span><b class="tnum" id="change" style="font-size:22px">–</b></div>`;
        $('#cashIn').oninput = e => { received = parseFloat(e.target.value) || null; renderTotal(); };
      }
      $('#bills').innerHTML = `<button data-b="${total}">พอดี</button>` + bills.slice(0, 7).map(v => `<button data-b="${v}">${v}</button>`).join('');
      $$('#bills [data-b]').forEach(b => b.onclick = () => { received = +b.dataset.b; $('#cashIn').value = received; renderTotal(); });
    } else if (pay === 'qr') {
      box.innerHTML = `<div class="stack" style="justify-items:center;gap:6px">${fakeQR()}<div class="small t2">ให้ลูกค้าสแกนจ่าย ${fmt.money(total)}</div>
        <div class="xs muted">QR จำลองสำหรับเดโม ใช้จ่ายจริงไม่ได้</div></div>`;
    } else {
      box.innerHTML = `<div class="note">${icon('card')}<span>ให้ลูกค้าแตะ/เสียบบัตรที่เครื่องรูดบัตร แล้วกดยืนยัน (จำลอง)</span></div>`;
    }
  }

  function renderTotal() {
    const total = cart.total();
    $('#total').textContent = fmt.money(total);
    $('#nItems').textContent = cart.count() ? cart.count() + ' ชิ้น' : '';
    const unpriced = cart.lines.some(l => l.qty > 0 && !S.price(l.cls));
    $('#noPrice').classList.toggle('hidden', !unpriced);
    let ok = cart.count() > 0 && !unpriced;
    if (pay === 'cash') {
      const ch = received == null ? null : received - total;
      const el = $('#change');
      if (el) {
        el.textContent = ch == null ? '–' : ch < 0 ? 'ขาด ' + fmt.money(-ch) : fmt.money(ch);
        el.style.color = ch != null && ch < 0 ? 'var(--bad)' : '';
      }
      ok = ok && received != null && received >= total;
    }
    $('#bPay').disabled = !ok;
  }

  function fakeQR() {
    // decorative only: a seeded pattern with the three finder squares
    let seed = Math.round(cart.total() * 100) + 7, s = '';
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    const N = 25, c = 6;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const f = (x < 8 && y < 8) || (x > N - 9 && y < 8) || (x < 8 && y > N - 9);
      if (!f && rnd() > 0.52) s += `<rect x="${x * c}" y="${y * c}" width="${c}" height="${c}"/>`;
    }
    const finder = (x, y) => `<rect x="${x * c}" y="${y * c}" width="${7 * c}" height="${7 * c}" fill="none" stroke="#111" stroke-width="${c}" transform="translate(${c / 2},${c / 2}) scale(.857)"/><rect x="${(x + 2) * c}" y="${(y + 2) * c}" width="${3 * c}" height="${3 * c}"/>`;
    return `<svg viewBox="-6 -6 ${N * c + 12} ${N * c + 12}" width="168" height="168" style="background:#fff;border-radius:10px;padding:2px" fill="#111">${s}${finder(0, 0)}${finder(N - 7, 0)}${finder(0, N - 7)}</svg>`;
  }

  async function confirmPay() {
    const total = cart.total();
    const lines = cart.lines.filter(l => l.qty > 0 || l.detected > 0).map(l => ({ cls: l.cls, name: S.names[l.cls], qty: l.qty, detected: l.detected }));
    const sold = cart.lines.filter(l => l.qty > 0).map(l => ({ ...l }));
    $('#bPay').disabled = true;
    let r;
    try {
      r = await api('/api/sales', { json: { items: lines, payment: pay, cash: pay === 'cash' ? received : total, model: cart.model } });
    } catch (e) { toast(e.message, 'bad'); renderTotal(); return; }
    if (S.settings.sound) beep(true);
    const now = new Date();
    const payName = { cash: 'เงินสด', qr: 'QR พร้อมเพย์', card: 'บัตร' }[pay];
    const m = modal({
      title: 'ชำระเงินเรียบร้อย', sticky: true,
      body: `<div class="receipt" id="rcpt">
        <h4>${esc(S.settings.store_name)}</h4><div class="c">ใบเสร็จรับเงิน (จำลอง) · Smart Checkout</div>
        <div class="c">เลขที่ #${String(r.id).padStart(5, '0')} · ${now.toLocaleString('th-TH')}</div>
        <table>${sold.map(l => `<tr><td>${esc(S.thaiOf(l.cls))} × ${l.qty}</td><td class="r">${fmt.n(S.price(l.cls) * l.qty)}</td></tr>`).join('')}
        <tr><td class="tot">รวม ${sold.reduce((a, l) => a + l.qty, 0)} ชิ้น</td><td class="r tot">${fmt.money(r.total)}</td></tr>
        <tr><td>${payName}</td><td class="r">${fmt.n(pay === 'cash' ? received : r.total)}</td></tr>
        ${pay === 'cash' ? `<tr><td>เงินทอน</td><td class="r">${fmt.n(received - r.total)}</td></tr>` : ''}</table>
        <div class="ok">ขอบคุณที่อุดหนุน</div></div>`,
      actions: [{ label: icon('printer') + ' พิมพ์', cls: 'ghost', onClick: () => { print(); return false; } },
                { label: 'ลูกค้าคนถัดไป ' + icon('arrowR'), cls: 'pri', onClick: () => { cart.clear(); location.hash = '#/scan'; } }],
    });
    m.el.querySelector('.modal-f .pri').focus();
  }

  $$('.payopt').forEach(b => b.onclick = () => { pay = b.dataset.pay; $('#payBox').innerHTML = ''; renderPay(); renderTotal(); });
  $('#bPay').onclick = confirmPay;
  $('#bClear').onclick = () => { if (cart.count() || cart.lines.length) { cart.clear(); toast('ล้างตะกร้าแล้ว'); } };
  const onKey = e => {
    if (document.querySelector('.modal-bg')) return;
    if (e.key === 'Enter' && !$('#bPay').disabled && e.target.tagName !== 'BUTTON') confirmPay();
  };
  document.addEventListener('keydown', onKey);
  const off = on('cart', () => { renderLines(); renderProds(); renderPay(); renderTotal(); });

  renderLines(); renderProds(); renderPay(); renderTotal();
  return () => { off(); document.removeEventListener('keydown', onKey); };
}
