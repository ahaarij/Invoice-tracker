# Changelog

The version on screen (sidebar, under the app name) is the one in `app/version.js`. Every release is tagged `vX.Y.Z` in git.

## v2.35.1 – 31 Dec 2026
- Products & rates, Load products: a list of market rates (Product, Unit, Rate, no Company column) puts each rate on
  that product in every company that has it, where it has no rate yet or only an earlier market rate; rates from real
  invoices are kept. Planned invoices of those goods then get a quantity at that rate, for about the same amount (a BL
  chain keeps its amounts). Shown as "market average" in the Source column.

## v2.35.0 – 31 Dec 2026
- Party details tab: what each e-invoice needs about its buyer: address, city, country, TRN, TIN and Peppol ID (TRN,
  TIN and Peppol ID for UAE parties). Typed in, or loaded from Excel: a party details sheet, or an e-invoicing
  onboarding sheet (Name of Company, TIN, Peppol ID; any login columns in it are never read). A row is matched to a
  group company by its TIN, then by name; a Peppol ID must be scheme:identifier. Lists who is still missing what.
- One item name per product on every invoice, the same in every company (Copper Cathodes = COPPER CATHODE); it can be
  set in Products & rates, also to put two names under one item.
- Bills of lading: also notify party, place of delivery, Incoterms, HS code, gross weight and packages.
- Invoice workbook and weekly register: an E-invoicing sheet, one row per sale invoice with the seller (TRN, TIN,
  address), the buyer (address, city, country, TRN, TIN, Peppol ID), the item, quantity, price, VAT and total, and the
  shipment of a BL invoice (BL number, date shipped on board, vessel, voyage, ports of loading and discharge, place of
  delivery, Incoterms, shipper, consignee, notify party, containers, packages, weight, HS code); a last column says
  what an invoice still misses. Item names are the same across the whole workbook and the BL request.

## v2.34.0 – 31 Dec 2026
- No more tiny planned invoices (a trade bought for 929 and sold for 1,029). Keeping the plan on projection could plan
  a small top-up as an invoice of its own, or shrink an invoice to almost nothing, mostly to keep a group company with
  no projection near zero. Now:
  - Smallest planned invoice: AED 100,000 by default (a setting on the "On projection" panel; a company's own minimum
    invoice is used when higher). Less than that is never planned on its own: it goes onto another planned invoice.
  - Goods sold in whole units round up past it (3 MT at 32,000 is 96,000: 4 MT).
  - A trade with a group company whose side would have to shrink to almost nothing goes to an outside buyer or
    supplier instead; a group company with no projection for the year is not picked as a buyer or supplier at all.
  - Planned invoices already below it are put onto bigger ones (same company, kind and quarter) when the app opens;
    BL chains and invoices a group company's side follows are made up to it, and the plan is kept on projection.

## v2.33.1 – 31 Dec 2026
- Flow diagram: "HK to HK" showed 0 under "Group trades", since an HK to HK trade goes through one company only. It now
  shows how many there are and opens them under "All trades".

## v2.33.0 – 30 Dec 2026
- The kind of an invoice goes by where the goods go. Goods that leave on a BL make every trade on their way a BL
  invoice (no VAT), also the sales between group companies in the UAE before the export: a group company's sale to
  the exporter was planned as a VAT invoice and is now a BL invoice, bought from an HK or overseas supplier when the
  company has one ("Chains start" set to outside the UAE). VAT only when the goods start and end inside the UAE; HK to
  HK only when both ends are in Hong Kong. Plans made before are put right when the app is opened, and the plan is
  then kept on projection.
- The group company's side of an export is on the exporter's BL (one BL, not two); a real BL goes on the export.
- Flow diagram: filter by kind (VAT, BL, HK to HK), with counts.
- Monthly BL request for the CEO (Bills of lading page): the BLs the plan needs in a month, by product, with the number
  of BLs, volume and amount (the value of the goods as exported); Excel export with a summary and one row per BL.
  Volume needs the product's rate in Products & rates.

## v2.32.0 – 30 Dec 2026
- The plan is kept on projection after every change, whatever it is: a real BL, an invoice raised outside the plan or
  changed by hand, one deleted, a group-company side added or dropped. Each company's quarter that is off is brought
  back: what is missing gets new planned invoices (or a later planned one made bigger when it is below the minimum
  invoice), and when one kind (VAT, export, HK) cannot take it, the others do; what is over comes off later planned
  invoices, then off planned BL chains (every company on the chain by the same share) and off the other company's
  invoice behind a group-company side. It goes on until the plan is stable.
