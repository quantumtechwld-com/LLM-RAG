import { test as base, type Page } from '@playwright/test'

const STRUCTURAL_CLOCK_TIME = new Date('2026-07-12T17:08:00Z').getTime()

export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use, testInfo) => {
    if (testInfo.project.name === 'structural') {
      await page.clock.install({ time: STRUCTURAL_CLOCK_TIME })
    }

    await use(page)
  },
})

export { expect } from '@playwright/test'