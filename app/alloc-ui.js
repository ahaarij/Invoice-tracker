/* 2027 allocation screen. All inputs live in state.alloc; every figure is recalculated from them by Alloc.run. */
(function () {
  'use strict';
  const AL = window.Alloc;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n == null || !isFinite(n) ? '–' : Math.abs(n) < 0.5 ? '-' : Math.round(n).toLocaleString('en-US'));
  const fmtM = (n) => { if (n == null || !isFinite(n)) return '–'; const a = Math.abs(n); if (a >= 1e9) return (n / 1e9).toFixed(2) + 'bn'; if (a >= 1e6) return (n / 1e6).toFixed(1) + 'm'; if (a >= 1e3) return (n / 1e3).toFixed(0) + 'k'; return Math.round(n).toString(); };
  const pct = (x, d = 1) => (x == null || !isFinite(x) ? '–' : (x * 100).toFixed(d) + '%');
  const MN = AL.MN, CH = AL.CH, ALL = AL.ALL;
  let H = null, R = null, seed = null;
  const v = { sub: 'summary', co: null, sort: { k: 'code', d: 1 }, cpq: '', cprole: '', sch: { co: '', m: '', ch: '' }, icq: '' };

  const A = () => H.getState().alloc;
  function calc() { if (A() && (!R || R.A !== A())) { R = AL.run(A()); if (A().sync) pushToTracker(); } return R; }
  function changed(msg) { R = null; calc(); H.save(); H.invalidate(); H.render(); if (msg) H.toast(msg); }

  async function loadSeed() {
    if (seed) return seed;
    const r = await fetch('data/alloc2027-seed.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (seed = await r.json());
  }
  let noSeed = false, loading = false;
  async function ensure() {
    if (A() || loading || noSeed) return;
    loading = true;
    try { const s = await loadSeed(); H.getState().alloc = AL.fromSeed(s); R = null; H.save(); }
    catch (e) { noSeed = true; }   // installed builds ship without client data: load the file once instead
    loading = false; H.render();
  }
  function validSeed(s) { return s && Array.isArray(s.companies) && s.companies.every((c) => c.code && Array.isArray(c.vatQ) && Array.isArray(c.phase)) && s.maps && s.counterparties; }
  async function importSeed() {
    const f = await new Promise((res) => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.json'; i.onchange = () => res(i.files[0]); i.click(); });
    if (!f) return;
    try {
      const s = JSON.parse(await f.text());
      if (!validSeed(s)) throw new Error('this is not a 2027 allocation data file');
      seed = s; noSeed = false; H.getState().allocSeed = s; H.getState().alloc = AL.fromSeed(s); changed(`Loaded ${s.companies.length} companies from ${f.name}.`);
    } catch (e) { H.toast('Could not load it: ' + e.message); }
  }

  // ---------- parse inputs: "12.5m", "3bn", "250k", "1,234,567"
  function parseAmt(s) {
    s = String(s || '').trim().toLowerCase().replace(/,/g, '').replace(/aed/g, '').trim(); if (!s) return null;
    const m = s.match(/^(-?\d*\.?\d+)\s*(bn|b|m|k)?$/); if (!m) return NaN;
    return +m[1] * ({ bn: 1e9, b: 1e9, m: 1e6, k: 1e3 }[m[2]] || 1);
  }
  const num = (path, val, w) => `<input type="text" class="al-in" style="width:${w || 110}px" data-al-num="${esc(path)}" value="${val == null ? '' : Math.round(val).toLocaleString('en-US')}">`;
  const pin = (path, val, ph, w) => `<input type="text" class="al-in" style="width:${w || 62}px" data-al-pct="${esc(path)}" value="${val == null ? '' : +(val * 100).toFixed(2)}" placeholder="${ph == null ? '' : esc(ph)}">`;
  const coBy = (code) => A().companies.find((c) => c.code === code);

  function setPath(path, value) {
    const p = path.split('|'), st = A();
    if (p[0] === 'set') st.settings[p[1]] = value;
    else if (p[0] === 'co') { const c = coBy(p[1]); if (p.length === 4) c[p[2]][+p[3]] = value; else c[p[2]] = value; }
    else if (p[0] === 'map') st.maps[p[1]][+p[2]][p[3]] = value;
    else if (p[0] === 'cp') st.counterparties[p[1]][p[2]] = value;
  }

  // ---------- push targets and GP into the tracker (Overview, Company, routing and 15-day plan use them)
  function pushToTracker() {
    const st = H.getState(), al = st.alloc; if (st.demo) return;
    const months = ALL.map((m) => `2027-${String(m + 1).padStart(2, '0')}`);
    al.companies.forEach((c) => {
      if (!st.companies.find((x) => x.code === c.code)) st.companies.push({ code: c.code, name: c.name, trn: '', vatRegistered: '', revenue: null, phase: '', goLive: null, aspStatus: '', freeZone: '' });
      const t = (st.targets[c.code] = st.targets[c.code] || {});
      CH.forEach((ch) => { t[ch] = t[ch] || {}; months.forEach((ym, m) => { t[ch][ym] = R.monthly[c.code][ch][m]; }); });
      st.gp[c.code] = AL.gpOf(al, c);
    });
    st.planMonths = [...new Set([...st.planMonths, ...months])].sort();
    if (!st.planLoadedAt) st.planLoadedAt = new Date().toISOString();
  }

  // ---------- views
  function view() {
    if (!A()) {
      ensure();
      if (noSeed) return `<div class="card empty"><h3>Load the 2027 allocation data</h3><p>This copy of the tracker doesn't include client data. Load <b>alloc2027-seed.json</b> once; it is then kept in this browser with the rest of the tracker's data.</p><button class="btn pri" data-al-act="import-seed">Load allocation data file…</button></div>`;
      return '<div class="card empty"><h3>Loading the 2027 allocation…</h3></div>';
    }
    const R = calc(), st = A();
    const tot = { rev: 0, cost: 0, gp: 0, outVat: 0, inVat: 0, netVat: 0, icS: 0 }; let pool = 0;
    st.companies.forEach((c) => { const y = AL.period(R.co[c.code], ALL); Object.keys(tot).forEach((k) => (tot[k] += y[k])); pool += R.co[c.code].pooled; });
    const target = AL.sum(st.companies.map((c) => AL.sum(c.vatQ) + c.nonVat));
    const subs = [['summary', 'Summary'], ['company', 'Company'], ['cps', 'Buyers & suppliers'], ['ic', 'Inter-company'], ['schedule', 'Monthly schedule'], ['settings', 'Rules & settings']];
    const issues = R.issues.length ? `<div class="note warn"><b>${R.issues.length} thing(s) to look at:</b> ${R.issues.slice(0, 8).map((i) => `${i.code ? `<a href="#" data-al-open="${i.code}">${i.code}</a> ` : ''}${esc(i.msg)}`).join(' · ')}${R.issues.length > 8 ? ' …' : ''}</div>` : '';
    const body = { summary: vSummary, company: vCompany, cps: vCps, ic: vIc, schedule: vSchedule, settings: vSettings }[v.sub]();
    return `<div class="kpis">
      <div class="kpi"><div class="l">2027 revenue</div><div class="v">${fmtM(tot.rev)}</div><div class="n">Target ${fmtM(target)}${Math.abs(tot.rev - target) > 1 ? ' <span class="badge b-bad">differs</span>' : ' · all allocated'}</div></div>
      <div class="kpi"><div class="l">Purchases</div><div class="v">${fmtM(tot.cost)}</div><div class="n">Gross profit ${fmtM(tot.gp)} (${pct(tot.rev ? tot.gp / tot.rev : 0)})</div></div>
      <div class="kpi"><div class="l">Output VAT</div><div class="v">${fmtM(tot.outVat)}</div><div class="n">Input VAT ${fmtM(tot.inVat)}</div></div>
      <div class="kpi good"><div class="l">Net VAT payable</div><div class="v">${fmtM(tot.netVat)}</div><div class="n">No company in refund</div></div>
      <div class="kpi"><div class="l">Inter-company sales</div><div class="v">${fmtM(tot.icS)}</div><div class="n">${R.icOk ? 'Sales = buyers\' purchases' : '<span class="badge b-bad">mismatch</span>'}</div></div>
      <div class="kpi ${pool / tot.rev > 0.3 ? 'warn' : ''}"><div class="l">From group pool</div><div class="v">${pct(tot.rev ? pool / tot.rev : 0, 0)}</div><div class="n">${fmtM(pool)} with no own buyer mapped</div></div>
    </div>${issues}
    <div class="row" style="margin-bottom:14px"><div class="seg">${subs.map(([k, l]) => `<button data-al-sub="${k}" class="${v.sub === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span style="flex:1"></span>${st.sync ? '<span class="badge b-acc" title="Overview, Company, routing and the 15-day plan use these targets and GP margins">Feeding tracker targets</span>' : ''}
      <button class="btn sm" data-al-act="export">Export to Excel</button></div>${body}`;
  }

  function vSummary() {
    const st = A(), R = calc();
    const rows = st.companies.map((c) => { const o = R.co[c.code], y = AL.period(o, ALL); return { c, y, pool: y.rev ? o.pooled / y.rev : 0, maxBl: Math.max(...o.rev.BL) / st.settings.usdRate }; });
    const key = { code: (r) => r.c.code, name: (r) => r.c.name, rev: (r) => r.y.rev, gp: (r) => r.y.gp, net: (r) => r.y.netVat, ic: (r) => r.y.icS, pool: (r) => r.pool, bl: (r) => r.maxBl }[v.sort.k] || ((r) => r.c.code);
    rows.sort((a, b) => { const x = key(a), y = key(b); return (x > y ? 1 : x < y ? -1 : 0) * v.sort.d; });
    const th = (k, l, cls) => `<th class="${cls || ''} sort" data-al-sort="${k}">${l}${v.sort.k === k ? (v.sort.d > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const t = rows.reduce((a, r) => { ['vat', 'bl', 'hk', 'rev', 'cost', 'gp', 'outVat', 'inVat', 'netVat', 'icS', 'icP'].forEach((k) => (a[k] = (a[k] || 0) + r.y[k])); return a; }, {});
    return `<div class="card"><div class="card-head"><div><h2>Every company for 2027</h2><p class="sub">Edit the white boxes: VAT sales, non-VAT sales, HK share or GP %. Leave HK share or GP blank to use the default (${pct(st.settings.hkShare, 0)} and ${pct(st.settings.gpDefault)}). Amounts take 12.5m, 800k or 1,250,000. Any change recalculates the months, buyers, suppliers, VAT and inter-company figures on every tab.</p></div></div>
    <div class="tw" style="max-height:none"><table><thead><tr>${th('code', 'Code')}${th('name', 'Company')}<th class="num">VAT sales</th><th class="num">Non-VAT sales</th><th class="num">HK share %</th><th class="num">GP %</th><th class="num">BL</th><th class="num">HK-HK</th>${th('rev', 'Revenue', 'num')}<th class="num">Purchases</th>${th('gp', 'Gross profit', 'num')}<th class="num">Output VAT</th><th class="num">Input VAT</th>${th('net', 'Net VAT payable', 'num')}${th('ic', 'Sales to group', 'num')}<th class="num">Buys from group</th>${th('pool', 'Group pool', 'num')}${th('bl', 'Max BL month (USD)', 'num')}</tr></thead><tbody>
    ${rows.map(({ c, y, pool, maxBl }) => `<tr><td><a href="#" data-al-open="${c.code}">${c.code}</a></td><td><a href="#" data-al-open="${c.code}">${esc(c.name)}</a></td>
      <td class="num" title="Q1–Q4 can be edited on the company page">${fmt(AL.sum(c.vatQ))}</td><td class="num">${num('co|' + c.code + '|nonVat', c.nonVat, 120)}</td>
      <td class="num">${pin('co|' + c.code + '|hkShare', c.hkShare, (st.settings.hkShare * 100).toFixed(0))}</td><td class="num">${pin('co|' + c.code + '|gp', c.gp, (st.settings.gpDefault * 100).toFixed(1))}</td>
      <td class="num">${fmt(y.bl)}</td><td class="num">${fmt(y.hk)}</td><td class="num"><b>${fmt(y.rev)}</b></td><td class="num">${fmt(y.cost)}</td><td class="num">${fmt(y.gp)}</td>
      <td class="num">${fmt(y.outVat)}</td><td class="num">${fmt(y.inVat)}</td><td class="num">${fmt(y.netVat)}</td><td class="num">${fmt(y.icS)}</td><td class="num">${fmt(y.icP)}</td>
      <td class="num">${pool > 0.5 ? `<span class="badge ${pool > 0.99 ? 'b-bad' : 'b-warn'}">${pct(pool, 0)}</span>` : pool > 0.005 ? pct(pool, 0) : '-'}</td>
      <td class="num">${fmtM(maxBl)}${maxBl > st.settings.blCapUsd + 1 ? ' <span class="badge b-bad">over</span>' : ''}</td></tr>`).join('')}
    <tr class="tot"><td></td><td>Total</td><td class="num">${fmt(t.vat)}</td><td class="num">${fmt(t.bl + t.hk)}</td><td></td><td></td><td class="num">${fmt(t.bl)}</td><td class="num">${fmt(t.hk)}</td><td class="num">${fmt(t.rev)}</td><td class="num">${fmt(t.cost)}</td><td class="num">${fmt(t.gp)}</td><td class="num">${fmt(t.outVat)}</td><td class="num">${fmt(t.inVat)}</td><td class="num">${fmt(t.netVat)}</td><td class="num">${fmt(t.icS)}</td><td class="num">${fmt(t.icP)}</td><td></td><td></td></tr>
    </tbody></table></div></div>`;
  }

  function vCompany() {
    const st = A(), R = calc();
    if (!v.co || !coBy(v.co)) v.co = st.companies[0].code;
    const c = coBy(v.co), o = R.co[c.code], ph = R.phasing[c.code], cap = st.settings.blCapUsd * st.settings.usdRate;
    const i = st.companies.indexOf(c), prev = st.companies[i - 1], next = st.companies[i + 1];
    const head = `<div class="row" style="margin-bottom:12px"><select data-al-co>${st.companies.map((x) => `<option value="${x.code}" ${x.code === c.code ? 'selected' : ''}>${x.code} · ${esc(x.name)}</option>`).join('')}</select>
      ${prev ? `<button class="btn sm" data-al-open="${prev.code}">◀ ${prev.code}</button>` : ''}${next ? `<button class="btn sm" data-al-open="${next.code}">${next.code} ▶</button>` : ''}<span style="flex:1"></span><button class="btn sm" data-al-act="reset-co">Reset this company to the original plan and mapping</button></div>`;
    const inputs = `<div class="card"><h2>Targets and margin</h2><p class="sub">VAT sales by quarter and non-VAT sales for the year, from the Forecast 2027 tab. Non-VAT is split HK-HK / BL by the HK share, then evenly by quarter.</p>
      <div class="row top">${[0, 1, 2, 3].map((q) => `<label class="field">VAT Q${q + 1}${num(`co|${c.code}|vatQ|${q}`, c.vatQ[q], 120)}</label>`).join('')}
      <label class="field">Non-VAT, year${num(`co|${c.code}|nonVat`, c.nonVat, 130)}</label>
      <label class="field">HK share %${pin(`co|${c.code}|hkShare`, c.hkShare, (st.settings.hkShare * 100).toFixed(0) + ' (default)', 100)}</label>
      <label class="field">GP %${pin(`co|${c.code}|gp`, c.gp, (st.settings.gpDefault * 100).toFixed(1) + ' (default)', 100)}</label>
      <label class="field">2027 target<b style="font-size:16px;padding-top:4px">${fmt(AL.sum(c.vatQ) + c.nonVat)}</b></label></div></div>`;
    const qsum = (arr, q) => AL.sum(AL.Q(q).map((m) => arr[m]));
    const line = (label, fn, cls) => `<tr class="${cls || ''}"><td>${label}</td>${[0, 1, 2, 3].map((q) => AL.Q(q).map((m) => `<td class="num">${fmt(fn([m]))}</td>`).join('') + `<td class="num qcol">${fmt(fn(AL.Q(q)))}</td>`).join('')}<td class="num"><b>${fmt(fn(ALL))}</b></td></tr>`;
    const P = (ms) => AL.period(o, ms);
    const hdr = `<tr><th></th>${[0, 1, 2, 3].map((q) => AL.Q(q).map((m) => `<th class="num">${MN[m]}</th>`).join('') + `<th class="num qcol">Q${q + 1}</th>`).join('')}<th class="num">Year</th></tr>`;
    const phRow = `<tr><td>Month's share of quarter %</td>${[0, 1, 2, 3].map((q) => { const w = AL.Q(q).map((m) => Math.max(0, +c.phase[m] || 0)), s = AL.sum(w) || 1; return AL.Q(q).map((m, j) => `<td class="num">${pin(`co|${c.code}|phase|${m}`, w[j] / s, '', 52)}</td>`).join('') + '<td class="qcol"></td>'; }).join('')}<td><button class="btn sm" data-al-act="even">Even split</button></td></tr>`;
    const blUsd = `<tr class="small"><td>BL in USD</td>${[0, 1, 2, 3].map((q) => AL.Q(q).map((m) => { const x = R.monthly[c.code].BL[m]; const mv = ph.moved.some((y) => y.from === m || y.to === m); return `<td class="num ${x > cap + 1 ? 'bad' : ''}" ${mv ? 'title="Moved to keep every month under the cap"' : ''}>${fmtM(x / st.settings.usdRate)}${mv ? '*' : ''}</td>`; }).join('') + '<td class="qcol"></td>').join('')}<td></td></tr>`;
    const pl = `<div class="card"><h2>Monthly plan and P&amp;L</h2><p class="sub">Type a month's share of its quarter to re-phase (each quarter is rescaled to 100%). BL is kept under USD ${(st.settings.blCapUsd / 1e6).toFixed(0)}m a month; amounts marked * were moved to another month to stay under it.</p>
      <div class="tw" style="max-height:none"><table class="al-pl"><thead>${hdr}</thead><tbody>${phRow}
      ${line('VAT sales', (ms) => P(ms).vat)}${line('BL sales', (ms) => P(ms).bl)}${blUsd}${line('HK-HK sales', (ms) => P(ms).hk)}${line('Revenue', (ms) => P(ms).rev, 'tot')}
      ${line('Purchases', (ms) => P(ms).cost)}${line('Gross profit', (ms) => P(ms).gp, 'tot')}
      ${line('Output VAT', (ms) => P(ms).outVat)}${line('Input VAT', (ms) => P(ms).inVat)}${line('Net VAT payable', (ms) => P(ms).netVat, 'tot')}
      ${line('Sales to group cos', (ms) => P(ms).icS)}${line('Purchases from group cos', (ms) => P(ms).icP)}</tbody></table></div></div>`;
    return head + inputs + pl + `<div class="grid2">${cpCard(c, 'B')}${cpCard(c, 'S')}</div>` + addCard(c);
  }

  function cpCard(c, side) {
    const st = A(), R = calc(), rows = side === 'B' ? R.sales : R.purch;
    const alloc = {}; rows.forEach((r) => { if (r.co !== c.code) return; const a = (alloc[r.k] = alloc[r.k] || { VAT: 0, BL: 0, 'HK-HK': 0, tier: {} }); a[r.ch] += r.v; a.tier[r.tier] = 1; });
    const links = (st.maps[c.code] || []).map((l, i) => Object.assign({ i }, l)).filter((l) => l.side === side);
    const mapped = new Set(links.map((l) => l.key));
    const chans = (k) => CH.filter((ch) => AL.eligible(st, side, ch, k)).join(', ') || '<span class="badge b-warn" title="Region not eligible for any channel from this side">none</span>';
    const regionSel = (k) => AL.isGroupKey(k) ? 'UAE' : `<select class="al-in" data-al-region="${esc(k)}">${['', ...AL.REGIONS].map((r) => `<option ${r === AL.regionOf(st, k) ? 'selected' : ''} value="${r}">${r || '—'}</option>`).join('')}</select>`;
    const amt = (a) => (a ? CH.map((ch) => (a[ch] > 0.5 ? `<div class="small">${ch} ${fmtM(a[ch])}</div>` : '')).join('') : '<span class="muted small">–</span>');
    const pool = Object.entries(alloc).filter(([k]) => !mapped.has(k)).sort((a, b) => AL.sum(CH.map((ch) => b[1][ch])) - AL.sum(CH.map((ch) => a[1][ch])));
    return `<div class="card"><h2>${side === 'B' ? 'Buyers' : 'Suppliers'} of ${esc(c.name)}</h2>
      <p class="sub">Weight = how much of the company's ${side === 'B' ? 'sales' : 'purchases'} each one gets (2026 bank volume to start). Untick to leave one out. The region decides the channel: UAE for VAT, HK for HK-HK, ${side === 'B' ? 'overseas outside HK' : 'outside the UAE'} for BL.</p>
      <div class="tw"><table><thead><tr><th></th><th>${side === 'B' ? 'Buyer' : 'Supplier'}</th><th>Region</th><th>Channels</th><th class="num">Weight (AED)</th><th class="num">2027 allocated</th><th></th></tr></thead><tbody>
      ${links.map((l) => `<tr class="${l.on ? '' : 'off'}"><td><input type="checkbox" data-al-on="${c.code}|${l.i}" ${l.on ? 'checked' : ''}></td><td>${AL.isGroupKey(l.key) ? `<a href="#" data-al-open="${l.key.slice(2)}"><b>${esc(AL.nameOf(st, l.key))}</b></a> <span class="badge b-acc">group</span>` : esc(AL.nameOf(st, l.key))}${l.src === 'added' ? ' <span class="badge b-n">added</span>' : ''}</td>
        <td>${regionSel(l.key)}</td><td class="small">${chans(l.key)}</td><td class="num">${num(`map|${c.code}|${l.i}|weight`, l.weight, 105)}</td><td class="num">${amt(alloc[l.key])}</td><td><button class="btn sm danger" data-al-rm="${c.code}|${l.i}" title="Remove from this company's map">✕</button></td></tr>`).join('') || `<tr><td colspan="7" class="empty">No ${side === 'B' ? 'buyers' : 'suppliers'} mapped.</td></tr>`}
      </tbody></table></div>
      ${pool.length ? `<h3 class="al-h3">From the group pool (not in this company's map)</h3><p class="sub">No mapped ${side === 'B' ? 'buyer' : 'supplier'} for these channels, so counterparties used elsewhere in the group are proposed. Add one to the map to make it this company's own.</p>
      <div class="tw" style="max-height:300px"><table><tbody>${pool.slice(0, 40).map(([k, a]) => `<tr><td>${esc(AL.nameOf(st, k))}</td><td class="small">${esc(AL.regionOf(st, k))}</td><td class="num">${amt(a)}</td><td><button class="btn sm" data-al-adopt="${c.code}|${side}|${esc(k)}" data-w="${Math.round(AL.sum(CH.map((ch) => a[ch])))}">Add to map</button></td></tr>`).join('')}</tbody></table></div>` : ''}</div>`;
  }

  function addCard(c) {
    const st = A();
    const opts = Object.entries(st.counterparties).map(([k, x]) => `<option value="${esc(x.name)}">`).join('') + st.companies.filter((x) => x.code !== c.code).map((x) => `<option value="${esc(x.code + ' · ' + x.name)}">`).join('');
    return `<div class="card"><h2>Add a buyer or supplier for ${esc(c.name)}</h2><p class="sub">Pick a known name, a group company (code · name), or type a new one with its region.</p>
      <div class="row"><select id="al-add-side"><option value="B">Buyer</option><option value="S">Supplier</option></select>
      <input type="text" id="al-add-name" list="al-names" placeholder="Name" style="min-width:300px"><datalist id="al-names">${opts}</datalist>
      <select id="al-add-region">${AL.REGIONS.map((r) => `<option>${r}</option>`).join('')}</select>
      <input type="text" id="al-add-w" placeholder="Weight, e.g. 10m" style="width:130px"><button class="btn pri" data-al-act="add">Add</button></div></div>`;
  }

  function vCps() {
    const st = A(), R = calc();
    let L = AL.load(R);
    const q = v.cpq.trim().toLowerCase();
    if (q) L = L.filter((l) => l.name.toLowerCase().includes(q));
    if (v.cprole) L = L.filter((l) => l.role === v.cprole);
    return `<div class="card"><div class="card-head"><div><h2>External buyers and suppliers across the group</h2><p class="sub">Total 2027 volume each would carry. Change a region here and it applies everywhere that name is used: the region decides which channel it can take.</p></div>
      <input type="text" data-al-cpq placeholder="Search name" value="${esc(v.cpq)}" style="width:200px"><select data-al-cprole><option value="">Buyers and suppliers</option><option ${v.cprole === 'Buyer' ? 'selected' : ''}>Buyer</option><option ${v.cprole === 'Supplier' ? 'selected' : ''}>Supplier</option></select></div>
      <div class="tw"><table><thead><tr><th>Name</th><th>Region</th><th>Role</th><th class="num">Companies</th><th class="num">Total 2027</th><th class="num">Of which group pool</th><th class="num">Largest month</th><th>Used by</th></tr></thead><tbody>
      ${L.slice(0, 400).map((l) => `<tr><td>${esc(l.name)}</td><td><select class="al-in" data-al-region="${esc(l.key)}">${['', ...AL.REGIONS].map((r) => `<option ${r === l.region ? 'selected' : ''} value="${r}">${r || '—'}</option>`).join('')}</select></td><td>${l.role}</td><td class="num">${l.cos.size}</td><td class="num"><b>${fmtM(l.tot)}</b></td><td class="num">${l.pool > 0.5 ? fmtM(l.pool) : '-'}</td><td class="num">${fmtM(Math.max(...l.mon))}</td>
        <td class="small">${[...l.cos].sort().map((x) => `<a href="#" data-al-open="${x}">${x}</a>`).join(' ')}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">None.</td></tr>'}</tbody></table></div></div>`;
  }

  function vIc() {
    const st = A(), R = calc(), P = AL.interco(R), VR = st.settings.vatRate;
    return `<div class="card"><h2>Inter-company sales 2027</h2><p class="sub">Group companies sell to each other on VAT invoices only, up to what the buyer needs to buy for its own VAT sales. Each sale is the buyer's purchase with the same net and VAT.</p>
      <div class="tw"><table><thead><tr><th>Seller</th><th>Buyer</th><th class="num">Q1</th><th class="num">Q2</th><th class="num">Q3</th><th class="num">Q4</th><th class="num">Net 2027</th><th class="num">VAT</th><th class="num">In buyer's purchases</th><th></th></tr></thead><tbody>
      ${P.map((p) => `<tr><td><a href="#" data-al-open="${p.a}">${p.a}</a> · ${esc(AL.nameOf(st, 'G:' + p.a))}</td><td><a href="#" data-al-open="${p.b}">${p.b}</a> · ${esc(AL.nameOf(st, 'G:' + p.b))}</td>${p.q.map((x) => `<td class="num">${fmt(x)}</td>`).join('')}<td class="num"><b>${fmt(p.t)}</b></td><td class="num">${fmt(p.t * VR)}</td><td class="num">${fmt(p.p)}</td><td>${Math.abs(p.t - p.p) < 1 ? '<span class="badge b-good">OK</span>' : '<span class="badge b-bad">Check</span>'}</td></tr>`).join('') || '<tr><td colspan="10" class="empty">No inter-company sales.</td></tr>'}
      </tbody></table></div></div>`;
  }

  function vSchedule() {
    const st = A(), R = calc(), f = v.sch, VR = st.settings.vatRate;
    let rows = R.sales.filter((r) => r.v >= 1 && (!f.co || r.co === f.co) && (f.m === '' || r.m === +f.m) && (!f.ch || r.ch === f.ch));
    rows.sort((a, b) => a.m - b.m || a.co.localeCompare(b.co) || CH.indexOf(a.ch) - CH.indexOf(b.ch) || b.v - a.v);
    const tot = AL.sum(rows.map((r) => r.v));
    return `<div class="card"><div class="card-head"><div><h2>Monthly invoicing schedule</h2><p class="sub">Who invoices whom, each month. ${rows.length.toLocaleString()} lines, net ${fmt(tot)}${rows.length > 500 ? '. Showing the first 500: filter, or export for all' : ''}.</p></div>
      <select data-al-sch="co"><option value="">All companies</option>${st.companies.map((c) => `<option value="${c.code}" ${f.co === c.code ? 'selected' : ''}>${c.code} · ${esc(c.name)}</option>`).join('')}</select>
      <select data-al-sch="m"><option value="">All months</option>${MN.map((m, i) => `<option value="${i}" ${f.m === String(i) ? 'selected' : ''}>${m} 2027</option>`).join('')}</select>
      <select data-al-sch="ch"><option value="">All channels</option>${CH.map((c) => `<option ${f.ch === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="tw"><table><thead><tr><th>Month</th><th>Seller</th><th>Channel</th><th>Buyer</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th><th>Source</th></tr></thead><tbody>
      ${rows.slice(0, 500).map((r) => { const vat = r.ch === 'VAT' ? r.v * VR : 0; return `<tr><td>${MN[r.m]} 27</td><td>${r.co} · ${esc(AL.nameOf(st, 'G:' + r.co))}</td><td>${r.ch}</td><td>${AL.isGroupKey(r.k) ? `<b>${esc(AL.nameOf(st, r.k))}</b>` : esc(AL.nameOf(st, r.k))}</td><td class="num">${fmt(r.v)}</td><td class="num">${vat ? fmt(vat) : ''}</td><td class="num">${fmt(r.v + vat)}</td><td>${r.tier === 'mapping' ? '<span class="badge b-n">Own map</span>' : '<span class="badge b-warn">Group pool</span>'}</td></tr>`; }).join('') || '<tr><td colspan="8" class="empty">Nothing for this filter.</td></tr>'}
      </tbody></table></div></div>`;
  }

  function vSettings() {
    const st = A(), s = st.settings, H2 = H.getState();
    return `<div class="card"><h2>Rules used for every company</h2><p class="sub">A change here re-runs the whole allocation.</p>
      <div class="row top">
        <label class="field">Default GP %${pin('set|gpDefault', s.gpDefault)}</label>
        <label class="field">Default HK share of non-VAT %${pin('set|hkShare', s.hkShare)}</label>
        <label class="field">BL cap per company per month (USD)${num('set|blCapUsd', s.blCapUsd, 130)}</label>
        <label class="field">AED per USD<input type="text" class="al-in" style="width:80px" data-al-dec="set|usdRate" value="${s.usdRate}"></label>
        <label class="field">Max share for one counterparty %${pin('set|maxShare', s.maxShare)}</label>
        <label class="field">VAT rate %${pin('set|vatRate', s.vatRate)}</label>
        <label class="field">Minimum weight (AED)${num('set|minWeight', s.minWeight, 100)}</label></div>
      <div class="note">How it allocates, each month:
        <br>1. VAT sales go to the company's UAE buyers by weight. A group company takes only as much as it needs to buy for its own VAT sales (its VAT sales × (1 − GP)); the rest goes to the company's external UAE buyers.
        <br>2. BL sales go to overseas buyers outside HK; HK-HK sales to HK buyers. No one takes more than the max share when there are 3 or more.
        <br>3. Purchases = sales × (1 − GP). VAT stock is bought from group sellers first, then UAE suppliers; BL stock from overseas suppliers; HK-HK stock from HK suppliers.
        <br>4. Where a company has no mapped counterparty for a channel, the group pool (everyone's mapped counterparties) is used and marked "Group pool".
        <br><b>No VAT refunds:</b> only VAT-channel stock carries UAE input VAT, and it is at most the VAT sales, so net VAT payable = VAT rate × GP × VAT sales for every company, every month.</div></div>
    <div class="card"><h2>Link to the tracker</h2><p class="sub">When on, the monthly targets and GP margins here become the tracker's 2027 targets: Overview, Company, Inter-company capacity, Deal routing and the 15-day plan all follow your edits.${H2.demo ? ' <b>Not available while demo data is loaded.</b>' : ''}</p>
      <label class="row"><input type="checkbox" data-al-sync ${st.sync ? 'checked' : ''} ${H2.demo ? 'disabled' : ''}> Use this allocation as the tracker's 2027 targets and GP margins</label></div>
    <div class="card"><h2>Start again</h2><p class="sub">Puts back the original Forecast 2027 figures, phasing and 2026 bank mapping, and drops every edit.</p><button class="btn danger" data-al-act="reset-all">Reset everything to the original plan…</button></div>`;
  }

  // ---------- events
  function bind() {
    document.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-al-sub],[data-al-open],[data-al-sort],[data-al-act],[data-al-rm],[data-al-adopt]');
      if (!t) return;
      if (t.dataset.alAct === 'import-seed') { importSeed(); return; }
      if (!A()) return;
      const d = t.dataset;
      if (d.alSub) { v.sub = d.alSub; H.render(); return; }
      if (d.alOpen) { e.preventDefault(); v.co = d.alOpen; v.sub = 'company'; H.render(); window.scrollTo(0, 0); return; }
      if (d.alSort) { v.sort = { k: d.alSort, d: v.sort.k === d.alSort ? -v.sort.d : (['code', 'name'].includes(d.alSort) ? 1 : -1) }; H.render(); return; }
      if (d.alRm) { const [co, i] = d.alRm.split('|'); const l = A().maps[co][+i]; A().maps[co].splice(+i, 1); changed(`${AL.nameOf(A(), l.key)} removed from ${co}.`); return; }
      if (d.alAdopt) { const [co, side, ...k] = d.alAdopt.split('|'); const key = k.join('|'); (A().maps[co] = A().maps[co] || []).push({ side, key, aed: 0, weight: +t.dataset.w || 1e6, on: true, src: 'added' }); changed(`${AL.nameOf(A(), key)} added to ${co}'s map.`); return; }
      const act = d.alAct;
      if (act === 'export') {
        const wb = AL.workbook(calc(), window.XLSX); window.XLSX.writeFile(wb, `2027 Proposed Allocation and Financials ${new Date().toISOString().slice(0, 10)}.xlsx`, { compression: true }); return;
      }
      if (act === 'even') { const c = coBy(v.co); c.phase = Array(12).fill(1 / 3); changed('Each quarter is now split evenly across its months.'); return; }
      if (act === 'reset-co') {
        const s = seed || H.getState().allocSeed || await loadSeed(), sc = s.companies.find((x) => x.code === v.co); if (!sc) return;
        const i = A().companies.findIndex((x) => x.code === v.co);
        A().companies[i] = { code: sc.code, name: sc.name, vatQ: sc.vatQ.slice(), nonVat: sc.nonVat, hkShare: null, gp: null, phase: sc.phase.slice() };
        A().maps[v.co] = JSON.parse(JSON.stringify(s.maps[v.co] || []));
        changed(`${v.co} is back to the original plan and mapping.`); return;
      }
      if (act === 'reset-all') {
        if (!t.classList.contains('arm')) { t.classList.add('arm'); t.textContent = 'Click again to reset everything'; setTimeout(() => { t.classList.remove('arm'); t.textContent = 'Reset everything to the original plan…'; }, 4000); return; }
        const s = seed || H.getState().allocSeed || await loadSeed(), sync = A().sync; H.getState().alloc = AL.fromSeed(s); A().sync = sync; changed('Back to the original plan and mapping.'); return;
      }
      if (act === 'add') {
        const c = coBy(v.co), side = $('#al-add-side').value, name = $('#al-add-name').value.trim(), region = $('#al-add-region').value, w = parseAmt($('#al-add-w').value);
        if (!name) { H.toast('Enter a name.'); return; }
        let key = null;
        const gm = name.match(/^(C\d+)\s*·/); if (gm && coBy(gm[1])) key = 'G:' + gm[1];
        if (!key) { const hit = Object.entries(A().counterparties).find(([, x]) => x.name.toLowerCase() === name.toLowerCase()); if (hit) key = hit[0]; }
        if (!key) { key = 'X:' + name.toUpperCase().replace(/[^A-Z0-9]/g, '') + ':' + Date.now().toString(36); A().counterparties[key] = { name, region, kind: 'company' }; }
        if (key === 'G:' + c.code) { H.toast('A company cannot trade with itself.'); return; }
        if ((A().maps[c.code] || []).some((l) => l.key === key && l.side === side)) { H.toast('Already in the map.'); return; }
        (A().maps[c.code] = A().maps[c.code] || []).push({ side, key, aed: 0, weight: w && w > 0 ? w : 1e6, on: true, src: 'added' });
        changed(`${name} added as ${side === 'B' ? 'buyer' : 'supplier'} of ${c.code}.`);
      }
    });
    document.addEventListener('change', (e) => {
      const t = e.target, d = t.dataset; if (!A()) return;
      if (d.alCo != null) { v.co = t.value; H.render(); return; }
      if (d.alSch) { v.sch[d.alSch] = t.value; H.render(); return; }
      if (d.alCprole != null) { v.cprole = t.value; H.render(); return; }
      if (d.alSync != null) { A().sync = t.checked; changed(t.checked ? 'The tracker now uses these 2027 targets and GP margins.' : 'The tracker keeps its current targets; edits here no longer flow to it.'); return; }
      if (d.alOn) { const [co, i] = d.alOn.split('|'); A().maps[co][+i].on = t.checked; changed(); return; }
      if (d.alRegion) { A().counterparties[d.alRegion].region = t.value; changed(`Region updated for ${A().counterparties[d.alRegion].name}, everywhere it is used.`); return; }
      if (d.alNum) {
        const x = parseAmt(t.value);
        if (x == null && /^co\|.*\|(nonVat|vatQ)/.test(d.alNum)) { setPath(d.alNum, 0); changed(); return; }
        if (x == null || isNaN(x) || x < 0) { H.toast('Enter an amount like 12.5m, 800k or 1,250,000.'); H.render(); return; }
        setPath(d.alNum, x); changed(); return;
      }
      if (d.alDec) { const x = parseFloat(t.value); if (!(x > 0)) { H.toast('Enter a number above 0.'); H.render(); return; } setPath(d.alDec, x); changed(); return; }
      if (d.alPct) {
        const raw = t.value.replace('%', '').trim(), p = d.alPct;
        if (raw === '' && /\|(gp|hkShare)$/.test(p) && p.startsWith('co|')) { setPath(p, null); changed(); return; }
        const x = parseFloat(raw) / 100;
        const max = /phase/.test(p) ? 10 : 1;
        if (!isFinite(x) || x < 0 || x >= max + (/(hkShare|maxShare)$/.test(p) ? 0.0001 : 0)) { H.toast('Enter a percentage between 0 and 100.'); H.render(); return; }
        if (/phase\|\d+$/.test(p)) {   // a month's share of its quarter: rescale the other two months
          const c = coBy(p.split('|')[1]), m = +p.split('|')[3], q = Math.floor(m / 3), idx = AL.Q(q);
          const others = idx.filter((j) => j !== m), cur = others.map((j) => Math.max(0, +c.phase[j] || 0)), cs = AL.sum(cur);
          const y = Math.min(1, x); c.phase[m] = y;
          others.forEach((j, k) => { c.phase[j] = cs > 0 ? (1 - y) * cur[k] / cs : (1 - y) / 2; });
          changed(); return;
        }
        setPath(p, x); changed(); return;
      }
    });
    let qt;
    document.addEventListener('input', (e) => {
      if (e.target.dataset.alCpq == null) return;
      clearTimeout(qt); const val = e.target.value;
      qt = setTimeout(() => { v.cpq = val; H.render(); const i = $('[data-al-cpq]'); if (i) { i.focus(); i.setSelectionRange(val.length, val.length); } }, 300);
    });
  }

  window.AllocUI = {
    init(hooks) { H = hooks; bind(); },
    view,
    reset() { R = null; },
    open(code) { v.co = code; v.sub = 'company'; },
  };
})();
