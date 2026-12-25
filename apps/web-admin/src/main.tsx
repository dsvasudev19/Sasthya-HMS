import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { run } from './offline/engine'
import { applyText, applyTheme } from './lib/theme'

applyTheme()
applyText()
if (window.location.pathname.replace(/\/$/, '') !== '/display') void run()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
