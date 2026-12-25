import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { areasFor, closedFor, holds, inviteToken, pageFor } from './access'
import { bestSize } from './photo'
import type { Me } from './types'

const me = (permissions: string[], features = ['ipd', 'emergency', 'lab', 'tasks', 'workforce'], over: Partial<Me['tenant']> = {}): Me => ({ permissions, user: { id: 'u', name: 'N', role: 'NURSE', roles: ['NURSE'] }, branches: [], tenant: { id: 't', name: 'H', status: 'ACTIVE', trialEndsAt: null, suspendedReason: null, handoverUntil: null, features, readOnlyFeatures: [], ...over } })

describe('what a person is shown', () => {
  it('follows the permissions from the server, with whole groups and everything', () => {
    assert.ok(holds(['vitals:write'], 'vitals:write') && holds(['lab:*'], 'lab:write') && holds(['*'], 'anything:at_all'))
    assert.ok(!holds(['lab:read'], 'lab:write') && !holds([], 'lab:read') && !holds(['lab:*'], 'labour:read'))
  })
  it('a nurse sees the wards, the desk does not see results, a cashier sees only their own work', () => {
    assert.deepEqual(areasFor(me(['er:read', 'ipd:read', 'appointments:read', 'clinical:read', 'lab:read'])), ['emergency', 'lab-alerts', 'queue', 'ward', 'tasks', 'shifts'])
    assert.deepEqual(areasFor(me(['appointments:read', 'lab:read'])), ['queue', 'tasks', 'shifts'])
    assert.deepEqual(areasFor(me(['pharmacy:pos'])), ['tasks', 'shifts'])
    assert.deepEqual(areasFor(me(['lab:read', 'lab:write'])), ['lab-alerts', 'samples', 'tasks', 'shifts'])
  })
  it('a module that left the plan stays open while patients are in it', () => {
    assert.deepEqual(areasFor(me(['ipd:read'], [])), [])
    assert.deepEqual(areasFor(me(['ipd:read'], [], { readOnlyFeatures: ['ipd'] })), ['ward'])
  })
  it('says when nothing new can be started, and only then', () => {
    const now = Date.parse('2026-12-24T10:00:00Z')
    assert.equal(closedFor(me([]).tenant, now), null)
    assert.equal(closedFor(me([], [], { status: 'TRIAL', trialEndsAt: '2026-12-25T00:00:00Z' }).tenant, now), null)
    assert.match(closedFor(me([], [], { status: 'TRIAL', trialEndsAt: '2026-12-24T00:00:00Z' }).tenant, now)!, /trial has ended.*still work/)
    assert.match(closedFor(me([], [], { status: 'SUSPENDED' }).tenant, now)!, /on hold/)
  })
})
describe('what may open a screen', () => {
  it('only places this person has, and never an address', () => {
    const nurse = me(['clinical:read', 'patients:read'])
    assert.deepEqual(pageFor('/lab?tab=alerts', nurse), { at: 'lab-alerts' })
    assert.deepEqual(pageFor('/patients/0197f3e2-0000-7000-8000-000000000001', nurse), { at: 'patient', id: '0197f3e2-0000-7000-8000-000000000001' })
    assert.equal(pageFor('/lab?tab=alerts', me(['pharmacy:read'])), null)
    for (const bad of ['https://example.org', '/billing', '/patients/../me', 'constructor', '']) assert.equal(pageFor(bad, nurse), null, bad)
  })
  it('an invitation link gives its secret, whichever way it arrives', () => {
    const t = 'abcDEF123_-abcDEF123_-abcDEF'
    for (const s of [`https://hms.example.org/join#${t}`, `  swasthya-staff://x/join#${t} `, t]) assert.equal(inviteToken(s), t)
    for (const s of [null, '', 'https://hms.example.org/join', 'https://hms.example.org/other#' + t, 'short']) assert.equal(inviteToken(s), null)
  })
})

describe('the size of a scanned page', () => {
  it('is the smallest that can still be read, whatever the camera calls its sizes', () => {
    assert.equal(bestSize(['640x480', '4000x3000', '2048x1536', '3264x2448']), '2048x1536')
    assert.equal(bestSize(['640x480', '1280x720']), '1280x720')
    assert.equal(bestSize(['Photo', 'High']), undefined, 'iOS names: leave it to the quality setting')
    assert.equal(bestSize([]), undefined)
  })
})
