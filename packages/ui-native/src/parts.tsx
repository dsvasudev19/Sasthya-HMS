import Ionicons from '@expo/vector-icons/Ionicons'
import { useState, type ReactNode } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Switch, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native'
import { radius, TARGET, usePalette, type Palette } from './theme'

export type Icon = keyof typeof Ionicons.glyphMap
type Tone = 'info' | 'good' | 'warn' | 'bad' | 'plain'
const toneOf = (p: Palette, t: Tone) => ({ info: [p.skySoft, p.sky], good: [p.greenSoft, p.green], warn: [p.amberSoft, p.amber], bad: [p.redSoft, p.red], plain: [p.greySoft, p.grey] })[t] as [string, string]

// ── words ──
const SIZE = { big: 26, head: 20, sub: 17, body: 16, small: 14, tiny: 13 } as const
/** All text in both apps. It grows with the phone's own text size; very large sizes stop where a line would no longer fit a button. */
export function T({ children, size = 'body', bold, color, center, style, numberOfLines, role }: { children: ReactNode; size?: keyof typeof SIZE; bold?: boolean; color?: 'muted' | 'brandText' | 'red' | 'amber' | 'green' | 'ink' | 'onBrand' | 'sky'; center?: boolean; style?: StyleProp<TextStyle>; numberOfLines?: number; role?: 'header' | 'alert' }) {
  const p = usePalette()
  return <Text accessibilityRole={role} maxFontSizeMultiplier={size === 'big' || size === 'head' ? 1.6 : 2} numberOfLines={numberOfLines} style={[{ fontSize: SIZE[size], lineHeight: Math.round(SIZE[size] * 1.4), color: p[color ?? 'ink'], fontWeight: bold ? '700' : '400' }, center && { textAlign: 'center' }, style]}>{children}</Text>
}
export const Title = ({ children }: { children: ReactNode }) => <T size="big" bold role="header">{children}</T>
export const Heading = ({ children }: { children: ReactNode }) => <T size="sub" bold role="header" style={{ marginTop: 6 }}>{children}</T>
export const Muted = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => <T size="small" color="muted" style={style}>{children}</T>

// ── layout ──
/** One screen: scrolls, pulls down to refresh, and moves out of the keyboard's way. `foot` stays in reach of the thumb. */
export function Screen({ children, onRefresh, foot, padded = true }: { children: ReactNode; onRefresh?: () => Promise<unknown>; foot?: ReactNode; padded?: boolean }) {
  const p = usePalette()
  const [pulling, setPulling] = useState(false)
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: p.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: padded ? 16 : 0, paddingBottom: 32, gap: 14, width: '100%', maxWidth: 720, alignSelf: 'center' }}
        refreshControl={onRefresh ? <RefreshControl refreshing={pulling} tintColor={p.brand} colors={[p.brand]} onRefresh={() => { setPulling(true); void onRefresh().finally(() => setPulling(false)) }} /> : undefined}>
        {children}
      </ScrollView>
      {foot ? <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: p.line, backgroundColor: p.card }}>{foot}</View> : null}
    </KeyboardAvoidingView>
  )
}
export function Card({ children, tone, onPress, label, style }: { children: ReactNode; tone?: Tone | 'brand'; onPress?: () => void; label?: string; style?: StyleProp<ViewStyle> }) {
  const p = usePalette()
  const bg = tone === 'brand' ? p.brandSoft : tone ? toneOf(p, tone)[0] : p.card
  const box: ViewStyle = { backgroundColor: bg, borderRadius: radius.card, padding: 16, gap: 6, borderWidth: 1, borderColor: tone ? bg : p.line }
  return onPress
    ? <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [box, { minHeight: TARGET, opacity: pressed ? 0.75 : 1 }, style]}>{children}</Pressable>
    : <View style={[box, style]}>{children}</View>
}
export const Row = ({ children, between, style }: { children: ReactNode; between?: boolean; style?: StyleProp<ViewStyle> }) => <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }, between && { justifyContent: 'space-between' }, style]}>{children}</View>
/** Two or more things side by side that share the width equally. */
export const Split = ({ children }: { children: ReactNode[] }) => <View style={{ flexDirection: 'row', gap: 10 }}>{children.map((c, i) => <View key={i} style={{ flex: 1 }}>{c}</View>)}</View>

