import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_ROLES, can as covers } from '../../../packages/auth/src/index.ts'
import { listedAs, PAGE_NEEDS } from '../src/lib/access.ts'
import { callKey, sentences, toAnnounce, type Called } from '../src/lib/callout.ts'
import { changePct, lineFor, suggestDoctor, viewsFor, waited, type DeskDoctor, type Visit } from '../src/lib/workspace.ts'

const of = (...keys: string[]) => { const p = DEFAULT_ROLES.filter((r) => keys.includes(r.key)).flatMap((r) => r.permissions); return { roles: keys, can: (...w: string[]) => w.some((x) => covers(p, x)), has: () => true } }

describe('what each person sees first', () => {
  it('every built-in role gets the screen of its own work', () => {
    const seen = Object.fromEntries(DEFAULT_ROLES.map((r) => [r.key, viewsFor(of(r.key))[0]]))
    assert.deepEqual(seen, { OWNER: 'manage', ADMIN: 'manage', DOCTOR: 'doctor', NURSE: 'nurse', RECEPTIONIST: 'desk', INSURANCE_DESK: 'insurance', PHARMACIST: 'pharmacy', CASHIER: 'pharmacy', PATHOLOGIST: 'lab', LAB_TECH: 'lab',
      // The optional modules have no screen of their own here: these people start from a list of their pages.
      RADIOLOGIST: 'general', QUALITY: 'general', RADIOGRAPHER: 'general', MRD: 'general', ACCOUNTANT: 'general', DIETITIAN: 'general', KITCHEN: 'general', BIOMEDICAL: 'general', CSSD: 'general' })
  })
  it('two kinds of work give two screens, and a role the hospital made itself goes by what it may do', () => {
    assert.deepEqual(viewsFor(of('OWNER', 'DOCTOR')), ['doctor', 'manage'])
    assert.deepEqual(viewsFor({ roles: ['HELP_DESK'], can: (...p) => p.includes('appointments:write') || p.includes('lab:write'), has: () => true }), ['desk', 'lab'])
    assert.deepEqual(viewsFor({ roles: ['GUARD'], can: () => false, has: () => true }), ['general'])
    assert.deepEqual(viewsFor({ ...of('LAB_TECH'), has: () => false }), ['general'], 'a module that is off has no screen')
  })
  it('a module outside the plan is offered only to the person who can change the plan', () => {
    const lab = { to: '/lab', feature: 'lab' }, off = { hasFeature: () => false, isReadOnly: () => false }
    assert.equal(listedAs(lab, { ...off, can: of('OWNER').can }), 'upgrade'); assert.equal(listedAs(lab, { ...off, can: of('ADMIN').can }), null); assert.equal(listedAs(lab, { ...off, can: of('LAB_TECH').can }), null)
    assert.equal(listedAs(lab, { hasFeature: () => false, isReadOnly: () => true, can: of('LAB_TECH').can }), 'read-only')
    assert.equal(listedAs(lab, { hasFeature: () => true, isReadOnly: () => false, can: of('CASHIER').can }), null)
    assert.ok(Object.keys(PAGE_NEEDS).every((p) => p.startsWith('/')))
  })
  it('compares only with a figure worth comparing with', () => {
    assert.equal(changePct(12, 2), undefined); assert.equal(changePct(12, 0), undefined); assert.equal(changePct(12, 10), 20); assert.equal(changePct(5, 20), -75)
  })
  it('says how long someone has waited', () => {
    const now = Date.parse('2026-12-24T10:00:00Z')
    assert.equal(waited('2026-12-24T09:59:40Z', now), 'under a minute'); assert.equal(waited('2026-12-24T09:52:00Z', now), '8 min'); assert.equal(waited('2026-12-24T08:40:00Z', now), '1 h 20 min'); assert.equal(waited('2026-12-24T09:00:00Z', now), '1 h'); assert.equal(waited('2026-12-22T09:00:00Z', now), '2 days'); assert.equal(waited('2026-12-24T10:01:00Z', now), 'under a minute')
  })
})

describe('the line and the suggestion', () => {
  const v = (id: string, doctorId: string | null, status = 'CHECKED_IN', channel = 'IN_PERSON') => ({ id, doctorId, status, channel }) as Visit
  const d = (id: string, onLeave = false) => ({ id, onLeave }) as DeskDoctor
  it("a doctor's line holds their own patients, then those booked with nobody", () => {
    assert.deepEqual(lineFor([v('1', null), v('2', 'b'), v('3', 'a'), v('4', 'a', 'SCHEDULED'), v('5', 'a', 'CHECKED_IN', 'TELE')], 'a').map((x) => x.id), ['3', '1'])
  })
  it('suggests the doctor who is known, never one on leave, and guesses only when there is one', () => {
    assert.equal(suggestDoctor([d('a'), d('b')], { booked: 'b', last: 'a' }), 'b'); assert.equal(suggestDoctor([d('a'), d('b', true), d('c')], { last: 'b' }), undefined)
    assert.equal(suggestDoctor([d('a'), d('b')], {}), undefined); assert.equal(suggestDoctor([d('a'), d('b', true)], {}), 'a'); assert.equal(suggestDoctor([], {}), undefined)
  })
})

describe('the voice in the waiting room', () => {
  const c = (token: number, calledAt: string, x: Partial<Called> = {}): Called => ({ token, doctor: 'Dr Asha Rao', room: 'Room 2', calledAt, ...x })
  it('announces each call once, and again when the patient is called again', () => {
    const first = c(5, '2026-12-24T10:00:00Z'), heard = new Set([callKey(first)])
    assert.deepEqual(toAnnounce([first], heard), []); assert.equal(toAnnounce([{ ...first, calledAt: '2026-12-24T10:03:00Z' }], heard).length, 1)
    assert.deepEqual(toAnnounce([c(9, '2026-12-24T10:05:00Z'), c(8, '2026-12-24T10:04:00Z')], heard).map((x) => x.token), [8, 9])
  })
  it('speaks the token, the doctor and the room in the languages chosen, and never a name', () => {
    const s = sentences(c(107, 'x', { name: 'Lakshmi N.' }), 'BOTH')
    assert.deepEqual(s.map((x) => x.lang), ['en-IN', 'hi-IN']); assert.equal(s[0]!.text, 'Token number 1 0 7. Please go to Doctor Asha Rao, Room 2.'); assert.match(s[1]!.text, /टोकन नंबर 1 0 7।.*कमरा 2/)
    assert.ok(!JSON.stringify(s).includes('Lakshmi')); assert.equal(sentences(c(7, 'x', { doctor: null, room: null }), 'EN')[0]!.text, 'Token number 7. Please go to the doctor.'); assert.equal(sentences(c(7, 'x'), 'HI').length, 1)
  })
})