- Never changed: confirmed and hand-made invoices, trades on real BLs, invoices in approved registers, and dates already
  past. New planned invoices never go into a week whose register is approved.
- Missed invoices: a planned invoice not confirmed 5 business days (a setting) after its date counts as not raised; it
  stays, marked missed, and its amount is planned again. Confirmed late, it counts again and later planned invoices
  make room for it.
- A finished quarter's shortfall or excess is carried into the rest of the year (a setting).
- The clear buttons hold the kinds they cleared until "Make the plan". Only quarters already planned are kept.
- "On projection" panel (Invoice planning): where every company's quarters stand, what was missed and carried, and for
  any still off, why the plan cannot fix it (for example no VAT-registered UAE buyers in the mapping, or what is over
  is all group-company sides and real invoices). It can be switched off, with "Check now" to run it by hand.

## v2.31.0 – 30 Dec 2026
- A BL whose shipper or consignee is a group company names a trade (one group company to another, or a group company to an
  outside buyer, or an outside supplier to a group company). On "Add BL" it goes straight onto the planned BL that has
  that trade; when none has it, the trade is made on the BL, in place of the closest planned BL of the same goods or
  category, and every company concerned is brought back to its projection (short: planned invoices added; over: later
  planned ones trimmed). Taking the BL off evens the plans out again.
- Goods of one category stand in for each other: a BL for 22 MT of aluminium can be the planned BL for 22 MT of zinc
  (both Metals); the same for Plastics, Chemicals, Agro, Electronics, E-Waste and API. The match says so, and the
  invoices on it take the BL's goods (goods without a rate keep the planned amount).

## v2.30.0 – 30 Dec 2026
- Bills of lading page: real BLs are typed in as they come (BL number, date shipped on board, vessel, voyage, ports,
  shipper, consignee, goods, quantity, containers). The app suggests the planned BL each one is (close in date, same
  goods and quantity, shipper or consignee among the trades) and it is put on it with one click, or on any other
  planned BL from a list.
- The trades on a real BL follow it: its goods, its quantity (tonnes and kilos convert), the first company's purchase on
  the BL's date and each sale after it as in a chain. Confirmed invoices are never changed, only flagged where they
  differ from the BL. The BL's number replaces the planned one (BL-007) in the invoice list, the flow diagram and the
  Excel book.
- A BL that matches nothing planned gets trades of its own: pick the companies it goes through and the app makes the
  export trade or chain, buying from the BL's shipper and selling to its consignee when they are in the mapping; the
  amount comes off the companies' later planned invoices.
- Trades on a real BL are kept by "Make the plan", the clear buttons and the shuffle. Taking a BL off puts planned
  trades back in the plan and removes the trades made for it.
- The page also lists the planned BLs that have no real BL yet, with the ones due within a week or overdue marked, and
  the tab shows how many are due within a week.

## v2.29.0 – 29 Dec 2026
- Product list: "Load products" (Buyer–supplier mapping) takes the product list workbook of all companies: the products
  each group company deals in, the products each buyer and supplier deals in, and each product's UAE VAT rule (zero
  rating, reverse charge). A group company in the list plans only its listed products, each sold to a buyer that buys
  it and bought from a supplier that sells it; BL chains carry goods every company in the chain deals in, and group
  sides and outside parties follow the goods. Companies the list does not cover plan as before.
- Reverse charge: reverse-charge goods (mobile phones, tablets, computers and parts, metal scrap) sold in the UAE carry
  no VAT on the invoice; the buyer accounts for the 5%. Their sales and purchases are "Reverse charge" in the Excel book,
  the invoice list and the flow diagram (which shows the VAT the buyer accounts for). Zero-rated goods carry 0%.
- Products & rates shows each product's category and VAT rule, which can be changed (it applies to every company).
  A new product takes the rate of the same or a similar product already known; the rest are planned by amount until a
  rate is typed in. Products a company had before that are not in its list stay, but are not planned.
- Mapping: each buyer and supplier shows how many of the company's products it deals in; one that deals in none is
  flagged and gets no invoices. Invoices whose buyer or supplier does not deal in the goods are flagged in the list.

