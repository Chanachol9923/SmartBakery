// The product (class) list of a dataset: an inline editor used when creating a
// dataset, and a dialog reachable from the data page, the label page and the
// prep strip, so the shop can name its products before labelling starts.
// Each row can show real cut-outs of that id, which is how you find out what
// "class 3" of an export from another tool actually is.
import { api, esc, icon, toast, modal, confirmBox, PAL, S, emit } from './core.js';

export const TEMPLATE = [['zebra_croissant', 'ซีบร้าครัวซองต์'], ['chocolate_messy', 'ช็อกโกแลตเมสซี่'],
  ['cream_cheese_garlic_bread', 'ขนมปังกระเทียมครีมชีส'], ['cheese_wiener_roll', 'ขนมปังชีสเวียนเนอร์โรล'],
  ['orange_sweet_potato_bun', 'ขนมปังมันเทศสีส้ม'], ['chocolate_snack', 'ช็อกโกแลตสแน็ค'],
  ['yamazaki_waffle', 'ยามาซากิวาฟเฟิล'], ['dorayaki', 'โดรายากิไส้ถั่วแดง'],
  ['sweet_potato_bread', 'ขนมปังมันเทศ'], ['five_beans_bun', 'ขนมปังถั่วห้าชนิด']];

const isPh = c => /^class_\d+$/.test(c.name) && (c.label === c.name || c.label.startsWith('ยังไม่ตั้งชื่อ'));

// rows: [{name, label}] - name is the code the model stores, label is what the shop sees
export function classEditor(box, rows, { locked = false, usage = null, onRemove = null, crops = null } = {}) {
  const draw = () => {
    box.innerHTML = `<div class="cls-ed ${crops ? 'with-crops' : ''}">${rows.map((c, i) => `
      <div class="cls-row ${isPh(c) ? 'ph' : ''}" data-i="${i}">
        <span class="sw" style="background:${PAL[i % PAL.length]}"></span><span class="k tnum">${i}</span>
        ${crops ? `<img class="crop" loading="lazy" src="${crops}/${i}.jpg?v=${usage?.[i] ?? 0}" alt="ตัวอย่างรหัส ${i}" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'crop none',textContent:'ยังไม่มีกล่อง'}))">` : ''}
        <input class="input" data-f="label" value="${esc(isPh(c) ? '' : c.label)}" placeholder="${isPh(c) ? 'ตั้งชื่อขนมชนิดนี้ (ดูรูป)' : 'ชื่อสินค้า เช่น ครัวซองต์เนยสด'}" aria-label="ชื่อสินค้ารหัส ${i}">
        <input class="input code" data-f="name" value="${esc(c.name)}" placeholder="รหัส (อัตโนมัติ)" ${locked && c.name ? 'disabled' : ''} aria-label="รหัสสินค้า ${i}" title="รหัสภาษาอังกฤษที่โมเดลใช้ (a-z 0-9 _ -) เว้นว่างได้">
        ${usage ? `<span class="xs muted tnum u">${usage[i] ?? 0} กล่อง</span>` : ''}
        <button type="button" class="icon-btn sm" data-rm="${i}" aria-label="ลบ" title="${locked ? 'ชุดนี้ล็อกรายการไว้' : 'ลบสินค้านี้'}" ${locked && c.name ? 'disabled' : ''}>${icon('x')}</button>
      </div>`).join('')}
      ${rows.length ? '' : '<div class="small muted" style="padding:6px 2px">ยังไม่มีสินค้า</div>'}</div>
      <div class="row wrap" style="gap:8px;margin-top:8px">
        <button type="button" class="btn sm" data-add>${icon('plus')} เพิ่มสินค้า</button>
        ${!rows.length ? `<button type="button" class="btn sm ghost" data-tpl>ใช้รายการขนม 10 ชนิดเดิม</button>` : ''}
      </div>`;
    box.querySelectorAll('input').forEach(inp => {
      inp.oninput = () => {
        const r = rows[+inp.closest('.cls-row').dataset.i];
        r[inp.dataset.f] = inp.value;
        // naming a placeholder: its code class_N should follow the new name
        if (inp.dataset.f === 'label' && /^class_\d+$/.test(r.name) && !locked) { r._auto = true; }
      };
      inp.onkeydown = e => {
        if (e.key === 'Enter' && inp.dataset.f === 'label') {
          e.preventDefault();
          const i = +inp.closest('.cls-row').dataset.i;
          if (i === rows.length - 1 && inp.value.trim()) { rows.push({ name: '', label: '' }); draw(); box.querySelector(`[data-i="${i + 1}"] input`).focus(); }
          else box.querySelector(`[data-i="${i + 1}"] input[data-f=label]`)?.focus();
        }
      };
    });
    box.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
      const i = +b.dataset.rm;
      if (onRemove && rows[i].name && usage && i < usage.length) { if (await onRemove(i)) draw(); return; }
      rows.splice(i, 1); draw();
    });
    box.querySelector('[data-add]').onclick = () => { rows.push({ name: '', label: '' }); draw(); box.querySelector(`[data-i="${rows.length - 1}"] input`).focus(); };
    box.querySelector('[data-tpl]')?.addEventListener('click', () => {
      rows.splice(0, rows.length, ...TEMPLATE.map(([name, label]) => ({ name, label }))); draw();
    });
  };
  draw();
  return { redraw: draw };
}

