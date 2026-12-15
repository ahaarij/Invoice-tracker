/* E-Invoicing Tracker – UI */
(function () {
  'use strict';
  const C = window.Core;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  // ================================================================ storage (IndexedDB)
  const DB = {
    open() { return new Promise((res, rej) => { const r = indexedDB.open('einv-tracker', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async get(k) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); }); },
    async set(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
  };
  let state = C.emptyState();
  let saveTimer = null;
  // ================================================================ shared data on the server (tunnelled app)
  // Each top-level part of the state is saved separately with a version, so two people editing different
  // parts never clash, and a save made on an out-of-date copy is refused instead of overwriting the newer one.
  const Store = {
    mode: 'local', csrf: '', user: '', admin: false, versions: {}, saved: {}, busy: false, again: false, retry: null,
    async detect() {
      try {
        const r = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' });
        if (r.status === 401) { location.href = '/login?next=/'; return 'redirect'; }
        const j = r.ok ? await r.json() : null;
        if (j && j.app === 'einvoicing-tracker') Object.assign(this, { mode: 'server', csrf: j.csrf, user: j.user, admin: j.admin, version: j.version });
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
    apply(keys) {
      Object.entries(keys).forEach(([k, x]) => { state[k] = x.value; this.saved[k] = JSON.stringify(x.value); this.versions[k] = x.version; });
    },
    async load() {
      if (this.mode !== 'server') return DB.get('state');
      const keys = await this.fetchKeys();
      const s = {}; Object.entries(keys).forEach(([k, x]) => { s[k] = x.value; this.saved[k] = JSON.stringify(x.value); this.versions[k] = x.version; });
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
      const dirty = this.dirtyKeys(); if (!dirty.length) return;
      const changes = {}; dirty.forEach(([k, cur]) => { changes[k] = { base: this.versions[k] || 0, value: cur === undefined ? null : state[k] }; });
      this.busy = true; setSaveStatus('Saving…');
      try {
        const r = await fetch('/api/state', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf }, body: JSON.stringify({ changes }) });
        if (r.status === 401) { location.href = '/login?next=/'; return; }
        if (r.status === 409) {
          const j = await r.json(); const who = [...new Set(Object.values(j.keys).map((x) => x.by))].join(', ') || 'someone';
          this.apply(j.keys);
          j.conflicts.filter((k) => !j.keys[k]).forEach((k) => { delete state[k]; delete this.saved[k]; this.versions[k] = 0; });
          invalidate(); render();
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
        const gone = Object.keys(this.versions).filter((k) => !(k in v) && !dirty.has(k));
        if (!newer.length && !gone.length) return;
        const a = document.activeElement; if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;   // don't redraw under someone typing
        if (newer.length) this.apply(await this.fetchKeys(newer));
        gone.forEach((k) => { delete state[k]; delete this.saved[k]; delete this.versions[k]; });
        if (window.AllocUI) window.AllocUI.reset();
        invalidate(); render();
      } catch (e) { /* offline for a moment: try again next time */ }
    },
  };
  let saveStatus = ['Saved', false];
  function setSaveStatus(t, bad) { saveStatus = [t, !!bad]; const el = document.getElementById('save-status'); if (el) { el.textContent = t; el.style.color = bad ? '#ff9b8f' : ''; } }
  const save = () => {
    clearTimeout(saveTimer);
    if (Store.mode === 'server') { setSaveStatus('Saving…'); saveTimer = setTimeout(() => Store.push(), 700); return; }
    saveTimer = setTimeout(() => DB.set('state', state).catch((e) => toast('Could not save: ' + e.message)), 250);
  };
  window.addEventListener('beforeunload', (e) => { if (Store.mode === 'server' && (Store.busy || Store.dirtyKeys().length)) { e.preventDefault(); e.returnValue = ''; } });
  // Tally: through the server when hosted, else through the local connector
  function bridge(path, body) {
    if (Store.mode === 'server') return fetch('/api/tally/' + path, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': Store.csrf }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
    return fetch(state.settings.tally.bridgeUrl.replace(/\/$/, '') + '/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  }
  const bridgeName = () => (Store.mode === 'server' ? 'the server' : state.settings.tally.bridgeUrl);

  // ================================================================ UI state
  const today = C.fromDate(new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())));
  const ui = {
    tab: 'overview', asAt: today, ptype: 'month', ym: null, q: 1, year: null, channel: 'All', company: null,
    sort: { key: 'gap', dir: -1 }, bankFilter: { code: '', status: 'review', q: '' }, icCode: '', pending: { tally: [], bank: null }, invKind: 'S', routeResult: null,
  };
  function defaultPeriod() {
    const months = state.planMonths.length ? state.planMonths : [today.slice(0, 7)];
    const cur = ui.asAt.slice(0, 7);
    ui.ym = months.includes(cur) ? cur : months[0];
    ui.year = +ui.ym.slice(0, 4);
    ui.q = C.quarterOf(ui.ym);
  }
  const period = () => (ui.ptype === 'month' ? { type: 'month', ym: ui.ym } : ui.ptype === 'quarter' ? { type: 'quarter', year: ui.year, q: ui.q } : { type: 'year', year: ui.year });
  const months = () => C.periodMonths(period());

  // ================================================================ formatting
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 0) => (n == null || !isFinite(n) ? '–' : n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const fmt2 = (n) => fmt(n, 2);
  const fmtM = (n) => { if (n == null || !isFinite(n)) return '–'; const a = Math.abs(n); if (a >= 1e9) return (n / 1e9).toFixed(2) + 'bn'; if (a >= 1e6) return (n / 1e6).toFixed(1) + 'm'; if (a >= 1e3) return (n / 1e3).toFixed(0) + 'k'; return fmt(n); };
  const pct = (x, d = 1) => (x == null || !isFinite(x) ? '–' : (x * 100).toFixed(d) + '%');
  const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const ymLabel = (ym) => MN[+ym.slice(5) - 1] + ' ' + ym.slice(2, 4);
  const dLabel = (iso) => (iso ? `${iso.slice(8)} ${MN[+iso.slice(5, 7) - 1]} ${iso.slice(2, 4)}` : '–');
  const coName = (code) => { if (code === 'EXT') return 'External buyer'; const c = state.companies.find((x) => x.code === code); return c ? c.name : code || '–'; };
  const coOpts = (sel, blank) => (blank ? `<option value="">${esc(blank)}</option>` : '') + state.companies.map((c) => `<option value="${c.code}" ${c.code === sel ? 'selected' : ''}>${c.code} · ${esc(c.name)}</option>`).join('');
  const paceBadge = (p) => `<span class="badge ${{ 'Target met': 'b-good', 'On track': 'b-good', 'Slightly behind': 'b-warn', Behind: 'b-bad' }[p] || 'b-n'}">${esc(p)}</span>`;
  function meter(p, elapsed) {
    if (p == null) return '<span class="muted">–</span>';
    const cls = p >= 1 ? 'good' : elapsed != null && p >= elapsed ? 'good' : elapsed != null && p >= elapsed * 0.85 ? 'warn' : 'bad';
    const tick = elapsed != null && elapsed > 0 && elapsed < 1 ? `<span class="tick" style="left:${(elapsed * 100).toFixed(1)}%" title="Where it should be today: ${pct(elapsed)}"></span>` : '';
    return `<div class="meter"><div class="bar"><div class="fill ${cls}" style="width:${Math.min(100, p * 100).toFixed(1)}%"></div>${tick}</div><span class="p">${pct(p)}</span></div>`;
  }
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500); }

  // ================================================================ files
  async function readSheets(file) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { cellDates: true, dense: true });
    const out = {};
    wb.SheetNames.forEach((n) => { out[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null, blankrows: false }); });
    return { sheets: out, names: wb.SheetNames };
  }
  function exportXlsx(name, header, rows) {
    const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Data');
    XLSX.writeFile(wb, `${name} ${ui.asAt}.xlsx`);
  }
  function guessCompany(text) {
    const t = C.norm(text), tc = t.replace(/ /g, '');
    let best = null, bestLen = 0;
    state.companies.forEach((c) => {
      const n = C.norm(c.name), k = C.coreKey(c.name);
      if (n && t.includes(n) && n.length > bestLen) { best = c.code; bestLen = n.length + 100; }
      else if (k.length >= 5 && tc.includes(k) && k.length > bestLen) { best = c.code; bestLen = k.length; }
    });
    return best;
  }
  function pickFiles(accept, multiple) {
    return new Promise((res) => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = !!multiple; i.onchange = () => res([...i.files]); i.click(); });
  }

  // ================================================================ derived data (cached per render)
  let cache = null;
  function derived() {
    if (cache) return cache;
    const idx = C.indexInvoices(state);
    cache = { idx };
    return cache;
  }
  const bankRec = () => { const d = derived(); if (!d.bank) d.bank = C.reconcileBank(state, d.idx); return d.bank; };
  const icRec = () => { const d = derived(); const k = months().join(); if (!d.ic || d.icK !== k) { d.ic = C.interco(state, d.idx, months()); d.icK = k; } return d.ic; };
  function invalidate() { cache = null; }

  // ================================================================ shell
  const TABS = [
    ['overview', 'Overview'], ['alloc', '2027 allocation'], ['company', 'Company'], ['uploads', 'Uploads'], ['bank', 'Bank'],
    ['interco', 'Inter-company'], ['plan', '15-day plan'], ['deals', 'Deal desk'], ['routing', 'Deal routing'], ['vat', 'VAT returns'], ['setup', 'Setup'],
  ];
  function render() {
    const needsPlan = !state.companies.length;
    let badges = {};
    if (!needsPlan) {
      try {
        const br = bankRec();
        badges.bank = [...br.res.values()].filter((r) => r.status === 'No invoice within window').length;
        badges.interco = icRec().pairs.filter((p) => p.status !== 'Matched').length;
      } catch (e) { console.error(e); }
    }
    $('#nav').innerHTML = TABS.map(([k, l]) => `<button data-tab="${k}" class="${ui.tab === k ? 'on' : ''}">${l}${badges[k] ? `<span class="cnt bad">${badges[k]}</span>` : ''}</button>`).join('');
    const last = state.uploads.length ? state.uploads[state.uploads.length - 1].at : null;
    $('#sidefoot').innerHTML = `${state.companies.length} companies · ${Object.keys(state.invoices).length.toLocaleString()} invoices · ${Object.keys(state.bank).length.toLocaleString()} bank lines<br>${last ? 'Last upload ' + dLabel(last.slice(0, 10)) : 'No uploads yet'}<br>${Store.mode === 'server' ? `Shared on the server · <span id="save-status" style="${saveStatus[1] ? 'color:#ff9b8f' : ''}">${saveStatus[0]}</span><br>${esc(Store.user)} · <a href="/account" style="color:inherit">Account</a>${Store.admin ? ' · <a href="/users" style="color:inherit">Users</a>' : ''} · <a href="#" data-act="logout" style="color:inherit">Log out</a>` : 'Data stays in this browser.'}`;
    renderTop();
    const v = $('#view');
    if (needsPlan && ui.tab !== 'setup' && ui.tab !== 'alloc') { v.innerHTML = emptyPlan(); return; }
    try {
      v.innerHTML = ({ alloc: () => window.AllocUI.view(), deals: vDeals, plan: vPlan, overview: vOverview, company: vCompany, uploads: vUploads, bank: vBank, interco: vInterco, routing: vRouting, vat: vVat, setup: vSetup }[ui.tab])();
    } catch (e) { console.error(e); v.innerHTML = `<div class="card"><h2>Something went wrong</h2><pre>${esc(e.stack || e)}</pre></div>`; }
  }
  const usesPeriod = () => ['overview', 'interco', 'routing', 'company'].includes(ui.tab);
  function renderTop() {
    const title = TABS.find((t) => t[0] === ui.tab)[1];
    const pm = state.planMonths.length ? state.planMonths : [today.slice(0, 7)];
    const years = [...new Set(pm.map((m) => +m.slice(0, 4)))];
    let p = '';
    if (usesPeriod() && state.companies.length) {
      p = `<div class="ctl" data-tour="period"><div class="seg">${['month', 'quarter', 'year'].map((t) => `<button data-ptype="${t}" class="${ui.ptype === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>`;
      if (ui.ptype === 'month') p += `<select data-set="ym">${pm.map((m) => `<option value="${m}" ${m === ui.ym ? 'selected' : ''}>${ymLabel(m)}</option>`).join('')}</select>`;
      if (ui.ptype === 'quarter') p += `<select data-set="q">${[1, 2, 3, 4].map((q) => `<option value="${q}" ${q === ui.q ? 'selected' : ''}>Q${q}</option>`).join('')}</select>`;
      if (ui.ptype !== 'month') p += `<select data-set="year">${years.map((y) => `<option ${y === ui.year ? 'selected' : ''}>${y}</option>`).join('')}</select>`;
      p += '</div>';
      if (ui.tab === 'overview') p += `<div class="ctl">Channel <select data-set="channel">${['All', 'VAT', 'BL', 'HK-HK'].map((c) => `<option ${c === ui.channel ? 'selected' : ''}>${c}</option>`).join('')}</select></div>`;
    }
    const demo = state.demo ? `<span class="badge b-warn" title="Sample data for the tour">Demo data</span><button class="btn sm" data-act="clear-demo">Clear demo data</button>` : '';
    $('#top').innerHTML = `<h1>${title}</h1>${demo}${p}<div class="ctl">As at <input type="date" data-set="asAt" value="${ui.asAt}"></div>`;
  }
  function emptyPlan() {
    return `<div class="card empty"><h3>Start by loading the 2027 plan</h3><p>Load <b>Turnover_Plan_and_E-Invoicing_Tracker.xlsx</b>. The app reads the company list (Companies sheet) and the monthly targets for each channel (Targets sheet).</p><button class="btn pri" data-act="load-plan">Load plan workbook…</button> <button class="btn" data-act="tour">Start tour with demo data</button> <button class="btn" data-tab="alloc">Open the 2027 allocation</button><p class="small muted" style="margin-top:14px">Next, load the filled buyer-seller mapping and GP margins template. Then upload Tally exports and bank statements.</p></div>`;
  }

  // ================================================================ OVERVIEW
  function vOverview() {
    const d = derived(), ms = months();
    const pr = C.progress(state, d.idx, ms, { asAt: ui.asAt, channel: ui.channel });
    const rows = pr.rows.filter((r) => r.target > 0 || r.invoiced > 0);
    const T = C.sum(rows, (r) => r.target), I = C.sum(rows, (r) => r.invoiced), N = C.sum(rows, (r) => r.count);
    const est = C.sum(rows, (r) => r.estRemaining || 0);
    const br = bankRec(), review = [...br.res.values()].filter((r) => r.status === 'No invoice within window').length;
    const late = [...br.res.values()].filter((r) => r.late).length;
    const ic = icRec(), icIss = ic.pairs.filter((p) => p.status !== 'Matched').length;
    const behind = rows.filter((r) => r.pace === 'Behind').length;
    const blOver = C.blOverCap(state, d.idx, ms);
    const k = ui.sort.key, dir = ui.sort.dir;
    rows.sort((a, b) => { const x = a[k], y = b[k]; if (typeof x === 'string') return dir * x.localeCompare(y); return dir * ((x == null ? -Infinity : x) - (y == null ? -Infinity : y)); });
    const th = (key, label, num) => `<th class="sort ${num ? 'num' : ''}" data-sort="${key}">${label}${k === key ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const lastUp = lastUploads();
    return `
    <div class="kpis" data-tour="ov-kpis">
      <div class="kpi"><div class="l">Target · ${esc(C.periodLabel(period()))}${ui.channel !== 'All' ? ' · ' + ui.channel : ''}</div><div class="v">AED ${fmtM(T)}</div><div class="n">${rows.length} companies with a target</div></div>
      <div class="kpi ${I >= T * pr.elapsed ? 'good' : 'bad'}"><div class="l">Invoiced (net of VAT)</div><div class="v">AED ${fmtM(I)}</div><div class="n">${pct(T ? I / T : null)} of target · should be ${pct(pr.elapsed, 0)} by now</div></div>
      <div class="kpi"><div class="l">Sales invoices issued</div><div class="v">${fmt(N)}</div><div class="n">Gap to target AED ${fmtM(Math.max(0, T - I))}</div></div>
      <div class="kpi warn"><div class="l">Invoices still to issue (est.)</div><div class="v">${fmt(est)}</div><div class="n">Gap ÷ each company's average invoice</div></div>
      <div class="kpi ${behind ? 'bad' : 'good'}"><div class="l">Companies behind pace</div><div class="v">${behind}</div><div class="n">below ${pct(pr.elapsed * 0.85, 0)} of target</div></div>
      <div class="kpi ${review ? 'bad' : 'good'}"><div class="l">Bank lines to review</div><div class="v">${fmt(review)}</div><div class="n">${late} invoice(s) issued more than ${state.settings.einvoiceLimitBizDays} business days after payment</div></div>
      <div class="kpi ${icIss ? 'bad' : 'good'}"><div class="l">Inter-company mismatches</div><div class="v">${fmt(icIss)}</div><div class="n">sale ≠ purchase, this period</div></div>
      <div class="kpi ${blOver.length ? 'bad' : 'good'}" title="${esc(blOver.map((o) => `${o.code} ${ymLabel(o.month)}: USD ${fmtM(o.bl / state.settings.usdRate)}`).join(', '))}"><div class="l">BL over USD ${fmtM(state.settings.blCapUsd)} in a month</div><div class="v">${blOver.length}</div><div class="n">${blOver.length ? blOver.slice(0, 3).map((o) => o.code + ' ' + ymLabel(o.month)).join(', ') : 'no company over the monthly cap'}</div></div>
    </div>
    ${blOver.length ? `<div class="note warn">BL sales above the USD ${fmtM(state.settings.blCapUsd)} monthly cap: ${blOver.map((o) => `<b>${o.code}</b> ${ymLabel(o.month)}: USD ${fmt(o.bl / state.settings.usdRate)} (USD ${fmt(o.over / state.settings.usdRate)} over)`).join('; ')}.</div>` : ''}
    <div class="card" data-tour="ov-table">
      <div class="card-head"><div><h2>Companies · ${esc(C.periodLabel(period()))}</h2><p class="sub">Achieved = sales invoices less credit notes, before VAT, by invoice date. The black tick on each bar shows where the company should be today (${pct(pr.elapsed, 0)} of the period has passed). Click a row to open the company.</p></div>
      <button class="btn sm" data-act="export-overview">Export to Excel</button></div>
      <div class="tw"><table><thead><tr>${th('code', 'Code')}${th('name', 'Company')}${th('phase', 'Phase')}${th('target', 'Target', 1)}${th('invoiced', 'Invoiced', 1)}${th('gap', 'Gap', 1)}${th('pct', 'Achieved')}${th('pace', 'Pace')}${th('count', 'Invoices', 1)}${th('avg', 'Avg invoice', 1)}${th('estRemaining', 'Still to issue (est.)', 1)}<th>Last Tally upload</th><th>Last bank statement</th></tr></thead><tbody>
      ${rows.map((r) => { const u = lastUp[r.code] || {}; return `<tr class="click" data-open="${r.code}"><td class="mono">${r.code}</td><td>${esc(r.name)}</td><td class="small">${esc(r.phase || '')}</td><td class="num">${fmt(r.target)}</td><td class="num">${fmt(r.invoiced)}</td><td class="num">${fmt(r.gap)}</td><td>${meter(r.pct, pr.elapsed)}</td><td>${paceBadge(r.pace)}</td><td class="num">${fmt(r.count)}</td><td class="num">${fmt(r.avg)}</td><td class="num" title="${r.estFromGroupAvg ? 'No invoices yet – uses the group average invoice' : ''}">${r.estRemaining == null ? '–' : fmt(r.estRemaining)}${r.estFromGroupAvg ? '*' : ''}</td><td class="small">${u.tally ? dLabel(u.tally.slice(0, 10)) + (u.tally.slice(0, 10) < ui.asAt ? '' : ' <span class="badge b-good">today</span>') : '<span class="badge b-n">none</span>'}</td><td class="small">${u.bankTo ? 'to ' + dLabel(u.bankTo) + (C.daysBetween(u.bankTo, ui.asAt) > 15 ? ' <span class="badge b-bad">due</span>' : '') : '<span class="badge b-n">none</span>'}</td></tr>`; }).join('')}
      <tr class="tot"><td></td><td>Total</td><td></td><td class="num">${fmt(T)}</td><td class="num">${fmt(I)}</td><td class="num">${fmt(C.sum(rows, (r) => r.gap))}</td><td>${meter(T ? I / T : null, pr.elapsed)}</td><td></td><td class="num">${fmt(N)}</td><td></td><td class="num">${fmt(est)}</td><td></td><td></td></tr>
      </tbody></table></div>
      <p class="small muted">* No invoices yet in this period, so the estimate uses the group's average invoice. The estimate shows how many real sales are still needed at the usual invoice size. Close the gap with real deals: see Deal routing.</p>
    </div>
    ${ui.ptype !== 'quarter' ? quarterStrip(d) : ''}`;
  }
  function quarterStrip(d) {
    const y = ui.year || +ui.ym.slice(0, 4);
    const cells = [1, 2, 3, 4].map((q) => {
      const ms = C.periodMonths({ type: 'quarter', year: y, q });
      const pr = C.progress(state, d.idx, ms, { asAt: ui.asAt, channel: ui.channel });
      const T = C.sum(pr.rows, (r) => r.target), I = C.sum(pr.rows, (r) => r.invoiced);
      return `<div class="kpi"><div class="l">Q${q} ${y} target AED ${fmtM(T)}</div><div class="v">${pct(T ? I / T : null)}</div><div class="n">${meter(T ? I / T : null, pr.elapsed)}</div><div class="n">Invoiced AED ${fmtM(I)} · ${pr.elapsed >= 1 ? 'closed' : pr.elapsed > 0 ? pct(pr.elapsed, 0) + ' of the quarter gone' : 'not started'}</div></div>`;
    });
    return `<div class="card" data-tour="ov-quarters"><h2>Quarterly targets · ${y}</h2><p class="sub">Group total for each quarter.</p><div class="kpis" style="margin:0">${cells.join('')}</div></div>`;
  }
  function lastUploads() {
    const o = {};
    state.uploads.forEach((u) => {
      o[u.code] = o[u.code] || {};
      if (u.kind === 'tally' && (!o[u.code].tally || u.at > o[u.code].tally)) o[u.code].tally = u.at;
      if (u.kind === 'bank' && u.dateTo && (!o[u.code].bankTo || u.dateTo > o[u.code].bankTo)) o[u.code].bankTo = u.dateTo;
    });
    return o;
  }

  // ================================================================ COMPANY
  function vCompany() {
    if (!ui.company) ui.company = state.companies[0].code;
    const co = state.companies.find((c) => c.code === ui.company);
    const d = derived();
    const pm = state.planMonths;
    const chans = ['VAT', 'BL', 'HK-HK'];
    const inv = d.idx.all.filter((v) => v.code === co.code);
    const gp = state.gp[co.code];
    let rowsHtml = '', qT = 0, qI = 0, qN = 0, qP = 0;
    const yT = { all: 0 }, yI = { all: 0 };
    const lineFor = (ms) => {
      const set = new Set(ms);
      const o = { t: {}, i: {}, n: 0, p: 0 };
      chans.forEach((ch) => { o.t[ch] = C.targetFor(state, co.code, ms, ch); o.i[ch] = C.sum(inv.filter((v) => set.has(v.date.slice(0, 7)) && v.channel === ch && v.kind === 'S'), (v) => v.net) - C.sum(inv.filter((v) => set.has(v.date.slice(0, 7)) && v.channel === ch && v.kind === 'CN'), (v) => v.net); });
      const other = inv.filter((v) => set.has(v.date.slice(0, 7)) && !chans.includes(v.channel));
      o.i.other = C.sum(other.filter((v) => v.kind === 'S'), (v) => v.net) - C.sum(other.filter((v) => v.kind === 'CN'), (v) => v.net);
      o.T = C.sum(chans, (c) => o.t[c]); o.I = C.sum(chans, (c) => o.i[c]) + o.i.other;
      o.n = inv.filter((v) => set.has(v.date.slice(0, 7)) && v.kind === 'S').length;
      o.p = C.sum(inv.filter((v) => set.has(v.date.slice(0, 7)) && v.kind === 'P'), (v) => v.net) - C.sum(inv.filter((v) => set.has(v.date.slice(0, 7)) && v.kind === 'DN'), (v) => v.net);
      o.el = C.elapsedShare(ms, ui.asAt);
      return o;
    };
    const capAed = C.blCapAed(state.settings);
    const cells = (o, cls, single) => `${chans.map((ch) => { const over = single && ch === 'BL' && capAed && o.i[ch] > capAed; return `<td class="num">${fmt(o.t[ch])}</td><td class="num" ${over ? `style="color:var(--bad);font-weight:650" title="Over the USD ${fmt(state.settings.blCapUsd)} monthly BL cap"` : ''}>${fmt(o.i[ch])}${over ? ' ⚠' : ''}</td>`; }).join('')}<td class="num">${fmt(o.T)}</td><td class="num">${fmt(o.I)}</td><td>${meter(o.T ? o.I / o.T : null, o.el)}</td><td class="num">${fmt(o.n)}</td><td class="num">${fmt(o.p)}</td><td class="num">${gp == null ? '–' : fmt(o.T * (1 - gp))}</td>`;
    [1, 2, 3, 4].forEach((q) => {
      const qms = pm.filter((m) => C.quarterOf(m) === q);
      qms.forEach((m) => { rowsHtml += `<tr><td>${ymLabel(m)}</td>${cells(lineFor([m]), '', true)}</tr>`; });
      if (qms.length) rowsHtml += `<tr class="qrow"><td>Q${q}</td>${cells(lineFor(qms))}</tr>`;
    });
    rowsHtml += `<tr class="tot"><td>Year</td>${cells(lineFor(pm))}</tr>`;
    const set = new Set(months());
    const list = inv.filter((v) => set.has(v.date.slice(0, 7)) && (ui.invKind === 'all' || v.kind === ui.invKind)).sort((a, b) => (a.date < b.date ? 1 : -1));
    const KN = { S: 'Sales', P: 'Purchases', CN: 'Credit notes', DN: 'Debit notes', all: 'All' };
    const br = bankRec();
    const myBank = br.lines.filter((l) => l.code === co.code);
    const bReview = myBank.filter((l) => br.res.get(l.id).status === 'No invoice within window');
    const ic = icRec().pairs.filter((p) => (p.seller === co.code || p.buyer === co.code) && p.status !== 'Matched');
    const expectedPurch = icRec().pairs.filter((p) => p.buyer === co.code && p.sale && !p.purchase);
    return `
    <div class="card"><div class="row"><select data-set="company" style="min-width:360px">${coOpts(co.code)}</select>
      <span class="badge b-acc">${esc(co.phase || 'Phase ?')}</span>${co.goLive ? `<span class="small muted">Go-live ${dLabel(co.goLive)}</span>` : ''}
      <span class="small muted">TRN ${esc(co.trn || '–')}</span><span class="small muted">ASP: ${esc(co.aspStatus || '–')}</span>
      <span class="small muted">GP margin ${gp == null ? '<span class="badge b-warn">not set</span>' : pct(gp, 2)}</span></div></div>
    <div class="kpis" data-tour="co-kpis">
      <div class="kpi ${bReview.length ? 'bad' : 'good'}"><div class="l">Bank lines with no matching invoice</div><div class="v">${bReview.length}</div><div class="n">AED ${fmtM(C.sum(bReview, (l) => l.amount))} · <a href="#" data-goto-bank="${co.code}">review</a></div></div>
      <div class="kpi ${ic.length ? 'bad' : 'good'}"><div class="l">Inter-company mismatches · ${esc(C.periodLabel(period()))}</div><div class="v">${ic.length}</div><div class="n">${expectedPurch.length} purchase(s) group sellers invoiced that aren't in this company's books</div></div>
    </div>
    <div class="card" data-tour="co-months"><div class="card-head"><div><h2>Targets and invoicing by month</h2><p class="sub">Target and invoiced amounts (net of VAT) for each channel. Projected purchases = total target × (1 − GP margin). BL invoiced in any month must stay under USD ${fmt(state.settings.blCapUsd)} (AED ${fmt(capAed)}); a month over it is marked ⚠.</p></div></div>
      <div class="tw"><table><thead><tr><th rowspan="2">Month</th>${chans.map((c) => `<th class="num" colspan="2">${c}</th>`).join('')}<th class="num" colspan="2">All channels</th><th rowspan="2">Achieved</th><th class="num" rowspan="2">Invoices</th><th class="num" rowspan="2">Purchases booked</th><th class="num" rowspan="2">Projected purchases</th></tr>
      <tr>${chans.map(() => '<th class="num">Target</th><th class="num">Invoiced</th>').join('')}<th class="num">Target</th><th class="num">Invoiced</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></div>
    ${expectedPurch.length ? `<div class="card" data-tour="co-expected"><h2>Purchases this company should have booked</h2><p class="sub">Group companies issued these sales invoices to ${esc(co.name)}, but no matching purchase is in its Tally books yet. Book them, or correct the seller's invoice.</p>
      <div class="tw"><table><thead><tr><th>Seller</th><th>Invoice</th><th>Date</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th><th>Status</th></tr></thead><tbody>${expectedPurch.map((p) => `<tr><td>${p.seller} · ${esc(coName(p.seller))}</td><td class="mono">${esc(p.sale.number)}</td><td>${dLabel(p.sale.date)}</td><td class="num">${fmt2(p.sale.net)}</td><td class="num">${fmt2(p.sale.vat)}</td><td class="num">${fmt2(p.sale.gross)}</td><td><span class="badge b-bad">${esc(p.status)}</span></td></tr>`).join('')}</tbody></table></div></div>` : ''}
    <div class="card"><div class="card-head"><div><h2>Invoices · ${esc(C.periodLabel(period()))}</h2><p class="sub">${list.length} shown, newest first.</p></div>
      <div class="seg">${Object.entries(KN).map(([k, l]) => `<button data-invkind="${k}" class="${ui.invKind === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="btn sm" data-act="export-invoices">Export</button></div>
      <div class="tw"><table><thead><tr><th>Date</th><th>Type</th><th>Number</th><th>Party</th><th>Group co.</th><th>Channel</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th><th>Supplier inv. / e-invoice</th></tr></thead><tbody>
      ${list.slice(0, 500).map((v) => `<tr><td>${dLabel(v.date)}</td><td>${v.kind}</td><td class="mono">${esc(v.number)}</td><td>${esc(v.party)}</td><td class="mono">${v.partyCode || ''}</td><td>${esc(v.channel || '–')}</td><td class="num">${fmt2(v.net)}</td><td class="num">${fmt2(v.vat)}</td><td class="num">${fmt2(v.gross)}</td><td class="mono">${esc([v.supplierInv, v.einv].filter(Boolean).join(' · '))}</td></tr>`).join('') || '<tr><td colspan="10" class="empty">No invoices in this period yet.</td></tr>'}
      </tbody></table></div>${list.length > 500 ? '<p class="small muted">First 500 shown. Use Export for all of them.</p>' : ''}</div>`;
  }

  // ================================================================ UPLOADS
  function vUploads() {
    const pend = ui.pending;
    const lu = lastUploads();
    const tallyPrev = pend.tally.map((p, i) => `<div class="preview"><div class="row"><b>${esc(p.file)}</b><select data-pend-co="${i}">${coOpts(p.code, '— choose company —')}</select><span class="badge b-n">${esc(p.parsed.layout || 'not read')}</span><button class="btn sm" data-act="drop-pend" data-i="${i}">Remove</button></div>
      ${p.parsed.vouchers.length ? `<div class="small" style="margin-top:6px">${summTally(p.parsed)}</div>` : ''}
      ${Object.keys(p.parsed.skipped).length ? `<div class="small muted">Not invoices, left out: ${Object.entries(p.parsed.skipped).map(([k, n]) => `${esc(k)} (${n})`).join(', ')}</div>` : ''}
      ${p.parsed.warnings.length ? `<details><summary>${p.parsed.warnings.length} warning(s)</summary><div class="small">${p.parsed.warnings.slice(0, 50).map(esc).join('<br>')}</div></details>` : ''}</div>`).join('');
    const bp = pend.bank;
    const bankPrev = bp ? `<div class="preview"><div class="row"><b>${esc(bp.file)}</b><span class="small">${bp.parsed.lines.length} lines · in AED ${fmt2(C.sum(bp.parsed.lines.filter((l) => l.dir === 'C'), (l) => l.amount))} · out AED ${fmt2(C.sum(bp.parsed.lines.filter((l) => l.dir === 'D'), (l) => l.amount))} · ${dLabel(bp.from)} to ${dLabel(bp.to)}</span><button class="btn sm" data-act="drop-bank">Remove</button></div>
      ${bp.parsed.warnings.length ? `<details><summary>${bp.parsed.warnings.length} warning(s)</summary><div class="small">${bp.parsed.warnings.slice(0, 50).map(esc).join('<br>')}</div></details>` : ''}</div>` : '';
    const ups = [...state.uploads].reverse();
    const bankNames = [...new Set(state.uploads.filter((u) => u.kind === 'bank').map((u) => u.bank))];
    return `<div class="grid2">
    <div class="card" data-tour="up-tally"><h2>Daily Tally export</h2><p class="sub">Excel or CSV export of the day's vouchers (Day Book, Sales/Purchase Register, or Accounting Voucher lines). Sales, purchases, credit notes and debit notes are read; receipts, payments and journals are left out. Uploading a voucher number again replaces the earlier copy, so cumulative exports are fine.</p>
      <div class="drop" data-act="pick-tally">Click to choose Tally export file(s)</div>${tallyPrev}
      ${pend.tally.length ? `<div class="row" style="margin-top:10px"><button class="btn pri" data-act="commit-tally">Add ${pend.tally.length} file(s) to tracker</button></div>` : ''}</div>
    <div class="card" data-tour="up-bank"><h2>Bank statement (every 15 days)</h2><p class="sub">Excel or CSV statement with date, description and debit/credit (or a signed amount) columns. Lines already loaded are skipped, so overlapping statements are fine.</p>
      <div class="row" style="margin-bottom:10px"><label class="field">Company<select id="bank-co">${coOpts(bp ? bp.code : ui.company, '— choose company —')}</select></label>
      <label class="field">Bank / account<input type="text" id="bank-name" list="bank-names" placeholder="e.g. WIO 1234" value="${esc(bp ? bp.bank : '')}"><datalist id="bank-names">${bankNames.map((b) => `<option value="${esc(b)}">`).join('')}</datalist></label></div>
      <div class="drop" data-act="pick-bank">Click to choose a bank statement file</div>${bankPrev}
      ${bp ? `<div class="row" style="margin-top:10px"><button class="btn pri" data-act="commit-bank">Add statement to tracker</button></div>` : ''}</div>
    </div>
    <div class="card" data-tour="up-status"><h2>Upload status by company</h2><p class="sub">Tally is due every day and the bank statement every 15 days. "Due" means the latest statement ends more than 15 days before the as-at date.</p>
      <div class="tw" style="max-height:40vh"><table><thead><tr><th>Code</th><th>Company</th><th>Last Tally upload</th><th>Tally today?</th><th>Bank statement covers up to</th><th>Bank</th></tr></thead><tbody>
      ${state.companies.map((c) => { const u = lu[c.code] || {}; const tToday = u.tally && u.tally.slice(0, 10) === today; const bDue = !u.bankTo || C.daysBetween(u.bankTo, ui.asAt) > 15; return `<tr><td class="mono">${c.code}</td><td>${esc(c.name)}</td><td>${u.tally ? dLabel(u.tally.slice(0, 10)) : '–'}</td><td>${tToday ? '<span class="badge b-good">Yes</span>' : '<span class="badge b-warn">Not yet</span>'}</td><td>${u.bankTo ? dLabel(u.bankTo) : '–'}</td><td>${bDue ? '<span class="badge b-bad">Due</span>' : '<span class="badge b-good">OK</span>'}</td></tr>`; }).join('')}
      </tbody></table></div></div>
    <div class="card"><h2>Upload history</h2><p class="sub">Removing an upload takes out the vouchers or bank lines it added.</p>
      <div class="tw" style="max-height:45vh"><table><thead><tr><th>When</th><th>Type</th><th>Company</th><th>File</th><th>Covers</th><th class="num">Added</th><th class="num">Replaced / duplicates</th><th></th></tr></thead><tbody>
      ${ups.map((u) => `<tr><td class="small">${esc(u.at.replace('T', ' ').slice(0, 16))}</td><td>${u.kind === 'tally' ? 'Tally' : 'Bank · ' + esc(u.bank)}</td><td>${u.code} · ${esc(coName(u.code))}</td><td class="small">${esc(u.file)}</td><td class="small">${dLabel(u.dateFrom)} – ${dLabel(u.dateTo)}</td><td class="num">${fmt(u.added)}</td><td class="num">${fmt(u.replaced || u.duplicates || 0)}</td><td><button class="btn sm danger" data-act="rm-upload" data-id="${u.id}">Remove</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Nothing uploaded yet.</td></tr>'}
      </tbody></table></div></div>`;
  }
  function summTally(p) {
    const by = {}; p.vouchers.forEach((v) => { by[v.kind] = by[v.kind] || { n: 0, net: 0, vat: 0 }; by[v.kind].n++; by[v.kind].net += v.net; by[v.kind].vat += v.vat; });
    const KN = { S: 'Sales', P: 'Purchases', CN: 'Credit notes', DN: 'Debit notes' };
    const dates = p.vouchers.map((v) => v.date).sort();
    const noCh = p.vouchers.filter((v) => v.kind === 'S' && !v.channel).length;
    return Object.entries(by).map(([k, o]) => `${KN[k]}: <b>${o.n}</b> · net AED ${fmt2(o.net)} · VAT ${fmt2(o.vat)}`).join('<br>') + `<br><span class="muted">${dLabel(dates[0])} to ${dLabel(dates[dates.length - 1])}${noCh ? ` · ${noCh} sale(s) with no channel found (no VAT and no BL/HK word in the ledgers), so they count only in "All channels"` : ''}</span>`;
  }

  // ================================================================ BANK
  const REASONS = ['Advance received/paid – e-invoice due', 'Transfer between group companies', 'Loan or capital', 'Bank charges or fees', 'Salaries / WPS', 'VAT or tax paid to FTA', 'Refund', 'Cash deposit or withdrawal', 'Expense (no tax invoice)', 'Invoice missing – following up', 'Other'];
  function addBizDays(iso, n) { const h = new Set(state.settings.holidays || []); let d = iso, k = 0; while (k < n) { d = C.addDays(d, 1); if (C.isBusinessDay(d, h)) k++; } return d; }
  function vBank() {
    const br = bankRec(), f = ui.bankFilter;
    let lines = br.lines;
    const all = lines;
    const st = (l) => br.res.get(l.id);
    const count = (fn) => all.filter((l) => fn(st(l), l));
    const nReview = count((r) => r.status === 'No invoice within window'), nMatched = count((r) => /^Matched/.test(r.status)), nExpl = count((r) => r.status === 'Explained'), nLate = count((r) => r.late);
    if (f.code) lines = lines.filter((l) => l.code === f.code);
    if (f.status === 'review') lines = lines.filter((l) => st(l).status === 'No invoice within window');
    if (f.status === 'matched') lines = lines.filter((l) => /^Matched/.test(st(l).status));
    if (f.status === 'explained') lines = lines.filter((l) => st(l).status === 'Explained');
    if (f.status === 'late') lines = lines.filter((l) => st(l).late);
    if (f.q) { const q = f.q.toLowerCase(); lines = lines.filter((l) => (l.desc + ' ' + l.ref + ' ' + l.amount).toLowerCase().includes(q)); }
    lines = [...lines].reverse();
    const byCo = {};
    all.forEach((l) => { const o = byCo[l.code] = byCo[l.code] || { inn: 0, out: 0, n: 0, m: 0, r: 0, rAmt: 0 }; o.n++; if (l.dir === 'C') o.inn += l.amount; else o.out += l.amount; const s = st(l).status; if (/^Matched/.test(s) || s === 'Explained') o.m++; else { o.r++; o.rAmt += l.amount; } });
    const S = state.settings;
    return `
    <div class="kpis" data-tour="bk-kpis">
      <div class="kpi"><div class="l">Bank lines loaded</div><div class="v">${fmt(all.length)}</div></div>
      <div class="kpi good"><div class="l">Matched to an invoice</div><div class="v">${fmt(nMatched.length)}</div><div class="n">invoice up to ${S.bankLateDays} days before or ${S.bankWindowDays} days after · ±AED ${S.bankTolAbs}</div></div>
      <div class="kpi"><div class="l">Explained (not a sale or purchase)</div><div class="v">${fmt(nExpl.length)}</div></div>
      <div class="kpi ${nReview.length ? 'bad' : 'good'}"><div class="l">No matching invoice</div><div class="v">${fmt(nReview.length)}</div><div class="n">AED ${fmtM(C.sum(nReview, (l) => l.amount))} to review</div></div>
      <div class="kpi ${nLate.length ? 'warn' : 'good'}"><div class="l">Invoice issued late after payment</div><div class="v">${fmt(nLate.length)}</div><div class="n">over ${S.einvoiceLimitBizDays} business days</div></div>
    </div>
    <div class="card"><h2>By company</h2><p class="sub">Money in is matched to sales invoices and money out to purchase invoices. A payment may come up to ${S.bankLateDays} days after the invoice (credit terms). An invoice raised after the payment must be within ${S.bankWindowDays} days. Matching is a check only and never blocks invoicing.</p>
      <div class="tw" style="max-height:34vh"><table><thead><tr><th>Company</th><th class="num">Lines</th><th class="num">Money in</th><th class="num">Money out</th><th>Reconciled</th><th class="num">To review</th><th class="num">AED to review</th></tr></thead><tbody>
      ${Object.entries(byCo).sort((a, b) => b[1].rAmt - a[1].rAmt).map(([c, o]) => `<tr class="click" data-bankco="${c}"><td>${c} · ${esc(coName(c))}</td><td class="num">${fmt(o.n)}</td><td class="num">${fmt(o.inn)}</td><td class="num">${fmt(o.out)}</td><td>${meter(o.n ? o.m / o.n : null)}</td><td class="num">${fmt(o.r)}</td><td class="num">${fmt(o.rAmt)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No bank statements uploaded yet.</td></tr>'}
      </tbody></table></div></div>
    <div class="card" data-tour="bk-lines"><div class="card-head"><div><h2>Bank lines</h2><p class="sub">For each line with no invoice, either match it to the right invoice or record what it really is. An advance starts the e-invoice clock: the tax invoice is due within ${S.einvoiceLimitBizDays} business days of the payment.</p></div><button class="btn sm" data-act="export-bank">Export</button></div>
      <div class="row" style="margin-bottom:10px"><select data-bf="code">${coOpts(f.code, 'All companies')}</select>
      <div class="seg">${[['review', 'To review'], ['matched', 'Matched'], ['explained', 'Explained'], ['late', 'Late invoice'], ['all', 'All']].map(([k, l]) => `<button data-bfs="${k}" class="${f.status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <input type="text" data-bf="q" placeholder="Search description, ref or amount" value="${esc(f.q)}" style="min-width:260px"></div>
      <div class="tw"><table><thead><tr><th>Date</th><th>Company</th><th>Bank</th><th></th><th class="num">Amount</th><th>Description</th><th>Status</th><th>Invoice(s) / action</th></tr></thead><tbody>
      ${lines.slice(0, 400).map((l) => bankRow(l, st(l))).join('') || '<tr><td colspan="8" class="empty">Nothing here.</td></tr>'}
      </tbody></table></div>${lines.length > 400 ? `<p class="small muted">Showing 400 of ${lines.length}. Filter by company or search to narrow it down.</p>` : ''}</div>`;
  }
  function bankRow(l, r) {
    let status, action;
    if (/^Matched/.test(r.status)) {
      status = `<span class="badge b-good">${r.status}</span>${r.late ? ` <span class="badge b-warn" title="Invoice dated ${r.maxBizDaysAfterPayment} business days after the payment">late invoice</span>` : ''}`;
      action = r.invoices.map((v) => `<span class="mono">${esc(v.number)}</span> · ${dLabel(v.date)} · ${fmt2(v.gross)} <span class="muted small">(${C.daysBetween(l.date, v.date) >= 0 ? '+' : ''}${C.daysBetween(l.date, v.date)}d)</span>`).join('<br>') + ` <button class="btn sm" data-act="unmatch" data-id="${l.id}">Unmatch</button>`;
    } else if (r.status === 'Explained') {
      const due = /^Advance/.test(r.reason) ? ` · <b>e-invoice due by ${dLabel(addBizDays(l.date, state.settings.einvoiceLimitBizDays))}</b>` : '';
      status = '<span class="badge b-n">Explained</span>';
      action = `${esc(r.reason)}${r.ref ? ' · <span class="mono">' + esc(r.ref) + '</span>' : ''}${r.note ? ' · ' + esc(r.note) : ''}${due} <button class="btn sm" data-act="reopen" data-id="${l.id}">Change</button>`;
    } else {
      status = '<span class="badge b-bad">No invoice</span>' + (r.suggestion ? `<div class="small muted">Looks like: ${esc(r.suggestion)}</div>` : '');
      const near = (r.near || []).map((v) => `<option value="${esc(v.key)}">${esc(v.number)} · ${dLabel(v.date)} · ${fmt2(v.gross)} · ${esc(v.party).slice(0, 30)}</option>`).join('');
      action = `<div class="inl">${near ? `<select data-match-sel="${l.id}"><option value="">Match to invoice…</option>${near}</select><button class="btn sm" data-act="match" data-id="${l.id}">Match</button><span class="muted">or</span>` : ''}
        <select data-reason="${l.id}">${REASONS.map((x) => `<option ${x === r.suggestion ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <input type="text" data-ref="${l.id}" placeholder="Ref / note" style="width:130px"><button class="btn sm pri" data-act="explain" data-id="${l.id}">Save</button></div>`;
    }
    return `<tr><td>${dLabel(l.date)}</td><td class="mono">${l.code}</td><td class="small">${esc(l.bank)}</td><td>${l.dir === 'C' ? '<span class="badge b-good">In</span>' : '<span class="badge b-n">Out</span>'}</td><td class="num">${fmt2(l.amount)}</td><td class="small">${esc(l.desc)}${l.ref ? `<div class="mono muted">${esc(l.ref)}</div>` : ''}</td><td>${status}</td><td class="small">${action}</td></tr>`;
  }

  // ================================================================ INTER-COMPANY
  function vInterco() {
    const d = derived(), ic = icRec(), ms = months();
    const f = ui.icCode;
    const sum = ic.summary.filter((s) => !f || s.seller === f || s.buyer === f).sort((a, b) => Math.abs(b.diffVat) - Math.abs(a.diffVat) || Math.abs(b.diffNet) - Math.abs(a.diffNet));
    const issues = ic.pairs.filter((p) => p.status !== 'Matched' && (!f || p.seller === f || p.buyer === f));
    const cap = C.capacity(state, d.idx, ms).filter((c) => c.target > 0 && (!f || c.code === f));
    const alerts = C.overflowAlerts(state, d.idx, ms).filter((a) => !f || a.seller === f || a.buyer === f);
    const totS = C.sum(ic.summary, (s) => s.salesVat), totP = C.sum(ic.summary, (s) => s.purchVat);
    return `
    <div class="card"><div class="row"><span class="small muted">Company</span><select data-set="icCode">${coOpts(f, 'All companies')}</select>
      <span class="small muted">Inter-company output VAT AED ${fmt2(totS)} · input VAT AED ${fmt2(totP)} · difference <b class="${Math.abs(totS - totP) > state.settings.icTolerance ? '' : ''}">${fmt2(totS - totP)}</b></span></div></div>
    <div class="card" data-tour="ic-sum"><div class="card-head"><div><h2>Seller → buyer reconciliation · ${esc(C.periodLabel(period()))}</h2><p class="sub">Each sale from one group company to another must appear in the buyer's books as a purchase with the same net and VAT. Pairs are matched by the buyer's supplier-invoice reference first, then by gross amount (±AED ${state.settings.icTolerance}) within ${state.settings.icWindowDays} days.</p></div><button class="btn sm" data-act="export-ic">Export</button></div>
      <div class="tw" style="max-height:45vh"><table><thead><tr><th>Seller</th><th>Buyer</th><th class="num">Seller: sales net</th><th class="num">Buyer: purchases net</th><th class="num">Net difference</th><th class="num">Seller: output VAT</th><th class="num">Buyer: input VAT</th><th class="num">VAT difference</th><th>Status</th></tr></thead><tbody>
      ${sum.map((s) => `<tr><td>${s.seller} · ${esc(coName(s.seller))}</td><td>${s.buyer} · ${esc(coName(s.buyer))}</td><td class="num">${fmt2(s.salesNet)}</td><td class="num">${fmt2(s.purchNet)}</td><td class="num">${fmt2(s.diffNet)}</td><td class="num">${fmt2(s.salesVat)}</td><td class="num">${fmt2(s.purchVat)}</td><td class="num">${fmt2(s.diffVat)}</td><td>${s.issues ? `<span class="badge b-bad">${s.issues} issue(s)</span>` : '<span class="badge b-good">Agrees</span>'}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">No inter-company invoices in this period. Group companies are recognised from the party name or TRN. Add spellings under Setup → Party names.</td></tr>'}
      </tbody></table></div></div>
    <div class="card" data-tour="ic-fix"><h2>Items to fix (${issues.length})</h2><p class="sub">Fix these at the source: the buyer books the purchase invoice it received, or the seller issues a credit note. Never adjust only one side.</p>
      <div class="tw" style="max-height:45vh"><table><thead><tr><th>Status</th><th>Seller</th><th>Sale inv.</th><th>Date</th><th class="num">Net</th><th class="num">VAT</th><th>Buyer</th><th>Purchase vch.</th><th>Date</th><th class="num">Net</th><th class="num">VAT</th></tr></thead><tbody>
      ${issues.slice(0, 400).map((p) => `<tr><td><span class="badge ${/not uploaded/.test(p.status) ? 'b-warn' : 'b-bad'}">${esc(p.status)}</span></td><td class="mono">${p.seller}</td><td class="mono">${p.sale ? esc(p.sale.number) : '–'}</td><td>${p.sale ? dLabel(p.sale.date) : ''}</td><td class="num">${p.sale ? fmt2(p.sale.net) : ''}</td><td class="num">${p.sale ? fmt2(p.sale.vat) : ''}</td><td class="mono">${p.buyer}</td><td class="mono">${p.purchase ? esc(p.purchase.number) : '–'}</td><td>${p.purchase ? dLabel(p.purchase.date) : ''}</td><td class="num">${p.purchase ? fmt2(p.purchase.net) : ''}</td><td class="num">${p.purchase ? fmt2(p.purchase.vat) : ''}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">Nothing to fix.</td></tr>'}
      </tbody></table></div></div>
    <div class="card" data-tour="ic-cap"><h2>Purchase capacity · ${esc(C.periodLabel(period()))}</h2><p class="sub">Projected purchases = sales target × (1 − GP margin). Used = purchases booked + group sales to this company that it hasn't booked yet + planned deals. When a buyer's room runs out, its sellers' next deals go to the next buyer in their map (see Deal routing).</p>
      ${alerts.length ? `<div class="note warn">${alerts.slice(0, 12).map((a) => `<b>${a.buyer}</b> is AED ${fmt(a.over)} over its purchase plan. Send <b>${a.seller}</b>'s next deals to ${a.next.length ? a.next.map((n) => `<b>${n.code}</b> (${esc(n.name)}, AED ${fmtM(n.remaining)} room)`).join(', then ') : '<i>no mapped buyer with room left</i>'}.`).join('<br>')}</div>` : ''}
      <div class="tw" style="max-height:45vh"><table><thead><tr><th>Company</th><th class="num">GP margin</th><th class="num">Sales target</th><th class="num">Projected purchases</th><th class="num">Booked</th><th class="num">Group sales not yet booked</th><th class="num">Planned</th><th>Used</th><th class="num">Room left</th></tr></thead><tbody>
      ${cap.map((c) => `<tr><td>${c.code} · ${esc(c.name)}</td><td class="num">${c.gp == null ? '<span class="badge b-warn">not set</span>' : pct(c.gp, 2)}</td><td class="num">${fmt(c.target)}</td><td class="num">${fmt(c.projected)}</td><td class="num">${fmt(c.actual)}</td><td class="num">${fmt(c.unbooked)}</td><td class="num">${fmt(c.plannedIn)}</td><td>${c.projected ? meter(c.used / c.projected) : '–'}</td><td class="num">${c.remaining == null ? '–' : `<b style="color:${c.remaining < 0 ? 'var(--bad)' : 'inherit'}">${fmt(c.remaining)}</b>`}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  }

  // ================================================================ ROUTING
  function vRouting() {
    const d = derived();
    const r = ui.routeResult;
    const pm = state.planMonths;
    const dealMonth = ui.routeMonth || ui.ym;
    const maps = state.mapping;
    const sellers = [...new Set(maps.map((m) => m.seller))];
    const planned = [...(state.plannedDeals || [])].reverse();
    return `
    ${!maps.length ? '<div class="note warn">No buyer-seller map loaded yet. Fill in the template and load it under Setup.</div>' : ''}
    <div class="grid2">
    <div class="card" data-tour="rt-form"><h2>Where should the next deal go?</h2><p class="sub">Enter a real deal a group company is about to make. Mapped buyers are checked in priority order, and the first with enough purchase room (and within its share cap) is suggested. This is for upcoming deals only. Invoices already issued keep their real buyer.</p>
      <div class="row top">
        <label class="field">Seller<select id="rt-seller">${coOpts(ui.routeSeller || sellers[0] || '', '— seller —')}</select></label>
        <label class="field">Amount (AED, net)<input type="number" id="rt-amt" value="${ui.routeAmt || ''}" style="width:150px"></label>
        <label class="field">Channel<select id="rt-ch">${['VAT', 'BL', 'HK-HK'].map((c) => `<option ${c === ui.routeCh ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="field">Month<select id="rt-month">${pm.map((m) => `<option value="${m}" ${m === dealMonth ? 'selected' : ''}>${ymLabel(m)}</option>`).join('')}</select></label>
        <label class="field">Capacity measured over<select id="rt-basis"><option value="quarter" ${ui.routeBasis !== 'month' ? 'selected' : ''}>the quarter</option><option value="month" ${ui.routeBasis === 'month' ? 'selected' : ''}>the month</option></select></label>
        <label class="field">&nbsp;<button class="btn pri" data-act="route">Check</button></label></div>
      ${r ? `<div style="margin-top:12px">${r.sellerBl ? `<div class="note ${r.sellerBl.over ? 'warn' : ''}">BL this month for ${esc(ui.routeSeller)}: USD ${fmt(r.sellerBl.already / state.settings.usdRate)} already, USD ${fmt(r.sellerBl.after / state.settings.usdRate)} with this deal, against the USD ${fmt(state.settings.blCapUsd)} cap.${r.sellerBl.over ? ' <b>This deal would take the seller over the cap.</b> Book it in another month or through another seller.' : ''}</div>` : ''}${r.chosen ? `<div class="note">Suggested buyer: <b>${r.chosen.buyer} · ${esc(r.chosen.name)}</b>. Room left AED ${fmt(r.chosen.remaining)}.</div>` : (r.sellerBl && r.sellerBl.over ? '' : '<div class="note warn">No mapped buyer can take this deal. Split it, or add buyers to this seller\'s map.</div>')}
        <div class="tw"><table><thead><tr><th>Priority</th><th>Buyer</th><th class="num">Projected purchases</th><th class="num">Room left</th><th class="num">Already from this seller</th><th>Result</th></tr></thead><tbody>
        ${r.options.map((o) => `<tr><td class="num">${o.priority}</td><td>${o.buyer} · ${esc(o.name)}</td><td class="num">${fmt(o.projected)}</td><td class="num">${fmt(o.remaining)}</td><td class="num">${fmt(o.toBuyer)}</td><td>${o.ok ? '<span class="badge b-good">Can take it</span>' : `<span class="badge b-bad">${esc(o.reasons.join('; '))}</span>`}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">This seller has no mapped buyers.</td></tr>'}
        </tbody></table></div>
        ${r.chosen ? `<div class="row" style="margin-top:10px"><input type="text" id="rt-desc" placeholder="Deal reference / goods" style="min-width:260px"><button class="btn" data-act="plan-deal">Log as planned deal with ${r.chosen.buyer}</button></div>` : ''}</div>` : ''}
    </div>
    <div class="card" data-tour="rt-map"><h2>Buyer-seller map</h2><p class="sub">From the template you filled in. ${maps.length} links across ${sellers.length} sellers.</p>
      <select data-set="mapSeller">${coOpts(ui.mapSeller || '', 'All sellers')}</select>
      <div class="tw" style="max-height:50vh;margin-top:8px"><table><thead><tr><th>Seller</th><th>Priority</th><th>Buyer</th><th class="num">Max share</th><th>Channels</th><th>Goods</th></tr></thead><tbody>
      ${maps.filter((m) => !ui.mapSeller || m.seller === ui.mapSeller).sort((a, b) => a.seller.localeCompare(b.seller) || a.priority - b.priority).map((m) => `<tr><td class="mono">${m.seller}</td><td class="num">${m.priority}</td><td>${m.buyer} · ${esc(coName(m.buyer))}</td><td class="num">${m.maxShare == null ? '–' : pct(m.maxShare, 0)}</td><td class="small">${m.channels.join(', ')}</td><td class="small">${esc(m.goods)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No map loaded.</td></tr>'}
      </tbody></table></div></div></div>
    <div class="card"><h2>Planned deals</h2><p class="sub">Deals logged here count against the buyer's purchase room until you remove them. Remove a deal once its invoices are in Tally.</p>
      ${planned.some((p) => p.planId) ? '<div class="row" style="margin-bottom:8px"><button class="btn sm danger" data-act="clear-plan-log">Remove all deals logged from 15-day plans</button></div>' : ''}
      <div class="tw" style="max-height:40vh"><table><thead><tr><th>Month</th><th>Seller</th><th>Buyer</th><th>Channel</th><th class="num">Amount</th><th>Reference</th><th>Logged</th><th></th></tr></thead><tbody>
      ${planned.map((p) => `<tr><td>${ymLabel(p.month)}</td><td>${p.seller} · ${esc(coName(p.seller))}</td><td>${p.buyer} · ${esc(coName(p.buyer))}</td><td>${p.channel}</td><td class="num">${fmt(p.amount)}</td><td>${esc(p.desc)}${p.date ? ` <span class="muted small">· ${dLabel(p.date)}</span>` : ''}</td><td class="small">${dLabel(p.at)}</td><td><button class="btn sm danger" data-act="rm-plan" data-id="${p.id}">Remove</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">No planned deals.</td></tr>'}
      </tbody></table></div></div>`;
  }

  // ================================================================ 15-DAY PLAN
  function vPlan() {
    const P = ui.plan;
    const S = state.settings;
    const missing = [];
    if (!Object.keys(state.gp).length) missing.push('GP margins');
    if (!state.mapping.length) missing.push('buyer-seller map');
    if (!(state.products || []).length) missing.push('product map');
    const head = `<div class="card" data-tour="plan-head"><div class="card-head"><div><h2>Deal plan for the next ${S.planDays} days</h2>
      <p class="sub">For each company and channel: the quarter's remaining target, paced evenly over the days left in the quarter, gives what has to be booked in the next ${S.planDays} days. VAT sales go to mapped group buyers in priority order, within each buyer's purchase room and share cap, using the products in the product map. BL and HK-to-HK sales go to external buyers. BL stays under USD ${fmt(S.blCapUsd)} a month. Deals already logged as planned are counted, so generating the plan again doesn't double-count them.</p>
      ${missing.length ? `<div class="note warn">Not loaded yet: ${missing.join(', ')}. The plan still works but will be less specific. Load them under Setup.</div>` : ''}
      <div class="note">Each line is a deal to steer to that company. The e-invoice is issued once the deal is done, from its contract and delivery or shipping documents, within 14 business days.</div></div>
      <div class="row"><label class="field">Days<input type="number" data-setting="planDays" value="${S.planDays}" style="width:70px"></label>
      <label class="field">&nbsp;<button class="btn pri" data-act="gen-plan">Generate plan from ${dLabel(C.addDays(ui.asAt, 1))}</button></label></div></div></div>`;
    if (!P) return head + '<div class="card empty"><h3>No plan generated yet</h3><p>Click <b>Generate plan</b>. It runs from the day after the as-at date.</p></div>';
    const tot = C.sum(P.deals, (d) => d.net), vatTot = C.sum(P.deals, (d) => d.vat), grp = P.deals.filter((d) => d.isGroup);
    const unpl = C.sum(P.unplaced, (u) => u.unplaced);
    const byCo = {};
    P.needs.forEach((n) => { const o = byCo[n.code] = byCo[n.code] || { code: n.code, name: n.name, VAT: 0, BL: 0, 'HK-HK': 0, need: 0, planned: 0, unplaced: 0, notes: [] }; o[n.channel] += n.planned; o.need += n.need; o.planned += n.planned; o.unplaced += n.unplaced; o.notes.push(...n.notes.map((x) => n.channel + ': ' + x)); });
    const f = ui.planFilter || '';
    const deals = P.deals.filter((d) => !f || d.seller === f || d.buyer === f);
    return head + `
    <div class="kpis">
      <div class="kpi"><div class="l">Window</div><div class="v" style="font-size:17px">${dLabel(P.from)} – ${dLabel(P.to)}</div><div class="n">${P.bizDays.length} business days</div></div>
      <div class="kpi"><div class="l">Deals planned</div><div class="v">${fmt(P.deals.length)}</div><div class="n">${grp.length} inter-company (VAT)</div></div>
      <div class="kpi"><div class="l">Sales to book (net)</div><div class="v">AED ${fmtM(tot)}</div><div class="n">VAT on top AED ${fmtM(vatTot)}</div></div>
      <div class="kpi ${unpl > 0 ? 'bad' : 'good'}"><div class="l">Couldn't be placed</div><div class="v">AED ${fmtM(unpl)}</div><div class="n">${P.unplaced.length} company/channel line(s). See the notes</div></div>
    </div>
    <div class="card"><div class="card-head"><div><h2>By company</h2><p class="sub">What each company needs to book in the window to stay on its quarterly pace.</p></div></div>
      <div class="tw" style="max-height:45vh"><table><thead><tr><th>Company</th><th class="num">Needed</th><th class="num">VAT</th><th class="num">BL</th><th class="num">HK-HK</th><th class="num">Not placed</th><th>Notes</th></tr></thead><tbody>
      ${Object.values(byCo).sort((a, b) => b.need - a.need).map((o) => `<tr class="click" data-planco="${o.code}"><td>${o.code} · ${esc(o.name)}</td><td class="num">${fmt(o.need)}</td><td class="num">${fmt(o.VAT)}</td><td class="num">${fmt(o.BL)}</td><td class="num">${fmt(o['HK-HK'])}</td><td class="num" style="${o.unplaced >= 1 ? 'color:var(--bad);font-weight:600' : ''}">${fmt(o.unplaced)}</td><td class="small">${esc([...new Set(o.notes)].join('; '))}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Every company is on pace. Nothing needed in this window.</td></tr>'}
      </tbody></table></div></div>
    <div class="card" data-tour="plan-deals"><div class="card-head"><div><h2>Deals by date</h2><p class="sub">${deals.length} line(s)${f ? ` involving ${f}` : ''}. An inter-company line is a sale for the seller and a purchase for the buyer, with the same net and VAT. "Supplier cost" is what the seller's own purchase should come to at its GP margin.</p></div>
      <select data-set="planFilter">${coOpts(f, 'All companies')}</select><button class="btn sm" data-act="export-plan">Export to Excel</button><button class="btn sm pri" data-act="log-plan">Log all as planned deals</button></div>
      <div class="tw"><table><thead><tr><th>Date</th><th>Seller</th><th>Channel</th><th>Buyer</th><th>Product</th><th class="num">Qty</th><th class="num">Net</th><th class="num">VAT 5%</th><th class="num">Gross</th><th class="num">Supplier cost</th><th></th></tr></thead><tbody>
      ${deals.slice(0, 600).map((d) => `<tr><td>${dLabel(d.date)}</td><td>${d.seller} · ${esc(d.sellerName)}</td><td>${d.channel}</td><td>${d.isGroup ? `<b>${d.buyer}</b> · ${esc(d.buyerName)}` : `<span class="muted">${esc(d.buyerName)}</span>`}</td><td>${esc(d.product || '–')}</td><td class="num">${d.qty == null ? '' : fmt(d.qty, 3) + ' ' + esc(d.unit)}</td><td class="num">${fmt2(d.net)}</td><td class="num">${d.vat ? fmt2(d.vat) : ''}</td><td class="num">${fmt2(d.gross)}</td><td class="num">${d.supplierCost == null ? '–' : fmt(d.supplierCost)}</td><td>${d.dealId ? '<span class="badge b-good">Confirmed</span>' : `<button class="btn sm" data-act="confirm-line" data-i="${P.deals.indexOf(d)}">Confirm…</button>`}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">No deals.</td></tr>'}
      </tbody></table></div>${deals.length > 600 ? '<p class="small muted">First 600 shown. Export for all.</p>' : ''}</div>`;
  }

  // ================================================================ DEAL DESK
  const DSTAT = (d) => {
    const needP = d.isGroup, sOk = d.post && d.post.sale && d.post.sale.ok, pOk = d.post && d.post.purchase && d.post.purchase.ok;
    const failed = d.post && ((d.post.sale && !d.post.sale.ok) || (d.post.purchase && !d.post.purchase.ok));
    if (sOk && (!needP || pOk)) return ['Posted to Tally', 'b-good'];
    if (sOk || pOk) return [failed ? 'Partly posted – error' : 'Partly posted', 'b-warn'];
    if (failed) return ['Tally rejected', 'b-bad'];
    return ['Confirmed – not posted', 'b-acc'];
  };
  function newDealFrom(line) {
    const co = (c) => state.companies.find((x) => x.code === c) || {};
    const d = line ? {
      seller: line.seller, sellerName: line.sellerName, buyer: line.isGroup ? line.buyer : '', buyerName: line.isGroup ? line.buyerName : '', isGroup: line.isGroup,
      channel: line.channel, product: line.product, unit: line.unit, qty: '', rate: '', currency: 'AED', fx: 1,
      netCcy: line.net, invoiceDate: line.date, tradeDate: line.date, creditDays: 90, planLine: P_KEY(line),
    } : { seller: ui.company || '', channel: 'VAT', currency: 'AED', fx: 1, creditDays: 90, isGroup: false };
    if (d.seller) d.sellerName = co(d.seller).name;
    return d;
  }
  const P_KEY = (l) => [l.date, l.seller, l.buyer, l.channel, l.net].join('|');
  function vDeals() {
    const S = state.settings, f = ui.dealForm;
    const hol = new Set(S.holidays || []);
    let form = '';
    if (f) {
      C.dealCompute(f);
      const miss = C.dealMissing(f), warn = C.dealWarnings(f, hol);
      const inp = (k, label, type, w, extra) => `<label class="field">${label}<input type="${type || 'text'}" data-df="${k}" value="${esc(f[k] == null ? '' : f[k])}" style="width:${w || 150}px" ${extra || ''}></label>`;
      form = `<div class="card" data-tour="deal-form"><h2>${f.id ? 'Edit deal' : 'Confirm deal'}${f.planLine ? ' <span class="badge b-acc">from 15-day plan</span>' : ''}</h2>
        <p class="sub">Enter the real deal as agreed. The entry posted to Tally is built from these details, not from the plan's figures. Required: invoice number and date, contract or PO, delivery or BL reference and date, and the amount.</p>
        <div class="row top">
          <label class="field">Seller<select data-df="seller">${coOpts(f.seller, '— seller —')}</select></label>
          <label class="field">Channel<select data-df="channel">${['VAT', 'BL', 'HK-HK'].map((c) => `<option ${c === f.channel ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
          <label class="field">Buyer (group company)<select data-df="buyer">${coOpts(f.buyer, '— not a group company —')}</select></label>
          ${f.buyer ? '' : inp('buyerName', 'Buyer name (as in Tally)', 'text', 240)}
        </div>
        <div class="row top" style="margin-top:8px">
          ${inp('product', 'Product', 'text', 200)}${inp('qty', 'Quantity', 'number', 110, 'step="0.001"')}${inp('unit', 'Unit', 'text', 60)}
          ${inp('rate', 'Rate per unit', 'number', 120, 'step="0.0001"')}
          <label class="field">Currency<select data-df="currency">${['AED', 'USD'].map((c) => `<option ${c === f.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
          ${f.currency !== 'AED' ? inp('fx', 'FX to AED', 'number', 90, 'step="0.0001"') : ''}
          ${f.qty && f.rate ? '' : inp('netCcy', `Net amount (${f.currency})`, 'number', 140, 'step="0.01"')}
        </div>
        <div class="row top" style="margin-top:8px">
          ${inp('invoiceNo', 'Invoice number', 'text', 150)}${inp('invoiceDate', 'Invoice date', 'date', 150)}
          ${inp('contractRef', 'Contract / PO ref', 'text', 150)}${inp('deliveryRef', f.channel === 'BL' ? 'BL number' : 'Delivery note / transfer ref', 'text', 170)}
          ${inp('tradeDate', f.channel === 'BL' ? 'BL on-board date' : 'Delivery date', 'date', 150)}${inp('creditDays', 'Credit days', 'number', 90)}
          ${inp('notes', 'Notes', 'text', 220)}
        </div>
        <div class="note">Net AED <b>${fmt2(f.net)}</b> · VAT ${pct(f.vatRate, 0)} AED <b>${fmt2(f.vat)}</b> · Gross AED <b>${fmt2(f.gross)}</b>${f.isGroup ? ` · Posts as a sale in ${esc(f.seller)} and a purchase in ${esc(f.buyer)}` : ''}${f.tradeDate ? ` · E-invoice due by ${dLabel(addBizDays(f.tradeDate, S.einvoiceLimitBizDays))}` : ''}${f.invoiceDate ? ` · Collection due ${dLabel(C.addDays(f.invoiceDate, +f.creditDays || 0))}` : ''}</div>
        ${warn.length ? `<div class="note warn">${warn.map(esc).join('<br>')}</div>` : ''}
        ${miss.length ? `<div class="small" style="color:var(--bad)">Still needed: ${miss.join(', ')}</div>` : ''}
        <div class="row" style="margin-top:10px"><button class="btn pri" data-act="save-deal" ${miss.length ? 'disabled' : ''}>Save as confirmed</button><button class="btn" data-act="cancel-deal">Cancel</button></div></div>`;
    }
    const deals = [...(state.deals || [])].reverse();
    const fl = ui.dealFilter || 'all';
    const shown = deals.filter((d) => fl === 'all' || (fl === 'todo' && DSTAT(d)[0] !== 'Posted to Tally') || (fl === 'posted' && DSTAT(d)[0] === 'Posted to Tally'));
    const br = bankRec(); const paid = new Map();
    br.lines.forEach((l) => { const r = br.res.get(l.id); (r.invoices || []).forEach((v) => paid.set(v.key, l.date)); });
    const coll = deals.filter((d) => d.invoiceDate).map((d) => {
      const due = C.addDays(d.invoiceDate, +d.creditDays || 0), pd = paid.get(`${d.seller}|S|${String(d.invoiceNo).toUpperCase()}`);
      const left = C.daysBetween(ui.asAt, due);
      return { d, due, pd, left };
    }).sort((a, b) => (a.due < b.due ? -1 : 1));
    return `${form}
    <div class="card" data-tour="deal-list"><div class="card-head"><div><h2>Confirmed deals</h2><p class="sub">Deals the deal desk has confirmed with their invoice details. <b>Post to Tally</b> sends the entry to Tally through the connector and shows Tally's reply. A group sale is posted in both books. Posted deals count in the tracker straight away; the next Tally export replaces them.</p></div>
      <div class="seg">${[['todo', 'To post'], ['posted', 'Posted'], ['all', 'All']].map(([k, l]) => `<button data-dfil="${k}" class="${fl === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${f ? '' : '<button class="btn pri" data-act="new-deal">New deal…</button>'}</div>
      <div class="tw"><table><thead><tr><th>Invoice</th><th>Seller</th><th>Buyer</th><th>Ch.</th><th>Product</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th><th>Documents</th><th>Status</th><th>Tally</th><th></th></tr></thead><tbody>
      ${shown.map((d) => { const [st, cls] = DSTAT(d); const sideTxt = (side, label) => { const r = d.post && d.post[side]; if (!r) return ''; return `<div class="small">${label}: ${r.ok ? `<span style="color:var(--good)">created${r.vchId ? ' (id ' + esc(r.vchId) + ')' : ''}</span>` : `<span style="color:var(--bad)">${esc(r.error || r.lineErrors.join('; ') || 'rejected')}</span>`} <span class="muted">${esc((r.at || '').replace('T', ' ').slice(0, 16))}</span></div>`; };
        const canPost = st !== 'Posted to Tally';
        const fixSide = ['sale', 'purchase'].find((sd) => { const r = d.post && d.post[sd]; return r && !r.ok && r.missingLedger && r.missingLedger === C.tallyPartyOf(state, d, sd); });
        const cfgSide = ['sale', 'purchase'].find((sd) => { const r = d.post && d.post[sd]; return r && !r.ok && r.missingLedger && r.missingLedger !== C.tallyPartyOf(state, d, sd); });
        const fixHtml = fixSide ? (() => { const m = C.tallyPartyLedgerXml(state, d, fixSide); return `<div class="note warn small" style="margin:6px 0">"${esc(m.party)}" isn't a ledger in ${esc(m.company)} yet. <button class="btn sm pri" data-act="create-party" data-id="${d.id}" data-side="${fixSide}">Create ledger under ${m.parent} and post again</button></div>`; })()
          : cfgSide ? `<div class="note warn small" style="margin:6px 0">"${esc(d.post[cfgSide].missingLedger)}" isn't a ledger in Tally. Correct the ledger name under Setup → Tally connection, or create it in Tally, then post again.</div>` : '';
        return `<tr><td><span class="mono">${esc(d.invoiceNo)}</span><div class="small muted">${dLabel(d.invoiceDate)}</div></td><td class="mono">${d.seller}</td><td>${d.isGroup ? `<span class="mono">${d.buyer}</span>` : esc(d.buyerName)}</td><td>${d.channel}</td><td class="small">${esc(d.product || '')}${d.qty ? `<div class="muted">${fmt(+d.qty, 3)} ${esc(d.unit || '')} @ ${fmt(+d.rate, 2)} ${d.currency}</div>` : ''}</td><td class="num">${fmt2(d.net)}</td><td class="num">${fmt2(d.vat)}</td><td class="num">${fmt2(d.gross)}</td><td class="small">PO ${esc(d.contractRef)}<div>${d.channel === 'BL' ? 'BL' : 'DN'} ${esc(d.deliveryRef)} · ${dLabel(d.tradeDate)}</div></td><td><span class="badge ${cls}">${st}</span></td><td>${sideTxt('sale', 'Sale in ' + d.seller)}${d.isGroup ? sideTxt('purchase', 'Purchase in ' + d.buyer) : ''}${fixHtml}
          <details><summary>Preview entry</summary><pre class="small mono" style="white-space:pre-wrap;max-width:420px">${esc(prettyXml(C.tallyXml(state, d, 'sale')))}${d.isGroup ? '\n\n' + esc(prettyXml(C.tallyXml(state, d, 'purchase'))) : ''}</pre></details></td>
          <td>${canPost ? `<div class="inl"><button class="btn sm pri" data-act="post-deal" data-id="${d.id}">Post to Tally</button>${d.post && (d.post.sale || d.post.purchase) ? '' : `<button class="btn sm" data-act="edit-deal" data-id="${d.id}">Edit</button><button class="btn sm danger" data-act="del-deal" data-id="${d.id}">Delete</button>`}</div>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="12" class="empty">No confirmed deals yet. Confirm one from the 15-day plan, or use New deal.</td></tr>'}
      </tbody></table></div></div>
    <div class="card" data-tour="deal-bank"><div class="card-head"><div><h2>For the banking department: collections and payments</h2><p class="sub">From confirmed deals: what each seller should collect and, for group deals, what the buyer should pay, with the due date from the credit days. A payment shows as received once the bank statement is matched to the invoice. Late payment is fine and never holds up invoicing.</p></div><button class="btn sm" data-act="export-coll">Export</button></div>
      <div class="tw" style="max-height:45vh"><table><thead><tr><th>Due</th><th>Invoice</th><th>Collect (seller)</th><th>Pay (buyer)</th><th class="num">Gross AED</th><th>Status</th></tr></thead><tbody>
      ${coll.map((c) => `<tr><td>${dLabel(c.due)}</td><td class="mono">${esc(c.d.invoiceNo)}</td><td>${c.d.seller} · ${esc(c.d.sellerName || coName(c.d.seller))}</td><td>${c.d.isGroup ? c.d.buyer + ' · ' + esc(coName(c.d.buyer)) : esc(c.d.buyerName) + ' <span class="muted small">(external)</span>'}</td><td class="num">${fmt2(c.d.gross)}</td><td>${c.pd ? `<span class="badge b-good">Received ${dLabel(c.pd)}</span>` : c.left < 0 ? `<span class="badge b-warn">${-c.left} days past due</span>` : `<span class="badge b-n">Due in ${c.left} days</span>`}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nothing yet.</td></tr>'}
      </tbody></table></div></div>`;
  }
  const prettyXml = (x) => x.replace(/></g, '>\n<').replace(/\n<\/(AMOUNT|LEDGERNAME|ISDEEMEDPOSITIVE|DATE|VOUCHERTYPENAME|VOUCHERNUMBER|REFERENCE|REFERENCEDATE|PARTYLEDGERNAME|NARRATION|PERSISTEDVIEW|VERSION|TALLYREQUEST|TYPE|ID|SVCURRENTCOMPANY)>/g, '</$1>');
  function tallySetup() {
    const T = state.settings.tally, L = T.ledgers;
    const ping = ui.tallyPing;
    const lab = { salesVAT: 'Sales ledger – VAT sales', salesBL: 'Sales ledger – BL exports', salesHK: 'Sales ledger – HK to HK', purchVAT: 'Purchase ledger – VAT', purchBL: 'Purchase ledger – BL', purchHK: 'Purchase ledger – HK to HK', outVAT: 'Output VAT ledger', inVAT: 'Input VAT ledger' };
    return `<div class="card" data-tour="tally-setup"><h2>Tally connection</h2><p class="sub">Confirmed deals are posted through the Tally connector (<span class="mono">tally-connector/tally_bridge.py</span>). It runs on a machine that can reach Tally's XML port. Ledger and voucher type names must match Tally exactly. A party ledger (the buyer, or the seller in a purchase) must already exist in that company.</p>
      <div class="row">${Store.mode === 'server' ? '<span class="small muted">Deals are posted from the server to Tally (TALLY_URL in the server\'s .env).</span>' : `<label class="field">Connector address<input type="text" data-tset="bridgeUrl" value="${esc(T.bridgeUrl)}" style="width:220px"></label>`}
      <label class="field">&nbsp;<button class="btn" data-act="tally-ping">Test connection</button></label>
      ${ping ? (ping.ok ? `<span class="badge b-good">Connected to Tally at ${esc(ping.tally_url)}</span><span class="small muted">${ping.companies.length} compan${ping.companies.length === 1 ? 'y' : 'ies'} open</span>` : `<span class="badge b-bad">${esc(ping.error)}</span>`) : ''}</div>
      <div class="row top" style="margin-top:10px"><label class="field">Sales voucher type<input type="text" data-tset="vchSales" value="${esc(T.vchSales)}"></label><label class="field">Purchase voucher type<input type="text" data-tset="vchPurchase" value="${esc(T.vchPurchase)}"></label>
      ${Object.entries(lab).map(([k, l]) => `<label class="field">${l}<input type="text" data-tset="ledgers.${k}" value="${esc(L[k])}"></label>`).join('')}</div>
      <details style="margin-top:10px"><summary>Company names in Tally (only if they differ from the legal names)</summary>
        <datalist id="tally-cos">${(ping && ping.companies || []).map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
        <div class="tw" style="max-height:40vh;margin-top:8px"><table><thead><tr><th>Code</th><th>Legal name</th><th>Name in Tally</th></tr></thead><tbody>
        ${state.companies.map((c) => `<tr><td class="mono">${c.code}</td><td>${esc(c.name)}</td><td><input type="text" list="tally-cos" data-tco="${c.code}" value="${esc((T.companyNames || {})[c.code] || '')}" placeholder="${esc(c.name)}" style="width:320px"></td></tr>`).join('')}
        </tbody></table></div></details></div>`;
  }

  // ================================================================ VAT RETURNS
  function vVat() {
    const d = derived();
    if (!ui.vatCo) ui.vatCo = ui.company || state.companies[0].code;
    const rets = state.vatReturns.filter((r) => !ui.vatAll ? r.code === ui.vatCo : true).sort((a, b) => (a.from < b.from ? 1 : -1));
    const tol = state.settings.vatTolerance;
    const F = C.VAT_FIELDS;
    const rowsFor = (r) => { const b = C.booksForVat(d.idx, r.code, r.from, r.to); return F.map(([k]) => ({ k, filed: +r[k] || 0, books: b[k], diff: (+r[k] || 0) - b[k] })); };
    const yearStart = (state.planMonths[0] || today.slice(0, 7)) + '-01';
    return `
    <div class="card"><h2>Add a filed VAT return</h2><p class="sub">Enter the figures as filed on the VAT 201 return. They're compared with the books built from the Tally uploads for the same dates: standard-rated = invoices with VAT; zero-rated = BL exports with no VAT. HK-to-HK sales are outside the scope of UAE VAT and are left out.</p>
      <div class="row top">
        <label class="field">Company<select id="vr-co">${coOpts(ui.vatCo)}</select></label>
        <label class="field">Period from<input type="date" id="vr-from" value="${yearStart}"></label>
        <label class="field">to<input type="date" id="vr-to" value="${yearStart.slice(0, 5)}03-31"></label>
        ${F.map(([k, l]) => `<label class="field">${l}<input type="number" step="0.01" id="vr-${k}" style="width:150px"></label>`).join('')}
        <label class="field">Filed on<input type="date" id="vr-filed"></label>
        <label class="field">&nbsp;<button class="btn pri" data-act="add-vat">Add return</button></label></div></div>
    <div class="card" data-tour="vat-cmp"><div class="card-head"><div><h2>Filed vs books</h2><p class="sub">A difference over AED ${tol} is flagged. Inter-company VAT also has to agree between seller and buyer: see Inter-company.</p></div>
      <label class="small"><input type="checkbox" data-act="vat-all" ${ui.vatAll ? 'checked' : ''}> All companies</label></div>
      ${rets.map((r) => { const rows = rowsFor(r); const bad = rows.filter((x) => Math.abs(x.diff) > tol).length; return `<div class="preview"><div class="row"><b>${r.code} · ${esc(coName(r.code))}</b><span class="small">${dLabel(r.from)} – ${dLabel(r.to)}${r.filed ? ' · filed ' + dLabel(r.filed) : ''}</span>${bad ? `<span class="badge b-bad">${bad} difference(s)</span>` : '<span class="badge b-good">Agrees with books</span>'}<button class="btn sm danger" data-act="rm-vat" data-id="${r.id}">Remove</button></div>
        <table style="margin-top:6px"><thead><tr><th>Box</th><th class="num">Filed</th><th class="num">Books (Tally)</th><th class="num">Difference</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${F.find((f) => f[0] === x.k)[1]}</td><td class="num">${fmt2(x.filed)}</td><td class="num">${fmt2(x.books)}</td><td class="num" style="${Math.abs(x.diff) > tol ? 'color:var(--bad);font-weight:600' : ''}">${fmt2(x.diff)}</td></tr>`).join('')}</tbody></table></div>`; }).join('') || '<div class="empty">No VAT returns entered for this company yet.</div>'}
    </div>`;
  }

  // ================================================================ SETUP
  function vSetup() {
    const S = state.settings;
    const d = state.companies.length ? derived() : null;
    const unresolved = {};
    if (d) d.idx.all.forEach((v) => { if (!v.partyCode && v.party) { const k = C.norm(v.party); unresolved[k] = unresolved[k] || { name: v.party, n: 0, amt: 0 }; unresolved[k].n++; unresolved[k].amt += v.gross; } });
    const un = Object.values(unresolved).sort((a, b) => b.amt - a.amt).slice(0, 60);
    const gpSet = Object.keys(state.gp).length;
    return `<div class="grid2" data-tour="setup-load">
    <div class="card"><h2>1 · Plan workbook</h2><p class="sub">Turnover_Plan_and_E-Invoicing_Tracker.xlsx: companies, TRNs, phases and monthly targets for each channel. Load it again whenever the targets change.</p>
      <button class="btn pri" data-act="load-plan">Load plan workbook…</button>
      ${state.planLoadedAt ? `<p class="small muted">Loaded ${dLabel(state.planLoadedAt.slice(0, 10))}: ${state.companies.length} companies, ${state.planMonths.length} months (${ymLabel(state.planMonths[0])}–${ymLabel(state.planMonths[state.planMonths.length - 1])}).</p>` : ''}</div>
    <div class="card"><h2>2 · Buyer-seller map and GP margins</h2><p class="sub">The filled template (Buyer-Seller Mapping and GP Margins 2027.xlsx): GP margins, the buyer-seller map and the product map. Each sheet in the file replaces the matching data in the app.</p>
      <button class="btn pri" data-act="load-map" ${state.companies.length ? '' : 'disabled'}>Load mapping workbook…</button>
      ${state.mappingLoadedAt ? `<p class="small muted">Loaded ${dLabel(state.mappingLoadedAt.slice(0, 10))}: ${state.mapping.length} buyer-seller links, ${gpSet} GP margins, ${(state.products || []).length} product rows. A file with only some of these sheets updates only those.</p>` : ''}</div>
    </div>
    <div class="card"><h2>Matching rules</h2><div class="row top">
      <label class="field">Payment before invoice: up to (days)<input type="number" data-setting="bankWindowDays" value="${S.bankWindowDays}" style="width:90px"></label>
      <label class="field">Payment after invoice: up to (days)<input type="number" data-setting="bankLateDays" value="${S.bankLateDays}" style="width:90px"></label>
      <label class="field">Bank amount tolerance (AED)<input type="number" step="0.01" data-setting="bankTolAbs" value="${S.bankTolAbs}" style="width:90px"></label>
      <label class="field">…or % of amount (for FX)<input type="number" step="0.001" data-setting="bankTolPct" value="${S.bankTolPct}" style="width:90px"></label>
      <label class="field">E-invoice limit (business days)<input type="number" data-setting="einvoiceLimitBizDays" value="${S.einvoiceLimitBizDays}" style="width:90px"></label>
      <label class="field">Inter-company tolerance (AED)<input type="number" step="0.01" data-setting="icTolerance" value="${S.icTolerance}" style="width:90px"></label>
      <label class="field">Inter-company date window (days)<input type="number" data-setting="icWindowDays" value="${S.icWindowDays}" style="width:90px"></label>
      <label class="field">BL monthly cap per company (USD)<input type="number" data-setting="blCapUsd" value="${S.blCapUsd}" style="width:130px"></label>
      <label class="field">USD → AED rate<input type="number" step="0.0001" data-setting="usdRate" value="${S.usdRate}" style="width:90px"></label>
      <label class="field">VAT return tolerance (AED)<input type="number" step="0.01" data-setting="vatTolerance" value="${S.vatTolerance}" style="width:90px"></label></div>
      <label class="field" style="margin-top:10px">Public holidays, one date per line (YYYY-MM-DD). Saturday and Sunday are always non-business days.<textarea data-setting="holidays" rows="3" style="width:100%">${esc((S.holidays || []).join('\n'))}</textarea></label></div>
    <div class="card"><h2>Party names → group companies</h2><p class="sub">Inter-company matching needs to know which Tally party names are group companies. Names and TRNs from the plan are recognised automatically. Here are the largest parties that weren't. If any of them is a group company, pick it.</p>
      ${Object.keys(state.aliases).length ? `<div class="pill-list" style="margin-bottom:10px">${Object.entries(state.aliases).map(([a, c]) => `<span class="badge b-acc">${esc(a)} → ${c} <a href="#" data-rm-alias="${esc(a)}">✕</a></span>`).join('')}</div>` : ''}
      <div class="tw" style="max-height:40vh"><table><thead><tr><th>Party name in Tally</th><th class="num">Vouchers</th><th class="num">Gross AED</th><th>Group company?</th></tr></thead><tbody>
      ${un.map((u) => `<tr><td>${esc(u.name)}</td><td class="num">${u.n}</td><td class="num">${fmt(u.amt)}</td><td><select data-alias="${esc(u.name)}">${coOpts('', '— not a group company —')}</select></td></tr>`).join('') || '<tr><td colspan="4" class="empty">All party names resolved, or nothing uploaded yet.</td></tr>'}
      </tbody></table></div></div>
    ${tallySetup()}
    <div class="card"><h2>Demo data</h2><p class="sub">Sample data for 8 companies, 1 Jan to 15 Feb 2027, to see how the app works. Loading it <b>replaces</b> whatever is loaded now, so download a backup first if you have real data in here.</p>
      <div class="row"><button class="btn" data-act="load-demo">Load demo data</button><button class="btn" data-act="tour">Start tour</button></div></div>
    <div class="card"><h2>Backup</h2><p class="sub">Everything is stored in this browser on this Mac. Download a backup regularly, and restore it to move to another machine.</p>
      <div class="row"><button class="btn" data-act="backup">Download backup</button><button class="btn" data-act="restore">Restore from backup…</button><button class="btn danger" data-act="wipe">Erase all data</button></div></div>`;
  }

  // ================================================================ actions
  const ACT = {
    async 'load-plan'() {
      const [f] = await pickFiles('.xlsx,.xls'); if (!f) return;
      try {
        const { sheets } = await readSheets(f);
        const p = C.readPlanWorkbook(sheets);
        state.companies = p.companies; state.targets = p.targets; state.planMonths = p.months; state.planLoadedAt = new Date().toISOString();
        defaultPeriod(); save(); invalidate(); render();
        const over = C.blTargetsOverCap(state);
        toast(`Plan loaded: ${p.companies.length} companies, ${p.months.length} months.` + (over.length ? ` Warning: ${over.length} BL monthly target(s) are above the USD ${fmt(state.settings.blCapUsd)} cap (e.g. ${over[0].code} ${ymLabel(over[0].month)}).` : ' All BL monthly targets are within the USD cap.'));
        if (Object.values(p.targets).every((t) => Object.values(t).every((ch) => Object.values(ch).every((v) => !v)))) setTimeout(() => toast('The targets came through as zero. Open the workbook in Excel, save it, and load it again so the formula results are stored in the file.'), 3600);
      } catch (e) { toast('Could not read the plan: ' + e.message); }
    },
    async 'load-map'() {
      const [f] = await pickFiles('.xlsx,.xls'); if (!f) return;
      try {
        const { sheets } = await readSheets(f);
        const m = C.readMappingWorkbook(sheets, state.companies.map((c) => c.code));
        const got = [];
        if (m.hasGp) { state.gp = m.gp; got.push(`${Object.keys(m.gp).length} GP margins`); }
        if (m.hasMap) { state.mapping = m.mapping; got.push(`${m.mapping.length} buyer-seller links`); }
        if (m.products) { state.products = m.products; got.push(`${m.products.length} product rows`); }
        if (!got.length) return toast('Nothing recognised in that file. It needs a "GP margins" sheet, per-company sheets with a "Buyer code" column, or a "Product map" sheet.');
        state.mappingLoadedAt = new Date().toISOString();
        save(); invalidate(); render();
        toast(`Loaded ${got.join(', ')}.${m.warnings.length ? ' ' + m.warnings.length + ' warning(s): ' + m.warnings.slice(0, 2).join(' ') : ''}`);
      } catch (e) { toast('Could not read the mapping: ' + e.message); }
    },
    async 'pick-tally'() {
      const files = await pickFiles('.xlsx,.xls,.csv', true);
      for (const f of files) {
        try {
          const { sheets, names } = await readSheets(f);
          const rows = sheets[names[0]];
          const parsed = C.parseTally(rows, {});
          const head = rows.slice(0, 6).map((r) => (r || []).join(' ')).join(' ');
          ui.pending.tally.push({ file: f.name, parsed, code: guessCompany(f.name + ' ' + head) || '' });
        } catch (e) { toast(`${f.name}: ${e.message}`); }
      }
      render();
    },
    'drop-pend'(el) { ui.pending.tally.splice(+el.dataset.i, 1); render(); },
    'commit-tally'() {
      const p = ui.pending.tally;
      if (p.some((x) => !x.code)) return toast('Choose the company for each file first.');
      const at = new Date().toISOString().slice(0, 19);
      let n = 0;
      p.forEach((x) => { if (x.parsed.vouchers.length) { const u = C.addTally(state, x.code, x.parsed, { file: x.file, at }); n += u.added + u.replaced; } });
      ui.pending.tally = []; save(); invalidate(); render(); toast(`${n} vouchers added or updated.`);
    },
    async 'pick-bank'() {
      const [f] = await pickFiles('.xlsx,.xls,.csv'); if (!f) return;
      const code = $('#bank-co').value, bank = $('#bank-name').value.trim();
      try {
        const { sheets, names } = await readSheets(f);
        const rows = sheets[names[0]];
        const parsed = C.parseBank(rows);
        const ds = parsed.lines.map((l) => l.date).sort();
        const head = rows.slice(0, 8).map((r) => (r || []).join(' ')).join(' ');
        ui.pending.bank = { file: f.name, parsed, code: code || guessCompany(f.name + ' ' + head) || '', bank: bank || '', from: ds[0], to: ds[ds.length - 1] };
        render();
      } catch (e) { toast(`${f.name}: ${e.message}`); }
    },
    'drop-bank'() { ui.pending.bank = null; render(); },
    'commit-bank'() {
      const b = ui.pending.bank; const code = $('#bank-co').value, bank = $('#bank-name').value.trim();
      if (!code) return toast('Choose the company.');
      if (!bank) return toast('Enter the bank / account name.');
      const u = C.addBank(state, code, bank, b.parsed, { file: b.file, at: new Date().toISOString().slice(0, 19) });
      ui.pending.bank = null; save(); invalidate(); render(); toast(`${u.added} bank lines added${u.duplicates ? `, ${u.duplicates} already loaded` : ''}.`);
    },
    'rm-upload'(el) {
      if (!el.classList.contains('arm')) { el.classList.add('arm'); el.textContent = 'Click to confirm'; setTimeout(() => { el.classList.remove('arm'); el.textContent = 'Remove'; }, 3000); return; }
      C.removeUpload(state, el.dataset.id); save(); invalidate(); render(); toast('Upload removed.');
    },
    match(el) {
      const id = el.dataset.id; const k = $(`[data-match-sel="${id}"]`).value;
      if (!k) return toast('Pick an invoice first.');
      state.bankDecisions[id] = { type: 'match', invoiceKeys: [k], at: today }; save(); invalidate(); render();
    },
    explain(el) {
      const id = el.dataset.id; const reason = $(`[data-reason="${id}"]`).value; const ref = $(`[data-ref="${id}"]`).value.trim();
      if (/group companies/.test(reason) && !ref) return toast('Enter the transfer reference (e.g. ICL-C07-C12-001).');
      state.bankDecisions[id] = { type: 'explain', reason, ref, at: today }; save(); invalidate(); render();
    },
    unmatch(el) { state.bankDecisions[el.dataset.id] = { type: 'open', at: today }; save(); invalidate(); render(); },
    reopen(el) { delete state.bankDecisions[el.dataset.id]; save(); invalidate(); render(); },
    route() {
      ui.routeSeller = $('#rt-seller').value; ui.routeAmt = +$('#rt-amt').value; ui.routeCh = $('#rt-ch').value; ui.routeMonth = $('#rt-month').value; ui.routeBasis = $('#rt-basis').value;
      if (!ui.routeSeller || !(ui.routeAmt > 0)) return toast('Choose a seller and enter an amount.');
      const ms = ui.routeBasis === 'month' ? [ui.routeMonth] : C.periodMonths({ type: 'quarter', year: +ui.routeMonth.slice(0, 4), q: C.quarterOf(ui.routeMonth) });
      ui.routeResult = C.routeDeal(state, derived().idx, { seller: ui.routeSeller, amount: ui.routeAmt, channel: ui.routeCh, month: ui.routeMonth }, ms);
      render();
    },
    'plan-deal'() {
      const r = ui.routeResult; if (!r || !r.chosen) return;
      state.plannedDeals.push({ id: C.uid(), seller: ui.routeSeller, buyer: r.chosen.buyer, amount: ui.routeAmt, channel: ui.routeCh, month: ui.routeMonth, desc: $('#rt-desc').value.trim(), at: today });
      ui.routeResult = null; save(); invalidate(); render(); toast('Planned deal logged.');
    },
    'gen-plan'() {
      ui.plan = C.planNextDays(state, derived().idx, { asAt: ui.asAt, days: state.settings.planDays });
      render(); toast(`Plan ready: ${ui.plan.deals.length} deals from ${dLabel(ui.plan.from)} to ${dLabel(ui.plan.to)}.`);
    },
    'export-plan'() {
      const P = ui.plan; if (!P) return;
      const wb = XLSX.utils.book_new();
      const deals = [['Date', 'Seller code', 'Seller', 'Channel', 'Buyer code', 'Buyer', 'Inter-company?', 'Product', 'Qty', 'Unit', 'Net (AED)', 'VAT (AED)', 'Gross (AED)', 'Supplier cost at GP (AED)']]
        .concat(P.deals.map((d) => [d.date, d.seller, d.sellerName, d.channel, d.isGroup ? d.buyer : '', d.buyerName, d.isGroup ? 'Yes' : 'No', d.product, d.qty, d.unit, d.net, d.vat, d.gross, d.supplierCost]));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(deals), 'Deals');
      const ic = [['Date', 'Buyer code', 'Buyer', 'Supplier (group)', 'Product', 'Net (AED)', 'Input VAT (AED)', 'Gross (AED)']]
        .concat(P.deals.filter((d) => d.isGroup).map((d) => [d.date, d.buyer, d.buyerName, d.seller + ' ' + d.sellerName, d.product, d.net, d.vat, d.gross]));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ic), 'Buyer purchases (IC)');
      const sum = [['Code', 'Company', 'Channel', 'Needed (AED)', 'Planned (AED)', 'Not placed (AED)', 'Notes']].concat(P.needs.map((n) => [n.code, n.name, n.channel, C.r2(n.need), C.r2(n.planned), C.r2(n.unplaced), n.notes.join('; ')]));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), 'By company');
      XLSX.writeFile(wb, `15-day plan ${P.from} to ${P.to}.xlsx`);
    },
    'log-plan'() {
      const P = ui.plan; if (!P || !P.deals.length) return;
      const planId = C.uid();
      P.deals.forEach((d) => state.plannedDeals.push({ id: C.uid(), planId, seller: d.seller, buyer: d.isGroup ? d.buyer : 'EXT', amount: d.net, channel: d.channel, month: d.month, date: d.date, desc: [d.product, d.qty ? fmt(d.qty, 3) + ' ' + d.unit : ''].filter(Boolean).join(' · '), at: today }));
      ui.plan = null; save(); invalidate(); render(); toast(`${P.deals.length} deals logged as planned. They now count against purchase room and the BL cap. Remove them under Deal routing once invoiced.`);
    },
    'clear-plan-log'(el) {
      if (!el.classList.contains('arm')) { el.classList.add('arm'); el.textContent = 'Click to confirm'; setTimeout(() => { el.classList.remove('arm'); el.textContent = 'Remove all deals logged from 15-day plans'; }, 3000); return; }
      state.plannedDeals = state.plannedDeals.filter((p) => !p.planId); save(); invalidate(); render();
    },
    'confirm-line'(el) {
      const line = ui.plan && ui.plan.deals[+el.dataset.i]; if (!line) return;
      ui.dealForm = newDealFrom(line); ui.dealForm._lineIdx = +el.dataset.i; ui.tab = 'deals'; render(); window.scrollTo(0, 0);
    },
    'new-deal'() { ui.dealForm = newDealFrom(null); render(); },
    'cancel-deal'() { ui.dealForm = null; render(); },
    'edit-deal'(el) { const d = state.deals.find((x) => x.id === el.dataset.id); if (d) { ui.dealForm = JSON.parse(JSON.stringify(d)); render(); window.scrollTo(0, 0); } },
    'del-deal'(el) {
      if (!el.classList.contains('arm')) { el.classList.add('arm'); el.textContent = 'Confirm'; setTimeout(() => { el.classList.remove('arm'); el.textContent = 'Delete'; }, 3000); return; }
      state.deals = state.deals.filter((x) => x.id !== el.dataset.id); save(); invalidate(); render();
    },
    'save-deal'() {
      const f = ui.dealForm; C.dealCompute(f);
      if (C.dealMissing(f).length) return toast('Some required details are missing.');
      const dupe = state.deals.find((x) => x.id !== f.id && x.seller === f.seller && String(x.invoiceNo).toUpperCase() === String(f.invoiceNo).toUpperCase());
      if (dupe) return toast(`Invoice ${f.invoiceNo} is already used by another deal for ${f.seller}.`);
      if (state.invoices[`${f.seller}|S|${String(f.invoiceNo).toUpperCase()}`]) return toast(`Invoice ${f.invoiceNo} is already in ${f.seller}'s Tally data.`);
      f.isGroup = !!f.buyer; if (f.buyer) f.buyerName = coName(f.buyer); f.sellerName = coName(f.seller);
      const lineIdx = f._lineIdx; delete f._lineIdx;
      if (f.id) { const i = state.deals.findIndex((x) => x.id === f.id); state.deals[i] = f; }
      else {
        f.id = C.uid(); f.createdAt = new Date().toISOString().slice(0, 19); f.post = {}; state.deals.push(f);
        // a logged planned deal for the same line is now real: drop it
        const pi = state.plannedDeals.findIndex((p) => p.seller === f.seller && p.channel === f.channel && (p.buyer === (f.buyer || 'EXT')) && p.date === (ui.plan && lineIdx != null ? ui.plan.deals[lineIdx].date : null));
        if (pi >= 0) state.plannedDeals.splice(pi, 1);
        if (ui.plan && lineIdx != null && ui.plan.deals[lineIdx]) ui.plan.deals[lineIdx].dealId = f.id;
      }
      ui.dealForm = null; ui.dealFilter = 'todo'; save(); invalidate(); render(); toast(`Deal ${f.invoiceNo} confirmed. Post it to Tally when ready.`);
    },
    async 'post-deal'(el) {
      const d = state.deals.find((x) => x.id === el.dataset.id); if (!d) return;
      el.disabled = true; el.textContent = 'Posting…';
      d.post = d.post || {};
      const sides = ['sale'].concat(d.isGroup ? ['purchase'] : []);
      for (const side of sides) {
        if (d.post[side] && d.post[side].ok) continue;
        const at = new Date().toISOString().slice(0, 19);
        try {
          const r = await bridge('import', { xml: C.tallyXml(state, d, side), deal: d.id, side });
          const j = await r.json();
          if (!j.ok) d.post[side] = { ok: false, at, error: j.error || 'Connector error', lineErrors: [] };
          else { const t = C.parseTallyResponse(j.raw); d.post[side] = Object.assign(t, { at, error: t.recognised ? (t.ok ? '' : '') : 'Unexpected reply from Tally' }); if (!t.recognised) d.post[side].ok = false; }
        } catch (e) { d.post[side] = { ok: false, at, error: 'Tally connector not reachable at ' + bridgeName(), lineErrors: [] }; }
        if (!d.post[side].ok) break; // don't post the buyer's side if the seller's failed
      }
      ui.dealFilter = 'all'; save(); invalidate(); render();
      const [st] = DSTAT(d); toast(`${d.invoiceNo}: ${st}.`);
    },
    async 'create-party'(el) {
      const d = state.deals.find((x) => x.id === el.dataset.id); if (!d) return;
      const side = el.dataset.side, m = C.tallyPartyLedgerXml(state, d, side);
      el.disabled = true; el.textContent = 'Creating…';
      try {
        const r = await bridge('import', { xml: m.xml, deal: d.id, side: side + '-ledger' });
        const j = await r.json();
        const t = j.ok ? C.parseTallyResponse(j.raw) : { ok: false, lineErrors: [j.error] };
        if (!t.ok && !/already exists/i.test((t.lineErrors || []).join(' '))) { toast(`Couldn't create "${m.party}": ${(t.lineErrors || []).join('; ') || 'Tally refused it'}`); el.disabled = false; el.textContent = 'Try again'; return; }
        toast(`Ledger "${m.party}" created in ${m.company} under ${m.parent}. Posting the voucher…`);
        delete d.post[side];
        await ACT['post-deal']({ dataset: { id: d.id }, set disabled(v) {}, set textContent(v) {} });
      } catch (e) { toast('Tally connector not reachable at ' + bridgeName()); el.disabled = false; el.textContent = 'Try again'; }
    },
    async 'tally-ping'() {
      try { const r = await bridge('ping'); ui.tallyPing = await r.json(); }
      catch (e) { ui.tallyPing = { ok: false, error: Store.mode === 'server' ? 'The server did not answer.' : 'Connector not running at ' + state.settings.tally.bridgeUrl + '. Start it with Start Tracker.command, or run tally-connector/tally_bridge.py.' }; }
      render();
    },
    'export-coll'() {
      exportXlsx('Collections and payments', ['Invoice date', 'Invoice', 'Seller code', 'Seller', 'Buyer code', 'Buyer', 'Gross AED', 'Credit days', 'Due date'],
        state.deals.map((d) => [d.invoiceDate, d.invoiceNo, d.seller, d.sellerName, d.isGroup ? d.buyer : '', d.buyerName, d.gross, +d.creditDays || 0, C.addDays(d.invoiceDate, +d.creditDays || 0)]));
    },
    'rm-plan'(el) { state.plannedDeals = state.plannedDeals.filter((p) => p.id !== el.dataset.id); save(); invalidate(); render(); },
    'add-vat'() {
      const r = { id: C.uid(), code: $('#vr-co').value, from: $('#vr-from').value, to: $('#vr-to').value, filed: $('#vr-filed').value };
      if (!r.from || !r.to || r.to < r.from) return toast('Enter a valid period.');
      C.VAT_FIELDS.forEach(([k]) => { r[k] = C.parseNum($('#vr-' + k).value) || 0; });
      state.vatReturns.push(r); ui.vatCo = r.code; save(); render(); toast('VAT return added.');
    },
    'rm-vat'(el) { state.vatReturns = state.vatReturns.filter((r) => r.id !== el.dataset.id); save(); render(); },
    'vat-all'(el) { ui.vatAll = el.checked; render(); },
    async 'load-demo'(el) {
      if (Object.keys(state.invoices).length && !state.demo && !el.classList.contains('arm')) { el.classList.add('arm'); el.textContent = 'Replaces your data. Click to confirm'; setTimeout(() => { el.classList.remove('arm'); el.textContent = 'Load demo data'; }, 3500); return; }
      if (await loadDemo()) { ui.tab = 'overview'; render(); toast('Demo data loaded. The as-at date is set to 15 Feb 2027.'); }
    },
    async logout() {
      if (Store.dirtyKeys().length) await Store.push();
      const f = document.createElement('form'); f.method = 'post'; f.action = '/logout';
      const i = document.createElement('input'); i.type = 'hidden'; i.name = '_csrf'; i.value = Store.csrf; f.appendChild(i); document.body.appendChild(f); f.submit();
    },
    'clear-demo'() { const al = state.alloc, as = state.allocSeed; state = C.emptyState(); if (al) state.alloc = al; if (as) state.allocSeed = as; ui.asAt = today; defaultPeriod(); ui.tab = 'setup'; save(); invalidate(); render(); toast('Demo data cleared.'); },
    tour() { Tour.start(); },
    backup() {
      const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `einvoicing-tracker-backup-${today}.json`; a.click();
    },
    async restore() {
      const [f] = await pickFiles('.json'); if (!f) return;
      try { const s = JSON.parse(await f.text()); if (!s.companies || !s.invoices) throw new Error('not a tracker backup'); const al = state.alloc; state = Object.assign(C.emptyState(), s); if (!state.alloc && al) state.alloc = al; if (window.AllocUI) window.AllocUI.reset(); state.settings = Object.assign(C.defaultSettings(), s.settings); defaultPeriod(); save(); invalidate(); render(); toast('Backup restored.'); }
      catch (e) { toast('Could not restore: ' + e.message); }
    },
    wipe(el) {
      if (!el.classList.contains('arm')) { el.classList.add('arm'); el.textContent = 'Click again to erase everything'; setTimeout(() => { el.classList.remove('arm'); el.textContent = 'Erase all data'; }, 3500); return; }
      state = C.emptyState(); save(); invalidate(); render(); toast('All data erased.');
    },
    'export-overview'() {
      const pr = C.progress(state, derived().idx, months(), { asAt: ui.asAt, channel: ui.channel });
      exportXlsx('Overview ' + C.periodLabel(period()), ['Code', 'Company', 'Phase', 'Target', 'Invoiced', 'Gap', 'Achieved %', 'Pace', 'Invoices', 'Avg invoice', 'Still to issue (est.)'],
        pr.rows.filter((r) => r.target > 0 || r.invoiced > 0).map((r) => [r.code, r.name, r.phase, C.r2(r.target), C.r2(r.invoiced), C.r2(r.gap), r.pct == null ? null : +(r.pct * 100).toFixed(2), r.pace, r.count, r.avg == null ? null : C.r2(r.avg), r.estRemaining]));
    },
    'export-invoices'() {
      const set = new Set(months());
      exportXlsx(`Invoices ${ui.company}`, ['Date', 'Type', 'Number', 'Party', 'Group co.', 'Channel', 'Net', 'VAT', 'Gross', 'Supplier inv.', 'E-invoice'],
        derived().idx.all.filter((v) => v.code === ui.company && set.has(v.date.slice(0, 7))).map((v) => [v.date, v.kind, v.number, v.party, v.partyCode || '', v.channel, v.net, v.vat, v.gross, v.supplierInv, v.einv]));
    },
    'export-bank'() {
      const br = bankRec();
      exportXlsx('Bank reconciliation', ['Date', 'Company', 'Bank', 'In/Out', 'Amount', 'Description', 'Reference', 'Status', 'Invoices', 'Late invoice', 'Explanation', 'Explanation ref'],
        br.lines.map((l) => { const r = br.res.get(l.id); return [l.date, l.code, l.bank, l.dir === 'C' ? 'In' : 'Out', l.amount, l.desc, l.ref, r.status, (r.invoices || []).map((v) => v.number).join(', '), r.late ? 'Yes' : '', r.reason || r.suggestion || '', r.ref || '']; }));
    },
    'export-ic'() {
      const ic = icRec();
      exportXlsx('Inter-company ' + C.periodLabel(period()), ['Status', 'Seller', 'Sale invoice', 'Sale date', 'Sale net', 'Sale VAT', 'Buyer', 'Purchase voucher', 'Purchase date', 'Purchase net', 'Purchase VAT', 'Matched by'],
        ic.pairs.map((p) => [p.status, p.seller, p.sale && p.sale.number, p.sale && p.sale.date, p.sale && p.sale.net, p.sale && p.sale.vat, p.buyer, p.purchase && p.purchase.number, p.purchase && p.purchase.date, p.purchase && p.purchase.net, p.purchase && p.purchase.vat, p.how]));
    },
  };

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-act],[data-ptype],[data-sort],[data-open],[data-invkind],[data-bfs],[data-bankco],[data-planco],[data-dfil],[data-goto-bank],[data-rm-alias]');
    if (!t) return;
    if (t.dataset.tab) { ui.tab = t.dataset.tab; render(); window.scrollTo(0, 0); return; }
    if (t.dataset.ptype) { ui.ptype = t.dataset.ptype; render(); return; }
    if (t.dataset.sort) { const k = t.dataset.sort; ui.sort = { key: k, dir: ui.sort.key === k ? -ui.sort.dir : (['code', 'name', 'phase', 'pace'].includes(k) ? 1 : -1) }; render(); return; }
    if (t.dataset.open) { ui.company = t.dataset.open; ui.tab = 'company'; render(); window.scrollTo(0, 0); return; }
    if (t.dataset.invkind) { ui.invKind = t.dataset.invkind; render(); return; }
    if (t.dataset.bfs) { ui.bankFilter.status = t.dataset.bfs; render(); return; }
    if (t.dataset.dfil) { ui.dealFilter = t.dataset.dfil; render(); return; }
    if (t.dataset.planco) { ui.planFilter = t.dataset.planco; render(); return; }
    if (t.dataset.bankco) { ui.bankFilter.code = t.dataset.bankco; render(); return; }
    if (t.dataset.gotoBank) { e.preventDefault(); ui.bankFilter = { code: t.dataset.gotoBank, status: 'review', q: '' }; ui.tab = 'bank'; render(); return; }
    if (t.dataset.rmAlias) { e.preventDefault(); delete state.aliases[t.dataset.rmAlias]; save(); invalidate(); render(); return; }
    if (t.dataset.act && ACT[t.dataset.act] && t.tagName !== 'INPUT') { ACT[t.dataset.act](t); }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.set) {
      const k = t.dataset.set, v = t.value;
      if (k === 'q' || k === 'year') ui[k] = +v; else ui[k] = v;
      if (k === 'ym') { ui.year = +v.slice(0, 4); ui.q = C.quarterOf(v); }
      if (k === 'asAt' && !v) ui.asAt = today;
      if (k === 'asAt') ui.plan = null;
      if (k === 'mapSeller' || k === 'icCode' || k === 'company') {} // plain filters
      render(); return;
    }
    if (t.dataset.act === 'vat-all') { ACT['vat-all'](t); return; }
    if (t.id === 'vr-co') { ui.vatCo = t.value; render(); return; }
    if (t.dataset.pendCo != null) { ui.pending.tally[+t.dataset.pendCo].code = t.value; return; }
    if (t.dataset.bf === 'code') { ui.bankFilter.code = t.value; render(); return; }
    if (t.dataset.alias != null && t.value) { state.aliases[t.dataset.alias] = t.value; save(); invalidate(); render(); toast(`"${t.dataset.alias}" now counts as ${t.value}.`); return; }
    if (t.dataset.df) {
      const k = t.dataset.df; let v = t.value;
      if (['qty', 'rate', 'fx', 'netCcy', 'creditDays'].includes(k)) v = v === '' ? '' : +v;
      ui.dealForm[k] = v;
      if (k === 'currency') ui.dealForm.fx = v === 'USD' ? state.settings.usdRate : 1;
      if (k === 'buyer') { ui.dealForm.isGroup = !!v; ui.dealForm.buyerName = v ? coName(v) : ''; }
      if (k === 'seller') ui.dealForm.sellerName = coName(v);
      render(); return;
    }
    if (t.dataset.tset) {
      const path = t.dataset.tset.split('.'); let o = state.settings.tally; while (path.length > 1) o = o[path.shift()]; o[path[0]] = t.value.trim();
      save(); render(); toast('Tally setting saved.'); return;
    }
    if (t.dataset.tco) { state.settings.tally.companyNames[t.dataset.tco] = t.value.trim(); if (!t.value.trim()) delete state.settings.tally.companyNames[t.dataset.tco]; save(); toast('Saved.'); return; }
    if (t.dataset.setting) {
      const k = t.dataset.setting;
      if (k === 'holidays') state.settings.holidays = t.value.split(/\s+/).map((x) => C.parseDate(x)).filter(Boolean);
      else { const n = parseFloat(t.value); if (isFinite(n) && n >= 0) state.settings[k] = n; }
      save(); invalidate(); render(); toast('Setting saved.');
    }
  });
  let qTimer;
  document.addEventListener('input', (e) => {
    if (e.target.dataset.bf === 'q') { clearTimeout(qTimer); const v = e.target.value; qTimer = setTimeout(() => { ui.bankFilter.q = v; render(); const i = $('[data-bf="q"]'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }, 300); }
  });

  // ================================================================ demo + tour
  function applyDemoView() {
    if (!state.demo) return;
    ui.asAt = state.demo.asAt; ui.ptype = 'month'; ui.ym = state.demo.asAt.slice(0, 7); ui.year = +ui.ym.slice(0, 4); ui.q = C.quarterOf(ui.ym);
  }
  async function loadDemo() {
    try {
      const r = await fetch('demo/demo-state.json');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const s = await r.json();
      const al = state.alloc, as = state.allocSeed; state = Object.assign(C.emptyState(), s); if (al) state.alloc = al; if (as) state.allocSeed = as; state.settings = Object.assign(C.defaultSettings(), s.settings || {});
      defaultPeriod(); applyDemoView(); save(); invalidate();
      return true;
    } catch (e) { toast('Demo data is not included in this copy of the tracker. ' + e.message); return false; }
  }
  const pickExpectedBuyer = () => { const p = icRec().pairs.find((x) => x.status === "Missing in buyer's books"); return p ? p.buyer : 'C14'; };
  const TOUR = [
    { tab: 'overview', sel: '[data-tour="ov-kpis"]', title: 'The headline numbers', body: 'For the selected period: the group target, what has been invoiced so far (before VAT), and how far along the period is. Then the invoices issued, an estimate of how many more are needed at the usual invoice size, and the open issues from the bank and inter-company checks.' },
    { tab: 'overview', sel: '[data-tour="period"]', title: 'Month, quarter or year', body: 'Switch between monthly, quarterly and yearly targets here. The as-at date on the right sets "today". In the demo it is 15 Feb 2027, so February is about half gone.' },
    { tab: 'overview', sel: '[data-tour="ov-table"]', title: 'Every company against its target', body: 'Each bar shows % achieved. The black tick shows where the company should be by now, so a bar short of its tick is behind pace. "Still to issue" is the gap ÷ the company\'s average invoice. The last columns show whether today\'s Tally export and the latest bank statement are in. Click any row to open the company.' },
    { tab: 'overview', sel: '[data-tour="ov-quarters"]', title: 'Quarterly targets', body: 'The same picture for each quarter of the year, so quarterly commitments are visible alongside the monthly ones.' },
    { tab: 'company', sel: '[data-tour="co-months"]', prep() { ui.company = 'C14'; }, title: 'One company, month by month', body: 'Target against invoiced amount for each channel (VAT, BL exports, HK-to-HK), with quarter subtotals. A month where BL goes over USD 20m is marked ⚠. The last two columns compare the purchases booked with projected purchases, worked out from the GP margin in your template.' },
    { tab: 'company', sel: '[data-tour="co-expected"]', prep() { ui.company = pickExpectedBuyer(); }, title: 'Purchases the buyer should have booked', body: 'When a group company sells to this one, the sale has to show up here as a purchase. Anything a seller invoiced that isn\'t in this company\'s Tally books yet is listed, so the VAT on both sides can agree.' },
    { tab: 'uploads', sel: '[data-tour="up-tally"]', title: 'Daily Tally upload', body: 'Clients drop in their Tally export at the end of each day. The app picks the company from the file name or contents, reads sales, purchases, credit notes and debit notes, and skips receipts and journals. Uploading a voucher again updates it, so it is never counted twice.' },
    { tab: 'uploads', sel: '[data-tour="up-bank"]', title: 'Bank statement every 15 days', body: 'Choose the company and account, then the statement file. Overlapping statements are fine, because lines already loaded are skipped.' },
    { tab: 'uploads', sel: '[data-tour="up-status"]', title: 'Who has uploaded and who hasn\'t', body: 'A quick check of which companies sent today\'s Tally export and whose bank statement is more than 15 days old.' },
    { tab: 'bank', sel: '[data-tour="bk-kpis"]', prep() { ui.bankFilter = { code: '', status: 'review', q: '' }; }, title: 'Bank reconciliation', body: 'Each credit must match a sales invoice and each debit a purchase invoice within ±14 days. One payment can cover several invoices from the same party. An invoice dated more than 14 business days after its payment is flagged as late.' },
    { tab: 'bank', sel: '[data-tour="bk-lines"]', title: 'Lines to review', body: 'For each line with no invoice, match it to the right invoice or record what it is: an advance (the app then shows when the e-invoice is due), a transfer between group companies with its reference, bank charges, salaries, VAT paid to the FTA, and so on. The app suggests a reason where the description makes it obvious.' },
    { tab: 'interco', sel: '[data-tour="ic-sum"]', title: 'Inter-company: sales = purchases', body: 'Every sale from company A to group company B is paired with B\'s purchase, first by invoice number, then by amount and date. Net and VAT are compared for each seller-buyer pair. They must agree to the dirham.' },
    { tab: 'interco', sel: '[data-tour="ic-fix"]', title: 'What to fix', body: 'Purchases missing from the buyer\'s books, VAT that differs, or a purchase with no matching sale. Fix each one at the source, on both sides.' },
    { tab: 'interco', sel: '[data-tour="ic-cap"]', title: 'Purchase capacity', body: 'Projected purchases = sales target × (1 − GP margin). Used = purchases booked + group sales not yet booked + planned deals. When a buyer runs out of room, the yellow note tells its sellers which buyer in their map to use for the next deals.' },
    { tab: 'plan', sel: '[data-tour="plan-head"]', title: '15-day plan, in one click', body: 'Generates the next 15 days for every company: how much each needs to book in each channel to stay on its quarterly pace, split into dated deals. VAT deals go to mapped group buyers that have purchase room, with products from the product map. BL stays under USD 20m a month.' },
    { tab: 'plan', sel: '[data-tour="plan-deals"]', prep() { ui.plan = C.planNextDays(state, derived().idx, { asAt: ui.asAt, days: state.settings.planDays }); }, title: 'The plan, deal by deal', body: 'Each line gives the date, seller, buyer, product, approximate quantity, net, VAT and gross, plus the supplier cost at the GP margin. An inter-company line is also the buyer\'s purchase. Export it to Excel for the deal desk, or log it as planned deals so purchase room and the BL cap account for it.' },
    { tab: 'deals', sel: '[data-tour="deal-list"]', title: 'Deal desk → Tally', body: 'Each plan line has a Confirm button. The deal desk enters the real invoice details: invoice number, contract or PO, delivery or BL, quantity and rate. Confirmed deals are posted to Tally with one click, as a sale in the seller\'s books and, for group deals, a purchase in the buyer\'s. Tally\'s reply, or its error, is shown on each line.' },
    { tab: 'deals', sel: '[data-tour="deal-bank"]', title: 'For the banking department', body: 'Collections and payments from confirmed deals, with due dates from the credit days. A payment is marked as received when the bank statement matches it. Payment months later is fine; it never holds up invoicing.' },
    { tab: 'routing', sel: '[data-tour="rt-form"]', prep() { ui.routeSeller = 'C14'; ui.routeAmt = 2000000; ui.routeCh = 'VAT'; ui.routeMonth = ui.ym; ui.routeBasis = 'quarter'; ui.routeResult = C.routeDeal(state, derived().idx, { seller: 'C14', amount: 2000000, channel: 'VAT' }, C.periodMonths({ type: 'quarter', year: +ui.ym.slice(0, 4), q: C.quarterOf(ui.ym) })); }, title: 'Deal routing', body: 'Before a new deal is signed, enter the seller and amount. The app goes through the seller\'s mapped buyers in priority order and suggests the first with purchase room left and within its share cap. Invoices already issued are never moved.' },
    { tab: 'routing', sel: '[data-tour="rt-map"]', title: 'Your buyer-seller map', body: 'Loaded from the template you fill in: who sells to whom, in what order of priority, with optional share caps and channels.' },
    { tab: 'vat', sel: '[data-tour="vat-cmp"]', prep() { ui.vatAll = true; }, title: 'VAT returns vs books', body: 'Enter the figures as filed on the VAT 201 return. Each box is compared with the totals from the Tally uploads for the same period. In the demo, one return has an input VAT difference to look into.' },
    { tab: 'setup', sel: '[data-tour="setup-load"]', title: 'Setup', body: 'This is where the plan workbook and your filled mapping template are loaded. You can also set the matching rules, map Tally party names to group companies, and back up your data. Use "Clear demo data" at the top when you\'re ready to load the real data.' },
    { sel: '#tour-btn', title: 'That\'s the tour', body: 'Restart it any time from here. To go live: clear the demo data, load the plan workbook and your filled mapping template, then start uploading the Tally exports and bank statements.' },
  ];
  const Tour = {
    i: 0, el: null,
    ensure() {
      if (this.el) return;
      const w = document.createElement('div'); w.id = 'tour';
      w.innerHTML = '<div id="tour-block"></div><div id="tour-hl"></div><div id="tour-card"></div>';
      document.body.appendChild(w); this.el = w;
      window.addEventListener('resize', () => this.place());
      document.addEventListener('keydown', (e) => { if (!this.el || this.el.style.display === 'none') return; if (e.key === 'Escape') this.end(); if (e.key === 'ArrowRight') this.go(this.i + 1); if (e.key === 'ArrowLeft') this.go(this.i - 1); });
      w.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-t]'); if (!b) return;
        const t = b.dataset.t;
        if (t === 'next') { this._dir = 1; this.go(this.i + 1); } else if (t === 'back') { this._dir = -1; this.go(this.i - 1); } else if (t === 'end') this.end();
        else if (t === 'demo') { if (await loadDemo()) this.go(0); }
        else if (t === 'own') this.go(0);
      });
    },
    start() {
      this.ensure(); this.el.style.display = 'block';
      const hasData = Object.keys(state.invoices).length > 0;
      if (state.demo) return this.go(0);
      this.intro(hasData);
    },
    intro(hasData) {
      $('#tour-hl').style.cssText = 'display:none'; $('#tour-block').style.background = 'rgba(12,22,34,.58)';
      const c = $('#tour-card'); c.className = 'center';
      c.innerHTML = `<div class="tt">Welcome to the E-Invoicing Tracker</div><div class="tb">${hasData
        ? 'You have real data loaded. The tour can run on your own data, or switch to demo data. Demo data <b>replaces</b> what is loaded now, so download a backup first (Setup → Download backup).'
        : 'A 2-minute walk through each screen. It loads demo data first: 8 companies, 1 Jan to 15 Feb 2027, with Tally exports, bank statements, inter-company sales and a VAT return. You can clear it afterwards in one click.'}</div>
        <div class="tf"><button class="btn" data-t="end">Not now</button>${hasData ? '<button class="btn" data-t="own">Use my data</button>' : ''}<button class="btn pri" data-t="demo">${hasData ? 'Switch to demo data' : 'Load demo data and start'}</button></div>`;
    },
    go(i) {
      if (i < 0) return; if (i >= TOUR.length) return this.end();
      this.i = i; const s = TOUR[i];
      if (s.tab) { ui.tab = s.tab; }
      try { if (s.prep) s.prep(); } catch (e) { console.error(e); }
      render();
      const target = $(s.sel);
      if (!target && i + 1 < TOUR.length && s.tab) return this.go(i + (this._dir || 1)); // step not available with this data
      if (target && s.tab) { const y = window.scrollY + target.getBoundingClientRect().top - 84; window.scrollTo(0, Math.max(0, y)); } else window.scrollTo(0, 0);
      $('#tour-block').style.background = ''; const c = $('#tour-card'); c.className = '';
      c.innerHTML = `<div class="ts">Step ${i + 1} of ${TOUR.length}</div><div class="tt">${s.title}</div><div class="tb">${s.body}</div>
        <div class="tf"><button class="btn sm" data-t="end">End tour</button><span style="flex:1"></span>${i ? '<button class="btn sm" data-t="back">Back</button>' : ''}<button class="btn sm pri" data-t="next">${i === TOUR.length - 1 ? 'Finish' : 'Next'}</button></div>`;
      this.target = target; this.place();
    },
    place() {
      if (!this.el || this.el.style.display === 'none' || !this.target) return;
      const pad = 6, r = this.target.getBoundingClientRect(), vh = window.innerHeight, vw = window.innerWidth;
      const top = Math.max(8, r.top - pad), bottom = Math.min(vh - 8, r.bottom + pad);
      const hl = $('#tour-hl');
      hl.style.cssText = `display:block;left:${r.left - pad}px;top:${top}px;width:${r.width + pad * 2}px;height:${Math.max(30, bottom - top)}px`;
      const c = $('#tour-card'), cw = 380, ch = c.offsetHeight || 200;
      let x, y;
      if (vh - bottom > ch + 16) { y = bottom + 12; x = r.left; }
      else if (top > ch + 16) { y = top - ch - 12; x = r.left; }
      else if (vw - r.right > cw + 20) { x = r.right + 14; y = Math.max(12, Math.min(vh - ch - 12, top)); }
      else { x = vw - cw - 24; y = vh - ch - 24; c.classList.add('float'); }
      y = Math.max(12, Math.min(vh - ch - 12, y));
      c.style.left = Math.max(12, Math.min(vw - cw - 12, x)) + 'px'; c.style.top = y + 'px';
    },
    end() { if (this.el) this.el.style.display = 'none'; this.target = null; },
  };

  // ================================================================ boot
  (async function boot() {
    if (await Store.detect() === 'redirect') return;
    try { const s = await Store.load(); if (s) { state = Object.assign(C.emptyState(), s); state.settings = Object.assign(C.defaultSettings(), s.settings || {}); const dt = C.defaultSettings().tally; state.settings.tally = Object.assign({}, dt, state.settings.tally || {}); state.settings.tally.ledgers = Object.assign({}, dt.ledgers, state.settings.tally.ledgers || {}); } } catch (e) { toast('Storage unavailable: ' + e.message); }
    defaultPeriod(); applyDemoView();
    if (!state.companies.length) ui.tab = 'setup';
    window.AllocUI.init({ getState: () => state, save, toast, invalidate, render });
    render();
    $('#tour-btn').addEventListener('click', () => Tour.start());
    if (Store.mode === 'server') setInterval(() => Store.poll(), 20000);
  })();
})();
