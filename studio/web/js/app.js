// App shell: navigation, hash router, theme, and the live host/job footer.
import { $, $$, api, S, on, emit, esc, icon, fmt, cart, toast } from './core.js';
import { initPrep, prepRoute, currentDs } from './prep.js';

// Five places, one job each. Pages that are steps of the same job share a menu
// entry and switch with the tabs under the title (#subnav).
const NAV = [
  { group: 'หน้าร้าน' },
  { r: 'scan', label: 'ขาย', ic: 'scan', tab: true, routes: ['scan', 'checkout'], badge: () => cart.count() || '' },
  { r: 'sales', label: 'ยอดขาย', ic: 'chart', tab: true },
  { group: 'ข้อมูล & โมเดล' },
  { r: 'data', label: 'ชุดข้อมูล', ic: 'db', tab: true, routes: ['data', 'label'] },
  { r: 'train', label: 'โมเดล', ic: 'cpu', tab: true, routes: ['train', 'compare', 'model'], badge: () => runningJobs ? '●' : '' },
  { group: 'ระบบ' },
  { r: 'settings', label: 'ตั้งค่า', ic: 'sliders' },
];
const sectionOf = r => NAV.find(n => n.r === r || n.routes?.includes(r));

// tabs under the page title: [href, label, icon, is-on(route, params), badge]
const SUB = {
  scan: () => [
    ['#/scan', 'สแกนถาด', 'scan', r => r === 'scan'],
    ['#/checkout', 'ตะกร้า & ชำระเงิน', 'cart', r => r === 'checkout', cart.count() || ''],
  ],
  data: () => {
    const ds = encodeURIComponent(currentDs() || '');
    return [
      ['#/data', 'เพิ่มรูป & ภาพรวม', 'db', r => r === 'data'],
      [`#/label?ds=${ds}`, 'ตีกล่อง & ตรวจ', 'box', r => r === 'label'],
    ];
  },
  train: () => [
    ['#/train', 'เทรนโมเดล', 'cpu', r => r === 'train', runningJobs ? '●' : ''],
    ['#/compare', 'ผล & เปรียบเทียบ', 'compare', r => r === 'compare' || r === 'model'],
  ],
};

function renderSub(r, params) {
  const sec = sectionOf(r);
  const tabs = sec && SUB[sec.r] ? SUB[sec.r]() : null;
  const el = $('#subnav');
  if (!el) return;
  document.body.classList.toggle('has-sub', !!tabs);
  if (!tabs) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  el.innerHTML = `<nav class="tabs sub" aria-label="${esc(sec.label)}">${tabs.map(([href, t, ic, isOn, badge]) =>
    `<a href="${href}" class="${isOn(r, params) ? 'on' : ''}">${icon(ic)}<span>${esc(t)}</span>${badge ? `<span class="badge ${badge === '●' ? 'good' : 'accent'}">${badge}</span>` : ''}</a>`).join('')}</nav>`;
}

const PAGES = {
  scan: () => import('./pages/scan.js'),
  checkout: () => import('./pages/checkout.js'),
  sales: () => import('./pages/sales.js'),
  data: () => import('./pages/data.js'),
  label: () => import('./pages/label.js'),
  train: () => import('./pages/train.js'),
  compare: () => import('./pages/compare.js'),
  model: () => import('./pages/model.js'),
  settings: () => import('./pages/settings.js'),
};

let runningJobs = 0;
let cleanup = null;
let current = '';

