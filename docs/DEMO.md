# Showing the product: the demonstration hospital

A made-up hospital with sixty days of work in it, ending in the middle of today. Every screen carries a yellow line that says so, every printed page has "DEMO · MADE UP" across it, and no message leaves it, whatever is connected.

## Load it, on the day you show it

```sh
pnpm db:reset:demo      # removes the last one; a real hospital beside it is not touched
pnpm db:seed:demo       # two to four minutes; prints the sign-ins once
```

Load it on the day itself: the queue, the emergency board and the theatre list are about now. The best time is within the hour before you start, between 10:30 am and 5 pm; earlier or later it is set to 10:30 am or 5 pm. Set `DEMO_PASSWORD` first if you want one password of your own for everybody.

**On a server of its own** for salespeople, installed as in `docs/DEPLOYMENT.md`, set `ALLOW_DEMO=yes` in its `.env`, then:

```sh
docker compose --profile demo build demo
docker compose run --rm demo reset && docker compose run --rm demo load
```

Without `ALLOW_DEMO` it refuses on a production server, and with it it still refuses where another hospital has patients. Never load it where a real hospital works.

## Who signs in

All end in `@demo.invalid`, an address that cannot exist.

| Sign in as | To show |
|---|---|
| `owner` | Overview, reports, approvals |
| `admin` | Settings, people, price list |
| `desk` | Queue, registration, bills |
| `doctor` | Dr Anita Rao, general physician with today's queue; ₹400 a visit |
| `child.doctor`, `surgeon`, `anaesthetist` | Children's clinic, theatre |
| `nurse`, `night.nurse` | Emergency, wards |
| `pharmacy` | Counter, stock, purchases. The morning shift is counted and closed: open the next one |
| `lab`, `pathologist` | Samples and results; verifying and releasing |
| `insurance` | Claims and companies |

Open two browsers, or one private window beside the other: one for the desk, one for the doctor.

## The people worth knowing

| Patient | What is waiting |
|---|---|
| **Harish Udaharan** | With the doctor now, sore throat. **Allergic to penicillin**, severe |
| **Kamala Namuna** | Next in the queue. Diabetes: HbA1c 9.4, 8.6, 7.9, 7.1 over six months |
| **Ramesh Kale**, 51 | Seen up to the diagnosis and kept as a draft. **Allergic to penicillin**: add Amoxicillin and press Check and sign |
| **Meena Joshi**, 36 | Haemoglobin 6.3, critical, the one result nobody has answered yet |
| **Ashok Kalpit** | Haemoglobin 6.1 earlier today, answered: shows who did what, and when |
| **Unidentified man, about 40** | Emergency, level 2, brought by the police, no record yet |
| **Aarav Udaharan** | Emergency, waiting longer than his level allows |
| **Suresh Namuna** | Came to emergency with chest pain today, admitted from there |
| **Bharat, Sulekha, Nikhil, Shanta, Rajendra** | The other five in beds: insured, going home tomorrow, on a package, moved to a private room, in theatre now. Bharat has the fullest chart: a score of 6 on the first day, the doctor called and came, then three days getting better |
| **Savitri Kalpit** | Went home this morning, final bill not made |

## One patient from the door to the owner

The walk that shows most in the least time registers **Sunita Pawar**, 42, mobile 6000000001, in front of the audience, so nobody of that name is here. Dr Anita Rao has hours from 8 am to 9 pm on every day, Sunday too, and a free time within the hour.

| Signed in as | Do |
|---|---|
| `desk` | **Front desk**, **New patient** (F2): name, mobile, female, 42 years, Dr Anita Rao, `Fever and tiredness`, then **Paid by UPI**. She is registered, has a token and has paid ₹400, from one form |
| `nurse` | **Today**, **Take vitals** beside her. **Record allergies**, **+ Penicillins**, severe. BP 118/76, pulse 104, temperature 38.4, SpO₂ 98, **Save vitals** |
| `doctor` | **Today**, **Call in**. Diagnosis, Paracetamol and Amoxicillin: a red alert. Order Haemoglobin and Total WBC count. **Check and sign** does not let it through; **Go back and change**, remove the Amoxicillin, **Check and sign**, **Sign only** |
| `desk` | **Billing**, find Sunita, **Take payment** of the ₹180 for the laboratory |
| `lab` | **Today**, **Take sample**, **The name matches. Sample taken.** Haemoglobin 6.2 and Total WBC count 9800, **Save the results**, **It is right, save it** |
| `doctor` | **Laboratory**, **Critical and corrected**, **Acknowledge**, and say what was done |
| `pathologist` | **Laboratory**, **To verify**, **Check**, **I have checked these results. Release.** |
| `pharmacy` | **Pharmacy**, **Counter**, **Open shift** with ₹2,000. **Prescriptions**, **Load into cart**, **Rest**, **Charge** |
| `owner` | **Billing**, **Day and closing**: type ₹50 less than expected and see it ask why. Do not close the day. Then **Overview** |

