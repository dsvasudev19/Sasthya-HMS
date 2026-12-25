import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { say, sayError, STRINGS, type Key } from './strings'
import { TELUGU } from './strings.te'

const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
const here = import.meta.dirname, files = [path.join(here, '..', 'App.tsx'), ...['', 'screens'].flatMap((d) => readdirSync(path.join(here, d)).filter((f) => f.endsWith('.tsx')).map((f) => path.join(here, d, f)))]

describe('the words of the patient app', () => {
  it('has all three languages for everything, with the same places to fill in', () => {
    for (const [key, [en, hi]] of Object.entries(STRINGS)) {
      assert.ok(en.trim() && hi.trim(), key)
      assert.deepEqual(slots(hi), slots(en), key)
      const te = TELUGU[key as Key]
      assert.ok(te?.trim(), key)
      assert.deepEqual(slots(te), slots(en), key)
      assert.match(te, /[\u0C00-\u0C7F]/, `${key} has no Telugu`)
      assert.doesNotMatch(te.replace(/\{\w+\}/g, ''), /[A-Za-z]/, `${key} has English left in the Telugu`)
      assert.match(hi, /[\u0900-\u097F]/, `${key} has no Hindi`)
      assert.doesNotMatch(en, /[\u0900-\u097F]/, `${key} has Hindi in the English`)
      assert.doesNotMatch(hi.replace(/\{\w+\}/g, ''), /[A-Za-z]/, `${key} has English left in the Hindi`)
    }
  })
  it('keeps no sentence outside the table', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      const loose = [...src.matchAll(/>\s*([A-Z][a-z]+(?: [a-z]+)+[^<{]*)</g), ...src.matchAll(/(?:title|label|sub|hint|placeholder|accessibilityLabel|yes|no)="([^"]*[a-z]{3}[^"]*)"/g)].map((m) => m[1])
      assert.deepEqual(loose, [], path.basename(f))
    }
  })
  it('uses every string it has', () => {
    const src = files.map((f) => readFileSync(f, 'utf8')).join('\n') + readFileSync(path.join(here, 'strings.ts'), 'utf8').split('export type Key')[1]
    const made = /^(st|bs|k|m|r|q|s)[A-Z_]+$|^p\dt?$/ // put together from a value the server sends
    assert.deepEqual(Object.keys(STRINGS).filter((k) => !made.test(k) && !new RegExp(`['"]${k}['"]`).test(src)), [])
  })
  it('fills in and leaves an unknown place visible instead of printing "undefined"', () => {
    assert.equal(say('en', 'tokenNo', { n: 4 }), 'Token 4')
    assert.equal(say('hi', 'tokenNo', { n: 4 }), 'टोकन 4')
    assert.equal(say('te', 'tokenNo', { n: 4 }), 'టోకెన్ 4')
    assert.equal(say('en', 'tokenNo' as Key), 'Token {n}')
  })
  it('says what went wrong in the chosen language', () => {
    assert.equal(sayError('hi', { message: 'x', unreachable: true }), STRINGS.noAnswer[1])
    assert.equal(sayError('hi', { message: 'x', code: 'WRONG_YEAR', status: 403 }), STRINGS.yearWrong[1])
    assert.equal(sayError('en', { message: 'Slow down', status: 429, body: { retryAfterSeconds: 130 } }), 'Too many tries. Wait 3 minutes and try again.')
    assert.equal(sayError('en', { message: 'The doctor is on leave', status: 409 }), 'The doctor is on leave')
    assert.ok(sayError('hi', { message: 'The doctor is on leave', status: 409 }).startsWith(STRINGS.failed[1]), 'at least the first words are theirs')
  })
})
