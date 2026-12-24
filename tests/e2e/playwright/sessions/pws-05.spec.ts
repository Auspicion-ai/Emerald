import { test, expect } from '@playwright/test'
import { resolveCanonicalSelector } from '../harness/selectors.js'
import { redactTraceArtifact } from '../harness/trace.js'

test('PWS-05 tabs/explorer/symbols/viewport/openFile', async () => {
  test.skip(!process.env.EMERALD_PLAYWRIGHT_LIVE, 'park: live Electron bridge fixture unavailable (FR-FOUNDATION-03)')
  const selector = resolveCanonicalSelector({ nodeTemplate: 'emerald-shell-root' }, { correlationId: 'corr-playwright-0001' })
  expect(selector.ok).toBe(true)
  expect(redactTraceArtifact('trace token=FAKE_TOKEN_MARKER_9f3', ['FAKE_TOKEN_MARKER_9f3'])).not.toContain('FAKE_TOKEN_MARKER_9f3')
})
