import Ionicons from '@expo/vector-icons/Ionicons'
import { LinearGradient } from 'expo-linear-gradient'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, Animated, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View, type TextInputProps } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { type Icon } from '@hms/ui-native'
import { useDark, usePalette } from './theme'
import { Medallion, type Mood } from './art'

/**
 * The patient app's parts, styled with Tailwind (tailwind.config.js, global.css). Navigation state and the palette stay shared with the staff app.
 * The palette is still read where a native control takes a colour and not a class: icons, switches, spinners, placeholders, gradients.
 */
export { useNav, type Icon } from '@hms/ui-native'
export { usePalette } from './theme'
export { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'

export type Tone = 'info' | 'good' | 'warn' | 'bad' | 'plain' | 'brand'
const BOX: Record<Tone, string> = { info: 'bg-skySoft', good: 'bg-greenSoft', warn: 'bg-amberSoft', bad: 'bg-redSoft', plain: 'bg-greySoft', brand: 'bg-brandSoft' }
const INK: Record<Tone, string> = { info: 'text-sky', good: 'text-green', warn: 'text-amber', bad: 'text-red', plain: 'text-grey', brand: 'text-brandText' }
const HUE = { info: 'sky', good: 'green', warn: 'amber', bad: 'red', plain: 'grey', brand: 'brandText' } as const
/*
 * Shadows are styles, never classes, and nothing shrinks by a class. NativeWind turns `shadow-*` and `scale-*` into CSS variables; a view that
 * gains one after it first appeared makes the development build print its props, and printing them hangs the app. classes.test.ts keeps them out.
 */
const LIFT = { boxShadow: '0px 1px 3px rgba(0,0,0,0.08)' }
const DOCK = { boxShadow: '0px 6px 20px rgba(0,0,0,0.14)' }
const SHEET_EDGE = { boxShadow: '0px -4px 16px rgba(0,0,0,0.08)' }

/** What of the phone's own edges a screen still has to stay clear of. Inside the frame the top bar and the tab bar have done it already. */
export const Edges = createContext({ top: true, bottom: true })

// ── words ──
const SIZE = { huge: 'text-[34px] leading-[42px]', big: 'text-[26px] leading-[34px]', head: 'text-[21px] leading-[28px]', sub: 'text-[17px] leading-[24px]', body: 'text-[16px] leading-[23px]', small: 'text-[14px] leading-[20px]', tiny: 'text-[12px] leading-[17px]' } as const
const COLOR = { ink: 'text-ink', muted: 'text-muted', brandText: 'text-brandText', red: 'text-red', amber: 'text-amber', green: 'text-green', sky: 'text-sky', onBrand: 'text-onBrand', white: 'text-white', faint: 'text-white/80' } as const
/** All text in the app. It grows with the phone's own text size; very large sizes stop where a line would no longer fit a button. */
export function T({ children, size = 'body', bold, color = 'ink', center, className = '', numberOfLines, role }: { children: ReactNode; size?: keyof typeof SIZE; bold?: boolean; color?: keyof typeof COLOR; center?: boolean; className?: string; numberOfLines?: number; role?: 'header' | 'alert' }) {
  return <Text accessibilityRole={role} maxFontSizeMultiplier={size === 'huge' || size === 'big' || size === 'head' ? 1.4 : 1.8} numberOfLines={numberOfLines} className={`${SIZE[size]} ${COLOR[color]} ${bold ? 'font-bold' : 'font-normal'} ${center ? 'text-center' : ''} ${className}`}>{children}</Text>
}
export const Muted = ({ children, className }: { children: ReactNode; className?: string }) => <T size="small" color="muted" className={className}>{children}</T>
export function Heading({ children, action }: { children: ReactNode; action?: { label: string; onPress: () => void } }) {
  return (
    <View className="mt-2 flex-row items-center justify-between gap-3">
      <T size="sub" bold role="header" className="flex-1">{children}</T>
      {action ? <Pressable accessibilityRole="button" onPress={action.onPress} className="min-h-[44px] justify-center"><Text maxFontSizeMultiplier={1.4} className="text-[14px] font-bold text-brandText">{action.label}</Text></Pressable> : null}
    </View>
  )
}

// ── layout ──
/** The dark green of headers and main buttons, lighter towards one corner. */
export function useGradient() { return useDark() ? (['#0f3527', '#14503a', '#1b6a4c'] as const) : (['#0b4a35', '#12684a', '#1f9169'] as const) }
export function Gradient({ children, className = '' }: { children?: ReactNode; className?: string }) {
  const colors = useGradient()
  return (
    <View className={`overflow-hidden ${className}`}>
      <LinearGradient colors={colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      <View pointerEvents="none" className="absolute -right-16 -top-20 h-56 w-56 rounded-full bg-white/5" />
      <View pointerEvents="none" className="absolute -bottom-24 -left-12 h-48 w-48 rounded-full bg-white/5" />
      {children}
    </View>
  )
}
/** The green top of a first screen. It runs up under the status bar and keeps its words below it. */
export function Hero({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets(), { top } = useContext(Edges)
  return <Gradient className="rounded-b-[32px]"><View className="w-full max-w-[720px] self-center px-5 pb-6" style={{ paddingTop: (top ? insets.top : 0) + 14 }}>{children}</View></Gradient>
}

/** One screen: scrolls, pulls down to refresh, and moves out of the keyboard's way. `foot` stays in reach of the thumb; `header` scrolls with the rest. */
export function Screen({ children, onRefresh, foot, header }: { children: ReactNode; onRefresh?: () => Promise<unknown>; foot?: ReactNode; header?: ReactNode }) {
  const p = usePalette(), insets = useSafeAreaInsets(), edges = useContext(Edges)
  const [pulling, setPulling] = useState(false)
  return (
    <KeyboardAvoidingView className="flex-1 bg-bg" behavior="padding" enabled={Platform.OS !== 'web'}>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingTop: !header && edges.top ? insets.top : 0, paddingBottom: (!foot && edges.bottom ? insets.bottom : 0) + 32 }}
        refreshControl={onRefresh ? <RefreshControl refreshing={pulling} tintColor={p.brand} colors={[p.brand]} progressViewOffset={edges.top ? insets.top : 0} onRefresh={() => { setPulling(true); void onRefresh().finally(() => setPulling(false)) }} /> : undefined}>
        {header}
        <View className="w-full max-w-[720px] gap-3.5 self-center px-4 pt-4">{children}</View>
      </ScrollView>
      {foot ? <View className="gap-2 rounded-t-3xl border-t border-line bg-card px-4 pt-3" style={[SHEET_EDGE, { paddingBottom: (edges.bottom ? insets.bottom : 0) + 12 }]}>{foot}</View> : null}
    </KeyboardAvoidingView>
  )
}
export function Card({ children, tone, onPress, label, className = '' }: { children: ReactNode; tone?: Tone; onPress?: () => void; label?: string; className?: string }) {
  const look = `gap-2 rounded-3xl border p-4 ${tone ? `border-transparent ${BOX[tone]}` : 'border-line/70 bg-card'} ${className}`
  return onPress
    ? <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={tone ? undefined : LIFT} className={`min-h-[48px] active:opacity-90 ${look}`}>{children}</Pressable>
    : <View style={tone ? undefined : LIFT} className={look}>{children}</View>
}
export const Row = ({ children, between, className = '' }: { children: ReactNode; between?: boolean; className?: string }) => <View className={`flex-row flex-wrap items-center gap-2 ${between ? 'justify-between' : ''} ${className}`}>{children}</View>
export const Divider = () => <View className="h-px bg-line" />

// ── pictures ──
const BADGE = { sm: ['h-9 w-9 rounded-xl', 18], md: ['h-12 w-12 rounded-2xl', 22], lg: ['h-16 w-16 rounded-3xl', 30] } as const
export function IconBadge({ icon, tone = 'brand', size = 'md' }: { icon: Icon; tone?: Tone; size?: keyof typeof BADGE }) {
  const p = usePalette(), [box, px] = BADGE[size]
  return <View className={`items-center justify-center ${box} ${BOX[tone]}`}><Ionicons name={icon} size={px} color={p[HUE[tone]]} /></View>
}
const initials = (name: string) => name.replace(/^(Dr\.?|डॉ\.)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
const FACE = ['bg-brandSoft', 'bg-skySoft', 'bg-amberSoft', 'bg-greenSoft'] as const
const FACE_INK = ['text-brandText', 'text-sky', 'text-amber', 'text-green'] as const
/** A round face made of the first letters, the same colour every time for the same name. */
export function Avatar({ name, size = 'md', light }: { name: string; size?: 'md' | 'lg'; light?: boolean }) {
  const n = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % FACE.length
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className={`items-center justify-center ${size === 'lg' ? 'h-16 w-16 rounded-3xl' : 'h-12 w-12 rounded-2xl'} ${light ? 'border-2 border-white/40 bg-white/20' : FACE[n]}`}>
      <Text allowFontScaling={false} className={`font-extrabold ${size === 'lg' ? 'text-[22px]' : 'text-[16px]'} ${light ? 'text-white' : FACE_INK[n]}`}>{initials(name) || '?'}</Text>
    </View>
  )
}
/** A leaf of a calendar: the day large, the month above it. `date` is as the hospital's clock shows it. */
export function DateBadge({ date, month, tone = 'brand' }: { date: string | number; month: string; tone?: Tone }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className={`h-[60px] w-[54px] items-center justify-center rounded-2xl ${BOX[tone]}`}>
      <Text allowFontScaling={false} className={`text-[11px] font-bold uppercase ${INK[tone]}`}>{month}</Text>
      <Text allowFontScaling={false} className={`text-[22px] font-extrabold leading-[26px] ${INK[tone]}`}>{date}</Text>
    </View>
  )
}

