import { Button, buttonCls, Empty, Field, inputCls, Loading, Notice, Pill, SearchBox, Select, Table, Tabs, toast } from '@hms/ui-web'
import { createPatientInput, vitalsEntryInput } from '@hms/contracts'
import { Lock, Trash2, Wifi, WifiOff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AlertAnswers, AlertNote, AllergyLine } from '../components/Safety'
import { ageText, fmtTime, rupees } from '../lib/format'
import { methodLabel } from '../lib/money'
import { add, lock, supported, unlock, useOffline, waitingEntries, work } from '../offline/engine'
import { arrivalPaper, printHtml, salePaper } from '../offline/papers'
import { inStock, medName, saleAlerts, salePayload, saleProblem, totals, type Entry, type Pack, type Person, type SaleForm, type Visit } from '../offline/rules'

const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
const phoneOnly = (v: string) => v.replace(/\D/g, '').slice(0, 10)

/** The front desk, the vitals and the medicine counter with nothing but this computer. Opens with a PIN, from what was stored while there was a connection (docs/OFFLINE.md). */
export default function OfflineDesk() {
  const o = useOffline(), w = work()
  useEffect(() => { if (!w) return; const limit = Math.min(w.pack.idleMinutes, 10) * 60_000; let t = setTimeout(lock, limit); const stay = () => { clearTimeout(t); t = setTimeout(lock, limit) }; const on = ['pointerdown', 'keydown'] as const; on.forEach((e) => window.addEventListener(e, stay)); return () => { clearTimeout(t); on.forEach((e) => window.removeEventListener(e, stay)) } }, [w])
  if (o.ready === null) return <Loading />
  return (
    <div className="flex min-h-screen flex-col bg-white">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 sm:px-6">
        <div className="mr-auto min-w-0"><h1 className="text-lg font-semibold">Work without internet</h1><p className="text-xs text-muted">{w ? `${w.pack.hospital.name} · ${w.pack.person.name ?? ''} · ${w.pack.computer.label}` : o.computer?.label ?? ''}</p></div>
        <div role="status" className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold ring-1 ${o.reach === 'online' ? 'bg-brand-50 text-brand-800 ring-brand-200' : 'bg-amber-50 text-amber-900 ring-amber-200'}`}>
          {o.reach === 'online' ? <Wifi size={16} aria-hidden /> : <WifiOff size={16} aria-hidden />}{o.reach === 'online' ? 'Online' : o.reach === 'looking' ? 'Looking for the connection' : `No connection${o.since ? ` since ${fmtTime(new Date(o.since).toISOString())}` : ''}`} · {o.waiting} waiting</div>
        {w && <Button variant="ghost" onClick={lock}><Lock size={16} /> Lock</Button>}
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6">
        {o.problem && <Notice tone="amber" title={o.problem} />}
        {o.reach === 'online' && <Online />}
        {!supported() || !o.ready ? <Empty action={<a href="/" className={buttonCls()}>Go to sign-in</a>}>This computer is not kept ready for an internet cut. An administrator can add it under Settings, Internet cuts.</Empty> : w ? <Desk pack={w.pack} /> : <Unlock />}
      </main>
    </div>
  )
}

function Online() {
  const o = useOffline()
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-brand-50 p-4 text-sm ring-1 ring-brand-200">
      <p className="min-w-0 flex-1"><b>The connection is back.</b> {o.sending ? `Sending what was entered: ${o.waiting} to go.` : o.waiting ? (o.signedIn ? `${o.waiting} still to be sent. It goes by itself.` : `Sign in to send the ${o.waiting} waiting here.`) : o.attention ? `Everything was sent. ${o.attention} ${o.attention === 1 ? 'record needs' : 'records need'} somebody to decide.` : 'Nothing is waiting. Go on with the ordinary screens.'}</p>
      {o.signedIn && !o.waiting && <a href="/offline-records?show=all" className={buttonCls({ variant: 'ghost' })}>See the real numbers</a>}
      <a href="/" className={buttonCls()}>{o.signedIn ? 'Ordinary screens' : 'Sign in'}</a>
    </div>
  )
}

function Unlock() {
  const { people } = useOffline(), can = people.filter((p) => p.hasPin && p.filledAt), [who, setWho] = useState(can.length === 1 ? can[0]!.id : ''), [pin, setPin] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  if (!can.length) return <Empty>Nobody has lists stored on this computer. They are stored while somebody with a PIN here is signed in, and removed when they sign out or after the time your hospital set. Write on paper until the connection is back.</Empty>
  const go = async (e: FormEvent) => { e.preventDefault(); if (!who || !pin) { setError('Choose your name and enter your PIN.'); return } setBusy(true); setError(null); try { await unlock(who, pin) } catch (x) { setError((x as Error).message); setPin('') } finally { setBusy(false) } }
  return (
    <form onSubmit={go} className="mx-auto mt-8 max-w-sm space-y-4 rounded-2xl p-6 ring-1 ring-line">
      <h2 className="text-base font-semibold">Open the stored lists</h2>
      <Field label="Who are you?" group><Select ariaLabel="Who are you?" value={who} onChange={setWho} options={can.map((p) => ({ value: p.id, label: p.name, hint: p.filledAt ? `Lists of ${fmtTime(new Date(p.filledAt).toISOString())}` : undefined }))} placeholder="Choose your name" /></Field>
      <Field label="Your PIN for this computer" error={error}><input className={inputCls} type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 12))} /></Field>
      <Button className="w-full" disabled={busy}>{busy ? 'Opening…' : 'Open'}</Button>
    </form>
  )
}

type Tab = 'desk' | 'vitals' | 'counter' | 'entered'
function Desk({ pack }: { pack: Pack }) {
  const { waiting } = useOffline(), c = pack.can
  const tabs = [...(c.desk ? [{ key: 'desk' as const, label: 'Front desk' }] : []), ...(c.vitals ? [{ key: 'vitals' as const, label: 'Vitals' }] : []), ...(c.sell ? [{ key: 'counter' as const, label: 'Medicine counter' }] : []), { key: 'entered' as const, label: 'Entered here', count: waiting }]
  const [tab, setTab] = useState<Tab>(tabs[0]!.key)
  return (
    <>
      <p className="mb-4 text-sm text-muted">Lists of {fmtTime(pack.now)}. What other computers did since then is not here.</p>
      <div className="mb-5"><Tabs value={tab} onChange={setTab} tabs={tabs} /></div>
      {tab === 'desk' && <FrontDesk pack={pack} />}
      {tab === 'vitals' && <VitalsDesk pack={pack} />}
      {tab === 'counter' && <Counter pack={pack} />}
      {tab === 'entered' && <Entered pack={pack} />}
    </>
  )
}

/** Things people reach for that a cut does not allow. Each says why, where it is pressed. */
function NotNow({ items }: { items: [string, string][] }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <section className="mt-8 border-t border-line pt-4" aria-label="Not possible in a cut">
      <p className="mb-2 text-xs font-semibold text-muted">Not possible until the connection is back</p>
      <div className="flex flex-wrap gap-2">{items.map(([k]) => <Button key={k} type="button" size="sm" variant="ghost" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>{k}</Button>)}</div>
      {open && <p role="alert" className="mt-3 max-w-2xl text-sm">{items.find(([k]) => k === open)![1]}</p>}
    </section>
  )
}
function useSave() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), on = useRef(false)
  return { busy, error, setError, run: async (work: () => Promise<void>) => { if (on.current) return; on.current = true; setBusy(true); setError(null); try { await work() } catch (e) { setError((e as Error).message) } finally { on.current = false; setBusy(false) } } }
}
function Paid({ method, setMethod, reference, setReference, ok, setOk, total }: { method: 'CASH' | 'UPI' | 'CARD'; setMethod: (m: 'CASH' | 'UPI' | 'CARD') => void; reference: string; setReference: (v: string) => void; ok: boolean; setOk: (v: boolean) => void; total: number }) {
  return (
    <div className="space-y-3">
      <Field label="Paid by" group><div className="flex flex-wrap gap-2">{(['CASH', 'UPI', 'CARD'] as const).map((m) => <button key={m} type="button" aria-pressed={method === m} onClick={() => { setMethod(m); setOk(false) }} className={`min-h-11 rounded-xl px-4 text-sm font-semibold outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${method === m ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface'}`}>{methodLabel(m)}</button>)}</div></Field>
      {method !== 'CASH' && <Field label="Reference" hint="From the payment, if there is one"><input className={inputCls} value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} /></Field>}
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={ok} onChange={(e) => setOk(e.target.checked)} />{method === 'CASH' ? `I have ${rupees(total)} in cash` : `I have seen ${rupees(total)} arrive on the hospital's own device`}</label>
    </div>
  )
}

