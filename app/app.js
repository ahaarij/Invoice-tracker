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
  });
  const emptyState = () => ({
    // own key names, so data saved by the earlier tracker (companies, invoices, settings, ...) is never overwritten
    groupCos: [], partyMap: [], productList: [], projection27: { pct: 0, cos: {} }, invPlan: [], bankSettled: [], plannerSettings: defaultSettings(),
  });
  let state = emptyState();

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
    clearTimeout(saveTimer);
    if (Store.mode === 'server') { setSaveStatus('Saving…'); saveTimer = setTimeout(() => Store.push(), 600); return; }
    saveTimer = setTimeout(() => DB.set('state', state).catch((e) => toast('Could not save: ' + e.message)), 200);
  }
  window.addEventListener('beforeunload', (e) => { if (Store.mode === 'server' && (Store.busy || Store.dirtyKeys().length)) { e.preventDefault(); e.returnValue = ''; } });
  function fixState() {
    const e = emptyState();
    Object.keys(e).forEach((k) => { if (state[k] == null || (Array.isArray(e[k]) && !Array.isArray(state[k]))) state[k] = e[k]; });
    const d = defaultSettings();
    state.plannerSettings = Object.assign(d, state.plannerSettings || {});
    state.plannerSettings.avgInvoice = Object.assign(defaultSettings().avgInvoice, state.plannerSettings.avgInvoice || {});
    state.plannerSettings.repeat = Object.assign(defaultSettings().repeat, state.plannerSettings.repeat || {});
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
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 4000); }
  const DROP = new Set(['LLC', 'LIMITED', 'LTD', 'CO', 'PVT', 'L', 'C']);
  const FIX = { TRADIN: 'TRADING' };
  const nkey = (s) => String(s || '').toUpperCase().replace(/&/g, ' AND ').replace(/\(VAT\)/g, ' ').trim().replace(/\s*-\s*D\d?\s*$/, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).map((t) => FIX[t] || t).join(' ').split(' ').filter((t) => t && !DROP.has(t)).join(' ');
  // a branch ("X Br of Y") is the same legal entity (same TRN) as Y
  const ekey = (s) => { const k = nkey(s); const m = k.match(/\bBR OF (.+)$/); return m ? m[1] : k; };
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
    logo: SV('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 14l2 2 4-4"/>', 2),
  };
  const CH = { VAT: 'VAT invoices', BL: 'BL invoices (export)', HK: 'HK to HK' };
  const CHS = ['VAT', 'BL', 'HK'];
  const REG = ['UAE', 'HK', 'Other', 'Unknown'];
  const ROLE = { B: 'Buyer', S: 'Supplier' };

  // ================================================================ files
  async function readSheets(file) {
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true, dense: true });
    const out = {}; wb.SheetNames.forEach((n) => { out[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null, blankrows: false }); });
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
  function exportXlsx(name, sheets) {
    const wb = XLSX.utils.book_new();
    sheets.forEach(([title, header, rows]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([header, ...rows]), title.slice(0, 31)));
    XLSX.writeFile(wb, `${name} ${TODAY}.xlsx`);
  }
  function findCompany(text) {
    const k = ekey(text); if (!k) return null;
    return state.groupCos.find((c) => ekey(c.name) === k) || state.groupCos.find((c) => k.length >= 6 && (ekey(c.name).startsWith(k) || k.startsWith(ekey(c.name))));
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
    flagCache = { list, byRow, byCo, use };
    return flagCache;
  }
  const invalidate = () => { flagCache = null; };

  // ================================================================ 2. projection
  const QS = ['Q1', 'Q2', 'Q3', 'Q4'];
  function pc(coId) {
    const P = state.projection27.cos;
    if (!P[coId]) P[coId] = { a2025: null, a2026: null, pct: null, base: { Q1: {}, Q2: {}, Q3: {}, Q4: {} } };
    return P[coId];
  }
  const pcRead = (coId) => state.projection27.cos[coId] || { base: {} };
  const pctFor = (coId) => { const p = pcRead(coId).pct; return p == null || p === '' ? (+state.projection27.pct || 0) : +p; };
  const baseQ = (coId, q, ch) => +(((pcRead(coId).base || {})[q] || {})[ch] || 0);
  const projQ = (coId, q, ch) => baseQ(coId, q, ch) * (1 + pctFor(coId) / 100);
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
  function eligible(coId, ch) {
    const rows = state.partyMap.filter((m) => m.co === coId && m.party);
    const both = new Set(rows.filter((m) => m.role === 'B').map((m) => ekey(m.party)).filter((k) => rows.some((x) => x.role === 'S' && ekey(x.party) === k)));
    const get = (role, regs) => [...new Map(rows.filter((m) => m.role === role && regs.includes(m.region) && !both.has(ekey(m.party))).map((m) => [ekey(m.party), m.party])).values()];
    if (ch === 'VAT') return { buyers: get('B', ['UAE']), suppliers: get('S', ['UAE']) };
    if (ch === 'BL') { let b = get('B', ['Other']); b = b.concat(get('B', ['HK'])); return { buyers: b, suppliers: get('S', ['UAE']) }; }
    return { buyers: get('B', ['HK']), suppliers: get('S', ['HK']) };
  }
  function businessDays(a, b) {
    const out = []; let d = a;
    while (d <= b) { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); if (!state.plannerSettings.weekend.includes(wd)) out.push(d); d = addDays(d, 1); }
    return out;
  }
  function productsFor(coId) { return state.productList.filter((p) => p.co === coId || !p.co); }
  function pickProduct(coId, hint, notId) {
    const ps = productsFor(coId).filter((p) => +p.rate > 0); if (!ps.length) return null;
    const toks = String(hint || '').toUpperCase().split(/[^A-Z]+/).filter((t) => t.length >= 4 && t !== 'OPEN');
    let c = toks.length ? ps.filter((p) => toks.some((t) => (p.name + ' ' + (p.category || '')).toUpperCase().includes(t))) : [];
    if (!c.length) c = ps;
    const c2 = c.filter((p) => p.id !== notId);
    return pick(c2.length ? c2 : c);
  }
  // set the amounts of an invoice from net (keeps qty × rate when a product is set)
  function priceInvoice(inv, targetNet) {
    const p = state.productList.find((x) => x.id === inv.productId);
    if (targetNet != null) {
      if (p && +p.rate > 0) { inv.rate = +p.rate; inv.qty = Math.max(1, Math.round(targetNet / inv.rate)); inv.product = p.name; inv.unit = p.unit || ''; }
      else { inv.qty = null; inv.rate = null; inv.net = Math.round(targetNet); }
    }
    if (inv.qty != null && inv.rate != null && inv.qty !== '' && inv.rate !== '') inv.net = r2(+inv.qty * +inv.rate);
    inv.vat = inv.channel === 'VAT' ? r2(inv.net * state.plannerSettings.vatRate) : 0;
    inv.gross = r2(inv.net + inv.vat);
    const srow = inv.supplier ? mapRow(inv.co, 'S', inv.supplier) : null;
    inv.costNet = r2(inv.net * (1 - (+state.plannerSettings.margin || 0)));
    inv.costVat = srow && srow.region === 'UAE' ? r2(inv.costNet * state.plannerSettings.vatRate) : 0;
    inv.costGross = r2(inv.costNet + inv.costVat);
    return inv;
  }
  function creditFor(coId, role, party) { const m = party ? mapRow(coId, role, party) : null; const d = m && num(m.creditDays); return d != null ? d : role === 'B' ? +state.plannerSettings.saleCredit : +state.plannerSettings.purchaseCredit; }
  function useCount(coId, ch, range, field) {
    const c = new Map(); state.invPlan.forEach((i) => { if (i.co === coId && i.channel === ch && inRange(i.date, range) && i[field]) c.set(ekey(i[field]), (c.get(ekey(i[field])) || 0) + 1); }); return c;
  }
  function planRange(p) { const r = periodRange(p); return [r[0] < TODAY && TODAY <= r[1] ? TODAY : r[0], r[1]]; }
  // propose invoices to close the gap between the projection and what is already raised or proposed
  function suggest(coId, ch, p) {
    const range = periodRange(p), target = projFor(coId, ch, p);
    const have = state.invPlan.filter((i) => i.co === coId && i.channel === ch && inRange(i.date, range)).reduce((s, i) => s + (+i.net || 0), 0);
    const gap = target - have;
    if (gap <= 1) return { n: 0, why: target ? 'already covered' : 'no projection' };
    const el = eligible(coId, ch);
    if (!el.buyers.length) return { n: 0, why: `no ${ch === 'VAT' ? 'UAE' : ch === 'BL' ? 'overseas' : 'HK'} buyers in the mapping` };
    const avg = +state.plannerSettings.avgInvoice[ch] || 500000, n = Math.max(1, Math.round(gap / avg)), sp = +state.plannerSettings.spread || 0;
    const w = Array.from({ length: n }, () => 1 - sp + Math.random() * 2 * sp), ws = w.reduce((a, b) => a + b, 0);
    const bu = useCount(coId, ch, range, 'buyer'), su = useCount(coId, ch, range, 'supplier');
    const buyers = [...el.buyers].sort((a, b) => (bu.get(ekey(a)) || 0) - (bu.get(ekey(b)) || 0) || Math.random() - 0.5);
    const sups = [...el.suppliers].sort((a, b) => (su.get(ekey(a)) || 0) - (su.get(ekey(b)) || 0) || Math.random() - 0.5);
    const days = businessDays(...planRange(p)); if (!days.length) return { n: 0, why: 'no business days left in the period' };
    let left = gap;
    for (let i = 0; i < n; i++) {
      const buyer = buyers[i % buyers.length], supplier = sups.length ? sups[i % sups.length] : '';
      const brow = mapRow(coId, 'B', buyer), prod = pickProduct(coId, brow && brow.product);
      const inv = { id: uid(), co: coId, channel: ch, status: 'suggested', date: days[Math.min(days.length - 1, Math.floor(((i + 0.5) * days.length) / n))], invNo: '', buyer, supplier,
        productId: prod ? prod.id : '', product: prod ? prod.name : (brow && brow.product) || '', unit: prod ? prod.unit : '', qty: null, rate: null, net: 0,
        creditDays: creditFor(coId, 'B', buyer), purchaseCredit: creditFor(coId, 'S', supplier), note: '' };
      priceInvoice(inv, i === n - 1 ? left : (gap * w[i]) / ws);
      left -= inv.net;
      state.invPlan.push(inv);
    }
    return { n };
  }
  // pick another buyer, supplier, product and date for a suggested invoice; the amount stays about the same
  function reshuffle(inv, p) {
    const el = eligible(inv.co, inv.channel), range = periodRange(p && p !== 'Y' ? p : 'Q' + Math.ceil(+inv.date.slice(5, 7) / 3));
    const bu = useCount(inv.co, inv.channel, range, 'buyer');
    const ob = el.buyers.filter((b) => ekey(b) !== ekey(inv.buyer));
    if (ob.length) { const min = Math.min(...ob.map((b) => bu.get(ekey(b)) || 0)); inv.buyer = pick(ob.filter((b) => (bu.get(ekey(b)) || 0) <= min + 1)); }
    const os = el.suppliers.filter((s) => ekey(s) !== ekey(inv.supplier)); if (os.length) inv.supplier = pick(os);
    const days = businessDays(...[range[0] < TODAY && TODAY <= range[1] ? TODAY : range[0], range[1]]); if (days.length) inv.date = pick(days);
    const brow = mapRow(inv.co, 'B', inv.buyer), prod = pickProduct(inv.co, brow && brow.product, inv.productId);
    const net = +inv.net;
    if (prod) { inv.productId = prod.id; inv.product = prod.name; inv.unit = prod.unit || ''; } else if (brow && brow.product && !inv.productId) inv.product = brow.product;
    inv.creditDays = creditFor(inv.co, 'B', inv.buyer); inv.purchaseCredit = creditFor(inv.co, 'S', inv.supplier);
    priceInvoice(inv, net);
  }
  function settledOf(invId, side) { return state.bankSettled.filter((s) => s.invId === invId && s.side === side).reduce((a, s) => a + (+s.amount || 0), 0); }

  // ================================================================ UI state
  const ui = { tab: 'mapping', co: null, mapView: 'company', unlocked: {}, showFlags: false, projCo: null, period: 'Q1', ch: 'VAT', invCo: '', recFilter: 'open', bank: null, armed: null, showSettled: false };
  const TABS = [['mapping', 'Buyer–supplier mapping', 'map'], ['projection', 'Projection', 'chart'], ['invoices', 'Invoice planning', 'doc'], ['recon', 'Reconciliation & credit', 'bank']];
  const arm = (key) => { if (ui.armed === key) { ui.armed = null; return true; } ui.armed = key; render(); toast('Click again to confirm.'); setTimeout(() => { if (ui.armed === key) { ui.armed = null; render(); } }, 4000); return false; };

  function render() {
    invalidate();
    const f = flags(), errs = f.list.filter((x) => x.lvl === 'err').length + f.list.filter((x) => x.lvl === 'warn').length;
    const rem = reminders().filter((r) => r.balance > 0.5 && r.days <= 7).length;
    const badge = { mapping: errs ? `<span class="cnt bad">${errs}</span>` : '', recon: rem ? `<span class="cnt bad">${rem}</span>` : '', invoices: (() => { const n = state.invPlan.filter((i) => i.status === 'suggested').length; return n ? `<span class="cnt">${n}</span>` : ''; })() };
    $('#nav').innerHTML = TABS.map(([k, l, ic]) => `<button data-tab="${k}" class="${ui.tab === k ? 'on' : ''}">${I[ic]}<span class="l">${l}</span>${badge[k] || ''}</button>`).join('');
    const nConf = state.invPlan.filter((i) => i.status === 'confirmed').length;
    $('#sidefoot').innerHTML = `${state.groupCos.length} companies, ${state.partyMap.length} mapping rows<br>${nConf} invoices confirmed<br><br>` +
      (Store.mode === 'server' ? `Signed in as <b>${esc(Store.user)}</b> &nbsp;<span id="save-status" style="${saveStatus[1] ? 'color:var(--bad)' : ''}">${saveStatus[0]}</span><br><a href="/account">Account</a>${Store.admin ? ' &nbsp; <a href="/users">Users</a>' : ''} &nbsp; <a href="#" data-act="logout">Log out</a>`
        : 'Data stays in this browser.<br><a href="#" data-act="backup">Download backup</a> &nbsp; <a href="#" data-act="restore">Restore</a>');
    const v = $('#view');
    if (ui.tab === 'mapping') { $('#top').innerHTML = topBar('Buyer–supplier mapping'); v.innerHTML = viewMapping(); }
    else if (ui.tab === 'projection') { $('#top').innerHTML = topBar('Projection'); v.innerHTML = viewProjection(); }
    else if (ui.tab === 'invoices') { $('#top').innerHTML = topBar('Invoice planning', true); v.innerHTML = viewInvoices(); }
    else { $('#top').innerHTML = topBar('Reconciliation & credit', true); v.innerHTML = viewRecon(); }
    requestAnimationFrame(() => $$('.rings circle[data-off]').forEach((c) => (c.style.strokeDashoffset = c.dataset.off)));
  }
  window.addEventListener('scroll', () => $('#top').classList.toggle('scrolled', window.scrollY > 4), { passive: true });
  function periodOpts() {
    const ps = ['Y', ...QS, ...Array.from({ length: 12 }, (_, i) => 'M' + String(i + 1).padStart(2, '0'))];
    return ps.map((p) => `<option value="${p}" ${ui.period === p ? 'selected' : ''}>${periodLabel(p)}</option>`).join('');
  }
  function coOpts(sel, blank) { return (blank != null ? `<option value="">${esc(blank)}</option>` : '') + state.groupCos.map((c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join(''); }
  function topBar(title, withPeriod) {
    return `<h1>${title}</h1>` + (withPeriod ? `<select data-ui="invCo" aria-label="Company">${coOpts(ui.invCo, 'All companies')}</select><select data-ui="period" aria-label="Period">${periodOpts()}</select>` : '');
  }
  const empty = (h, p, btn) => `<div class="card empty">${I.doc.replace('<svg', '<svg class="big"')}<h3>${h}</h3><p>${p}</p>${btn || ''}</div>`;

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
          <td><input data-m="party" value="${esc(m.party)}" list="parties" ${dis}>${fl.map((x) => `<span class="flag ${x.lvl}">${esc(x.msg)}</span>`).join('')}${isGroup(m.party) ? '<span class="flag info">group company</span>' : ''}</td>
          <td><input data-m="product" value="${esc(m.product)}" ${dis}></td><td><input data-m="contact" value="${esc(m.contact)}" ${dis}></td>
          <td><input type="number" data-m="creditDays" value="${esc(m.creditDays)}" placeholder="${role === 'B' ? state.plannerSettings.saleCredit : state.plannerSettings.purchaseCredit}" ${dis} style="width:80px;min-width:70px"></td>
          <td class="small muted wrap">${esc(m.basis || '')}</td><td>${locked ? '' : `<button class="btn icon danger" data-act="del-row" title="Remove row">${I.x}</button>`}</td></tr>`;
      });
    });
    h += `</tbody></table></div></div>` + productsCard(c) + `</div></div>`;
    return h;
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
    const ps = state.productList.filter((p) => p.co === c.id);
    return `<div class="card"><div class="card-head"><div><h2>Products & rates</h2><p class="sub">Used to build suggested invoices (quantity × rate). Load a list for all companies with "Load product list" (columns: Company, Product, Unit, Rate).</p></div><button class="btn sm" data-act="add-prod">${I.plus}Product</button></div>
      <div class="tw"><table><thead><tr><th>Product</th><th>Category</th><th>Unit</th><th class="num">Rate (AED, excl. VAT)</th><th></th></tr></thead><tbody>${ps.map((p) => `<tr data-pid="${p.id}"><td><input data-p="name" value="${esc(p.name)}"></td><td><input data-p="category" value="${esc(p.category)}"></td><td><input data-p="unit" value="${esc(p.unit)}" style="width:80px"></td><td><input type="number" step="0.01" data-p="rate" value="${esc(p.rate)}"></td><td><button class="btn icon danger" data-act="del-prod" title="Remove product">${I.x}</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No products yet. Invoices are suggested by amount only.</td></tr>'}</tbody></table></div></div>`;
  }

  // ---------------------------------------------------------------- view: projection
  function viewProjection() {
    if (!state.groupCos.length) return empty('No companies yet', 'Load the mapping workbook first (Buyer–supplier mapping tab).');
    const y = state.plannerSettings.year, by = y - 1;
    let h = `<div class="card"><div class="card-head"><div><h2>How the ${y} projection is built</h2><p class="sub">Projected ${y} = the ${by} VAT file figure for the same quarter × (1 + % change). VAT = standard-rated sales (VAT 201 box 1), BL = zero-rated exports (box 4), HK-HK = sales outside UAE VAT (fill from the audit gap if not filed).</p></div>
      <div class="row"><label class="field">Plan year<input type="number" data-s="year" value="${y}" style="width:90px"></label><label class="field">% change on VAT file (all companies)<input type="number" step="0.1" data-proj="pct" value="${esc(state.projection27.pct)}" style="width:110px"></label>
      <button class="btn" data-act="vat-template">VAT file template</button><button class="btn" data-act="import-vat">Load VAT file</button></div></div></div>`;
    const tot = { a25: 0, a26: 0, b: [0, 0, 0], p: [0, 0, 0] };
    h += `<div class="card"><h2>Company summary</h2><p class="sub">Click a company to enter its quarters. Leave "% change" blank to use the all-companies figure. "Check" compares the ${by} VAT file total with the ${by} audited figure.</p><div class="tw"><table><thead><tr><th>Company</th><th class="num">Audit ${by - 1}</th><th class="num">Audit ${by}</th><th class="num">YoY</th><th class="num">VAT file ${by}: VAT</th><th class="num">BL</th><th class="num">HK-HK</th><th class="num">Total</th><th class="num">% change</th><th class="num">Projected ${y}: VAT</th><th class="num">BL</th><th class="num">HK-HK</th><th class="num">Total</th><th>Check</th></tr></thead><tbody>`;
    state.groupCos.forEach((c) => {
      const P = pcRead(c.id), b = CHS.map((ch) => QS.reduce((s, q) => s + baseQ(c.id, q, ch), 0)), p = CHS.map((ch) => QS.reduce((s, q) => s + projQ(c.id, q, ch), 0));
      const bt = b[0] + b[1] + b[2], pt = p[0] + p[1] + p[2], yoy = P.a2025 && P.a2026 ? P.a2026 / P.a2025 - 1 : null;
      const diff = P.a2026 && bt ? bt / P.a2026 - 1 : null;
      tot.a25 += +P.a2025 || 0; tot.a26 += +P.a2026 || 0; b.forEach((v, i) => { tot.b[i] += v; tot.p[i] += p[i]; });
      h += `<tr class="${ui.projCo === c.id ? 'qrow' : ''}" data-cid="${c.id}"><td><a href="#" data-ui-set="projCo=${c.id}">${esc(c.name)}</a></td>
        <td><input type="number" data-pc="a2025" value="${esc(P.a2025)}"></td><td><input type="number" data-pc="a2026" value="${esc(P.a2026)}"></td><td class="num">${pct(yoy)}</td>
        ${b.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num"><b>${fmt(bt)}</b></td>
        <td><input type="number" step="0.1" data-pc="pct" value="${esc(P.pct)}" placeholder="${esc(state.projection27.pct || 0)}" style="width:80px;min-width:70px"></td>
        ${p.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num"><b>${fmt(pt)}</b></td>
        <td>${!bt ? '<span class="badge b-warn">No VAT file</span>' : diff == null ? '<span class="badge b-n">No audit</span>' : Math.abs(diff) <= 0.01 ? '<span class="badge b-good">Matches audit</span>' : `<span class="badge b-warn">${diff > 0 ? '+' : ''}${pct(diff)} vs audit</span>`}</td></tr>`;
    });
    h += `<tr class="tot"><td>Total</td><td class="num">${fmt(tot.a25)}</td><td class="num">${fmt(tot.a26)}</td><td class="num">${pct(tot.a25 ? tot.a26 / tot.a25 - 1 : null)}</td>${tot.b.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num">${fmt(tot.b[0] + tot.b[1] + tot.b[2])}</td><td></td>${tot.p.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num">${fmt(tot.p[0] + tot.p[1] + tot.p[2])}</td><td></td></tr></tbody></table></div></div>`;
    if (ui.projCo && coById(ui.projCo)) {
      const c = coById(ui.projCo), P = pcRead(c.id), k = 1 + pctFor(c.id) / 100;
      h += `<div class="card"><div class="card-head"><div><h2>${esc(c.name)} – quarters</h2><p class="sub">${by} VAT file figures (net of VAT). % change used: ${fmt(pctFor(c.id), 1)}%.</p></div><button class="btn sm" data-act="fill-hk">Fill HK-HK from audit gap</button></div>
        <div class="tw"><table><thead><tr><th>Quarter</th><th class="num">${by} VAT (box 1)</th><th class="num">${by} BL export (box 4)</th><th class="num">${by} HK-HK</th><th class="num">${by} total</th><th class="num">${y} VAT</th><th class="num">${y} BL</th><th class="num">${y} HK-HK</th><th class="num">${y} total</th></tr></thead><tbody>
        ${QS.map((q) => { const bq = (P.base || {})[q] || {}; const t = CHS.reduce((s, ch) => s + (+bq[ch] || 0), 0); return `<tr data-q="${q}"><td>${q}</td>${CHS.map((ch) => `<td><input type="number" data-base="${ch}" value="${esc(bq[ch])}"></td>`).join('')}<td class="num">${fmt(t)}</td>${CHS.map((ch) => `<td class="num">${fmt((+bq[ch] || 0) * k)}</td>`).join('')}<td class="num"><b>${fmt(t * k)}</b></td></tr>`; }).join('')}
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
  function viewInvoices() {
    if (!state.groupCos.length) return empty('No companies yet', 'Load the mapping workbook first.');
    const range = periodRange(ui.period), cos = scopeCos().map((c) => c.id), all = !ui.invCo;
    const inv = state.invPlan.filter((i) => cos.includes(i.co) && inRange(i.date, range));
    let h = totalsCard();
    h += `<div class="seg lg">${CHS.map((ch) => `<button data-ui-set="ch=${ch}" class="${ui.ch === ch ? 'on' : ''}">${CH[ch]}<span class="cnt">${inv.filter((i) => i.channel === ch).length}</span></button>`).join('')}</div>`;
    const list = inv.filter((i) => i.channel === ui.ch).sort((a, b) => a.date.localeCompare(b.date) || coName(a.co).localeCompare(coName(b.co)));
    const nS = list.filter((i) => i.status === 'suggested').length;
    h += `<div class="card"><div class="card-head"><div><h2>${CH[ui.ch]}</h2><p class="sub">${ui.ch === 'VAT' ? 'Sales to UAE buyers with 5% VAT; supply from UAE suppliers.' : ui.ch === 'BL' ? 'Zero-rated exports with a bill of lading to overseas buyers; supply from UAE suppliers.' : 'Hong Kong buyer and Hong Kong supplier; outside UAE VAT.'} Buyers and suppliers come from the mapping only. The shuffle button picks another buyer, supplier, product and date for one invoice.</p></div>
      <div class="actions"><button class="btn pri" data-act="suggest">Suggest invoices${all ? ' (all companies)' : ''}</button>
      <button class="btn" data-act="reshuffle-all" ${nS ? '' : 'disabled'}>${I.shuffle}Reshuffle all</button>
      <button class="btn ${ui.armed === 'confirm-all' ? 'pri arm' : ''}" data-act="confirm-all" ${nS ? '' : 'disabled'}>${I.check}${ui.armed === 'confirm-all' ? 'Click again to confirm all' : 'Confirm all'}</button>
      <button class="btn danger ${ui.armed === 'clear-sugg' ? 'arm' : ''}" data-act="clear-sugg" ${nS ? '' : 'disabled'}>Clear suggested</button>
      <button class="btn" data-act="add-inv" ${all ? 'disabled title="Pick one company first"' : ''}>${I.plus}Invoice</button><button class="btn" data-act="export-inv">${I.up}Export</button></div></div>
      <div class="tw"><table class="inv"><thead><tr><th>Status</th><th>Date</th><th>Invoice no.</th>${all ? '<th>Company</th>' : ''}<th>Buyer</th><th>Supplier (source)</th><th>Product</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th><th class="num">Credit days</th><th>Collect by</th><th></th></tr></thead><tbody>`;
    if (!list.length) h += `<tr><td colspan="15" class="empty">No ${CH[ui.ch]} in this period yet. Click <b>Suggest invoices</b> to plan them from the projection and the mapping.</td></tr>`;
    list.forEach((i) => {
      const s = i.status === 'suggested', el = eligible(i.co, i.channel), d = s ? '' : 'disabled';
      const sel = (f, opts) => `<select data-i="${f}" ${d}>${(opts.some((o) => ekey(o) === ekey(i[f])) || !i[f] ? opts : [i[f], ...opts]).map((o) => `<option ${ekey(o) === ekey(i[f]) ? 'selected' : ''}>${esc(o)}</option>`).join('')}${f === 'supplier' ? `<option value="" ${i[f] ? '' : 'selected'}>–</option>` : ''}</select>`;
      const ps = productsFor(i.co);
      const prod = ps.length ? `<select data-i="productId" ${d}><option value="">${esc(i.productId ? '–' : i.product || '–')}</option>${ps.map((p) => `<option value="${p.id}" ${p.id === i.productId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : `<input data-i="product" value="${esc(i.product)}" ${d}>`;
      h += `<tr class="${s ? 'sugg' : 'conf'}" data-iid="${i.id}"><td>${s ? '<span class="badge b-warn">Suggested</span>' : `<span class="badge b-good">${I.check}Confirmed</span>`}</td>
        <td><input type="date" data-i="date" value="${i.date}" ${d} style="width:130px"></td><td><input data-i="invNo" value="${esc(i.invNo)}" placeholder="${s ? 'on confirm' : ''}" ${d} style="width:110px;min-width:90px"></td>
        ${all ? `<td class="small">${esc(short(coName(i.co)))}</td>` : ''}<td>${sel('buyer', el.buyers)}</td><td>${sel('supplier', el.suppliers)}</td><td>${prod}</td>
        <td><input type="number" data-i="qty" value="${esc(i.qty)}" ${d} style="width:90px"></td><td><input type="number" step="0.01" data-i="rate" value="${esc(i.rate)}" ${d} style="width:90px"></td>
        <td>${i.qty != null && i.rate != null && i.rate !== '' ? `<span class="num">${fmt(i.net, 2)}</span>` : `<input type="number" data-i="net" value="${esc(i.net)}" ${d}>`}</td><td class="num">${fmt(i.vat, 2)}</td><td class="num">${fmt(i.gross, 2)}</td>
        <td><input type="number" data-i="creditDays" value="${esc(i.creditDays)}" ${d} style="width:70px;min-width:60px"></td><td class="small">${dLabel(addDays(i.date, i.creditDays))}</td>
        <td class="actions">${s ? `<button class="btn icon" data-act="reshuffle" title="Reshuffle: another buyer, supplier, product and date">${I.shuffle}</button><button class="btn icon pri" data-act="confirm" title="Confirm invoice">${I.check}</button><button class="btn icon danger" data-act="del-inv" title="Remove">${I.x}</button>` : `<button class="btn sm" data-act="unconfirm" title="Back to suggested">Undo</button>`}</td></tr>`;
    });
    const sum = (f, pr) => list.filter(pr).reduce((a, i) => a + (+i[f] || 0), 0);
    if (list.length) h += `<tr class="tot"><td colspan="${all ? 9 : 8}">Total <span class="muted" style="font-weight:400">&nbsp; confirmed ${fmt(sum('net', (i) => i.status === 'confirmed'))}, suggested ${fmt(sum('net', (i) => i.status === 'suggested'))}</span></td><td class="num">${fmt(sum('net', () => 1))}</td><td class="num">${fmt(sum('vat', () => 1))}</td><td class="num">${fmt(sum('gross', () => 1))}</td><td colspan="3"></td></tr>`;
    h += `</tbody></table></div></div>`;
    h += `<div class="card"><h2>Planning settings</h2><div class="row">
      ${CHS.map((ch) => `<label class="field">Typical ${ch === 'HK' ? 'HK-HK' : ch} invoice (AED)<input type="number" data-avg="${ch}" value="${state.plannerSettings.avgInvoice[ch]}"></label>`).join('')}
      <label class="field">Size variation ±%<input type="number" data-s="spread" data-pct="1" value="${Math.round(state.plannerSettings.spread * 100)}" style="width:80px"></label>
      <label class="field">GP margin % (supplier cost)<input type="number" step="0.1" data-s="margin" data-pct="1" value="${r2(state.plannerSettings.margin * 100)}" style="width:90px"></label>
      <label class="field">Default credit days – sales<input type="number" data-s="saleCredit" value="${state.plannerSettings.saleCredit}" style="width:90px"></label>
      <label class="field">– purchases<input type="number" data-s="purchaseCredit" value="${state.plannerSettings.purchaseCredit}" style="width:90px"></label></div></div>`;
    return h;
  }

  // ---------------------------------------------------------------- view: reconciliation & credit
  function reminders() {
    const out = [];
    state.invPlan.forEach((i) => {
      if (i.status !== 'confirmed') return;
      const got = settledOf(i.id, 'collect'), due = addDays(i.date, i.creditDays || 0);
      out.push({ inv: i, side: 'collect', party: i.buyer, due, days: daysBetween(TODAY, due), amount: +i.gross || 0, settled: got, balance: r2((+i.gross || 0) - got) });
      if (i.supplier) { const paid = settledOf(i.id, 'pay'), pdue = addDays(i.date, i.purchaseCredit || 0); out.push({ inv: i, side: 'pay', party: i.supplier, due: pdue, days: daysBetween(TODAY, pdue), amount: +i.costGross || 0, settled: paid, balance: r2((+i.costGross || 0) - paid) }); }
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
      const col = inv.reduce((s, i) => s + settledOf(i.id, 'collect'), 0), od = inv.filter((i) => addDays(i.date, i.creditDays || 0) < TODAY).reduce((s, i) => s + Math.max(0, (+i.gross || 0) - settledOf(i.id, 'collect')), 0);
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
    h += `<div class="card"><div class="card-head"><div><h2>Credit period reminders</h2><p class="sub">Collect by = invoice date + the buyer's credit days. Pay by = invoice date + the supplier's credit days (purchase = net × (1 − GP margin), with VAT for UAE suppliers). Today: ${dLabel(TODAY)}.</p></div>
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
      const tt = findTable(sh[gc], { co: ['group company'], tin: opt(['tin', 'trn']), rev: opt(['revenue 2025']) });
      if (tt) tt.body.forEach((r) => { const c = cos.get(ekey(r[tt.idx.co])); if (!c) return; if (tt.idx.tin >= 0 && r[tt.idx.tin]) { c.tin = String(r[tt.idx.tin]); tins++; } if (tt.idx.rev >= 0 && num(r[tt.idx.rev]) != null) { const P = pc(c.id); if (P.a2025 == null) { P.a2025 = num(r[tt.idx.rev]); revs++; } } });
    }
    const touched = new Set(rows.map((r) => r.co));
    state.groupCos = [...cos.values()].sort((a, b) => a.name.localeCompare(b.name));
    state.partyMap = state.partyMap.filter((m) => !touched.has(m.co)).concat(rows);
    ui.co = null; save(); render();
    toast(`Loaded ${rows.length} mapping rows for ${touched.size} companies${tins ? `, ${tins} TINs` : ''}${revs ? `, ${revs} revenue 2025 figures (Projection tab)` : ''}.`);
  }
  async function importProducts() {
    const file = await pickFile('.xlsx,.xls,.csv'); if (!file) return;
    const sh = await readSheets(file); let n = 0, miss = new Set();
    Object.values(sh).forEach((rows) => {
      const t = findTable(rows, { co: opt(['company', 'group company']), name: ['product', 'item', 'description'], cat: opt(['category']), unit: opt(['unit', 'uom']), rate: ['rate', 'price', 'unit price'] }); if (!t) return;
      t.body.forEach((r) => {
        const name = String(r[t.idx.name] || '').trim(), rate = num(r[t.idx.rate]); if (!name || rate == null) return;
        let co = '';
        if (t.idx.co >= 0 && r[t.idx.co]) { const c = findCompany(r[t.idx.co]); if (!c) { miss.add(String(r[t.idx.co])); return; } co = c.id; }
        const ex = state.productList.find((p) => p.co === co && p.name.toLowerCase() === name.toLowerCase());
        const p = ex || { id: uid(), co, name }; p.rate = rate; p.unit = t.idx.unit >= 0 ? String(r[t.idx.unit] || '') : p.unit || ''; p.category = t.idx.cat >= 0 ? String(r[t.idx.cat] || '') : p.category || '';
        if (!ex) state.productList.push(p); n++;
      });
    });
    save(); render(); toast(`${n} products loaded.${miss.size ? ' Company not found: ' + [...miss].slice(0, 4).join(', ') : ''}`);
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
    const toks = (s) => nkey(s).split(' ').filter((x) => x.length >= 4 && !['GENERAL', 'TRADING', 'INTERNATIONAL', 'GLOBAL'].includes(x));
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

  // ================================================================ events
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab],[data-act],[data-ui-set]'); if (!t) return;
    if (t.tagName === 'A') e.preventDefault();
    if (t.dataset.tab) { ui.tab = t.dataset.tab; ui.armed = null; render(); window.scrollTo(0, 0); return; }
    if (t.dataset.uiSet) { t.dataset.uiSet.split('|').forEach((kv) => { const [k, v] = kv.split('='); ui[k] = v; }); render(); return; }
    const act = t.dataset.act, tr = t.closest('tr');
    const inv = tr && tr.dataset.iid ? state.invPlan.find((i) => i.id === tr.dataset.iid) : null;
    const A = {
      logout() { const f = document.createElement('form'); f.method = 'post'; f.action = '/logout'; f.innerHTML = `<input type="hidden" name="_csrf" value="${esc(Store.csrf)}">`; document.body.appendChild(f); f.submit(); },
      backup() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(state)], { type: 'application/json' })); a.download = `einvoicing-planner-backup ${TODAY}.json`; a.click(); },
      async restore() { const f = await pickFile('.json'); if (!f) return; try { state = JSON.parse(await f.text()); fixState(); save(); render(); toast('Backup restored.'); } catch (x) { toast('Not a backup file.'); } },
      'import-map': importMapping, 'import-products': importProducts, 'import-vat': importVat, 'vat-template': vatTemplate, 'import-bank': importBank,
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
      'reshuffle-all'() { visibleSugg().forEach((i) => reshuffle(i, ui.period)); save(); render(); toast('Suggestions reshuffled.'); },
      'confirm-all'() { const l = visibleSugg(); if (!arm('confirm-all')) return; l.forEach((i) => (i.status = 'confirmed')); save(); render(); toast(`${l.length} invoices confirmed.`); },
      'clear-sugg'() { if (!arm('clear-sugg')) return; const ids = new Set(visibleSugg().map((i) => i.id)); state.invPlan = state.invPlan.filter((i) => !ids.has(i.id)); save(); render(); },
      confirm() { inv.status = 'confirmed'; save(); render(); },
      unconfirm() { if (state.bankSettled.some((s) => s.invId === inv.id)) { toast('This invoice has bank settlements; remove them first (Reconciliation tab).'); return; } inv.status = 'suggested'; save(); render(); },
      'del-inv'() { state.invPlan = state.invPlan.filter((i) => i !== inv); save(); render(); },
      'add-inv'() {
        const el = eligible(ui.invCo, ui.ch), r = planRange(ui.period), d = businessDays(r[0], r[1])[0] || r[0];
        const i = { id: uid(), co: ui.invCo, channel: ui.ch, status: 'suggested', date: d, invNo: '', buyer: el.buyers[0] || '', supplier: el.suppliers[0] || '', productId: '', product: '', qty: null, rate: null, net: 0, creditDays: creditFor(ui.invCo, 'B', el.buyers[0]), purchaseCredit: creditFor(ui.invCo, 'S', el.suppliers[0]), note: '' };
        state.invPlan.push(priceInvoice(i)); save(); render();
      },
      'export-inv'() {
        const range = periodRange(ui.period), cos = new Set(scopeCos().map((c) => c.id));
        const l = state.invPlan.filter((i) => cos.has(i.co) && inRange(i.date, range)).sort((a, b) => a.channel.localeCompare(b.channel) || a.date.localeCompare(b.date));
        exportXlsx(`Invoice plan ${periodLabel(ui.period)}`, [['Invoices', ['Status', 'Channel', 'Date', 'Invoice no', 'Company', 'Buyer', 'Supplier', 'Product', 'Unit', 'Qty', 'Rate', 'Net', 'VAT', 'Gross', 'Credit days', 'Collect by', 'Purchase net', 'Purchase gross', 'Pay by'],
          l.map((i) => [i.status, CH[i.channel], i.date, i.invNo, coName(i.co), i.buyer, i.supplier, i.product, i.unit, i.qty, i.rate, i.net, i.vat, i.gross, i.creditDays, addDays(i.date, i.creditDays), i.costNet, i.costGross, i.supplier ? addDays(i.date, i.purchaseCredit) : ''])]]);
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
    if (d.ui) { ui[d.ui] = t.value; ui.bank = null; render(); return; }
    if (d.bank != null) { ui.bank.lines[+d.bank].ok = t.checked; return; }
    if (d.m) { const m = state.partyMap.find((x) => x.id === tr.dataset.id); m[d.m] = d.m === 'creditDays' ? num(t.value) : t.value.trim(); if (d.m === 'region' && !m.country) m.country = t.value === 'UAE' ? 'UAE' : t.value === 'HK' ? 'Hong Kong' : ''; save(); render(); return; }
    if (d.p) { const p = state.productList.find((x) => x.id === tr.dataset.pid); p[d.p] = d.p === 'rate' ? num(t.value) : t.value; save(); return; }
    if (d.s) { let v = num(t.value); if (v == null) return; if (d.pct) v = v / 100; state.plannerSettings[d.s] = d.s === 'year' ? Math.round(v) : v; save(); render(); return; }
    if (d.avg) { const v = num(t.value); if (v > 0) { state.plannerSettings.avgInvoice[d.avg] = v; save(); } return; }
    if (d.proj) { state.projection27.pct = num(t.value) || 0; save(); render(); return; }
    if (d.pc) { const P = pc(tr.dataset.cid); P[d.pc] = num(t.value); save(); render(); return; }
    if (d.base) { const P = pc(ui.projCo), q = tr.dataset.q; P.base[q] = P.base[q] || {}; P.base[q][d.base] = num(t.value) || 0; save(); render(); return; }
    if (d.i) {
      const inv = state.invPlan.find((x) => x.id === tr.dataset.iid); const f = d.i;
      if (f === 'productId') { const p = state.productList.find((x) => x.id === t.value); inv.productId = t.value; if (p) { inv.product = p.name; inv.unit = p.unit || ''; priceInvoice(inv, +inv.net || 0); } }
      else if (f === 'qty' || f === 'rate' || f === 'net' || f === 'creditDays') { inv[f] = num(t.value); priceInvoice(inv); }
      else { inv[f] = t.value; if (f === 'buyer') inv.creditDays = creditFor(inv.co, 'B', inv.buyer); if (f === 'supplier') { inv.purchaseCredit = creditFor(inv.co, 'S', inv.supplier); priceInvoice(inv); } }
      if (f === 'date' && !inRange(inv.date, periodRange(ui.period))) toast('The date is outside the period shown; the invoice moves to its own period.');
      save(); render();
    }
  });

  // ================================================================ boot
  (async function boot() {
    if (await Store.detect() === 'redirect') return;
    try { const s = await Store.load(); if (s) state = Object.assign(emptyState(), s); } catch (e) { toast('Storage unavailable: ' + e.message); }
    fixState();
    const q = Math.ceil((now.getMonth() + 1) / 3); ui.period = now.getFullYear() === state.plannerSettings.year ? 'Q' + q : 'Q1';
    render();
    if (Store.mode === 'server') setInterval(() => Store.poll(), 20000);
  })();
})();
