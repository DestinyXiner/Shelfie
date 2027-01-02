/* Shelfie — store visit recorder for an admin and helpers.
   Visits and templates live in a shared Firebase database (cloud.js). Each phone keeps a copy,
   so it works without signal and sends its changes when the connection is back. */
'use strict';

const APP_VERSION = '1.11.0';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const plural = (n, w, ws) => `${n} ${n === 1 ? w : (ws || w + 's')}`;
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const ICON = {
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  scan: '<path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  camera: '<path d="M4 8h3.2l1.8-2.6h6l1.8 2.6H20v11H4z"/><circle cx="12" cy="13.2" r="3.4"/>'
};
const svg = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;

/* ---------------- storage ---------------- */
// Small settings stay on this phone. Visits and templates live in the shared database (cloud.js).
const LS = {
  get(k, d) { try { const v = localStorage.getItem('shelfie.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('shelfie.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
};
// Visits saved by the earlier phone-only version, so they can be moved into the database.
// Shelfie has no earlier phone-only version to import from.
const OldLocal = { async read() { return null; } };

/* ---------------- defaults ---------------- */
const JOB_TYPES = ['Scheduled', 'Ad-hoc', 'MOL GC', 'New Store', 'Store Closure', '2x Rack', 'Rack', 'Mileage', 'ERPorCarpark', 'Region 1-3', 'Region 4-6', 'Region 7', 'Region 8', 'Region 9', 'Others'];
const QTY = ['ROBLOX 30', 'ROBLOX 75', 'ROBLOX VAR 10-300', 'RAZER 10', 'RAZER 50', 'RAZER 80', 'RAZER VAR 10-400', 'GARENA 20.40', 'GARENA 51', 'IQIYI 1M', 'IQIYI 3M', 'PLAYSTATION 20', 'PLAYSTATION 40', 'PLAYSTATION 100', 'PLAYSTATION VAR 20-400'];
const SCANS = ['RAZER 10 SCAN', 'RAZER 50 SCAN', 'RAZER 80 SCAN', 'RAZER 10-400 SCAN'];

function defaultTemplate() {
  const f = (id, label, type, extra) => Object.assign({ id, label, type }, extra || {});
  return {
    id: 'tpl_visit', name: 'Store visit', sheetName: 'Omni_Data', createdAt: Date.now(),
    fields: [
      f('f_barcode', 'BARCODE', 'autoid'),
      f('f_store', 'STORE NUMBER', 'text', { required: true, caps: true, suggest: true }),
      f('f_job', 'JOB TYPE', 'dropdown', { options: JOB_TYPES.slice(), default: 'Scheduled' }),
      f('f_loc', 'LOCATION', 'gps'),
      f('f_dt', 'DATE TIME', 'datetime'),
      f('f_rem', 'REMARKS', 'longtext'),
      f('h_photo', 'Proof of visit', 'section'),
      f('p_photo', 'PHOTO', 'photo', { min: 1, max: 3, quick: ['Before', 'After', 'Stock replenished', 'Rack damaged', 'Store closed'] }),
      f('h_qty', 'Products', 'section'),
      ...QTY.map(l => f('q_' + slug(l), l, 'number')),
      f('h_scan', 'Serial range scans', 'section'),
      ...SCANS.map(l => f('s_' + slug(l), l, 'scan', { rule: 'serial', multi: true }))
    ]
  };
}
function blankTemplate(name) {
  return {
    id: uid('tpl_'), name, sheetName: XLSXLite.safeSheetName(name), createdAt: Date.now(),
    fields: [
      { id: uid('f_'), label: 'BARCODE', type: 'autoid' },
      { id: uid('f_'), label: 'LOCATION', type: 'gps' },
      { id: uid('f_'), label: 'DATE TIME', type: 'datetime' }
    ]
  };
}

const TYPES = {
  text: { name: 'Text' },
  number: { name: 'Number (number pad)' },
  dropdown: { name: 'Dropdown list' },
  longtext: { name: 'Remarks (long text)' },
  scan: { name: 'Barcode scan' },
  photo: { name: 'Photo (camera)' },
  autoid: { name: 'Unique ID (automatic)', auto: true },
  gps: { name: 'GPS location (automatic)', auto: true },
  datetime: { name: 'Date & time (automatic)', auto: true },
  section: { name: 'Heading (not exported)', noExport: true }
};

const RULES = {
  serial: 'Serial range only (Code 128, e.g. 20736299522-20736300021)',
  any: 'Any barcode or QR code'
};

/* ---------------- state ---------------- */
const S = { templates: [], entries: [], exports: [], bills: [], cv: null, cvDone: new Map(), accounts: [], devices: [], me: null, uid: null, started: false, meta: {}, view: 'visits', search: '', limit: 150, person: 'all', oldCount: 0 };
const setMeta = (key, value) => { S.meta[key] = value; LS.set(key, value); return Promise.resolve(); };
const settings = () => Object.assign({ sound: true, vibrate: true }, S.meta.settings || {});
const hideDone = () => !isClient() && !!settings().hideDone; // per phone: hide visits already exported/collected
const liveTemplates = () => S.templates.filter(t => !t.archived);
const tpl = id => (id ? (S.templates.find(t => t.id === id) || null) : (liveTemplates().find(t => t.id === S.meta.activeTemplateId) || liveTemplates()[0] || null));
const entriesOf = tid => S.entries.filter(e => e.templateId === tid);
const exportCols = t => t.fields.filter(f => !(TYPES[f.type] || {}).noExport && f.type !== 'photo');
const photoFields = t => (t ? t.fields.filter(f => f.type === 'photo') : []);
const photoMax = f => Math.min(3, Math.max(1, Number(f.max) || 3));
const photoMin = f => Math.min(photoMax(f), Math.max(1, f.min == null ? 1 : Number(f.min) || 1));
const photoList = v => (Array.isArray(v) ? v.filter(p => p && typeof p === 'object' && p.id) : []);
const photoPath = (acc, id) => `accounts/${acc}/photos/${id}`;
const isAdmin = () => !!(S.me && S.me.role === 'admin');
const myAcc = () => (S.me ? S.me.accountId : null);
// A client sees everyone's visits, view only, and exports any dates without marking anything.
const isClient = () => !!(S.me && S.me.role === 'client');
const seesAll = () => isAdmin() || isClient();
const exportedAt = e => e.adminExportedAt || null; // only the admin exports in Shelfie
// Once a visit has been exported or billed, nobody can change it.
const isLocked = e => !!(e && (e.adminExportedAt || e.billedAt));
const accName = id => { const a = S.accounts.find(x => x.id === id); return a ? a.name : (id === 'admin' ? 'Admin' : 'Helper'); };
const visibleEntries = tid => entriesOf(tid).filter(e => !seesAll() || S.person === 'all' || e.accountId === S.person);
const visitPath = e => `accounts/${e.accountId}/visits/${e.id}`;
const pad20 = n => n.toString().padStart(20, '0');
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);
const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newJoinCode() {
  const out = [];
  while (out.length < 12) { for (const x of crypto.getRandomValues(new Uint8Array(16))) if (out.length < 12) out.push(CODE_ABC[x % 32]); }
  return out.join('');
}
const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmtCode = c => normCode(c).replace(/(.{4})(?=.)/g, '$1-');
const joinLink = c => `${location.origin}${location.pathname}#join=${fmtCode(c)}`;
function codeFromHash() { const m = location.hash.match(/join=([A-Za-z0-9-]+)/); return m ? normCode(m[1]) : ''; }
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  return 'Browser';
}

/* ---------------- time + values ---------------- */
const pad = n => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmtTime = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtDate = ms => { const d = new Date(ms); return `${d.getDate()} ${MON[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''}`; };
const fmtDT = ms => `${fmtDate(ms)}, ${fmtTime(ms)}`;
const localISO = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const fileStamp = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`; };
function dayLabel(key) {
  if (key === dayKey(Date.now())) return 'Today';
  if (key === dayKey(Date.now() - 864e5)) return 'Yesterday';
  const [Y, M, D] = key.split('-').map(Number);
  const d = new Date(Y, M - 1, D);
  return `${WD[d.getDay()]} ${D} ${MON[M - 1]}${Y !== new Date().getFullYear() ? ' ' + Y : ''}`;
}
const asArr = v => Array.isArray(v) ? v : (v == null || v === '' ? [] : [String(v)]);
const isEmpty = (f, v) => (f.type === 'photo' ? photoList(v).length < photoMin(f) : f.type === 'scan' ? asArr(v).length === 0 : (v == null || String(v).trim() === ''));
function parseRange(v) {
  const m = String(v).match(/^(\d{1,20})-(\d{1,20})$/);
  if (!m) return null;
  const a = BigInt(m[1]), b = BigInt(m[2]);
  return a <= b ? { a, b } : { a: b, b: a };
}
function rangeCount(v) {
  const r = parseRange(v);
  if (!r) return null;
  const n = r.b - r.a + 1n;
  return n <= 1000000n ? Number(n) : null;
}
function newCode() {
  const A = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const used = new Set(S.entries.map(e => e.code));
  if (F && F.values) Object.values(F.values).forEach(v => used.add(v));
  for (;;) {
    const out = [];
    while (out.length < 6) {
      const b = crypto.getRandomValues(new Uint8Array(12));
      for (const x of b) if (x < 252 && out.length < 6) out.push(A[x % 36]);
    }
    const c = out.join('');
    if (!used.has(c)) return c;
  }
}
const fmtGps = p => `${p.coords.latitude.toFixed(7)}, ${p.coords.longitude.toFixed(7)}`;

/* ---------------- small UI helpers ---------------- */
let toastTimer;
function toast(msg, opts) {
  const o = opts || {};
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${o.action ? `<button type="button">${esc(o.action)}</button>` : ''}`;
  if (o.action) el.querySelector('button').onclick = () => { el.classList.remove('on'); o.onAction && o.onAction(); };
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), o.ms || (o.action ? 6000 : 2600));
}

let modalResolve = null;
function modal({ title, html, buttons, onOpen, validate }) {
  const d = $('#dlg');
  if (d.open) { d.close(); if (modalResolve) modalResolve({ id: 'cancel', el: d }); }
  const btns = buttons || [{ id: 'ok', label: 'OK', primary: true }];
  d.innerHTML = `<form class="mbox" novalidate>${title ? `<h2>${esc(title)}</h2>` : ''}<div class="mbody">${html || ''}</div><div class="mbtns">${btns.map(b => `<button type="button" class="btn ${b.primary ? 'pink' : b.danger ? 'danger' : 'ghost'}" data-m="${b.id}">${esc(b.label)}</button>`).join('')}</div></form>`;
  return new Promise(res => {
    modalResolve = res;
    const finish = id => { modalResolve = null; d.close(); res({ id, el: d }); if (renderPending) scheduleRender(); };
    d.onclick = e => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      if (validate && validate(b.dataset.m, d) === false) return;
      finish(b.dataset.m);
    };
    d.oncancel = e => { e.preventDefault(); finish('cancel'); };
    d.querySelector('form').onsubmit = e => {
      e.preventDefault();
      const p = btns.find(b => b.primary);
      if (p) d.querySelector(`[data-m="${p.id}"]`).click();
    };
    d.showModal();
    if (onOpen) onOpen(d);
  });
}
async function confirmBox(title, text, ok, danger) {
  const r = await modal({ title, html: `<p>${esc(text)}</p>`, buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: ok || 'OK', primary: !danger, danger: !!danger }] });
  return r.id === 'ok';
}

