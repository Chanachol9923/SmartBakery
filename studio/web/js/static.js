// Online (static) mode: the app is served without the Python server, e.g. on Vercel.
// This file answers the storefront's API calls in the browser:
//   - the model runs here with onnxruntime-web (ONNX files in /demo/models)
//   - settings and sales are kept in this browser's localStorage
// Everything that needs the host machine (training, datasets, evaluation, Grad-CAM) throws HOST_MSG.

export const HOST_MSG = 'ต้องใช้เครื่อง host - เวอร์ชันออนไลน์ทำได้แค่หน้าร้าน (เปิด python studio/server.py บนคอมที่มีโปรเจกต์)';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const KS = 'demo-settings', KO = 'demo-orders';

let base = null;
async function B() {
  if (!base) base = await fetch('/demo/state.json').then(r => { if (!r.ok) throw new Error('โหลดข้อมูลเว็บไม่ได้'); return r.json(); });
  return base;
}
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } };

async function settings() {
  const b = await B();
  const s = { ...b.settings, ...load(KS, {}) };
  s.prices = { ...b.settings.prices, ...(load(KS, {}).prices || {}) };
  if (!b.models[s.active_model]) s.active_model = b.settings.active_model;
  return s;
}

/* ---------------------------------------------------------------- routes */

export async function staticApi(path, opts = {}) {
  const u = new URL(path, location.origin);
  const p = u.pathname, q = Object.fromEntries(u.searchParams);
  const body = opts.json;
  const b = await B();

  if (p === '/api/state') {
    const s = await settings();
    const names = b.models[s.active_model].names;
    return { settings: s, names, thai: names.map(n => b.labels[n] || n), labels: b.labels,
             models: Object.keys(b.models), datasets: [], lan: [], token: false, port: null,
             bases: [], have_bases: [], static: true };
  }
  if (p === '/api/settings') {
    const cur = load(KS, {});
    const next = { ...cur, ...(body || {}) };
    if (body?.prices) next.prices = { ...(cur.prices || {}), ...body.prices };
    if (next.conf != null) next.conf = Math.min(0.95, Math.max(0.05, +next.conf));
    if (next.iou != null) next.iou = Math.min(0.95, Math.max(0.1, +next.iou));
    save(KS, next);
    return { settings: await settings() };
  }
  if (p === '/api/system') return { host: null, running: [], queued: 0, power: null, static: true };
  if (p === '/api/models') {
    const s = await settings();
    return { active: s.active_model,
             models: Object.entries(b.models).map(([name, m]) => ({ ...m.info, name, active: name === s.active_model })) };
  }
  if (p === '/api/samples') {
    const s = await settings();
    return b.samples[q.model || s.active_model] || { dataset: null, split: null, items: [], why: null };
  }
  if (p === '/api/predict') {
    const s = await settings();
    const model = q.model && b.models[q.model] ? q.model : s.active_model;
    let blob = opts.body;
    if (q.ds) blob = await fetch(`/img/${q.ds}/${q.split}/${q.name}`).then(r => r.blob());
    return predict(model, blob, s.conf, s.iou);
  }
  if (p === '/api/sales' && body) return addOrder(body);
  if (p === '/api/sales/stats') return stats(+(q.days ?? 7), q.demo !== '0');
  if (p === '/api/sales/demo') return { added: await makeDemo(Math.min(90, Math.max(1, +(body?.days || 30)))) };
  if (p === '/api/sales/clear_demo') {
    const all = load(KO, []);
    const keep = all.filter(o => !o.demo);
    save(KO, keep);
    return { deleted: all.length - keep.length };
  }
  throw new Error(HOST_MSG);
}

/* ---------------------------------------------------------------- model */

const sessions = {};
function session(model) {
  if (!sessions[model]) {
    sessions[model] = (async () => {
      const ort = await import(ORT + 'ort.wasm.min.mjs');
      ort.env.wasm.wasmPaths = ORT;
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
      const b = await B();
      const s = await ort.InferenceSession.create(b.models[model].onnx + '?v=2', { executionProviders: ['wasm'] });  // ?v bumps past cached 404s
      return { ort, s };
    })();
    sessions[model].catch(() => { delete sessions[model]; });
  }
  return sessions[model];
}

