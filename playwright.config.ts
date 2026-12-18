import { defineConfig, devices } from '@playwright/test'

/**
 * Demo Engine — Playwright E2E Configuration
 *
 * Two test modes:
 *  - default  : structural tests with API mocks (no server required)
 *  - smoke    : real-stack tests against running Docker (requires docker compose up)
 *
 * Run modes:
 *   npx playwright test                  → all structural tests (mocked API)
 *   npx playwright test --project=smoke  → smoke tests (needs Docker)
 *   npx playwright test --update-snapshots → update visual baselines after intentional UI change
 */
export default defineConfig({
  testDir: './e2e/tests',
  fullyParallel: false,        // sequential — consistent screenshots
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: [['html', { outputFolder: 'e2e/report', open: 'never' }], ['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Consistent viewport for visual regression across machines
    viewport: { width: 1280, height: 800 },

  },

  webServer: {
    command: 'npm run dev --prefix client -- --host 127.0.0.1',
    url: 'http://127.0.0.1:5173',
    // Reuse the Docker-served client for smoke; start Vite only when structural
    // tests run without an existing server (including CI).
    reuseExistingServer: true,
    timeout: 120_000,
  },

  snapshotDir: './e2e/snapshots',
  snapshotPathTemplate: '{snapshotDir}/{testFilePath}/{arg}{ext}',

  // Allow up to 50 pixels difference (handles font rendering across OS/GPU)
  expect: {
    toHaveScreenshot: { maxDiffPixels: 50 },
  },

  projects: [
    {
      name: 'structural',  // default — mocked API, no Docker required
      use: { ...devices['Desktop Chrome'], timezoneId: 'UTC' },
      testMatch: ['**/*.spec.ts'],
      grep: /^(?!.*\[smoke\])/,
    },
    {
      name: 'smoke',       // real stack — requires docker compose up
      use: { ...devices['Desktop Chrome'] },
      testMatch: ['**/*.spec.ts'],
      grep: /\[smoke\]/,
    },
  ],
})
