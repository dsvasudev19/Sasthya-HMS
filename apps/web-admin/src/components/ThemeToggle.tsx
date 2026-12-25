import { Moon, Sun } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTheme } from '../lib/theme'

const read = () => { try { return localStorage.getItem('hms.large') === '1' } catch { return false } }
/** Text a fifth larger on every page, remembered on this device. */
export function useLargeText(): [boolean, (v: boolean) => void] {
  const [large, set] = useState(read)
  useEffect(() => { document.documentElement.classList.toggle('large-text', large) }, [large])
  return [large, useCallback((v: boolean) => { set(v); try { localStorage.setItem('hms.large', v ? '1' : '0') } catch { /* private mode */ } }, [])]
}

/** One press between light and dark, inside a menu. The choice is remembered; until it is made, the app follows the device. */
export function ThemeItem({ className }: { className?: string }) {
  const { isDark, set } = useTheme()
  return <button type="button" role="menuitemcheckbox" aria-checked={isDark} onClick={() => set(isDark ? 'light' : 'dark')} className={className}>{isDark ? <Sun size={17} className="text-muted" /> : <Moon size={17} className="text-muted" />}<span className="flex-1">Dark screen</span><span className="text-xs text-muted">{isDark ? 'On' : 'Off'}</span></button>
}