const SIZE = 640;
async function predict(model, blob, conf, iou) {
  if (!blob) throw new Error('ไม่มีภาพ');
  const b = await B();
  const names = b.models[model].names;
  const { ort, s } = await session(model);
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch (e) { throw new Error('อ่านไฟล์ภาพไม่ได้'); }
  const W = bmp.width, H = bmp.height;
  // letterbox to 640x640, grey padding like Ultralytics
  const r = Math.min(SIZE / W, SIZE / H), nw = Math.round(W * r), nh = Math.round(H * r);
  const px = (SIZE - nw) / 2, py = (SIZE - nh) / 2;
  const cv = new OffscreenCanvas(SIZE, SIZE), cx = cv.getContext('2d');
  cx.fillStyle = 'rgb(114,114,114)';
  cx.fillRect(0, 0, SIZE, SIZE);
  cx.drawImage(bmp, px, py, nw, nh);
  bmp.close?.();
  const px8 = cx.getImageData(0, 0, SIZE, SIZE).data, N = SIZE * SIZE;
  const inp = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) {
    inp[i] = px8[i * 4] / 255; inp[N + i] = px8[i * 4 + 1] / 255; inp[2 * N + i] = px8[i * 4 + 2] / 255;
  }
  const t = performance.now();
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', inp, [1, 3, SIZE, SIZE]) });
  const ms = performance.now() - t;
  const o = out[s.outputNames[0]], d = o.data, A = o.dims[2], nc = o.dims[1] - 4;
  const cand = [];
  for (let a = 0; a < A; a++) {
    let best = 0, c = -1;
    for (let k = 0; k < nc; k++) { const v = d[(4 + k) * A + a]; if (v > best) { best = v; c = k; } }
    if (best < conf) continue;
    const bx = d[a], by = d[A + a], bw = d[2 * A + a], bh = d[3 * A + a];
    cand.push({ cls: c, conf: best,
      x1: (bx - bw / 2 - px) / r, y1: (by - bh / 2 - py) / r, x2: (bx + bw / 2 - px) / r, y2: (by + bh / 2 - py) / r });
  }
  cand.sort((a, b) => b.conf - a.conf);
  const keep = [];
  for (const c of cand) {          // NMS per class, like Ultralytics' default
    if (keep.length >= 300) break;
    if (keep.every(k => k.cls !== c.cls || IoU(k, c) <= iou)) keep.push(c);
  }
  const cl = (v, m) => Math.min(1, Math.max(0, v / m));
  return { w: W, h: H, ms: Math.round(ms * 10) / 10, model, names,
           boxes: keep.map(k => ({ cls: k.cls, conf: Math.round(k.conf * 1000) / 1000,
                                   x1: cl(k.x1, W), y1: cl(k.y1, H), x2: cl(k.x2, W), y2: cl(k.y2, H) })) };
}
function IoU(a, b) {
  const w = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)), h = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const i = w * h;
  return i / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - i || 1);
}

/* ---------------------------------------------------------------- sales (this browser only) */