// ───────────── front desk ─────────────
function FrontDesk({ pack }: { pack: Pack }) {
  const [q, setQ] = useState(''), [who, setWho] = useState<{ person: Person | null; visit: Visit | null } | null>(null), [last, setLast] = useState<Entry | null>(null)
  const t = q.trim().toLowerCase(), matches = (p: Person) => !t || p.fullName.toLowerCase().includes(t) || p.patientNo.toLowerCase().includes(t) || (p.phone ?? '').includes(t)
  const rows = pack.patients.filter(matches).map((p) => ({ p, v: pack.visits.filter((v) => v.patientId === p.id).sort((a, b) => Number(b.status === 'SCHEDULED') - Number(a.status === 'SCHEDULED'))[0] ?? null })).sort((a, b) => Number(b.v?.status === 'SCHEDULED') - Number(a.v?.status === 'SCHEDULED') || (a.v?.scheduledAt ?? '').localeCompare(b.v?.scheduledAt ?? ''))
  const doctor = (id: string | null) => (id ? pack.doctors.find((d) => d.id === id)?.name ?? 'Doctor' : 'Any doctor')
  if (who) return <Arrive pack={pack} {...who} onBack={() => setWho(null)} onDone={(e) => { setLast(e); setWho(null); setQ('') }} />
  return (
    <>
      {last && <Done entry={last} what="Checked in" onPrint={() => printHtml(arrivalPaper(pack, last))} />}
      <div className="mb-4 flex flex-wrap items-center gap-2"><SearchBox value={q} onChange={setQ} label="Find somebody expected today" placeholder="Name, phone or patient number" className="min-w-60 flex-1" />{pack.can.register && <Button onClick={() => setWho({ person: null, visit: null })}>New patient</Button>}</div>
      <Table label="Patients of today" head={['Patient', 'Phone', 'Doctor', 'Today', { label: '', sr: 'Check in' }]} empty={rows.length ? undefined : <Empty>{t ? 'Nobody expected or seen today matches. ' : 'Nobody was expected or seen today when the lists were stored. '}Patients from earlier days cannot be searched without a connection. Register them as new: when the connection is back you are shown the older record and can say it is the same person.</Empty>}>
        {rows.slice(0, 100).map(({ p, v }) => (
          <tr key={p.id}><td><span className="font-semibold">{p.fullName}</span><span className="block text-xs text-muted">{[p.patientNo || 'New today', ageText(p)].filter(Boolean).join(' · ')}</span></td><td>{p.phone ?? ''}</td><td>{v ? doctor(v.doctorId) : ''}</td>
            <td>{!v ? 'Registered' : v.status === 'SCHEDULED' ? `Expected ${fmtTime(v.scheduledAt)}` : v.status === 'COMPLETED' ? 'Seen' : <>Here, {v.provisionalNo && !v.tokenNo ? v.provisionalNo : `token ${v.tokenNo}`}</>}</td>
            <td className="text-right">{!v || v.status === 'SCHEDULED' || v.status === 'COMPLETED' ? <Button size="sm" variant="ghost" onClick={() => setWho({ person: p, visit: v?.status === 'SCHEDULED' ? v : null })}>Check in<span className="sr-only"> {p.fullName}</span></Button> : null}</td></tr>
        ))}
      </Table>
      {rows.length > 100 && <p className="mt-2 text-xs text-muted">The first 100 are shown. Type a name to find others.</p>}
      <NotNow items={[['Refund or cancel a bill', 'The bill and what was paid on it are on the server, so a refund here could be given twice. Note the patient and the amount, and do it when the connection is back.'], ['Find an older patient', 'Only patients expected or seen today are stored, so that a lost computer does not hold the hospital\'s records.'], ['Sign a prescription', 'The doctor\'s signature needs the full safety check against the patient\'s record. Doctors write on paper in a cut.'], ['Close the day', 'What this and other computers took in the cut is not counted yet.']]} />
    </>
  )
}
function Done({ entry, what, onPrint }: { entry: Entry; what: string; onPrint: () => void }) {
  return <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-brand-50 p-4 text-sm ring-1 ring-brand-200"><p className="min-w-0 flex-1">{what} with the provisional number <b className="text-base">{entry.localNo}</b>. The real numbers follow when the connection is back.</p><Button variant="ghost" onClick={onPrint}>Print again</Button></div>
}

