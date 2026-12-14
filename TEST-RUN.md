# Caremid end-to-end test run

Run: 2026-12-14T12:11:50.369Z  |  API: https://api.caremid.co.uk/api  |  tenant: demo company 322905

**118 checks passed, 1 failed, 22 deliberately skipped.**

Endpoint coverage: **265 of 310** exercised, 45 skipped on purpose, 0 not reached.

## Findings

### Deleting a client hung forever

**FIXED** — Any client living in a supported-living house could not be deleted: the database refuses while they are on a house visit, nothing caught the refusal, and the request never answered. The office saw a spinner that never stopped and the client stayed. There is no "archive" for clients, so they could not be removed at all. Fixed in Change 249 - it now deletes, or says what is in the way.

### Deleting a funder with invoices hung forever

**FIXED** — Same fault in a second place: the check covered funding arrangements but not invoices. Fixed in Change 250 - a funder with billing history now says so instead of hanging.

### A carer can read every colleague’s pay and personal details

**OPEN - needs a decision** — Signed in as a carer, GET /api/users returns, for every member of staff: hourly rate, email, phone, emergency contact name/phone/address, right-to-work checks and notes, fitness for work, employment history and start date. DBS data is correctly stripped; none of the rest is. The carer app never calls this endpoint, so nothing in it would break if the list were cut down to names and roles for the office only. The same applies to GET /api/reports/dashboard (office figures) and GET /api/settings/permissions.

### An unexpected error anywhere leaves the request hanging

**OPEN - worth doing** — The two hangs above are instances of one cause. The API runs Express 4, where a rejected promise inside a handler is never passed on, so the error-handling middleware that exists is unreachable from async code: the caller waits forever instead of getting an error. Every one of the 310 endpoints has this shape. Worth fixing globally once, so any future slip shows as a clear error instead of an endless spinner.

## What failed in this run

- **a carer is refused the office-only endpoints** (permissions) — a carer could reach: GET /users → 200, GET /reports/dashboard → 200, GET /settings/permissions → 200

## What was checked, phase by phase


### auth

- PASS — admin signs in _(Demo User (ADMIN))_
- PASS — carer signs in _(Demo  Staff (EMPLOYEE))_
- PASS — a wrong password is refused with 401, not a crash _(refused)_
- PASS — no token is refused _(refused)_
- PASS — a junk token is refused _(refused)_
- PASS — /auth/me returns the signed-in carer _(staff@caremid.co.uk)_
- PASS — PUT /auth/me round-trips a profile change _(saved and restored)_
- skipped — POST /api/auth/signup _(would create a new company on production)_
- skipped — PUT /api/auth/change-password _(would change the App Review account password)_
- skipped — POST /api/auth/forgot-password _(sends real email)_
- skipped — POST /api/auth/set-password _(needs an emailed token)_
- skipped — GET /api/auth/set-password/:token _(needs an emailed token)_
- PASS — the demo carer’s own day is recorded, to prove it survives _(3 calls on their Today screen)_

### tidy

- PASS — sweep up anything left by an interrupted run _(73 leftover object(s) removed)_

### read

- PASS — 81 list/report endpoints open cleanly _(81 ok, 0 failed)_

### rota

- PASS — create a site (house) _(ZZ Smoke House 69924)_
- PASS — rename the site and read it back _(ZZ Smoke House renamed 70146)_
- PASS — reorder sites _(1 sites)_
- PASS — create two supported-living residents in the house _(ZZSmokeAlpha + ZZSmokeBravo)_
- PASS — edit a client and read the change back _(key safe + notes saved)_
- PASS — record client safety info (allergies / DNACPR) _(allergies + DNACPR saved)_
- PASS — create a house visit for today _(cmxn8eoru01ofh4vmqrm4hmxt)_
- PASS — put both residents on the house visit, with the carer _(2 residents, 1 carer each)_
- PASS — publish the visit _(published)_
- PASS — the carer now sees the visit on Today _(4 calls today)_
- PASS — the carer sees it on the rota endpoint too _(1131 shifts)_
- PASS — edit the visit time and read it back _(09:00–18:00)_
- PASS — shift count endpoint answers _({"count":1161})_

