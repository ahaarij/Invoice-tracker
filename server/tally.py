"""Tally bridge on the server: the same rules as tally-connector/tally_bridge.py.
Only listing companies, importing vouchers, and creating one customer/supplier ledger are let through."""
from __future__ import annotations

import re
import urllib.request

from . import config

LIST_COMPANIES = ('<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>'
                  '<ID>List of Companies</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>'
                  '</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="List of Companies" ISMODIFY="No"><TYPE>Company</TYPE>'
                  '<FETCH>NAME</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>')


def send(xml: str, timeout: float = 60) -> str:
    req = urllib.request.Request(config.tally_url(), data=xml.encode("utf-8"), headers={"Content-Type": "text/xml;charset=utf-8"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="replace")


def allowed(xml: str) -> bool:
    is_voucher = "<ID>Vouchers</ID>" in xml
    is_party = ("<ID>All Masters</ID>" in xml and xml.count("<LEDGER ") == 1 and "<VOUCHER" not in xml
                and re.search(r"<PARENT>Sundry (Debtors|Creditors)</PARENT>", xml) is not None)
    return bool(re.match(r"^\s*<ENVELOPE>", xml)) and "<TALLYREQUEST>Import</TALLYREQUEST>" in xml and (is_voucher or is_party)


def ping() -> dict:
    try:
        raw = send(LIST_COMPANIES, timeout=15)
        names = re.findall(r'<COMPANY NAME="([^"]+)"', raw) or re.findall(r"<NAME[^>]*>([^<]+)</NAME>", raw)
        return {"ok": True, "tally_url": config.tally_url(), "companies": sorted(set(n.strip() for n in names))}
    except Exception as e:
        return {"ok": False, "tally_url": config.tally_url(), "error": f"Tally not reachable from the server: {e}"}
