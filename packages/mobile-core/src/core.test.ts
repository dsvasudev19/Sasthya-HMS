import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { createClient, resolveApiUrl, type Secrets } from './client'
import { ApiError, sayIssues } from './errors'
import { place } from './notice'
import { createOutbox, type Draft } from './outbox'
import { createCache, createVault, type Files } from './vault'
import { readVitals, TRIAGE_VITALS, VISIT_VITALS } from './vitals'
import { ago, clock, day, istToday, longDate, stamp } from './when'
import { randomFromUuids } from './random'

const memSecrets = (init: Record<string, string> = {}) => { const m = new Map(Object.entries(init)); return { m, get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => { m.set(k, v) }, remove: async (k: string) => { m.delete(k) } } satisfies Secrets & { m: Map<string, string> } }
const memFiles = () => { const m = new Map<string, Uint8Array>(); return { m, read: async (n: string) => m.get(n) ?? null, write: async (n: string, d: Uint8Array) => { m.set(n, d) }, remove: async (n: string) => { m.delete(n) }, list: async () => [...m.keys()] } satisfies Files & { m: Map<string, Uint8Array> } }
const random = (n: number) => new Uint8Array(randomBytes(n))
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const down = () => { throw new TypeError('Network request failed') }

/** A server that hands out tokens t1, t2, ... and refuses older ones. */
function fakeServer() {
  const s = { valid: 't1', refresh: 'r1', n: 1, refreshes: 0, calls: [] as string[], mode: 'up' as 'up' | 'down' | 'html' | 'busy' | 'ended' | 'lostAnswer' }
  const fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname, auth = (init.headers as Record<string, string>)['authorization']
    s.calls.push(path)
    if (s.mode === 'down') down()
    if (s.mode === 'html') return new Response('<html>Sign in to Hospital-Guest</html>', { status: 200 })
    if (path === '/auth/refresh') {
      s.refreshes++
      if (s.mode === 'busy') return new Response('Bad gateway', { status: 502 })
      if (s.mode === 'ended') return json(401, { error: 'Session expired', code: 'SESSION_ENDED' })
      const sent = JSON.parse(String(init.body)).refreshToken
      if (s.mode === 'lostAnswer') { s.mode = 'down'; down() }
      assert.equal(sent, s.refresh)
      s.n++; s.valid = `t${s.n}`; s.refresh = `r${s.n}`
      return json(200, { token: s.valid, refreshToken: s.refresh })
    }
    if (auth !== `Bearer ${s.valid}`) return json(401, { error: 'Unauthorized', code: 'TOKEN_EXPIRED' })
    return json(200, { ok: path })
  }) as unknown as typeof globalThis.fetch
  return { s, fetch }
}
const signedIn = (extra: Partial<Parameters<typeof createClient>[0]> = {}, tokens = { token: 't1', refreshToken: 'r1' }) => {
  const server = fakeServer(), secrets = memSecrets({ s: JSON.stringify(tokens) }), lost: (string | undefined)[] = []
  const make = () => createClient({ baseUrl: 'http://x', secrets, sessionKey: 's', refreshPath: '/auth/refresh', fetch: server.fetch, onSessionLost: (c) => lost.push(c), ...extra })
  return { ...server, secrets, lost, c: make(), restart: make }
}

