#!/usr/bin/env python3
"""
DEMO TALLY – a stand-in for Tally's XML port, for demonstrating the tracker's Tally connection.
It is NOT Tally and writes nothing to any real books. It behaves like Tally where it matters:
  * only companies that are "open" (the demo group companies) accept vouchers
  * every ledger used must exist (default ledgers + group companies + a few external parties)
  * debits must equal credits
  * replies use Tally's format: <CREATED>, <ERRORS>, <LINEERROR>, <LASTVCHID>
Day Book of everything posted: http://127.0.0.1:9000/
"""
import html, json, os, re, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 9000
state_file = os.path.join(HERE, '..', 'app', 'demo', 'demo-state.json')
companies = []
try:
    companies = [c['name'] for c in json.load(open(state_file))['companies']]
except Exception:
    pass
LEDGERS = {'Sales - VAT 5%', 'Sales - BL export', 'Sales - HK to HK', 'Purchase - VAT 5%', 'Purchase - BL', 'Purchase - HK to HK',
           'Output VAT 5%', 'Input VAT 5%', 'Demo Buyer Kenya Ltd', 'Demo Imports Tanzania Ltd', 'Demo Trading India Pvt Ltd',
           'Demo Metals Oman LLC', 'Demo HK Buyer Ltd', 'Demo Asia Trading (HK) Ltd'} | set(companies)
BOOK = []
NEW_LEDGERS = []
NEXT = [1000]


def tag(x, t):
    m = re.search(rf'<{t}>(.*?)</{t}>', x, re.S)
    return html.unescape(m.group(1)) if m else ''


def reply(created, err=None):
    if err:
        return f'<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><ERRORS>1</ERRORS><EXCEPTIONS>0</EXCEPTIONS><LINEERROR>{html.escape(err)}</LINEERROR></RESPONSE>'
    return f'<RESPONSE><CREATED>{created}</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><LASTVCHID>{NEXT[0]}</LASTVCHID><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>'


class H(BaseHTTPRequestHandler):
    def _send(self, body, ctype='text/xml'):
        b = body.encode()
        self.send_response(200); self.send_header('Content-Type', ctype + '; charset=utf-8'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_POST(self):
        x = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode('utf-8', 'replace')
        if 'List of Companies' in x:
            return self._send('<ENVELOPE><BODY><DATA><COLLECTION>' + ''.join(f'<COMPANY NAME="{html.escape(c)}"/>' for c in companies) + '</COLLECTION></DATA></BODY></ENVELOPE>')
        if '<TALLYREQUEST>Import</TALLYREQUEST>' not in x:
            return self._send(reply(0, 'Unsupported request'))
        co = tag(x, 'SVCURRENTCOMPANY')
        if co not in companies:
            return self._send(reply(0, f"Could not set 'SVCurrentCompany' to '{co}'"))
        if '<ID>All Masters</ID>' in x:
            name = tag(x, 'NAME')
            LEDGERS.add(name); NEW_LEDGERS.append((co, name, tag(x, 'PARENT'), time.strftime('%H:%M:%S')))
            print(f"[demo tally] {co}: ledger '{name}' created under {tag(x, 'PARENT')}", flush=True)
            return self._send(reply(1))
        lines = re.findall(r'<ALLLEDGERENTRIES.LIST>(.*?)</ALLLEDGERENTRIES.LIST>', x, re.S)
        entries = [(tag(l, 'LEDGERNAME'), float(tag(l, 'AMOUNT'))) for l in lines]
        for led, _ in entries:
            if led not in LEDGERS:
                return self._send(reply(0, f"Ledger '{led}' does not exist!"))
        if abs(sum(a for _, a in entries)) > 0.005:
            return self._send(reply(0, 'Voucher totals do not match!'))
        NEXT[0] += 1
        d = tag(x, 'DATE')
        BOOK.append({'id': NEXT[0], 'company': co, 'date': f'{d[6:8]}-{d[4:6]}-{d[:4]}', 'type': tag(x, 'VOUCHERTYPENAME'),
                     'number': tag(x, 'VOUCHERNUMBER') or f'(auto {NEXT[0]})', 'ref': tag(x, 'REFERENCE'), 'party': tag(x, 'PARTYLEDGERNAME'),
                     'narration': tag(x, 'NARRATION'), 'entries': entries, 'at': time.strftime('%H:%M:%S')})
        print(f"[demo tally] {co}: {BOOK[-1]['type']} {BOOK[-1]['number']} · {BOOK[-1]['party']} · created id {NEXT[0]}", flush=True)
        return self._send(reply(1))

    def do_GET(self):
        rows = ''
        for v in reversed(BOOK):
            led = ''.join(f"<tr class=l><td></td><td colspan=3>{html.escape(n)}</td><td class=n>{'%.2f' % -a if a < 0 else ''}</td><td class=n>{'%.2f' % a if a > 0 else ''}</td></tr>" for n, a in v['entries'])
            rows += (f"<tr class=v><td>{v['date']}</td><td>{html.escape(v['company'])}</td><td>{html.escape(v['type'])}</td><td>{html.escape(v['number'])}"
                     f"<div class=s>Ref {html.escape(v['ref'])} · id {v['id']} · posted {v['at']}</div></td><td colspan=2>{html.escape(v['party'])}<div class=s>{html.escape(v['narration'])}</div></td></tr>{led}")
        page = f"""<!DOCTYPE html><html><head><meta charset=utf-8><meta http-equiv=refresh content=3><title>DEMO Tally – Day Book</title>
<style>body{{font:14px -apple-system,Segoe UI,sans-serif;margin:0;background:#f4f1e8}}header{{background:#1e5a8a;color:#fff;padding:12px 20px}}
header b{{font-size:18px}} .warn{{background:#ffe58f;padding:6px 20px;font-size:13px}} table{{border-collapse:collapse;width:100%;background:#fff}}
td,th{{padding:6px 10px;border-bottom:1px solid #e6e1d3;vertical-align:top}} th{{background:#e9e3d0;text-align:left}} tr.v td{{background:#fbfaf6;font-weight:600}}
tr.l td{{font-weight:400;color:#444;border-bottom:1px dotted #eee}} .n{{text-align:right;font-variant-numeric:tabular-nums}} .s{{font-weight:400;color:#777;font-size:12px}}
main{{padding:16px 20px}}</style></head><body><header><b>DEMO Tally · Day Book</b> &nbsp; {len(companies)} companies open · port {PORT}</header>
<div class=warn>This is a demo stand-in for Tally's XML port, not real Tally. Nothing here touches real books. It refreshes every 3 seconds.</div>
<main>{''.join(f'<div class=s style="margin-bottom:6px">Ledger created: <b>{html.escape(n)}</b> under {html.escape(p)} in {html.escape(c)} at {t}</div>' for c, n, p, t in NEW_LEDGERS)}<table><tr><th>Date</th><th>Company</th><th>Voucher type</th><th>Voucher no.</th><th>Particulars</th><th class=n>Debit / Credit</th></tr>
{rows or '<tr><td colspan=6 style="padding:30px;text-align:center;color:#888">No vouchers yet. Post a deal from the tracker’s Deal desk.</td></tr>'}</table></main></body></html>"""
        self._send(page, 'text/html')

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    print(f'DEMO Tally on http://127.0.0.1:{PORT}  ({len(companies)} companies open)', flush=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
