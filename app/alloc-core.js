/* 2027 allocation engine. Pure functions: inputs in, full allocation out.
   Every figure in the 2027 allocation screen and its Excel export comes from Alloc.run(inputs). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Alloc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const CH = ['VAT', 'BL', 'HK-HK'];
  const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const REGIONS = ['UAE', 'HK', 'USA', 'UK', 'India', 'China', 'Singapore', 'Saudi Arabia', 'Turkey', 'Other'];
  const defaultSettings = () => ({ hkShare: 0.30, gpDefault: 0.02, usdRate: 3.6725, blCapUsd: 20000000, maxShare: 0.40, vatRate: 0.05, minWeight: 50000 });

  function fromSeed(seed) {
    return {
      version: 1, settings: defaultSettings(), sync: false,
      companies: seed.companies.map((c) => ({ code: c.code, name: c.name, vatQ: c.vatQ.slice(), nonVat: c.nonVat, hkShare: null, gp: null, phase: c.phase.slice() })),
      counterparties: JSON.parse(JSON.stringify(seed.counterparties)),
      maps: JSON.parse(JSON.stringify(seed.maps)),
      seedAt: new Date().toISOString(),
    };
  }

  const isGroupKey = (k) => k.startsWith('G:');
  function regionOf(A, k) { return isGroupKey(k) ? 'UAE' : ((A.counterparties[k] || {}).region || ''); }
  function nameOf(A, k) {
    if (isGroupKey(k)) { const c = A.companies.find((x) => x.code === k.slice(2)); return c ? c.name : k.slice(2); }
    return (A.counterparties[k] || {}).name || k;
  }
  // which counterparties can take part in a channel, from this side
  function eligible(A, side, ch, k) {
    const reg = regionOf(A, k), g = isGroupKey(k);
    if (ch === 'VAT') return reg === 'UAE';
    if (ch === 'HK-HK') return !g && reg === 'HK';
    if (side === 'B') return !g && reg !== 'UAE' && reg !== 'HK';   // BL exports: overseas buyers outside HK
    return !g && reg !== 'UAE';                                       // BL stock: bought offshore, no UAE VAT
  }

  function gpOf(A, c) { return c.gp == null ? A.settings.gpDefault : c.gp; }
  function hkOf(A, c) { return c.hkShare == null ? A.settings.hkShare : c.hkShare; }

  // ---------- monthly targets from quarterly figures + phasing, BL kept under the monthly cap
  function phaseMonths(A, c) {
    const out = { VAT: Array(12).fill(0), BL: Array(12).fill(0), 'HK-HK': Array(12).fill(0) };
    const hk = hkOf(A, c), bl = c.nonVat * (1 - hk), hkAmt = c.nonVat * hk;
    for (let q = 0; q < 4; q++) {
      const w = [0, 1, 2].map((i) => Math.max(0, +c.phase[q * 3 + i] || 0)); let s = w[0] + w[1] + w[2];
      const n = s > 0 ? w.map((x) => x / s) : [1 / 3, 1 / 3, 1 / 3];
      for (let i = 0; i < 3; i++) {
        out.VAT[q * 3 + i] = (c.vatQ[q] || 0) * n[i]; out.BL[q * 3 + i] = (bl / 4) * n[i]; out['HK-HK'][q * 3 + i] = (hkAmt / 4) * n[i];
      }
    }
    const cap = A.settings.blCapUsd * A.settings.usdRate, moved = [];
    const spread = (from, cands) => {
      const ex = out.BL[from] - cap; if (ex <= 0.5) return;
      const room = cands.filter((m) => m !== from && out.BL[m] < cap - 0.5); const tot = room.reduce((a, m) => a + (cap - out.BL[m]), 0);
      if (tot <= 0) return;
      const take = Math.min(ex, tot);
      room.forEach((m) => { const x = take * (cap - out.BL[m]) / tot; out.BL[m] += x; moved.push({ from, to: m, amount: x }); });
      out.BL[from] -= take;
    };
    for (let m = 0; m < 12; m++) spread(m, [0, 1, 2].map((i) => Math.floor(m / 3) * 3 + i));
    for (let m = 0; m < 12; m++) spread(m, [...Array(12).keys()]);
    return { months: out, moved, overCap: out.BL.map((v, m) => (v > cap + 1 ? m : -1)).filter((m) => m >= 0) };
  }

  // ---------- split an amount over weighted counterparties, no one above maxShare when there are 3+
  function split(amount, weights, maxShare) {
    const keys = Object.keys(weights);
    if (!keys.length || amount <= 0) return {};
    const w = Object.assign({}, weights);
    if (keys.length >= 3) {
      for (let it = 0; it < 10; it++) {
        const tot = keys.reduce((a, k) => a + w[k], 0);
        const over = keys.filter((k) => w[k] / tot > maxShare);
        if (!over.length) break;
        over.forEach((k) => { w[k] = maxShare * (tot - w[k]) / (1 - maxShare) * 0.999; });
      }
    }
    const tot = keys.reduce((a, k) => a + w[k], 0), out = {};
    keys.forEach((k) => { out[k] = amount * w[k] / tot; });
    return out;
  }

  function run(A) {
    const S = A.settings, VR = S.vatRate;
    const cos = A.companies, codes = new Set(cos.map((c) => c.code));
    const grp = (k) => isGroupKey(k) && codes.has(k.slice(2));
    const ph = {}, monthly = {};
    cos.forEach((c) => { ph[c.code] = phaseMonths(A, c); monthly[c.code] = ph[c.code].months; });
    // own pools
    const pools = {};
    const pool = (code, side, ch) => {
      const key = code + side + ch; if (pools[key]) return pools[key];
      const out = {};
      (A.maps[code] || []).forEach((l) => {
        if (!l.on || l.side !== side || !(l.weight > 0) || l.key === 'G:' + code) return;
        if (isGroupKey(l.key) && !grp(l.key)) return;
        if (!eligible(A, side, ch, l.key)) return;
        out[l.key] = (out[l.key] || 0) + Math.max(l.weight, S.minWeight);
      });
      return (pools[key] = out);
    };
    const gpool = {};
    ['B', 'S'].forEach((side) => CH.forEach((ch) => {
      const t = {}; cos.forEach((c) => Object.entries(pool(c.code, side, ch)).forEach(([k, v]) => { if (!isGroupKey(k)) t[k] = (t[k] || 0) + v; }));
      gpool[side + ch] = t;
    }));
    const ext = (o) => { const r = {}; Object.entries(o).forEach(([k, v]) => { if (!grp(k)) r[k] = v; }); return r; };
    const pick = (code, side, ch, groupOk) => { const own = groupOk ? pool(code, side, ch) : ext(pool(code, side, ch)); return Object.keys(own).length ? [own, 'mapping'] : [gpool[side + ch], 'group pool']; };

    const sales = new Map(), purch = new Map(), issues = [];
    const add = (M, a, m, ch, k, tier, v) => { if (v <= 0) return; const key = a + '|' + m + '|' + ch + '|' + k + '|' + tier; M.set(key, (M.get(key) || 0) + v); };
    const gpc = {}; cos.forEach((c) => { gpc[c.code] = gpOf(A, c); });
    for (let m = 0; m < 12; m++) {
      const need = {}; cos.forEach((c) => { need[c.code] = {}; CH.forEach((ch) => { need[c.code][ch] = monthly[c.code][ch][m] * (1 - gpc[c.code]); }); });
      // group buyers only take VAT sales up to their own VAT purchase need: that keeps every company's input VAT <= output VAT
      const vatRoom = {}; cos.forEach((c) => { vatRoom[c.code] = need[c.code].VAT; });
      const want = {}, leftover = {};
      cos.forEach((c) => {
        const amt = monthly[c.code].VAT[m]; if (amt <= 0) return;
        const [pl, tier] = pick(c.code, 'B', 'VAT', true);
        if (!Object.keys(pl).length) { issues.push({ code: c.code, msg: 'No UAE buyer anywhere in the group for VAT sales.' }); return; }
        leftover[c.code] = 0;
        Object.entries(split(amt, pl, S.maxShare)).forEach(([k, v]) => {
          if (grp(k)) { (want[k.slice(2)] = want[k.slice(2)] || {})[c.code] = v; } else add(sales, c.code, m, 'VAT', k, tier, v);
        });
      });
      Object.entries(want).forEach(([b, d]) => {
        const tot = Object.values(d).reduce((x, y) => x + y, 0); const f = tot > 0 ? Math.min(1, Math.max(0, vatRoom[b]) / tot) : 0;
        Object.entries(d).forEach(([a, v]) => { add(sales, a, m, 'VAT', 'G:' + b, 'mapping', v * f); add(purch, b, m, 'VAT', 'G:' + a, 'mapping', v * f); leftover[a] += v * (1 - f); });
        vatRoom[b] -= tot * f;
      });
      Object.entries(leftover).forEach(([a, v]) => {
        if (v <= 0.5) return;
        const [pl, tier] = pick(a, 'B', 'VAT', false);
        Object.entries(split(v, pl, S.maxShare)).forEach(([k, x]) => add(sales, a, m, 'VAT', k, tier, x));
      });
      cos.forEach((c) => ['BL', 'HK-HK'].forEach((ch) => {
        const amt = monthly[c.code][ch][m]; if (amt <= 0) return;
        const [pl, tier] = pick(c.code, 'B', ch, false);
        if (!Object.keys(pl).length) { issues.push({ code: c.code, msg: `No ${ch} buyer anywhere in the group.` }); return; }
        Object.entries(split(amt, pl, S.maxShare)).forEach(([k, x]) => add(sales, c.code, m, ch, k, tier, x));
      }));
      cos.forEach((c) => {
        const rem = Object.assign({}, need[c.code]);
        rem.VAT -= Math.max(0, need[c.code].VAT - Math.max(0, vatRoom[c.code]));   // covered by group sellers
        CH.forEach((ch) => {
          if (rem[ch] <= 0.5) return;
          const [pl, tier] = pick(c.code, 'S', ch, false);
          if (!Object.keys(pl).length) { issues.push({ code: c.code, msg: `No ${ch} supplier anywhere in the group.` }); return; }
          Object.entries(split(rem[ch], pl, S.maxShare)).forEach(([k, x]) => add(purch, c.code, m, ch, k, tier, x));
        });
      });
    }
    const rows = (M) => [...M].map(([key, v]) => { const p = key.split('|'); return { co: p[0], m: +p[1], ch: p[2], k: p[3], tier: p[4], v }; });
    const R = { sales: rows(sales), purch: rows(purch), monthly, phasing: ph, gp: gpc, issues: dedupe(issues), A };
    R.co = summarize(R);
    checks(R);
    return R;
  }
  function dedupe(xs) { const s = new Set(); return xs.filter((x) => { const k = x.code + x.msg; if (s.has(k)) return false; s.add(k); return true; }); }

  // per company, per month figures used by every view
  function summarize(R) {
    const A = R.A, VR = A.settings.vatRate, out = {};
    const blank = () => Array(12).fill(0);
    A.companies.forEach((c) => {
      out[c.code] = { rev: { VAT: blank(), BL: blank(), 'HK-HK': blank() }, cost: { VAT: blank(), BL: blank(), 'HK-HK': blank() }, outVat: blank(), inVat: blank(), icS: blank(), icP: blank(), mapped: 0, pooled: 0, poolCh: {} };
    });
    R.sales.forEach((r) => {
      const o = out[r.co]; o.rev[r.ch][r.m] += r.v;
      if (r.ch === 'VAT') o.outVat[r.m] += r.v * VR;
      if (isGroupKey(r.k)) o.icS[r.m] += r.v;
      if (r.tier === 'mapping') o.mapped += r.v; else { o.pooled += r.v; o.poolCh['sell ' + r.ch] = (o.poolCh['sell ' + r.ch] || 0) + r.v; }
    });
    R.purch.forEach((r) => {
      const o = out[r.co]; o.cost[r.ch][r.m] += r.v;
      if (r.ch === 'VAT') o.inVat[r.m] += r.v * VR;     // VAT-channel stock is bought from UAE suppliers
      if (isGroupKey(r.k)) o.icP[r.m] += r.v;
      if (r.tier !== 'mapping') o.poolCh['buy ' + r.ch] = (o.poolCh['buy ' + r.ch] || 0) + r.v;
    });
    return out;
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  function period(o, ms) {
    const r = (ch) => ms.reduce((a, m) => a + o.rev[ch][m], 0), p = (ch) => ms.reduce((a, m) => a + o.cost[ch][m], 0);
    const s = (arr) => ms.reduce((a, m) => a + arr[m], 0);
    const x = { vat: r('VAT'), bl: r('BL'), hk: r('HK-HK'), pVat: p('VAT'), pBl: p('BL'), pHk: p('HK-HK'), outVat: s(o.outVat), inVat: s(o.inVat), icS: s(o.icS), icP: s(o.icP) };
    x.rev = x.vat + x.bl + x.hk; x.cost = x.pVat + x.pBl + x.pHk; x.gp = x.rev - x.cost; x.netVat = x.outVat - x.inVat;
    return x;
  }
  const ALL = [...Array(12).keys()];
  const Q = (q) => [q * 3, q * 3 + 1, q * 3 + 2];

  function checks(R) {
    const A = R.A, cap = A.settings.blCapUsd * A.settings.usdRate;
    A.companies.forEach((c) => {
      const o = R.co[c.code], y = period(o, ALL);
      const target = sum(c.vatQ) + c.nonVat;
      if (Math.abs(y.rev - target) > 1 && !R.issues.some((i) => i.code === c.code)) R.issues.push({ code: c.code, msg: `Allocated ${Math.round(y.rev).toLocaleString()} against target ${Math.round(target).toLocaleString()}.` });
      ALL.forEach((m) => {
        if (o.outVat[m] - o.inVat[m] < -1) R.issues.push({ code: c.code, msg: `${MN[m]}: input VAT above output VAT.` });
        if (o.rev.BL[m] > cap + 1) R.issues.push({ code: c.code, msg: `${MN[m]}: BL ${Math.round(o.rev.BL[m] / A.settings.usdRate).toLocaleString()} USD is over the USD ${(A.settings.blCapUsd / 1e6).toFixed(0)}m cap even after moving amounts to other months.` });
      });
    });
    const ic = {};
    R.sales.forEach((r) => { if (isGroupKey(r.k)) { const k = r.co + '>' + r.k.slice(2) + '>' + r.m; ic[k] = (ic[k] || 0) + r.v; } });
    R.purch.forEach((r) => { if (isGroupKey(r.k)) { const k = r.k.slice(2) + '>' + r.co + '>' + r.m; ic[k] = (ic[k] || 0) - r.v; } });
    R.icOk = Object.values(ic).every((v) => Math.abs(v) < 1);
    if (!R.icOk) R.issues.push({ code: '', msg: 'Inter-company sales and purchases do not agree.' });
  }

  // ---------- Excel export (SheetJS); used by the app and by the command-line export
  function workbook(R, XLSX) {
    const A = R.A, wb = XLSX.utils.book_new(), cos = A.companies, VR = A.settings.vatRate, U = A.settings.usdRate;
    const sheet = (name, header, rows, widths) => {
      const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
      ws['!cols'] = widths.map((w) => ({ wch: w }));
      const rg = XLSX.utils.decode_range(ws['!ref']);
      for (let r = 1; r <= rg.e.r; r++) for (let c = 0; c <= rg.e.c; c++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell && cell.t === 'n') cell.z = Math.abs(cell.v) < 1 && cell.v !== 0 && /share|%/i.test(header[c]) ? '0.0%' : '#,##0'; }
      ws['!autofilter'] = { ref: ws['!ref'] };
      XLSX.utils.book_append_sheet(wb, ws, name);
    };
    const tier = (t) => (t === 'mapping' ? 'Own mapping' : 'Group pool');
    const typ = (k) => (isGroupKey(k) ? 'Group company' : 'External');
    const readme = [
      ['2027 PROPOSED ALLOCATION AND FINANCIALS – exported ' + new Date().toISOString().slice(0, 16).replace('T', ' ')],
      ['Targets: Forecast 2027 (Turnover Plan), as edited in the tracker. Buyers and suppliers: the 2026 bank-statement mapping, as edited in the tracker.'],
      [`Non-VAT split ${(A.settings.hkShare * 100).toFixed(0)}% HK-HK / ${(100 - A.settings.hkShare * 100).toFixed(0)}% BL unless set per company. BL at most USD ${(A.settings.blCapUsd / 1e6).toFixed(0)}m per company per month.`],
      [`Purchases = sales × (1 − GP). Default GP ${(A.settings.gpDefault * 100).toFixed(1)}% unless set per company.`],
      ['VAT: group companies buy from each other only on VAT invoices and only up to their own VAT purchase need. VAT-channel stock comes from UAE suppliers; BL stock from overseas suppliers; HK-HK stock from HK suppliers.'],
      [`So input VAT never exceeds output VAT: net VAT payable = ${(VR * 100).toFixed(0)}% × GP × VAT sales, and no company is in a refund position.`],
      ['"Group pool" lines: the company has no mapped counterparty for that channel, so one used elsewhere in the group is proposed.'],
    ];
    const ws0 = XLSX.utils.aoa_to_sheet(readme); ws0['!cols'] = [{ wch: 160 }]; XLSX.utils.book_append_sheet(wb, ws0, 'READ ME');
    const sumRows = cos.map((c) => { const o = R.co[c.code], y = period(o, ALL); return [c.code, c.name, y.vat, y.bl, y.hk, y.rev, R.gp[c.code], y.cost, y.gp, y.outVat, y.inVat, y.netVat, y.icS, y.icP, o.mapped, o.pooled, y.rev ? o.pooled / y.rev : 0, Math.max(...o.rev.BL) / U]; });
    sheet('SUMMARY', ['Code', 'Company', 'VAT sales', 'BL sales', 'HK-HK sales', 'Total revenue', 'GP %', 'Purchases', 'Gross profit', 'Output VAT', 'Input VAT', 'Net VAT payable', 'Sales to group cos', 'Purchases from group cos', 'From own mapping', 'From group pool', 'Group pool %', 'Max BL month (USD)'], sumRows, [7, 38, ...Array(16).fill(15)]);
    const pl = (label, periods) => {
      const rows = [];
      cos.forEach((c) => periods.forEach(([l, ms]) => { const y = period(R.co[c.code], ms); rows.push([c.code, c.name, l, y.vat, y.bl, y.hk, y.rev, y.cost, y.gp, y.outVat, y.inVat, y.netVat, y.icS, y.icP]); }));
      sheet(label, ['Code', 'Company', 'Period', 'VAT sales', 'BL sales', 'HK-HK sales', 'Total revenue', 'Purchases', 'Gross profit', 'Output VAT', 'Input VAT', 'Net VAT payable', 'Sales to group cos', 'Purchases from group cos'], rows, [7, 38, 10, ...Array(11).fill(15)]);
    };
    pl('Q P&L', [0, 1, 2, 3].map((q) => [`Q${q + 1} 2027`, Q(q)]));
    pl('MONTHLY P&L', ALL.map((m) => [`${MN[m]} 2027`, [m]]));
    const planRows = (rows, sale) => {
      const agg = new Map();
      rows.forEach((r) => { const k = [r.co, r.ch, r.k, r.tier].join('|'); if (!agg.has(k)) agg.set(k, { r, q: [0, 0, 0, 0] }); agg.get(k).q[Math.floor(r.m / 3)] += r.v; });
      return [...agg.values()].sort((a, b) => a.r.co.localeCompare(b.r.co) || CH.indexOf(a.r.ch) - CH.indexOf(b.r.ch) || sum(b.q) - sum(a.q)).map(({ r, q }) => {
        const t = sum(q), vat = r.ch === 'VAT' ? t * VR : 0;
        return [r.co, nameOf(A, 'G:' + r.co), r.ch, nameOf(A, r.k), typ(r.k), regionOf(A, r.k), ...q, t, vat, t + vat, tier(r.tier)];
      });
    };
    sheet('SALES PLAN', ['Code', 'Seller', 'Channel', 'Buyer', 'Type', 'Region', 'Q1', 'Q2', 'Q3', 'Q4', 'Total 2027 (net)', 'VAT', 'Gross', 'Source'], planRows(R.sales, true), [7, 34, 8, 44, 14, 9, 14, 14, 14, 14, 16, 13, 16, 12]);
    sheet('PURCHASE PLAN', ['Code', 'Buyer (our company)', 'Channel', 'Supplier', 'Type', 'Region', 'Q1', 'Q2', 'Q3', 'Q4', 'Total 2027 (net)', 'Input VAT', 'Gross', 'Source'], planRows(R.purch, false), [7, 34, 8, 44, 14, 9, 14, 14, 14, 14, 16, 13, 16, 12]);
    sheet('INTERCOMPANY', ['Seller', 'Seller name', 'Buyer', 'Buyer name', 'Q1', 'Q2', 'Q3', 'Q4', 'Total 2027 (net)', 'VAT', 'Buyer books: purchase', 'Check'], interco(R).map((p) => [p.a, nameOf(A, 'G:' + p.a), p.b, nameOf(A, 'G:' + p.b), ...p.q, p.t, p.t * VR, p.p, Math.abs(p.t - p.p) < 1 ? 'OK' : 'CHECK']), [7, 34, 7, 34, 14, 14, 14, 14, 16, 13, 16, 8]);
    sheet('COUNTERPARTY LOAD', ['Counterparty', 'Region', 'Role', 'Companies', 'Total 2027 (net)', 'Of which group pool', 'Largest month'], load(R).map((l) => [l.name, l.region, l.role, l.cos.size, l.tot, l.pool, Math.max(...l.mon)]), [44, 9, 10, 10, 18, 18, 16]);
    const sched = R.sales.filter((r) => r.v >= 1).sort((a, b) => a.m - b.m || a.co.localeCompare(b.co) || CH.indexOf(a.ch) - CH.indexOf(b.ch) || b.v - a.v)
      .map((r) => { const vat = r.ch === 'VAT' ? r.v * VR : 0; return [`${MN[r.m]} 2027`, r.co, nameOf(A, 'G:' + r.co), r.ch, nameOf(A, r.k), typ(r.k), r.v, vat, r.v + vat, tier(r.tier)]; });
    sheet('MONTHLY SCHEDULE', ['Month', 'Seller', 'Seller name', 'Channel', 'Buyer', 'Type', 'Net', 'VAT', 'Gross', 'Source'], sched, [10, 7, 34, 8, 44, 14, 15, 13, 15, 12]);
    const tr = []; cos.forEach((c) => CH.forEach((ch) => { const v = R.monthly[c.code][ch]; tr.push([c.code, c.name, ch, ...v, sum(v)]); }));
    sheet('PHASED TARGETS', ['Code', 'Company', 'Channel', ...MN.map((m) => m + ' 2027'), 'Year'], tr, [7, 38, 8, ...Array(13).fill(13)]);
    return wb;
  }
  function interco(R) {
    const pairs = new Map(), pur = {};
    R.sales.forEach((r) => { if (!isGroupKey(r.k)) return; const k = r.co + '>' + r.k.slice(2); if (!pairs.has(k)) pairs.set(k, { a: r.co, b: r.k.slice(2), q: [0, 0, 0, 0] }); pairs.get(k).q[Math.floor(r.m / 3)] += r.v; });
    R.purch.forEach((r) => { if (!isGroupKey(r.k)) return; const k = r.k.slice(2) + '>' + r.co; pur[k] = (pur[k] || 0) + r.v; });
    return [...pairs.entries()].map(([k, p]) => Object.assign(p, { t: sum(p.q), p: pur[k] || 0 })).sort((x, y) => y.t - x.t);
  }
  function load(R) {
    const A = R.A, L = new Map();
    [[R.sales, 'Buyer'], [R.purch, 'Supplier']].forEach(([rows, role]) => rows.forEach((r) => {
      if (isGroupKey(r.k)) return;
      const k = r.k + '|' + role;
      if (!L.has(k)) L.set(k, { key: r.k, name: nameOf(A, r.k), region: regionOf(A, r.k), role, cos: new Set(), tot: 0, pool: 0, mon: Array(12).fill(0) });
      const l = L.get(k); l.cos.add(r.co); l.tot += r.v; l.mon[r.m] += r.v; if (r.tier !== 'mapping') l.pool += r.v;
    }));
    return [...L.values()].sort((a, b) => b.tot - a.tot);
  }

  return { CH, MN, REGIONS, ALL, Q, defaultSettings, fromSeed, run, period, interco, load, workbook, nameOf, regionOf, isGroupKey, eligible, gpOf, hkOf, sum };
});
