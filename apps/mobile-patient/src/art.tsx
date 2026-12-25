import Ionicons from '@expo/vector-icons/Ionicons'
import { View } from 'react-native'
import Svg, { Circle, G, Path, Rect } from 'react-native-svg'
import { type Icon } from '@hms/ui-native'
import { usePalette } from './theme'

/** Drawings made for this app. They only decorate: a screen reader passes over them, and the words beside them say everything. */

/** A small hospital among trees, in white, for the dark green headers. */
export function Care({ width = 190 }: { width?: number }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={width} height={(width * 130) / 200} viewBox="0 0 200 130">
        <Circle cx="160" cy="30" r="22" fill="#ffffff" opacity={0.12} />
        <Circle cx="34" cy="44" r="10" fill="#ffffff" opacity={0.1} />
        <G fill="#ffffff">
          <Path d="M22 112c-9 0-14-8-14-17 0-13 14-27 14-27s14 14 14 27c0 9-5 17-14 17Z" opacity={0.28} />
          <Path d="M180 112c-7 0-11-6-11-13 0-10 11-21 11-21s11 11 11 21c0 7-4 13-11 13Z" opacity={0.28} />
          <Rect x="48" y="52" width="104" height="66" rx="8" opacity={0.95} />
          <Rect x="74" y="30" width="52" height="40" rx="10" />
        </G>
        <Path d="M96 38h8v8h8v8h-8v8h-8v-8h-8v-8h8Z" fill="#12795a" />
        <G fill="#12795a" opacity={0.35}>
          <Rect x="58" y="76" width="14" height="14" rx="3" />
          <Rect x="128" y="76" width="14" height="14" rx="3" />
          <Rect x="58" y="96" width="14" height="14" rx="3" />
          <Rect x="128" y="96" width="14" height="14" rx="3" />
        </G>
        <Path d="M88 118V94a12 12 0 0 1 24 0v24Z" fill="#12795a" />
        <Rect x="4" y="117" width="192" height="4" rx="2" fill="#ffffff" opacity={0.5} />
      </Svg>
    </View>
  )
}

const TONE = { brand: ['brandSoft', 'brandText'], good: ['greenSoft', 'green'], warn: ['amberSoft', 'amber'], bad: ['redSoft', 'red'], info: ['skySoft', 'sky'] } as const
export type Mood = keyof typeof TONE
/** An icon on rings with a few sparks around it: for nothing-here, success and failure. */
export function Medallion({ icon, mood = 'brand', size = 128 }: { icon: Icon; mood?: Mood; size?: number }) {
  const p = usePalette(), [soft, ink] = TONE[mood]
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="items-center justify-center" style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 120 120" style={{ position: 'absolute' }}>
        <Circle cx="60" cy="60" r="56" fill={p[soft]} opacity={0.45} />
        <Circle cx="60" cy="60" r="41" fill={p[soft]} />
        <G fill={p[ink]}>
          <Circle cx="14" cy="30" r="3.5" opacity={0.7} />
          <Circle cx="108" cy="42" r="2.5" opacity={0.5} />
          <Circle cx="96" cy="100" r="4" opacity={0.35} />
          <Path d="M100 13v10m-5-5h10" stroke={p[ink]} strokeWidth={2.5} strokeLinecap="round" opacity={0.7} />
          <Path d="M18 88v8m-4-4h8" stroke={p[ink]} strokeWidth={2.5} strokeLinecap="round" opacity={0.5} />
        </G>
      </Svg>
      <Ionicons name={icon} size={size * 0.36} color={p[ink]} />
    </View>
  )
}

