# Laws and rules: what the software does, and what stays with the hospital

Written from the code on 24 December 2026. It is not legal advice, and it is not a certificate: nobody outside this project has examined the software against any law, standard or scheme. Each line under "in the software" names the file that does it and the test that shows it. If you change the code, change this page.

- [How it protects patient records](#how-it-protects-patient-records)
- [Data protection: DPDP Act 2023 and Rules 2025](#data-protection-dpdp-act-2023-and-rules-2025)
- [Video visits: Telemedicine Practice Guidelines 2020](#video-visits-telemedicine-practice-guidelines-2020)
- [Medicines: Drugs Rules 1945](#medicines-drugs-rules-1945)
- [GST and accounts](#gst-and-accounts)
- [Security incidents and logs: CERT-In directions 2022](#security-incidents-and-logs-cert-in-directions-2022)
- [ABDM and ABHA](#abdm-and-abha)
- [Optional modules](#optional-modules)
- [Limits of the safety checks](#limits-of-the-safety-checks)
- [What is stored, where, for how long, and who sees it](#what-is-stored-where-for-how-long-and-who-sees-it)
- [What nobody should claim](#what-nobody-should-claim)

Paths below start at `apps/api/` unless they say otherwise.

## How it protects patient records

| In the software | Where | Shown by |
|---|---|---|
| Hospitals are kept apart by the database itself (row-level security, forced on every hospital table), not only by the program | `packages/db/prisma/migrations`, `packages/db/scripts/check-db-policy.ts` | `tests/isolation.test.ts`, `pnpm db:check` |
| Each person has their own sign-in and only the permissions of their role, plus personal exceptions | `packages/auth`, `src/authz.ts` | `tests/permissions-matrix.test.ts`, `tests/scope-sweep.test.ts` |
| People see the part of a record their work needs. The front desk does not read clinical notes | `src/authz.ts` | `tests/access-steps.test.ts` |
| Second step at sign-in with an authenticator app. The hospital can require it for everyone; for operators it is always required | `src/mfa.ts`, `src/routes/mfa.ts` | `tests/credentials.test.ts`, `tests/chairman.test.ts` |
| The screen locks after 15 minutes without use (phones: 12 hours). The hospital can change both, and the server ends the session as well | `src/session.ts`, `src/security.ts` | `tests/sessions.test.ts` |
| Access ends within seconds when a person is removed or their role changes | `src/session.ts` | `tests/sessions.test.ts` |
| Passwords are stored as scrypt hashes; wrong guesses are slowed down and locked | `packages/auth`, `src/throttle.ts` | `tests/credentials.test.ts` |
| Patients' files are encrypted before they are written (AES-256-GCM), each bound to its own name | `src/storage.ts` | `tests/storage.test.ts` |
| Backups are encrypted, and the newest is restored and checked every week | `infra/backup` | `infra/backup/backup.test.mjs` |
| Opening a record, a document or a report is written to an audit trail that the program's own database role can neither change nor delete | `audit_logs`, `src/util.ts` | `tests/access-steps.test.ts`, `pnpm db:check` |
| Signed notes, released reports, ward notes, payments and stock movements are corrected by a new entry, never overwritten | migrations (`REVOKE UPDATE, DELETE`) | `tests/lab-safety.test.ts`, `tests/clinical-records.test.ts`, `tests/money.test.ts` |

"Signing" a prescription or a report means that a person with that right closed it under their own sign-in. The code on a prescription lets a pharmacist check that it came from here. **Neither is an electronic signature** under the Information Technology Act 2000: print and sign by hand where the law or the receiver asks for a signature.

Not in the software: encryption of the database's own disk (switch on disk encryption on the server), single sign-on, limits by network address, an emergency override that opens records outside a person's role, and any outside security test. Have one done before large numbers of real patients are entered.

## Data protection: DPDP Act 2023 and Rules 2025

**Dates.** The Rules (G.S.R. 846(E)) were notified on 13 November 2025 and start in steps: the Data Protection Board at once; consent managers one year later (13 November 2026); notice, security, breach reporting, retention, patients' rights and children's data (rules 3, 5 to 16, 22, 23) eighteen months after publication, which falls in the middle of **May 2027**. The matching sections of the Act start with them. Shortening this to twelve months was proposed in 2026; we found no notification that did it. Until then section 43A of the Information Technology Act 2000 and its 2011 rules apply. Check the Gazette before you rely on any of this.
Sources: [Press Information Bureau, November 2025](https://pib.gov.in/PressReleasePage.aspx?PRID=2190655), [PIB explainer](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf), [text of rule 1](https://dpdpa.com/dpdparules/rule1.html).

**Who is who.** The hospital decides why patient data is collected, so it is the data fiduciary. Whoever runs this software for the hospital is its data processor, and the two need a written contract (a draft is in `docs/legal-templates`).

| Subject | In the software | Left to the hospital |
|---|---|---|
| Notice to patients | Nothing. No notice is shown or recorded by the program | Write it (draft in `docs/legal-templates`), give it at registration, in the languages your patients read. Signed forms can be scanned into the record as type "Consent" |
| Consent, and other grounds | Patients can stop reminders. Nothing else about consent is recorded in fields of its own | Decide with your lawyer which uses need consent and which rest on another ground, such as a medical emergency |
| Correcting data | Staff correct details; the audit trail keeps who and when. Patients can ask from the app (`src/routes/patientFamily.ts`, `tests/requests.test.ts`) | Answer requests in time. The Rules set at most 90 days |
| Copy of their data | Patients with the app see visits, prescriptions, released reports, bills and files. For one patient at the desk: print the record's parts | Hand over a copy when asked |
| Erasure | **There is no function that erases a patient's record.** Records are never deleted, because hospitals must keep them. The patient app account is another matter: a patient deletes it in the app, after a fresh code. The sign-in, the devices, the family access and the app's own notifications go at once, and the app says that the hospital keeps its records and how to ask about them (`src/appAccounts.ts`, `tests/patient-family.test.ts`). Files can be hidden, with a reason | Decide how long you keep records, and answer requests. To erase after that time, plan it with whoever runs the server |
| Breach | Security events are logged and visible to the operator. Nothing is reported by the program itself | Tell the affected people and the Board as the Rules say, and CERT-In within 6 hours (below) |
| Children | A child's record is kept under a parent's phone number. The program does not verify that the person is the parent | Check who brings the child. The Rules have an exception for health care; ask your lawyer how it fits |
| Security | The table above | Hosting, computers, printers, paper, and who gets which role |
| Where it is stored | Wherever you install it | Choose a place in India unless your lawyer agrees to another |

## Video visits: Telemedicine Practice Guidelines 2020

Source: [Telemedicine Practice Guidelines, 25 March 2020](https://covid19dashboard.mohfw.gov.in/pdf/Telemedicine.pdf).

In the software: the doctor's name, qualification and registration number are printed on the prescription when they are entered in the doctor's profile (`src/pdf.ts`, `src/routes/rx.ts`); the visit, times, notes and prescription are kept like any other (`tests/clinical-records.test.ts`); only the booked patient and doctor can enter the room, and only near the booked time (`src/tele.ts`). New video visits cannot be booked until a video server of your own is named; one that was booked before is done by phone (`tests/modules.test.ts`).

Left to the doctor: confirming who the patient is, and their age; recording explicit consent when the doctor, not the patient, starts the visit; deciding whether video is enough; and **which medicines may be prescribed**. The guidelines forbid Schedule X medicines and narcotic and psychotropic substances by telemedicine and limit others by list (O, A, B). **The program does not check those lists.** Calls are not recorded.

## Medicines: Drugs Rules 1945

In the software (`src/rule65.ts`, `src/registers.ts`, `src/pharmBill.ts`, `tests/gst.test.ts`, `tests/stock-returns.test.ts`): each medicine can be marked Schedule H, H1 or X; an H1 or X medicine is not sold without the prescriber's and patient's particulars that rule 65 asks for; the Schedule H1 register and the prescription register are read straight from the sales, so they cannot differ from the bills; bills carry the licence number, batch, expiry and maker; expired stock cannot be sold.

Left to the pharmacy: marking each medicine with its right schedule; a registered pharmacist at the counter; keeping the second copy of a Schedule X prescription for two years and the H1 register for three; separate registers under the narcotics law, **which the program does not make**; and the licence itself.

## GST and accounts

In the software (`packages/billing-core/src/gst.ts`, `src/tax.ts`, `src/gstReports.ts`, `tests/gst.test.ts`, `tests/one-bill.test.ts`): a tax invoice, bill of supply or plain receipt, by your registration and by what is on the bill; numbers without gaps in each financial year; credit notes; CGST, SGST and IGST; HSN and SAC codes; a summary to prepare returns from. **An item whose GST is "Not decided" is billed without GST**, and the bill and reports say so.

Left to the hospital: the category and rate of every item, with your accountant, before the first bill; filing returns; keeping books for the time section 36 of the CGST Act sets (72 months from the due date of the yearly return). The program does not make e-invoices (IRN) or e-way bills and does not connect to the GST portal. It refuses cash of ₹2 lakh or more from one person in a day (section 269ST of the Income-tax Act 1961; `tests/money-controls.test.ts`).

**Sales in an internet cut** are given a provisional slip that says it is not a tax invoice. The tax invoice is made when the connection is back, with the time of the sale and the slip's number on it, at the rate that applied then. Section 31 of the CGST Act wants the invoice for goods at or before they are handed over: **ask your accountant whether this suits you**, or keep a numbered paper bill book for cuts.

**Files for accounting software** are bookings made from the bills, credit notes, receipts and purchases here. They hold no patient's name unless someone asks for it. Which ledger is right, how much input tax a hospital may claim beside exempt care, and the opening balances are for the accountant. The file for Tally was made from its published format and **not tried with a real Tally**.

**WhatsApp.** Messages go only to patients whose agreement is recorded, and only in texts Meta has approved. Meta processes the number, the words and any PDF: the hospital's privacy notice has to say so.

## Security incidents and logs: CERT-In directions 2022

Source: [CERT-In directions of 28 April 2022](https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf) and [its FAQ](https://www.cert-in.org.in/PDF/FAQs_on_CyberSecurityDirections_May2022.pdf).

| The directions ask | In the software | Left to you |
|---|---|---|
| Report listed incidents within 6 hours of noticing them | Nothing is reported by itself. Operator console, System logs shows refused sign-ins, limits reached and errors | Decide who reports, day and night. incident@cert-in.org.in and the form are on [cert-in.org.in](https://www.cert-in.org.in/) |
| Keep logs of your systems for 180 days, available in India | The program's own security log is kept 180 days unless an operator changes it (`src/syslog.ts`, `tests/platform-ops.test.ts`). The audit trail is never deleted | Logs of the server, the proxy, the firewall and Docker: keep 180 days outside the machine that makes them |
| Clocks in step with NIC or NPL time | Uses the server's clock | Set the server's time service |
| A contact person for CERT-In | Nothing | Name one |

## ABDM and ABHA

**Written, never tried against the real gateway, and off.** The operator switches the module on for one hospital. It then stays "off" there until the hospital's own client ID and secret, entered in Settings, have been answered by the gateway, first in the sandbox. Until that day nothing goes out and nothing comes in. **Do not advertise it.**

In the software (`src/abdm`, `src/routes/abdm*.ts`, `tests/abdm*.test.ts`), tested against a stand-in written from the published documents:

- Making or checking an ABHA with the patient's own code. Aadhaar numbers and codes are not kept or logged. An ABHA that was only typed in is marked "not verified".
- Records go out only against a consent whose signature, dates and kinds of record were checked: visits, prescriptions, laboratory and scan reports, discharge summaries. Scan pictures do not travel, only the report.
- Records from another hospital come in only after the patient agreed, are kept sealed, and are emptied when the consent ends or is withdrawn. Every opening is in the audit trail.
- Every document is checked against the profiles of the guide `ndhm.in` 6.5.0 before it is sent. The official FHIR validator was not run.

Left to the hospital and the operator: registration in the facility registry, the sandbox, the National Health Authority's functional and security tests, and the keys that show a message comes from the gateway. What the public documents leave open, with the choice made for each point, is in `apps/api/src/abdm/SPEC.md`.

## Optional modules

Off until the operator switches one on. None has been used by a hospital or looked at by an authority.

| Module | What it does not do or decide | Who has to settle it |
|---|---|---|
| Blood bank | Group and component rules, 72 hours for a sample, shelf lives and donor intervals were written from public sources. It does not test blood, and it does not replace the licence, the registers' prescribed form or e-RaktKosh reporting | The blood bank's medical officer, in writing, before the first bag |
| Diet | It shows the recorded allergies beside the tray, compares no dish with them, and calculates no nutrients | The dietitian |
| Ambulance | It follows no vehicle on a map and checks no paper with the transport office | The person in charge of vehicles |
| Payroll | The rates that can be filled in are suggestions with their source and date. No payroll is made before somebody confirms them. Only Karnataka and Maharashtra have profession tax filled in. It files no return, pays nobody and does not make Form 16 or work out gratuity or bonus | **An accountant**, for every rate and for the first two months beside the old way |
| Equipment | Risk classes, intervals and the form for device incidents are aids. Nothing is sent to the regulator or to the Pharmacovigilance Programme | The biomedical engineer |
| Sterile supply | It records the indicators and refuses what is expired or recalled. It does not read a steriliser | Infection control: shelf lives, when a biological indicator is needed, who may release early |
| Biomedical waste | The colours follow the Bio-Medical Waste Management Rules, 2016. It adds up items 4 and 8 of Form IV; **the form is filled in and sent by the hospital**. It does not send barcodes to the Central Pollution Control Board | The person named in your authorisation |
| Radiology | The viewer is **not for primary diagnosis**: use a medical display and a proper workstation. Contrast and pregnancy questions help and decide nothing. The Form F paper lists the particulars for copying; **it is not the statutory form, and its wording has to be confirmed** with your Appropriate Authority. The program never asks for, and refuses to store words about, the sex of a foetus. Those words are found by a list, so read every report yourself | The radiologist in charge; the person named in the PC-PNDT registration |
| Laboratory analysers | Written from public descriptions of HL7 v2 and ASTM E1381/E1394 (now CLSI LIS01 and LIS02, which are sold and were not at hand) and **tested only with a stand-in, never with a real machine**. A value counts only after a technician accepts it. It converts no unit by itself. Questions of a machine about a sample are answered in ASTM only, not in HL7 | Your pathologist and the maker's engineer, for **each machine**: known samples, every code, unit and flag against the machine's own print, before the first patient and after each change |
| Quality and incidents | The five levels of harm take their names from NHS England's guidance on recording patient safety events; the explanations are ours, and the hospital can use its own words. The indicators have our own definitions, written beside each. **No text of NABH or any other standard is in the product, and using it is no accreditation.** A report sent without a name keeps no name in the report or the audit trail; the time and the words can still give a person away. Needle-stick injuries are counted without saying who was hurt | Your quality officer: who reads reports, and whether each definition is the one your assessor wants |
| Medical records | The list that comes with it is short and is the United States' ICD-10-CM. WHO's ICD-10 and SNOMED CT need the hospital's own licence. Extracts of births and deaths are not certificates and are not sent to the registrar. The periods for keeping files are what you enter | The medical records officer and your lawyer |
| Intensive care | It is a chart, not a monitor: **it replaces no bedside alarm**. Readings from devices were tested with made-up messages, never with real equipment, and count only after a nurse accepts them. The SOFA score is the one of 1996, **for adults only**, not the revised SOFA-2 of 2025; it decides nothing. No checklists are supplied | **An intensivist**, in writing: the alert limits, who is called and when, the infusions, the checklists and the other settings. Your biomedical engineer: each device beside the chart before anyone relies on it |

## Government schemes (PM-JAY and those of the States)

The insurance desk keeps the claim, its papers and its dates. **Nothing is sent to a scheme electronically, and the National Health Claims Exchange (NHCX) is not connected.** The hospital downloads the claim file and uploads it on the scheme's own portal. No package list, rate or time limit is delivered: the hospital brings in the list from its own agreement and enters the limits. The beneficiary's number is sealed, only its end is shown, and each look at the whole number is on the audit trail; the claim file holds it in full, because the scheme needs it.

While a claim with a package is open, granted or paid, the counter takes no deposit and no payment for that stay unless someone who manages insurance allows an amount with a reason. Medicines sold over the counter and separate bills are not checked, and money that arrives online is written down and has to be given back. Whether something may be charged at all is a question for your agreement with the scheme.

## Limits of the safety checks

The checks help a careful person. They do not replace one.

- **Allergies.** Compares the medicine's ingredient with the recorded allergy, with a small list of related medicines (`packages/clinical-safety/src/reference.ts`). It stops penicillins for a penicillin allergy, for instance. An allergy typed in unusual words, or an ingredient the medicine list does not hold, can only be asked about, not checked.
- **Medicines that do not go together.** **There is no interaction database.** Only pairs that your own clinicians enter under Settings, Medicine safety are checked.
- **The same ingredient twice** is found within the prescription and those still running here, not in what another hospital prescribed.
- **Early-warning score on the ward.** NEWS2 is calculated as the Royal College of Physicians published it in 2017, and its levels cannot be changed in the program. It is for adults who are not pregnant. **A senior clinician of the hospital has to confirm in writing** how it is used here: who may choose oxygen scale 2 and for whom (the program accepts it with a reason and counts extra oxygen as the chart does), how often observations are due at each level, who is called and after how many minutes the next person. The times that come filled in are the longest the RCP allows, or shorter.
- **Alerts of the ward** go on to more people only while the background worker runs. They never replace calling for help.
- **Emergency levels.** Five levels, to be seen at once and within 10, 30, 60 and 120 minutes. The program does not say how to choose a level, and the minutes are the same for every hospital. **The doctor in charge of emergency has to agree with them in writing**, and with the hospital's own way of choosing the level, before the board is used.
- **Medicine chart.** It shows what is due, records who gave it, and asks for a second person where the hospital wants one. It does not check the dose.
- **Theatre checklist.** Based on the WHO Surgical Safety Checklist (© World Health Organization 2009, all rights reserved), adapted, without the WHO logo. WHO encourages hospitals to adapt it. **Whether it may be part of software that is sold has not been asked: write to WHO's permissions office before you sell the theatre module**, or have your surgeons put a list of their own in its place.
- **Not checked at all:** dose, age, weight, pregnancy, kidneys and liver.
- **Quality control in the laboratory.** The rules are those of Westgard and others (Clin Chem 1981;27:493-501), read as written in `packages/clinical-safety/src/qc.ts`. No mean, SD or material is supplied. How long a control stands (24 hours) and what counts as one run (60 minutes) are starting points, not a standard. **Your pathologist must set them** and decide whether a failed control holds a report back. It does not make a laboratory accredited.
- **Laboratory.** Ranges and critical limits come ready filled as a start. **Your pathologist must review and set them** before the first report. Critical results alert the doctor and go on alerting until someone says what was done; that needs the background worker running, and does not replace the telephone.
- **Ready texts for notes** on the consultation screen fill in typical complaints, a diagnosis and advice, with things such as "denies chest pain" that nobody has asked yet. The doctor has to correct every line before signing.
- Rules, lists and ready texts were written by programmers from public sources. No clinician has approved them on behalf of this project. A qualified person at the hospital has to, and `docs/GO-LIVE.md` has the step.

## What is stored, where, for how long, and who sees it

For the hospital's own register of data, and for patients who ask.

| What | Where | How long | Who sees it |
|---|---|---|---|
| Name, age, gender, phone, address, ABHA if given | Database | Not deleted by the program | Staff whose role reads patients |
| Visits, notes, prescriptions, readings, results, ward and theatre notes | Database | Not deleted; corrected by new entries | Doctors, nurses, and others only the part their role opens |
| Scans, reports and photos | Encrypted files on the server's disk or in your bucket | Not deleted; can be hidden | By kind of paper and role |
| Bills, payments, insurance, stock | Database | Not deleted | Desk, accounts, pharmacy, insurance desk, management |
| Scan pictures and reports | Encrypted files, and your archive (PACS) if you connect one | Not deleted; one put in by mistake is taken out and its row stays | Imaging staff and doctors; the patient once released |
| Blood donors and their test results | Database | Not deleted | Blood bank; test results only the people named for them |
| Salaries, bank account and PAN of staff | Database, account and PAN sealed | Not deleted | Payroll; each person their own payslips. Not administrators, unless given |
| Medico-legal cases, deaths, copies given out | Database | Not deleted | Medical records and the people given that permission |
| Incident reports, audits and committee notes | Database; a report cannot be changed, only added to | Not deleted | The people given that permission; whoever looks into one sees that one, whoever reported it sees their own words |
| Beneficiary numbers of government schemes | Database, sealed; entered before this version: as typed, until the policy is saved again | Not deleted | The insurance desk, each full look on the audit trail |
| Records from other hospitals (ABDM) | Database, sealed | Emptied when the consent ends | The doctor who asked, and others treating the patient with the permission |
| Who opened or changed what | Audit trail | Not deleted | People with the audit permission |
| Text messages: number, words, delivery | Database, and your SMS company | Not deleted here; ask the company | People with the messages permission |
| WhatsApp messages and the PDFs sent there | Database, and Meta, which keeps an uploaded PDF up to 30 days | Not deleted here; Meta's terms | As above; the patient |
| WhatsApp agreement: who wrote it down, when, how | Database | Not deleted | People who see the patient |
| For internet cuts, where the hospital switched it on: today's list, allergies and stock | Sealed in the browser of the computers it chose ([OFFLINE.md](OFFLINE.md)) | Until sign-out, or 24 hours without contact unless changed | The person, with their PIN |
| What was entered in an internet cut | Database, as it was entered | Not deleted | The person; administrators |
| Links to papers sent by SMS | Only a hash of the secret with the paper, and the link in the message until it is deleted | Stop working after 7 days | Whoever holds the link |
| Files for the accountant | Only a note of days, totals and who made it | Not deleted | People who export for the whole hospital |
| Phone notifications | Only that something is waiting, through Expo, Apple and Google, if switched on | Their terms | The person's phone |
| Online payments | Razorpay keeps card and UPI details; here only the amount and reference | Their terms | Desk and accounts |
| Video | Your own video server; not recorded | Not kept | The two people in the call |
| Security log: address, browser, what was refused | Database | 180 days, set by the operator | The operator |
| Ended sign-in sessions | Database | 90 days | The person, and administrators |
| Backups | Encrypted, where you put them | 14 days, then weekly for 8 weeks, then monthly for 12 months | Whoever holds the key |

**The operator** (whoever runs the server for several hospitals) sees each hospital's name, plan, staff list and counts in the console, and its activity only after giving a reason that the hospital can read; not patients' records. Whoever has the server's own passwords could read the database. Say so in your contract, and limit who that is.

**Taking your data away.** Settings, Download records gives every table about patients, and the hospital's own prices, stock, purchases and closed days, as spreadsheets, and each stored file can be downloaded (`src/patientExport.ts`, `tests/continuity.test.ts`). When an account is closed, the organization's owner can still sign in, read and download until the date the operator set. The program does not delete a closed hospital's data by itself: agree in the contract who does it, when, and how it is confirmed, backups included.

**How long to keep records.** The program sets no period. The medical council's 2002 regulations ask for at least three years for inpatients from the start of treatment, and copies within 72 hours of a request (regulations 1.3.1 and 1.3.2, [National Medical Commission](https://www.nmc.org.in/rules-regulations/code-of-medical-ethics-regulations-2002/)). State rules, insurance, police cases and children's cases can ask for longer. Ask your lawyer.

## What nobody should claim

Do not say, in a brochure, on a call or in a tender, that the software is "compliant" with or "certified" under any law or standard, that it is "ready" for ABDM or for hospital accreditation, that it meets the United States' HIPAA, that it checks drug interactions, or that it has passed a security test. Say what it does, and point to this page.
