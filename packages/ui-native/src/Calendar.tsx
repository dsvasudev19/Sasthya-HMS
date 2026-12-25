import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { IconButton, T } from './parts'
import { usePalette } from './theme'

const EN = { months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'], days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], prev: 'Month before', next: 'Next month' }
const utc = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const text = (d: Date) => d.toISOString().slice(0, 10)

/** Choosing a day, as 2026-12-24. Works with plain dates only, so no time zone can move the day. Days outside `min` and `max` cannot be pressed. */
export function Calendar({ value, onChange, min, max, words = EN }: { value: string | null; onChange: (ymd: string) => void; min?: string; max?: string; words?: typeof EN }) {
  const p = usePalette()
  const [month, setMonth] = useState(() => { const now = text(new Date()); return (value ?? (min && now < min ? min : max && now > max ? max : now)).slice(0, 7) })
  const first = utc(`${month}-01`), y = first.getUTCFullYear(), m = first.getUTCMonth()
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const shift = (n: number) => setMonth(text(new Date(Date.UTC(y, m + n, 1))).slice(0, 7))
  const cells: (number | null)[] = [...Array<null>(first.getUTCDay()).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  while (cells.length % 7) cells.push(null)
  const canPrev = !min || month > min.slice(0, 7), canNext = !max || month < max.slice(0, 7)
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {canPrev ? <IconButton icon="chevron-back" label={words.prev} onPress={() => shift(-1)} /> : <View style={{ width: 48 }} />}
        <View style={{ flex: 1 }}><T bold center>{`${words.months[m]} ${y}`}</T></View>
        {canNext ? <IconButton icon="chevron-forward" label={words.next} onPress={() => shift(1)} /> : <View style={{ width: 48 }} />}
      </View>
      <View style={{ flexDirection: 'row' }}>{words.days.map((d) => <View key={d} style={{ flex: 1 }}><Text allowFontScaling={false} style={{ textAlign: 'center', color: p.muted, fontSize: 12 }}>{d}</Text></View>)}</View>
      {Array.from({ length: cells.length / 7 }, (_, w) => (
        <View key={w} style={{ flexDirection: 'row' }}>
          {cells.slice(w * 7, w * 7 + 7).map((d, i) => {
            if (!d) return <View key={i} style={{ flex: 1 }} />
            const at = `${month}-${String(d).padStart(2, '0')}`, off = (!!min && at < min) || (!!max && at > max), on = at === value
            return (
              <Pressable key={i} accessibilityRole="button" accessibilityLabel={`${words.days[i]} ${d} ${words.months[m]}`} accessibilityState={{ disabled: off, selected: on }} disabled={off} onPress={() => onChange(at)} style={{ flex: 1, height: 46, alignItems: 'center', justifyContent: 'center' }}>
                <View style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? p.brand : 'transparent' }}><Text maxFontSizeMultiplier={1.3} style={{ fontSize: 16, fontWeight: on ? '800' : '500', color: on ? p.onBrand : off ? p.muted : p.ink, opacity: off ? 0.5 : 1 }}>{d}</Text></View>
              </Pressable>
            )
          })}
        </View>
      ))}
    </View>
  )
}
