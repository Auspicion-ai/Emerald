import { node, type ProvidentForest } from './forest.js'

export interface ExplorerInput {
  readonly files: ReadonlyArray<{ readonly path: string; readonly dirty?: boolean; readonly documentId?: string }>
}

export interface SymbolsInput {
  readonly symbols: ReadonlyArray<{
    readonly symbolId?: string
    readonly name: string
    readonly path?: string
    readonly language?: string
    readonly declarationKind?: string
    readonly line?: number
    readonly column?: number
    readonly documentId?: string
    readonly nodeId?: string
  }>
}

export function authorExplorerPane(input: ExplorerInput): ProvidentForest {
  const rows = [...(input.files ?? [])]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => node('div', `emerald-explorer-row-${file.path}`, file.path, {
      props: {
        path: file.path,
        dirty: file.dirty === true,
        ...(file.documentId !== undefined ? { documentId: file.documentId } : {})
      },
      handlers: [{ name: 'open-file', event: 'click', action: 'open-file' }]
    }))
  return [
    node('div', 'emerald-explorer-tree', undefined, {
      props: { count: rows.length },
      children: rows
    })
  ]
}

export function authorSymbolsPane(input: SymbolsInput): ProvidentForest {
  const sorted = [...(input.symbols ?? [])].sort((a, b) => {
    const an = a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    if (an !== 0) return an
    const al = a.line ?? 0
    const bl = b.line ?? 0
    return al - bl
  })
  const rows = sorted.map((symbol, index) => {
    const suffix = symbol.symbolId ?? `${symbol.name}-${symbol.line ?? 0}-${index}`
    const label = `${symbol.name}${symbol.declarationKind ? ` · ${symbol.declarationKind}` : ''}${symbol.line !== undefined ? ` · L${symbol.line}` : ''}`
    return node('div', `emerald-symbol-row-${suffix}`, label, {
      props: {
        ...(symbol.symbolId !== undefined ? { symbolId: symbol.symbolId } : {}),
        ...(symbol.name !== undefined ? { name: symbol.name } : {}),
        ...(symbol.path !== undefined ? { path: symbol.path } : {}),
        ...(symbol.line !== undefined ? { line: symbol.line } : {}),
        ...(symbol.column !== undefined ? { column: symbol.column } : {}),
        ...(symbol.documentId !== undefined ? { documentId: symbol.documentId } : {}),
        ...(symbol.nodeId !== undefined ? { nodeId: symbol.nodeId } : {})
      },
      handlers: [{ name: 'find-symbol', event: 'click', action: 'find-symbol' }]
    })
  })
  return [
    node('div', 'emerald-symbol-list', undefined, {
      props: { count: rows.length },
      children: rows
    })
  ]
}
