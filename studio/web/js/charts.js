// Small SVG charts - bars, grouped bars, lines - with hover tooltips.
// They re-render on resize, read colours from CSS tokens, and keep text in
// text colours (series colour only on the marks).
import { esc } from './core.js';

let tipEl = null;
function tip() {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.style.opacity = 0; document.body.appendChild(tipEl); }
  return tipEl;
}
export function showTip(e, html) {
  const t = tip();
  t.innerHTML = html;
  t.style.opacity = 1;
  const r = t.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY - r.height - 10;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y < 8) y = e.clientY + 16;
  t.style.left = x + 'px';
  t.style.top = y + 'px';
}
export function hideTip() { if (tipEl) tipEl.style.opacity = 0; }

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

// bar with 4px rounded top, square at the baseline
function barPath(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function mount(el, draw) {
  el.classList.add('chart');
  let w = 0;
  const run = () => {
    const nw = el.clientWidth;
    if (nw && nw !== w) { w = nw; el.innerHTML = draw(w); wire(el); }
  };
  const ro = new ResizeObserver(run);
  ro.observe(el);
  run();
  return () => ro.disconnect();
}

function wire(el) {
  el.querySelectorAll('[data-tip]').forEach(m => {
    m.addEventListener('mousemove', e => showTip(e, m.dataset.tip));
    m.addEventListener('mouseleave', hideTip);
  });
}

/* single-series vertical bars: data [{label, value, tip}] */
export function barChart(el, o) {
  const H = o.height || 220, pad = { l: 44, r: 8, t: 12, b: 28 };
  return mount(el, W => {
    const d = o.data, n = d.length || 1;
    const max = niceMax(Math.max(...d.map(x => x.value), 0) * 1.05);
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const step = iw / n, bw = Math.max(2, Math.min(42, step - Math.max(2, step * 0.28)));
    const fm = o.fmt || (v => v);
    let s = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${esc(o.title || '')}">`;
    for (let k = 0; k <= 4; k++) {
      const y = pad.t + ih - ih * k / 4;
      s += `<line class="${k ? 'grid-l' : 'base-l'}" x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}"/>`;
      s += `<text class="ax" x="${pad.l - 8}" y="${y + 4}" text-anchor="end">${esc(o.yFmt ? o.yFmt(max * k / 4) : fm(max * k / 4))}</text>`;
    }
    const every = o.xEvery || Math.ceil(n / Math.max(1, Math.floor(iw / 46)));
    d.forEach((x, i) => {
      const h = ih * x.value / max, bx = pad.l + i * step + (step - bw) / 2, by = pad.t + ih - h;
      s += `<path d="${barPath(bx, by, bw, h)}" fill="${x.color || o.color || 'var(--bar)'}"/>`;
      s += `<rect x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${ih}" fill="transparent" data-tip="${esc(x.tip || '<b>' + esc(x.label) + '</b>' + esc(fm(x.value)))}"/>`;
      if (i % every === 0) s += `<text class="ax" x="${bx + bw / 2}" y="${H - 8}" text-anchor="middle">${esc(x.short ?? x.label)}</text>`;
    });
    return s + '</svg>';
  });
}

/* grouped vertical bars: groups [label], series [{name, color, values}] */
export function groupedBars(el, o) {
  const H = o.height || 240, pad = { l: 44, r: 8, t: 12, b: o.rotate ? 70 : 30 };
  return mount(el, W => {
    const G = o.groups.length, S = o.series.length;
    const max = o.max || niceMax(Math.max(...o.series.flatMap(s => s.values.map(v => v || 0)), 0) * 1.05);
    const min = o.min || 0;
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const step = iw / G, inner = step * 0.8, bw = Math.max(2, Math.min(26, (inner - 2 * (S - 1)) / S));
    const fm = o.fmt || (v => v);
    const y = v => pad.t + ih - ih * (Math.max(min, v) - min) / (max - min);
    let s = `<div class="legend">${o.series.map(x => `<span><i style="background:${x.color}"></i>${esc(x.name)}</span>`).join('')}</div>`;
    s += `<svg viewBox="0 0 ${W} ${H}" height="${H}">`;
    for (let k = 0; k <= 4; k++) {
      const v = min + (max - min) * k / 4, yy = y(v);
      s += `<line class="${k ? 'grid-l' : 'base-l'}" x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}"/>`;
      s += `<text class="ax" x="${pad.l - 8}" y="${yy + 4}" text-anchor="end">${esc(fm(v))}</text>`;
    }
    o.groups.forEach((g, gi) => {
      const gx = pad.l + gi * step + (step - (bw * S + 2 * (S - 1))) / 2;
      let tipHtml = `<b>${esc(g)}</b>` + o.series.map(x => `<div class="tr"><span><i class="sw" style="background:${x.color}"></i>${esc(x.name)}</span><b>${x.values[gi] == null ? '–' : esc(fm(x.values[gi]))}</b></div>`).join('');
      o.series.forEach((x, si) => {
        const v = x.values[gi];
        if (v == null) return;
        const top = y(v);
        s += `<path d="${barPath(gx + si * (bw + 2), top, bw, pad.t + ih - top)}" fill="${x.color}"/>`;
      });
      s += `<rect x="${pad.l + gi * step}" y="${pad.t}" width="${step}" height="${ih}" fill="transparent" data-tip="${esc(tipHtml)}"/>`;
      const cx = pad.l + gi * step + step / 2;
      s += o.rotate
        ? `<text class="ax" transform="translate(${cx},${H - pad.b + 12}) rotate(-35)" text-anchor="end">${esc(g)}</text>`
        : `<text class="ax" x="${cx}" y="${H - 9}" text-anchor="middle">${esc(g)}</text>`;
    });
    return s + '</svg>';
  });
}

/* lines: series [{name, color, pts:[[x,y]...]}] with a crosshair tooltip */
export function lineChart(el, o) {
  const H = o.height || 240, pad = { l: 44, r: 12, t: 12, b: 28 };
  let stopper = mount(el, W => {
    const all = o.series.flatMap(s => s.pts.filter(p => p[1] != null));
    if (!all.length) return '<div class="empty small">ยังไม่มีข้อมูล</div>';
    const xmin = Math.min(...all.map(p => p[0])), xmax = Math.max(...all.map(p => p[0]), xmin + 1);
    let ymin = o.yMin ?? Math.min(...all.map(p => p[1])), ymax = o.yMax ?? niceMax(Math.max(...all.map(p => p[1])));
    if (ymax === ymin) ymax = ymin + 1;
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const X = v => pad.l + iw * (v - xmin) / (xmax - xmin), Y = v => pad.t + ih - ih * (v - ymin) / (ymax - ymin);
    const fm = o.fmt || (v => (+v).toFixed(2));
    const lg = o.series.filter(x => !x.ghost);
    let s = lg.length > 1 || lg.length < o.series.length ? `<div class="legend">${lg.map(x => `<span><i style="background:${x.color}"></i>${esc(x.name)}</span>`).join('')}</div>` : '';
    s += `<svg viewBox="0 0 ${W} ${H}" height="${H}">`;
    for (let k = 0; k <= 4; k++) {
      const v = ymin + (ymax - ymin) * k / 4;
      s += `<line class="${k ? 'grid-l' : 'base-l'}" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/>`;
      s += `<text class="ax" x="${pad.l - 8}" y="${Y(v) + 4}" text-anchor="end">${esc(fm(v))}</text>`;
    }
    const xt = Math.max(1, Math.round((xmax - xmin) / 6));
    for (let v = xmin; v <= xmax; v += xt) s += `<text class="ax" x="${X(v)}" y="${H - 8}" text-anchor="middle">${esc(o.xFmt ? o.xFmt(v) : v)}</text>`;
    (o.bands || []).forEach(b => { s += `<line x1="${X(b.x)}" x2="${X(b.x)}" y1="${pad.t}" y2="${pad.t + ih}" stroke="var(--muted)" stroke-dasharray="3 4"/><text class="ax" x="${X(b.x) + 4}" y="${pad.t + 10}">${esc(b.label)}</text>`; });
    o.series.forEach(x => {
      const pts = x.pts.filter(p => p[1] != null);
      if (!pts.length) return;
      s += `<path d="${pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join('')}" fill="none" stroke="${x.color}" stroke-width="${x.ghost ? 1 : 2}" ${x.ghost ? 'opacity=".45"' : ''} stroke-linejoin="round" ${x.dash ? 'stroke-dasharray="5 4"' : ''}/>`;
      if (o.endLabels) {
        const p = pts[pts.length - 1];
        s += `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="4" fill="${x.color}" stroke="var(--surface)" stroke-width="2"/>`;
      }
    });
    s += `<line class="xh" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" stroke="var(--line-2)" style="display:none"/>`;
    s += `<g class="dots"></g><rect class="hit" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="transparent"/>`;
    s += '</svg>';
    el._geom = { X, Y, xmin, xmax, iw, pad, fm };
    return s;
  });
  // crosshair: nearest x across series
  el.addEventListener('mousemove', e => {
    const g = el._geom, hit = el.querySelector('.hit');
    if (!g || !hit || e.target !== hit) { if (e.target !== hit) { hideTip(); hideXh(); } return; }
    const r = hit.getBoundingClientRect();
    const xv = g.xmin + (g.xmax - g.xmin) * (e.clientX - r.left) / r.width;
    let best = null;
    o.series.forEach(s => s.pts.forEach(p => { if (p[1] != null && (best == null || Math.abs(p[0] - xv) < Math.abs(best - xv))) best = p[0]; }));
    if (best == null) return;
    const xh = el.querySelector('.xh');
    xh.style.display = '';
    xh.setAttribute('x1', g.X(best)); xh.setAttribute('x2', g.X(best));
    let dots = '', rows = '';
    o.series.forEach(s => {
      const p = s.pts.find(q => q[0] === best);
      if (!p || p[1] == null || s.ghost) return;
      dots += `<circle cx="${g.X(best)}" cy="${g.Y(p[1])}" r="4.5" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`;
      rows += `<div class="tr"><span><i class="sw" style="background:${s.color}"></i>${esc(s.name)}</span><b>${esc(g.fm(p[1]))}</b></div>`;
    });
    el.querySelector('.dots').innerHTML = dots;
    showTip(e, `<b>${esc(o.xName || '')} ${esc(o.xFmt ? o.xFmt(best) : best)}</b>` + rows);
  });
  const hideXh = () => { const xh = el.querySelector('.xh'); if (xh) xh.style.display = 'none'; const d = el.querySelector('.dots'); if (d) d.innerHTML = ''; };
  el.addEventListener('mouseleave', () => { hideTip(); hideXh(); });
  return stopper;
}

/* horizontal magnitude bars (HTML): rows [{label, value, text, color}] */
export function hbars(rows, max, fmt = v => v) {
  max = max || Math.max(...rows.map(r => r.value), 1);
  return rows.map(r => `<div class="hbar"><span class="nm" title="${esc(r.label)}">${esc(r.label)}</span>` +
    `<span class="track"><i style="width:${(100 * r.value / max).toFixed(1)}%;${r.color ? 'background:' + r.color : ''}"></i></span>` +
    `<span class="tnum small">${esc(r.text ?? fmt(r.value))}</span></div>`).join('');
}

export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
