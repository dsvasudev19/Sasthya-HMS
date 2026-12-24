// Which browser the end-to-end tests use: the one named in E2E_CHROMIUM, or Playwright's own if it was installed. null when there is none.
import { existsSync } from "node:fs";

let own = null; try { own = (await import("@playwright/test")).chromium.executablePath(); } catch { /* not installed */ }
export const browserPath = () => { const named = process.env.E2E_CHROMIUM; if (named && !existsSync(named)) { console.error(`E2E_CHROMIUM names ${named}, which is not there.`); return null; } return named || (own && existsSync(own) ? own : null); };
