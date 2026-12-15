# E-Invoicing Tracker 2027

## Tally
See `tally-connector/README.md` to connect the tracker to Tally for posting.

## Hosted for the team (Windows server + Cloudflare Tunnel)
See **docs/deploy-server.md**. Everyone signs in at the tunnel address; the data is shared and saved on the server.

## Run locally
`./run.sh` (Mac) or `run.bat` (Windows) runs the same server at http://localhost:8765 with sign-in.

## Single-PC mode (no server)
Double-click **Start Tracker.command**. It opens the app at http://127.0.0.1:8765 in your browser.
Your data is saved in that browser on this Mac and never leaves it. Use the same browser each time,
and download a backup now and then (Setup → Backup).

## See it with demo data (Mac copy only; the repository and installer don't include demo data)
Click **▶ Start tour** at the top left, then **Load demo data and start**. The tour walks through every screen with
sample data for 8 companies (1 Jan – 15 Feb 2027). **Clear demo data** at the top removes it when you're done.
The `test data` folder holds the same demo as files: Tally exports, bank statements and a filled mapping template,
in case you want to try the uploads yourself.

## First-time setup
1. Setup → **Load plan workbook**: `Turnover_Plan_and_E-Invoicing_Tracker.xlsx` (companies and monthly targets).
2. Fill in `templates/Buyer-Seller Mapping and GP Margins 2027.xlsx` (GP margins, buyer-seller map, product map) and load it under Setup → **Load mapping workbook**.

## Routine
- **Every day:** Uploads → Tally export, one file per company. Re-uploading a voucher number updates it.
- **Every 15 days:** Uploads → bank statement, with the company and the bank/account name.
- **After filing a return:** VAT returns → enter the filed VAT 201 figures.

## What each screen shows
- **Overview:** target vs invoiced for each company for the month, quarter or year, % achieved against the time gone,
  the number of invoices issued and an estimate of the invoices still to issue (gap ÷ average invoice).
- **Company:** 12-month breakdown by channel (VAT / BL / HK-HK), purchases booked vs projected, and the invoice list.
- **Bank:** each credit is matched to a sales invoice and each debit to a purchase invoice, within ±14 days
  (one payment can cover 2–3 invoices from the same party). Unmatched lines are matched by hand or explained.
  An invoice dated more than 14 business days after its payment is flagged.
- **Inter-company:** A's sales to group company B vs B's booked purchases from A, net and VAT,
  plus each company's purchase capacity: sales target × (1 − GP margin).
- **15-day plan:** one click gives the next 15 days for every company. It works out how much each needs to book in each
  channel to stay on its quarterly pace, then splits that into dated deals: seller → buyer, product, quantity, net, VAT and gross,
  plus the supplier cost at the GP margin. VAT deals go to mapped group buyers that have purchase room; BL stays under
  USD 20m a month. Export to Excel, or log the plan as planned deals.
- **Deal desk:** confirm a plan line (or a new deal) with the real invoice details: invoice number and date, contract or PO,
  delivery or BL, quantity and rate. Then click **Post to Tally**. A group deal posts the sale in the seller's company and the
  purchase in the buyer's company, and Tally's reply (created, or the error) is shown on the deal. The banking department
  gets a list of collections and payments with due dates from the credit days. Bank matching is never required to post.
- **Deal routing:** for a new deal, picks the first buyer in the seller's map with purchase room left
  (and within its share cap). It applies to upcoming deals only. Invoices already issued keep their buyer.
- **VAT returns:** filed figures vs the books, quarter by quarter.

## Tally export formats it reads
Accounting Voucher export (one line per ledger) or a register/Day Book with one row per invoice.
Columns are found by name (Date, Voucher Type, Voucher No, Party, Value/VAT/Total, Supplier Invoice No, TRN).
For inter-company matching, the buyer should enter the seller's invoice number as the Supplier Invoice No.
