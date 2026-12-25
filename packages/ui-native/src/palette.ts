export interface Palette {
  bg: string; card: string; raised: string; line: string; edge: string; ink: string; muted: string; onBrand: string
  brand: string; brandSoft: string; brandText: string
  red: string; redSoft: string; amber: string; amberSoft: string; sky: string; skySoft: string; green: string; greenSoft: string; grey: string; greySoft: string
  solidRed: string; solidAmber: string
}
/** Text on its own background is at least 4.5 to 1 in both (palette.test.ts), so it can be read in a sunny corridor and on night duty. `edge` outlines what can be pressed or typed in, at 3 to 1. */
export const light: Palette = {
  bg: '#f3f7f4', card: '#ffffff', raised: '#e9f0ec', line: '#dce6e0', edge: '#82918a', ink: '#0d1b14', muted: '#53625a', onBrand: '#ffffff',
  brand: '#125c42', brandSoft: '#daf6e4', brandText: '#0f5a40',
  red: '#b91c1c', redSoft: '#fee2e2', amber: '#92400e', amberSoft: '#fef3c7', sky: '#075985', skySoft: '#e0f2fe', green: '#166534', greenSoft: '#dcfce7', grey: '#4b5563', greySoft: '#e7e9e8',
  solidRed: '#b91c1c', solidAmber: '#92400e',
}
export const dark: Palette = {
  bg: '#0c1411', card: '#15201b', raised: '#1f2d26', line: '#2a3a32', edge: '#7a8c83', ink: '#eef5f1', muted: '#a9b8b0', onBrand: '#062417',
  brand: '#5fd39b', brandSoft: '#163a2a', brandText: '#8fe6bb',
  red: '#fca5a5', redSoft: '#45191b', amber: '#fcd34d', amberSoft: '#3f2d0c', sky: '#7dd3fc', skySoft: '#0f3145', green: '#86efac', greenSoft: '#143a22', grey: '#c3cbc7', greySoft: '#2b3631',
  solidRed: '#fca5a5', solidAmber: '#fcd34d',
}
