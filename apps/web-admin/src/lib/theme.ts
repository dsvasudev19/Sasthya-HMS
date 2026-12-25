export { applyTheme, useTheme, type ThemeChoice } from '@hms/ui-web'

/** Larger text, if somebody chose it on this device. Applied before the first paint, like the theme. */
export const applyText = () => { try { document.documentElement.classList.toggle('large-text', localStorage.getItem('hms.large') === '1') } catch { /* private mode */ } }
