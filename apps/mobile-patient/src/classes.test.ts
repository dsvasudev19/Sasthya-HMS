import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const here = import.meta.dirname, files = [path.join(here, '..', 'App.tsx'), ...['', 'screens'].flatMap((d) => readdirSync(path.join(here, d)).filter((f) => f.endsWith('.tsx')).map((f) => path.join(here, d, f)))]

describe('the classes of the patient app', () => {
  // Each of these becomes a CSS variable or an animation in NativeWind. A view that gains one after it first appeared hangs the development build.
  it('has none that can freeze a screen', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      assert.deepEqual(src.match(/(?<=['"` :])-?(shadow|ring|scale|rotate|translate|skew|transition|animate|blur|drop-shadow|brightness|divide|space-[xy]|bg-gradient)(-[\w[\]./%]+)?(?=['"` ])/g) ?? [], [], path.basename(f))
    }
  })
})
