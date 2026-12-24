import { Ionicons } from '@expo/vector-icons'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { BackHandler, Platform, Pressable, Text, View } from 'react-native'
import { IconButton, T, type Icon } from './parts'
import { usePalette } from './theme'

/**
 * Tabs with a stack of screens in each, held in plain state. The phone's back button goes one screen back, then to the first tab, then leaves the app. A
 * screen with unsaved typing can hold the way back through `useGuard`.
 */
export function useNav<Tab extends string, Page extends { at: string }>(home: Tab) {
  const [s, set] = useState<{ tab: Tab; stacks: Partial<Record<Tab, Page[]>> }>({ tab: home, stacks: {} })
  const guard = useRef<(() => boolean) | null>(null)
  const stack = s.stacks[s.tab] ?? []
  const back = useCallback((sure = false): boolean => {
    if (!sure && guard.current && !guard.current()) return true // the screen is asking first
    let moved = true
    set((p) => { const now = p.stacks[p.tab] ?? []; if (now.length) return { ...p, stacks: { ...p.stacks, [p.tab]: now.slice(0, -1) } }; if (p.tab !== home) return { ...p, tab: home }; return p })
    if (!stack.length && s.tab === home) moved = false
    return moved
  }, [home, s.tab, stack.length])
  useEffect(() => { if (Platform.OS !== 'android') return; const b = BackHandler.addEventListener('hardwareBackPress', () => back()); return () => b.remove() }, [back])
  return {
    tab: s.tab, page: stack[stack.length - 1] ?? null, depth: stack.length, back, guard,
    open: (page: Page) => { if (guard.current && !guard.current()) return; set((p) => ({ ...p, stacks: { ...p.stacks, [p.tab]: [...(p.stacks[p.tab] ?? []), page] } })) },
    /** Pressing the tab one is on goes back to its first screen. */
    go: (tab: Tab, page?: Page) => { if (guard.current && !guard.current()) return; set((p) => ({ tab, stacks: { ...p.stacks, [tab]: page ? [page] : tab === p.tab ? [] : p.stacks[tab] ?? [] } })) },
  }
}

export function TopBar({ title, sub, onBack, right, backLabel = 'Back' }: { title: string; sub?: string; onBack?: () => void; right?: ReactNode; backLabel?: string }) {
  const p = usePalette()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: onBack ? 4 : 16, minHeight: 56, backgroundColor: p.card, borderBottomWidth: 1, borderBottomColor: p.line }}>
      {onBack ? <IconButton icon="arrow-back" label={backLabel} onPress={onBack} /> : null}
      <View style={{ flex: 1 }}><T size="sub" bold role="header" numberOfLines={1}>{title}</T>{sub ? <T size="tiny" color="muted" numberOfLines={1}>{sub}</T> : null}</View>
      {right}
    </View>
  )
}
export function TabBar<K extends string>({ tabs, value, onChange }: { tabs: { key: K; label: string; icon: Icon; badge?: number }[]; value: K; onChange: (k: K) => void }) {
  const p = usePalette()
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: p.line, backgroundColor: p.card }}>
      {tabs.map((t) => {
        const on = t.key === value
        return (
          <Pressable key={t.key} accessibilityRole="tab" accessibilityLabel={t.badge ? `${t.label}, ${t.badge}` : t.label} accessibilityState={{ selected: on }} onPress={() => onChange(t.key)} style={{ flex: 1, minHeight: 58, alignItems: 'center', justifyContent: 'center', gap: 2, borderTopWidth: 3, borderTopColor: on ? p.brand : 'transparent' }}>
            <Ionicons name={t.icon} size={22} color={on ? p.brandText : p.muted} />
            <Text maxFontSizeMultiplier={1.25} numberOfLines={1} style={{ fontSize: 12, fontWeight: on ? '800' : '600', color: on ? p.brandText : p.muted }}>{t.label}</Text>
            {t.badge ? <View style={{ position: 'absolute', top: 4, right: '22%', minWidth: 19, height: 19, borderRadius: 10, paddingHorizontal: 4, backgroundColor: p.solidRed, alignItems: 'center', justifyContent: 'center' }}><Text allowFontScaling={false} style={{ color: p.card, fontSize: 12, fontWeight: '800' }}>{t.badge > 99 ? '99+' : t.badge}</Text></View> : null}
          </Pressable>
        )
      })}
    </View>
  )
}
