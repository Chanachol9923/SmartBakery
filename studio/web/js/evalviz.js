// Pieces of an evaluation shared by the model page and the compare page:
// the confusion matrix heatmap and the per-class table.
import { esc, S } from './core.js';
import { showTip, hideTip } from './charts.js';

// cm: (nc+1)x(nc+1) counts, rows = true class, cols = predicted, last = background.
// norm: each row as a share of that true class (recall view) instead of counts.
export function confusion(el, cm, names, { norm = true, compact = false } = {}) {
  const n = cm.length;
  const lab = i => i === n - 1 ? 'พื้นหลัง (ไม่มีขนม)' : `${i} · ${S.label(names[i])}`;
  const short = i => i === n - 1 ? 'BG' : String(i);
  const rowSum = cm.map(r => r.reduce((a, b) => a + b, 0));
  const val = (i, j) => norm ? (rowSum[i] ? cm[i][j] / rowSum[i] : 0) : cm[i][j];
  let maxD = 0, maxO = 0;
  cm.forEach((r, i) => r.forEach((_, j) => { const v = val(i, j); if (i === j) maxD = Math.max(maxD, v); else maxO = Math.max(maxO, v); }));
  const cell = (i, j) => {
    const v = val(i, j), c = cm[i][j];
    if (!c) return `<i class="cm-c z" data-i="${i}" data-j="${j}"></i>`;
    const diag = i === j;
    const k = diag ? v / (maxD || 1) : Math.max(.25, v / (maxO || 1));
    const pct = Math.round(14 + 86 * k);
    const txt = norm ? (v >= .995 ? '1' : v.toFixed(2).replace(/^0/, '')) : c;
    return `<i class="cm-c ${diag ? 'd' : 'o'}" data-i="${i}" data-j="${j}" style="background:color-mix(in oklab, ${diag ? 'var(--s1)' : 'var(--s2)'} ${pct}%, var(--surface-2));color:${pct > 58 ? '#fff' : 'var(--text)'}">${compact && n > 13 ? '' : txt}</i>`;
  };
  el.innerHTML = `<div class="cm-wrap"><div class="cm ${compact ? 'compact' : ''}" style="--n:${n}">
      <span class="cm-ax y">ค่าจริง ↓</span><span class="cm-ax x">โมเดลทายว่า →</span>
      <span></span>${cm.map((_, j) => `<b class="cm-h" title="${esc(lab(j))}">${short(j)}</b>`).join('')}
      ${cm.map((r, i) => `<b class="cm-r" title="${esc(lab(i))}">${compact ? short(i) : esc(lab(i))}</b>${r.map((_, j) => cell(i, j)).join('')}`).join('')}
    </div></div>`;
  el.querySelectorAll('.cm-c').forEach(c => {
    const i = +c.dataset.i, j = +c.dataset.j;
    c.onmousemove = e => {
      const k = cm[i][j];
      const what = i === j ? 'ทายถูก' : i === n - 1 ? 'ทายว่ามีขนม แต่จริงๆ ไม่มี (นับเกิน)' : j === n - 1 ? 'มีขนมแต่โมเดลไม่เห็น (นับขาด)' : 'ทายผิดชนิด';
      showTip(e, `<b>${esc(what)}</b><div class="tr"><span>จริง</span><b>${esc(lab(i))}</b></div><div class="tr"><span>ทาย</span><b>${esc(lab(j))}</b></div>
        <div class="tr"><span>จำนวนกล่อง</span><b>${k}${rowSum[i] ? ` (${Math.round(100 * k / rowSum[i])}% ของแถว)` : ''}</b></div>`);
    };
    c.onmouseleave = hideTip;
  });
}

// The worst mix-ups (off-diagonal), for a one-line summary.
export function topConfusions(cm, names, k = 3) {
  const n = cm.length, out = [];
  cm.forEach((r, i) => r.forEach((v, j) => { if (i !== j && v) out.push({ i, j, v }); }));
  const lab = i => i === n - 1 ? 'พื้นหลัง' : S.label(names[i]);
  return out.sort((a, b) => b.v - a.v).slice(0, k).map(o => ({ ...o, from: lab(o.i), to: lab(o.j) }));
}

const f3 = v => v == null ? '<span class="muted">–</span>' : (+v).toFixed(3);
const bar = (v, c = 'var(--s1)') => v == null ? '' : `<span class="mbar"><i style="width:${Math.round(v * 100)}%;background:${c}"></i></span>`;

export function perClassTable(e) {
  const names = e.names || Object.keys(e.per_class || {});
  const rows = names.map((n, i) => ({ n, i, ...(e.per_class?.[n] || {}) }));
  const has = rows.some(r => r.support != null);
  return `<div class="tbl-wrap"><table class="tbl pc"><thead><tr><th>#</th><th>สินค้า</th>
    ${has ? '<th class="r" title="จำนวนกล่องจริงในชุดนี้">กล่อง</th><th class="r" title="ทายถูก">TP</th><th class="r" title="ทายเกิน/ผิดชนิด">FP</th><th class="r" title="ไม่เห็น/ทายเป็นอย่างอื่น">FN</th><th>Precision</th><th>Recall</th>' : ''}
    <th>AP50</th><th>AP50-95</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="${r.ap != null && r.ap < .7 ? 'weak' : ''}"><td class="muted">${r.i}</td><td><b>${esc(S.label(r.n))}</b><div class="xs muted">${esc(r.n)}</div></td>
      ${has ? `<td class="r">${r.support ?? '–'}</td><td class="r">${r.tp ?? '–'}</td><td class="r ${r.fp ? 'warn' : ''}">${r.fp ?? '–'}</td><td class="r ${r.fn ? 'warn' : ''}">${r.fn ?? '–'}</td>
      <td>${bar(r.precision)}${f3(r.precision)}</td><td>${bar(r.recall)}${f3(r.recall)}</td>` : ''}
      <td>${bar(r.ap50, 'var(--s3)')}${f3(r.ap50)}</td><td>${bar(r.ap, 'var(--s3)')}${f3(r.ap)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="xs muted" style="padding:6px 2px">Precision/Recall คิดที่ conf ${e.conf} · iou ${e.iou} (ค่าที่ร้านใช้จริง) · AP คิดทุกระดับ conf · แถวสีจาง = AP50-95 ต่ำกว่า 0.7 ควรเพิ่มรูป</div>`;
}

// Best F1 and its confidence, from the F1-confidence curve.
export function bestConf(e) {
  const c = e.curves?.f1;
  if (!c?.x?.length) return null;
  let bi = 0;
  c.mean.forEach((v, i) => { if (v > c.mean[bi]) bi = i; });
  return { conf: c.x[bi], f1: c.mean[bi] };
}