/* A doctor as a drawing: nobody's face, four looks, the same one for the same doctor every time. */
const LOOKS = [{ bg: '#dff5ea', skin: '#e8b48c', hair: '#2b211c', coat: '#12684a' }, { bg: '#e3f0fd', skin: '#c98e68', hair: '#1d1a19', coat: '#075985' }, { bg: '#fdf0d8', skin: '#f0c6a2', hair: '#5a3a25', coat: '#92400e' }, { bg: '#f3e8fb', skin: '#a96f4c', hair: '#171312', coat: '#6b3fa0' }] as const
export function DoctorArt({ seed }: { seed: string }) {
  const n = [...seed].reduce((a, c) => a + c.charCodeAt(0), 0) % LOOKS.length, l = LOOKS[n]!, long = n % 2 === 1
  return (
    <Svg width="100%" height="100%" viewBox="0 0 100 120" preserveAspectRatio="xMidYMax slice">
      <Rect width="100" height="120" fill={l.bg} />
      <Circle cx="82" cy="22" r="26" fill="#ffffff" opacity={0.55} />
      {long ? <Path d="M27 48c0-20 10-30 23-30s23 10 23 30v28H27z" fill={l.hair} /> : null}
      <Path d="M12 120c2-24 14-34 28-38h20c14 4 26 14 28 38z" fill="#ffffff" />
      <Path d="M40 82l10 24 10-24z" fill={l.coat} />
      <Rect x="43" y="66" width="14" height="18" rx="7" fill={l.skin} />
      <Circle cx="50" cy="49" r="20" fill={l.skin} />
      <Path d={long ? 'M30 47c2-18 12-23 22-23 12 0 18 9 18 22-12-2-21-7-25-13-3 7-8 12-15 14z' : 'M30 45c0-15 9-22 20-22s21 7 20 22c-4-7-9-9-20-9s-16 2-20 9z'} fill={l.hair} />
      <Circle cx="43" cy="50" r="2" fill="#2b211c" /><Circle cx="57" cy="50" r="2" fill="#2b211c" />
      <Path d="M44 59q6 4 12 0" stroke="#7a3f2c" strokeWidth="2" strokeLinecap="round" fill="none" />
      <Path d="M36 86c-3 12-1 20 7 22M64 86c2 8 3 12 2 16" stroke="#374151" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      <Circle cx="66" cy="105" r="4.5" fill="#9ca3af" stroke="#374151" strokeWidth="2" />
    </Svg>
  )
}

/** A hospital front as a drawing, wide enough for the head of a card. */
export function HospitalArt() {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 320 120" preserveAspectRatio="xMidYMax slice">
      <Rect width="320" height="120" fill="#cfeadf" />
      <Circle cx="270" cy="26" r="16" fill="#ffffff" opacity={0.8} />
      <Path d="M0 104q50-30 100-4t110-6 110 2v24H0z" fill="#a9d8c4" />
      <Rect x="72" y="52" width="52" height="62" rx="4" fill="#ffffff" />
      <Rect x="196" y="52" width="52" height="62" rx="4" fill="#ffffff" />
      <Rect x="112" y="30" width="96" height="84" rx="5" fill="#f7fbf9" />
      <Rect x="144" y="16" width="32" height="30" rx="6" fill="#ffffff" />
      <Path d="M156 21h8v6h6v8h-6v6h-8v-6h-6v-8h6z" fill="#dc2626" />
      {[82, 104, 206, 228].map((x) => [62, 80].map((y) => <Rect key={`${x}-${y}`} x={x} y={y} width="12" height="10" rx="2" fill="#7fc1a6" />))}
      {[124, 148, 172, 184].map((x, i) => <Rect key={x} x={i === 3 ? 186 : x} y="54" width="12" height="11" rx="2" fill="#7fc1a6" />)}
      <Path d="M146 114V90q14-16 28 0v24z" fill="#12684a" />
      <Circle cx="50" cy="90" r="17" fill="#3f9e78" /><Rect x="47" y="98" width="6" height="18" fill="#6b4f3a" />
      <Circle cx="272" cy="94" r="14" fill="#3f9e78" /><Rect x="269" y="100" width="6" height="16" fill="#6b4f3a" />
      <Rect y="112" width="320" height="8" fill="#7fb59e" />
    </Svg>
  )
}