function shareOrDownload(file, forceDownload) { return shareFiles([file], forceDownload); }
// Must be called straight from a tap: no awaits before navigator.share.
function shareFiles(files, forceDownload) {
  if (!forceDownload && navigator.canShare && navigator.share) {
    let ok = false;
    try { ok = navigator.canShare({ files }); } catch (e) { ok = false; }
    if (ok) {
      return navigator.share({ files, title: files.length === 1 ? files[0].name : 'Shelfie export' }).then(() => true, err => {
        if (err && err.name === 'AbortError') return false;
        files.forEach((f, i) => setTimeout(() => downloadFile(f), i * 400));
        return true;
      });
    }
  }
  files.forEach((f, i) => setTimeout(() => downloadFile(f), i * 400));
  return Promise.resolve(true);
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;

/* ---------------- views ---------------- */
const VIEWS = {};
const setTop = html => { $('#top').innerHTML = html; };
const setMain = html => { $('#main').innerHTML = html; };

function show(view) {
  if (!S.me || !S.started) return;
  const tabs = isAdmin() ? ['visits', 'export', 'templates', 'team', 'settings'] : isClient() ? ['visits', 'export', 'settings'] : ['visits', 'settings']; // helpers don't export
  if (!tabs.includes(view)) view = 'visits';
  S.view = view;
  $('#tabs').hidden = false;
  $('#tabs').style.gridTemplateColumns = `repeat(${tabs.length}, minmax(0, 1fr))`;
  $$('#tabs button').forEach(b => { b.hidden = !tabs.includes(b.dataset.view); b.classList.toggle('on', b.dataset.view === view); });
  $('#fab').hidden = view !== 'visits' || !tpl() || isClient();
  VIEWS[view]();
}
function syncLabel() {
  const waiting = S.entries.filter(e => e.pending).length;
  if (!navigator.onLine) return `<span class="sync off">Offline${waiting ? ` · ${waiting} waiting` : ''}</span>`;
  if (waiting) return `<span class="sync wait">Sending ${waiting}…</span>`;
  return '<span class="sync ok">Synced</span>';
}

VIEWS.visits = () => {
  const t = tpl();
  if (!t) {
    setTop(`<div class="hrow"><h1>Visits</h1>${syncLabel()}</div>`);
    setMain(`<div class="empty"><b>No template yet</b>${isAdmin() ? 'Create one on the Templates tab.' : 'Your admin hasn’t given you a template yet. It appears here as soon as they do.'}</div>`);
    $('#fab').hidden = true;
    return;
  }
  renderVisitsTop();
  let banners = '';
  const draft = loadDraft();
  if (draft && !isClient() && tpl(draft.templateId) && !tpl(draft.templateId).archived) {
    const dt = tpl(draft.templateId);
    const tf = dt.fields.find(f => f.type === 'text');
    const name = tf && draft.values[tf.id] ? draft.values[tf.id] : 'no store yet';
    banners += `<div class="banner"><p><b>Unsaved visit</b> · ${esc(name)}</p><button type="button" class="btn pink" data-act="resume">Continue</button></div>`;
  }
  if (isAdmin() && S.noIndex) {
    banners += `<div class="banner"><p><b>One-time setup:</b> create a database index so phones load about half as much. In Firebase, tap <b>Save</b>; it is ready after a few minutes. Then close and reopen Shelfie.</p><a class="btn pink" href="${esc(S.noIndex)}" target="_blank" rel="noopener">Create index</a></div>`;
  }
  if (isAdmin()) banners += rulesBanner() + billBanner();
  if (isAdmin() && S.oldCount) {
    banners += `<div class="banner"><p><b>${plural(S.oldCount, 'visit')} from the earlier version</b> are still only on this phone.</p><button type="button" class="btn pink" data-act="import-old">Move them in</button></div>`;
  }
  let tipDone = false;
  try { tipDone = !!localStorage.getItem('shelfie.tipDone'); } catch (e) { tipDone = true; }
  if (!isStandalone() && !tipDone) {
    banners += `<div class="banner"><p><b>Put Shelfie on your Home Screen.</b> iPhone: tap Share, then “Add to Home Screen”. Android: menu ⋮ › “Install app”.</p>${S.installEvt ? '<button type="button" class="btn pink" data-act="install">Install</button>' : ''}<button type="button" class="x" data-act="tip-done" aria-label="Dismiss">×</button></div>`;
  }
  setMain(`${banners}<div class="search"><input id="q" type="search" placeholder="${isAdmin() ? 'Search store, remarks, ID or person' : 'Search store, remarks or ID'}" value="${esc(S.search)}" autocomplete="off" autocorrect="off" spellcheck="false"></div><div id="vlist"></div>`);
  renderVisitList();
};
function renderVisitsTop() {
  const t = tpl();
  if (!t) return;
  const list = visibleEntries(t.id);
  const today = dayKey(Date.now());
  const nToday = list.filter(e => dayKey(whenOf(t, e)) === today).length;
  const nNew = list.filter(e => !exportedAt(e)).length;
  const nWeek = list.filter(e => whenOf(t, e) >= Date.now() - 7 * 864e5).length;
  const who = seesAll() ? `<button type="button" class="tchip" data-act="pick-person" aria-label="Choose whose visits to show">${esc(S.person === 'all' ? 'Everyone' : accName(S.person))} ▾</button>` : '';
  setTop(`<div class="hrow"><h1>Visits</h1>${syncLabel()}</div>
    <div class="chiprow"><button type="button" class="tchip" data-act="pick-tpl" aria-label="Change template">${esc(t.name)} ▾</button>${who}${isClient() ? '' : `<button type="button" class="tchip tog${hideDone() ? ' on' : ''}" data-act="toggle-done" aria-pressed="${hideDone()}">${hideDone() ? '✓ ' : ''}Hide ${isAdmin() ? 'exported' : 'collected'}</button>`}</div>
    <div class="stats"><div><b>${nToday}</b><span>today</span></div>${isClient() ? `<div><b>${nWeek}</b><span>last 7 days</span></div>` : `<div><b class="${nNew ? 'hot' : ''}">${nNew}</b><span>${isAdmin() ? 'not exported' : 'not collected'}</span></div>`}<div><b>${hideDone() ? nNew : list.length}</b><span>in the list</span></div></div>`);
}

function entryTitle(t, e) {
  const f = t.fields.find(x => x.type === 'text' && e.values[x.id]);
  return f ? e.values[f.id] : (e.code || 'Visit');
}
function entrySummary(t, e) {
  let prod = 0, pcs = 0, ranges = 0, cards = 0, photos = 0;
  for (const f of t.fields) {
    const v = e.values[f.id];
    if (f.type === 'number' && Number(v) > 0) { prod++; pcs += Number(v); }
    if (f.type === 'scan') asArr(v).forEach(r => { ranges++; cards += rangeCount(r) || 0; });
    if (f.type === 'photo') photos += photoList(v).length;
  }
  const parts = [];
  if (photos) parts.push(plural(photos, 'photo'));
  if (prod) parts.push(`${plural(prod, 'product')} · ${pcs} pcs`);
  if (ranges) parts.push(`${plural(ranges, 'range')}${cards ? ` · ${cards} cards` : ''}`);
  const rf = t.fields.find(f => f.type === 'longtext' && e.values[f.id]);
  if (rf) parts.push(`“${e.values[rf.id]}”`);
  return parts.join('  ·  ') || 'No products entered';
}

function whenOf(t, e) {
  const f = t.fields.find(x => x.type === 'datetime' && e.values[x.id]);
  return f ? Number(e.values[f.id]) : e.createdAt;
}
function searchText(t, e) {
  return t.fields.map(f => (f.type === 'photo' ? photoList(e.values[f.id]).map(capOf).join(' ') : asArr(e.values[f.id]).join(' '))).join(' ').toLowerCase() + ' ' + (e.code || '');
}

function renderVisitList() {
  const box = $('#vlist');
  const t = tpl();
  if (!box || !t) return;
  const q = S.search.trim().toLowerCase();
  let list = visibleEntries(t.id).sort((a, b) => whenOf(t, b) - whenOf(t, a));
  if (hideDone()) list = list.filter(e => !exportedAt(e));
  if (q) list = list.filter(e => searchText(t, e).includes(q) || (seesAll() && accName(e.accountId).toLowerCase().includes(q)));
  if (!list.length) {
    box.innerHTML = q ? `<p class="empty">No visits match “${esc(S.search)}”.</p>` : hideDone() && visibleEntries(t.id).length ? `<div class="empty"><b>Nothing waiting</b>Every visit here has been ${isAdmin() ? 'exported' : 'collected'}. Tap “Hide ${isAdmin() ? 'exported' : 'collected'}” to see them.</div>` : (isClient() ? '<div class="empty"><b>No visits yet</b>Visits appear here as soon as they are recorded.</div>' : `<div class="empty"><b>No visits yet</b>Tap <b style="display:inline;font-size:inherit">New visit</b> when you reach a store.</div>`);
    return;
  }
  const dd = t.fields.find(f => f.type === 'dropdown');
  const showWho = seesAll() && S.person === 'all';
  let html = '', cur = '';
  for (const e of list.slice(0, S.limit)) {
    const when = whenOf(t, e);
    const k = dayKey(when);
    if (k !== cur) { cur = k; html += `<h3 class="day">${esc(dayLabel(k))}</h3>`; }
    const job = dd ? e.values[dd.id] : '';
    const x = exportedAt(e);
    const tag = e.pending ? '<span class="tag wait">Waiting to send</span>' : x ? `<span class="tag done">${isAdmin() ? `Exported${e.billedAt ? (skipWhy(e) ? ' · Left out of bill' : ' · Billed') : ''}` : 'Collected'}</span>`
      : isAdmin() && e.billedAt ? `<span class="tag new">New · ${skipWhy(e) ? 'Left out of bill' : 'Billed'}</span>` : e.reExport ? `<span class="tag new">Edited · ${isAdmin() ? 'will export again' : 'admin collects again'}</span>` : '<span class="tag new">New</span>';
    const who = showWho ? `<span class="who">${esc(accName(e.accountId))}</span>` : '';
    html += `<button type="button" class="visit" data-act="edit" data-id="${esc(e.id)}"><span class="st">${esc(entryTitle(t, e))}${job ? `<span class="pill">${esc(job)}</span>` : ''}</span><span class="tm">${fmtTime(when)}</span><span class="sm">${who}${esc(entrySummary(t, e))}</span><span class="tg">${isClient() ? '' : tag}</span></button>`;
  }
  if (list.length > S.limit) html += `<button type="button" class="btn ghost more" data-act="more">Show more (${list.length - S.limit})</button>`;
  html += `<p class="muted small" style="text-align:center;margin-top:18px">${hideDone() ? `Only visits not yet ${isAdmin() ? 'exported' : 'collected'}.` : (isClient() ? 'Shows recent visits. Export covers any dates.' : `Shows the last 31 days, plus anything not ${isAdmin() ? 'exported' : 'collected'} yet.`)}</p>`;
  box.innerHTML = html;
}

VIEWS.export = () => (isClient() ? exportViewClient() : exportViewAdmin()); // helpers have no Export tab
/* ---------------- payment and billing ---------------- */
// Two separate exports. Payment: visits not collected yet, one file per person, marked as exported.
// Billing: everyone's visits dated in a period, one sheet, marked as billed once the admin has checked
// the file. A visit is deleted 30 days after it has both marks; until then it is always kept.
const dayEnd = k => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d + 1).getTime() - 1; };
function monthSpan(back) {
  const d = new Date();
  return { from: dayKey(new Date(d.getFullYear(), d.getMonth() - back, 1).getTime()), to: dayKey(new Date(d.getFullYear(), d.getMonth() - back + 1, 0).getTime()) };
}
const monthOf = key => { const [y, m] = key.split('-').map(Number); return { from: `${y}-${pad(m)}-01`, to: dayKey(new Date(y, m, 0).getTime()) }; };
const fmtKey = k => { const [y, m, d] = k.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
function spanLabel(from, to) {
  const mo = monthOf(from);
  return mo.from === from && mo.to === to ? `${MON[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}` : from === to ? fmtKey(from) : `${fmtKey(from)} to ${fmtKey(to)}`;
}
const people = () => S.accounts.filter(a => a.role !== 'client');

// Every phone that records visits, and when it last had nothing left to send.
function phonesCard(upTo) {
  const today = dayKey(Date.now()), need = upTo && upTo < today ? upTo : today;
  const list = S.devices.map(d => ({ d, a: S.accounts.find(x => x.id === d.accountId) })).filter(x => x.a && x.a.role !== 'client' && x.a.active !== false)
    .sort((p, q) => accSort(p.a, q.a) || (q.d.sentAt || 0) - (p.d.sentAt || 0));
  const good = x => !!x.d.sentAt && dayKey(x.d.sentAt) >= need;
  const n = list.filter(good).length;
  return `<div class="card" id="phones"><h2>Phones</h2><p class="muted small">${n === list.length ? 'Every phone' : `${n} of ${plural(list.length, 'phone')}`} sent everything ${need === today ? 'today' : `on or after ${esc(fmtKey(need))}`}. Check that each time is after that person’s last visit.</p>
    <ul class="hist">${list.map(x => `<li><div><b>${esc(x.a.name)} · ${esc(x.d.name || 'Phone')}${x.d.id === S.uid ? ' (this one)' : ''}</b><span>${x.d.sentAt ? `All sent ${esc(fmtDT(x.d.sentAt))}` : 'Hasn’t reported yet'}</span></div><span class="tag ${good(x) ? 'sent' : 'wait'}">${good(x) ? '✓ Sent' : 'Ask to open app'}</span></li>`).join('')}</ul></div>`;
}
// Tells the admin that this phone has sent everything. A phone sends its changes in the order they
// were made, so when this note arrives, every visit saved before it has arrived too.
const SENT = { busy: false, again: false, last: 0 };
async function reportSent(gap) {
  if (!S.me || !S.started || isClient() || !navigator.onLine) return;
  if (SENT.busy) { SENT.again = true; return; }
  if (Date.now() - SENT.last < (gap || 0)) return;
  SENT.busy = true;
  const at = Date.now();
  try { await Cloud.batch([{ op: 'update', path: `devices/${S.uid}`, data: { sentAt: at } }]); SENT.last = at; } catch (e) { /* reported again next time */ }
  SENT.busy = false;
  if (SENT.again) { SENT.again = false; reportSent(0); }
}

const rulesBanner = () => (S.rulesOld && (S.rulesOld.bills || S.rulesOld.cv) ? '<div class="banner"><p><b>Publish the new database rules.</b> Billing and client accounts can’t work properly until you do: Firebase › Firestore › Rules, paste <b>firestore.rules</b> from this version, then tap Publish.</p></div>' : '');

// Visits paid for but not billed yet can be older than the list on this phone, so they are looked up
// about once a day (and when Billing opens).
async function refreshUnbilled(maxAge) {
  if (!isAdmin() || S.unbilledBusy || !S.accounts.length || !S.templates.length) return;
  if (!S.oldUnbilled) S.oldUnbilled = LS.get('oldUnbilled', []);
  if (!S.billsLoaded) return;
  if (Date.now() - LS.get('unbilledAt', 0) < maxAge && !S.oldUnbilled.some(u => u.sk === undefined) && LS.get('skipVer', 0) === 2) return;
  S.unbilledBusy = true;
  try {
    await flagUnbilled();
    const out = [];
    for (const a of people()) {
      for (const d of await withTimeout(Cloud.queryLive(`accounts/${a.id}/visits`, [['unbilled', '==', true]]), 30000)) {
        const t = tpl(d.data.templateId);
        if (d.data.billedAt || !t) continue;
        out.push({ id: d.id, accountId: a.id, when: whenOf(t, d.data), title: entryTitle(t, d.data), sk: !!skipWhy(d.data, t) });
      }
    }
    S.oldUnbilled = out;
    LS.set('oldUnbilled', out);
    LS.set('unbilledAt', Date.now());
    LS.set('skipVer', 2);
    scheduleRender();
  } catch (e) { /* offline: tried again next time */ }
  S.unbilledBusy = false;
}
// Once: visits exported before billing existed are marked as waiting to be billed.
async function flagUnbilled() {
  if (LS.get('unbilledFlagged', false)) return;
  for (const a of people()) {
    const ops = (await withTimeout(Cloud.queryLive(`accounts/${a.id}/visits`, [['adminExportedAt', '>', 0]]), 30000))
      .filter(d => !d.data.billedAt && d.data.unbilled !== true).map(d => ({ op: 'update', path: `accounts/${a.id}/visits/${d.id}`, data: { unbilled: true } }));
    for (let i = 0; i < ops.length; i += 450) await withTimeout(Cloud.batch(ops.slice(i, i + 450)), 60000);
  }
  LS.set('unbilledFlagged', true);
}
// What still has to be billed: visits dated in a period already billed (late), and past months.
function billGaps() {
  const out = { late: [], months: [] };
  if (!isAdmin() || !S.billsLoaded) return out;
  const here = new Map(S.entries.map(e => [e.id, e])), names = new Set(people().map(a => a.id)), list = [];
  S.entries.forEach(e => { const t = tpl(e.templateId); if (t && !e.billedAt && !skipWhy(e, t)) list.push({ id: e.id, accountId: e.accountId, when: whenOf(t, e), title: entryTitle(t, e) }); });
  (S.oldUnbilled || []).forEach(u => { if (!here.has(u.id) && names.has(u.accountId) && !u.sk) list.push(u); });
  const bills = S.bills.filter(b => !b.late), thisMonth = dayKey(Date.now()).slice(0, 7), months = {};
  list.forEach(u => {
    const k = dayKey(u.when), b = bills.find(x => k >= x.from && k <= x.to);
    if (b) { out.late.push(Object.assign({ bill: b }, u)); return; }
    const mo = k.slice(0, 7);
    if (mo >= thisMonth) return;
    const m = months[mo] || (months[mo] = { key: mo, n: 0, first: k });
    m.n++;
    if (k < m.first) m.first = k;
  });
  out.late.sort((a, b) => a.when - b.when);
  out.months = Object.values(months).sort((a, b) => (a.key < b.key ? -1 : 1)).map(m => {
    const mo = monthOf(m.key + '-01'), part = bills.some(b => b.from <= mo.to && b.to >= mo.from);
    return { n: m.n, from: part ? m.first : mo.from, to: mo.to };
  });
  return out;
}
function billBanner() {
  const g = billGaps();
  if (g.late.length) {
    const spans = [...new Set(g.late.map(u => spanLabel(u.bill.from, u.bill.to)))];
    return `<div class="banner"><p><b>${plural(g.late.length, 'late visit')}</b> ${g.late.length === 1 ? 'isn’t' : 'aren’t'} in the bill you made for ${esc(spans.join(', '))}.</p><button type="button" class="btn pink" data-act="go-bill">See</button></div>`;
  }
  if (g.months.length && new Date().getDate() >= 5) return `<div class="banner"><p><b>Not billed yet:</b> ${esc(g.months.map(m => spanLabel(m.from, m.to)).join(', '))}.</p><button type="button" class="btn pink" data-act="go-bill">Bill</button></div>`;
  return '';
}

/* ----- payment ----- */
function adminGroups(upTo) {
  const end = upTo ? dayEnd(upTo) : Infinity, out = [];
  for (const a of people()) {
    for (const t of S.templates) {
      const fresh = S.entries.filter(e => e.accountId === a.id && e.templateId === t.id && !e.adminExportedAt && whenOf(t, e) <= end);
      if (fresh.length) out.push({ acc: a, t, fresh });
    }
  }
  return out;
}
function exportViewAdmin() {
  const bill = S.exTab === 'bill';
  setTop(`<h1>Export</h1><div class="chiprow">${[['pay', 'Payment'], ['bill', 'Billing']].map(([k, n]) => `<button type="button" class="tchip tog${(k === 'bill') === bill ? ' on' : ''}" data-act="ex-tab" data-tab="${k}" aria-pressed="${(k === 'bill') === bill}">${n}</button>`).join('')}</div>
    <p class="sub">${bill ? 'Everyone’s visits for the dates you choose: one Excel sheet and the photos, in one ZIP.' : 'Visits you haven’t exported yet, one file per person, all in one ZIP.'}</p>`);
  if (bill) billView(); else payView();
}
function payView() {
  const lm = monthSpan(1);
  setMain(`${rulesBanner()}<div id="phoneBox">${phonesCard(S.payTo)}</div>
    <div class="card"><label class="fld"><span class="lab">Include visits dated up to</span><input type="date" id="payTo" value="${esc(S.payTo || '')}"></label>
      <div class="pchips"><button type="button" class="pchip${S.payTo ? '' : ' on'}" data-act="pay-to" data-to="">Everything</button><button type="button" class="pchip${S.payTo === lm.to ? ' on' : ''}" data-act="pay-to" data-to="${lm.to}">End of last month (${esc(fmtKey(lm.to))})</button></div>
      <div id="payAll">${payAll()}</div></div>
    <div id="payEach">${payEach()}</div>${exportHistory(S.exports)}`);
}
// Redraws the counts without touching the date box (so the phone's date picker stays open).
function payRefresh() {
  if (!$('#payAll')) return;
  $('#payAll').innerHTML = payAll(); $('#payEach').innerHTML = payEach(); $('#phoneBox').innerHTML = phonesCard(S.payTo);
  const lm = monthSpan(1);
  $$('.pchip[data-act="pay-to"]').forEach(b => b.classList.toggle('on', b.dataset.to === (S.payTo || '') && (b.dataset.to === '' || b.dataset.to === lm.to)));
}
function payAll() {
  const sum = gs => gs.reduce((s, g) => s + g.fresh.length, 0);
  const groups = adminGroups(S.payTo), total = sum(groups), later = S.payTo ? sum(adminGroups()) - total : 0;
  return `<div class="exphead"><div><h2>Everyone</h2><p class="muted small">${total ? `One ZIP · ${plural(groups.length, 'file')} · ${plural(total, 'visit')}` : 'Nothing to export'}</p></div><div class="big ${total ? 'hot' : ''}">${total}<small>new</small></div></div>
    ${later ? `<p class="muted small" id="payLater">${plural(later, 'later visit')} ${later === 1 ? 'stays' : 'stay'} new for your next payment export.</p>` : ''}
    <button type="button" class="btn pink wide" data-act="export-all" ${total ? '' : 'disabled'}>${total ? 'Export all' : 'Nothing new to export'}</button>
    ${total ? '<button type="button" class="link" data-act="export-all-dl">Save to this device instead of sharing</button>' : ''}`;
}
function payEach() {
  const groups = adminGroups(S.payTo);
  return people().map(a => {
    const rows = S.templates.filter(t => groups.some(g => g.acc.id === a.id && g.t.id === t.id) || (!t.archived && (a.role === 'admin' || (a.templateIds || []).includes(t.id))));
    if (!rows.length) return '';
    return `<div class="card"><h2>${esc(a.name)}${a.role === 'admin' ? '<span class="on small" style="margin-left:6px">You</span>' : ''}</h2><ul class="hist">${rows.map(t => {
      const g = groups.find(x => x.acc.id === a.id && x.t.id === t.id), n = g ? g.fresh.length : 0;
      const last = S.exports.filter(x => x.accountId === a.id && x.templateId === t.id).sort((p, q) => q.at - p.at)[0];
      return `<li><div><b>${esc(t.name)} · ${n} new</b><span>${last ? `Last export ${esc(fmtDT(last.at))}` : 'Not exported yet'}</span></div><button type="button" class="btn ghost" data-act="export-one" data-acc="${esc(a.id)}" data-tid="${esc(t.id)}" ${n ? '' : 'disabled'}>Export</button></li>`;
    }).join('')}</ul></div>`;
  }).join('');
}
function exportHistory(list) {
  const rows = [], runs = {};
  list.slice().sort((a, b) => b.at - a.at).forEach(x => {
    if (x.run && runs[x.run]) { runs[x.run].xs.push(x); return; }
    const r = { at: x.at, run: x.run || null, xs: [x] };
    if (x.run) runs[x.run] = r;
    rows.push(r);
  });
  if (!rows.length) return '';
  return `<h3 class="h">Previous payment exports</h3><ul class="hist">${rows.slice(0, 30).map(r => {
    const n = r.xs.reduce((s, x) => s + x.count, 0);
    return `<li><div><b>${esc(fmtDT(r.at))} · ${plural(n, 'visit')}</b><span>${esc(r.run ? `${plural(r.xs.length, 'file')} · ${r.run}.zip` : `${accName(r.xs[0].accountId)} · ${r.xs[0].fileName}`)}</span></div><button type="button" class="btn ghost" data-act="${r.run ? 'reshare-run' : 'reshare'}" data-id="${esc(r.run || r.xs[0].id)}">Share again</button><button type="button" class="btn danger" data-act="del-export" data-id="${esc(r.run || r.xs[0].id)}" aria-label="Delete from the history">Delete</button></li>`;
  }).join('')}</ul><p class="muted small">“Share again” rebuilds the same visits as they are now, for 30 days. It doesn’t change what counts as new.</p>`;
}
// The files themselves are never stored; these only forget a line of the history. Marks on visits stay.
async function deleteExport(id) {
  const xs = S.exports.filter(x => x.run === id || x.id === id);
  if (!xs.length || !(await confirmBox('Delete this payment export from the history?', `You can’t use Share again for it any more. Its ${plural(xs.reduce((s, x) => s + x.count, 0), 'visit')} stay marked as exported. Files you already saved are not affected.`, 'Delete', true))) return;
  try { await withTimeout(commit(xs.map(x => ({ op: 'delete', path: `accounts/${x.accountId}/exports/${x.id}` })), 'Could not delete it'), 20000); } catch (e) { if (e && e.code === 'timeout') toast('Not deleted yet. It will be once this phone is online.'); return; }
  const gone = new Set(xs.map(x => x.id));
  S.exports = S.exports.filter(x => !gone.has(x.id));
  VIEWS.export(); toast('Deleted from the history');
}
async function deleteBill(id) {
  const b = S.bills.find(x => x.id === id);
  if (!b || !(await confirmBox(`Delete the bill for ${b.late ? 'late visits' : spanLabel(b.from, b.to)} from the history?`, `Its visits stay marked as billed, and files you already saved are not affected.${b.late ? '' : ' If a visit from that period still arrives later, it shows under “Not billed yet” instead of as a late visit.'}`, 'Delete', true))) return;
  try { await withTimeout(commit([{ op: 'delete', path: `bills/${id}` }], 'Could not delete it'), 20000); } catch (e) { if (e && e.code === 'timeout') toast('Not deleted yet. It will be once this phone is online.'); return; }
  S.bills = S.bills.filter(x => x.id !== id);
  VIEWS.export(); toast('Deleted from the history');
}
const runName = stamp => `${FILE_APP}_Payment_${stamp}${S.payTo ? `_up_to_${S.payTo}` : ''}`;
async function visitsOf(x) { // the visits in an earlier export, including ones no longer listed on this phone
  const have = new Map(S.entries.map(e => [e.id, e])), list = [];
  for (const id of x.visitIds) {
    if (have.has(id)) { list.push(have.get(id)); continue; }
    try { const d = await Cloud.get(`accounts/${x.accountId}/visits/${id}`); if (d) list.push(Object.assign({}, d, { id, accountId: x.accountId })); } catch (e) { /* skip */ }
  }
  return list;
}

/* ----- what stays out of the bill ----- */
// Mileage, expenses and the like are kept and paid as usual but never go to the client. The choice
// is shared by the admin's phones in bills/settings (a place the database rules already keep admin-only;
// late/count/at are there so that an earlier version of the app reads it as an empty bill).
const normal = s => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toUpperCase();
const SKIP_JOBS = ['MILEAGE', 'ERPORCARPARK'], SKIP_STORES = [];
const skipTplByName = t => /^EXPENSES?$/.test(normal(t.name));
const jobField = t => t.fields.find(f => f.type === 'dropdown' && (normal(f.label) === 'JOB TYPE' || f.id === 'f_job')) || null;
const storeField = t => t.fields.find(f => f.type === 'text' && normal(f.label) === 'STORE NUMBER') || t.fields.find(f => f.type === 'text') || null;
// A Job Type or template added after the last save follows the usual choice for its name.
const jobOut = j => { const c = S.billSkip, k = normal(j); return c && c.seenJobs.includes(k) ? c.jobs.includes(k) : SKIP_JOBS.includes(k); };
const tplOut = t => { const c = S.billSkip; return c && c.seenTpls.includes(t.id) ? c.tpls.includes(t.id) : skipTplByName(t); };
const storesOut = () => (S.billSkip ? S.billSkip.stores : SKIP_STORES);
function jobChoices() {
  const m = new Map();
  S.templates.filter(t => !t.archived).forEach(t => { const f = jobField(t); ((f && f.options) || []).forEach(o => { if (!m.has(normal(o))) m.set(normal(o), o); }); });
  return [...m.values()];
}
// Why a visit stays out of the bill (a short label), or '' when it belongs in it.
function skipWhy(e, t) {
  t = t || tpl(e.templateId);
  if (!t) return '';
  if (tplOut(t)) return t.name;
  const jf = jobField(t), job = jf && e.values && e.values[jf.id];
  if (job && jobOut(job)) return String(job);
  const sf = storeField(t), st = normal(sf && e.values && e.values[sf.id]);
  return (st && storesOut().find(n => { const k = normal(n); return k && (st === k || (st.startsWith(k) && /[^A-Z0-9]/.test(st[k.length]))); })) || '';
}
function skipSummary() {
  const list = [...liveTemplates().filter(tplOut).map(t => t.name), ...jobChoices().filter(jobOut)], have = new Set(list.map(normal));
  storesOut().forEach(n => { if (!have.has(normal(n))) list.push(n); });
  return list.join(', ') || 'Nothing. Every entry goes in the bill.';
}
const whyCounts = rows => { const m = {}; rows.forEach(r => { m[r.why] = (m[r.why] || 0) + 1; }); return Object.keys(m).sort((a, b) => m[b] - m[a]).map(k => `${m[k]} ${k}`).join(', '); };
async function editSkip() {
  const tpls = liveTemplates(), jobs = jobChoices();
  const box = (kind, v, label, on) => `<label class="vf"><input type="checkbox" data-sk="${kind}" value="${esc(v)}" ${on ? 'checked' : ''}><span>${esc(label)}</span></label>`;
  const r = await modal({
    title: 'Leave out of the bill',
    html: `<p class="muted small">Ticked entries never go in a billing file. They stay in your payment export.</p>
      <h3 class="sec">Job Types</h3>${jobs.map(j => box('job', normal(j), j, jobOut(j))).join('') || '<p class="muted small">None yet.</p>'}
      <h3 class="sec">Whole templates</h3>${tpls.map(t => box('tpl', t.id, t.name, tplOut(t))).join('')}
      <label class="fld" style="margin-top:12px"><span class="lab">Also when STORE NUMBER is (one per line)</span><textarea id="skStores" rows="3" autocomplete="off" placeholder="e.g. Test">${esc(storesOut().join('\n'))}</textarea></label><p class="err" id="skErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Save', primary: true }],
    validate: (id, d) => {
      if (id !== 'ok' || $$('[data-sk="tpl"]', d).some(x => !x.checked)) return true;
      $('#skErr', d).textContent = 'Leave at least one template unticked, or the bill would be empty.'; return false;
    }
  });
  if (r.id !== 'ok') return;
  const on = k => $$(`[data-sk="${k}"]`, r.el).filter(x => x.checked).map(x => x.value), seen = k => $$(`[data-sk="${k}"]`, r.el).map(x => x.value), old = S.billSkip;
  // keep what was chosen for Job Types and templates that aren't listed right now
  const c = { late: true, count: 0, at: 0, from: '', to: '', fileName: '', jobs: on('job').concat(old ? old.jobs.filter(j => !seen('job').includes(j)) : []), seenJobs: [...new Set(seen('job').concat(old ? old.seenJobs : []))],
    tpls: on('tpl').concat(old ? old.tpls.filter(t => !seen('tpl').includes(t)) : []), seenTpls: [...new Set(seen('tpl').concat(old ? old.seenTpls : []))],
    stores: $('#skStores', r.el).value.split('\n').map(s => s.trim()).filter(Boolean) };
  S.billSkip = c;
  LS.set('unbilledAt', 0);
  commit([{ op: 'set', path: 'bills/settings', data: c }], 'Could not save the list').catch(() => {});
  VIEWS.export();
  toast('Saved');
}
// Entries that stay out of bills are marked as done once their month is over and dealt with, so they
// are cleared 30 days later like the rest. Only after they were exported for payment.
async function finishSkipped() {
  const bills = S.bills.filter(b => !b.late), before = monthSpan(1).from, list = new Map();
  S.entries.forEach(e => { const t = tpl(e.templateId); if (t && !e.billedAt && e.adminExportedAt && !e.pending && skipWhy(e, t)) list.set(e.id, { id: e.id, accountId: e.accountId, when: whenOf(t, e) }); });
  (S.oldUnbilled || []).forEach(u => { if (u.sk && !S.entries.some(e => e.id === u.id)) list.set(u.id, u); });
  const ops = [];
  list.forEach(u => {
    const k = dayKey(u.when), b = bills.find(x => k >= x.from && k <= x.to);
    if (b || k < before) ops.push({ op: 'update', path: `accounts/${u.accountId}/visits/${u.id}`, data: { billedAt: Date.now(), billId: b ? b.id : 'none', unbilled: false } });
  });
  for (let i = 0; i < ops.length; i += 400) await withTimeout(Cloud.batch(ops.slice(i, i + 400)), 60000);
  if (ops.length) { const gone = new Set(ops.map(o => o.path.split('/').pop())); S.oldUnbilled = (S.oldUnbilled || []).filter(u => !gone.has(u.id)); LS.set('oldUnbilled', S.oldUnbilled); }
}

/* ----- billing ----- */
function billState() {
  if (!S.bx) S.bx = monthSpan(1);
  return S.bx;
}
function readBill() {
  const c = billState();
  if ($('#bxF') && $('#bxF').value) c.from = $('#bxF').value;
  if ($('#bxT') && $('#bxT').value) c.to = $('#bxT').value;
  const lm = monthSpan(1), tm = { from: monthSpan(0).from, to: dayKey(Date.now()) };
  $$('.pchip[data-act="bill-span"]').forEach(b => { const s = b.dataset.k === 'last' ? lm : tm; b.classList.toggle('on', s.from === c.from && s.to === c.to); });
  return c;
}
function billView() {
  refreshUnbilled(3600e3);
  const c = billState(), lm = monthSpan(1), g = billGaps(), p = LS.get('billFile', null), on = (a, b) => (c.from === a && c.to === b ? ' on' : '');
  const today = dayKey(Date.now());
  let html = rulesBanner();
  if (p) html += `<div class="card" id="billReady"><h2>Check the file, then mark it</h2><p><b>${esc(p.late ? 'Late visits' : spanLabel(p.from, p.to))}</b> · ${plural(p.items.filter(i => !i.sk).length, 'visit')} · made ${esc(fmtDT(p.at))}</p>${p.out ? `<p class="muted small">Left out: ${esc(p.out)}</p>` : ''}<p class="muted small">${esc(p.fileName)}</p>
      <button type="button" class="btn pink wide" data-act="bill-mark">Mark as billed</button><button type="button" class="link" data-act="bill-drop">Don’t mark, forget this file</button></div>`;
  if (g.late.length) {
    const bills = [...new Map(g.late.map(u => [`${u.bill.from}|${u.bill.to}`, u.bill])).values()];
    html += `<div class="card late" id="billLate"><h2>${plural(g.late.length, 'late visit')}</h2><p class="muted small">Dated in a period you have already billed, but not in that bill. Bill only these, or make the whole period again.</p>
      <ul class="hist">${g.late.slice(0, 50).map(u => `<li><div><b>${esc(u.title)}</b><span>${esc(accName(u.accountId))} · ${esc(fmtDT(u.when))}</span></div></li>`).join('')}</ul>
      <button type="button" class="btn pink wide" data-act="bill-late">Make a file of late visits</button>
      ${bills.map(b => `<button type="button" class="link" data-act="bill-make" data-from="${b.from}" data-to="${b.to}">Make ${esc(spanLabel(b.from, b.to))} again in full</button>`).join('')}</div>`;
  }
  html += `<div class="card" id="bxForm"><h2>Make a billing file</h2>
      <div class="pchips" style="margin-top:12px"><button type="button" class="pchip${on(lm.from, lm.to)}" data-act="bill-span" data-k="last">Last month (${esc(spanLabel(lm.from, lm.to))})</button><button type="button" class="pchip${on(monthSpan(0).from, today)}" data-act="bill-span" data-k="this">This month so far</button></div>
      <div class="cxdates"><label class="fld"><span class="lab">From</span><input type="date" id="bxF" value="${esc(c.from)}"></label><label class="fld"><span class="lab">To</span><input type="date" id="bxT" value="${esc(c.to)}"></label></div>
      <p class="err" id="bxErr"></p>
      <button type="button" class="btn ${p ? 'ghost' : 'pink'} wide" data-act="bill-make">Make billing file</button>
      <p class="muted small" style="margin-top:12px">One sheet with everyone’s visits, yours included. ACCOUNT and TEMPLATE columns show whose each one is. Making a file changes nothing until you mark it as billed.${BILL_HINT ? ` ${BILL_HINT}` : ''}</p></div>
    <div class="card" id="billSkip"><h2>Leave out of the bill</h2><p class="muted small">${esc(skipSummary())}</p><button type="button" class="btn ghost wide" data-act="bill-skip">Change</button></div>`;
  if (g.months.length) html += `<div class="card" id="billMonths"><h2>Not billed yet</h2><p class="muted small">These visits are kept until you bill them.</p><ul class="hist">${g.months.map(m => `<li><div><b>${esc(spanLabel(m.from, m.to))}</b><span>${plural(m.n, 'visit')}</span></div><button type="button" class="btn ghost" data-act="bill-make" data-from="${m.from}" data-to="${m.to}">Make file</button></li>`).join('')}</ul></div>`;
  html += phonesCard(c.to);
  const hist = S.bills.slice().sort((a, b) => b.at - a.at).slice(0, 24);
  if (hist.length) html += `<h3 class="h">Billed</h3><ul class="hist">${hist.map(b => `<li><div><b>${esc(b.late ? 'Late visits' : spanLabel(b.from, b.to))} · ${plural(b.count, 'visit')}</b><span>Marked ${esc(fmtDT(b.at))} · ${esc(b.fileName)}</span></div><button type="button" class="btn danger" data-act="del-bill" data-id="${esc(b.id)}">Delete</button></li>`).join('')}</ul>`;
  setMain(html);
}
// Everyone's visits dated from..to, straight from the database (never from this phone's copy).
async function billRows(from, to) {
  const a0 = dayStart(from), a1 = dayEnd(to), rows = [];
  let lost = 0;
  await withTimeout(Cloud.getFromServer('config/setup'), 15000); // must be online
  for (const a of people()) { // a visit's date can be changed, so look a little earlier and at everything after
    (await withTimeout(Cloud.queryLive(`accounts/${a.id}/visits`, [['createdAt', '>=', a0 - 7 * 864e5]]), 60000)).forEach(d => {
      const e = Object.assign({}, d.data, { id: d.id, accountId: a.id }), t = tpl(e.templateId);
      if (!t) { lost++; return; }
      const w = whenOf(t, e);
      if (w >= a0 && w <= a1) rows.push({ e, t, w });
    });
  }
  return { rows, lost };
}
async function lateRows(ids) {
  const rows = [];
  await withTimeout(Cloud.getFromServer('config/setup'), 15000);
  for (const u of ids) {
    const d = await withTimeout(Cloud.getFromServer(`accounts/${u.accountId}/visits/${u.id}`), 15000), t = d && tpl(d.templateId);
    if (t) rows.push({ e: Object.assign({}, d, { id: u.id, accountId: u.accountId }), t, w: whenOf(t, d) });
  }
  return { rows, lost: 0 };
}
// One sheet for every template: columns with the same name are joined, and a column only one
// template has (such as CREW) keeps its place and stays blank for the others.
function billSheet(rows, opts) {
  const o1 = Object.assign({ who: 'ACCOUNT', sheet: 'Billing' }, opts);
  const norm = s => String(s).trim().replace(/\s+/g, ' ').toUpperCase(), sets = new Map();
  rows.forEach(r => {
    if (sets.has(r.t.id)) return;
    const n = {};
    sets.set(r.t.id, sheetCols(r.t).map(c => { const k = norm(c.label); n[k] = (n[k] || 0) + 1; return Object.assign({ key: `${k}#${n[k]}` }, c); }));
  });
  const order = [];
  [...sets.values()].sort((a, b) => b.length - a.length).forEach(cols => {
    let at = -1;
    cols.forEach(c => { const i = order.findIndex(o => o.key === c.key); if (i >= 0) at = i; else order.splice(++at, 0, c); });
  });
  const has = n => order.some(o => o.key === `${n}#1`);
  const names = o1.names || rowNames(rows), byKey = new Map([...sets].map(([id, cols]) => [id, new Map(cols.map(c => [c.key, c]))]));
  const out = rows.slice().sort((a, b) => a.w - b.w || a.e.createdAt - b.e.createdAt).map(r => [{ s: accName(r.e.accountId) }, { s: r.t.name }]
    .concat(order.map(o => { const c = byKey.get(r.t.id).get(o.key); return c ? c.cell(r.e, names.get(r.e.id)) : null; })));
  return XLSXLite.build({ sheetName: o1.sheet, headers: [has(o1.who) ? 'ACCOUNT NAME' : o1.who, has('TEMPLATE') ? 'TEMPLATE NAME' : 'TEMPLATE'].concat(order.map(o => o.label)), rows: out });
}
async function makeBill(span, late) {
  if (S.billBusy) return;
  if (!S.billsLoaded) { toast('Still loading. Try again in a moment.'); return; }
  const c = span || readBill(), err = $('#bxErr');
  if (err) err.textContent = '';
  if (!late && c.from > c.to) { if (err) err.textContent = 'The start date is after the end date.'; return; }
  if (span) S.bx = { from: span.from, to: span.to };
  S.billBusy = true;
  toast('Collecting visits…', { ms: 60000 });
  let got;
  try { got = late ? await lateRows(late) : await billRows(c.from, c.to); } catch (e) { toast('Billing needs an internet connection. Please try again.'); return; } finally { S.billBusy = false; }
  got.rows.forEach(r => { r.why = skipWhy(r.e, r.t); });
  const rows = got.rows.filter(r => !r.why), outs = got.rows.filter(r => r.why), leftOut = whyCounts(outs);
  if (!rows.length && outs.length) { toast('Nothing to bill', { ms: 1000 }); await modal({ title: 'Nothing to bill', html: `<p>Every entry for those dates is left out of the bill: ${esc(leftOut)}.</p>` }); return; }
  if (!rows.length) { toast(late ? 'Those visits are no longer there' : 'No visits for those dates'); if (late) LS.set('unbilledAt', 0); return; }
  const days = rows.map(r => dayKey(r.w)).sort(), from = late ? days[0] : c.from, to = late ? days[days.length - 1] : c.to;
  const base = `${FILE_APP}_Billing_${late ? 'late_visits' : `${from}_to_${to}`}_made_${fileStamp()}`;
  let made;
  S.billBusy = true;
  try { made = await billFile(rows, base); } catch (e) { toast('Could not collect everything. Nothing was made. Check the internet connection and try again.', { ms: 6000 }); return; } finally { S.billBusy = false; }
  const file = made.file, fileName = file.name;
  const before = rows.filter(r => r.e.billedAt).length, unpaid = rows.filter(r => !r.e.adminExportedAt).length, all = got.rows.every(r => r.e.billedAt);
  if (!all) LS.set('billFile', { late: !!late, from, to, at: Date.now(), fileName, out: leftOut, items: got.rows.map(r => Object.assign({ id: r.e.id, a: r.e.accountId, u: r.e.updatedAt || 0 }, r.why ? { sk: 1 } : {})) });
  const per = people().map(a => ({ a, n: rows.filter(r => r.e.accountId === a.id).length })).filter(x => x.n);
  const notes = [];
  if (to >= dayKey(Date.now()) && !late) notes.push('This period isn’t over yet. Visits saved after this will show as late.');
  if (unpaid) notes.push(`${plural(unpaid, 'visit')} ${unpaid === 1 ? 'isn’t' : 'aren’t'} in a payment export yet, so ${unpaid === 1 ? 'it' : 'they'} can still be changed. Best to do the payment export first.`);
  if (before) notes.push(before === rows.length ? 'All of these were already marked as billed.' : `${plural(before, 'visit')} ${before === 1 ? 'was' : 'were'} already billed before.`);
  if (made.missing) notes.push(`${plural(made.missing, 'photo')} ${made.missing === 1 ? 'is' : 'are'} no longer stored and ${made.missing === 1 ? 'shows' : 'show'} as “(missing)”.`);
  if (got.lost) notes.push(`${plural(got.lost, 'visit')} left out: the template no longer exists.`);
  toast(`${plural(rows.length, 'visit')} ready`, { ms: 1500 });
  if (S.view === 'export') VIEWS.export();
  await modal({ title: 'Billing file ready', html: `<p><b>${esc(late ? 'Late visits' : spanLabel(from, to))}</b> · ${plural(rows.length, 'visit')}${made.note ? ` · ${made.note}` : ''}</p><p class="muted small">${esc(per.map(x => `${x.a.name} ${x.n}`).join(' · '))}</p>${outs.length ? `<p class="note" id="leftOut" style="margin-top:10px"><b>${plural(outs.length, 'entry', 'entries')} left out:</b> ${esc(leftOut)}</p>` : ''}${notes.map(n => `<p class="note" style="margin-top:10px">${esc(n)}</p>`).join('')}${all ? '' : '<p class="muted small" style="margin-top:10px">Check the file, then come back here and tap <b>Mark as billed</b>.</p>'}`,
    buttons: [{ id: 'cancel', label: 'Close' }, { id: 'ok', label: 'Share', primary: true }], validate: id => { if (id === 'ok') shareFiles([file]); return true; } });
}
// Marks exactly the visits in the file. If any was added, changed or deleted since, the file has to be made again.
async function markBilled() {
  const p = LS.get('billFile', null);
  if (!p || S.billBusy) return;
  const what = p.late ? 'the late visits' : spanLabel(p.from, p.to);
  const nIn = p.items.filter(i => !i.sk).length, nOut = p.items.length - nIn;
  if (!(await confirmBox(`Mark ${what} as billed?`, `${plural(nIn, 'visit')}${nOut ? `, and ${plural(nOut, 'left-out entry', 'left-out entries')} as done` : ''}. They can’t be changed after this. Each one is deleted 30 days after it is both exported for payment and billed, so keep your Excel file safe.`, 'Mark as billed'))) return;
  S.billBusy = true;
  toast('Checking the visits…', { ms: 60000 });
  let rows;
  try { rows = (p.late ? await lateRows(p.items.map(i => ({ id: i.id, accountId: i.a }))) : await billRows(p.from, p.to)).rows; } catch (e) { toast('Marking needs an internet connection. Please try again.'); return; } finally { S.billBusy = false; }
  rows.forEach(r => { r.why = skipWhy(r.e, r.t); });
  // only what is, or was, in the file has to match it; left-out entries are simply marked along
  const now = new Map(rows.filter(r => !r.why).map(r => [r.e.id, r.e])), was = new Map(p.items.filter(i => !i.sk).map(i => [i.id, i]));
  const gone = [...was.keys()].filter(id => !now.has(id)).length, added = [...now.keys()].filter(id => !was.has(id)).length;
  const edited = [...was.values()].filter(i => now.has(i.id) && (now.get(i.id).updatedAt || 0) !== i.u).length;
  if (gone || added || edited) {
    const bits = [added && `${added} added`, edited && `${edited} changed`, gone && `${gone} deleted or left out`].filter(Boolean).join(', ');
    toast('Not marked', { ms: 1500 });
    const r = await modal({ title: 'The visits have changed', html: `<p>Since you made this file: ${bits}. Nothing was marked. Make the file again so your bill matches.</p>`, buttons: [{ id: 'cancel', label: 'Close' }, { id: 'ok', label: 'Make it again', primary: true }] });
    if (r.id === 'ok') makeBill(p.late ? null : { from: p.from, to: p.to }, p.late ? [...now.values()].map(e => ({ id: e.id, accountId: e.accountId })) : null);
    return;
  }
  const at = Date.now(), id = uid('b_'), todo = rows.filter(r => !r.e.billedAt);
  const ops = todo.map(r => ({ op: 'update', path: visitPath(r.e), data: { billedAt: at, billId: id, unbilled: false } }));
  const bill = { at, from: p.from, to: p.to, late: !!p.late, count: nIn, out: p.out || '', added: todo.length, fileName: p.fileName };
  ops.push({ op: 'set', path: `bills/${id}`, data: bill });
  try { await withTimeout(commit(ops, 'Could not mark the visits'), 60000); } catch (e) { if (e && e.code === 'timeout') toast('Could not confirm. Check the internet connection, then tap Mark as billed again.', { ms: 6000 }); return; }
  const done = new Set(todo.map(r => r.e.id));
  S.entries.forEach(e => { if (done.has(e.id)) Object.assign(e, { billedAt: at, billId: id, unbilled: false }); });
  if (!S.bills.some(b => b.id === id)) S.bills.push(Object.assign({ id }, bill));
  S.oldUnbilled = (S.oldUnbilled || []).filter(u => !done.has(u.id));
  LS.set('oldUnbilled', S.oldUnbilled);
  LS.set('billFile', null);
  if (S.view === 'export') VIEWS.export();
  toast(`${plural(nIn, 'visit')} marked as billed`);
}
const FILE_APP = 'Shelfie';
// Columns of one visit: photos by file name (a link only in the billing ZIP), then their captions.
function sheetCols(t) {
  const out = exportCols(t).map(f => ({ label: f.label, cell: e => cellFor(f, e.values[f.id]) }));
  photoFields(t).forEach(f => {
    for (let i = 0; i < photoMax(f); i++) out.push({ label: `${f.label} ${i + 1}`, cell: (e, names) => { const p = photoList(e.values[f.id])[i]; return p ? names[p.id] : null; } });
    for (let i = 0; i < photoMax(f); i++) out.push({ label: `${f.label} ${i + 1} CAPTION`, cell: e => { const p = photoList(e.values[f.id])[i]; return p && capOf(p) ? { s: capOf(p) } : null; } });
  });
  return out;
}
// Photo names: date_store.jpg, then _2, _3 for the same visit. Another visit to that store on that day,
// by anyone in the same file, gets b, c, … so that no two photos ever share a name.
function rowNames(rows) {
  const used = new Set(), out = new Map();
  rows.slice().sort((a, b) => a.e.createdAt - b.e.createdAt || (a.e.id < b.e.id ? -1 : 1)).forEach(r => {
    const d = new Date(whenOf(r.t, r.e)), pics = [].concat(...photoFields(r.t).map(f => photoList(r.e.values[f.id]).slice(0, photoMax(f))));
    const store = String(entryTitle(r.t, r.e)).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'visit', base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${store}`, names = {};
    for (let n = 1; pics.length; n++) {
      const b = base + (n === 1 ? '' : n <= 26 ? String.fromCharCode(96 + n) : `-${n}`), list = pics.map((p, k) => `${b}${k ? '_' + (k + 1) : ''}.jpg`);
      if (list.some(x => used.has(x.toLowerCase()))) continue;
      list.forEach((x, k) => { used.add(x.toLowerCase()); names[pics[k].id] = { s: x }; });
      break;
    }
    out.set(r.e.id, names);
  });
  return out;
}
// The billing file: one ZIP with the Excel sheet and every photo in it, the sheet linking to each photo.
const BILL_HINT = 'The ZIP also holds the photos, so a full month is large (roughly 130 MB for 600 photos). Best made on a computer.';
async function billFile(rows, base) {
  const names = rowNames(rows), jobs = [], files = [];
  rows.forEach(r => { const n = names.get(r.e.id); Object.keys(n).forEach(id => jobs.push({ acc: r.e.accountId, id, cell: n[id] })); });
  let next = 0, done = 0, missing = 0, stop = false;
  const say = () => toast(`Collecting photos: ${done} of ${jobs.length}`, { ms: 60000 });
  const work = async () => {
    while (next < jobs.length && !stop) {
      const j = jobs[next++];
      let d;
      try {
        for (let go = 0; ; go++) { try { d = await withTimeout(Cloud.getFromServer(photoPath(j.acc, j.id)), 30000); break; } catch (e) { if (go >= 2 || stop) throw e; } }
      } catch (e) { stop = true; throw e; }
      const u8 = d ? Cloud.toBytes(d.data) : null, name = j.cell.s;
      if (u8) { files.push({ name: `${base}/photos/${name}`, data: u8 }); j.cell.link = `photos/${name}`; } else { missing++; j.cell.s = `${name} (missing)`; }
      if (++done % 10 === 0) say();
    }
  };
  if (jobs.length) say();
  await Promise.all(Array.from({ length: 6 }, work));
  files.sort((a, b) => (a.name < b.name ? -1 : 1));
  const parts = XLSXLite.zipParts([{ name: `${base}/${base}.xlsx`, data: billSheet(rows, { names }) }].concat(files));
  return { file: new File(parts, base + '.zip', { type: 'application/zip' }), note: plural(files.length, 'photo'), missing };
}
/* ---------------- client export ---------------- */
// A client exports any dates, for everyone or one account, as often as they like.
// It reads straight from the database and never marks anything as exported.
function cxState() {
  if (!S.cx) { const d = new Date(); S.cx = { acc: 'all', earliest: false, from: dayKey(new Date(d.getFullYear(), d.getMonth(), 1).getTime()), to: dayKey(Date.now()) }; }
  return S.cx;
}
function exportViewClient() {
  setTop('<h1>Export</h1><p class="sub">Choose whose visits and the dates. Exporting doesn’t change anything for your admin.</p>');
  const tpls = liveTemplates();
  if (!tpls.length) { setMain('<div class="empty"><b>No template yet</b>Your admin hasn’t set one up yet.</div>'); return; }
  const c = cxState(), people = S.accounts.filter(a => a.role !== 'client');
  setMain(`<div class="card" id="cxForm">
      <label class="fld"><span class="lab">Whose visits</span><select id="cxA"><option value="all">All accounts</option>${people.map(a => `<option value="${esc(a.id)}" ${a.id === c.acc ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <label class="tgl"><span><b>From the earliest visit</b><small>Ignores the start date</small></span><input type="checkbox" id="cxE" ${c.earliest ? 'checked' : ''}></label>
      <div class="cxdates"><label class="fld"><span class="lab">From</span><input type="date" id="cxF" value="${esc(c.from)}" ${c.earliest ? 'disabled' : ''}></label>
        <label class="fld"><span class="lab">To</span><input type="date" id="cxTo" value="${esc(c.to)}"></label></div>
      <p class="err" id="cxErr"></p>
      <button type="button" class="btn pink wide" data-act="client-export">Export</button>
      <p class="muted small" id="cxLeft" style="text-align:center;margin-top:8px">${S.cxUsed != null ? `${Math.max(0, CLIENT_DAILY - S.cxUsed)} of ${CLIENT_DAILY} exports left today` : `Up to ${CLIENT_DAILY} exports a day`}</p>
      <p class="muted small" style="margin-top:12px">One Excel file with one sheet, holding everything you can see here. NAME and TEMPLATE columns show whose visit it is and which form it is from, and photos are listed by file name (open them in the app). Visits and photos stay here for at least 30 days after your admin’s export.</p></div>`);
}
function readCX() {
  const c = cxState(), g = id => $('#' + id);
  if (g('cxA')) c.acc = g('cxA').value;
  if (g('cxE')) c.earliest = g('cxE').checked;
  if (g('cxF') && g('cxF').value) c.from = g('cxF').value;
  if (g('cxTo') && g('cxTo').value) c.to = g('cxTo').value;
  if (g('cxF')) g('cxF').disabled = c.earliest;
  return c;
}
// Up to 5 client exports a day per client account (all its phones together). The database rules
// keep the count; a Singapore day runs midnight to midnight.
const CLIENT_DAILY = 5;
const sgDay = () => Math.floor((Date.now() + 8 * 3600e3) / 864e5);
async function exportsToday() {
  const u = await withTimeout(Cloud.getFromServer(`usage/${myAcc()}`), 15000); // must be online
  return u && u.day === sgDay() ? u.count || 0 : 0;
}
const dayStart = k => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
async function clientExport() {
  const c = readCX(), err = $('#cxErr');
  if (err) err.textContent = '';
  const fromMs = c.earliest ? null : dayStart(c.from), toMs = dayStart(c.to) + 864e5 - 1;
  if (fromMs != null && fromMs > toMs) { if (err) err.textContent = 'The start date is after the end date.'; return; }
  const accs = S.accounts.filter(a => a.role !== 'client' && (c.acc === 'all' || a.id === c.acc));
  let used;
  try { used = await exportsToday(); } catch (e) { toast('Exporting needs an internet connection. Please try again.'); return; }
  if (used >= CLIENT_DAILY) { await modal({ title: 'Daily limit reached', html: `<p>This account has used today’s ${CLIENT_DAILY} exports. You can export again from midnight.</p>` }); return; }
  toast('Collecting visits…', { ms: 60000 });
  const rows = [];
  try {
    const filters = [], names = new Set(accs.map(a => a.id));
    if (fromMs != null) filters.push(['createdAt', '>=', fromMs - 2 * 864e5]); // a little margin: a visit's time can be edited
    if (toMs + 15 * 864e5 < Date.now()) filters.push(['createdAt', '<=', toMs + 15 * 864e5]);
    (await withTimeout(Cloud.queryLive(`clientViews/${myAcc()}/visits`, filters), 60000)).forEach(d => {
      const e = Object.assign({}, d.data, { id: d.id }), t = tpl(e.templateId);
      if (!t || t.archived || !names.has(e.accountId)) return;
      const w = whenOf(t, e);
      if ((fromMs == null || w >= fromMs) && w <= toMs) rows.push({ e, t, w });
    });
  } catch (e) { toast('Exporting needs an internet connection. Please try again.'); return; }
  if (!rows.length) { toast('No visits for those choices. This didn’t count as an export.'); return; }
  try { // count it (the rules refuse a 6th)
    await withTimeout(commit([{ op: 'set', path: `usage/${myAcc()}`, data: { day: sgDay(), count: used + 1, at: Date.now() } }], 'Could not count the export'), 15000);
  } catch (e) { await modal({ title: 'Daily limit reached', html: `<p>This account has used today’s ${CLIENT_DAILY} exports. You can export again from midnight.</p>` }); return; }
  S.cxUsed = used + 1;
  const first = dayKey(Math.min(...rows.map(r => r.w)));
  const base = `Shelfie_${c.acc === 'all' ? 'All' : safeName(accName(c.acc))}_${c.earliest ? first : c.from}_to_${c.to}`;
  const file = new File([billSheet(rows, { who: 'NAME', sheet: 'Visits' })], base + '.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  toast(`${plural(rows.length, 'visit')} ready`, { ms: 1500 });
  const left = $('#cxLeft');
  if (left) left.textContent = `${Math.max(0, CLIENT_DAILY - S.cxUsed)} of ${CLIENT_DAILY} exports left today`;
  await modal({ title: 'File ready', html: `<p>${esc(file.name)}</p><p class="muted small">${plural(rows.length, 'visit')}</p>`, buttons: [{ id: 'cancel', label: 'Close' }, { id: 'ok', label: 'Share', primary: true }],
    validate: id => { if (id === 'ok') shareFiles([file]); return true; } });
}
VIEWS.templates = () => {
  setTop(`<h1>Templates</h1><p class="sub">Each template has its own fields and Excel columns. Helpers only see the ones you give them on the Team tab.</p>`);
  const active = tpl();
  const users = t => S.accounts.filter(a => a.role !== 'admin' && (a.templateIds || []).includes(t.id)).map(a => a.name);
  const card = t => `<button type="button" class="card tpl" data-act="edit-tpl" data-id="${esc(t.id)}"><h2>${esc(t.name)}${active && t.id === active.id ? '<span class="on">In use</span>' : ''}</h2><p class="muted small">${plural(exportCols(t).length + photoFields(t).reduce((n, f) => n + photoMax(f) * 2, 0), 'column')} · sheet ${esc(XLSXLite.safeSheetName(t.sheetName || t.name))} · ${users(t).length ? 'helpers: ' + esc(users(t).join(', ')) : 'no helpers yet'}</p></button>`;
  const removed = S.templates.filter(t => t.archived);
  setMain(`${liveTemplates().map(card).join('')}
    <div class="row"><button type="button" class="btn pink" data-act="new-tpl">${svg('plus')} New template</button><button type="button" class="btn ghost" data-act="import-tpl">Import template file</button></div>
    <p class="muted small" style="margin-top:14px">Products change? Open the template and add, rename, reorder or remove fields. Visits already saved keep their numbers.</p>
    ${removed.length ? `<h3 class="h">Removed templates</h3><ul class="hist">${removed.map(t => `<li><div><b>${esc(t.name)}</b><span>Hidden from everyone. Its visits are kept.</span></div><button type="button" class="btn ghost" data-act="restore-tpl" data-id="${esc(t.id)}">Bring back</button><button type="button" class="btn danger" data-act="wipe-tpl" data-id="${esc(t.id)}">Delete</button></li>`).join('')}</ul>` : ''}`);
};

VIEWS.settings = () => {
  setTop(`<h1>Settings</h1><p class="sub">Shelfie ${APP_VERSION}</p>`);
  const s = settings();
  const a = S.me.account || {};
  const d = S.me.device || {};
  setMain(`<div class="card"><h2>${esc(a.name || '')}</h2><p class="muted small">${isAdmin() ? 'Admin: sees and exports everyone’s visits' : isClient() ? 'Client: sees everyone’s visits (view only) and can export any dates. Exporting never changes anything for the admin.' : 'Helper: adds, edits and sees only this account’s visits. Your admin exports them.'}</p>
      <p class="muted small">This phone: ${esc(d.name || deviceName())}${d.joinedAt ? `, joined ${esc(fmtDate(d.joinedAt))}` : ''} · ${syncLabel().replace(/<[^>]+>/g, '')}</p></div>
    <div class="card">
      <label class="tgl"><span><b>Beep on scan</b><small>Muted when the phone is on silent</small></span><input type="checkbox" data-set="sound" ${s.sound ? 'checked' : ''}></label>
      <label class="tgl"><span><b>Vibrate on scan</b><small>Android phones only</small></span><input type="checkbox" data-set="vibrate" ${s.vibrate ? 'checked' : ''}></label>
    </div>
    <div class="card"><h2>Scanner check</h2><p class="muted small">If scanning won't start, this shows which part is missing or blocked.</p>
      <div class="row" style="margin-top:12px"><button type="button" class="btn ghost" data-act="check">Check scanner</button></div><div id="chk" class="small"></div></div>
    ${isAdmin() ? `<div class="card"><h2>Backup</h2><p class="muted small">Saves every template and every visit from everyone into one file. Keep one somewhere safe now and then. Photos are not in this file; they are in each billing ZIP.</p>
      <div class="row" style="margin-top:12px"><button type="button" class="btn pink" data-act="backup">Save backup file</button>${S.oldCount ? '<button type="button" class="btn ghost" data-act="import-old">Move in visits from the earlier version</button>' : ''}</div></div>
    <div class="card"><h2>Free up space</h2><p class="muted small">Visits are deleted by themselves 30 days after they are both exported for payment and billed. Photos use the most space. If you need the space sooner, you can clear them now.</p>
      <div class="row" style="margin-top:12px"><button type="button" class="btn ghost" data-act="free-space">Choose what to clear</button></div></div>` : ''}`);
};

{ // a client doesn't scan: no scanner settings
  const base = VIEWS.settings;
  VIEWS.settings = () => { base(); if (isClient()) $$('#main [data-set], #main [data-act="check"]').forEach(el => { const c = el.closest('.card'); if (c) c.remove(); }); };
}

/* ---------------- team (admin) ---------------- */
const roleRank = r => (r === 'admin' ? 0 : r === 'client' ? 2 : 1);
const accSort = (a, b) => roleRank(a.role) - roleRank(b.role) || String(a.name).localeCompare(String(b.name));
VIEWS.team = () => {
  setTop(`<h1>Team</h1><p class="sub">Add helpers and clients, send their join links, and choose what each of them sees.</p>`);
  const card = a => {
    const devs = S.devices.filter(d => d.accountId === a.id).length;
    const tn = (a.templateIds || []).map(id => tpl(id)).filter(t => t && !t.archived).map(t => t.name);
    const what = a.role === 'admin' ? 'all templates, everyone’s visits' : a.role === 'client' ? `sees ${liveTemplates().filter(t => cvOf(a.id) && cvOf(a.id).views[t.id]).map(t => t.name + (cvOf(a.id).views[t.id] === 'all' ? '' : ` (${fieldsNote(t, cvOf(a.id).views[t.id])})`)).join(', ') || 'no template yet'}, view only` : (tn.length ? tn.join(', ') : 'no template yet');
    return `<button type="button" class="card tpl" data-act="open-acc" data-id="${esc(a.id)}"><h2>${esc(a.name)}${a.role === 'admin' ? '<span class="on">You · admin</span>' : ''}${a.role === 'client' ? '<span class="on">Client</span>' : ''}${a.active === false ? '<span class="off">Switched off</span>' : ''}</h2><p class="muted small">${devs}/${a.maxDevices} ${a.maxDevices === 1 ? 'phone' : 'phones'} · ${esc(what)}</p></button>`;
  };
  const all = S.accounts.slice().sort(accSort), off = all.filter(a => a.active === false);
  let cards = all.filter(a => a.active !== false).map(card).join('');
  if (off.length) cards += `<button type="button" class="link offtoggle" data-act="toggle-off" aria-expanded="${!!S.showOff}">${S.showOff ? 'Hide' : 'Show'} switched-off (${off.length})</button>${S.showOff ? off.map(card).join('') : ''}`;
  setMain(`${cards}<div class="row"><button type="button" class="btn pink" data-act="add-helper">${svg('plus')} Add helper</button><button type="button" class="btn ghost" data-act="add-client">${svg('plus')} Add client</button></div>`);
};
async function addHelper() {
  const tpls = liveTemplates();
  const r = await modal({
    title: 'Add helper',
    html: `<label class="fld"><span class="lab">Name (shown on their visits and file names)</span><input id="ahName" type="text" placeholder="e.g. Ali, or Team B" autocomplete="off"></label>
      <label class="fld"><span class="lab">Phones that can use this account</span><select id="ahMax"><option value="1">1 phone</option><option value="2">2 phones (shared team)</option><option value="3">3 phones</option></select></label>
      <p class="lab" style="margin-top:6px">Templates they can use</p>
      ${tpls.map((t, i) => `<label class="tgl"><span><b>${esc(t.name)}</b></span><input type="checkbox" data-tpl="${esc(t.id)}" ${i === 0 ? 'checked' : ''}></label>`).join('') || '<p class="muted small">No templates yet. You can add them later.</p>'}
      <p class="err" id="ahErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Create', primary: true }],
    onOpen: d => $('#ahName', d).focus(),
    validate: (id, d) => {
      if (id !== 'ok') return true;
      const n = $('#ahName', d).value.trim();
      if (!n) { $('#ahErr', d).textContent = 'Give the helper a name.'; return false; }
      if (S.accounts.some(a => a.name.toLowerCase() === n.toLowerCase())) { $('#ahErr', d).textContent = 'Someone already has that name.'; return false; }
      return true;
    }
  });
  if (r.id !== 'ok') return;
  const name = $('#ahName', r.el).value.trim();
  const maxDevices = Number($('#ahMax', r.el).value) || 1;
  const templateIds = $$('[data-tpl]', r.el).filter(x => x.checked).map(x => x.dataset.tpl);
  const id = 'h_' + newJoinCode().slice(0, 8).toLowerCase();
  const code = newJoinCode();
  const acc = { name, role: 'helper', maxDevices, deviceCount: 0, active: true, templateIds, joinCode: code, createdAt: Date.now() };
  commit([{ op: 'set', path: `accounts/${id}`, data: acc }, { op: 'set', path: `joinCodes/${code}`, data: { accountId: id, name } }], 'Could not add the helper').catch(() => {});
  S.accounts.push(Object.assign({ id }, acc));
  showLink(name, code);
  scheduleRender();
}
/* ---------------- what each client may see ---------------- */
// A database can't hide one field of a visit from someone allowed to read that visit, so clients never
// read the visits themselves. Each client has its own copies under clientViews/{client}, holding only
// the templates and fields the admin chose. The phone that saves a visit writes the copies too; the
// admin's phone rebuilds them when the choice changes and repairs any that are missing or out of date.
// config/clientViews: { v, list: [{ id, v, ready, views: { templateId: 'all' or [field ids] } }] }.
// v goes up with every change; a visit's cv says which version its copies were made with.
const cvList = () => (S.cv && S.cv.list) || [];
const cvOf = id => cvList().find(c => c.id === id) || null;
const copyPath = (cid, vid) => `clientViews/${cid}/visits/${vid}`;
const stable = x => JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce((o, q) => { if (v[q] !== undefined) o[q] = v[q]; return o; }, {}) : v));
const alwaysShown = t => (t.fields.find(f => f.type === 'datetime') || {}).id; // the list and the dates in an export need it
const pickable = t => t.fields.filter(f => f.type !== 'section');
function clientTpl(t, view) { // the template as this client gets it: nothing about hidden fields
  if (view === 'all') return Object.assign(clone(t), { all: true, show: [] });
  const fields = [];
  let head = null;
  t.fields.forEach(f => {
    if (f.type === 'section') { head = f; return; }
    if (!view.includes(f.id)) return;
    if (head) { fields.push(head); head = null; }
    fields.push(f);
  });
  return clone({ id: t.id, name: t.name, sheetName: t.sheetName || t.name, createdAt: t.createdAt || 0, archived: !!t.archived, fields, all: false, show: view });
}
function clientVisit(e, c) {
  const view = c.views[e.templateId], all = view === 'all', t = tpl(e.templateId);
  if (!view) return null;
  const values = {}, auto = t && t.fields.find(f => f.type === 'autoid');
  Object.keys(e.values || {}).forEach(k => { if (all || view.includes(k)) values[k] = e.values[k]; });
  return { accountId: e.accountId, templateId: e.templateId, code: all || (auto && view.includes(auto.id)) ? e.code || '' : '', values, createdAt: e.createdAt, updatedAt: e.updatedAt || 0, day: e.day || dayKey(e.createdAt) };
}
function sendCopies(e, gone) {
  const ops = [];
  cvList().forEach(c => {
    if (!c.views[e.templateId]) return;
    ops.push(gone ? { op: 'delete', path: copyPath(c.id, e.id) } : { op: 'set', path: copyPath(c.id, e.id), data: clientVisit(e, c) });
  });
  // right after the visit itself, one at a time: a copy refused because this phone has an old choice is put right by the admin's phone
  if (ops.length) setTimeout(() => ops.forEach(o => Cloud.batch([o]).catch(() => {})), 0);
}
const cvTplOps = t => cvList().filter(c => c.views[t.id]).map(c => ({ op: 'set', path: `clientViews/${c.id}/templates/${t.id}`, data: clientTpl(t, c.views[t.id]) }));
// Saves a client's choice (views) or forgets the client (null), then rebuilds its copies.
function setViews(id, views) {
  const was = cvOf(id), v = Math.max(Date.now(), ((S.cv && S.cv.v) || 0) + 1), ops = [];
  const list = cvList().filter(c => c.id !== id);
  if (views) list.push({ id, v, ready: 0, views });
  S.cv = { v, list };
  S.cvMine = true;
  Object.keys((was && was.views) || {}).forEach(tid => { if (!views || !views[tid]) ops.push({ op: 'delete', path: `clientViews/${id}/templates/${tid}` }); });
  Object.keys(views || {}).forEach(tid => { const t = tpl(tid); if (t) ops.push({ op: 'set', path: `clientViews/${id}/templates/${tid}`, data: clientTpl(t, views[tid]) }); });
  ops.push({ op: 'set', path: 'config/clientViews', data: S.cv });
  return ops;
}
function onViews(d) {
  S.cv = d; S.cvLoaded = true;
  if (!isAdmin()) return;
  S.rulesOld = Object.assign({}, S.rulesOld, { cv: false });
  planViews(1500);
  scheduleRender();
}
function planViews(ms) { if (isAdmin()) { clearTimeout(S.cvTimer); S.cvTimer = setTimeout(workViews, ms); } }
async function workViews() {
  if (!isAdmin() || !S.cvLoaded || !navigator.onLine) return;
  if (S.cvBusy) { planViews(1500); return; }
  S.cvBusy = true;
  let again = 0;
  try {
    if (!S.cv) await firstViews();
    else if (cvList().some(c => c.ready !== c.v)) {
      if (S.cvMine || S.cvWaited) await buildViews(); else { S.cvWaited = true; again = 20000; } // another admin device may be doing it
    } else { S.cvWaited = false; await repairViews(); await auditViews(); }
  } catch (e) { console.warn('client copies', e); again = 60000; }
  S.cvBusy = false;
  if (again) planViews(again);
}
// Clients added before this version keep seeing everything until the admin chooses.
async function firstViews() {
  if (await withTimeout(Cloud.getFromServer('config/clientViews'), 15000)) return;
  const accs = await withTimeout(Cloud.queryLive('accounts', []), 20000), tpls = (await withTimeout(Cloud.queryLive('templates', []), 20000)).map(d => Object.assign({}, d.data, { id: d.id }));
  const v = Date.now(), views = {};
  tpls.forEach(t => { views[t.id] = 'all'; });
  const cv = { v, list: accs.filter(a => a.data.role === 'client').map(a => ({ id: a.id, v, ready: 0, views })) };
  const ops = [].concat(...cv.list.map(c => tpls.map(t => ({ op: 'set', path: `clientViews/${c.id}/templates/${t.id}`, data: clientTpl(t, 'all') }))));
  S.cvMine = true;
  await withTimeout(Cloud.batch(ops.concat([{ op: 'set', path: 'config/clientViews', data: cv }])), 30000);
}
const runOps = async ops => { for (let i = 0; i < ops.length; i += 400) await withTimeout(Cloud.batch(ops.slice(i, i + 400)), 60000); };
// Makes every copy for the clients whose choice changed. Anything now hidden is removed first.
async function buildViews() {
  const ver = S.cv.v, todo = cvList().filter(c => c.ready !== c.v), rows = [];
  for (const a of (await withTimeout(Cloud.queryLive('accounts', []), 20000)).filter(x => x.data.role !== 'client')) {
    (await withTimeout(Cloud.queryLive(`accounts/${a.id}/visits`, []), 60000)).forEach(d => rows.push(Object.assign({}, d.data, { id: d.id, accountId: a.id })));
  }
  for (const c of todo) {
    const have = new Map((await withTimeout(Cloud.queryLive(`clientViews/${c.id}/visits`, []), 60000)).map(d => [d.id, stable(d.data)])), put = [];
    rows.forEach(e => {
      const d = clientVisit(e, c);
      if (!d) return;
      if (have.get(e.id) !== stable(d)) put.push({ op: 'set', path: copyPath(c.id, e.id), data: d, had: have.has(e.id) });
      have.delete(e.id);
    });
    await runOps([...have.keys()].map(id => ({ op: 'delete', path: copyPath(c.id, id) })));
    await runOps(put.sort((a, b) => b.had - a.had));
  }
  // visits the phones still follow get the new version, so only later arrivals need a repair
  const since = Date.now() - 32 * 864e5, seen = rows.filter(e => (e.cv || 0) < ver && (!e.adminExportedAt || e.createdAt >= since));
  seen.forEach(e => S.cvDone.set(e.id, e.updatedAt || 0));
  for (let i = 0; i < seen.length; i += 400) {
    const ops = seen.slice(i, i + 400).map(e => ({ op: 'update', path: visitPath(e), data: { cv: ver } }));
    try { await withTimeout(Cloud.batch(ops), 60000); } catch (x) { // one was deleted meanwhile: do the rest one by one
      if (x && x.code === 'timeout') throw x;
      for (const o of ops) await Cloud.batch([o]).catch(() => {});
    }
  }
  const now = await withTimeout(Cloud.getFromServer('config/clientViews'), 15000);
  if (!now) return;
  now.list.forEach(c => { if (todo.some(x => x.id === c.id && x.v === c.v)) c.ready = c.v; });
  await withTimeout(Cloud.batch([{ op: 'set', path: 'config/clientViews', data: now }]), 20000);
  S.cv = now; S.cvMine = false; S.cvWaited = false;
  if (todo.length) toast(`${todo.map(c => accName(c.id)).join(', ')}: updated what they see`);
  planViews(1500);
}
// Visits that came from a phone with an older choice, or an older version of the app.
async function repairViews() {
  if (!cvList().length) return;
  const need = S.entries.filter(e => !e.pending && (cvList().some(c => (e.cv || 0) < c.v) || (S.cvDone.has(e.id) && S.cvDone.get(e.id) !== (e.updatedAt || 0))));
  for (const e of need.slice(0, 300)) await fixCopies(e);
  if (need.length > 300) planViews(3000);
}
async function fixCopies(e) {
  const ops = cvList().map(c => ({ c, d: clientVisit(e, c) })).map(x => (x.d ? { op: 'set', path: copyPath(x.c.id, e.id), data: x.d } : { op: 'delete', path: copyPath(x.c.id, e.id) }));
  const at = e.updatedAt || 0;
  try { await withTimeout(Cloud.batch(ops.concat([{ op: 'update', path: visitPath(e), data: { cv: S.cv.v } }])), 20000); S.cvDone.set(e.id, at); } catch (x) { if (x && x.code === 'timeout') throw x; }
}
// Once a day: compares the last week's copies with the visits, in case one was missed or left behind.
async function auditViews() {
  if (!cvList().length || Date.now() - LS.get('viewsAudit', 0) < 864e5 || !S.entries.length) return;
  const from = Date.now() - 8 * 864e5, recent = S.entries.filter(e => !e.pending && e.createdAt >= from), bad = new Set();
  for (const c of cvList()) {
    const have = new Map((await withTimeout(Cloud.queryLive(`clientViews/${c.id}/visits`, [['createdAt', '>=', from]]), 30000)).map(d => [d.id, d.data]));
    recent.forEach(e => { const d = clientVisit(e, c), h = have.get(e.id); if (d ? !h || stable(h) !== stable(d) : h) bad.add(e); have.delete(e.id); });
    for (const [id, d] of have) { // no longer on this phone: gone from the database too?
      if (!(await withTimeout(Cloud.getFromServer(`accounts/${d.accountId}/visits/${id}`), 15000))) await Cloud.batch([{ op: 'delete', path: copyPath(c.id, id) }]);
    }
  }
  for (const e of bad) await fixCopies(e);
  LS.set('viewsAudit', Date.now());
}

/* ----- choosing it, in the client's panel ----- */
const fieldsNote = (t, view) => (view === 'all' ? 'All fields' : `${pickable(t).filter(f => view.includes(f.id)).length} of ${pickable(t).length} fields`);
function viewsHTML(views) {
  const rows = liveTemplates().map(t => `<div class="vrow"><label class="tgl"><span><b>${esc(t.name)}</b><small>${views[t.id] ? esc(fieldsNote(t, views[t.id])) : 'Hidden from this client'}</small></span><input type="checkbox" data-vtpl="${esc(t.id)}" ${views[t.id] ? 'checked' : ''}></label>${views[t.id] ? `<button type="button" class="btn ghost" data-act="view-fields" data-tid="${esc(t.id)}">Choose fields</button>` : ''}</div>`).join('');
  return rows || '<p class="muted small">No templates yet.</p>';
}
function readViews() { // template switches on the panel
  $$('#aeForm [data-vtpl]').forEach(x => {
    const id = x.dataset.vtpl;
    if (x.checked && !AE.views[id]) AE.views[id] = AE.kept[id] || 'all';
    else if (!x.checked && AE.views[id]) { AE.kept[id] = AE.views[id]; delete AE.views[id]; }
  });
}
async function chooseFields(tid) {
  const t = tpl(tid), view = AE.views[tid], fixed = alwaysShown(t), on = f => view === 'all' || view.includes(f.id) || f.id === fixed;
  let sec = '';
  const r = await modal({
    title: `${t.name}: what ${AE.a.name} sees`,
    html: `<label class="tgl"><span><b>All fields</b><small>Also any field you add later</small></span><input type="checkbox" id="vfAll" ${view === 'all' ? 'checked' : ''}></label>
      <div id="vfList" ${view === 'all' ? 'hidden' : ''}><p class="row" style="margin:10px 0 4px"><button type="button" class="link" id="vfOn">Tick all</button><button type="button" class="link" id="vfOff">Untick all</button></p>
      ${t.fields.map(f => { if (f.type === 'section') { sec = f.label; return `<h3 class="sec">${esc(sec)}</h3>`; }
        return `<label class="vf"><input type="checkbox" value="${esc(f.id)}" ${on(f) ? 'checked' : ''} ${f.id === fixed ? 'disabled' : ''}><span>${esc(f.label)}${f.id === fixed ? '<small>Always shown</small>' : f.type === 'photo' ? '<small>Each photo has the date, time, store number, GPS and caption printed on it</small>' : ''}</span></label>`; }).join('')}</div><p class="err" id="vfErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Done', primary: true }],
    onOpen: d => {
      $('#vfAll', d).onchange = e => { $('#vfList', d).hidden = e.target.checked; };
      const all = v => $$('#vfList input', d).forEach(x => { if (!x.disabled) x.checked = v; });
      $('#vfOn', d).onclick = () => all(true); $('#vfOff', d).onclick = () => all(false);
    },
    validate: (id, d) => {
      if (id !== 'ok' || $('#vfAll', d).checked || $$('#vfList input', d).some(x => x.checked && !x.disabled)) return true;
      $('#vfErr', d).textContent = 'Tick at least one field.'; return false;
    }
  });
  if (r.id !== 'ok' || !AE) return;
  AE.views[tid] = $('#vfAll', r.el).checked ? 'all' : $$('#vfList input', r.el).filter(x => x.checked).map(x => x.value);
  renderAE();
}
async function addClient() {
  if (!S.cvLoaded || !S.cv) { toast(S.rulesOld && S.rulesOld.cv ? 'Publish the new database rules first' : 'Still loading. Try again in a moment.'); return; }
  const r = await modal({
    title: 'Add client',
    html: `<p class="muted small">A client sees everyone’s visits for the templates you choose, view only, and can export any dates. Exporting never marks anything as exported for you.</p>
      <label class="fld"><span class="lab">Name</span><input id="acName" type="text" value="${S.accounts.some(a => a.name === 'Client Account') ? '' : 'Client Account'}" placeholder="e.g. Client Account" autocomplete="off"></label>
      <label class="fld"><span class="lab">Phones that can use this account</span><select id="acMax">${[1, 2, 3, 4, 5].map(n => `<option value="${n}">${n === 1 ? '1 phone' : n + ' phones'}</option>`).join('')}</select></label>
      <h3 class="sec">Templates this client can see</h3>${liveTemplates().map(t => `<label class="tgl"><span><b>${esc(t.name)}</b></span><input type="checkbox" data-actpl="${esc(t.id)}"></label>`).join('')}
      <p class="muted small">Starts with all fields. To hide some, open the client on the Team tab before you send the link.</p>
      <p class="err" id="acErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Create', primary: true }],
    onOpen: d => $('#acName', d).focus(),
    validate: (id, d) => {
      if (id !== 'ok') return true;
      const n = $('#acName', d).value.trim();
      if (!n) { $('#acErr', d).textContent = 'Give the client account a name.'; return false; }
      if (S.accounts.some(a => a.name.toLowerCase() === n.toLowerCase())) { $('#acErr', d).textContent = 'Someone already has that name.'; return false; }
      if (!$$('[data-actpl]', d).some(x => x.checked)) { $('#acErr', d).textContent = 'Choose at least one template.'; return false; }
      return true;
    }
  });
  if (r.id !== 'ok') return;
  const name = $('#acName', r.el).value.trim();
  const maxDevices = Math.min(5, Math.max(1, Number($('#acMax', r.el).value) || 1));
  const id = 'c_' + newJoinCode().slice(0, 8).toLowerCase();
  const code = newJoinCode();
  const acc = { name, role: 'client', maxDevices, deviceCount: 0, active: true, templateIds: [], joinCode: code, createdAt: Date.now() };
  commit([{ op: 'set', path: `accounts/${id}`, data: acc }, { op: 'set', path: `joinCodes/${code}`, data: { accountId: id, name } }].concat(setViews(id, $$('[data-actpl]', r.el).filter(x => x.checked).reduce((o, x) => Object.assign(o, { [x.dataset.actpl]: 'all' }), {}))), 'Could not add the client').then(() => planViews(0), () => {});
  S.accounts.push(Object.assign({ id }, acc));
  showLink(name, code);
  scheduleRender();
}
async function showLink(name, code) {
  const link = joinLink(code);
  const r = await modal({
    title: `${name}'s join link`,
    html: `<p>Send this link to ${esc(name)}. Opening it lets a phone join this account.</p><p class="linkbox">${esc(link)}</p><p class="muted small">On iPhone it shows the code ${esc(fmtCode(code))} to paste into Shelfie after adding it to the Home Screen.</p>`,
    buttons: [{ id: 'copy', label: 'Copy link' }, { id: 'share', label: 'Share', primary: true }]
  });
  if (r.id === 'copy') copyText(link, 'Link copied');
  if (r.id === 'share') shareLink(name, link);
}
function copyText(text, done) {
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast(done), () => toast('Could not copy. Press and hold the link to copy it.'));
  else toast('Could not copy. Press and hold the link to copy it.');
}
function shareLink(name, link) {
  if (navigator.share) navigator.share({ title: 'Shelfie', text: `Join Shelfie as ${name}:`, url: link }).catch(err => { if (!err || err.name !== 'AbortError') copyText(link, 'Link copied'); });
  else copyText(link, 'Link copied');
}

let AE = null;
function openAccount(id) {
  const a = S.accounts.find(x => x.id === id);
  if (!a) return;
  const cv = cvOf(id);
  AE = { id, a: clone(a), dirty: false, views: clone((cv && cv.views) || {}), kept: {} };
  renderAE();
}
function renderAE() {
  const a = AE.a, adm = a.role === 'admin';
  const devs = S.devices.filter(d => d.accountId === AE.id).sort((x, y) => (y.lastSeen || 0) - (x.lastSeen || 0));
  const link = joinLink(a.joinCode);
  const tpls = S.templates.filter(t => !t.archived);
  const html = `<div class="pbar"><button type="button" data-act="ae-cancel">Cancel</button><h2>${adm ? 'Admin account' : a.role === 'client' ? 'Client' : 'Helper'}</h2><button type="button" class="save" data-act="ae-save">Save</button></div>
    <div class="pbody"><div class="pin" id="aeForm">
      ${a.active === false ? '<p class="note">This account is switched off. Its phones can’t open or send visits until you switch it back on.</p>' : ''}
      <label class="fld"><span class="lab">Name</span><input id="aeName" type="text" value="${esc(a.name)}" autocomplete="off"></label>
      <label class="fld"><span class="lab">${adm ? 'Phones and computers that can use the admin account' : 'Phones that can use this account'}</span><select id="aeMax">${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${(a.maxDevices || 2) === n ? 'selected' : ''}>${n === 1 ? '1 phone' : n + ' phones'}</option>`).join('')}</select></label>
      ${adm ? '' : a.role === 'client' ? `<p class="note">A client sees everyone’s visits, view only, and can export any dates. Exporting never changes anything for you.</p><h3 class="sec">What this client sees</h3>${S.cvLoaded && S.cv ? viewsHTML(AE.views) : `<p class="muted small">${S.rulesOld && S.rulesOld.cv ? 'Publish the new database rules to choose this.' : 'Loading…'}</p>`}` : `<h3 class="sec">Templates</h3>${tpls.map(t => `<label class="tgl"><span><b>${esc(t.name)}</b></span><input type="checkbox" data-tpl="${esc(t.id)}" ${(a.templateIds || []).includes(t.id) ? 'checked' : ''}></label>`).join('') || '<p class="muted small">No templates yet.</p>'}`}
      <h3 class="sec">${adm ? 'Admin link' : 'Join link'}</h3>
      <p class="linkbox">${esc(link)}</p>
      <div class="row"><button type="button" class="btn ghost" data-act="copy-link">Copy link</button><button type="button" class="btn pink" data-act="share-link">Share</button></div>
      <button type="button" class="link" data-act="new-link">Make a new link (the old one stops working)</button>
      ${adm ? '<p class="muted small">Anyone with the admin link can see and change everything. Keep it to yourself.</p>' : ''}
      <h3 class="sec">Phones (${devs.length} of ${a.maxDevices || 2})</h3>
      ${devs.length ? `<ul class="hist">${devs.map(d => `<li><div><b>${esc(d.name || 'Phone')}${d.id === S.uid ? ' (this one)' : ''}</b><span>Joined ${esc(fmtDate(d.joinedAt || Date.now()))} · last used ${esc(fmtDT(d.lastSeen || d.joinedAt || Date.now()))}</span></div><button type="button" class="btn ghost" data-act="remove-dev" data-id="${esc(d.id)}">Remove</button></li>`).join('')}</ul>` : '<p class="muted small">No phones yet. Send the link.</p>'}
      ${adm ? '' : `<div class="delrow"><button type="button" class="btn ${a.active === false ? 'pink' : 'danger'} wide" data-act="toggle-acc">${a.active === false ? 'Switch this account back on' : 'Switch this account off'}</button>
        ${a.role === 'client' ? '<button type="button" class="link dangerlink" data-act="delete-acc">Delete this client…</button>' : `<button type="button" class="link dangerlink" data-act="delete-acc">Delete this helper…</button>
        <p class="muted small">Delete only works once all of ${esc(a.name)}’s visits have been exported.</p>`}</div>`}
    </div></div>`;
  const body = $('#panel .pbody');
  const keep = panelOpen && body ? body.scrollTop : 0;
  openPanel(html, () => leaveAE());
  const nb = $('#panel .pbody');
  if (nb) nb.scrollTop = keep;
}
function readAE() {
  const a = AE.a;
  const n = $('#aeName');
  if (n) a.name = n.value.trim() || a.name;
  const m = $('#aeMax');
  if (m) a.maxDevices = Number(m.value) || 1;
  if (a.role === 'client') readViews();
  if (a.role !== 'admin') a.templateIds = $$('#aeForm [data-tpl]').filter(x => x.checked).map(x => x.dataset.tpl);
}
function saveAE() {
  readAE();
  const a = AE.a;
  if (!a.name) { toast('Give the account a name'); return; }
  if (S.accounts.some(x => x.id !== AE.id && x.name.toLowerCase() === a.name.toLowerCase())) { toast('Someone already has that name'); return; }
  const data = { name: a.name, maxDevices: a.maxDevices };
  if (a.role !== 'admin') data.templateIds = a.templateIds;
  const was = cvOf(AE.id), change = a.role === 'client' && S.cvLoaded && S.cv && stable((was && was.views) || {}) !== stable(AE.views);
  if (change && !Object.keys(AE.views).length) { toast('Choose at least one template'); return; }
  commit([{ op: 'update', path: `accounts/${AE.id}`, data }, { op: 'update', path: `joinCodes/${a.joinCode}`, data: { name: a.name } }].concat(change ? setViews(AE.id, clone(AE.views)) : []), 'Could not save the account').then(() => { if (change) planViews(0); }, () => {});
  const i = S.accounts.findIndex(x => x.id === AE.id);
  if (i >= 0) S.accounts[i] = Object.assign({}, S.accounts[i], data);
  AE = null;
  closePanel();
  show(S.view);
  toast(change ? `${a.name} saved. Updating what they see…` : `${a.name} saved`, change ? { ms: 20000 } : null);
}
async function leaveAE() {
  readAE();
  const orig = S.accounts.find(x => x.id === (AE && AE.id));
  const changed = AE && orig && (orig.name !== AE.a.name || orig.maxDevices !== AE.a.maxDevices || JSON.stringify(orig.templateIds || []) !== JSON.stringify(AE.a.templateIds || [])
    || (AE.a.role === 'client' && S.cv && stable((cvOf(AE.id) || {}).views || {}) !== stable(AE.views)));
  if (changed && !(await confirmBox('Discard changes?', 'Your changes to this account will be lost.', 'Discard', true))) return;
  AE = null;
  closePanel();
}
async function newLink() {
  const a = AE.a;
  if (!(await confirmBox('Make a new link?', `The current link stops working at once. Phones already joined stay joined. You'll need to send ${a.name} the new link.`, 'Make new link'))) return;
  readAE();
  const code = newJoinCode();
  commit([{ op: 'delete', path: `joinCodes/${a.joinCode}` }, { op: 'set', path: `joinCodes/${code}`, data: { accountId: AE.id, name: a.name } }, { op: 'update', path: `accounts/${AE.id}`, data: { joinCode: code } }], 'Could not make a new link').catch(() => {});
  a.joinCode = code;
  const o = S.accounts.find(x => x.id === AE.id);
  if (o) o.joinCode = code;
  renderAE();
  toast('New link ready');
}
async function removeDevice(devId) {
  const d = S.devices.find(x => x.id === devId);
  if (!d) return;
  const self = devId === S.uid;
  if (!(await confirmBox(self ? 'Remove this phone?' : `Remove ${d.name || 'this phone'}?`, self ? 'This phone will be signed out of Shelfie. You can join again with the admin link.' : 'It stops getting and sending visits at once. Its visits already sent are kept. It can join again with the link.', 'Remove', true))) return;
  readAE();
  commit([{ op: 'delete', path: `devices/${devId}` }, { op: 'update', path: `accounts/${d.accountId}`, data: { deviceCount: { __inc: -1 } } }], 'Could not remove the phone').catch(() => {});
  S.devices = S.devices.filter(x => x.id !== devId);
  if (AE) renderAE();
  toast('Phone removed');
}
async function toggleAccount() {
  const a = AE.a, off = a.active !== false;
  if (off && !(await confirmBox(`Switch ${a.name} off?`, 'Their phones stop working at once. Their visits are kept and you can still export them. You can switch the account back on later.', 'Switch off', true))) return;
  readAE();
  commit([{ op: 'update', path: `accounts/${AE.id}`, data: { active: !off } }], 'Could not change the account').catch(() => {});
  a.active = !off;
  const o = S.accounts.find(x => x.id === AE.id);
  if (o) o.active = !off;
  renderAE();
  toast(off ? `${a.name} switched off` : `${a.name} switched on`);
}
// Deletes a helper for good, once everything they recorded has been exported. The admin's phone
// does the work (there is no server code on the free plan): it switches the account off, checks
// again, then deletes their visits, photos and export history, scanned ranges, phones, join link and the account.
async function deleteHelper() {
  if (!AE || AE.a.role === 'admin') return;
  const id = AE.id, a = AE.a, nm = a.name;
  if (a.role === 'client') { // a client has no visits of its own
    if (!(await confirmBox(`Delete ${nm}?`, `This removes the client account ${nm}, its join link and its phones. Visits and exports are not affected. This cannot be undone.`, 'Delete', true))) return;
    const ops = S.devices.filter(d => d.accountId === id).map(d => ({ op: 'delete', path: `devices/${d.id}` }));
    if (a.joinCode) ops.push({ op: 'delete', path: `joinCodes/${a.joinCode}` });
    ops.push({ op: 'delete', path: `accounts/${id}` });
    try {
      await withTimeout(commit(ops.concat(S.cv ? setViews(id, null) : []), 'Could not delete the client'), 30000);
      for (let rows; (rows = S.cv ? await withTimeout(Cloud.query(`clientViews/${id}/visits`, [], null, 400), 30000) : []).length;) await withTimeout(Cloud.batch(rows.map(r => ({ op: 'delete', path: copyPath(id, r.id) }))), 60000);
    } catch (e) { toast(`Could not delete ${nm}. Check the internet connection and try again.`); return; }
    S.accounts = S.accounts.filter(x => x.id !== id);
    S.devices = S.devices.filter(d => d.accountId !== id);
    AE = null; closePanel(); show('team'); toast(`${nm} deleted`);
    return;
  }
  const unexported = async () => (await withTimeout(Cloud.query(`accounts/${id}/visits`, [['adminExportedAt', '==', null]], null, 50), 20000)).length;
  const unbilled = async () => (await withTimeout(Cloud.query(`accounts/${id}/visits`, [['unbilled', '==', true]]), 20000)).filter(d => !d.data.billedAt && !skipWhy(d.data)).length;
  let n, m;
  try {
    await withTimeout(Cloud.getFromServer(`accounts/${id}`), 15000); // must be online: the check has to see the server
    await flagUnbilled();
    n = await unexported();
    m = await unbilled();
  } catch (e) { toast('Deleting a helper needs an internet connection'); return; }
  if (n) {
    await modal({ title: 'Export first', html: `<p>${esc(nm)} has ${plural(n, 'visit')} not exported yet. Export ${n === 1 ? 'it' : 'them'} first, then delete ${esc(nm)}.</p>` });
    return;
  }
  if (m) {
    await modal({ title: 'Bill first', html: `<p>${esc(nm)} has ${plural(m, 'visit')} not billed yet. Bill ${m === 1 ? 'it' : 'them'} on Export › Billing first, then delete ${esc(nm)}.</p>` });
    return;
  }
  if (!(await confirmBox(`Delete ${nm}?`, `This removes ${nm}’s account, join link and phones, and all of ${nm}’s visits, photos and export history from Shelfie. Files you have already exported are not affected. A visit still waiting on ${nm}’s phone (not sent yet) will be lost. This cannot be undone.`, 'Delete', true))) return;
  toast(`Deleting ${nm}…`, { ms: 60000 });
  try {
    await withTimeout(commit([{ op: 'update', path: `accounts/${id}`, data: { active: false } }], 'Could not switch the account off'), 20000); // no new visits from now on
    n = await unexported();
    if (n) { toast(`${nm} sent ${plural(n, 'new visit')} just now. ${nm} is switched off: export ${n === 1 ? 'it' : 'them'}, then delete again.`, { ms: 6000 }); return; }
    const sweep = async (coll, filters) => {
      for (let round = 0; round < 200; round++) {
        const rows = await withTimeout(Cloud.query(coll, filters || [], null, 400), 30000);
        if (!rows.length) return;
        await withTimeout(commit(rows.map(r => ({ op: 'delete', path: `${coll}/${r.id}` })), 'Could not delete everything'), 60000);
      }
    };
    for (const c of ['visits', 'photos', 'exports']) await sweep(`accounts/${id}/${c}`);
    for (const c of cvList()) await sweep(`clientViews/${c.id}/visits`, [['accountId', '==', id]]);
    await sweep('serials', [['a', '==', id]]);
    const ops = S.devices.filter(d => d.accountId === id).map(d => ({ op: 'delete', path: `devices/${d.id}` }));
    if (a.joinCode) ops.push({ op: 'delete', path: `joinCodes/${a.joinCode}` });
    ops.push({ op: 'delete', path: `accounts/${id}` });
    await withTimeout(commit(ops, 'Could not delete the account'), 30000);
  } catch (e) {
    toast(`Could not finish deleting ${nm}. Check the internet connection and try Delete again.`, { ms: 6000 });
    return;
  }
  S.accounts = S.accounts.filter(x => x.id !== id);
  S.devices = S.devices.filter(d => d.accountId !== id);
  if (S.person === id) S.person = 'all';
  unlistenVisits(id);
  AE = null;
  closePanel();
  show('team');
  toast(`${nm} deleted`);
}
async function pickPerson() {
  const t = tpl();
  const count = id => (t ? entriesOf(t.id).filter(e => id === 'all' || e.accountId === id).length : 0);
  const r = await modal({
    title: 'Whose visits?',
    html: [{ id: 'all', name: 'Everyone' }].concat(S.accounts.filter(a => a.role !== 'client').sort(accSort)).map(a => `<button type="button" class="opt ${S.person === a.id ? 'sel' : ''}" data-m="p:${esc(a.id)}">${esc(a.name)}<span class="muted small" style="margin-left:auto">${plural(count(a.id), 'visit')}</span></button>`).join(''),
    buttons: [{ id: 'cancel', label: 'Close' }]
  });
  if (r.id.startsWith('p:')) { S.person = r.id.slice(2); S.search = ''; VIEWS.visits(); }
}

/* ---------------- drafts ---------------- */
const DRAFT_KEY = 'shelfie.draft';
function loadDraft() { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { return null; } }
let draftTimer = null;
// Drafts keep the new photos too (as text), so a visit survives the phone closing the app.
function saveDraft(now) {
  if (!F || !F.isNew) return;
  const snap = { templateId: F.t.id, values: F.values, dtEdited: F.dtEdited, photos: F.newPhotos || {} };
  const write = () => {
    const photos = {};
    Object.keys(snap.photos).forEach(id => { const p = snap.photos[id]; if (!p.b64) p.b64 = u8ToB64(p.u8); photos[id] = { b64: p.b64, w: p.w, h: p.h, imgH: p.imgH, at: p.at, lat: p.lat, lng: p.lng, lines: p.lines, cap: p.cap || '' }; });
    const base = { templateId: snap.templateId, values: snap.values, dtEdited: snap.dtEdited, at: Date.now() };
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(Object.assign({}, base, { photos }))); }
    catch (e) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(base)); } catch (e2) { /* storage full */ } }
  };
  clearTimeout(draftTimer);
  if (now) write(); else draftTimer = setTimeout(write, 400);
}

