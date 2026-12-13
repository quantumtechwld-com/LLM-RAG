import { test as base, type Page } from '@playwright/test'
import { E2E_FIXED_NOW } from './test-data'

export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use, testInfo) => {
    if (testInfo.project.name === 'structural') {
      await page.clock.install({ time: new Date(E2E_FIXED_NOW) })
    }

    await use(page)
  },
})

export { expect } from '@playwright/test'