`apps/api/tests/demo-walk.test.ts` takes these steps on every test run. After a rehearsal, remove and load the hospital again: it comes back the same, without her.

## Twenty minutes with an owner

| Min | Show | Say |
|---|---|---|
| 0 to 2 | `owner`, Today | "This is an invented hospital, the yellow line says so. This is one morning." Point to Needs attention |
| 2 to 5 | Overview, then Reports | Billed and collected are two figures. Bills of a stay come at the end, deposits before |
| 5 to 8 | Billing, To bill | An operation two days ago that nobody billed. This list is money that is usually lost. Open Savitri: the whole stay on one bill |
| 8 to 11 | Billing, To follow up, Discounts | The desk asked for ₹1,800 off. Approve or refuse it. Nobody can approve their own |
| 11 to 13 | Billing, Day and closing | Under Recent closings, a day where the drawer was ₹50 short, with the reason |
| 13 to 15 | Insurance | What insurers owe; one question to answer today; one claim cut by ₹1,200 |
| 15 to 17 | Staff, the menu beside a person, See what they can do; Audit trail | Who may do what, and who did what |
| 17 to 20 | Settings, Download records | "Your data can leave with you, as spreadsheets." Then questions |

## Twenty minutes with a doctor

| Min | Show | Say |
|---|---|---|
| 0 to 2 | `doctor`, Today | The queue: who is here, how long they have waited, whose readings are taken |
| 2 to 7 | Harish, Open the visit | Add **Amoxicillin** and press Check and sign: it stops, because of the allergy, and asks for a reason in writing. Take it out and choose another. "It checks allergies and the same ingredient twice. It does not check doses, and it knows only the pairs of medicines your own doctors enter" |
| 7 to 11 | Kamala, Call in | Earlier visits, files, the course of HbA1c. Write the visit, Check and sign, print the prescription |
| 11 to 13 | Laboratory, Critical and corrected | Meena, 6.3. Write what was done; it is kept with name and time. Until then it goes on reminding |
| 13 to 16 | Inpatients, Bharat | Observations: the early-warning score fell from 6 to 0, and who came when it was 6. Medicines: each dose with its time. Handover. Corrections are new entries, nothing is rubbed out |
| 16 to 18 | Emergency | Sickest first; who is over the limit for their level; the man without a name |
| 18 to 20 | Operation theatre | Rajendra, operation under way, with the safety checklist signed step by step. Try to book the surgeon at the same time: refused |

## Twenty minutes with a pharmacist

| Min | Show | Say |
|---|---|---|
| 0 to 2 | `pharmacy`, Pharmacy, Today | Prescriptions waiting, low stock, expiry |
| 2 to 7 | Counter | Open the shift with ₹2,000. Load a waiting prescription. The batch that expires first goes first. Take cash and print |
| 7 to 9 | Same, a Schedule H medicine without a prescription | It asks who prescribed |
| 9 to 12 | Inventory, Expiry | Saline that has expired and cannot be sold; vitamin D that expires in three weeks. Write off the first |
| 12 to 15 | Purchases | An order still on its way; a delivery received and part paid |
| 15 to 17 | Returns, Credit | A return with its credit note; a customer who owes |
| 17 to 20 | Reports, Drug registers; close the shift | The Schedule H1 register is made from the sales. The drawer is counted against the screen |

## Do not say

- That it is certified or compliant, "ready" for ABDM or for accreditation, or approved by anyone (`docs/COMPLIANCE.md`).
- That it checks interactions or doses, or helps with diagnosis.
- That text messages, WhatsApp, online payment, video or phone notifications are included. Each needs an account or a server of the hospital's own, and is off until then. Without a video server (`TELE_BASE_URL`) a video visit is done by phone, and the screen says so.
- That hospitals already use it, how many, or what they saved. The figures on the screen are invented.
- That radiology, blood bank, diet, ambulance, payroll, equipment, sterile supply, waste, medical records or intensive care are proven. They are optional, off in the made-up hospital, and no hospital has used them. Show one only after you have switched it on and gone through it yourself.
- That it is connected to ABDM, or to any X-ray, CT or ultrasound machine or archive, bedside monitor or ventilator. None was tried.
- That the intensive care module watches patients. The monitor and its alarms do that. It is a chart, with limits that the hospital's own intensivist has to confirm.
- That it works without a network. The staff phone app keeps some entries; the web screens do not.

Never type a real person's name or number into it while someone watches, not even your own.