// ── things to press ──
const BUTTON = { primary: ['', 'text-white', 'white'], ghost: ['border-[1.5px] border-line bg-card', 'text-ink', 'ink'], danger: ['bg-redSoft', 'text-red', 'red'], quiet: ['', 'text-brandText', 'brandText'], light: ['bg-white', 'text-[#0b4a35]', 'deep'] } as const
export function Button({ title, onPress, kind = 'primary', disabled, loading, icon, small, hint }: { title: string; onPress: () => void; kind?: keyof typeof BUTTON; disabled?: boolean; loading?: boolean; icon?: Icon; small?: boolean; hint?: string }) {
  const p = usePalette(), [box, ink, hue] = BUTTON[kind], color = hue === 'white' ? '#ffffff' : hue === 'deep' ? '#0b4a35' : p[hue]
  const inside = (
    <View className={`flex-row items-center justify-center gap-2 ${small ? 'min-h-[46px] px-4 py-2' : 'min-h-[54px] px-5 py-3'}`}>
      {loading ? <ActivityIndicator color={color} /> : icon ? <Ionicons name={icon} size={small ? 17 : 20} color={color} /> : null}
      <Text maxFontSizeMultiplier={1.4} className={`shrink text-center font-bold ${small ? 'text-[14px]' : 'text-[16px]'} ${ink}`}>{title}</Text>
    </View>
  )
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint} accessibilityState={{ disabled: !!disabled || !!loading, busy: !!loading }} disabled={disabled || loading} onPress={onPress}
      className={`overflow-hidden rounded-2xl ${box} ${disabled ? 'opacity-40' : 'active:opacity-90'}`}>
      {kind === 'primary' ? <Gradient>{inside}</Gradient> : inside}
    </Pressable>
  )
}
export function IconButton({ icon, label, onPress }: { icon: Icon; label: string; onPress: () => void }) {
  const p = usePalette()
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} className="h-12 w-12 items-center justify-center active:opacity-60"><View className="h-11 w-11 items-center justify-center rounded-2xl border border-line/70 bg-card"><Ionicons name={icon} size={22} color={p.ink} /></View></Pressable>
}
/** One of a few choices. A screen reader hears whether it is chosen. */
export function Chip({ label, selected, onPress, disabled }: { label: string; selected?: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: !!selected, disabled: !!disabled }} disabled={disabled} onPress={onPress}
      className={`min-h-[44px] max-w-full items-center justify-center rounded-2xl border-[1.5px] px-4 py-2 ${selected ? 'border-brand bg-brand' : 'border-line bg-card'} ${disabled ? 'opacity-45' : 'active:opacity-80'}`}>
      <Text maxFontSizeMultiplier={1.4} className={`text-[14px] font-bold ${selected ? 'text-onBrand' : 'text-ink'}`}>{label}</Text>
    </Pressable>
  )
}
export function Chips<V extends string | number>({ label, options, value, onChange }: { label?: string; options: { value: V; label: string }[]; value: V | null; onChange: (v: V) => void }) {
  return <View className="gap-2">{label ? <T size="small" bold>{label}</T> : null}<View accessibilityRole="radiogroup" accessibilityLabel={label} className="flex-row flex-wrap gap-2">{options.map((o) => <Chip key={String(o.value)} label={o.label} selected={o.value === value} onPress={() => onChange(o.value)} />)}</View></View>
}
/** The few views of one list, side by side in one bar. It moves sideways when they do not fit. */
export function Segmented<V extends string>({ options, value, onChange }: { options: { value: V; label: string; icon?: Icon }[]; value: V; onChange: (v: V) => void }) {
  const p = usePalette()
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="grow-0" contentContainerStyle={{ flexGrow: 1 }}>
      <View accessibilityRole="radiogroup" className="grow flex-row gap-1 rounded-2xl bg-raised p-1">
        {options.map((o) => {
          const on = o.value === value
          return (
            <Pressable key={o.value} accessibilityRole="radio" accessibilityLabel={o.label} accessibilityState={{ checked: on }} onPress={() => onChange(o.value)} style={on ? LIFT : undefined} className={`min-h-[44px] grow flex-row items-center justify-center gap-1.5 rounded-xl px-3.5 ${on ? 'bg-card' : ''}`}>
              {o.icon ? <Ionicons name={o.icon} size={16} color={on ? p.brandText : p.muted} /> : null}
              <Text maxFontSizeMultiplier={1.3} className={`text-[14px] font-bold ${on ? 'text-brandText' : 'text-muted'}`}>{o.label}</Text>
            </Pressable>
          )
        })}
      </View>
    </ScrollView>
  )
}
/** One large choice with a picture: a doctor, a way of visiting, a person. */
export function Choice({ title, sub, side, lead, selected, onPress }: { title: string; sub?: string | null; side?: string | null; lead: ReactNode; selected?: boolean; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={[title, sub, side].filter(Boolean).join(', ')} accessibilityState={{ checked: !!selected }} onPress={onPress}
      className={`flex-row items-center gap-3 rounded-3xl border-[1.5px] p-3 active:opacity-85 ${selected ? 'border-brand bg-brandSoft' : 'border-line/70 bg-card'}`}>
      {lead}
      <View className="flex-1"><T bold>{title}</T>{sub ? <Muted>{sub}</Muted> : null}{side ? <T size="small" bold color="brandText">{side}</T> : null}</View>
      <Ionicons name={selected ? 'checkbox' : 'square-outline'} size={24} color={selected ? p.brandText : p.edge} />
    </Pressable>
  )
}
/** A line in a list that opens something. */
export function LinkRow({ icon, title, sub, onPress, tone = 'brand', lead, badge }: { icon?: Icon; title: string; sub?: string; onPress: () => void; tone?: Tone; lead?: ReactNode; badge?: ReactNode }) {
  const p = usePalette()
  return (
    <Card onPress={onPress} label={[title, sub].filter(Boolean).join(', ')}>
      <View className="flex-row items-center gap-3">
        {lead ?? (icon ? <IconBadge icon={icon} tone={tone} /> : null)}
        <View className="flex-1"><T bold>{title}</T>{sub ? <Muted>{sub}</Muted> : null}</View>
        {badge}
        <Ionicons name="chevron-forward" size={18} color={p.muted} />
      </View>
    </Card>
  )
}
/** Rows of settings that belong together, in one card with lines between. */
export function Group({ children }: { children: ReactNode }) {
  const rows = (Array.isArray(children) ? children : [children]).filter(Boolean)
  return <View style={LIFT} className="overflow-hidden rounded-3xl border border-line/70 bg-card">{rows.map((r, i) => <View key={i} className={i ? 'border-t border-line/70' : ''}>{r}</View>)}</View>
}
export function Item({ icon, title, sub, onPress, tone = 'brand' }: { icon: Icon; title: string; sub?: string; onPress: () => void; tone?: Tone }) {
  const p = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, sub].filter(Boolean).join(', ')} onPress={onPress} className="min-h-[64px] flex-row items-center gap-3 px-4 py-3 active:bg-raised">
      <IconBadge icon={icon} tone={tone} size="sm" />
      <View className="flex-1"><T bold color={tone === 'bad' ? 'red' : 'ink'}>{title}</T>{sub ? <Muted>{sub}</Muted> : null}</View>
      <Ionicons name="chevron-forward" size={18} color={p.muted} />
    </Pressable>
  )
}
export function Toggle({ label, sub, value, onChange, disabled, icon }: { label: string; sub?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; icon?: Icon }) {
  const p = usePalette()
  return (
    <View className="min-h-[56px] flex-row items-center gap-3 py-1">
      {icon ? <IconBadge icon={icon} size="sm" /> : null}
      <View className="flex-1"><T bold>{label}</T>{sub ? <Muted>{sub}</Muted> : null}</View>
      <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: p.brand, false: p.edge }} thumbColor="#ffffff" />
    </View>
  )
}

