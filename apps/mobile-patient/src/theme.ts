import { useEffect } from 'react'
import { Platform, useColorScheme as useSystemScheme } from 'react-native'
import { colorScheme, useColorScheme } from 'nativewind'
import { dark, light, type Palette } from '@hms/ui-native'

export type Theme = 'system' | 'light' | 'dark'
/** Whether the app is dark right now: the person's choice where they made one, else the phone's. */
export const useDark = () => useColorScheme().colorScheme === 'dark'
export const usePalette = (): Palette => (useDark() ? dark : light)

/** Puts the choice into effect. On a phone the system is told, so that alerts and the keyboard match; a browser has to be told which of the two. */
export function useTheme(theme: Theme) {
  const system = useSystemScheme()
  useEffect(() => { colorScheme.set(Platform.OS === 'web' && theme === 'system' ? (system === 'dark' ? 'dark' : 'light') : theme) }, [theme, system])
}