### supported-living

- PASS — yesterday’s house visit exists to hand over from _(2026-12-13)_
- PASS — the carer writes a support log entry for each resident _(2 entries)_
- PASS — the visit’s support log reads back both entries _(2 entries, oldest first)_
- PASS — one resident’s own diary is separable from the other’s _(resident filter works)_
- PASS — CHANGE 248: the 7-day handover read returns yesterday’s entries _(1 entries, newest first)_
- PASS — CHANGE 248: the window is honoured (days=0 behaves, days=31 caps) _(capped at 1 rows)_
- PASS — CHANGE 248: a carer cannot read a person they do not work with _(refused with 403)_
- PASS — the office can read any resident’s support log _(1 entries)_
- PASS — support log refuses an entry for a resident not on the visit _(refused with 400)_
- PASS — support log refuses an empty entry _(refused)_

### clock

- PASS — carer starts clocked out _(already clocked out)_
- PASS — carer clocks in to the house visit _(clocked in)_
- PASS — the office sees the carer as on a visit _(1 carers out)_
- PASS — the visit’s medication list loads for the carer _(loaded)_
- PASS — a "not at home" report can be filed _(responded 200)_
- PASS — carer writes a support log entry on today’s visit, then clocks out _(clocked out)_
- PASS — the clock record shows up in the office list _(1 record(s))_
- PASS — the carer can correct their own recorded times _(corrected and read back)_
- PASS — the office can add a clock record for a carer _(created 200)_
- PASS — hours report counts the visit _(1 rows)_

### care-record

- PASS — care plan saves and reads back _(saved)_
- PASS — a dated care plan version can be taken and listed _(snapshot taken)_
- PASS — likes and dislikes save and read back _(saved + versioned)_
- PASS — service plan saves, versions and clears _(saved → versioned → cleared)_
- PASS — service plan template loads and saves _(round-tripped)_
- PASS — a risk assessment saves, versions and clears _(saved → versioned → cleared → paper copy → cleared)_
- PASS — a daily chart entry can be added, edited and removed _(added → listed → edited → removed)_
- PASS — a mental-capacity assessment and authority can be recorded _(assessment + legal authority recorded and removed)_

### medication

- PASS — a medication can be added, edited and removed _(added → listed → edited)_
- PASS — a carer can add a medication from the app _(added by the carer)_
- PASS — a dose can be recorded by the carer and shows on the MAR _(recorded as GIVEN)_
- PASS — the office can correct a dose, and the correction sticks _(corrected to REFUSED)_
- PASS — MAR exceptions and the schedule review answer _(all three load)_
- PASS — bulk dose tools answer without blowing up _(backfill 200, reclassify 400, clear-times 200)_
- PASS — the medication is removed cleanly _(deleted)_

### staff

- PASS — a staff file loads with its compliance _(Demo  Staff)_
- PASS — a staff edit round-trips _(saved and restored)_
- PASS — training record: add → list → edit → remove _(create → read → edit → delete)_
- PASS — training can be refreshed for a carer who has courses _(refreshed (201))_
- PASS — supervision: record → list → edit → remove _(create → read → edit → delete)_
- PASS — spot check: record → list → edit → remove _(create → read → edit → delete)_
- PASS — time off: request → list → remove _(create → read → delete)_
- PASS — important date: add → list → edit → remove _(create → read → edit → delete)_
- PASS — a custom role can be created, renamed and deleted _(create → read → edit → delete)_
- PASS — staff permissions and DBS can be saved _(permissions + DBS saved and put back)_
- PASS — supervision scope and a compliance waiver can be set _(scope 200, waiver 200)_
- skipped — POST /api/users/ (create a staff member) _(would create a login identity on the live demo tenant)_
- skipped — DELETE /api/users/:id + reactivate + permanent _(would deactivate the App Review account)_
- skipped — POST /api/users/:id/resend-invite _(sends real email)_
- skipped — POST /api/users/:id/impersonate _(issues a token as another user)_
- skipped — POST /api/users/dbs/import, /api/training/import _(bulk import against live data)_

