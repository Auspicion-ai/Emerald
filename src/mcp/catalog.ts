import { AI_TIER_ORDER_CANONICAL } from '../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import { deepFreeze, sanitizeFieldKey, sanitizeFieldPointer } from './errors.js'
import {
  canonicalRow,
  canonicalSort,
  deriveEntryMeta,
  internalNameMatches,
  moduleOwnsTool,
  moduleOwnsValid,
  validateArgSchema,
  validateCanonicalCatalog,
  validateCanonicalLayout
} from './parity.js'
import {
  MODULE_NAMES,
  TOOL_GROUPS,
  type AiTier,
  type CatalogEntry,
  type DeclaredModule,
  type FoundationRole,
  type ModuleName,
  type ToolGroup,
  type ToolHandler,
  type ToolPostCondition,
  type TransportKind
} from './types.js'

const REGISTRATION_KEYS = new Set([
  'tool', 'internalName', 'group', 'mutates', 'uiAction', 'minAiTier', 'reviewGated', 'argSchema', 'handler', 'postCondition'
])
const REGISTRATION_REQUIRED = [
  'tool', 'internalName', 'group', 'mutates', 'uiAction', 'minAiTier', 'argSchema', 'handler'
] as const

function fail(
  ctx: CorrelationContext,
  name: Parameters<typeof refuse>[0],
  spec: { readonly subject?: string; readonly field?: string; readonly detail?: string }
): Outcome<never> {
  const field = sanitizeFieldPointer(spec.field)
  return refuse(name, ctx, {
    ...(spec.subject !== undefined ? { subject: spec.subject } : {}),
    ...(field !== undefined ? { field } : {}),
    ...(spec.detail !== undefined ? { detail: spec.detail } : {})
  })
}

function sameArray(a: unknown, b: readonly unknown[]): boolean {
  return Array.isArray(a) && JSON.stringify(a) === JSON.stringify(b)
}