function renderNav() {
  $('#navLinks').innerHTML = NAV.map(n => n.group
    ? `<div class="nav-group">${esc(n.group)}</div>`
    : `<a class="nav-link ${sectionOf(current) === n ? 'on' : ''}" href="#/${n.r}">${icon(n.ic)}<span>${esc(n.label)}</span>` +
      (n.badge && n.badge() ? `<span class="badge ${n.r === 'train' ? 'good' : 'accent'}">${n.badge()}</span>` : '') + '</a>').join('');
  $('#tabbar').innerHTML = NAV.filter(n => n.tab).map(n =>
    `<a href="#/${n.r}" class="${sectionOf(current) === n ? 'on' : ''}">${icon(n.ic)}<span>${esc(n.label)}</span>` +
    (n.badge && n.badge() ? `<span class="badge accent">${n.badge()}</span>` : '') + '</a>').join('') +
    `<a href="#" id="moreTab">${icon('menu')}<span>เมนู</span></a>`;
  $('#moreTab').onclick = e => { e.preventDefault(); document.body.classList.add('drawer'); };
}

export function setTitle(title, sub = '') {
  $('#pageTitle').textContent = title;
  $('#pageSub').textContent = sub;
  document.title = title + ' · ' + (S.settings?.store_name || 'Bakery Studio');
}
export function setActions(html = '') {
  $('#pageActions').innerHTML = html;
  return $('#pageActions');
}

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [r, qs] = h.split('?');
  return { r: PAGES[r] ? r : 'scan', params: Object.fromEntries(new URLSearchParams(qs || '')) };
}

