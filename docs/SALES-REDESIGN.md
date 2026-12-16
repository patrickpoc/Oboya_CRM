# Sales area: what exists and a simpler proposal

## What exists today (sidebar "Sales")

Leads (with a badge of new ones) - Accounts - Contacts - Opportunities (child: Pipeline) - Activities - My tasks (badge of tasks due) -
Products (live) - Quotes and Orders (planned, "Soon"). Around it: Email under Marketing, Cases under Service, Reports / News / Forecasting
under Insights, Home (dashboard) at the top.

## Why it is confusing

1. The order is a list of tables, not the order of the work (find a lead, qualify it, work the account, close the deal).
2. "Opportunities" and "Pipeline" are the same thing in two screens; the board is the one people actually use.
3. "Activities" and "My tasks" overlap: both are things to do, one for everybody and one just for me.
4. Planned items (Quotes, Orders, Forecasting) sit beside live ones with a "Soon" tag, so the menu looks longer than the product.
5. Email and Cases live in other groups although a seller opens them from an account.
6. There was no notion of country, so a US seller saw Brazilian records (now solved by the country switcher).

## Proposal

**Sidebar, in the order of the work:**

1. **My day** (today's Home): my tasks due, new leads for me, deals that need a move.
2. **Leads**: new, assigned, converted.
3. **Accounts** (contacts inside the account tab; a global Contacts list stays for search).
4. **Pipeline** (the board) as the default "Opportunities" screen, with a "List" switch for the table.
5. **Tasks and activities** merged: one list with a filter "mine / everyone".
6. **Later** (collapsed group): Quotes, Orders, Forecasting, until they exist.

**Inside a record:** Email, Cases, Activities and Files become tabs of the account/opportunity, so the seller never leaves it.

**Country:** the country switcher stays in the top bar (done). Each country can have its own pipeline stages (done).

**Do it in this order, one small PR each:** (1) reorder the menu, move "Soon" items to a collapsed "Later" group (**done**); (2) make Pipeline the default Opportunities view (**done**: `/opportunities` opens the board, the table is `/opportunities/list`, links with filters still get the table);
(3) merge Activities and My tasks (**done**: one sidebar entry "Tasks & activities", with a "My tasks / All activities" switch in both headers; both screens and their links stay); (4) record tabs. None needs a database change.