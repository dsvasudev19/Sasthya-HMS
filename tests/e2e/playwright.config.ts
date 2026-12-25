import { defineConfig } from "@playwright/test";

const own = process.env["E2E_CHROMIUM"];
export default defineConfig({
  testDir: "specs",
  outputDir: "report/failures",
  fullyParallel: false, // the steps of one journey follow each other; the journeys have a hospital each and run side by side
  workers: Number(process.env["E2E_WORKERS"]) || (process.env["CI"] ? 2 : 3),
  forbidOnly: !!process.env["CI"],
  retries: 0, // a test that passes the second time has found something
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["./a11y-report.ts"], ...(process.env["CI"] ? [["github"] as const] : [])],
  use: {
    baseURL: process.env["E2E_WEB"], viewport: { width: 1440, height: 900 }, locale: "en-IN", timezoneId: "Asia/Kolkata", actionTimeout: 10_000, navigationTimeout: 20_000,
    trace: "retain-on-failure", screenshot: "only-on-failure", acceptDownloads: true,
    launchOptions: { ...(own ? { executablePath: own } : {}), args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] },
  },
});