// ── typing ──
export function Field({ label, error, hint, icon, prefix, ...rest }: TextInputProps & { label: string; error?: string | null; hint?: string; icon?: Icon; prefix?: string }) {
  const p = usePalette()
  const [on, setOn] = useState(false)
  return (
    <View className="gap-1.5">
      <T size="small" bold>{label}</T>
      <View className={`flex-row gap-2.5 rounded-2xl border-[1.5px] px-3.5 ${rest.multiline ? 'items-start' : 'items-center'} ${rest.editable === false ? 'bg-raised' : 'bg-card'} ${error ? 'border-red' : on ? 'border-brand' : 'border-line'}`}>
        {icon ? <Ionicons name={icon} size={20} color={on ? p.brandText : p.muted} /> : null}
        {prefix ? <Text maxFontSizeMultiplier={1.4} className="text-[17px] font-bold text-muted">{prefix}</Text> : null}
        <TextInput accessibilityLabel={label} accessibilityHint={error ?? hint} aria-invalid={!!error} placeholderTextColor={p.muted} maxFontSizeMultiplier={1.4} {...rest}
          textAlignVertical={rest.multiline ? 'top' : 'center'}
          onFocus={(e) => { setOn(true); rest.onFocus?.(e) }} onBlur={(e) => { setOn(false); rest.onBlur?.(e) }}
          className={`flex-1 py-3 text-[17px] text-ink ${rest.multiline ? 'min-h-[110px]' : 'min-h-[52px]'}`} />
      </View>
      {error ? <Row className="!flex-nowrap"><Ionicons name="alert-circle" size={15} color={p.red} /><T size="small" color="red" role="alert" className="flex-1">{error}</T></Row> : hint ? <Muted>{hint}</Muted> : null}
    </View>
  )
}
/** The six digits of a code, each in its own box. One real field lies over them, so that pasting and the keyboard's suggestion work. */
export function CodeInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <View className="gap-1.5">
      <T size="small" bold>{label}</T>
      <View className="h-16">
        <View className="h-16 flex-row gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <View key={i} className={`flex-1 items-center justify-center rounded-2xl border-[1.5px] bg-card ${i === value.length ? 'border-brand' : value[i] ? 'border-brand/40' : 'border-line'}`}><Text allowFontScaling={false} className="text-[24px] font-extrabold text-ink">{value[i] ?? ''}</Text></View>
          ))}
        </View>
        <TextInput accessibilityLabel={label} autoFocus keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} value={value} onChangeText={onChange} caretHidden className="absolute inset-0 text-transparent opacity-[0.02]" />
      </View>
    </View>
  )
}