function Arrive({ pack, person, visit, onBack, onDone }: { pack: Pack; person: Person | null; visit: Visit | null; onBack: () => void; onDone: (e: Entry) => void }) {
  const [f, setF] = useState({ fullName: '', phone: '', gender: '' as '' | 'FEMALE' | 'MALE' | 'OTHER', age: '' }), [doctorId, setDoctor] = useState(visit ? visit.doctorId ?? 'any' : ''), [reason, setReason] = useState(''), [pay, setPay] = useState<'now' | 'later' | ''>('')
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'CARD'>('CASH'), [reference, setReference] = useState(''), [ok, setOk] = useState(false), s = useSave()
  const fee = visit?.feePaise ?? (doctorId === 'any' ? pack.anyDoctorFeePaise : pack.doctors.find((d) => d.id === doctorId)?.feePaise ?? 0)
  const alike = !person && f.fullName.trim().length > 1 ? pack.patients.filter((p) => (f.phone.length === 10 && p.phone?.endsWith(f.phone)) || p.fullName.toLowerCase() === f.fullName.trim().toLowerCase()) : []
  const save = (e: FormEvent) => { e.preventDefault(); void s.run(async () => {
    const who = person ? null : createPatientInput.safeParse({ fullName: f.fullName, phone: f.phone || undefined, gender: f.gender || undefined, ageYears: f.age ? Number(f.age) : undefined })
    if (who && !who.success) throw new Error(f.fullName.trim().length < 2 ? 'Enter the patient\'s name.' : who.error.issues[0]!.path.includes('phone') ? 'A mobile number has 10 digits.' : who.error.issues[0]!.message)
    if (!doctorId) throw new Error('Choose the doctor, or any available doctor.')
    if (fee > 0 && pack.can.fee && !pay) throw new Error('Say whether the fee is paid now or later.')
    if (pay === 'now' && !ok) throw new Error(method === 'CASH' ? 'Tick that you have the cash.' : 'Tick that you have seen the payment arrive.')
    const doctor = doctorId === 'any' ? null : doctorId
    const entry = await add('ARRIVAL', {
      ...(visit ? { appointmentId: visit.id } : person ? { patientId: person.id } : { patient: { fullName: f.fullName.trim(), phone: f.phone || undefined, gender: f.gender || undefined, ageYears: f.age ? Number(f.age) : undefined } }),
      doctorId: doctor, reason: reason.trim() || undefined, ...(pay === 'now' && fee > 0 ? { payment: { method, amountPaise: fee, reference: reference.trim() || undefined } } : {}),
    }, (no, clientId, at) => ({
      ...(person ? {} : { person: { id: clientId, patientNo: '', fullName: f.fullName.trim(), gender: f.gender || null, dateOfBirth: null, dobEstimated: true, phone: f.phone || null, allergy: { status: 'NOT_RECORDED', allergies: [] }, after: clientId } satisfies Person }),
      visit: { ...(visit ?? { id: clientId, patientId: person?.id ?? clientId, scheduledAt: at, tokenNo: null }), doctorId: doctor, status: 'CHECKED_IN', provisionalNo: no, after: clientId },
    }))
    printHtml(arrivalPaper(work()?.pack ?? pack, entry)); toast(`Saved on this computer: ${entry.localNo}`); onDone(entry)
  }) }
  // Somebody registered in this cut is known here only by the entry that did it; a second visit for them would have nothing to hold on to.
  if (person?.after) return <Notice title={`${person.fullName} was registered in this cut and already has a visit.`}><Button size="sm" variant="ghost" onClick={onBack}>Back to the list</Button></Notice>
  return (
    <form onSubmit={save} onInput={() => s.setError(null)} className="max-w-3xl space-y-5">
      <h2 className="text-base font-semibold">{person ? `Check in ${person.fullName}` : 'New patient'}</h2>
      {person ? <AllergyLine status={person.allergy.status} allergies={person.allergy.allergies.map((a) => a.text)} /> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" required><input className={inputCls} autoFocus value={f.fullName} maxLength={120} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
          <Field label="Mobile number"><input className={inputCls} inputMode="numeric" value={f.phone} onChange={(e) => setF({ ...f, phone: phoneOnly(e.target.value) })} /></Field>
          <Field label="Gender" group><Select ariaLabel="Gender" value={f.gender} onChange={(v) => setF({ ...f, gender: v })} options={[{ value: 'FEMALE' as const, label: 'Female' }, { value: 'MALE' as const, label: 'Male' }, { value: 'OTHER' as const, label: 'Other' }]} /></Field>
          <Field label="Age in years"><input className={inputCls} inputMode="numeric" value={f.age} onChange={(e) => setF({ ...f, age: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
        </div>)}
      {alike.length > 0 && <Notice title={`${alike.map((p) => p.fullName).join(', ')} ${alike.length === 1 ? 'is' : 'are'} already on today's list.`}>Go back and check them in from there if it is the same person.</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Doctor" required group><Select ariaLabel="Doctor" disabled={!!visit} value={doctorId} onChange={(v) => { setDoctor(v); setOk(false) }} placeholder="Choose the doctor" options={[{ value: 'any', label: 'Any available doctor' }, ...pack.doctors.map((d) => ({ value: d.id, label: d.name, hint: rupees(d.feePaise) }))]} /></Field>
        <Field label="Reason for the visit"><input className={inputCls} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {doctorId && (fee === 0 ? <p className="text-sm">{visit?.coveredBy ? `Nothing to pay: ${visit.coveredBy}.` : 'There is no fee for this visit.'}</p> : !pack.can.fee ? <p className="text-sm">Fee {rupees(fee)}, to be taken by somebody who takes money.</p> : (
        <div className="space-y-4 rounded-2xl p-4 ring-1 ring-line">
          <Field label={`Consultation fee ${rupees(fee)}`} group><div className="flex flex-wrap gap-2">{([['now', 'Paid now'], ['later', 'Pay later']] as const).map(([k, label]) => <button key={k} type="button" aria-pressed={pay === k} onClick={() => setPay(k)} className={`min-h-11 rounded-xl px-4 text-sm font-semibold outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${pay === k ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface'}`}>{label}</button>)}</div></Field>
          {pay === 'now' && <Paid method={method} setMethod={setMethod} reference={reference} setReference={setReference} ok={ok} setOk={setOk} total={fee} />}
          {!visit && <p className="text-xs text-muted">Health cards and packages cannot be looked up in a cut. If one covers this visit, choose Pay later.</p>}
        </div>))}
      {s.error && <p role="alert" className="text-sm text-red-600">{s.error}</p>}
      <div className="flex flex-wrap gap-2"><Button disabled={s.busy}>{s.busy ? 'Saving…' : 'Check in and print'}</Button><Button type="button" variant="ghost" onClick={onBack}>Cancel</Button></div>
    </form>
  )
}

// ───────────── vitals ─────────────
const READINGS = [['bpSystolic', 'BP, upper'], ['bpDiastolic', 'BP, lower'], ['pulse', 'Pulse, per minute'], ['tempC', 'Temperature, °C'], ['spo2', 'SpO₂, %'], ['weightKg', 'Weight, kg'], ['heightCm', 'Height, cm']] as const
function VitalsDesk({ pack }: { pack: Pack }) {
  const here = pack.visits.filter((v) => v.status === 'CHECKED_IN' || v.status === 'IN_PROGRESS'), [id, setId] = useState(''), [v, setV] = useState<Record<string, string>>({}), [last, setLast] = useState<{ e: Entry; name: string } | null>(null), s = useSave()
  const name = (x: Visit) => pack.patients.find((p) => p.id === x.patientId)?.fullName ?? 'Patient', visit = here.find((x) => x.id === id), who = visit && pack.patients.find((p) => p.id === visit.patientId)
  const save = (e: FormEvent) => { e.preventDefault(); void s.run(async () => {
    if (!visit) throw new Error('Choose the patient.')
    const r = vitalsEntryInput.safeParse(Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim()).map(([k, x]) => [k, Number(x)])))
    if (!r.success) { const i = r.error.issues[0]!, label = READINGS.find(([k]) => k === i.path[0])?.[1]; throw new Error(label && i.code !== 'custom' ? `${label}: this number cannot be right.` : i.message) }
    const entry = await add('VITALS', { ...(visit.after ? { after: visit.after } : { appointmentId: visit.id }), vitals: r.data })
    setLast({ e: entry, name: name(visit) }); setV({}); setId(''); toast('Saved on this computer')
  }) }
  return (
    <>
      {last && <div role="status" className="mb-4 rounded-2xl bg-brand-50 p-4 text-sm ring-1 ring-brand-200">Vitals of <b>{last.name}</b> are saved as <b>{last.e.localNo}</b>, with the time they were taken.</div>}
      {here.length === 0 ? <Empty>Nobody was checked in when the lists were stored. Patients checked in at another computer during the cut are not here: write their vitals on paper.</Empty> : (
        <form onSubmit={save} onInput={() => s.setError(null)} className="max-w-3xl space-y-5">
          <Field label="Patient" required group><Select ariaLabel="Patient" value={id} onChange={setId} placeholder="Choose who is in front of you" options={here.map((x) => ({ value: x.id, label: name(x), hint: x.tokenNo ? `Token ${x.tokenNo}` : x.provisionalNo ?? undefined }))} /></Field>
          {who && <AllergyLine status={who.allergy.status} allergies={who.allergy.allergies.map((a) => a.text)} />}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">{READINGS.map(([k, label]) => <Field key={k} label={label}><input className={inputCls} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>)}</div>
          {s.error && <p role="alert" className="text-sm text-red-600">{s.error}</p>}
          <Button disabled={s.busy}>{s.busy ? 'Saving…' : 'Save vitals'}</Button>
          <p className="text-xs text-muted">Tell the doctor what you measured. They cannot see it until the connection is back.</p>
        </form>)}
    </>
  )
}

// ───────────── the counter ─────────────
const EMPTY: SaleForm = { lines: [], patient: null, customerName: '', customerPhone: '', prescriber: '', prescriberAddress: '', prescriberRegNo: '', prescriptionSeen: false, percent: 0, reason: '', method: 'CASH', reference: '', paid: false, answers: {} }
function Counter({ pack }: { pack: Pack }) {
  const [f, setF] = useState<SaleForm>(EMPTY), [q, setQ] = useState(''), [last, setLast] = useState<Entry | null>(null), s = useSave(), day = today()
  // Anything that changes the total takes back the tick that the money is there.
  const set = (p: Partial<SaleForm>) => setF((x) => ({ ...x, ...('lines' in p || 'percent' in p ? { paid: false } : {}), ...p }))
  const t = q.trim().toLowerCase(), found = t.length < 2 ? [] : pack.medicines.filter((m) => m.barcode === q.trim() || medName(m).toLowerCase().includes(t) || (m.genericName ?? '').toLowerCase().includes(t)).slice(0, 12)
  const alerts = useMemo(() => (f.lines.length ? saleAlerts(pack, f.lines, f.patient) : []), [pack, f.lines, f.patient]), asked = alerts.filter((a) => a.level !== 'INFO'), sum = totals(pack, f.lines, f.percent || 0)
  const scheduled = f.lines.some((l) => pack.medicines.find((m) => m.id === l.medicineId)?.scheduleClass !== 'NONE')
  const put = (id: string) => { setQ(''); set({ lines: f.lines.some((l) => l.medicineId === id) ? f.lines.map((l) => (l.medicineId === id ? { ...l, qty: l.qty + 1 } : l)) : [...f.lines, { medicineId: id, qty: 1 }] }) }
  const save = (e: FormEvent) => { e.preventDefault(); void s.run(async () => {
    const keys = new Set(asked.map((a) => a.key)), form = { ...f, answers: Object.fromEntries(Object.entries(f.answers).filter(([k]) => keys.has(k))) }, wrong = saleProblem(pack, form, day, alerts)
    if (wrong) throw new Error(wrong)
    const entry = await add('SALE', salePayload(pack, form, day))
    printHtml(salePaper(work()?.pack ?? pack, entry)); setLast(entry); setF(EMPTY); toast(`Saved on this computer: ${entry.localNo}`)
  }) }
  const stop: [string, string][] = [['Sell on credit', 'What the patient already owes is not known here. Take the full amount, or keep the medicines until the connection is back.'], ['Take a return or give a refund', 'The first bill is on the server, so the same strip could be refunded twice. Keep the medicines apart with the bill number and do it when the connection is back.'], ['Sell from a doctor\'s prescription in the system', 'Signed prescriptions are not stored here. Sell from the paper one, and enter the prescriber.'], ['Close the shift', 'The sales of this cut are not in the drawer\'s count yet. Close it once everything has been sent.']]
  if (!pack.shiftId) return <><Notice title="Your shift was not open when the connection went">There is no drawer to put the money in, so nothing can be sold on this computer in this cut. Use a computer where a shift is open, or write the sale on paper.</Notice><NotNow items={stop} /></>
  return (
    <>
      {last && <Done entry={last} what="Sold" onPrint={() => printHtml(salePaper(pack, last))} />}
      <form onSubmit={save} onInput={() => s.setError(null)} className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-4">
          <div><SearchBox value={q} onChange={setQ} label="Find a medicine" placeholder="Medicine name or barcode" />
            {t.length > 1 && <ul className="mt-2 divide-y divide-line rounded-2xl ring-1 ring-line">{found.length === 0 ? <li className="p-3 text-sm text-muted">Nothing in the stored stock matches.</li> : found.map((m) => <li key={m.id}><button type="button" onClick={() => put(m.id)} className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-surface focus-visible:bg-surface"><span className="min-w-0 flex-1"><b>{medName(m)}</b>{m.genericName && <span className="block text-xs text-muted">{m.genericName}</span>}</span><span className="text-xs text-muted">{inStock(m, day)} left{m.rack ? ` · ${m.rack}` : ''}</span><span className="tabular-nums">{rupees(m.pricePaise)}</span></button></li>)}</ul>}</div>
          <Table label="This sale" minWidth={460} head={['Medicine', { label: 'Quantity', right: true }, { label: 'Amount', right: true }, { label: '', sr: 'Remove' }]} empty={f.lines.length ? undefined : <Empty>Search for a medicine to begin.</Empty>}>
            {f.lines.map((l) => { const m = pack.medicines.find((x) => x.id === l.medicineId)!; return (
              <tr key={l.medicineId}><td><b>{medName(m)}</b> {m.scheduleClass !== 'NONE' && <Pill className="bg-amber-100 text-amber-800">{m.scheduleClass === 'UNCLASSIFIED' ? 'Prescription' : `Schedule ${m.scheduleClass}`}</Pill>}<span className="block text-xs text-muted">{rupees(m.pricePaise)} per {m.unitLabel}, {inStock(m, day)} left</span></td>
                <td className="text-right"><input aria-label={`Quantity of ${medName(m)}`} className={`${inputCls} ml-auto !w-24 text-right`} inputMode="numeric" value={l.qty || ''} onChange={(e) => set({ lines: f.lines.map((x) => (x === l ? { ...l, qty: Number(e.target.value.replace(/\D/g, '').slice(0, 5)) } : x)) })} /></td>
                <td className="text-right tabular-nums">{rupees(m.pricePaise * l.qty)}</td><td className="text-right"><button type="button" aria-label={`Remove ${medName(m)}`} onClick={() => set({ lines: f.lines.filter((x) => x !== l) })} className="grid size-11 place-items-center rounded-lg text-muted outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><Trash2 size={16} /></button></td></tr>) })}
          </Table>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Patient of today" hint="So that allergies are checked" group><Select ariaLabel="Patient of today" value={f.patient?.id ?? ''} onChange={(v) => set({ patient: pack.patients.find((p) => p.id === v) ?? null })} options={[{ value: '', label: 'Not on the list' }, ...pack.patients.map((p) => ({ value: p.id, label: p.fullName, hint: p.patientNo }))]} /></Field>
            {!f.patient && <Field label="Customer's name" required={scheduled}><input className={inputCls} value={f.customerName} maxLength={100} onChange={(e) => set({ customerName: e.target.value })} /></Field>}
            {!f.patient && <Field label="Customer's phone"><input className={inputCls} inputMode="numeric" value={f.customerPhone} onChange={(e) => set({ customerPhone: phoneOnly(e.target.value) })} /></Field>}
          </div>
          {f.patient ? <AllergyLine status={f.patient.allergy.status} allergies={f.patient.allergy.allergies.map((a) => a.text)} /> : f.lines.length > 0 && <p className="text-sm text-amber-800">Allergies are not checked for somebody who is not on the list. Ask them.</p>}
          {asked.length > 0 && <AlertAnswers alerts={asked} answers={f.answers} onAnswer={(k, v) => setF((x) => { const a = { ...x.answers }; if (v === undefined) delete a[k]; else a[k] = v; return { ...x, answers: a } })} />}
          {alerts.filter((a) => a.level === 'INFO').map((a) => <AlertNote key={a.key} alert={a} />)}
          {f.lines.length > 0 && <p className="text-xs text-muted">Compared with the stored allergies and with each other. What else the patient takes is checked when the connection is back.</p>}
          {scheduled && <div className="space-y-3 rounded-2xl p-4 ring-1 ring-line"><label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={f.prescriptionSeen} onChange={(e) => set({ prescriptionSeen: e.target.checked })} />I have the prescription in my hand</label>
            <div className="grid gap-4 sm:grid-cols-2"><Field label="Prescriber" required><input className={inputCls} value={f.prescriber} maxLength={100} onChange={(e) => set({ prescriber: e.target.value })} /></Field><Field label="Registration number"><input className={inputCls} value={f.prescriberRegNo} maxLength={40} onChange={(e) => set({ prescriberRegNo: e.target.value })} /></Field><Field label="Prescriber's address" className="sm:col-span-2" hint="Needed for Schedule H1 and X"><input className={inputCls} value={f.prescriberAddress} maxLength={300} onChange={(e) => set({ prescriberAddress: e.target.value })} /></Field></div></div>}
        </div>
        <aside className="h-fit space-y-4 rounded-2xl p-4 ring-1 ring-line">
          <Field label="Discount, %" hint={`Up to ${pack.discountLimit}% by yourself`}><input className={inputCls} inputMode="decimal" value={f.percent || ''} onChange={(e) => set({ percent: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 })} /></Field>
          {f.percent > 0 && <Field label="Why the discount" required><input className={inputCls} value={f.reason} maxLength={200} onChange={(e) => set({ reason: e.target.value })} /></Field>}
          <dl className="space-y-1 text-sm"><Sum label="Medicines">{rupees(sum.subtotal)}</Sum>{sum.discount > 0 && <Sum label="Discount">- {rupees(sum.discount)}</Sum>}<Sum label="To pay" big>{rupees(sum.total)}</Sum></dl>
          <Paid method={f.method} setMethod={(m) => set({ method: m })} reference={f.reference} setReference={(r) => set({ reference: r })} ok={f.paid} setOk={(v) => set({ paid: v })} total={sum.total} />
          {s.error && <p role="alert" className="text-sm text-red-600">{s.error}</p>}
          <Button className="w-full" disabled={s.busy || !f.lines.length}>{s.busy ? 'Saving…' : 'Sell and print'}</Button>
        </aside>
      </form>
      <NotNow items={stop} />
    </>
  )
}
const Sum = ({ label, children, big }: { label: string; children: ReactNode; big?: boolean }) => <div className={`flex justify-between gap-4 ${big ? 'border-t border-line pt-2 text-base font-semibold' : ''}`}><dt>{label}</dt><dd className="tabular-nums">{children}</dd></div>

// ───────────── what is on this computer ─────────────
const KIND = { ARRIVAL: 'Arrival', VITALS: 'Vitals', SALE: 'Medicine sale' }
function Entered({ pack }: { pack: Pack }) {
  const { waiting } = useOffline(), [rows, setRows] = useState<Entry[] | null>(null)
  useEffect(() => { void waitingEntries().then((r) => setRows(r.reverse())) }, [waiting])
  if (!rows) return <Loading />
  const paid = (e: Entry) => (e.payload['payment'] ? [e.payload['payment'] as { amountPaise: number }] : ((e.payload['payments'] as { amountPaise: number }[] | undefined) ?? [])).reduce((n, p) => n + p.amountPaise, 0)
  const name = (e: Entry) => { const p = e.payload, v = pack.visits.find((x) => x.after === e.clientId || x.id === p['appointmentId'] || (p['after'] && x.after === p['after'])), id = v?.patientId ?? p['patientId']; return (p['patient'] as { fullName: string } | undefined)?.fullName ?? (p['customerName'] as string | undefined) ?? pack.patients.find((x) => x.id === id || (x.after && x.after === p['after']))?.fullName ?? '' }
  return (
    <>
      <p className="mb-3 text-sm text-muted">Stays on this computer, sealed, until the server has it. Do not clear the browser's data while something waits here.</p>
      <Table label="Waiting to be sent" head={['Number', 'What', 'Name', 'Time', { label: 'Paid', right: true }, { label: '', sr: 'Print' }]} empty={rows.length ? undefined : <Empty>Nothing waits to be sent.</Empty>}>
        {rows.map((e) => <tr key={e.clientId}><td className="font-semibold">{e.localNo}</td><td>{KIND[e.kind]}</td><td>{name(e)}</td><td>{fmtTime(e.capturedAt)}</td><td className="text-right tabular-nums">{paid(e) ? rupees(paid(e)) : ''}</td><td className="text-right">{e.kind !== 'VITALS' && <Button size="sm" variant="ghost" onClick={() => printHtml(e.kind === 'SALE' ? salePaper(pack, e) : arrivalPaper(pack, e))}>Print<span className="sr-only"> {e.localNo}</span></Button>}</td></tr>)}
      </Table>
    </>
  )
}
