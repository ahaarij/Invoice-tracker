# E-Invoicing Planner 2027

Four tabs. Nothing is posted to any accounting system: the planner only plans, tracks and reconciles.

1. **Buyer–supplier mapping** – each group company's buyers (we sell to) and suppliers (we buy from), by region
   (UAE, HK, other). Every cell can be edited; companies marked as finalized (🔒) are locked until unlocked on purpose.
   Checks run on every change:
   - **Error:** the same party is both a buyer and a supplier of one company; a company mapped to itself; a party listed twice.
   - **Warning:** two group companies that list each other in the same role (each sells to the other).
   - **Note:** a party used by more group companies than the limit (UAE 7, HK 4), missing region, or a non-finalized
     company that is off the standard format (5 UAE + 4 HK buyers, 6 UAE + 2 HK suppliers).
   The **Repeat matrix** shows every party against every company. Products and rates per company are kept here too.
2. **Projection** – audit 2025, audit 2026 and the 2026 VAT file per quarter (VAT = box 1, BL = zero-rated exports,
   HK-HK = outside UAE VAT). Projected 2027 = 2026 VAT file × (1 + % change), with one % for all companies and an
   optional % per company. A check compares the VAT file total with the audited figure.
3. **Invoice planning** – VAT invoices, BL invoices (export) and HK to HK. The totals at the top compare invoices
   **raised (confirmed)** with the projection, so you can see if enough has been raised. *Suggest invoices* fills the gap
   with invoices to mapped buyers and suppliers only (least-used first), dated on business days, sized around the typical
   invoice and priced as quantity × rate from the product list. Suggestions are not final: reshuffle one (🔀) or all,
   edit them, then confirm.
4. **Reconciliation & credit** – projected vs invoiced vs settled in bank per company, plus credit-period reminders:
   when to collect from each buyer and when to pay each supplier (overdue, due within 7 days, upcoming).
   Settlements are recorded by hand or matched from a bank statement (Date, Description, Credit, Debit).

## Files it reads
- Mapping: the workbook's **Final Mapping List** tab (Group Company, Role, Region, Country, Counterparty, Contact,
  Product, Status, Basis). Status *Frozen* marks a finalized company. A **Group Companies** tab adds TINs and revenue 2025.
- Products: any sheet with Company, Product, Unit, Rate (Category optional; no Company = all companies).
- VAT file: Projection → *VAT file template*, fill it, then *Load VAT file*.

## Hosted for the team (Windows server + Cloudflare Tunnel)
See **docs/deploy-server.md**. Everyone signs in at the tunnel address; the data is shared and saved on the server.

## Run locally
`./run.sh` (Mac) or `run.bat` (Windows) runs the same server at http://localhost:8765 with sign-in.
Or double-click **Start Tracker.command** for a single-browser copy (data stays in that browser; use *Download backup*).
