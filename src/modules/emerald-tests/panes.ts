import { limitValue } from '../../shared/emerald/canonical.js'
import type { Refusal } from '../../shared/emerald/result.js'
import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import type { LatestTestRunView } from './metrics.js'

export function authorTestPane(view: LatestTestRunView | null, busy: boolean): ProvidentForest {
  const rows: ProvidentNode[] = []
  if (view) {
    const maxRows = Math.min(limitValue('MAX_UI_PALETTE_ITEMS'), limitValue('MAX_SEARCH_TOP_K'))
    for (const test of view.record.tests.slice(0, maxRows)) {
      rows.push(node('div', `emerald-test-row-${test.testId}`, `${test.testId} · ${test.outcome} · ${test.durationUs}us · exec ${test.executions} · lines ${test.lineCount}`, {
        props: { testId: test.testId, outcome: test.outcome, durationUs: test.durationUs, executions: test.executions, lineCount: test.lineCount }
      }))
    }
  }
  const summary = view
    ? `${view.record.status} · ${view.record.summary.passed}/${view.record.summary.totalTests} passed · ${view.record.debugSettingsKey.slice(0, 8)}`
    : busy ? 'Running tests...' : 'No test run'
  return [
    node('section', 'pane-emerald-tests', summary, {
      props: { busy, hasRun: view !== null },
      children: [
        node('div', 'emerald-test-metrics', summary, { props: { busy } }),
        node('button', 'emerald-test-run-button', 'Run tests', {
          props: { disabled: busy, tool: 'emerald.tests.run', group: 'emerald-tests' },
          ...(busy ? {} : { handlers: [{ name: 'run-tests', event: 'click', action: 'run-tests' }] })
        }),
        ...rows
      ]
    })
  ]
}

export function authorProblemPane(view: LatestTestRunView | null, refusal: Refusal | null): ProvidentForest {
  const problems: ProvidentNode[] = []
  if (refusal) {
    problems.push(node('div', 'emerald-problem-list', `Refused: ${refusal.name}`, {
      props: { refusal: refusal.name, ...(refusal.subject !== undefined ? { subject: refusal.subject } : {}), ...(refusal.field !== undefined ? { field: refusal.field } : {}) }
    }))
    return [node('section', 'pane-emerald-problems', undefined, { children: problems })]
  }
  if (view) {
    const maxRows = Math.min(limitValue('MAX_UI_PALETTE_ITEMS'), limitValue('MAX_SEARCH_TOP_K'))
    let emitted = 0
    for (const test of view.record.tests) {
      if (emitted >= maxRows) break
      if (test.outcome !== 'failed' && test.outcome !== 'error') continue
      emitted += 1
      problems.push(node('div', `emerald-test-row-${test.testId}`, `${test.testId} · ${test.outcome}`, {
        props: { testId: test.testId, outcome: test.outcome }
      }))
    }
  }
  const content = problems.length > 0 ? `${problems.length} problem(s)` : 'No problems'
  return [
    node('section', 'pane-emerald-problems', content, {
      children: [
        node('div', 'emerald-problem-list', content, { props: { problemCount: problems.length } }),
        ...problems
      ]
    })
  ]
}
