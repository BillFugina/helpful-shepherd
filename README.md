# Theatre Raleigh company management (demo)

A company management app for Theatre Raleigh: one record per contracted person
per production, replacing the personnel spreadsheet and Basecamp document
tracking. **This is a demo with made-up data only.** Real personal information
waits until the app moves to theater-owned accounts with fresh secrets (see the
build plan).

## Stack

Vite + React SPA, tRPC, TanStack Query and Form, Drizzle on Postgres (Neon in
the cloud), Better Auth with required two-factor, deployed as Vercel functions.

## What's here (foundation)

- **Sign-in with required two-factor.** Email and password, then an
  authenticator app (TOTP) with backup codes. No self sign-up: the seed script
  creates staff logins. The API returns no data until two-factor is on.
  Sign-in and two-factor attempts are rate limited.
- **Two roles:** Company Manager (admin) and Finance Manager.
- **Field-group permissions, default deny.** Every field belongs to a group
  (`shared/access.ts`); a role sees a group only through an explicit grant.
  The filter runs on the server for every record returned, so a hidden column
  never reaches the browser. DOB, travel IDs and tax and bank docs are masked
  and open only through **Reveal**, which is logged. The Company Manager edits
  grants on the Access screen; Travel ID and Tax and bank docs need a second
  confirmation, and the Company Manager's own grants are fixed.
- **Audit log.** Append-only (a database trigger refuses updates and deletes):
  sign-ins, reveals and grant changes so far, filterable by person. It records
  field names, never values.
- **Field encryption.** DOB, TSA/KTN and frequent-flyer numbers are encrypted
  with AES-256-GCM before they reach the database, with a key held only in an
  environment variable.
- **Fake seed data** and an installable web app shell (manifest and icon).

## What's here (roster)

- **Seasons and productions**, with rehearsal, tech, opening and closing dates
  (the database refuses dates out of order).
- **People and engagements.** A person is one record reused every season; an
  engagement is their deal on one production: role, contract type (Equity
  ITC, SDC, non-union), pay, agent and commission, weekly stipend, travel, car
  and housing, preferred arrival and departure, comps, notes and conflicts.
  A person can be on a production once.
- **Season dashboard.** Every production and its people, with each person's
  pipeline stage (Offer accepted through Departed), changeable in place.
- **Fast-entry form**, laid out in the order of the acceptance email. Search
  for a returning person and their profile and last agent fill in. One save
  writes the person, agent, deal and conflicts together, or none of it.
- **Agents**, with their agency and contact details.
- **Spreadsheet import.** Load a CSV export of the personnel sheet, say which
  column is which, preview, then import. Returning people match by email, or by
  name when there's no email. Nothing is saved while any row has a problem.
  `samples/personnel-demo.csv` is a made-up sheet to try it with.
- Every change goes through the field-group permissions (writing a field needs
  edit on its group) and lands in the audit log, one event per group touched,
  with field names and never values.

## What's here (arrivals)

- **Travel per engagement** (Travel and housing, from an engagement): flights
  typed in each airport's local time and stored as instants, and rental cars
  in Raleigh time. A flight that's rebooked loses its old live status.
- **Arrivals board** (`/arrivals`): who lands and leaves on one day, with live
  status, gate, baggage claim, car pickup, where they sleep tonight, Call and
  Text buttons, and Mark arrived. People expected that day with no flight
  logged are listed too. It refreshes every minute and works on a phone.
- **Simulated flight feed.** The demo's default: `server/flights/provider.ts`
  sits behind the same adapter as the real AeroDataBox feed (see below).
  What happens to a flight depends on the last digit of its number: 9
  cancelled, 7 late by 45 minutes, 4 late by 95, 3 gate change, 1 lands 12
  minutes early, anything else on time. Changes are logged as alerts.
- **Demo clock.** The demo season is in 2027, so the Company Manager can start
  a travel day at 6 AM and step it forward an hour at a time. Moving the clock
  clears what the feed said; the board fills in again for the new moment.
- **Housing** (`/housing`): places and rooms (floor, and a bathroom name; rooms
  with the same bathroom name share it), a four-week calendar of who sleeps
  where, and assignment from each person's travel page. A room can't be
  double-booked. Housing needs (own bathroom, ground floor) and travel that
  starts before or ends after a stay show as warnings, never blocks.
