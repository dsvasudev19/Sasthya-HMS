import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { forgetDrafts } from '../src/lib/drafts.ts'
import { confirmProblems, detailProblems, planLine, type Plan, type SignupForm } from '../src/lib/signup.ts'

const good: SignupForm = { hospitalName: 'Asha Clinic', kind: 'CLINIC', ownerName: 'Asha', email: '', phone: '9000000001', planCode: 'STARTER', code: '123456', emailCode: '', password: 'lamp river mango' }

describe('opening an account', () => {
  it('names each thing that is missing or mistyped, and nothing when all is well', () => {
    assert.deepEqual(detailProblems(good), {}); assert.deepEqual(confirmProblems(good), {})
    assert.deepEqual(Object.keys(detailProblems({ ...good, hospitalName: ' A ', ownerName: '', phone: '12345', email: 'asha' })), ['hospitalName', 'ownerName', 'phone', 'email'])
    assert.deepEqual(Object.keys(confirmProblems({ ...good, code: '12', emailCode: '9', password: 'short' })), ['code', 'emailCode', 'password'])
  })
  it('tells what a plan costs and holds from the plan itself', () => {
    const p = (x: Partial<Plan>): Plan => ({ code: 'STARTER', label: 'Starter', monthlyPaise: 1_000_000, perPatientPaise: 0, seats: 10, features: ['pharmacy', 'lab'], ...x })
    assert.deepEqual(planLine(p({})), { price: '₹10,000 a month', holds: 'Appointments, prescriptions and billing, pharmacy and laboratory. Up to 10 staff.' })
    assert.deepEqual(planLine(p({ monthlyPaise: 0, perPatientPaise: 20_000, features: ['tele'], seats: 3 })), { price: '₹200 for each new patient', holds: 'Appointments, prescriptions and billing. Up to 3 staff.' })
    assert.match(planLine(p({ seats: 1000 })).holds, /Any number of staff/)
  })
})

describe('what is left on the computer at sign-out', () => {
  it('drops the work and keeps how the screen looks', () => {
    const m = new Map([['hms.pos.held', '[]'], ['hms.draft.note', 'x'], ['hms.theme', 'dark'], ['hms.pos.view', 'grid'], ['hms.branch', 'b']])
    forgetDrafts({ get length() { return m.size }, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => { m.delete(k) } })
    assert.deepEqual([...m.keys()], ['hms.theme', 'hms.pos.view', 'hms.branch'])
  })
})