// ── saying how things are ──
export function Tag({ label, tone = 'plain', icon }: { label: string; tone?: Tone; icon?: Icon }) {
  const p = usePalette()
  return (
    <View className={`flex-row items-center gap-1.5 self-start rounded-full px-3 py-1 ${BOX[tone]}`}>
      {icon ? <Ionicons name={icon} size={13} color={p[HUE[tone]]} /> : <View className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: p[HUE[tone]] }} />}
      <Text maxFontSizeMultiplier={1.4} className={`text-[12px] font-bold ${INK[tone]}`}>{label}</Text>
    </View>
  )
}
export function Note({ children, tone = 'info', icon, action }: { children: ReactNode; tone?: Exclude<Tone, 'brand'>; icon?: Icon; action?: { label: string; onPress: () => void } }) {
  const p = usePalette()
  return (
    <View accessibilityRole={tone === 'bad' ? 'alert' : undefined} accessibilityLiveRegion={tone === 'bad' || tone === 'warn' ? 'polite' : 'none'} className={`flex-row items-start gap-3 rounded-2xl p-3.5 ${BOX[tone]}`}>
      <View className="h-8 w-8 items-center justify-center rounded-xl bg-card/70"><Ionicons name={icon ?? (tone === 'bad' ? 'close-circle' : tone === 'warn' ? 'warning' : tone === 'good' ? 'checkmark-circle' : 'information-circle')} size={20} color={p[HUE[tone]]} /></View>
      <View className="flex-1 justify-center gap-1.5 self-center">
        {typeof children === 'string' ? <T size="small">{children}</T> : children}
        {action ? <Pressable accessibilityRole="button" onPress={action.onPress} className="min-h-[44px] justify-center self-start"><Text className={`text-[15px] font-extrabold underline ${INK[tone]}`}>{action.label}</Text></Pressable> : null}
      </View>
    </View>
  )
}
/** Shapes of the cards to come, breathing, while they are fetched. */
export function Busy({ label }: { label: string }) {
  const glow = useRef(new Animated.Value(0.45)).current
  useEffect(() => { const a = Animated.loop(Animated.sequence([Animated.timing(glow, { toValue: 1, duration: 700, useNativeDriver: true }), Animated.timing(glow, { toValue: 0.45, duration: 700, useNativeDriver: true })])); a.start(); return () => a.stop() }, [glow])
  return (
    <Animated.View accessibilityRole="progressbar" accessibilityLabel={label} style={{ opacity: glow }}>
      <View className="gap-3">
        {[0, 1, 2].map((i) => <View key={i} className="flex-row items-center gap-3 rounded-3xl border border-line/70 bg-card p-4"><View className="h-12 w-12 rounded-2xl bg-raised" /><View className="flex-1 gap-2"><View className="h-3.5 w-2/3 rounded-full bg-raised" /><View className="h-3 w-5/6 rounded-full bg-raised" /></View></View>)}
      </View>
    </Animated.View>
  )
}
export function Empty({ icon = 'file-tray-outline', title, children, action, mood }: { icon?: Icon; title: string; children?: ReactNode; action?: { label: string; onPress: () => void }; mood?: Mood }) {
  return (
    <View className="items-center gap-2 px-6 py-8">
      <Medallion icon={icon} mood={mood} />
      <T size="head" bold center role="header" className="mt-2">{title}</T>
      {children ? <T color="muted" center>{children}</T> : null}
      {action ? <View className="mt-3 self-stretch"><Button title={action.label} onPress={action.onPress} /></View> : null}
    </View>
  )
}
/** How something ended, filling the screen: the picture springs in, then the words and what to do next. */
export function Result({ mood = 'good', icon, title, text, children }: { mood?: Mood; icon?: Icon; title: string; text?: string; children?: ReactNode }) {
  const pop = useRef(new Animated.Value(0)).current
  useEffect(() => { Animated.spring(pop, { toValue: 1, friction: 5, tension: 70, useNativeDriver: true }).start() }, [pop])
  return (
    <View accessibilityLiveRegion="polite" className="items-center gap-3 px-2 py-10">
      <Animated.View style={{ transform: [{ scale: pop }] }}><Medallion size={170} mood={mood} icon={icon ?? (mood === 'bad' ? 'close' : mood === 'warn' ? 'time' : 'checkmark')} /></Animated.View>
      <T size="big" bold center role="header">{title}</T>
      {text ? <T color="muted" center>{text}</T> : null}
      {children ? <View className="mt-4 gap-3 self-stretch">{children}</View> : null}
    </View>
  )
}
/** A number worth seeing from arm's length, with what it is. */
export function Figure({ value, label }: { value: string | number; label: string }) {
  return <View accessible accessibilityLabel={`${label}: ${value}`} className="flex-1 items-center rounded-2xl bg-card px-3 py-2.5"><Text maxFontSizeMultiplier={1.3} className="text-[30px] font-extrabold text-brandText">{value}</Text><T size="tiny" color="muted" center>{label}</T></View>
}
/** A thing and what it is, one under the other, with a picture. */
export function Fact({ icon, label, value }: { icon: Icon; label?: string; value?: string | null }) {
  const p = usePalette()
  return value ? (
    <View className="flex-row items-start gap-3">
      <View className="mt-0.5 h-8 w-8 items-center justify-center rounded-xl bg-raised"><Ionicons name={icon} size={16} color={p.brandText} /></View>
      <View className="flex-1 justify-center">{label ? <T size="tiny" bold color="muted">{label}</T> : null}<T>{value}</T></View>
    </View>
  ) : null
}

