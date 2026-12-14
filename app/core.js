/* E-Invoicing Tracker – calculation core. No DOM here, so it can be tested in Node. */
(function (root) {
  'use strict';
  const C = {};

  // ---------------------------------------------------------------- basics
  C.r2 = (n) => Math.round((+n || 0) * 100) / 100;
  C.sum = (arr, f) => arr.reduce((a, x) => a + (f ? (+f(x) || 0) : (+x || 0)), 0);
  C.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  C.hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

  // ---------------------------------------------------------------- dates (ISO strings YYYY-MM-DD)
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const pad = (n) => String(n).padStart(2, '0');
  C.iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  C.toDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  C.fromDate = (dt) => C.iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  C.addDays = (iso, n) => { const d = C.toDate(iso); d.setUTCDate(d.getUTCDate() + n); return C.fromDate(d); };
  C.daysBetween = (a, b) => Math.round((C.toDate(b) - C.toDate(a)) / 86400000);
  C.monthOf = (iso) => iso.slice(0, 7);
  C.daysInMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
  C.validYMD = (y, m, d) => y > 1990 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

  C.parseDate = function (v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) {
      // SheetJS cellDates gives local-time midnight; read local parts.
      return C.iso(v.getFullYear(), v.getMonth() + 1, v.getDate());
    }
    if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return C.fromDate(d);
    }
    let s = String(v).trim();
    if (!s) return null;
    s = s.replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[ap]m)?$/i, '').replace(/T.*$/, '');
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) { const r = [+m[1], +m[2], +m[3]]; return C.validYMD(...r) ? C.iso(...r) : null; }
    if ((m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})$/))) { // UAE: day first
      let y = +m[3]; if (y < 100) y += 2000; const r = [y, +m[2], +m[1]]; return C.validYMD(...r) ? C.iso(...r) : null;
    }
    if ((m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/., ]+(\d{2,4})$/))) {
      const mo = MON[m[2].toLowerCase().slice(0, 4)] || MON[m[2].toLowerCase().slice(0, 3)];
      let y = +m[3]; if (y < 100) y += 2000; return mo && C.validYMD(y, mo, +m[1]) ? C.iso(y, mo, +m[1]) : null;
    }
    if ((m = s.match(/^([A-Za-z]{3,9})[ -](\d{1,2}),?[ -](\d{4})$/))) {
      const mo = MON[m[1].toLowerCase().slice(0, 3)]; return mo ? C.iso(+m[3], mo, +m[2]) : null;
    }
    return null;
  };

  C.isBusinessDay = (iso, holidays) => { const wd = C.toDate(iso).getUTCDay(); return wd !== 0 && wd !== 6 && !(holidays && holidays.has(iso)); };
  // business days after `from` up to and including `to` (0 if to <= from)
  C.businessDaysBetween = function (from, to, holidays) {
    if (to <= from) return 0;
    let n = 0, d = from;
    while (d < to) { d = C.addDays(d, 1); if (C.isBusinessDay(d, holidays)) n++; }
    return n;
  };

  // ---------------------------------------------------------------- numbers
  C.parseNum = function (v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    let s = String(v).trim();
    if (!s) return null;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (/\bdr\b\.?$/i.test(s)) { s = s.replace(/\bdr\b\.?$/i, ''); }
    if (/\bcr\b\.?$/i.test(s)) { s = s.replace(/\bcr\b\.?$/i, ''); }
    s = s.replace(/aed|usd|,|\s/gi, '');
    if (/^-/.test(s)) { neg = !neg; s = s.slice(1); }
    if (/-$/.test(s)) { neg = !neg; s = s.slice(0, -1); }
    const n = parseFloat(s);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  };

  // ---------------------------------------------------------------- names → group companies
  C.norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/l\.\s*l\.\s*c\.?/g, 'llc')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\bl l c\b/g, 'llc').trim().replace(/\s+/g, ' ');
  const STOP = new Set(['llc', 'co', 'company', 'the', 'general', 'trading', 'goods', 'wholesalers', 'international', 'and', 'ltd', 'limited', 'l', 'c', 'so', 'sole', 'proprietorship', 'est', 'establishment', 'tradin']);
  C.coreKey = (s) => C.norm(s).split(' ').filter((w) => w && !STOP.has(w)).join('');

  C.buildResolver = function (companies, aliases) {
    const byTrn = new Map(), byNorm = new Map(), byCore = new Map(), alias = new Map();
    companies.forEach((c) => {
      if (c.trn) byTrn.set(String(c.trn).replace(/\D/g, ''), c.code);
      byNorm.set(C.norm(c.name), c.code);
      const k = C.coreKey(c.name);
      if (k) { if (!byCore.has(k)) byCore.set(k, []); byCore.get(k).push(c.code); }
    });
    Object.entries(aliases || {}).forEach(([a, code]) => alias.set(C.norm(a), code));
    const cores = [...byCore.entries()];
    const cache = new Map();
    return function resolve(name, trn) {
      const t = trn ? String(trn).replace(/\D/g, '') : '';
      if (t && byTrn.has(t)) return byTrn.get(t);
      const n = C.norm(name);
      if (!n) return null;
      if (cache.has(n)) return cache.get(n);
      let out = null;
      if (alias.has(n)) out = alias.get(n);
      else if (byNorm.has(n)) out = byNorm.get(n);
      else {
        const k = C.coreKey(name);
        if (k && byCore.has(k) && byCore.get(k).length === 1) out = byCore.get(k)[0];
        else if (k && k.length >= 4) {
          const hits = cores.filter(([ck]) => ck.startsWith(k) || k.startsWith(ck));
          const codes = [...new Set(hits.flatMap(([, v]) => v))];
          if (codes.length === 1) out = codes[0];
        }
      }
      cache.set(n, out);
      return out;
    };
  };

  // ---------------------------------------------------------------- header detection
  const syn = (list) => list.map(C.norm);
  function findCol(headers, synonyms, used) {
    const H = headers.map(C.norm);
    for (const s of synonyms) { const i = H.findIndex((h, j) => h === s && !used.has(j)); if (i >= 0) return i; }
    for (const s of synonyms) { if (s.length < 4) continue; const i = H.findIndex((h, j) => h && !used.has(j) && (h.startsWith(s + ' ') || h.endsWith(' ' + s))); if (i >= 0) return i; }
    return -1;
  }
  function mapColumns(headers, spec) {
    // exact header names first for every field, then partial matches for what is left
    const used = new Set(), out = {}, H = headers.map(C.norm);
    for (const [key, list] of Object.entries(spec)) {
      for (const s of list) { const i = H.findIndex((h, j) => h === s && !used.has(j)); if (i >= 0) { out[key] = i; used.add(i); break; } }
    }
    for (const [key, list] of Object.entries(spec)) { if (key in out) continue; const i = findCol(headers, list, used); if (i >= 0) { out[key] = i; used.add(i); } }
    return out;
  }
  function findHeader(rows, spec, mustHave) {
    let best = null;
    for (let r = 0; r < Math.min(rows.length, 40); r++) {
      const cols = mapColumns((rows[r] || []).map((x) => (x == null ? '' : String(x))), spec);
      if (!mustHave.every((g) => g.some((k) => k in cols))) continue;
      const score = Object.keys(cols).length;
      if (!best || score > best.score) best = { row: r, cols, score };
    }
    return best;
  }

  // ---------------------------------------------------------------- Tally parsing
  const TALLY = {
    date: syn(['voucher date', 'date', 'vch date', 'invoice date', 'inv date', 'bill date']),
    type: syn(['voucher type name', 'voucher type', 'vch type', 'type']),
    number: syn(['voucher number', 'voucher no', 'vch no', 'invoice no', 'invoice number', 'bill no', 'inv no']),
    party: syn(['party name', 'party ledger', 'party ledger name', 'party', 'particulars', 'customer', 'customer name', 'supplier', 'supplier name', 'buyer name', 'buyer']),
    ledger: syn(['ledger name', 'ledger']),
    ledgerAmt: syn(['ledger amount']),
    drcr: syn(['ledger amount dr cr', 'dr cr']),
    net: syn(['taxable value', 'assessable value', 'value', 'net amount', 'amount excl vat', 'amt excl vat', 'taxable amount', 'value before vat']),
    vat: syn(['vat amount', 'vat', 'vat amt', 'tax amount', 'output vat', 'input vat', 'total vat']),
    gross: syn(['gross total', 'invoice value', 'amount incl vat', 'amt incl vat', 'gross amount', 'total amount', 'total', 'amount']),
    trn: syn(['party trn', 'trn', 'buyer trn', 'supplier trn', 'tax registration number', 'vat number', 'trn no']),
    supplierInv: syn(['supplier invoice no', 'supplier invoice number', 'supplier inv no', 'reference no', 'ref no', 'reference', 'bill ref']),
    einv: syn(['e invoice no', 'einvoice no', 'e invoice number', 'einvoice number', 'irn', 'e invoice ref']),
    item: syn(['item name', 'stock item']),
    narration: syn(['voucher narration', 'narration']),
  };

  C.voucherKind = function (type, fallback) {
    const t = C.norm(type);
    if (!t) return fallback || null;
    if (/credit note|sales return/.test(t)) return 'CN';
    if (/debit note|purchase return/.test(t)) return 'DN';
    if (/purchase/.test(t)) return 'P';
    if (/sales|sale|tax invoice|invoice/.test(t)) return 'S';
    return null; // receipts, payments, journals, contra: not invoices
  };

  C.isVatLedger = (name) => /\bvat\b|output tax|input tax|\btax\b/i.test(name || '') && !/sales|purchase|income|revenue|expense|export|import/i.test(name || '');

  C.channelFrom = function (text, vat) {
    const t = ' ' + C.norm(text) + ' ';
    if (/ hk | hk hk |hong kong/.test(t)) return 'HK-HK';
    if (/ bl | export|outside uae| zero rated|re export/.test(t)) return 'BL';
    if (vat > 0.004 || / vat | 5 /.test(t)) return 'VAT';
    return '';
  };

  /** rows: array of arrays (first sheet, raw). Returns {vouchers, skipped, warnings, layout} */
  C.parseTally = function (rows, opts) {
    opts = opts || {};
    const h = findHeader(rows, TALLY, [['date'], ['number'], ['ledgerAmt', 'gross', 'net']]);
    if (!h) return { vouchers: [], skipped: {}, warnings: ['Could not find a header row with a date, a voucher number and an amount column.'], layout: null };
    const col = h.cols, get = (r, k) => (k in col ? r[col[k]] : undefined);
    const vouchers = [], skipped = {}, warnings = [];
    const lineLayout = 'ledger' in col && 'ledgerAmt' in col;
    let cur = null;
    const finish = () => {
      if (!cur) return;
      const kind = C.voucherKind(cur.type, opts.defaultKind);
      if (!kind) { const k = cur.type || '(no type)'; skipped[k] = (skipped[k] || 0) + 1; cur = null; return; }
      let gross, vat, net;
      if (lineLayout) {
        const lines = cur.lines;
        const partyLine = lines[0];
        vat = C.sum(lines.slice(1).filter((l) => C.isVatLedger(l.ledger)), (l) => Math.abs(l.amt));
        gross = Math.abs(partyLine.amt);
        net = gross - vat;
        if (!cur.party) cur.party = partyLine.ledger;
        cur.chText += ' ' + lines.slice(1).map((l) => l.ledger).join(' ');
      } else {
        net = cur.net; vat = cur.vat || 0; gross = cur.gross;
        if (net == null && gross != null) net = gross - vat;
        if (gross == null && net != null) gross = net + vat;
        if (vat === 0 && gross != null && net != null && Math.abs(gross - net) > 0.009) vat = gross - net;
      }
      if (gross == null || !isFinite(gross)) { warnings.push(`Voucher ${cur.number}: no amount, left out.`); cur = null; return; }
      const v = {
        kind, date: cur.date, number: String(cur.number).trim(), party: String(cur.party || '').trim(), trn: cur.trn || '',
        net: C.r2(Math.abs(net)), vat: C.r2(Math.abs(vat)), gross: C.r2(Math.abs(gross)),
        channel: C.channelFrom(cur.chText, Math.abs(vat)) || (vat > 0.004 ? 'VAT' : (opts.defaultChannel || '')),
        supplierInv: cur.supplierInv ? String(cur.supplierInv).trim() : '', einv: cur.einv ? String(cur.einv).trim() : '',
      };
      vouchers.push(v);
      cur = null;
    };
    for (let r = h.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (!row.some((x) => x != null && String(x).trim() !== '')) continue;
      const dRaw = get(row, 'date'), num = get(row, 'number');
      const d = C.parseDate(dRaw);
      const startsNew = lineLayout ? (d && (num != null && String(num).trim() !== '')) || (d && !cur) : true;
      if (startsNew) {
        finish();
        if (!d) { const label = String(dRaw || '').trim(); if (/total/i.test(label) || /total/i.test(String(get(row, 'party') || ''))) continue; warnings.push(`Row ${r + 1}: date "${dRaw}" not understood, left out.`); continue; }
        if (num == null || String(num).trim() === '') { warnings.push(`Row ${r + 1}: no voucher number, left out.`); continue; }
        cur = {
          date: d, type: get(row, 'type') || '', number: num, party: get(row, 'party'), trn: get(row, 'trn'),
          supplierInv: get(row, 'supplierInv'), einv: get(row, 'einv'),
          chText: [get(row, 'type'), get(row, 'ledger'), get(row, 'narration'), get(row, 'item')].filter(Boolean).join(' '),
          lines: [], net: C.parseNum(get(row, 'net')), vat: C.parseNum(get(row, 'vat')) || 0, gross: C.parseNum(get(row, 'gross')),
        };
      }
      if (lineLayout && cur) {
        const led = get(row, 'ledger'), amt = C.parseNum(get(row, 'ledgerAmt'));
        if (led && amt != null) cur.lines.push({ ledger: String(led), amt });
        else if (amt == null && !startsNew) {
          const it = get(row, 'item'); if (it) cur.chText += ' ' + it;
        }
        const nar = get(row, 'narration'); if (nar && !startsNew) cur.chText += ' ' + nar;
      }
      if (!lineLayout) finish();
    }
    finish();
    // ledger layout: a voucher with no ledger lines is useless
    const out = vouchers.filter((v) => isFinite(v.gross));
    return { vouchers: out, skipped, warnings, layout: lineLayout ? 'Tally voucher lines' : 'One row per invoice', headerRow: h.row + 1 };
  };

  // ---------------------------------------------------------------- bank statement parsing
  const BANK = {
    date: syn(['transaction date', 'txn date', 'tran date', 'trans date', 'posting date', 'date', 'booking date', 'value date']),
    desc: syn(['description', 'narration', 'particulars', 'transaction details', 'details', 'remarks', 'transaction description', 'narrative']),
    debit: syn(['debit', 'withdrawal', 'withdrawals', 'debit amount', 'withdrawal amt', 'money out', 'paid out', 'dr amount', 'dr']),
    credit: syn(['credit', 'deposit', 'deposits', 'credit amount', 'deposit amt', 'money in', 'paid in', 'cr amount', 'cr']),
    amount: syn(['amount', 'transaction amount', 'amount aed', 'amt']),
    drcr: syn(['dr cr', 'cr dr', 'debit credit', 'type']),
    ref: syn(['reference', 'reference no', 'ref no', 'ref', 'cheque no', 'chq no', 'transaction ref', 'transaction reference']),
    balance: syn(['balance', 'running balance', 'closing balance', 'available balance']),
  };

  C.parseBank = function (rows) {
    const h = findHeader(rows, BANK, [['date'], ['debit', 'credit', 'amount']]);
    if (!h) return { lines: [], warnings: ['Could not find a header row with a date and debit/credit (or amount) columns.'] };
    const col = h.cols, get = (r, k) => (k in col ? r[col[k]] : undefined);
    const lines = [], warnings = [];
    for (let r = h.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (!row.some((x) => x != null && String(x).trim() !== '')) continue;
      const d = C.parseDate(get(row, 'date'));
      const desc = String(get(row, 'desc') || '').trim();
      if (!d) { if (!/opening|closing|total|balance b/i.test(desc + String(get(row, 'date') || ''))) { if (String(get(row, 'date') || '').trim()) warnings.push(`Row ${r + 1}: date not understood, left out.`); } continue; }
      let dir = null, amount = null;
      const dr = C.parseNum(get(row, 'debit')), cr = C.parseNum(get(row, 'credit'));
      if ((dr && Math.abs(dr) > 0) || (cr && Math.abs(cr) > 0)) {
        if (cr && Math.abs(cr) > 0) { dir = 'C'; amount = Math.abs(cr); } else { dir = 'D'; amount = Math.abs(dr); }
      } else if ('amount' in col) {
        const raw = get(row, 'amount'); const a = C.parseNum(raw);
        if (a == null || a === 0) continue;
        const flag = C.norm(get(row, 'drcr') || '') || C.norm(String(raw)).replace(/[0-9 ]/g, '');
        if (/^(cr|credit|c)/.test(flag)) dir = 'C'; else if (/^(dr|debit|d)/.test(flag)) dir = 'D'; else dir = a < 0 ? 'D' : 'C';
        amount = Math.abs(a);
      } else continue;
      lines.push({ date: d, desc, ref: String(get(row, 'ref') || '').trim(), dir, amount: C.r2(amount) });
    }
    return { lines, warnings, headerRow: h.row + 1 };
  };

  // ---------------------------------------------------------------- plan workbook (Turnover Plan & E-Invoicing Tracker)
  C.readPlanWorkbook = function (sheets) { // sheets: {name: rows[][]}
    const find = (re) => Object.keys(sheets).find((n) => re.test(n));
    const out = { companies: [], targets: {}, months: [] };
    const cs = find(/^companies$/i);
    if (!cs) throw new Error('No "Companies" sheet found.');
    const crow = sheets[cs];
    const hi = crow.findIndex((r) => r && C.norm(r[0]) === 'code' && /legal name|company/i.test(String(r[1] || '')));
    if (hi < 0) throw new Error('Companies sheet: header row (Code, Legal name…) not found.');
    const H = crow[hi].map((x) => C.norm(x));
    const ci = (re) => H.findIndex((x) => re.test(x));
    const iTrn = ci(/^trn/), iVat = ci(/vat registered/), iRev = ci(/^revenue/), iPh = ci(/^phase$/), iLive = ci(/go live/), iAsp = ci(/asp status/), iFz = ci(/free zone/);
    for (let r = hi + 1; r < crow.length; r++) {
      const row = crow[r] || [];
      const code = String(row[0] || '').trim();
      if (!/^C\d+$/i.test(code) || !row[1]) continue;
      out.companies.push({
        code, name: String(row[1]).trim(), trn: iTrn >= 0 && row[iTrn] ? String(row[iTrn]).trim() : '',
        vatRegistered: iVat >= 0 ? String(row[iVat] || '') : '', revenue: iRev >= 0 ? C.parseNum(row[iRev]) : null,
        phase: iPh >= 0 ? String(row[iPh] || '') : '', goLive: iLive >= 0 ? C.parseDate(row[iLive]) : null,
        aspStatus: iAsp >= 0 ? String(row[iAsp] || '') : '', freeZone: iFz >= 0 ? String(row[iFz] || '') : '',
      });
    }
    const ts = find(/^targets$/i);
    if (!ts) throw new Error('No "Targets" sheet found.');
    const trow = sheets[ts];
    const th = trow.findIndex((r) => r && C.norm(r[0]) === 'code' && /channel/i.test(String(r[2] || '')));
    if (th < 0) throw new Error('Targets sheet: header row (Code, Company, Channel, months…) not found.');
    const monthCols = [];
    trow[th].forEach((v, j) => { if (j < 3) return; const d = C.parseDate(v); if (d) monthCols.push([j, C.monthOf(d)]); });
    out.months = monthCols.map((x) => x[1]);
    const known = new Set(out.companies.map((c) => c.code));
    for (let r = th + 1; r < trow.length; r++) {
      const row = trow[r] || [];
      const code = String(row[0] || '').trim(), ch = String(row[2] || '').trim();
      if (!known.has(code) || !ch) continue;
      const chan = /hk/i.test(ch) ? 'HK-HK' : /bl/i.test(ch) ? 'BL' : /vat/i.test(ch) ? 'VAT' : ch;
      out.targets[code] = out.targets[code] || {};
      out.targets[code][chan] = {};
      monthCols.forEach(([j, ym]) => { out.targets[code][chan][ym] = C.parseNum(row[j]) || 0; });
    }
    return out;
  };

  // ---------------------------------------------------------------- mapping workbook
  C.readMappingWorkbook = function (sheets, knownCodes) {
    const out = { gp: {}, mapping: [], warnings: [] };
    const known = new Set(knownCodes || []);
    const gpName = Object.keys(sheets).find((n) => /gp/i.test(n));
    if (gpName) {
      const rows = sheets[gpName];
      const hi = rows.findIndex((r) => r && C.norm(r[0]) === 'code');
      if (hi >= 0) {
        const H = rows[hi].map((x) => C.norm(x));
        const ig = H.findIndex((x) => /gp margin/.test(x));
        for (let r = hi + 1; r < rows.length; r++) {
          const code = String((rows[r] || [])[0] || '').trim();
          if (!/^C\d+$/i.test(code)) continue;
          let g = C.parseNum(String(rows[r][ig] == null ? '' : rows[r][ig]).replace('%', ''));
          if (g == null) continue;
          if (/%/.test(String(rows[r][ig])) || g > 1) g = g / 100;
          if (g < 0 || g >= 1) { out.warnings.push(`${code}: GP margin ${rows[r][ig]} ignored (must be 0–100%).`); continue; }
          out.gp[code] = g;
        }
      }
    } else out.warnings.push('No "GP margins" sheet found.');
    out.products = null; out.hasMap = false; out.hasGp = !!gpName;
    const prodName = Object.keys(sheets).find((n) => /product/i.test(n));
    if (prodName) {
      out.products = [];
      const rows = sheets[prodName];
      const hi = rows.findIndex((r) => r && r.some((x) => /seller code/i.test(String(x || ''))));
      if (hi < 0) out.warnings.push(`"${prodName}": header row with "Seller code" not found.`);
      else {
        const H = rows[hi].map((x) => C.norm(x));
        const ix = (re) => H.findIndex((x) => re.test(x));
        const iS = ix(/^seller code/), iB = ix(/^buyer code/), iC = ix(/^channel/), iP = ix(/^product/), iU = ix(/^unit$/), iPr = ix(/price/), iMin = ix(/^min/), iMax = ix(/^max/), iN = ix(/^notes?/);
        for (let r = hi + 1; r < rows.length; r++) {
          const row = rows[r] || [];
          const seller = String(row[iS] || '').trim(), product = String(row[iP] || '').trim();
          if (!seller || !product || /example/i.test(seller) || (iN >= 0 && /^example/i.test(String(row[iN] || '')))) continue;
          if (known.size && !known.has(seller)) { out.warnings.push(`Product map: seller ${seller} is not a known company, ignored.`); continue; }
          let buyer = String(row[iB] || '').trim().toUpperCase();
          if (!buyer || /^(any|all)$/i.test(buyer)) buyer = 'ANY';
          else if (/^ext/i.test(buyer)) buyer = 'EXTERNAL';
          const ch = String(row[iC] || 'All').trim();
          out.products.push({
            seller, buyer, product, unit: iU >= 0 ? String(row[iU] || '') : '',
            channels: /^all$/i.test(ch) || !ch ? ['VAT', 'BL', 'HK-HK'] : ch.split(/[,/;]+/).map((x) => (/hk/i.test(x) ? 'HK-HK' : /bl/i.test(x) ? 'BL' : 'VAT')),
            price: iPr >= 0 ? C.parseNum(row[iPr]) : null, min: iMin >= 0 ? C.parseNum(row[iMin]) : null, max: iMax >= 0 ? C.parseNum(row[iMax]) : null,
          });
        }
      }
    }
    for (const [name, rows] of Object.entries(sheets)) {
      let seller = null;
      for (let r = 0; r < Math.min(rows.length, 6); r++) {
        const row = rows[r] || [];
        if (/seller code/i.test(String(row[0] || ''))) seller = String(row[1] || '').trim();
      }
      if (!seller && /^C\d+$/i.test(name.trim())) seller = name.trim();
      if (!seller) continue;
      const hi = rows.findIndex((r) => r && /buyer code/i.test(String(r[0] || '')));
      if (hi < 0) continue;
      out.hasMap = true;
      for (let r = hi + 1; r < rows.length; r++) {
        const row = rows[r] || [];
        const buyer = String(row[0] || '').trim();
        if (!buyer) continue;
        if (!/^y/i.test(String(row[2] || '').trim())) continue;
        if (known.size && !known.has(buyer)) { out.warnings.push(`${seller}: buyer ${buyer} is not a known company, ignored.`); continue; }
        let share = C.parseNum(String(row[4] == null ? '' : row[4]).replace('%', ''));
        if (share != null && (/%/.test(String(row[4])) || share > 1)) share = share / 100;
        const ch = String(row[5] || 'All').trim() || 'All';
        out.hasMap = true;
        out.mapping.push({
          seller, buyer, priority: C.parseNum(row[3]) || 99, maxShare: share == null ? null : share,
          channels: /^all$/i.test(ch) ? ['VAT', 'BL', 'HK-HK'] : ch.split(/[,/;]+/).map((x) => (/hk/i.test(x) ? 'HK-HK' : /bl/i.test(x) ? 'BL' : 'VAT')),
          goods: String(row[6] || ''), contract: String(row[7] || ''), notes: String(row[8] || ''),
        });
      }
    }
    return out;
  };

  // ---------------------------------------------------------------- periods
  C.quarterOf = (ym) => Math.floor((+ym.slice(5, 7) - 1) / 3) + 1;
  C.periodMonths = function (period, planMonths) {
    // period: {type:'month', ym} | {type:'quarter', year, q} | {type:'year', year}
    if (period.type === 'month') return [period.ym];
    const all = [];
    for (let m = 1; m <= 12; m++) all.push(`${period.year}-${pad(m)}`);
    if (period.type === 'quarter') return all.slice((period.q - 1) * 3, period.q * 3);
    return all;
  };
  C.periodLabel = function (period) {
    const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (period.type === 'month') return MN[+period.ym.slice(5) - 1] + ' ' + period.ym.slice(0, 4);
    if (period.type === 'quarter') return `Q${period.q} ${period.year}`;
    return `Year ${period.year}`;
  };
  C.periodBounds = (months) => [months[0] + '-01', months[months.length - 1] + '-' + pad(C.daysInMonth(months[months.length - 1]))];
  C.elapsedShare = function (months, asAt) {
    const [from, to] = C.periodBounds(months);
    if (asAt < from) return 0;
    if (asAt >= to) return 1;
    return (C.daysBetween(from, asAt) + 1) / (C.daysBetween(from, to) + 1);
  };

  // ---------------------------------------------------------------- index invoices
  C.indexInvoices = function (state) {
    const resolve = C.buildResolver(state.companies, state.aliases);
    const all = Object.values(state.invoices || {});
    // deals posted to Tally from the tracker count straight away; the next Tally export replaces them
    const have = new Set(all.map((v) => v.key));
    const supRefs = new Set(all.filter((v) => v.kind === 'P' && v.supplierInv).map((v) => v.code + '|' + v.supplierInv.toUpperCase()));
    (state.deals || []).forEach((d) => C.dealInvoices(d).forEach((v) => {
      if (have.has(v.key)) return;
      if (v.kind === 'P' && supRefs.has(v.code + '|' + v.supplierInv.toUpperCase())) return;
      all.push({ ...v });
    }));
    all.forEach((v) => { v.partyCode = resolve(v.party, v.trn); if (v.partyCode === v.code) v.partyCode = null; });
    return { all, resolve };
  };
  const inMonths = (v, set) => set.has(v.date.slice(0, 7));

  // ---------------------------------------------------------------- targets & progress
  C.targetFor = function (state, code, months, channel) {
    const t = state.targets[code] || {};
    const chans = channel && channel !== 'All' ? [channel] : Object.keys(t);
    return C.sum(chans, (ch) => C.sum(months, (m) => (t[ch] || {})[m] || 0));
  };

  C.progress = function (state, idx, months, opts) {
    opts = opts || {};
    const set = new Set(months), asAt = opts.asAt;
    const channel = opts.channel || 'All';
    const elapsed = C.elapsedShare(months, asAt);
    const rows = state.companies.map((co) => {
      const mine = idx.all.filter((v) => v.code === co.code && inMonths(v, set) && (channel === 'All' || v.channel === channel));
      const sales = mine.filter((v) => v.kind === 'S'), cns = mine.filter((v) => v.kind === 'CN');
      const target = C.targetFor(state, co.code, months, channel);
      const invoiced = C.sum(sales, (v) => v.net) - C.sum(cns, (v) => v.net);
      const count = sales.length;
      const avg = count ? C.sum(sales, (v) => v.net) / count : null;
      const gap = Math.max(0, target - invoiced);
      const pct = target > 0 ? invoiced / target : null;
      let pace;
      if (!target) pace = 'No target';
      else if (elapsed === 0) pace = 'Not started';
      else if (pct >= 1) pace = 'Target met';
      else if (pct >= elapsed) pace = 'On track';
      else if (pct >= elapsed * 0.85) pace = 'Slightly behind';
      else pace = 'Behind';
      const expectedByNow = target * elapsed;
      return {
        code: co.code, name: co.name, phase: co.phase, target, invoiced, gap, pct, count, avg,
        estRemaining: gap > 0 && avg ? Math.ceil(gap / avg) : (gap > 0 ? null : 0),
        expectedByNow, behindBy: Math.max(0, expectedByNow - invoiced), pace,
        groupSales: C.sum(sales.filter((v) => v.partyCode), (v) => v.net),
        purchases: C.sum(mine.filter((v) => v.kind === 'P'), (v) => v.net) - C.sum(mine.filter((v) => v.kind === 'DN'), (v) => v.net),
      };
    });
    const groupAvg = (() => { const s = idx.all.filter((v) => v.kind === 'S' && inMonths(v, set)); return s.length ? C.sum(s, (v) => v.net) / s.length : null; })();
    rows.forEach((r) => { if (r.estRemaining == null && r.gap > 0 && groupAvg) { r.estRemaining = Math.ceil(r.gap / groupAvg); r.estFromGroupAvg = true; } });
    return { rows, elapsed };
  };

  // ---------------------------------------------------------------- purchase capacity & routing
  C.capacity = function (state, idx, months, opts) {
    opts = opts || {};
    const set = new Set(months);
    const planned = (state.plannedDeals || []).filter((d) => set.has(d.month));
    return state.companies.map((co) => {
      const gp = state.gp[co.code];
      const target = C.targetFor(state, co.code, months);
      const projected = gp == null ? null : target * (1 - gp);
      const mine = idx.all.filter((v) => v.code === co.code && inMonths(v, set));
      const actual = C.sum(mine.filter((v) => v.kind === 'P'), (v) => v.net) - C.sum(mine.filter((v) => v.kind === 'DN'), (v) => v.net);
      const fromGroup = C.sum(mine.filter((v) => v.kind === 'P' && v.partyCode), (v) => v.net);
      // group sales to this company that this company has not booked yet still use its capacity
      const expectedFromGroup = C.sum(idx.all.filter((v) => v.kind === 'S' && v.partyCode === co.code && inMonths(v, set)), (v) => v.net);
      const unbooked = Math.max(0, expectedFromGroup - fromGroup);
      const plannedIn = C.sum(planned.filter((d) => d.buyer === co.code), (d) => d.amount);
      const used = actual + unbooked + plannedIn;
      return { code: co.code, name: co.name, gp, target, projected, actual, fromGroup, unbooked, plannedIn, used, remaining: projected == null ? null : projected - used };
    });
  };

  C.routeDeal = function (state, idx, deal, months) {
    // deal: {seller, amount, channel}
    const cap = new Map(C.capacity(state, idx, months).map((c) => [c.code, c]));
    const set = new Set(months);
    const maps = (state.mapping || []).filter((m) => m.seller === deal.seller).sort((a, b) => a.priority - b.priority);
    const sellerGroupSales = C.sum(idx.all.filter((v) => v.code === deal.seller && v.kind === 'S' && v.partyCode && inMonths(v, set)), (v) => v.net)
      + C.sum((state.plannedDeals || []).filter((d) => d.seller === deal.seller && set.has(d.month)), (d) => d.amount);
    let chosen = null;
    const options = maps.map((m) => {
      const c = cap.get(m.buyer) || {};
      const toBuyer = C.sum(idx.all.filter((v) => v.code === deal.seller && v.kind === 'S' && v.partyCode === m.buyer && inMonths(v, set)), (v) => v.net)
        + C.sum((state.plannedDeals || []).filter((d) => d.seller === deal.seller && d.buyer === m.buyer && set.has(d.month)), (d) => d.amount);
      const reasons = [];
      if (deal.channel && !m.channels.includes(deal.channel)) reasons.push(`not mapped for ${deal.channel}`);
      if (c.remaining == null) reasons.push('no GP margin, so no purchase plan');
      else if (c.remaining < deal.amount) reasons.push(c.remaining <= 0 ? 'purchase plan used up' : `only ${Math.round(c.remaining).toLocaleString('en-US')} purchase room left`);
      if (m.maxShare != null) {
        const capAmt = m.maxShare * (sellerGroupSales + deal.amount);
        if (toBuyer + deal.amount > capAmt + 0.5) reasons.push(`over its ${Math.round(m.maxShare * 100)}% share cap`);
      }
      const ok = reasons.length === 0;
      const o = { buyer: m.buyer, name: c.name, priority: m.priority, remaining: c.remaining, projected: c.projected, toBuyer, maxShare: m.maxShare, ok, reasons };
      if (ok && !chosen) chosen = o;
      return o;
    });
    let sellerBl = null;
    if (deal.channel === 'BL' && deal.month) {
      const cap = C.blCapAed(state.settings), already = C.blMonth(idx, deal.seller, deal.month)
        + C.sum((state.plannedDeals || []).filter((d) => d.seller === deal.seller && d.month === deal.month && d.channel === 'BL'), (d) => d.amount);
      sellerBl = { cap, already, after: already + deal.amount, over: cap > 0 && already + deal.amount > cap };
      if (sellerBl.over) chosen = null;
    }
    return { options, chosen, sellerBl };
  };

  // ---------------------------------------------------------------- BL monthly cap (USD 20m per company per month)
  C.blCapAed = (S) => (S.blCapUsd || 0) * (S.usdRate || 3.6725);
  C.blMonth = (idx, code, ym) => C.sum(idx.all.filter((v) => v.code === code && v.channel === 'BL' && v.date.slice(0, 7) === ym && v.kind === 'S'), (v) => v.net)
    - C.sum(idx.all.filter((v) => v.code === code && v.channel === 'BL' && v.date.slice(0, 7) === ym && v.kind === 'CN'), (v) => v.net);
  C.blOverCap = function (state, idx, months) {
    const cap = C.blCapAed(state.settings), out = [];
    if (!cap) return out;
    state.companies.forEach((c) => months.forEach((ym) => { const bl = C.blMonth(idx, c.code, ym); if (bl > cap) out.push({ code: c.code, name: c.name, month: ym, bl, over: bl - cap }); }));
    return out;
  };
  C.blTargetsOverCap = function (state) {
    const cap = C.blCapAed(state.settings), out = [];
    if (!cap) return out;
    Object.entries(state.targets).forEach(([code, t]) => Object.entries(t.BL || {}).forEach(([ym, v]) => { if (v > cap + 1) out.push({ code, month: ym, target: v }); }));
    return out;
  };

  // buyers whose group purchases already exceed their plan → where their sellers should send the next deals
  C.overflowAlerts = function (state, idx, months) {
    const cap = C.capacity(state, idx, months);
    const byCode = new Map(cap.map((c) => [c.code, c]));
    const alerts = [];
    cap.filter((c) => c.remaining != null && c.remaining < 0).forEach((b) => {
      const sellers = [...new Set((state.mapping || []).filter((m) => m.buyer === b.code).map((m) => m.seller))];
      sellers.forEach((s) => {
        const next = (state.mapping || []).filter((m) => m.seller === s && m.buyer !== b.code)
          .sort((x, y) => x.priority - y.priority)
          .map((m) => byCode.get(m.buyer)).filter((c) => c && c.remaining != null && c.remaining > 0);
        alerts.push({ buyer: b.code, buyerName: b.name, over: -b.remaining, seller: s, next: next.slice(0, 3).map((c) => ({ code: c.code, name: c.name, remaining: c.remaining })) });
      });
    });
    return alerts;
  };

  // ---------------------------------------------------------------- 15-day deal plan
  C.quarterMonthsOf = (iso) => C.periodMonths({ type: 'quarter', year: +iso.slice(0, 4), q: C.quarterOf(iso.slice(0, 7)) });
  C.planNextDays = function (state, idx, opts) {
    const S = state.settings, asAt = opts.asAt, days = opts.days || S.planDays || 15;
    const from = C.addDays(asAt, 1), to = C.addDays(asAt, days);
    const hol = new Set(S.holidays || []);
    const bizDays = []; for (let d = from; d <= to; d = C.addDays(d, 1)) if (C.isBusinessDay(d, hol)) bizDays.push(d);
    const capAed = C.blCapAed(S);
    const CH = ['VAT', 'BL', 'HK-HK'];
    const planned = state.plannedDeals || [];
    const inv = (code, ch, f, t) => { const xs = idx.all.filter((v) => v.code === code && v.channel === ch && v.date >= f && v.date <= t); return C.sum(xs.filter((v) => v.kind === 'S'), (v) => v.net) - C.sum(xs.filter((v) => v.kind === 'CN'), (v) => v.net); };
    const plannedIn = (code, ch, months) => C.sum(planned.filter((d) => d.seller === code && d.channel === ch && months.includes(d.month)), (d) => d.amount);
    // quarters touched by the window
    const quarters = []; for (let d = from; d <= to; d = C.addDays(d, 1)) { const k = C.quarterMonthsOf(d).join(); if (!quarters.find((q) => q.key === k)) quarters.push({ key: k, months: C.quarterMonthsOf(d) }); }
    // capacity per buyer per quarter (room left before this plan)
    const capQ = {}; quarters.forEach((q) => { capQ[q.key] = {}; C.capacity(state, idx, q.months).forEach((c) => { capQ[q.key][c.code] = c.remaining; }); });
    const blUsed = {}; // code|ym -> BL already this month (invoiced + planned)
    const blRoom = (code, ym) => { const k = code + '|' + ym; if (!(k in blUsed)) blUsed[k] = C.blMonth(idx, code, ym) + C.sum(planned.filter((d) => d.seller === code && d.month === ym && d.channel === 'BL'), (d) => d.amount); return capAed ? capAed - blUsed[k] : Infinity; };
    const sellerGroupSalesQ = {}; const toBuyerQ = {};
    const needs = [], deals = [], unplaced = [];
    const prodsFor = (seller, buyer, ch) => (state.products || []).filter((p) => p.seller === seller && p.channels.includes(ch) && (p.buyer === buyer || p.buyer === 'ANY' || (buyer === 'EXTERNAL' && p.buyer === 'EXTERNAL')));
    const rr = {}; const pickProduct = (seller, buyer, ch) => { const ps = prodsFor(seller, buyer, ch); if (!ps.length) return null; const k = seller + buyer + ch; rr[k] = (rr[k] || 0) + 1; return ps[(rr[k] - 1) % ps.length]; };
    const dealSize = (seller, ch) => {
      const ps = (state.products || []).filter((p) => p.seller === seller && p.channels.includes(ch) && (p.min || p.max));
      if (ps.length) { const v = ps.map((p) => (p.min && p.max ? (p.min + p.max) / 2 : p.max || p.min)); return C.sum(v) / v.length; }
      const hist = idx.all.filter((v) => v.code === seller && v.kind === 'S' && v.channel === ch);
      if (hist.length >= 3) return C.sum(hist, (v) => v.net) / hist.length;
      return (S.planDealSize || {})[ch] || 1000000;
    };
    const roundAmt = (x) => (x >= 100000 ? Math.round(x / 1000) * 1000 : Math.round(x / 10) * 10);
    if (!bizDays.length) return { from, to, bizDays, needs, deals, unplaced };
    state.companies.forEach((co) => {
      const gp = state.gp[co.code];
      CH.forEach((ch) => {
        let need = 0; const parts = [];
        quarters.forEach((q) => {
          const [qf, qt] = C.periodBounds(q.months);
          const target = C.targetFor(state, co.code, q.months, ch);
          if (!target) return;
          const done = inv(co.code, ch, qf, asAt < qt ? asAt : qt) + plannedIn(co.code, ch, q.months);
          const gap = Math.max(0, target - done);
          const start = from > qf ? from : qf;
          const daysLeft = C.daysBetween(start, qt) + 1;
          const inWin = C.daysBetween(start, to < qt ? to : qt) + 1;
          if (daysLeft <= 0 || inWin <= 0) return;
          const n = gap * Math.min(1, inWin / daysLeft);
          need += n; parts.push({ q: q.key, target, done, gap, daysLeft, inWin, need: n });
        });
        if (need < 1) return;
        const row = { code: co.code, name: co.name, channel: ch, need, parts, planned: 0, unplaced: 0, notes: [] };
        needs.push(row);
        const size = dealSize(co.code, ch);
        let n = Math.max(1, Math.round(need / size));
        const amounts = []; let left = need;
        for (let i = 0; i < n; i++) { const a = i === n - 1 ? left : roundAmt(need / n); amounts.push(a); left -= a; }
        amounts.forEach((amt0, i) => {
          const date = bizDays[Math.min(bizDays.length - 1, Math.floor(((i + 0.5) * bizDays.length) / n))];
          const ym = date.slice(0, 7), qk = C.quarterMonthsOf(date).join();
          let amt = amt0;
          if (ch === 'BL') {
            const room = blRoom(co.code, ym);
            if (room <= 0) { row.unplaced += amt; row.notes.push(`BL cap reached for ${ym}`); return; }
            if (amt > room) { row.unplaced += amt - room; row.notes.push(`BL limited by the USD cap in ${ym}`); amt = room; }
            blUsed[co.code + '|' + ym] += amt;
          }
          const mk = (buyer, buyerName, a, isGroup) => {
            const pr = pickProduct(co.code, isGroup ? buyer : 'EXTERNAL', ch);
            const vat = ch === 'VAT' ? C.r2(a * 0.05) : 0;
            const d = { date, seller: co.code, sellerName: co.name, channel: ch, buyer, buyerName, isGroup, product: pr ? pr.product : '', unit: pr ? pr.unit : '',
              qty: pr && pr.price ? Math.round((a / pr.price) * 1000) / 1000 : null, net: C.r2(a), vat, gross: C.r2(a + vat),
              supplierCost: gp == null ? null : C.r2(a * (1 - gp)), month: ym };
            deals.push(d); row.planned += a; return d;
          };
          if (ch !== 'VAT') { mk('EXTERNAL', 'External buyer (to source)', amt, false); return; }
          // VAT: mapped group buyers in priority order
          const maps = (state.mapping || []).filter((m) => m.seller === co.code && m.channels.includes('VAT')).sort((a, b) => a.priority - b.priority);
          let rest = amt;
          for (const m of maps) {
            if (rest < 1) break;
            if ((state.products || []).some((p) => p.seller === co.code) && !prodsFor(co.code, m.buyer, 'VAT').length) continue;
            const room = capQ[qk] ? capQ[qk][m.buyer] : null;
            if (room == null || room <= 0) continue;
            let take = Math.min(rest, room);
            if (m.maxShare != null) {
              const sg = (sellerGroupSalesQ[co.code + qk] || 0), tb = (toBuyerQ[co.code + m.buyer + qk] || 0);
              const capShare = m.maxShare * (sg + rest) - tb; take = Math.min(take, Math.max(0, capShare));
            }
            take = take >= rest - 1 ? rest : roundAmt(take);
            if (take < 1000) continue;
            mk(m.buyer, (state.companies.find((c) => c.code === m.buyer) || {}).name || m.buyer, take, true);
            capQ[qk][m.buyer] -= take; rest -= take;
            sellerGroupSalesQ[co.code + qk] = (sellerGroupSalesQ[co.code + qk] || 0) + take;
            toBuyerQ[co.code + m.buyer + qk] = (toBuyerQ[co.code + m.buyer + qk] || 0) + take;
          }
          if (rest >= 1) { row.unplaced += rest; row.notes.push(maps.length ? 'no mapped buyer with purchase room left (check their GP margins and the product map)' : 'no buyers mapped for VAT sales'); }
        });
        row.notes = [...new Set(row.notes)];
        if (row.unplaced >= 1) unplaced.push(row);
      });
    });
    deals.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seller.localeCompare(b.seller)));
    return { from, to, bizDays, needs, deals, unplaced };
  };

  // ---------------------------------------------------------------- confirmed deals → Tally
  C.dealCompute = function (d) {
    const fx = d.currency && d.currency !== 'AED' ? (+d.fx || 0) : 1;
    const netCcy = d.qty && d.rate ? +d.qty * +d.rate : +d.netCcy || 0;
    const net = C.r2(netCcy * fx);
    const vatRate = d.channel === 'VAT' ? (d.vatRate == null ? 0.05 : +d.vatRate) : 0;
    const vat = C.r2(net * vatRate);
    return Object.assign(d, { fx, netCcy: C.r2(netCcy), net, vatRate, vat, gross: C.r2(net + vat) });
  };
  C.dealMissing = function (d) {
    const m = [];
    if (!d.seller) m.push('seller');
    if (!d.buyer && !d.buyerName) m.push('buyer');
    if (!d.invoiceNo) m.push('invoice number');
    if (!d.invoiceDate) m.push('invoice date');
    if (!d.contractRef) m.push('contract / PO reference');
    if (!d.tradeDate) m.push('delivery / BL date');
    if (!d.deliveryRef) m.push(d.channel === 'BL' ? 'BL number' : 'delivery note / title transfer reference');
    if (!(d.net > 0)) m.push('amount (quantity × rate, or net)');
    if (d.currency && d.currency !== 'AED' && !(d.fx > 0)) m.push('FX rate');
    return m;
  };
  C.dealWarnings = function (d, holidays) {
    const w = [];
    if (d.tradeDate && d.invoiceDate) {
      const bd = C.businessDaysBetween(d.tradeDate, d.invoiceDate, holidays);
      if (bd > 14) w.push(`Invoice date is ${bd} business days after the delivery / BL date. The e-invoice limit is 14.`);
      if (d.invoiceDate < d.tradeDate && C.daysBetween(d.invoiceDate, d.tradeDate) > 30) w.push('Invoice is dated more than 30 days before the delivery. Check that an advance was really received.');
    }
    return w;
  };
  const xe = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const amt = (n) => (Math.round(n * 100) / 100).toFixed(2);
  C.tallyName = (state, code) => (state.settings.tally.companyNames || {})[code] || (state.companies.find((c) => c.code === code) || {}).name || code;
  C.tallyParty = (state, inCode, partyCode, fallback) => { const pn = state.settings.tally.partyNames || {}; return (pn[inCode] && pn[inCode][partyCode]) || (partyCode ? (state.companies.find((c) => c.code === partyCode) || {}).name : fallback) || fallback; };
  C.tallyXml = function (state, d, side) {
    const T = state.settings.tally, L = T.ledgers;
    const chKey = d.channel === 'VAT' ? 'VAT' : d.channel === 'BL' ? 'BL' : 'HK';
    const sale = side === 'sale';
    const company = C.tallyName(state, sale ? d.seller : d.buyer);
    const party = sale ? C.tallyParty(state, d.seller, d.isGroup ? d.buyer : null, d.buyerName) : C.tallyParty(state, d.buyer, d.seller, d.sellerName);
    const vtype = sale ? T.vchSales : T.vchPurchase;
    const mainLedger = sale ? L['sales' + chKey] : L['purch' + chKey];
    const vatLedger = sale ? L.outVAT : L.inVAT;
    const narration = [d.product && `${d.product}${d.qty ? ` ${d.qty} ${d.unit || ''}` : ''}${d.rate ? ` @ ${d.rate} ${d.currency || 'AED'}` : ''}`, `Contract/PO ${d.contractRef}`, `${d.channel === 'BL' ? 'BL' : 'Delivery'} ${d.deliveryRef} dated ${d.tradeDate}`, sale ? '' : `Supplier invoice ${d.invoiceNo}`, `Tracker deal ${d.id}`].filter(Boolean).join(' · ');
    const line = (ledger, debit, value) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xe(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${debit ? '-' : ''}${amt(value)}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
    const lines = sale
      ? [line(party, true, d.gross), line(mainLedger, false, d.net)].concat(d.vat > 0 ? [line(vatLedger, false, d.vat)] : [])
      : [line(party, false, d.gross), line(mainLedger, true, d.net)].concat(d.vat > 0 ? [line(vatLedger, true, d.vat)] : []);
    const date = d.invoiceDate.replace(/-/g, '');
    return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>Vouchers</ID></HEADER><BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>${xe(company)}</SVCURRENTCOMPANY></STATICVARIABLES></DESC><DATA><TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${xe(vtype)}" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${date}</DATE><VOUCHERTYPENAME>${xe(vtype)}</VOUCHERTYPENAME>${sale ? `<VOUCHERNUMBER>${xe(d.invoiceNo)}</VOUCHERNUMBER>` : ''}<REFERENCE>${xe(d.invoiceNo)}</REFERENCE><REFERENCEDATE>${date}</REFERENCEDATE><PARTYLEDGERNAME>${xe(party)}</PARTYLEDGERNAME><NARRATION>${xe(narration)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>${lines.join('')}</VOUCHER></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
  };
  // party ledger master (only ever a customer or supplier ledger)
  C.tallyPartyLedgerXml = function (state, d, side) {
    const sale = side === 'sale';
    const company = C.tallyName(state, sale ? d.seller : d.buyer);
    const party = sale ? C.tallyParty(state, d.seller, d.isGroup ? d.buyer : null, d.buyerName) : C.tallyParty(state, d.buyer, d.seller, d.sellerName);
    const parent = sale ? 'Sundry Debtors' : 'Sundry Creditors';
    return { company, party, parent, xml: `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>All Masters</ID></HEADER><BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>${xe(company)}</SVCURRENTCOMPANY></STATICVARIABLES></DESC><DATA><TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xe(party)}" ACTION="Create"><NAME.LIST><NAME>${xe(party)}</NAME></NAME.LIST><PARENT>${parent}</PARENT><ISBILLWISEON>Yes</ISBILLWISEON></LEDGER></TALLYMESSAGE></DATA></BODY></ENVELOPE>` };
  };
  C.tallyPartyOf = (state, d, side) => (side === 'sale' ? C.tallyParty(state, d.seller, d.isGroup ? d.buyer : null, d.buyerName) : C.tallyParty(state, d.buyer, d.seller, d.sellerName));
  C.parseTallyResponse = function (text) {
    const g = (tag) => { const m = String(text).match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i')); return m ? m[1].trim() : null; };
    const created = +(g('CREATED') || 0), altered = +(g('ALTERED') || 0), errors = +(g('ERRORS') || 0), exceptions = +(g('EXCEPTIONS') || 0);
    const un = (x) => x.replace(/&#x27;|&#39;/gi, "'").replace(/&#x22;|&#34;/gi, '"').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const lineErrors = [...String(text).matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi)].map((m) => un(m[1].trim()));
    const ok = created + altered > 0 && errors === 0 && exceptions === 0;
    const miss = lineErrors.map((e) => (e.match(/Ledger '(.+?)' does not exist/i) || [])[1]).find(Boolean) || null;
    return { ok, created, altered, errors, exceptions, vchId: g('LASTVCHID'), lineErrors, missingLedger: miss, recognised: g('CREATED') != null || lineErrors.length > 0 };
  };
  // invoices a posted deal adds to the tracker (Tally exports later replace them by voucher number)
  C.dealInvoices = function (d) {
    const out = [];
    const base = { date: d.invoiceDate, net: d.net, vat: d.vat, gross: d.gross, channel: d.channel, einv: '' };
    if (d.post && d.post.sale && d.post.sale.ok) out.push({ ...base, key: `${d.seller}|S|${d.invoiceNo.toUpperCase()}`, code: d.seller, kind: 'S', number: d.invoiceNo, party: d.isGroup ? d.buyerName : d.buyerName, trn: '', supplierInv: '', uploadId: 'deal:' + d.id });
    if (d.isGroup && d.post && d.post.purchase && d.post.purchase.ok) out.push({ ...base, key: `${d.buyer}|P|DEAL-${d.id}`, code: d.buyer, kind: 'P', number: 'DEAL-' + d.id, party: d.sellerName, trn: '', supplierInv: d.invoiceNo, uploadId: 'deal:' + d.id });
    return out;
  };

  // ---------------------------------------------------------------- inter-company reconciliation
  const refKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  C.interco = function (state, idx, months) {
    const set = new Set(months);
    const tol = state.settings.icTolerance, win = state.settings.icWindowDays;
    const sales = idx.all.filter((v) => (v.kind === 'S' || v.kind === 'CN') && v.partyCode && inMonths(v, set));
    // purchases a few days either side of the period can pair with sales inside it
    const purch = idx.all.filter((v) => (v.kind === 'P' || v.kind === 'DN') && v.partyCode);
    const used = new Set();
    const uploadedMonths = new Set(idx.all.map((v) => v.code + '|' + v.date.slice(0, 7)));
    const pairs = [];
    sales.forEach((s) => {
      const want = s.kind === 'S' ? 'P' : 'DN';
      const pool = purch.filter((p) => p.code === s.partyCode && p.partyCode === s.code && p.kind === want && !used.has(p.key));
      let m = pool.find((p) => p.supplierInv && refKey(p.supplierInv) === refKey(s.number));
      let how = 'invoice ref';
      if (!m) {
        how = 'amount and date';
        m = pool.filter((p) => Math.abs(p.gross - s.gross) <= tol && Math.abs(C.daysBetween(s.date, p.date)) <= win)
          .sort((a, b) => Math.abs(C.daysBetween(s.date, a.date)) - Math.abs(C.daysBetween(s.date, b.date)))[0];
      }
      let status;
      if (m) {
        used.add(m.key);
        const dn = Math.abs(m.net - s.net), dv = Math.abs(m.vat - s.vat);
        status = dv > tol ? 'VAT differs' : dn > tol ? 'Amount differs' : 'Matched';
      } else status = uploadedMonths.has(s.partyCode + '|' + s.date.slice(0, 7)) ? 'Missing in buyer\'s books' : 'Buyer has not uploaded this month';
      pairs.push({ seller: s.code, buyer: s.partyCode, sale: s, purchase: m || null, status, how: m ? how : '' });
    });
    purch.filter((p) => inMonths(p, set) && !used.has(p.key)).forEach((p) => {
      pairs.push({ seller: p.partyCode, buyer: p.code, sale: null, purchase: p, status: uploadedMonths.has(p.partyCode + '|' + p.date.slice(0, 7)) ? 'Missing in seller\'s books' : 'Seller has not uploaded this month', how: '' });
    });
    // summary by seller → buyer
    const sum = new Map();
    pairs.forEach((x) => {
      const k = x.seller + '>' + x.buyer;
      if (!sum.has(k)) sum.set(k, { seller: x.seller, buyer: x.buyer, salesNet: 0, salesVat: 0, purchNet: 0, purchVat: 0, issues: 0, n: 0 });
      const o = sum.get(k); o.n++;
      const sg = x.sale && x.sale.kind === 'CN' ? -1 : 1, pg = x.purchase && x.purchase.kind === 'DN' ? -1 : 1;
      if (x.sale) { o.salesNet += sg * x.sale.net; o.salesVat += sg * x.sale.vat; }
      if (x.purchase) { o.purchNet += pg * x.purchase.net; o.purchVat += pg * x.purchase.vat; }
      if (x.status !== 'Matched') o.issues++;
    });
    return { pairs, summary: [...sum.values()].map((o) => ({ ...o, diffNet: C.r2(o.salesNet - o.purchNet), diffVat: C.r2(o.salesVat - o.purchVat) })) };
  };

  // ---------------------------------------------------------------- bank reconciliation
  C.suggestReason = function (desc, rules) {
    const d = String(desc || '').toLowerCase();
    for (const [reason, words] of Object.entries(rules || {})) if (words.some((w) => w && d.includes(w.toLowerCase()))) return reason;
    return null;
  };

  C.reconcileBank = function (state, idx, opts) {
    opts = opts || {};
    const S = state.settings;
    const holidays = new Set(S.holidays || []);
    const decisions = state.bankDecisions || {};
    const invByKey = new Map(idx.all.map((v) => [v.key, v]));
    const used = new Set(), forcedOpen = new Set();
    const res = new Map();
    const lines = Object.values(state.bank || {}).filter((l) => !opts.code || l.code === opts.code).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    // 1) manual decisions first
    lines.forEach((l) => {
      const d = decisions[l.id];
      if (!d) return;
      if (d.type === 'match') {
        const invs = d.invoiceKeys.map((k) => invByKey.get(k)).filter(Boolean);
        invs.forEach((v) => used.add(v.key));
        res.set(l.id, { status: 'Matched (manual)', invoices: invs });
      } else if (d.type === 'explain') res.set(l.id, { status: 'Explained', reason: d.reason, note: d.note || '', ref: d.ref || '' });
      else if (d.type === 'open') forcedOpen.add(l.id);
    });
    const tolOf = (amt) => Math.max(S.bankTolAbs, S.bankTolPct * amt);
    const wantKind = (l) => (l.dir === 'C' ? 'S' : 'P');
    const byCoKind = new Map();
    idx.all.forEach((v) => { const k = v.code + '|' + v.kind; if (!byCoKind.has(k)) byCoKind.set(k, []); byCoKind.get(k).push(v); });
    const words = (s) => C.norm(s).split(' ').filter((w) => w.length >= 4 && !STOP.has(w));
    const partyHit = (l, v) => { const w = words(v.party); const d = C.norm(l.desc + ' ' + l.ref); return w.length && w.some((x) => d.includes(x)); };
    const pk = (v) => v.partyCode || C.coreKey(v.party);
    // payment may come long after the invoice (credit terms), but an invoice raised after the payment must be within the window
    const inWindow = (l, v) => { const d = C.daysBetween(v.date, l.date); return d >= -S.bankWindowDays && d <= (S.bankLateDays == null ? S.bankWindowDays : S.bankLateDays); };
    const candidates = (l) => (byCoKind.get(l.code + '|' + wantKind(l)) || []).filter((v) => !used.has(v.key) && inWindow(l, v));
    // 2) single-invoice exact-ish matches
    lines.forEach((l) => {
      if (res.has(l.id) || forcedOpen.has(l.id)) return;
      const tol = tolOf(l.amount);
      const c = candidates(l).filter((v) => Math.abs(v.gross - l.amount) <= tol);
      if (!c.length) return;
      c.sort((a, b) => (partyHit(l, b) - partyHit(l, a)) || (Math.abs(a.gross - l.amount) - Math.abs(b.gross - l.amount)) || (Math.abs(C.daysBetween(l.date, a.date)) - Math.abs(C.daysBetween(l.date, b.date))));
      used.add(c[0].key);
      res.set(l.id, { status: 'Matched', invoices: [c[0]] });
    });
    // 3) one payment covering 2–3 invoices of the same party
    lines.forEach((l) => {
      if (res.has(l.id) || forcedOpen.has(l.id)) return;
      const tol = tolOf(l.amount);
      const c = candidates(l).filter((v) => v.gross < l.amount + tol).sort((a, b) => Math.abs(C.daysBetween(l.date, a.date)) - Math.abs(C.daysBetween(l.date, b.date))).slice(0, 25);
      let found = null;
      for (let i = 0; i < c.length && !found; i++) for (let j = i + 1; j < c.length && !found; j++) {
        if (pk(c[i]) !== pk(c[j])) continue;
        const s2 = c[i].gross + c[j].gross;
        if (Math.abs(s2 - l.amount) <= tol) { found = [c[i], c[j]]; break; }
        for (let k = j + 1; k < c.length; k++) {
          if (pk(c[k]) !== pk(c[i])) continue;
          if (Math.abs(s2 + c[k].gross - l.amount) <= tol) { found = [c[i], c[j], c[k]]; break; }
        }
      }
      if (found) { found.forEach((v) => used.add(v.key)); res.set(l.id, { status: 'Matched', invoices: found }); }
    });
    // 4) the rest
    lines.forEach((l) => {
      if (res.has(l.id)) return;
      const near = (byCoKind.get(l.code + '|' + wantKind(l)) || []).filter((v) => !used.has(v.key) && inWindow(l, v))
        .sort((a, b) => Math.abs(a.gross - l.amount) - Math.abs(b.gross - l.amount)).slice(0, 5);
      res.set(l.id, { status: 'No invoice within window', suggestion: C.suggestReason(l.desc + ' ' + l.ref, S.nonTradeRules), near });
    });
    // late flags: invoice dated more than N business days after the payment
    lines.forEach((l) => {
      const r = res.get(l.id);
      if (!r.invoices) return;
      const lateBy = r.invoices.map((v) => C.businessDaysBetween(l.date, v.date, holidays));
      r.maxBizDaysAfterPayment = Math.max(0, ...lateBy);
      r.late = r.maxBizDaysAfterPayment > S.einvoiceLimitBizDays;
    });
    return { lines, res };
  };

  // ---------------------------------------------------------------- VAT return reconciliation
  C.booksForVat = function (idx, code, from, to) {
    const mine = idx.all.filter((v) => v.code === code && v.date >= from && v.date <= to);
    const s = (kind, f) => C.sum(mine.filter((v) => v.kind === kind && f(v)), (v) => v.net);
    const sv = (kind, f) => C.sum(mine.filter((v) => v.kind === kind && f(v)), (v) => v.vat);
    const withVat = (v) => v.vat > 0.004, zero = (v) => v.vat <= 0.004 && v.channel === 'BL', outScope = (v) => v.vat <= 0.004 && v.channel !== 'BL';
    return {
      srSales: s('S', withVat) - s('CN', withVat), outVat: sv('S', withVat) - sv('CN', withVat),
      zrSales: s('S', zero) - s('CN', zero), otherSales: s('S', outScope) - s('CN', outScope),
      srPurch: s('P', withVat) - s('DN', withVat), inVat: sv('P', withVat) - sv('DN', withVat),
      count: mine.length,
    };
  };
  C.VAT_FIELDS = [
    ['srSales', 'Standard-rated sales (net)'], ['outVat', 'Output VAT'], ['zrSales', 'Zero-rated sales (exports)'],
    ['srPurch', 'Standard-rated purchases (net)'], ['inVat', 'Input VAT recoverable'],
  ];

  // ---------------------------------------------------------------- defaults
  C.defaultSettings = () => ({
    blCapUsd: 20000000, usdRate: 3.6725, planDays: 15,
    tally: {
      bridgeUrl: 'http://127.0.0.1:8770', vchSales: 'Sales', vchPurchase: 'Purchase', companyNames: {}, partyNames: {},
      ledgers: { salesVAT: 'Sales - VAT 5%', salesBL: 'Sales - BL export', salesHK: 'Sales - HK to HK', purchVAT: 'Purchase - VAT 5%', purchBL: 'Purchase - BL', purchHK: 'Purchase - HK to HK', outVAT: 'Output VAT 5%', inVAT: 'Input VAT 5%' },
    },
    planDealSize: { VAT: 500000, BL: 3500000, 'HK-HK': 3000000 },
    bankWindowDays: 14, bankLateDays: 180, bankTolAbs: 1, bankTolPct: 0, icTolerance: 1, icWindowDays: 14, einvoiceLimitBizDays: 14,
    holidays: [], vatTolerance: 1,
    nonTradeRules: {
      'Bank charges or fees': ['charge', 'chgs', ' fee', 'commission', 'vat on fee', 'service charge'],
      'Salaries / WPS': ['salary', 'wps', 'payroll'],
      'VAT or tax paid to FTA': ['fta', 'vat payment', 'tax payment'],
      'Transfer between group companies': ['icl-', 'own account', 'internal transfer'],
      'Cash deposit or withdrawal': ['atm', 'cash withdrawal', 'cash deposit'],
    },
  });
  C.emptyState = () => ({
    version: 1, companies: [], targets: {}, planMonths: [], gp: {}, mapping: [], aliases: {}, invoices: {}, bank: {},
    bankDecisions: {}, uploads: [], vatReturns: [], plannedDeals: [], products: [], deals: [], settings: C.defaultSettings(), planLoadedAt: null, mappingLoadedAt: null,
  });

  // ---------------------------------------------------------------- applying uploads to state
  C.addTally = function (state, code, parsed, meta) {
    const up = { id: C.uid(), kind: 'tally', code, file: meta.file, at: meta.at, added: 0, replaced: 0 };
    parsed.vouchers.forEach((v) => {
      const key = `${code}|${v.kind}|${v.number.toUpperCase()}`;
      if (state.invoices[key]) up.replaced++; else up.added++;
      state.invoices[key] = { ...v, key, code, uploadId: up.id };
    });
    up.dateFrom = parsed.vouchers.reduce((a, v) => (!a || v.date < a ? v.date : a), null);
    up.dateTo = parsed.vouchers.reduce((a, v) => (!a || v.date > a ? v.date : a), null);
    state.uploads.push(up);
    return up;
  };
  C.addBank = function (state, code, bankName, parsed, meta) {
    const up = { id: C.uid(), kind: 'bank', code, bank: bankName, file: meta.file, at: meta.at, added: 0, duplicates: 0 };
    const seen = {};
    parsed.lines.forEach((l) => {
      const base = [code, bankName, l.date, l.dir, l.amount, l.desc, l.ref].join('|');
      seen[base] = (seen[base] || 0) + 1;
      const id = C.hash(base + '#' + seen[base]);
      if (state.bank[id]) { up.duplicates++; return; }
      state.bank[id] = { ...l, id, code, bank: bankName, uploadId: up.id };
      up.added++;
    });
    up.dateFrom = parsed.lines.reduce((a, v) => (!a || v.date < a ? v.date : a), null);
    up.dateTo = parsed.lines.reduce((a, v) => (!a || v.date > a ? v.date : a), null);
    state.uploads.push(up);
    return up;
  };
  C.removeUpload = function (state, id) {
    Object.keys(state.invoices).forEach((k) => { if (state.invoices[k].uploadId === id) delete state.invoices[k]; });
    Object.keys(state.bank).forEach((k) => { if (state.bank[k].uploadId === id) { delete state.bank[k]; delete state.bankDecisions[k]; } });
    state.uploads = state.uploads.filter((u) => u.id !== id);
  };

  root.Core = C;
  if (typeof module !== 'undefined') module.exports = C;
})(typeof window !== 'undefined' ? window : globalThis);