describe('staying signed in', () => {
  it('no answer, a Wi-Fi sign-in page or a busy server never ends a sign-in', async () => {
    const { s, c, secrets, lost } = signedIn()
    s.valid = 't9' // the access token is out of date, so every call first has to renew
    for (const mode of ['down', 'html', 'busy'] as const) {
      s.mode = mode
      await assert.rejects(c.api('/me'), (e: ApiError) => e.unreachable, mode)
      assert.equal(JSON.parse(secrets.m.get('s')!).refreshToken, 'r1', mode)
    }
    assert.deepEqual(lost, [])
    s.mode = 'up'
    assert.deepEqual(await c.api('/me'), { ok: '/me' })
    assert.equal(JSON.parse(secrets.m.get('s')!).token, 't2')
  })

  it('only the server\'s own refusal does, once, with its reason', async () => {
    const { s, c, secrets, lost } = signedIn()
    s.valid = 't9'; s.mode = 'ended'
    await Promise.allSettled([c.api('/a'), c.api('/b')])
    assert.deepEqual(lost, ['SESSION_ENDED'])
    assert.equal(secrets.m.has('s'), false)
  })

  it('ten requests waking together renew once', async () => {
    const { s, c } = signedIn(); s.valid = 't9'
    await Promise.all(Array.from({ length: 10 }, (_, i) => c.api(`/p${i}`)))
    assert.equal(s.refreshes, 1)
  })

  it('an app killed while renewing starts again with what it had, and both tokens are always from the same pair', async () => {
    const { s, c, restart, secrets } = signedIn(); s.valid = 't9'; s.mode = 'lostAnswer'
    await assert.rejects(c.api('/me'))
    s.mode = 'up'; s.refresh = 'r1'
    assert.deepEqual(await restart().api('/me'), { ok: '/me' })
    const kept = JSON.parse(secrets.m.get('s')!); assert.equal(kept.token.slice(1), kept.refreshToken.slice(1))
  })

  it('signing out while a renewal is under way stays signed out', async () => {
    const { s, c, secrets } = signedIn(); s.valid = 't9'
    const p = c.api('/me').catch(() => undefined); await c.forget(); await p
    assert.equal(secrets.m.has('s'), false)
  })

  it('takes over the sign-in of the earlier version of the app', async () => {
    const secrets = memSecrets({ old: 't1', 'old.refresh': 'r1' }), server = fakeServer()
    const c = createClient({ baseUrl: 'http://x', secrets, sessionKey: 's', oldKeys: { token: 'old', refresh: 'old.refresh' }, refreshPath: '/auth/refresh', fetch: server.fetch })
    assert.deepEqual(await c.api('/me'), { ok: '/me' }); assert.deepEqual([...secrets.m.keys()], ['s'])
  })

  it('a wrong password on a sign-in route is not the end of the session', async () => {
    const secrets = memSecrets({ s: '{"token":"t1"}' }), lost: unknown[] = []
    const c = createClient({ baseUrl: 'http://x', secrets, sessionKey: 's', onSessionLost: (x) => lost.push(x), fetch: (async () => json(401, { error: 'Current password is wrong' })) as unknown as typeof fetch })
    await assert.rejects(c.api('/auth/change-password', { method: 'POST' }), /Current password/); assert.deepEqual(lost, []); assert.ok(secrets.m.has('s'))
  })

  it('gives up on a request that hangs, and says so', async () => {
    const c = createClient({ baseUrl: 'http://x', secrets: memSecrets(), sessionKey: 's', timeoutMs: 20, fetch: ((_: string, i: RequestInit) => new Promise((_r, no) => i.signal!.addEventListener('abort', () => no(new Error('aborted'))))) as unknown as typeof fetch })
    await assert.rejects(c.api('/x'), (e: ApiError) => e.status === 0 && /too slow/.test(e.message))
  })

  it('tells the time by the server, whatever the phone thinks', async () => {
    const c = createClient({ baseUrl: 'http://x', secrets: memSecrets(), sessionKey: 's', now: () => Date.parse('2020-01-01T00:00:00Z'), fetch: (async () => json(200, {}, { date: 'Thu, 24 Dec 2026 10:00:00 GMT' })) as unknown as typeof fetch })
    await c.api('/x'); assert.equal(new Date(c.now()).toISOString(), '2026-12-24T10:00:00.000Z')
  })

  it('a release build without a safe address says so', () => {
    assert.equal(resolveApiUrl(undefined, true, 'android').url, 'http://10.0.2.2:4000')
    assert.ok(resolveApiUrl(undefined, false, 'ios').problem); assert.ok(resolveApiUrl('http://api.example.in', false, 'ios').problem)
    assert.deepEqual(resolveApiUrl('https://api.example.in/', false, 'ios'), { url: 'https://api.example.in', problem: null })
  })

  it('says what is wrong in words', () => {
    assert.equal(sayIssues([{ code: 'too_big', maximum: 300, path: ['bpSystolic'], message: 'Too big: expected number to be <=300' }]), 'Upper blood pressure must be 300 or less')
    assert.equal(sayIssues([{ path: ['x'], message: 'Choose a time in the future' }]), 'Choose a time in the future')
  })
})