## v2.28.0 – 29 Dec 2026
- Weekly register (Invoice planning): each week's invoice register, Monday to Sunday, reviewed on the Sunday a week
  before and sent on the Friday before the week. Shows the coming weeks with their review and send dates and status,
  and the chosen week's invoices (with their BL chains and group sides).
- Approve and lock: confirms the week's invoices and locks them (no change, delete, reshuffle or re-plan), and keeps a
  copy of the register on the server that cannot be changed or deleted by anyone, admins included: the app has no way
  to, and the database refuses it. Friday's file is that copy ("Export approved register"), marked with who approved
  it and when.
- Amendments: an admin can unlock an approved week, make the change and approve it again with the reason. That is a
  new revision; every earlier one is kept and can be downloaded. Changes made after an approval are listed against it.

## v2.27.0 – 29 Dec 2026
- Weekly invoice register: the same workbook as the period export (Summary, Invoices, Invoice detail, BLs needed, BLs by
  company, By week) for one week, Monday to Sunday, to send on Friday for the week after. Simple list → "Weekly invoice
  register": pick the week (next week is chosen) and Export week. Its targets are each company's sales target for that
  week, as on Weekly targets.

## v2.26.0 – 29 Dec 2026
- Every invoice is one of three kinds in the Excel invoice book: VAT (5%), Zero rated, or Out of scope (HK to HK and
  Export (BL): the goods never come into the UAE). Purchases too: VAT, Zero rated (bought from a zero-rated group
  company) or Out of scope. The old kind (VAT invoice, Export (BL), HK to HK, Export of services) moved to a new last
  column, Trade; Invoice detail also has the purchase's kind. The flow diagram shows the kind on every invoice card.
- A company that sells services is always zero-rated (Projection tab: its VAT on sales is fixed at Zero-rated). Its
  sales to UAE group companies show as "Services, UAE buyer".

## v2.25.0 – 29 Dec 2026
- BL chains earn per unit, rising along the chain: the first company keeps AED 85 per unit, each next one 5 more (90,
  95, 100, 105). Both numbers can be changed on the Bills of lading card (press Make the plan after). The first company
  buys at the product's bought-at rate (or its rate); chain totals stay the same. Goods without a rate still use each
  company's GP margin, and changing a company's margin leaves a per-unit chain as it is.
- Flow diagram redesigned: a legend (group company, outside party, invoice colours), each invoice numbered in order
  with its total in large type, "keeps" shown per unit as well as in AED and %, bought / sold / group keeps in the
  header, and long chains scroll inside their card instead of running off the page.

## v2.24.1 – 29 Dec 2026
- "Reload to update" really updates: it fetches the app's files again past every cache before reloading. The page
  also asks for each release's files by their own address (app.js?v=2.24.1), so a browser or Cloudflare can no
  longer hand out the old code for hours after an update, even on a plain refresh. Plans and settings are not touched.

## v2.24.0 – 29 Dec 2026
- Any buyer or supplier can be made one of our group companies: "Make group company" under it on the Buyer–supplier
  mapping tab, or Group company = Yes on the VAT registration tab. Its side of trades with the other group companies
  is planned straight away; its own buyers, suppliers and 2026 sales are added as for any group company. Group
  company = No takes it back, as long as it has no buyers or suppliers of its own and no confirmed invoices
  (otherwise: Delete company). In the mapping, "group company ›" opens that company.

## v2.23.0 – 29 Dec 2026
- Planning settings are per company (table at the bottom of Invoice planning): GP margin, typical VAT / BL / HK-HK
  invoice, size variation, default credit days for sales and purchases, days bought before sold, and the gap between
  collection and payment. Every company gets its own random numbers once (GP margin 2–5%); each can be changed, and
  "Pick new random numbers" redraws them all. In BL chains each company adds its own margin. Projection purchases,
  weekly purchase targets and product rates from the registers use each company's margin.

## v2.22.0 – 28 Dec 2026
- Group trades have both sides. When a planned invoice buys from another group company (A buys from Blue Sky), Blue
  Sky's sale to A is planned too, with Blue Sky's own purchase from an outside supplier; when one sells to a group
  company, that company's purchase and onward sale are planned. The added invoice follows the original (same goods,
  quantity, amount, VAT and date; A pays on the day Blue Sky collects) and counts towards Blue Sky's projection: its
  other planned invoices shrink to make room, and when the original is deleted or changed the linked side goes and its
  amount goes back into the plan. It is marked "Group side of …" and can only be changed through the original.