function clearDraft() { clearTimeout(draftTimer); try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ } }

/* ---------------- panel (full-screen sheet) ---------------- */
let panelOpen = false, closingByCode = false, onPanelBack = null;
function openPanel(html, onBack) {
  const p = $('#panel');
  p.innerHTML = html;
  p.hidden = false;
  document.body.classList.add('locked');
  if (!panelOpen) history.pushState({ omniPanel: 1 }, '');
  panelOpen = true;
  onPanelBack = onBack;
  const b = p.querySelector('.pbody');
  if (b) b.scrollTop = 0;
}
function closePanel() {
  if (!panelOpen) return;
  panelOpen = false;
  onPanelBack = null;
  const p = $('#panel');
  p.hidden = true;
  p.innerHTML = '';
  document.body.classList.remove('locked');
  if (history.state && history.state.omniPanel) { closingByCode = true; history.back(); }
  if (renderPending) scheduleRender();
}

window.addEventListener('popstate', () => {
  if (closingByCode) { closingByCode = false; return; }
  const d = $('#dlg');
  if (d.open) { d.close(); if (modalResolve) { const r = modalResolve; modalResolve = null; r({ id: 'cancel', el: d }); } history.pushState({ omniPanel: 1 }, ''); return; }
  if (!$('#scanner').hidden) { closeScanner(); history.pushState({ omniPanel: 1 }, ''); return; }
  if (panelOpen) { history.pushState({ omniPanel: 1 }, ''); if (onPanelBack) onPanelBack(); }
});