describe('health data on the phone', () => {
  const vault = (files = memFiles(), secrets = memSecrets()) => ({ files, secrets, v: createVault({ files, secrets, keyName: 'k', random }) })

  it('is unreadable without the key, and cannot be moved from one name to another', async () => {
    const { files, secrets, v } = vault(); await v.putJson('a', { name: 'Sita Devi', allergy: 'Penicillin' })
    const raw = files.m.get('a')!
    assert.ok(!Buffer.from(raw).toString('latin1').includes('Sita'))
    assert.deepEqual(await v.getJson('a'), { name: 'Sita Devi', allergy: 'Penicillin' })
    files.m.set('b', raw); assert.equal(await v.getJson('b'), null, 'sealed for another name')
    const bent = raw.slice(); bent[40]! ^= 1; files.m.set('a', bent); assert.equal(await v.getJson('a'), null, 'changed on the disk')
    files.m.set('a', raw); assert.deepEqual((await createVault({ files, secrets, keyName: 'k', random }).getJson<{ name: string }>('a'))!.name, 'Sita Devi', 'after a restart')
    assert.equal(await createVault({ files, secrets: memSecrets(), keyName: 'k', random }).getJson('a'), null, 'with another key')
  })

  it('clearing removes the key and every file, and a save already on its way does not bring anything back', async () => {
    const { files, secrets, v } = vault(); await v.putJson('a', 1)
    const late = v.putJson('b', 2), gone = v.clear(), later = v.putJson('c', 3); await Promise.all([late, gone, later])
    assert.deepEqual([...files.m.keys()], ['c']); assert.ok(secrets.m.get('k')); assert.equal(await v.getJson('a'), null)
  })

  it('shows a list with the time it was true, only to the person who loaded it, and not for ever', async () => {
    let now = 1_000_000_000_000
    const c = createCache({ vault: vault().v, now: () => now, maxAgeMs: 3_600_000 })
    await c.put('nurse@h1', '/queue', ['a'])
    now += 60_000
    assert.deepEqual(await c.get('nurse@h1', '/queue'), { data: ['a'], asOf: 1_000_000_000_000 })
    assert.equal(await c.get('nurse@h2', '/queue'), null); assert.equal(await c.get('other@h1', '/queue'), null)
    now += 3_600_000; assert.equal(await c.get('nurse@h1', '/queue'), null)
  })
})

describe('work that waits for a connection', () => {
  const draft = (over: Partial<Draft> = {}): Draft => ({ kind: 'ward-note', method: 'POST', path: '/ipd/admissions/1/notes', body: { kind: 'NOTE', text: 'Slept well' }, title: 'Nursing note', who: 'Ravi', ...over })
  const by = { owner: 'n1@h1', branchId: 'b1' }
  const box = (send: (id: string, file: Uint8Array | null, body: Record<string, unknown>) => any, files = memFiles(), secrets = memSecrets()) => {
    let now = Date.parse('2026-12-24T10:00:00Z')
    const make = () => createOutbox({ vault: createVault({ files, secrets, keyName: 'k', random }), now: () => now, uuid: () => randomUUID(), send: async (e, f) => send(e.id, f, e.body) })
    return { b: make(), restart: make, files, tick: (ms: number) => { now += ms } }
  }

  it('goes straight through when there is one', async () => {
    const x = box(() => ({ id: 'note' })); assert.deepEqual(await x.b.submit(draft(), by), { state: 'sent', result: { id: 'note' } }); assert.equal(x.files.m.size, 0)
  })

  it('survives the app being closed, and is sent once with the same id and time however often the answer is lost', async () => {
    let up = false; const got: string[] = []
    const send = (id: string) => { got.push(id); if (!up) throw new ApiError(0, 'offline'); return {} }
    const x = box(send); const r = await x.b.submit(draft(), by); assert.equal(r.state, 'waiting')
    const again = x.restart(); const [e] = await again.list(by.owner); assert.equal(e!.at, Date.parse('2026-12-24T10:00:00Z'))
    await again.flush(by.owner); up = true; await Promise.all([again.flush(by.owner), again.flush(by.owner)])
    assert.equal(got.length, 3); assert.equal(new Set(got).size, 1); assert.deepEqual(await again.list(by.owner), [])
  })

  it('a refusal while the person is looking at the form keeps nothing; one that comes later is kept for them to see', async () => {
    let answer: ApiError | null = new ApiError(400, 'Pulse must be 250 or less')
    const x = box(() => { if (answer) throw answer; return {} })
    await assert.rejects(x.b.submit(draft(), by), /Pulse/); assert.deepEqual(await x.b.list(by.owner), [])
    answer = new ApiError(0, 'offline'); await x.b.submit(draft({ kind: 'visit-vitals' }), by); await x.b.submit(draft(), by)
    answer = new ApiError(409, 'Newer vitals were saved', { code: 'NEWER_READINGS', saved: { pulse: 120 } }); await x.b.flush(by.owner)
    const list = await x.b.list(by.owner); assert.deepEqual(list.map((e) => [e.state, e.error?.code]), [['refused', 'NEWER_READINGS'], ['refused', 'NEWER_READINGS']])
    answer = null; await x.b.flush(by.owner); assert.equal((await x.b.list(by.owner)).length, 2, 'a refused entry never goes by itself')
    await x.b.retry(list[0]!.id, { replaceNewer: true }); await x.b.discard(list[1]!.id); await x.b.flush(by.owner); assert.deepEqual(await x.b.list(by.owner), [])
  })

  it('waits for the person who made it, on a phone the ward shares', async () => {
    let up = false; const x = box(() => { if (!up) throw new ApiError(0, 'offline'); return {} })
    await x.b.submit(draft(), by); up = true; await x.b.flush('n2@h1')
    assert.deepEqual(await x.b.list('n2@h1'), []); assert.equal(await x.b.others('n2@h1'), 1); assert.equal((await x.b.list(by.owner)).length, 1)
  })

  it('stops at the first dead end instead of trying a whole list, and drops an arrival somebody else recorded', async () => {
    let n = 0, answer = new ApiError(0, 'offline'); const x = box(() => { n++; throw answer })
    for (let i = 0; i < 3; i++) await x.b.submit(draft({ kind: 'check-in' }), by)
    n = 0; await x.b.flush(by.owner); assert.equal(n, 1)
    answer = new ApiError(409, 'Already checked in', { code: 'ALREADY' }); await x.b.flush(by.owner); assert.deepEqual(await x.b.list(by.owner), [])
  })

  it('an arrival from yesterday is not sent today', async () => {
    let sent = 0, up = false; const x = box(() => { if (!up) throw new ApiError(0, 'offline'); sent++; return {} })
    await x.b.submit(draft({ kind: 'check-in', until: Date.parse('2026-12-24T18:30:00Z') }), by); x.tick(86_400_000); up = true; await x.b.flush(by.owner)
    assert.equal(sent, 0); assert.equal((await x.b.list(by.owner))[0]!.error!.code, 'TOO_LATE')
  })

  it('keeps a scanned page sealed beside its entry and sends the same bytes', async () => {
    let up = false; let got: Uint8Array | null = null; const page = random(50_000)
    const x = box((_id, f) => { if (!up) throw new ApiError(0, 'offline'); got = f; return {} })
    await x.b.submit(draft({ kind: 'document', file: { bytes: page, name: 'p1.jpg', type: 'image/jpeg' } }), by); assert.equal(x.files.m.size, 2)
    up = true; await x.restart().flush(by.owner); assert.deepEqual(got, page); assert.equal(x.files.m.size, 0)
  })
})