- Flow diagram (Invoice planning): every trade drawn end to end, from the outside supplier through each group company to
  the final buyer, one card per invoice (date, goods, quantity × rate, net, VAT, total, due date, BL), what each company
  keeps, filters for group trades or all trades, and search by company, product, invoice or BL.
- Zero-rated companies (Projection tab, VAT on sales): no VAT invoices, all sales to Export and HK to HK, 0% VAT on every
  sale, no input VAT for those buying from them; planned even when not VAT registered (exception from registration for
  companies with only zero-rated supplies). Companies that sell services: no goods or quantities, and their exports
  ("Export of services") need no BL and are not put in chains.
- BL chains of up to 5 group companies (was 3; any number from 1 to 10 on the BL card). New setting "Goods come in
  from": outside the UAE (default) has the first company import the goods from an HK or overseas supplier, and the last
  send them out the same way (from HK: to an HK buyer; from overseas: exported to an overseas buyer); or a UAE supplier,
  as before. Saved plans switch to 5 and outside once; press Make the plan to re-plan the chains.
- After BL chains (which even out the amounts of the trades they join) "Make the plan" brings each company back to its
  projection. A chain that lost a trade is repaired instead of pointing at a company with no matching invoice.

## v2.21.1 – 25 Dec 2026
- Name matching ignores spaces and a plural S ("Blue Sky" = "Bluesky", "Metals" = "Metal")
  instead of using a fixed list of names.
- Deploy scripts: the hostname must be given (no default). The server's auto-update now
  follows main if its history was rewritten on GitHub, instead of stopping.

## v2.21.0 – 24 Dec 2026
- BL chains. "Make the plan" now links planned export trades of up to 3 different group companies (sold within 14 days
  of each other) into a chain on one BL: the first company buys the goods from its supplier and sells them to the second,
  the second to the third, and the last exports to its overseas buyer. Same goods and quantity all the way, the price
  steps up by the margin at each company, sales 2 business days apart, and each purchase is the previous company's sale
  (same amount, date and due date, no VAT). The BL is needed by the first company's purchase; its cost is what the goods
  cost that company. Confirmed and hand-made invoices are left as they are, with a BL each. The three numbers can be
  changed on the BL card. List of BLs and the export show each chain's flow, goods and quantity.

## v2.20.0 – 24 Dec 2026
- Bills of lading come first: each BL is dated "needed by" the first purchase invoice on it, and trades are grouped by
  purchase date (still at most 14 days apart). The list and the export show, per trade, when it is bought and sold.

## v2.19.0 – 24 Dec 2026
- Projection: the second header row (Sales / Purchases under VAT invoices, Export (BL) and HK to HK) now stays in place
  while the table scrolls, like the other headers. Works for every table with a two-row header.
- Invoice planning, simple list: a "BLs needed" figure (count, export trades, cost) next to Sales and Purchases, and each
  export line shows the BL it uses (e.g. BL-011).

## v2.18.0 – 24 Dec 2026
- Bills of lading: only Export (BL) trades need a BL. HK to HK is a local Hong Kong sale and is no longer counted.

## v2.17.0 – 24 Dec 2026
- Bills of lading: one BL can now be used for up to 3 trades of different group companies (same kind, Export (BL) or
  HK to HK, at most 14 days apart), so 3 trades need 1 BL instead of 3. Both numbers can be changed on the card. A BL's
  cost = the largest purchase on it. New "List of BLs" shows which trades share each BL; the export has a "BLs needed"
  list and a "BLs by company" tab.

## v2.16.0 – 23 Dec 2026
- Invoice planning: "Bills of lading (BL) needed" — how many BLs the period (or chosen week) needs and what they cost.
  One BL per Export (BL) and HK to HK invoice; the purchase and the sale of the same goods share it, so it is counted
  once. Cost = what the goods cost to buy, AED before VAT. By company on request, and a "BLs needed" tab in the export.

## v2.15.0 – 23 Dec 2026
- Projection: VAT invoices = each company's VAT %, picked at random between 10% and 15% of its 2027 sales (spread over
  the quarters like its 2026 VAT sales). HK to HK = a random 30–45% of the rest, Export (BL) the rest. Picked once per
  company and kept; editable per company; "Pick new random %" re-rolls them for all. Not VAT registered: no VAT invoices.