- Finance has no travel or housing access by default, matching the plan.
- Demo data: flights and cars for everyone the theater flies in, made-up places and
  rooms, stays for each production, and two housing needs
  that trip warnings in the second production. The first travel day is Jan 10,
  2027, with a delay, a gate change and an early landing.

With the simulated feed, the tracker runs when someone looks at the board,
throttled to once a minute per flight. Nothing polls in the background.

## What's here (housing)

- **Who still needs a room**: each person's nights come from their flights
  (when the role can see travel), else the dates they asked for, else the
  production's rehearsal start to the day after closing. Anyone whose deal
  includes housing shows as housed, missing nights (named), no room yet, or
  no dates to go on. The Housing page lists everyone on an open production who
  still needs something.
- **Housing plan** (`/housing/plan`): one production at a time, where each
  person stays with first night and move-out day, what's missing, and the
  warnings on their stays. Links straight to assigning a room.
- **Moving in and out**: the Housing page lists move-ins and move-outs in the
  four weeks shown, and marks a room that turns over the same day.
- **Editing**: places and rooms can be edited in place, and a stay can move to
  another room or other dates from the person's travel page.
- **Two field groups**: _Housing_ covers place and room names and who stays
  when; _Housing access_ covers the address, door code, how to get in and
  notes. A place's name is a label, not its address. Migration 0009 gives
  every role the same Housing level it already had for Housing access.
- **Claude connector**: a `housing_plan` tool and a housing block on the
  person card give place and room names and dates only. Housing access is
  never sent over the connector, and the guest demo never sees door codes or
  how to get in.
- Demo data adds a downtown hotel with two suites, leaves two people on the
  last production without a room, and starts one stay on the fourth
  production two nights late.

## What's here (documents)

- **A checklist per engagement** (Documents, on the engagement page): W-4,
  NC-4, I-9, W-9, Equity deferral, direct deposit and bank verification, as
  Missing, Received, Sent to Finance, Accepted by Finance or Not needed. Which
  forms each contract type needs is set on `/documents/settings`.
- **Upload links.** The Company Manager makes a private link for the forms
  still open and sends it themselves. The person opens `/upload/<token>` with
  no account and uploads a PDF or a photo (up to 3 MB; the server checks the
  bytes, not the name). Only a hash of the token is stored; the link expires
  (14 days by default), takes at most 20 uploads and can be turned off. The
  Company Manager can also upload a form by hand.
- **Encrypted files.** Each file and its name are encrypted with AES-256-GCM
  before they reach Postgres, bound to their document. Opening one needs Tax
  and bank docs and is logged; the guest demo and the Claude connector never
  get files.
- **Handoff to Finance.** Send to Finance puts a form in Finance's queue
  (`/documents`). Finance accepts it, and the app deletes its copy at once and
  keeps only the status and dates, or sends it back with a note the person
  sees on their link. A signed deal moves to Paperwork complete when every
  form is accepted or not needed.
- **Retention backstop.** Any file still held a set number of years after its
  production closes is deleted. It starts at 4 years (the IRS minimum for employment tax records), can be changed on the Documents settings page, and is marked as waiting
  for Finance to confirm. It runs when staff open a production's documents, at
  most once an hour, so it needs no scheduler.
- **Claude connector:** `missing_documents` reads one production's statuses.
- Demo data holds statuses only, never a file; opening a demo form gives a
  SAMPLE page. Any real upload closes the guest demo until the file is gone.

**Not yet:** emailing links, reminders and a daily digest need an email
service or Inngest. Files live in Postgres rather than Vercel Blob so no new
account is needed; swapping in Blob later is a contained change.

## Flight alerts and "arriving tomorrow" (Inngest)

Nothing polls. Inngest functions, served at `/api/inngest`, run only when
something happens:

- **Watch a booked flight** (`FLIGHT_FEED=aerodatabox` only). Saving or
  rebooking a flight starts a run that sleeps until 3 hours before take-off,
  then subscribes to the flight's number with AeroDataBox's Flight Alert Push
  API. Flights with the same number share one subscription. AeroDataBox posts
  each change to `/api/flight-push/<token>`, which checks the token, hands
  the push to Inngest and answers at once. The push is matched to the booked
  flight by number, route and scheduled departure (the subscription is by
  number only), written to the board, and emailed to the Company Manager: a
  delay, a gate change, a cancellation or a landing. A landing or
  cancellation removes the subscription; if neither arrives, it's removed 6
  hours after the latest known arrival. Removing the flight removes it too.
