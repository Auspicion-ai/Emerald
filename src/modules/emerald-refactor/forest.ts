export interface ProvidentNode {
  readonly type: string
  readonly css?: {
    readonly id?: string
    readonly class?: string
    readonly classes?: Readonly<Record<string, string>>
  }
  readonly content?: unknown
  readonly props?: Readonly<Record<string, unknown>>
  readonly handlers?: ReadonlyArray<{ readonly name?: string; readonly event?: string; readonly action?: string }>
  readonly children?: readonly ProvidentNode[]
}

export type ProvidentForest = ProvidentNode[]

export function node(
  type: string,
  id: string,
  content?: unknown,
  extra: {
    readonly props?: Record<string, unknown>
    readonly handlers?: ReadonlyArray<{ readonly name?: string; readonly event?: string; readonly action?: string }>
    readonly children?: readonly ProvidentNode[]
    readonly className?: string
  } = {}
): ProvidentNode {
  const css: { id?: string; class?: string; classes?: Record<string, string> } = { id }
  if (extra.className !== undefined) {
    css.class = extra.className
    css.classes = { [extra.className]: 'true' }
  }
  const out: { -readonly [K in keyof ProvidentNode]: ProvidentNode[K] } = {
    type,
    css
  }
  if (content !== undefined) out.content = content
  if (extra.props && Object.keys(extra.props).length > 0) out.props = extra.props
  if (extra.handlers && extra.handlers.length > 0) out.handlers = extra.handlers
  if (extra.children && extra.children.length > 0) out.children = extra.children
  return out
}

export function flattenForest(forest: readonly ProvidentNode[]): ProvidentNode[] {
  const out: ProvidentNode[] = []
  const walk = (nodes: readonly ProvidentNode[]): void => {
    for (const n of nodes) {
      out.push(n)
      if (n.children) walk(n.children)
    }
  }
  walk(forest)
  return out
}

export function forestNodeIds(forest: readonly ProvidentNode[]): string[] {
  const ids: string[] = []
  for (const n of flattenForest(forest)) {
    if (typeof n.css?.id === 'string' && n.css.id.length > 0) ids.push(n.css.id)
  }
  return ids
}

export function hasDuplicateNodeIds(forest: readonly ProvidentForest[] | ProvidentForest): boolean {
  const ids = forestNodeIds(Array.isArray(forest[0]) ? (forest as ProvidentForest[]).flat() : (forest as ProvidentForest))
  return new Set(ids).size !== ids.length
}