// what gets saved: placeholders that were given a name lose their class_N code
// (the server makes a code from the name, or item_N for Thai names)
export function cleanRows(rows, keepCount = 0) {
  return rows.filter((r, i) => i < keepCount || r.label.trim() || r.name.trim()).map(r => ({
    name: r._auto && r.label.trim() && !isPh({ ...r, label: r.label }) ? '' : r.name,
    label: r.label.trim() || (r.name.startsWith('class_') ? 'ยังไม่ตั้งชื่อ #' + r.name.slice(6) : r.name),
  }));
}

export async function openClassEditor(ds, { onSaved } = {}) {
  let C = await api(`/api/datasets/${ds}/classes`);
  const rows = C.classes.map(c => ({ ...c }));
  // label files that use ids past the list: offer the missing rows up front
  for (let i = rows.length; i <= C.max_cls; i++) rows.push({ name: 'class_' + i, label: 'ยังไม่ตั้งชื่อ #' + i });
  const missing = C.max_cls >= C.classes.length;
  const wrap = document.createElement('div');
  wrap.innerHTML = `<p class="small t2" style="margin-top:0">ตั้งชื่อขนมทุกชนิดก่อนเริ่มตีกล่อง — <b>ลำดับ (0, 1, 2 …) ต้องตรงกับรหัสใน label</b> รูปตัวอย่างข้างชื่อตัดมาจากกล่องจริงของรหัสนั้น ใช้ดูว่าเป็นขนมอะไร
    ${C.locked ? `<br><span style="color:var(--warn)">${esc(ds)} เป็นชุดหลักของทีม แก้ได้แค่ชื่อที่แสดง</span>` : ''}</p>
    ${missing ? `<div class="note warn" style="margin-bottom:10px">${icon('alert')}<span>label ในชุดนี้ใช้รหัสถึง ${C.max_cls} แต่ตั้งไว้แค่ ${C.classes.length} ชนิด — เพิ่มแถวที่ขาดให้แล้ว ตั้งชื่อแล้วกดบันทึก</span></div>` : ''}
    <div id="ce"></div>`;
  const ed = classEditor(wrap.querySelector('#ce'), rows, {
    locked: C.locked, usage: C.usage, crops: `/api/datasets/${encodeURIComponent(ds)}/crops`,
    onRemove: async i => {
      const n = C.usage[i] || 0;
      if (!await confirmBox('ลบ "' + esc(rows[i].label || rows[i].name) + '"', n
        ? `จะลบกล่องของสินค้านี้ <b>${n} กล่อง</b> ออกจากทุกภาพ และเลื่อนรหัสของสินค้าที่อยู่ถัดไป ย้อนกลับไม่ได้`
        : 'ยังไม่มีกล่องของสินค้านี้ ลบได้เลย', 'ลบ', true)) return false;
      C = await api(`/api/datasets/${ds}/classes`, { json: { remove: i } });
      rows.splice(0, rows.length, ...C.classes.map(c => ({ ...c })));
      toast('ลบแล้ว', 'good');
      return true;
    },
  });
  modal({
    title: 'ชนิดขนมใน ' + ds, wide: true, body: wrap, sticky: true,
    actions: [{ label: 'ปิด', cls: 'ghost' }, {
      label: 'บันทึก', cls: 'pri', onClick: async () => {
        await api(`/api/datasets/${ds}/classes`, { json: { classes: cleanRows(rows, C.classes.length) } });
        toast('บันทึกชนิดขนมแล้ว', 'good');
        await S.load();
        emit('prep-refresh');
        onSaved?.();
      },
    }],
  });
  ed.redraw();
}