// ── things to press ──
export function Button({ title, onPress, kind = 'primary', disabled, loading, icon, small, hint }: { title: string; onPress: () => void; kind?: 'primary' | 'ghost' | 'danger' | 'quiet'; disabled?: boolean; loading?: boolean; icon?: Icon; small?: boolean; hint?: string }) {
  const p = usePalette()
  const [bg, fg] = kind === 'primary' ? [p.brand, p.onBrand] : kind === 'danger' ? [p.redSoft, p.red] : kind === 'quiet' ? ['transparent', p.brandText] : [p.card, p.ink]
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint} accessibilityState={{ disabled: !!disabled || !!loading, busy: !!loading }} disabled={disabled || loading} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: TARGET, paddingVertical: small ? 8 : 12, paddingHorizontal: small ? 16 : 20, borderRadius: radius.pill, backgroundColor: bg, borderWidth: kind === 'ghost' ? 1 : 0, borderColor: p.edge, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 })}>
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
      <Text maxFontSizeMultiplier={1.6} style={{ color: fg, fontWeight: '700', fontSize: small ? 15 : 16, textAlign: 'center', flexShrink: 1 }}>{title}</Text>
    </Pressable>
  )
}
export function IconButton({ icon, label, onPress, badge }: { icon: Icon; label: string; onPress: () => void; badge?: number }) {
  const p = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={badge ? `${label}, ${badge}` : label} onPress={onPress} style={({ pressed }) => ({ width: TARGET, height: TARGET, alignItems: 'center', justifyContent: 'center', borderRadius: 24, opacity: pressed ? 0.6 : 1 })}>
      <Ionicons name={icon} size={24} color={p.ink} />
      {badge ? <View style={{ position: 'absolute', top: 5, right: 4, minWidth: 19, height: 19, borderRadius: 10, paddingHorizontal: 4, backgroundColor: p.solidRed, alignItems: 'center', justifyContent: 'center' }}><Text allowFontScaling={false} style={{ color: p.card, fontSize: 12, fontWeight: '800' }}>{badge > 99 ? '99+' : badge}</Text></View> : null}
    </Pressable>
  )
}
/** One of a few choices. A screen reader hears whether it is chosen. */
export function Chip({ label, selected, onPress, disabled }: { label: string; selected?: boolean; onPress: () => void; disabled?: boolean }) {
  const p = usePalette()
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: !!selected, disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={{ minHeight: 44, maxWidth: '100%', justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 8, borderWidth: 1, backgroundColor: selected ? p.brand : p.card, borderColor: selected ? p.brand : p.edge, opacity: disabled ? 0.45 : 1 }}>
      <Text maxFontSizeMultiplier={1.6} style={{ color: selected ? p.onBrand : p.ink, fontWeight: '600', fontSize: 15 }}>{label}</Text>
    </Pressable>
  )
}
export function Chips<V extends string | number>({ label, options, value, onChange }: { label?: string; options: { value: V; label: string }[]; value: V | null; onChange: (v: V) => void }) {
  return <View style={{ gap: 6 }}>{label ? <T size="small" bold>{label}</T> : null}<View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{options.map((o) => <Chip key={String(o.value)} label={o.label} selected={o.value === value} onPress={() => onChange(o.value)} />)}</View></View>
}
/** A line in a menu or a list that opens something. */
export function LinkRow({ icon, title, sub, onPress, badge, tone }: { icon?: Icon; title: string; sub?: string; onPress: () => void; badge?: string | null; tone?: 'bad' }) {
  const p = usePalette()
  return (
    <Card onPress={onPress} label={[title, sub, badge].filter(Boolean).join(', ')} tone={tone}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {icon ? <Ionicons name={icon} size={22} color={tone ? p.red : p.brandText} /> : null}
        <View style={{ flex: 1 }}><T bold>{title}</T>{sub ? <Muted>{sub}</Muted> : null}</View>
        {badge ? <Tag tone="warn" label={badge} /> : null}
        <Ionicons name="chevron-forward" size={18} color={p.muted} />
      </View>
    </Card>
  )
}
export function Toggle({ label, sub, value, onChange, disabled }: { label: string; sub?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const p = usePalette()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TARGET }}>
      <View style={{ flex: 1 }}><T bold>{label}</T>{sub ? <Muted>{sub}</Muted> : null}</View>
      <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: p.brand, false: p.edge }} thumbColor={p.card} />
    </View>
  )
}

// ── typing ──
export function Field({ label, error, hint, unit, ...rest }: TextInputProps & { label: string; error?: string | null; hint?: string; unit?: string }) {
  const p = usePalette()
  const [on, setOn] = useState(false)
  return (
    <View style={{ gap: 5 }}>
      <T size="small" bold>{label}{unit ? ` (${unit})` : ''}</T>
      <TextInput accessibilityLabel={unit ? `${label}, ${unit}` : label} accessibilityHint={error ?? hint} aria-invalid={!!error} placeholderTextColor={p.muted} maxFontSizeMultiplier={1.6} {...rest}
        onFocus={(e) => { setOn(true); rest.onFocus?.(e) }} onBlur={(e) => { setOn(false); rest.onBlur?.(e) }}
        style={[{ minHeight: TARGET, backgroundColor: rest.editable === false ? p.raised : p.card, borderWidth: on || error ? 2 : 1, borderColor: error ? p.red : on ? p.brand : p.edge, borderRadius: radius.field, paddingHorizontal: on || error ? 13 : 14, paddingVertical: 10, fontSize: 17, color: p.ink }, rest.multiline && { minHeight: 110, textAlignVertical: 'top' }, rest.style]} />
      {error ? <T size="small" color="red" role="alert">{error}</T> : hint ? <Muted>{hint}</Muted> : null}
    </View>
  )
}

