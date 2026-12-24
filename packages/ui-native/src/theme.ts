import { useColorScheme } from 'react-native'
import { dark, light, type Palette } from './palette'

export { dark, light, type Palette } from './palette'
export const usePalette = (): Palette => (useColorScheme() === 'dark' ? dark : light)
export const radius = { card: 20, field: 14, pill: 999 }
/** The smallest side of anything that is pressed. */
export const TARGET = 48