export function validateModuleDeclaration(
  input: unknown,
  existingModules: ReadonlySet<ModuleName>,
  existingByTool: ReadonlyMap<string, CatalogEntry>,
  ctx: CorrelationContext
): Outcome<DeclaredModule> {
  if (!isPlainObject(input)) {
    return fail(ctx, 'InvalidArgument', { subject: 'invalid-module', field: '/', detail: 'expected module declaration object' })
  }
  for (const key of Object.keys(input)) {
    if (key !== 'module' && key !== 'tools') {
      return fail(ctx, 'UnknownField', { subject: 'invalid-module', field: `/${sanitizeFieldKey(key)}`, detail: 'unrecognized declaration key' })
    }
  }
  if (!Object.prototype.hasOwnProperty.call(input, 'module') || input.module === undefined) {
    return fail(ctx, 'MissingField', { subject: 'invalid-module', field: '/module', detail: 'required field missing' })
  }
  if (!Object.prototype.hasOwnProperty.call(input, 'tools') || input.tools === undefined) {
    return fail(ctx, 'MissingField', { subject: 'invalid-module', field: '/tools', detail: 'required field missing' })
  }
  if (typeof input.module !== 'string') {
    return fail(ctx, 'InvalidArgument', { subject: 'invalid-module', field: '/module', detail: 'expected string' })
  }
  if (!moduleOwnsValid(input.module)) {
    return fail(ctx, 'SchemaMismatch', { subject: 'invalid-module', field: '/module', detail: 'unknown runtime module' })
  }
  const module: ModuleName = input.module
  if (existingModules.has(module)) {
    return fail(ctx, 'InvalidArgument', { subject: module, field: '/module', detail: 'module already declared' })
  }
  if (!Array.isArray(input.tools)) {
    return fail(ctx, 'InvalidArgument', { subject: module, field: '/tools', detail: 'expected array' })
  }
  const layout = validateCanonicalLayout(ctx)
  if (!layout.ok) return fail(ctx, 'SchemaMismatch', { subject: 'canonical.layout', field: layout.refusal.field, detail: 'canonical layout drift' })
  const cat = validateCanonicalCatalog(ctx, layout.value)
  if (!cat.ok) return fail(ctx, 'SchemaMismatch', { subject: 'canonical.toolCatalog', field: cat.refusal.field, detail: 'canonical catalog drift' })

  const entries: CatalogEntry[] = []
  const seenTools = new Set<string>()
  const seenInternals = new Set<string>()
  for (let i = 0; i < input.tools.length; i += 1) {
    const raw = input.tools[i]
    if (!isPlainObject(raw)) {
      return fail(ctx, 'InvalidArgument', { subject: module, field: `/tools/${i}`, detail: 'tool registration malformed' })
    }
    for (const key of Object.keys(raw)) {
      if (!REGISTRATION_KEYS.has(key)) {
        return fail(ctx, 'UnknownField', { subject: module, field: `/tools/${i}/${sanitizeFieldKey(key)}`, detail: 'unrecognized registration key' })
      }
    }
    for (const key of REGISTRATION_REQUIRED) {
      if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) {
        return fail(ctx, 'MissingField', { subject: module, field: `/tools/${i}/${key}`, detail: 'required field missing' })
      }
    }
    if (typeof raw.tool !== 'string' || raw.tool.length === 0 || raw.tool.length > 128) {
      return fail(ctx, 'InvalidArgument', { subject: module, field: `/tools/${i}/tool`, detail: 'tool name must be a bounded string' })
    }
    const tool = raw.tool
    const row = canonicalRow(tool)
    if (!row) {
      return fail(ctx, 'SchemaMismatch', { subject: module, field: `/tools/${i}/tool`, detail: 'unknown canonical tool' })
    }
    if (typeof raw.internalName !== 'string' || !internalNameMatches(module, tool, raw.internalName)) {
      return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/internalName`, detail: 'internal name does not match module grammar' })
    }
    if (seenInternals.has(raw.internalName)) {
      return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/internalName`, detail: 'duplicate internal name' })
    }
    seenInternals.add(raw.internalName)
    if (!moduleOwnsTool(module, tool)) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/tool`, detail: 'module does not own tool' })
    }
    if (typeof raw.group !== 'string') return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/group`, detail: 'expected string' })
    if (!(TOOL_GROUPS as readonly string[]).includes(raw.group) || raw.group !== row.group) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/group`, detail: 'group conflicts with canonical tool metadata' })
    }
    if (typeof raw.mutates !== 'boolean') return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/mutates`, detail: 'expected boolean' })
    if (raw.mutates !== row.mutates) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/mutates`, detail: 'mutates conflicts with canonical tool metadata' })
    }
    if (raw.uiAction !== null && typeof raw.uiAction !== 'string') {
      return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/uiAction`, detail: 'expected string or null' })
    }
    if (raw.uiAction !== row.uiAction) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/uiAction`, detail: 'uiAction conflicts with canonical tool metadata' })
    }
    if (raw.uiAction !== null) {
      if (layout.value.actionToTool.get(raw.uiAction) !== tool || layout.value.toolToAction.get(tool) !== raw.uiAction) {
        return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/uiAction`, detail: 'uiAction layout mapping mismatch' })
      }
    }
    if (raw.minAiTier !== null && typeof raw.minAiTier !== 'string') {
      return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/minAiTier`, detail: 'expected string or null' })
    }
    if (raw.minAiTier !== row.minAiTier) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/minAiTier`, detail: 'minAiTier conflicts with canonical tool metadata' })
    }
    if (row.minAiTier !== null && !(AI_TIER_ORDER_CANONICAL as readonly string[]).includes(row.minAiTier)) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/minAiTier`, detail: 'canonical minAiTier invalid' })
    }
    if (typeof raw.handler !== 'function') {
      return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/handler`, detail: 'handler must be a function' })
    }
    if (raw.postCondition !== undefined && typeof raw.postCondition !== 'function') {
      return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/postCondition`, detail: 'postCondition must be a function' })
    }
    const meta = deriveEntryMeta(row, ctx)
    if (!meta.ok) {
      return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/reviewGated`, detail: meta.refusal.detail })
    }
    if (raw.reviewGated !== undefined) {
      if (typeof raw.reviewGated !== 'boolean') {
        return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/reviewGated`, detail: 'expected boolean' })
      }
      if (raw.reviewGated !== meta.value.reviewGated) {
        return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/reviewGated`, detail: 'reviewGated conflicts with canonical reviewPolicy metadata' })
      }
    }
    if (raw.explicitHumanStaging !== undefined) {
      if (typeof raw.explicitHumanStaging !== 'boolean') return fail(ctx, 'InvalidArgument', { subject: tool, field: `/tools/${i}/explicitHumanStaging`, detail: 'expected boolean' })
      if (raw.explicitHumanStaging !== meta.value.explicitHumanStaging) return fail(ctx, 'SchemaMismatch', { subject: tool, field: `/tools/${i}/explicitHumanStaging`, detail: 'explicitHumanStaging conflicts with canonical reviewPolicy metadata' })
    }
    const argSchema = validateArgSchema(raw.argSchema, tool, ctx)
    if (!argSchema.ok) {
      return fail(ctx, 'SchemaMismatch', {
        subject: tool,
        field: `/tools/${i}${argSchema.refusal.field ?? '/argSchema'}`,
        detail: argSchema.refusal.detail ?? 'argSchema malformed'
      })
    }
    if (seenTools.has(tool) || existingByTool.has(tool)) {
      return fail(ctx, 'app-namespace-claimed', { subject: tool, field: `/tools/${i}/tool`, detail: 'duplicate public tool leaf' })
    }
    seenTools.add(tool)
    const entry: CatalogEntry = deepFreeze({
      tool,
      internalName: raw.internalName,
      module,
      group: raw.group as ToolGroup,
      mutates: raw.mutates,
      uiAction: raw.uiAction as string | null,
      minAiTier: raw.minAiTier as AiTier | null,
      reviewGated: meta.value.reviewGated,
      explicitHumanStaging: meta.value.explicitHumanStaging,
      mcpExposed: meta.value.mcpExposed,
      allowedTransports: [...meta.value.allowedTransports] as TransportKind[],
      allowedRoles: [...meta.value.allowedRoles] as FoundationRole[],
      selfApprovalDenied: meta.value.selfApprovalDenied,
      argSchema: raw.argSchema as never,
      handler: raw.handler as ToolHandler,
      ...(raw.postCondition !== undefined ? { postCondition: raw.postCondition as ToolPostCondition } : {})
    })
    entries.push(entry)
  }
  const sorted = canonicalSort(entries)
  const mcpEntries = sorted.filter((e) => e.mcpExposed === true)
  const declared: DeclaredModule = deepFreeze({
    module,
    entries: sorted,
    mcpEntries
  })
  void MODULE_NAMES
  return ok(declared)
}