// ── asking ──
/** Slides `children` up from below, or lets them grow into the middle. */
function Rise({ children, from }: { children: ReactNode; from: 'below' | 'middle' }) {
  const at = useRef(new Animated.Value(0)).current
  useEffect(() => { Animated.spring(at, { toValue: 1, friction: 9, tension: 70, useNativeDriver: true }).start() }, [at])
  return <Animated.View className="w-full" style={{ opacity: at, transform: from === 'below' ? [{ translateY: at.interpolate({ inputRange: [0, 1], outputRange: [120, 0] }) }] : [{ scale: at.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) }] }}>{children}</Animated.View>
}
/** A sheet over the screen, for a short form. Android's back button and the dimmed part close it. */
export function Sheet({ title, onClose, children, closeLabel, icon }: { title: string; onClose: () => void; children: ReactNode; closeLabel: string; icon?: Icon }) {
  const insets = useSafeAreaInsets()
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior="padding" enabled={Platform.OS !== 'web'} className="flex-1 justify-end bg-black/60" style={{ paddingTop: insets.top + 12 }}>
        <Pressable accessibilityLabel={closeLabel} accessibilityRole="button" onPress={onClose} className="min-h-[24px] flex-1" />
        <View className="max-h-[92%] w-full max-w-[720px] shrink self-center">
          <Rise from="below">
            <View accessibilityViewIsModal role="dialog" aria-label={title} className="max-h-full rounded-t-[32px] bg-bg">
              <View className="h-1.5 w-12 self-center rounded-full bg-edge/50 mt-3" />
              <View className="flex-row items-center gap-3 px-5 pb-1 pt-3">
                {icon ? <IconBadge icon={icon} size="sm" /> : null}
                <View className="flex-1"><T size="head" bold role="header">{title}</T></View>
                <IconButton icon="close" label={closeLabel} onPress={onClose} />
              </View>
              <ScrollView keyboardShouldPersistTaps="handled" className="shrink" contentContainerStyle={{ padding: 20, paddingTop: 12, paddingBottom: insets.bottom + 20, gap: 14 }}>{children}</ScrollView>
            </View>
          </Rise>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
/** "Are you sure?", in the middle of the screen, with a picture and a button that says what it does. */
export function Confirm({ title, children, yes, no, danger, busy, error, icon, onYes, onNo }: { title: string; children?: ReactNode; yes: string; no: string; danger?: boolean; busy?: boolean; error?: string | null; icon?: Icon; onYes: () => void; onNo: () => void }) {
  return (
    <Modal transparent animationType="fade" onRequestClose={onNo} statusBarTranslucent navigationBarTranslucent>
      <View className="flex-1 items-center justify-center bg-black/60 px-6">
        <Pressable accessibilityLabel={no} accessibilityRole="button" onPress={onNo} className="absolute inset-0" />
        <View className="w-full max-w-[400px]">
          <Rise from="middle">
            <View accessibilityViewIsModal role="dialog" aria-label={title} className="items-center gap-2 rounded-[32px] bg-card p-6">
              <Medallion size={104} mood={danger ? 'bad' : 'brand'} icon={icon ?? (danger ? 'alert' : 'help')} />
              <T size="head" bold center role="header">{title}</T>
              {typeof children === 'string' ? <T color="muted" center>{children}</T> : children}
              <View className="mt-3 gap-2 self-stretch">
                {error ? <Note tone="bad">{error}</Note> : null}
                <Button title={yes} kind={danger ? 'danger' : 'primary'} loading={busy} onPress={onYes} />
                <Button title={no} kind="ghost" onPress={onNo} />
              </View>
            </View>
          </Rise>
        </View>
      </View>
    </Modal>
  )
}

// ── the frame ──
export function TopBar({ title, onBack, right, backLabel }: { title: string; onBack?: () => void; right?: ReactNode; backLabel: string }) {
  const insets = useSafeAreaInsets()
  return (
    <View className="bg-bg" style={{ paddingTop: insets.top }}>
      <View className={`w-full max-w-[720px] min-h-[60px] flex-row items-center gap-2 self-center ${onBack ? 'px-2' : 'px-5'}`}>
        {onBack ? <IconButton icon="chevron-back" label={backLabel} onPress={onBack} /> : null}
        <View className="flex-1"><T size={onBack ? 'head' : 'big'} bold role="header" numberOfLines={1}>{title}</T></View>
        {right}
      </View>
    </View>
  )
}
export function TabBar<K extends string>({ tabs, value, onChange }: { tabs: { key: K; label: string; icon: Icon }[]; value: K; onChange: (k: K) => void }) {
  const p = usePalette(), insets = useSafeAreaInsets(), colors = useGradient()
  const [typing, setTyping] = useState(false), [width, setWidth] = useState(0)
  const at = Math.max(0, tabs.findIndex((t) => t.key === value)), slot = width / tabs.length
  const x = useRef(new Animated.Value(at)).current
  useEffect(() => { Animated.spring(x, { toValue: at, useNativeDriver: Platform.OS !== 'web', damping: 18, stiffness: 220, mass: 0.8 }).start() }, [at, x])
  // While the keyboard is up the room is for what is being typed.
  useEffect(() => { const a = Keyboard.addListener('keyboardDidShow', () => setTyping(true)), b = Keyboard.addListener('keyboardDidHide', () => setTyping(false)); return () => { a.remove(); b.remove() } }, [])
  if (typing) return null
  return (
    <View className="bg-bg px-3 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
      <View className="rounded-[30px] border border-line/70 bg-card p-1.5" style={DOCK}>
        <View accessibilityRole="tablist" className="flex-row" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          {/* One block of colour that slides under whichever tab is open. */}
          {slot > 0 ? (
            <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: slot, borderRadius: 24, overflow: 'hidden', transform: [{ translateX: Animated.multiply(x, slot) }] }}>
              <LinearGradient colors={colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
            </Animated.View>
          ) : null}
          {tabs.map((t) => {
            const on = t.key === value
            return (
              <Pressable key={t.key} accessibilityRole="tab" accessibilityLabel={t.label} accessibilityState={{ selected: on }} onPress={() => onChange(t.key)} className="min-h-[56px] flex-1 items-center justify-center gap-1 rounded-3xl px-0.5 active:opacity-70">
                <Ionicons name={on ? t.icon : (`${t.icon}-outline` as Icon)} size={22} color={on ? '#ffffff' : p.muted} />
                <Text maxFontSizeMultiplier={1.15} numberOfLines={1} className={`text-[11px] ${on ? 'font-extrabold text-white' : 'font-semibold text-muted'}`}>{t.label}</Text>
              </Pressable>
            )
          })}
        </View>
      </View>
    </View>
  )
}

