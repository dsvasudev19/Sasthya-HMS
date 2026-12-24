import { Moon, Sun, Type } from 'lucide-react'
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

/** The same as two buttons, for screens without that menu. */
export default function ThemeToggle() {
  const { isDark, set } = useTheme()
  const [large, setLarge] = useLargeText()
  const cls = 'rounded-xl p-2.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200'
  return (
    <>
      <button type="button" onClick={() => setLarge(!large)} aria-pressed={large} className={cls} aria-label="Larger text" title="Larger text"><Type size={19} /></button>
      <button type="button" onClick={() => set(isDark ? 'light' : 'dark')} className={cls} aria-label={isDark ? 'Switch to a light screen' : 'Switch to a dark screen'} title={isDark ? 'Light screen' : 'Dark screen'}>{isDark ? <Sun size={19} /> : <Moon size={19} />}</button>
    </>
  )
}
