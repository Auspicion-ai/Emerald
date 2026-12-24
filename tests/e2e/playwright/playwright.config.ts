import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './sessions',
  timeout: 30000,
  forbidOnly: true,
  retries: 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off'
  }
})