// Every navigation renders into a fresh container. A page still awaiting
// data when the user moves on then writes into a detached element instead of
// over the new page, and its cleanup runs as soon as it returns.
let seq = 0;
async function route() {
  const my = ++seq;
  const { r, params } = parseHash();
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  current = r;
  document.body.classList.remove('drawer');
  renderNav();
  renderSub(r, params);
  prepRoute(r);
  const page = document.createElement('div');
  page.innerHTML = '<div class="grid g3" style="margin-top:12px"><div class="skel" style="height:110px"></div><div class="skel" style="height:110px"></div><div class="skel" style="height:110px"></div></div>';
  $('#view').replaceChildren(page);
  setActions('');
  try {
    const mod = await PAGES[r]();
    if (my !== seq) return;
    page.innerHTML = '';
    const c = await mod.default(page, params, { setTitle, setActions }) || null;
    if (my !== seq) { if (c) c(); return; }
    cleanup = c;
  } catch (e) {
    if (my !== seq) return;
    console.error(e);
    page.innerHTML = `<div class="empty"><div class="ic">${icon('alert')}</div><b>เปิดหน้านี้ไม่ได้</b><span>${esc(e.message)}</span></div>`;
  }
  $('#view').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function theme() {
  const cur = document.documentElement.dataset.theme ||
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  $('#themeBtn').innerHTML = icon(cur === 'dark' ? 'sun' : 'moon');
  return cur;
}

async function pollSystem() {
  if (document.hidden) return;
  try {
    const d = await api('/api/system');
    const h = d.host, g = h.gpu, gl = h.gpu_live;
    const before = runningJobs;
    runningJobs = d.running.length;
    let html = `<div class="hostmini"><div class="row" style="gap:6px">${icon('gpu')}<b>${esc(g ? g.name.replace('NVIDIA GeForce ', '') : 'ไม่มี GPU')}</b></div>`;
    if (gl) {
      html += `<div class="row between"><span>GPU ${gl.util}% · ${gl.temp}°C</span><span class="tnum">${gl.mem_used_gb}/${gl.mem_total_gb} GB</span></div>` +
              `<div class="prog thin ${gl.mem_used_gb / gl.mem_total_gb > .9 ? 'bad' : ''}"><i style="width:${100 * gl.mem_used_gb / gl.mem_total_gb}%"></i></div>`;
    }
    html += '</div>';
    d.running.forEach(j => {
      const st = j.status || {};
      const label = j.kind === 'train'
        ? `เทรน ${esc(j.title)} · epoch ${st.epoch || 0}/${st.epochs || j.config.epochs}`
        : esc(j.title);
      html += `<a class="jobmini" href="#/train"><div class="row" style="gap:6px"><span class="dot live"></span><b class="grow" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${label}</b></div>` +
              `<div class="prog thin" style="margin-top:6px"><i style="width:${Math.round(100 * (j.progress || 0))}%"></i></div>` +
              (j.eta ? `<div class="xs muted" style="margin-top:4px">เหลือ ~${fmt.dur(j.eta)}</div>` : '') + '</a>';
    });
    if (d.queued) html += `<div class="xs muted" style="padding:0 8px">รอคิวอีก ${d.queued} งาน</div>`;
    $('#navFoot').innerHTML = html;
    if (before !== runningJobs) { renderNav(); renderSub(current, parseHash().params); if (before > runningJobs) emit('jobs-changed'); }
    emit('system', d);
    powerBar(d.power);
  } catch (e) { /* server restarting - try again next tick */ }
}

// ---- "after the queue ends" countdown: on every page, so it can be cancelled from anywhere
let pwTimer = null, pwAt = 0, pwKey = '';
export function powerBar(p) {
  const pend = p?.pending;
  let el = $('#powerBar');
  if (!pend) { if (el) el.remove(); clearInterval(pwTimer); pwTimer = null; pwKey = ''; return; }
  pwAt = Date.now() + pend.left * 1000;
  const key = pend.action + pend.reason;
  if (!el || key !== pwKey) {
    pwKey = key;
    if (!el) { el = document.createElement('div'); el.id = 'powerBar'; el.setAttribute('role', 'alert'); document.body.append(el); }
    const what = p.actions[pend.action] || pend.action;
    el.innerHTML = `${icon('power')}<div class="grow"><b>${esc(what)} ใน <span class="tnum" id="pwLeft"></span></b>
        <div class="xs">${esc(pend.reason)}${p.dryrun ? ' · โหมดทดสอบ (จะไม่ทำจริง)' : ''}</div></div>
      <button class="btn sm" id="pwNow">ทำเลย</button><button class="btn sm pri" id="pwCancel">${icon('x')} ยกเลิก</button>`;
    el.querySelector('#pwCancel').onclick = async () => { powerBar(await api('/api/power/cancel', { json: {} })); toast('ยกเลิกแล้ว', 'good'); emit('power'); };
    el.querySelector('#pwNow').onclick = async () => powerBar(await api('/api/power/now', { json: {} }));
  }
  const tick = () => { const s = Math.max(0, Math.round((pwAt - Date.now()) / 1000)); const t = $('#pwLeft'); if (t) t.textContent = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} นาที` : `${s} วินาที`; };
  tick();
  if (!pwTimer) pwTimer = setInterval(tick, 500);
}

async function boot() {
  try { await S.load(); }
  catch (e) {
    $('#view').innerHTML = `<div class="empty"><div class="ic">${icon('wifi')}</div><b>ติดต่อ server ไม่ได้</b><span>${esc(e.message)}</span></div>`;
    return;
  }
  $('#storeName').textContent = S.settings.store_name;
  $('#menuBtn').innerHTML = icon('menu');
  $('#menuBtn').onclick = () => document.body.classList.add('drawer');
  $('#scrim').onclick = () => document.body.classList.remove('drawer');
  theme();
  $('#themeBtn').onclick = () => {
    const next = theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) { /* ignore */ }
    theme();
    emit('theme');
  };
  initPrep();
  on('cart', () => { renderNav(); renderSub(current, parseHash().params); });
  on('ds', () => renderSub(current, parseHash().params));
  on('state', () => { $('#storeName').textContent = S.settings.store_name; });
  window.addEventListener('hashchange', route);
  window.addEventListener('scroll', () => $('#top').classList.toggle('scrolled', scrollY > 4), { passive: true });
  await route();
  pollSystem();
  setInterval(pollSystem, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollSystem(); });
}

window.addEventListener('unhandledrejection', e => toast(e.reason?.message || String(e.reason), 'bad'));
boot();