- **Catch-up** (`FLIGHT_FEED=aerodatabox` only), daily at 6 PM: starts a
  watch for any flight in the next 48 hours that has none, such as flights
  saved before the real feed was turned on. After turning the feed on, send
  the `app/flights.catch-up` event once from the Inngest dashboard to run it
  right away.
- **Alert emails with the simulated feed.** The board logs changes when it's
  opened, and sends one event to email them. Changes more than six hours old
  (in the feed's time) are marked done without an email.
- **Arriving tomorrow** at 6 PM: one email per production with anyone
  landing the next day (the feed's next day, so it follows the demo clock):
  their flight in, car pickup, and the place and room name where they sleep.
  Never an address, door code or how to get in, and no phone numbers or
  booking codes in any email. A production gets one summary per day, even if
  the job runs twice. This, the catch-up and the credit check are the only
  scheduled runs: once a day each.
- **Credits.** Each flight in a push costs one AeroDataBox credit, and at
  zero AeroDataBox sends nothing. Credits are bought with API units from the
  AeroDataBox plan (1 credit = 1 unit). The app tops them up on its own: when
  the balance is below `AERODATABOX_TOP_UP_BELOW` (default 100) it adds
  `AERODATABOX_TOP_UP_AMOUNT` (default 500), at most
  `AERODATABOX_TOP_UP_MONTHLY_MAX` (default 10,000) a month, theatre time.
  0 for the amount or the cap turns it off. It checks daily at 7 AM, before a
  booked flight is watched, when a staff test starts, and when a push shows
  the balance is low. Each automatic top-up is in the audit log. If the
  balance is still under 25 afterwards, Company Managers get one warning a
  day. Staff can also top up by hand (50, 100 or 500 credits) on the Arrivals
  page, where the balance is shown.

Emails go to Company Manager logins that have finished two-factor setup,
through the same email settings as reminders, so in allowlist mode only
listed addresses get them and demo addresses never do. The guest demo never
runs the tracker or sends anything, and the audit log records counts only.

Without `INNGEST_SIGNING_KEY` the endpoint is a 404 and nothing is scheduled.
To turn it on, install the Inngest integration on the Vercel project (it sets
`INNGEST_SIGNING_KEY` and `INNGEST_EVENT_KEY`), redeploy, and sync the app in
Inngest at `https://<your domain>/api/inngest`. Locally, set `INNGEST_DEV=1`
and run `npx inngest-cli@latest dev -u http://localhost:3001/api/inngest`.

### Live flight test (AeroDataBox)

With `AERODATABOX_API_KEY` set (from AeroDataBox directly, sent as
`X-Api-Key`) and Inngest on, Company Managers see **Watch a real flight (test)** at the
bottom of the Arrivals page. Enter any real flight number flying in the next
few hours: the app subscribes right away, lists each update as it arrives
(flight data only), and emails the person who started it when the status
changes. A test ends when the flight lands or is cancelled, after 12 hours,
or on Stop. At most two run at once. It doesn't touch the demo people or the
board, so the demo can stay on the simulated feed.

AeroDataBox can only reach a public address, so pushes work on the
production domain, not on previews (those need a Vercel sign-in).

A flight test also sends a phone alert to the starter's devices, when phone
alerts are on for them (below).

## Phone alerts (Web Push)

The same flight changes that go out by email also show up as phone
notifications for Company Managers who turn them on, per device, at
**Alerts** (`/settings/alerts`). It's free: the browsers' own push services
(Apple, Google, Mozilla, Microsoft) deliver them, signed with this app's
VAPID keys, through the `web-push` package.

- **iPhone and iPad** (iOS 16.4 or later) only allow web alerts for an app
  opened from the Home Screen: in Safari, Share, then Add to Home Screen.
  The Home Screen app keeps its own sign-in, so sign in again there (with
  two-factor), then turn alerts on. The Alerts page walks through it.
  Android, Chrome, Edge, Firefox and desktop Safari work in the browser.
- **The service worker** (`public/sw.js`) only shows alerts and opens the
  Arrivals board when one is tapped. It caches nothing. Messages use the
  Declarative Web Push shape (`web_push: 8030`), so newer Safari can show
  them without the script.
- **Devices** live in `push_subscription` (login, device name, the push
  service's address and keys). A device is removed when its push service
  says it's gone (404 or 410), after 5 failed sends in a row, when turned off
  on the Alerts page, and when its login signs out on it. Opening the app
  quietly refreshes a device's keys if the browser changed them, but never
  turns alerts on by itself.
- **Sending.** The push is its own Inngest step after the email step, with
  the same changes, so a push that fails never resends an email and a retry
  never repeats a push. Alerts say who, which flight and what changed: no
  contact details or booking codes. The audit log records counts only.
- **Who can get them.** Company Manager logins with two-factor on that can
  see travel. The guest demo and demo logins (example.com and other reserved
  domains) can never turn them on or receive one. Subscriptions must point at
  a known push service, so nobody can make the server call other addresses.

Settings (Vercel, Production):

- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`: make them once with
  `npx web-push generate-vapid-keys` and keep the private one secret.
  Changing them means every device has to turn alerts on again.
- `VAPID_SUBJECT`: who runs the server, for the push services, as an https
  URL or `mailto:`. Defaults to the app's address.
- `PUSH_DELIVERY`: `off` (default), `allowlist` (only logins in
  `PUSH_ALLOWLIST`) or `live` (every Company Manager who turned them on).
- `PUSH_ALLOWLIST`: comma-separated login emails for allowlist mode.

**Not yet:** offline Arrivals (caching the board on the phone needs care to
clear it on sign-out).

## Guest demo

Anyone can look around the whole app without an account: **Try the demo** on
the sign-in page, or the `/demo` link, signs them in as a shared read-only
guest.

- **No password, no second factor**, a two-hour session that isn't extended.
  Staff logins are unchanged and still need two-factor.
- **Read-only on the server.** Every change is refused (`DEMO_READ_ONLY`), the
  connector refuses the guest, and the guest can't list sessions, edit the
  account or turn on two-factor.
- **Fixed, view-only access** (`GUEST_GRANTS` in `shared/access.ts`): never
  dates of birth, travel IDs, tax or bank details, door codes, access notes or
  contract PDF downloads or uploaded forms (it sees the checklist's statuses),
  and no admin screens.
- **Own demo clock.** Each guest moves time on the Arrivals board without
  changing it for anyone else; their board replays the simulated feed in memory.
- **Guided tour.** A one-minute walkthrough opens the first time a guest lands
  in a tab: eight stops (season, arrivals, housing, a filled Equity contract,
  paperwork, reminders, and what's behind the staff login), each pointing at the
  part of the page it describes. It's a small panel, not a modal: Back, Next,
  Skip, the close button or Esc, and **Take the tour** in the banner reopens it.
  Steps live in `shared/tour.ts`, targets are `data-tour` attributes, and staff
  logins never see it.
- **Free-tier guardrails:** 5 starts a minute per visitor, at most 1000 live
  guest sessions, expired ones cleaned up, and guest sign-ins kept out of the
  audit log. Set `DEMO_GUEST=off` to turn it off.

## Emailing contracts

From a draft contract, **Email contract** sends the filled PDF to the person,
copying their agent (a box, on by default, when the deal has an agent with an
address), with replies going to the Company Manager who sent it. It's refused
while a required field is blank or the person has no address. The contract is
marked sent and the deal moves to Contract sent only once the email service
takes the email, in the same transaction, so a failed send leaves a draft; a
retry of the same email carries the same idempotency key, so Resend sends it
once. The digest booking for an unsigned contract happens just as it does for
Mark sent. Signed copies come back by reply and are marked signed by hand.

It uses the same email settings as reminders: when email is off, or the
person's address isn't allowed, nothing is written and the app hands back the
email to send by hand (Mark sent is still there for that). An agent whose
address isn't allowed is left off the copy and the page says so. The log
records who it went to by kind (person, agent), never the address.

## Reminder emails

The Company Manager can email a reminder to one person or everyone on a
production with missing forms. Each reminder names the forms still needed
(missing, or sent back by Finance) and carries a fresh upload link.

Nothing is sent unless `RESEND_API_KEY` and `EMAIL_FROM` are set and
`EMAIL_DELIVERY` is `allowlist` or `live`. Until then the app shows the email
for her to copy. Demo people and reserved domains like example.com never get
mail, the guest and the connector can't send, and the audit log records what
was asked for without the address or the link.

## Setting a password

A staff login with no password yet, or a forgotten one, gets a link by email: "Set your password" on the sign-in page. The link goes only to the login's own address, works once, for an hour, and only its hash is stored (in the auth verification table). A login gets at most one such email every ten minutes, and the form says the same thing whether or not the address has a login. Setting the password signs that login out everywhere, disconnects its connected apps (Claude), and leaves two-factor alone: an account with it still needs its code, and one without is sent to set it up first. Nobody can create a login this way, and the guest demo and the Claude connector can't use it.

It goes out through the same email settings as reminders, so in allowlist mode the address must be on `EMAIL_ALLOWLIST`.

## Data export

**Export** (Company Manager only, with two-factor) downloads one ZIP with
everything the theater keeps here, so it owns its data if it moves on (PRD,
Security and privacy). Inside: `README.txt` describing every table and
column, `data.json` with all rows, one CSV per table in `csv/` (UTF-8 with a
BOM so Excel opens it; cells that would start a formula get a leading
apostrophe, with the raw value in `data.json`), and the blank contract
templates as PDFs.

By default the masked groups (date of birth, home address, TSA/KTN, frequent
flyer) and held tax and bank forms are left out entirely. Ticking **Include
sensitive details**, and confirming a second time, adds them decrypted, with
held forms under `forms/`. Every export writes one audit event, and a
sensitive one also writes an event against each person whose masked details
or forms went into the file.

Passwords, sessions, two-factor secrets, connected-app tokens, upload link
tokens, phone-alert device keys, flight-tracker subscriptions and the pasted
text behind Claude's drafts are never exported. The guest demo, the Claude
connector and Finance can't export. The file comes back through one Vercel
function, so it stays under about 3 MB: tables come first, files that don't
fit are left out and listed in its README (to open from the app), and if the
records alone outgrow that, data.json goes and then the oldest audit log
entries, each noted in the README. It's built in one read-only snapshot, on
request, with no background job.

## Local setup

```sh
npm install
cp .env.example .env   # fill in DATABASE_URL, BETTER_AUTH_SECRET, FIELD_ENCRYPTION_KEY
npm run db:migrate
npm run db:seed        # demo logins and a made-up 2027 season; prints the password if SEED_DEMO_PASSWORD isn't set
npm run dev            # http://localhost:5173
```

Demo logins: `company.manager@example.com` and `finance@example.com` (change
with `SEED_CM_EMAIL` and `SEED_FINANCE_EMAIL`). Each sets up two-factor on
first sign-in.

## Production mode

One codebase runs two ways. `APP_MODE=demo` (the default) is the public demo
above. `APP_MODE=production` is for real use, and turns every demo feature off:

- No guest sign-in, no Try the demo, no `/demo`, no guided tour, no demo banner.
- No simulated flights and no demo clock. With `FLIGHT_FEED=aerodatabox`
  flights get live status; without it they show their booked times. The staff
  live flight test is demo-only; the Company Manager sees the credit balance
  instead.
- `npm run db:seed` refuses, so no demo logins with a known password can land
  in a real database. It also refuses on any database that was ever marked
  production or already holds real data.
- Any `APP_MODE` value other than `demo` counts as production, so a typo fails
  closed. `/api/health` reports the mode.

A production deployment needs its own Neon database, its own
`BETTER_AUTH_SECRET` and `FIELD_ENCRYPTION_KEY`, its own Inngest environment
(both deployments use the app id `helpful-shepherd`), its own web push keys,
and no preview deployments pointed at its database.

The first login is made from a terminal with the production deployment's
settings (`APP_MODE=production`, `DATABASE_URL`, `BETTER_AUTH_SECRET`,
`BETTER_AUTH_URL`), for example in a `.env` pulled from that Vercel project:

```sh
npm run staff:add -- --email someone@example.org --name "Their Name" --role company_manager
```

It refuses a database with demo data in it, marks the database as production
(in the audit log, which can't be edited), creates the login with no password,
and prints a one-time set-password link that works for an hour. Opening it
sets the password; the first sign-in then sets up two-factor. Run it again for
another login (`--role finance_manager`), or for a fresh link.

## Checks

```sh
npm run lint && npm run format:check && npm run typecheck
npm test               # database tests run when DATABASE_URL points at a migrated, disposable database
npm run build
```

CI runs all of these against a throwaway Postgres, plus a check that the schema
matches the committed migrations.
