# Swasthya HMS

Software for clinics and small to middle-sized hospitals in India: appointments and queue, doctor's notes and prescriptions, laboratory, pharmacy, billing with GST, wards, emergency, operation theatre, insurance claims, health cards, staff duty, a staff phone app and a patient phone app. Several hospitals can use one installation; each sees only its own data.

> **Before you use it with real patients**, read [docs/GO-LIVE.md](docs/GO-LIVE.md) and [Known limits](#known-limits). No hospital has run on it for a month yet, and nobody outside the project has examined it.

| Read this | For |
|---|---|
| [docs/GO-LIVE.md](docs/GO-LIVE.md) | The owner: every step from hosting to the first week |
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | Staff: how to do the daily work at each desk |
| [docs/OFFLINE.md](docs/OFFLINE.md) | How work goes on through an internet cut, and what lies on the computer |
| [docs/DEMO.md](docs/DEMO.md) | Showing it with a made-up hospital |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/OPERATIONS.md](docs/OPERATIONS.md) | Whoever runs the server |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md), [docs/legal-templates](docs/legal-templates) | Laws, data, limits of the safety checks; drafts for your lawyer |
| [docs/SECURITY.md](docs/SECURITY.md) | Reporting a security problem |

- [Quick start on your own computer](#quick-start-on-your-own-computer)
- [Commands](#commands) · [Tests](#tests) · [How it is built](#how-it-is-built)
- [What it does](#what-it-does) · [What needs an account or a server of your own](#what-needs-an-account-or-a-server-of-your-own)
- [Settings](#settings) · [Known limits](#known-limits)

## Quick start on your own computer

You need, on Linux, macOS or Windows, and an internet connection for the first installation (packages, and Prisma's database program):

| | Version | Get it |
|---|---|---|
| Node.js | 22 or newer | [nodejs.org](https://nodejs.org/) |
| pnpm | 12 | `npm install --global pnpm@12.10.0` |
| PostgreSQL | 16 or newer, server and `psql` | Ubuntu: `sudo apt install postgresql`. macOS: `brew install postgresql@16`, then start it as it says. Windows: the installer from [postgresql.org](https://www.postgresql.org/download/), then add its `bin` folder to the PATH |

Instead of a PostgreSQL server you can use Docker: `docker run --name hms-db -e POSTGRES_PASSWORD=postgres -p 5432:5432 -d postgres:16`. The `psql` program is still needed on your computer.

**1. Get the code**

```sh
git clone <address of this repository> hms
cd hms
pnpm install
```

**2. Make the database.** `db:bootstrap` signs in as PostgreSQL's administrator, makes three database users and an empty database, and writes the settings files with new passwords.

Linux and macOS:

```sh
export PGHOST=localhost PGUSER=postgres PGPASSWORD=<the password of the postgres user>
pnpm db:bootstrap
```

Windows (PowerShell):

```powershell
$env:PGHOST="localhost"; $env:PGUSER="postgres"; $env:PGPASSWORD="<the password you gave the installer>"
pnpm db:bootstrap
```

On Ubuntu the `postgres` user has no password at first: `sudo -u postgres psql -c '\password'`. With Homebrew your own user is the administrator: leave the first line out.

**3. Fill it and start**

```sh
pnpm db:generate            # the database client
pnpm db:migrate:deploy      # all tables
pnpm db:seed:demo           # a made-up hospital; two to four minutes; prints the sign-ins once
pnpm dev                    # everything, until you press Ctrl C
```

Open <http://localhost:5173> and sign in with one of the printed names, for example `owner@demo.invalid`.

**The operator console** (for whoever runs several hospitals) is at <http://localhost:5174>. Make its first user:

```sh
PLATFORM_ADMIN_EMAIL=you@example.org pnpm db:seed
```

In PowerShell: `$env:PLATFORM_ADMIN_EMAIL="you@example.org"; pnpm db:seed`. The password is printed once, and the second step at sign-in needs an authenticator app.

**A hospital of your own** instead of the made-up one: <http://localhost:5173/signup>. It asks for a code sent to your phone. To see the code on a development computer, put `AUTH_DEV_CODES=true` into `apps/api/.env` and start again.

**The phone apps:** `pnpm mobile:staff` or `pnpm mobile:patient`, then press `w` for the browser, or scan the code with Expo Go. On a real phone set `EXPO_PUBLIC_API_URL` to your computer's address in the same network, for example `http://192.168.1.20:4000`.

**If something does not start**

| You see | Do |
|---|---|
| `psql could not be started` | PostgreSQL's `bin` folder is not on the PATH |
| `password authentication failed for user "hms_app"` | The users were made earlier with other passwords. Use the old `packages/db/.env`, or on an empty computer drop the users and start again |
| `Port 4000 / 5173 / 5174 is in use` | Something else runs there. The web pages expect the API on 4000 |
| The API names a setting and stops | It checks them all at the start. See [Settings](#settings) |

## Commands

| | |
|---|---|
| `pnpm dev` | API on 4000, hospital screens on 5173, operator console on 5174, and the worker |
| `pnpm verify` | Everything that is checked on each change: database, settings, licences, types, lint, tests, builds, known weaknesses. One run shows all failures |
| `pnpm build` | Production files. Then `pnpm start:api` and `pnpm start:worker`; the web pages are in `apps/web-*/dist` |
| `pnpm typecheck`, `pnpm lint` | Only that |
| `pnpm db:migrate:deploy` | Applies database changes that are missing |
| `pnpm db:migrate:new <name>` | A new change: edit `packages/db/prisma/schema.prisma`, run this, read and correct the SQL, then `pnpm db:migrate:dev` |
| `pnpm db:check` | Every hospital table is separated by the database, and the database is what the schema says |
| `pnpm db:seed:demo`, `pnpm db:reset:demo` | Loads the made-up hospital; removes it, and only it |
| `pnpm db:seed` | Makes or changes the first operator |
| `pnpm test:e2e` | Builds the web screens and walks through them in a browser |
| `pnpm --filter @hms/notifications templates` | Prints every text message, for DLT registration and for approval by Meta |
| `pnpm notices` | Writes the list of other people's packages and their licences |
| `node scripts/audit.mjs` | Known weaknesses in the packages we ship |

## Tests

`pnpm test` runs the API tests side by side, each lane on its own throwaway database, then the tests of the packages and phone apps. It needs the database of the quick start. `pnpm test ipd money` runs only the files with those words in their names; `TEST_LANES=2 pnpm test` uses less of the computer.

- `apps/api/tests`: the API against a real PostgreSQL, in the same database role as in production. `upgrade.test.ts` takes a hospital with data through every database change since the first release. `permissions-matrix.test.ts` and `scope-sweep.test.ts` go through every route. `modules.test.ts` checks that each plan names only modules that exist and that a module which is off is refused by the server.
- `packages/*/src`: calculations (GST, safety checks, passwords, times).
- `apps/mobile-*`, `packages/mobile-core`: what the phone apps do without a network. `pnpm --filter @hms/mobile-staff test` runs one.
- `infra/backup`: `node --test infra/backup/backup.test.mjs`.

- `apps/web-admin/tests`: calculations of the screens, `pnpm --filter @hms/web-admin test`.
- `tests/e2e`: twelve journeys through the real screens in a browser, from sign-up to an unpaid invoice, with an accessibility check of every screen they pass. `pnpm test:e2e`, or `pnpm test:e2e doctor` for one. It needs a Chromium: `E2E_CHROMIUM=/path/to/chromium` uses the one you have.

## How it is built

TypeScript everywhere, in one repository (pnpm and Turborepo).

| Folder | What |
|---|---|
| `apps/api` | The server: Fastify, one file for each area in `src/routes` |
| `apps/lab-gateway` | A small program for a computer in the laboratory: takes results from analysers and passes them on |
| `apps/worker` | Work in the background: messages, reminders, invoices, reports, reminding of critical results |
| `apps/web-admin` | The hospital's screens: React, Vite, Tailwind |
| `apps/web-platform` | The operator console |
| `apps/mobile-staff`, `apps/mobile-patient` | Phone apps: Expo |
| `packages/db` | Database schema, changes, the client that keeps hospitals apart |
| `packages/auth`, `packages/billing-core`, `packages/clinical-safety` | Roles and passwords; plans, GST, payment gateway; checks on prescriptions |
| `packages/notifications`, `packages/ops`, `packages/contracts` | Messages; logs, health and settings checks; the shape of every request |
| `packages/ui-web`, `packages/ui-native`, `packages/mobile-core` | Shared parts of screens and phone apps |
| `infra` | Docker, web server, backups, monitoring |

**Rules that keep hospitals apart**

- Every table in the schema `hms` carries `tenant_id` and a row-level policy that the server cannot switch off. `pnpm db:check` fails without it.
- The API signs in to the database as `hms_app`, which can neither change tables nor pass the policy, and runs every request inside `withTenant(db, tenantId, …)`.
- Database changes run as `hms_migrator`. Its password is never given to the API or the worker.
- A database change is a new SQL file. One that was released is never edited.

**Rules for money**

- Amounts are whole paise. Payments, refunds, stock movements and day closings are only ever added.
- What is due on a bill = total − credits − paid.
- A stay has one final bill. What a department noted and nobody billed is listed under Billing, "Care given, not billed".
- A request that changes something may carry an `Idempotency-Key`. Sent again with the same key within 7 days, it gives the first answer and changes nothing.

## What it does

- **Front desk.** Booking into real free times, walk-ins, check-in by scanning a slip, card or wristband, queue, patient records with search, joining double records.
- **Waiting room.** Any TV with a browser joins with the short code that it shows, and can be ended from the page Waiting-room screens. It shows token numbers, and names only if the hospital decides so.
- **Doctor.** History beside the notes, readings over time, prescription with allergy and same-ingredient checks before signing, a PDF with a code that shows it is genuine, laboratory orders. A signed note is never overwritten: a correction is a new version with a reason, and the earlier one stays readable.
- **Laboratory.** Samples with labels, results with ranges and critical limits, alerts until someone answers, second person to release, corrected reports with both versions kept. Quality control: control materials with their mean and SD, Levey-Jennings charts, the Westgard rules, what was done about a failure, and the month on paper; the hospital decides whether a failed control holds a report back.
- **Pharmacy.** Counter with scanner, first-expiry-first-out, purchases, returns, transfers, credit, shifts, Schedule H1 register, GST bills. A bill put on hold stays on the server for a day and can be finished at any counter of the branch.
- **Wards.** Beds, observations with the NEWS2 early-warning score, an alert that stays until someone writes what was done and goes on to more people when nobody answers, medicine chart with every dose, fluids, handover between shifts, rounds, discharge checklist and summary.
- **Emergency.** A board with the sickest first, five levels with a time limit each, a treatment log, patients without a name.
- **Theatre.** A list without double bookings, and a safety checklist in three parts, signed before the operation can go on.
- **Money.** Price list, bills, credit notes, deposits, refunds, discounts with approval, packages, day closing, GST summary, insurance claims followed by hand, companies' monthly statements.
- **Management.** Roles, personal exceptions, rules, branches, audit trail, reports, spreadsheets, attendance, leave, roster, doctors' shares, tasks, feedback. **Overview** shows the month on one page and prints it as a summary.
- **Phone apps.** Staff: queue, check-in, readings, orders. Patient: booking, queue number, prescriptions, released reports, bills, and deleting the app account.
- **Print.** Names, allergies and instructions in English, Hindi and Marathi, Tamil, Telugu, Kannada, Malayalam, Bengali, Gujarati, Punjabi (Gurmukhi) and Odia. In another script the paper says that it could not be printed. The screens of the staff are in English.
- **Operator console.** Hospitals, plans and switches, offers (a lower price for a time), invoices to hospitals, system health, logs, announcements. An operator gives a reason before looking at a hospital's activity, and the hospital sees it.

**Optional modules.** In no plan and off for every hospital until the operator switches one on for it; a hospital without them sees nothing of them. Switched off again, what was recorded stays readable. The daily use is in [docs/USER-GUIDE.md](docs/USER-GUIDE.md#optional-modules), the limits in [docs/COMPLIANCE.md](docs/COMPLIANCE.md#optional-modules).

| Module | What it does | Before anyone uses it |
|---|---|---|
| Blood bank | Donors, testing, quarantine, cross-match, issue, two-person bedside check, reactions, registers | The blood bank's own medical officer approves the rules |
| Diet | Diet orders, nothing by mouth, the kitchen's round | Your dietitian enters diets and meal times |
| Ambulance | Calls, vehicles, drivers, papers, telling the emergency board ahead, charges | Your vehicles and prices |
| Payroll | Salaries, days from attendance and nights, provident fund, ESI, tax, a second person's approval, payslips, bank sheet | An accountant confirms every rate |
| Equipment | Register, papers, faults and downtime, maintenance and calibration dates, device incidents, condemning | Your list of machines |
| Sterile supply | Sets, steriliser loads, indicators, recall, implants with their lot | Your infection control team sets the shelf lives |
| Biomedical waste | Daily register by colour, hand-over, accidents, figures for the yearly report | Your authorisation and facility |
| Radiology | Orders, slots, reports in versions, critical findings, Form F particulars, images and an archive (PACS) | Price list, rooms, and the ultrasound registration |
| Medical records | Coded diagnoses, case files after discharge, medico-legal cases, births, deaths, copies, statistics | A code list, and who may see what |
| Intensive care | Board of the beds, hourly chart, infusions, lines and breathing support, limits and alerts, checklists, daily goals, SOFA score, readings from monitors and ventilators | An intensivist confirms the limits and settings. **Never tried with a real monitor or ventilator** |
| Laboratory analysers | Results sent by the machines themselves (HL7 v2 or ASTM) through a small gateway in the laboratory, matched by the label on the tube, for a technician to accept | Each machine's codes and units, set by the laboratory. **Never tried with a real analyser** |
| Quality and incidents | Incident reports by anybody on the staff, also without a name, with causes, actions as tasks, and closing by somebody else; 13 indicators worked out from the hospital's own records with the list behind each; policies with versions and who has read them; audits and committee notes | Who may read reports. **It helps to collect evidence. It holds no text of an accreditation standard and gives no accreditation** |
| ABDM link | ABHA, sharing records with consent, records from other hospitals | Registration with the National Health Authority. **Never run against the real gateway** |

**Plans** (`packages/billing-core`). Pay per patient, Starter and Unlimited name the modules a hospital gets, and the operator can switch any module on or off for one hospital. The server refuses a module that is off, not only the menu. An unpaid hospital can always read its records, finish the care of its patients and take emergencies; new planned work waits.

## What needs an account or a server of your own

Off until you set it up. The screens say so where it matters.

| | Needs | Without it |
|---|---|---|
| Text messages | Gupshup account and DLT registration, or a gateway of your own | No reminders; patients cannot sign in to the app by phone |
| WhatsApp messages | WhatsApp Business account with Meta, a number, and approved texts | Everything goes by SMS |
| WhatsApp | A gateway of your own that speaks to WhatsApp | Not available |
| Email | An SMTP server | Invitations and password links are handed over on the screen |
| Online payment | Razorpay account | Cash, UPI at the desk by QR code, card machine |
| Video visits | Your own Jitsi server, named in `TELE_BASE_URL` | No new video visits. One that is booked already is done by phone, and the note is written as usual |
| Reminders of ward alerts and critical results | The worker, `pnpm start:worker`, running all the time | The alert stands on the screens, but nobody is reminded and it goes to nobody else |
| Phone notifications | expo.dev project, `PUSH_PROVIDER=expo` | The apps show news when they are opened |

**GST.** Enter the GSTIN in the hospital profile, and decide the GST category of every item in the price list and of every medicine before the first bill. "Not decided" adds no GST.

## Settings

The files to copy, with an explanation of each line: `apps/api/.env.example`, `apps/worker/.env.example`, `packages/db/.env.example`; with Docker only `infra/compose/.env.example`. The API and the worker check them when they start and name everything that is missing or unsafe. `pnpm check:env` checks that no setting is missing in this table.

**P** = needed in production.

| Setting | Read by | What it is |
|---|---|---|
| `DATABASE_URL` **P** | API, worker | The database, as the user `hms_app` |
| `DATABASE_DIRECT_URL` | API, worker | The same without PgBouncer, if you use it |
| `JWT_SECRET` **P** | API | 32 or more random characters; the same on every API server |
| `PORT`, `HOST` | API | Default 4000 on all addresses |
| `CORS_ORIGINS` **P** | API | The addresses that staff and operators open, with commas |
| `PUBLIC_WEB_URL` **P** | API, worker | Where staff open the program; used in links and codes |
| `TRUST_PROXY` **P** | API | How many proxies stand in front, usually 1; `false` when none |
| `AUTH_DEV_CODES` | API | `true` shows sign-in codes in the answer. Development only; refused in production |
| `API_BODY_LIMIT`, `SHUTDOWN_DELAY_MS` | API | Largest request; how long to go on answering after a stop signal |
| `DOCUMENTS_KEY` **P**, `DOCUMENTS_KEYS` | API | Key for patients' files, 64 hex characters. **Lose it and the files are lost.** The second is for changing the key |
| `DOCUMENTS_STORE`, `DOCUMENTS_DIR` | API | `disk` (default) or `s3`; the folder |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_VIRTUAL_HOST` | API | The bucket, with `s3` |
| `REDIS_URL` | API | Optional: counts requests there instead of in PostgreSQL |
| `MESSAGING_PROVIDER` **P** | API, worker | `console` (prints, development only), `gupshup` or `webhook` |
| `MESSAGING_WEBHOOK_URL`, `MESSAGING_WEBHOOK_TOKEN`, `MESSAGING_EMAIL` | API, worker | Your own gateway; the last says that it takes email too |
| `GUPSHUP_USER_ID`, `GUPSHUP_PASSWORD`, `GUPSHUP_URL`, `SMS_SENDER_ID`, `SMS_DLT_ENTITY_ID`, `SMS_DLT_TEMPLATES` | API, worker | SMS through Gupshup with your DLT numbers |
| `MESSAGE_REPORTS_TOKEN` | API | Secret in the address for delivery reports |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_API_VERSION`, `WHATSAPP_API_URL` | API, worker | WhatsApp through Meta's Cloud API, on top of SMS. Off until the first two are set; the last is only for tests |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | API | Proves that a delivery report is Meta's. Webhook address: `/webhooks/messages/whatsapp` |
| `SMTP_URL`, `SMTP_FROM` | API, worker | Email |
| `PUSH_PROVIDER`, `EXPO_ACCESS_TOKEN` | API, worker | `expo` switches phone notifications on |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | API | Online payment; all three or none. Webhook address: `/webhooks/razorpay` |
| `ABDM_PUBLIC_URL`, `ABDM_SANDBOX_TOKEN_ISSUER`, `ABDM_SANDBOX_TOKEN_CALLER`, `ABDM_SANDBOX_JWKS_URL`, `ABDM_PRODUCTION_TOKEN_ISSUER`, `ABDM_PRODUCTION_TOKEN_CALLER`, `ABDM_PRODUCTION_JWKS_URL`, `ABDM_CONSENT_SIGNATURE` | API | Where ABDM reaches this server and how to know its messages. Without them no hospital can go live. Each hospital's own client ID and secret are entered in Settings |
| `IMAGING_MAX_FILE_MB` | API | Largest scan image, 512 unless set |
| `PACS_ALLOWED_HOSTS` | API | Image archives inside your own network that this server may reach, such as `pacs.local:8042`. Empty: only public https addresses |
| `TELE_BASE_URL`, `TELE_JWT_APP_ID`, `TELE_JWT_SECRET` | API | Your Jitsi server and the key that signs its links |
| `LOG_LEVEL`, `METRICS_PORT`, `METRICS_HOST`, `METRICS_TOKEN`, `HMS_VERSION` | API, worker | Logs, numbers for monitoring, the version shown |
| `WORKER_CONCURRENCY` | worker | How many hospitals at the same time |
| `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `DB_LOCK_TIMEOUT_MS`, `DB_TRANSACTION_MS`, `DB_TRANSACTION_WAIT_MS`, `DB_IDLE_TRANSACTION_MS`, `DB_CONNECT_TIMEOUT_MS`, `DB_CONNECTION_LIFETIME_S`, `DB_IDLE_CLIENT_MS` | API, worker | Database connections of one process |
| `ALLOW_DEMO`, `DEMO_PASSWORD` | demonstration | `yes` allows the made-up hospital on a production server that is only for showing; one password for everybody |
| `MIGRATOR_DATABASE_URL`, `SHADOW_DATABASE_URL` | `packages/db` | The owner of the tables; a scratch database for new changes |
| `PLATFORM_ADMIN_EMAIL`, `PLATFORM_ADMIN_PHONE`, `PLATFORM_ADMIN_NAME`, `PLATFORM_ADMIN_PASSWORD`, `PLATFORM_ADMIN_RESET_SECOND_STEP` | `pnpm db:seed` | The first operator. Without a password one is made and printed; `true` in the last lets an operator set up the second step again |
| `BACKUP_KEY` **P**, `BACKUP_KEY_FILE`, `BACKUP_DATABASE_URL`, `BACKUP_DIR`, `BACKUP_WORK_DIR`, `BACKUP_AT`, `BACKUP_KEEP_DAYS`, `BACKUP_KEEP_WEEKS`, `BACKUP_KEEP_MONTHS`, `BACKUP_COPY_COMMAND` | backup | Key, place, time and how long to keep. **Without the key no backup can be opened** |
| `RESTORE_DATABASE_URL`, `RESTORE_JOBS` | restore | Where to restore; how many at once |
| `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_EAS_PROJECT_ID`, `APP_LINK_HOST` | building the phone apps | The server's https address, needed; the project for notifications; the web address whose links open the app |
| `TEST_LANES`, `SHARD`, `VOLUME_SCALE`, `VOLUME_CLINICS`, `VOLUME_LOGINS`, `SEED_REMOTE_IS_NOT_PRODUCTION`, `LOAD_REMOTE_IS_NOT_PRODUCTION` | tests and measuring | See the first lines of each program |

Only for Docker (`infra/compose/.env`): `ADMIN_HOST`, `OPERATOR_HOST`, `TLS_MODE`, `POSTGRES_PASSWORD`, `MIGRATOR_DB_PASSWORD`, `APP_DB_PASSWORD`, `BACKUP_DB_PASSWORD`, `BACKUP_FOLDER`, `TELE_ORIGIN`, `OPERATOR_EMAIL`, `OPERATOR_PHONE`, `GRAFANA_PASSWORD`, `API_DB_POOL_MAX`, `REGISTRY`, `POSTGRES_IMAGE`, `CADDY_IMAGE`, `PROMETHEUS_IMAGE`, `GRAFANA_IMAGE`.

## Known limits

- **Safety checks** cover recorded allergies, the same ingredient twice, and pairs of medicines that your own clinicians enter. There is no interaction database and no check of doses, age, pregnancy or kidneys. Rules, ranges and critical limits need a clinician's review ([docs/COMPLIANCE.md](docs/COMPLIANCE.md)).
- **ABDM:** the link is written from the published specification and tested against a stand-in. It has never spoken to the real gateway, sandbox included. It stays off until a hospital's own credentials have answered. Open points: `apps/api/src/abdm/SPEC.md`.
- **Radiology:** the picture viewer is for a look, not for a diagnosis, and shows no JPEG 2000, JPEG-LS or lossless JPEG pictures. The worklist is JSON: a bridge has to turn it into what the machines ask for. No archive or machine of a real maker was connected.
- **Intensive care:** readings from bedside devices (JSON or HL7 version 2, through a gateway) were tested with made-up messages, not with real equipment. The SOFA score is the one of 1996, for adults only. It replaces neither the monitor nor its alarms.
- **Diagnosis codes:** a short list of common ICD-10-CM diagnoses comes with it. A full list has to be loaded by the hospital under its own licence.
- **Payroll** files nothing: provident fund, ESI and tax returns are made elsewhere from its figures.
- **Not in this version:** e-invoices, claims sent to insurers or government schemes electronically (NHCX is not connected), single sign-on, reading handwriting from scans.
- **Without a network** the staff app keeps some entries until later. On the web, computers that were made ready go on with arrivals, vitals and medicine sales ([docs/OFFLINE.md](docs/OFFLINE.md)); everything else needs the connection. Tried in a test browser with its network cut, never in a hospital, nor with a real receipt printer.
- **Tried only with stand-ins or on paper:** Razorpay, Gupshup, WhatsApp, the file for Tally, phone notifications, Jitsi with signed links, app stores, and most printers and scanners.
- **Languages:** the screens are in English; messages to patients in English and Hindi.

## Licence

The owner has not chosen a licence yet. Until then all rights are reserved: ask before you copy or use this code. Packages of others and their licences: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
