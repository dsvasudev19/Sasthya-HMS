# How to do the daily work

One part for each desk. Words in **bold** are on the screen. You see only what your role allows; if something here is missing for you, ask your administrator.

**For everyone**

- Sign in as yourself, never as someone else: every entry carries your name. When you walk away, choose **Lock** in your menu at the top right. The screen locks by itself after 15 minutes.
- To find anything, press `Ctrl K` or `/` and type a name, phone number, patient number or bill number. Or scan a code with the scanner; it works on every page.
- If a line at the top says that saving is not possible, stop and tell the person who helps you. Write on paper until it is gone.
- A mistake is corrected, not deleted. The first entry stays in the record.

[Front desk](#front-desk) · [Nurse](#nurse) · [Doctor](#doctor) · [Laboratory](#laboratory) · [Pharmacy](#pharmacy) · [Cashier](#cashier) · [Ward](#ward) · [Operation theatre](#operation-theatre) · [Insurance desk](#insurance-desk) · [Administrator](#administrator) · [Optional modules](#optional-modules)

## Front desk

**A patient comes for the first time.** Front desk, **New patient** (F2). Ask for the full name, phone, gender and age, choose the doctor, then how they pay: **Paid by cash** (F6), **Paid by UPI** (F7), **Paid by card** (F8) or **Pay later** (F9). That registers them, gives the token and makes the bill in one step. If **Already registered?** appears, look carefully: open the old record if it is the same person. One person, one record.

**Book a visit.** Front desk, **Book for later**, or Appointments, **Book an appointment**. Choose the patient, the doctor and one of the free times.

**The patient has arrived.** Front desk: scan the slip, card or wristband, or type the name or phone, or press **Check in** beside the name under **Expected**. Choose how they pay. Print the **Token slip** and the **Receipt**. Who has not paid yet stands under **To pay**.

**The screen in the waiting room.** Open `/display` on the TV and type the short code it shows under **Waiting-room screens** (administrator).

**Someone does not come, or cancels.** Open the visit in Appointments and mark it. The time becomes free, and a visit taken from a health card is given back.

**The patient's phone number has changed.** Open the patient, **Edit**. If one person has two records, **Join duplicate** (administrator).

**A request from the phone app.** Patient requests: agree or refuse, with a word why.

**A patient wants to stop using the app here,** or the phone is lost: open the patient, app access, **End access**, and say why. They can link the record again later with a code. Deleting the whole app account is for the patient, in the app under Me.

**An outside paper.** Documents, **Scan or upload**. Choose the right patient and the right kind of paper. Papers signed by the patient go under Consent.

**When the internet goes.** On a computer that is kept ready, a line at the top says so. Beforehand: **Set my PIN**, once. In a cut: **Work without internet**, your name, your PIN. Check in, vitals and medicine sales work there, for patients expected or seen today and for new ones. Everything gets a number like OFF-01-0001 and a provisional paper: write that number where you would write the token. Doctors write on paper. When the connection is back it goes in by itself; stay signed in until the line says nothing is waiting. Then look at **Records from internet cuts**: the real tokens and bills stand beside the provisional numbers, and anything marked **Decide** needs an answer. Do not clear the browser's data while something waits. Close the day only when nothing waits.

## Nurse

**Readings before the doctor.** On **Today**, **Take vitals** beside the patient. Fill in what you measured, **Save vitals**. Leave empty what you did not measure.

**Allergies.** Ask every patient, every time it says **Not asked yet**. **Record allergies**: the medicine or food and what happened. If there are none, press **I asked: none known**. Never leave it open: without it the safety check asks the doctor each time.

**Emergency.** Emergency, **New arrival**. Choose how urgent from 1 (at once) to 5. A name is not needed: **Unknown patient**, and **Say who this is** when you know. The sickest are at the top; red means over the time for that level. What you find and give goes into the **Treatment log**.

**On the ward:** see [Ward](#ward).

## Doctor

**See the next patient.** On **Today**, **Call token** at the top, or **Call in** beside a name. The waiting-room screen shows the token. On the right are earlier visits, results, papers and readings over time. Allergies are at the top.

**Write the visit.** Complaints, diagnosis, medicines, tests, advice, the day to come back. It saves by itself; you can leave and come back. Medicines come with the dose as you last wrote it: check it.

**Finish.** **Check and sign**, then **Sign and print** or **Sign only**. If a safety question appears, read it.
- Red stops you: take the medicine out, or write why you give it all the same. Your reason stays with the prescription, and the pharmacist sees it.
- Yellow asks you to confirm that you have seen it.
- No question does not mean that all is safe. Doses, age, pregnancy, kidneys and most pairs of medicines are not checked.

After that the note is locked. **Correct this note** makes a new version with a reason; the earlier one stays readable, and the pharmacy gets the corrected prescription.

**A critical laboratory result.** You are told at the bell and on **Today**. Open it, act, then **Acknowledge** and write what you did. It goes on reminding until then.

**A video visit.** Open it at its time and start the call. Where the hospital has no video server, ring the patient and carry on by phone. Ask who the patient is and compare with the record. You decide whether video is enough, and which medicines the telemedicine rules allow; the program does not check that.

**Admit, and send home.** Inpatients. Orders and rounds are written in the patient's chart. To discharge, work through the four parts under **Discharge**: summary, medicines to take home, dues, ward clearance. The desk makes the bill. When a ward patient's score rises you are called: go, then press **Say what you did**.

**Your speciality's questions.** **Templates**, **Add ready questions for a speciality**: headings with blanks, for ten specialities. Adding one makes your own copy; change it under **Change your shortcuts**. If your hospital has set up fields for your speciality, such as a height or a choice, they are under **Speciality fields**. They are signed and printed with the note, and **Earlier numbers** shows how a number moved.

## Laboratory

**Take the sample.** Laboratory, **To collect**. Check the name and number with the patient, not with the paper. **The name matches. Sample taken.** Print the sample labels from the menu of the order and stick them on at the bedside.

**A bad sample.** Open the order, menu, **Reject the sample**, say why. It goes back to the list to be collected.

**Enter results.** **To result**. Values outside the range are marked by themselves. A critical one is asked again before it is saved: read it from the machine once more.

**Critical.** Telephone the doctor at once. Then **Told someone by phone**: whom, when, and that they read it back to you. The screen reminds; it does not telephone.

**Check and release.** The pathologist opens **To verify**, compares, and presses **I have checked these results. Release.** From then on the report can be printed, and the patient can see it in the app.

**A released report was wrong.** **Correct the report**, with the reason. Both versions stay, and the doctor is told.

**Controls, every day.** Laboratory, **Quality control**, **Enter controls**: type what was measured. Beside each box stands how many SD it lies from the mean. The rules look at the values before it: 1-2s warns; 1-3s, 2-2s, R-4s, 4-1s and 10x mean the control failed.

**A control failed.** Find the cause, press **Write what was done**, and measure the control again. Only a passed one clears the test. After what was done is written down, the rules count from there. A value that was typed wrong is taken out by the pathologist, with a reason; it stays on the month's paper.

**Before the first control** the pathologist adds each material (lot, level, expiry) and its mean and SD for each test, and under **Rules** decides for how long a passed control stands and whether a failed or missing one holds the report back. It starts as a warning only. Where it holds back, it does so in an emergency too, until a control passes or the rule is changed; correcting a report that is already out never waits.

**The month.** **Quality control**, **Open the report**: figures, charts, failures with what was done, and the notes on the machines.

## Pharmacy

**Start.** Counter, **Open shift**, count the money in the drawer.

**A prescription from our doctor.** It is under **Prescriptions**; **Load into cart**. Check medicine, strength and quantity against the shelf and the patient's name. Oldest expiry is taken first. Take the money, **Charge**, print.

**Someone else's prescription.** Add the medicines and enter the prescriber's name, and for Schedule H1 also the address. Keep to the prescription.

**Without a prescription.** Only medicines that may be sold without one.

**The customer has to fetch something.** **Hold this bill** (F4). It can be finished at any counter of the branch for a day.

**They pay later.** Choose the patient, enter what they pay now. The rest is under **Credit**.

**A return.** Returns, find the sale, choose what comes back. The credit note is made by itself.

**New stock.** Purchases, **Receive goods**. Enter batch and expiry from the box, not from the bill.

**Every week.** Inventory: **Low stock**, **Expiry**. **Write off** what has expired and take it off the shelf the same minute.

**End.** Close the shift: count the drawer, enter it, write a word if it does not agree.

## Cashier

**Take a payment.** Billing, **Take payment** beside the bill. Choose how they pay, change the amount if it is only a part, then **Take**. For UPI and card write the reference number.

**A bill for something without a visit.** **New bill**, choose from the price list.

**A discount.** Enter it with the reason. Above your limit it goes to a second person for approval; wait for the answer before you print.

**Give money back.** Open the bill, **Give money back** (for those who may), with the reason. A bill made by mistake and not paid: **Cancel this bill**.

**A deposit.** Open the patient or the stay, **Take a deposit**. It is used on the final bill by itself.

**To bill.** Care that was given and not billed yet. Look every evening. Make the bill, or choose **No charge** and say why.

**Close the day.** Day and closing: count the cash and type it under **Counted**, then **Close the day**. If it does not agree, write why. Money taken afterwards counts for the next day.

## Ward

**Admit.** Inpatients, **Admit patient**: patient, bed, doctor, reason. Take a deposit if your hospital asks for one.

**What to do now.** Inpatients, **What is due**: observations and medicines, the late ones first.

**Observations.** Open the patient, **Record observations**. A complete set gives the early-warning score (NEWS2), which also decides when the next set is due. From a certain score the doctor is called, and again if nobody answers. The score supports you and decides nothing: call whenever you are worried.

**Medicines.** **Give** at the bedside, dose by dose. If a dose is not given, say why. Some medicines ask for a second person, who types their own password.

**Fluids** in and out, and **Handover** at the end of the shift: how the patient is, what to watch for, what is still to do. The next nurse takes it over.

**Another bed.** Menu, **Move to another bed**, with the reason. The price of each bed counts for the time spent in it.

**Note what was used** under charges, on the same day. What is not noted is not billed.

**Going home.** Tick **Ward clearance** under Discharge: medicines explained, lines out, papers and belongings returned. The doctor writes the summary and discharges. The desk opens the account, checks each line, **Prepare the final bill**. There is one final bill for a stay; deposits come off it. Then mark the bed cleaned when it is.

## Operation theatre

**Book.** Operation theatre, **Book an operation**. A theatre, surgeon or patient that is taken at that time is refused.

**The checklist.** **Sign in** before anaesthesia, **Time out** before the cut, **Sign out** before the patient leaves. Read it aloud together; one person ticks. What cannot be confirmed needs a reason.

## Insurance desk

**Before treatment.** Open the stay, **Start an insurance claim**. Choose the policy, add the papers on the list, enter the amount asked.

**Each step** (asked, question, approved, sent, paid) is entered here by you. **Nothing is sent to the insurer by the program**: use their website or e-mail, then write down the date and number.

**Every morning.** Insurance, **Queries to answer**: those due today first.

**Money arrives.** Payments: enter it once and divide it over the claims. What the insurer refused goes to the patient, is written off by someone who may, or is appealed.

**Companies.** Bills of their people go on a statement for the month.

**A government scheme.** First, once: Insurance, **Insurers**, add the scheme with its time limits and papers, then **Open the list** and bring in its packages as a CSV file (code, name, rate). On a claim: **Add a package**. From then on the counter takes no money for that stay. Something outside the package: **Allow an amount**, with the reason (administrator). **Dates** shows what is due and what is late. **Claim file, all papers** puts the letter and every paper into one PDF in the order of the scheme's list, and says on its first page what is missing or could not be read. Upload it on the scheme's portal yourself: nothing is sent from here.

## Administrator

**A new colleague.** Staff, **Invite someone**. Choose the smallest role that lets them work. They choose their own password.

**Someone leaves.** The same day: Staff, the menu beside their name, **Remove from the staff**. They are out within seconds. Their entries keep their name.

**Someone needs more for a few days.** The menu beside their name, **See what they can do**: give one permission until a date.

**Prices.** Settings, Price list. A new price counts for new bills only. Each item needs its GST category: "Not decided" adds no GST.

**Doctors' hours.** Settings, Doctors and hours. Only free times inside these hours can be booked.

**Limits for discounts and refunds.** Settings, Money limits.

**Someone is away for long, or must not work for now.** Staff, the menu beside their name, **Pause access**. A paused doctor is not offered for visits, admissions, emergency or theatre until you let them back in.

**Doctors' payouts.** Approve the months in order. In a month where more was given back than earned there is nothing to pay; what is below zero is taken off the next month by itself, and both statements show it.

**Who did what.** Audit trail.

**The month on one page.** Overview; **Print summary** gives it on paper.

**The day on your phone.** Overview, **Evening summary**: what was collected, billed and is still open, visits, admissions, discounts and the cash, every evening at the time the hospital sets. It is off until an administrator switches it on. Each person who sees the hospital's money asks for it themselves and confirms their own number or address with a code. It says so when the day is not closed.

**Messages by WhatsApp.** Messages, Automatic, **By WhatsApp**: tick what goes that way. It needs the patient's yes: write it down on the patient's page (**Record agreement**). Everyone else, and anyone whose number is not on WhatsApp, gets an SMS. A patient who answers STOP gets no more.

**Send a paper to the patient.** On a bill, a signed prescription or a released report: **Send to patient**. By SMS it is a private link that works for 7 days; on WhatsApp it is the PDF. The message names no illness, test or medicine. **Receipt after a payment** under Messages, Automatic sends receipts by itself.

**Files for Tally.** Exports, **Tally and other accounts**. First give the ledgers the names your accountant uses. Choose the days (whole days that are over) and daily totals or bill by bill, and stay with one form. The page adds everything up a second way, against the GST summary and the day book, and makes no file if they differ. In Tally, import the ledgers first if they are new, then the vouchers, with "Overwrite voucher when a voucher with same GUID exists" set to Yes, so that a second import replaces and does not double. It has not been tried with a real Tally: use a copy of the company the first time. Opening balances are your accountant's to enter.

**Internet cuts.** Settings, **Internet cuts**: switch it on, then open the same page on each computer that should go on without a connection, name it, and press **Keep this computer ready for an internet cut**. Choose computers that stay in the hospital. Try **Test print**. The list shows each one's last contact and what still waits there; **Take off the list** works from any computer. Records that did not fit wait under **Records from internet cuts** until you decide.

**Look every morning at** Today, Needs attention. **Every month:** who has access; the GST summary with your accountant; Settings, Download records, once, to see that it works.

**Fields in the visit note.** Settings, **Visit note fields**: a number, a choice, words or a date, for one speciality. The kind of answer cannot be changed later; switch a field off and add another. Notes already written keep what they had.

## Optional modules

These are only there if your hospital has them.

### Radiology

**Order.** From the consultation, the stay, or Radiology, **New scan order**. Say what the doctor wants to know. Before X-rays a woman is asked whether she could be pregnant. For contrast, earlier reactions and kidneys are asked about.

**Book and do it.** **Schedule**: give the scan a slot in a room. When the patient is here, open the scan, **Do the scan**, then **The scan is done**.

**Report.** The radiologist writes findings and impression, then **Send for verification**. A second person reads it: **Verify and release**. Only then does the patient see it. Tick a critical finding at once: the doctor is alerted before the release, and the alert stays until someone writes what was done.

**Correct it.** A released report is never overwritten. Issue an amended report with the reason; both versions stay.

**Ultrasound of a pregnancy.** It is neither booked nor done without the registration, Form F and the woman's declaration. Never write anything about the sex of the child.

**The pictures** are for a look on this screen, not for a diagnosis.

### Medical records

**Diagnosis codes.** In the consultation and at discharge the doctor picks the code beside the words. Medical records adds a missing one after the note is signed.

**Case files.** A file opens at discharge. The list shows what is missing; **Asked of doctors** is what they still owe. A complete file is locked. After that only a late entry can be added.

**Medico-legal** cases, **Births** and **Deaths** have their own registers. **Copies given out**: who asked, with what right, and what they got.

### Intensive care

**The board** shows every intensive care bed. A red or amber frame means an alert that nobody has answered. Open a patient to write in the chart.

**The hourly chart.** Type the values of the hour and save. A wrong value is corrected with a reason; the first one stays readable.

**Infusions.** A doctor orders, a nurse starts it (**It is running**) and writes down every change of the rate. The volume goes into the fluid balance by itself.

**Lines and breathing support.** Write down the day each one went in and came out. The days are counted from that.

**Limits and alerts.** A value outside the limits raises an alert, which stays until someone writes what was done. A doctor can change the limits for one patient, with a reason.

**Device readings to check.** What a monitor or ventilator sent counts only after a nurse compared it with the bedside and accepted it. **Keep watching the monitor itself: this screen is not an alarm.**

**SOFA score.** For adults only. It takes the worst readings of 24 hours, says what is missing, and decides nothing.

**Set-up** (administrator): which beds are intensive care, the limits, checklists and devices. An intensivist confirms them before the first patient.

### Laboratory analysers

**Results that come by themselves.** Open the order as always. A box that the machine filled says **From the machine, not yet accepted**, with what the machine sent. Compare it with the patient and the last value, then **Accept and save**. Nothing is a result, and no doctor is alerted, before that. The second person checks and releases as always.

**You do not believe a value.** **Run it again**, say why, and run the sample again. The new value comes by itself.

**Analysers, Values that belong nowhere yet.** What could not be placed, with the reason: no such label, sample not marked as taken, report already released, unknown code, another unit. Put the cause right and **Try again**, or put it aside with a reason. It is never given to a patient by guess.

**Set-up** (pathologist or administrator): **Add an analyser**, copy its key into the gateway, run a sample, then **Explain codes**: which test each code is, and a factor where the machine measures in another unit. Run known samples and compare every value with the machine's own print before the first patient.

### Quality and incidents

**Report what went wrong or nearly did** (anybody): **Report an incident**. What, where, when, how much harm, and a few words. Tick **Send without my name** if you want to; nobody can then ask you back. A needle-stick: do not name who was hurt.

**Look into it** (quality officer): Incidents, open the new one, **Say who looks into it**. That person writes notes and the cause, and gives out actions, which appear in Tasks without the story. **Somebody else closes it**: not who reported it and not who looked into it, and only when the actions are done. What the blood bank, equipment and waste pages already hold is listed there too: **Take up**, do not write it again.

**Indicators.** Choose the month and press a figure to see what is counted, over what, and the records behind it. Records that could not be counted, because a time was not marked, are shown as a number of their own. **Report (PDF)** or **Spreadsheet** for the committee.

**Policies.** Press a title to read it, then **I have read it**. A new version has to be read again. The keeper sees who has not.

### Blood bank

**Ask for blood** on the stay or under Requests. Label the sample at the bedside. The laboratory groups it, then **Cross-match**. Blood that has to go before that needs a doctor and a reason.

**At the bedside** two people check, each signed in as themselves: they scan the wristband and the bag. Only when both match can the transfusion start. Something wrong: **Report a reaction**. That stops it.

**Donors.** Questions first, then the donation. Bags wait in quarantine until all five tests are clear and somebody else releases them.

### Diet

**Order a diet** on the stay, or nothing by mouth from a time, with the reason. The kitchen works from **Meal round**: what to cook, for which bed. Tick each tray: given, refused or not given.

### Ambulance

**New ambulance call**, then the vehicle and driver. Press each step as it happens: left, reached the patient, left with the patient, arrived. **Tell emergency** puts the patient on the emergency board before they are here. A paper that ran out is shown in red and does not stop an emergency.

### Payroll

**First** the accountant checks and confirms the rates, then the salaries are entered.

**Every month:** **Start a month**, look at "For your accountant to check", correct days with a reason, **Send for approval**. Someone who did not work on it approves. Pay at the bank with the bank sheet, then **Mark as paid**. After that nothing changes: a raise for earlier months comes as arrears in the next one.

**Your own payslips:** your menu at the top right, **My payslips**. Nobody else sees them there.

### Equipment

**Something is broken.** Anyone: scan its label or open it, **Report a fault**. If it cannot be used, say so: an operation that needs it does not start without a reason.

**Due** shows maintenance and calibration, the late ones first. A machine that fails its calibration is taken out of use.

**Device incidents:** when a device harmed someone, or nearly did. The hospital sends the form itself.

### Sterile supply

Put the sets in a load and start it. When it is done, read the indicators, then **Release the load**. An unreleased, expired or recalled set is stopped at the theatre. **Recall this load** finds every operation where a set of it was used. **Trace an implant** goes from the lot number to the patient.

### Biomedical waste

Weigh each bag and enter it on the same day by colour. **Store and hand-over**: what is waiting, what has waited more than 48 hours, and what the vehicle took. A needle-stick injury goes under **Accidents**, the same hour.

### Other hospitals' records (ABDM)

Only when the hospital is connected. In the patient's record, **Other hospitals**: ask, and the patient agrees on their own phone. You see what they allowed, until the day they allowed.