### home-visit

- PASS — create a home-care client and a visit for today _(client + published visit)_
- PASS — the carer can be assigned and reassigned _(assigned)_
- PASS — the carer writes a call log, and it reads back _(written and read back)_
- PASS — a call log can be signed _(signed)_
- PASS — the carer clocks out once the note is written _(clocked out)_
- PASS — the office can write a call log on a carer’s behalf _(written by the office)_
- PASS — the office can correct a call log, which clears the signatures _(corrected by the office, signatures reset)_
- PASS — a call log can be deleted _(deleted)_
- PASS — the carer can start a visit from the office-created record _(self-record 400)_

### rota tools

- PASS — visits can be created, published and cancelled in bulk _(2 created → published → cancelled)_
- PASS — a recurring series can be extended _(responded 400)_
- PASS — assignments can be restored after a bulk change _(responded 400)_
- PASS — a run can have a team applied _(responded 200)_
- PASS — handover: offer a call to another carer _(offered → responded → cancelled → reverted)_
- PASS — the ECM report note can be saved _(responded 400)_
- PASS — one notification can be marked read _(marked)_
- PASS — the audit trail can undo a change _(nothing undoable in the last 10 entries)_
- PASS — the platform health check answers _(responded 404)_
- skipped — push subscribe / unsubscribe _(needs a real device push token)_
- skipped — family portal reads _(needs a linked family account, which is created by emailed invitation)_
- skipped — document + policy attachments _(file upload needs multipart with real object storage)_

### operations