## v2.14.0 – 23 Dec 2026
- HK to HK / Export (BL) split is set per company: each row in Projection has its own HK to HK % (30% until changed),
  BL gets the rest. The one setting for all companies is gone.

## v2.13.0 – 23 Dec 2026
- Filters in the app: every column of every table on every tab has a filter button (like Excel). Tick the values to
  show, search the list, Select all, Clear. A bar shows "showing X of Y rows" with Clear filters. Filters stay while
  you switch tabs; in Invoice planning one filter applies to all the company lists.

## v2.12.0 – 23 Dec 2026
- Projection in plain words: a short "how 2027 is worked out" list, and for each kind of invoice (VAT invoices, Export
  (BL), HK to HK) a Sales and a Purchases column. Total sales and total purchases for 2027 per company. Notes sit under
  the company name. The by-quarter view shows the same Sales / Purchases split.

## v2.11.0 – 23 Dec 2026
- New invoice export (both Export buttons in Invoice planning): a formatted workbook with Summary (headline figures and
  a by-company table against the projection), Invoices (every purchase and sale, from → to), Invoice detail (one row per
  invoice with credit, collection and payment dates) and By week (against the weekly sales targets).
- Every exported tab, in every export, has a filter on every column, a frozen header row that repeats when printed,
  real dates and amounts, and totals that follow the filter.
- VAT registration: CT registered can be edited, like VAT registered.

## v2.10.0 – 23 Dec 2026
- Confirmed invoices can be deleted (Delete, then Click again), in the simple list and the detailed list. Its amount
  goes back into the plan as one planned invoice for the same amount, later in the same quarter, with another buyer,
  supplier and date. Invoices with bank settlements must have those removed first.

## v2.9.0 – 23 Dec 2026
- Load products reads the product details of all companies: products, typical quantities and AED rates for 20 group
  companies (Name Map tab used for misspelt names). Replaces products loaded earlier from a file; hand-entered ones stay.

## v2.8.0 – 23 Dec 2026
- Weekly targets differ week to week (fixed random weights per company) and still add up to the period's projection.
- The plan places invoices following those weekly targets.
- Only real invoices (confirmed, or added/changed by hand) move the targets: anything above a week's target comes off
  the weeks after it.
- Adding an invoice by hand, or raising an amount, takes the same amount off planned invoices later on.
- Week-by-week table shows each week's sales target.

## v2.7.0 – 23 Dec 2026
- Week by week inside the quarter: how many purchase and sale invoices to make each week, with values and status.
- Click a week to see only that week's invoices; each company's list is grouped by week.

## v2.6.0 – 23 Dec 2026
- Products, quantities and rates from the invoice master (only its "P&S register" tab is read): for the four main
  companies, and for every group company that appears there as a supplier or buyer.
- Planned invoices use those products: quantity × rate, product picked by the channel it was traded in.
- Invoice list shows product, quantity with unit, and rate.

## v2.5.0 – 23 Dec 2026
- Version number shown in the app; a notice offers a reload when a newer version is deployed.
- Release tags and this changelog.

## v2.4.0 – 23 Dec 2026
- Invoice planning company by company, with purchase and sale counts.
- Product, quantity and rate columns (filled once the product list is loaded).
- Minimum invoice value per company; changing it re-plans that company.
- Invoices on random business days; purchases start on the first day of the period.

## v2.3.0 – 23 Dec 2026
- 2027 projection from the master audit file: 2026 VAT quarters × decided growth; balance split 30% HK to HK, 70% BL.
- Simple invoice list: invoice from → invoice to → amount.
- All planner data wiped once for a fresh start.

## v2.2.0 – 23 Dec 2026
- Weekly sales and purchase targets per company.
- Purchases dated before sales; payments never on a collection day.
- New tabs: Ageing, VAT registration (only VAT-registered UAE companies allocated), Bank accounts.
- Dark mode (Auto / Light / Dark).

## v2.1.0 – 23 Dec 2026
- Apple-style interface.

## v2.0.0 – 23 Dec 2026
- Tracker replaced by the 4-tab planner (mapping, projection, invoice planning, reconciliation); Tally removed.

## v1.1.0
- Hosted as a web app for the team.

## v1.0.1
- Windows build fix.

## v1.0.0
- E-Invoicing Tracker with 2027 allocation.