/* ---------------- visit form ---------------- */
let F = null;

function openEntry(entryId, fromDraft) {
  const existing = entryId ? S.entries.find(e => e.id === entryId) : null;
  if (entryId && !existing) { toast('That visit is no longer available'); return; }
  const t = existing ? tpl(existing.templateId) : (fromDraft ? tpl(fromDraft.templateId) : tpl());
  if (!t) { toast(existing ? 'That visit’s template isn’t available on this phone' : 'No template to record with yet'); return; }
  if (!existing && isClient()) return; // a client never adds visits
  F = { t, id: existing ? existing.id : null, isNew: !existing, locked: isClient() || isLocked(existing), values: {}, newPhotos: {}, dirty: false, dtEdited: false, gps: null, gpsErr: null, gpsWatch: null, gpsWaiters: [], clock: null, exportedAt: existing ? exportedAt(existing) : null, entry: existing };
  if (existing) {
    F.values = clone(existing.values || {});
  } else if (fromDraft) {
    F.values = clone(fromDraft.values);
    F.dtEdited = !!fromDraft.dtEdited;
    F.dirty = true;
    // photos kept in the draft come back; any that didn't fit in the draft are dropped from the list
    const kept = fromDraft.photos || {};
    Object.keys(kept).forEach(id => { const p = kept[id]; try { const u8 = b64ToU8(p.b64); F.newPhotos[id] = { u8, b64: p.b64, w: p.w, h: p.h, imgH: p.imgH, at: p.at, lat: p.lat, lng: p.lng, lines: p.lines, cap: p.cap || '' }; PH.urls[id] = blobUrl(u8); } catch (e) { /* bad copy */ } });
    photoFields(t).forEach(f => { F.values[f.id] = photoList(F.values[f.id]).filter(p => F.newPhotos[p.id]); });
  } else {
    const last = S.meta.lastChoice || {};
    for (const f of t.fields) {
      if (f.type === 'autoid') F.values[f.id] = newCode();
      if (f.type === 'dropdown') {
        const opts = f.options || [];
        if (f.remember && last[f.id] && opts.includes(last[f.id])) F.values[f.id] = last[f.id];
        else if (f.default && opts.includes(f.default)) F.values[f.id] = f.default;
      }
    }
  }
  for (const f of t.fields) if (f.type === 'autoid' && !F.values[f.id]) F.values[f.id] = newCode();
  openPanel(formHTML(), () => leaveForm());
  $$('#panel .scanf').forEach(el => renderScanField(el.dataset.f));
  $$('#panel .photof').forEach(el => renderPhotoField(el.dataset.f));
  if (F.locked) $$('#form input, #form select, #form textarea').forEach(el => { el.disabled = true; }); // exported: view only
  t.fields.filter(f => f.type === 'scan').forEach(f => getDetector(f.rule).catch(() => {}));
  if (F.isNew && t.fields.some(f => f.type === 'gps' || f.type === 'photo')) startGps();
  if (F.isNew) F.clock = setInterval(updateDtChip, 15000);
  if (F.isNew && !fromDraft) {
    const first = $('#panel [data-fid]');
    if (first && first.tagName === 'INPUT' && !('ontouchstart' in window)) first.focus();
  }
}

function formHTML() {
  const t = F.t, e = F.entry;
  let chips = t.fields.filter(f => (TYPES[f.type] || {}).auto).map(f => {
    if (f.type === 'autoid') return `<span class="chip">ID <b>${esc(F.values[f.id])}</b></span>`;
    if (f.type === 'gps') return `<button type="button" class="chip" id="gpsChip" data-act="gps" ${F.locked ? 'disabled' : ''}>${esc(gpsLabel().text)}</button>`;
    if (f.type === 'datetime') return `<button type="button" class="chip" id="dtChip" data-act="dt" data-fid="${esc(f.id)}" ${F.locked ? 'disabled' : ''}>${esc(dtLabel(f))}</button>`;
    return '';
  }).join('');
  if (e && isAdmin() && e.accountId !== myAcc()) chips = `<span class="chip">By <b>${esc(accName(e.accountId))}</b></span>` + chips;
  let body = '', grid = [];
  const flush = () => { if (grid.length) { body += `<div class="qgrid">${grid.join('')}</div>`; grid = []; } };
  for (const f of t.fields) {
    if (f.type === 'number') { grid.push(fieldHTML(f)); continue; }
    flush();
    body += fieldHTML(f);
  }
  flush();
  const ro = F.locked;
  const note = ro && isClient() ? '<p class="note">View only.</p>' : ro && e.billedAt ? `<p class="note">${isAdmin() ? `${e.adminExportedAt ? `Exported on ${esc(fmtDT(e.adminExportedAt))} and ${skipWhy(e) ? 'left out of the bill' : 'billed'}` : skipWhy(e) ? 'Left out of the bill' : 'Billed'} on ${esc(fmtDT(e.billedAt))}, so it can’t be changed. Make any corrections in the exported Excel files.` : `Your admin has ${e.adminExportedAt ? 'collected' : 'locked'} this visit, so it can’t be changed. If something is wrong, tell your admin.`}</p>` : ro ? (isAdmin() ? `<p class="note">Exported on ${esc(fmtDT(F.exportedAt))}, so it can’t be changed. Make any corrections in the exported Excel file.</p>` : `<p class="note">Your admin collected this visit on ${esc(fmtDT(F.exportedAt))}, so it can’t be changed. If something is wrong, tell your admin.</p>`) : '';
  const canDelete = !F.isNew && !isClient() && (!ro || isAdmin());
  return `<div class="pbar"><button type="button" data-act="form-cancel">${ro ? 'Close' : 'Cancel'}</button><h2>${F.isNew ? 'New visit' : ro ? (isClient() ? 'Visit' : e.adminExportedAt ? (isAdmin() ? 'Exported visit' : 'Collected visit') : isAdmin() ? 'Billed visit' : 'Locked visit') : 'Edit visit'}</h2>${ro ? '<span></span>' : '<button type="button" class="save" data-act="form-save">Save</button>'}</div>
    ${chips ? `<div class="strip">${chips}</div>` : ''}
    <div class="pbody"><div class="pin${ro ? ' ro' : ''}" id="form">${note}${body}
      ${ro ? '' : '<button type="button" class="btn pink wide" data-act="form-save" style="margin-top:18px">Save visit</button>'}
      ${canDelete ? '<div class="delrow"><button type="button" class="btn danger wide" data-act="form-delete">Delete this visit</button></div>' : ''}
    </div></div>`;
}

