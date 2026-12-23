# E-Invoicing Planner 2027

Seven tabs. Nothing is posted to any accounting system: the planner only plans, tracks and reconciles.
Light and dark appearance follow Apple's system colours; Auto (the default) follows the computer's setting, or pick Light or Dark in the sidebar.

1. **Buyer–supplier mapping** – each group company's buyers (we sell to) and suppliers (we buy from), by region
   (UAE, HK, other). Every cell can be edited; companies marked as finalized (🔒) are locked until unlocked on purpose.
   Checks run on every change:
   - **Error:** the same party is both a buyer and a supplier of one company; a company mapped to itself; a party listed twice.
   - **Warning:** two group companies that list each other in the same role (each sells to the other).
   - **Note:** a party used by more group companies than the limit (UAE 7, HK 4), missing region, a UAE party that is not
     VAT registered, or a non-finalized company that is off the standard format (5 UAE + 4 HK buyers, 6 UAE + 2 HK suppliers).
   The **Repeat matrix** shows every party against every company. Products and rates per company are kept here too.
2. **Projection** – load the master audit file (tab *2026 Projection*). For each company: VAT invoices 2027 = each quarter's
   2026 VAT sales × (1 + the decided 2027 growth rate); revenue 2027 = revenue 2026 × (1 + growth). The balance
   (revenue 2027 − VAT 2027) is split 30% HK to HK and 70% BL (export), evenly over the quarters. The growth rate comes
   from the projection file (Group Companies tab of the mapping workbook); where none was decided, the audit file's 2026
   rate is used and marked. Every figure can be corrected on screen.
3. **Invoice planning** – *Simple list* (the default), company by company: the number of purchases and sales, and one line
   per invoice — date, purchase or sale, invoice from, invoice to, product, qty, rate, amount (product/qty/rate once the
   product list is loaded). Each company has a **minimum invoice** (AED, before VAT); changing it redoes that company's plan
   so no purchase or sale is below it. *Make the plan* puts invoices on random business days from the start of the period
   (purchases from day one); *Confirm all* makes it final. *Weekly targets*: per company, sales and purchases separately, target vs confirmed (+ suggested)
   for every week of the period. *Invoices*: VAT invoices, BL invoices (export) and HK to HK, with totals raised vs the
   projection. *Suggest invoices* fills the gap with invoices to mapped buyers and suppliers only, sized around the typical
   invoice and priced as quantity × rate. Each sale has a purchase dated a few business days earlier (stock is always bought
   before it is sold), and the supplier payment is never on a day the company collects, and is at least the set gap
   (default 5 days) from the sale's own collection. Suggestions are not final: reshuffle one (🔀) or all, edit, then confirm.
4. **Reconciliation & credit** – projected vs invoiced vs settled in bank per company, plus credit-period reminders:
   when to collect from each buyer and when to pay each supplier (overdue, due within 7 days, upcoming).
   Settlements are recorded by hand or matched from a bank statement (Date, Description, Credit, Debit).
5. **Ageing** – receivables and payables outstanding on any date, in buckets (not due, 1–30, 31–60, 61–90, over 90 days
   past due), by party or by invoice, with export.
6. **VAT registration** – VAT and CT status of every UAE company from the UAE master data. **Only VAT-registered UAE
   companies are allocated invoices**: a group company that is not registered gets none, and a UAE buyer or supplier that
   is not registered (or whose status is not given) is never picked. HK and overseas parties are not affected.
7. **Bank accounts** – whether each company has an active bank account and, if so, its details (bank, account name,
   account number, IBAN, SWIFT, currency, branch). Flags companies not confirmed yet, details still needed, or an IBAN
   that is not AE + 21 digits.

## Files it reads
- Mapping: the workbook's **Final Mapping List** tab (Group Company, Role, Region, Country, Counterparty, Contact,
  Product, Status, Basis). Status *Frozen* marks a finalized company. The **Group Companies** tab adds TINs and revenue 2025 / 2026 / projected 2027;
  **VAT Registration** and **Bank Accounts** tabs, if present, are read too.
- Master audit file: Projection → *Load audit file* (tab *2026 Projection*: Company, Revenue FY2026, Q1–Q4 2026 VAT Sales).
- Projection file: Projection → *Load projection file* (company blocks with Revenue 2025, Revenue 2026, Revenue 2027).
- UAE master data: VAT registration → *Load UAE master data* (Company name, VAT, CT, Remarks).
- Bank details: Bank accounts → *Load bank details* (the Bank Accounts tab of the mapping workbook, filled in).
- Products: Buyer–supplier mapping → *Load products*. Takes the **product details of all companies** workbook (the tab with
  Seller, Buyer, Description of goods, Qty, Unit, Currency, Total; its Name Map tab fixes misspelt names): a group company
  as seller sold the product, as buyer bought it; USD × 3.6725 to AED; VAT charged = VAT channel, else BL. It replaces
  products loaded earlier from a file for those companies. Or the invoice master's **P&S register** tab only (no other tab is
  read): sale and purchase rates in AED per unit (before VAT ÷ qty), typical quantity and channel, for the company and for
  any group company that appears as its supplier or buyer. Or any sheet with Company, Product, Unit, Rate.
- VAT file: Projection → *VAT file template*, fill it, then *Load VAT file*.

## Hosted for the team (Windows server + Cloudflare Tunnel)
See **docs/deploy-server.md**. Everyone signs in at the tunnel address; the data is shared and saved on the server.

## Run locally
`./run.sh` (Mac) or `run.bat` (Windows) runs the same server at http://localhost:8765 with sign-in.
Or double-click **Start Tracker.command** for a single-browser copy (data stays in that browser; use *Download backup*).

## Versions
The version on screen (sidebar, under the app name) comes from `app/version.js`; the history is in `CHANGELOG.md`.
To release: bump `APP_VERSION` in `app/version.js`, add an entry at the top of `CHANGELOG.md`, commit, then
`git tag vX.Y.Z && git push origin main --tags`. Open pages on the server show "Version X is available – reload" within two minutes of the update.