const pad = n => String(n).padStart(2, '0');
const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = d => `${day(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

async function addOrder(p, demo = false, ts = null, list = null) {
  const s = await settings(), b = await B();
  const names = (b.models[p.model] || b.models[s.active_model]).names;
  const items = [];
  for (const it of p.items || []) {
    const cls = +it.cls, qty = +it.qty || 0, det = +it.detected || 0;
    const name = String(it.name || names[cls] || '');
    if (!name || qty < 0 || qty > 999 || det < 0 || det > 999) throw new Error('item');
    if (qty || det) items.push({ cls, qty, detected: det, price: demo ? +it.price : +(s.prices[name] || 0), name });
  }
  if (!items.some(i => i.qty)) throw new Error('ไม่มีสินค้า');
  const all = list || load(KO, []);
  const id = (all.reduce((m, o) => Math.max(m, o.id), 0) || 0) + 1;
  const scanned = items.some(i => i.detected) ? 1 : 0;
  const o = { id, ts: ts || stamp(new Date()), total: Math.round(items.reduce((a, i) => a + i.qty * i.price, 0) * 100) / 100,
              n_items: items.reduce((a, i) => a + i.qty, 0), payment: ['cash', 'qr', 'card'].includes(p.payment) ? p.payment : 'cash',
              cash: +(p.cash || 0), model: String(p.model || ''), scanned, corrected: scanned && items.some(i => i.qty !== i.detected) ? 1 : 0,
              demo: demo ? 1 : 0, items };
  all.push(o);
  if (!list) save(KO, all);
  return { id, total: o.total, ts: o.ts };
}

function stats(days, includeDemo) {
  const all = load(KO, []);
  const start = days ? stamp(new Date(new Date().setHours(0, 0, 0, 0) - (days - 1) * 864e5)) : '';
  const os = all.filter(o => (!days || o.ts >= start) && (includeDemo || !o.demo));
  const sum = (a, f) => a.reduce((x, o) => x + f(o), 0);
  const rev = sum(os, o => o.total), n = os.length;
  const scanned = sum(os, o => o.scanned), corrected = sum(os, o => o.corrected);
  const byDay = {};
  os.forEach(o => { const d = o.ts.slice(0, 10); (byDay[d] = byDay[d] || { rev: 0, n: 0 }); byDay[d].rev += o.total; byDay[d].n++; });
  const daily = [];
  const keys = Object.keys(byDay).sort();
  if (keys.length) {
    const t = days ? new Date(new Date().setHours(0, 0, 0, 0) - (days - 1) * 864e5) : new Date(keys[0] + 'T00:00:00');
    for (const today = day(new Date()); day(t) <= today; t.setDate(t.getDate() + 1)) {
      const r = byDay[day(t)];
      daily.push({ d: day(t), rev: r ? Math.round(r.rev * 100) / 100 : 0, n: r ? r.n : 0 });
    }
  }
  const hourly = Array.from({ length: 24 }, (_, h) => {
    const hs = os.filter(o => +o.ts.slice(11, 13) === h);
    return { h, rev: Math.round(sum(hs, o => o.total) * 100) / 100, n: hs.length };
  });
  const prod = {};
  os.forEach(o => o.items.forEach(i => {
    const r = prod[i.name] = prod[i.name] || { name: i.name, qty: 0, rev: 0, missed: 0, extra: 0, scanned_qty: 0 };
    r.qty += i.qty; r.rev += i.qty * i.price;
    if (o.scanned) { r.scanned_qty += i.qty; if (i.qty > i.detected) r.missed += i.qty - i.detected; if (i.detected > i.qty) r.extra += i.detected - i.qty; }
  }));
  const pay = {};
  os.forEach(o => { const r = pay[o.payment] = pay[o.payment] || { payment: o.payment, n: 0, rev: 0 }; r.n++; r.rev += o.total; });
  const recent = [...os].sort((a, b) => b.ts.localeCompare(a.ts) || b.id - a.id).slice(0, 40)
    .map(o => ({ ...o, items: o.items.map(i => ({ ...i, order_id: o.id })) }));
  return {
    orders: n, revenue: Math.round(rev * 100) / 100, items: sum(os, o => o.n_items),
    avg: n ? Math.round(rev / n * 100) / 100 : 0, scanned, corrected,
    field_acc: scanned ? Math.round((1 - corrected / scanned) * 1e4) / 1e4 : null,
    daily, hourly, products: Object.values(prod).sort((a, b) => b.rev - a.rev), payments: Object.values(pay), recent,
    demo_orders: all.filter(o => o.demo).length, all_orders: all.length,
  };
}

async function makeDemo(days) {
  const s = await settings(), b = await B();
  const names = b.models[s.active_model].names;
  const hours = [[7, .6], [8, 1.2], [9, 1], [10, .7], [11, .8], [12, 1.3], [13, .9], [14, .6], [15, .8], [16, 1], [17, 1.2], [18, .9], [19, .5]];
  const pop = names.map((_, i) => 0.5 + ((i * 37) % 10) / 10);
  const pick = (ws) => { let x = Math.random() * ws.reduce((a, w) => a + w, 0); for (let i = 0; i < ws.length; i++) { if ((x -= ws[i]) < 0) return i; } return ws.length - 1; };
  const gauss = (m, sd) => m + sd * Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
  const all = load(KO, []);
  const now = stamp(new Date());
  let n = 0;
  for (let d = days; d >= 0; d--) {
    const dt = new Date(Date.now() - d * 864e5);
    const weekend = dt.getDay() === 0 || dt.getDay() === 6;
    for (let k = 0, m = Math.round(gauss(weekend ? 24 : 17, 4)); k < m; k++) {
      const h = hours[pick(hours.map(x => x[1]))][0];
      const ts = `${day(dt)} ${pad(h)}:${pad(Math.floor(Math.random() * 60))}:${pad(Math.floor(Math.random() * 60))}`;
      if (d === 0 && ts > now) continue;
      const cnt = {};
      for (let j = 0, q = Math.max(1, Math.floor(-Math.log(Math.random() || 1e-9) * 2.2) + 1); j < q; j++) { const c = pick(pop); cnt[c] = (cnt[c] || 0) + 1; }
      const items = Object.entries(cnt).map(([c, q]) => {
        const r = Math.random();
        const det = r < 0.04 ? Math.max(0, q - 1) : r < 0.06 ? q + 1 : q;
        return { cls: +c, name: names[c], qty: q, detected: det, price: +(s.prices[names[c]] || [32, 29, 35, 32, 27, 25, 22, 30, 27, 25][c % 10]) };
      });
      await addOrder({ items, payment: ['cash', 'qr', 'card'][pick([5, 4, 1])], model: s.active_model }, true, ts, all);
      n++;
    }
  }
  save(KO, all);
  return n;
}

export async function salesCsv() {
  const b = await B();
  const rows = [['order_id', 'time', 'product', 'thai', 'qty', 'detected_by_ai', 'price', 'line_total', 'payment', 'demo']];
  for (const o of load(KO, [])) for (const i of o.items)
    rows.push([o.id, o.ts, i.name, b.labels[i.name] || i.name, i.qty, i.detected, i.price, i.qty * i.price, o.payment, o.demo]);
  return '﻿' + rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\n');
}