// ── saying how things are ──
export function Tag({ label, tone = 'plain' }: { label: string; tone?: Tone }) {
  const [bg, fg] = toneOf(usePalette(), tone)
  return <View style={{ backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' }}><Text maxFontSizeMultiplier={1.6} style={{ color: fg, fontSize: 13, fontWeight: '700' }}>{label}</Text></View>
}
export function Note({ children, tone = 'info', icon, action }: { children: ReactNode; tone?: Tone; icon?: Icon; action?: { label: string; onPress: () => void } }) {
  const p = usePalette(), [bg, fg] = toneOf(p, tone)
  return (
    <View accessibilityRole={tone === 'bad' ? 'alert' : undefined} accessibilityLiveRegion={tone === 'bad' || tone === 'warn' ? 'polite' : 'none'} style={{ backgroundColor: bg, borderRadius: 14, padding: 12, flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
      <Ionicons name={icon ?? (tone === 'bad' ? 'alert-circle' : tone === 'warn' ? 'warning' : tone === 'good' ? 'checkmark-circle' : 'information-circle')} size={20} color={fg} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: 6 }}>
        {typeof children === 'string' ? <T size="small">{children}</T> : children}
        {action ? <Pressable accessibilityRole="button" onPress={action.onPress} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}><Text style={{ color: fg, fontWeight: '800', fontSize: 15, textDecorationLine: 'underline' }}>{action.label}</Text></Pressable> : null}
      </View>
    </View>
  )
}
export const Busy = ({ label = 'Loading' }: { label?: string }) => { const p = usePalette(); return <View accessibilityRole="progressbar" accessibilityLabel={label} style={{ paddingVertical: 36, alignItems: 'center', gap: 10 }}><ActivityIndicator size="large" color={p.brand} /><Muted>{label}</Muted></View> }
export const Empty = ({ icon = 'file-tray-outline', title, children, action }: { icon?: Icon; title: string; children?: ReactNode; action?: { label: string; onPress: () => void } }) => { const p = usePalette(); return <View style={{ alignItems: 'center', gap: 8, paddingVertical: 28, paddingHorizontal: 16 }}><Ionicons name={icon} size={34} color={p.muted} /><T bold center>{title}</T>{children ? <T size="small" color="muted" center>{children}</T> : null}{action ? <Button title={action.label} kind="ghost" small onPress={action.onPress} /> : null}</View> }
/** A number worth seeing from arm's length, with what it is. */
export const Figure = ({ value, label, tone }: { value: string | number; label: string; tone?: 'brandText' | 'red' | 'amber' }) => <View accessible accessibilityLabel={`${label}: ${value}`} style={{ alignItems: 'center', minWidth: 76 }}><T size="small" color="muted">{label}</T><Text maxFontSizeMultiplier={1.4} style={{ fontSize: 30, fontWeight: '800', color: usePalette()[tone ?? 'ink'] }}>{value}</Text></View>

// ── asking ──
/** A sheet over the screen, for a question or a short form. Android's back button and the dimmed part close it. */
export function Sheet({ title, onClose, children, closeLabel = 'Close' }: { title: string; onClose: () => void; children: ReactNode; closeLabel?: string }) {
  const p = usePalette()
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' }}>
        <Pressable accessibilityLabel={closeLabel} accessibilityRole="button" onPress={onClose} style={{ flex: 1, minHeight: 40 }} />
        <View accessibilityViewIsModal role="dialog" aria-label={title} style={{ backgroundColor: p.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '88%', width: '100%', maxWidth: 720, alignSelf: 'center' }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 36, gap: 14 }}>
            <Row between style={{ flexWrap: 'nowrap' }}><View style={{ flex: 1 }}><T size="head" bold role="header">{title}</T></View><IconButton icon="close" label={closeLabel} onPress={onClose} /></Row>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
/** "Are you sure?", with a button that says what it does. */
export function Confirm({ title, children, yes, no, danger, busy, error, onYes, onNo }: { title: string; children?: ReactNode; yes: string; no: string; danger?: boolean; busy?: boolean; error?: string | null; onYes: () => void; onNo: () => void }) {
  return <Sheet title={title} onClose={onNo} closeLabel={no}>{typeof children === 'string' ? <T>{children}</T> : children}{error ? <Note tone="bad">{error}</Note> : null}<Button title={yes} kind={danger ? 'danger' : 'primary'} loading={busy} onPress={onYes} /><Button title={no} kind="ghost" onPress={onNo} /></Sheet>
}