describe('times and chance', () => {
  it('shows Indian time on a phone set to any zone', () => {
    const t = '2026-12-31T18:35:00.000Z' // five past midnight on 1 January in India
    assert.deepEqual([clock(t), day(t), longDate(t), istToday(Date.parse(t))], ['12:05 am', 'Fri 1 Jan', '1 Jan 2027', '2027-01-01'])
    assert.equal(longDate('2026-12-31'), '31 Dec 2026'); assert.equal(longDate('2026-12-31T00:00:00.000Z'), '31 Dec 2026')
    assert.equal(stamp('2026-12-31T10:00:00Z', Date.parse(t)), 'Thu 31 Dec, 3:30 pm'); assert.equal(ago('2026-12-31T16:00:00Z', Date.parse(t)), '2 h 35 min')
  })
  it('makes keys of the right length that never repeat', () => {
    const a = randomFromUuids(32, randomUUID), b = randomFromUuids(56, randomUUID); assert.equal(a.length, 32); assert.equal(b.length, 56); assert.notDeepEqual(a, b.slice(0, 32)); assert.notDeepEqual(b.slice(0, 24), b.slice(32))
  })
})

describe('reading what was typed', () => {
  it('catches typing mistakes and offers Celsius, but never converts by itself', () => {
    const r = readVitals(VISIT_VITALS, { bpSystolic: '1200', pulse: '7a', tempC: '98.6', weightKg: '61,5' })
    assert.deepEqual(r.values, { weightKg: 61.5 }); assert.deepEqual(Object.keys(r.errors).sort(), ['bpSystolic', 'pulse', 'tempC']); assert.deepEqual(r.celsius, { key: 'tempC', value: 37 })
    assert.ok(readVitals(VISIT_VITALS, { bpSystolic: '80', bpDiastolic: '120' }).errors['bpSystolic'])
    assert.deepEqual(readVitals(TRIAGE_VITALS, { systolic: '90' }).errors, {}, 'taken by touch')
    assert.deepEqual(readVitals(VISIT_VITALS, { bpSystolic: '90', bpDiastolic: ' ' }).errors, { bpDiastolic: 'Enter both numbers' }, 'a visit keeps one pressure, so half a new one would pair up with half an old one')
    assert.deepEqual(readVitals(TRIAGE_VITALS, { systolic: '0', diastolic: '0', pulse: '0' }).errors, {})
  })
})

describe('what a notification may open', () => {
  it('is the screen the server names, and otherwise the list of notifications', () => {
    assert.equal(place({ screen: 'lab-alerts', alertId: 'x' }), 'lab-alerts'); assert.equal(place({ screen: 'appointments' }), 'appointments')
    for (const bad of [null, {}, { screen: 'https://example.org' }, { screen: '/patients/1' }, { screen: 7 }, { url: 'lab-alerts' }]) assert.equal(place(bad), 'notifications')
  })
})
