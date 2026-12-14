#!/usr/bin/env python3
"""
Tally connector for the E-Invoicing Tracker.

Runs on a machine that can reach Tally's XML port (TallyPrime: F1 Help > Settings > Connectivity >
"TallyPrime acts as" Server or Both, port 9000). The tracker page calls this connector, and the
connector forwards voucher imports to Tally and returns Tally's reply.

Settings, in config.json next to this file (all optional):
  {"tally_url": "http://localhost:9000", "port": 8770, "allow_origins": ["http://127.0.0.1:8765"]}

Only these are allowed through: listing companies (to test the link), importing vouchers, and creating a\ncustomer or supplier ledger (Sundry Debtors / Sundry Creditors) when a party doesn't exist yet.
Every import and Tally's reply is appended to post_log.jsonl next to this file.
"""
import json, os, re, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
# Installed builds keep config.json and post_log.jsonl in the user's data folder (Program Files is read-only).
DATA = os.environ.get("TRACKER_DATA_DIR") or HERE
CFG = {"tally_url": "http://localhost:9000", "port": 8770, "allow_origins": ["http://127.0.0.1:8765", "http://localhost:8765"]}
try:
    with open(os.path.join(DATA, "config.json")) as f:
        CFG.update(json.load(f))
except FileNotFoundError:
    pass
CFG["tally_url"] = os.environ.get("TALLY_URL", CFG["tally_url"])

LIST_COMPANIES = ('<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>'
                  '<ID>List of Companies</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>'
                  '</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="List of Companies" ISMODIFY="No"><TYPE>Company</TYPE>'
                  '<FETCH>NAME</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>')


def tally(xml, timeout=60):
    req = urllib.request.Request(CFG["tally_url"], data=xml.encode("utf-8"), headers={"Content-Type": "text/xml;charset=utf-8"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="replace")


def log(entry):
    entry["at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    with open(os.path.join(DATA, "post_log.jsonl"), "a") as f:
        f.write(json.dumps(entry) + "\n")


class H(BaseHTTPRequestHandler):
    def _cors(self):
        origin = self.headers.get("Origin", "")
        if origin in CFG["allow_origins"]:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code); self._cors()
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def _origin_ok(self):
        o = self.headers.get("Origin")
        return o is None or o in CFG["allow_origins"]

    def do_GET(self):
        if not self._origin_ok():
            return self._json(403, {"ok": False, "error": "origin not allowed"})
        if self.path.startswith("/ping"):
            try:
                raw = tally(LIST_COMPANIES, timeout=15)
                names = re.findall(r'<COMPANY NAME="([^"]+)"', raw) or re.findall(r"<NAME[^>]*>([^<]+)</NAME>", raw)
                return self._json(200, {"ok": True, "tally_url": CFG["tally_url"], "companies": sorted(set(n.strip() for n in names))})
            except Exception as e:
                return self._json(200, {"ok": False, "tally_url": CFG["tally_url"], "error": f"Tally not reachable: {e}"})
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if not self._origin_ok():
            return self._json(403, {"ok": False, "error": "origin not allowed"})
        if not self.path.startswith("/import"):
            return self._json(404, {"ok": False, "error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(n) or b"{}")
            xml = body.get("xml", "")
            is_voucher = "<ID>Vouchers</ID>" in xml
            # a party master is allowed only as a single customer / supplier ledger, nothing else
            is_party = ("<ID>All Masters</ID>" in xml and xml.count("<LEDGER ") == 1 and "<VOUCHER" not in xml
                        and re.search(r"<PARENT>Sundry (Debtors|Creditors)</PARENT>", xml) is not None)
            if not re.match(r"^\s*<ENVELOPE>", xml) or "<TALLYREQUEST>Import</TALLYREQUEST>" not in xml or not (is_voucher or is_party):
                return self._json(400, {"ok": False, "error": "only voucher imports and customer/supplier ledgers are allowed"})
            raw = tally(xml)
            log({"deal": body.get("deal"), "side": body.get("side"), "request": xml, "response": raw})
            return self._json(200, {"ok": True, "raw": raw})
        except Exception as e:
            log({"deal": None, "error": str(e)})
            return self._json(200, {"ok": False, "error": f"Tally not reachable: {e}"})

    def log_message(self, *a):
        pass


def make_server():
    return ThreadingHTTPServer(("127.0.0.1", CFG["port"]), H)


if __name__ == "__main__":
    srv = make_server()
    print(f"Tally connector on http://127.0.0.1:{CFG['port']}  ->  Tally at {CFG['tally_url']}", flush=True)
    srv.serve_forever()
