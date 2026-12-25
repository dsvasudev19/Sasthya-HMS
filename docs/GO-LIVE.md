# Going live, step by step

For the owner of the hospital and the person who runs the server. Go through it in order; each step says who does it and how you know it is done. Allow three to six weeks: SMS registration and entering prices take longest.

Who: **Owner** (or manager), **IT** (runs the server), **Doctor in charge**, **Pathologist**, **Pharmacist**, **Accountant**, **Desk**.

## Weeks before

| # | Step | Who | Done when |
|---|---|---|---|
| 1 | **Look at it with made-up patients.** Load the demonstration hospital on a computer that is not the real server (`docs/DEMO.md`) | Owner, one person from each desk | Everyone has done their own work in it once |
| 2 | **Decide the modules and the first day.** Start with the front desk, doctors and billing. Add pharmacy, laboratory, wards one at a time | Owner | Written on one page |
| 3 | **Lawyer.** Give them `docs/legal-templates` and `docs/COMPLIANCE.md`. Needed: privacy notice for patients, contract, data processing agreement, how long you keep records | Owner | Signed, printed, at the desk |
| 4 | **SMS.** Register the business, a 6-letter header and every text on an operator's DLT portal; then an account at an SMS company (Gupshup is built in). `pnpm --filter @hms/notifications templates` prints the texts. WhatsApp only through a gateway of your own (`docs/OPERATIONS.md`). Without SMS or email, patients cannot sign in to the app and get no reminders; the hospital itself works | IT, Owner | A test message arrives on your phone |
| 5 | **Online payment** (optional). A Razorpay account, its keys and webhook. Our tests use a stand-in for Razorpay, so try it in their test mode, then once with ₹1 | IT, Accountant | The paid bill shows "Paid", and the money is in Razorpay's list |
| 6 | **Video visits** (optional). A Jitsi server of your own with signed links. Video is off until it is named in the settings | IT | A call between two phones on mobile data |

## The server

| # | Step | Who | Done when |
|---|---|---|---|
| 7 | **Server and names.** Follow `docs/DEPLOYMENT.md`. Two web addresses, one for staff and one for the operator. Disk encryption on, in India unless your lawyer agrees otherwise | IT | Both addresses open with a padlock |
| 8 | **Keys on paper.** `DOCUMENTS_KEY` and `BACKUP_KEY`, printed, in a safe in another building. Without them neither files nor backups can ever be opened | IT, Owner | The owner has seen the paper in the safe |
| 9 | **Backups.** Nightly, on another disk, and a copy outside the building. Switch on point-in-time recovery if you keep no paper copy of the day | IT | Operator console, System: all backup boxes green |
| 10 | **Restore rehearsal.** On another machine, with only the safe and the outside copy, by someone who did not install it (`docs/OPERATIONS.md`) | IT | Written down: how long it took |
| 11 | **Watching.** Alerts to a phone, server logs kept 180 days, a name for reporting incidents within 6 hours (`docs/COMPLIANCE.md`) | IT | A test alert arrives |
| 12 | **Your own test of strength.** An outside security test; and a busy hour with your own people on your own network | Owner, IT | Report read, points dealt with |

## Setting up the hospital

The list on the first page, **Today**, ticks itself off from your own data.

| # | Step | Who | Done when |
|---|---|---|---|
| 13 | **Hospital profile.** Name, address, phone, UPI id for the QR code, drug licence, pharmacist | Owner | A printed bill looks right |
| 14 | **GST.** Say whether you are registered. Enter the GSTIN | Accountant | |
| 15 | **Price list.** Every service, with its GST category. **"Not decided" adds no GST to the bill**, so decide each one before the first bill | Accountant, Owner | Nothing says "Not decided" |
| 16 | **Money limits.** Who may give how much discount, who approves more, who may refund | Owner | |
| 17 | **Doctors.** Name, qualification, registration number, fees, weekly hours | Desk | A free time can be booked |
| 18 | **People.** One sign-in for each person, never shared. The smallest role that lets them work | Owner | Each has signed in once |
| 19 | **Second step at sign-in.** Security page: ask it of everyone. Each needs an authenticator app and keeps the recovery codes | Owner | Nobody is listed without it |
| 20 | **Laboratory.** Tests, prices, ranges for age and sex, **critical limits**. The values that come with the program are only a start | Pathologist | Signed list |
| 21 | **Medicine safety.** Read what is and is not checked (`docs/COMPLIANCE.md`, "Limits of the safety checks"). Enter the pairs you want warnings for. There is no built-in interaction list. Read the ready texts on the consultation screen too, and tell the doctors to correct every line of them | Doctor in charge, Pharmacist | Signed list |
| 21a | **Ward.** Confirm how the early-warning score is used: who may choose oxygen scale 2, how often observations are due, who is called and when the next person (Inpatients, the menu at the top right, **Ward settings**; `docs/COMPLIANCE.md`) | Doctor in charge of the wards | Signed page |
| 21b | **Emergency.** Agree with the five levels, the minutes for each (0, 10, 30, 60, 120) and how a level is chosen | Doctor in charge of emergency | Signed page |
| 21c | **Theatre.** Read the safety checklist with the team, and settle the question of its use (`docs/COMPLIANCE.md`) | Surgeon, Owner | |
| 22 | **Medicines and stock.** Import from a spreadsheet: name, ingredient, schedule, GST, batch, expiry, quantity counted that evening | Pharmacist | Ten medicines checked against the shelf |
| 23 | **Patients.** Import the register from a spreadsheet (the check runs first and shows bad rows). Allergies are not taken over: ask each patient at their first visit | Desk | Twenty names checked |
| 24 | **Old dues and deposits.** There is no import for them. Keep the old list and collect against it; take over a deposit as a new deposit on the first day, with the old receipt number in the note | Accountant | List signed and dated |
| 25 | **Wards, theatres, packages, insurers, companies**, if you use them | Owner, Insurance desk | |
| 25a | **Waiting room**, if you have a TV there: open `<staff address>/display` on it, and type the short code it shows under Waiting-room screens. Decide whether names are shown; token numbers are enough | Desk | It shows the next token |
| 26 | **Printers and scanners.** A4 for bills and reports, 80 mm for receipts and tokens, 2 × 1 inch for labels. Any barcode scanner that types like a keyboard. Set the paper size in the browser's print window | IT | One of each printed on your own paper and scanned |

