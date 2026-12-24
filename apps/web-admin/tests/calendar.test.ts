import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { atMinute, dayHours, istMinutes, istYmd, shiftDay, sideBySide } from '../src/lib/calendar.ts'

describe('the day calendar', () => {
  it('reads every time as India does, whatever zone the computer is in', () => {
    assert.equal(istMinutes('2026-12-24T01:30:00.000Z'), 7 * 60); assert.equal(istMinutes('2026-12-23T18:30:00.000Z'), 0)
    assert.equal(istYmd('2026-12-23T18:30:00.000Z'), '2026-12-24'); assert.equal(shiftDay('2026-12-31', 1), '2027-01-01'); assert.equal(atMinute('2026-12-24', 420).toISOString(), '2026-12-24T01:30:00.000Z')
  })
  it('stretches to the earliest and the latest visit, so none is out of reach', () => {
    assert.deepEqual(dayHours([[540, 1020]], []), { from: 540, to: 1020 })
    assert.deepEqual(dayHours([[540, 1020]], [{ start: 415, end: 430 }, { start: 1205, end: 1220 }]), { from: 360, to: 1260 })
    assert.deepEqual(dayHours([], []), { from: 540, to: 1020 })
    assert.deepEqual(dayHours([], [{ start: 1410, end: 1450 }]), { from: 960, to: 1440 })
  })
  it('puts visits that overlap side by side and leaves the others at full width', () => {
    const p = sideBySide([{ id: 'a', start: 600, end: 615 }, { id: 'b', start: 600, end: 615 }, { id: 'c', start: 610, end: 625 }, { id: 'd', start: 625, end: 640 }])
    assert.deepEqual([p.get('a'), p.get('b'), p.get('c')], [{ lane: 0, lanes: 3 }, { lane: 1, lanes: 3 }, { lane: 2, lanes: 3 }]); assert.deepEqual(p.get('d'), { lane: 0, lanes: 1 })
    const chain = sideBySide([{ id: 'a', start: 0, end: 30 }, { id: 'b', start: 20, end: 50 }, { id: 'c', start: 40, end: 60 }])
    assert.deepEqual(chain.get('c'), { lane: 0, lanes: 2 }, 'the place left by the first is used again')
    for (const [i, x] of [...chain.values()].entries()) assert.ok(x.lane < x.lanes, String(i))
  })
})