function fieldHTML(f) {
  const v = F.values[f.id];
  const req = f.required ? '<span class="req" aria-label="required">*</span>' : '';
  const id = `in_${f.id}`;
  switch (f.type) {
    case 'text': {
      let dl = '';
      if (f.suggest) {
        const seen = new Set();
        S.entries.filter(e => e.templateId === F.t.id).sort((a, b) => b.createdAt - a.createdAt).forEach(e => { const x = e.values[f.id]; if (x && seen.size < 300) seen.add(String(x)); });
        dl = `<datalist id="dl_${esc(f.id)}">${[...seen].map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
      }
      return `<label class="fld" data-f="${esc(f.id)}"><span class="lab">${esc(f.label)}${req}</span><input id="${esc(id)}" data-fid="${esc(f.id)}" type="text" value="${esc(v)}" autocomplete="off" autocorrect="off" spellcheck="false" ${f.caps ? 'autocapitalize="characters"' : ''} ${f.suggest ? `list="dl_${esc(f.id)}"` : ''} enterkeyhint="next"></label>${dl}`;
    }
    case 'dropdown': {
      const opts = (f.options || []).map(o => `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('');
      return `<label class="fld" data-f="${esc(f.id)}"><span class="lab">${esc(f.label)}${req}</span><select id="${esc(id)}" data-fid="${esc(f.id)}"><option value="">Choose…</option>${opts}</select></label>`;
    }
    case 'longtext':
      return `<label class="fld" data-f="${esc(f.id)}"><span class="lab">${esc(f.label)}${req}</span><textarea id="${esc(id)}" data-fid="${esc(f.id)}" rows="2" autocomplete="off">${esc(v)}</textarea></label>`;
    case 'number': {
      const has = v !== undefined && v !== null && v !== '';
      return `<label class="qty${has ? ' has' : ''}" data-f="${esc(f.id)}"><span>${esc(f.label)}${req}</span><input id="${esc(id)}" data-fid="${esc(f.id)}" type="text" placeholder="${f.blankZero === false ? '' : '0'}" inputmode="${f.decimals ? 'decimal' : 'numeric'}" ${f.decimals ? '' : 'pattern="[0-9]*"'} value="${esc(v)}" autocomplete="off" enterkeyhint="next" aria-label="${esc(f.label)}"></label>`;
    }
    case 'scan':
      return `<div class="scanf" data-f="${esc(f.id)}"><div class="scanhead"><span class="lab">${esc(f.label)}${req}</span><span class="cnt" id="cnt_${esc(f.id)}"></span></div><ul class="ranges" id="sl_${esc(f.id)}"></ul>
        <div class="scanbtns"><button type="button" class="btn pink" data-act="scan" data-fid="${esc(f.id)}">${svg('scan')} Scan</button><button type="button" class="btn ghost" data-act="type-scan" data-fid="${esc(f.id)}">Type</button></div></div>`;
    case 'photo':
      return `<div class="photof" data-f="${esc(f.id)}"><div class="scanhead"><span class="lab">${esc(f.label)}<span class="req" aria-label="required">*</span></span><span class="cnt" id="pc_${esc(f.id)}"></span></div><div class="pgrid" id="pg_${esc(f.id)}"></div>
        <label class="btn pink pbtn" id="pb_${esc(f.id)}" data-pguard="1">${svg('camera')} Take photo<input type="file" accept="image/*" capture="environment" data-photo="${esc(f.id)}" class="vh" tabindex="-1"></label></div>`;
    case 'section':
      return `<h3 class="sec">${esc(f.label)}</h3>`;
    default:
      return '';
  }
}

function renderScanField(fid) {
  const f = F.t.fields.find(x => x.id === fid);
  const list = asArr(F.values[fid]);
  const ul = $('#sl_' + CSS.escape(fid));
  if (!ul) return;
  ul.innerHTML = list.map((r, i) => { const n = rangeCount(r); return `<li><code>${esc(r)}</code>${n && f.rule === 'serial' ? `<small>${n} cards</small>` : ''}<button type="button" data-act="unscan" data-fid="${esc(fid)}" data-i="${i}" aria-label="Remove ${esc(r)}">×</button></li>`; }).join('');
  const total = list.reduce((s, r) => s + (rangeCount(r) || 0), 0);
  const cnt = $('#cnt_' + CSS.escape(fid));
  if (cnt) cnt.textContent = list.length ? `${plural(list.length, 'range')}${f.rule === 'serial' && total ? ` · ${total} cards` : ''}` : '';
  const box = ul.closest('.scanf');
  box.classList.toggle('has', list.length > 0);
  if (list.length) box.classList.remove('bad');
}

/* ---------------- photos ---------------- */
// Each photo is taken with the camera, shrunk, and stamped on the phone: a band under the picture
// with date, time, store, GPS and the caption. It is saved as its own small record next to the
// visit (accounts/{account}/photos/{id}); the visit lists the photo ids and their captions.
// A saved photo record never changes: a new caption makes a new stamped copy.
const PH = { urls: {}, gone: new Set(), loading: new Map(), meta: {}, bytes: {} };
let stampChain = Promise.resolve();
function u8ToB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function b64ToU8(b) { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
const blobUrl = u8 => URL.createObjectURL(new Blob([u8], { type: 'image/jpeg' }));
const capOf = p => String((p && p.cap) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
const quickCaps = f => (Array.isArray(f && f.quick) ? f.quick : []).filter(Boolean);
function storeValue() {
  const f = F && F.t.fields.find(x => x.type === 'text');
  return f ? String(F.values[f.id] || '').trim().toUpperCase() : '';
}
function stampWhen(ms) { const d = new Date(ms); return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function thumbHTML(fid, p, i) {
  return `<button type="button" class="tview" data-act="view-photo" data-fid="${esc(fid)}" data-i="${i}" aria-label="View photo ${i + 1}">${PH.urls[p.id] ? `<img src="${PH.urls[p.id]}" alt="">` : `<span class="tload">${PH.gone.has(p.id) ? 'Cleared after export' : 'Loading…'}</span>`}</button><button type="button" class="tdel" data-act="del-photo" data-fid="${esc(fid)}" data-i="${i}" aria-label="Delete photo ${i + 1}">×</button><span class="tnum">${i + 1}</span>`;
}
function chipsHTML(fid, f, p, i) {
  const quick = quickCaps(f);
  return quick.length ? `<div class="qchips">${quick.map(q => `<button type="button" class="qchip${capOf(p) === q ? ' on' : ''}" data-act="qcap" data-fid="${esc(fid)}" data-i="${i}" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : '';
}
function renderPhotoField(fid) {
  const f = F.t.fields.find(x => x.id === fid);
  const grid = $('#pg_' + CSS.escape(fid));
  if (!f || !grid) return;
  const list = photoList(F.values[fid]), mn = photoMin(f), mx = photoMax(f);
  grid.innerHTML = list.map((p, i) => `<div class="prow" data-i="${i}"><div class="thumb">${thumbHTML(fid, p, i)}</div><div class="pcap"><input type="text" class="capin" data-cap="${esc(fid)}" data-i="${i}" value="${esc(p.cap || '')}" maxlength="60" placeholder="${F.locked ? 'No caption' : 'Caption (optional)'}" aria-label="Caption for photo ${i + 1}" autocomplete="off" enterkeyhint="done" ${F.locked ? 'disabled' : ''}><p class="pmeta">Photo ${i + 1} · taken ${esc(fmtTime(p.at))}</p></div>${chipsHTML(fid, f, p, i)}</div>`).join('');
  const cnt = $('#pc_' + CSS.escape(fid));
  if (cnt) cnt.textContent = `${list.length} of ${mx} · at least ${mn}`;
  const btn = $('#pb_' + CSS.escape(fid));
  if (btn) btn.hidden = list.length >= mx;
  const box = grid.closest('.photof');
  box.classList.toggle('has', list.length >= mn);
  if (list.length >= mn) box.classList.remove('bad');
  const acc = F.entry ? F.entry.accountId : myAcc();
  list.forEach(p => { if (!PH.urls[p.id] && !PH.gone.has(p.id)) loadPhoto(acc, p.id, fid); });
}
// Updates only the pictures, so a caption being typed keeps its place.
function refreshThumbs(fid) {
  const list = photoList(F && F.values[fid]);
  $$(`#pg_${CSS.escape(fid)} .prow`).forEach(row => { const i = Number(row.dataset.i), p = list[i]; if (p) row.querySelector('.thumb').innerHTML = thumbHTML(fid, p, i); });
}
function fetchPhoto(acc, id) {
  if (PH.loading.has(id)) return PH.loading.get(id);
  const job = (async () => {
    try {
      const d = await withTimeout(Cloud.get(photoPath(acc, id)), 15000);
      const u8 = d && Cloud.toBytes(d.data);
      if (u8) {
        PH.urls[id] = PH.urls[id] || blobUrl(u8);
        PH.bytes[id] = u8;
        PH.meta[id] = { lines: Array.isArray(d.lines) ? d.lines : null, imgH: d.imgH || null, at: d.takenAt || null, lat: d.lat == null ? null : d.lat, lng: d.lng == null ? null : d.lng };
      } else PH.gone.add(id);
    } catch (e) { /* offline: tried again next time */ }
    PH.loading.delete(id);
  })();
  PH.loading.set(id, job);
  return job;
}
async function loadPhoto(acc, id, fid) {
  await fetchPhoto(acc, id);
  if (F && $('#pg_' + CSS.escape(fid))) refreshThumbs(fid);
}
// Proof photos must come from the camera, and the store number goes on the photo.
function photoGuard(e) {
  if (!F || F.locked) { e.preventDefault(); return false; }
  if (storeValue() || !F.t.fields.some(x => x.type === 'text')) {
    if (!F.isNew && F.gpsWatch == null) startGps();
    return true;
  }
  e.preventDefault();
  toast('Type the store number first. It goes on the photo.');
  const f = F.t.fields.find(x => x.type === 'text');
  const el = f && $('#in_' + CSS.escape(f.id));
  if (el) el.focus();
  return false;
}
async function onPhotoPicked(input) {
  const fid = input.dataset.photo;
  const f = F && F.t.fields.find(x => x.id === fid);
  const file = input.files && input.files[0];
  input.value = '';
  if (!f || !file) return;
  if (file.lastModified && Math.abs(Date.now() - file.lastModified) > 10 * 60 * 1000) {
    await modal({ title: 'Use the camera', html: '<p>That photo wasn’t just taken. Proof photos must come straight from the camera. Tap <b>Take photo</b> and take a new one.</p>' });
    return;
  }
  if (photoList(F.values[fid]).length >= photoMax(f)) return;
  const at = Date.now(), g = F.gps && F.gps.coords;
  const lines = [stampWhen(at) + (storeValue() ? ` · Store ${storeValue()}` : ''), g ? `GPS ${g.latitude.toFixed(5)}, ${g.longitude.toFixed(5)}` : 'GPS not available'];
  toast('Adding photo…');
  let out;
  try { out = await processPhoto(file, lines, ''); } catch (e) { toast('Could not read that photo. Please take it again.'); return; }
  if (!F) return;
  const id = uid('p_');
  PH.urls[id] = out.url;
  F.newPhotos[id] = { u8: out.u8, w: out.w, h: out.h, imgH: out.imgH, at, lat: g ? g.latitude : null, lng: g ? g.longitude : null, lines, cap: '' };
  F.values[fid] = photoList(F.values[fid]).concat([{ id, at, size: out.u8.length, cap: '' }]);
  F.dirty = true;
  saveDraft();
  renderPhotoField(fid);
  toast('Photo added');
}
const toJpeg = (c, q) => new Promise(res => c.toBlob(res, 'image/jpeg', q));
const STAMP_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
// Lines of the stamp band: date/time/store, GPS, then the caption (at most 2 lines).
function stampLayout(w, h, lines, cap) {
  const fs = Math.max(14, Math.round(Math.min(w, h) * 0.034)), padding = Math.round(fs * 0.55), lh = Math.round(fs * 1.3);
  const rows = lines.map(t => ({ t, cap: false }));
  if (cap) {
    const m = document.createElement('canvas').getContext('2d');
    m.font = `700 ${fs}px ${STAMP_FONT}`;
    const maxW = w - padding * 2, fits = t => m.measureText(t).width <= maxW;
    let out = [], cur = '';
    cap.split(' ').forEach(wd => { const t = cur ? cur + ' ' + wd : wd; if (!cur || fits(t)) cur = t; else { out.push(cur); cur = wd; } });
    if (cur) out.push(cur);
    if (out.length > 2) out = [out[0], out.slice(1).join(' ') + '…'];
    out = out.map(t => { while (t.length > 1 && !fits(t)) t = t.slice(0, -2) + '…'; return t; });
    out.forEach(t => rows.push({ t, cap: true }));
  }
  return { fs, padding, lh, rows, band: lh * rows.length + padding * 2 };
}
// Draws the picture (sw × sh of the source, scaled to w × h) with the stamp band under it.
async function compose(img, sw, sh, w, h, lines, cap) {
  const L = stampLayout(w, h, lines, cap);
  const c = document.createElement('canvas');
  c.width = w; c.height = h + L.band;
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, sw, sh, 0, 0, w, h);
  x.fillStyle = '#0b1424';
  x.fillRect(0, h, w, L.band);
  x.textBaseline = 'top';
  L.rows.forEach((r, i) => {
    x.font = `${r.cap ? 700 : 600} ${L.fs}px ${STAMP_FONT}`;
    x.fillStyle = r.cap ? '#40ece6' : '#ffffff';
    x.fillText(r.t, L.padding, h + L.padding + i * L.lh);
  });
  let q = 0.72, blob = await toJpeg(c, q);
  while (blob && blob.size > 700 * 1024 && q > 0.4) { q -= 0.12; blob = await toJpeg(c, q); }
  if (!blob) throw new Error('could not encode');
  const u8 = new Uint8Array(await blob.arrayBuffer());
  return { u8, w, h: c.height, imgH: h, url: blobUrl(u8) };
}
async function decodeImage(src) {
  const img = new Image();
  img.src = src;
  try { await img.decode(); } finally { setTimeout(() => URL.revokeObjectURL(src), 1000); }
  return img;
}
// Shrinks to 1280 px on the long side and adds the stamp band.
async function processPhoto(file, lines, cap) {
  const img = await decodeImage(URL.createObjectURL(file));
  const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
  return compose(img, img.naturalWidth, img.naturalHeight, w, h, lines, cap);
}
// New stamp on an already stamped photo: keeps the picture, redraws the band.
async function restampBytes(u8, imgH, lines, cap) {
  const img = await decodeImage(blobUrl(u8));
  return compose(img, img.naturalWidth, imgH, img.naturalWidth, imgH, lines, cap);
}
// The caption a photo currently has stamped on it.
function stampedCap(fid, p) {
  if (F.newPhotos[p.id]) return F.newPhotos[p.id].cap || '';
  return capOf(photoList(F.entry && F.entry.values && F.entry.values[fid]).find(x => x.id === p.id));
}
function queueStamp(fid, id) {
  stampChain = stampChain.then(() => restampPhoto(fid, id)).catch(e => console.warn('stamp', e));
  return stampChain;
}
async function restampPhoto(fid, id) {
  if (!F) return;
  const p = photoList(F.values[fid]).find(x => x.id === id);
  if (!p) return;
  const cap = capOf(p);
  if (cap === stampedCap(fid, p)) return;
  const fresh = F.newPhotos[id];
  let src;
  if (fresh) src = fresh;
  else {
    if (!PH.bytes[id]) await fetchPhoto(F.entry ? F.entry.accountId : myAcc(), id);
    const m = PH.meta[id];
    if (!m || !PH.bytes[id] || !m.imgH || !m.lines) return; // cleared or offline: the caption still goes into Excel
    src = Object.assign({ u8: PH.bytes[id] }, m);
  }
  const out = await restampBytes(src.u8, src.imgH, src.lines, cap);
  if (!F) return;
  const cur = photoList(F.values[fid]).find(x => x.id === id);
  if (!cur) return;
  if (fresh) {
    if (PH.urls[id]) URL.revokeObjectURL(PH.urls[id]);
    Object.assign(fresh, { u8: out.u8, h: out.h, cap, b64: null });
    PH.urls[id] = out.url;
  } else {
    const nid = uid('p_');
    F.newPhotos[nid] = { u8: out.u8, w: out.w, h: out.h, imgH: out.imgH, at: src.at || cur.at, lat: src.lat, lng: src.lng, lines: src.lines, cap };
    PH.urls[nid] = out.url;
    cur.id = nid;
  }
  cur.size = out.u8.length;
  F.dirty = true;
  saveDraft();
  if ($('#pg_' + CSS.escape(fid))) refreshThumbs(fid);
  if (capOf(cur) !== cap) queueStamp(fid, cur.id); // changed again meanwhile
}
// Waits until every photo carries its current caption (a short wait at most).
async function stampAll(t) {
  photoFields(t).forEach(f => photoList(F.values[f.id]).forEach(p => { p.cap = capOf(p); queueStamp(f.id, p.id); }));
  const until = Date.now() + 20000;
  let c;
  do { c = stampChain; await Promise.race([c, new Promise(r => setTimeout(r, Math.max(0, until - Date.now())))]); } while (c !== stampChain && Date.now() < until);
}
function capRow(fid, i) { return $(`#pg_${CSS.escape(fid)} .prow[data-i="${i}"]`); }
function markChips(fid, i, cap) { const row = capRow(fid, i); if (row) $$('.qchip', row).forEach(b => b.classList.toggle('on', b.dataset.q === cap)); }
function onCapInput(el) {
  const fid = el.dataset.cap, i = Number(el.dataset.i);
  const p = photoList(F && F.values[fid])[i];
  if (!p) return;
  p.cap = el.value.slice(0, 60);
  F.dirty = true;
  markChips(fid, i, capOf(p));
  saveDraft();
}
function onCapDone(el) {
  const fid = el.dataset.cap, p = photoList(F && F.values[fid])[Number(el.dataset.i)];
  if (!p) return;
  p.cap = capOf(p);
  el.value = p.cap;
  queueStamp(fid, p.id);
}
// Quick pick: fills the caption; tapping the chosen one again clears it.
function pickCaption(el) {
  const fid = el.dataset.fid, i = Number(el.dataset.i), q = el.dataset.q;
  const p = photoList(F && F.values[fid])[i];
  if (!p) return;
  p.cap = capOf(p) === q ? '' : q;
  const row = capRow(fid, i), inp = row && $('.capin', row);
  if (inp) inp.value = p.cap;
  markChips(fid, i, p.cap);
  F.dirty = true;
  saveDraft();
  queueStamp(fid, p.id);
}
function viewPhoto(fid, i) {
  const p = photoList(F && F.values[fid])[i];
  if (!p) return;
  const url = PH.urls[p.id];
  if (!url) { toast(PH.gone.has(p.id) ? 'This photo is no longer stored' : 'The photo is still loading'); return; }
  modal({ title: `Photo ${i + 1}`, html: `<img class="pfull" src="${url}" alt="Photo ${i + 1}"><p class="muted small">Taken ${esc(fmtDT(p.at))}${capOf(p) ? ` · ${esc(capOf(p))}` : ''}</p>`, buttons: [{ id: 'ok', label: 'Close', primary: true }] });
}
function removePhoto(fid, i) {
  const list = photoList(F.values[fid]).slice();
  const [p] = list.splice(i, 1);
  if (!p) return;
  delete F.newPhotos[p.id];
  F.values[fid] = list;
  F.dirty = true;
  saveDraft();
  renderPhotoField(fid);
}
// Photo records to write or delete when a visit is saved (or deleted). A helper can't delete a photo
// the admin already exported; it stays until its visit is cleared.
function photoOps(e, t, oldVals, oldEntry) {
  const out = new Set(isAdmin() ? [] : ((oldEntry && oldEntry.photosOut) || []));
  const fresh = (F && F.newPhotos) || {};
  const now = new Map(), before = new Set(), ops = [];
  photoFields(t).forEach(f => {
    photoList(e.values[f.id]).forEach(p => now.set(p.id, f.id));
    photoList(oldVals && oldVals[f.id]).forEach(p => before.add(p.id));
  });
  Object.keys(fresh).forEach(id => {
    if (!now.has(id)) return;
    const p = fresh[id];
    ops.push({ op: 'set', path: photoPath(e.accountId, id), data: { visitId: e.id, fieldId: now.get(id), data: Cloud.bytes(p.u8), takenAt: p.at, lat: p.lat, lng: p.lng, w: p.w, h: p.h, imgH: p.imgH || null, lines: p.lines || null, cap: p.cap || '', size: p.u8.length, by: S.uid, createdAt: Date.now(), adminExportedAt: null } });
  });
  before.forEach(id => { if (!now.has(id) && !out.has(id)) ops.push({ op: 'delete', path: photoPath(e.accountId, id) }); });
  return ops;
}
// What belongs to a visit besides the visit: its photos and its scanned ranges.
function visitPics(v) {
  const pics = new Set(v.photosOut || []);
  photoFields(tpl(v.templateId) || { fields: [] }).forEach(f => photoList(v.values && v.values[f.id]).forEach(p => pics.add(p.id)));
  return [...pics];
}
const visitExtras = v => visitPics(v).map(id => ({ op: 'delete', path: photoPath(v.accountId, id) })).concat([...rangesOf(tpl(v.templateId), v.values)].map(r => ({ op: 'delete', path: `serials/${v.id}_${r}` })));
function spaceNote(list) { // a stored photo is usually 100 to 300 KB
  const n = list.reduce((s, v) => s + visitPics(v).length, 0);
  return `${plural(list.length, 'visit')} · ${plural(n, 'photo')}${n >= 5 ? ` · roughly ${Math.max(1, Math.round(n * 0.2))} MB` : ''}`;
}
/* ---------------- deleting for good (admin) ---------------- */
// Everything stored for these visits, the visit itself last, so a stopped run can simply be done again.
const visitGone = v => visitExtras(v).concat(cvList().map(c => ({ op: 'delete', path: copyPath(c.id, v.id) })), [{ op: 'delete', path: visitPath(v) }]);
async function everyVisit(filters) { // straight from the database, never from this phone's copy
  const out = [];
  for (const a of (await withTimeout(Cloud.queryLive('accounts', []), 20000)).filter(x => x.data.role !== 'client')) {
    (await withTimeout(Cloud.queryLive(`accounts/${a.id}/visits`, filters), 60000)).forEach(d => out.push(Object.assign({}, d.data, { id: d.id, accountId: a.id })));
  }
  return out;
}
async function wipeVisits(list) {
  await runOps([].concat(...list.map(visitGone)));
  const gone = new Set(list.map(v => v.id)), ops = [];
  for (const acc of new Set(list.map(v => v.accountId))) { // payment exports with nothing left in them
    for (const x of await withTimeout(Cloud.queryLive(`accounts/${acc}/exports`, []), 30000)) {
      const ids = x.data.visitIds || [];
      if (!ids.some(id => gone.has(id))) continue;
      if (ids.every(id => gone.has(id)) || !(await withTimeout(Cloud.queryLive(`accounts/${acc}/visits`, [['adminExportId', '==', x.id]]), 30000)).length) ops.push({ op: 'delete', path: `accounts/${acc}/exports/${x.id}` });
    }
  }
  await runOps(ops);
  S.oldUnbilled = (S.oldUnbilled || []).filter(u => !gone.has(u.id));
  LS.set('oldUnbilled', S.oldUnbilled);
}
// A last check that needs a tick before the red button works.
async function sureBox(title, html, tick, label) {
  const r = await modal({
    title, html: `${html}<label class="vf" style="margin-top:10px"><input type="checkbox" id="sureTick"><span>${esc(tick)}</span></label><p class="err" id="sureErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label, danger: true }],
    validate: (id, d) => { if (id !== 'ok' || $('#sureTick', d).checked) return true; $('#sureErr', d).textContent = 'Tick the box first.'; return false; }
  });
  return r.id === 'ok';
}
const isOpen = (v, t) => !v.adminExportedAt || (!v.billedAt && !skipWhy(v, t)); // still to be paid or billed

async function wipeTemplate(id) {
  const t = S.templates.find(x => x.id === id);
  if (!t || !t.archived || S.wiping) return;
  if (!S.billsLoaded) { toast('Still loading. Try again in a moment.'); return; }
  S.wiping = true;
  try {
    toast('Checking…', { ms: 60000 });
    let list = await everyVisit([['templateId', '==', id]]);
    const open = list.filter(v => isOpen(v, t));
    toast('Checked', { ms: 800 });
    if (open.length) {
      const pay = open.filter(v => !v.adminExportedAt).length, bill = open.length - pay;
      await modal({ title: 'Not yet', html: `<p>${plural(open.length, 'visit')} made with ${esc(t.name)} ${open.length === 1 ? 'isn’t' : 'aren’t'} finished: ${[pay && `${pay} not exported for payment`, bill && `${bill} not billed`].filter(Boolean).join(', ')}.</p><p class="muted small">Finish them on the Export tab, then delete the template. If they were only tests, tap <b>Bring back</b>, delete those visits on the Visits tab, and remove the template again.</p>` });
      return;
    }
    const n = list.length;
    if (!(await sureBox(`Delete ${t.name} for good?`, `<p>${n ? `This deletes the template and the <b>${plural(n, 'visit')}</b> made with it, for everyone.` : 'No visits use this template. Only the template is deleted.'} It can’t be brought back.</p>`, n ? 'I have saved my payment and billing files' : `I will never need ${t.name} again`, 'Delete for good'))) return;
    toast(`Deleting ${t.name}…`, { ms: 120000 });
    list = await everyVisit([['templateId', '==', id]]);
    if (list.some(v => isOpen(v, t))) { toast('A new visit just arrived for this template. Nothing was deleted.', { ms: 6000 }); return; }
    if (list.length) await wipeVisits(list);
    const ops = [{ op: 'delete', path: `templates/${id}` }], cv = await withTimeout(Cloud.getFromServer('config/clientViews'), 15000);
    if (cv && cv.list.some(c => c.views[id])) {
      cv.list.forEach(c => { if (c.views[id]) { delete c.views[id]; ops.push({ op: 'delete', path: `clientViews/${c.id}/templates/${id}` }); } });
      ops.push({ op: 'set', path: 'config/clientViews', data: cv });
      S.cv = cv;
    }
    S.accounts.filter(a => (a.templateIds || []).includes(id)).forEach(a => ops.push({ op: 'update', path: `accounts/${a.id}`, data: { templateIds: a.templateIds.filter(x => x !== id) } }));
    await withTimeout(Cloud.batch(ops), 30000);
    S.templates = S.templates.filter(x => x.id !== id);
    show(S.view);
    toast(`${t.name} deleted`);
  } catch (e) { console.warn('wipe', e); toast('Could not finish. Check the internet connection, then tap Delete again.', { ms: 6000 }); } finally { S.wiping = false; }
}

// Settings › Free up space: visits that are both exported for payment and billed, by month.
async function freeSpace() {
  if (!isAdmin() || S.wiping) return;
  S.wiping = true;
  try {
    toast('Checking…', { ms: 60000 });
    const list = (await everyVisit([['billedAt', '>', 0]])).filter(v => v.adminExportedAt), months = {};
    toast('Checked', { ms: 800 });
    if (!list.length) { await modal({ title: 'Nothing to clear', html: '<p>No visits are both exported for payment and marked as billed. Only those can be cleared.</p>' }); return; }
    list.forEach(v => { const t = tpl(v.templateId), k = dayKey(t ? whenOf(t, v) : v.createdAt).slice(0, 7); (months[k] || (months[k] = [])).push(v); });
    const keys = Object.keys(months).sort();
    const r = await modal({
      title: 'Free up space', html: `<p class="muted small">Only visits that are both exported for payment and marked as billed are listed. Everything else is kept. Tick the months to clear.</p>
        ${keys.map(k => `<label class="vf"><input type="checkbox" data-mo="${k}"><span>${esc(spanLabel(monthOf(k + '-01').from, monthOf(k + '-01').to))}<small>${esc(spaceNote(months[k]))}</small></span></label>`).join('')}<p class="err" id="fsErr"></p>`,
      buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Next', primary: true }],
      validate: (id, d) => { if (id !== 'ok' || $$('[data-mo]', d).some(x => x.checked)) return true; $('#fsErr', d).textContent = 'Tick at least one month.'; return false; }
    });
    if (r.id !== 'ok') return;
    const pick = $$('[data-mo]', r.el).filter(x => x.checked).map(x => x.dataset.mo), out = [].concat(...pick.map(k => months[k]));
    if (!(await sureBox(`Delete ${plural(out.length, 'visit')} for good?`, `<p><b>${esc(pick.map(k => spanLabel(monthOf(k + '-01').from, monthOf(k + '-01').to)).join(', '))}</b> · ${esc(spaceNote(out))}</p><p>They disappear for you, your helpers and your clients. You can’t make their payment or billing files again. This can’t be undone.</p>`, 'I have saved my payment and billing files', 'Delete for good'))) return;
    toast(`Deleting ${plural(out.length, 'visit')}…`, { ms: 120000 });
    await wipeVisits(out);
    const gone = new Set(out.map(v => v.id));
    S.entries = S.entries.filter(e => !gone.has(e.id));
    show(S.view);
    toast(`${plural(out.length, 'visit')} deleted`);
  } catch (e) { console.warn('free', e); toast('Could not finish. Check the internet connection, then try again.', { ms: 6000 }); } finally { S.wiping = false; }
}

// Admin, about once a day: deletes visits that have been both exported and billed for 30 days, together
// with their photos and scanned serial ranges, and export history older than 30 days.
const KEEP_DAYS = 30;
async function cleanupExported() {
  if (!isAdmin()) return;
  const now = Date.now();
  await refreshUnbilled(20 * 3600e3);
  if (now - LS.get('lastCleanup', 0) < 864e5) return;
  LS.set('lastCleanup', now);
  if (S.billsLoaded) { try { await finishSkipped(); } catch (e) { /* tried again next time */ } }
  const cut = now - KEEP_DAYS * 864e5;
  const q = (coll, filters) => withTimeout(Cloud.query(coll, filters, null, 2000), 30000);
  for (const a of people()) {
    try {
      const ops = [];
      for (const v of await q(`accounts/${a.id}/visits`, [['billedAt', '<=', cut]])) {
        if (!v.data.adminExportedAt || v.data.adminExportedAt > cut) continue; // billed, but not paid for 30 days yet
        ops.push(...visitGone(Object.assign({}, v.data, { id: v.id, accountId: a.id })));
      }
      (await q(`accounts/${a.id}/exports`, [['at', '<=', cut]])).forEach(r => ops.push({ op: 'delete', path: `accounts/${a.id}/exports/${r.id}` }));
      if (ops.length) await commit(ops, 'Could not clear old visits');
    } catch (e) { /* tried again next time */ }
  }
  try { // ranges kept back by version 1.2.0
    const old = await q('serials', [['gone', '<=', now]]);
    if (old.length) await commit(old.map(r => ({ op: 'delete', path: `serials/${r.id}` })), 'Could not clear old scans');
  } catch (e) { /* tried again next time */ }
}

function dtLabel(f) {
  const v = F.values[f.id];
  if (F.isNew && !F.dtEdited) return `Time ${fmtTime(Date.now())} (when saved)`;
  return v ? fmtDT(v) : 'Set time';
}
function updateDtChip() {
  const c = $('#dtChip');
  if (!c || !F) return;
  const f = F.t.fields.find(x => x.id === c.dataset.fid);
  if (f) c.textContent = dtLabel(f);
}

function gpsLabel() {
  if (!F) return { text: '', cls: '' };
  if (!F.isNew) {
    const f = F.t.fields.find(x => x.type === 'gps');
    const v = f && F.values[f.id];
    return v ? { text: `GPS ${v}`, cls: 'ok' } : { text: 'No location · tap to add', cls: 'bad' };
  }
  if (!('geolocation' in navigator)) return { text: 'GPS not available', cls: 'bad' };
  if (F.gps) return { text: `GPS ±${Math.round(F.gps.coords.accuracy)} m`, cls: F.gps.coords.accuracy <= 50 ? 'ok' : 'wait' };
  if (F.gpsErr) return { text: F.gpsErr.code === 1 ? 'Location blocked · tap for help' : 'No GPS yet · tap to retry', cls: 'bad' };
  return { text: 'Finding location…', cls: 'wait' };
}
function updateGpsChip() {
  const c = $('#gpsChip');
  if (!c) return;
  const g = gpsLabel();
  c.textContent = g.text;
  c.className = 'chip ' + g.cls;
}
function startGps() {
  if (!('geolocation' in navigator)) { updateGpsChip(); return; }
  stopGps();
  F.gpsErr = null;
  updateGpsChip();
  F.gpsWatch = navigator.geolocation.watchPosition(p => {
    if (!F) return;
    if (!F.gps || p.coords.accuracy <= F.gps.coords.accuracy * 1.5 || p.timestamp - F.gps.timestamp > 20000) F.gps = p;
    F.gpsErr = null;
    updateGpsChip();
    F.gpsWaiters.splice(0).forEach(fn => fn());
  }, err => {
    if (!F) return;
    F.gpsErr = err;
    updateGpsChip();
    if (err.code === 1) F.gpsWaiters.splice(0).forEach(fn => fn());
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
}
function stopGps() {
  if (F && F.gpsWatch != null) { navigator.geolocation.clearWatch(F.gpsWatch); F.gpsWatch = null; }
}
function waitForGps(ms) {
  return new Promise(res => {
    if (F.gps || (F.gpsErr && F.gpsErr.code === 1) || !('geolocation' in navigator)) return res();
    const timer = setTimeout(res, ms);
    F.gpsWaiters.push(() => { clearTimeout(timer); res(); });
  });
}
function oneShotGps() {
  return new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }));
}

function onFormInput(e) {
  const el = e.target;
  const fid = el.dataset && el.dataset.fid;
  if (!F || !fid || el.tagName === 'BUTTON') return;
  const f = F.t.fields.find(x => x.id === fid);
  if (!f) return;
  let v = el.value;
  if (f.type === 'number') {
    const clean = f.decimals ? v.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1') : v.replace(/[^0-9]/g, '');
    if (clean !== v) { el.value = clean; v = clean; }
    el.closest('.qty').classList.toggle('has', v !== '');
  }
  F.values[fid] = v;
  F.dirty = true;
  const box = el.closest('.bad');
  if (box && v !== '') box.classList.remove('bad');
  saveDraft();
}

// A visit exported (or removed) while its form was open can't be saved any more.
async function exportedMeanwhile() {
  if (!F || F.isNew) return false;
  const live = S.entries.find(x => x.id === F.id);
  if (live && !isLocked(live)) return false;
  F.saving = false;
  await modal({ title: isAdmin() ? 'Already exported' : 'Already collected', html: `<p>${isAdmin() ? 'This visit was exported or billed while it was open, so it can’t be changed. Make any corrections in the exported Excel file.' : 'Your admin collected this visit while you had it open, so your change wasn’t saved. Tell your admin what needs changing.'}</p>` });
  endForm();
  return true;
}
async function saveEntry() {
  if (!F || F.saving || F.locked) return;
  if (await exportedMeanwhile()) return;
  const t = F.t, vals = F.values;
  for (const f of t.fields) {
    if (f.type === 'text') { let v = String(vals[f.id] || '').trim(); if (f.caps) v = v.toUpperCase(); vals[f.id] = v; const el = $('#in_' + CSS.escape(f.id)); if (el) el.value = v; }
    if (f.type === 'longtext') vals[f.id] = String(vals[f.id] || '').trim();
    if (f.type === 'number') {
      const s = String(vals[f.id] ?? '').trim();
      if (s === '' || isNaN(Number(s))) delete vals[f.id]; else vals[f.id] = Number(s);
    }
    if (f.type === 'scan') vals[f.id] = asArr(vals[f.id]);
    if (f.type === 'photo') vals[f.id] = photoList(vals[f.id]);
  }
  const missing = t.fields.filter(f => (f.required || f.type === 'photo') && !(TYPES[f.type] || {}).auto && f.type !== 'section' && isEmpty(f, vals[f.id]));
  $$('#panel .bad').forEach(el => el.classList.remove('bad'));
  if (missing.length) {
    missing.forEach(f => { const el = $(`#panel [data-f="${CSS.escape(f.id)}"]`); if (el) el.classList.add('bad'); });
    const first = $(`#panel [data-f="${CSS.escape(missing[0].id)}"]`);
    if (first) { first.scrollIntoView({ block: 'center', behavior: 'smooth' }); const inp = first.querySelector('input,select,textarea'); if (inp) setTimeout(() => inp.focus(), 250); }
    const m0 = missing[0];
    toast(m0.type === 'photo' ? `Take at least ${plural(photoMin(m0), 'photo')} for ${m0.label}` : `Please fill in ${m0.label}`);
    return;
  }
  F.saving = true;
  const saveBtns = $$('#panel [data-act="form-save"]');
  if (photoFields(t).length) { await stampAll(t); if (!F) return; } // captions onto the photos
  if (F.isNew) {
    if (t.fields.some(f => f.type === 'gps')) {
      if (!F.gps) { saveBtns.forEach(b => { b.dataset.label = b.textContent; b.textContent = 'Getting location…'; }); await waitForGps(5000); }
      for (const f of t.fields) if (f.type === 'gps') vals[f.id] = F.gps ? fmtGps(F.gps) : '';
    }
    for (const f of t.fields) if (f.type === 'datetime' && !(F.dtEdited && vals[f.id])) vals[f.id] = Date.now();
  }
  const auto = t.fields.find(f => f.type === 'autoid');
  const now = Date.now();
  let e, oldVals = null;
  if (F.isNew) {
    e = { id: uid('e_'), accountId: myAcc(), templateId: t.id, code: auto ? vals[auto.id] : '', values: vals, createdAt: now, updatedAt: now, day: dayKey(now), by: S.uid, adminExportedAt: null, selfExportedAt: null, adminExportId: null, selfExportId: null, reExport: false };
  } else {
    const old = S.entries.find(x => x.id === F.id) || F.entry;
    oldVals = old.values;
    e = Object.assign({}, old, { values: vals, updatedAt: now });
    if (F.dirty && (old.adminExportedAt || old.selfExportedAt)) Object.assign(e, { adminExportedAt: null, selfExportedAt: null, adminExportId: null, selfExportId: null, reExport: true });
  }
  delete e.pending;
  if (await exportedMeanwhile()) return;
  e.cv = S.cv ? S.cv.v : null;
  commit(photoOps(e, t, oldVals, F.entry).concat([{ op: 'set', path: visitPath(e), data: visitDoc(e) }], serialOps(e, t, oldVals)), 'Could not save the visit').then(() => reportSent(0), () => {});
  sendCopies(clone(e));
  e.pending = true;
  const i = S.entries.findIndex(x => x.id === e.id);
  if (i >= 0) S.entries[i] = e; else S.entries.push(e);
  const last = Object.assign({}, S.meta.lastChoice || {});
  t.fields.forEach(f => { if (f.type === 'dropdown' && f.remember && vals[f.id]) last[f.id] = vals[f.id]; });
  setMeta('lastChoice', last);
  if (F.isNew) clearDraft();
  const gpsMissing = F.isNew && t.fields.some(f => f.type === 'gps') && !F.gps;
  const title = entryTitle(t, e);
  endForm();
  if (S.view === 'visits') VIEWS.visits();
  toast(gpsMissing ? `Saved ${title} · no GPS location` : `Saved ${title}`);
}
function visitDoc(e) {
  const d = {};
  ['accountId', 'templateId', 'code', 'values', 'createdAt', 'updatedAt', 'day', 'by', 'adminExportedAt', 'selfExportedAt', 'adminExportId', 'selfExportId', 'reExport', 'billedAt', 'cv'].forEach(k => { d[k] = e[k] === undefined ? null : e[k]; });
  d.photosOut = Array.isArray(e.photosOut) ? e.photosOut : []; // photos the admin has exported (kept until the visit is cleared)
  if (!d.day) d.day = dayKey(d.createdAt || Date.now());
  return d;
}
function rangesOf(t, vals) {
  const out = new Set();
  (t ? t.fields : []).forEach(f => { if (f.type === 'scan') asArr(vals && vals[f.id]).forEach(r => { if (parseRange(r)) out.add(r); }); });
  return out;
}
// Keeps the team-wide list of scanned serial ranges in step with a visit.
function serialOps(e, t, oldVals) {
  const before = rangesOf(t, oldVals), after = rangesOf(t, e.values), ops = [];
  before.forEach(r => { if (!after.has(r)) ops.push({ op: 'delete', path: `serials/${e.id}_${r}` }); });
  after.forEach(r => {
    if (before.has(r)) return;
    const p = parseRange(r);
    ops.push({ op: 'set', path: `serials/${e.id}_${r}`, data: { s: pad20(p.a), e: pad20(p.b), r, v: e.id, a: e.accountId, d: e.day || dayKey(e.createdAt || Date.now()) } });
  });
  return ops;
}

function endForm() {
  if (F) { stopGps(); clearInterval(F.clock); }
  PH.bytes = {};
  F = null;
  closePanel();
}

async function leaveForm() {
  if (!F) return closePanel();
  if (!F.dirty) { if (F.isNew) clearDraft(); return endForm(); }
  if (F.isNew) {
    const r = await modal({ title: 'Leave this visit?', html: '<p>You can keep it as a draft and finish it later.</p>', buttons: [{ id: 'discard', label: 'Discard', danger: true }, { id: 'keep', label: 'Keep draft' }, { id: 'stay', label: 'Keep editing', primary: true }] });
    if (r.id === 'discard') { clearDraft(); endForm(); }
    else if (r.id === 'keep') { saveDraft(true); endForm(); if (S.view === 'visits') VIEWS.visits(); }
  } else {
    if (await confirmBox('Discard changes?', 'Your changes to this visit will be lost.', 'Discard', true)) endForm();
  }
}

async function deleteEntry() {
  if (!F || F.isNew) return;
  const e = S.entries.find(x => x.id === F.id);
  if (!e) return endForm();
  if (!isAdmin() && isLocked(e)) { toast(e.adminExportedAt ? 'Your admin has already collected this visit, so it can’t be deleted' : 'This visit is locked, so it can’t be deleted'); return; }
  const other = isAdmin() && e.accountId !== myAcc();
  const already = isLocked(e) ? ` It stays in the files you already exported.${isAdmin() && !e.billedAt && !skipWhy(e) ? ' It hasn’t been billed yet, so it will be missing from your bill.' : ''}` : '';
  if (!(await confirmBox('Delete this visit?', (other ? `This deletes ${accName(e.accountId)}'s visit and its photos for everyone. This cannot be undone.` : 'It and its photos are removed for everyone on this account. This cannot be undone.') + already, 'Delete', true))) return;
  const tt = tpl(e.templateId);
  commit(photoOps(Object.assign({}, e, { values: {} }), tt, e.values, e).concat([{ op: 'delete', path: visitPath(e) }], serialOps(Object.assign({}, e, { values: {} }), tt, e.values)), 'Could not delete the visit').then(() => reportSent(0), () => {});
  sendCopies(e, true);
  S.entries = S.entries.filter(x => x.id !== e.id);
  Object.keys(VQ).forEach(k => { VQ[k] = VQ[k].filter(x => x.id !== e.id); });
  endForm();
  show(S.view);
  toast('Visit deleted');
}

async function editDateTime(fid) {
  const cur = F.values[fid] && (F.dtEdited || !F.isNew) ? F.values[fid] : Date.now();
  const r = await modal({
    title: 'Date and time',
    html: `<label class="fld"><span class="lab">When was this visit?</span><input type="datetime-local" step="1" id="dtIn" value="${localISO(cur)}"></label>${F.isNew ? '<p class="muted small">Leave it on automatic to stamp the time when you tap Save.</p>' : ''}`,
    buttons: [F.isNew ? { id: 'auto', label: 'Automatic' } : { id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Set time', primary: true }]
  });
  if (r.id === 'ok') {
    const v = $('#dtIn', r.el).value;
    const ms = v ? new Date(v).getTime() : NaN;
    if (!isNaN(ms)) { F.values[fid] = ms; F.dtEdited = true; F.dirty = true; saveDraft(); }
  } else if (r.id === 'auto') {
    F.dtEdited = false; delete F.values[fid]; saveDraft();
  }
  updateDtChip();
}

async function gpsChipTap() {
  if (F.isNew) {
    if (F.gpsErr && F.gpsErr.code === 1) {
      await modal({ title: 'Location is blocked', html: '<p>On iPhone: Settings › Privacy & Security › Location Services › Safari Websites › “While Using”. On Android: tap the lock icon by the address, or Settings › Apps › Chrome › Permissions › Location.</p><p>Then close and reopen Shelfie.</p>' });
      return;
    }
    F.gps = null;
    startGps();
    return;
  }
  const f = F.t.fields.find(x => x.type === 'gps');
  if (!f) return;
  if (!(await confirmBox('Update location?', 'Replace the saved location with where you are now?', 'Use my location'))) return;
  const c = $('#gpsChip');
  c.textContent = 'Finding location…'; c.className = 'chip wait';
  try {
    const p = await oneShotGps();
    F.values[f.id] = fmtGps(p); F.dirty = true;
  } catch (e) { toast('Could not get your location'); }
  updateGpsChip();
}

/* ---------------- scanning ---------------- */
const SC = { stream: null, track: null, det: null, running: false, paused: false, fid: null, field: null, added: [], lastSeen: new Map(), pending: new Map(), timer: null, zoom: 1, torch: false };
let audioCtx = null;
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { audioCtx = null; }
}
function beep(ok) {
  const s = settings();
  if (s.vibrate && navigator.vibrate) { try { navigator.vibrate(ok ? 60 : [40, 60, 40]); } catch (e) { /* ignore */ } }
  if (!s.sound || !audioCtx) return;
  try {
    const t0 = audioCtx.currentTime, o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'square'; o.frequency.value = ok ? 1800 : 420;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + (ok ? 0.12 : 0.28));
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t0); o.stop(t0 + 0.3);
  } catch (e) { /* ignore */ }
}

/* Barcode readers, tried in this order:
   1. the phone's own reader (Android Chrome has one),
   2. the fast WebAssembly reader bundled with the app (with an online copy on jsDelivr as backup),
   3. plain-JavaScript backup readers bundled with the app (Quagga2 for barcodes, ZXing-js for QR codes),
      for phones where WebAssembly is blocked (e.g. iPhone Lockdown Mode). */
const CDN = {
  bd: 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.6/dist/iife/ponyfill.js',
  wasm: 'https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.9/dist/reader/zxing_reader.wasm',
  zjs: 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js',
  quagga: 'https://cdn.jsdelivr.net/npm/@ericblade/quagga2@1.14.1/dist/quagga.min.js'
};
const ENGINE = { name: '', problems: [] };
const shortErr = e => String((e && (e.message || e)) || 'error').replace(/\s+/g, ' ').slice(0, 120);
async function fileStatus(path) {
  if (location.protocol === 'file:') return 'opened from a file';
  try { const r = await fetch(path, { method: 'HEAD', cache: 'no-store' }); return r.ok ? 'ok' : `missing (HTTP ${r.status})`; } catch (e) { return 'no connection'; }
}
function loadScript(src, globalName) {
  return new Promise((res, rej) => {
    if (window[globalName]) return res(window[globalName]);
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => (window[globalName] ? res(window[globalName]) : rej(new Error('did not start')));
    s.onerror = () => { s.remove(); rej(new Error('could not be downloaded')); };
    document.head.appendChild(s);
  });
}
async function loadLocalOrOnline(local, online, globalName) {
  try { return await loadScript(local, globalName); } catch (e) {
    const st = await fileStatus(local);
    ENGINE.problems.push(`${local}: ${st === 'ok' ? e.message : st}`);
  }
  try { return await loadScript(online, globalName); } catch (e) {
    ENGINE.problems.push(`online copy of ${local.split('/').pop()}: ${e.message}`);
    return null;
  }
}
function blankCanvas() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 32;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 64, 32);
  return c;
}
async function tryWasmEngine() {
  if (typeof WebAssembly !== 'object') { ENGINE.problems.push('WebAssembly is switched off on this phone (Lockdown Mode or a security setting)'); return null; }
  const api = await loadLocalOrOnline('barcode-detector.js', CDN.bd, 'BarcodeDetectionAPI');
  if (!api) return null;
  const local = new URL('zxing_reader.wasm', location.href).href;
  for (const [url, label] of [[local, 'zxing_reader.wasm'], [CDN.wasm, 'online copy of zxing_reader.wasm']]) {
    try {
      if (api.purgeZXingModule) api.purgeZXingModule();
      await api.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? url : prefix + path) }, fireImmediately: true });
      await new api.BarcodeDetector({ formats: ['code_128'] }).detect(blankCanvas());
      ENGINE.name = url === local ? 'Fast scanner (WebAssembly)' : 'Fast scanner (online copy)';
      return api;
    } catch (e) {
      const st = url === local ? await fileStatus('zxing_reader.wasm') : 'ok';
      ENGINE.problems.push(`${label}: ${st === 'ok' ? shortErr(e) : st}`);
    }
  }
  return null;
}
async function tryJsEngine() {
  const Q = await loadLocalOrOnline('quagga.min.js', CDN.quagga, 'Quagga');
  const Z = await loadLocalOrOnline('zxing-js.min.js', CDN.zjs, 'ZXing');
  if (!Q && !Z) return null;
  ENGINE.name = 'Backup scanner (JavaScript)';
  return { Q, Z };
}
let enginePromise = null;
function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      ENGINE.problems = [];
      if (!window.OMNI_FORCE_JS) {
        const api = await tryWasmEngine();
        if (api) return { kind: 'wasm', api };
      }
      const js = await tryJsEngine();
      if (js) return Object.assign({ kind: 'js' }, js);
      throw new Error('no scanner engine');
    })();
    enginePromise.catch(() => { enginePromise = null; });
  }
  return enginePromise;
}
const jsCanvas = document.createElement('canvas');
// Quagga2 first (best on slightly blurry 1D barcodes), then ZXing-js (QR and other 2D codes).
// Reads from these backups are only accepted after two identical reads (see handleResults).
function backupDetector(Q, Z, key) {
  const zx = Z ? jsDetector(Z, key) : null;
  const readers = key === 'serial' ? ['code_128_reader'] : ['code_128_reader', 'ean_reader', 'ean_8_reader', 'upc_reader', 'upc_e_reader', 'code_39_reader', 'code_93_reader', 'codabar_reader', 'i2of5_reader'];
  const configs = [{ size: 800, locate: false, half: false }, { size: 600, locate: true, half: false }, { size: 800, locate: false, half: true }];
  let turn = 0;
  return {
    async detect(canvas) {
      if (Q) {
        const cfg = configs[turn++ % configs.length];
        const src = canvas.toDataURL('image/jpeg', 0.92);
        const r = await new Promise(res => {
          try { Q.decodeSingle({ src, numOfWorkers: 0, locate: cfg.locate, inputStream: { size: cfg.size }, locator: { patchSize: 'medium', halfSample: cfg.half }, decoder: { readers } }, res); } catch (e) { res(null); }
        });
        if (r && r.codeResult && r.codeResult.code) return [{ rawValue: r.codeResult.code, format: r.codeResult.format === 'i2of5' ? 'itf' : r.codeResult.format, confirm: true }];
      }
      if (zx) { const z = await zx.detect(canvas); return z.map(x => Object.assign(x, { confirm: true })); }
      return [];
    }
  };
}
function jsDetector(Z, key) {
  const F = Z.BarcodeFormat;
  const formats = key === 'serial' ? [F.CODE_128] : [F.CODE_128, F.CODE_39, F.CODE_93, F.CODABAR, F.EAN_13, F.EAN_8, F.ITF, F.UPC_A, F.UPC_E, F.QR_CODE, F.DATA_MATRIX, F.PDF_417, F.AZTEC];
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, formats);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  const reader = new Z.MultiFormatReader();
  reader.setHints(hints);
  return {
    detect(canvas) {
      let c = canvas;
      if (canvas.width > 1100) { // keep it quick on older phones
        const k = 1100 / canvas.width;
        jsCanvas.width = 1100; jsCanvas.height = Math.max(1, Math.round(canvas.height * k));
        jsCanvas.getContext('2d').drawImage(canvas, 0, 0, jsCanvas.width, jsCanvas.height);
        c = jsCanvas;
      }
      try {
        const r = reader.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(c))));
        return Promise.resolve([{ rawValue: r.getText(), format: String(F[r.getBarcodeFormat()] || '').toLowerCase() }]);
      } catch (e) {
        return Promise.resolve([]);
      }
    }
  };
}
const detCache = {};
async function getDetector(rule) {
  const key = rule === 'serial' ? 'serial' : 'any';
  if (detCache[key]) return detCache[key];
  const Native = window.BarcodeDetector;
  if (Native && !window.OMNI_FORCE_ZXING && !window.OMNI_FORCE_JS) {
    try {
      const fm = await Native.getSupportedFormats();
      if (key === 'serial' ? fm.includes('code_128') : fm.length) { ENGINE.name = 'Built-in scanner'; return (detCache[key] = new Native({ formats: key === 'serial' ? ['code_128'] : fm })); }
    } catch (e) { /* fall back */ }
  }
  const eng = await loadEngine();
  if (eng.kind === 'js') return (detCache[key] = backupDetector(eng.Q, eng.Z, key));
  const formats = key === 'serial' ? ['code_128'] : await eng.api.BarcodeDetector.getSupportedFormats();
  return (detCache[key] = new eng.api.BarcodeDetector({ formats }));
}
function scannerProblem() {
  const p = ENGINE.problems;
  if (location.protocol === 'file:') return 'Open Shelfie from its https:// GitHub link, not from the file. Tap “Type it” for now.';
  const missing = p.filter(x => /missing \(HTTP/.test(x)).map(x => x.split(':')[0]);
  if (missing.length) return `Files missing on the website: ${missing.join(', ')}. Upload all the Shelfie files to GitHub again. Tap “Type it” for now.`;
  if (p.some(x => /no connection/.test(x))) return 'The scanner needs the internet once to download. Connect, then tap Scan again. Tap “Type it” for now.';
  return `The scanner could not start (${p.slice(-2).join('; ') || 'unknown reason'}). Tap “Type it” for now.`;
}

function acceptValue(f, raw, format) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (f.rule === 'serial') {
    if (format && format !== 'code_128') return null;
    const m = s.match(/^(\d{6,20})\s*-\s*(\d{6,20})$/);
    if (!m || m[1].length !== m[2].length) return null;
    return `${m[1]}-${m[2]}`;
  }
  return s;
}

