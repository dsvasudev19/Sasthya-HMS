import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { after, pickBatches, pinProblem, provisionalNo, saleAlerts, salePayload, saleProblem, totals, type Med, type Pack, type Person, type SaleForm } from '../src/offline/rules'
import { importKey, newComputerKey, openBytes, openJson, pinKey, salt, sealBytes, sealJson } from '../src/offline/seal'

const med = (id: string, more: Partial<Med> = {}): Med => ({ id, name: 'Paracetamol', genericName: 'Paracetamol', strength: '500 mg', unitLabel: 'tablet', packSize: 10, packLabel: 'strip', pricePaise: 200, gstPercent: 5, taxCategory: 'TAXABLE', scheduleClass: 'NONE', barcode: null, rack: null, batches: [{ id: `${id}-late`, no: 'B2', expiry: '2028-01-01', qty: 10 }, { id: `${id}-soon`, no: 'B1', expiry: '2027-02-01', qty: 4 }, { id: `${id}-gone`, no: 'B0', expiry: '2026-12-01', qty: 50 }], ...more })
const today = '2026-12-28'
const person: Person = { id: 'p1', patientNo: 'X-1', fullName: 'Asha Example', gender: 'FEMALE', dateOfBirth: null, dobEstimated: false, phone: null, allergy: { status: 'NONE_KNOWN', allergies: [] } }
const pack = (medicines: Med[], more: Partial<Pack> = {}): Pack => ({ now: '', day: today, hours: 24, idleMinutes: 15, computer: { id: 'c', code: '01', label: 'Desk', branchId: 'b' }, person: { id: 'me', name: 'Me' }, hospital: { name: 'H', branch: '', address: '', phone: '', licence: '' }, can: { list: true, desk: true, register: true, fee: true, vitals: true, sell: true }, doctors: [], anyDoctorFeePaise: 0, visits: [], patients: [person], medicines, rules: [], shiftId: 's', discountLimit: 10, ahead: 0, ...more })
const form = (more: Partial<SaleForm> = {}): SaleForm => ({ lines: [{ medicineId: 'm', qty: 6 }], patient: person, customerName: '', customerPhone: '', prescriber: '', prescriberAddress: '', prescriberRegNo: '', prescriptionSeen: false, percent: 0, reason: '', method: 'CASH', reference: '', paid: true, answers: {}, ...more })
const problem = (p: Pack, f: SaleForm) => saleProblem(p, f, today, saleAlerts(p, f.lines, f.patient))

describe('the counter in a cut', () => {
  it('takes the batch that expires first, never an expired one, and never more than is stored', () => {
    assert.deepEqual(pickBatches(med('m'), 6, today), [{ batchId: 'm-soon', qty: 4 }, { batchId: 'm-late', qty: 2 }])
    assert.equal(pickBatches(med('m'), 15, today), null)
    assert.match(problem(pack([med('m')]), form({ lines: [{ medicineId: 'm', qty: 15 }] }))!, /only 14/i)
  })
  it('stops where the ordinary counter stops, and where only a connection could decide', () => {
    const p = pack([med('m')]), h1 = pack([med('m', { scheduleClass: 'H1' })])
    assert.equal(problem(p, form()), null)
    assert.match(problem(pack([med('m')], { shiftId: null }), form())!, /shift was not open/i)
    assert.match(problem(p, form({ paid: false }))!, /cash/i); assert.match(problem(p, form({ paid: false, method: 'UPI' }))!, /seen the payment arrive/i)
    assert.match(problem(p, form({ percent: 11, reason: 'Friend' }))!, /up to 10%/i); assert.match(problem(p, form({ percent: 5 }))!, /say why/i)
    assert.match(problem(h1, form())!, /in your hand/i); assert.match(problem(h1, form({ prescriptionSeen: true, prescriber: 'Dr X' }))!, /address/i)
    assert.equal(problem(h1, form({ prescriptionSeen: true, prescriber: 'Dr X', prescriberAddress: 'Town' })), null)
  })
  it('compares with the stored allergies, and a clash needs a written reason', () => {
    const p = pack([med('m', { name: 'Amoxy', genericName: 'Amoxicillin' })]), f = form({ patient: { ...person, allergy: { status: 'RECORDED', allergies: [{ text: 'Penicillin', reaction: null, severity: null }] } } }), [a] = saleAlerts(p, f.lines, f.patient)
    assert.equal(a!.level, 'STOP'); assert.match(problem(p, f)!, /at least ten letters/i)
    assert.equal(problem(p, { ...f, answers: { [a!.key]: 'Taken before without trouble' } }), null)
  })
  it('sends price, tax and batches as they were, the full amount, and lowers the stored stock', () => {
    const p = pack([med('m')]), f = form({ percent: 10, reason: 'Staff' }), sent = salePayload(p, f, today) as { items: object[]; payments: { amountPaise: number }[] }
    assert.deepEqual(totals(p, f.lines, 10), { subtotal: 1200, discount: 120, total: 1080 }); assert.equal(sent.payments[0]!.amountPaise, 1080)
    assert.deepEqual(sent.items[0], { medicineId: 'm', qty: 6, pricePaise: 200, gstPercent: 5, taxCategory: 'TAXABLE', batches: [{ batchId: 'm-soon', qty: 4 }, { batchId: 'm-late', qty: 2 }] })
    const left = after(p, { clientId: 'e', kind: 'SALE', localNo: provisionalNo('01', 1), capturedAt: '', payload: sent })
    assert.deepEqual(left.medicines[0]!.batches.map((b) => b.qty), [8, 0, 50])
  })
})

describe('what is stored', () => {
  it('opens only with the PIN on the computer that sealed it, and not under another label', async () => {
    const raw = crypto.getRandomValues(new Uint8Array(32)), s = salt(), computer = await newComputerKey(), box = await sealBytes(await pinKey('730518', s), raw, 'pin:me')
    assert.deepEqual(new Uint8Array(await openBytes(await pinKey('730518', s), box, 'pin:me')), raw)
    await assert.rejects(openBytes(await pinKey('730519', s), box, 'pin:me')); await assert.rejects(openBytes(await pinKey('730518', s), box, 'pin:other'))
    await assert.rejects(crypto.subtle.exportKey('raw', computer))
    const key = await importKey(raw), sealed = await sealJson(key, { name: 'Asha' }, 'x')
    assert.ok(!Buffer.from(sealed.data).toString('latin1').includes('Asha')); assert.deepEqual(await openJson(key, sealed, 'x'), { name: 'Asha' }); await assert.rejects(openJson(await importKey(crypto.getRandomValues(new Uint8Array(32))), sealed, 'x'))
  })
  it('refuses PINs that anybody would try first', () => {
    for (const p of ['12345', '123456', '654321', '000000', '121212', 'abcdef']) assert.ok(pinProblem(p), p)
    assert.equal(pinProblem('730518'), null)
  })
})
