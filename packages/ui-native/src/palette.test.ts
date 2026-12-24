import assert from 'node:assert/strict'
import { it } from 'node:test'
import { dark, light } from './palette'

const lum = (h: string) => { const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]! }
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05) }

it('every pair of text and background can be read, by day and by night (WCAG 2.2 AA)', () => {
  const low: string[] = []
  for (const [name, p] of Object.entries({ light, dark })) {
    const pairs: [string, string][] = [
      ...[p.bg, p.card, p.raised].flatMap((b): [string, string][] => [[p.ink, b], [p.muted, b], [p.brandText, b], [p.red, b]]),
      [p.onBrand, p.brand], [p.brandText, p.brandSoft], [p.ink, p.brandSoft], [p.muted, p.brandSoft], [p.red, p.redSoft], [p.ink, p.redSoft], [p.amber, p.amberSoft], [p.ink, p.amberSoft], [p.sky, p.skySoft], [p.ink, p.skySoft], [p.green, p.greenSoft], [p.ink, p.greenSoft], [p.grey, p.greySoft], [p.amber, p.card],
    ]
    for (const [a, b] of pairs) if (ratio(a, b) < 4.5) low.push(`${name} ${a} on ${b}: ${ratio(a, b).toFixed(2)}`)
    for (const b of [p.bg, p.card]) if (ratio(p.edge, b) < 3) low.push(`${name} edge ${p.edge} on ${b}: ${ratio(p.edge, b).toFixed(2)}`)
  }
  assert.deepEqual(low, [])
})
