export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function compareNumbers(a: number, b: number): number {
  return a - b
}

export function comparePath(a: string, b: string): number {
  const as = a.split('/')
  const bs = b.split('/')
  const n = Math.min(as.length, bs.length)
  for (let i = 0; i < n; i += 1) {
    const c = compareStrings(as[i]!, bs[i]!)
    if (c !== 0) return c
  }
  return compareNumbers(as.length, bs.length)
}

export function compareLineColumn(
  a: { line: number; column: number },
  b: { line: number; column: number }
): number {
  return compareNumbers(a.line, b.line) || compareNumbers(a.column, b.column)
}

export function compareIds(a: string, b: string): number {
  return compareStrings(a, b)
}

export interface BulkOrderItem {
  readonly projectId: string
  readonly reviewId: string
}

export function compareBulkReviewOrder(a: BulkOrderItem, b: BulkOrderItem): number {
  return compareStrings(a.projectId, b.projectId) || compareStrings(a.reviewId, b.reviewId)
}

export function sortBulkReviewItems<T extends BulkOrderItem>(items: readonly T[]): T[] {
  return [...items].sort(compareBulkReviewOrder)
}
