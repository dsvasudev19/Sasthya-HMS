/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./App.tsx', './src/**/*.tsx'],
  darkMode: 'class', // the person can choose light or dark in the app, whatever the phone says
  presets: [require('nativewind/preset')],
  theme: { extend: { colors: Object.fromEntries(["bg", "card", "raised", "line", "edge", "ink", "muted", "onBrand", "brand", "brandSoft", "brandText", "red", "redSoft", "amber", "amberSoft", "sky", "skySoft", "green", "greenSoft", "grey", "greySoft", "solidRed", "solidAmber"].map((k) => [k, `rgb(var(--${k}) / <alpha-value>)`])) } },
}