function findClash(v, fid) {
  const r = parseRange(v);
  const hit = (other) => {
    if (other === v) return 'same';
    const o = r && parseRange(other);
    return r && o && r.a <= o.b && o.a <= r.b ? 'overlap' : null;
  };
  for (const f of F.t.fields) {
    if (f.type !== 'scan' || f.id === fid) continue;
    for (const x of asArr(F.values[f.id])) { const h = hit(x); if (h) return { kind: h, value: x, where: `this visit, ${f.label}` }; }
  }
  for (const e of S.entries) {
    if (e.id === F.id) continue;
    const t = tpl(e.templateId);
    if (!t) continue;
    for (const f of t.fields) {
      if (f.type !== 'scan') continue;
      for (const x of asArr(e.values[f.id])) {
        const h = hit(x);
        if (h) {
          const dtf = t.fields.find(q => q.type === 'datetime');
          const when = (dtf && e.values[dtf.id]) || e.createdAt;
          return { kind: h, value: x, where: `${isAdmin() && e.accountId !== myAcc() ? accName(e.accountId) + ': ' : ''}${entryTitle(t, e)}, ${f.label}, ${fmtDT(when)}` };
        }
      }
    }
  }
  return null;
}
// Asks the shared database whether anyone on the team scanned an overlapping range.
async function remoteClash(v) {
  const r = parseRange(v);
  if (!r || !S.me) return null;
  try {
    const rows = await withTimeout(Cloud.query('serials', [['s', '<=', pad20(r.b)]], [['s', 'desc']], 12), 3500);
    for (const x of rows) {
      const d = x.data;
      if (F && d.v === F.id) continue;
      if (BigInt(d.s) <= r.b && r.a <= BigInt(d.e)) {
        const when = d.d ? fmtDate(new Date(d.d + 'T12:00:00').getTime()) : 'earlier';
        const where = (isAdmin() ? `${accName(d.a)}'s visit on ${when}` : (d.a === myAcc() ? `one of your visits on ${when}` : `another account's visit on ${when}`)) + (d.gone ? ' (since cleared)' : '');
        return { kind: d.r === v ? 'same' : 'overlap', value: d.r, where };
      }
    }
  } catch (e) { /* offline or slow: the check on this phone still ran */ }
  return null;
}

function setScMsg(text, cls) { const m = $('#scMsg'); m.textContent = text; m.className = cls || ''; }
function renderScList() {
  $('#scList').innerHTML = SC.added.slice().reverse().map(v => { const n = rangeCount(v); return `<li><span>${esc(v)}</span>${n && SC.field.rule === 'serial' ? `<small>${n} cards</small>` : ''}</li>`; }).join('');
  $('#scDone').textContent = SC.added.length ? `Done · ${SC.added.length} added` : 'Done';
}

async function openScanner(fid) {
  unlockAudio();
  $('#toast').classList.remove('on');
  const f = F.t.fields.find(x => x.id === fid);
  Object.assign(SC, { fid, field: f, added: [], paused: false, running: false, zoom: 1, torch: false });
  SC.lastSeen.clear();
  SC.pending.clear();
  $('#scField').textContent = f.label;
  $('#scHint').textContent = f.rule === 'serial' ? 'Fit the SERIAL RANGE barcode in the box' : 'Fit the barcode in the box';
  $('#scTorch').hidden = true; $('#scZoom').hidden = true;
  $('#scTorch').classList.remove('on'); $('#scZoom').textContent = '2×';
  renderScList();
  setScMsg('Starting camera…');
  $('#scanner').hidden = false;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setScMsg(window.isSecureContext ? 'This browser cannot use the camera. Tap “Type it”.' : 'The camera only works from the https:// address. Tap “Type it”.', 'bad');
    return;
  }
  const detP = getDetector(f.rule);
  detP.catch(() => {});
  try {
    await startCamera();
  } catch (e) {
    const n = e && e.name;
    setScMsg(n === 'NotAllowedError' ? 'Camera is blocked for Shelfie. Allow the camera in your phone settings, or tap “Type it”.' : n === 'NotFoundError' ? 'No camera found. Tap “Type it”.' : 'Could not start the camera. Tap “Type it”.', 'bad');
    return;
  }
  try {
    SC.det = await detP;
  } catch (e) {
    setScMsg(scannerProblem(), 'bad');
    return;
  }
  if ($('#scanner').hidden) return;
  setScMsg(f.rule === 'serial' ? 'Only the SERIAL RANGE barcode is read' : 'Looking for a barcode…');
  SC.running = true;
  scanLoop();
}

