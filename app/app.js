/* E-Invoicing Planner 2027
   1 Buyer-supplier mapping (editable, flagged)   2 Projection (audit 2025/2026 + VAT file, % change)
   3 Invoice planning (VAT / BL export / HK-HK; suggestions are not final until confirmed)
   4 Reconciliation (projected vs invoiced vs settled in bank) and credit-period reminders */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  // ================================================================ state
  const defaultSettings = () => ({
    year: 2027, vatRate: 0.05, margin: 0.02, saleCredit: 60, purchaseCredit: 60, spread: 0.2,
    avgInvoice: { VAT: 500000, BL: 1500000, HK: 1000000 }, repeat: { UAE: 7, HK: 4 }, weekend: [0, 6],
    mix: { VAT: 50, BL: 25, HK: 25 }, leadDays: 5, cashGap: 5, hkShare: 0.3, blShare: 5, blDays: 14, chainGap: 2, chainIn: 'outside', chainV: 1, chainUnit: 85, chainStep: 5,
    // keeping the plan on projection after every change; planned invoices not confirmed missDays business days after their
    // date count as missed; a finished quarter's shortfall (or excess) is carried into the rest of the year
    autoBal: true, missDays: 5, minPlan: 100000, carry: true, autoHold: {}, planned: {},
  });
  const emptyState = () => ({
    // own key names, so data saved by the earlier tracker (companies, invoices, settings, ...) is never overwritten
    groupCos: [], partyMap: [], productList: [], projection27: { pct: 0, cos: {} }, invPlan: [], bankSettled: [], registers: [], plannerSettings: defaultSettings(),
    vatReg: [], bankAccts: [],
    // details e-invoices need for each party (address, city, country, TRN, TIN, Peppol ID), by party name
    partyInfo: {},
    // product list workbook: VAT treatment of each product (tax) and the products each company deals in (deals)
    prodBook: { tax: {}, deals: {}, file: '', at: '' },
    // real bills of lading as they come in, each put on a BL the plan asked for (its trades carry bill: the BL's id)
    bills: [],
  });
  let state = emptyState();
  // raising this number empties all planner data once ("start over"); 3 = fresh start of 23-Dec-2026
  const DATA_EPOCH = 3;
  const VERSION = window.APP_VERSION || 'dev';
  let newVersion = null;   // set when the server has a newer version than this open page
  async function checkVersion() {
    if (Store.mode !== 'server') return;
    try { const t = await (await fetch('/version.js?t=' + Date.now(), { cache: 'no-store' })).text(); const m = t.match(/APP_VERSION\s*=\s*'([^']+)'/); if (m && m[1] !== VERSION && m[1] !== newVersion) { newVersion = m[1]; render(); } } catch (e) { /* offline */ }
  }

  // ================================================================ storage: browser (IndexedDB) or the shared server
  const DB = {
    open() { return new Promise((res, rej) => { const r = indexedDB.open('einv-planner', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async get(k) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); }); },
    async set(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
  };
  // Each top-level key is saved separately with a version, so a save made on an out-of-date copy is refused.
  const Store = {
    mode: 'local', csrf: '', user: '', admin: false, versions: {}, saved: {}, busy: false, again: false, retry: null,
    async detect() {
      try {
        const r = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' });
        if (r.status === 401) { location.href = '/login?next=/'; return 'redirect'; }
        const j = r.ok ? await r.json() : null;
        if (j && j.app === 'einvoicing-tracker') Object.assign(this, { mode: 'server', csrf: j.csrf, user: j.user, admin: j.admin });
      } catch (e) { /* no server: local mode */ }
      return this.mode;
    },
    okKey: (k) => /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k),
    async fetchKeys(keys) {
      const r = await fetch('/api/state' + (keys ? '?keys=' + keys.join(',') : ''), { cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 401) { location.href = '/login?next=/'; throw new Error('signed out'); }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return (await r.json()).keys;
    },
    apply(keys) { Object.entries(keys).forEach(([k, x]) => { state[k] = x.value; this.saved[k] = JSON.stringify(x.value); this.versions[k] = x.version; }); },
    async load() {
      if (this.mode !== 'server') return DB.get('state');
      const keys = await this.fetchKeys(); const s = {};
      Object.entries(keys).forEach(([k, x]) => { s[k] = x.value; this.saved[k] = JSON.stringify(x.value); this.versions[k] = x.version; });
      return Object.keys(s).length ? s : null;
    },
    dirtyKeys() {
      const out = [];
      new Set([...Object.keys(state), ...Object.keys(this.saved)]).forEach((k) => {
        if (!this.okKey(k)) return;
        const cur = state[k] === undefined ? undefined : JSON.stringify(state[k]);
        if (cur !== this.saved[k]) out.push([k, cur]);
      });
      return out;
    },
    async push() {
      if (this.busy) { this.again = true; return; }
      const dirty = this.dirtyKeys(); if (!dirty.length) { setSaveStatus('Saved'); return; }
      const changes = {}; dirty.forEach(([k, cur]) => { changes[k] = { base: this.versions[k] || 0, value: cur === undefined ? null : state[k] }; });
      this.busy = true; setSaveStatus('Saving…');
      try {
        const r = await fetch('/api/state', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf }, body: JSON.stringify({ changes }) });
        if (r.status === 401) { location.href = '/login?next=/'; return; }
        if (r.status === 409) {
          const j = await r.json(); const who = [...new Set(Object.values(j.keys).map((x) => x.by))].join(', ') || 'someone';
          this.apply(j.keys);
          j.conflicts.filter((k) => !j.keys[k]).forEach((k) => { delete this.saved[k]; this.versions[k] = 0; });
          fixState(); render();
          toast(`${who} changed the same data a moment ago. Their version is now on screen; please redo your last change.`);
          setSaveStatus('Saved');
        } else if (r.ok) {
          const j = await r.json();
          dirty.forEach(([k, cur]) => { if (cur === undefined) { delete this.saved[k]; delete this.versions[k]; } else { this.saved[k] = cur; this.versions[k] = j.versions[k]; } });
          setSaveStatus('Saved');
        } else throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
      } catch (e) {
        setSaveStatus('Not saved', true); toast('Could not save to the server: ' + e.message + '. Trying again in 10 seconds.');
        clearTimeout(this.retry); this.retry = setTimeout(() => this.push(), 10000);
      } finally { this.busy = false; }
      if (this.again) { this.again = false; this.push(); }
    },
    async poll() {
      if (this.mode !== 'server' || this.busy || document.hidden) return;
      try {
        const r = await fetch('/api/state/versions', { cache: 'no-store', credentials: 'same-origin' });
        if (r.status === 401) { location.href = '/login?next=/'; return; }
        const v = await r.json(); const dirty = new Set(this.dirtyKeys().map((x) => x[0]));
        const newer = Object.keys(v).filter((k) => v[k] > (this.versions[k] || 0) && !dirty.has(k));
        if (!newer.length) return;
        const a = document.activeElement; if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;
        this.apply(await this.fetchKeys(newer)); fixState(); render();
      } catch (e) { /* offline for a moment */ }
    },
  };
  let saveTimer = null, saveStatus = ['Saved', false];
  function setSaveStatus(t, bad) { saveStatus = [t, !!bad]; const el = document.getElementById('save-status'); if (el) { el.textContent = t; el.style.color = bad ? '#ff9b8f' : ''; } }
  function save() {
    cqCache = null;
    let kf = 0;
    try { syncLinks(); kf = kindFixed; } catch (e) { console.error('group links', e); }
    try {
      // the plan back on projection, and the group sides of what that changed (a few rounds at most)
      let made = { added: 0, trimmed: 0, merged: 0, cos: new Set() };
      const t0 = Date.now();
      for (let k = 0; k < 12 && Date.now() - t0 < 4000; k++) { const r = keepOnProjection(); if (!r.changed) break; made.merged += r.merged || 0; made.added += r.added; made.trimmed += r.trimmed; r.cos.forEach((c) => made.cos.add(c)); syncLinks(); }
      const kNote = kf ? `${kf} group-company invoice${kf > 1 ? 's' : ''} on the way to a BL export made BL invoices (no VAT). ` : '';
      if (kNote && !made.cos.size) { autoNote = kNote; setTimeout(() => { if (autoNote) toast(''); }, 0); }
      if (made.cos.size) {
        autoNote = kNote + (made.merged ? `${made.merged} planned invoice${made.merged > 1 ? 's' : ''} below the smallest planned invoice (AED ${fmt(+state.plannerSettings.minPlan || 0)}) put onto bigger ones. ` : '') + `Plan kept on projection: ${[made.added ? `AED ${fmt(made.added)} planned again` : '', made.trimmed ? `AED ${fmt(made.trimmed)} taken off later planned invoices` : ''].filter(Boolean).join(', ')} (${[...made.cos].map((c) => short(coName(c))).slice(0, 4).join(', ')}${made.cos.size > 4 ? ' …' : ''}).`;
        setTimeout(() => { if (autoNote) toast(''); }, 0);
      }
    } catch (e) { console.error('keep on projection', e); }
    clearTimeout(saveTimer);
    if (Store.mode === 'server') { setSaveStatus('Saving…'); saveTimer = setTimeout(() => Store.push(), 600); return; }
    saveTimer = setTimeout(() => DB.set('state', state).catch((e) => toast('Could not save: ' + e.message)), 200);
  }
  window.addEventListener('beforeunload', (e) => { if (Store.mode === 'server' && (Store.busy || Store.dirtyKeys().length)) { e.preventDefault(); e.returnValue = ''; } });
  function fixState() {
    const e = emptyState();
    Object.keys(e).forEach((k) => { if (state[k] == null || (Array.isArray(e[k]) && !Array.isArray(state[k]))) state[k] = e[k]; });
    const d = defaultSettings(), oldChains = !state.plannerSettings || state.plannerSettings.chainV !== 1;
    state.plannerSettings = Object.assign(d, state.plannerSettings || {});
    state.plannerSettings.avgInvoice = Object.assign(defaultSettings().avgInvoice, state.plannerSettings.avgInvoice || {});
    state.plannerSettings.repeat = Object.assign(defaultSettings().repeat, state.plannerSettings.repeat || {});
    state.plannerSettings.mix = Object.assign(defaultSettings().mix, state.plannerSettings.mix || {});
    // 28-Dec-2026: chains of 5, goods coming in from outside the UAE and leaving the same way (both can be changed)
    if (oldChains) Object.assign(state.plannerSettings, { blShare: 5, chainIn: 'outside', chainV: 1 });
    let old = false; (state.invPlan || []).forEach((i) => { if (!i.purchaseDate || !i.collectBy || !i.payBy) { schedule(i); old = true; } });
    if (old) (state.groupCos || []).forEach((c) => respace(c.id));
    state.prodBook = Object.assign({ tax: {}, deals: {}, file: '', at: '' }, state.prodBook || {});
    state.projection27 = Object.assign({ pct: 0, cos: {} }, state.projection27 || {});
    state.projection27.cos = state.projection27.cos || {};
  }

  // ================================================================ helpers
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 0) => (n == null || !isFinite(n) ? '–' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const fmtM = (n) => { if (n == null || !isFinite(n)) return '–'; const a = Math.abs(n); if (a >= 1e9) return (n / 1e9).toFixed(2) + 'bn'; if (a >= 1e6) return (n / 1e6).toFixed(2) + 'm'; if (a >= 1e3) return (n / 1e3).toFixed(0) + 'k'; return fmt(n); };
  const pct = (x, d = 1) => (x == null || !isFinite(x) ? '–' : (x * 100).toFixed(d) + '%');
  const num = (v) => { if (v == null || v === '') return null; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[, ]/g, '')); return isFinite(n) ? n : null; };
  const r2 = (n) => Math.round(n * 100) / 100;
  const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dLabel = (iso) => (iso ? `${iso.slice(8)} ${MN[+iso.slice(5, 7) - 1]} ${iso.slice(2, 4)}` : '–');
  const isoUTC = (d) => d.toISOString().slice(0, 10);
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + (+n || 0)); return isoUTC(d); };
  const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
  const now = new Date(); const TODAY = isoUTC(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  let autoNote = '';
  function toast(msg) { if (autoNote) { msg = String(msg) + ' ' + autoNote; autoNote = ''; } const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), Math.max(4000, String(msg).length * 50)); }
  const DROP = new Set(['LLC', 'LIMITED', 'LTD', 'CO', 'PVT', 'L', 'C']);
  const FIX = { TRADIN: 'TRADING' };
  // a name's words, upper case, without LLC / Ltd / Co; a plural S is dropped ("Metals" = "Metal")
  const nwords = (s) => String(s || '').toUpperCase().replace(/&/g, ' AND ').replace(/\(VAT\)/g, ' ').trim().replace(/\s*-\s*D\d?\s*$/, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).map((t) => FIX[t] || (t.length > 4 && /[^S]S$/.test(t) ? t.slice(0, -1) : t)).join(' ').split(' ').filter((t) => t && !DROP.has(t)).join(' ');
  // names are compared with spaces ignored, so "Blue Sky" = "Bluesky"
  const nkey = (s) => nwords(s).replace(/ /g, '');
  // a branch ("X Br of Y") is the same legal entity (same TRN) as Y
  const ewords = (s) => { const k = nwords(s); const m = k.match(/\bBR OF (.+)$/); return m ? m[1] : k; };
  const ekCache = new Map();
  const ekey = (s) => { const k = String(s == null ? '' : s); let v = ekCache.get(k); if (v === undefined) { v = ewords(k).replace(/ /g, ''); if (ekCache.size > 20000) ekCache.clear(); ekCache.set(k, v); } return v; };
  const coById = (id) => state.groupCos.find((c) => c.id === id);
  const coName = (id) => (coById(id) || {}).name || '–';
  const short = (n) => String(n || '').replace(/ General Trading| Trading| LLC| L\.L\.C|-FZ| FZE/g, '').trim();
  const isGroup = (party) => state.groupCos.some((c) => ekey(c.name) === ekey(party));
  const SV = (d, w = 1.7) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const I = {
    map: SV('<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8 7.5l3 8M16 7.5l-3 8M8.5 6h7"/>'),
    chart: SV('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    doc: SV('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>'),
    bank: SV('<path d="M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18"/>'),
    users: SV('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M15.5 4.8a3.4 3.4 0 010 6.4M18 14.8c2 .7 3.2 2.5 3.5 5.2"/>'),
    shield: SV('<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>'),
    card: SV('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/>'),
    clock: SV('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
    sun: SV('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    moon: SV('<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>'),
    lock: SV('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 018 0V11"/>', 2),
    unlock: SV('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 017.6-1.8"/>', 2),
    shuffle: SV('<path d="M3 7h3.5c4 0 6 10 10.5 10H21M3 17h3.5c1.6 0 2.8-1.6 3.8-3.6M13.6 9.6C14.6 8 15.7 7 17 7h4M18 4l3 3-3 3M18 14l3 3-3 3"/>', 1.9),
    check: SV('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 2.4),
    x: SV('<path d="M6 6l12 12M18 6L6 18"/>', 2.2),
    plus: SV('<path d="M12 5v14M5 12h14"/>', 2.2),
    up: SV('<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>'),
    down: SV('<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>'),
    alert: SV('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.01"/>', 1.9),
    info: SV('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>', 1.9),
    xc: SV('<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>', 1.9),
    ship: SV('<path d="M3 16l1.8 4h14.4l1.8-4z"/><path d="M5.5 16v-5h13v5M8.5 11V7h7v4M12 3.5V7"/>'),
    logo: SV('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 14l2 2 4-4"/>', 2),
  };
  const CH = { VAT: 'VAT invoices', BL: 'BL invoices (export)', HK: 'HK to HK' };
  const CHS = ['VAT', 'BL', 'HK'];
  const REG = ['UAE', 'HK', 'Other', 'Unknown'];
  const ROLE = { B: 'Buyer', S: 'Supplier' };

  // ================================================================ files
  async function readSheets(file, only) {
    const buf = await file.arrayBuffer();
    let opts = { cellDates: true, dense: true };
    if (only) { const names = XLSX.read(buf, { bookSheets: true }).SheetNames.filter((n) => only.test(n)); if (!names.length) return {}; opts = Object.assign(opts, { sheets: names }); }
    const wb = XLSX.read(buf, opts);
    const out = {}; wb.SheetNames.filter((n) => wb.Sheets[n] && (!only || only.test(n))).forEach((n) => { out[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null, blankrows: false }); });
    return out;
  }
  function pickFile(accept) { return new Promise((res) => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = () => res(i.files[0]); i.click(); }); }
  // find a header row containing all the wanted columns (each a list of accepted names, matched loosely)
  function findTable(rows, want) {
    const lc = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const h = rows[i].map(lc), idx = {};
      let ok = true;
      Object.entries(want).forEach(([k, names]) => {
        const j = h.findIndex((x) => names.some((n) => x === n || x.startsWith(n)));
        if (j < 0 && !names.optional) ok = false; idx[k] = j;
      });
      if (ok) return { idx, body: rows.slice(i + 1) };
    }
    return null;
  }
  const opt = (a) => Object.assign(a, { optional: true });
  function toISO(v) {
    if (v instanceof Date) return isoUTC(new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate())));
    if (typeof v === 'number') return isoUTC(new Date(Date.UTC(1899, 11, 30) + v * 864e5));
    const s = String(v || '').trim(); let m;
    if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
    if ((m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/))) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    if ((m = s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3})[A-Za-z]*[\s\-](\d{2,4})/))) { const mo = MN.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()) + 1; if (mo) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}`; } }
    return null;
  }
  // every export: styled tables with a filter on every column, frozen header, dates and amounts formatted
  function exportXlsx(name, sheets) {
    const B = XL.book(name), isD = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    sheets.forEach(([title, header, rows]) => {
      const types = header.map((_, c) => {
        const vs = rows.map((r) => r[c]).filter((v) => v != null && v !== '');
        if (!vs.length) return '';
        if (vs.every(isD)) return 'd';
        if (vs.every((v) => typeof v === 'number')) return vs.some((v) => !Number.isInteger(v)) ? 'm' : 'i';
        return '';
      });
      const cols = header.map((h, c) => Math.min(48, Math.max(10, String(h).length * 0.9 + 4, ...rows.slice(0, 400).map((r) => (types[c] === 'd' ? 12 : String(r[c] == null ? '' : r[c]).length + 3)))));
      xlTable(B, title, { title, sub: `${name}  |  exported ${dLabel(TODAY)}`, footer: name, cols, head: header, types, rows: rows.map((r) => header.map((_, c) => r[c])),
        align: types.map((t) => (t === 'm' || t === 'i' ? 'r' : t === 'd' ? 'c' : '')), cellStyle: (c) => (c === 0 ? { color: XS.NAVY } : null) });
    });
    B.save(`${name} ${TODAY}.xlsx`);
  }
  // ================================================================ styled Excel files
  // SheetJS's free edition cannot save formatting, so styled workbooks are written here as plain SpreadsheetML in a
  // zip (stored, not compressed). Every table gets a filter on all its columns, a frozen header and print setup.
  const XL = (() => {
    const crcT = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
    const crc = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    // deflate where the browser can (CompressionStream), else store
    const deflate = async (d) => { try { return new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); } catch (e) { return null; } };
    async function zip(files) {
      const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
      for (const [name, text] of files) {
        const nm = enc.encode(name), raw = enc.encode(text), c = crc(raw), z = typeof CompressionStream === 'function' ? await deflate(raw) : null, d = z || raw;
        const head = [...u16(20), ...u16(0x0800), ...u16(z ? 8 : 0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(d.length), ...u32(raw.length), ...u16(nm.length)];
        const loc = new Uint8Array([...u32(0x04034b50), ...head, ...u16(0)]);
        parts.push(loc, nm, d);
        cen.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...head, ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nm);
        off += loc.length + nm.length + d.length;
      }
      const cl = cen.reduce((a, b) => a + b.length, 0);
      return new Blob([...parts, ...cen, new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cl), ...u32(off), ...u16(0)])],
        { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    }
    const xesc = (v) => String(v).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const colL = (n) => { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
    const ref = (r, c) => colL(c) + (r + 1);
    const serial = (d) => { const [y, m, dd] = d.split('-').map(Number); return (Date.UTC(y, m - 1, dd) - Date.UTC(1899, 11, 30)) / 86400000; };
    const FONT = 'Calibri';
    function book(title) {
      const fonts = [`<font><sz val="10"/><color rgb="FF1F2937"/><name val="${FONT}"/><family val="2"/></font>`];
      const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
      const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'], fmts = [], xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
      const idx = (arr, x) => { let i = arr.indexOf(x); if (i < 0) { arr.push(x); i = arr.length - 1; } return i; };
      const cache = new Map(), sheets = [];
      const style = (s) => {
        if (!s) return 0; const k = JSON.stringify(s); if (cache.has(k)) return cache.get(k);
        const f = idx(fonts, `<font>${s.b ? '<b/>' : ''}${s.i ? '<i/>' : ''}<sz val="${s.sz || 10}"/><color rgb="FF${s.color || '1F2937'}"/><name val="${FONT}"/><family val="2"/></font>`);
        const fi = s.fill ? idx(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
        const side = (n) => (s[n] ? `<${n} style="${s[n][0]}"><color rgb="FF${s[n][1]}"/></${n}>` : `<${n}/>`);
        const bo = s.top || s.bottom || s.left || s.right ? idx(borders, `<border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border>`) : 0;
        const nf = !s.fmt ? 0 : ({ '#,##0': 3, '#,##0.00': 4, '0%': 9 })[s.fmt] || 164 + idx(fmts, s.fmt);
        const al = `<alignment vertical="${s.v || 'center'}"${s.h ? ` horizontal="${s.h}"` : ''}${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}/>`;
        xfs.push(`<xf numFmtId="${nf}" fontId="${f}" fillId="${fi}" borderId="${bo}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${al}</xf>`);
        cache.set(k, xfs.length - 1); return xfs.length - 1;
      };
      function sheet(name, o = {}) {
        const rows = new Map(), merges = [];
        const row = (r) => { if (!rows.has(r)) rows.set(r, { cells: new Map() }); return rows.get(r); };
        const sh = { name: name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), o, rows, merges,
          put(r, c, v, s) { row(r).cells.set(c, { v, s: style(s) }); return sh; },
          ht(r, h) { row(r).ht = h; return sh; },
          merge(r1, c1, r2, c2) { merges.push(`${ref(r1, c1)}:${ref(r2, c2)}`); return sh; } };
        sheets.push(sh); return sh;
      }
      const cellXml = (r, c, x) => {
        const a = ` r="${ref(r, c)}"${x.s ? ` s="${x.s}"` : ''}`, v = x.v;
        if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return `<c${a}/>`;
        if (typeof v === 'object' && v.f) return `<c${a}><f>${xesc(v.f)}</f>${typeof v.v === 'number' && isFinite(v.v) ? `<v>${v.v}</v>` : ''}</c>`;
        if (typeof v === 'object' && v.d) return `<c${a}><v>${serial(v.d)}</v></c>`;
        if (typeof v === 'number') return `<c${a}><v>${v}</v></c>`;
        return `<c${a} t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
      };
      const sheetXml = (sh, k) => {
        const o = sh.o, rs = [...sh.rows.keys()].sort((a, b) => a - b);
        let maxC = (o.cols || []).length - 1; sh.rows.forEach((r) => r.cells.forEach((_, c) => (maxC = Math.max(maxC, c))));
        const fz = o.freeze ? `<pane${o.freeze[1] ? ` xSplit="${o.freeze[1]}"` : ''} ySplit="${o.freeze[0]}" topLeftCell="${ref(o.freeze[0], o.freeze[1] || 0)}" activePane="${o.freeze[1] ? 'bottomRight' : 'bottomLeft'}" state="frozen"/>` : '';
        const foot = `&amp;L&amp;8${xesc(o.footer || title)}&amp;R&amp;8Page &amp;P of &amp;N`;
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr>${o.tab ? `<tabColor rgb="FF${o.tab}"/>` : ''}<pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${ref(Math.max(0, rs[rs.length - 1] || 0), Math.max(0, maxC))}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"${k === 0 ? ' tabSelected="1"' : ''} zoomScale="${o.zoom || 110}">${fz}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18" customHeight="1"/>
${o.cols && o.cols.length ? `<cols>${o.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : ''}
<sheetData>${rs.map((r) => { const R = sh.rows.get(r); return `<row r="${r + 1}"${R.ht ? ` ht="${R.ht}" customHeight="1"` : ''}>${[...R.cells.keys()].sort((a, b) => a - b).map((c) => cellXml(r, c, R.cells.get(c))).join('')}</row>`; }).join('')}</sheetData>
${o.filter ? `<autoFilter ref="${o.filter}"/>` : ''}${sh.merges.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}
<pageMargins left="0.4" right="0.4" top="0.55" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${o.portrait ? 'portrait' : 'landscape'}" fitToWidth="1" fitToHeight="0"/>
<headerFooter><oddFooter>${foot}</oddFooter></headerFooter></worksheet>`;
      };
      async function save(file) {
        const names = sheets.map((s) => `'${s.name.replace(/'/g, "''")}'`);
        const dn = sheets.map((s, k) => (s.o.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${k}" hidden="1">${xesc(names[k])}!${s.o.filter.split(':').map((x) => x.replace(/([A-Z]+)(\d+)/, '$$$1$$$2')).join(':')}</definedName>` : '')
          + (s.o.printRow != null ? `<definedName name="_xlnm.Print_Titles" localSheetId="${k}">${xesc(names[k])}!$${s.o.printRow + 1}:$${s.o.printRow + 1}</definedName>` : '')).join('');
        const W = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
        const files = [
          ['[Content_Types].xml', `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, k) => `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
          ['_rels/.rels', `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
          ['docProps/core.xml', `${X}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xesc(title)}</dc:title><dc:creator>E-Invoicing Planner</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`],
          ['xl/workbook.xml', `${X}<workbook ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, k) => `<sheet name="${xesc(s.name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets>${dn ? `<definedNames>${dn}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
          ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
          ['xl/styles.xml', `${X}<styleSheet ${W}>${fmts.length ? `<numFmts count="${fmts.length}">${fmts.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xesc(f)}"/>`).join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
          ...sheets.map((s, k) => [`xl/worksheets/sheet${k + 1}.xml`, sheetXml(s, k)]),
        ];
        const url = URL.createObjectURL(await zip(files)), a = document.createElement('a');
        a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
      return { style, sheet, save, ref, colL };
    }
    return { book, ref, colL };
  })();

  // house style for exported workbooks
  const XS = (() => {
    const NAVY = '1B2B48', GOLD = 'B08D57', MUTED = '6B7280', LINE = 'DADFE6', BAND = 'F5F7FA', TINT = 'EDF1F7';
    const cell = (band, x = {}) => Object.assign({ bottom: ['hair', LINE] }, band ? { fill: BAND } : {}, x);
    return { NAVY, GOLD, MUTED, LINE, BAND, TINT, GREEN: '1E7B4F', AMBER: 'A15C00', cell,
      title: { b: 1, sz: 20, color: NAVY }, sub: { sz: 10, color: MUTED }, small: { sz: 9, color: MUTED, i: 1 },
      rule: { bottom: ['medium', GOLD] },
      head: (h) => ({ b: 1, color: 'FFFFFF', fill: NAVY, wrap: 1, h: h || 'left', bottom: ['medium', GOLD] }),
      total: (x = {}) => Object.assign({ b: 1, fill: TINT, color: NAVY, top: ['thin', NAVY], bottom: ['double', NAVY] }, x),
      DATE: 'dd mmm yyyy', MONEY: '#,##0.00', INT: '#,##0' };
  })();
  // a titled table with a filter on every column: title, subtitle, header row (frozen), rows, optional total row
  function xlTable(B, name, o) {
    const sh = B.sheet(name, { tab: o.tab || XS.GOLD, cols: o.cols, footer: o.footer, portrait: o.portrait });
    sh.put(0, 0, o.title, XS.title).ht(0, 34);
    sh.put(1, 0, o.sub || '', XS.sub).ht(1, 18);
    for (let c = 0; c < o.head.length; c++) sh.put(2, c, null, XS.rule);
    sh.ht(2, 6);
    const H = 3;
    o.head.forEach((h, c) => sh.put(H, c, h, XS.head(o.align && o.align[c] === 'r' ? 'right' : o.align && o.align[c] === 'c' ? 'center' : 'left')));
    sh.ht(H, o.headHt || 32);
    o.rows.forEach((r, k) => {
      const band = k % 2 === 1, extra = o.rowStyle ? o.rowStyle(k, r) : null;
      r.forEach((v, c) => {
        const t = o.types ? o.types[c] : '', x = {};
        if (t === 'd') x.fmt = XS.DATE; if (t === 'm') x.fmt = XS.MONEY; if (t === 'i') x.fmt = XS.INT; if (t === 'p') x.fmt = '0%';
        if (t === 'd' || t === 'c') x.h = 'center'; if (t === 'm' || t === 'i' || t === 'p') x.h = 'right';
        if (o.cellStyle) Object.assign(x, o.cellStyle(c, v, r, k) || {});
        if (extra) Object.assign(x, extra);
        sh.put(H + 1 + k, c, t === 'd' && v ? { d: v } : v, XS.cell(band, x));
      });
    });
    const last = H + o.rows.length;
    if (o.total) {
      const T = last + 1;
      o.head.forEach((_, c) => {
        const t = o.types ? o.types[c] : '', col = XL.colL(c);
        let v = null;
        if (c === 0) v = o.total.label || 'Total';
        else if (o.total.sum && o.total.sum.includes(c)) v = { f: `SUBTOTAL(109,${col}${H + 2}:${col}${last + 1})`, v: o.rows.reduce((a, r) => a + (+r[c] || 0), 0) };
        else if (o.total.count === c) v = { f: `SUBTOTAL(103,${col}${H + 2}:${col}${last + 1})`, v: o.rows.length };
        else if (o.total.f && o.total.f[c]) v = o.total.f[c](T + 1);
        sh.put(T, c, v, XS.total({ fmt: o.total.count === c ? '#,##0" rows"' : t === 'm' ? XS.MONEY : t === 'i' ? XS.INT : t === 'p' ? '0%' : undefined, h: c === 0 ? 'left' : 'right' }));
      });
      sh.ht(T, 22);
    }
    sh.o.filter = `${XL.ref(H, 0)}:${XL.ref(Math.max(last, H + 1), o.head.length - 1)}`;
    sh.o.freeze = [H + 1, o.freezeCol || 0];
    sh.o.printRow = H;
    return sh;
  }
  // invoice workbook: Summary, Invoices (from → to, as on screen), Invoice detail, By week
  // the invoice book of the period chosen at the top, or (wk = a Monday) of that one week: the weekly register, sent
  // on Friday for the week after
  function exportInvoiceBook(oneWk, note, tag) {
    const range = oneWk ? [oneWk, addDays(oneWk, 6)] : periodRange(ui.period), cosL = scopeCos(), cos = new Set(cosL.map((c) => c.id)), label = oneWk ? `Week of ${dLabel(oneWk)}` : periodLabel(ui.period);
    const KIND = { VAT: 'VAT invoice', BL: 'Export (BL)', HK: 'HK to HK' }, scope = cosL.length === 1 ? cosL[0].name : `${cosL.length} companies`;
    const span = `${dLabel(range[0])} – ${dLabel(range[1])}`, made = `Prepared ${dLabel(TODAY)} by E-Invoicing Planner v${window.APP_VERSION || ''}`;
    const lines = [];
    state.invPlan.forEach((i) => {
      if (!cos.has(i.co)) return;
      if (i.supplier && i.purchaseDate && inRange(i.purchaseDate, range)) lines.push({ i, d: i.purchaseDate, buy: true, from: i.supplier, to: coName(i.co), rate: i.rate != null && i.rate !== '' ? r2(i.rate * (1 - marginOf(i.co))) : null, net: +i.costNet || 0, vat: +i.costVat || 0, amt: +i.costGross || 0, basis: buyTaxOf(i), trade: i.costVat ? 'Purchase incl. VAT' : 'Purchase, no VAT' });
      if (inRange(i.date, range)) lines.push({ i, d: i.date, buy: false, from: coName(i.co), to: i.buyer, rate: i.rate, net: +i.net || 0, vat: +i.vat || 0, amt: +i.gross || 0, basis: taxOf(i), trade: kindOf(i) });
    });
    lines.sort((a, b) => coName(a.i.co).localeCompare(coName(b.i.co)) || a.d.localeCompare(b.d) || (a.buy === b.buy ? 0 : a.buy ? -1 : 1));
    const sales = state.invPlan.filter((i) => cos.has(i.co) && inRange(i.date, range)).sort((a, b) => coName(a.co).localeCompare(coName(b.co)) || a.date.localeCompare(b.date));
    const target = (c) => (allocOk(c.id) ? (oneWk ? weekTarget(c.id, oneWk) : projFor(c.id, null, ui.period) || 0) : 0);
    const T0 = oneWk ? (note ? 'Weekly invoice register, approved' : 'Weekly invoice register, draft') : 'Invoice plan', B = XL.book(`${T0}, ${label}`), st = (s) => ({ Confirmed: { b: 1, color: XS.GREEN }, Planned: { color: XS.AMBER, i: 1 } })[s];
    const status = (i) => (i.status === 'confirmed' ? 'Confirmed' : isMissed(i) ? 'Missed' : 'Planned');

    // ---- Summary: headline figures, then one row per company
    const per = cosL.map((c) => {
      const L = lines.filter((l) => l.i.co === c.id), P = L.filter((l) => l.buy), Sx = L.filter((l) => !l.buy), t = target(c), net = Sx.reduce((a, l) => a + l.net, 0);
      return [c.name, P.length, r2(P.reduce((a, l) => a + l.amt, 0)), Sx.length, r2(Sx.reduce((a, l) => a + l.amt, 0)), r2(net), r2(t), t ? net / t : null, Sx.filter((l) => l.i.status === 'confirmed').length, Sx.filter((l) => l.i.status !== 'confirmed').length];
    }).filter((r) => r[1] || r[3] || r[6]);
    const sum = (k) => per.reduce((a, r) => a + (+r[k] || 0), 0);
    const sh = B.sheet('Summary', { tab: XS.NAVY, cols: [58, 12, 20, 12, 20, 20, 20, 12, 12, 12], footer: `${T0}, ${label}`, zoom: 110 });
    sh.put(0, 0, T0, XS.title).ht(0, 38);
    sh.put(1, 0, `${label}, ${span}  |  ${scope}`, { sz: 11, color: XS.NAVY });
    sh.put(2, 0, note ? `${note}  |  ${made}` : made, XS.small);
    for (let c = 0; c < 10; c++) sh.put(3, c, null, XS.rule); sh.ht(3, 6);
    // headline tiles
    const tiles = [[0, 0, 'Sales (AED, before VAT)', sum(5), XS.INT], [1, 2, 'Purchases (AED, incl. VAT)', sum(2), XS.INT], [3, 4, 'Sales (AED, incl. VAT)', sum(4), XS.INT], [5, 6, 'Projection (AED, before VAT)', sum(6), XS.INT], [7, 9, 'Of projection covered', sum(6) ? sum(5) / sum(6) : 0, '0%']];
    tiles.forEach(([a, b, l, v, f]) => {
      for (let c = a; c <= b; c++) { sh.put(5, c, null, { fill: XS.TINT, top: ['medium', XS.NAVY] }); sh.put(6, c, null, { fill: XS.TINT }); sh.put(7, c, null, { fill: XS.TINT }); }
      sh.put(5, a, l, { fill: XS.TINT, top: ['medium', XS.NAVY], sz: 9, color: XS.MUTED, indent: 1, v: 'bottom' });
      sh.put(6, a, v, { fill: XS.TINT, b: 1, sz: 16, color: XS.NAVY, fmt: f, h: 'left', indent: 1 });
      if (b > a) { sh.merge(5, a, 5, b); sh.merge(6, a, 6, b); sh.merge(7, a, 7, b); }
    });
    sh.put(7, 0, `${sum(1)} purchases and ${sum(3)} sales`, { fill: XS.TINT, sz: 9, color: XS.MUTED, indent: 1, v: 'top' });
    sh.put(7, 7, `${sum(8)} confirmed, ${sum(9)} planned`, { fill: XS.TINT, sz: 9, color: XS.MUTED, indent: 1, v: 'top' });
    sh.ht(5, 22).ht(6, 30).ht(7, 20);
    sh.put(9, 0, 'By company', { b: 1, sz: 13, color: XS.NAVY }).ht(9, 26);
    const H = 10, hd = ['Company', 'Purchases', 'Purchase value (AED, incl. VAT)', 'Sales', 'Sales value (AED, incl. VAT)', 'Sales (AED, before VAT)', 'Projection (AED, before VAT)', 'Covered', 'Confirmed sales', 'Planned sales'];
    const ty = ['', 'i', 'm', 'i', 'm', 'm', 'm', 'p', 'i', 'i'];
    hd.forEach((h, c) => sh.put(H, c, h, XS.head(c ? 'right' : 'left'))); sh.ht(H, 34);
    per.forEach((r, k) => r.forEach((v, c) => sh.put(H + 1 + k, c, v, XS.cell(k % 2, { fmt: ty[c] === 'm' ? XS.MONEY : ty[c] === 'i' ? XS.INT : ty[c] === 'p' ? '0%' : undefined, h: c ? 'right' : 'left', b: c === 0 ? 1 : 0, color: c === 0 ? XS.NAVY : c === 7 && v != null && v < 0.995 ? XS.AMBER : undefined }))));
    const L1 = H + 1 + per.length, a1 = H + 2;
    hd.forEach((_, c) => {
      const col = XL.colL(c), f = c === 0 ? 'Total' : c === 7 ? { f: `IF(G${L1 + 1}=0,"",F${L1 + 1}/G${L1 + 1})`, v: sum(6) ? sum(5) / sum(6) : 0 } : { f: `SUBTOTAL(109,${col}${a1}:${col}${L1})`, v: sum(c) };
      sh.put(L1, c, f, XS.total({ fmt: ty[c] === 'm' ? XS.MONEY : ty[c] === 'i' ? XS.INT : ty[c] === 'p' ? '0%' : undefined, h: c ? 'right' : 'left' }));
    });
    sh.ht(L1, 22);
    sh.o.filter = `A${H + 1}:${XL.colL(hd.length - 1)}${Math.max(L1, H + 2)}`; sh.o.freeze = [H + 1, 0]; sh.o.printRow = H;

    // ---- Invoices: every purchase and sale, from → to
    const wk = (d) => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
    let prevCo = null;
    xlTable(B, 'Invoices', { title: 'Invoices', sub: `${label}, ${span}  |  ${scope}  |  purchases and sales, as they are to be raised`, footer: `Invoices, ${label}`, freezeCol: 0,
      cols: [13, 13, 44, 11, 44, 44, 40, 11, 8, 15, 17, 15, 18, 15, 12, 14, 20],
      head: ['Week of', 'Date', 'Company', 'Type', 'Invoice from', 'Invoice to', 'Product', 'Qty', 'Unit', 'Rate (AED)', 'Before VAT (AED)', 'VAT (AED)', 'Amount (AED)', 'Kind', 'Status', 'Invoice no', 'Trade'],
      align: ['c', 'c', '', 'c', '', '', '', 'r', 'c', 'r', 'r', 'r', 'r', '', 'c', '', ''],
      types: ['d', 'd', '', 'c', '', '', '', 'i', 'c', 'm', 'm', 'm', 'm', '', 'c', '', ''],
      rows: lines.map((l) => [wk(l.d), l.d, coName(l.i.co), l.buy ? 'Purchase' : 'Sale', l.from, l.to, itemName(l.i.product || ''), l.i.productId && l.i.qty != null ? +l.i.qty : '', l.i.productId ? l.i.unit || '' : '', l.i.productId && l.rate != null ? +l.rate : '', r2(l.net), r2(l.vat), r2(l.amt), l.basis, status(l.i), l.buy ? '' : l.i.invNo || '', l.trade]),
      rowStyle: (k, r) => { const top = prevCo !== null && prevCo !== r[2] ? { top: ['thin', XS.NAVY] } : null; prevCo = r[2]; return top; },
      cellStyle: (c, v) => (c === 3 ? (v === 'Sale' ? { b: 1, color: XS.NAVY } : { color: XS.MUTED }) : c === 14 ? st(v) : c === 12 ? { b: 1 } : c === 2 ? { color: XS.NAVY } : c === 7 || c === 8 || c === 16 ? { color: XS.MUTED } : null),
      total: { label: 'Total, rows shown', count: 3, sum: [10, 11, 12] } });

    // ---- Invoice detail: one row per invoice with both sides, credit and cash dates
    xlTable(B, 'Invoice detail', { title: 'Invoice detail', sub: `${label}, ${span}  |  ${scope}  |  one row per invoice: sale, its purchase, collection and payment dates`, footer: `Invoice detail, ${label}`, freezeCol: 1,
      cols: [12, 44, 13, 16, 13, 44, 44, 40, 8, 11, 15, 17, 15, 17, 10, 13, 13, 17, 15, 17, 13, 13, 20],
      head: ['Status', 'Company', 'Kind', 'Invoice no', 'Sale date', 'Buyer', 'Supplier', 'Product', 'Unit', 'Qty', 'Rate (AED)', 'Sale before VAT', 'Sale VAT', 'Sale amount', 'Credit days', 'Collect by', 'Purchase date', 'Purchase before VAT', 'Purchase VAT', 'Purchase amount', 'Pay by', 'Purchase kind', 'Trade'],
      align: ['c', '', '', '', 'c', '', '', '', 'c', 'r', 'r', 'r', 'r', 'r', 'r', 'c', 'c', 'r', 'r', 'r', 'c', '', ''],
      types: ['c', '', '', '', 'd', '', '', '', 'c', 'i', 'm', 'm', 'm', 'm', 'i', 'd', 'd', 'm', 'm', 'm', 'd', '', ''],
      rows: sales.map((i) => [status(i), coName(i.co), taxOf(i), i.invNo || '', i.date, i.buyer, i.supplier || '', itemName(i.product || ''), i.productId ? i.unit || '' : '', i.productId && i.qty != null ? +i.qty : '', i.productId && i.rate != null && i.rate !== '' ? +i.rate : '', r2(+i.net || 0), r2(+i.vat || 0), r2(+i.gross || 0), +i.creditDays || '', i.collectBy || '', i.purchaseDate || '', r2(+i.costNet || 0), r2(+i.costVat || 0), r2(+i.costGross || 0), i.payBy || '', i.supplier ? buyTaxOf(i) : '', kindOf(i)]),
      cellStyle: (c, v) => (c === 0 ? st(v) : c === 1 ? { color: XS.NAVY } : c === 13 || c === 19 ? { b: 1 } : c === 8 || c === 22 ? { color: XS.MUTED } : null),
      total: { label: 'Total, rows shown', count: 3, sum: [11, 12, 13, 17, 18, 19] } });

    // ---- E-invoicing: one row per sale invoice with everything the e-invoice carries: seller and buyer details (Party
    // details tab), the item (one name per product), amounts and tax, and the shipment of a BL invoice (its real BL when
    // it is in, else the planned one)
    {
      const pool = new Map(); blPools(range).forEach((b) => b.trades.forEach((t) => pool.set(t.id, b)));
      const ein = sales.filter((i) => inRange(i.date, range)).map((i) => {
        const se = partyOf(coName(i.co)), bu = partyOf(i.buyer || ''), b = pool.get(i.id), R = b && b.bill, g1 = partyGaps(se), g2 = partyGaps(bu);
        const miss = [...g2.miss.map((m) => 'buyer ' + m), ...g2.bad.map((m) => 'buyer ' + m), ...g1.miss.map((m) => 'seller ' + m), ...g1.bad.map((m) => 'seller ' + m)];
        if (!i.buyer) miss.push('buyer'); if (i.channel === 'BL' && !R) miss.push('real BL not in yet');
        const hasQ = i.productId && i.qty != null && i.qty !== '' && i.rate != null && i.rate !== '';
        return [status(i), i.invNo || '', i.date, i.collectBy || '', se.name, se.trn, se.tin, [se.address, se.city].filter(Boolean).join(', '), bu.name, bu.address, bu.city, bu.country, bu.trn, bu.tin, bu.peppol,
          itemName(i.product || ''), i.productId ? i.unit || '' : '', hasQ ? +i.qty : '', hasQ ? +i.rate : '', r2(+i.net || 0), +i.vat ? state.plannerSettings.vatRate : 0, r2(+i.vat || 0), r2(+i.gross || 0), taxOf(i), kindOf(i), 'AED',
          b ? b.no : '', b ? (R ? 'Real BL' : `Planned, needed by ${dLabel(b.date)}`) : '', R ? R.date : '', R ? R.vessel || '' : '', R ? R.voyage || '' : '', R ? R.pol || '' : '', R ? R.pod || '' : '', R ? R.delivery || '' : '', R ? R.incoterms || '' : '',
          R ? R.shipper || '' : '', R ? R.consignee || '' : '', R ? R.notify || '' : '', R ? R.containers || '' : '', R ? R.packages || '' : '', R && num(R.weight) != null ? num(R.weight) : '', R ? R.hs || '' : '', miss.join('; ')];
      });
      const nMiss = ein.filter((r) => r[r.length - 1]).length;
      xlTable(B, 'E-invoicing', { title: 'E-invoicing data', sub: `${label}, ${span}  |  ${scope}  |  one row per sale invoice: seller, buyer, item, amounts, tax and shipment  |  ${nMiss ? `${nMiss} invoices still miss something (last column)` : 'every invoice has its details'}  |  party details: Party details tab; item names: Products & rates`, footer: `E-invoicing, ${label}`, freezeCol: 2,
        cols: [12, 16, 13, 13, 40, 18, 13, 40, 40, 40, 16, 16, 18, 13, 22, 40, 8, 10, 14, 17, 8, 14, 17, 16, 18, 8, 16, 26, 13, 22, 12, 22, 22, 22, 11, 36, 36, 30, 22, 12, 14, 12, 50],
        head: ['Status', 'Invoice no', 'Invoice date', 'Due date', 'Seller', 'Seller TRN', 'Seller TIN', 'Seller address', 'Buyer', 'Buyer address', 'Buyer city', 'Buyer country', 'Buyer TRN', 'Buyer TIN', 'Buyer Peppol ID',
          'Item name', 'Unit', 'Qty', 'Unit price (AED)', 'Amount before VAT', 'VAT rate', 'VAT (AED)', 'Total (AED)', 'Tax treatment', 'Kind', 'Currency',
          'BL no', 'BL', 'BL date (shipped on board)', 'Vessel', 'Voyage', 'Port of loading', 'Port of discharge', 'Place of delivery', 'Incoterms', 'Shipper', 'Consignee', 'Notify party', 'Containers', 'Packages', 'Gross weight (KG)', 'HS code', 'Missing for e-invoicing'],
        align: ['c', '', 'c', 'c', '', '', '', '', '', '', '', '', '', '', '', '', 'c', 'r', 'r', 'r', 'r', 'r', 'r', '', '', 'c', '', '', 'c', '', '', '', '', '', 'c', '', '', '', '', '', 'r', '', ''],
        types: ['c', '', 'd', 'd', '', '', '', '', '', '', '', '', '', '', '', '', 'c', 'i', 'm', 'm', 'p', 'm', 'm', '', '', 'c', '', '', 'd', '', '', '', '', '', 'c', '', '', '', '', '', 'i', '', ''],
        rows: ein,
        cellStyle: (c, v) => (c === 0 ? st(v) : c === 4 || c === 8 ? { color: XS.NAVY } : c === 22 ? { b: 1 } : c === 26 ? { b: 1, color: XS.NAVY } : c === 42 && v ? { color: XS.AMBER } : null),
        total: { label: 'Total, rows shown', count: 1, sum: [19, 21, 22] } });
    }

    // ---- Bills of lading
    const BLn = blNeeds(cosL, range, null), PS = state.plannerSettings;
    const blRule = `Export (BL) trades only (HK to HK needs no BL); chains of up to ${PS.blShare} group companies on one BL (same goods and quantity; ${PS.chainIn === 'outside' ? 'the first buys from outside the UAE, ' : ''}each sells to the next, the last ${PS.chainIn === 'outside' ? 'sends them out the way they came in' : 'exports'}); the BL is needed by the first company's purchase; cost = what the goods cost the first company, AED before VAT`;
    xlTable(B, 'BLs needed', { title: 'Bills of lading needed', sub: `${label}, ${span}  |  ${scope}  |  ${BLn.T.trades} trades need ${BLn.T.n} BLs  |  ${blRule}`, footer: `BLs needed, ${label}`,
      cols: [12, 13, 40, 90, 40, 12, 9, 20],
      head: ['BL', 'Needed by', 'Taken out by', 'Flow (company: bought from, sold to)', 'Goods', 'Quantity', 'Trades', 'Cost (AED)'],
      align: ['', '', '', '', '', 'r', 'r', 'r'], types: ['', 'd', '', '', '', 'i', 'i', 'm'],
      rows: BLn.bls.map((b) => { const f = b.trades[0]; return [b.no, b.date, coName(b.co), b.trades.map((t) => `${short(coName(t.co))}${t.invNo ? ' ' + t.invNo : ''}: bought ${t.purchaseDate || t.date} from ${short(t.supplier)}, sold ${t.date} to ${short(t.buyer)}`).join('  >  '), itemName(f.product || ''), f.qty != null && f.qty !== '' ? +f.qty : '', b.trades.length, r2(b.cost)]; }),
      cellStyle: (c) => (c === 0 ? { b: 1, color: XS.NAVY } : c === 7 ? { b: 1 } : null),
      total: { label: 'Total', count: 1, sum: [6, 7] } });
    xlTable(B, 'BLs by company', { title: 'Bills of lading by company', sub: `${label}, ${span}  |  ${scope}  |  ${blRule}`, footer: `BLs by company, ${label}`,
      cols: [58, 16, 24, 18, 22],
      head: ['Company', 'Export trades', "On another company's BL", 'BLs it takes out', 'BL cost (AED)'],
      align: ['', 'r', 'r', 'r', 'r'], types: ['', 'i', 'i', 'i', 'm'],
      rows: BLn.rows.map((r) => [r.c.name, r.trades, r.borrowed, r.n, r2(r.cost)]),
      cellStyle: (c) => (c === 0 ? { b: 1, color: XS.NAVY } : c >= 3 ? { b: 1 } : null),
      total: { label: 'Total', sum: [1, 2, 3, 4] } });

    // ---- By week
    const weeks = weeksOf(range), wT = weeks.map(() => 0);
    cosL.forEach((c) => { if (!allocOk(c.id)) return; if (oneWk) wT[0] += weekTarget(c.id, oneWk); else weeklySalesTargets(c.id, ui.period).forEach((v, k) => (wT[k] += v)); });
    const wrows = weeks.map(([a, b], k) => {
      const W = lines.filter((l) => l.d >= a && l.d <= b), P = W.filter((l) => l.buy), Sx = W.filter((l) => !l.buy), net = Sx.reduce((x, l) => x + l.net, 0);
      return [`Week ${k + 1}`, a < range[0] ? range[0] : a, b > range[1] ? range[1] : b, P.length, r2(P.reduce((x, l) => x + l.amt, 0)), Sx.length, r2(Sx.reduce((x, l) => x + l.amt, 0)), r2(net), r2(wT[k]), wT[k] ? net / wT[k] : null, W.filter((l) => l.i.status !== 'confirmed').length];
    });
    xlTable(B, 'By week', { title: 'Week by week', sub: `${label}, ${span}  |  ${scope}  |  what to raise each week against the weekly sales target`, footer: `Week by week, ${label}`, portrait: false,
      cols: [12, 14, 14, 12, 20, 12, 20, 20, 20, 12, 14],
      head: ['Week', 'From', 'To', 'Purchases', 'Purchase value (AED, incl. VAT)', 'Sales', 'Sales value (AED, incl. VAT)', 'Sales (AED, before VAT)', 'Sales target (AED, before VAT)', 'Of target', 'Still planned'],
      align: ['', 'c', 'c', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
      types: ['', 'd', 'd', 'i', 'm', 'i', 'm', 'm', 'm', 'p', 'i'],
      rows: wrows,
      cellStyle: (c, v) => (c === 0 ? { b: 1, color: XS.NAVY } : c === 9 && v != null ? { color: v >= 0.995 ? XS.GREEN : XS.AMBER, b: 1 } : c === 8 ? { b: 1 } : null),
      total: { label: 'Total', sum: [3, 4, 5, 6, 7, 8, 10], f: { 9: (R) => ({ f: `IF(I${R}=0,"",H${R}/I${R})`, v: 0 }) } } });

    B.save(oneWk ? `Weekly invoice register ${oneWk} to ${range[1]} ${tag || 'draft'}.xlsx` : `Invoice plan ${label} ${TODAY}.xlsx`);
    toast(`Exported: ${lines.length} invoice lines, ${sales.length} invoices.`);
  }

  function findCompany(text) {
    const k = ekey(text); if (!k) return null;
    const sq = (x) => x.replace(/\bAND\b/g, '').replace(/\s+/g, ''), kq = sq(ewords(text));   // "A B C" = "ABC", "& Recycling" = "Recycling"
    return state.groupCos.find((c) => ekey(c.name) === k) || state.groupCos.find((c) => sq(ewords(c.name)) === kq) || state.groupCos.find((c) => k.length >= 6 && (ekey(c.name).startsWith(k) || k.startsWith(ekey(c.name))));
  }

  // ================================================================ 1. mapping: checks
  let flagCache = null;
  function flags() {
    if (flagCache) return flagCache;
    const list = [], byRow = {}, byCo = {};
    const add = (lvl, co, rows, party, msg) => {
      list.push({ lvl, co, party, msg, rows });
      rows.forEach((id) => (byRow[id] = byRow[id] || []).push({ lvl, msg }));
      const b = (byCo[co] = byCo[co] || { err: 0, warn: 0, info: 0 }); b[lvl]++;
    };
    const rel = {};   // co -> {B: Map(ekey -> rows), S: ...}
    state.groupCos.forEach((c) => (rel[c.id] = { B: new Map(), S: new Map() }));
    state.partyMap.forEach((m) => {
      if (!rel[m.co]) return;
      if (!String(m.party || '').trim()) { add('err', m.co, [m.id], '(blank)', 'Party name is empty'); return; }
      const k = ekey(m.party), mp = rel[m.co][m.role];
      if (!mp.has(k)) mp.set(k, []); mp.get(k).push(m);
    });
    state.groupCos.forEach((c) => {
      const me = ekey(c.name), R = rel[c.id];
      ['B', 'S'].forEach((role) => R[role].forEach((rows, k) => {
        if (k === me) add('err', c.id, rows.map((r) => r.id), rows[0].party, 'Company is mapped to itself');
        if (rows.length > 1) add('err', c.id, rows.map((r) => r.id), rows[0].party, `Listed ${rows.length} times as ${ROLE[role].toLowerCase()}`);
      }));
      R.B.forEach((rows, k) => { if (R.S.has(k)) add('err', c.id, [...rows, ...R.S.get(k)].map((r) => r.id), rows[0].party, 'Same party is both a BUYER and a SUPPLIER of this company'); });
      if (!c.frozen) {
        const fmtNeed = [['B', 'UAE', 5], ['S', 'UAE', 6], ['B', 'HK', 4], ['S', 'HK', 2]];
        const mine = state.partyMap.filter((m) => m.co === c.id);
        fmtNeed.forEach(([role, reg, n]) => { const have = mine.filter((m) => m.role === role && m.region === reg).length; if (have !== n) add('info', c.id, [], '', `${reg} ${ROLE[role].toLowerCase()}s: ${have} (standard format is ${n})`); });
      }
    });
    // two group companies that list each other in the same role trade in both directions
    const cs = state.groupCos;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const a = cs[i], b = cs[j], ka = ekey(a.name), kb = ekey(b.name);
      ['B', 'S'].forEach((role) => {
        if (rel[a.id][role].has(kb) && rel[b.id][role].has(ka)) {
          const rows = [...rel[a.id][role].get(kb), ...rel[b.id][role].get(ka)].map((r) => r.id);
          const msg = role === 'B' ? `${short(a.name)} and ${short(b.name)} list each other as BUYER (each sells to the other)` : `${short(a.name)} and ${short(b.name)} list each other as SUPPLIER (each buys from the other)`;
          add('warn', a.id, rows, b.name, msg); (byCo[b.id] = byCo[b.id] || { err: 0, warn: 0, info: 0 }).warn++;
        }
      });
    }
    // repetition: how many group companies use the same party
    const use = new Map();
    state.partyMap.forEach((m) => { if (!m.party) return; const k = ekey(m.party); if (!use.has(k)) use.set(k, { name: m.party, region: m.region, cos: new Set(), rows: [] }); const u = use.get(k); u.cos.add(m.co); u.rows.push(m.id); });
    use.forEach((u) => {
      const lim = state.plannerSettings.repeat[u.region] || state.plannerSettings.repeat.UAE;
      if (u.cos.size > lim) {
        list.push({ lvl: 'info', co: null, party: u.name, msg: `Used by ${u.cos.size} group companies (limit set: ${lim})`, rows: [] });
        u.rows.forEach((id) => (byRow[id] = byRow[id] || []).push({ lvl: 'info', msg: `Repeated: ${u.cos.size} group companies` }));
      }
    });
    state.partyMap.forEach((m) => { if (m.region === 'Unknown' && m.party) add('info', m.co, [m.id], m.party, 'Region / country not given'); });
    state.partyMap.forEach((m) => { if (m.party && m.co && !partyFits(m.co, m.party)) add('warn', m.co, [m.id], m.party, `${m.role === 'B' ? 'Buys' : 'Sells'} none of this company's products (product list): no invoices with it`); });
    if (state.vatReg.length) state.partyMap.forEach((m) => { if (m.region === 'UAE' && m.party && !vatOk(m.party)) add('info', m.co, [m.id], m.party, (vatOf(m.party) === 'NO' ? 'Not VAT registered' : 'VAT status not given') + ': no invoices allocated'); });
    flagCache = { list, byRow, byCo, use };
    return flagCache;
  }
  const invalidate = () => { flagCache = null; dealsMemo.clear(); dealSets.clear(); cqCache = null; itemMemo = null; };

  // ================================================================ 2. projection
  const QS = ['Q1', 'Q2', 'Q3', 'Q4'];
  function pc(coId) {
    const P = state.projection27.cos;
    if (!P[coId]) P[coId] = { a2025: null, a2026: null, target: null, pct: null, mix: {}, base: { Q1: {}, Q2: {}, Q3: {}, Q4: {} } };
    P[coId].base = P[coId].base || { Q1: {}, Q2: {}, Q3: {}, Q4: {} }; P[coId].mix = P[coId].mix || {};
    return P[coId];
  }
  const pcRead = (coId) => state.projection27.cos[coId] || { base: {} };
  const pctFor = (coId) => { const p = pcRead(coId).pct; return p == null || p === '' ? (+state.projection27.pct || 0) : +p; };
  const baseQ = (coId, q, ch) => +(((pcRead(coId).base || {})[q] || {})[ch] || 0);
  const baseTot = (coId) => QS.reduce((s, q) => s + CHS.reduce((t, ch) => t + baseQ(coId, q, ch), 0), 0);
  const targetFor = (coId) => { const t = num(pcRead(coId).target); return t && t > 0 ? t : null; };
  function mixFor(coId) {
    const m = pcRead(coId).mix || {}, g = state.plannerSettings.mix, r = {};
    CHS.forEach((ch) => (r[ch] = m[ch] != null && m[ch] !== '' ? +m[ch] : +g[ch] || 0));
    const t = CHS.reduce((a, ch) => a + r[ch], 0) || 1; CHS.forEach((ch) => (r[ch] /= t)); return r;
  }
  // Projected 2027 from the projection file wins; it is spread by the VAT file's quarter/channel shape, or by the channel split.
  // Without it: VAT file × (1 + % change).
  // 2027 projection:
  //   VAT (per quarter) = 2026 VAT sales of that quarter (audit file) × (1 + 2027 growth)
  //   revenue 2027      = revenue 2026 × (1 + 2027 growth)
  //   balance           = revenue 2027 − VAT 2027, split HK-HK 30% / BL 70% (setting), evenly over the quarters
  // each company has its own HK to HK share of the sales outside the UAE (BL gets the rest); 30% until set
  const hkDefault = () => { const v = +state.plannerSettings.hkShare; return v >= 0 && v <= 1 ? v : 0.3; };
  const hkShare = (coId) => { const v = coId ? pcRead(coId).hk : null; return v != null && v >= 0 && v <= 1 ? +v : hkDefault(); };
  const growthFor = (coId) => num(pcRead(coId).g27);
  const vat26 = (coId, q) => num(((pcRead(coId).vat26) || {})[q]);
  const hasVat26 = (coId) => QS.some((q) => vat26(coId, q) != null);
  // VAT invoices = the company's VAT % (picked at random, 10–15%) of its 2027 sales, spread over the quarters the way its
  // 2026 VAT sales were (evenly without 2026 figures). A company that is not VAT registered has none.
  const VAT_RANGE = [10, 15], HK_RANGE = [30, 45];
  // VAT treatment of a company's sales (Projection tab): standard, or zero-rated. A zero-rated company only makes
  // zero-rated supplies (exports of goods, exports of services to buyers outside the UAE): it has no VAT invoices and
  // charges 0% on every sale. It may be excepted from VAT registration (then it cannot recover input VAT), so it is
  // planned even when the UAE master data says it is not VAT registered.
  // A services company sells services, not goods: its invoices carry no product or quantity, and its exports are
  // exports of services, which need no bill of lading and are never put in a BL chain.
  const zeroRated = (coId) => pcRead(coId).zr === true || pcRead(coId).svc === true;   // services are exported: zero-rated
  const services = (coId) => pcRead(coId).svc === true;
  const allocOk = (coId) => !state.vatReg.length || vatOk(coName(coId)) || zeroRated(coId);
  const zrParty = (party) => { const c = party && state.groupCos.find((x) => ekey(x.name) === ekey(party)); return !!(c && zeroRated(c.id)); };
  // VAT treatment of the goods, from the product list workbook (UAE VAT rules): zero-rated goods carry 0% VAT; reverse-charge
  // goods (mobile phones, tablets, computers and their parts, metal scrap) sold in the UAE to a VAT-registered buyer for resale
  // carry no VAT on the invoice: the invoice says "reverse charge" and the buyer accounts for the 5% itself
  const goodsTax = (i) => (services(i.co) ? null : prodTax(i.product));
  const rcGoods = (i) => { const t = goodsTax(i); return !!(t && t.rc); };
  const zrGoods = (i) => { const t = goodsTax(i); return !!(t && t.zr); };
  const uaeSupplier = (i) => { if (!i.supplier || (+i.chainPos || 0) > 1) return false; const m = mapRow(i.co, 'S', i.supplier); return !!(m && m.region === 'UAE'); };
  // VAT treatment of a sale: VAT (5%), Reverse charge (no VAT on the invoice, the buyer accounts for it), Zero rated (services,
  // zero-rated goods, or a zero-rated company's VAT sale) or Out of scope (HK to HK and Export (BL): the goods never come into the UAE)
  const taxOf = (i) => (services(i.co) ? 'Zero rated' : i.channel === 'VAT' ? (+i.vat ? 'VAT' : !zeroRated(i.co) && !zrGoods(i) && rcGoods(i) ? 'Reverse charge' : 'Zero rated') : 'Out of scope');
  const buyTaxOf = (i) => (+i.costVat ? 'VAT' : zrParty(i.supplier) ? 'Zero rated' : uaeSupplier(i) && zrGoods(i) ? 'Zero rated' : uaeSupplier(i) && rcGoods(i) ? 'Reverse charge' : 'Out of scope');
  const kindOf = (i) => (services(i.co) ? (i.channel === 'VAT' ? 'Services, UAE buyer' : 'Export of services') : ({ VAT: 'VAT invoice', BL: 'Export (BL)', HK: 'HK to HK' })[i.channel]);
  const vatPct = (coId) => { if (zeroRated(coId) || (state.vatReg.length && !vatOk(coName(coId)))) return 0; const v = num(pcRead(coId).vatPct); return v != null && v >= 0 && v <= 1 ? v : 0.125; };
  const qShape = (coId, q) => { const t = QS.reduce((a, x) => a + Math.max(0, vat26(coId, x) || 0), 0); return t > 0 ? Math.max(0, vat26(coId, q) || 0) / t : 0.25; };
  const vat27 = (coId, q) => rev27(coId) * vatPct(coId) * qShape(coId, q);
  const rev27 = (coId) => { const a = num(pcRead(coId).a2026), g = growthFor(coId); return a && g != null ? a * (1 + g) : 0; };
  // random VAT % and HK to HK % for every company (once; new companies get theirs when they appear)
  const rndPct = ([a, b]) => Math.round((a + Math.random() * (b - a)) * 10) / 1000;
  // each company's own planning settings (Invoice planning, bottom card): GP margin, typical invoice per kind, size
  // variation, default credit days, days bought before sold, days between collection and payment. Picked at random
  // for every company once (GP margin 2–5%); each can be changed. The shared plannerSettings are only a fallback.
  const SET_PICK = {
    margin: () => Math.round((2 + Math.random() * 3) * 10) / 1000,
    spread: () => Math.round(10 + Math.random() * 20) / 100,
    saleCredit: () => pick([30, 45, 60, 75, 90]), purchaseCredit: () => pick([30, 45, 60, 75, 90]),
    leadDays: () => 3 + Math.floor(Math.random() * 5), cashGap: () => 3 + Math.floor(Math.random() * 5),
  };
  const AVG_PICK = { VAT: [300000, 700000, 10000], BL: [1000000, 2000000, 50000], HK: [700000, 1300000, 50000] };
  const randomSet = () => { const o = {}; Object.keys(SET_PICK).forEach((k) => (o[k] = SET_PICK[k]())); o.avg = {}; CHS.forEach((ch) => { const [a, b, st] = AVG_PICK[ch]; o.avg[ch] = Math.round((a + Math.random() * (b - a)) / st) * st; }); return o; };
  function cset(coId) {
    const S = state.plannerSettings, P = (coId && pcRead(coId).set) || {}, A = P.avg || {}, o = {};
    Object.keys(SET_PICK).forEach((k) => (o[k] = P[k] != null && P[k] !== '' ? +P[k] : +S[k]));
    o.avg = {}; CHS.forEach((ch) => (o.avg[ch] = +A[ch] > 0 ? +A[ch] : +S.avgInvoice[ch] || 500000));
    return o;
  }
  const marginOf = (coId) => +cset(coId).margin || 0;
  const leadOf = (coId) => Math.max(0, +cset(coId).leadDays || 0);
  function ensureSets(force) {
    let changed = false;
    state.groupCos.forEach((c) => { const P = pc(c.id); if (force || !P.set) { P.set = randomSet(); changed = true; } });
    return changed;
  }
  function ensureSplits(force) {
    const S = state.plannerSettings, all = force || S.splitV !== 1; let changed = false;
    state.groupCos.forEach((c) => { const P = pc(c.id);
      if (all || P.vatPct == null) { P.vatPct = rndPct(VAT_RANGE); changed = true; }
      if (all || P.hk == null) { P.hk = rndPct(HK_RANGE); changed = true; } });
    if (S.splitV !== 1) { S.splitV = 1; changed = true; }
    return changed;
  }
  const vat27Y = (coId) => QS.reduce((s, q) => s + vat27(coId, q), 0);
  const balance27 = (coId) => Math.max(0, rev27(coId) - vat27Y(coId));
  function projQ(coId, q, ch) {
    if (ch === 'VAT') return vat27(coId, q);
    return (balance27(coId) / 4) * (ch === 'HK' ? hkShare(coId) : 1 - hkShare(coId));
  }
  // periods: 'Y', 'Q1'..'Q4', 'M01'..'M12'
  function periodRange(p) {
    const y = state.plannerSettings.year;
    if (p === 'Y') return [`${y}-01-01`, `${y}-12-31`];
    if (p[0] === 'Q') { const q = +p[1]; const m0 = (q - 1) * 3 + 1; return [`${y}-${String(m0).padStart(2, '0')}-01`, addDays(`${q === 4 ? y + 1 : y}-${String(q === 4 ? 1 : m0 + 3).padStart(2, '0')}-01`, -1)]; }
    const m = +p.slice(1); return [`${y}-${String(m).padStart(2, '0')}-01`, addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1)];
  }
  const periodLabel = (p) => (p === 'Y' ? `Year ${state.plannerSettings.year}` : p[0] === 'Q' ? `${p} ${state.plannerSettings.year}` : `${MN[+p.slice(1) - 1]} ${state.plannerSettings.year}`);
  function projFor(coId, ch, p) {
    const chs = ch ? [ch] : CHS;
    let s = 0;
    chs.forEach((c) => {
      if (p === 'Y') QS.forEach((q) => (s += projQ(coId, q, c)));
      else if (p[0] === 'Q') s += projQ(coId, p, c);
      else s += projQ(coId, 'Q' + Math.ceil(+p.slice(1) / 3), c) / 3;
    });
    return s;
  }

  // ================================================================ 3. invoices
  const inRange = (d, [a, b]) => d >= a && d <= b;
  function mapRow(coId, role, party) { const k = ekey(party); return state.partyMap.find((m) => m.co === coId && m.role === role && ekey(m.party) === k); }
  // ---- VAT registration (UAE master data): only VAT-registered UAE companies are allocated invoices
  function vatRec(name) {
    const L = state.vatReg; if (!L.length || !name) return null;
    const n = nkey(name), e = ekey(name);
    return L.find((v) => nkey(v.name) === n) || L.find((v) => ekey(v.name) === e) || L.find((v) => { const k = nkey(v.name); return Math.min(k.length, n.length) >= 10 && (k.startsWith(n) || n.startsWith(k)); }) || null;
  }
  const vatOf = (name) => { const v = vatRec(name); return v ? v.vat : ''; };   // 'YES' | 'NO' | ''
  const vatOk = (name) => vatOf(name) === 'YES';
  // any: also parties that deal in none of the company's products (product list)
  function eligible(coId, ch, any) {
    const rows = state.partyMap.filter((m) => m.co === coId && m.party && (any || partyFits(coId, m.party)));
    const both = new Set(rows.filter((m) => m.role === 'B').map((m) => ekey(m.party)).filter((k) => rows.some((x) => x.role === 'S' && ekey(x.party) === k)));
    // a group company with no projection for the year is not traded with: its side of the trade would have nowhere to go
    const idle = new Set(state.groupCos.filter((c) => c.id !== coId && !(projFor(c.id, null, 'Y') > 0)).map((c) => ekey(c.name)));
    const get = (role, regs) => [...new Map(rows.filter((m) => m.role === role && regs.includes(m.region) && !both.has(ekey(m.party)) && !idle.has(ekey(m.party)) && (m.region !== 'UAE' || vatOk(m.party) || zrParty(m.party))).map((m) => [ekey(m.party), m.party])).values()];
    if (ch === 'VAT') return { buyers: get('B', ['UAE']), suppliers: get('S', ['UAE']) };
    if (ch === 'BL') { let b = get('B', ['Other']); b = b.concat(get('B', ['HK'])); return { buyers: b, suppliers: get('S', ['UAE']) }; }
    return { buyers: get('B', ['HK']), suppliers: get('S', ['HK']) };
  }
  function businessDays(a, b) {
    const out = []; let d = a;
    while (d <= b) { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); if (!state.plannerSettings.weekend.includes(wd)) out.push(d); d = addDays(d, 1); }
    return out;
  }
  const isBiz = (d) => !state.plannerSettings.weekend.includes(new Date(d + 'T00:00:00Z').getUTCDay());
  const rollBiz = (d) => { let x = d; for (let k = 0; k < 7 && !isBiz(x); k++) x = addDays(x, 1); return x; };
  function bizAdd(d, n) { let x = d, k = Math.abs(n); const st = n < 0 ? -1 : 1; while (k > 0) { x = addDays(x, st); if (isBiz(x)) k--; } return x; }
  // Stock: the purchase is dated before the sale (lead days), so goods are always bought before they are sold.
  // Cash: the supplier is paid on a different day from any collection of that company, at least cashGap days from its own collection.
  function schedule(inv) {
    const S = cset(inv.co), gap = Math.max(1, +S.cashGap || 0);
    if (!inv.pdManual || !inv.purchaseDate) inv.purchaseDate = bizAdd(inv.date, -Math.max(0, +S.leadDays || 0));
    inv.collectBy = rollBiz(addDays(inv.date, +inv.creditDays || 0));
    if (inv.payManual && inv.payBy) return inv;
    const cols = new Set((state.invPlan || []).filter((x) => x.co === inv.co).map((x) => x.collectBy)); cols.add(inv.collectBy);
    placePay(inv, cols, gap);
    return inv;
  }
  // pay on a business day that is no company collection day and at least `gap` days from this invoice's own collection,
  // moving away from that collection (and never before the purchase)
  function placePay(inv, cols, gap) {
    const free = (d) => isBiz(d) && !cols.has(d) && Math.abs(daysBetween(inv.collectBy, d)) >= gap;
    const walk = (d, dir) => { for (let k = 0; k < 90; k++, d = addDays(d, dir)) if (free(d) && d >= inv.purchaseDate) return d; return null; };
    const want = addDays(inv.purchaseDate, +inv.purchaseCredit || 0);
    inv.payBy = want <= inv.collectBy ? walk(want, -1) || walk(addDays(inv.collectBy, gap), 1) : walk(want, 1);
  }
  // after many invoices change, re-place the planned payments of one company so none falls on any of its collection days
  function respace(coId) {
    const gap = Math.max(1, +cset(coId).cashGap || 0), mine = state.invPlan.filter((x) => x.co === coId);
    const cols = new Set(mine.map((x) => x.collectBy));
    mine.forEach((x) => { if (!x.payManual && !regLocked(x) && (x.status === 'suggested' || cols.has(x.payBy))) placePay(x, cols, gap); });
  }
  function productsFor(coId) { return state.productList.filter((p) => p.co === coId || !p.co); }
  function pickProduct(coId, hint, notId, ch) {
    let ps = productsFor(coId).filter((p) => +p.rate > 0); if (!ps.length) return null;
    if (ch) { const inCh = ps.filter((p) => (p.channels || []).includes(ch)); if (inCh.length) ps = inCh; }
    const toks = String(hint || '').toUpperCase().split(/[^A-Z]+/).filter((t) => t.length >= 4 && t !== 'OPEN');
    let c = toks.length ? ps.filter((p) => toks.some((t) => (p.name + ' ' + (p.category || '')).toUpperCase().includes(t))) : [];
    if (!c.length) c = ps;
    const c2 = c.filter((p) => p.id !== notId);
    return pick(c2.length ? c2 : c);
  }
  // ---- the product list workbook: what each company deals in, and the VAT treatment of each product
  const pwords = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map((t) => (t.length > 4 && /[^s]s$/.test(t) ? t.slice(0, -1) : t));
  const pk = (n) => pwords(n).join('');   // so Copper Cathodes = COPPER CATHODE
  const prodTax = (name) => (name && state.prodBook.tax[pk(name)]) || null;
  const taxLabel = (t) => (t && t.zr ? 'Zero rated' : t && t.rc ? 'Reverse charge' : 'Standard 5%');
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 3;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length];
  }
  // the product list entry of a company or party: same name; or one name starts the other ("Blue Sky" = "Bluesky FZ LLC",
  // "Alpha Trading Br of Beta FZE" = "Alpha Trading"); or a typo of up to two letters
  const dealsMemo = new Map();
  function dealsEntry(name) {
    const k = nkey(name); if (!k) return null;
    if (dealsMemo.has(k)) return dealsMemo.get(k);
    const D = state.prodBook.deals, keys = Object.keys(D);
    let hit = D[k] || null;
    if (!hit) { const c = keys.filter((x) => Math.min(x.length, k.length) >= 8 && (x.startsWith(k) || k.startsWith(x))).sort((a, b) => b.length - a.length); if (c.length) hit = D[c[0]]; }
    if (!hit && k.length >= 10) { const c = keys.find((x) => lev(x, k) <= 2); if (c) hit = D[c]; }
    if (!hit) { const e = ekey(name), c = keys.find((x) => ekey(D[x].name) === e); if (c) hit = D[c]; }
    dealsMemo.set(k, hit); return hit;
  }
  // the products a company or party deals in (a set of product keys), or null when the product list does not cover it
  const dealSets = new Map();
  const dealsOf = (name) => { const e = dealsEntry(name); if (!e) return null; if (!dealSets.has(e)) dealSets.set(e, new Set(e.products.map(pk))); return dealSets.get(e); };
  const deals = (party, p) => { const d = dealsOf(party); return !d || d.has(pk(p.name || p)); };
  // a company has a product list when the workbook gives its products: only those are planned
  const listed = (coId) => state.productList.filter((p) => p.co === coId && p.listed);
  const hasList = (coId) => state.productList.some((p) => p.co === coId && p.listed);
  const planProducts = (coId) => (hasList(coId) ? listed(coId) : productsFor(coId).filter((p) => +p.rate > 0));
  // a party with a product list that has none of this company's products in it gets no invoices from or to it
  const partyFits = (coId, party) => { if (!hasList(coId)) return true; const d = dealsOf(party); return !d || listed(coId).some((p) => d.has(pk(p.name))); };
  const leastUsed = (list, use) => { if (!list.length) return ''; const m = Math.min(...list.map((x) => use.get(ekey(x)) || 0)); return pick(list.filter((x) => (use.get(ekey(x)) || 0) === m)); };
  // goods for a sale to this buyer: a product the company deals in, the buyer buys and one of the suppliers sells; then the
  // least used supplier that sells it. strict: null when there is none (the caller tries another buyer)
  function chooseGoods(coId, ch, buyer, sups, su, hint, notId, strict) {
    if (services(coId)) return { prod: null, supplier: leastUsed(sups, su) };
    const all = planProducts(coId);
    let ps = all.filter((p) => deals(buyer, p) && (!sups.length || sups.some((s) => deals(s, p))));
    if (!ps.length) { if (strict && hasList(coId)) return null; ps = all.filter((p) => deals(buyer, p)); }
    if (!ps.length) { if (hasList(coId)) ps = all; else { const p = pickProduct(coId, hint, notId, ch); return { prod: p, supplier: leastUsed(sups, su) }; } }
    if (ch) { const inCh = ps.filter((p) => (p.channels || []).includes(ch)); if (inCh.length) ps = inCh; }
    if (!hasList(coId)) { const rated = ps.filter((p) => +p.rate > 0); if (rated.length) ps = rated; }
    const toks = String(hint || '').toUpperCase().split(/[^A-Z]+/).filter((t) => t.length >= 4 && t !== 'OPEN');
    const byHint = toks.length ? ps.filter((p) => toks.some((t) => (p.name + ' ' + (p.category || '')).toUpperCase().includes(t))) : [];
    if (byHint.length) ps = byHint;
    const other = ps.filter((p) => p.id !== notId), prod = ps.length ? pick(other.length ? other : ps) : null;
    const fit = prod ? sups.filter((s) => deals(s, prod)) : sups;
    return { prod, supplier: leastUsed(fit.length ? fit : sups, su) };
  }
  // set the amounts of an invoice from net (keeps qty × rate when a product is set)
  function priceInvoice(inv, targetNet) {
    const p = state.productList.find((x) => x.id === inv.productId);
    if (targetNet != null) {
      if (p && +p.rate > 0) { inv.rate = +p.rate; inv.qty = Math.max(1, Math.round(targetNet / inv.rate)); inv.product = p.name; inv.unit = p.unit || ''; }
      else { inv.qty = null; inv.rate = null; inv.net = Math.round(targetNet); }
    }
    if (inv.qty != null && inv.rate != null && inv.qty !== '' && inv.rate !== '') inv.net = r2(+inv.qty * +inv.rate);
    const noVat = zrGoods(inv) || rcGoods(inv);   // zero-rated or reverse-charge goods: no VAT on the invoice
    inv.vat = inv.channel === 'VAT' && !zeroRated(inv.co) && !noVat ? r2(inv.net * state.plannerSettings.vatRate) : 0;
    inv.gross = r2(inv.net + inv.vat);
    const srow = inv.supplier ? mapRow(inv.co, 'S', inv.supplier) : null;
    inv.costNet = r2(inv.net * (1 - marginOf(inv.co)));
    inv.costVat = srow && srow.region === 'UAE' && !zrParty(inv.supplier) && !noVat ? r2(inv.costNet * state.plannerSettings.vatRate) : 0;
    inv.costGross = r2(inv.costNet + inv.costVat);
    return inv;
  }
  // priced at about targetNet, never below mn: goods sold in whole units (3 MT at 32,000 = 96,000) round up past it
  function priceMin(inv, targetNet, mn) {
    priceInvoice(inv, Math.max(targetNet, mn || 0));
    if (mn && +inv.rate > 0 && +inv.net < mn) { inv.qty = Math.ceil(mn / +inv.rate); priceInvoice(inv); }
    return inv;
  }
  function creditFor(coId, role, party) { const m = party ? mapRow(coId, role, party) : null; const d = m && num(m.creditDays); return d != null ? d : role === 'B' ? cset(coId).saleCredit : cset(coId).purchaseCredit; }
  function useCount(coId, ch, range, field) {
    const c = new Map(); state.invPlan.forEach((i) => { if (i.co === coId && i.channel === ch && inRange(i.date, range) && i[field]) c.set(ekey(i[field]), (c.get(ekey(i[field])) || 0) + 1); }); return c;
  }
  // ---- weekly targets: each company's weeks get a fixed random weight (same on every screen and every reload),
  // so targets differ week to week but add up to the period's projection
  function seeded(str) { let h = 2166136261; for (let k = 0; k < str.length; k++) { h ^= str.charCodeAt(k); h = Math.imul(h, 16777619); } h >>>= 0; h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; return (h % 100000) / 100000; }
  const mondayOf = (d) => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
  function weekWeights(coId, range) {
    return weeksOf(range).map(([a, b]) => {
      const bd = businessDays(a < range[0] ? range[0] : a, b > range[1] ? range[1] : b).length;
      return bd ? bd * (0.55 + 0.9 * seeded(coId + '|' + a)) : 0;
    });
  }
  // sales target per week (net of VAT). Weeks already over keep their original target. From this week on, what is
  // still to raise is shared by weight, week by week, and anything a week already has above its share (invoices added
  // there) comes off the weeks after it.
  // one week's sales target for a company: its share of the quarter the week mostly falls in (as on Weekly targets)
  function weekTarget(coId, wk) {
    const th = addDays(wk, 3); if (+th.slice(0, 4) !== +state.plannerSettings.year) return 0;
    const q = 'Q' + Math.ceil(+th.slice(5, 7) / 3), k = weeksOf(periodRange(q)).findIndex(([a]) => a === wk);
    return k >= 0 ? weeklySalesTargets(coId, q)[k] || 0 : 0;
  }
  function weeklySalesTargets(coId, p) {
    const range = periodRange(p), weeks = weeksOf(range), w = weekWeights(coId, range), T = projFor(coId, null, p), W = w.reduce((a, b) => a + b, 0);
    if (!T || !W) return weeks.map(() => 0);
    // only real invoices move the targets: confirmed ones and ones added or changed by hand (the plan is there to meet them)
    const have = weeks.map(([a, b]) => state.invPlan.filter((i) => i.co === coId && (i.status === 'confirmed' || i.manual) && i.date >= a && i.date <= b && inRange(i.date, range)).reduce((x, i) => x + (+i.net || 0), 0));
    const out = [], first = weeks.findIndex(([, b]) => b >= TODAY);
    let R = T, Wl = W;
    weeks.forEach((_, k) => {
      if (first < 0 || k < first) { out.push((T * w[k]) / W); R -= have[k]; Wl -= w[k]; return; }
      const t = Wl > 0 ? Math.max(0, (R * w[k]) / Wl) : 0;
      out.push(t); R -= Math.max(t, have[k]); Wl -= w[k];
    });
    return out;
  }
  // Bills of lading: only Export (BL) invoices need one (HK to HK is a local Hong Kong sale, no BL). A trade's purchase and
  // sale share its BL. Chains (see buildChains) put up to blShare group companies' trades on one BL: the BL is needed by
  // the first company's purchase and costs what the goods cost it, AED before VAT. Any other export trade has a BL of its own.
  function blPools(range) {
    const pd = (i) => i.purchaseDate || i.date;
    const L = state.invPlan.filter((i) => i.channel === 'BL' && !services(i.co) && inRange(i.date, range))
      .sort((x, y) => (x.chain && x.chain === y.chain ? (x.chainPos || 0) - (y.chainPos || 0) : pd(x) < pd(y) ? -1 : pd(x) > pd(y) ? 1 : String(x.id) < String(y.id) ? -1 : 1));
    const bls = [], byChain = new Map(), byId = new Map(L.map((i) => [i.id, i])), hasSide = new Set(L.filter((i) => i.linkOf).map((i) => i.linkOf));
    // trades on a real BL are one BL whatever chain they are in; a group company's side of an export (it sold the goods
    // to the exporter, or bought them from it and sent them on) is on the exporter's BL
    const keyOf = (i) => { const bill = i.bill ? billById(i.bill) : null; if (bill) return 'b:' + bill.id; if (i.chain) return 'c:' + i.chain; const M = i.linkOf && byId.get(i.linkOf); return M ? keyOf(M) || 'l:' + M.id : hasSide.has(i.id) ? 'l:' + i.id : ''; };
    const billOf = (i) => (i.bill ? billById(i.bill) : i.linkOf && byId.get(i.linkOf) ? billOf(byId.get(i.linkOf)) : null);
    L.forEach((i) => {
      const bill = billOf(i), key = keyOf(i);
      const b = key && byChain.get(key);
      if (b) { b.trades.push(i); b.cos.add(i.co); return; }
      const nb = { ch: 'BL', date: pd(i), trades: [i], cos: new Set([i.co]), cost: +i.costNet || 0, chain: i.chain || '', bill };
      bls.push(nb); if (key) byChain.set(key, nb);
    });
    bls.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    let k = 0;
    bls.forEach((b) => {
      const rank = (t) => (t.linkOf && !t.chain ? (t.linkSide === 'sup' ? -1 : 1e3) : t.chainPos || 0);
      b.trades.sort((x, y) => rank(x) - rank(y));
      const f = b.trades[0]; b.date = pd(f); b.cost = +f.costNet || 0;
      // a planned BL keeps a number of the plan's own (BL-001 ...); a real one is called by its own number
      b.no = b.bill ? b.bill.no : 'BL-' + String(++k).padStart(3, '0'); b.co = f.co; b.conf = b.trades.every((t) => t.status === 'confirmed' || t.manual);
    });
    return bls;
  }
  // Chains: planned export trades of up to blShare different group companies, sold at most blDays apart, become one chain on
  // one BL. The first company buys the goods from its supplier and sells them to the second, the second to the third, and the
  // last exports to its overseas buyer. Same goods and quantity throughout; the price steps up by the margin at each company;
  // each sale is chainGap business days after the one before, and each company's purchase is the previous company's sale
  // (same amount, same date, paid on the day it is due). The three trades keep about the same total.
  // a company's suppliers and buyers outside the UAE (HK or overseas), not group companies
  const outSuppliers = (co) => [...new Map(state.partyMap.filter((m) => m.co === co && m.role === 'S' && m.party && (m.region === 'HK' || m.region === 'Other') && !isGroup(m.party)).map((m) => [ekey(m.party), m])).values()];
  const outBuyers = (co, region) => eligible(co, 'BL').buyers.filter((b) => !isGroup(b) && (mapRow(co, 'B', b) || {}).region === region);
  let fromUAE = 0;   // chains of the last "Make the plan" whose companies have no supplier outside the UAE
  function buildChains(p, cosIds) {
    const S = state.plannerSettings, cap = Math.round(+S.blShare || 1), win = Math.max(0, +S.blDays || 0);
    if (cap < 2) return 0;
    const range = periodRange(p), gap = Math.max(1, Math.round(+S.chainGap || 2));
    const L = state.invPlan.filter((i) => i.channel === 'BL' && i.status === 'suggested' && !i.manual && !i.chain && !services(i.co) && cosIds.has(i.co) && inRange(i.date, range))
      .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    const groups = [];
    // the goods all companies of a chain deal in (product list); null = not limited
    const goodsOf = (co) => (hasList(co) ? new Set(listed(co).map((p) => pk(p.name))) : null);
    const meet = (a, b) => (!a ? b : !b ? a : new Set([...a].filter((x) => b.has(x))));
    L.forEach((i) => {
      let best = null, bd = Infinity; const gi = goodsOf(i.co);
      for (const g of groups) {
        if (g.t.length >= cap || g.cos.has(i.co) || daysBetween(g.d, i.date) > win) continue;
        const m = meet(g.ps, gi); if (m && !m.size) continue;
        const d = Math.abs(g.t[0].net - i.net); if (d < bd) { bd = d; best = g; }
      }
      if (best) { best.t.push(i); best.cos.add(i.co); best.ps = meet(best.ps, gi); } else groups.push({ d: i.date, t: [i], cos: new Set([i.co]), ps: gi });
    });
    const days = saleDays(planRange(p)); if (!days.length) return 0;
    let made = 0; fromUAE = 0;
    groups.forEach(({ t: g, ps: common }) => {
      if (g.length < 2) return;
      g.sort((x, y) => x.net - y.net);
      // the chain's goods: the first trade's product when every company deals in it, else one they all deal in
      const goodsFor = (A) => {
        const cur = state.productList.find((x) => x.id === A.productId);
        if (!common || (cur && common.has(pk(cur.name)))) return cur || null;
        // the first company's own entry when it lists the product, else another chain company's entry
        const own = listed(A.co).filter((x) => common.has(pk(x.name))), seen = new Set(own.map((x) => pk(x.name)));
        const ok = own.concat(g.filter((t) => t !== A).flatMap((t) => listed(t.co)).filter((x) => common.has(pk(x.name)) && !seen.has(pk(x.name)) && (seen.add(pk(x.name)), true)));
        const r = ok.filter((x) => +x.rate > 0);
        return pick(r.length ? r : ok) || cur || null;
      };
      // goods from outside the UAE: the first company imports them from an HK or overseas supplier, and the last sends
      // them out the same way (from HK: to an HK buyer; from overseas: exported to an overseas buyer)
      let inSup = null, outBuyer = null;
      if (S.chainIn === 'outside') {
        const firsts = g.filter((x) => outSuppliers(x.co).length);
        if (firsts.length) {
          const A0 = pick(firsts), gd = goodsFor(A0), sells = (m) => !gd || deals(m.party, gd);
          const os = outSuppliers(A0.co), osOk = os.filter(sells); inSup = pick(osOk.length ? osOk : os);
          const buys = (b) => !gd || deals(b, gd);
          const rest = g.filter((x) => x !== A0), lasts = rest.filter((x) => outBuyers(x.co, inSup.region).length), lastsOk = lasts.filter((x) => outBuyers(x.co, inSup.region).some(buys));
          const Z = lastsOk.length ? pick(lastsOk) : lasts.length ? pick(lasts) : null;
          g.splice(0, g.length, A0, ...rest.filter((x) => x !== Z), ...(Z ? [Z] : []));
          if (Z) { const ob = outBuyers(Z.co, inSup.region), obOk = ob.filter(buys); outBuyer = pick(obOk.length ? obOk : ob); }
        } else fromUAE++;
      }
      { const A = g[0], gd = goodsFor(A); if (gd && gd.id !== A.productId) Object.assign(A, { productId: gd.id, product: gd.name, unit: gd.unit || '' }); }
      // goods with a rate: each company earns a fixed amount per unit, the first chainUnit (AED 85), each next one chainStep
      // more (90, 95, 100 ...); goods without a rate: each company sells at its cost plus its own GP margin
      const n = g.length, f = []; g.forEach((x, k) => f.push(k ? f[k - 1] / Math.max(0.01, 1 - marginOf(x.co)) : 1));
      const total = g.reduce((a, x) => a + (+x.net || 0), 0), base = total / f.reduce((a, b) => a + b, 0);
      let d1 = g.reduce((a, x) => (x.date < a ? x.date : a), g[0].date), dl = bizAdd(rollBiz(d1), gap * (n - 1));
      if (dl > range[1]) { dl = range[1]; while (!isBiz(dl)) dl = addDays(dl, -1); d1 = bizAdd(dl, -gap * (n - 1)); }
      d1 = rollBiz(d1); if (d1 < days[0]) return;
      const dates = g.map((_, k) => bizAdd(d1, gap * k));
      const A = g[0], prod = state.productList.find((x) => x.id === A.productId), rateA = prod && +prod.rate > 0 ? +prod.rate : null;
      const step = Math.max(0, +S.chainStep || 0), first = Math.max(0, +S.chainUnit || 0), ladder = rateA && (first > 0 || step > 0);
      const buyA = ladder ? (+prod.buyRate > 0 ? +prod.buyRate : rateA) : null;                     // what the first company pays per unit
      const up = (k) => first * (k + 1) + (step * k * (k + 1)) / 2;                                 // per-unit markup once company k has sold
      const rateK = (k) => (ladder ? buyA + up(k) : rateA * f[k]);
      const qty = ladder ? Math.max(1, Math.round(total / g.reduce((a, _, k) => a + rateK(k), 0))) : rateA ? Math.max(1, Math.round(base / rateA)) : null, id = uid();
      // the first company's supplier must be outside the chain, or the goods would go round in a circle
      const inChain = new Set(g.map((x) => ekey(coName(x.co))));
      if (inSup) { A.supplier = inSup.party; A.purchaseCredit = creditFor(A.co, 'S', A.supplier); }
      if (outBuyer) { const Z = g[g.length - 1]; Z.buyer = outBuyer; Z.creditDays = creditFor(Z.co, 'B', outBuyer); }
      if (A.supplier && inChain.has(ekey(A.supplier))) {
        const alt = eligible(A.co, 'BL').suppliers.filter((x) => !inChain.has(ekey(x)));
        if (!alt.length) return;
        const altOk = prod ? alt.filter((x) => deals(x, prod)) : [];
        A.supplier = pick(altOk.length ? altOk : alt); A.purchaseCredit = creditFor(A.co, 'S', A.supplier);
      }
      g.forEach((t, k) => {
        Object.assign(t, { chain: id, chainPos: k + 1, chainLen: n, date: dates[k], productId: A.productId, product: A.product, unit: A.unit, ladder: !!ladder });
        if (k < n - 1) { t.buyer = coName(g[k + 1].co); t.creditDays = creditFor(t.co, 'B', t.buyer); }
        if (k > 0) { t.supplier = coName(g[k - 1].co); t.purchaseCredit = g[k - 1].creditDays; }
        if (qty) { t.qty = qty; t.rate = r2(rateK(k)); t.net = r2(qty * t.rate); } else { t.qty = null; t.rate = null; t.net = Math.round(base * f[k]); }
        t.vat = 0; t.gross = t.net;
        if (k === 0) { const srow = t.supplier ? mapRow(t.co, 'S', t.supplier) : null; t.costNet = ladder ? r2(qty * buyA) : r2(t.net * (1 - marginOf(t.co))); t.costVat = srow && srow.region === 'UAE' && !zrParty(t.supplier) && !zrGoods(t) && !rcGoods(t) ? r2(t.costNet * S.vatRate) : 0; }
        else { t.costNet = g[k - 1].net; t.costVat = 0; }
        t.costGross = r2(t.costNet + t.costVat);
        t.purchaseDate = k === 0 ? bizAdd(dates[0], -leadOf(t.co)) : dates[k - 1]; t.pdManual = true; t.payManual = false;
        schedule(t);
      });
      g.forEach((t, k) => { if (k > 0) { t.payBy = g[k - 1].collectBy; t.payManual = true; } });
      made++;
    });
    cosIds.forEach((c) => respace(c));
    return made;
  }
  function blNeeds(cosL, range, week) {
    const ids = new Set(cosL.map((c) => c.id));
    const bls = blPools(range).filter((b) => (!week || mondayOf(b.date) === week) && b.trades.some((t) => ids.has(t.co)));
    const rows = cosL.map((c) => {
      const own = bls.filter((b) => b.co === c.id), tr = bls.flatMap((b) => b.trades.filter((t) => t.co === c.id));
      return { c, trades: tr.length, borrowed: tr.filter((t) => bls.find((b) => b.trades.includes(t)).co !== c.id).length,
        n: own.length, cost: own.reduce((a, b) => a + b.cost, 0), tradeCost: tr.reduce((a, t) => a + (+t.costNet || 0), 0) };
    }).filter((r) => r.trades || r.n);
    const sum = (X) => X.reduce((a, b) => a + b.cost, 0);
    const T = { n: bls.length, cost: sum(bls), trades: bls.reduce((a, b) => a + b.trades.length, 0), shared: bls.filter((b) => b.trades.length > 1).length,
      conf: bls.filter((b) => b.conf).length,
      solo: bls.reduce((a, b) => a + b.trades.reduce((x, t) => x + (+t.costNet || 0), 0), 0) };
    return { rows, T, bls };
  }
  // ---- real bills of lading. Each BL is typed in as it comes (number, date shipped on board, vessel, ports, shipper,
  // consignee, goods, quantity) and put on one of the BLs the plan asked for. Its trades then follow it: the BL's goods
  // and quantity, the first company's purchase on the BL's date and each sale after it as in a chain. Its number
  // replaces the planned one (BL-007) on every screen and in the Excel book. A BL that matches nothing planned gets
  // trades of its own. Trades on a real BL count as real: "Make the plan", the clear buttons and the shuffle leave them
  // alone, and invoices already confirmed are never changed by a BL, only flagged where they differ from it.
  const BL_UNITS = ['MT', 'KG', 'PCS', 'CTN', 'PKG', 'BAG', 'CBM', 'UNIT'];
  const billById = (id) => (state.bills || []).find((b) => b.id === id) || null;
  const billTrades = (id) => state.invPlan.filter((i) => i.bill === id).sort((a, b) => (a.chainPos || 0) - (b.chainPos || 0) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // a name typed off the BL (often with its address) is the same party as one in the tracker
  const sameParty = (a, b) => { const x = nkey(a), y = nkey(b); return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x)))); };
  // the BL's quantity in the trade's unit (tonnes and kilos convert); null when the units cannot be compared
  function billQty(b, unit) {
    const q = +b.qty; if (!(q > 0)) return null;
    const u = normUnit(b.unit), v = normUnit(unit);
    if (!v || !u || u === v) return q;
    if (u === 'KG' && v === 'MT') return r2(q / 1000);
    if (u === 'MT' && v === 'KG') return q * 1000;
    return null;
  }
  // the product the BL's goods are: one the trades' companies deal in whose name is in the goods description (the
  // longest such name), else any product of that name
  function billProduct(b, cos) {
    const W = new Set(pwords(b.goods)), k = pk(b.goods); if (!W.size) return null;
    const inG = (p) => { const V = pwords(p.name); return V.length && V.every((t) => W.has(t)); };
    const best = (L) => L.filter(inG).sort((x, y) => pwords(y.name).length - pwords(x.name).length || (y.listed ? 1 : 0) - (x.listed ? 1 : 0))[0] || null;
    const own = state.productList.filter((p) => cos.includes(p.co));
    return own.find((p) => pk(p.name) === k) || best(own) || state.productList.find((p) => pk(p.name) === k) || best(state.productList) || null;
  }
  const sameGoods = (b, t) => { const P = billProduct(b, [t.co]); return P ? pk(P.name) === pk(t.product) : pk(b.goods) === pk(t.product); };
  // goods of one category (Metals, Plastics, Chemicals ...) stand in for each other on a BL: a BL for 22 MT of aluminium
  // can be the planned BL for 22 MT of zinc. A product's category is its own in the product list, else that of a listed
  // product of the same name or with words of its name (only when they all agree), else a common word for the goods.
  const CAT_WORDS = [['Metals', 'metal zinc alumin aluminum copper nickel steel iron lead tin brass bronze manganese cobalt chrome chromium titanium tungsten billet ingot cathode coil rebar ferro'],
    ['Plastics', 'plastic hdpe ldpe lldpe polyethylene polypropylene pvc pet resin polymer granule regrind'], ['Agro', 'rice wheat sugar soybean maize corn barley palm lentil grain pulses'],
    ['Chemicals', 'chemical acid soda acetone solvent thinner hydroxide oxide sulphate sulfate glycol'], ['Electronics', 'iphone phone mobile laptop tablet ipad television tv server processor cpu motherboard'],
    ['E-Waste', 'e-waste ewaste electronic waste'], ['API', 'api pharmaceutical']];
  function catOf(name, id) {
    const p = id && state.productList.find((x) => x.id === id); if (p && p.category) return p.category;
    const k = pk(name); if (!k) return '';
    const q = state.productList.find((x) => x.category && pk(x.name) === k); if (q) return q.category;
    const t = (state.prodBook.tax || {})[k]; if (t && t.cat) return t.cat;
    const W = pwords(name).filter((w) => w.length >= 4), same = [...new Set(state.productList.filter((x) => x.category && pwords(x.name).some((w) => w.length >= 4 && W.includes(w))).map((x) => x.category))];
    if (same.length === 1) return same[0];
    const txt = ' ' + pwords(name).join(' ') + ' ', cats = new Set(state.productList.map((x) => x.category).filter(Boolean));
    const hit = CAT_WORDS.find(([, w]) => w.split(' ').some((x) => txt.includes(' ' + x)));
    return hit ? [...cats].find((c) => pk(c) === pk(hit[0])) || hit[0] : '';
  }
  const billCat = (b, cos) => { const P = billProduct(b, cos || []); return P ? catOf(P.name, P.id) : catOf(b.goods); };
  // a BL whose shipper or consignee is a group company names one trade: the shipper sells to the consignee (a group
  // shipper selling to the consignee, or a group consignee buying from an outside shipper)
  const partyName = (v) => String(v || '').split(/[,\n]/)[0].replace(/\s+/g, ' ').trim();
  // the group company a name typed off a BL is: the name (often followed by an address) starts with the company's, or is
  // the start of it; not when an outside party's longer name fits it better ("Blue Sky Technology" is not "Blue Sky")
  function groupNamed(v) {
    const k = nkey(partyName(v)) || nkey(v); if (!k) return null;
    const ex = state.groupCos.find((c) => nkey(c.name) === k); if (ex) return ex;
    const fit = (n) => { const x = nkey(n); return x.length >= 6 && (k.startsWith(x) || (k.length >= 6 && x.startsWith(k))) ? x.length : 0; };
    const g = state.groupCos.map((c) => [c, fit(c.name)]).filter((x) => x[1]).sort((a, b) => b[1] - a[1])[0]; if (!g) return null;
    const out = state.partyMap.some((m) => m.party && !isGroup(m.party) && nkey(m.party).length > g[1] && k.startsWith(nkey(m.party)));
    return out ? null : g[0];
  }
  function routeOf(b) {
    const F = groupNamed(b.shipper), T = groupNamed(b.consignee);
    if ((!F && !T) || (F && T && F.id === T.id)) return null;
    return { F, T, fp: F ? '' : partyName(b.shipper), tp: T ? '' : partyName(b.consignee) };
  }
  const routeLabel = (r) => `${short(r.F ? r.F.name : r.fp || 'its supplier')} → ${short(r.T ? r.T.name : r.tp || 'its buyer')}`;
  // does a BL's trades (in chain order) carry the goods from its shipper to its consignee? Two group companies: the first
  // sells to the second. A group shipper and an outside consignee: the shipper is on it and the consignee is the last
  // buyer (the chain's overseas buyer). An outside shipper and a group consignee: the shipper is the first supplier.
  function routeTrade(r, L) {
    if (!L.length) return null;
    const A = L[0], Z = L[L.length - 1];
    if (r.F && r.T) return L.find((t) => t.co === r.F.id && sameParty(t.buyer, r.T.name)) || null;
    if (r.F) return (!r.tp || sameParty(Z.buyer, r.tp)) ? L.find((t) => t.co === r.F.id) || null : null;
    return (!r.fp || sameParty(A.supplier, r.fp)) ? L.find((t) => t.co === r.T.id) || null : null;
  }
  // the planned BLs a real one may be: close in date, same goods, same quantity, its shipper or consignee in the trades
  function billMatches(b) {
    const r = routeOf(b), bc = billCat(b, r ? [r.F, r.T].filter(Boolean).map((c) => c.id) : []);
    return blPools(periodRange('Y')).filter((p) => !p.bill).map((p) => {
      const f = p.trades[0], z = p.trades[p.trades.length - 1], why = []; let s = 0, goods = '';
      const dd = Math.abs(daysBetween(b.date, p.date)); if (dd > 60) return null;
      const has = !!(r && routeTrade(r, p.trades)); if (has) { s += 60; why.push(`has the trade ${routeLabel(r)}`); }
      s += Math.max(0, 30 - dd); why.push(dd ? `${dd} day${dd > 1 ? 's' : ''} ${b.date < p.date ? 'before' : 'after'} it was needed` : 'on the day it was needed');
      const fc = f.product ? catOf(f.product, f.productId) : '';
      if (f.product && sameGoods(b, f)) { s += 40; goods = 'same'; why.push('same goods'); }
      else if (bc && fc && pk(bc) === pk(fc)) { s += 32; goods = 'category'; why.push(`same category (${fc}): ${f.product} can be ${partyName(b.goods)}`); }
      else if (f.product && pwords(f.product).some((t) => t.length >= 4 && pwords(b.goods).includes(t))) { s += 12; why.push('similar goods'); }
      const q = billQty(b, f.unit);
      if (q != null && +f.qty > 0) { const r = Math.abs(q - f.qty) / f.qty; s += Math.max(0, 25 * (1 - r * 4)); why.push(r < 0.005 ? 'same quantity' : `quantity ${fmt(q)} vs ${fmt(f.qty)} ${f.unit || ''}`.trim()); }
      const names = [...p.trades.map((t) => coName(t.co)), f.supplier, z.buyer].filter(Boolean);
      [['shipper', b.shipper], ['consignee', b.consignee]].forEach(([l, v]) => { const n = v && names.find((x) => sameParty(x, v)); if (n) { s += 15; why.push(`${l} is ${short(n)}`); } });
      return { p, s, why, has, goods };
    }).filter((m) => m && m.s > 12).sort((a, b) => b.s - a.s);
  }
  // the trades of a real BL take its goods, quantity and dates (only those not confirmed, nor in an approved register).
  // rate0: a price per unit to use (like the product's rate) when the goods have none
  function followBill(b, rate0) {
    const g = billTrades(b.id); if (!g.length) return { n: 0, kept: 0, units: false };
    const S = state.plannerSettings, gap = Math.max(1, Math.round(+S.chainGap || 2)), n = g.length, A = g[0];
    const free = (t) => t.status === 'suggested' && !regLocked(t), before = g.map((t) => +t.net || 0);
    const P = billProduct(b, g.map((t) => t.co)), newGoods = !!(P && P.id !== A.productId && pk(P.name) !== pk(A.product) && g.every(free));
    if (newGoods) g.forEach((t) => Object.assign(t, { productId: P.id, product: P.name, unit: P.unit || '' }));
    // goods the product list does not have (another of the same category): the invoices name the BL's goods
    const odd = !P && b.goods && A.product && !sameGoods(b, A) && g.every(free);
    if (odd) g.forEach((t) => Object.assign(t, { productId: '', product: partyName(b.goods), unit: normUnit(b.unit) || t.unit, rate: null }));
    const prod = state.productList.find((x) => x.id === A.productId);
    let qty = billQty(b, A.unit);
    if (qty != null && !A.unit && b.unit) g.forEach((t) => { if (free(t)) t.unit = normUnit(b.unit); });
    // a new product (or a trade with no price) is priced the way chains are: per unit, rising along the chain
    const pr = +rate0 > 0 ? +rate0 : prod && +prod.rate > 0 ? +prod.rate : null;
    const first = Math.max(0, +S.chainUnit || 0), step = Math.max(0, +S.chainStep || 0), ladder = !!(n > 1 && pr && (first > 0 || step > 0));
    const buyA = ladder ? (prod && +prod.buyRate > 0 && !(+rate0 > 0) ? +prod.buyRate : pr) : null;
    const f = []; g.forEach((x, k) => f.push(k ? f[k - 1] / Math.max(0.01, 1 - marginOf(x.co)) : 1));
    const up = (k) => first * (k + 1) + (step * k * (k + 1)) / 2, rateK = (k) => (ladder ? buyA + up(k) : pr * f[k]);
    const reprice = newGoods || +rate0 > 0;
    // dates: the BL's date is the first company's purchase; its sale lead days later, each next sale the chain's gap after
    const pd = rollBiz(b.date), d0 = bizAdd(pd, leadOf(A.co)), dates = g.map((_, k) => bizAdd(d0, gap * k));
    g.forEach((t, k) => {
      if (!free(t)) return;
      const oq = +t.qty > 0 ? +t.qty : null, oc = +t.costNet || 0;
      if (pr && (reprice || !(+t.rate > 0))) { t.rate = r2(rateK(k)); if (n > 1) t.ladder = ladder; }
      else if (newGoods) t.rate = null;   // other goods with no price: the amount stays, the rate is what it comes to per unit
      if (qty) { if (+t.rate > 0) { t.qty = qty; t.net = r2(qty * t.rate); } else if (+t.net > 0) { t.qty = qty; t.rate = r2(t.net / qty); } }
      t.date = dates[k]; t.purchaseDate = k ? dates[k - 1] : pd; t.pdManual = true; t.payManual = false; t.manual = true;
      if (n === 1) priceInvoice(t);
      else {
        t.vat = 0; t.gross = t.net;
        if (k === 0) {
          t.costNet = reprice || !oq || !oc ? (ladder && qty ? r2(qty * buyA) : r2(t.net * (1 - marginOf(t.co)))) : qty ? r2((oc / oq) * qty) : oc;
          const srow = t.supplier ? mapRow(t.co, 'S', t.supplier) : null;
          t.costVat = srow && srow.region === 'UAE' && !zrParty(t.supplier) && !zrGoods(t) && !rcGoods(t) ? r2(t.costNet * S.vatRate) : 0;
        } else { t.costNet = +g[k - 1].net || 0; t.costVat = 0; }
        t.costGross = r2(t.costNet + t.costVat);
      }
      schedule(t);
    });
    g.forEach((t, k) => { if (k && free(t)) { t.payBy = g[k - 1].collectBy; t.payManual = true; } });
    // more than was planned: the difference comes off the company's later planned invoices, as for a change by hand
    g.forEach((t, k) => { const d = (+t.net || 0) - before[k]; if (free(t) && d > 1) offsetFuture(t, d); else respace(t.co); });
    return { n: g.filter(free).length, kept: g.length - g.filter(free).length, units: qty == null && +b.qty > 0 };
  }
  // where the trades on a real BL differ from it (confirmed ones keep their own figures)
  function billDiffs(b) {
    const g = billTrades(b.id), out = []; if (!g.length) return out;
    const A = g[0], q = billQty(b, A.unit);
    if (+b.qty > 0 && q == null) out.push(`the BL is in ${normUnit(b.unit)}, the invoices in ${A.unit}: quantity not compared`);
    g.forEach((t) => {
      const who = short(coName(t.co)) + (t.invNo ? ' ' + t.invNo : '');
      if (t.product && !sameGoods(b, t)) out.push(`${who}: goods are ${t.product}, the BL says ${b.goods}`);
      if (q != null && +t.qty > 0 && Math.abs(+t.qty - q) > Math.max(0.001, q * 0.005)) out.push(`${who}: quantity ${fmt(t.qty)}, the BL says ${fmt(q)} ${A.unit || ''}`.trim());
    });
    if (A.purchaseDate && A.purchaseDate !== rollBiz(b.date)) out.push(`${short(coName(A.co))} bought on ${dLabel(A.purchaseDate)}, the BL is dated ${dLabel(b.date)}`);
    return out;
  }
  // put a real BL on a planned one (the trade's whole chain): returns what followBill did
  // the trade a real BL goes on: the export itself, not a group company's side of it (that side follows the export)
  const poolLead = (p) => p.trades.find((t) => t.chain || !t.linkOf) || p.trades[0];
  function assignBill(b, t) {
    if (t.linkOf && !t.chain) { const M = state.invPlan.find((x) => x.id === t.linkOf); if (M && M.channel === 'BL') t = M; }
    const g = t.chain ? state.invPlan.filter((x) => x.chain === t.chain && !x.bill) : [t];
    g.forEach((x) => { x.bill = b.id; });
    return followBill(b);
  }
  // take a real BL off its trades: trades planned by the app stay, as planned ones again; trades made from the BL go
  function unassignBill(b) {
    let gone = 0; const cos = [];
    state.invPlan = state.invPlan.filter((i) => { if (i.bill !== b.id) return true; if (i.billMade && i.status === 'suggested') { gone++; cos.push(i.co); return false; } delete i.bill; if (!i.billMade) i.manual = false; return true; });
    delete b.replaced;
    if (cos.length) evenOut(b, cos);
    state.groupCos.forEach((c) => respace(c.id));
    return gone;
  }
  // after trades are made or dropped for a BL: the companies' quarter comes back to its projection (short: planned
  // invoices are added; over: later planned ones are trimmed), as "Make the plan" does
  function evenOut(b, cos) {
    const d = rollBiz(b.date); if (+d.slice(0, 4) !== +state.plannerSettings.year) return;
    try { balancePlan(qOf(d), [...new Set(cos)]); } catch (e) { console.error('even out', e); }
  }
  // a BL whose shipper or consignee is a group company: put it on a planned BL that has that trade; if none has it, make
  // the trade in place of the closest planned BL (same goods or category, near in date): that BL's planned trades go and
  // every company concerned is brought back to its projection. Returns what was done, or null (no group company named).
  function placeBill(b, rate0) {
    const r = routeOf(b); if (!r) return null;
    const M = billMatches(b), hit = M.find((m) => m.has && (m.goods || !m.p.trades[0].product));   // goods of another category are not swapped
    if (hit) return { kind: 'put', m: hit, res: assignBill(b, hit.p.trades[0]), r };
    const cos = [r.F, r.T].filter(Boolean).map((c) => c.id), P = billProduct(b, cos), q = P ? billQty(b, P.unit) : +b.qty > 0 ? +b.qty : null;
    if (P && q == null) return { kind: 'units', r, P };
    const rp = M.find((m) => m.goods && m.p.trades.every((t) => t.status === 'suggested' && !t.manual && !t.linkOf && !regLocked(t)));
    let rate = +rate0 > 0 ? +rate0 : P && +P.rate > 0 ? +P.rate : null;
    if (!rate && rp && q) rate = r2((+rp.p.trades[0].net || 0) / q);   // goods with no price: the planned BL's amount
    if (!rate) return { kind: 'rate', r, cos };
    const gone = rp ? rp.p.trades : [];
    if (gone.length) {
      const G = new Set(gone); state.invPlan = state.invPlan.filter((x) => !G.has(x));
      b.replaced = { no: rp.p.no, flow: gone.map((t) => short(coName(t.co))).join(' → '), goods: gone[0].product || '', net: gone.reduce((a, t) => a + (+t.net || 0), 0) };
    }
    const res = tradesFromBill(b, cos, rate, r);
    evenOut(b, [...gone.map((t) => t.co), ...cos]);
    return { kind: 'made', rp, res, r };
  }
  const placedMsg = (b, x) => (x.kind === 'put' ? `BL ${b.no} is on planned BL ${x.m.p.no}, which has the trade ${routeLabel(x.r)}: ${x.res.n} trade${x.res.n === 1 ? '' : 's'} follow${x.res.n === 1 ? 's' : ''} it.`
    : x.kind === 'made' ? `No planned BL had the trade ${routeLabel(x.r)}, so it was made on BL ${b.no}` + (x.rp ? `, in place of planned BL ${x.rp.p.no} (${b.replaced.flow}, ${b.replaced.goods})` : '') + '; the companies\' plans were evened out to their projection.'
    : x.kind === 'units' ? `BL ${b.no}: it is in ${normUnit(b.unit)} and ${x.P.name} is priced per ${x.P.unit}; change the BL's unit to make the trade ${routeLabel(x.r)}.`
    : `BL ${b.no}: to make the trade ${routeLabel(x.r)}, type the price per unit (the goods have no rate) under "Trades of its own".`);
  // a real BL nothing was planned for: trades of its own for the companies given, in that order (one company: one export
  // trade; more: a chain). The first buys from the BL's shipper when it is one of its suppliers, the last sells to the
  // consignee when it is one of its buyers; otherwise parties from the mapping that deal in the goods.
  function tradesFromBill(b, cos, rate0, r) {
    const n = cos.length, P = billProduct(b, cos), names = cos.map(coName);
    const g = cos.map((co) => ({ id: uid(), co, channel: 'BL', status: 'suggested', invNo: '', note: '', manual: true, billMade: true, bill: b.id,
      productId: P ? P.id : '', product: P ? P.name : b.goods, unit: P ? P.unit || '' : normUnit(b.unit), qty: null, rate: null, net: 0 }));
    const onMap = (co, role, v) => { const m = v && state.partyMap.find((x) => x.co === co && x.role === role && x.party && sameParty(x.party, v)); return m ? m.party : ''; };
    const A = g[0], Z = g[n - 1];
    // a shipper or consignee named on the BL that is not a group company is the party itself, in the mapping or not
    A.supplier = (r && r.fp ? onMap(A.co, 'S', r.fp) || r.fp : onMap(A.co, 'S', b.shipper)) || outsideParty(A.co, 'BL', 'suppliers', names, P) || '';
    Z.buyer = (r && r.tp ? onMap(Z.co, 'B', r.tp) || r.tp : onMap(Z.co, 'B', b.consignee)) || outsideParty(Z.co, 'BL', 'buyers', names, P) || '';
    const id = n > 1 ? uid() : null;
    g.forEach((t, k) => {
      if (k < n - 1) t.buyer = names[k + 1];
      if (k) t.supplier = names[k - 1];
      t.creditDays = creditFor(t.co, 'B', t.buyer);
      t.purchaseCredit = k ? g[k - 1].creditDays : creditFor(t.co, 'S', t.supplier);
      if (id) Object.assign(t, { chain: id, chainPos: k + 1, chainLen: n });
    });
    state.invPlan.push(...g);
    return followBill(b, rate0);
  }
  // ---- group trades: both sides are planned. When a planned invoice buys from another group company (A buys from G),
  // G's sale to A is planned too, with G's own purchase from an outside supplier. When it sells to one (A sells to G),
  // G's purchase from A is planned, as a sale of G to an outside buyer. The added invoice ("linked") follows the one it
  // was made for: same goods and quantity, A's purchase = G's sale (same amount, VAT and date; paid the day G collects).
  // It counts towards G's projection: G's other planned invoices of that kind in that quarter shrink to make room, and
  // when the link goes (the invoice is deleted, reshuffled or given another supplier) its amount goes back into G's plan.
  // BL chains already hold both sides of the trades inside the chain.
  const qOf = (d) => 'Q' + Math.ceil(+d.slice(5, 7) / 3);
  function linkNeeds(M, gm) {
    if (M.linkOf) return [];
    const out = [], G = M.supplier && gm.get(ekey(M.supplier)), B = M.buyer && gm.get(ekey(M.buyer));
    if (G && G.id !== M.co && !(M.chain && M.chainPos > 1)) out.push({ side: 'sup', G });
    if (B && B.id !== M.co && !(M.chain && M.chainPos < M.chainLen)) out.push({ side: 'buy', G: B });
    return out;
  }
  const linkMaster = (F) => (F && F.linkOf ? state.invPlan.find((x) => x.id === F.linkOf) : null);
  // goods: prefer a party that deals in them (product list)
  function outsideParty(coId, ch, role, not, goods) {
    const ks = new Set(not.map(ekey)), L = eligible(coId, ch)[role].filter((x) => !isGroup(x) && !ks.has(ekey(x)));
    const ok = goods ? L.filter((x) => deals(x, goods)) : [];
    return ok.length ? pick(ok) : L.length ? pick(L) : '';
  }
  // the kind of the linked invoice goes by where the goods go, not by who the two companies are: goods that leave on a
  // BL make every trade on their way a BL invoice, also those between group companies in the UAE (the goods came in,
  // changed hands there and went out); VAT only when the goods start and end inside the UAE; HK to HK only when both
  // ends are in Hong Kong
  function linkChannel(M, side) {
    if (M.channel === 'BL' || M.channel === 'HK') return M.channel;
    if (side === 'sup') { const s = mapRow(M.co, 'S', M.supplier); return s && (s.region === 'HK' || s.region === 'Other') ? 'BL' : 'VAT'; }
    return 'VAT';
  }
  // the outside party of a linked invoice: for goods that go out on a BL and come in from outside the UAE ("Chains
  // start" setting), the group company buys them from an HK or overseas supplier when it has one
  function linkParty(G, ch, side, A, goods) {
    if (ch === 'BL' && side === 'sup' && state.plannerSettings.chainIn === 'outside') {
      const os = outSuppliers(G.id || G).map((m) => m.party).filter((x) => ekey(x) !== ekey(A)), ok = goods ? os.filter((x) => deals(x, goods)) : [];
      if (os.length) return pick(ok.length ? ok : os);
    }
    return outsideParty(G.id || G, ch, side === 'sup' ? 'suppliers' : 'buyers', [A], goods);
  }
  function makeLink(M, side, G) {
    const A = coName(M.co), ch = linkChannel(M, side);
    const F = { id: uid(), co: G.id, channel: ch, status: 'suggested', invNo: '', linkOf: M.id, linkSide: side, note: '', qty: null, rate: null, net: 0 };
    if (side === 'sup') { F.buyer = A; F.supplier = linkParty(G, ch, side, A, M.product); F.creditDays = creditFor(G.id, 'B', A); F.purchaseCredit = creditFor(G.id, 'S', F.supplier); }
    else { F.supplier = A; F.buyer = linkParty(G, ch, side, A, M.product); F.creditDays = creditFor(G.id, 'B', F.buyer); F.purchaseCredit = M.creditDays; }
    state.invPlan.push(F); syncLink(F, M);
    return F;
  }
  function syncLink(F, M) {
    const free = F.status === 'suggested' && !F.manual, hasQ = M.qty != null && M.qty !== '' && +M.qty > 0 && M.rate != null && M.rate !== '';
    if (free) Object.assign(F, { productId: M.productId || '', product: M.product || '', unit: M.unit || '' });
    if (F.linkSide === 'sup') {
      // G sells to A: A's purchase is G's sale
      if (free) {
        F.buyer = coName(M.co); F.date = M.purchaseDate || bizAdd(M.date, -leadOf(M.co));
        const mM = marginOf(M.co);
        if (hasQ) { F.qty = +M.qty; F.rate = r2((+M.net || 0) * (1 - mM) / +M.qty); } else { F.qty = null; F.rate = null; F.net = r2((+M.net || 0) * (1 - mM)); }
        priceInvoice(F); F.pdManual = false; F.payManual = false; schedule(F);
      }
      M.costNet = +F.net || 0; M.costVat = +F.vat || 0; M.costGross = r2(M.costNet + M.costVat);
      if (M.status === 'suggested') { M.purchaseCredit = F.creditDays; M.payBy = F.collectBy; M.payManual = true; }
    } else if (free) {
      // G buys from A and sells on: G's cost is A's sale
      F.supplier = coName(M.co); F.purchaseDate = M.date; F.pdManual = true;
      const first = bizAdd(M.date, leadOf(F.co)), m = marginOf(F.co); if (!F.date || F.date < first) F.date = first;
      if (hasQ) { F.qty = +M.qty; F.rate = r2(+M.rate / Math.max(0.01, 1 - m)); } else { F.qty = null; F.rate = null; F.net = Math.round((+M.net || 0) / Math.max(0.01, 1 - m)); }
      priceInvoice(F); F.costNet = +M.net || 0; F.costVat = +M.vat || 0; F.costGross = r2(F.costNet + F.costVat);
      F.purchaseCredit = M.creditDays; F.payBy = M.collectBy; F.payManual = true; schedule(F);
    }
  }
  // a linked sale is added to G: take the same amount off G's other planned invoices of that kind and quarter, if G is
  // then above its projection (never off confirmed, hand-made, chained or linked invoices)
  // first off its own kind (VAT, BL or HK); what that cannot take comes off its other kinds, so the company's total for the
  // quarter stays on its projection
  function makeRoom(F, gm) {
    if (+F.date.slice(0, 4) !== +state.plannerSettings.year) return;
    const q = qOf(F.date), r = periodRange(q), sum = (L) => L.reduce((s, x) => s + (+x.net || 0), 0), cut = missCut(), projFor = aimFor, mine = () => state.invPlan.filter((x) => x.co === F.co && inRange(x.date, r) && counts(x, cut));
    const same = mine().filter((x) => x.channel === F.channel);
    const o1 = Math.min(sum(same) - projFor(F.co, F.channel, q), +F.net || 0); if (o1 > 1) takeOff(F.co, same.filter((x) => x !== F), o1, gm);
    const o2 = Math.min(sum(mine()) - projFor(F.co, null, q), +F.net || 0); if (o2 > 1) takeOff(F.co, mine().filter((x) => x.channel !== F.channel), o2, gm);
  }
  // take an amount off planned invoices (picked at random): shrink one, or drop whole ones. Never confirmed, hand-made,
  // chained or group-linked invoices.
  function takeOff(coId, L, over, gm) {
    const linked = new Set(state.invPlan.filter((x) => x.linkOf).map((x) => x.linkOf)), mn = floorFor(coId);
    const cands = L.filter((x) => x.status === 'suggested' && !x.manual && !x.chain && !x.linkOf && !x.bill && !regLocked(x) && x.date >= TODAY && !linked.has(x.id) && !linkNeeds(x, gm).length)
      .map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    // one that can take it all and stay above the smallest planned invoice, if any; else whole ones go
    const one = cands.find((x) => +x.net - over >= mn);
    if (one) { priceMin(one, +one.net - over, mn); return; }
    for (const x of cands) {
      if (over <= 1) break;
      over -= +x.net || 0; state.invPlan = state.invPlan.filter((y) => y !== x);
    }
  }
  // ---- keeping the plan on projection. Whatever happens (a real BL, an invoice raised outside the plan, one changed,
  // deleted or never raised), each company's quarters are brought back to their projection with planned invoices:
  // short, new planned invoices are added (or a later one made bigger when what is missing is below the minimum
  // invoice); over, later planned invoices are trimmed or dropped. Real invoices (confirmed, added or changed by hand,
  // on a real BL, in an approved register) and dates already past are never touched. It runs after every change.
  //   missed: a planned invoice still not confirmed missDays business days after its date did not happen. It stays,
  //   marked missed, counts for nothing, and its amount is planned again; confirmed late, it counts again and later
  //   planned invoices make room for it.
  //   carry: what a finished quarter ended short of (or over) its projection is shared over the quarters left in the year.
  //   held: a kind cleared with the clear buttons is not planned again until "Make the plan".
  const missCut = () => bizAdd(TODAY, -Math.max(0, Math.round(+state.plannerSettings.missDays || 0)));
  const counts = (i, cut) => !(i.status === 'suggested' && !i.manual && !i.bill && i.date < cut);
  const isMissed = (i) => !counts(i, missCut());
  const qOver = (q) => periodRange(q)[1] < TODAY;
  let cqCache = null;
  function countedQ() {
    if (cqCache) return cqCache;
    const m = new Map(), y = String(state.plannerSettings.year), cut = missCut();
    state.invPlan.forEach((i) => { if (!i.date || i.date.slice(0, 4) !== y || !counts(i, cut)) return; const k = i.co + '|' + qOf(i.date) + '|' + i.channel; m.set(k, (m.get(k) || 0) + (+i.net || 0)); });
    return (cqCache = m);
  }
  function carryIn(co, ch, q) {
    if (!state.plannerSettings.carry || qOver(q)) return 0;
    const done = QS.filter(qOver), left = QS.filter((x) => !qOver(x)); if (!done.length || !left.length) return 0;
    const m = countedQ();
    return done.reduce((a, x) => a + projFor(co, ch, x) - (m.get(co + '|' + x + '|' + ch) || 0), 0) / left.length;
  }
  // what the plan aims at: the projection, plus what is carried in from finished quarters
  function aimFor(co, ch, p) {
    if (!ch) return CHS.reduce((a, c) => a + aimFor(co, c, p), 0);
    if (p === 'Y') return QS.reduce((a, q) => a + aimFor(co, ch, q), 0);
    if (p[0] === 'Q') return Math.max(0, projFor(co, ch, p) + carryIn(co, ch, p));
    return aimFor(co, ch, 'Q' + Math.ceil(+p.slice(1) / 3)) / 3;
  }
  const holdKey = (co, q, ch) => co + '|' + q + '|' + ch;
  // a quarter is kept on projection once it is planned: "Make the plan" was pressed for it, or (plans made before this)
  // at least half of its aim is already planned or raised
  const plannedQ = (co, q, have, aim) => !!((state.plannerSettings.planned || {})[co + '|' + q] || (aim > 0 && have >= aim * 0.5));
  const onTol = (co) => Math.max(1000, 1);   // AED: closer than this is on projection
  // a later planned invoice of that kind made bigger by a small amount (below the minimum invoice)
  function grow(co, ch, r, amt) {
    const linked = new Set(state.invPlan.filter((x) => x.linkOf).map((x) => x.linkOf));
    const L = state.invPlan.filter((x) => x.co === co && x.channel === ch && inRange(x.date, r) && x.date >= TODAY && x.status === 'suggested' && !x.manual && !x.chain && !x.linkOf && !x.bill && !regLocked(x) && !linked.has(x.id));
    if (!L.length) return false;
    const x = L.sort((a, b) => (+a.net || 0) - (+b.net || 0))[0]; priceInvoice(x, (+x.net || 0) + amt); schedule(x);
    return true;
  }
  const free = (x) => x.status === 'suggested' && !x.manual && !x.bill && !regLocked(x) && x.date >= TODAY && (!x.purchaseDate || x.purchaseDate >= TODAY);
  function scaleChain(g, f) {
    g.sort((a, b) => (a.chainPos || 0) - (b.chainPos || 0));
    g.forEach((t) => { if (+t.qty > 0 && +t.rate > 0) { t.qty = Math.max(1, f > 1 ? Math.ceil(+t.qty * f - 1e-9) : Math.round(+t.qty * f)); t.net = r2(t.qty * t.rate); } else t.net = Math.round((+t.net || 0) * f); t.gross = r2(t.net + (+t.vat || 0)); });
    g.forEach((t, k) => { if (k) t.costNet = +g[k - 1].net || 0; else { t.costNet = r2((+t.costNet || 0) * f); t.costVat = r2((+t.costVat || 0) * f); } t.costGross = r2(t.costNet + (+t.costVat || 0)); });
  }
  // a BL chain with a trade below the smallest planned invoice is made bigger (every trade by the same share) until none is
  function liftChain(g, by) {
    let moved = false;
    for (let k = 0; k < 4; k++) { const lo = Math.min(...g.map((t) => +t.net || 0)), fl = Math.max(...g.map((t) => floorFor(t.co))); if (!(lo > 0) || lo >= fl) break; scaleChain(g, (fl * (by || 1)) / lo + k * 0.02); moved = true; }
    return moved;
  }
  function shrinkTied(co, r, over, gm) {
    const mn = floorFor(co);
    // BL chains, the biggest share first
    const C = new Map(); state.invPlan.forEach((t) => { if (t.chain) { if (!C.has(t.chain)) C.set(t.chain, []); C.get(t.chain).push(t); } });
    const mine = [...C.values()].map((g) => [g, g.find((t) => t.co === co && inRange(t.date, r))]).filter(([g, x]) => x && g.every(free)).sort((a, b) => b[1].net - a[1].net);
    for (const [g, x] of mine) {
      if (over <= onTol(co)) break;
      // no trade on the chain below the smallest planned invoice
      const b = +x.net, lo = Math.min(...g.map((t) => +t.net || 0)), f = Math.max((b - over) / b, lo > 0 ? mn / lo : 1);
      if (f >= 0.999) continue;
      scaleChain(g, f); liftChain(g); over -= b - x.net;
    }
    // group-company sides: the other company's invoice they follow is made smaller
    const sides = state.invPlan.filter((F) => F.co === co && F.linkOf && inRange(F.date, r) && F.status === 'suggested' && !F.manual);
    for (const F of sides) {
      if (over <= onTol(co)) break;
      const M = state.invPlan.find((x) => x.id === F.linkOf); if (!M || M.chain || !free(M) || !(+M.net > 0) || !(+F.net > 0)) continue;
      // making it smaller would leave a tiny invoice (or not be enough): the other company trades with an outside buyer
      // or supplier instead, and this side goes (its own total stays the same)
      if (over >= +F.net * 0.9 || (+M.net - over * (+M.net / +F.net)) < floorFor(M.co) * 1.1) {
        const own = F.linkSide === 'sup' ? 'supplier' : 'buyer', alt = outsideParty(M.co, M.channel, own === 'supplier' ? 'suppliers' : 'buyers', [coName(F.co)], M.product);
        if (alt) {
          M[own] = alt;
          if (own === 'supplier') { M.purchaseCredit = creditFor(M.co, 'S', alt); M.pdManual = false; M.payManual = false; } else M.creditDays = creditFor(M.co, 'B', alt);
          priceInvoice(M); schedule(M); state.invPlan = state.invPlan.filter((x) => x !== F); over -= +F.net || 0; continue;
        }
      }
      const k = +F.net / +M.net, cut = Math.min(over / k, +M.net - floorFor(M.co) * 1.1); if (cut <= 1) continue;
      const b0 = +M.net; priceMin(M, b0 - cut, floorFor(M.co) * 1.1); schedule(M); syncLink(F, M); over -= (b0 - +M.net) * k;
    }
  }
  // one company's quarter back on its target; returns what was added and taken off
  function fixQuarter(co, q, gm, hold) {
    const r = periodRange(q), cut = missCut(), sum = (X) => X.reduce((a, x) => a + (+x.net || 0), 0);
    const L = () => state.invPlan.filter((i) => i.co === co && inRange(i.date, r) && counts(i, cut)), Lc = (ch) => L().filter((i) => i.channel === ch);
    const T = aimFor(co, null, q), t0 = sum(L());
    let trimmed = 0;
    CHS.forEach((ch) => { const o = sum(Lc(ch)) - aimFor(co, ch, q); if (o > onTol(co)) { const b = sum(L()); takeOff(co, Lc(ch), o, gm); trimmed += b - sum(L()); } });
    { const o = sum(L()) - T; if (o > onTol(co)) { const b = sum(L()); takeOff(co, L(), o, gm); trimmed += b - sum(L()); } }
    // still over: a planned BL chain it is on is made smaller (every company on it by the same share), or the other
    // company's planned invoice behind one of its group-company sides; those companies then make up for it
    { const o = sum(L()) - T; if (o > onTol(co)) { const b = sum(L()); shrinkTied(co, r, o, gm); trimmed += b - sum(L()); } }
    let added = 0;
    CHS.forEach((ch) => {
      if (hold[holdKey(co, q, ch)]) return;
      const cap = () => Math.min(aimFor(co, ch, q) - sum(Lc(ch)), T - sum(L()));
      if (cap() <= onTol(co)) return;
      const b = sum(L()); suggest(co, ch, q, cap());
      if (cap() > 1) grow(co, ch, r, cap());
      added += sum(L()) - b;
    });
    // the total still short (a kind with no buyers or suppliers, or held): the other kinds take it, past their own share
    // (what a held kind is short waits for "Make the plan")
    const heldShort = () => CHS.filter((ch) => hold[holdKey(co, q, ch)]).reduce((a, ch) => a + Math.max(0, aimFor(co, ch, q) - sum(Lc(ch))), 0);
    CHS.forEach((ch) => {
      const rest = T - sum(L()) - heldShort(); if (rest <= onTol(co) || hold[holdKey(co, q, ch)]) return;
      const b = sum(L()); suggest(co, ch, q, rest, true);
      if (T - sum(L()) > 1) grow(co, ch, r, T - sum(L()));
      added += sum(L()) - b;
    });
    respace(co);
    return { added, trimmed, moved: Math.abs(sum(L()) - t0) > 1 || added > 1 || trimmed > 1 };
  }
  // where each company's quarters stand against their targets (only the quarters with a plan, not over)
  function projGaps(onlyCo, onlyQ) {
    const S = state.plannerSettings, cut = missCut(), out = [];
    cqCache = null;
    state.groupCos.forEach((c) => QS.forEach((q) => {
      if (qOver(q) || (onlyCo && (c.id !== onlyCo || q !== onlyQ))) return;
      const r = periodRange(q), mine = state.invPlan.filter((i) => i.co === c.id && inRange(i.date, r));
      if (!mine.length) return;
      const per = CHS.map((ch) => { const have = mine.filter((i) => i.channel === ch && counts(i, cut)).reduce((a, i) => a + (+i.net || 0), 0), t = aimFor(c.id, ch, q); return { ch, have, t, gap: t - have, held: !!(S.autoHold || {})[holdKey(c.id, q, ch)] }; });
      const have = per.reduce((a, x) => a + x.have, 0), t = per.reduce((a, x) => a + x.t, 0);
      if (!plannedQ(c.id, q, mine.reduce((a, i) => a + (+i.net || 0), 0), t)) return;   // missed ones count here: they were planned
      out.push({ c, q, per, have, t, gap: t - have, missed: mine.filter((i) => !counts(i, cut)).length, carry: CHS.reduce((a, ch) => a + carryIn(c.id, ch, q), 0), alloc: allocOk(c.id) });
    }));
    return out;
  }
  // off projection: the quarter's total is off (the kinds may differ from their own projections when group sides or
  // real invoices force it; the plan still keeps the total)
  const offProj = (g) => g.alloc && Math.abs(g.gap) > Math.max(onTol(g.c.id), g.t * 0.001);   // within 0.1% is on projection
  const mixOff = (g) => g.per.some((x) => !x.held && Math.abs(x.gap) > Math.max(onTol(g.c.id), g.t * 0.02));
  // after every change: the quarters off target are brought back (each one tried again only once something changes)
  let balancing = false; const balMemo = new Map();
  function keepOnProjection(force) {
    const S = state.plannerSettings, res = { changed: false, added: 0, trimmed: 0, cos: new Set() };
    if (balancing || (!S.autoBal && !force) || !state.invPlan.length || !state.vatReg.length) return res;
    balancing = true;
    try {
      const gm = new Map(state.groupCos.map((c) => [ekey(c.name), c])), hold = S.autoHold || {};
      const ms = mergeSmall(gm); if (ms.n) { res.changed = true; res.merged = ms.n; ms.cos.forEach((c) => res.cos.add(c)); }
      projGaps().filter((g) => g.alloc && (offProj(g) || mixOff(g))).forEach((g) => {
        const key = g.c.id + '|' + g.q, sig = g.per.map((x) => Math.round(x.have / 100) + ':' + Math.round(x.t / 100)).join(',');
        if (!force && balMemo.get(key) === sig) return;
        const r = fixQuarter(g.c.id, g.q, gm, hold); cqCache = null;
        if (r.moved) { res.changed = true; res.added += r.added; res.trimmed += r.trimmed; res.cos.add(g.c.id); }
        const after = projGaps(g.c.id, g.q)[0];
        balMemo.set(key, after ? after.per.map((x) => Math.round(x.have / 100) + ':' + Math.round(x.t / 100)).join(',') : '');
      });
    } finally { balancing = false; cqCache = null; }
    return res;
  }
  // planned invoices below the smallest planned invoice (made before it existed, or left by trimming) go onto the
  // biggest other planned invoice of the same company, kind and quarter: the total stays the same
  function mergeSmall(gm) {
    const y = String(state.plannerSettings.year), cut = missCut(), linked = new Set(state.invPlan.filter((x) => x.linkOf).map((x) => x.linkOf)), out = { n: 0, cos: new Set() };
    const plain = (x) => free(x) && !x.chain && !x.linkOf && !linked.has(x.id) && String(x.date || '').slice(0, 4) === y && counts(x, cut) && !linkNeeds(x, gm).length;
    state.invPlan.filter((x) => plain(x) && (+x.net || 0) < floorFor(x.co)).forEach((x) => {
      if (!state.invPlan.includes(x)) return;
      const r = periodRange(qOf(x.date)), sib = state.invPlan.filter((z) => z !== x && z.co === x.co && z.channel === x.channel && inRange(z.date, r) && plain(z)).sort((a, b) => (+b.net || 0) - (+a.net || 0))[0];
      if (!sib) return;
      priceInvoice(sib, (+sib.net || 0) + (+x.net || 0)); schedule(sib);
      state.invPlan = state.invPlan.filter((z) => z !== x); out.n++; out.cos.add(x.co);
    });
    // tied ones (a BL chain, or an invoice a group company's side follows) cannot go onto another: they are made up to
    // the smallest planned invoice (a little over, so the sides that follow it at a lower price are above it too); the
    // companies concerned are then trimmed back to their projection elsewhere
    const up = (x) => { priceMin(x, floorFor(x.co) * 1.1, floorFor(x.co) * 1.1); schedule(x); };
    const C = new Map(); state.invPlan.forEach((t) => { if (t.chain) (C.get(t.chain) || C.set(t.chain, []).get(t.chain)).push(t); });
    C.forEach((g) => {
      if (!g.every(free) || String(g[0].date || '').slice(0, 4) !== y || g.some((t) => t.bill)) return;
      if (liftChain(g, 1.1)) { out.n++; g.forEach((t) => out.cos.add(t.co)); }
    });
    state.invPlan.filter((M) => linked.has(M.id) && !M.chain && free(M) && String(M.date || '').slice(0, 4) === y && counts(M, cut) && (+M.net || 0) < floorFor(M.co)).forEach((M) => {
      up(M); out.n++; out.cos.add(M.co);
      state.invPlan.filter((F) => F.linkOf === M.id).forEach((F) => { syncLink(F, M); out.cos.add(F.co); });
    });
    out.cos.forEach((c) => respace(c));
    return out;
  }
  // why a quarter is still off target, in words
  function gapWhy(g) {
    if (!g.alloc) return ['not allocated (VAT registration)'];
    const tol = onTol(g.c.id), out = [];
    if (g.gap < -tol) {
      // over: what the plan cannot take off
      const r = periodRange(g.q), cut = missCut(), gm = new Map(state.groupCos.map((c) => [ekey(c.name), c])), masters = new Set(state.invPlan.filter((x) => x.linkOf).map((x) => x.linkOf));
      const kinds = [['confirmed or added by hand', (x) => x.status === 'confirmed' || x.manual], ['on real BLs', (x) => x.bill], ['in approved registers', (x) => regLocked(x)],
        ['group-company sides (they follow the other company\'s invoice)', (x) => x.linkOf || masters.has(x.id) || linkNeeds(x, gm).length], ['in BL chains', (x) => x.chain], ['dated before today', (x) => x.date < TODAY]];
      const tot = kinds.map(() => 0);
      state.invPlan.forEach((x) => { if (x.co !== g.c.id || !inRange(x.date, r) || !counts(x, cut)) return; const k = kinds.findIndex(([, f]) => f(x)); if (k >= 0) tot[k] += +x.net || 0; });
      out.push(`AED ${fmt(-g.gap)} over${state.plannerSettings.autoBal ? ', and nothing planned is left to take off' : ' (automatic adjustment is off: "Check now")'}. It is made of: ${kinds.map(([l], k) => (tot[k] > 1 ? `${l} AED ${fmt(tot[k])}` : '')).filter(Boolean).join('; ')}.`);
    } else if (g.gap > tol) {
      g.per.filter((x) => x.gap > tol).forEach((x) => out.push(`${CH[x.ch]}: AED ${fmt(x.gap)} short; ${x.held ? 'cleared with the clear button, so not planned again until "Make the plan"' : suggestWhy(g.c.id, x.ch, g.q, Math.min(x.gap, g.gap))}`));
      if (!out.length) out.push(`AED ${fmt(g.gap)} short, spread over its kinds`);
      if (!g.per.some((x) => x.held && x.gap > tol)) out.push('the other kinds could not take it either');
    }
    return out;
  }
  // the reason suggest gives for not planning, without planning anything
  function suggestWhy(co, ch, q, gap) {
    if (!allocOk(co)) return 'not allocated (VAT registration)';
    const el = eligible(co, ch), elAny = eligible(co, ch, true);
    if (!el.buyers.length) return elAny.buyers.length ? 'none of its buyers buys its products (product list)' : `no ${ch === 'VAT' ? 'VAT-registered UAE' : ch === 'BL' ? 'overseas' : 'HK'} buyers in the mapping`;
    if (ch !== 'HK' && !el.suppliers.length) return elAny.suppliers.length ? 'none of its suppliers sells its products (product list)' : 'no VAT-registered UAE suppliers in the mapping';
    { const shut = lockedWeeks(); if (!saleDays(planRange(q), co).filter((d) => !shut.has(mondayOf(d))).length) return 'no business days left in the quarter outside weeks whose register is approved'; }
    if (gap < minSale(co)) return `below the minimum invoice (AED ${fmt(minSale(co))}) and no later planned invoice to add it to`;
    return 'not enough planned invoices left to change';
  }
  // after BL chains (they even out the amounts of the trades they join) and group sides: bring each company's kinds of
  // invoice back to their projection for the period, topping up what is short and trimming what is over
  function balancePlan(p, cosIds) {
    const gm = new Map(state.groupCos.map((c) => [ekey(c.name), c])), range = periodRange(p), cut = missCut();
    const sum = (L) => L.reduce((s, x) => s + (+x.net || 0), 0), projFor = aimFor;
    cosIds.forEach((co) => {
      if (!allocOk(co)) return;
      const L = () => state.invPlan.filter((x) => x.co === co && inRange(x.date, range) && counts(x, cut)), Lc = (ch) => L().filter((x) => x.channel === ch), T = projFor(co, null, p);
      // each kind over its own projection is trimmed; then, if the company is still over in total (its linked or
      // chained invoices cannot be trimmed), its other kinds; a kind that is short is topped up, never past the total
      CHS.forEach((ch) => { const o = sum(Lc(ch)) - projFor(co, ch, p); if (o > 1) takeOff(co, Lc(ch), o, gm); });
      const o = sum(L()) - T; if (o > 1) takeOff(co, L(), o, gm);
      CHS.forEach((ch) => { const cap = Math.min(projFor(co, ch, p) - sum(Lc(ch)), T - sum(L())); if (cap > 1) suggest(co, ch, p, cap); });
    });
    cosIds.forEach((c) => respace(c));
  }
  // a BL chain that has lost a trade (deleted, re-planned or cleared): the planned trades left that bought from or sold to
  // the missing company get an outside supplier or buyer instead; what is still joined stays a chain, a lone trade is
  // an ordinary one again
  function repairChains(gm) {
    const C = new Map(); state.invPlan.forEach((i) => { if (i.chain) { if (!C.has(i.chain)) C.set(i.chain, []); C.get(i.chain).push(i); } });
    C.forEach((L) => {
      if (L.length >= (+L[0].chainLen || L.length)) return;
      L.sort((a, b) => (a.chainPos || 0) - (b.chainPos || 0));
      const inL = (name) => L.some((j) => ekey(coName(j.co)) === ekey(name));
      L.forEach((i) => {
        if (i.status !== 'suggested' || i.manual) return;
        if (i.buyer && gm.get(ekey(i.buyer)) && !inL(i.buyer)) { i.buyer = outsideParty(i.co, i.channel, 'buyers', []); i.creditDays = creditFor(i.co, 'B', i.buyer); }
        if (i.supplier && gm.get(ekey(i.supplier)) && !inL(i.supplier)) { i.supplier = outsideParty(i.co, i.channel, 'suppliers', []); i.purchaseCredit = creditFor(i.co, 'S', i.supplier); i.pdManual = false; i.payManual = false; priceInvoice(i); schedule(i); }
      });
      // split into runs that still sell to each other
      const runs = []; L.forEach((i) => { const r = runs[runs.length - 1], p = r && r[r.length - 1]; if (p && ekey(p.buyer) === ekey(coName(i.co)) && ekey(i.supplier) === ekey(coName(p.co))) r.push(i); else runs.push([i]); });
      runs.forEach((r) => { const id = r.length > 1 ? uid() : null; r.forEach((i, k) => { if (id) Object.assign(i, { chain: id, chainPos: k + 1, chainLen: r.length }); else { delete i.chain; delete i.chainPos; delete i.chainLen; delete i.ladder; } }); });
    });
  }
  // run after every change (from save): adds missing linked invoices, drops the ones whose invoice has gone or changed,
  // and keeps the rest in step with the invoice they were made for
  let kindFixed = 0;   // linked invoices whose kind was put right by the last syncLinks
  function syncLinks() {
    if (!state.groupCos.length || !state.invPlan.length) return { made: 0, dropped: 0 };
    const gm = new Map(state.groupCos.map((c) => [ekey(c.name), c]));
    let made = 0, dropped = 0; kindFixed = 0;
    repairChains(gm);
    for (let pass = 0; pass < 4; pass++) {
      const byId = new Map(state.invPlan.map((i) => [i.id, i])), have = new Map(), gone = [], touched = new Set();
      state.invPlan.forEach((F) => {
        if (!F.linkOf) return;
        const M = byId.get(F.linkOf), k = F.linkOf + '|' + F.linkSide;
        if (M && !have.has(k) && linkNeeds(M, gm).some((n) => n.side === F.linkSide && n.G.id === F.co)) { have.set(k, F); return; }
        if (F.status === 'suggested' && !F.manual) gone.push(F); else { delete F.linkOf; delete F.linkSide; }
      });
      if (gone.length) { const g = new Set(gone); state.invPlan = state.invPlan.filter((x) => !g.has(x)); dropped += gone.length; }
      have.forEach((F) => {
        const own = F.linkSide === 'sup' ? 'supplier' : 'buyer', M = byId.get(F.linkOf), free = F.status === 'suggested' && !F.manual && !regLocked(F);
        // planned before the kinds went by where the goods go (a BL export's group supplier was a VAT invoice)
        const ch = linkChannel(M, F.linkSide);
        if (free && F.channel !== ch) { F.channel = ch; F[own] = linkParty(state.groupCos.find((c) => c.id === F.co), ch, F.linkSide, coName(M.co), M.product); kindFixed++; }
        if (free && F[own] && isGroup(F[own])) F[own] = linkParty(state.groupCos.find((c) => c.id === F.co), F.channel, F.linkSide, coName(M.co), M.product);
        syncLink(F, M); touched.add(F.co); touched.add(M.co);
      });
      const fresh = [];
      state.invPlan.slice().forEach((M) => linkNeeds(M, gm).forEach(({ side, G }) => { if (!have.has(M.id + '|' + side)) fresh.push(makeLink(M, side, G)); }));
      fresh.forEach((F) => { makeRoom(F, gm); touched.add(F.co); });
      made += fresh.length;
      // what a dropped linked invoice counted for goes back into its company's plan, if that quarter is planned
      gone.forEach((F) => {
        if (+F.date.slice(0, 4) !== +state.plannerSettings.year) return;
        const q = qOf(F.date), r = periodRange(q), tot = () => state.invPlan.filter((x) => x.co === F.co && inRange(x.date, r)).reduce((s, x) => s + (+x.net || 0), 0);
        if (!state.invPlan.some((x) => x.co === F.co && x.status === 'suggested' && inRange(x.date, r))) return;
        // its own kind first, then the others that still have room
        let left = +F.net || 0;
        [F.channel, ...CHS.filter((c) => c !== F.channel)].forEach((ch) => { if (left <= 1) return; const t0 = tot(); suggest(F.co, ch, q, left); left -= tot() - t0; });
        touched.add(F.co);
      });
      touched.forEach((c) => respace(c));
      if (!fresh.length && !gone.length) break;
    }
    return { made, dropped };
  }
  // an invoice added or made bigger by hand: the same amount comes off planned invoices later on (same company and
  // channel, picked at random), shrinking one or dropping whole ones, so the plan still adds up to the projection
  function offsetFuture(inv, delta) {
    let left = delta; if (!(left > 1)) return 0;
    const cands = state.invPlan.filter((x) => x !== inv && x.co === inv.co && x.channel === inv.channel && x.status === 'suggested' && !x.manual && !x.bill && !regLocked(x) && x.date > inv.date && x.date >= TODAY)
      .map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const mn = floorFor(inv.co); let changed = 0;
    for (const x of cands) {
      if (left <= 1) break;
      if (+x.net - left >= mn) { priceMin(x, +x.net - left, mn); left = 0; changed++; break; }
      left -= +x.net || 0; state.invPlan = state.invPlan.filter((y) => y !== x); changed++;
    }
    respace(inv.co);
    return changed;
  }
  // a random sale day, weeks chosen by their weight
  function weightedDay(coId, days, range) {
    const weeks = weeksOf(range), w = weekWeights(coId, range), by = weeks.map(([a, b]) => days.filter((d) => d >= a && d <= b));
    const ww = w.map((x, k) => (by[k].length ? x : 0)), tot = ww.reduce((a, b) => a + b, 0);
    if (!tot) return pick(days);
    let r = Math.random() * tot; for (let k = 0; k < ww.length; k++) { r -= ww[k]; if (r <= 0 && by[k].length) return pick(by[k]); }
    return pick(days);
  }
  function saleDays(range, coId) {
    const lead = leadOf(coId);
    return businessDays(...range).filter((d) => bizAdd(d, -lead) >= range[0]);
  }
  // minimum invoice value per company (net of VAT); sales are sized so the purchase behind them is above it too
  const minInv = (coId) => { const c = coById(coId); return c && +c.minInv > 0 ? +c.minInv : 0; };
  const minSale = (coId) => { const m = minInv(coId); return m ? m / Math.max(0.01, 1 - marginOf(coId)) : 0; };
  // the smallest invoice the plan makes on its own (net of VAT): the company's minimum, else the plan-wide one
  // ("Smallest planned invoice", AED 100,000). Less than that is never planned as an invoice of its own: it goes onto
  // another planned invoice instead
  const floorFor = (coId) => Math.max(minSale(coId), +state.plannerSettings.minPlan || 0, 1000);
  function planRange(p) { const r = periodRange(p); return [r[0] < TODAY && TODAY <= r[1] ? TODAY : r[0], r[1]]; }
  // propose invoices to close the gap between the projection and what is already raised or proposed
  function replanCompany(coId) {
    const qs = new Set(state.invPlan.filter((i) => i.co === coId && i.status === 'suggested').map((i) => 'Q' + Math.ceil(+i.date.slice(5, 7) / 3)));
    if (!qs.size) return 0;
    state.invPlan = state.invPlan.filter((i) => !(i.co === coId && i.status === 'suggested' && !i.bill));
    let n = 0; qs.forEach((q) => CHS.forEach((ch) => (n += suggest(coId, ch, q).n)));
    return n;
  }
  // cap: plan at most this much (a linked invoice's amount going back into the plan)
  // beyond: plan cap even past this kind's own projection (the quarter's total is short and the other kinds cannot take it)
  function suggest(coId, ch, p, cap, beyond) {
    const range = periodRange(p), target = aimFor(coId, ch, p), cut = missCut();
    const have = state.invPlan.filter((i) => i.co === coId && i.channel === ch && inRange(i.date, range) && counts(i, cut)).reduce((s, i) => s + (+i.net || 0), 0);
    const gap = beyond && cap != null ? cap : Math.min(target - have, cap == null ? Infinity : cap);
    if (!state.vatReg.length) return { n: 0, why: 'load the VAT registration list first (VAT registration tab)' };
    if (!allocOk(coId)) return { n: 0, why: vatOf(coName(coId)) === 'NO' ? 'not VAT registered, so not allocated' : 'VAT status not given, so not allocated' };
    if (gap <= 1) return { n: 0, why: target ? 'already covered' : 'no projection' };
    const el = eligible(coId, ch);
    const elAny = eligible(coId, ch, true);
    if (!el.buyers.length) return { n: 0, why: elAny.buyers.length ? `none of its ${ch === 'VAT' ? 'UAE' : ch === 'BL' ? 'overseas' : 'HK'} buyers buys its products (product list)` : `no ${ch === 'VAT' ? 'VAT-registered UAE' : ch === 'BL' ? 'overseas' : 'HK'} buyers in the mapping` };
    if (ch !== 'HK' && !el.suppliers.length) return { n: 0, why: elAny.suppliers.length ? 'none of its UAE suppliers sells its products (product list)' : 'no VAT-registered UAE suppliers in the mapping' };
    const CS = cset(coId), avg = CS.avg[ch], sp = +CS.spread || 0, mn = floorFor(coId);
    const n = mn ? Math.min(Math.max(1, Math.round(gap / Math.max(avg, mn))), Math.floor(gap / mn)) : Math.max(1, Math.round(gap / avg));
    if (n < 1) return { n: 0, why: `what is left (${fmt(gap)}) is below the smallest planned invoice (${fmt(mn)})` };
    // each invoice gets the minimum, the rest is shared out at random (± size variation)
    const w = Array.from({ length: n }, () => 1 - sp + Math.random() * 2 * sp), ws = w.reduce((a, b) => a + b, 0), extra = gap - n * mn;
    const bu = useCount(coId, ch, range, 'buyer'), su = useCount(coId, ch, range, 'supplier');
    const buyers = [...el.buyers].sort((a, b) => (bu.get(ekey(a)) || 0) - (bu.get(ekey(b)) || 0) || Math.random() - 0.5);
    const sups = [...el.suppliers].sort((a, b) => (su.get(ekey(a)) || 0) - (su.get(ekey(b)) || 0) || Math.random() - 0.5);
    // never into a week whose register is approved (it was sent as it is)
    const shut = lockedWeeks(), days = saleDays(planRange(p), coId).filter((d) => !shut.has(mondayOf(d))); if (!days.length) return { n: 0, why: 'no business days left in the period (or only in weeks whose register is approved)' };
    const dates = Array.from({ length: n }, () => weightedDay(coId, days, periodRange(p))).sort();   // random dates, following the weekly targets
    let left = gap;
    for (let i = 0; i < n; i++) {
      // the next buyer that buys something the company sells and one of its suppliers sells; else the next buyer anyway
      let buyer = buyers[i % buyers.length], g = null;
      for (let t = 0; t < buyers.length && !g; t++) { const b = buyers[(i + t) % buyers.length], r = mapRow(coId, 'B', b); g = chooseGoods(coId, ch, b, sups, su, r && r.product, null, true); if (g) buyer = b; }
      const brow = mapRow(coId, 'B', buyer);
      if (!g) g = chooseGoods(coId, ch, buyer, sups, su, brow && brow.product, null, false);
      const prod = g.prod, supplier = g.supplier || '';
      if (supplier) su.set(ekey(supplier), (su.get(ekey(supplier)) || 0) + 1);
      const inv = { id: uid(), co: coId, channel: ch, status: 'suggested', date: dates[i], invNo: '', buyer, supplier,
        productId: prod ? prod.id : '', product: prod ? prod.name : (brow && brow.product) || (services(coId) ? 'Services' : ''), unit: prod ? prod.unit : '', qty: null, rate: null, net: 0,
        creditDays: creditFor(coId, 'B', buyer), purchaseCredit: creditFor(coId, 'S', supplier), note: '' };
      priceInvoice(inv, i === n - 1 ? Math.max(left, mn) : mn + (extra * w[i]) / ws);
      if (mn && inv.rate && inv.net < mn) { inv.qty = Math.ceil(mn / inv.rate); priceInvoice(inv); }
      left -= inv.net;
      state.invPlan.push(inv); schedule(inv);
    }
    respace(coId);
    return { n };
  }
  // pick another buyer, supplier, product and date for a suggested invoice; the amount stays about the same
  function reshuffle(inv, p) {
    const el = eligible(inv.co, inv.channel), range = periodRange(p && p !== 'Y' ? p : 'Q' + Math.ceil(+inv.date.slice(5, 7) / 3));
    const bu = useCount(inv.co, inv.channel, range, 'buyer');
    const ob = el.buyers.filter((b) => ekey(b) !== ekey(inv.buyer));
    if (ob.length) { const min = Math.min(...ob.map((b) => bu.get(ekey(b)) || 0)); inv.buyer = pick(ob.filter((b) => (bu.get(ekey(b)) || 0) <= min + 1)); }
    const os = el.suppliers.filter((s) => ekey(s) !== ekey(inv.supplier));
    const days = saleDays([range[0] < TODAY && TODAY <= range[1] ? TODAY : range[0], range[1]], inv.co); if (days.length) inv.date = pick(days);
    const brow = mapRow(inv.co, 'B', inv.buyer), su = new Map();
    const g = chooseGoods(inv.co, inv.channel, inv.buyer, os.length ? os : el.suppliers, su, brow && brow.product, inv.productId, false), prod = g.prod;
    if (g.supplier) inv.supplier = g.supplier;
    const net = +inv.net;
    if (prod) { inv.productId = prod.id; inv.product = prod.name; inv.unit = prod.unit || ''; } else if (brow && brow.product && !inv.productId) inv.product = brow.product;
    inv.creditDays = creditFor(inv.co, 'B', inv.buyer); inv.purchaseCredit = creditFor(inv.co, 'S', inv.supplier);
    inv.pdManual = false; inv.payManual = false; delete inv.chain; delete inv.chainPos; delete inv.chainLen; delete inv.ladder;
    priceInvoice(inv, net); schedule(inv); respace(inv.co);
  }
  function settledOf(invId, side) { return state.bankSettled.filter((s) => s.invId === invId && s.side === side).reduce((a, s) => a + (+s.amount || 0), 0); }

  // ================================================================ UI state
  const ui = { week: '', openCo: '', vatFilter: 'all', bankFilter: 'group', invView: 'simple', ageSide: 'R', ageView: 'party', asOf: TODAY, tab: 'mapping', co: null, mapView: 'company', unlocked: {}, showFlags: false, projCo: null, period: 'Q1', ch: 'VAT', invCo: '', recFilter: 'open', bank: null, armed: null, showSettled: false };
  const TABS = [['mapping', 'Buyer–supplier mapping', 'map'], ['projection', 'Projection', 'chart'], ['invoices', 'Invoice planning', 'doc'], ['bills', 'Bills of lading', 'ship'], ['recon', 'Reconciliation & credit', 'bank'], ['ageing', 'Ageing', 'clock'], ['parties', 'Party details', 'users'], ['vat', 'VAT registration', 'shield'], ['banks', 'Bank accounts', 'card']];
  const arm = (key) => { if (ui.armed === key) { ui.armed = null; return true; } ui.armed = key; render(); toast('Click again to confirm.'); setTimeout(() => { if (ui.armed === key) { ui.armed = null; render(); } }, 4000); return false; };

  function render() {
    if (ensureSplits() | ensureSets()) save();
    invalidate();
    const f = flags(), errs = f.list.filter((x) => x.lvl === 'err').length + f.list.filter((x) => x.lvl === 'warn').length;
    const rem = reminders().filter((r) => r.balance > 0.5 && r.days <= 7).length;
    const nBank = bankRows().filter((r) => r.group && r.st !== 'ok' && r.st !== 'none').length;
    const blDue = blPools(periodRange('Y')).filter((b) => !b.bill && b.date <= addDays(TODAY, 7) && b.trades.some((t) => t.status === 'suggested')).length;
    const badge = { bills: blDue ? `<span class="cnt bad">${blDue}</span>` : '', banks: nBank ? `<span class="cnt">${nBank}</span>` : '', vat: state.vatReg.length ? '' : '<span class="cnt bad">!</span>', mapping: errs ? `<span class="cnt bad">${errs}</span>` : '', recon: rem ? `<span class="cnt bad">${rem}</span>` : '', invoices: (() => { const n = state.invPlan.filter((i) => i.status === 'suggested').length; return n ? `<span class="cnt">${n}</span>` : ''; })() };
    $('#nav').innerHTML = TABS.map(([k, l, ic]) => `<button data-tab="${k}" class="${ui.tab === k ? 'on' : ''}">${I[ic]}<span class="l">${l}</span>${badge[k] || ''}</button>`).join('');
    const nConf = state.invPlan.filter((i) => i.status === 'confirmed').length;
    const av = document.getElementById('appver'); if (av) av.textContent = `UAE · ${state.plannerSettings.year} · v${VERSION}`;
    $('#sidefoot').innerHTML = (newVersion ? `<div class="upd">Version ${esc(newVersion)} is available.<br><a href="#" data-act="reload">Reload to update</a></div>` : '') + `${state.groupCos.length} companies, ${state.partyMap.length} mapping rows<br>${nConf} invoices confirmed<br><br>` +
      (Store.mode === 'server' ? `Signed in as <b>${esc(Store.user)}</b> &nbsp;<span id="save-status" style="${saveStatus[1] ? 'color:var(--bad)' : ''}">${saveStatus[0]}</span><br><a href="/account">Account</a>${Store.admin ? ' &nbsp; <a href="/users">Users</a>' : ''} &nbsp; <a href="#" data-act="logout">Log out</a>`
        : 'Data stays in this browser.<br><a href="#" data-act="backup">Download backup</a> &nbsp; <a href="#" data-act="restore">Restore</a>') +
      `<div class="seg theme" role="group" aria-label="Appearance">${[['auto', 'Auto'], ['light', I.sun], ['dark', I.moon]].map(([k, l]) => `<button data-theme-set="${k}" class="${theme() === k ? 'on' : ''}" title="${k === 'auto' ? 'Match the system' : k[0].toUpperCase() + k.slice(1)}">${l}</button>`).join('')}</div>`;
    const v = $('#view');
    if (ui.tab === 'mapping') { $('#top').innerHTML = topBar('Buyer–supplier mapping'); v.innerHTML = viewMapping(); }
    else if (ui.tab === 'projection') { $('#top').innerHTML = topBar('Projection'); v.innerHTML = viewProjection(); }
    else if (ui.tab === 'invoices') { $('#top').innerHTML = topBar('Invoice planning', true); v.innerHTML = viewInvoices(); }
    else if (ui.tab === 'bills') { $('#top').innerHTML = topBar('Bills of lading', true); v.innerHTML = viewBills(); }
    else if (ui.tab === 'recon') { $('#top').innerHTML = topBar('Reconciliation & credit', true); v.innerHTML = viewRecon(); }
    else if (ui.tab === 'ageing') { $('#top').innerHTML = topBar('Ageing', 'asof'); v.innerHTML = viewAgeing(); }
    else if (ui.tab === 'vat') { $('#top').innerHTML = topBar('VAT registration'); v.innerHTML = viewVat(); }
    else if (ui.tab === 'parties') { $('#top').innerHTML = topBar('Party details'); v.innerHTML = viewParties(); }
    else { $('#top').innerHTML = topBar('Bank accounts'); v.innerHTML = viewBanks(); }
    requestAnimationFrame(() => $$('.rings circle[data-off]').forEach((c) => (c.style.strokeDashoffset = c.dataset.off)));
    closeFilter(); tableFilters(); stickHeads();
  }

  // ================================================================ column filters on every table (like Excel)
  // Every column with a heading gets a filter button: tick the values to show. Filters last for the session and apply
  // to every table with the same headings on the tab (e.g. all the company lists in Invoice planning).
  const filt = {};   // table key → { column → Set of values shown }
  let fpop = null;
  const BLANK = '(Blank)';
  const cellVal = (td) => {
    if (!td) return '';
    const sel = td.querySelector('select'); if (sel) return ((sel.selectedOptions[0] || {}).textContent || '').trim();
    const inp = td.querySelector('input:not([type=checkbox])'); if (inp) return String(inp.value).trim();
    return td.textContent.replace(/\s+/g, ' ').trim();
  };
  function headLeaves(thead) {   // the heading cell over each column (two-row headings handled)
    const grid = [];
    [...thead.rows].forEach((tr, r) => { grid[r] = grid[r] || []; let c = 0;
      [...tr.cells].forEach((th) => { while (grid[r][c]) c++; const rs = th.rowSpan || 1, cs = th.colSpan || 1;
        for (let a = 0; a < rs; a++) for (let b = 0; b < cs; b++) { grid[r + a] = grid[r + a] || []; grid[r + a][c + b] = th; } c += cs; }); });
    return (grid[grid.length - 1] || []).map((th) => (th && (th.colSpan || 1) === 1 ? th : null));
  }
  const rowCells = (tr) => ([...tr.cells].some((td) => (td.colSpan || 1) > 1) ? null : [...tr.cells]);
  const tKey = (t) => ui.tab + '|' + [...t.tHead.rows].map((r) => [...r.cells].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join('¦')).join('/');
  const tablesOf = (key) => $$('#view table').filter((t) => t.tHead && t.tBodies[0] && t.dataset.fk === key);
  const dataRows = (t) => { const n = headLeaves(t.tHead).length; return [...t.tBodies[0].rows].filter((tr) => !tr.classList.contains('tot') && (rowCells(tr) || []).length === n); };
  const passes = (cells, F, skip) => Object.keys(F).every((c) => +c === skip || F[c].has(cellVal(cells[+c]) || BLANK));
  // headers with more than one row: each row stays put under the one above it while the table scrolls
  function stickHeads() {
    document.querySelectorAll('thead').forEach((th) => {
      const rows = [...th.rows]; if (rows.length < 2) return;
      let top = 0;
      rows.forEach((r) => { [...r.cells].forEach((c) => { c.style.top = top + 'px'; }); const hs = [...r.cells].filter((c) => (c.rowSpan || 1) === 1).map((c) => c.getBoundingClientRect().height); top += hs.length ? Math.min(...hs) : r.getBoundingClientRect().height; });
    });
  }
  window.addEventListener('resize', () => stickHeads());
  function tableFilters() {
    $$('#view table').forEach((t) => {
      if (!t.tHead || !t.tBodies[0] || t.classList.contains('matrix')) return;
      const key = tKey(t); t.dataset.fk = key;
      if (dataRows(t).length < 2 && !filt[key]) return;
      headLeaves(t.tHead).forEach((th, c) => {
        if (!th || !th.textContent.trim() || th.querySelector('.fbtn')) return;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fbtn'; b.dataset.fc = c; b.title = 'Filter';
        b.setAttribute('aria-label', 'Filter ' + th.textContent.trim());
        b.innerHTML = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M2 3h12l-4.6 5.4V13l-2.8-1.4V8.4z" fill="currentColor"/></svg>';
        th.appendChild(b);
      });
      applyFilter(t);
    });
  }
  function applyFilter(t) {
    const key = t.dataset.fk, F = filt[key] || {}, on = Object.keys(F).length;
    const all = dataRows(t); let shown = 0;
    let group = null, groupAny = false;
    const endGroup = () => { if (group) group.hidden = !groupAny; };
    [...t.tBodies[0].rows].forEach((tr) => {
      const cells = rowCells(tr);
      if (!cells || cells.length !== headLeaves(t.tHead).length) { if (!tr.classList.contains('tot')) { endGroup(); group = tr; groupAny = false; } return; }
      if (tr.classList.contains('tot')) return;
      const ok = !on || passes(cells, F); tr.hidden = !ok; if (ok) { shown++; groupAny = true; }
    });
    endGroup(); if (!on && group) group.hidden = false;
    t.querySelectorAll('.fbtn').forEach((b) => b.classList.toggle('on', !!F[b.dataset.fc]));
    const box = t.closest('.tw') || t, prev = box.previousElementSibling;
    if (prev && prev.classList.contains('fbar')) prev.remove();
    if (on) {
      const bar = document.createElement('div'); bar.className = 'fbar';
      bar.innerHTML = `<span>Filtered: showing <b>${shown}</b> of ${all.length} rows</span><button type="button" class="btn sm fclear">Clear filters</button>`;
      box.parentNode.insertBefore(bar, box);
    }
  }
  function closeFilter() { if (fpop) { fpop.remove(); fpop = null; } }
  function openFilter(btn) {
    closeFilter();
    const t = btn.closest('table'), key = t.dataset.fk, c = +btn.dataset.fc, F = filt[key] || {};
    // values in this column, among rows that pass the other filters, across all tables with these headings
    const count = new Map();
    tablesOf(key).forEach((tt) => dataRows(tt).forEach((tr) => { const cells = rowCells(tr); if (!passes(cells, F, c)) return; const v = cellVal(cells[c]) || BLANK; count.set(v, (count.get(v) || 0) + 1); }));
    if (F[c]) F[c].forEach((v) => { if (!count.has(v)) count.set(v, 0); });
    const num = (v) => { const x = parseFloat(String(v).replace(/[, %]/g, '')); return isNaN(x) ? null : x; };
    const vals = [...count.keys()], numeric = vals.every((v) => v === BLANK || num(v) != null);
    vals.sort((a, b) => (a === BLANK) - (b === BLANK) || (numeric ? num(a) - num(b) : a.localeCompare(b, undefined, { numeric: true })));
    const sel = new Set(F[c] ? [...F[c]] : vals);
    const name = btn.parentNode.textContent.trim();
    const p = document.createElement('div'); p.className = 'fpop'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Filter ' + name);
    p.innerHTML = `<div class="fp-h">${esc(name)}</div><input type="search" class="fp-q" placeholder="Search" aria-label="Search values">
      <label class="fp-all"><input type="checkbox"> Select all</label><div class="fp-list"></div>
      <div class="fp-b"><button type="button" class="btn sm fp-clear">Clear</button><span class="sp"></span><button type="button" class="btn sm fp-cancel">Cancel</button><button type="button" class="btn sm pri fp-ok">OK</button></div>`;
    const list = p.querySelector('.fp-list'), q = p.querySelector('.fp-q'), all = p.querySelector('.fp-all input');
    const draw = () => {
      const term = q.value.trim().toLowerCase(), vis = vals.filter((v) => !term || v.toLowerCase().includes(term));
      list.innerHTML = vis.slice(0, 600).map((v) => `<label><input type="checkbox" value="${esc(v)}" ${sel.has(v) ? 'checked' : ''}><span>${esc(v)}</span><em>${count.get(v) || 0}</em></label>`).join('') + (vis.length > 600 ? `<div class="muted small">${vis.length - 600} more: type to narrow</div>` : '') + (!vis.length ? '<div class="muted small">No match</div>' : '');
      all.checked = vis.length && vis.every((v) => sel.has(v)); all.indeterminate = !all.checked && vis.some((v) => sel.has(v));
    };
    list.addEventListener('change', (e) => { const v = e.target.value; e.target.checked ? sel.add(v) : sel.delete(v); draw(); });
    all.addEventListener('change', () => { const term = q.value.trim().toLowerCase(); vals.filter((v) => !term || v.toLowerCase().includes(term)).forEach((v) => (all.checked ? sel.add(v) : sel.delete(v))); draw(); });
    q.addEventListener('input', draw);
    const done = (set) => {
      const G = filt[key] || (filt[key] = {});
      if (set === null || set.size === vals.length) delete G[c]; else G[c] = set;
      if (!Object.keys(G).length) delete filt[key];
      closeFilter(); tablesOf(key).forEach(applyFilter); btn.focus();
    };
    p.querySelector('.fp-ok').addEventListener('click', () => {
      const term = q.value.trim().toLowerCase();   // with a search typed, OK keeps the ticked values that match it
      done(new Set(term ? [...sel].filter((v) => v.toLowerCase().includes(term)) : sel));
    });
    p.querySelector('.fp-clear').addEventListener('click', () => done(null));
    p.querySelector('.fp-cancel').addEventListener('click', () => { closeFilter(); btn.focus(); });
    p.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeFilter(); btn.focus(); } if (e.key === 'Enter' && e.target === q) p.querySelector('.fp-ok').click(); });
    document.body.appendChild(p); fpop = p; draw();
    const r = btn.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight;
    p.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left - 10)) + 'px';
    p.style.top = (r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
    q.focus();
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.fbtn');
    if (b) { e.preventDefault(); e.stopPropagation(); fpop && fpop.dataset.for === b.dataset.fc + b.closest('table').dataset.fk ? closeFilter() : (openFilter(b), fpop && (fpop.dataset.for = b.dataset.fc + b.closest('table').dataset.fk)); return; }
    const cl = e.target.closest('.fclear');
    if (cl) { e.preventDefault(); e.stopPropagation(); const box = cl.closest('.fbar').nextElementSibling, t = box && (box.matches('table') ? box : box.querySelector('table')); if (t) { delete filt[t.dataset.fk]; tablesOf(t.dataset.fk).forEach(applyFilter); } return; }
    if (fpop && !e.target.closest('.fpop')) closeFilter();
  }, true);
  window.addEventListener('resize', closeFilter);
  window.addEventListener('scroll', () => $('#top').classList.toggle('scrolled', window.scrollY > 4), { passive: true });
  function periodOpts() {
    const ps = ['Y', ...QS, ...Array.from({ length: 12 }, (_, i) => 'M' + String(i + 1).padStart(2, '0'))];
    return ps.map((p) => `<option value="${p}" ${ui.period === p ? 'selected' : ''}>${periodLabel(p)}</option>`).join('');
  }
  function coOpts(sel, blank) { return (blank != null ? `<option value="">${esc(blank)}</option>` : '') + state.groupCos.map((c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join(''); }
  function topBar(title, withPeriod) {
    if (withPeriod === 'asof') return `<h1>${title}</h1><select data-ui="invCo" aria-label="Company">${coOpts(ui.invCo, 'All companies')}</select><label class="ctl">As of <input type="date" data-ui="asOf" value="${ui.asOf}"></label>`;
    return `<h1>${title}</h1>` + (withPeriod ? `<select data-ui="invCo" aria-label="Company">${coOpts(ui.invCo, 'All companies')}</select><select data-ui="period" aria-label="Period">${periodOpts()}</select>` : '');
  }
  const empty = (h, p, btn) => `<div class="card empty">${I.doc.replace('<svg', '<svg class="big"')}<h3>${h}</h3><p>${p}</p>${btn || ''}</div>`;

  // ---- make a buyer or supplier one of our group companies (or take that back). A new group company starts with no
  // buyers, suppliers or 2026 sales: add them (mapping, Projection) to plan its own invoices. Its side of trades with
  // the other group companies (they buy from it, or sell to it) is planned straight away.
  function makeGroup(name) {
    name = String(name || '').trim(); if (!name) return null;
    if (isGroup(name)) { toast(`${short(name)} is already a group company.`); return null; }
    const c = { id: uid(), name, tin: '', frozen: false, isNew: true };
    state.groupCos.push(c); state.groupCos.sort((a, b) => a.name.localeCompare(b.name));
    save(); render();
    toast(`${short(name)} is now a group company. Its side of trades with the group is planned; add its own buyers and suppliers (Buyer–supplier mapping) and its ${state.plannerSettings.year - 1} sales (Projection) to plan the rest.`);
    return c;
  }
  function unmakeGroup(name) {
    const c = state.groupCos.find((x) => ekey(x.name) === ekey(name)); if (!c) return;
    const own = state.partyMap.some((m) => m.co === c.id), conf = state.invPlan.some((i) => i.co === c.id && (i.status === 'confirmed' || i.manual));
    if (own || conf) { toast(`${short(c.name)} has ${own ? 'its own buyers and suppliers' : 'confirmed invoices'}. Delete it on the Buyer–supplier mapping tab (Delete company) if it is really not a group company.`); render(); return; }
    state.groupCos = state.groupCos.filter((x) => x !== c);
    state.invPlan = state.invPlan.filter((i) => i.co !== c.id);
    delete state.projection27.cos[c.id];
    save(); render(); toast(`${short(c.name)} is no longer a group company.`);
  }
  // ---------------------------------------------------------------- view: mapping
  function viewMapping() {
    if (!state.groupCos.length) return empty('No mapping loaded yet', 'Load the buyer–supplier mapping workbook (tab "Final Mapping List").', '<button class="btn pri" data-act="import-map">Load mapping workbook</button>');
    const f = flags();
    if (!ui.co || !coById(ui.co)) ui.co = state.groupCos[0].id;
    const nE = f.list.filter((x) => x.lvl === 'err').length, nW = f.list.filter((x) => x.lvl === 'warn').length, nI = f.list.filter((x) => x.lvl === 'info').length;
    let h = `<div class="toolbar">
      <div class="seg"><button data-ui-set="mapView=company" class="${ui.mapView === 'company' ? 'on' : ''}">Companies</button><button data-ui-set="mapView=matrix" class="${ui.mapView === 'matrix' ? 'on' : ''}">Repeat matrix</button></div>
      <button class="btn sm" data-act="toggle-flags" title="${ui.showFlags ? 'Hide' : 'Show'} every check">${nE ? `<span class="badge b-bad">${I.xc}${nE} ${nE === 1 ? 'error' : 'errors'}</span>` : `<span class="badge b-good">${I.check}No errors</span>`}${nW ? `<span class="badge b-warn">${I.alert}${nW} ${nW === 1 ? 'warning' : 'warnings'}</span>` : ''}<span class="badge b-n">${nI} notes</span></button>
      <span class="sp"></span>
      <button class="btn" data-act="import-map">${I.down}Load mapping</button><button class="btn" data-act="import-products">${I.down}Load products</button><button class="btn" data-act="export-map">${I.up}Export</button></div>`;
    if (ui.showFlags) h += flagsCard(f);
    if (ui.mapView === 'matrix') return h + matrixCard(f);
    const c = coById(ui.co), locked = c.frozen && !ui.unlocked[c.id];
    h += `<div class="layout"><div class="colist">${state.groupCos.map((x) => { const b = f.byCo[x.id] || {}; return `<button data-ui-set="co=${x.id}" class="${x.id === ui.co ? 'on' : ''}"><span class="nm" title="${esc(x.name)}">${esc(x.name)}</span>${x.frozen ? `<span class="lock" title="Finalized list">${I.lock}</span>` : ''}${x.isNew ? '<span class="badge b-acc">new</span>' : ''}${b.err ? `<span class="badge b-bad">${b.err}</span>` : ''}${b.warn ? `<span class="badge b-warn">${b.warn}</span>` : ''}</button>`; }).join('')}
      <div class="add"><input type="text" placeholder="Add a group company" id="new-co" class="wide-in"><button class="btn icon pri" data-act="add-co" title="Add group company">${I.plus}</button></div></div><div>`;
    const mine = state.partyMap.filter((m) => m.co === c.id), cf = f.list.filter((x) => x.co === c.id);
    const cnt = (role, reg) => mine.filter((m) => m.role === role && m.region === reg).length;
    h += `<div class="card"><div class="card-head"><div><h2>${esc(c.name)} ${c.frozen ? `<span class="badge b-acc">${locked ? I.lock : I.unlock}${locked ? 'Finalized, locked' : 'Finalized, unlocked'}</span>` : ''}</h2></div>
      <div class="actions">${c.frozen ? `<button class="btn sm ${ui.armed === 'unlock' ? 'danger arm' : ''}" data-act="lock">${locked ? 'Unlock to edit' : 'Lock again'}</button>` : ''}
      <button class="btn sm" data-act="freeze">${c.frozen ? 'Remove finalized status' : 'Mark as finalized'}</button>
      ${locked ? '' : `<button class="btn sm" data-act="add-row" data-role="B">${I.plus}Buyer</button><button class="btn sm" data-act="add-row" data-role="S">${I.plus}Supplier</button>`}
      <button class="btn sm danger ${ui.armed === 'del-co' ? 'arm' : ''}" data-act="del-co">Delete company</button></div></div>`;
    h += `<div class="sumline"><span>TIN <b>${esc(c.tin || '–')}</b></span><span>Buyers <b>${cnt('B', 'UAE')}</b> UAE, <b>${cnt('B', 'HK')}</b> HK, <b>${cnt('B', 'Other') + cnt('B', 'Unknown')}</b> other</span><span>Suppliers <b>${cnt('S', 'UAE')}</b> UAE, <b>${cnt('S', 'HK')}</b> HK, <b>${cnt('S', 'Other') + cnt('S', 'Unknown')}</b> other</span></div>`;
    if (cf.length) h += `<div class="note ${cf.some((x) => x.lvl !== 'info') ? 'warn' : ''}">${cf.map((x) => `<span class="flag ${x.lvl}">${esc(x.party ? x.party + ': ' : '')}${esc(x.msg)}</span>`).join('')}</div>`;
    h += `<datalist id="parties">${[...f.use.values()].map((u) => `<option value="${esc(u.name)}">`).join('')}</datalist>
      <div class="tw"><table class="map"><thead><tr><th>Role</th><th>Region</th><th>Country</th><th style="min-width:280px">Party</th><th>Product</th><th>Contact</th><th class="num">Credit days</th><th>Basis</th><th></th></tr></thead><tbody>`;
    ['B', 'S'].forEach((role) => {
      const rows = mine.filter((m) => m.role === role).sort((a, b) => REG.indexOf(a.region) - REG.indexOf(b.region));
      h += `<tr class="grp"><td colspan="9">${role === 'B' ? 'Buyers' : 'Suppliers'} <span class="muted" style="font-weight:400">${role === 'B' ? 'we sell to' : 'we buy from'}, ${rows.length}</span></td></tr>`;
      rows.forEach((m) => {
        const fl = f.byRow[m.id] || [], cls = fl.some((x) => x.lvl === 'err') ? 'err' : fl.some((x) => x.lvl === 'warn') ? 'warn' : '';
        const dis = locked ? 'disabled' : '';
        h += `<tr class="${cls}" data-id="${m.id}"><td><select data-m="role" ${dis}><option value="B" ${m.role === 'B' ? 'selected' : ''}>Buyer</option><option value="S" ${m.role === 'S' ? 'selected' : ''}>Supplier</option></select></td>
          <td><select data-m="region" ${dis}>${REG.map((r) => `<option ${m.region === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td>
          <td><input data-m="country" value="${esc(m.country)}" ${dis} style="width:100px"></td>
          <td><input data-m="party" value="${esc(m.party)}" list="parties" ${dis}>${fl.map((x) => `<span class="flag ${x.lvl}">${esc(x.msg)}</span>`).join('')}${isGroup(m.party) ? (() => { const g = state.groupCos.find((x) => ekey(x.name) === ekey(m.party)); return `<a href="#" class="flag info" data-ui-set="co=${g.id}" title="Open ${esc(g.name)}">group company ›</a>`; })() : m.party ? `<button class="linkbtn" data-act="make-group" title="Make ${esc(m.party)} one of our group companies">Make group company</button>` : ''}</td>
          <td><input data-m="product" value="${esc(m.product)}" ${dis}>${prodNote(m)}</td><td><input data-m="contact" value="${esc(m.contact)}" ${dis}></td>
          <td><input type="number" data-m="creditDays" value="${esc(m.creditDays)}" placeholder="${role === 'B' ? cset(m.co).saleCredit : cset(m.co).purchaseCredit}" ${dis} style="width:80px;min-width:70px"></td>
          <td class="small muted wrap">${esc(m.basis || '')}</td><td>${locked ? '' : `<button class="btn icon danger" data-act="del-row" title="Remove row">${I.x}</button>`}</td></tr>`;
      });
    });
    h += `</tbody></table></div></div>` + productsCard(c) + `</div></div>`;
    return h;
  }
  // an invoice whose buyer or supplier does not deal in its goods (product list)
  function goodsWarn(i) {
    if (!i.product || services(i.co) || !Object.keys(state.prodBook.deals).length) return '';
    const w = [i.buyer && !deals(i.buyer, i.product) ? 'the buyer does not buy' : '', i.supplier && !deals(i.supplier, i.product) ? 'the supplier does not sell' : ''].filter(Boolean);
    return w.length ? `<span class="flag warn" title="Product list: ${w.join(' and ')} ${esc(i.product)}">${w.length > 1 ? 'buyer, supplier' : w[0].includes('buyer') ? 'buyer' : 'supplier'} not in product list</span>` : '';
  }
  // what a party deals in, against the company's own products (product list)
  function prodNote(m) {
    if (!m.party || !Object.keys(state.prodBook.deals).length) return '';
    const d = dealsOf(m.party);
    if (!d) return '<span class="small muted" style="display:block" title="Not in the product list: planned with any of the company\'s products">not in the product list</span>';
    if (!hasList(m.co)) return `<span class="small muted" style="display:block">deals in ${d.size} products</span>`;
    const L = listed(m.co), both = L.filter((p) => d.has(pk(p.name)));
    return both.length ? `<span class="small muted" style="display:block" title="${esc(both.map((p) => p.name).join(', '))}">${both.length} of its ${L.length} products</span>` : '';
  }
  function flagsCard(f) {
    const ord = { err: 0, warn: 1, info: 2 };
    const l = [...f.list].sort((a, b) => ord[a.lvl] - ord[b.lvl]);
    return `<div class="card"><h2>All checks</h2><p class="sub">Errors must be fixed (a party may not be both buyer and supplier of one company). Warnings: two group companies that list each other in the same role. Notes: repetition and format.</p>
      <div class="tw" style="max-height:340px"><table><thead><tr><th>Level</th><th>Company</th><th>Party</th><th>Check</th><th></th></tr></thead><tbody>${l.map((x) => `<tr><td><span class="badge ${x.lvl === 'err' ? 'b-bad' : x.lvl === 'warn' ? 'b-warn' : 'b-n'}">${{ err: 'Error', warn: 'Warning', info: 'Note' }[x.lvl]}</span></td><td>${esc(x.co ? coName(x.co) : '–')}</td><td>${esc(x.party)}</td><td>${esc(x.msg)}</td><td>${x.co ? `<button class="btn sm" data-ui-set="co=${x.co}|mapView=company">Open</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No issues.</td></tr>'}</tbody></table></div></div>`;
  }
  function matrixCard(f) {
    const cs = state.groupCos;
    const rows = [...f.use.values()].sort((a, b) => b.cos.size - a.cos.size || a.name.localeCompare(b.name));
    let h = `<div class="card"><h2>Repeat matrix</h2><p class="sub">B = buyer of that company, S = supplier to it, red B/S = both (not allowed). Dark = the company itself.</p><div class="tw"><table class="matrix"><thead><tr><th>Party</th><th>Region</th>${cs.map((c) => `<th class="v" title="${esc(c.name)}">${esc(short(c.name))}</th>`).join('')}<th>Buyer to</th><th>Supplier to</th><th>Total</th></tr></thead><tbody>`;
    rows.forEach((u) => {
      const k = ekey(u.name); let nb = 0, ns = 0;
      const cells = cs.map((c) => {
        if (ekey(c.name) === k) return '<td class="me"></td>';
        const mm = state.partyMap.filter((m) => m.co === c.id && m.party && ekey(m.party) === k);
        const b = mm.some((m) => m.role === 'B'), s = mm.some((m) => m.role === 'S'); nb += b; ns += s;
        return b && s ? '<td class="bs">B/S</td>' : b ? '<td class="b">B</td>' : s ? '<td class="s">S</td>' : '<td></td>';
      }).join('');
      h += `<tr><td>${esc(u.name)}</td><td>${esc(u.region)}</td>${cells}<td>${nb}</td><td>${ns}</td><td><b>${u.cos.size}</b></td></tr>`;
    });
    return h + '</tbody></table></div></div>';
  }
  function productsCard(c) {
    const lst = hasList(c.id), ps = state.productList.filter((p) => p.co === c.id).sort((a, b) => (b.listed ? 1 : 0) - (a.listed ? 1 : 0) || String(a.category || '').localeCompare(String(b.category || '')));
    const PB = state.prodBook, vatSel = (p) => { const t = prodTax(p.name), v = t && t.zr ? 'zr' : t && t.rc ? 'rc' : 'std';
      return `<select data-ptax="1" title="${esc(t && t.basis ? t.basis : t ? 'Set in the app' : 'Not in the VAT rules: standard 5% assumed')}" style="width:140px;min-width:0">${[['std', 'Standard 5%'], ['zr', 'Zero rated'], ['rc', 'Reverse charge']].map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${t ? '' : '<span class="flag info">no rule</span>'}`; };
    const head = lst ? `Products this company deals in, from the product list (${esc(PB.file || 'workbook')}${PB.at ? ', ' + dLabel(PB.at) : ''}). Only these are planned, with a buyer that buys the product and a supplier that sells it.` : 'Used to build invoices (quantity × rate).';
    return `<div class="card"><div class="card-head"><div><h2>Products & rates</h2><p class="sub">${head} "Load products" takes the product list of all companies (with each product's zero rating and reverse charge), the product details of all companies, the invoice master's P&S register tab, or any list with Company, Product, Unit, Rate. Rates are AED per unit before VAT; a product without a rate is planned by amount. The VAT column applies to the product in every company.</p></div><button class="btn sm" data-act="add-prod">${I.plus}Product</button></div>
      <div class="tw"><table><thead><tr><th>Product</th><th title="The name every invoice uses for this product, the same in every company">Item name on invoices</th><th>Category</th><th>Unit</th><th class="num">Sale rate (AED)</th><th class="num">Bought at (AED)</th><th class="num">Typical qty</th><th>VAT in the UAE</th><th>Source</th><th></th></tr></thead><tbody>${ps.map((p) => `<tr data-pid="${p.id}" class="${lst && !p.listed ? 'muted' : ''}"><td><input data-p="name" value="${esc(p.name)}" style="min-width:260px">${lst && !p.listed ? '<span class="flag info">not in the product list, not planned</span>' : ''}</td><td><input data-item="1" value="${esc(itemName(p.name))}" style="min-width:200px" aria-label="Item name on invoices: ${esc(p.name)}"></td><td class="small">${esc(p.category || '–')}</td><td><input data-p="unit" value="${esc(p.unit)}" style="width:70px;min-width:60px"></td><td><input type="number" step="0.01" data-p="rate" value="${esc(p.rate)}" placeholder="${p.listed ? 'needed' : ''}"></td><td class="num">${p.buyRate ? fmt(p.buyRate, 2) : '–'}</td><td class="num">${p.qty ? fmt(p.qty, 2) : '–'}</td><td>${vatSel(p)}</td><td class="small muted">${p.src ? esc(p.src) + (p.rateFrom === 'bought + margin' ? ', rate = bought + margin' : p.rateFrom ? ', ' + esc(p.rateFrom) : '') : 'typed in'}</td><td><button class="btn icon danger" data-act="del-prod" title="Remove product">${I.x}</button></td></tr>`).join('') || '<tr><td colspan="10" class="muted">No products yet. Invoices are suggested by amount only.</td></tr>'}</tbody></table></div></div>`;
  }


  // Master audit file, tab "2026 Projection": Company, Revenue growth % (input), Revenue FY2026, Q1..Q4 2026 VAT Sales
  function readAudit(sh) {
    let n = 0; const miss = new Set();
    Object.values(sh).forEach((rows) => {
      const t = findTable(rows, { co: ['company'], g: opt(['revenue growth']), rev: opt(['revenue fy2026', 'revenue 2026']), Q1: ['q1 2026 vat sales'], Q2: ['q2 2026 vat sales'], Q3: ['q3 2026 vat sales'], Q4: ['q4 2026 vat sales'] }); if (!t) return;
      t.body.forEach((r) => {
        const name = String(r[t.idx.co] || '').trim(); if (!name || /^total/i.test(name)) return;
        const c = findCompany(name); if (!c) { miss.add(name); return; }
        const P = pc(c.id), qs = {}; let note = '';
        QS.forEach((q) => { const v = r[t.idx[q]]; if (num(v) != null) qs[q] = num(v); else if (v != null && String(v).trim()) note = String(v).trim(); });
        if (Object.keys(qs).length) { P.vat26 = qs; P.vatNote = ''; } else if (note && !hasVat26(c.id)) P.vatNote = note;
        const rev = t.idx.rev >= 0 ? num(r[t.idx.rev]) : null; if (rev) P.a2026 = Math.round(rev);
        const g = t.idx.g >= 0 ? num(r[t.idx.g]) : null;
        if (g != null && P.gSrc !== 'decided' && P.gSrc !== 'edited') { P.g27 = g; P.gSrc = '2026'; }
        n++;
      });
    });
    return { n, miss };
  }
  async function importAudit() {
    if (!state.groupCos.length) { toast('Load the mapping workbook first (Buyer–supplier mapping tab), then the audit file.'); return; }
    const file = await pickFile('.xlsx,.xls'); if (!file) return;
    const r = readAudit(await readSheets(file));
    save(); render(); toast(r.n ? `2026 VAT quarters loaded for ${r.n} group companies.` : 'No "2026 Projection" table found (Company, Q1–Q4 2026 VAT Sales).');
  }
  function viewProjection() {
    if (!state.groupCos.length) return empty('No companies yet', 'Load the mapping workbook first (Buyer–supplier mapping tab).');
    const y = state.plannerSettings.year;
    // the three kinds of invoice, in plain words
    const KINDS = [['VAT', 'VAT invoices', 'Goods start and end in the UAE, 5% VAT'], ['BL', 'Export (BL)', 'Goods leave on a BL: every trade on the way, no VAT'], ['HK', 'HK to HK', 'Bought and sold in Hong Kong']];
    let h = `<div class="card"><div class="card-head"><div><h2>How ${y} is worked out</h2>
        <ol class="steps"><li><b>Total sales ${y}</b> = sales ${y - 1} × (1 + the company's growth rate).</li>
        <li><b>VAT invoices</b> (sales to UAE buyers, with 5% VAT) = the company's <b>VAT %</b> of its total sales, picked at random between ${VAT_RANGE[0]}% and ${VAT_RANGE[1]}%. Spread over the quarters the way its ${y - 1} VAT sales were (master audit file). Not VAT registered: no VAT invoices.</li>
        <li>The rest of the sales go outside the UAE: <b>HK to HK</b> gets the company's <b>HK to HK %</b>, picked at random between ${HK_RANGE[0]}% and ${HK_RANGE[1]}%, and <b>Export (BL)</b> the rest. Spread evenly over the four quarters.</li>
        <li><b>Zero-rated</b> companies (VAT on sales) only make zero-rated supplies, such as exports of goods or of services: they get no VAT invoices, all their sales go to HK to HK and Export, and they charge 0% VAT. They are planned even if they are not VAT registered (a company with only zero-rated supplies can be excepted from registration, but then cannot recover the VAT it pays). A company that <b>sells services</b> has no goods or quantities on its invoices, and its exports need no bill of lading.</li>
        <li><b>Purchases</b> = what has to be bought to make those sales: sales less the company's GP margin (its own, 2–5%, set at the bottom of Invoice planning).</li></ol>
        <p class="sub">All amounts are AED, before VAT. Both percentages can be changed for each company in the table.</p></div>
      <div class="actions"><button class="btn pri" data-act="import-audit">${I.down}Load audit file</button><button class="btn" data-act="import-proj">${I.down}Load projection file</button><button class="btn ${ui.armed === 'reroll' ? 'arm' : ''}" data-act="reroll" title="Pick new random VAT % and HK to HK % for every company">${ui.armed === 'reroll' ? 'Click again: new % for all' : 'Pick new random %'}</button></div></div>
</div>`;
    const T = Array(9).fill(0);
    const grpHead = KINDS.map(([k, n, d]) => `<th colspan="2" class="grp g-${k}"><span>${n}</span><small>${d}</small></th>`).join('');
    h += `<div class="card"><div class="tw"><table class="proj"><thead>
      <tr><th rowspan="2">Company</th><th rowspan="2" class="num">Sales ${y - 1}</th><th rowspan="2" class="num">Growth ${y}</th><th rowspan="2" class="num g-tot">Total sales ${y}</th><th rowspan="2" class="num g-tot">Total purchases ${y}</th><th rowspan="2" class="num">VAT %</th><th rowspan="2" class="num">HK to HK %</th><th rowspan="2">VAT on sales</th>${grpHead}</tr>
      <tr>${KINDS.map(([k]) => k).map((k) => `<th class="num sub g-${k}">Sales</th><th class="num sub g-${k}">Purchases</th>`).join('')}</tr></thead><tbody>`;
    state.groupCos.forEach((c) => {
      const P = pcRead(c.id), g = growthFor(c.id), r27 = rev27(c.id), v27 = vat27Y(c.id), bal = balance27(c.id), hk = hkShare(c.id);
      const sl = { VAT: v27, BL: bal * (1 - hk), HK: bal * hk }, all = sl.VAT + sl.BL + sl.HK;
      const notes = [];
      if (zeroRated(c.id)) { notes.push('<span class="badge b-acc">Zero-rated: no VAT invoices</span>'); if (state.vatReg.length && !vatOk(c.name)) notes.push('<span class="badge b-n" title="Only zero-rated supplies: can be excepted from VAT registration, but then cannot recover input VAT">Not VAT registered (exception)</span>'); }
      else if (state.vatReg.length && !vatOk(c.name)) notes.push('<span class="badge b-bad">Not VAT registered: no invoices</span>');
      if (services(c.id)) notes.push('<span class="badge b-n">Services: no goods, no BL</span>');
      if (!P.a2026) notes.push('<span class="badge b-warn">No sales 2026</span>');
      if (!hasVat26(c.id) && vatPct(c.id)) notes.push('<span class="badge b-n">VAT spread evenly (no 2026 figures)</span>');
      if (g == null) notes.push('<span class="badge b-warn">No growth rate</span>'); else if (P.gSrc === '2026') notes.push('<span class="badge b-n">2026 rate used (no 2027 rate set)</span>');
      if (r27 && v27 > r27) notes.push('<span class="badge b-warn">VAT sales above total sales</span>');
      const m = 1 - marginOf(c.id), vals = [P.a2026 || 0, r27, all * m, sl.VAT, sl.VAT * m, sl.BL, sl.BL * m, sl.HK, sl.HK * m];
      vals.forEach((x, k) => (T[k] += x));
      h += `<tr class="${ui.projCo === c.id ? 'qrow' : ''}" data-cid="${c.id}"><td><a href="#" data-ui-set="projCo=${c.id}">${esc(c.name)}</a>${notes.length ? `<div class="pnotes">${notes.join(' ')}</div>` : ''}</td><td><input type="number" data-pc="a2026" value="${esc(P.a2026)}" style="min-width:120px"></td>
        <td><input type="number" step="0.1" data-g27="1" value="${g == null ? '' : r2(g * 100)}" style="width:80px;min-width:70px" title="%"></td><td class="num sell g-tot"><b>${fmt(r27)}</b></td><td class="num buy g-tot"><b>${fmt(all * m)}</b></td>
        <td class="num">${zeroRated(c.id) ? '<span class="small muted">Zero-rated</span>' : state.vatReg.length && !vatOk(c.name) ? '<span class="small muted">Not VAT registered</span>' : `<input type="number" step="0.1" min="0" max="100" data-vatpct="1" value="${r2(vatPct(c.id) * 100)}" style="width:64px;min-width:56px" aria-label="VAT % for ${esc(c.name)}">`}</td>
        <td class="num"><input type="number" step="0.1" min="0" max="100" data-hk="1" value="${r2(hk * 100)}" style="width:64px;min-width:56px" aria-label="HK to HK % for ${esc(c.name)}"><div class="small muted">BL ${r2((1 - hk) * 100)}%</div></td>
        <td><select data-zr="1" aria-label="VAT on sales for ${esc(c.name)}" style="display:block;width:140px;min-width:0" ${services(c.id) ? 'disabled title="Services are exported, so always zero-rated"' : ''}><option value="std" ${zeroRated(c.id) ? '' : 'selected'}>Standard (5%)</option><option value="zero" ${zeroRated(c.id) ? 'selected' : ''}>Zero-rated (0%)</option></select>
          <select data-svc="1" aria-label="Sells goods or services: ${esc(c.name)}" style="display:block;width:140px;min-width:0;margin-top:4px"><option value="goods" ${services(c.id) ? '' : 'selected'}>Sells goods</option><option value="svc" ${services(c.id) ? 'selected' : ''}>Sells services</option></select></td>
        ${vals.slice(3).map((v, k) => `<td class="num ${k % 2 ? 'buy' : 'sell'}">${fmt(v)}</td>`).join('')}</tr>`;
    });
    h += `<tr class="tot"><td>Total</td><td class="num">${fmt(T[0])}</td><td class="num">${pct(T[0] ? T[1] / T[0] - 1 : null)}</td>${T.slice(1, 3).map((v) => `<td class="num g-tot">${fmt(v)}</td>`).join('')}<td class="num small muted">${T[1] ? `${pct(T[3] / T[1], 1)}` : ''}</td><td class="num small muted">${T[5] + T[7] ? `${pct(T[7] / (T[5] + T[7]), 1)}` : ''}</td><td></td>${T.slice(3).map((v) => `<td class="num">${fmt(v)}</td>`).join('')}</tr></tbody></table></div>
      <p class="small muted" style="margin-top:10px">Click a company to see it by quarter and correct its ${y - 1} VAT figures.</p></div>`;
    if (ui.projCo && coById(ui.projCo)) {
      const c = coById(ui.projCo), m = 1 - marginOf(c.id);
      h += `<div class="card"><h2>${esc(c.name)}, by quarter</h2><p class="sub">${y - 1} VAT sales only set how the VAT invoices are spread over the quarters; correct them here. VAT invoices: ${pct(vatPct(c.id), 1)} of total sales. Growth used: ${growthFor(c.id) == null ? '–' : pct(growthFor(c.id), 1)}. Outside the UAE: ${pct(hkShare(c.id), 0)} HK to HK, ${pct(1 - hkShare(c.id), 0)} Export (BL). AED, before VAT.</p><div class="tw"><table class="proj"><thead>
        <tr><th rowspan="2">Quarter</th><th rowspan="2" class="num">VAT sales ${y - 1}</th>${grpHead}<th colspan="2" class="grp g-tot"><span>All invoices</span><small>All three together</small></th></tr>
        <tr>${[...KINDS.map(([k]) => k), 'tot'].map((k) => `<th class="num sub g-${k}">Sales</th><th class="num sub g-${k}">Purchases</th>`).join('')}</tr></thead><tbody>
        ${QS.map((q) => { const sv = CHS.map((ch) => projQ(c.id, q, ch)), all = sv.reduce((a, b) => a + b, 0);
          return `<tr data-q="${q}"><td>${q}</td><td><input type="number" data-v26="${q}" value="${vat26(c.id, q) == null ? '' : r2(vat26(c.id, q))}" style="min-width:120px"></td>${sv.map((v) => `<td class="num sell">${fmt(v)}</td><td class="num buy">${fmt(v * m)}</td>`).join('')}<td class="num sell g-tot"><b>${fmt(all)}</b></td><td class="num buy g-tot"><b>${fmt(all * m)}</b></td></tr>`; }).join('')}
        </tbody></table></div></div>`;
    }
    return h;
  }

  // ---------------------------------------------------------------- view: invoices
  function scopeCos() { return ui.invCo ? state.groupCos.filter((c) => c.id === ui.invCo) : state.groupCos; }
  function totalsCard() {
    const range = periodRange(ui.period), cos = scopeCos().map((c) => c.id);
    const inv = state.invPlan.filter((i) => cos.includes(i.co) && inRange(i.date, range));
    const rowFor = (ch) => {
      const pj = cos.reduce((s, id) => s + projFor(id, ch, ui.period), 0);
      const conf = inv.filter((i) => (!ch || i.channel === ch) && i.status === 'confirmed').reduce((s, i) => s + (+i.net || 0), 0);
      const sug = inv.filter((i) => (!ch || i.channel === ch) && i.status === 'suggested').reduce((s, i) => s + (+i.net || 0), 0);
      return { pj, conf, sug, gap: pj - conf };
    };
    const t = rowFor(null), el = timeGone(range);
    const st = (r) => (!r.pj ? '<span class="badge b-n">No projection</span>' : r.conf >= r.pj - 1 ? '<span class="badge b-good">Projection met</span>' : r.conf / r.pj >= el ? '<span class="badge b-good">On track</span>' : r.conf / r.pj >= el * 0.85 ? '<span class="badge b-warn">Slightly behind</span>' : '<span class="badge b-bad">Behind, raise more</span>');
    const rows = CHS.map((ch) => [ch, rowFor(ch)]), COL = { VAT: 'var(--ring-vat)', BL: 'var(--ring-bl)', HK: 'var(--ring-hk)' };
    // one ring per channel: solid = raised, faint = raised + suggested
    const rings = rows.map(([ch, r], k) => {
      const rad = 86 - k * 19, C = 2 * Math.PI * rad, fr = (x) => (r.pj ? Math.min(1, x / r.pj) : 0);
      const arc = (f, op) => `<circle cx="98" cy="98" r="${rad}" stroke="${COL[ch]}" stroke-width="15" stroke-opacity="${op}" stroke-dasharray="${C.toFixed(1)}" style="stroke-dashoffset:${C.toFixed(1)}" data-off="${(C * (1 - f)).toFixed(1)}"/>`;
      return `<circle cx="98" cy="98" r="${rad}" stroke="${COL[ch]}" stroke-width="15" stroke-opacity=".13"/>${arc(fr(r.conf + r.sug), 0.32)}${arc(fr(r.conf), 1)}`;
    }).join('');
    const tp = t.pj ? t.conf / t.pj : null;
    return `<div class="card"><div class="card-head"><div><h2>${esc(ui.invCo ? coName(ui.invCo) : 'All companies')}, ${periodLabel(ui.period)} ${st(t)}</h2><p class="sub">Only confirmed invoices count as raised; suggestions are a plan until confirmed. Net of VAT. ${pct(el, 0)} of the period has gone.</p></div></div>
      <div class="hero"><div class="rings" role="img" aria-label="Raised vs projection: ${pct(tp, 0)}"><svg viewBox="0 0 196 196">${rings}</svg><div class="c"><b>${tp == null ? '–' : pct(tp, 0)}</b><span>raised</span></div></div>
      <div><div class="figs"><div class="fig"><div class="l">Projection</div><div class="v">${fmtM(t.pj)}</div><div class="n">AED ${fmt(t.pj)}</div></div>
      <div class="fig ${t.pj && t.conf >= t.pj - 1 ? 'good' : ''}"><div class="l">Raised</div><div class="v">${fmtM(t.conf)}</div><div class="n">AED ${fmt(t.conf)}</div></div>
      <div class="fig"><div class="l">Suggested</div><div class="v">${fmtM(t.sug)}</div><div class="n">with raised: ${pct(t.pj ? (t.conf + t.sug) / t.pj : null, 0)}</div></div>
      <div class="fig ${t.gap > 1 ? 'bad' : 'good'}"><div class="l">${t.gap > 1 ? 'Still to raise' : 'Above projection'}</div><div class="v">${fmtM(Math.abs(t.gap))}</div><div class="n">after suggestions: ${fmtM(Math.max(0, t.gap - t.sug))}</div></div></div>
      <div class="chans"><div class="chrow h"><div></div><div>Projection</div><div>Raised</div><div>Suggested</div><div>Still to raise</div><div>Raised vs projection</div></div>
      ${rows.map(([ch, r]) => `<div class="chrow"><div><span class="dot" style="background:${COL[ch]}"></span>${CH[ch]}</div><div>${fmt(r.pj)}</div><div>${fmt(r.conf)}</div><div>${fmt(r.sug)}</div><div class="${r.gap > 1 ? 'short' : ''}">${fmt(Math.max(0, r.gap))}</div><div>${meter(r.pj ? r.conf / r.pj : null, el)}</div></div>`).join('')}</div></div></div></div>`;
  }
  function timeGone([a, b]) { if (TODAY < a) return 0; if (TODAY > b) return 1; return (daysBetween(a, TODAY) + 1) / (daysBetween(a, b) + 1); }
  function meter(p, elapsed) {
    if (p == null) return '<span class="muted">–</span>';
    const cls = p >= 1 ? 'good' : p >= elapsed ? 'good' : p >= elapsed * 0.85 ? 'warn' : 'bad';
    const tick = elapsed > 0 && elapsed < 1 ? `<span class="tick" style="left:${(elapsed * 100).toFixed(1)}%" title="Where it should be today"></span>` : '';
    return `<div class="meter"><div class="bar"><div class="fill ${cls}" style="width:${Math.min(100, p * 100).toFixed(1)}%"></div>${tick}</div><span class="p">${pct(p)}</span></div>`;
  }
  // ---- "On projection" panel (Invoice planning): where every company's quarters stand, what was missed, why any is off
  function projCard() {
    const S = state.plannerSettings, ids = new Set(scopeCos().map((c) => c.id)), qs = ui.period === 'Y' ? QS : [ui.period[0] === 'Q' ? ui.period : 'Q' + Math.ceil(+ui.period.slice(1) / 3)];
    const G = projGaps().filter((g) => ids.has(g.c.id) && qs.includes(g.q)), off = G.filter(offProj), missed = G.reduce((a, g) => a + g.missed, 0), carry = G.filter((g) => Math.abs(g.carry) > 1);
    const head = `<div class="card proj-card ${off.length ? 'warn' : ''}"><div class="card-head"><div><h2>${off.length ? `${I.alert} ${off.length} compan${off.length > 1 ? 'ies are' : 'y is'} off projection` : `${I.check} On projection`}</h2>
      <p class="sub">The plan is kept on projection after every change: a real BL, an invoice raised or changed by hand, one deleted, or a planned one never raised. What is missing is planned again; what is over comes off later planned invoices. Confirmed, hand-made and BL invoices, approved registers and past dates are never changed.</p></div>
      <div class="actions"><label class="ctl"><input type="checkbox" data-autobal="1" ${S.autoBal ? 'checked' : ''}> Automatically</label><button class="btn sm" data-act="keep-proj">Check now</button></div></div>
      <div class="row small" style="gap:18px;margin-top:6px"><label class="ctl">A planned invoice not confirmed <input type="number" min="0" step="1" data-s="missDays" value="${esc(S.missDays)}" style="width:56px"> business days after its date is missed: its amount is planned again</label>
      <label class="ctl">Smallest planned invoice AED <input type="number" min="0" step="1000" data-s="minPlan" value="${esc(S.minPlan)}" style="width:96px"></label>
      <label class="ctl"><input type="checkbox" data-carry="1" ${S.carry ? 'checked' : ''}> A finished quarter's shortfall or excess carries into the rest of the year</label></div>`;
    let h = head;
    if (!G.length) return h + `<div class="small muted" style="margin-top:8px">No quarter planned yet for this period: press "Make the plan".</div></div>`;
    const sumT = G.reduce((a, g) => a + g.t, 0), sumH = G.reduce((a, g) => a + g.have, 0);
    h += `<div class="small" style="margin-top:8px">${G.length} company quarter${G.length > 1 ? 's' : ''}: aim AED ${fmt(sumT)}, planned and raised AED ${fmt(sumH)}${missed ? `; <b>${missed}</b> planned invoice${missed > 1 ? 's' : ''} missed (not confirmed in time), planned again` : ''}${carry.length ? `; ${carry.length} carry an amount from a finished quarter` : ''}.</div>`;
    const mix = G.filter((g) => !offProj(g) && mixOff(g));
    if (mix.length) h += `<div class="small muted" style="margin-top:4px">${mix.length} on projection in total, with the kinds (VAT, export, HK) apart from their own projections: group-company sides and real invoices decide them there. ${mix.slice(0, 4).map((g) => `${esc(short(g.c.name))} ${g.q}: ${g.per.filter((x) => Math.abs(x.gap) > onTol(g.c.id)).map((x) => `${x.ch} ${x.gap > 0 ? '−' : '+'}${fmtM(Math.abs(x.gap))}`).join(', ')}`).join('; ')}${mix.length > 4 ? ' …' : ''}</div>`;
    if (off.length) h += `<div class="tw" style="margin-top:10px"><table><thead><tr><th>Company</th><th>Quarter</th><th class="num">Aim</th><th class="num">Planned and raised</th><th class="num">Off by</th><th>Why it cannot be fixed by the plan</th></tr></thead><tbody>
      ${off.map((g) => `<tr><td>${esc(short(g.c.name))}</td><td>${g.q}</td><td class="num">${fmt(g.t)}${Math.abs(g.carry) > 1 ? `<div class="small muted">incl. ${fmt(g.carry)} carried</div>` : ''}</td><td class="num">${fmt(g.have)}</td><td class="num"><b class="${g.gap > 0 ? 'short' : 'over'}">${g.gap > 0 ? '−' : '+'}${fmt(Math.abs(g.gap))}</b></td><td class="wrap small">${gapWhy(g).map(esc).join('<br>')}</td></tr>`).join('')}</tbody></table></div>`;
    return h + '</div>';
  }
  function viewInvoices() {
    if (!state.groupCos.length) return empty('No companies yet', 'Load the mapping workbook first.');
    const range = periodRange(ui.period), cos = scopeCos().map((c) => c.id), all = !ui.invCo;
    const inv = state.invPlan.filter((i) => cos.includes(i.co) && inRange(i.date, range));
    let h = `<div class="seg lg">${[['simple', 'Simple list'], ['weekly', 'Weekly targets'], ['list', 'Detailed'], ['flow', 'Flow diagram'], ['register', 'Weekly register']].map(([k, l]) => `<button data-ui-set="invView=${k}" class="${ui.invView === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    if (ui.invView === 'simple') return h + projCard() + simpleView();
    if (ui.invView === 'weekly') return h + projCard() + weeklyView();
    if (ui.invView === 'flow') return h + flowView();
    if (ui.invView === 'register') return h + registerView();
    h += projCard() + totalsCard();
    h += `<div class="seg lg">${CHS.map((ch) => `<button data-ui-set="ch=${ch}" class="${ui.ch === ch ? 'on' : ''}">${CH[ch]}<span class="cnt">${inv.filter((i) => i.channel === ch).length}</span></button>`).join('')}</div>`;
    const list = inv.filter((i) => i.channel === ui.ch).sort((a, b) => a.date.localeCompare(b.date) || coName(a.co).localeCompare(coName(b.co)));
    const nS = list.filter((i) => i.status === 'suggested').length;
    h += `<div class="card"><div class="card-head"><div><h2>${CH[ui.ch]}</h2><p class="sub">${ui.ch === 'VAT' ? 'Sales to UAE buyers with 5% VAT; supply from UAE suppliers.' : ui.ch === 'BL' ? 'Zero-rated exports with a bill of lading to overseas buyers; supply from UAE suppliers.' : 'Hong Kong buyer and Hong Kong supplier; outside UAE VAT.'} Buyers and suppliers come from the mapping only. The shuffle button picks another buyer, supplier, product and date for one invoice.</p></div>
      <div class="actions"><button class="btn pri" data-act="suggest">Suggest invoices${all ? ' (all companies)' : ''}</button>
      <button class="btn" data-act="reshuffle-all" ${nS ? '' : 'disabled'}>${I.shuffle}Reshuffle all</button>
      <button class="btn ${ui.armed === 'confirm-all' ? 'pri arm' : ''}" data-act="confirm-all" ${nS ? '' : 'disabled'}>${I.check}${ui.armed === 'confirm-all' ? 'Click again to confirm all' : 'Confirm all'}</button>
      <button class="btn danger ${ui.armed === 'clear-sugg' ? 'arm' : ''}" data-act="clear-sugg" ${nS ? '' : 'disabled'}>Clear suggested</button>
      <button class="btn" data-act="add-inv" ${all ? 'disabled title="Pick one company first"' : ''}>${I.plus}Invoice</button><button class="btn" data-act="export-inv">${I.up}Export</button></div></div>
      <div class="tw"><table class="inv"><thead><tr><th>Status</th><th>Date</th><th>Invoice no.</th>${all ? '<th>Company</th>' : ''}<th>Buyer</th><th>Supplier (source)</th><th>Product</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th><th class="num">Credit days</th><th>Collect by</th><th>Purchase date</th><th class="num">Purchase (net)</th><th>Pay by</th><th></th></tr></thead><tbody>`;
    if (!list.length) h += `<tr><td colspan="18" class="empty">No ${CH[ui.ch]} in this period yet. Click <b>Suggest invoices</b> to plan them from the projection and the mapping.</td></tr>`;
    const byId = new Map(state.invPlan.map((x) => [x.id, x]));
    list.forEach((i) => {
      const s = i.status === 'suggested', el = eligible(i.co, i.channel), d = s ? '' : 'disabled', lm = i.linkOf && byId.get(i.linkOf);
      const sel = (f, opts) => `<select data-i="${f}" ${d}>${(opts.some((o) => ekey(o) === ekey(i[f])) || !i[f] ? opts : [i[f], ...opts]).map((o) => `<option ${ekey(o) === ekey(i[f]) ? 'selected' : ''}>${esc(o)}</option>`).join('')}${f === 'supplier' ? `<option value="" ${i[f] ? '' : 'selected'}>–</option>` : ''}</select>`;
      const ps = productsFor(i.co);
      const prod = ps.length ? `<select data-i="productId" ${d}><option value="">${esc(i.productId ? '–' : i.product || '–')}</option>${ps.map((p) => `<option value="${p.id}" ${p.id === i.productId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : `<input data-i="product" value="${esc(i.product)}" ${d}>`;
      h += `<tr class="${s ? 'sugg' : 'conf'}" data-iid="${i.id}"><td>${s ? '<span class="badge b-warn">Suggested</span>' : `<span class="badge b-good">${I.check}Confirmed</span>`}${lm ? `<span class="flag info" title="Planned because ${esc(coName(lm.co))} ${i.linkSide === 'sup' ? 'buys from' : 'sells to'} ${esc(coName(i.co))}; it follows that invoice">Group side of ${esc(short(coName(lm.co)))}</span>` : ''}</td>
        <td><input type="date" data-i="date" value="${i.date}" ${d} style="width:130px"></td><td><input data-i="invNo" value="${esc(i.invNo)}" placeholder="${s ? 'on confirm' : ''}" ${d} style="width:110px;min-width:90px"></td>
        ${all ? `<td class="small">${esc(short(coName(i.co)))}</td>` : ''}<td>${sel('buyer', el.buyers)}</td><td>${sel('supplier', el.suppliers)}</td><td>${prod}${goodsWarn(i)}</td>
        <td><input type="number" data-i="qty" value="${esc(i.qty)}" ${d} style="width:90px"></td><td><input type="number" step="0.01" data-i="rate" value="${esc(i.rate)}" ${d} style="width:90px"></td>
        <td>${i.qty != null && i.rate != null && i.rate !== '' ? `<span class="num">${fmt(i.net, 2)}</span>` : `<input type="number" data-i="net" value="${esc(i.net)}" ${d}>`}</td><td class="num">${fmt(i.vat, 2)}${!i.vat && taxOf(i) === 'Reverse charge' ? '<span class="flag info" title="Reverse charge: no VAT on the invoice; the buyer accounts for the 5%">RC</span>' : ''}</td><td class="num">${fmt(i.gross, 2)}</td>
        <td><input type="number" data-i="creditDays" value="${esc(i.creditDays)}" ${d} style="width:70px;min-width:60px"></td><td class="small">${dLabel(i.collectBy)}</td>
        <td><input type="date" data-i="purchaseDate" value="${i.purchaseDate || ''}" ${d} style="width:130px">${i.purchaseDate > i.date ? '<span class="flag err">After the sale: no stock</span>' : ''}</td><td class="num">${fmt(i.costNet, 2)}</td>
        <td><input type="date" data-i="payBy" value="${i.payBy || ''}" ${d} style="width:130px">${i.payBy === i.collectBy ? '<span class="flag err">Same day as collection</span>' : ''}</td>
        <td class="actions">${s ? `<button class="btn icon" data-act="reshuffle" title="Reshuffle: another buyer, supplier, product and date">${I.shuffle}</button><button class="btn icon pri" data-act="confirm" title="Confirm invoice">${I.check}</button><button class="btn icon danger" data-act="del-inv" title="Remove">${I.x}</button>` : `<button class="btn sm" data-act="unconfirm" title="Back to suggested">Undo</button><button class="btn sm danger ${ui.armed === 'del-' + i.id ? 'arm' : ''}" data-act="del-inv" title="Delete this invoice; its amount goes back into the plan">${ui.armed === 'del-' + i.id ? 'Click again' : 'Delete'}</button>`}</td></tr>`;
    });
    const sum = (f, pr) => list.filter(pr).reduce((a, i) => a + (+i[f] || 0), 0);
    if (list.length) h += `<tr class="tot"><td colspan="${all ? 9 : 8}">Total <span class="muted" style="font-weight:400">&nbsp; confirmed ${fmt(sum('net', (i) => i.status === 'confirmed'))}, suggested ${fmt(sum('net', (i) => i.status === 'suggested'))}</span></td><td class="num">${fmt(sum('net', () => 1))}</td><td class="num">${fmt(sum('vat', () => 1))}</td><td class="num">${fmt(sum('gross', () => 1))}</td><td colspan="3"></td><td class="num">${fmt(sum('costNet', () => 1))}</td><td colspan="2"></td></tr>`;
    h += `</tbody></table></div></div>`;
    h += settingsCard();
    return h;
  }
  // the plain version, company by company: one line per invoice — who sends it, who gets it, what, how much
  function simpleView() {
    const range = periodRange(ui.period), cos = scopeCos(), one = cos.length === 1;
    const KIND = { VAT: 'VAT invoice', BL: 'Export (BL)', HK: 'HK to HK' };
    const linesOf = (coId) => {
      const L = [];
      state.invPlan.forEach((i) => {
        if (i.co !== coId) return;
        if (i.supplier && i.purchaseDate && inRange(i.purchaseDate, range)) L.push({ i, d: i.purchaseDate, buy: true, from: i.supplier, to: coName(i.co), qty: i.qty, rate: i.rate != null && i.rate !== '' ? r2(i.rate * (1 - marginOf(i.co))) : null, amt: i.costGross });
        if (inRange(i.date, range)) L.push({ i, d: i.date, buy: false, from: coName(i.co), to: i.buyer, qty: i.qty, rate: i.rate, amt: i.gross });
      });
      return L.sort((a, b) => a.d.localeCompare(b.d) || (a.buy === b.buy ? 0 : a.buy ? -1 : 1));
    };
    const weeks = weeksOf(range), monday = (d) => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
    if (ui.week && !weeks.some(([w]) => w === ui.week)) ui.week = '';
    const inWeek = (l) => !ui.week || monday(l.d) === ui.week;
    const allW = cos.map((c) => ({ c, L: linesOf(c.id) })), everyW = allW.flatMap((x) => x.L);
    const all = allW.map(({ c, L }) => ({ c, L: L.filter(inWeek) })), every = all.flatMap((x) => x.L);
    const nS = every.filter((l) => l.i.status === 'suggested').length;
    const tot = (L, buy) => L.filter((l) => l.buy === buy).reduce((a, l) => a + (+l.amt || 0), 0), cnt = (L, buy) => L.filter((l) => l.buy === buy).length;
    const BLs = blNeeds(cos, range, ui.week), blNo = new Map(); blPools(range).forEach((b) => b.trades.forEach((t) => blNo.set(t.id, b.no)));
    let h = `<div class="card"><div class="card-head"><div><h2>Invoices, ${periodLabel(ui.period)}</h2><p class="sub">Company by company: every purchase and every sale, from ${dLabel(range[0])}. Each line says who sends the invoice, who gets it, and how much (AED, including VAT). Grey lines are only a plan until confirmed. Product, quantity and rate fill in once the product list is loaded.</p></div>
      <div class="actions"><button class="btn pri" data-act="suggest-all">Make the plan</button><button class="btn ${ui.armed === 'confirm-simple' ? 'pri arm' : ''}" data-act="confirm-simple" ${nS ? '' : 'disabled'}>${I.check}${ui.armed === 'confirm-simple' ? 'Click again to confirm' : 'Confirm all'}</button><button class="btn danger ${ui.armed === 'clear-simple' ? 'arm' : ''}" data-act="clear-simple" ${nS ? '' : 'disabled'}>Clear plan</button><button class="btn" data-act="export-simple" ${every.length ? '' : 'disabled'}>${I.up}Export</button></div></div>
      <div class="row wkreg"><b>Weekly invoice register</b><span class="muted">the same workbook for one week, sent on Friday for the week after</span>
        <select data-ui="regWk" aria-label="Week">${(() => { const nx = addDays(mondayOf(TODAY), 7), sel = ui.regWk || nx; return weeksOf(periodRange('Y')).map(([a, b]) => `<option value="${a}" ${a === sel ? 'selected' : ''}>${dLabel(a)} – ${dLabel(b)}${a === nx ? ' (next week)' : a === mondayOf(TODAY) ? ' (this week)' : ''}</option>`).join(''); })()}</select>
        <button class="btn" data-act="export-week">${I.up}Export week</button></div>
      <div class="figs simple"><div class="fig"><div class="l">Sales</div><div class="v">${cnt(every, false)}</div><div class="n">AED ${fmt(tot(every, false))}</div></div><div class="fig"><div class="l">Purchases</div><div class="v">${cnt(every, true)}</div><div class="n">AED ${fmt(tot(every, true))}</div></div><div class="fig"><div class="l">Sales target (before VAT)</div><div class="v">${fmtM(cos.reduce((a, c) => a + projFor(c.id, null, ui.period), 0))}</div><div class="n">from the Projection tab</div></div><div class="fig"><div class="l">BLs needed</div><div class="v">${fmt(BLs.T.n)}</div><div class="n">for ${fmt(BLs.T.trades)} export trades, cost AED ${fmtM(BLs.T.cost)}</div></div></div></div>`;
    // week by week: what has to be made when
    if (everyW.length) {
      const thisWk = monday(TODAY), wkT = weeks.map(() => 0);
      cos.forEach((c) => { if (!allocOk(c.id)) return; weeklySalesTargets(c.id, ui.period).forEach((v, k) => (wkT[k] += v)); });
      h += `<div class="card"><div class="card-head"><div><h2>Week by week</h2><p class="sub">How many purchase and sale invoices to make each week${cos.length === 1 ? '' : ', all companies shown'}. Click a week to see only its invoices below.</p></div>${ui.week ? `<button class="btn sm" data-ui-set="week=">Show all weeks</button>` : ''}</div>
        <div class="tw"><table class="weeks"><thead><tr><th>Week</th><th>Dates</th><th class="num">Sales target (before VAT)</th><th class="num">Purchases</th><th class="num">Purchase value</th><th class="num">Sales</th><th class="num">Sales value</th><th>Status</th></tr></thead><tbody>
        ${weeks.map(([a, b], k) => { const W = everyW.filter((l) => monday(l.d) === a); const pu = W.filter((l) => l.buy), sa = W.filter((l) => !l.buy), open = W.filter((l) => l.i.status === 'suggested').length;
          return `<tr class="wkrow ${ui.week === a ? 'sel' : ''} ${a === thisWk ? 'now' : ''}" data-ui-set="week=${ui.week === a ? '' : a}"><td><b>Week ${k + 1}</b>${a === thisWk ? ' <span class="badge b-acc">This week</span>' : ''}</td><td class="small">${dLabel(a < range[0] ? range[0] : a)} – ${dLabel(b > range[1] ? range[1] : b)}</td><td class="num"><b>${fmt(wkT[k])}</b></td>
            <td class="num">${pu.length || '–'}</td><td class="num">${pu.length ? fmt(pu.reduce((x, l) => x + (+l.amt || 0), 0)) : ''}</td><td class="num">${sa.length || '–'}</td><td class="num">${sa.length ? fmt(sa.reduce((x, l) => x + (+l.amt || 0), 0)) : ''}</td>
            <td>${!W.length ? '<span class="muted small">Nothing</span>' : open ? `<span class="badge b-warn">${open} planned</span>` : `<span class="badge b-good">${I.check}All confirmed</span>`}</td></tr>`; }).join('')}
        </tbody></table></div></div>`;
      if (ui.week) h += `<div class="note">Showing <b>week of ${dLabel(ui.week)}</b> only. <a href="#" data-ui-set="week=">Show all weeks</a></div>`;
    }
    {
      const B = blNeeds(cos, range, ui.week), S = state.plannerSettings, cn = (id) => short(coName(id));
      if (B.T.n) {
        h += `<div class="card"><div class="card-head"><div><h2>Bills of lading (BL) needed, ${ui.week ? 'week of ' + dLabel(ui.week) : periodLabel(ui.period)}: ${fmt(B.T.n)} BLs, cost AED ${fmtM(B.T.cost)}</h2>
          <p class="sub">Only Export (BL) trades need a BL; HK to HK is a local Hong Kong sale and needs none. Export trades are planned as chains of up to ${fmt(S.blShare)} group companies: the first buys the goods${S.chainIn === 'outside' ? ' from a supplier outside the UAE (HK or overseas)' : ''} and sells them to the second, the second to the third, and the last ${S.chainIn === 'outside' ? 'sends them out the way they came in (from HK: to an HK buyer; from overseas: exported to an overseas buyer)' : 'exports'}. Same goods and quantity all the way, so one BL covers the whole chain: ${fmt(B.T.trades)} trades need ${fmt(B.T.n)} BLs. The BL comes first, needed by the first company's purchase; the invoices follow, ${fmt(S.chainGap || 2)} business days apart. Along a chain each company earns a fixed amount per unit, a little more than the one before it (set below); goods without a rate use each company's GP margin. A BL's cost = what the goods cost the first company, AED before VAT. Trades not in a chain have a BL each. After changing a number below, press Make the plan.</p></div>
          <div class="row" style="gap:6px"><button class="btn sm ${ui.blOpen === '1' ? 'on' : ''}" data-ui-set="blOpen=${ui.blOpen === '1' ? '' : '1'}">By company</button><button class="btn sm ${ui.blOpen === 'list' ? 'on' : ''}" data-ui-set="blOpen=${ui.blOpen === 'list' ? '' : 'list'}">List of BLs</button></div></div>
          <div class="row" style="gap:16px;margin:2px 0 12px"><label class="field">Companies in a chain<input type="number" min="1" max="10" step="1" data-s="blShare" value="${esc(S.blShare)}" style="width:70px"></label>
          <label class="field">Goods come in from<select data-sx="chainIn" style="min-width:250px"><option value="outside" ${S.chainIn === 'outside' ? 'selected' : ''}>Outside the UAE, and leave the same way</option><option value="uae" ${S.chainIn === 'outside' ? '' : 'selected'}>A UAE supplier</option></select></label>
          <label class="field">Join trades sold within (days)<input type="number" min="0" step="1" data-s="blDays" value="${esc(S.blDays)}" style="width:70px"></label>
          <label class="field">Business days between sales<input type="number" min="1" step="1" data-s="chainGap" value="${esc(S.chainGap || 2)}" style="width:70px"></label>
          <label class="field">First company earns (AED per unit)<input type="number" min="0" step="1" data-s="chainUnit" value="${esc(S.chainUnit)}" style="width:80px"></label>
          <label class="field">Each next company earns more by<input type="number" min="0" step="1" data-s="chainStep" value="${esc(S.chainStep)}" style="width:80px"></label>
          <span class="small muted" style="align-self:flex-end;padding-bottom:7px">${[0, 1, 2, 3, 4].slice(0, Math.max(2, Math.min(5, +S.blShare || 2))).map((k) => fmt((+S.chainUnit || 0) + k * (+S.chainStep || 0))).join(', ')} AED per unit along the chain${state.productList.some((p) => +p.rate > 0) ? '' : '; needs product rates (Products & rates), otherwise each company\'s GP margin is used'}</span></div>
          <div class="figs"><div class="fig"><div class="l">BLs needed</div><div class="v">${fmt(B.T.n)}</div><div class="n">${fmt(B.T.shared)} of them shared</div></div>
          <div class="fig"><div class="l">Export (BL) trades</div><div class="v">${fmt(B.T.trades)}</div><div class="n">purchases AED ${fmtM(B.T.solo)}</div></div>
          <div class="fig"><div class="l">Total cost</div><div class="v">${fmtM(B.T.cost)}</div><div class="n">AED ${fmt(B.T.cost)}, ${fmtM(B.T.solo - B.T.cost)} less than one BL per trade</div></div></div>
          ${ui.blOpen === '1' || (one && ui.blOpen !== 'list') ? `<div class="tw" style="margin-top:14px"><table><thead><tr><th>Company</th><th class="num">Export trades</th><th class="num">On another company's BL</th><th class="num">BLs it takes out</th><th class="num">BL cost (AED)</th></tr></thead><tbody>
            ${B.rows.map((r) => `<tr><td>${esc(r.c.name)}</td><td class="num">${fmt(r.trades)}</td><td class="num">${fmt(r.borrowed)}</td><td class="num"><b>${fmt(r.n)}</b></td><td class="num"><b>${fmt(r.cost)}</b></td></tr>`).join('')}
            <tr class="tot"><td>Total</td><td class="num">${fmt(B.rows.reduce((a, r) => a + r.trades, 0))}</td><td class="num">${fmt(B.rows.reduce((a, r) => a + r.borrowed, 0))}</td><td class="num">${fmt(B.rows.reduce((a, r) => a + r.n, 0))}</td><td class="num">${fmt(B.rows.reduce((a, r) => a + r.cost, 0))}</td></tr></tbody></table></div>` : ''}
          ${ui.blOpen === 'list' ? `<div class="tw" style="margin-top:14px"><table><thead><tr><th>BL</th><th>Needed by</th><th>Taken out by</th><th>Used by</th><th class="num">Trades</th><th class="num">Cost (AED)</th></tr></thead><tbody>
            ${B.bls.map((b) => `<tr><td><b>${b.no}</b></td><td>${dLabel(b.date)}</td><td>${esc(coName(b.co))}</td><td class="small">${b.trades.map((t) => `${esc(cn(t.co))}${t.invNo ? ' (' + esc(t.invNo) + ')' : ''}: bought ${dLabel(t.purchaseDate || t.date)} from ${esc(short(t.supplier) || '–')}, sold ${dLabel(t.date)} to ${esc(short(t.buyer))}`).join('<br>')}${b.trades[0].productId ? `<div class="muted">${esc(b.trades[0].product)}${b.trades[0].qty ? `, ${fmt(b.trades[0].qty)} ${esc(b.trades[0].unit || '')}` : ''}</div>` : ''}</td><td class="num">${b.trades.length}</td><td class="num"><b>${fmt(b.cost)}</b></td></tr>`).join('')}
            <tr class="tot"><td colspan="4">Total</td><td class="num">${fmt(B.T.trades)}</td><td class="num">${fmt(B.T.cost)}</td></tr></tbody></table></div>` : ''}</div>`;
      }
    }
    all.forEach(({ c, L }) => {
      const open = one || ui.openCo === c.id;
      h += `<div class="card cosec" data-cid="${c.id}"><div class="cohead"><button class="cotoggle" data-ui-set="openCo=${open && !one ? '' : c.id}" aria-expanded="${open}"><span class="chev">${open ? '▾' : '▸'}</span><span class="nm">${esc(c.name)}</span></button>
        <span class="pill">${cnt(L, true)} purchases · AED ${fmtM(tot(L, true))}</span><span class="pill">${cnt(L, false)} sales · AED ${fmtM(tot(L, false))}</span>
        <label class="ctl minv">Minimum invoice (AED, before VAT)<input type="number" step="1000" data-minv="1" value="${esc(c.minInv || '')}" placeholder="none" style="width:130px"></label></div>`;
      if (open) {
        if (!L.length) h += `<p class="empty-in">No invoices for ${esc(short(c.name))} in this period. Click <b>Make the plan</b>.</p>`;
        else h += `<div class="tw"><table class="simple"><thead><tr><th>Date</th><th>Type</th><th>Invoice from</th><th></th><th>Invoice to</th><th>Product</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount (AED)</th><th></th></tr></thead><tbody>
          ${L.map((l, k) => `${k === 0 || monday(L[k - 1].d) !== monday(l.d) ? (() => { const W = L.filter((x) => monday(x.d) === monday(l.d)); return `<tr class="grp"><td colspan="10">Week of ${dLabel(monday(l.d))} <span class="muted" style="font-weight:400">· ${W.filter((x) => x.buy).length} purchases, ${W.filter((x) => !x.buy).length} sales</span></td></tr>`; })() : ''}<tr class="${l.i.status === 'suggested' ? 'plan' : ''}" data-iid="${l.i.id}"><td class="small">${dLabel(l.d)}</td><td><span class="badge ${l.buy ? 'b-n' : 'b-acc'}">${l.buy ? 'Purchase' : 'Sale'}</span></td><td><b>${esc(l.from)}</b></td><td class="arrow">→</td><td><b>${esc(l.to)}</b></td>
            <td class="prod">${l.i.productId ? esc(l.i.product) : '<span class="muted">–</span>'}</td><td class="num">${l.i.productId && l.qty != null ? `${fmt(l.qty)} <span class="muted small">${esc(l.i.unit || '')}</span>` : '<span class="muted">–</span>'}</td><td class="num">${l.i.productId && l.rate != null ? fmt(l.rate, 2) : '<span class="muted">–</span>'}</td>
            <td class="num">${fmt(l.amt)}<span class="kind">${l.buy ? (l.i.costVat ? 'incl. VAT' : buyTaxOf(l.i) === 'Reverse charge' ? 'reverse charge' : 'no VAT') : kindOf(l.i) + (taxOf(l.i) === 'Reverse charge' ? ' · reverse charge' : '')}${isMissed(l.i) ? ' · <b class="miss">missed</b>' : ''}${blNo.has(l.i.id) ? ' · ' + blNo.get(l.i.id) : ''}${(l.buy ? isGroup(l.from) : isGroup(l.to)) ? ' · group' : ''}</span></td><td class="actions"><button class="btn sm danger ${ui.armed === 'del-' + l.i.id ? 'arm' : ''}" data-act="del-inv" title="Delete this invoice (its purchase and its sale)${l.i.status === 'confirmed' ? '; its amount goes back into the plan' : ''}">${ui.armed === 'del-' + l.i.id ? 'Click again' : 'Delete'}</button></td></tr>`).join('')}
          </tbody></table></div>`;
      }
      h += `</div>`;
    });
    return h;
  }
  // each company's own planning settings, one row per company
  function settingsCard() {
    const cosL = scopeCos(), num0 = (k, v, w, pctv) => `<input type="number" data-cs="${k}" ${pctv ? 'data-pct="1" step="0.1"' : 'step="1"'} value="${esc(v)}" style="width:${w}px;min-width:0">`;
    const COLS = [['Margin %', 'GP margin: sale less supplier cost, as % of the sale'], ...CHS.map((ch) => [`${ch === 'HK' ? 'HK-HK' : ch} invoice`, `Typical ${ch === 'HK' ? 'HK to HK' : ch} invoice, AED before VAT`]), ['Size ±%', 'How much invoices vary in size'],
      ['Sale credit', 'Credit days for buyers with none in the mapping'], ['Buy credit', 'Credit days for suppliers with none in the mapping'], ['Buy ahead', 'Business days the goods are bought before they are sold'], ['Pay gap', 'Days, at least, between a payment and a collection']];
    return `<div class="card"><div class="card-head"><div><h2>Planning settings by company</h2><p class="sub">Every company has its own numbers, picked at random to start with (GP margin between 2% and 5%) and changeable here. They are used the next time its invoices are planned: press Make the plan after a change. A change to the margin, buy-before-selling days or collection gap also updates its planned invoices now.</p></div>
      <div class="actions"><button class="btn ${ui.armed === 'reroll-sets' ? 'arm' : ''}" data-act="reroll-sets">${ui.armed === 'reroll-sets' ? 'Click again: new numbers for all' : 'Pick new random numbers'}</button></div></div>
      <div class="tw"><table><thead><tr><th>Company</th>${COLS.map(([l, t]) => `<th class="num" title="${t}">${l}</th>`).join('')}</tr></thead><tbody>
      ${cosL.map((c) => { const S = cset(c.id); return `<tr data-cid="${c.id}"><td>${esc(c.name)}</td><td class="num">${num0('margin', r2(S.margin * 100), 70, 1)}</td>${CHS.map((ch) => `<td class="num">${num0('avg.' + ch, S.avg[ch], 110)}</td>`).join('')}
        <td class="num">${num0('spread', Math.round(S.spread * 100), 60, 1)}</td><td class="num">${num0('saleCredit', S.saleCredit, 60)}</td><td class="num">${num0('purchaseCredit', S.purchaseCredit, 60)}</td><td class="num">${num0('leadDays', S.leadDays, 60)}</td><td class="num">${num0('cashGap', S.cashGap, 60)}</td></tr>`; }).join('')}
      </tbody></table></div></div>`;
  }
  // ---- flow diagram: every trade drawn from the outside supplier, through the group companies, to the final buyer.
  // Invoices joined by a BL chain or a group link are one trade; any other invoice is a trade of its own.
  function tradesIn(range, cos) {
    const byId = new Map(state.invPlan.map((i) => [i.id, i])), P = new Map(), head = new Map();
    const find = (x) => { let r = x; while (P.get(r) !== r) r = P.get(r); P.set(x, r); return r; };
    const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) P.set(ra, rb); };
    state.invPlan.forEach((i) => P.set(i.id, i.id));
    state.invPlan.forEach((i) => {
      if (i.linkOf && byId.has(i.linkOf)) join(i.id, i.linkOf);
      if (i.chain) { if (head.has(i.chain)) join(i.id, head.get(i.chain)); else head.set(i.chain, i.id); }
    });
    const G = new Map(); state.invPlan.forEach((i) => { const r = find(i.id); if (!G.has(r)) G.set(r, []); G.get(r).push(i); });
    const out = [], sells = (j, i) => ekey(j.buyer) === ekey(coName(i.co)) && ekey(coName(j.co)) === ekey(i.supplier);
    G.forEach((L) => {
      if (!L.some((i) => cos.has(i.co) && inRange(i.date, range))) return;
      // each invoice comes after the one that sold it the goods
      const left = new Set(L);
      while (left.size) {
        const R = [...left], first = R.find((i) => !R.some((j) => j !== i && sells(j, i))) || R.sort((a, b) => (a.date < b.date ? -1 : 1))[0];
        const seq = [first]; left.delete(first);
        for (;;) { const cur = seq[seq.length - 1], nx = [...left].find((j) => sells(cur, j)); if (!nx) break; seq.push(nx); left.delete(nx); }
        out.push(seq);
      }
    });
    const st = (q) => q[0].purchaseDate || q[0].date;
    return out.sort((a, b) => (st(a) < st(b) ? -1 : st(a) > st(b) ? 1 : 0));
  }
  function flowView() {
    const range = periodRange(ui.period), cosL = scopeCos(), cos = new Set(cosL.map((c) => c.id));
    const blNo = new Map(); blPools(range).forEach((b) => b.trades.forEach((t) => blNo.set(t.id, b.no)));
    const all = tradesIn(range, cos), grp = all.filter((q) => q.length > 1);
    const kind = ui.flowKind || (grp.length ? 'group' : 'all'), qy = String(ui.flowQ || '').trim().toUpperCase(), lim = +ui.flowN || 25;
    // the kind of a trade: on a BL if its goods go out on one; HK to HK when every invoice is; else VAT
    const tKind = (q) => (q.some((i) => i.channel === 'BL') ? 'BL' : q.every((i) => i.channel === 'HK') ? 'HK' : 'VAT');
    const fk = ui.flowCh || 'all', base = kind === 'group' ? grp : all, nK = (k) => base.filter((q) => tKind(q) === k).length;
    let L = fk === 'all' ? base : base.filter((q) => tKind(q) === fk);
    if (qy) L = L.filter((q) => q.some((i) => [coName(i.co), i.buyer, i.supplier, i.product, i.invNo, blNo.get(i.id)].some((x) => String(x || '').toUpperCase().includes(qy))));
    const row = (l, v) => `<div class="fe-row"><span>${l}</span><b>${v}</b></div>`;
    const conf = (i) => (i.status === 'confirmed' ? `<span class="badge b-good">${I.check}Confirmed</span>` : '');
    const qtyRate = (i, rate) => (i.qty != null && i.qty !== '' && rate != null ? row('Qty × rate', `${fmt(i.qty)} ${esc(i.unit || '')} × ${fmt(rate, 2)}`) : '');
    const unitOf = (i) => esc(i.unit || 'unit');
    const edge = (cls, n, title, sub, i, total, body) => `<div class="fe ${cls}"><div class="fe-card"><div class="fe-top"><span class="fe-n">${n}</span><div class="fe-t"><b>${title}</b><span>${sub}</span></div>${conf(i)}</div>
      <div class="fe-amt">AED ${fmt(total, 2)}</div>${body}</div></div>`;
    const node = (name, tag, cls, extra) => `<div class="fn ${cls}"><div class="fn-k">${tag}</div><div class="fn-n">${name ? esc(name) : '<span class="muted">Not set</span>'}</div>${extra || ''}</div>`;
    const card = (q) => {
      const f = q[0], z = q[q.length - 1], pr = f.qty ? r2((+f.costNet || 0) / +f.qty) : null;
      const goods = (i) => (i.product && i.product !== f.product ? row('Goods', esc(i.product)) : '');   // the trade's goods are in its heading
      const buyEdge = edge(f.costVat ? 'VAT' : 'BUY', 1, 'Purchase', f.costVat ? 'VAT invoice' : buyTaxOf(f).toLowerCase(), f, f.costGross,
        row('Date', dLabel(f.purchaseDate)) + goods(f) + qtyRate(f, pr) + (f.costVat ? row('Net', fmt(f.costNet, 2)) + row('VAT 5%', fmt(f.costVat, 2)) : buyTaxOf(f) === 'Reverse charge' ? row('Reverse charge', `we account for VAT ${fmt(r2(f.costNet * state.plannerSettings.vatRate), 2)}`) : '') + row('Paid by', `${dLabel(f.payBy)} <span class="muted">· ${fmt(f.purchaseCredit)} d</span>`));
      const sale = (i, k) => edge(i.channel, k + 2, 'Sale', `${kindOf(i)} · ${taxOf(i).toLowerCase()}`, i, i.gross,
        row('Date', dLabel(i.date)) + (i.invNo ? row('Invoice', esc(i.invNo)) : '') + goods(i) + qtyRate(i, i.rate) + (i.vat ? row('Net', fmt(i.net, 2)) + row('VAT 5%', fmt(i.vat, 2)) : taxOf(i) === 'Reverse charge' ? row('Reverse charge', `buyer accounts for VAT ${fmt(r2(i.net * state.plannerSettings.vatRate), 2)}`) : '')
        + row('Collected by', `${dLabel(i.collectBy)} <span class="muted">· ${fmt(i.creditDays)} d</span>`) + (blNo.has(i.id) ? row('Bill of lading', blNo.get(i.id)) : ''));
      const keep = (i) => {
        const g = (+i.net || 0) - (+i.costNet || 0), per = i.qty ? g / +i.qty : null;
        return `<div class="fn-m"><b>keeps AED ${fmt(g)}</b><span>${per != null ? `${fmt(per, per % 1 ? 2 : 0)} / ${unitOf(i)} · ` : ''}${i.net ? pct(g / i.net, 1) : ''}</span></div>`;
      };
      const party = (nm, role) => (nm && isGroup(nm) ? ['Group company', 'grp'] : [role, 'out']);
      const [st, sc] = party(f.supplier, 'Supplier'), [bt, bc] = party(z.buyer, 'Buyer');
      let flow = node(f.supplier, st, sc) + buyEdge;
      q.forEach((i, k) => { flow += node(coName(i.co), 'Our company', 'grp' + (cos.has(i.co) ? '' : ' dim'), keep(i)) + sale(i, k); });
      flow += node(z.buyer, bt, bc);
      const bls = [...new Set(q.map((i) => blNo.get(i.id)).filter(Boolean))], d0 = f.purchaseDate || f.date, kept = (+z.net || 0) - (+f.costNet || 0);
      const tag = q.some((i) => i.chain) ? '<span class="badge b-acc">BL chain</span>' : q.length > 1 ? '<span class="badge b-acc">Group trade</span>' : '';
      return `<div class="fl"><div class="fl-h"><div class="fl-t"><b>${esc(f.product || 'Goods')}</b>${f.qty ? `<span class="muted">${fmt(f.qty)} ${esc(f.unit || '')}</span>` : ''}${tag}${bls.map((b) => `<span class="badge b-n">${b}</span>`).join('')}
        <span class="muted">${dLabel(d0)} → ${dLabel(z.date)} · ${q.length + 1} invoices</span></div>
        <div class="fl-s"><span>Bought <b>AED ${fmt(f.costNet)}</b></span><span>Sold <b>AED ${fmt(z.net)}</b></span><span class="k">Group keeps <b>AED ${fmt(kept)}</b>${z.net ? ` <i>${pct(kept / z.net, 1)}</i>` : ''}</span></div></div>
        <div class="flow">${flow}</div></div>`;
    };
    const legend = `<div class="fleg"><span><i class="sw grp"></i>Our group company</span><span><i class="sw out"></i>Outside supplier or buyer</span>
      <span><i class="ln VAT"></i>VAT invoice</span><span><i class="ln BL"></i>Export (BL)</span><span><i class="ln HK"></i>HK to HK</span><span><i class="ln BUY"></i>Purchase without VAT</span>
      <span class="muted">Goods move left to right, numbered in order; money is paid back the other way. Amounts are net of VAT unless shown with VAT; cards are planned unless marked Confirmed.</span></div>`;
    let h = `<div class="card"><div class="card-head"><div><h2>Flow of goods, ${periodLabel(ui.period)}</h2><p class="sub">Each trade from the first supplier to the final buyer: one box per company, one card per invoice with its total. A purchase from another group company is that company's sale, so it is drawn once. "Keeps" is what a company earns on its sale (sale less cost, net of VAT), also per unit.</p></div>
      <div class="actions"><div class="seg"><button data-ui-set="flowKind=group|flowN=25" class="${kind === 'group' ? 'on' : ''}">Group trades<span class="cnt">${grp.length}</span></button><button data-ui-set="flowKind=all|flowN=25" class="${kind === 'all' ? 'on' : ''}">All trades<span class="cnt">${all.length}</span></button></div>
      <div class="seg">${[['all', 'All kinds', base.length], ['VAT', 'VAT', nK('VAT')], ['BL', 'BL (export)', nK('BL')], ['HK', 'HK to HK', nK('HK')]].map(([k, l, n0]) => {
        // a kind no group trade has (HK to HK goes through one company: bought in Hong Kong, sold in Hong Kong): show all its trades
        const sw = kind === 'group' && k !== 'all' && !n0 && all.some((q) => tKind(q) === k), n = sw ? all.filter((q) => tKind(q) === k).length : n0;
        return `<button data-ui-set="flowCh=${k}|flowN=25${sw ? '|flowKind=all' : ''}" class="${fk === k ? 'on' : ''}" title="${k === 'VAT' ? 'Goods that start and end inside the UAE' : k === 'BL' ? 'Goods that leave on a BL, with every trade on their way' : k === 'HK' ? 'Bought and sold in Hong Kong' : ''}">${l}<span class="cnt">${n}</span></button>`; }).join('')}</div>
      <input type="search" data-ui="flowQ" value=""${esc(ui.flowQ || '')}" placeholder="Find a company, product, invoice or BL" style="min-width:260px"></div></div>${legend}`;
    if (!L.length) h += `<p class="empty-in">${all.length ? (fk !== 'all' && !qy ? `No ${fk === 'HK' ? 'HK to HK' : fk === 'BL' ? 'BL (export)' : 'VAT'} trades here.` : 'No trades match.') : 'No invoices in this period. Click <b>Make the plan</b> in the Simple list.'}${kind === 'group' && !grp.length && all.length ? ' No trade here goes through more than one group company.' : ''}</p>`;
    else h += `<div class="flows">${L.slice(0, lim).map(card).join('')}</div>${L.length > lim ? `<div style="margin-top:12px"><button class="btn" data-ui-set="flowN=${lim + 25}">Show 25 more <span class="muted">(${fmt(L.length - lim)} left)</span></button></div>` : ''}`;
    return h + '</div>';
  }
  // ================================================================ weekly invoice registers
  // The register of week W (Monday to Sunday) is reviewed on the Sunday 8 days before W and sent on the Friday before W.
  // Approving it confirms and locks the week's invoices (sales or purchases dated in it, with their whole BL chain and
  // group side), and stores a copy on the server that nothing can change or delete, admins included. A change after
  // that is an amendment: an admin unlocks the week, makes the change, and approves it again with a reason; that is a
  // new revision and every earlier one stays as it was.
  const Reg = { list: [], full: {}, loaded: false, loading: false, err: '' };
  const regSend = (wk) => addDays(wk, -3), regReview = (wk) => addDays(wk, -8);
  const regDefault = () => { let w = addDays(mondayOf(TODAY), 7); while (regSend(w) < TODAY) w = addDays(w, 7); return w; };
  const regLast = (wk) => Reg.list.filter((r) => r.week === wk).sort((a, b) => b.revision - a.revision)[0] || null;
  const lockedWeeks = () => new Set(state.invPlan.map((i) => i.regWk).filter(Boolean));   // approved weeks, also while being amended
  const regLocked = (i) => !!(i && i.regWk && !(ui.amend || {})[i.regWk]);
  async function regLoad(force) {
    if (Reg.loading || (Reg.loaded && !force)) return;
    if (Store.mode !== 'server') { Reg.list = (state.registers || []).map(({ snapshot, ...r }) => r); Reg.full = {}; (state.registers || []).forEach((r) => ((Reg.full[r.week] = Reg.full[r.week] || []).push(r))); Reg.loaded = true; return; }
    Reg.loading = true;
    try { const r = await fetch('/api/registers', { cache: 'no-store', credentials: 'same-origin' }); if (!r.ok) throw new Error('HTTP ' + r.status); Reg.list = (await r.json()).registers; Reg.full = {}; Reg.loaded = true; Reg.err = ''; }
    catch (e) { Reg.err = 'Could not load the approved registers: ' + e.message; }
    Reg.loading = false; render();
  }
  async function regRevisions(wk) {
    if (Reg.full[wk]) return Reg.full[wk];
    const r = await fetch('/api/registers/' + wk, { cache: 'no-store', credentials: 'same-origin' }); if (!r.ok) throw new Error('HTTP ' + r.status);
    return (Reg.full[wk] = (await r.json()).revisions);
  }
  // the invoices of a week: a sale or a purchase dated in it, plus the rest of its BL chain and its group side
  function regInvoices(wk) {
    const end = addDays(wk, 6), inW = (d) => d && d >= wk && d <= end, pick = new Set();
    state.invPlan.forEach((i) => { if (inW(i.date) || inW(i.purchaseDate)) pick.add(i); });
    [...pick].forEach((i) => state.invPlan.forEach((j) => { if ((i.chain && j.chain === i.chain) || (i.linkOf && (j.id === i.linkOf || j.linkOf === i.linkOf)) || j.linkOf === i.id) pick.add(j); }));
    return [...pick];
  }
  const REG_F = ['co', 'date', 'purchaseDate', 'buyer', 'supplier', 'channel', 'product', 'qty', 'rate', 'net', 'vat', 'gross', 'costNet', 'costVat', 'costGross', 'invNo', 'collectBy', 'payBy'];
  function regDiff(wk, snap) {
    const now = new Map(regInvoices(wk).map((i) => [i.id, i])), was = new Map(snap.invoices.map((i) => [i.id, i])), out = [];
    was.forEach((a, id) => { const b = now.get(id); if (!b) out.push({ i: a, what: 'removed' }); else { const f = REG_F.filter((k) => String(a[k] ?? '') !== String(b[k] ?? '')); if (f.length) out.push({ i: b, what: 'changed: ' + f.join(', ') }); } });
    now.forEach((b, id) => { if (!was.has(id)) out.push({ i: b, what: 'added' }); });
    return out;
  }
  async function regApprove(wk) {
    const last = regLast(wk), amend = !!last, reasonEl = $('#reg-reason'), reason = reasonEl ? reasonEl.value.trim() : '';
    if (amend && reason.length < 10) { toast('Say why the approved register is being amended (a sentence).'); if (reasonEl) reasonEl.focus(); return; }
    const L = regInvoices(wk);
    if (!L.length) { toast('No invoices in this week.'); return; }
    L.forEach((i) => { i.status = 'confirmed'; if (!i.regWk || i.regWk > wk) i.regWk = wk; });
    const snapshot = { week: wk, app: window.APP_VERSION || '', invoices: JSON.parse(JSON.stringify(L)) };
    try {
      if (Store.mode === 'server') {
        const r = await fetch('/api/registers/' + wk, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': Store.csrf }, body: JSON.stringify({ snapshot, reason, after: last ? last.revision : 0 }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      } else {
        state.registers = state.registers || [];
        state.registers.push({ week: wk, revision: (last ? last.revision : 0) + 1, invoices: L.length, reason: reason || null, by: 'this browser', at: new Date().toISOString(), snapshot });
      }
    } catch (e) { toast('Not approved: ' + e.message); await regLoad(true); return; }
    if (ui.amend) delete ui.amend[wk];
    save(); await regLoad(true); delete Reg.full[wk]; render();
    toast(`Week of ${dLabel(wk)} ${amend ? 'amended (revision ' + ((last.revision || 0) + 1) + ')' : 'approved'}: ${L.length} invoices locked.`);
  }
  async function regExport(wk, rev) {
    if (!rev) { exportInvoiceBook(wk); return; }
    let R; try { R = (await regRevisions(wk)).find((x) => x.revision === rev); } catch (e) { toast('Could not load it: ' + e.message); return; }
    if (!R) return;
    const keep = state.invPlan, ids = new Set(R.snapshot.invoices.map((i) => i.id));
    state.invPlan = keep.filter((i) => !ids.has(i.id)).concat(R.snapshot.invoices);
    try { exportInvoiceBook(wk, `Approved by ${R.by} on ${dLabel(R.at.slice(0, 10))}, revision ${R.revision}${R.reason ? ' (amended: ' + R.reason + ')' : ''}`, `approved rev ${R.revision}`); }
    finally { state.invPlan = keep; }
  }
  function registerView() {
    regLoad();
    const wk = ui.regWk || regDefault(), last = regLast(wk), amending = !!(ui.amend || {})[wk], L = regInvoices(wk);
    const weeks = []; for (let w = mondayOf(TODAY), k = 0; k < 6; k++, w = addDays(w, 7)) weeks.push(w);
    Reg.list.forEach((r) => { if (!weeks.includes(r.week)) weeks.push(r.week); }); weeks.sort();
    const badge = (w) => { const r = regLast(w); return r ? `<span class="badge b-good">${I.check}Approved${r.revision > 1 ? ', rev ' + r.revision : ''}</span>` : regSend(w) < TODAY ? '<span class="badge b-n">Not approved</span>' : '<span class="badge b-warn">To review</span>'; };
    let h = `<div class="card"><div class="card-head"><div><h2>Weekly invoice registers</h2><p class="sub">Each week's register (Monday to Sunday) is reviewed on the Sunday a week before and sent on the Friday before the week. <b>Approve</b> confirms and locks the week's invoices and keeps a copy of the register that nobody can change or delete, admins included; Friday's file is that copy. If something has to change after that, an admin unlocks the week and approves it again with the reason: a new revision, the earlier ones are kept.${Store.mode === 'server' ? '' : ' <b>This browser is not on the shared server, so approved registers are only kept here.</b>'}</p></div></div>
      ${Reg.err ? `<p class="note warn">${esc(Reg.err)}</p>` : ''}
      <div class="tw"><table><thead><tr><th>Week</th><th>Review on</th><th>Send on</th><th class="num">Invoices</th><th>Status</th><th>Approved</th><th></th></tr></thead><tbody>
      ${weeks.map((w) => { const r = regLast(w); return `<tr class="${w === wk ? 'sel' : ''}"><td><b>${dLabel(w)} – ${dLabel(addDays(w, 6))}</b></td><td>Sun ${dLabel(regReview(w))}</td><td>Fri ${dLabel(regSend(w))}</td><td class="num">${fmt(regInvoices(w).length)}</td><td>${badge(w)}</td><td class="small muted">${r ? `${esc(r.by)}, ${dLabel(r.at.slice(0, 10))}` : ''}</td><td><button class="btn sm" data-ui-set="regWk=${w}">Open</button></td></tr>`; }).join('')}</tbody></table></div></div>`;
    const sales = L.filter((i) => i.date >= wk && i.date <= addDays(wk, 6)), tot = sales.reduce((a, i) => a + (+i.gross || 0), 0);
    h += `<div class="card"><div class="card-head"><div><h2>Week of ${dLabel(wk)} – ${dLabel(addDays(wk, 6))} ${badge(wk)}</h2><p class="sub">Review on Sunday ${dLabel(regReview(wk))}, send on Friday ${dLabel(regSend(wk))}. ${fmt(L.length)} invoices (${fmt(sales.length)} sales this week, AED ${fmt(tot)} with VAT), with their BL chains and group sides.</p></div>
      <div class="actions">${last ? `<button class="btn pri" data-act="reg-export" data-rev="${last.revision}">${I.up}Export approved register</button>` : `<button class="btn" data-act="reg-export" data-rev="0">${I.up}Export draft</button><button class="btn pri ${ui.armed === 'reg-approve' ? 'arm' : ''}" data-act="reg-approve" ${L.length ? '' : 'disabled'}>${I.check}${ui.armed === 'reg-approve' ? 'Click again: approve and lock' : 'Approve and lock'}</button>`}</div></div>`;
    if (last) {
      const diff = amending || Reg.full[wk] ? (() => { const R = (Reg.full[wk] || []).find((x) => x.revision === last.revision); return R ? regDiff(wk, R.snapshot) : null; })() : null;
      if (!Reg.full[wk] && Store.mode === 'server') regRevisions(wk).then(render).catch(() => {});
      h += `<div class="note">${amending ? `<b>Unlocked for an amendment.</b> Change the week's invoices (Simple list or Detailed), then approve the amendment with the reason. It becomes revision ${last.revision + 1}; revision ${last.revision} is kept.
          <div class="row" style="margin-top:8px"><input id="reg-reason" placeholder="Why it is being amended (who asked, what changed)" style="flex:1;min-width:320px"><button class="btn pri" data-act="reg-amend-ok">Approve amendment</button><button class="btn" data-act="reg-amend-cancel">Cancel</button></div>`
        : `Approved and locked: these invoices can't be changed, deleted or re-planned. ${Store.admin || Store.mode !== 'server' ? `<button class="btn sm" data-act="reg-amend" style="margin-left:6px">Unlock to amend…</button>` : 'Only an admin can amend it.'}`}</div>`;
      if (diff && diff.length) h += `<p class="note warn"><b>${diff.length} change${diff.length > 1 ? 's' : ''} since revision ${last.revision}:</b> ${diff.slice(0, 8).map((d) => `${esc(short(coName(d.i.co)))} ${dLabel(d.i.date)} AED ${fmt(d.i.gross)} ${d.what}`).join('; ')}${diff.length > 8 ? '…' : ''}</p>`;
      const revs = Reg.list.filter((r) => r.week === wk);
      h += `<div class="tw" style="margin:10px 0"><table><thead><tr><th>Revision</th><th>Approved by</th><th>When</th><th class="num">Invoices</th><th>Reason</th><th></th></tr></thead><tbody>${revs.map((r) => `<tr><td>${r.revision}</td><td>${esc(r.by)}</td><td>${dLabel(r.at.slice(0, 10))} ${r.at.slice(11, 16)}</td><td class="num">${fmt(r.invoices)}</td><td class="small">${esc(r.reason || (r.revision === 1 ? 'First approval' : ''))}</td><td><button class="btn sm" data-act="reg-export" data-rev="${r.revision}">${I.up}Download</button></td></tr>`).join('')}</tbody></table></div>`;
    }
    const lines = [];
    L.forEach((i) => { if (i.purchaseDate >= wk && i.purchaseDate <= addDays(wk, 6) && i.supplier) lines.push([i.purchaseDate, i, true]); if (i.date >= wk && i.date <= addDays(wk, 6)) lines.push([i.date, i, false]); });
    lines.sort((a, b) => a[0].localeCompare(b[0]) || coName(a[1].co).localeCompare(coName(b[1].co)));
    h += `<div class="tw"><table><thead><tr><th>Date</th><th>Type</th><th>Invoice from</th><th>Invoice to</th><th>Kind</th><th class="num">Amount (AED)</th><th>Status</th></tr></thead><tbody>
      ${lines.map(([d, i, buy]) => `<tr><td>${dLabel(d)}</td><td>${buy ? 'Purchase' : '<b>Sale</b>'}</td><td>${esc(buy ? i.supplier : coName(i.co))}</td><td>${esc(buy ? coName(i.co) : i.buyer || '')}</td><td class="small">${buy ? buyTaxOf(i) : taxOf(i)} <span class="muted">· ${buy ? (i.costVat ? 'incl. VAT' : 'no VAT') : kindOf(i)}</span></td><td class="num">${fmt(buy ? i.costGross : i.gross, 2)}</td><td>${regLocked(i) ? `<span class="badge b-good">${I.check}Locked</span>` : i.status === 'confirmed' ? '<span class="badge b-good">Confirmed</span>' : '<span class="badge b-warn">Planned</span>'}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No invoices dated in this week. Make the plan first (Simple list).</td></tr>'}</tbody></table></div></div>`;
    return h;
  }
  // weeks (Monday to Sunday) that overlap the period
  function weeksOf([a, b]) {
    const out = []; let m = addDays(a, -((new Date(a + 'T00:00:00Z').getUTCDay() + 6) % 7));
    while (m <= b) { out.push([m, addDays(m, 6)]); m = addDays(m, 7); }
    return out;
  }
  // weekly sales and purchase targets per company: the period's projection spread evenly over its business days;
  // each day's purchase falls leadDays business days before the sale it supplies
  function weeklyView() {
    const range = periodRange(ui.period), weeks = weeksOf(range), cos = scopeCos(), S = state.plannerSettings;
    const days = businessDays(...range), wk = (d) => weeks.findIndex(([x, y]) => d >= x && d <= y);
    const thisWk = wk(TODAY);
    const data = cos.map((c) => {
      const alloc = allocOk(c.id), lead = leadOf(c.id), m = 1 - marginOf(c.id);
      const sT = alloc ? weeklySalesTargets(c.id, ui.period) : weeks.map(() => 0), pT = weeks.map(() => 0), sA = weeks.map(() => 0), pA = weeks.map(() => 0), sP = weeks.map(() => 0), pP = weeks.map(() => 0);
      // purchases: each day's share of its week's sales target, bought lead days earlier
      weeks.forEach(([a, b], k) => { const ds = days.filter((d) => d >= a && d <= b); ds.forEach((d) => { const j = wk(bizAdd(d, -lead)); pT[j >= 0 ? j : 0] += (sT[k] / ds.length) * m; }); });
      let stockIssue = 0;
      state.invPlan.forEach((i) => {
        if (i.co !== c.id) return;
        const ks = wk(i.date), kp = wk(i.purchaseDate || i.date), conf = i.status === 'confirmed';
        if (inRange(i.date, range) && ks >= 0) (conf ? sA : sP)[ks] += +i.net || 0;
        if (inRange(i.purchaseDate || i.date, [weeks[0][0], range[1]]) && kp >= 0) (conf ? pA : pP)[kp] += +i.costNet || 0;
        if (i.purchaseDate > i.date) stockIssue++;
      });
      return { c, sT, pT, sA, pA, sP, pP, stockIssue, alloc };
    });
    const head = `<tr><th>Company</th>${weeks.map(([x], k) => `<th class="num ${k === thisWk ? 'now' : ''}">${dLabel(x).slice(0, 6)}</th>`).join('')}<th class="num">Total</th></tr>`;
    const cell = (t, a, p, k) => {
      const past = k < 0 ? range[1] < TODAY : thisWk < 0 ? weeks[k][1] < TODAY : k < thisWk, cur = k >= 0 && k === thisWk;
      const cls = !t ? '' : a >= t - 1 ? 'good' : past ? 'bad' : cur && a < t ? 'warn' : '';
      return `<td class="num wk ${k === thisWk ? 'now' : ''}"><b>${t ? fmtM(t) : '–'}</b><span class="act ${cls}">${a ? fmtM(a) : '0'}${p ? ` <i>+${fmtM(p)}</i>` : ''}</span></td>`;
    };
    const table = (key, keyA, keyP) => {
      const T = weeks.map(() => [0, 0, 0]); let tt = [0, 0, 0];
      const rows = data.map((d) => { d[key].forEach((v, k) => { T[k][0] += v; T[k][1] += d[keyA][k]; T[k][2] += d[keyP][k]; }); const s = [d[key], d[keyA], d[keyP]].map((a) => a.reduce((x, y) => x + y, 0)); tt = tt.map((v, i) => v + s[i]);
        return `<tr><td>${esc(short(d.c.name))}${d.alloc ? '' : ' <span class="badge b-n">Not VAT registered</span>'}${d.stockIssue && key === 'pT' ? ` <span class="badge b-bad">${d.stockIssue} sold before bought</span>` : ''}</td>${d[key].map((v, k) => cell(v, d[keyA][k], d[keyP][k], k)).join('')}${cell(s[0], s[1], s[2], -1)}</tr>`; }).join('');
      return rows + `<tr class="tot"><td>Total</td>${T.map((v, k) => cell(v[0], v[1], v[2], k)).join('')}${cell(tt[0], tt[1], tt[2], -1)}</tr>`;
    };
    const issues = data.reduce((a, d) => a + d.stockIssue, 0);
    return `<div class="card"><div class="card-head"><div><h2>Sales targets by week, ${periodLabel(ui.period)}</h2><p class="sub">Target in bold; below it, confirmed sales, plus planned in grey. Net of VAT. Weekly targets vary at random but add up to the period's projection; when a week gets more invoices than its target, the extra comes off the weeks after it. Green = target met; red = a past week that fell short.</p></div></div>
      <div class="tw"><table class="weekly">${head}<tbody>${table('sT', 'sA', 'sP')}</tbody></table></div></div>
      <div class="card"><div class="card-head"><div><h2>Purchase targets by week ${issues ? `<span class="badge b-bad">${issues} invoices sold before bought</span>` : '<span class="badge b-good">Stock always bought before it is sold</span>'}</h2><p class="sub">Purchases are planned before the sales they supply (each company's own number of business days), at sales × (1 − the company's GP margin). Below the target: confirmed purchases, plus suggested in grey.</p></div></div>
      <div class="tw"><table class="weekly">${head}<tbody>${table('pT', 'pA', 'pP')}</tbody></table></div></div>`;
  }

  // ---------------------------------------------------------------- view: reconciliation & credit
  function reminders() {
    const out = [];
    state.invPlan.forEach((i) => {
      if (i.status !== 'confirmed') return;
      const got = settledOf(i.id, 'collect'), due = i.collectBy || addDays(i.date, i.creditDays || 0);
      out.push({ inv: i, side: 'collect', party: i.buyer, due, days: daysBetween(TODAY, due), amount: +i.gross || 0, settled: got, balance: r2((+i.gross || 0) - got) });
      if (i.supplier) { const paid = settledOf(i.id, 'pay'), pdue = i.payBy || addDays(i.date, i.purchaseCredit || 0); out.push({ inv: i, side: 'pay', party: i.supplier, due: pdue, days: daysBetween(TODAY, pdue), amount: +i.costGross || 0, settled: paid, balance: r2((+i.costGross || 0) - paid) }); }
    });
    return out.sort((a, b) => a.due.localeCompare(b.due));
  }
  function viewRecon() {
    if (!state.groupCos.length) return empty('No companies yet', 'Load the mapping workbook first.');
    const range = periodRange(ui.period), cos = scopeCos();
    let h = `<div class="card"><h2>Projected, invoiced and settled, ${periodLabel(ui.period)}</h2><p class="sub">Invoiced = confirmed invoices dated in the period. Collected / paid = bank settlements recorded against those invoices (any date). Amounts in AED.</p><div class="tw"><table><thead><tr><th>Company</th><th class="num">Projected (net)</th><th class="num">Invoiced (net)</th><th>Invoiced vs projected</th><th class="num">Invoiced (gross)</th><th class="num">Collected</th><th class="num">To collect</th><th class="num">Overdue</th><th class="num">Purchases (gross)</th><th class="num">Paid</th><th class="num">To pay</th></tr></thead><tbody>`;
    const T = Array(10).fill(0), el = timeGone(range);
    cos.forEach((c) => {
      const inv = state.invPlan.filter((i) => i.co === c.id && i.status === 'confirmed' && inRange(i.date, range));
      const pj = projFor(c.id, null, ui.period), net = inv.reduce((s, i) => s + (+i.net || 0), 0), gross = inv.reduce((s, i) => s + (+i.gross || 0), 0);
      const col = inv.reduce((s, i) => s + settledOf(i.id, 'collect'), 0), od = inv.filter((i) => (i.collectBy || addDays(i.date, i.creditDays || 0)) < TODAY).reduce((s, i) => s + Math.max(0, (+i.gross || 0) - settledOf(i.id, 'collect')), 0);
      const pur = inv.reduce((s, i) => s + (i.supplier ? +i.costGross || 0 : 0), 0), paid = inv.reduce((s, i) => s + settledOf(i.id, 'pay'), 0);
      const v = [pj, net, null, gross, col, gross - col, od, pur, paid, pur - paid]; v.forEach((x, k) => { if (x != null) T[k] += x; });
      h += `<tr><td>${esc(c.name)}</td><td class="num">${fmt(pj)}</td><td class="num">${fmt(net)}</td><td>${meter(pj ? net / pj : null, el)}</td><td class="num">${fmt(gross)}</td><td class="num">${fmt(col)}</td><td class="num">${fmt(gross - col)}</td><td class="num" style="${od > 0.5 ? 'color:var(--bad);font-weight:650' : ''}">${fmt(od)}</td><td class="num">${fmt(pur)}</td><td class="num">${fmt(paid)}</td><td class="num">${fmt(pur - paid)}</td></tr>`;
    });
    h += `<tr class="tot"><td>Total</td><td class="num">${fmt(T[0])}</td><td class="num">${fmt(T[1])}</td><td>${meter(T[0] ? T[1] / T[0] : null, el)}</td>${[3, 4, 5, 6, 7, 8, 9].map((k) => `<td class="num">${fmt(T[k])}</td>`).join('')}</tr></tbody></table></div></div>`;
    // credit reminders
    const ids = new Set(cos.map((c) => c.id));
    let rs = reminders().filter((r) => ids.has(r.inv.co));
    const nOver = rs.filter((r) => r.balance > 0.5 && r.days < 0).length, nWeek = rs.filter((r) => r.balance > 0.5 && r.days >= 0 && r.days <= 7).length;
    if (ui.recFilter === 'open') rs = rs.filter((r) => r.balance > 0.5); else if (ui.recFilter === 'collect' || ui.recFilter === 'pay') rs = rs.filter((r) => r.balance > 0.5 && r.side === ui.recFilter); else if (ui.recFilter === 'due') rs = rs.filter((r) => r.balance > 0.5 && r.days <= 7);
    h += `<div class="card"><div class="card-head"><div><h2>Credit period reminders</h2><p class="sub">Collect by = sale date + the buyer's credit days. Pay by = purchase date + the supplier's credit days, moved so it is never on a collection day and at least the company's own number of days (Invoice planning settings) from its own collection. Today: ${dLabel(TODAY)}.</p></div>
      <div class="row"><span class="badge ${nOver ? 'b-bad' : 'b-good'}">${nOver} overdue</span><span class="badge ${nWeek ? 'b-warn' : 'b-good'}">${nWeek} due within 7 days</span>
      <div class="seg">${[['open', 'All open'], ['due', 'Overdue / 7 days'], ['collect', 'To collect'], ['pay', 'To pay'], ['all', 'Incl. settled']].map(([k, l]) => `<button data-ui-set="recFilter=${k}" class="${ui.recFilter === k ? 'on' : ''}">${l}</button>`).join('')}</div></div></div>
      <div class="tw"><table><thead><tr><th>Due</th><th>Status</th><th>Type</th><th>Company</th><th>Party</th><th>Invoice</th><th class="num">Amount</th><th class="num">Settled</th><th class="num">Balance</th><th>Record bank settlement</th></tr></thead><tbody>
      ${rs.map((r) => { const st = r.balance <= 0.5 ? '<span class="badge b-good">Settled</span>' : r.days < 0 ? `<span class="badge b-bad">${-r.days} days overdue</span>` : r.days <= 7 ? `<span class="badge b-warn">Due in ${r.days} days</span>` : `<span class="badge b-n">In ${r.days} days</span>`;
        return `<tr data-iid="${r.inv.id}" data-side="${r.side}"><td>${dLabel(r.due)}</td><td>${st}</td><td>${r.side === 'collect' ? '<span class="badge b-acc">Collect</span>' : '<span class="badge b-n">Pay</span>'}</td><td class="small">${esc(short(coName(r.inv.co)))}</td><td>${esc(r.party)}</td><td class="small">${esc(r.inv.invNo || 'No number yet')}, ${dLabel(r.inv.date)}, ${r.inv.channel}</td><td class="num">${fmt(r.amount, 2)}</td><td class="num">${fmt(r.settled, 2)}</td><td class="num"><b>${fmt(r.balance, 2)}</b></td>
        <td>${r.balance > 0.5 ? `<div class="inl"><input type="date" data-st="date" value="${TODAY}" style="width:130px"><input type="number" data-st="amount" value="${r.balance}" style="width:110px"><input data-st="ref" placeholder="Bank ref" style="width:100px"><button class="btn sm" data-act="settle">Save</button></div>` : settlementsList(r.inv.id, r.side)}</td></tr>`; }).join('') || '<tr><td colspan="10" class="muted">Nothing here. Reminders appear once invoices are confirmed.</td></tr>'}
      </tbody></table></div></div>`;
    // bank statement import
    h += `<div class="card"><div class="card-head"><div><h2>Bank statement</h2><p class="sub">Load a statement (Excel or CSV with Date, Description, Credit, Debit). Credits are matched to amounts to collect and debits to amounts to pay of the chosen company, by amount and party name. Check the matches, then save them.</p></div>
      <div class="row"><select id="bank-co">${coOpts(ui.invCo || (ui.bank && ui.bank.co), null)}</select><button class="btn" data-act="import-bank">Load statement</button></div></div>`;
    if (ui.bank) {
      const B = ui.bank;
      h += `<p class="small">${esc(coName(B.co))}: ${B.lines.length} lines, ${B.lines.filter((l) => l.match).length} matched.</p><div class="tw"><table><thead><tr><th></th><th>Date</th><th>Description</th><th class="num">Credit</th><th class="num">Debit</th><th>Matched to</th></tr></thead><tbody>
        ${B.lines.map((l, k) => `<tr><td>${l.match ? `<input type="checkbox" data-bank="${k}" ${l.ok ? 'checked' : ''}>` : ''}</td><td>${dLabel(l.date)}</td><td class="small wrap">${esc(l.desc)}</td><td class="num">${l.cr ? fmt(l.cr, 2) : ''}</td><td class="num">${l.dr ? fmt(l.dr, 2) : ''}</td><td class="small">${l.match ? `${l.match.side === 'collect' ? 'Collect' : 'Pay'} · ${esc(l.match.party)} · ${esc(l.match.inv.invNo || dLabel(l.match.inv.date))} · balance ${fmt(l.match.balance, 2)}` : '<span class="muted">no match</span>'}</td></tr>`).join('')}
        </tbody></table></div><div class="row" style="margin-top:10px"><button class="btn pri" data-act="bank-apply">Save ticked matches</button><button class="btn" data-act="bank-cancel">Discard</button></div>`;
    }
    return h + '</div>';
  }
  const BUCKETS = [['Not due', -1e9, 0], ['1–30', 1, 30], ['31–60', 31, 60], ['61–90', 61, 90], ['Over 90', 91, 1e9]];
  function ageingRows(side, asOf, cos) {
    const out = [];
    state.invPlan.forEach((i) => {
      if (i.status !== 'confirmed' || !cos.has(i.co)) return;
      const R = side === 'R', start = R ? i.date : i.purchaseDate || i.date; if (start > asOf) return;
      if (!R && !i.supplier) return;
      const amt = R ? +i.gross || 0 : +i.costGross || 0, due = R ? i.collectBy : i.payBy;
      const done = state.bankSettled.filter((x) => x.invId === i.id && x.side === (R ? 'collect' : 'pay') && x.date <= asOf).reduce((a, x) => a + (+x.amount || 0), 0);
      const bal = r2(amt - done); if (bal <= 0.5) return;
      const od = daysBetween(due, asOf), b = BUCKETS.findIndex(([, lo, hi]) => od >= lo && od <= hi);
      out.push({ inv: i, party: R ? i.buyer : i.supplier, due, od, bal, b });
    });
    return out;
  }
  function viewAgeing() {
    if (!state.groupCos.length) return empty('No companies yet', 'Load the mapping workbook first.');
    const cos = new Set(scopeCos().map((c) => c.id)), R = ui.ageSide === 'R', rows = ageingRows(ui.ageSide, ui.asOf, cos);
    const tot = BUCKETS.map((_, k) => rows.filter((r) => r.b === k).reduce((a, r) => a + r.bal, 0)), all = tot.reduce((a, b) => a + b, 0);
    let h = `<div class="toolbar"><div class="seg"><button data-ui-set="ageSide=R" class="${R ? 'on' : ''}">Receivables</button><button data-ui-set="ageSide=P" class="${!R ? 'on' : ''}">Payables</button></div>
      <div class="seg"><button data-ui-set="ageView=party" class="${ui.ageView === 'party' ? 'on' : ''}">By party</button><button data-ui-set="ageView=inv" class="${ui.ageView === 'inv' ? 'on' : ''}">By invoice</button></div><span class="sp"></span><button class="btn" data-act="export-ageing">${I.up}Export</button></div>
      <div class="card"><h2>${R ? 'Owed to us' : 'We owe'} as of ${dLabel(ui.asOf)}</h2><p class="sub">${R ? 'Confirmed sales not yet collected' : 'Purchases for confirmed sales not yet paid'}, aged by days past the ${R ? 'collect-by' : 'pay-by'} date. Gross, in AED.</p>
      <div class="figs ages">${BUCKETS.map(([l], k) => `<div class="fig ${k >= 3 && tot[k] > 0.5 ? 'bad' : ''}"><div class="l">${k ? l + ' days' : l}</div><div class="v">${fmtM(tot[k])}</div><div class="n">${all ? pct(tot[k] / all, 0) : '–'}</div></div>`).join('')}<div class="fig"><div class="l">Total</div><div class="v">${fmtM(all)}</div><div class="n">${rows.length} invoices</div></div></div>
      <div class="agebar">${BUCKETS.map((_, k) => (tot[k] > 0 ? `<span class="a${k}" style="flex:${tot[k]}" title="${BUCKETS[k][0]}: ${fmt(tot[k])}"></span>` : '')).join('')}</div></div>`;
    const bh = BUCKETS.map(([l], k) => `<th class="num">${k ? l : l}</th>`).join('');
    if (ui.ageView === 'party') {
      h += `<div class="card"><div class="tw"><table><thead><tr><th>${R ? 'Buyer' : 'Supplier'}</th>${bh}<th class="num">Total</th></tr></thead><tbody>`;
      scopeCos().forEach((c) => {
        const cr = rows.filter((r) => r.inv.co === c.id); if (!cr.length) return;
        const parties = [...new Set(cr.map((r) => r.party))].sort();
        const sumB = (rs) => BUCKETS.map((_, k) => rs.filter((r) => r.b === k).reduce((a, r) => a + r.bal, 0));
        const ct = sumB(cr);
        h += `<tr class="grp"><td>${esc(c.name)}</td>${ct.map((v) => `<td class="num">${v ? fmt(v) : ''}</td>`).join('')}<td class="num">${fmt(ct.reduce((a, b) => a + b, 0))}</td></tr>`;
        parties.forEach((p) => { const v = sumB(cr.filter((r) => r.party === p)); h += `<tr><td style="padding-left:34px">${esc(p)}</td>${v.map((x, k) => `<td class="num ${k >= 3 && x ? 'neg' : ''}">${x ? fmt(x) : ''}</td>`).join('')}<td class="num">${fmt(v.reduce((a, b) => a + b, 0))}</td></tr>`; });
      });
      h += `<tr class="tot"><td>Total</td>${tot.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num">${fmt(all)}</td></tr></tbody></table></div></div>`;
    } else {
      h += `<div class="card"><div class="tw"><table><thead><tr><th>Company</th><th>${R ? 'Buyer' : 'Supplier'}</th><th>Invoice</th><th>${R ? 'Sale' : 'Purchase'} date</th><th>Due</th><th class="num">Days past due</th><th>Bucket</th><th class="num">Balance</th></tr></thead><tbody>
        ${rows.sort((a, b) => b.od - a.od).map((r) => `<tr><td>${esc(short(coName(r.inv.co)))}</td><td>${esc(r.party)}</td><td>${esc(r.inv.invNo || 'No number yet')}, ${r.inv.channel}</td><td>${dLabel(R ? r.inv.date : r.inv.purchaseDate)}</td><td>${dLabel(r.due)}</td><td class="num">${r.od > 0 ? r.od : ''}</td><td><span class="badge ${r.b === 0 ? 'b-n' : r.b <= 2 ? 'b-warn' : 'b-bad'}">${BUCKETS[r.b][0]}</span></td><td class="num">${fmt(r.bal, 2)}</td></tr>`).join('') || `<tr><td colspan="8" class="muted">Nothing outstanding on ${dLabel(ui.asOf)}.</td></tr>`}
        </tbody></table></div></div>`;
    }
    return h;
  }
  // ---------------------------------------------------------------- view: VAT registration
  function vatRows() {
    const out = state.vatReg.map((v) => ({ v, name: v.name, listed: true }));
    const seen = new Set(out.map((r) => nkey(r.name)));
    const add = (n) => { if (!n || vatRec(n) || seen.has(nkey(n))) return; seen.add(nkey(n)); out.push({ v: null, name: n, listed: false }); };
    state.groupCos.forEach((c) => add(c.name));
    state.partyMap.forEach((m) => { if (m.region === 'UAE') add(m.party); });
    out.forEach((r) => {
      const v = r.v || vatRec(r.name); r.vat = v ? v.vat : ''; r.ct = v ? v.ct : ''; r.remarks = v ? v.remarks : '';
      r.group = state.groupCos.some((c) => vatRec(c.name) === r.v && r.v ? true : nkey(c.name) === nkey(r.name));
      const k = ekey(r.name); r.uses = new Set(state.partyMap.filter((m) => m.region === 'UAE' && (r.v ? vatRec(m.party) === r.v : ekey(m.party) === k)).map((m) => m.co)).size;
    });
    return out;
  }
  const YN = (v) => (v === 'YES' ? 'Yes' : v === 'NO' ? 'No' : 'Not given');
  // ---- Bills of lading page: real BLs typed in, put on the BLs the plan asked for
  const BLF = [['no', 'BL number', 1], ['date', 'Shipped on board', 1, 'date'], ['vessel', 'Vessel'], ['voyage', 'Voyage'], ['pol', 'Port of loading'], ['pod', 'Port of discharge'],
    ['shipper', 'Shipper', 0, '', 'wide'], ['consignee', 'Consignee', 0, '', 'wide'], ['goods', 'Goods', 1, '', 'wide'], ['qty', 'Quantity', 1, 'number'], ['unit', 'Unit'], ['containers', 'Containers'],
    ['notify', 'Notify party', 0, '', 'wide'], ['delivery', 'Place of delivery'], ['incoterms', 'Incoterms'], ['hs', 'HS code'], ['weight', 'Gross weight (KG)', 0, 'number'], ['packages', 'Packages'], ['note', 'Note', 0, '', 'wide']];
  const blFlow = (tr) => { const z = tr[tr.length - 1]; return [tr[0].supplier || 'no supplier', ...tr.map((t) => coName(t.co)), z.buyer || 'no buyer'].map((x) => esc(short(x))).join(' <span class="muted">→</span> '); };
  const tStatus = (tr) => (tr.every((t) => t.status === 'confirmed') ? '<span class="badge b-good">Invoiced</span>' : tr.some((t) => t.status === 'confirmed') ? '<span class="badge b-warn">Partly invoiced</span>' : '<span class="badge b-acc">Planned</span>');
  // ---- BL request (monthly, for the CEO): every BL the plan needs in a month, by product: how many BLs, the volume and
  // the amount (the value of the goods as exported: the last sale on the BL, AED; no VAT on BL invoices). A BL is in the
  // month it is needed (its first company's purchase). Real BLs already in show with their own number.
  const brDefault = () => { const y = +state.plannerSettings.year, t = TODAY.slice(0, 7), n = addDays(TODAY.slice(0, 8) + '28', 7).slice(0, 7); const m = +t.slice(0, 4) === y ? t : +n.slice(0, 4) === y ? n : +t.slice(0, 4) < y ? `${y}-01` : `${y}-12`; return 'M' + m.slice(5, 7); };
  function blRequest(m, cosL) {
    const range = periodRange(m), ids = new Set(cosL.map((c) => c.id)), y = +state.plannerSettings.year;
    const bls = blPools([`${y - 1}-10-01`, `${y + 1}-03-31`]).filter((b) => inRange(b.date, range) && b.trades.some((t) => ids.has(t.co)));
    const rows = bls.map((b) => {
      const f = b.trades[0], z = b.trades[b.trades.length - 1], R = b.bill;
      const product = itemName(R ? (billProduct(R, b.trades.map((t) => t.co)) || {}).name || R.goods : f.product || '');
      const qty = R && +R.qty ? +R.qty : +f.qty || null, unit = R && +R.qty ? normUnit(R.unit) || R.unit : f.unit || '';
      return { b, no: b.no, real: !!R, date: b.date, product, cat: catOf(product, R ? '' : f.productId), qty, unit,
        amount: r2(+z.net || 0), cost: r2(+b.cost || 0), from: f.supplier || '', to: z.buyer || '', cos: b.trades.map((t) => short(coName(t.co))).join(' → '), trades: b.trades.length,
        status: R ? 'Real BL in' : b.date < TODAY ? 'Overdue' : 'To request' };
    }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const by = new Map();
    rows.forEach((r) => { const k = pk(r.product) + '|' + (r.unit || ''); const g = by.get(k) || by.set(k, { product: r.product || 'Goods not set', cat: r.cat, unit: r.unit, n: 0, qty: 0, noQty: 0, amount: 0, real: 0 }).get(k); g.n++; if (r.qty) g.qty += r.qty; else g.noQty++; g.amount += r.amount; if (r.real) g.real++; });
    const prods = [...by.values()].sort((a, b) => b.amount - a.amount);
    return { range, rows, prods, n: rows.length, amount: rows.reduce((a, r) => a + r.amount, 0), real: rows.filter((r) => r.real).length };
  }
  function exportBlRequest() {
    const m = ui.brMonth || brDefault(), cosL = scopeCos(), R = blRequest(m, cosL), label = periodLabel(m), scope = cosL.length === state.groupCos.length ? 'all group companies' : cosL.length === 1 ? cosL[0].name : `${cosL.length} companies`;
    const B = XL.book(`BL request, ${label}`), span = `${dLabel(R.range[0])} – ${dLabel(R.range[1])}`;
    const note = 'amount = value of the goods as exported (the last sale on the BL), AED; BL invoices carry no VAT';
    xlTable(B, 'BL request', { title: `BL request, ${label}`, sub: `${span}  |  ${scope}  |  ${R.n} BLs, ${R.real} already in  |  ${note}  |  prepared ${dLabel(TODAY)}`, footer: `BL request, ${label}`, portrait: true,
      cols: [44, 16, 10, 16, 9, 20, 34], head: ['Product', 'Category', 'BLs', 'Volume', 'Unit', 'Amount (AED)', 'Note'],
      align: ['', '', 'r', 'r', 'c', 'r', ''], types: ['', '', 'i', 'i', 'c', 'm', ''],
      rows: R.prods.map((g) => [g.product, g.cat || '', g.n, g.qty ? r2(g.qty) : '', g.unit || '', r2(g.amount), g.noQty ? `volume of ${g.noQty} BL${g.noQty > 1 ? 's' : ''} not known: no rate for this product` : '']),
      cellStyle: (c) => (c === 0 ? { b: 1, color: XS.NAVY } : c === 5 ? { b: 1 } : c === 6 ? { color: XS.MUTED, i: 1 } : null), total: { label: 'Total', sum: [2, 5] } });
    xlTable(B, 'BLs', { title: `BLs needed, ${label}`, sub: `${span}  |  ${scope}  |  one row per BL, in the order needed  |  ${note}`, footer: `BLs, ${label}`,
      cols: [14, 13, 13, 40, 14, 10, 18, 40, 60, 40], head: ['BL', 'Status', 'Needed by', 'Product', 'Volume', 'Unit', 'Amount (AED)', 'Bought from', 'Companies', 'Sold to'],
      align: ['', 'c', 'c', '', 'r', 'c', 'r', '', '', ''], types: ['', 'c', 'd', '', 'i', 'c', 'm', '', '', ''],
      rows: R.rows.map((r) => [r.no, r.status, r.date, r.product, r.qty != null ? r.qty : '', r.unit || '', r.amount, r.from, r.cos, r.to]),
      cellStyle: (c, v) => (c === 0 ? { b: 1, color: XS.NAVY } : c === 1 ? (v === 'Real BL in' ? { color: XS.GREEN } : v === 'Overdue' ? { b: 1, color: XS.AMBER } : null) : c === 6 ? { b: 1 } : null),
      total: { label: 'Total', count: 1, sum: [6] } });
    B.save(`BL request ${label} ${TODAY}.xlsx`);
    toast(`BL request for ${label} exported: ${R.n} BLs, AED ${fmt(R.amount)}.`);
  }
  function viewBills() {
    const S = state.plannerSettings, E = ui.billEdit ? billById(ui.billEdit) : null, val = (k) => esc(E && E[k] != null ? E[k] : k === 'unit' ? 'MT' : '');
    const names = [...new Set(state.productList.map((p) => p.name))].sort();
    let h = `<div class="card"><div class="card-head"><div><h2>${E ? 'Edit bill of lading ' + esc(E.no) : 'Add a bill of lading'}</h2><p class="sub">Type the BL's details as they are on the document. Put it on the BL the plan asked for (the app suggests which), and the invoices on it follow the BL: its goods, its quantity, and its date as the first company's purchase. Its number then shows on every screen and in the Excel book in place of the planned one. Invoices already confirmed are not changed, only flagged where they differ.</p></div></div>
      <div class="bform">${BLF.map(([k, l, req, type, cls]) => `<label class="field ${cls || ''}">${l}${req ? ' *' : ''}${k === 'unit' ? `<select id="bf-unit">${BL_UNITS.map((u) => `<option ${val('unit') === u ? 'selected' : ''}>${u}</option>`).join('')}</select>` : `<input id="bf-${k}" ${type ? `type="${type}"` : ''} ${type === 'number' ? 'step="any" min="0"' : ''} ${k === 'goods' ? 'list="bf-prods"' : ''} value="${val(k)}" autocomplete="off">`}</label>`).join('')}</div>
      <datalist id="bf-prods">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="row" style="margin-top:12px"><button class="btn pri" data-act="bill-save">${I.check}${E ? 'Save changes' : 'Add BL'}</button>${E ? '<button class="btn" data-act="bill-cancel">Cancel</button>' : ''}</div></div>`;
    // the real BLs
    const bills = [...state.bills].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    h += `<div class="card"><div class="card-head"><div><h2>Real bills of lading</h2><p class="sub">${bills.length ? `${bills.length} BL${bills.length > 1 ? 's' : ''}, ${bills.filter((b) => billTrades(b.id).length).length} on the plan.` : 'None yet.'} A BL that matches nothing planned can have trades of its own: pick the companies it goes through.</p></div></div>`;
    if (bills.length) h += `<div class="tw"><table class="bills"><thead><tr><th>BL</th><th>Shipped</th><th>Vessel and route</th><th>Shipper → consignee</th><th>Goods</th><th class="num">Quantity</th><th>On the plan</th><th></th></tr></thead><tbody>
      ${bills.map((b) => {
        const tr = billTrades(b.id), diffs = billDiffs(b), arm2 = ui.armed === 'bill-del-' + b.id;
        let on, sub = '';
        const rt = routeOf(b);
        if (tr.length) on = `<div>${blFlow(tr)}</div>${b.replaced ? `<div class="small muted">In place of planned BL ${esc(b.replaced.no)} (${esc(b.replaced.flow)}, ${esc(b.replaced.goods)})</div>` : ''}${rt && !routeTrade(rt, tr) ? `<span class="flag warn">no trade ${esc(routeLabel(rt))} on it, though the BL names them</span>` : ''}<div class="small muted">${tr.length} trade${tr.length > 1 ? 's' : ''}, AED ${fmt(tr.reduce((a, t) => a + (+t.net || 0), 0))} in sales ${tStatus(tr)}</div>${diffs.map((d) => `<span class="flag warn">${esc(d)}</span>`).join('')}`;
        else {
          const M = billMatches(b), top = M.slice(0, 3), rest = M.slice(3, 40);
          on = `<span class="badge b-warn">Not on the plan</span>`;
          sub = (top.length ? `<div class="bmatch">${top.map((m) => `<div class="bm"><button class="btn sm" data-act="bill-assign" data-bill="${b.id}" data-t="${poolLead(m.p).id}">Put on ${esc(m.p.no)}</button><span>${blFlow(m.p.trades)}<br><span class="small muted">${esc(m.p.trades[0].product || 'no product')}${+m.p.trades[0].qty ? `, ${fmt(m.p.trades[0].qty)} ${esc(m.p.trades[0].unit || '')}` : ''}; needed ${dLabel(m.p.date)}: ${esc(m.why.join(', '))}</span></span></div>`).join('')}</div>`
            : '<div class="small muted" style="margin-top:4px">No planned BL is close to it (date, goods, quantity).</div>')
            + (rest.length ? `<select data-billpick="${b.id}" style="margin-top:6px;max-width:340px"><option value="">Another planned BL…</option>${rest.map((m) => `<option value="${poolLead(m.p).id}">${esc(m.p.no)}, ${dLabel(m.p.date)}, ${esc(short(coName(m.p.co)))}, ${esc(m.p.trades[0].product || '')}</option>`).join('')}</select>` : '');
          if (ui.billNew === b.id) {
            const cap = Math.max(1, Math.round(+S.blShare || 1)), P = billProduct(b, state.groupCos.map((c) => c.id)), cos = state.groupCos.filter((c) => !services(c.id));
            const rt = routeOf(b), pre = rt ? [rt.F, rt.T].filter(Boolean).map((c) => c.id) : [];
            sub += `<div class="bnew"><div class="small"><b>Trades of its own.</b> The companies it goes through, in order: the first buys the goods, each sells to the next, the last sells to the overseas buyer.</div>
              <div class="row" style="margin-top:6px">${Array.from({ length: Math.max(cap, 1) }, (_, k) => `<select id="bn-co-${k}" aria-label="Company ${k + 1}"><option value="">${k ? '(none)' : 'First company…'}</option>${cos.map((c) => `<option value="${c.id}" ${pre[k] === c.id ? 'selected' : ''}>${k + 1}. ${esc(short(c.name))}</option>`).join('')}</select>`).join('')}</div>
              <div class="row" style="margin-top:6px"><label class="ctl">Price per unit (AED)<input id="bn-rate" type="number" min="0" step="any" style="width:110px" placeholder="${P && +P.rate > 0 ? esc(P.rate) : 'needed'}"></label><span class="small muted">${P ? `Goods: ${esc(P.name)}${+P.rate > 0 ? `, AED ${fmt(P.rate)} per ${esc(P.unit || 'unit')} in Products & rates` : ', no rate in Products & rates'}` : 'These goods are not in the product list: type the price per unit'}</span>
              <button class="btn pri sm" data-act="bill-make" data-bill="${b.id}">Make the trades</button><button class="btn sm" data-ui-set="billNew=">Cancel</button></div></div>`;
          } else sub += `<div style="margin-top:6px"><button class="btn sm" data-ui-set="billNew=${b.id}">${I.plus}Trades of its own</button></div>`;
        }
        return `<tr><td><b>${esc(b.no)}</b>${b.containers ? `<div class="small muted">${esc(b.containers)}</div>` : ''}</td><td>${dLabel(b.date)}</td><td class="wrap small">${esc([b.vessel, b.voyage].filter(Boolean).join(' / ') || '–')}<div class="muted">${esc([b.pol, b.pod].filter(Boolean).join(' → '))}</div></td>
          <td class="wrap small">${esc(b.shipper || '–')}<div class="muted">→ ${esc(b.consignee || '–')}</div></td><td class="wrap small">${esc(b.goods)}</td><td class="num">${fmt(b.qty)} <span class="muted small">${esc(b.unit || '')}</span></td>
          <td class="wrap onplan">${on}${b.note ? `<div class="small muted">${esc(b.note)}</div>` : ''}</td>
          <td class="actions bact"><button class="btn sm" data-act="bill-edit" data-bill="${b.id}">Edit</button>${tr.length ? `<button class="btn sm" data-act="bill-off" data-bill="${b.id}" title="Take this BL off its trades">Take off</button>` : ''}<button class="btn sm danger ${arm2 ? 'arm' : ''}" data-act="bill-del" data-bill="${b.id}">${arm2 ? 'Click again' : 'Delete'}</button></td></tr>`
          + (sub ? `<tr class="bsub"><td></td><td colspan="7"><div class="small"><b>Which planned BL is it?</b> The closest by date, goods, quantity, shipper and consignee:</div>${sub}</td></tr>` : '');
      }).join('')}</tbody></table></div>`;
    h += '</div>';
    // the monthly BL request
    { const m = ui.brMonth || brDefault(), R = blRequest(m, scopeCos()), y = state.plannerSettings.year;
      h += `<div class="card"><div class="card-head"><div><h2>BL request, ${periodLabel(m)}</h2><p class="sub">For the CEO: every BL the plan needs in the month, by product, with its volume and amount (the value of the goods as exported, AED; no VAT on BL invoices). ${R.n ? `${R.n} BL${R.n > 1 ? 's' : ''}, AED ${fmt(R.amount)}${R.real ? `; ${R.real} already in` : ''}.` : ''}${R.prods.some((g) => g.noQty) ? ` The volume of a planned BL comes from its product's rate: ${R.prods.filter((g) => g.noQty).length} product${R.prods.filter((g) => g.noQty).length > 1 ? 's' : ''} here have no rate in Products & rates yet, so their volume is not known.` : ''}</p></div>
        <div class="actions"><select data-ui="brMonth" aria-label="Month">${MN.map((x, k) => { const v = 'M' + String(k + 1).padStart(2, '0'); return `<option value="${v}" ${v === m ? 'selected' : ''}>${x} ${y}</option>`; }).join('')}</select><button class="btn" data-act="bl-request" ${R.n ? '' : 'disabled'}>${I.up}Export</button></div></div>
        ${R.n ? `<div class="tw"><table class="brq"><thead><tr><th>Product</th><th>Category</th><th class="num">BLs</th><th class="num">Volume</th><th class="num">Amount (AED)</th></tr></thead><tbody>
        ${R.prods.map((g) => `<tr><td><b>${esc(g.product)}</b></td><td class="small muted">${esc(g.cat || '–')}</td><td class="num">${g.n}${g.real ? ` <span class="small muted">(${g.real} in)</span>` : ''}</td><td class="num">${g.qty ? fmt(r2(g.qty), g.qty % 1 ? 2 : 0) + ' <span class="muted small">' + esc(g.unit || '') + '</span>' : ''}${g.noQty ? `<span class="small muted">${g.qty ? ` + ${g.noQty} BL${g.noQty > 1 ? 's' : ''}` : ''} no rate</span>` : ''}</td><td class="num"><b>${fmt(g.amount)}</b></td></tr>`).join('')}
        <tr class="tot"><td><b>Total</b></td><td></td><td class="num"><b>${R.n}</b></td><td></td><td class="num"><b>${fmt(R.amount)}</b></td></tr></tbody></table></div>` : '<div class="empty-in">No BL is needed this month in the plan.</div>'}</div>`; }
    // the planned BLs still waiting for a real one
    const range = periodRange(ui.period), ids = new Set(scopeCos().map((c) => c.id));
    const wait = blPools(range).filter((b) => !b.bill && b.trades.some((t) => ids.has(t.co)));
    h += `<div class="card"><div class="card-head"><div><h2>Planned BLs with no real BL yet, ${periodLabel(ui.period)}</h2><p class="sub">${wait.length} BL${wait.length === 1 ? '' : 's'} the plan needs. Each is needed by the first company's purchase date; its invoices are made against it.</p></div></div>
      ${wait.length ? `<div class="tw"><table><thead><tr><th>Planned BL</th><th>Needed by</th><th>Flow</th><th>Goods</th><th class="num">Quantity</th><th class="num">Trades</th><th>Status</th></tr></thead><tbody>
      ${wait.map((b) => { const f = b.trades[0], dd = daysBetween(TODAY, b.date); return `<tr><td><b>${esc(b.no)}</b></td><td>${dLabel(b.date)}</td><td class="wrap small">${blFlow(b.trades)}</td><td class="small">${esc(f.product || '–')}</td><td class="num">${+f.qty ? fmt(f.qty) + ' <span class="muted small">' + esc(f.unit || '') + '</span>' : '–'}</td><td class="num">${b.trades.length}</td>
        <td>${dd < 0 ? '<span class="badge b-bad">Overdue</span>' : dd <= 7 ? `<span class="badge b-warn">Due ${dd ? 'in ' + dd + ' day' + (dd > 1 ? 's' : '') : 'today'}</span>` : `<span class="muted small">in ${dd} days</span>`}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty-in">Every planned BL in this period has a real one, or there are no export (BL) trades planned.</div>'}</div>`;
    return h;
  }
  // ---- one item name per product on every invoice: products of the same name (Copper Cathodes = COPPER CATHODE) share
  // it, whichever company lists them; it can be set in Products & rates (also to put two names under one item)
  let itemMemo = null;
  function itemName(name) {
    const k = pk(name); if (!k) return name || '';
    const set = (state.prodBook.item || {})[k]; if (set) return set;
    if (!itemMemo) {
      itemMemo = new Map(); const n = new Map();
      state.productList.forEach((p) => { const q = pk(p.name); if (!q) return; const m = n.get(q) || n.set(q, new Map()).get(q); m.set(p.name.trim(), (m.get(p.name.trim()) || 0) + 1); });
      n.forEach((m, q) => itemMemo.set(q, [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]));
    }
    return itemMemo.get(k) || String(name).trim();
  }
  // ---- party details for e-invoicing (buyers mostly; group companies are sellers and, on group trades, buyers)
  const PF = [['address', 'Address', 150], ['city', 'City', 80], ['country', 'Country', 80], ['trn', 'TRN', 140], ['tin', 'TIN', 108], ['peppol', 'Peppol ID', 150]];
  function partyOf(name) {
    const r = (state.partyInfo || {})[ekey(name)] || {}, g = state.groupCos.find((c) => ekey(c.name) === ekey(name)), m = state.partyMap.find((x) => ekey(x.party) === ekey(name));
    const region = g ? 'UAE' : m ? m.region : '';
    return { name, region, group: !!g, address: r.address || '', city: r.city || '', country: r.country || (g ? 'UAE' : (m && m.country) || (region === 'HK' ? 'Hong Kong' : '')), trn: r.trn || '', tin: r.tin || (g && g.tin) || '', peppol: r.peppol || '' };
  }
  // what an e-invoice to this party still needs (TRN, TIN and Peppol ID only for UAE parties), and numbers that look wrong
  function partyGaps(d) {
    const need = ['address', 'city', 'country'].concat(d.region === 'UAE' ? ['trn', 'tin', 'peppol'] : []), miss = need.filter((k) => !d[k]).map((k) => PF.find((f) => f[0] === k)[1]);
    const bad = [];
    if (d.region === 'UAE' && d.trn && !/^\d{15}$/.test(d.trn.replace(/\s/g, ''))) bad.push('TRN should be 15 digits');
    if (d.region === 'UAE' && d.tin && !/^\d{10}$/.test(d.tin.replace(/\s/g, ''))) bad.push('TIN should be 10 digits');
    return { miss, bad };
  }
  function partyRows() {
    const names = new Map(), inv = new Map();
    state.invPlan.forEach((i) => { if (i.buyer) inv.set(ekey(i.buyer), (inv.get(ekey(i.buyer)) || 0) + 1); });
    state.groupCos.forEach((c) => names.set(ekey(c.name), c.name));
    state.partyMap.forEach((m) => { if (m.party && m.role === 'B' && !names.has(ekey(m.party))) names.set(ekey(m.party), m.party); });
    Object.values(state.partyInfo || {}).forEach((r) => { if (r.name && !names.has(ekey(r.name))) names.set(ekey(r.name), r.name); });
    return [...names.values()].map((n) => { const d = partyOf(n); return Object.assign(d, partyGaps(d), { invoices: inv.get(ekey(n)) || 0 }); })
      .sort((a, b) => (b.group ? 1 : 0) - (a.group ? 1 : 0) || b.invoices - a.invoices || a.name.localeCompare(b.name));
  }
  function viewParties() {
    const rows = partyRows(), f = ui.partyFilter || 'missing', inUse = rows.filter((r) => r.invoices || r.group);
    const nMiss = inUse.filter((r) => r.miss.length || r.bad.length).length;
    const list = rows.filter((r) => (f === 'missing' ? (r.invoices || r.group) && (r.miss.length || r.bad.length) : f === 'group' ? r.group : f === 'used' ? r.invoices || r.group : true));
    let h = `<div class="card"><div class="card-head"><div><h2>Party details for e-invoicing</h2><p class="sub">What each e-invoice needs about its buyer: address, city and country; for a UAE party also its TRN (15 digits), TIN (10 digits) and Peppol ID. They go into the E-invoicing sheet of the invoice workbook and the weekly register, one row per invoice. Group companies are listed too: they are the sellers, and the buyers on group trades.</p></div>
      <div class="actions"><button class="btn pri" data-act="import-parties">${I.down}Load from Excel</button><button class="btn" data-act="export-parties">${I.up}Export</button></div></div>
      <div class="figs"><div class="fig ${nMiss ? 'bad' : 'good'}"><div class="l">Parties invoiced, details missing</div><div class="v">${nMiss}</div><div class="n">of ${inUse.length} in the plan</div></div><div class="fig"><div class="l">Complete</div><div class="v">${inUse.length - nMiss}</div><div class="n">ready for e-invoicing</div></div></div></div>`;
    h += `<div class="toolbar"><div class="seg">${[['missing', 'Missing details', nMiss], ['used', 'In the plan', inUse.length], ['group', 'Group companies', state.groupCos.length], ['all', 'All buyers', rows.length]].map(([k, l, n]) => `<button data-ui-set="partyFilter=${k}" class="${f === k ? 'on' : ''}">${l}<span class="cnt">${n}</span></button>`).join('')}</div></div>`;
    h += `<div class="card"><div class="tw"><table class="parties"><thead><tr><th>Party</th><th>Region</th><th class="num">Invoices</th>${PF.map(([, l]) => `<th>${l}</th>`).join('')}<th>For e-invoicing</th></tr></thead><tbody>
      ${list.map((r) => `<tr data-pk="${esc(r.name)}"><td><b>${esc(r.name)}</b>${r.group ? ' <span class="badge b-acc">Group</span>' : ''}</td><td class="small">${esc(r.region || '–')}</td><td class="num">${r.invoices || ''}</td>
        ${PF.map(([k, l, w]) => `<td style="min-width:${w}px"><input data-pd="${k}" value="${esc(r[k])}" aria-label="${l}: ${esc(r.name)}" style="min-width:0" ${k === 'peppol' ? 'placeholder="scheme:identifier"' : ''}></td>`).join('')}
        <td class="small">${r.miss.length || r.bad.length ? `${r.miss.length ? `<span class="flag warn">needs ${esc(r.miss.join(', '))}</span>` : ''}${r.bad.map((b) => `<span class="flag warn">${esc(b)}</span>`).join('')}` : `<span class="badge b-good">${I.check}Complete</span>`}</td></tr>`).join('') || `<tr><td colspan="${PF.length + 4}" class="muted">${f === 'missing' ? 'Every party in the plan has its details.' : 'Nothing to show.'}</td></tr>`}
      </tbody></table></div></div>`;
    return h;
  }
  // a party details sheet (also an e-invoicing onboarding sheet: Name of Company, TIN, Peppol ID; any login columns in it
  // are never read). A row is matched to a group company by its TIN, else by name (names cut short or misspelt
  // still match by TIN); a Peppol ID must look like scheme:identifier (0235:1234567890), a TIN be digits
  async function importParties() {
    const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return;
    const sh = await readSheets(file); let n = 0, grp = 0; const skipped = [];
    const digits = (v) => String(v == null ? '' : v).replace(/\s/g, '');
    const groupOf = (name, tin) => state.groupCos.find((c) => tin && digits(c.tin) === tin) || state.groupCos.find((c) => ekey(c.name) === ekey(name))
      || state.groupCos.find((c) => { const a = nkey(c.name), b = nkey(name); return Math.min(a.length, b.length) >= 12 && (a.startsWith(b) || b.startsWith(a)); }) || null;
    Object.values(sh).forEach((rows) => {
      // the header row is the first with a name column and at least one detail column (a title above it is skipped)
      const want = { name: ['party', 'name of company', 'buyer', 'customer', 'company name', 'company', 'counterparty', 'name'], address: opt(['address']), city: opt(['city']), country: opt(['country']), trn: opt(['trn', 'vat number', 'vat no', 'tax registration']), tin: opt(['tin']), peppol: opt(['peppol']) };
      let R = rows, t = null;
      for (let k = 0; k < 30 && R.length; k++) { t = findTable(R, want); if (!t || PF.some(([f]) => t.idx[f] >= 0)) break; R = t.body; t = null; }
      if (!t) return;
      t.body.forEach((r) => {
        const raw = String(r[t.idx.name] || '').replace(/\s+/g, ' ').trim(); if (!raw) return;
        const v = {}; PF.forEach(([f]) => { if (t.idx[f] >= 0) { const x = String(r[t.idx[f]] == null ? '' : r[t.idx[f]]).replace(/\s+/g, ' ').trim(); if (x) v[f] = x; } });
        if (v.peppol && !/^\d{4}:[A-Za-z0-9.\-]+$/.test(v.peppol.replace(/\s/g, ''))) { skipped.push(`${raw} (Peppol ID "${v.peppol}" is not scheme:identifier)`); delete v.peppol; }
        if (v.peppol) v.peppol = v.peppol.replace(/\s/g, '');
        if (v.tin && !/^\d{8,15}$/.test(digits(v.tin))) delete v.tin; else if (v.tin) v.tin = digits(v.tin);
        if (v.trn) v.trn = digits(v.trn);
        if (!Object.keys(v).length) { if (!skipped.some((x) => x.startsWith(raw))) skipped.push(`${raw} (nothing usable)`); return; }
        const g = groupOf(raw, v.tin), name = g ? g.name : raw, k = ekey(name), rec = state.partyInfo[k] || (state.partyInfo[k] = { name });
        Object.assign(rec, v); n++; if (g) grp++;
      });
    });
    save(); render();
    toast(n ? `Details loaded for ${n} parties${grp ? ` (${grp} group companies)` : ''}.${skipped.length ? ' Skipped: ' + skipped.slice(0, 3).join('; ') + (skipped.length > 3 ? ` and ${skipped.length - 3} more` : '') + '.' : ''}` : 'No sheet with a party name column and Address, City, Country, TRN, TIN or Peppol ID columns found.');
  }
  function viewVat() {
    const rows = vatRows(), nY = rows.filter((r) => r.vat === 'YES').length, nN = rows.filter((r) => r.vat === 'NO').length, nU = rows.length - nY - nN;
    const head = `<div class="card"><div class="card-head"><div><h2>Only VAT-registered UAE companies are allocated invoices</h2><p class="sub">A group company that is not VAT registered gets no suggested invoices, and a UAE buyer or supplier that is not VAT registered is never picked for one. HK and overseas parties are not affected. The status comes from the UAE master data; you can change it here.</p></div>
      <div class="actions"><button class="btn pri" data-act="import-vat-reg">${I.down}Load UAE master data</button><button class="btn" data-act="export-vat-reg" ${rows.length ? '' : 'disabled'}>${I.up}Export</button></div></div>`;
    if (!state.vatReg.length) return head + `<div class="empty-in">No VAT registration list yet. Load the UAE master data workbook (columns Company name, VAT, CT). Until then no invoices can be suggested.</div></div>`;
    let h = head + `<div class="figs"><div class="fig good"><div class="l">VAT registered</div><div class="v">${nY}</div><div class="n">allocated</div></div><div class="fig ${nN ? 'bad' : ''}"><div class="l">Not registered</div><div class="v">${nN}</div><div class="n">not allocated</div></div><div class="fig ${nU ? 'bad' : ''}"><div class="l">Status not given</div><div class="v">${nU}</div><div class="n">not allocated</div></div><div class="fig"><div class="l">Group companies not allocated</div><div class="v">${rows.filter((r) => r.group && r.vat !== 'YES').length}</div><div class="n">of ${state.groupCos.length}</div></div></div></div>`;
    h += `<div class="toolbar"><div class="seg">${[['all', 'All'], ['no', 'Not allocated'], ['group', 'Group companies'], ['used', 'Used in the mapping']].map(([k, l]) => `<button data-ui-set="vatFilter=${k}" class="${ui.vatFilter === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>`;
    const list = rows.filter((r) => ui.vatFilter === 'no' ? r.vat !== 'YES' : ui.vatFilter === 'group' ? r.group : ui.vatFilter === 'used' ? r.uses > 0 : true);
    h += `<div class="card"><div class="tw"><table><thead><tr><th>UAE company</th><th>VAT registered</th><th>CT registered</th><th>Group company</th><th class="num">Used by</th><th>Invoice allocation</th><th>Remarks (master data)</th></tr></thead><tbody>
      ${list.map((r) => `<tr data-vk="${esc(r.name)}"><td>${esc(r.name)}</td><td><select data-vat="vat">${['YES', 'NO', ''].map((x) => `<option value="${x}" ${r.vat === x ? 'selected' : ''}>${YN(x)}</option>`).join('')}</select></td><td><select data-vat="ct" aria-label="CT registered">${['YES', 'NO', ''].map((x) => `<option value="${x}" ${r.ct === x ? 'selected' : ''}>${YN(x)}</option>`).join('')}</select></td><td><select data-grp="1" aria-label="Group company: ${esc(r.name)}"><option value="1" ${r.group ? 'selected' : ''}>Yes</option><option value="" ${r.group ? '' : 'selected'}>No</option></select></td><td class="num">${r.uses || ''}</td>
        <td>${r.vat === 'YES' ? `<span class="badge b-good">${I.check}Allocated</span>` : `<span class="badge b-bad">Not allocated</span>`}</td><td class="wrap small muted">${esc(r.listed ? r.remarks : 'Not in the UAE master data')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Nothing to show.</td></tr>'}
      </tbody></table></div></div>`;
    return h;
  }
  async function importVatReg() {
    const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return;
    const n = readVatReg(await readSheets(file));
    save(); render(); toast(n ? `VAT status loaded for ${n} UAE companies.` : 'No sheet with Company name and VAT columns found.');
  }
  function readVatReg(sh) {
    const yn = (v) => { const x = String(v == null ? '' : v).trim().toUpperCase(); return /^(Y|YES)$/.test(x) ? 'YES' : /^(N|NO)$/.test(x) ? 'NO' : ''; };
    let n = 0;
    Object.entries(sh).forEach(([nm, rows]) => {
      if (/bank/i.test(nm)) return;
      const t = findTable(rows, { name: ['company name', 'uae company'], vat: ['vat registered', 'vat'], ct: opt(['ct registered', 'ct']), rem: opt(['remarks', 'master data remarks']) }); if (!t) return;
      t.body.forEach((r) => {
        const name = String(r[t.idx.name] || '').replace(/\s+/g, ' ').trim(); if (!name || /^company/i.test(name)) return;
        const ex = state.vatReg.find((v) => nkey(v.name) === nkey(name));
        const v = ex || { id: uid(), name }; v.vat = yn(r[t.idx.vat]); v.ct = t.idx.ct >= 0 ? yn(r[t.idx.ct]) : v.ct || ''; v.remarks = t.idx.rem >= 0 ? String(r[t.idx.rem] || '').trim() : v.remarks || '';
        if (/^not in the uae master/i.test(v.remarks)) return;
        if (!ex) state.vatReg.push(v); n++;
      });
    });
    return n;
  }

  // ---------------------------------------------------------------- view: bank accounts
  const BF = [['bank', 'Bank name', 150], ['acctName', 'Account name', 190], ['acctNo', 'Account number', 150], ['iban', 'IBAN', 220], ['swift', 'SWIFT / BIC', 110], ['currency', 'Currency', 70], ['branch', 'Branch', 120]];
  function bankRec(name) { const k = nkey(name); return state.bankAccts.find((b) => nkey(b.name) === k); }
  function bankRows() {
    const names = new Map();
    state.groupCos.forEach((c) => names.set(nkey(c.name), { name: c.name, group: true }));
    state.vatReg.forEach((v) => { const k = nkey(v.name); if (![...names.values()].some((x) => x.group && vatRec(x.name) === v) && !names.has(k)) names.set(k, { name: v.name, group: false }); });
    state.bankAccts.forEach((b) => { if (!names.has(nkey(b.name))) names.set(nkey(b.name), { name: b.name, group: false }); });
    return [...names.values()].map((r) => {
      const b = bankRec(r.name) || {}; r.b = b;
      const ib = String(b.iban || '').replace(/\s+/g, '').toUpperCase();
      r.ibanBad = !!ib && !/^AE\d{21}$/.test(ib);
      r.st = b.active === 'No' ? 'none' : b.active === 'Yes' ? (b.bank && (b.acctNo || b.iban) && !r.ibanBad ? 'ok' : 'need') : 'ask';
      return r;
    });
  }
  function viewBanks() {
    const all = bankRows(), list = all.filter((r) => ui.bankFilter === 'all' || (ui.bankFilter === 'group' ? r.group : r.st === 'need' || r.st === 'ask'));
    const c = (st) => all.filter((r) => r.group && r.st === st).length;
    let h = `<div class="card"><div class="card-head"><div><h2>Does each company have an active bank account?</h2><p class="sub">Set Active to Yes or No for every company. Where it is Yes, the bank details are needed: bank name and the account number or IBAN (a UAE IBAN is AE followed by 21 digits). The UAE master data has no bank details, so they are entered here or loaded from the Bank Accounts tab of the mapping workbook.</p></div>
      <div class="actions"><button class="btn" data-act="import-banks">${I.down}Load bank details</button><button class="btn" data-act="export-banks">${I.up}Export</button></div></div>
      <div class="figs"><div class="fig good"><div class="l">Active, details complete</div><div class="v">${c('ok')}</div><div class="n">group companies</div></div><div class="fig ${c('need') ? 'bad' : ''}"><div class="l">Active, details needed</div><div class="v">${c('need')}</div><div class="n">group companies</div></div><div class="fig"><div class="l">No active account</div><div class="v">${c('none')}</div><div class="n">group companies</div></div><div class="fig ${c('ask') ? 'bad' : ''}"><div class="l">Not confirmed yet</div><div class="v">${c('ask')}</div><div class="n">of ${all.filter((r) => r.group).length} group companies</div></div></div></div>`;
    h += `<div class="toolbar"><div class="seg">${[['group', 'Group companies'], ['open', 'Needs attention'], ['all', 'All UAE companies']].map(([k, l]) => `<button data-ui-set="bankFilter=${k}" class="${ui.bankFilter === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>`;
    const ST = { ok: `<span class="badge b-good">${I.check}Complete</span>`, need: '<span class="badge b-bad">Details needed</span>', none: '<span class="badge b-n">No active account</span>', ask: '<span class="badge b-warn">To confirm</span>' };
    h += `<div class="card"><div class="tw"><table class="banks"><thead><tr><th>Company</th><th>Active account</th>${BF.map(([, l]) => `<th>${l}</th>`).join('')}<th>Status</th></tr></thead><tbody>
      ${list.map((r) => { const off = r.b.active === 'No' ? 'disabled' : ''; return `<tr data-bk="${esc(r.name)}"><td>${esc(r.name)}${r.group ? ' <span class="badge b-acc">Group</span>' : ''}</td>
        <td><select data-b="active"><option value="" ${!r.b.active ? 'selected' : ''}>–</option><option ${r.b.active === 'Yes' ? 'selected' : ''}>Yes</option><option ${r.b.active === 'No' ? 'selected' : ''}>No</option></select></td>
        ${BF.map(([f, , w]) => `<td><input data-b="${f}" value="${esc(r.b[f] == null ? (f === 'currency' ? 'AED' : '') : r.b[f])}" ${off} style="width:${w}px;min-width:${Math.min(w, 90)}px">${f === 'iban' && r.ibanBad ? '<span class="flag err">Check the IBAN: AE + 21 digits</span>' : ''}</td>`).join('')}
        <td>${ST[r.st]}</td></tr>`; }).join('') || '<tr><td colspan="10" class="muted">Nothing needs attention.</td></tr>'}
      </tbody></table></div></div>`;
    return h;
  }
  function readBanks(sh) {
    let n = 0;
    Object.values(sh).forEach((rows) => {
      const t = findTable(rows, { name: ['company', 'company name'], active: ['active bank account', 'active'], bank: opt(['bank name', 'bank']), acctName: opt(['account name']), acctNo: opt(['account number', 'account no', 'a/c']), iban: opt(['iban']), swift: opt(['swift']), currency: opt(['currency']), branch: opt(['branch']) }); if (!t) return;
      t.body.forEach((r) => {
        const name = String(r[t.idx.name] || '').replace(/\s+/g, ' ').trim(); if (!name) return;
        const a = String(r[t.idx.active] || '').trim().toUpperCase(), vals = {};
        BF.forEach(([f]) => { if (t.idx[f] >= 0 && r[t.idx[f]] != null && String(r[t.idx[f]]).trim() !== '') vals[f] = String(r[t.idx[f]]).trim(); });
        if (!a && !BF.some(([f]) => f !== 'currency' && vals[f])) return;   // nothing filled in yet
        let b = bankRec(name); if (!b) { b = { id: uid(), name }; state.bankAccts.push(b); }
        if (a) b.active = /^Y/.test(a) ? 'Yes' : /^N/.test(a) ? 'No' : b.active;
        Object.assign(b, vals); n++;
      });
    });
    return n;
  }
  function settlementsList(invId, side) {
    return state.bankSettled.filter((s) => s.invId === invId && s.side === side).map((s) => `<span class="small">${dLabel(s.date)} · ${fmt(s.amount, 2)} ${esc(s.ref || '')} <a href="#" data-act="del-settle" data-sid="${s.id}">remove</a></span>`).join('<br>');
  }

  // ================================================================ imports
  async function importMapping() {
    const file = await pickFile('.xlsx,.xls'); if (!file) return;
    const sh = await readSheets(file);
    const name = Object.keys(sh).find((n) => /final mapping list/i.test(n)) || Object.keys(sh).find((n) => findTable(sh[n], { co: ['group company'], party: ['counterparty', 'party'], role: ['role'] }));
    const t = name && findTable(sh[name], { co: ['group company'], role: ['role'], region: opt(['region']), country: opt(['country']), party: ['counterparty', 'party'], contact: opt(['contact']), product: opt(['product']), status: opt(['status']), basis: opt(['basis']), credit: opt(['credit days', 'credit']) });
    if (!t) { toast('No tab with Group Company, Role and Counterparty columns found.'); return; }
    const g = (r, k) => (t.idx[k] >= 0 ? r[t.idx[k]] : null);
    const cos = new Map(state.groupCos.map((c) => [ekey(c.name), c])), rows = [], seenCo = new Set();
    t.body.forEach((r) => {
      const cn = String(g(r, 'co') || '').trim(), party = String(g(r, 'party') || '').trim(); if (!cn || !party) return;
      let c = cos.get(ekey(cn)); if (!c) { c = { id: uid(), name: cn, tin: '', frozen: false }; cos.set(ekey(cn), c); }
      const st = String(g(r, 'status') || '').toLowerCase();
      if (!seenCo.has(c.id)) { seenCo.add(c.id); c.frozen = st.startsWith('frozen') || st.startsWith('final'); c.isNew = st === 'new'; }
      const role = /^s/i.test(String(g(r, 'role') || '')) ? 'S' : 'B';
      let region = String(g(r, 'region') || '').trim(); region = /^uae/i.test(region) ? 'UAE' : /^hk|hong/i.test(region) ? 'HK' : /^other/i.test(region) ? 'Other' : region ? (REG.includes(region) ? region : 'Other') : 'Unknown';
      rows.push({ id: uid(), co: c.id, role, region, country: String(g(r, 'country') || ''), party, contact: String(g(r, 'contact') || ''), product: String(g(r, 'product') || ''), basis: String(g(r, 'basis') || ''), creditDays: num(g(r, 'credit')) });
    });
    const gc = Object.keys(sh).find((n) => /group companies/i.test(n));
    let tins = 0, revs = 0;
    if (gc) {
      const tt = findTable(sh[gc], { co: ['group company'], tin: opt(['tin', 'trn']) });
      if (tt) tt.body.forEach((r) => { const c = cos.get(ekey(r[tt.idx.co])); if (c && tt.idx.tin >= 0 && r[tt.idx.tin]) { c.tin = String(r[tt.idx.tin]); tins++; } });
    }
    const touched = new Set(rows.map((r) => r.co));
    state.groupCos = [...cos.values()].sort((a, b) => a.name.localeCompare(b.name));
    revs = readProjection(sh).n;
    const nv = readVatReg(Object.fromEntries(Object.entries(sh).filter(([n]) => /vat registration/i.test(n)))), nb = readBanks(Object.fromEntries(Object.entries(sh).filter(([n]) => /bank accounts/i.test(n))));
    if (nv) revs = `${revs}, VAT status for ${nv}`;
    if (nb) revs = `${revs}, bank details for ${nb}`;
    state.partyMap = state.partyMap.filter((m) => !touched.has(m.co)).concat(rows);
    ui.co = null; save(); render();
    toast(`Loaded ${rows.length} mapping rows for ${touched.size} companies${tins ? `, ${tins} TINs` : ''}${revs ? `, projection figures for ${revs} (Projection tab)` : ''}.`);
  }
  // Projection figures: a table with Company / Revenue 2025 / Revenue 2026 / Projected 2027 columns,
  // or the company blocks of the buyer-seller mapping (company name, then Revenue 2025, Growth 2026, Revenue 2026, Growth 2027, Revenue 2027).
  function readProjection(sh) {
    const y = state.plannerSettings.year, got = new Map(), miss = new Set();
    const put = (name, a, b, t) => { const c = findCompany(name); if (!c) { if (name) miss.add(String(name)); return; } got.set(c.id, { a, b, t }); };
    Object.values(sh).forEach((rows) => {
      const t = findTable(rows, { co: ['group company', 'company'], a: opt([`revenue ${y - 2}`, `audit ${y - 2}`]), b: opt([`revenue ${y - 1}`, `audit ${y - 1}`]), t: opt([`projected ${y}`, `revenue ${y}`, `target ${y}`]) });
      if (t && (t.idx.t >= 0 || t.idx.b >= 0)) { t.body.forEach((r) => { if (r[t.idx.co]) put(r[t.idx.co], num(r[t.idx.a]), num(r[t.idx.b]), num(r[t.idx.t])); }); return; }
      const lc = (v) => String(v == null ? '' : v).toLowerCase();
      const hi = rows.findIndex((r) => r.some((v) => lc(v).startsWith(`revenue ${y - 2}`)) && r.some((v) => lc(v).startsWith(`revenue ${y}`))); if (hi < 0) return;
      const H = rows[hi].map(lc), ia = H.findIndex((v) => v.startsWith(`revenue ${y - 2}`)), ib = H.findIndex((v) => v.startsWith(`revenue ${y - 1}`)), it = H.findIndex((v) => v.startsWith(`revenue ${y}`));
      rows.forEach((r, k) => { if (k !== hi && typeof r[0] === 'string' && num(r[it]) != null && findCompany(r[0])) put(r[0], num(r[ia]), num(r[ib]), num(r[it])); });
    });
    let n = 0;
    got.forEach((v, id) => { if (v.a == null && v.b == null && v.t == null) return; n++; const P = pc(id); if (v.a != null) P.a2025 = Math.round(v.a); if (v.b != null) P.a2026 = Math.round(v.b); if (v.t != null && v.b) { P.g27 = Math.round((v.t / v.b - 1) * 10000) / 10000; P.gSrc = 'decided'; } });
    return { n, miss };
  }
  async function importProjection() {
    const file = await pickFile('.xlsx,.xls'); if (!file) return;
    const r = readProjection(await readSheets(file));
    save(); render(); toast(r.n ? `Projection figures loaded for ${r.n} companies.` : 'No projection figures found (looked for Revenue / Projected columns by company).');
  }
  const PS_TAB = /^\s*p\s*&\s*s\s+register\s*$/i;
  const normUnit = (u) => { const x = String(u || '').trim().toUpperCase(); return ({ MTS: 'MT', MT: 'MT', KGS: 'KG', KG: 'KG', NOS: 'PCS', PCS: 'PCS' })[x] || x; };
  const normProd = (n) => String(n || '').replace(/\s+/g, ' ').trim().toUpperCase();
  // Invoice master, tab "P&S register" only: each row is a purchase (supplier → company) and a sale (company → buyer)
  // with product, qty, unit, rate. Products, quantities and AED rates are taken for the company and for every group
  // company that appears as its supplier (it sold that product) or buyer (it bought it).
  function readPSRegister(rows) {
    const lc = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();
    const hi = rows.findIndex((r) => r.some((v) => lc(v) === 'supplier') && r.some((v) => lc(v) === 'buyer') && r.some((v) => lc(v) === 'company'));
    if (hi < 0) return null;
    const H = rows[hi].map(lc), iS = H.indexOf('supplier'), iB = H.indexOf('buyer');
    const col = (name, from, to) => { for (let k = from; k < to; k++) if (H[k] === name || H[k].startsWith(name)) return k; return -1; };
    const P = { prod: col('product', iS, iB), qty: col('qty', iS, iB), unit: col('unit', iS, iB), usd: col('rate', iS, iB), aed: col('before vat', iS, iB) };
    const S = { prod: col('product', iB, H.length), qty: col('qty', iB, H.length), unit: col('unit', iB, H.length), usd: col('rate', iB, H.length), aed: col('before vat', iB, H.length) };
    const iCo = H.indexOf('company'), iKind = H.indexOf('kind');
    const agg = new Map(), miss = new Set();   // key co|product → { co, name, unit, sellQ, sellV, buyQ, buyV, qtys, ch }
    const add = (coId, side, name, unit, qty, aed, ch) => {
      const k = coId + '|' + name; if (!agg.has(k)) agg.set(k, { co: coId, name, unit, sellQ: 0, sellV: 0, buyQ: 0, buyV: 0, qtys: [], ch: new Set() });
      const a = agg.get(k); a[side + 'Q'] += qty; a[side + 'V'] += aed; a.qtys.push(qty); if (ch) a.ch.add(ch); if (!a.unit && unit) a.unit = unit;
    };
    let nRows = 0;
    rows.slice(hi + 1).forEach((r) => {
      const co = findCompany(r[iCo]); if (!co) { if (r[iCo]) miss.add(String(r[iCo])); return; }
      const ch = String(r[iKind] || '').trim().toUpperCase(), kind = CHS.includes(ch) ? ch : '';
      const leg = (L) => { const name = normProd(r[L.prod]), qty = num(r[L.qty]); if (!name || !qty || qty <= 0) return null; let aed = num(r[L.aed]); if (aed == null && num(r[L.usd]) != null) aed = num(r[L.usd]) * qty * 3.6725; if (aed == null || aed <= 0) return null; return { name, qty, aed, unit: normUnit(r[L.unit]) }; };
      const buy = leg(P), sell = leg(S); if (!buy && !sell) return; nRows++;
      if (sell) { add(co.id, 'sell', sell.name, sell.unit, sell.qty, sell.aed, kind); const b = findCompany(r[iB]); if (b && b.id !== co.id) add(b.id, 'buy', sell.name, sell.unit, sell.qty, sell.aed, ''); }
      if (buy) { add(co.id, 'buy', buy.name, buy.unit, buy.qty, buy.aed, kind); const sp = findCompany(r[iS]); if (sp && sp.id !== co.id) add(sp.id, 'sell', buy.name, buy.unit, buy.qty, buy.aed, ''); }
    });
    // replace earlier register products of those companies; keep products typed in by hand
    const cos = new Set([...agg.values()].map((a) => a.co));
    state.productList = state.productList.filter((p) => !(p.src === 'P&S register' && cos.has(p.co)));
    agg.forEach((a) => {
      const q = a.qtys.slice().sort((x, y) => x - y), med = q[Math.floor(q.length / 2)];
      const sellRate = a.sellQ ? a.sellV / a.sellQ : null, buyRate = a.buyQ ? a.buyV / a.buyQ : null;
      const ex = state.productList.find((p) => p.co === a.co && normProd(p.name) === a.name); if (ex) return;   // a hand-made entry wins
      state.productList.push({ id: uid(), co: a.co, name: a.name, unit: a.unit, rate: r2(sellRate != null ? sellRate : buyRate / (1 - marginOf(a.co))), buyRate: buyRate != null ? r2(buyRate) : null,
        qty: med, channels: [...a.ch], category: '', src: 'P&S register', rateFrom: sellRate != null ? 'sold' : 'bought + margin', lines: a.qtys.length });
    });
    return { rows: nRows, products: agg.size, cos: cos.size, miss };
  }
  // "Product details of all companies": one row per invoice line, SELLER → BUYER with description of goods, qty, unit,
  // currency and total. A group company as seller sold the product; as buyer it bought it. The "Name Map" tab fixes
  // misspelt names. Rows without seller or buyer are extra description lines and are skipped.
  function readEntries(rows, aliases) {
    const lc = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();
    const hi = rows.findIndex((r) => r.some((v) => lc(v) === 'seller') && r.some((v) => lc(v) === 'buyer') && r.some((v) => lc(v).startsWith('description of goods')));
    if (hi < 0) return null;
    const H = rows[hi].map(lc), at = (f) => H.findIndex(f);
    const iS = at((h) => h === 'seller'), iB = at((h) => h === 'buyer'), iD = at((h) => h.startsWith('description of goods')), iQ = at((h) => h.startsWith('qty')),
      iU = at((h) => h === 'unit'), iC = at((h) => h === 'currency'), iT = at((h) => h === 'total'), iP = at((h) => h === 'unit price'), iV = at((h) => h.startsWith('vat amt'));
    const fx = { AED: 1, USD: 3.6725 }, alias = (v) => { const k = String(v || '').trim().toUpperCase(); return aliases.get(k) || v; };
    const agg = new Map(), skipCur = new Set();
    const add = (coId, side, name, unit, qty, aed, ch) => {
      const k = coId + '|' + name; if (!agg.has(k)) agg.set(k, { co: coId, name, unit, sellQ: 0, sellV: 0, buyQ: 0, buyV: 0, qtys: [], ch: new Set() });
      const a = agg.get(k); a[side + 'Q'] += qty; a[side + 'V'] += aed; a.qtys.push(qty); a.ch.add(ch); if (!a.unit && unit) a.unit = unit;
    };
    let nRows = 0;
    rows.slice(hi + 1).forEach((r) => {
      if (!r[iS] || !r[iB]) return;
      const name = normProd(r[iD]), qty = num(r[iQ]); if (!name || !qty || qty <= 0) return;
      const cur = String(r[iC] || 'AED').trim().toUpperCase(); if (!fx[cur]) { skipCur.add(cur); return; }
      let tot = num(r[iT]); if (!(tot > 0) && num(r[iP]) > 0) tot = num(r[iP]) * qty; if (!(tot > 0)) return;
      const aed = tot * fx[cur], unit = normUnit(r[iU]), ch = num(r[iV]) > 0 ? 'VAT' : 'BL';
      const sc = findCompany(alias(r[iS])), bc = findCompany(alias(r[iB])); if (!sc && !bc) return; nRows++;
      if (sc) add(sc.id, 'sell', name, unit, qty, aed, ch);
      if (bc && (!sc || bc.id !== sc.id)) add(bc.id, 'buy', name, unit, qty, aed, ch);
    });
    const cos = new Set([...agg.values()].map((a) => a.co));
    // this file replaces products loaded earlier from a file for the same companies; products typed in by hand stay
    state.productList = state.productList.filter((p) => !((p.src === 'P&S register' || p.src === 'Product details') && cos.has(p.co)));
    agg.forEach((a) => {
      const q = a.qtys.slice().sort((x, y) => x - y), med = q[Math.floor(q.length / 2)];
      const sellRate = a.sellQ ? a.sellV / a.sellQ : null, buyRate = a.buyQ ? a.buyV / a.buyQ : null;
      if (state.productList.some((p) => p.co === a.co && normProd(p.name) === a.name)) return;
      state.productList.push({ id: uid(), co: a.co, name: a.name, unit: a.unit, rate: r2(sellRate != null ? sellRate : buyRate / (1 - marginOf(a.co))), buyRate: buyRate != null ? r2(buyRate) : null,
        qty: med, channels: [...a.ch], category: '', src: 'Product details', rateFrom: sellRate != null ? 'sold' : 'bought + margin', lines: a.qtys.length });
    });
    return { rows: nRows, products: agg.size, cos: cos.size, skipCur };
  }
  // Product list workbook ("product list of all companies"): tables with Category and Product, either per company (a Company
  // column, or "Company: name" above the table) - what that company deals in - or with Zero rating / Reverse charge columns
  // (the UAE VAT rules of each product). A table without a Company column holds the rules and wins over per-company rows.
  function readProductBook(sh) {
    const lc = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();
    const yes = (v) => /^(y|yes|true|1)$/i.test(String(v == null ? '' : v).trim());
    const tax = {}, deals = {}, units = {}, cats = {};
    const addDeal = (co, cat, prod, unit) => {
      const name = String(co || '').trim(), p = String(prod || '').trim(), k = nkey(name); if (!k || !p) return;
      const d = deals[k] || (deals[k] = { name, products: [] });
      if (!d.products.some((x) => pk(x) === pk(p))) d.products.push(p);
      if (cat && !cats[pk(p)]) cats[pk(p)] = String(cat).trim();
      if (unit && !units[pk(p)]) units[pk(p)] = unit;
    };
    const setTax = (cat, prod, zr, rc, basis, rules) => {
      const p = String(prod || '').trim(), k = pk(p); if (!k || (tax[k] && tax[k].rules && !rules)) return;
      tax[k] = { name: p, cat: String(cat || '').trim(), zr: yes(zr), rc: yes(rc), basis: String(basis || '').trim(), rules: !!rules };
    };
    let found = false;
    Object.values(sh).forEach((rows) => {
      const hi = rows.findIndex((r) => r.some((v) => lc(v) === 'product') && r.some((v) => lc(v) === 'category') && !r.some((v) => /^(rate|price|unit price)$/.test(lc(v))));
      if (hi < 0) return;
      const H = rows[hi].map(lc), at = (n) => H.findIndex((h) => h.startsWith(n));
      const iCo = H.indexOf('company'), iCat = H.indexOf('category'), iP = H.indexOf('product'), iZ = at('zero rat'), iR = at('reverse charge'), iB = H.indexOf('basis'), iU = at('unit');
      let own = ''; rows.slice(0, hi).forEach((r) => { const j = r.findIndex((v) => /^company\b/i.test(String(v || '').trim())); if (j >= 0 && r[j + 1]) own = String(r[j + 1]).trim(); });
      if (iCo < 0 && !own && (iZ < 0 || iR < 0)) return;
      found = true;
      let last = '';
      rows.slice(hi + 1).forEach((r) => {
        const prod = r[iP]; if (!prod || !String(prod).trim()) return;
        const co = iCo >= 0 ? String(r[iCo] || '').trim() || last : own; last = co;
        const unit = iU >= 0 ? normUnit(String(r[iU] || '').replace(/\*/g, '')) : '';
        if (co) addDeal(co, r[iCat], prod, unit);
        if (iZ >= 0 && iR >= 0) setTax(r[iCat], prod, r[iZ], r[iR], iB >= 0 ? r[iB] : '', iCo < 0 && !own);
      });
    });
    return found && Object.keys(deals).length + Object.keys(tax).length ? { tax, deals, units, cats } : null;
  }
  // a rate for a product new to a company: the same product elsewhere (this company first), or a product whose name holds
  // all the words of this one or the other way round ("LME Registered Grade A Copper Cathodes" ~ "Copper Cathodes"), same unit
  function rateLike(coId, name, unit) {
    const k = pk(name), W = new Set(pwords(name).filter((t) => t.length >= 3)), has = (p) => +p.rate > 0 && (!unit || !p.unit || normUnit(p.unit) === unit);
    const near = (p) => { const V = new Set(pwords(p.name).filter((t) => t.length >= 3)), [a, b] = W.size <= V.size ? [W, V] : [V, W]; return a.size >= 2 && [...a].every((t) => b.has(t)); };
    const by = (f) => state.productList.find((p) => p.co === coId && has(p) && f(p)) || state.productList.find((p) => has(p) && f(p));
    return by((p) => pk(p.name) === k) || by(near) || null;
  }
  function applyProductBook(b, file) {
    // VAT treatments set by hand in the app stay for products this file does not cover
    Object.entries(state.prodBook.tax || {}).forEach(([k, t]) => { if (t.manual && !b.tax[k]) b.tax[k] = t; });
    state.prodBook = { tax: b.tax, deals: b.deals, file: file.name, at: TODAY };
    dealsMemo.clear(); dealSets.clear();
    let cos = 0, nNew = 0, nRate = 0;
    state.groupCos.forEach((c) => {
      state.productList.forEach((p) => { if (p.co === c.id) p.listed = false; });
      const e = dealsEntry(c.name); if (!e) return; cos++;
      e.products.forEach((name) => {
        const k = pk(name);
        let p = state.productList.find((x) => x.co === c.id && pk(x.name) === k);
        if (!p) {
          const u = b.units[k] || '', r = rateLike(c.id, name, u); nNew++; if (r) nRate++;
          p = { id: uid(), co: c.id, name, unit: u || (r && r.unit) || '', rate: r ? r.rate : null, buyRate: r ? r.buyRate || null : null, qty: r ? r.qty || null : null, channels: [], src: 'Product list',
            rateFrom: r ? `rate of ${r.name}${r.co === c.id ? '' : ', ' + short(coName(r.co))}` : '' };
          state.productList.push(p);
        }
        p.listed = true; p.category = b.cats[k] || p.category || ''; if (!p.unit && b.units[k]) p.unit = b.units[k];
      });
    });
    // products of an earlier product list that this one no longer has
    state.productList = state.productList.filter((p) => !(p.src === 'Product list' && !p.listed));
    const T = Object.values(b.tax), nRc = T.filter((t) => t.rc).length, nZr = T.filter((t) => t.zr).length;
    const noRule = [...new Set(Object.values(b.deals).flatMap((d) => d.products).map((n) => pk(n)))].filter((k) => !b.tax[k]);
    save(); render();
    toast(`Product list: ${Object.keys(b.deals).length} companies and their products; ${T.length} products with VAT rules (${nRc} reverse charge, ${nZr} zero rated)${noRule.length ? `, ${noRule.length} without a rule (5% assumed)` : ''}. ${cos} group companies now plan only their listed products${nNew ? `; ${nNew - nRate} of ${nNew} new products need a rate` : ''}. Make the plan again to use it.`);
  }
  async function importProducts() {
    const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return;
    const ps = await readSheets(file, PS_TAB);
    if (!Object.keys(ps).length) { const b = readProductBook(await readSheets(file)); if (b) { applyProductBook(b, file); return; } }
    if (Object.keys(ps).length) {
      const r = readPSRegister(Object.values(ps)[0]);
      if (!r) { toast('The P&S register tab has no Company / Supplier / Buyer header row.'); return; }
      save(); render();
      toast(`P&S register: ${r.rows} transactions read; ${r.products} products with rates for ${r.cos} group companies.${r.miss.size ? ' Not a group company: ' + [...r.miss].slice(0, 3).join(', ') : ''}`);
      return;
    }
    const sh = await readSheets(file); let n = 0, miss = new Set(); const mkt = { set: 0, kept: 0, added: 0, ids: new Set(), keys: new Set() };
    // product details of all companies (seller / buyer / description of goods)
    const aliases = new Map();
    Object.values(sh).forEach((rows) => { const i = rows.findIndex((r) => /alias/i.test(String(r[0] || '')) && /standard/i.test(String(r[1] || ''))); if (i >= 0) rows.slice(i + 1).forEach((r) => { if (r[0] && r[1]) aliases.set(String(r[0]).trim().toUpperCase(), String(r[1]).trim()); }); });
    for (const rows of Object.values(sh)) {
      const r = readEntries(rows, aliases); if (!r) continue;
      save(); render();
      toast(`Product details: ${r.rows} invoice lines read; ${r.products} products with rates for ${r.cos} group companies.${r.skipCur.size ? ' Skipped currency: ' + [...r.skipCur].join(', ') : ''}`);
      return;
    }
    Object.values(sh).forEach((rows) => {
      const t = findTable(rows, { co: opt(['company', 'group company']), name: ['product', 'item', 'description'], cat: opt(['category']), unit: opt(['unit', 'uom']), rate: ['rate', 'price', 'unit price'] }); if (!t) return;
      // no company column (a list of market rates): the rate goes on that product in every company that has it (same
      // name), where it has no rate yet or only an earlier market rate; rates from real invoices are kept
      if (t.idx.co < 0) {
        t.body.forEach((r) => {
          const name = String(r[t.idx.name] || '').trim(), rate = num(r[t.idx.rate]); if (!name || !(rate > 0)) return;
          const k = pk(name), L = state.productList.filter((p) => pk(p.name) === k), unit = t.idx.unit >= 0 ? String(r[t.idx.unit] || '').trim() : '', cat = t.idx.cat >= 0 ? String(r[t.idx.cat] || '').trim() : '';
          if (!L.length) { mkt.added++; state.productList.push({ id: uid(), co: '', name, rate, unit, category: cat, src: file.name, rateFrom: 'market average' }); return; }
          L.forEach((p) => {
            if (+p.rate > 0 && p.rateFrom !== 'market average') { mkt.kept++; return; }
            Object.assign(p, { rate, rateFrom: 'market average', src: p.src || file.name }); if (unit && !p.unit) p.unit = unit; if (cat && !p.category) p.category = cat;
            mkt.set++; mkt.ids.add(p.id); mkt.keys.add(k);
          });
        });
        return;
      }
      t.body.forEach((r) => {
        const name = String(r[t.idx.name] || '').trim(), rate = num(r[t.idx.rate]); if (!name || rate == null) return;
        let co = '';
        if (t.idx.co >= 0 && r[t.idx.co]) { const c = findCompany(r[t.idx.co]); if (!c) { miss.add(String(r[t.idx.co])); return; } co = c.id; }
        const ex = state.productList.find((p) => p.co === co && p.name.toLowerCase() === name.toLowerCase());
        const p = ex || { id: uid(), co, name }; p.rate = rate; p.unit = t.idx.unit >= 0 ? String(r[t.idx.unit] || '') : p.unit || ''; p.category = t.idx.cat >= 0 ? String(r[t.idx.cat] || '') : p.category || '';
        if (!ex) state.productList.push(p); n++;
      });
    });
    if (mkt.set || mkt.added || mkt.kept) {
      const rp = repriceByRate(mkt.keys);
      save(); render();
      toast(`Market rates: ${mkt.set} company products got a rate${mkt.kept ? `, ${mkt.kept} kept their rate from real invoices` : ''}${mkt.added ? `, ${mkt.added} new products` : ''}. ${rp} planned invoices now have a quantity at that rate (same amounts).`);
      return;
    }
    save(); render(); toast(`${n} products loaded.${miss.size ? ' Company not found: ' + [...miss].slice(0, 4).join(', ') : ''}`);
  }
  // planned invoices of goods that just got a rate: a quantity at that rate, about the same amount (a BL chain keeps its
  // amounts: the quantity is the first trade's, each trade's price is its amount over it)
  function repriceByRate(keys) {
    let n = 0; const done = new Set(), rateOf = (i) => { const p = state.productList.find((x) => x.id === i.productId); return p && +p.rate > 0 ? +p.rate : 0; };
    state.invPlan.forEach((i) => {
      if (done.has(i.id) || i.status !== 'suggested' || i.manual || i.bill || regLocked(i) || !keys.has(pk(i.product)) || (i.qty != null && i.qty !== '' && +i.qty > 0)) return;
      if (i.chain) {
        const g = state.invPlan.filter((x) => x.chain === i.chain).sort((a, b) => (a.chainPos || 0) - (b.chainPos || 0)); g.forEach((x) => done.add(x.id));
        const r = rateOf(g[0]) || rateOf(i); if (!r || g.some((x) => x.status !== 'suggested' || x.manual)) return;
        const q = Math.max(1, Math.round((+g[0].net || 0) / r)); g.forEach((x) => { x.qty = q; x.rate = r2((+x.net || 0) / q); }); n += g.length; return;
      }
      if (i.linkOf) return;   // follows its invoice (syncLinks)
      const r = rateOf(i); if (!r) return;
      priceInvoice(i, +i.net || 0); schedule(i); n++;
    });
    return n;
  }
  function vatTemplate() {
    const by = state.plannerSettings.year - 1;
    const rows = []; state.groupCos.forEach((c) => QS.forEach((q) => rows.push([c.name, by, q, baseQ(c.id, q, 'VAT') || null, baseQ(c.id, q, 'BL') || null, baseQ(c.id, q, 'HK') || null])));
    const a = state.groupCos.map((c) => [c.name, pcRead(c.id).a2025, pcRead(c.id).a2026]);
    exportXlsx('VAT file template', [['VAT file', ['Company', 'Year', 'Quarter', 'Standard rated (box 1)', 'Zero rated exports (box 4)', 'HK-HK'], rows], ['Audit', ['Company', `Audit ${by - 1}`, `Audit ${by}`], a]]);
  }
  async function importVat() {
    const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return;
    const sh = await readSheets(file); let n = 0, a = 0; const miss = new Set();
    Object.values(sh).forEach((rows) => {
      const t = findTable(rows, { co: ['company'], q: ['quarter', 'period'], vat: ['standard', 'vat', 'box 1'], bl: opt(['zero', 'export', 'bl', 'box 4']), hk: opt(['hk-hk', 'hk to hk', 'hk']) });
      if (t) t.body.forEach((r) => {
        const c = findCompany(r[t.idx.co]); if (!c) { if (r[t.idx.co]) miss.add(String(r[t.idx.co])); return; }
        const qm = String(r[t.idx.q] || '').match(/q\s*([1-4])/i) || String(r[t.idx.q] || '').match(/^([1-4])$/); if (!qm) return;
        const b = pc(c.id).base, q = 'Q' + qm[1]; b[q] = b[q] || {};
        b[q].VAT = num(r[t.idx.vat]) || 0; if (t.idx.bl >= 0) b[q].BL = num(r[t.idx.bl]) || 0; if (t.idx.hk >= 0) b[q].HK = num(r[t.idx.hk]) || 0; n++;
      });
      const ta = findTable(rows, { co: ['company'], a1: ['audit ' + (state.plannerSettings.year - 2)], a2: opt(['audit ' + (state.plannerSettings.year - 1)]) });
      if (ta) ta.body.forEach((r) => { const c = findCompany(r[ta.idx.co]); if (!c) return; const P = pc(c.id); if (num(r[ta.idx.a1]) != null) P.a2025 = num(r[ta.idx.a1]); if (ta.idx.a2 >= 0 && num(r[ta.idx.a2]) != null) P.a2026 = num(r[ta.idx.a2]); a++; });
    });
    save(); render(); toast(`${n} quarter rows${a ? ` and ${a} audit rows` : ''} loaded.${miss.size ? ' Not found: ' + [...miss].slice(0, 4).join(', ') : ''}`);
  }
  async function importBank() {
    const co = $('#bank-co').value; if (!co) { toast('Pick the company first.'); return; }
    const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return;
    const sh = await readSheets(file); let t = null;
    for (const rows of Object.values(sh)) { t = findTable(rows, { date: ['date', 'value date', 'transaction date'], desc: opt(['description', 'narration', 'details', 'particulars', 'remarks']), cr: opt(['credit', 'deposit', 'cr']), dr: opt(['debit', 'withdrawal', 'dr']) }); if (t && (t.idx.cr >= 0 || t.idx.dr >= 0)) break; t = null; }
    if (!t) { toast('No Date / Credit / Debit columns found.'); return; }
    const open = reminders().filter((r) => r.inv.co === co && r.balance > 0.5).map((r) => Object.assign({}, r)), used = new Set();
    const toks = (s) => nwords(s).split(' ').filter((x) => x.length >= 4 && !['GENERAL', 'TRADING', 'INTERNATIONAL', 'GLOBAL'].includes(x));
    const lines = [];
    t.body.forEach((r) => {
      const date = toISO(r[t.idx.date]); if (!date) return;
      const cr = t.idx.cr >= 0 ? Math.abs(num(r[t.idx.cr]) || 0) : 0, dr = t.idx.dr >= 0 ? Math.abs(num(r[t.idx.dr]) || 0) : 0; if (!cr && !dr) return;
      const desc = t.idx.desc >= 0 ? String(r[t.idx.desc] || '') : '', D = nkey(desc), amt = cr || dr, side = cr ? 'collect' : 'pay';
      let best = null, bs = 0;
      open.forEach((o, k) => {
        if (o.side !== side || used.has(k)) return;
        let s = 0; if (Math.abs(o.balance - amt) <= 1) s += 3; else if (amt < o.balance) s += 1; else return;
        if (toks(o.party).some((x) => D.includes(x))) s += 2;
        if (o.inv.invNo && D.includes(nkey(o.inv.invNo))) s += 2;
        if (s > bs) { bs = s; best = k; }
      });
      const line = { date, desc, cr, dr, match: null, ok: false };
      if (best != null && bs >= 3) { used.add(best); line.match = open[best]; line.ok = true; line.amount = Math.min(amt, open[best].balance); }
      lines.push(line);
    });
    ui.bank = { co, lines }; render();
  }

  function billOn(b, x) {
    if (x.bill) { toast('That planned BL already has a real one.'); return; }
    const r = assignBill(b, x), tr = billTrades(b.id); save(); render();
    toast(`BL ${b.no} is on the plan: ${tr.map((y) => short(coName(y.co))).join(' → ')}. ` + (r.n ? `${r.n} trade${r.n > 1 ? 's' : ''} now follow${r.n > 1 ? '' : 's'} it (goods, quantity, dates from ${dLabel(b.date)}).` : '') + (r.kept ? ` ${r.kept} confirmed trade${r.kept > 1 ? 's were' : ' was'} not changed; see the flags.` : '') + (r.units ? ` Its unit (${normUnit(b.unit)}) is not the invoices' (${tr[0].unit}): quantities not changed.` : ''));
  }
  // the clear buttons hold the kinds they cleared (not planned again automatically) until "Make the plan"
  const periodQs = () => (ui.period === 'Y' ? QS : [ui.period[0] === 'Q' ? ui.period : 'Q' + Math.ceil(+ui.period.slice(1) / 3)]);
  function holdPlan(cos, chs, on) {
    const S = state.plannerSettings, qs = periodQs();
    S.autoHold = S.autoHold || {};
    cos.forEach((co) => qs.forEach((q) => chs.forEach((ch) => { if (on) S.autoHold[holdKey(co, q, ch)] = true; else delete S.autoHold[holdKey(co, q, ch)]; })));
  }
  // ================================================================ events
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab],[data-act],[data-ui-set],[data-theme-set]'); if (!t) return;
    if (t.tagName === 'A') e.preventDefault();
    if (t.dataset.tab) { ui.tab = t.dataset.tab; ui.armed = null; render(); window.scrollTo(0, 0); return; }
    if (t.dataset.themeSet) { setTheme(t.dataset.themeSet); render(); return; }
    if (t.dataset.uiSet) { t.dataset.uiSet.split('|').forEach((kv) => { const [k, v] = kv.split('='); ui[k] = v; }); render(); return; }
    const act = t.dataset.act, tr = t.closest('tr');
    const inv = tr && tr.dataset.iid ? state.invPlan.find((i) => i.id === tr.dataset.iid) : null;
    if (inv && regLocked(inv) && ['reshuffle', 'unconfirm', 'del-inv', 'confirm'].includes(act)) { toast(`This invoice is in the approved register for the week of ${dLabel(inv.regWk)}. To change it, unlock that week (Weekly register).`); return; }
    if (inv && inv.bill && act === 'reshuffle') { const b = billById(inv.bill); toast(`This trade is on the real BL ${b ? b.no : ''}: its goods, quantity and dates come from the BL. Take the BL off it first (Bills of lading).`); return; }
    const A = {
      logout() { const f = document.createElement('form'); f.method = 'post'; f.action = '/logout'; f.innerHTML = `<input type="hidden" name="_csrf" value="${esc(Store.csrf)}">`; document.body.appendChild(f); f.submit(); },
      async reload() {
        // Fetch the app's own files again past every cache, then reload: the page comes back on the new version.
        // Only code is refreshed; the plan and settings are in the database (or this browser's storage), untouched.
        t.textContent = 'Updating…';
        const urls = [...document.querySelectorAll('script[src], link[rel="stylesheet"][href]')].map((e) => (e.src || e.href).split('?')[0]).filter((u) => u.startsWith(location.origin));
        await Promise.all([location.pathname, ...urls].map((u) => fetch(u, { cache: 'reload', credentials: 'same-origin' }).catch(() => {})));
        location.reload();
      },
      backup() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(state)], { type: 'application/json' })); a.download = `einvoicing-planner-backup ${TODAY}.json`; a.click(); },
      async restore() { const f = await pickFile('.json'); if (!f) return; try { state = JSON.parse(await f.text()); fixState(); save(); render(); toast('Backup restored.'); } catch (x) { toast('Not a backup file.'); } },
      'reroll-sets'() { if (!arm('reroll-sets')) return; ensureSets(true); state.groupCos.forEach((c) => { state.invPlan.filter((i) => i.co === c.id && i.status === 'suggested' && !i.chain && !i.linkOf).forEach((i) => { priceInvoice(i); i.pdManual = false; schedule(i); }); respace(c.id); }); save(); render(); toast(`New planning numbers for ${state.groupCos.length} companies (GP margin 2–5%). Press "Make the plan" to re-plan the invoices with them.`); },
      reroll() { if (!arm('reroll')) return; ensureSplits(true); save(); render(); toast(`New random % for ${state.groupCos.length} companies: VAT ${VAT_RANGE[0]}–${VAT_RANGE[1]}%, HK to HK ${HK_RANGE[0]}–${HK_RANGE[1]}%. Press "Make the plan" to re-plan the invoices.`); },
      'import-map': importMapping, 'import-proj': importProjection, 'import-audit': importAudit,
      'suggest-all'() {
        let n = 0; const why = []; holdPlan(scopeCos().map((c) => c.id), CHS, false); cqCache = null;
        { const S = state.plannerSettings; S.planned = S.planned || {}; scopeCos().forEach((c) => periodQs().forEach((q) => (S.planned[c.id + '|' + q] = true))); }
        scopeCos().forEach((c) => CHS.forEach((ch) => { const r = suggest(c.id, ch, ui.period); n += r.n; if (!r.n && r.why && !/covered|projection/.test(r.why)) why.push(`${short(c.name)}: ${r.why}`); }));
        // group sides first, so room is made for them before trades are tied into BL chains
        const ids = new Set(scopeCos().map((c) => c.id)), lk0 = syncLinks(), chains = buildChains(ui.period, ids), lk1 = syncLinks();
        balancePlan(ui.period, ids); const lk = syncLinks(); lk.made += lk0.made + lk1.made;
        save(); render();
        const lt = (lk.made ? `, ${lk.made} group-company sides added` : '') + (fromUAE ? ` (${fromUAE} chain${fromUAE > 1 ? 's' : ''} bought in the UAE: no supplier outside the UAE in the mapping)` : '');
        if (!n && (chains || lk.made)) { toast(`${chains ? `${chains} BL chains made` : 'Plan checked'}${lt}.`); return; }
        toast(n ? `${n} invoices planned${chains ? `, ${chains} BL chains made` : ''}${lt}.` + (why.length ? ` Not planned: ${[...new Set(why)].slice(0, 2).join('; ')}${why.length > 2 ? '…' : ''}` : '') : 'Nothing to plan: targets are covered or missing (see the Projection tab).');
      },
      'confirm-simple'() { const range = periodRange(ui.period), cos = new Set(scopeCos().map((c) => c.id)); const l = state.invPlan.filter((i) => i.status === 'suggested' && cos.has(i.co) && inRange(i.date, range)); if (!arm('confirm-simple')) return; l.forEach((i) => (i.status = 'confirmed')); save(); render(); toast(`${l.length} invoices confirmed.`); },
      'clear-simple'() { if (!arm('clear-simple')) return; const range = periodRange(ui.period), cos = new Set(scopeCos().map((c) => c.id)); holdPlan([...cos], CHS, true); state.invPlan = state.invPlan.filter((i) => !(i.status === 'suggested' && !i.bill && cos.has(i.co) && inRange(i.date, range))); save(); render(); },
      'export-simple'() { exportInvoiceBook(); },
      'export-week'() { exportInvoiceBook(ui.regWk || addDays(mondayOf(TODAY), 7)); },
      'reg-export'() { regExport(ui.regWk || regDefault(), +t.dataset.rev || 0); },
      'reg-approve'() { if (!arm('reg-approve')) return; regApprove(ui.regWk || regDefault()); },
      'reg-amend'() { ui.amend = ui.amend || {}; ui.amend[ui.regWk || regDefault()] = true; render(); toast('Unlocked for an amendment. The approved revision is kept.'); },
      'reg-amend-ok'() { regApprove(ui.regWk || regDefault()); },
      'reg-amend-cancel'() { if (ui.amend) delete ui.amend[ui.regWk || regDefault()]; render(); toast('Locked again. Changes made meanwhile show as changes since approval.'); }, 'import-vat-reg': importVatReg,
      async 'import-banks'() { const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return; const n = readBanks(await readSheets(file)); save(); render(); toast(n ? `Bank details loaded for ${n} companies.` : 'No filled-in rows found (needs Company and Active bank account columns).'); },
      'export-vat-reg'() { exportXlsx('VAT registration', [['VAT registration', ['UAE company', 'VAT registered', 'CT registered', 'Group company', 'Used by (group companies)', 'Invoice allocation', 'Remarks'], vatRows().map((r) => [r.name, YN(r.vat), YN(r.ct), r.group ? 'Yes' : '', r.uses || '', r.vat === 'YES' ? 'Allocated' : 'Not allocated', r.listed ? r.remarks : 'Not in the UAE master data'])]]); },
      'export-banks'() { const S = { ok: 'Complete', need: 'Details needed', none: 'No active account', ask: 'To confirm' }; exportXlsx('Bank accounts', [['Bank Accounts', ['Company', 'Group company', 'Active bank account (Yes/No)', ...BF.map(([, l]) => l), 'Details status'], bankRows().map((r) => [r.name, r.group ? 'Yes' : '', r.b.active || '', ...BF.map(([f]) => r.b[f] || (f === 'currency' ? 'AED' : '')), S[r.st]])]]); },
      'export-ageing'() {
        const cos = new Set(scopeCos().map((c) => c.id));
        const sheet = (side) => [side === 'R' ? 'Receivables' : 'Payables', ['Company', side === 'R' ? 'Buyer' : 'Supplier', 'Invoice no', 'Channel', 'Date', 'Due', 'Days past due', 'Bucket', 'Balance'],
          ageingRows(side, ui.asOf, cos).map((r) => [coName(r.inv.co), r.party, r.inv.invNo, r.inv.channel, side === 'R' ? r.inv.date : r.inv.purchaseDate, r.due, Math.max(0, r.od), BUCKETS[r.b][0], r.bal])];
        exportXlsx(`Ageing ${ui.asOf}`, [sheet('R'), sheet('P')]);
      }, 'import-products': importProducts, 'import-vat': importVat, 'vat-template': vatTemplate, 'import-bank': importBank,
      'toggle-flags'() { ui.showFlags = !ui.showFlags; render(); },
      'export-map'() {
        const f = flags();
        exportXlsx('Buyer-Supplier Mapping', [
          ['Final Mapping List', ['Sl. No', 'Group Company', 'Role', 'Region', 'Country', 'Counterparty', 'Contact', 'Product', 'Credit days', 'Status', 'Basis'],
            state.groupCos.flatMap((c) => state.partyMap.filter((m) => m.co === c.id).sort((a, b) => a.role.localeCompare(b.role) || REG.indexOf(a.region) - REG.indexOf(b.region))
              .map((m) => [0, c.name, ROLE[m.role], m.region, m.country, m.party, m.contact, m.product, m.creditDays, c.frozen ? 'Frozen' : c.isNew ? 'New' : 'Existing', m.basis])).map((r, i) => ((r[0] = i + 1), r))],
          ['Group Companies', ['Group Company', 'TIN', 'Status'], state.groupCos.map((c) => [c.name, c.tin, c.frozen ? 'Frozen' : c.isNew ? 'New' : 'Existing'])],
          ['Validation Flags', ['Level', 'Group Company', 'Party', 'Check'], f.list.map((x) => [{ err: 'Error', warn: 'Warning', info: 'Note' }[x.lvl], x.co ? coName(x.co) : '', x.party, x.msg])],
        ]);
      },
      'add-co'() { const n = $('#new-co').value.trim(); if (!n) return; if (findCompany(n) && ekey(findCompany(n).name) === ekey(n)) { toast('Already in the list.'); return; } const c = { id: uid(), name: n, tin: '', frozen: false, isNew: true }; state.groupCos.push(c); ui.co = c.id; save(); render(); },
      'del-co'() { if (!arm('del-co')) return; const id = ui.co; state.groupCos = state.groupCos.filter((c) => c.id !== id); state.partyMap = state.partyMap.filter((m) => m.co !== id); ui.co = null; save(); render(); },
      lock() { const c = coById(ui.co); if (ui.unlocked[c.id]) { delete ui.unlocked[c.id]; render(); return; } if (!arm('unlock')) return; ui.unlocked[c.id] = true; render(); toast('Unlocked for this session. This list was finalized by management.'); },
      freeze() { const c = coById(ui.co); if (c.frozen && !arm('unfreeze')) return; c.frozen = !c.frozen; delete ui.unlocked[c.id]; save(); render(); },
      'add-row'() { state.partyMap.push({ id: uid(), co: ui.co, role: t.dataset.role, region: 'UAE', country: 'UAE', party: '', contact: '', product: '', basis: 'Added by hand', creditDays: null }); save(); render(); },
      'make-group'() { const m = state.partyMap.find((x) => x.id === tr.dataset.id); if (m) makeGroup(m.party); },
      'del-row'() { state.partyMap = state.partyMap.filter((m) => m.id !== tr.dataset.id); save(); render(); },
      'add-prod'() { state.productList.push({ id: uid(), co: ui.co, name: 'New product', unit: 'MT', rate: null, category: '' }); save(); render(); },
      'del-prod'() { state.productList = state.productList.filter((p) => p.id !== tr.dataset.pid); save(); render(); },
      'fill-hk'() {
        const P = pc(ui.projCo); if (!P.a2026) { toast(`Enter the audit ${state.plannerSettings.year - 1} figure first.`); return; }
        const filed = QS.reduce((s, q) => s + (+(P.base[q] || {}).VAT || 0) + (+(P.base[q] || {}).BL || 0), 0), gap = P.a2026 - filed;
        if (gap <= 0) { toast('The VAT file already covers the audited figure; nothing left for HK-HK.'); return; }
        QS.forEach((q) => { P.base[q] = P.base[q] || {}; P.base[q].HK = Math.round(gap / 4); }); save(); render(); toast(`HK-HK set to ${fmt(gap / 4)} per quarter.`);
      },
      suggest() {
        const res = scopeCos().map((c) => [c, suggest(c.id, ui.ch, ui.period)]);
        const n = res.reduce((s, [, r]) => s + r.n, 0), why = res.filter(([, r]) => !r.n && r.why && r.why !== 'already covered' && r.why !== 'no projection');
        save(); render();
        toast(n ? `${n} invoices suggested. Review, reshuffle, then confirm.` + (why.length ? ` Skipped ${why.length}: ${short(why[0][0].name)} – ${why[0][1].why}.` : '') : (res.length === 1 ? `Nothing suggested: ${res[0][1].why}.` : 'Nothing suggested: projections are covered or missing.'));
      },
      reshuffle() { reshuffle(inv, ui.period); save(); render(); },
      'reshuffle-all'() { visibleSugg().filter((i) => !i.bill).forEach((i) => reshuffle(i, ui.period)); save(); render(); toast('Suggestions reshuffled.'); },
      'confirm-all'() { const l = visibleSugg(); if (!arm('confirm-all')) return; l.forEach((i) => (i.status = 'confirmed')); save(); render(); toast(`${l.length} invoices confirmed.`); },
      'clear-sugg'() { if (!arm('clear-sugg')) return; holdPlan(scopeCos().map((c) => c.id), [ui.ch], true); const ids = new Set(visibleSugg().filter((i) => !i.bill).map((i) => i.id)); state.invPlan = state.invPlan.filter((i) => !ids.has(i.id)); save(); render(); },
      confirm() { inv.status = 'confirmed'; save(); render(); },
      unconfirm() { if (state.bankSettled.some((s) => s.invId === inv.id)) { toast('This invoice has bank settlements; remove them first (Reconciliation tab).'); return; } inv.status = 'suggested'; save(); render(); },
      'del-inv'() {
        if (!inv) return;
        const lm = linkMaster(inv);
        if (lm && inv.status === 'suggested' && !inv.manual) { toast(`This is ${short(coName(inv.co))}'s side of ${short(coName(lm.co))}'s invoice. Delete or change that one; this follows it.`); return; }
        if (state.bankSettled.some((x) => x.invId === inv.id)) { toast('This invoice has bank settlements; remove them first (Reconciliation tab).'); return; }
        const real = inv.status === 'confirmed' || inv.manual;
        if (real && !arm('del-' + inv.id)) return;   // confirmed or hand-made: click twice
        ui.armed = null;
        state.invPlan = state.invPlan.filter((i) => i !== inv);
        if (!real) { respace(inv.co); save(); render(); return; }
        // the amount goes back into the plan: one planned invoice for the same amount, later in the same quarter,
        // with another buyer, supplier and date
        const q = 'Q' + Math.ceil(+inv.date.slice(5, 7) / 3), r = periodRange(q), from = [inv.date, TODAY].sort()[1];
        let back = null;
        if (+inv.net > 0 && inRange(inv.date, r) && r[1] >= TODAY && allocOk(inv.co)) {
          back = Object.assign({}, inv, { id: uid(), status: 'suggested', invNo: '', manual: false, note: '' }); delete back.bill; delete back.billMade;
          state.invPlan.push(back); reshuffle(back, q);
          const later = saleDays([from, r[1]], back.co).filter((d) => d > inv.date);
          if (later.length) { back.date = weightedDay(back.co, later, r); priceInvoice(back, +inv.net || 0); schedule(back); }
        }
        respace(inv.co); save(); render();
        toast(`Invoice deleted (AED ${fmt(+inv.net || 0)}). ` + (back ? `Put back into the plan: AED ${fmt(back.net)}, ${short(back.buyer)}, ${dLabel(back.date)}.` : 'Not put back into the plan: that quarter is over.'));
      },
      'add-inv'() {
        const el = eligible(ui.invCo, ui.ch), r = planRange(ui.period), d = businessDays(r[0], r[1])[0] || r[0];
        const i = { id: uid(), manual: true, co: ui.invCo, channel: ui.ch, status: 'suggested', date: d, invNo: '', buyer: el.buyers[0] || '', supplier: el.suppliers[0] || '', productId: '', product: '', qty: null, rate: null, net: 0, creditDays: creditFor(ui.invCo, 'B', el.buyers[0]), purchaseCredit: creditFor(ui.invCo, 'S', el.suppliers[0]), note: '' };
        state.invPlan.push(priceInvoice(i)); schedule(i); save(); render();
      },
      'export-inv'() { exportInvoiceBook(); },
      'keep-proj'() {
        balMemo.clear(); const r = keepOnProjection(true); if (r.changed) syncLinks();   // save() then goes on until it is stable
        save(); render(); const off = projGaps().filter(offProj).length;
        toast((r.changed ? `Plan brought back to projection: ${[r.added ? `AED ${fmt(r.added)} planned` : '', r.trimmed ? `AED ${fmt(r.trimmed)} taken off later planned invoices` : ''].filter(Boolean).join(', ')}.` : 'Nothing to change.') + (off ? ` ${off} company quarter${off > 1 ? 's' : ''} still off: see why in the panel.` : ' Every company is on projection.'));
      },
      'bl-request'() { exportBlRequest(); },
      'import-parties': () => importParties(),
      'export-parties'() { exportXlsx('Party details for e-invoicing', [['Party details', ['Party', 'Group company', 'Region', 'Invoices in the plan', ...PF.map((f) => f[1]), 'Missing'], partyRows().map((r) => [r.name, r.group ? 'Yes' : '', r.region, r.invoices || '', ...PF.map(([k]) => r[k]), [...r.miss.map((m) => 'needs ' + m), ...r.bad].join('; ')])]]); },
      'bill-save'() {
        const g = (k) => { const e = document.getElementById('bf-' + k); return e ? e.value.trim() : ''; };
        const d = {}; BLF.forEach(([k]) => (d[k] = g(k))); d.qty = num(d.qty); d.no = d.no.toUpperCase();
        if (!d.no || !d.date || !d.goods || !(d.qty > 0)) { toast('BL number, date shipped on board, goods and quantity are needed.'); return; }
        const E = ui.billEdit ? billById(ui.billEdit) : null;
        if (state.bills.some((b) => b !== E && nkey(b.no) === nkey(d.no))) { toast(`BL ${d.no} is already in the list.`); return; }
        let msg;
        // shipper or consignee a group company: the BL goes on the planned BL with that trade, or the trade is made
        const place = (b, pre) => {
          const x = placeBill(b); if (!x) return null;
          if (x.kind === 'rate') ui.billNew = b.id;
          return pre + ' ' + placedMsg(b, x);
        };
        if (E) {
          const was = { shipper: E.shipper, consignee: E.consignee };
          Object.assign(E, d, { at: TODAY, by: Store.user || '' }); ui.billEdit = '';
          const tr = billTrades(E.id), r = routeOf(E), moved = nkey(was.shipper) !== nkey(E.shipper) || nkey(was.consignee) !== nkey(E.consignee);
          if (tr.length && r && moved && !routeTrade(r, tr)) { unassignBill(E); msg = place(E, `BL ${E.no} saved; its shipper or consignee changed, so it was taken off its trades.`); }
          else if (tr.length) { const x = followBill(E); msg = `BL ${E.no} saved. ${x.n} trade${x.n === 1 ? '' : 's'} on it follow${x.n === 1 ? 's' : ''} it again.`; }
          else msg = place(E, `BL ${E.no} saved.`) || `BL ${E.no} saved.`;
        } else {
          const b = Object.assign({ id: uid() }, d, { at: TODAY, by: Store.user || '' }); state.bills.push(b);
          msg = place(b, `BL ${b.no} added.`);
          if (!msg) { const m = billMatches(b)[0]; msg = `BL ${b.no} added.` + (m ? ` Closest planned BL: ${m.p.no} (${m.why.join(', ')}). Click "Put on ${m.p.no}" to use it.` : ' No planned BL is close to it: give it trades of its own, or pick one from the list.'); }
        }
        save(); render(); toast(msg);
      },
      'bill-cancel'() { ui.billEdit = ''; render(); },
      'bill-edit'() { ui.billEdit = t.dataset.bill; render(); window.scrollTo(0, 0); },
      'bill-assign'() {
        const b = billById(t.dataset.bill), x = state.invPlan.find((i) => i.id === t.dataset.t); if (!b || !x) return;
        billOn(b, x);
      },
      'bill-off'() {
        const b = billById(t.dataset.bill); if (!b) return;
        const gone = unassignBill(b); save(); render();
        toast(`BL ${b.no} taken off its trades.` + (gone ? ` The ${gone} trade${gone > 1 ? 's' : ''} made for it ${gone > 1 ? 'were' : 'was'} removed and the companies' plans evened out to their projection.` : ' They are planned trades again (with the BL\'s goods, quantity and dates).'));
      },
      'bill-del'() {
        const b = billById(t.dataset.bill); if (!b || !arm('bill-del-' + b.id)) return;
        unassignBill(b); state.bills = state.bills.filter((x) => x !== b); if (ui.billEdit === b.id) ui.billEdit = '';
        save(); render(); toast(`BL ${b.no} deleted.`);
      },
      'bill-make'() {
        const b = billById(t.dataset.bill); if (!b) return;
        const cos = []; for (let k = 0; document.getElementById('bn-co-' + k); k++) { const v = document.getElementById('bn-co-' + k).value; if (v && !cos.includes(v)) cos.push(v); }
        if (!cos.length) { toast('Pick the first company.'); return; }
        const rate = num((document.getElementById('bn-rate') || {}).value), P = billProduct(b, cos);
        if (!(rate > 0) && !(P && +P.rate > 0)) { toast(`Type the price per unit: ${P ? P.name + ' has no rate in Products & rates' : 'these goods are not in the product list'}.`); return; }
        if (P && billQty(b, P.unit) == null) { toast(`The BL is in ${normUnit(b.unit)} and ${P.name} is priced per ${P.unit}: change the BL's unit or quantity to ${P.unit}.`); return; }
        const r = tradesFromBill(b, cos, rate > 0 ? rate : null, routeOf(b)); ui.billNew = ''; evenOut(b, cos);
        const tr = billTrades(b.id), miss = [!tr[0].supplier ? `no supplier for ${short(coName(tr[0].co))}` : '', !tr[tr.length - 1].buyer ? `no overseas buyer for ${short(coName(tr[tr.length - 1].co))}` : ''].filter(Boolean);
        save(); render();
        toast(`${r.n} trade${r.n > 1 ? 's' : ''} made on BL ${b.no}: ${tr.map((x) => short(coName(x.co))).join(' → ')}, AED ${fmt(tr.reduce((a, x) => a + (+x.net || 0), 0))} in sales; the companies' plans were evened out to their projection.` + (miss.length ? ` In the mapping: ${miss.join(', ')}; pick one in Invoice planning.` : ''));
      },
      settle() {
        const g = (k) => tr.querySelector(`[data-st="${k}"]`).value, amount = num(g('amount')), date = g('date');
        if (!amount || !date) { toast('Enter the date and amount.'); return; }
        state.bankSettled.push({ id: uid(), invId: tr.dataset.iid, side: tr.dataset.side, date, amount, ref: g('ref'), src: 'manual' }); save(); render();
      },
      'del-settle'() { state.bankSettled = state.bankSettled.filter((s) => s.id !== t.dataset.sid); save(); render(); },
      'bank-apply'() { let n = 0; ui.bank.lines.forEach((l) => { if (l.match && l.ok) { state.bankSettled.push({ id: uid(), invId: l.match.inv.id, side: l.match.side, date: l.date, amount: l.amount, ref: l.desc.slice(0, 60), src: 'bank' }); n++; } }); ui.bank = null; save(); render(); toast(`${n} settlements saved.`); },
      'bank-cancel'() { ui.bank = null; render(); },
    };
    if (A[act]) await A[act]();
  });
  function visibleSugg() { const range = periodRange(ui.period), cos = new Set(scopeCos().map((c) => c.id)); return state.invPlan.filter((i) => i.status === 'suggested' && i.channel === ui.ch && cos.has(i.co) && inRange(i.date, range)); }

  document.addEventListener('change', (e) => {
    const t = e.target, tr = t.closest('tr'), d = t.dataset;
    if (d.ui) { ui[d.ui] = t.value || (d.ui === 'asOf' ? TODAY : ''); ui.bank = null; render(); return; }
    if (d.billpick) { const b = billById(d.billpick), x = state.invPlan.find((i) => i.id === t.value); if (b && x) billOn(b, x); return; }
    if (d.bank != null) { ui.bank.lines[+d.bank].ok = t.checked; return; }
    if (d.m) { const m = state.partyMap.find((x) => x.id === tr.dataset.id); m[d.m] = d.m === 'creditDays' ? num(t.value) : t.value.trim(); if (d.m === 'region' && !m.country) m.country = t.value === 'UAE' ? 'UAE' : t.value === 'HK' ? 'Hong Kong' : ''; save(); render(); return; }
    if (d.item) { const p = state.productList.find((x) => x.id === tr.dataset.pid); if (!p) return; const k = pk(p.name), v = t.value.replace(/\s+/g, ' ').trim(); state.prodBook.item = state.prodBook.item || {}; if (v) state.prodBook.item[k] = v; else delete state.prodBook.item[k]; itemMemo = null; save(); render(); toast(`Every invoice of ${p.name} (in every company) is named "${itemName(p.name)}".`); return; }
    if (d.pd) { const nm = tr.dataset.pk, k = ekey(nm), r = state.partyInfo[k] || (state.partyInfo[k] = { name: nm }); r[d.pd] = t.value.replace(/\s+/g, ' ').trim(); save(); return; }
    if (d.p) { const p = state.productList.find((x) => x.id === tr.dataset.pid); p[d.p] = d.p === 'rate' ? num(t.value) : t.value; save(); return; }
    if (d.ptax) {   // VAT treatment of a product, for every company
      const p = state.productList.find((x) => x.id === tr.dataset.pid); if (!p) return;
      const k = pk(p.name), o = state.prodBook.tax[k] || { name: p.name, cat: p.category || '', basis: '' };
      state.prodBook.tax[k] = Object.assign({}, o, { zr: t.value === 'zr', rc: t.value === 'rc', manual: true, basis: (o.basis ? o.basis + ' ' : '') + `(set to ${t.value === 'zr' ? 'zero rated' : t.value === 'rc' ? 'reverse charge' : 'standard 5%'} in the app, ${dLabel(TODAY)})` });
      state.invPlan.forEach((i) => { if (i.status === 'suggested' && !i.manual && !i.chain && !regLocked(i) && pk(i.product) === k) priceInvoice(i); });
      save(); render(); toast(`${p.name}: ${taxLabel(state.prodBook.tax[k])} for every company; planned invoices of it are repriced.`); return;
    }
    if (d.autobal) { state.plannerSettings.autoBal = t.checked; balMemo.clear(); save(); render(); toast(t.checked ? 'The plan is kept on projection automatically again.' : 'Automatic adjustment off: use "Check now" to bring the plan back to projection.'); return; }
    if (d.carry) { state.plannerSettings.carry = t.checked; balMemo.clear(); save(); render(); return; }
    if (d.sx) { state.plannerSettings[d.sx] = t.value; save(); render(); toast('Press "Make the plan" to re-plan the chains.'); return; }
    if (d.s) { let v = num(t.value); if (v == null) return; if (d.pct) v = v / 100; state.plannerSettings[d.s] = d.s === 'year' || d.s === 'blShare' || d.s === 'blDays' || d.s === 'chainGap' ? Math.max(d.s === 'blDays' ? 0 : 1, Math.round(v)) : v; if (d.s === 'leadDays' || d.s === 'cashGap') { state.invPlan.filter((i) => i.status === 'suggested').forEach(schedule); state.groupCos.forEach((c) => respace(c.id)); } save(); render(); return; }
    if (d.grp) { const nm = tr.dataset.vk; if (t.value) makeGroup(nm); else unmakeGroup(nm); return; }
    if (d.vat) { const nm = t.closest('tr').dataset.vk; let v = vatRec(nm); if (!v) { v = { id: uid(), name: nm, vat: '', ct: '', remarks: 'Added in the app' }; state.vatReg.push(v); } v[d.vat === 'ct' ? 'ct' : 'vat'] = t.value; save(); render(); return; }
    if (d.b) { const nm = t.closest('tr').dataset.bk; let b = bankRec(nm); if (!b) { b = { id: uid(), name: nm }; state.bankAccts.push(b); } b[d.b] = d.b === 'iban' ? t.value.replace(/\s+/g, '').toUpperCase() : t.value.trim(); save(); render(); return; }
    if (d.mix) { state.plannerSettings.mix[d.mix] = num(t.value) || 0; save(); render(); return; }
    if (d.cmix) { const P = pc(ui.projCo); P.mix[d.cmix] = num(t.value); save(); render(); return; }
    if (d.cs) {
      const c = coById(tr.dataset.cid), P = pc(c.id); let v = num(t.value);
      if (v == null || v < 0 || (d.cs.startsWith('avg.') && !(v > 0))) { toast('Enter a number above 0.'); render(); return; }
      if (d.pct) v = v / 100;
      P.set = Object.assign({}, P.set || {}); P.set.avg = Object.assign({}, P.set.avg || {});
      if (d.cs.startsWith('avg.')) P.set.avg[d.cs.slice(4)] = Math.round(v);
      else P.set[d.cs] = d.cs === 'margin' ? Math.min(0.5, v) : d.cs === 'spread' ? Math.min(0.9, v) : Math.round(v);
      // the company's planned invoices follow a new margin, buy-before-selling days or collection gap right away
      if (['margin', 'leadDays', 'cashGap'].includes(d.cs)) {
        state.invPlan.filter((i) => i.co === c.id && i.status === 'suggested' && !i.linkOf && (!i.chain || i.chainPos === 1)).forEach((i) => { if (d.cs === 'margin' && !i.ladder) priceInvoice(i); if (d.cs === 'leadDays' && !i.chain) i.pdManual = false; schedule(i); });
        respace(c.id);
      }
      save(); render(); toast(`${short(c.name)}: saved. Press "Make the plan" to re-plan its invoices with it.`); return;
    }
    if (d.avg) { const v = num(t.value); if (v > 0) { state.plannerSettings.avgInvoice[d.avg] = v; save(); } return; }
    if (d.proj) { state.projection27.pct = num(t.value) || 0; save(); render(); return; }
    if (d.minv) {
      const c = coById(t.closest('[data-cid]').dataset.cid), v = num(t.value); c.minInv = v && v > 0 ? v : null;
      const n = replanCompany(c.id); save(); render();
      toast(`${short(c.name)}: minimum invoice ${c.minInv ? 'AED ' + fmt(c.minInv) : 'removed'}${n ? `; plan redone with ${n} invoices` : ''}.`); return;
    }
    if (d.vatpct) { const P = pc(tr.dataset.cid), v = num(t.value); if (v == null || v < 0 || v > 100) { toast('Enter a percentage from 0 to 100.'); render(); return; } P.vatPct = v / 100; save(); render(); toast(`${short(coName(tr.dataset.cid))}: VAT invoices ${r2(v)}% of sales. Press "Make the plan" to re-plan its invoices.`); return; }
    if (d.zr || d.svc) {
      const c = coById(tr.dataset.cid), P = pc(c.id);
      if (d.zr) P.zr = t.value === 'zero'; else P.svc = t.value === 'svc';
      const n = replanCompany(c.id); save(); render();
      toast(`${short(c.name)}: ${d.zr ? (P.zr ? 'zero-rated, no VAT invoices' : 'standard VAT') : P.svc ? 'sells services (no goods, no BL)' : 'sells goods'}${n ? `; plan redone with ${n} invoices` : '. Press "Make the plan" to plan its invoices'}.`); return;
    }
    if (d.hk) { const P = pc(tr.dataset.cid), v = num(t.value); if (v == null || v < 0 || v > 100) { toast('Enter a percentage from 0 to 100.'); render(); return; } P.hk = v / 100; save(); render(); toast(`${short(coName(tr.dataset.cid))}: ${r2(v)}% HK to HK, ${r2(100 - v)}% Export (BL). Press "Make the plan" to re-plan its invoices.`); return; }
    if (d.g27) { const P = pc(tr.dataset.cid), v = num(t.value); P.g27 = v == null ? null : v / 100; P.gSrc = 'edited'; save(); render(); return; }
    if (d.v26) { const P = pc(ui.projCo); P.vat26 = P.vat26 || {}; P.vat26[d.v26] = num(t.value); save(); render(); return; }
    if (d.pc) { const P = pc(tr.dataset.cid); P[d.pc] = num(t.value); save(); render(); return; }
    if (d.base) { const P = pc(ui.projCo), q = tr.dataset.q; P.base[q] = P.base[q] || {}; P.base[q][d.base] = num(t.value) || 0; save(); render(); return; }
    if (d.i) {
      const inv = state.invPlan.find((x) => x.id === tr.dataset.iid); const f = d.i, before = +inv.net || 0;
      if (regLocked(inv)) { toast(`This invoice is in the approved register for the week of ${dLabel(inv.regWk)}. To change it, unlock that week (Weekly register).`); render(); return; }
      const lm = linkMaster(inv), ownParty = inv.linkSide === 'sup' ? 'supplier' : 'buyer';
      if (lm && inv.status === 'suggested' && !inv.manual && !['invNo', 'creditDays', 'note', ownParty].includes(f)) { toast(`This follows ${short(coName(lm.co))}'s invoice (same goods, amount and date). Change that one instead.`); render(); return; }
      if (f === 'productId') { const p = state.productList.find((x) => x.id === t.value); inv.productId = t.value; if (p) { inv.product = p.name; inv.unit = p.unit || ''; priceInvoice(inv, +inv.net || 0); } }
      else if (f === 'qty' || f === 'rate' || f === 'net' || f === 'creditDays') { inv[f] = num(t.value); priceInvoice(inv); }
      else { inv[f] = t.value; if (f === 'buyer') inv.creditDays = creditFor(inv.co, 'B', inv.buyer); if (f === 'supplier') { inv.purchaseCredit = creditFor(inv.co, 'S', inv.supplier); priceInvoice(inv); } }
      if (f === 'purchaseDate') inv.pdManual = true;
      if (f === 'payBy') inv.payManual = true;
      if (f === 'date') { inv.pdManual = false; inv.payManual = false; }
      if (['date', 'purchaseDate', 'creditDays', 'buyer', 'supplier', 'payBy'].includes(f)) { schedule(inv); respace(inv.co); }
      if (f === 'date' && !inRange(inv.date, periodRange(ui.period))) toast('The date is outside the period shown; the invoice moves to its own period.');
      if (['qty', 'rate', 'net', 'productId'].includes(f)) {
        inv.manual = true;
        const delta = (+inv.net || 0) - before;
        if (delta > 1) { const n = offsetFuture(inv, delta); if (n) toast(`AED ${fmt(delta)} taken off ${n} planned invoice${n > 1 ? 's' : ''} later on, so the plan still matches the projection.`); }
      }
      save(); render();
    }
  });

  // ================================================================ appearance (Auto follows the system, like macOS)
  const theme = () => { try { return localStorage.getItem('planner-theme') || 'auto'; } catch (e) { return 'auto'; } };
  function setTheme(v) { try { localStorage.setItem('planner-theme', v); } catch (e) { /* private mode */ } applyTheme(); }
  function applyTheme() { const v = theme(); if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v; }
  applyTheme();

  // ================================================================ boot
  (async function boot() {
    if (await Store.detect() === 'redirect') return;
    try { const s = await Store.load(); if (s) state = Object.assign(emptyState(), s); } catch (e) { toast('Storage unavailable: ' + e.message); }
    fixState();
    if (state.dataEpoch !== DATA_EPOCH) { const fresh = emptyState(); Object.keys(fresh).forEach((k) => (state[k] = fresh[k])); state.dataEpoch = DATA_EPOCH; save(); }
    const q = Math.ceil((now.getMonth() + 1) / 3); ui.period = now.getFullYear() === state.plannerSettings.year ? 'Q' + q : 'Q1';
    // planned group-company sides whose kind does not follow the goods (see linkChannel): put right once, on opening
    { const byId = new Map(state.invPlan.map((i) => [i.id, i]));
      if (state.invPlan.some((F) => F.linkOf && byId.has(F.linkOf) && F.status === 'suggested' && !F.manual && !regLocked(F) && F.channel !== linkChannel(byId.get(F.linkOf), F.linkSide))
        || state.invPlan.some((x) => x.status === 'suggested' && !x.manual && !x.chain && !x.linkOf && !x.bill && x.date >= TODAY && (+x.net || 0) < floorFor(x.co))) save(); }
    render();
    if (Store.mode === 'server') { setInterval(() => Store.poll(), 20000); setInterval(checkVersion, 120000); }
  })();
})();