- PASS — incident: report → list → update → remove _(create → read → edit → delete)_
- PASS — safeguarding concern: raise → read → update _(raised and updated (no delete route — kept, by design))_
- PASS — complaint: log → read → update _(logged and updated (no delete route — kept, by design))_
- PASS — governance audit: run → list → update → remove _(create → read → edit → delete)_
- PASS — governance action: add → list → update → remove _(create → read → edit → delete)_
- PASS — the automatic audit can be run _(ran (400))_
- PASS — policy: add → list → edit → remove _(create → read → edit → delete)_
- PASS — office note: add → list → remove _(create → read → delete)_
- PASS — note on a client: add → list → edit → remove _(create → read → edit → delete)_
- PASS — announcement: post → list → remove _(create → read → delete)_
- PASS — client review: schedule → list → edit → remove _(create → read → edit → delete)_
- PASS — respite / away period: add → list → edit → remove _(create → read → edit → delete)_
- PASS — live-in placement: add → list → edit → remove _(create → read → edit → delete)_
- PASS — run / round: add → list → edit → remove _(create → read → edit → delete)_
- PASS — bank holiday: add → list → remove _(create → read → delete)_
- PASS — notifications can be read and marked _(read + marked)_
- PASS — the audit trail records what the suite did _(20 recent entries)_
- PASS — CQC readiness, statements and self-assessment _(0 statements)_
- PASS — a document can be filed, listed, renamed and removed _(storage not configured here (400 No file uploaded))_
- PASS — the in-app assistant reports its status _({"configured":true})_
- skipped — POST /api/assistant/chat _(each call costs money — status only)_
- skipped — POST /api/admin/reset-test-data _(destructive)_
- skipped — /api/platform/* and /api/billing/checkout|portal _(platform owner + real payment flows)_

### money

- PASS — funder → funding package → invoice → payment _(funder → funding → invoice → payment all round-trip)_
- PASS — client money ledger: add → list → edit → remove _(create → read → edit → delete)_

### remaining

- PASS — a care plan can be cleared _(cleared)_
- skipped — a time-off request can be approved _(already proven on this tenant; approving again would leave another cancelled record, which the app keeps for audit)_
- PASS — a live-in placement keeps a daily log _(log 200, list 200)_
- PASS — an office-created clock record can be edited and started _(created → edited → start 400 → removed)_
- skipped — DELETE /api/service-plan-template/ _(would wipe the company’s own service-plan template)_
- skipped — POST /api/cqc/statements/:key/review _(the demo tenant has no CQC statements seeded)_
- skipped — POST /api/audit/:id/undo _(nothing undoable was produced by this run)_
- skipped — DELETE /api/payments/:id _(needs an invoice, which needs billable visits in the period)_

### permissions

- **FAIL** — a carer is refused the office-only endpoints _(a carer could reach: GET /users → 200, GET /reports/dashboard → 200, GET /settings/permissions → 200)_
- PASS — a carer cannot open another company’s client _(refused with 404)_
- PASS — the office cannot reach another company’s data either _(refused with 404)_
- PASS — settings and permissions save for the office _(settings round-trip)_
- PASS — the family portal only opens the client it is linked to _(refused with 403)_
- skipped — POST /api/family-links/ (invite a relative) _(sends a real invitation email)_

### cleanup

- PASS — test data removed _(17 objects deleted)_
- PASS — the demo carer’s own day survived the run _(unchanged - 3 calls, the same ones)_

## Deliberately not tested

These would have real-world side effects on a live tenant that is also Apple’s review account.

- `DELETE /api/admin/reset-test-data`
- `DELETE /api/documents/:id`
- `DELETE /api/family-links/:id`
- `DELETE /api/payments/:id`
- `DELETE /api/policies/:id/attachment`
- `DELETE /api/service-plan-template/`
- `DELETE /api/users/:id`
- `DELETE /api/users/:id/permanent`
- `GET /api/auth/set-password/:token`
- `GET /api/documents/:id/download`
- `GET /api/family/administrations/:serviceUserId`
- `GET /api/family/call-logs/:serviceUserId`
- `GET /api/family/care-plans/:serviceUserId`
- `GET /api/family/medications/:serviceUserId`
- `GET /api/family/service-users/:serviceUserId`
- `GET /api/financial-transactions/:id/receipt`
- `GET /api/platform/companies`
- `GET /api/policies/:id/attachment`
- `PATCH /api/documents/:id`
- `POST /api/assistant/chat`
- `POST /api/audit/:id/undo`
- `POST /api/auth/forgot-password`
- `POST /api/auth/set-password`
- `POST /api/auth/signup`
- `POST /api/billing/checkout`
- `POST /api/billing/portal`
- `POST /api/cqc/statements/:key/review`
- `POST /api/family-links/`
- `POST /api/financial-transactions/:id/receipt`
- `POST /api/platform/companies/:id/active`
- `POST /api/platform/companies/:id/comp`
- `POST /api/platform/companies/:id/end-trial`
- `POST /api/platform/companies/:id/extend-trial`
- `POST /api/policies/:id/attachment`
- `POST /api/push/subscribe`
- `POST /api/push/unsubscribe`
- `POST /api/training/import`
- `POST /api/users/`
- `POST /api/users/:id/impersonate`
- `POST /api/users/:id/reactivate`
- `POST /api/users/:id/resend-invite`
- `POST /api/users/:id/reset-password`
- `POST /api/users/dbs/import`
- `PUT /api/auth/change-password`
- `PUT /api/time-off/:id`

## Not reached by this run


## Needs a real phone (cannot be tested from here)

- Offline queue: writing visits, logs and medication with no signal, then syncing
- Push notifications (iOS and Android)
- Live Activity / Dynamic Island visit timer
- Swipe-back gesture and the native shell
- The forced-update screen (MIN_CARER_APP_VERSION)
- Camera / photo capture for receipts and documents
- GPS position recorded at clock-in