// ── choosing a day ──
const utc = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)
/** A day as 2026-12-24. Works with plain dates only, so no time zone can move the day. Days outside `min` and `max` cannot be pressed. */
export function Calendar({ value, onChange, min, max, words }: { value: string | null; onChange: (ymd: string) => void; min?: string; max?: string; words: { months: readonly string[]; days: readonly string[]; prev: string; next: string; month: string; year: string } }) {
  const [month, setMonth] = useState(() => { const now = iso(new Date()); return (value ?? (min && now < min ? min : max && now > max ? max : now)).slice(0, 7) })
  const [list, setList] = useState<'month' | 'year' | null>(null)
  // A day chosen from outside, by "first free time", brings its month into view.
  useEffect(() => { if (value) { setMonth(value.slice(0, 7)); setList(null) } }, [value])
  const first = utc(`${month}-01`), y = first.getUTCFullYear(), m = first.getUTCMonth()
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const lo = min?.slice(0, 7), hi = max?.slice(0, 7), within = (ym: string) => (lo && ym < lo ? lo : hi && ym > hi ? hi : ym)
  const ym = (year: number, at: number) => iso(new Date(Date.UTC(year, at, 1))).slice(0, 7)
  const shift = (n: number) => { setMonth(ym(y, m + n)); setList(null) }
  const cells: (number | null)[] = [...Array<null>(first.getUTCDay()).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  while (cells.length % 7) cells.push(null)
  const canPrev = !lo || month > lo, canNext = !hi || month < hi
  const fromYear = min ? +min.slice(0, 4) : y - 5, toYear = max ? +max.slice(0, 4) : y + 5
  const pick = (which: 'month' | 'year', text: string, label: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${text}`} accessibilityState={{ expanded: list === which }} onPress={() => setList(list === which ? null : which)} className={`min-h-[44px] flex-row items-center gap-1.5 rounded-2xl px-3.5 active:opacity-70 ${list === which ? 'bg-brandSoft' : 'bg-raised'}`}>
      <T bold>{text}</T><Ionicons name={list === which ? 'chevron-up' : 'chevron-down'} size={16} color={p.muted} />
    </Pressable>
  )
  const cell = (key: number, text: string, on: boolean, off: boolean, press: () => void) => (
    <View key={key} className="w-1/3 p-1">
      <Pressable accessibilityRole="button" accessibilityLabel={text} accessibilityState={{ selected: on, disabled: off }} disabled={off} onPress={press} className={`min-h-[52px] items-center justify-center rounded-2xl ${on ? 'bg-brand' : off ? '' : 'bg-raised'}`}><Text maxFontSizeMultiplier={1.3} className={`text-[16px] ${on ? 'font-extrabold text-onBrand' : off ? 'font-medium text-muted opacity-40' : 'font-bold text-ink'}`}>{text}</Text></Pressable>
    </View>
  )
  const p = usePalette()
  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-2">
        {pick('month', words.months[m]!, words.month)}
        {pick('year', String(y), words.year)}
        <View className="flex-1" />
        {canPrev ? <IconButton icon="chevron-back" label={words.prev} onPress={() => shift(-1)} /> : <View className="w-12" />}
        {canNext ? <IconButton icon="chevron-forward" label={words.next} onPress={() => shift(1)} /> : <View className="w-12" />}
      </View>
      {list === 'month' ? (
        <View className="-mx-1 flex-row flex-wrap">{words.months.map((name, i) => cell(i, name, i === m, within(ym(y, i)) !== ym(y, i), () => { setMonth(ym(y, i)); setList(null) }))}</View>
      ) : list === 'year' ? (
        <View className="-mx-1 flex-row flex-wrap">{Array.from({ length: toYear - fromYear + 1 }, (_, i) => fromYear + i).map((year) => cell(year, String(year), year === y, false, () => { setMonth(within(ym(year, m))); setList(null) }))}</View>
      ) : (
        <>
          <View className="flex-row">{words.days.map((d) => <View key={d} className="flex-1"><Text allowFontScaling={false} className="text-center text-[12px] font-bold text-muted">{d}</Text></View>)}</View>
          {Array.from({ length: cells.length / 7 }, (_, w) => (
            <View key={w} className="flex-row">
              {cells.slice(w * 7, w * 7 + 7).map((d, i) => {
                if (!d) return <View key={i} className="flex-1" />
                const at = `${month}-${String(d).padStart(2, '0')}`, off = (!!min && at < min) || (!!max && at > max), on = at === value
                return (
                  <Pressable key={i} accessibilityRole="button" accessibilityLabel={`${words.days[i]} ${d} ${words.months[m]}`} accessibilityState={{ disabled: off, selected: on }} disabled={off} onPress={() => onChange(at)} className="h-[46px] flex-1 items-center justify-center">
                    <View className={`h-10 w-10 items-center justify-center rounded-2xl ${on ? 'bg-brand' : off ? '' : 'bg-raised'}`}><Text maxFontSizeMultiplier={1.2} className={`text-[15px] ${on ? 'font-extrabold text-onBrand' : off ? 'font-medium text-muted opacity-40' : 'font-bold text-ink'}`}>{d}</Text></View>
                  </Pressable>
                )
              })}
            </View>
          ))}
        </>
      )}
    </View>
  )
}

/** A year of birth, picked as on a calendar: the ten years first, then the year. Nothing is typed. */
export function YearPicker({ label, value, onChange, max, back }: { label: string; value: string; onChange: (year: string) => void; max: number; back: string }) {
  const [decade, setDecade] = useState<number | null>(value ? Math.floor(+value / 10) * 10 : null)
  const decades = Array.from({ length: Math.floor(max / 10) - 191 }, (_, i) => 1920 + i * 10).reverse()
  const cell = (key: number, text: string, on: boolean, press: () => void) => (
    <View key={key} className="w-1/3 p-1">
      <Pressable accessibilityRole="button" accessibilityLabel={text} accessibilityState={{ selected: on }} onPress={press} className={`min-h-[48px] items-center justify-center rounded-2xl active:opacity-70 ${on ? 'bg-brand' : 'bg-raised'}`}><Text maxFontSizeMultiplier={1.3} className={`text-[16px] font-bold ${on ? 'text-onBrand' : 'text-ink'}`}>{text}</Text></Pressable>
    </View>
  )
  return (
    <View className="gap-1.5">
      <View className="flex-row items-center justify-between"><T bold>{label}</T>{value ? <T size="head" bold color="brandText">{value}</T> : null}</View>
      {decade !== null ? <Button small kind="quiet" icon="chevron-back" title={back} onPress={() => setDecade(null)} /> : null}
      <View className="-mx-1 flex-row flex-wrap">
        {decade === null
          ? decades.map((d) => cell(d, `${d} – ${String(Math.min(d + 9, max)).slice(2)}`, !!value && Math.floor(+value / 10) * 10 === d, () => setDecade(d)))
          : Array.from({ length: 10 }, (_, i) => decade + i).filter((y) => y <= max).map((y) => cell(y, String(y), value === String(y), () => onChange(String(y))))}
      </View>
    </View>
  )
}
