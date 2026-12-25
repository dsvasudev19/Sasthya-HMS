# Working through an internet cut

How the front desk, the vitals and the medicine counter go on without a connection, and how what was entered goes in afterwards. For whoever maintains it, and for a hospital that wants to know what lies on its computers. How to use it: [USER-GUIDE.md](USER-GUIDE.md).

## What it is

- One screen of its own, **Work without internet** (`/offline`, `src/pages/OfflineDesk.tsx`), not the ordinary screens in a crippled state. Off for every hospital until an administrator switches it on, and then only on computers added one by one (Settings, Internet cuts).
- A computer that is not on the list stores nothing and runs no service worker.

## What lies on the computer

| What | How | Gone when |
|---|---|---|
| The files of the app (no patient in them) | The browser's cache, filled by `sw.js` | Replaced by the next version; removed with the computer |
| Today's visits, patients expected or seen today with their allergies, doctors and fees, the branch's medicines with batches, the hospital's interaction rules: only the parts the person's own role reads | IndexedDB, AES-256-GCM | The person signs out; five wrong PINs; the computer or the person is taken off (at the next contact); no contact for the set time, 24 hours unless changed |
| What was entered and not sent yet | IndexedDB, sealed the same way | The server has answered for it. Nothing else removes it |

**Keys** (`src/offline/seal.ts`). Each person has a key of their own on each computer. The server makes it, keeps it sealed, and gives it only to that person while signed in. On the computer it is kept only sealed twice: by a key made from the PIN (PBKDF2-SHA-256, 600,000 rounds), and by a key of the browser that cannot be exported. So a copied file opens nothing elsewhere, and a forgotten PIN loses no record: signing in fetches the key again.

**What this does not stop.** Somebody who holds the computer, unlocked, with its browser profile, can try PINs with a program of their own; six digits last days, not years. Encrypt the disk, lock Windows, and use 8 digits or more on a computer that could be carried away. The clock on the computer is trusted only as far as it runs forward.

**The service worker** (`apps/web-admin/sw.template.js`) answers page loads from the network first and from its store only when there is no answer within 8 seconds or the server is down, so a connected computer always opens the newest version. It never touches `/api/`.

## What can be done, and what cannot

Can: register a new patient; check in; take the fee; vitals; sell medicines that are in the stored stock, paid in full, with the allergy check and a discount within the person's own limit. A scheduled medicine needs the paper prescription in hand and what the counter always asks for.

Cannot, and the screen says why where it is pressed: search older patients, sign prescriptions, refunds and returns, credit, larger discounts, selling from a signed prescription in the system, closing a shift or a day. Laboratory release and discharge are not on the screen at all.

Each person sees their own store. What one person enters in a cut, another person on the same computer or at another one does not see until it has been sent: in a cut, take vitals where the patient was checked in, by the same person, or on paper.

## Numbers and papers

`OFF-<computer>-<number>`: the computer's part is never given to another computer, the number never goes back. The papers are titled provisional, "not a tax invoice" on a sale. The token and the bill are made when the record goes in; the bill carries its provisional number and the real time of the sale, and both numbers find it. Registers of scheduled medicines show the day of the sale.

## Going in

1. The entry, the changed stock on the computer and the next number are written to the disk in one transaction, before anything is printed.
2. When the server answers again, the person's entries are sent in order, one at a time, by one window (Web Locks). The computer deletes an entry only after the server said what became of it.
3. The server (`apps/api/src/offline.ts`) writes the entry and what it makes in one transaction, under the entry's own id. Sent again, it answers with the first result. The visit, the readings and the sale are made by the same functions as on the ordinary screens (`arrive`, `saveVitals`, `sell`), so every rule runs again, with today's rights of the person.
4. A rule that says no undoes only what the entry was making. The entry is kept as **held**, with the reason, in Records from internet cuts.

| What happened | What becomes of it |
|---|---|
| The stock was sold twice | The sale stands. The batch is corrected in the stock ledger by what was short, and somebody has to look at the shelf |
| A similar patient is registered | Held: same person, or a new record |
| The patient is already checked in | Held: the same visit (the money goes onto it), or a second one |
| The fee changed | Held: what was paid is recorded; what is over becomes a deposit, what is missing stays due |
| Price or GST changed | Held: billed as it was sold |
| The day was closed | The money counts on the next open day, and the record says so |
| The shift was closed | Held: counted in the closed drawer, or in the open one now |
| The booking was cancelled, the doctor has left | Held |
| A new allergy, or another medicine the patient takes | Held until somebody writes what was done. The medicine has been handed over: ring the patient |
| Newer vitals, or readings older than a day | Held |
| The person or the computer was taken off, or somebody else signs in there first | The computer hands the entries over still sealed, with its own key, which opens nothing else. Held for an administrator |

Decisions about money and stock, setting a record aside, and other people's records need the permission `offline:settle`. A record is never deleted; one set aside keeps its reason.

## Tests

`apps/api/tests/offline.test.ts`: every line of the table, and random repeats from two windows of two computers with money and stock adding up. `apps/web-admin/tests/offline.test.ts`: the rules of the screen and the sealing. `tests/e2e/specs/14-internet-cut.spec.ts`: a real browser with the network cut, reloaded in the middle, with everything in its storage searched for names.