async function startCamera() {
  stopCamera();
  const v = $('#scVideo');
  const video = window.OMNI_CAMERA || { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
  if ($('#scanner').hidden) { stream.getTracks().forEach(t => t.stop()); return; }
  SC.stream = stream;
  resetVideoFit();
  v.srcObject = stream;
  v.muted = true;
  await v.play().catch(() => {});
  fitVideo();
  const track = stream.getVideoTracks()[0];
  SC.track = track;
  const caps = track && track.getCapabilities ? track.getCapabilities() : {};
  if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  $('#scTorch').hidden = !caps.torch;
  $('#scZoom').hidden = !(caps.zoom && caps.zoom.max >= 2);
}
function stopCamera() {
  if (SC.stream) { SC.stream.getTracks().forEach(t => t.stop()); SC.stream = null; SC.track = null; }
  const v = $('#scVideo');
  if (v) v.srcObject = null;
}
function closeScanner() {
  SC.running = false;
  clearTimeout(SC.timer);
  stopCamera();
  $('#scanner').hidden = true;
  if (F && SC.fid) renderScanField(SC.fid);
}

const scCanvas = document.createElement('canvas');
const scCtx = scCanvas.getContext('2d', { willReadFrequently: true });
/* iPhone Safari sometimes keeps drawing the camera picture small when the camera's size changes
   after it starts. So the app sizes the picture itself to cover the screen, and re-checks every frame. */
function fitVideo() {
  const v = $('#scVideo'), box = $('#scanner');
  const vw = v.videoWidth, vh = v.videoHeight, W = box.clientWidth, H = box.clientHeight;
  if (!vw || !vh || !W || !H) return;
  const key = `${vw}x${vh}@${W}x${H}`;
  if (SC.fitKey === key) return;
  SC.fitKey = key;
  const s = Math.max(W / vw, H / vh);
  const w = Math.ceil(vw * s), h = Math.ceil(vh * s);
  v.style.width = w + 'px';
  v.style.height = h + 'px';
  v.style.left = Math.floor((W - w) / 2) + 'px';
  v.style.top = Math.floor((H - h) / 2) + 'px';
  v.style.objectFit = 'fill';
}
function resetVideoFit() {
  const v = $('#scVideo');
  SC.fitKey = '';
  ['width', 'height', 'left', 'top', 'objectFit'].forEach(k => { v.style[k] = ''; });
}

function cropFrame(v, wide) {
  const er = v.getBoundingClientRect(), gr = $('#scGuide').getBoundingClientRect();
  const vw = v.videoWidth, vh = v.videoHeight;
  const sc = Math.max(er.width / vw, er.height / vh);
  const ox = er.left + (er.width - vw * sc) / 2, oy = er.top + (er.height - vh * sc) / 2;
  let sx = (gr.left - ox) / sc, sy = (gr.top - oy) / sc, sw = gr.width / sc, sh = gr.height / sc;
  if (wide) { // every few frames, also look at a wider band in case the label sits a little outside the box
    const cy = sy + sh / 2;
    sx = 0; sw = vw; sh = Math.min(vh, Math.max(sh * 2.2, vh * 0.3)); sy = Math.max(0, Math.min(vh - sh, cy - sh / 2));
  }
  const px = wide ? 0 : sw * 0.05, py = wide ? 0 : sh * 0.3;
  sx = Math.max(0, sx - px); sy = Math.max(0, sy - py);
  sw = Math.min(vw - sx, sw + 2 * px); sh = Math.min(vh - sy, sh + 2 * py);
  const k = Math.min(1, 1600 / sw);
  scCanvas.width = Math.max(1, Math.round(sw * k)); scCanvas.height = Math.max(1, Math.round(sh * k));
  scCtx.drawImage(v, sx, sy, sw, sh, 0, 0, scCanvas.width, scCanvas.height);
  return scCanvas;
}

async function scanLoop() {
  if (!SC.running) return;
  const v = $('#scVideo');
  fitVideo();
  if (!SC.paused && v.readyState >= 2 && v.videoWidth) {
    try {
      SC.frame = (SC.frame || 0) + 1;
      const res = await SC.det.detect(cropFrame(v, SC.frame % 4 === 0));
      if (SC.running && !SC.paused) handleResults(res || []);
    } catch (e) { /* frame not ready */ }
  }
  if (SC.running) SC.timer = setTimeout(scanLoop, 90);
}

function handleResults(res) {
  for (const r of res) {
    const v = acceptValue(SC.field, r.rawValue, r.format);
    if (!v) continue;
    const now = performance.now();
    if (r.confirm) { // backup readers: need the same value twice before trusting it
      const t = SC.pending.get(v);
      SC.pending.set(v, now);
      if (t === undefined || now - t > 4000) continue;
    }
    const seen = SC.lastSeen.get(v);
    SC.lastSeen.set(v, now);
    if (seen !== undefined && now - seen < 2500) return; // same code still in view
    tryAdd(v);
    return;
  }
}

async function tryAdd(v, fromTyping) {
  const f = SC.field || F.t.fields.find(x => x.id === SC.fid);
  const list = asArr(F.values[f.id]);
  if (list.includes(v)) {
    if (fromTyping) toast('That range is already in this visit');
    else { setScMsg('Already added', ''); beep(false); }
    return;
  }
  SC.paused = true;
  let clash = findClash(v, f.id);
  if (!clash) {
    if (!$('#scanner').hidden) setScMsg('Checking with the team…');
    clash = await remoteClash(v);
  }
  if (clash) {
    beep(false);
    const r = await modal({
      title: clash.kind === 'same' ? 'Already scanned' : 'Range overlaps',
      html: `<p class="mono"><b>${esc(v)}</b></p><p>${clash.kind === 'same' ? 'This range was already scanned' : `This overlaps ${esc(clash.value)}, scanned`} in ${esc(clash.where)}.</p>`,
      buttons: [{ id: 'skip', label: 'Skip it', primary: true }, { id: 'add', label: 'Add anyway' }]
    });
    SC.paused = false;
    if (r.id !== 'add') { setScMsg('Skipped'); return; }
  }
  SC.paused = false;
  if (asArr(F.values[f.id]).includes(v)) return;
  addScan(f, v);
}

function addScan(f, v) {
  let list = asArr(F.values[f.id]).slice();
  if (f.multi === false) list = [v]; else list.push(v);
  F.values[f.id] = list;
  F.dirty = true;
  saveDraft();
  SC.added.push(v);
  beep(true);
  const g = $('#scGuide');
  g.classList.add('hit');
  setTimeout(() => g.classList.remove('hit'), 450);
  const n = rangeCount(v);
  setScMsg(`Added ${v}${n && f.rule === 'serial' ? ` · ${n} cards` : ''}`, 'ok');
  if (!$('#scanner').hidden) renderScList();
  renderScanField(f.id);
  if (f.multi === false && !$('#scanner').hidden) setTimeout(closeScanner, 500);
}

async function typeScan(fid) {
  const f = F.t.fields.find(x => x.id === fid);
  const serial = f.rule === 'serial';
  const r = await modal({
    title: `Type ${f.label}`,
    html: `<label class="fld"><span class="lab">${serial ? 'Serial range: the number under the barcode' : 'Barcode value'}</span><input id="tsIn" type="text" ${serial ? 'inputmode="numeric" pattern="[0-9]*" placeholder="20736299522-20736300021"' : ''} autocomplete="off" autocorrect="off" spellcheck="false"></label><p class="muted small" id="tsPrev">${serial ? 'Type the digits; the dash is added for you.' : ''}</p><p class="err" id="tsErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Add', primary: true }],
    onOpen: d => {
      const inp = $('#tsIn', d);
      inp.focus();
      if (serial) inp.addEventListener('input', () => {
        const digits = inp.value.replace(/[^0-9]/g, '');
        const half = digits.length >= 12 && digits.length % 2 === 0 ? digits.length / 2 : (digits.length > 11 ? 11 : 0);
        const shown = half ? `${digits.slice(0, half)}-${digits.slice(half)}` : digits;
        if (inp.value !== shown) inp.value = shown;
        const n = rangeCount(shown);
        $('#tsPrev', d).textContent = n && acceptValue(f, shown) ? `${n} cards` : 'Type the digits; the dash is added for you.';
      });
    },
    validate: (id, d) => {
      if (id !== 'ok') return true;
      const v = acceptValue(f, $('#tsIn', d).value);
      if (!v) { $('#tsErr', d).textContent = serial ? 'That doesn’t look like a serial range (two numbers of the same length).' : 'Type a value first.'; return false; }
      return true;
    }
  });
  if (r.id !== 'ok') return;
  const v = acceptValue(f, $('#tsIn', r.el).value);
  if (!$('#scanner').hidden) { tryAdd(v, true); return; }
  SC.field = f; SC.fid = f.id; SC.added = [];
  tryAdd(v, true);
}

/* ---------------- export ---------------- */
function cellFor(f, v) {
  switch (f.type) {
    case 'number': {
      const blank = v === undefined || v === null || v === '' || isNaN(Number(v));
      if (blank) return f.blankZero === false ? null : { n: 0 }; // blank quantities export as 0
      return { n: Number(v) };
    }
    case 'datetime': return v ? { d: Number(v) } : null;
    case 'scan': { const a = asArr(v); return a.length ? { s: a.join('\n') } : null; }
    case 'text': {
      const s = String(v ?? '').trim();
      if (!s) return null;
      return /^(0|[1-9]\d{0,14})$/.test(s) ? { n: Number(s) } : { s };
    }
    default: { const s = asArr(v).join('\n').trim(); return s ? { s } : null; }
  }
}
// The names these visits' photos get in the billing ZIP: worked out with everyone's visits on this phone,
// because two people can visit the same store on one day.
function knownNames(list) {
  const mine = new Set(list.map(e => e.id)), all = list.concat(S.entries.filter(e => !mine.has(e.id)));
  return rowNames(all.map(e => ({ e, t: tpl(e.templateId) })).filter(r => r.t && (mine.has(r.e.id) || !skipWhy(r.e, r.t))));
}
// Photos are named as plain text here; the photos themselves go with the billing file.
function makeFile(t, entries, fileName) {
  const rows = entries.slice().sort((a, b) => a.createdAt - b.createdAt), cols = sheetCols(t), names = knownNames(rows);
  const bytes = XLSXLite.build({ sheetName: XLSXLite.safeSheetName(t.sheetName || t.name), headers: cols.map(c => c.label), rows: rows.map(e => cols.map(c => c.cell(e, names.get(e.id)))) });
  return fileName === false ? bytes : new File([bytes], fileName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const safeName = s => String(s || '').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, '_') || 'Helper';
function zipRun(run, parts) { // one ZIP holding one folder
  return new File([XLSXLite.zip(parts.map(p => ({ name: `${run}/${p.name}`, data: p.data })))], run + '.zip', { type: 'application/zip' });
}
// run: everyone in one ZIP; otherwise one person's Excel file.
function doAdminExport(groups, forceDownload, run) {
  if (!groups.length) return;
  const stamp = fileStamp(), used = new Set(), zipName = run ? runName(stamp) : null;
  groups.forEach(g => {
    const sheet = groups.some(x => x !== g && x.acc.id === g.acc.id) ? `Shelfie_${safeName(g.t.name)}` : 'Shelfie'; // the template's name when one person used two
    let name = `${sheet}_${safeName(g.acc.name)}_${stamp}`, k = 2;
    while (used.has(name.toLowerCase())) name = `${sheet}_${safeName(g.acc.name)}_${stamp}_${k++}`;
    used.add(name.toLowerCase());
    g.fileName = name + '.xlsx';
    g.run = zipName;
  });
  const files = run ? [zipRun(zipName, groups.map(g => ({ name: g.fileName, data: makeFile(g.t, g.fresh, false) })))] : groups.map(g => makeFile(g.t, g.fresh, g.fileName));
  shareFiles(files, forceDownload).then(ok => {
    if (!ok) { toast('Export cancelled. Nothing was marked as exported.'); return; }
    markExported('admin', groups);
  });
}

// From payment on, the database lets nobody but the admin delete these photos (they are still needed for the bill).
async function lockPhotos(list, at) {
  const ops = [].concat(...list.map(e => visitPics(e).map(id => ({ op: 'update', path: photoPath(e.accountId, id), data: { adminExportedAt: at } }))));
  for (let i = 0; i < ops.length; i += 400) {
    const part = ops.slice(i, i + 400);
    try { await Cloud.batch(part); } catch (e) { for (const o of part) await Cloud.batch([o]).catch(() => {}); } // one is no longer stored: do the others one by one
  }
}
function markExported(by, groups) {
  const at = Date.now(), ops = [];
  let n = 0;
  groups.forEach(g => {
    const id = uid('x_');
    const rec = { by, at, templateId: g.t.id, visitIds: g.fresh.map(e => e.id), count: g.fresh.length, fileName: g.fileName, run: g.run || null };
    ops.push({ op: 'set', path: `accounts/${g.acc.id}/exports/${id}`, data: rec });
    S.exports.push(Object.assign({ id, accountId: g.acc.id }, rec));
    g.fresh.forEach(e => {
      const patch = { adminExportedAt: at, adminExportId: id, reExport: false, unbilled: !e.billedAt };
      ops.push({ op: 'update', path: visitPath(e), data: patch });
      const live = S.entries.find(x => x.id === e.id);
      if (live) Object.assign(live, patch);
      n++;
    });
  });
  commit(ops, 'Exported, but could not mark the visits').catch(() => {});
  lockPhotos([].concat(...groups.map(g => g.fresh)), at);
  if (S.view === 'export') VIEWS.export();
  toast(`Exported ${plural(n, 'visit')}`);
}

async function reshare(xid) {
  const x = S.exports.find(q => q.id === xid), t = x && tpl(x.templateId);
  if (!x || !t) { toast('That template is no longer available'); return; }
  toast('Rebuilding the file…', { ms: 30000 });
  const list = await visitsOf(x);
  if (!list.length) { toast('Those visits are no longer in the database'); return; }
  againReady(makeFile(t, list, x.fileName.replace(/\.zip$/, '.xlsx')), list.length);
}
async function reshareRun(run) {
  const xs = S.exports.filter(x => x.run === run), parts = [];
  let n = 0;
  toast('Rebuilding the file…', { ms: 30000 });
  for (const x of xs) {
    const t = tpl(x.templateId), list = t ? await visitsOf(x) : [];
    if (list.length) { parts.push({ name: x.fileName.replace(/\.zip$/, '.xlsx'), data: makeFile(t, list, false) }); n += list.length; }
  }
  if (!parts.length) { toast('Those visits are no longer in the database'); return; }
  againReady(zipRun(run, parts), n);
}
async function againReady(file, n) {
  toast('Ready', { ms: 1000 });
  await modal({ title: 'File ready', html: `<p>${esc(file.name)} · ${plural(n, 'visit')}</p>`, buttons: [{ id: 'cancel', label: 'Close' }, { id: 'ok', label: 'Share', primary: true }], validate: id => { if (id === 'ok') shareFiles([file]); return true; } });
}

/* ---------------- templates ---------------- */
let TE = null;
async function pickTemplate() {
  const cur = tpl();
  const r = await modal({
    title: 'Choose template',
    html: liveTemplates().map(t => `<button type="button" class="opt ${cur && t.id === cur.id ? 'sel' : ''}" data-m="t:${esc(t.id)}">${esc(t.name)}<span class="muted small" style="margin-left:auto">${plural(visibleEntries(t.id).length, 'visit')}</span></button>`).join(''),
    buttons: isAdmin() ? [{ id: 'manage', label: 'Manage templates' }, { id: 'cancel', label: 'Close' }] : [{ id: 'cancel', label: 'Close' }]
  });
  if (r.id.startsWith('t:')) { await setMeta('activeTemplateId', r.id.slice(2)); S.search = ''; VIEWS.visits(); }
  if (r.id === 'manage') show('templates');
}

async function newTemplate() {
  const r = await modal({
    title: 'New template',
    html: `<label class="fld"><span class="lab">Template name</span><input id="ntName" type="text" placeholder="e.g. Rack audit" autocomplete="off"></label>
      <label class="fld"><span class="lab">Start from</span><select id="ntFrom"><option value="">Blank (ID, location and time only)</option>${S.templates.map(t => `<option value="${esc(t.id)}">Copy of ${esc(t.name)}</option>`).join('')}</select></label><p class="err" id="ntErr"></p>`,
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Create', primary: true }],
    onOpen: d => $('#ntName', d).focus(),
    validate: (id, d) => { if (id === 'ok' && !$('#ntName', d).value.trim()) { $('#ntErr', d).textContent = 'Give the template a name.'; return false; } return true; }
  });
  if (r.id !== 'ok') return;
  const name = $('#ntName', r.el).value.trim();
  const from = $('#ntFrom', r.el).value;
  let t;
  if (from) { t = clone(tpl(from)); t.id = uid('tpl_'); t.name = name; t.sheetName = XLSXLite.safeSheetName(name); t.createdAt = Date.now(); }
  else t = blankTemplate(name);
  openTemplateEditor(t, true);
}

function openTemplateEditor(t, isNew) {
  TE = { t: clone(t), isNew: !!isNew, dirty: !!isNew };
  renderTE();
}
function renderTE() {
  const t = TE.t;
  const rows = t.fields.map((f, i) => {
    const bits = [(TYPES[f.type] || { name: f.type }).name];
    if (f.required) bits.push('required');
    if (f.type === 'dropdown') bits.push(plural((f.options || []).length, 'option') + (f.remember ? ', starts on last choice' : f.default ? `, starts on ${f.default}` : ''));
    if (f.type === 'scan') bits.push(f.rule === 'serial' ? 'serial range only' : 'any barcode');
    if (f.type === 'photo') bits.push(`${photoMin(f) === photoMax(f) ? photoMin(f) : photoMin(f) + '–' + photoMax(f)} per visit · ${quickCaps(f).length ? plural(quickCaps(f).length, 'quick caption') : 'captions typed'} · last Excel columns`);
    return `<div class="frow ${f.type === 'section' ? 'sect' : ''}"><button type="button" class="fmeta" data-act="te-field" data-i="${i}"><b>${esc(f.label)}</b><span>${esc(bits.join(' · '))}</span></button>
      <button type="button" class="mv" data-act="te-up" data-i="${i}" aria-label="Move ${esc(f.label)} up" ${i === 0 ? 'disabled' : ''}>${svg('up')}</button>
      <button type="button" class="mv" data-act="te-down" data-i="${i}" aria-label="Move ${esc(f.label)} down" ${i === t.fields.length - 1 ? 'disabled' : ''}>${svg('down')}</button></div>`;
  }).join('');
  const inUse = tpl() && tpl().id === t.id;
  const html = `<div class="pbar"><button type="button" data-act="te-cancel">Cancel</button><h2>${TE.isNew ? 'New template' : 'Edit template'}</h2><button type="button" class="save" data-act="te-save">Save</button></div>
    <div class="pbody"><div class="pin" id="teForm">
      <label class="fld"><span class="lab">Template name</span><input id="teName" type="text" value="${esc(t.name)}" autocomplete="off"></label>
      <label class="fld"><span class="lab">Excel sheet name</span><input id="teSheet" type="text" value="${esc(t.sheetName || '')}" maxlength="31" autocomplete="off" autocorrect="off" spellcheck="false"></label>
      <h3 class="sec">Fields <span class="muted small" style="font-weight:600">· ${plural(exportCols(t).length, 'Excel column')}, in this order</span></h3>
      ${rows}
      <button type="button" class="btn pink wide" data-act="te-add" style="margin-top:14px">${svg('plus')} Add field</button>
      <p class="muted small" style="margin-top:12px">Changes reach helpers' phones as soon as you save.</p>
      <div class="row" style="margin-top:20px">
        ${TE.isNew || inUse ? '' : '<button type="button" class="btn ghost" data-act="te-use">Use this template</button>'}
        <button type="button" class="btn ghost" data-act="te-dup">Duplicate</button>
        <button type="button" class="btn ghost" data-act="te-share">Share template file</button>
      </div>
      ${TE.isNew ? '' : '<div class="delrow"><button type="button" class="btn danger wide" data-act="te-delete">Remove template</button></div>'}
    </div></div>`;
  const body = $('#panel .pbody');
  const keep = panelOpen && body ? body.scrollTop : 0;
  openPanel(html, () => leaveTE());
  const nb = $('#panel .pbody');
  if (nb) nb.scrollTop = keep;
}

function onTEInput(e) {
  if (!TE) return;
  if (e.target.id === 'teName') { TE.t.name = e.target.value; TE.dirty = true; }
  if (e.target.id === 'teSheet') { TE.t.sheetName = e.target.value; TE.dirty = true; }
}
function moveField(i, d) {
  const a = TE.t.fields, j = i + d;
  if (j < 0 || j >= a.length) return;
  [a[i], a[j]] = [a[j], a[i]];
  TE.dirty = true;
  renderTE();
  const btn = $(`#panel [data-act="${d < 0 ? 'te-up' : 'te-down'}"][data-i="${j}"]`) || $(`#panel [data-i="${j}"]`);
  if (btn) btn.focus();
}

async function editField(i) {
  const isNew = i == null;
  const f = isNew ? { id: uid('f_'), label: '', type: 'number' } : clone(TE.t.fields[i]);
  const typeOpts = Object.entries(TYPES).map(([k, m]) => `<option value="${k}" ${k === f.type ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const html = `
    <label class="fld"><span class="lab">Name (Excel column heading)</span><input id="feLabel" type="text" value="${esc(f.label)}" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="e.g. RAZER 100"></label>
    <label class="fld"><span class="lab">Type</span><select id="feType">${typeOpts}</select></label>
    <div data-for="text number dropdown longtext scan"><label class="tgl"><span><b>Required</b><small>Can't save the visit without it</small></span><input type="checkbox" id="feReq" ${f.required ? 'checked' : ''}></label></div>
    <div data-for="text">
      <label class="tgl"><span><b>CAPITAL LETTERS</b><small>Keyboard starts in capitals; saved in capitals</small></span><input type="checkbox" id="feCaps" ${f.caps ? 'checked' : ''}></label>
      <label class="tgl"><span><b>Suggest earlier entries</b><small>Shows values you typed before</small></span><input type="checkbox" id="feSug" ${f.suggest ? 'checked' : ''}></label>
    </div>
    <div data-for="number">
      <label class="tgl"><span><b>Blank counts as 0 in Excel</b><small>Off: a blank stays an empty cell</small></span><input type="checkbox" id="feZero" ${f.blankZero === false ? '' : 'checked'}></label>
      <label class="tgl"><span><b>Allow decimals</b><small>Off: whole numbers only</small></span><input type="checkbox" id="feDec" ${f.decimals ? 'checked' : ''}></label>
    </div>
    <div data-for="dropdown">
      <label class="fld" style="margin-top:12px"><span class="lab">Choices, one per line, in order</span><textarea id="feOpts" rows="6">${esc((f.options || []).join('\n'))}</textarea></label>
      <label class="fld"><span class="lab">New visits start on</span><select id="feStart"><option value="">Nothing chosen</option><option value="__last" ${f.remember ? 'selected' : ''}>The last choice used</option>${(f.options || []).map(o => `<option value="${esc(o)}" ${!f.remember && f.default === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>

    </div>
    <div data-for="scan">
      <label class="fld" style="margin-top:12px"><span class="lab">What to accept</span><select id="feRule">${Object.entries(RULES).map(([k, n]) => `<option value="${k}" ${(f.rule || 'serial') === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <label class="tgl"><span><b>Several scans in one cell</b><small>Each scan goes on its own line</small></span><input type="checkbox" id="feMulti" ${f.multi !== false ? 'checked' : ''}></label>
    </div>
    <div data-for="photo">
      <label class="fld" style="margin-top:12px"><span class="lab">Photos needed per visit</span><select id="feMin">${[1, 2, 3].map(n => `<option value="${n}" ${photoMin(f) === n ? 'selected' : ''}>At least ${n}</option>`).join('')}</select></label>
      <label class="fld"><span class="lab">Most photos per visit</span><select id="feMax">${[1, 2, 3].map(n => `<option value="${n}" ${photoMax(f) === n ? 'selected' : ''}>Up to ${n}</option>`).join('')}</select></label>
      <label class="fld"><span class="lab">Quick-pick captions, one per line (optional)</span><textarea id="feQuick" rows="5" placeholder="Before&#10;After&#10;Store closed">${esc(quickCaps(f).join('\n'))}</textarea></label>
    </div>
    <p class="muted small" id="feTypeNote"></p>
    <p class="err" id="feErr"></p>`;
  const r = await modal({
    title: isNew ? 'Add field' : 'Edit field',
    html,
    buttons: [...(isNew ? [] : [{ id: 'del', label: 'Delete', danger: true }]), { id: 'cancel', label: 'Cancel' }, { id: 'ok', label: isNew ? 'Add' : 'Done', primary: true }],
    onOpen: d => {
      const sync = () => {
        const ty = $('#feType', d).value;
        $$('[data-for]', d).forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(ty); });
        const notes = { autoid: 'A new 6-character code is made for every visit, never repeated.', gps: 'Filled in from the phone\'s GPS when you save.', datetime: 'Stamped when you save. You can still change it on the visit.', section: 'A heading to group fields on the form. It is not an Excel column.', photo: 'Camera only. Date, time, store, GPS and the caption are stamped on each photo. In Excel the last columns are the photos (e.g. PHOTO 1 to 3, as links to the files in the photos folder), then their captions (PHOTO 1 CAPTION to PHOTO 3 CAPTION).' };
        let n = notes[ty] || '';
        if (!isNew && ty !== f.type) n += (n ? ' ' : '') + 'Visits saved earlier keep their old values for this field.';
        $('#feTypeNote', d).textContent = n;
      };
      $('#feType', d).addEventListener('change', sync);
      sync();
      $('#feOpts', d).addEventListener('input', () => { // keep "New visits start on" in step with the choices
        const sel = $('#feStart', d), cur = sel.value;
        const opts = $('#feOpts', d).value.split('\n').map(x => x.trim()).filter(Boolean);
        sel.innerHTML = `<option value="">Nothing chosen</option><option value="__last">The last choice used</option>${opts.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}`;
        sel.value = cur === '__last' || opts.includes(cur) ? cur : '';
      });
      if (isNew) $('#feLabel', d).focus();
    },
    validate: (id, d) => {
      if (id !== 'ok') return true;
      const label = $('#feLabel', d).value.trim();
      const ty = $('#feType', d).value;
      if (!label) { $('#feErr', d).textContent = 'Give the field a name.'; return false; }
      if (!(TYPES[ty] || {}).noExport && TE.t.fields.some((x, k) => k !== i && !(TYPES[x.type] || {}).noExport && x.label.trim().toLowerCase() === label.toLowerCase())) { $('#feErr', d).textContent = 'Another column already has this name.'; return false; }
      if (ty === 'dropdown' && !$('#feOpts', d).value.split('\n').some(s => s.trim())) { $('#feErr', d).textContent = 'Add at least one choice.'; return false; }
      if (ty === 'photo' && Number($('#feMin', d).value) > Number($('#feMax', d).value)) { $('#feErr', d).textContent = 'The most photos can’t be fewer than the photos needed.'; return false; }
      return true;
    }
  });
  if (r.id === 'del') {
    const used = S.entries.some(e => e.templateId === TE.t.id && !isEmpty(f, e.values[f.id]));
    if (used && !(await confirmBox(`Delete ${f.label}?`, 'Saved visits have values in this field. They will no longer appear in exports.', 'Delete', true))) return;
    TE.t.fields.splice(i, 1);
    TE.dirty = true;
    renderTE();
    return;
  }
  if (r.id !== 'ok') return;
  const d = r.el;
  const ty = $('#feType', d).value;
  const nf = { id: f.id, label: $('#feLabel', d).value.trim(), type: ty };
  if (['text', 'number', 'dropdown', 'longtext', 'scan'].includes(ty) && $('#feReq', d).checked) nf.required = true;
  if (ty === 'text') { if ($('#feCaps', d).checked) nf.caps = true; if ($('#feSug', d).checked) nf.suggest = true; }
  if (ty === 'number') { if ($('#feDec', d).checked) nf.decimals = true; if (!$('#feZero', d).checked) nf.blankZero = false; }
  if (ty === 'dropdown') {
    nf.options = $('#feOpts', d).value.split('\n').map(s => s.trim()).filter(Boolean);
    const st = $('#feStart', d).value;
    if (st === '__last') nf.remember = true;
    else if (st && nf.options.includes(st)) nf.default = st;
  }
  if (ty === 'scan') { nf.rule = $('#feRule', d).value; nf.multi = $('#feMulti', d).checked; }
  if (ty === 'photo') {
    nf.min = Number($('#feMin', d).value); nf.max = Number($('#feMax', d).value);
    nf.quick = [...new Set($('#feQuick', d).value.split('\n').map(x => x.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean))].slice(0, 12);
  }
  if (isNew) TE.t.fields.push(nf); else TE.t.fields[i] = nf;
  TE.dirty = true;
  renderTE();
  if (isNew) { const b = $('#panel .pbody'); if (b) b.scrollTop = b.scrollHeight; }
}

async function saveTE() {
  const t = TE.t;
  t.name = String(t.name || '').trim();
  if (!t.name) { toast('Give the template a name'); $('#teName').focus(); return; }
  t.sheetName = XLSXLite.safeSheetName(String(t.sheetName || '').trim() || t.name);
  if (!exportCols(t).length) { toast('Add at least one field'); return; }
  commit([{ op: 'set', path: `templates/${t.id}`, data: t }].concat(cvTplOps(t)), 'Could not save the template').catch(() => {});
  const i = S.templates.findIndex(x => x.id === t.id);
  if (i >= 0) S.templates[i] = t; else S.templates.push(t);
  const wasNew = TE.isNew;
  if (wasNew) await setMeta('activeTemplateId', t.id);
  TE = null;
  closePanel();
  show(S.view);
  toast(wasNew ? `${t.name} created and in use` : `${t.name} saved`);
}

async function leaveTE() {
  if (TE && TE.dirty && !(await confirmBox('Discard changes?', 'Your changes to this template will be lost.', 'Discard', true))) return;
  TE = null;
  closePanel();
}
async function deleteTE() {
  const t = TE.t;
  if (liveTemplates().length <= 1) { toast('Keep at least one template'); return; }
  const users = S.accounts.filter(a => (a.templateIds || []).includes(t.id));
  if (!(await confirmBox(`Remove ${t.name}?`, `${users.length ? `${users.map(a => a.name).join(', ')} will stop seeing it. ` : ''}Visits made with it are kept and can still be exported. You can bring it back from the Templates tab.`, 'Remove', true))) return;
  const ops = [{ op: 'update', path: `templates/${t.id}`, data: { archived: true } }].concat(cvTplOps(Object.assign({}, tpl(t.id) || t, { archived: true })));
  users.forEach(a => ops.push({ op: 'update', path: `accounts/${a.id}`, data: { templateIds: (a.templateIds || []).filter(x => x !== t.id) } }));
  commit(ops, 'Could not remove the template').catch(() => {});
  const live = S.templates.find(x => x.id === t.id);
  if (live) live.archived = true;
  users.forEach(a => { a.templateIds = (a.templateIds || []).filter(x => x !== t.id); });
  TE = null;
  closePanel();
  show(S.view);
  toast('Template removed');
}
function restoreTemplate(id) {
  const t = S.templates.find(x => x.id === id);
  commit([{ op: 'update', path: `templates/${id}`, data: { archived: false } }].concat(t ? cvTplOps(Object.assign({}, t, { archived: false })) : []), 'Could not bring the template back').catch(() => {});
  if (t) t.archived = false;
  show(S.view);
  toast('Template is back. Give it to helpers on the Team tab.');
}

function shareTE() {
  const t = TE.t;
  const data = { omniTemplate: 1, name: t.name, sheetName: t.sheetName, fields: t.fields };
  const file = new File([JSON.stringify(data, null, 2)], `Template_${slug(t.name) || 'omni'}.json`, { type: 'application/json' });
  shareOrDownload(file);
}
function importTemplate(text) {
  let d;
  try { d = JSON.parse(text); } catch (e) { toast('That file is not a template'); return; }
  if (!d || !d.omniTemplate || !Array.isArray(d.fields)) { toast('That file is not a template'); return; }
  let name = String(d.name || 'Imported');
  while (S.templates.some(t => t.name === name)) name += ' (2)';
  const t = { id: uid('tpl_'), name, sheetName: XLSXLite.safeSheetName(d.sheetName || name), createdAt: Date.now(), fields: d.fields.filter(f => f && f.id && f.label && TYPES[f.type]).map(f => clone(f)) };
  commit([{ op: 'set', path: `templates/${t.id}`, data: t }], 'Could not import the template').catch(() => {});
  S.templates.push(t);
  show('templates');
  toast(`Imported ${t.name}`);
}

/* ---------------- backup ---------------- */
async function backup() {
  toast('Collecting every visit…', { ms: 8000 });
  const out = { omniBackup: 2, version: APP_VERSION, at: Date.now(), templates: S.templates, accounts: S.accounts.map(a => ({ id: a.id, name: a.name, role: a.role, active: a.active !== false, templateIds: a.templateIds || [] })), visits: [] };
  try {
    for (const a of S.accounts) (await Cloud.query(`accounts/${a.id}/visits`)).forEach(r => out.visits.push(Object.assign({ id: r.id }, r.data)));
  } catch (e) { toast('Could not collect every visit. Check the internet connection.'); return; }
  const file = new File([JSON.stringify(out)], `Shelfie_backup_${fileStamp()}.json`, { type: 'application/json' });
  const r = await modal({ title: 'Backup ready', html: `<p>${plural(out.visits.length, 'visit')} from ${plural(S.accounts.length, 'account')}, and ${plural(S.templates.length, 'template')}.</p>`, buttons: [{ id: 'cancel', label: 'Close' }, { id: 'ok', label: 'Save backup file', primary: true }] });
  if (r.id === 'ok') shareFiles([file]);
}

const fixJobDefault = t => {
  const f = (t.fields || []).find(x => x.id === 'f_job' && x.type === 'dropdown');
  if (f && (f.options || []).includes('Scheduled') && !f.default) { delete f.remember; f.default = 'Scheduled'; }
  return t;
};
// Moves visits saved by the earlier phone-only version into this admin account.
async function importOld(old, force) {
  if (!old || (!force && LS.get('oldImported', false)) || !isAdmin()) return 0;
  const ops = [];
  const have = new Set(S.templates.map(t => t.id));
  const oldT = old.templates || [];
  oldT.forEach(t => { if (!have.has(t.id)) { const c = fixJobDefault(clone(t)); ops.push({ op: 'set', path: `templates/${c.id}`, data: c }); S.templates.push(c); } });
  (old.entries || []).forEach(o => {
    const e = { id: o.id, accountId: myAcc(), templateId: o.templateId, code: o.code || '', values: o.values || {}, createdAt: o.createdAt || Date.now(), updatedAt: o.updatedAt || o.createdAt || Date.now(), day: dayKey(o.createdAt || Date.now()), by: S.uid, adminExportedAt: o.exportedAt || null, selfExportedAt: o.exportedAt || null, adminExportId: o.exportId || null, selfExportId: null, reExport: !!o.reExport };
    ops.push({ op: 'set', path: visitPath(e), data: visitDoc(e) });
    serialOps(e, oldT.find(t => t.id === e.templateId) || tpl(e.templateId), null).forEach(x => ops.push(x));
  });
  (old.exports || []).forEach(x => ops.push({ op: 'set', path: `accounts/${myAcc()}/exports/${x.id}`, data: { by: 'admin', at: x.at, templateId: x.templateId, visitIds: x.entryIds || [], count: x.count || 0, fileName: x.fileName || '' } }));
  const meta = {};
  (old.meta || []).forEach(m => { meta[m.key] = m.value; });
  if (meta.settings && !LS.get('settings', null)) setMeta('settings', meta.settings);
  if (meta.activeTemplateId && !LS.get('activeTemplateId', null)) setMeta('activeTemplateId', meta.activeTemplateId);
  LS.set('oldImported', true);
  S.oldCount = 0;
  if (ops.length) commit(ops, 'Could not move the earlier visits').catch(() => {});
  return (old.entries || []).length;
}
// A backup file saved by the earlier phone-only version (Settings › Save backup file there).
async function importBackupFile(text) {
  let d = null;
  try { d = JSON.parse(text); } catch (e) { /* not JSON */ }
  if (!d || d.omniBackup !== 1 || !Array.isArray(d.entries)) { toast('That isn’t an Omni Data backup file'); return; }
  const have = new Set(S.entries.map(e => e.id));
  const fresh = d.entries.filter(e => !have.has(e.id));
  if (!fresh.length && (d.templates || []).every(t => S.templates.some(x => x.id === t.id))) { toast('Everything in that backup is already here'); return; }
  if (!(await confirmBox('Import this backup?', `Adds ${plural(fresh.length, 'visit')} to your admin account${(d.templates || []).length ? ', plus any templates that aren’t here yet' : ''}. Visits already here are left as they are.`, 'Import'))) return;
  const n = await importOld({ templates: d.templates || [], entries: fresh, exports: d.exports || [] }, true);
  toast(`Imported ${plural(n, 'visit')}`);
  show(S.view);
}
async function checkOldLocal() {
  if (!isAdmin() || LS.get('oldImported', false)) return;
  const old = await OldLocal.read();
  S.oldCount = old ? (old.entries || []).length : 0;
  if (!S.oldCount) LS.set('oldImported', true);
  scheduleRender();
}

/* ---------------- events ---------------- */
const ACTIONS = {
  new: () => {
    const d = loadDraft();
    if (d && tpl(d.templateId) && !tpl(d.templateId).archived) return openEntry(null, d);
    openEntry(null);
  },
  resume: () => { const d = loadDraft(); if (d) openEntry(null, d); },
  edit: el => openEntry(el.dataset.id),
  more: () => { S.limit += 300; renderVisitList(); },
  'pick-tpl': () => pickTemplate(),
  'pick-person': () => pickPerson(),
  'tip-done': () => { try { localStorage.setItem('shelfie.tipDone', '1'); } catch (e) { /* ignore */ } VIEWS.visits(); },
  install: () => { if (S.installEvt) { S.installEvt.prompt(); S.installEvt = null; } },
  'form-save': () => saveEntry(),
  'form-cancel': () => leaveForm(),
  'form-delete': () => deleteEntry(),
  scan: el => openScanner(el.dataset.fid),
  'view-photo': el => viewPhoto(el.dataset.fid, Number(el.dataset.i)),
  qcap: el => pickCaption(el),
  'toggle-done': () => { const st = settings(); st.hideDone = !st.hideDone; setMeta('settings', st); S.limit = 150; VIEWS.visits(); },
  'del-photo': async el => { if (await confirmBox('Delete this photo?', 'It is removed from this visit when you save.', 'Delete', true)) removePhoto(el.dataset.fid, Number(el.dataset.i)); },
  'type-scan': el => typeScan(el.dataset.fid),
  unscan: async el => {
    const fid = el.dataset.fid, i = Number(el.dataset.i);
    const list = asArr(F.values[fid]).slice();
    if (!(await confirmBox('Remove this range?', list[i], 'Remove', true))) return;
    list.splice(i, 1);
    F.values[fid] = list; F.dirty = true; saveDraft();
    renderScanField(fid);
  },
  gps: () => gpsChipTap(),
  dt: el => editDateTime(el.dataset.fid),
  'ex-tab': el => { S.exTab = el.dataset.tab; VIEWS.export(); },
  'go-bill': () => { S.exTab = 'bill'; show('export'); window.scrollTo(0, 0); },
  'pay-to': el => { S.payTo = el.dataset.to || null; $('#payTo').value = S.payTo || ''; payRefresh(); },
  'bill-span': el => { S.bx = el.dataset.k === 'last' ? monthSpan(1) : { from: monthSpan(0).from, to: dayKey(Date.now()) }; $('#bxF').value = S.bx.from; $('#bxT').value = S.bx.to; readBill(); },
  'bill-make': el => makeBill(el.dataset.from ? { from: el.dataset.from, to: el.dataset.to } : null),
  'bill-late': () => makeBill(null, billGaps().late.map(u => ({ id: u.id, accountId: u.accountId }))),
  'bill-mark': () => markBilled(),
  'bill-skip': () => editSkip(),
  'bill-drop': () => { LS.set('billFile', null); VIEWS.export(); },
  'reshare-run': el => reshareRun(el.dataset.id),
  'del-export': el => deleteExport(el.dataset.id),
  'del-bill': el => deleteBill(el.dataset.id),
  'export-all': () => doAdminExport(adminGroups(S.payTo), false, true),
  'export-all-dl': () => doAdminExport(adminGroups(S.payTo), true, true),
  'export-one': el => doAdminExport(adminGroups(S.payTo).filter(g => g.acc.id === el.dataset.acc && g.t.id === el.dataset.tid), false),
  reshare: el => reshare(el.dataset.id),
  'edit-tpl': el => openTemplateEditor(tpl(el.dataset.id), false),
  'new-tpl': () => newTemplate(),
  'import-tpl': () => { S.fileMode = 'template'; $('#fileIn').value = ''; $('#fileIn').click(); },
  'restore-tpl': el => restoreTemplate(el.dataset.id),
  'wipe-tpl': el => wipeTemplate(el.dataset.id),
  'free-space': () => freeSpace(),
  'te-cancel': () => leaveTE(),
  'te-save': () => saveTE(),
  'te-field': el => editField(Number(el.dataset.i)),
  'te-add': () => editField(null),
  'te-up': el => moveField(Number(el.dataset.i), -1),
  'te-down': el => moveField(Number(el.dataset.i), 1),
  'te-use': async () => {
    const id = TE.t.id;
    if (TE.dirty) await saveTE(); else { TE = null; closePanel(); }
    if (S.templates.some(t => t.id === id)) { await setMeta('activeTemplateId', id); S.search = ''; show('visits'); toast(`Now using ${tpl(id).name}`); }
  },
  'te-dup': () => { const t = clone(TE.t); t.id = uid('tpl_'); t.name = `Copy of ${t.name}`; t.sheetName = XLSXLite.safeSheetName(t.name); t.createdAt = Date.now(); delete t.archived; openTemplateEditor(t, true); },
  'te-share': () => shareTE(),
  'te-delete': () => deleteTE(),
  'add-helper': () => addHelper(),
  'open-acc': el => openAccount(el.dataset.id),
  'ae-cancel': () => leaveAE(),
  'ae-save': () => saveAE(),
  'copy-link': () => { readAE(); copyText(joinLink(AE.a.joinCode), 'Link copied'); },
  'share-link': () => { readAE(); shareLink(AE.a.name, joinLink(AE.a.joinCode)); },
  'new-link': () => newLink(),
  'remove-dev': el => removeDevice(el.dataset.id),
  'toggle-acc': () => toggleAccount(),
  'add-client': () => addClient(),
  'view-fields': el => { readAE(); chooseFields(el.dataset.tid); },
  'client-export': () => clientExport(),
  'delete-acc': () => deleteHelper(),
  'toggle-off': () => { S.showOff = !S.showOff; VIEWS.team(); },
  backup: () => backup(),
  'import-backup': () => { S.fileMode = 'oldbackup'; $('#fileIn').value = ''; $('#fileIn').click(); },
  'import-old': async () => { const n = await importOld(await OldLocal.read()); toast(n ? `Moved ${plural(n, 'visit')} into Shelfie` : 'Nothing to move'); show(S.view); },
  join: () => joinWith($('#joinCode') ? $('#joinCode').value : ''),
  'paste-code': async () => {
    try { const t = await navigator.clipboard.readText(); const m = String(t).match(/join=([A-Za-z0-9-]+)/); $('#joinCode').value = fmtCode(m ? m[1] : t); }
    catch (e) { toast('Press and hold the box, then tap Paste'); $('#joinCode').focus(); }
  },
  'copy-code': el => copyText(fmtCode(el.dataset.code), 'Code copied'),
  'join-here': el => { S.joinHere = true; screenJoinForm(el.dataset.code); },
  claim: () => claimAdmin(),
  'show-join': () => screenJoinForm(''),
  reload: () => location.reload(),
  check: async () => {
    const out = $('#chk');
    out.innerHTML = '<p>Checking…</p>';
    const files = ['barcode-detector.js', 'zxing_reader.wasm', 'quagga.min.js', 'zxing-js.min.js', 'app.js', 'xlsx.js', 'icon-180.png'];
    const st = await Promise.all(files.map(fileStatus));
    let engine;
    try { await getDetector('serial'); engine = ENGINE.name || 'Working'; } catch (e) { engine = 'Not working. ' + scannerProblem(); }
    const cam = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? 'available' : (window.isSecureContext ? 'not available in this browser' : 'needs the https:// link');
    if (!$('#chk')) return;
    out.innerHTML = `<p style="margin-top:12px"><b>Scanner:</b> ${esc(engine)}<br><b>Camera:</b> ${esc(cam)}<br><b>Address:</b> ${esc(location.protocol + '//' + location.host + location.pathname)}</p>
      <ul class="hist">${files.map((f, i) => `<li><div><b>${esc(f)}</b><span>${esc(st[i] === 'ok' ? 'found' : st[i])}</span></div></li>`).join('')}</ul>
      ${ENGINE.problems.length ? `<p class="muted">${esc(ENGINE.problems.join(' · '))}</p>` : ''}`;
  }
};

const LOCKED_ACTS = new Set(['form-save', 'scan', 'type-scan', 'unscan', 'del-photo', 'qcap', 'gps', 'dt']);
function bind() {
  document.addEventListener('click', e => {
    const tab = e.target.closest('#tabs button');
    if (tab) { show(tab.dataset.view); window.scrollTo(0, 0); return; }
    if (e.target.closest('[data-pguard]') && !e.target.matches('input[data-photo]')) { photoGuard(e); return; }
    const a = e.target.closest('[data-act]');
    if (!a || a.disabled) return;
    if (F && F.locked && LOCKED_ACTS.has(a.dataset.act)) return; // exported visit: view only
    const fn = ACTIONS[a.dataset.act];
    if (fn) fn(a, e);
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'q') { S.search = e.target.value; S.limit = 150; renderVisitList(); return; }
    if (e.target.dataset && e.target.dataset.cap) return onCapInput(e.target);
    if (e.target.closest('#form')) return onFormInput(e);
    if (e.target.closest('#teForm')) return onTEInput(e);
  });
  document.addEventListener('change', e => {
    if (e.target.closest && e.target.closest('#cxForm')) { readCX(); return; }
    if (e.target.dataset && e.target.dataset.vtpl) { readAE(); renderAE(); return; }
    if (e.target.id === 'payTo') { S.payTo = e.target.value || null; payRefresh(); return; }
    if (e.target.closest && e.target.closest('#bxForm')) { readBill(); return; }
    if (e.target.dataset && e.target.dataset.set) {
      const s = settings();
      s[e.target.dataset.set] = e.target.checked;
      setMeta('settings', s);
      return;
    }
    if (e.target.dataset && e.target.dataset.photo) { onPhotoPicked(e.target); return; }
    if (e.target.dataset && e.target.dataset.cap) { onCapDone(e.target); return; }
    if (e.target.closest('#form') && e.target.tagName === 'SELECT') onFormInput(e);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !e.target.closest || !e.target.closest('#form') || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    if (e.target.dataset.cap) { e.target.blur(); return; } // caption done
    const all = $$('#form [data-fid]').filter(el => el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA');
    const next = all[all.indexOf(e.target) + 1];
    if (next) next.focus(); else e.target.blur();
  });
  $('#fileIn').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    file.text().then(text => {
      if (S.fileMode === 'oldbackup') importBackupFile(text);
      else importTemplate(text);
    });
  });
  ['loadedmetadata', 'resize', 'playing'].forEach(ev => $('#scVideo').addEventListener(ev, () => { SC.fitKey = ''; fitVideo(); }));
  window.addEventListener('resize', () => { if (!$('#scanner').hidden) { SC.fitKey = ''; fitVideo(); } });
  $('#scClose').addEventListener('click', closeScanner);
  $('#scDone').addEventListener('click', closeScanner);
  $('#scType').addEventListener('click', () => typeScan(SC.fid));
  $('#scTorch').addEventListener('click', () => {
    if (!SC.track) return;
    SC.torch = !SC.torch;
    SC.track.applyConstraints({ advanced: [{ torch: SC.torch }] }).catch(() => { SC.torch = false; });
    $('#scTorch').classList.toggle('on', SC.torch);
  });
  $('#scZoom').addEventListener('click', () => {
    if (!SC.track) return;
    SC.zoom = SC.zoom > 1 ? 1 : 2;
    SC.track.applyConstraints({ advanced: [{ zoom: SC.zoom }] }).catch(() => {});
    $('#scZoom').textContent = SC.zoom > 1 ? '1×' : '2×';
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) reportSent(60000);
    if (document.hidden && F && F.isNew && F.dirty) saveDraft(true); // e.g. while the camera app is open
    if ($('#scanner').hidden) return;
    if (document.hidden) { SC.running = false; clearTimeout(SC.timer); stopCamera(); }
    else if (SC.det) { startCamera().then(() => { SC.running = true; scanLoop(); }).catch(() => setScMsg('Camera stopped. Close and tap Scan again.', 'bad')); }
  });
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.view === 'visits' && !panelOpen) VIEWS.visits(); });
}

function registerSW() {
  if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) return;
    toast('Shelfie was updated', { action: 'Reload', onAction: () => location.reload(), ms: 15000 });
  });
}

/* ---------------- shared database: sign-in, joining and live data ---------------- */
// Writes go to this phone's copy at once and to the server when online (up to 450 changes per batch).
function commit(ops, what) {
  const chunks = [];
  for (let i = 0; i < ops.length; i += 450) chunks.push(ops.slice(i, i + 450));
  return chunks.reduce((p, c) => p.then(() => Cloud.batch(c)), Promise.resolve()).catch(err => {
    console.warn(what, err);
    toast(err && err.code === 'permission-denied' ? `${what}: this account isn't allowed to do that` : `${what}. ${shortErr(err)}`);
    scheduleRender();
    throw err;
  });
}
const L = new Map(), VQ = {}, EXQ = {}, TQ = {};
function listen(key, start) {
  stop(key);
  try { L.set(key, start()); } catch (e) { console.warn(key, e); }
}
function stop(key) { const off = L.get(key); if (off) { try { off(); } catch (e) { /* ignore */ } } L.delete(key); }
function stopData() {
  [...L.keys()].forEach(k => { if (k !== 'device' && k !== 'account') stop(k); });
  Object.keys(VQ).forEach(k => delete VQ[k]);
  Object.keys(EXQ).forEach(k => delete EXQ[k]);
  Object.keys(TQ).forEach(k => delete TQ[k]);
  S.entries = []; S.exports = []; S.templates = []; S.devices = []; S.accounts = []; S.peopleDoc = null; S.accountsLive = false; S.bills = []; S.billSkip = null; S.billsLoaded = false; S.rulesOld = null; S.oldUnbilled = null;
  clearTimeout(S.cvTimer); S.cv = null; S.cvLoaded = false; S.cvMine = false; S.cvWaited = false; S.cvDone = new Map();
  S.started = false;
}
const onListenError = err => console.warn('listener', err && err.code, err);
function mergeVisits() {
  const m = new Map();
  Object.values(VQ).forEach(arr => arr.forEach(e => { const p = m.get(e.id); if (!p || (e.updatedAt || 0) >= (p.updatedAt || 0)) m.set(e.id, e); }));
  S.entries = [...m.values()];
  if (isAdmin()) planViews(2000); // client copies of visits from other phones
  scheduleRender();
}
function listenVisits(acc) {
  const cutoff = Date.now() - 31 * 864e5;
  const coll = `accounts/${acc}/visits`;
  const take = key => docs => { VQ[key] = docs.map(d => Object.assign({}, d.data, { id: d.id, accountId: acc, pending: !!d.pending })); mergeVisits(); };
  listen(`v:${acc}:recent`, () => Cloud.listenQuery(coll, [['createdAt', '>=', cutoff]], take(`v:${acc}:recent`), onListenError));
  // Visits still waiting for the admin's export but older than the list above (normally none).
  // Recent waiting visits are already in that list, so they aren't read twice. This needs a
  // database index; until it exists, load every waiting visit as before.
  const oldKey = `v:${acc}:new`, all = () => listen(oldKey, () => Cloud.listenQuery(coll, [['adminExportedAt', '==', null]], take(oldKey), onListenError));
  if (S.noIndex) all();
  else listen(oldKey, () => Cloud.listenQuery(coll, [['adminExportedAt', '==', null], ['createdAt', '<', cutoff]], take(oldKey), err => {
    if (err && err.code === 'failed-precondition') { indexMissing(err); all(); } else onListenError(err);
  }));
  if (!isAdmin()) return; // only the admin exports
  listen(`x:${acc}`, () => Cloud.listenQuery(`accounts/${acc}/exports`, [['by', '==', 'admin']], docs => {
    EXQ[acc] = docs.map(d => Object.assign({}, d.data, { id: d.id, accountId: acc }));
    S.exports = [].concat(...Object.values(EXQ));
    scheduleRender();
  }, onListenError));
}

// The database index for the waiting-visits list doesn't exist yet: remember it (the admin gets a
// button that opens Firebase with the index filled in).
function indexMissing(err) {
  if (S.noIndex) return;
  const m = String((err && err.message) || '').match(/https:\/\/console\.firebase\.google\.com\S+/);
  const cfg = window.OMNI_FIREBASE_CONFIG || {};
  S.noIndex = m ? m[0].replace(/[).,]+$/, '') : `https://console.firebase.google.com/project/${cfg.projectId || ''}/firestore/indexes`;
  scheduleRender();
}
function unlistenVisits(acc) {
  ['recent', 'new'].forEach(k => { stop(`v:${acc}:${k}`); delete VQ[`v:${acc}:${k}`]; });
  stop(`x:${acc}`); delete EXQ[acc];
  S.exports = [].concat(...Object.values(EXQ));
  mergeVisits();
}
function startAdmin() {
  listen('accounts', () => Cloud.listenQuery('accounts', [], (docs, meta) => {
    S.accounts = docs.map(d => Object.assign({}, d.data, { id: d.id })).sort(accSort);
    S.accountsLive = !(meta && meta.fromCache);
    syncPeople();
    const ids = new Set(S.accounts.map(a => a.id));
    S.accounts.forEach(a => { if (a.role !== 'client' && !L.has(`v:${a.id}:recent`)) listenVisits(a.id); });
    [...L.keys()].filter(k => k.startsWith('v:') && k.endsWith(':recent')).map(k => k.split(':')[1]).forEach(id => { if (!ids.has(id)) unlistenVisits(id); });
    if (S.person !== 'all' && !ids.has(S.person)) S.person = 'all';
    if (!S.cleanupTimer) S.cleanupTimer = setTimeout(cleanupExported, 20000);
    scheduleRender();
  }, onListenError));
  listen('people', () => Cloud.listenDoc('config/people', d => { S.peopleDoc = d || { list: [] }; syncPeople(); }, onListenError));
  listen('bills', () => Cloud.listenQuery('bills', [], docs => {
    S.bills = docs.filter(d => d.id !== 'settings').map(d => Object.assign({}, d.data, { id: d.id })); S.billsLoaded = true;
    S.billSkip = (docs.find(d => d.id === 'settings') || {}).data || null; S.rulesOld = Object.assign({}, S.rulesOld, { bills: false });
    scheduleRender();
  }, err => { if (err && err.code === 'permission-denied') { S.rulesOld = Object.assign({}, S.rulesOld, { bills: true }); scheduleRender(); } onListenError(err); }));
  listen('cv', () => Cloud.listenDoc('config/clientViews', onViews, err => { if (err && err.code === 'permission-denied') { S.rulesOld = Object.assign({}, S.rulesOld, { cv: true }); scheduleRender(); } onListenError(err); }));
  listen('devices', () => Cloud.listenQuery('devices', [], docs => { S.devices = docs.map(d => Object.assign({}, d.data, { id: d.id })); scheduleRender(); }, onListenError));
  listen('templates', () => Cloud.listenQuery('templates', [], (docs, meta) => {
    S.templates = docs.map(d => Object.assign({}, d.data, { id: d.id }));
    if (!docs.length) {
      if (!(meta && meta.fromCache)) seedTemplates();
      else setTimeout(async () => { // the phone's copy is empty: ask the server before creating anything
        if (S.templates.length) return;
        try { if (!(await withTimeout(Cloud.query('templates'), 8000)).length) seedTemplates(); } catch (e) { /* offline: try next time */ }
      }, 1500);
    }
    scheduleRender();
  }, onListenError));
}
async function seedTemplates() {
  if (S.seeding || S.templates.length) return;
  S.seeding = true;
  const old = await OldLocal.read();
  if (old && (old.templates || []).length && !LS.get('oldImported', false)) await importOld(old);
  if (!S.templates.length) {
    const d = defaultTemplate();
    commit([{ op: 'set', path: `templates/${d.id}`, data: d }], 'Could not create the first template').catch(() => {});
    S.templates.push(d);
  }
  scheduleRender();
}
function syncHelperTemplates() {
  const ids = (S.me.account && S.me.account.templateIds) || [];
  [...L.keys()].filter(k => k.startsWith('t:')).forEach(k => { const id = k.slice(2); if (!ids.includes(id)) { stop(k); delete TQ[id]; } });
  ids.forEach(id => {
    if (L.has('t:' + id)) return;
    listen('t:' + id, () => Cloud.listenDoc(`templates/${id}`, d => {
      if (d) TQ[id] = Object.assign({}, d, { id }); else delete TQ[id];
      S.templates = Object.values(TQ);
      scheduleRender();
    }, () => { delete TQ[id]; S.templates = Object.values(TQ); scheduleRender(); }));
  });
  S.templates = Object.values(TQ).filter(t => ids.includes(t.id));
}
// Clients can't read account records (they hold join codes), so the admin's phone keeps a
// names-only list for them in config/people.
function syncPeople() {
  if (!isAdmin() || !S.accountsLive || !S.peopleDoc) return;
  const list = S.accounts.filter(a => a.role !== 'client').map(a => ({ id: a.id, name: a.name, role: a.role })).sort((x, y) => (x.id < y.id ? -1 : 1));
  if (JSON.stringify(list) === JSON.stringify(S.peopleDoc.list || [])) return;
  S.peopleDoc = { list };
  commit([{ op: 'set', path: 'config/people', data: { list, updatedAt: Date.now() } }], 'Could not update the name list').catch(() => {});
}
function startClient() {
  listen('people', () => Cloud.listenDoc('config/people', d => {
    S.accounts = ((d && d.list) || []).map(p => ({ id: p.id, name: p.name, role: p.role })).sort(accSort);
    if (S.person !== 'all' && !S.accounts.some(a => a.id === S.person)) S.person = 'all';
    scheduleRender();
  }, onListenError));
  // only this client's own copies, which hold just what the admin chose to show
  const mine = `clientViews/${myAcc()}`;
  listen('templates', () => Cloud.listenQuery(`${mine}/templates`, [], docs => { S.templates = docs.map(d => Object.assign({}, d.data, { id: d.id })); scheduleRender(); }, onListenError));
  listen('v:mine', () => Cloud.listenQuery(`${mine}/visits`, [['createdAt', '>=', Date.now() - 31 * 864e5]], docs => { VQ.mine = docs.map(d => Object.assign({}, d.data, { id: d.id })); mergeVisits(); }, onListenError));
}
function startHelper() {
  S.accounts = [S.me.account];
  listen('cv', () => Cloud.listenDoc('config/clientViews', onViews, onListenError));
  listenVisits(myAcc());
  syncHelperTemplates();
}
function onJoined(dev) {
  if (S.me && S.me.accountId === dev.accountId) { S.me.device = Object.assign({}, dev, { id: S.uid }); return; }
  stopData();
  S.me = { accountId: dev.accountId, device: Object.assign({}, dev, { id: S.uid }), account: null, role: null };
  gate('<h1>Shelfie</h1>', '<p class="empty">Loading…</p>');
  listen('account', () => Cloud.listenDoc(`accounts/${dev.accountId}`, onAccount, err => screenError('This phone could not open its account.', err)));
  if (Date.now() - (dev.lastSeen || 0) > 6 * 3600e3) commit([{ op: 'update', path: `devices/${S.uid}`, data: { lastSeen: Date.now(), name: deviceName() } }], 'Could not update this phone').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
function onAccount(acc) {
  if (!S.me) return;
  if (!acc) { screenError('This account no longer exists. Ask your admin for a new join link.'); return; }
  const roleChanged = S.me.role && S.me.role !== acc.role;
  S.me.account = Object.assign({}, acc, { id: S.me.accountId });
  S.me.role = acc.role;
  if (acc.active === false) {
    stopData();
    gate('<h1>Shelfie</h1><p class="sub">Account switched off</p>', `<div class="card"><h2>${esc(acc.name)} is switched off</h2><p>Your admin has paused this account. Visits already sent are safe. It opens again as soon as your admin switches it back on.</p></div>`);
    return;
  }
  if (!S.started || roleChanged) {
    if (roleChanged) stopData();
    S.started = true;
    if (acc.role === 'admin') { startAdmin(); checkOldLocal(); } else if (acc.role === 'client') startClient(); else startHelper();
    show(S.view || 'visits');
    reportSent(0);
    return;
  }
  if (acc.role === 'admin') { const i = S.accounts.findIndex(a => a.id === S.me.accountId); if (i >= 0) S.accounts[i] = S.me.account; }
  else if (acc.role !== 'client') { S.accounts = [S.me.account]; syncHelperTemplates(); }
  scheduleRender();
}
function onNotJoined() {
  const was = S.me ? (S.me.account ? S.me.account.name : 'its account') : null;
  stop('account');
  stopData();
  S.me = null;
  showJoin(was);
}

/* ---------------- screens before joining ---------------- */
function gate(top, main) { $('#tabs').hidden = true; $('#fab').hidden = true; setTop(top); setMain(main); }
function screenNoConfig() {
  gate('<h1>Shelfie</h1><p class="sub">Not connected to a database yet</p>', `<div class="card"><h2>One setup step left</h2><p>This copy of Shelfie doesn't know which Firebase database to use. Put your Firebase settings into <b>config.js</b> on GitHub, then open Shelfie again.</p></div>`);
}
function screenError(msg, err) {
  if (err) console.warn(msg, err);
  gate('<h1>Shelfie</h1>', `<div class="card"><h2>${esc(msg)}</h2>${err ? `<p class="muted small">${esc(shortErr(err))}</p>` : ''}<div class="row" style="margin-top:12px"><button type="button" class="btn pink" data-act="reload">Try again</button></div></div>`);
}
async function showJoin(removedFrom) {
  const code = codeFromHash() || LS.get('pendingCode', '');
  if (!code) {
    let setup = true;
    try { setup = !!(await withTimeout(Cloud.get('config/setup'), 10000)); } catch (e) { setup = true; }
    if (S.me) return; // joined meanwhile
    if (!setup) return screenClaim();
  }
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (code && ios && !isStandalone() && !S.joinHere) return screenAddToHome(code);
  screenJoinForm(code, removedFrom);
}
function screenAddToHome(code) {
  gate('<h1>Join Shelfie</h1><p class="sub">Two minutes, once</p>', `<div class="card"><h2>Your join code</h2><p class="code">${esc(fmtCode(code))}</p>
      <div class="row"><button type="button" class="btn pink" data-act="copy-code" data-code="${esc(code)}">Copy code</button></div>
      <ol class="steps"><li>Tap <b>Copy code</b> above.</li><li>Tap the <b>Share</b> button in Safari, then <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open <b>Shelfie</b> from your Home Screen and tap <b>Paste</b>, then <b>Join</b>.</li></ol>
      <p class="muted small">iPhone keeps Home Screen apps separate from Safari, which is why the code is pasted inside the app.</p></div>
    <button type="button" class="link" data-act="join-here" data-code="${esc(code)}">Use Shelfie in Safari instead</button>`);
}
function screenJoinForm(code, removedFrom) {
  gate('<h1>Join Shelfie</h1><p class="sub">Use the join link or code from your admin</p>', `${removedFrom ? `<div class="banner"><p>This phone was removed from <b>${esc(removedFrom)}</b>. Join again with the link from your admin.</p></div>` : ''}
    <div class="card"><label class="fld"><span class="lab">Join code</span><input id="joinCode" type="text" value="${esc(code ? fmtCode(code) : '')}" placeholder="XXXX-XXXX-XXXX" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false"></label>
      <div class="row"><button type="button" class="btn ghost" data-act="paste-code">Paste</button><button type="button" class="btn pink" data-act="join">Join</button></div>
      <p class="err" id="joinErr"></p>
      <p class="muted small">The code is in the join link your admin sent you. Pasting the whole link works too.</p></div>`);
}
function screenClaim() {
  gate('<h1>Set up Shelfie</h1><p class="sub">First time only</p>', `<div class="card"><h2>Make this phone the admin</h2><p>Nobody has set up this Shelfie database yet. The first phone or computer to do it becomes the admin, who sees everyone's visits and adds helpers.</p><p class="muted small">Only do this on your own phone or computer.</p>
      <div class="row" style="margin-top:12px"><button type="button" class="btn pink" data-act="claim">Make this the admin</button></div><p class="err" id="claimErr"></p></div>
    <button type="button" class="link" data-act="show-join">I have a join link from my admin</button>`);
}
async function joinWith(raw) {
  const m = String(raw || '').match(/join=([A-Za-z0-9-]+)/);
  const code = normCode(m ? m[1] : raw);
  const err = t => { const e = $('#joinErr'); if (e) e.textContent = t; };
  if (code.length !== 12) { err('A join code has 12 letters and numbers, like ABCD-EFGH-JKLM.'); return; }
  err('Joining…');
  let jc;
  try { jc = await withTimeout(Cloud.get(`joinCodes/${code}`), 12000); } catch (e) { err('Couldn’t check the code. Check the internet connection and try again.'); return; }
  if (!jc) { err('This code doesn’t work. It may have been replaced. Ask your admin for the latest link.'); return; }
  const now = Date.now();
  try {
    await withTimeout(Cloud.batch([
      { op: 'set', path: `devices/${S.uid}`, data: { accountId: jc.accountId, code, name: deviceName(), joinedAt: now, lastSeen: now } },
      { op: 'update', path: `accounts/${jc.accountId}`, data: { deviceCount: { __inc: 1 } } }
    ]), 15000);
  } catch (e) {
    err(e && e.code === 'permission-denied' ? `This link can't add another phone to ${jc.name}. It may already be on the allowed number of phones, or the account is switched off. Ask your admin to remove an old phone.` : 'Couldn’t join. Check the internet connection and try again.');
    return;
  }
  LS.set('pendingCode', '');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}
async function claimAdmin() {
  const err = t => { const e = $('#claimErr'); if (e) e.textContent = t; };
  err('Setting up…');
  const code = newJoinCode(), now = Date.now();
  try {
    await withTimeout(Cloud.batch([
      { op: 'set', path: 'config/setup', data: { claimedBy: S.uid, at: now } },
      { op: 'set', path: 'accounts/admin', data: { name: 'Admin', role: 'admin', maxDevices: 2, deviceCount: 1, active: true, templateIds: [], joinCode: code, createdAt: now } },
      { op: 'set', path: `joinCodes/${code}`, data: { accountId: 'admin', name: 'Admin' } },
      { op: 'set', path: `devices/${S.uid}`, data: { accountId: 'admin', code: 'setup', name: deviceName(), joinedAt: now, lastSeen: now } }
    ]), 15000);
  } catch (e) {
    err(e && e.code === 'permission-denied' ? 'Shelfie has already been set up. Use a join link instead.' : 'Couldn’t set up. Check the internet connection and try again.');
  }
}

let renderTimer = null, renderPending = false;
function scheduleRender() {
  renderPending = true;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(doRender, 60);
}
function doRender() {
  if (!S.me || !S.started) return;
  if (panelOpen || $('#dlg').open) return; // done when the panel or dialog closes
  renderPending = false;
  const act = document.activeElement;
  const y = window.scrollY;
  if (S.view === 'visits' && act && act.id === 'q') { renderVisitsTop(); renderVisitList(); return; }
  if (act && act.closest && act.closest('#main') && /INPUT|TEXTAREA|SELECT/.test(act.tagName)) { renderPending = true; return; }
  show(S.view);
  window.scrollTo(0, y);
}

async function boot() {
  bind();
  S.meta = { activeTemplateId: LS.get('activeTemplateId', null), lastChoice: LS.get('lastChoice', {}), settings: LS.get('settings', {}) };
  const code = codeFromHash();
  if (code) LS.set('pendingCode', code);
  registerSW();
  const cfg = window.OMNI_FIREBASE_CONFIG;
  if (!cfg && Cloud.kind !== 'mock') return screenNoConfig();
  gate('<h1>Shelfie</h1>', '<p class="empty">Connecting…</p>');
  try { await Cloud.init(cfg); } catch (e) { return screenError('Shelfie could not start its database.', e); }
  try { S.uid = await Cloud.signIn(); } catch (e) { return screenError(navigator.onLine ? 'Shelfie could not sign this phone in.' : 'Connect to the internet the first time you open Shelfie.', e); }
  listen('device', () => Cloud.listenDoc(`devices/${S.uid}`, dev => (dev ? onJoined(dev) : onNotJoined()), err => screenError('Shelfie could not check this phone.', err)));
  window.addEventListener('online', () => { scheduleRender(); reportSent(0); planViews(3000); });
  window.addEventListener('offline', scheduleRender);
  window.addEventListener('hashchange', () => { const c = codeFromHash(); if (c && !S.me) { LS.set('pendingCode', c); showJoin(null); } });
}

window.OMNI = { S, version: APP_VERSION };
boot();