## Phone apps (optional)

| # | Step | Who | Done when |
|---|---|---|---|
| 27 | Accounts at Apple, Google and expo.dev in the hospital's or provider's name. Change the names and identifiers in `apps/mobile-*/app.json` to your own | Owner, IT | |
| 28 | Build with `EXPO_PUBLIC_API_URL` set to `https://<staff address>/api` (`README.md`), try it on real phones of the kinds your people have, then submit. The stores ask for a privacy page on the web, and Apple asks for a way to delete an account from inside the app: it is in the patient app under **Me**, Delete my app account (`docs/COMPLIANCE.md`, Erasure) | IT | The app from the store opens a real account |

The apps were built and tested on computers. Nobody has yet used them for a day on many kinds of phones: plan a trial week.

## The day before, and the day

- The demonstration hospital is marked: a yellow line on every page and "made up" on every paper. If the hospital you are about to use shows them, it is the wrong one.
- Everyone does their own three commonest tasks from `docs/USER-GUIDE.md` in the demonstration hospital. Not in the real one: nothing entered there can be deleted afterwards, a test patient included.
- Print the paper routine: what each desk does when the network is down. The staff app keeps some entries until it is back. Computers made ready under Settings, Internet cuts, go on with arrivals, vitals and medicine sales: add them, let each person set a PIN, make the test print, then pull the network cable once and try it in the demonstration hospital. All other web screens need the network.
- Put a name and a phone number at each desk: **[WHO HELPS, NUMBER, HOURS]**.
- Start on a quiet weekday, one desk after the other. Keep the old system readable. Do not enter everything twice for longer than a week.

## The first week

| Every evening | Who |
|---|---|
| Billing, Day and closing: count the drawer. A difference is found the same day or never | Desk, Accountant |
| Billing, To bill: empty it | Desk |
| Inpatients: no alert without an answer, and the worker running (operator console, System) | Ward, IT |
| Laboratory: no critical result without an answer | Pathologist |
| Pharmacy: count five medicines against the screen | Pharmacist |
| Messages: failed ones and why | Desk |
| Ten minutes together: what was slow, what was missed | Owner |

After a week: who still has more access than they need? After a month: a restore from a real backup, and the first GST summary compared with the bills by the accountant.

## What has not been proven

Said plainly, so that you can plan for it.

- No hospital has yet run on it for a month. Yours may be the first: keep paper beside it at the start.
- Real printers, scanners, Razorpay, Gupshup, phone notifications and Jitsi: written from their documentation and tested with stand-ins, not with your accounts and devices.
- Speed was measured with made-up data (`docs/OPERATIONS.md`), not on your network.
- No outside security test, no test with screen-reader users, no clinical approval.
- The optional modules (blood bank, diet, ambulance, payroll, equipment, sterile supply, biomedical waste, radiology, medical records, intensive care, laboratory analysers, quality and incidents, ABDM) are the newest part. No hospital has used one. Each is off until the operator switches it on, and each has something that a qualified person has to settle first: `docs/COMPLIANCE.md`, "Optional modules". Switch on one at a time.
- Work through an internet cut was tried in a test browser with its network cut, not in a hospital. Ask your accountant about the provisional slips ([COMPLIANCE.md](COMPLIANCE.md)), and encrypt the disks of the computers you choose.
- ABDM was never tried against the real gateway, and no real archive, X-ray, CT or ultrasound machine, laboratory analyser, bedside monitor or ventilator was connected.
- Claims on government schemes were tried with made-up packages, and no claim file was uploaded on a real portal. Before the first claim, bring in your own package list, enter the scheme's time limits and papers, and compare one claim file with what the portal asks for. Nothing is sent electronically; NHCX is not connected.
- The fields and questions for the specialities are headings to start from. Let one doctor of each speciality go through them.
- Not in this version: e-invoices, claims sent to insurers or government schemes electronically (NHCX is not connected), single sign-on.
