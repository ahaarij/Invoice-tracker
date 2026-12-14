# Tally connector

The tracker posts confirmed deals to Tally through this connector.

1. **In Tally:** turn on the XML port. In TallyPrime: F1 (Help) → Settings → Connectivity → "TallyPrime acts as" = *Both*,
   port 9000. Every company you post to must be open in Tally.
2. **Point the connector at Tally:** set `tally_url` in `config.json`. If Tally runs on this Mac, leave it as
   `http://localhost:9000`. Otherwise use the address of the Tally machine, e.g. `http://192.168.1.20:9000`.
3. **Start it:** `Start Tracker.command` starts it for you, or run `python3 tally_bridge.py`.
4. **In the tracker:** Setup → Tally connection → **Test connection** lists the companies open in Tally. Then set
   the voucher type and ledger names exactly as they appear in Tally.

Only two kinds of request are allowed through: listing companies and importing vouchers. Requests are accepted
only from the tracker page. Every posting and Tally's reply are logged in `post_log.jsonl`.
