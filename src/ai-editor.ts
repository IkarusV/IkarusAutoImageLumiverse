/**
 * AI Character Replacement Editor â€” ported from IkarusAutoImage Â§2815-3214.
 *
 * This is a pure module: it turns a model's JSON reply into a *validated plan*
 * that the UI previews and only then applies.
 *
 * Safety semantics copied exactly from the original:
 *  - only this character's **enabled local** replacements are ever visible
 *  - child rules are included only with Ultimate control
 *  - `create` is refused unless the user typed `--create` (or `--create *`)
 *  - `remove` is refused unless the user typed `--remove` â€” even in Ultimate mode,
 *    because deletion is destructive
 *  - unknown targets become "ignored" notes, never fatal errors
 *  - children cannot have children; a rule with children cannot become a child
 *  - unchanged fields are pruned so the preview shows only real edits
 */

import type { Replacement } from './prompt-engine'

export const AI_EDITOR_MODES = {
  tags: { label: 'Tags only', fields: ['replacement'] as const },
  caption: { label: 'Caption only', fields: ['caption'] as const },
  krea2: { label: 'Krea 2 only', fields: ['krea2'] as const },
  all: { label: 'Tags + Caption + Krea 2', fields: ['replacement', 'caption', 'krea2'] as const },
}

export type AiEditorMode = keyof typeof AI_EDITOR_MODES
export type AiTextField = 'replacement' | 'caption' | 'krea2'

export const AI_EDITOR_FIELD_KEYS: Record<AiTextField, string> = {
  replacement: 'tags',
  caption: 'caption',
  krea2: 'krea2',
}

export const AI_EDITOR_GROUP_MODES = ['OR', 'AND', 'XOR', 'NOR', 'CHILD'] as const
export type GroupMode = (typeof AI_EDITOR_GROUP_MODES)[number]

export const AI_EDITOR_PARENT_KEYS = [
  'parent',
  'parentName',
  'parent_name',
  'parentId',
  'parent_id',
  'parentFilter',
  'parent_filter',
]

export interface TriggerGroup {
  trigger: string
  matchMode: string
}

export interface AiFlags {
  remove: Set<string>
  create: Set<string>
  createAll: boolean
  createRequested: boolean
}

export interface AiFieldPatch {
  name?: string
  trigger?: string
  triggerGroups?: TriggerGroup[]
  replacement?: string
  caption?: string
  krea2?: string
  replaceMode?: string
  shortTag?: string
  priority?: number
  enabled?: boolean
  parent?: { id: string; name: string } | null
}

export type PlanItem =
  | { type: 'create'; name: string; fields: AiFieldPatch; parent: { id?: string; name: string; createName?: string } | null }
  | { type: 'update'; target: ReplacementLike; fields: AiFieldPatch }
  | { type: 'remove'; target: ReplacementLike }

export interface Plan {
  plan: PlanItem[]
  ignored: string[]
}

/** Minimal view of a replacement rule this module needs. */
export interface ReplacementLike {
  id: string
  name: string
  trigger: string
  matchMode?: string
  triggerGroups?: TriggerGroup[]
  replacement?: string
  caption?: string
  krea2?: string
  replaceMode?: string
  shortTag?: string
  priority?: number
  parentId?: string | null
  enabled?: boolean
}

export const aiEditorMode = (value: unknown): AiEditorMode =>
  AI_EDITOR_MODES[value as AiEditorMode] ? (value as AiEditorMode) : 'all'

export const aiEditorKey = (value: unknown): string => String(value ?? '').trim().toLowerCase()

/** Enabled local rules for one character; children only when asked. */
export function aiEditorCharacterRules(
  replacements: ReplacementLike[],
  charId: string | null,
  includeChildren = false,
): ReplacementLike[] {
  if (!charId) return []
  // Two spellings live in the wild: 'char' (SillyTavern import) and 'character'
  // (the editor's own scope value). Accepting only one of them selected nothing
  // for cards stored with the other, which looked like "the editor sees an
  // empty list" (the AI then answered "the list is missing").
  const wanted = bareKey(charId)
  const own = (replacements ?? []).filter((rule) => {
    const scope = String((rule as unknown as { scope?: string }).scope ?? '')
    if (scope !== 'char' && scope !== 'character') return false
    if (rule.enabled === false) return false
    const char = String((rule as unknown as { charId?: string | null }).charId ?? '')
    return Boolean(char) && bareKey(char) === wanted
  })
  const parents = own.filter((rule) => !rule.parentId)
  if (!includeChildren) return parents
  const parentIds = new Set(parents.map((rule) => rule.id))
  return parents.concat(own.filter((rule) => rule.parentId && parentIds.has(rule.parentId)))
}

/** Compare ids across the `id_`/`avatar_` spellings stored by older builds. */
function bareKey(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/^avatar_/i, '')
    .replace(/^id_/i, '')
    .trim()
    .toLowerCase()
}

/** Parse `--create A, B` and `--remove C` out of the user's request. */
export function parseAiEditorFlags(text: string): AiFlags {
  const raw = String(text ?? '')
  const out: AiFlags = {
    remove: new Set(),
    create: new Set(),
    createAll: false,
    createRequested: /(?:^|\s)--create(?:\s|$)/i.test(raw),
  }
  const regex = /--(remove|create)(?:\s+([^\n]*?))?(?=\s--(?:remove|create)\b|\n|$)/gi
  for (const match of raw.matchAll(regex)) {
    const kind = match[1].toLowerCase()
    if (kind === 'create') out.createRequested = true
    for (let name of String(match[2] ?? '').split(',')) {
      name = name.trim().replace(/^[("'\[]+|[)"'\]]+$/g, '').trim().toLowerCase()
      if (!name) continue
      if (kind === 'create' && (name === '*' || name === 'all')) out.createAll = true
      else if (kind === 'create') out.create.add(name)
      else out.remove.add(name)
    }
  }
  return out
}

/** Remove the flags before the request is shown to the model or used as a title. */
export function stripAiEditorFlags(text: string): string {
  return String(text ?? '').replace(/--(remove|create)\s+[^\n]*/gi, '').trim()
}

/** Tolerant JSON extraction: bare, fenced, embedded object or array. */
export function parseAiEditorJson(raw: string): Array<Record<string, unknown>> | null {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')
  const candidates = [text]
  const obj = text.match(/\{[\s\S]*\}/)
  if (obj) candidates.push(obj[0])
  const arr = text.match(/\[[\s\S]*\]/)
  if (arr) candidates.push(arr[0])

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate) as unknown
      if (Array.isArray(value)) return value as Array<Record<string, unknown>>
      const operations = (value as { operations?: unknown })?.operations
      if (Array.isArray(operations)) return operations as Array<Record<string, unknown>>
    } catch {
      /* try next candidate */
    }
  }
  return null
}

export function aiEditorText(value: unknown): string {
  if (Array.isArray(value)) return value.map((entry) => String(entry).trim()).filter(Boolean).join(', ')
  return typeof value === 'string' ? value.trim() : ''
}

/** Normalise incoming trigger groups. */
export function aiEditorGroups(value: unknown): TriggerGroup[] | null {
  if (!Array.isArray(value)) return null
  const out: TriggerGroup[] = []
  for (const entry of value) {
    const isObject = entry && typeof entry === 'object' && !Array.isArray(entry)
    const record = entry as Record<string, unknown>
    const trigger = aiEditorText(isObject ? (record.trigger ?? record.triggers ?? record.words) : entry)
    if (!trigger) continue
    let mode = String((isObject && (record.mode ?? record.matchMode ?? record.type)) || 'OR')
      .trim()
      .toUpperCase()
      .split(/[\s(]/)[0]
    if (!AI_EDITOR_GROUP_MODES.includes(mode as GroupMode)) mode = 'OR'
    out.push({ trigger, matchMode: mode })
  }
  return out
}

/** CHILD is valid only on group 1 of a child rule. */
export function aiEditorFixGroups(groups: TriggerGroup[], isChild: boolean): TriggerGroup[] {
  return groups.map((group, index) => ({
    trigger: group.trigger,
    matchMode: group.matchMode === 'CHILD' && (index > 0 || !isChild) ? 'OR' : group.matchMode,
  }))
}

export function aiEditorReplaceMode(value: unknown): string {
  const key = aiEditorKey(value).replace(/[\s,-]+/g, '_')
  if (key === 'first' || key === 'first_occurrence') return 'first'
  if (key === 'all' || key === 'all_occurrences') return 'all'
  if (key.startsWith('first_full')) return 'first_full'
  return ''
}

/** Existing groups for a rule, tolerating rules that only carry `trigger`. */
export function normalizeGroups(rule: ReplacementLike): TriggerGroup[] {
  if (Array.isArray(rule.triggerGroups) && rule.triggerGroups.length) {
    return rule.triggerGroups.map((group) => ({ trigger: group.trigger, matchMode: group.matchMode }))
  }
  return rule.trigger ? [{ trigger: rule.trigger, matchMode: rule.matchMode || 'OR' }] : []
}

/** What the model is allowed to see for one rule. */
export function aiEditorVisibleRule(
  rule: ReplacementLike,
  mode: AiEditorMode,
  ultimate: boolean,
  byId: Map<string, ReplacementLike>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { id: rule.id, name: rule.name }
  if (ultimate) {
    out.parent = rule.parentId ? byId.get(rule.parentId)?.name || rule.parentId : null
    out.triggerGroups = normalizeGroups(rule).map((group) => ({
      trigger: group.trigger,
      mode: group.matchMode,
    }))
    out.replaceMode = rule.replaceMode || 'first'
    out.priority = rule.priority || 0
    if (rule.replaceMode === 'first_full' || rule.shortTag) out.shortTag = rule.shortTag || ''
  } else {
    out.triggers = rule.trigger
  }
  for (const field of AI_EDITOR_MODES[mode].fields) {
    out[AI_EDITOR_FIELD_KEYS[field]] = rule[field] || ''
  }
  return out
}

/** Fields the model may change, gated by mode and Ultimate control. */
export function aiEditorPickFields(
  op: Record<string, unknown>,
  mode: AiEditorMode,
  ultimate: boolean,
): AiFieldPatch {
  const fields: AiFieldPatch = {}
  const groups = ultimate ? aiEditorGroups(op.triggerGroups ?? op.trigger_groups) : null
  if (groups?.length) fields.triggerGroups = groups
  else {
    const trigger = aiEditorText(op.triggers ?? op.trigger)
    if (trigger) fields.trigger = trigger
  }

  const allowed = AI_EDITOR_MODES[mode].fields
  const texts: Record<AiTextField, unknown> = {
    replacement: op.tags ?? op.replacement,
    caption: op.caption,
    krea2: op.krea2,
  }
  for (const field of allowed) {
    const value = aiEditorText(texts[field])
    if (value) fields[field] = value
  }

  if (ultimate) {
    const replaceMode = aiEditorReplaceMode(op.replaceMode ?? op.replace_mode)
    if (replaceMode) fields.replaceMode = replaceMode
    if (op.shortTag !== undefined || op.short_tag !== undefined) {
      fields.shortTag = aiEditorText(op.shortTag ?? op.short_tag)
    }
    const priority = op.priority
    if (priority !== undefined && priority !== null && priority !== '' && Number.isFinite(Number(priority))) {
      fields.priority = Math.trunc(Number(priority))
    }
    const newName = String(op.newName ?? op.rename ?? '').trim()
    if (newName) fields.name = newName
    if (op.enabled === false) fields.enabled = false
  }
  return fields
}

export function aiEditorParentRef(op: Record<string, unknown>, ultimate: boolean): string | undefined {
  if (!ultimate || !op || typeof op !== 'object') return undefined
  for (const key of AI_EDITOR_PARENT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(op, key)) {
      const value = op[key]
      return value === null || value === undefined ? '' : String(value).trim()
    }
  }
  return undefined
}

/**
 * Turn the raw model reply into a validated plan. Permission checks, parent
 * resolution and no-op pruning all happen here so the UI can simply preview it.
 */
export function buildAiEditorPlan(
  raw: string,
  mode: AiEditorMode,
  flags: AiFlags,
  rules: ReplacementLike[],
  ultimate = false,
): Plan {
  const resolvedMode = aiEditorMode(mode)
  const operations = parseAiEditorJson(raw)
  if (!operations) return { plan: [], ignored: ['The AI response was not valid JSON.'] }

  const byId = new Map(rules.map((rule) => [rule.id, rule]))
  const nameCount = new Map<string, number>()
  for (const rule of rules) {
    nameCount.set(aiEditorKey(rule.name), (nameCount.get(aiEditorKey(rule.name)) || 0) + 1)
  }
  const byName = new Map(
    rules.filter((rule) => nameCount.get(aiEditorKey(rule.name)) === 1).map((rule) => [aiEditorKey(rule.name), rule]),
  )
  const hasChildren = new Set(rules.filter((rule) => rule.parentId).map((rule) => rule.parentId as string))

  const plan: PlanItem[] = []
  const ignored: string[] = []
  const touched = new Set<string>()
  const removed = new Set<string>()
  const creates: Array<{ name: string; fields: AiFieldPatch; parentRef: string }> = []
  const updates: Array<{ target: ReplacementLike; fields: AiFieldPatch; parentRef?: string }> = []

  for (const op of operations) {
    if (!op || typeof op !== 'object') continue
    const action = aiEditorKey(op.action || 'update')
    const isCreateAction =
      action === 'create' || action === 'add' || action === 'new'
      || action.startsWith('create_') || action.startsWith('add_')
    const target = byId.get(String(op.id ?? '')) || byName.get(aiEditorKey(op.name))
    const label = String(op.name || op.id || '(unnamed)')

    if (action === 'remove' || action === 'delete') {
      if (!target) {
        ignored.push(`Remove "${label}": replacement not found`)
        continue
      }
      const parent = target.parentId ? byId.get(target.parentId) : null
      const allowed = flags.remove.has(aiEditorKey(target.name)) || (parent && flags.remove.has(aiEditorKey(parent.name)))
      if (!allowed) {
        ignored.push(`Remove "${target.name}": missing --remove ${target.name}`)
        continue
      }
      if (touched.has(target.id)) continue
      touched.add(target.id)
      removed.add(target.id)
      plan.push({ type: 'remove', target })
      continue
    }

    const fields = aiEditorPickFields(op, resolvedMode, ultimate)
    const parentRef = aiEditorParentRef(op, ultimate)

    if (isCreateAction && !target) {
      const name = String(op.name || '').trim()
      if (!name) {
        ignored.push('Create: missing name')
        continue
      }
      if (creates.some((entry) => aiEditorKey(entry.name) === aiEditorKey(name))) continue
      delete fields.name
      creates.push({ name, fields, parentRef: parentRef || '' })
      continue
    }

    if (!target) {
      ignored.push(`Update "${label}": replacement not found (ignored)`)
      continue
    }
    if (touched.has(target.id)) continue
    touched.add(target.id)
    updates.push({ target, fields, parentRef })
  }

  const willBeChild = new Set(updates.filter((entry) => entry.parentRef).map((entry) => entry.target.id))
  const createdNames = new Map<string, { name: string }>()

  const resolveParent = (ref: string, selfId: string | null): { id?: string; name?: string; createName?: string; error?: string } => {
    const existing = byId.get(ref) || byName.get(aiEditorKey(ref))
    if (existing) {
      if (existing.id === selfId) return { error: 'cannot be its own parent' }
      if (existing.parentId || willBeChild.has(existing.id)) {
        return { error: `"${existing.name}" is a child and cannot have children` }
      }
      if (removed.has(existing.id)) return { error: `"${existing.name}" is being removed` }
      return { id: existing.id, name: existing.name }
    }
    const created = createdNames.get(aiEditorKey(ref))
    if (created) return { createName: created.name, name: created.name }
    if (creates.some((entry) => entry.parentRef && aiEditorKey(entry.name) === aiEditorKey(ref))) {
      return { error: `"${ref}" is a child and cannot have children` }
    }
    return { error: `parent "${ref}" not found` }
  }

  // Top-level creations first so children can reference them in any JSON order.
  const ordered = [...creates.filter((entry) => !entry.parentRef), ...creates.filter((entry) => entry.parentRef)]
  for (const creation of ordered) {
    let parent: { id?: string; name: string; createName?: string } | null = null
    if (creation.parentRef) {
      const resolved = resolveParent(creation.parentRef, null)
      if (resolved.error) {
        ignored.push(`Create "${creation.name}": ${resolved.error}`)
        continue
      }
      parent = { id: resolved.id, name: resolved.name ?? resolved.createName ?? creation.parentRef, createName: resolved.createName }
    }

    // Ultimate control authorises field edits and creation together, but the
    // explicit `--create` flag is still mandatory.
    const allowed =
      ultimate || flags.createAll || flags.createRequested
      || flags.create.has(aiEditorKey(creation.name))
      || (parent && flags.create.has(aiEditorKey(parent.name)))
    if (!allowed) {
      ignored.push(`Create "${creation.name}": missing --create ${parent ? parent.name : creation.name}`)
      continue
    }
    if (!creation.fields.krea2 && !creation.fields.replacement && !creation.fields.caption) {
      ignored.push(`Create "${creation.name}": no replacement text`)
      continue
    }
    if (creation.fields.triggerGroups) {
      creation.fields.triggerGroups = aiEditorFixGroups(creation.fields.triggerGroups, Boolean(parent))
    }
    if (!parent) createdNames.set(aiEditorKey(creation.name), creation)
    plan.push({ type: 'create', name: creation.name, fields: creation.fields, parent })
  }

  for (const update of updates) {
    const { target, fields } = update
    let effectiveChild = Boolean(target.parentId)

    if (update.parentRef !== undefined) {
      if (update.parentRef === '') {
        if (target.parentId) {
          fields.parent = null
          effectiveChild = false
        }
      } else if (hasChildren.has(target.id)) {
        ignored.push(`Update "${target.name}": has children, so it cannot become a child`)
      } else {
        const parent = resolveParent(update.parentRef, target.id)
        if (parent.error) ignored.push(`Update "${target.name}": ${parent.error}`)
        else if (parent.id !== target.parentId) {
          fields.parent = { id: parent.id as string, name: parent.name as string }
          effectiveChild = true
        }
      }
    }

    const current = normalizeGroups(target)
    if (fields.triggerGroups) {
      fields.triggerGroups = aiEditorFixGroups(fields.triggerGroups, effectiveChild)
    } else if (!effectiveChild && current[0]?.matchMode === 'CHILD') {
      fields.triggerGroups = aiEditorFixGroups(
        fields.trigger ? [{ ...current[0], trigger: fields.trigger }, ...current.slice(1)] : current,
        false,
      )
    }
    if (fields.triggerGroups) delete fields.trigger

    // Prune anything that would not actually change.
    if (fields.triggerGroups && JSON.stringify(fields.triggerGroups) === JSON.stringify(current)) {
      delete fields.triggerGroups
    }
    if (fields.trigger && fields.trigger === target.trigger) delete fields.trigger
    const textFields: Array<'name' | AiTextField | 'replaceMode' | 'shortTag'> = [
      'name', 'replacement', 'caption', 'krea2', 'replaceMode', 'shortTag',
    ]
    for (const key of textFields) {
      if (key in fields) {
        const currentValue = (target[key] ?? (key === 'replaceMode' ? 'first' : '')) as unknown
        if (fields[key] === currentValue) delete fields[key]
      }
    }
    if ('priority' in fields && fields.priority === (target.priority || 0)) delete fields.priority
    if (!Object.keys(fields).length) {
      ignored.push(`Update "${target.name}": no allowed fields changed`)
      continue
    }
    plan.push({ type: 'update', target, fields })
  }

  return { plan, ignored }
}

/** Apply one field patch onto a rule in place (used when the plan is accepted). */
export function aiEditorAssignFields(rule: ReplacementLike, fields: AiFieldPatch): void {
  if (fields.name) rule.name = fields.name
  if (fields.triggerGroups) {
    rule.triggerGroups = fields.triggerGroups.map((group) => ({ ...group }))
    rule.trigger = fields.triggerGroups[0].trigger
    rule.matchMode = fields.triggerGroups[0].matchMode
  } else if (fields.trigger) {
    const groups = normalizeGroups(rule)
    if (groups.length) groups[0].trigger = fields.trigger
    else groups.push({ trigger: fields.trigger, matchMode: rule.matchMode || 'OR' })
    rule.triggerGroups = groups
    rule.trigger = fields.trigger
  }
  if (fields.replacement) rule.replacement = fields.replacement
  if (fields.caption) rule.caption = fields.caption
  if (fields.krea2) rule.krea2 = fields.krea2
  if (fields.replaceMode) rule.replaceMode = fields.replaceMode
  if ('shortTag' in fields) rule.shortTag = fields.shortTag
  if ('priority' in fields) rule.priority = fields.priority
  if (fields.enabled === false) rule.enabled = false
}

/** The two system prompts: normal (tags-only edits) and Ultimate control. */
export function aiEditorSystemPrompt(mode: AiEditorMode, ultimate: boolean): string {
  const fieldList = AI_EDITOR_MODES[mode].fields.map(
    (field) =>
      ({
        replacement: '"tags" (danbooru-style comma-separated tags)',
        caption: '"caption" (natural-language description)',
        krea2: '"krea2" (Krea 2 description)',
      })[field],
  )
  const fieldRule = `Mode: ${AI_EDITOR_MODES[mode].label}. Replacement text fields allowed: ${fieldList.join(', ')}. Any other replacement text field will be discarded.`
  const textKey = AI_EDITOR_FIELD_KEYS[AI_EDITOR_MODES[mode].fields[0]]

  if (!ultimate) {
    return `You edit image-prompt replacement rules for characters of one roleplay card. Return strict JSON only, with no Markdown or commentary, using this schema:
{"operations":[{"action":"update","id":"existing id","triggers":"comma-separated trigger words","${textKey}":"..."},{"action":"create","name":"New Character","triggers":"...","${textKey}":"..."},{"action":"remove","id":"existing id"}]}
Rules:
- "update" must reference an existing id from the current list. Include only fields you change.
- "triggers" replaces the full trigger list; keep useful existing triggers when adding new ones.
- Use "create" only for characters the user wants added. Use "remove" only when the user explicitly asks.
- Never invent ids.
${fieldRule}`
  }

  return `You edit image-prompt replacement rules of one roleplay card. A rule finds trigger words in an image prompt and replaces them with its replacement text. Return strict JSON only, with no Markdown or commentary, using this schema:
{"operations":[
 {"action":"update","id":"existing id", "...only the fields you change..."},
 {"action":"create","name":"Erza Scarlet","triggerGroups":[{"trigger":"erza, erza scarlet","mode":"OR"}],"replaceMode":"all","priority":0,"${textKey}":"..."},
 {"action":"create","name":"Erza Heaven's Wheel Armor","parent":"Erza Scarlet","triggerGroups":[{"trigger":"armor","mode":"CHILD"},{"trigger":"swords, blades","mode":"OR"}],"replaceMode":"all","priority":5,"${textKey}":"..."},
 {"action":"remove","id":"existing id"}
]}
Fields:
- "name": name of a new rule. To rename an existing rule use "newName".
- "triggerGroups": ordered list that replaces ALL trigger groups of the rule. Group 1 holds the comma-separated words that get replaced in the prompt. Every additional group is a condition that must also be true for the rule to fire. "mode" per group: "OR" (any word present), "AND" (all words present), "XOR" (exactly one word present), "NOR" (no word present). "CHILD" is allowed only on group 1 of a child rule and means "fire only when the parent rule fired".
- "parent": name or id of a top-level rule (existing, or created in this same response) that makes this rule its child. Children cannot have children. Use "parent": null to turn an existing child into a top-level rule. Operations may appear in any order; a child may be listed far from its parent.
- "replaceMode": "first" (first occurrence), "all" (all occurrences), or "first_full" (first occurrence gets the full text, later ones get "shortTag").
- "shortTag": short text used by "first_full" for repeated occurrences.
- "priority": integer, higher runs first. Among CHILD rules sharing a trigger word, only the highest priority fires.
- "enabled": false disables a rule.
Rules:
- "update" must reference an existing id from the current list. Include only fields you change. Never invent ids.
- All replacement triggers and conditions are checked against the original prompt. Inserted replacement text is protected and cannot trigger or be rewritten by another replacement. CHILD rules also require their parent to have replaced an original match.
- Use "create" only for rules the user wants added. Use "remove" only when the user explicitly asks.
${fieldRule}`
}

/** Build the user turn: card name, the visible rule list, then the request. */
export function buildAiEditorUserPrompt(
  cardName: string,
  visible: Array<Record<string, unknown>>,
  request: string,
  searchBlock = '',
): string {
  return `Card: ${cardName}

Current replacement list:
${visible.length ? JSON.stringify(visible, null, 2) : 'No character replacements exist yet.'}${searchBlock}

User request:
${request}`
}


// ---- preset: a text block prepended to the request ---------------------------

/**
 * A saved preset for the AI editor. It is nothing more than a block of text
 * that is placed in front of whatever the user typed in the request box —
 * prompt-injection style. It does not replace the request, it is not a mode,
 * and the request box is always the thing the user edits.
 *
 * `{{card}}` is replaced with the character name, `{{list}}` with the card's
 * rules (one line per rule, read from the tags/caption/krea2 column).
 */
export interface AiEditorPresetLike {
  id: string
  name: string
  prompt: string
}

/** Every rule's text for one column, one rule per line. Blank rules are skipped. */
export function presetRuleLines(rules: ReplacementLike[], field: 'caption' | 'replacement' | 'krea2' = 'caption'): string {
  const lines: string[] = []
  for (const rule of rules ?? []) {
    const raw = field === 'replacement' ? rule.replacement : field === 'krea2' ? rule.krea2 : rule.caption
    const text = String(raw ?? '').trim() || String(rule.replacement ?? '').trim() || String(rule.name ?? '').trim()
    if (text) lines.push(text)
  }
  return lines.join('\n')
}

/** Fill the preset tokens: {{card}} and {{list}} (optionally {{list:tags|krea2}}). */
export function applyPreset(
  template: string,
  values: { card: string; list: string; listReplacement?: string; listKrea2?: string },
): string {
  return String(template ?? '')
    .replace(/\{\{\s*list\s*(?::\s*(caption|replacement|tags|krea2)\s*)?\}\}/gi, (_m, source?: string) => {
      const key = String(source ?? '').toLowerCase()
      if (key === 'replacement' || key === 'tags') return values.listReplacement ?? values.list
      if (key === 'krea2') return values.listKrea2 ?? values.list
      return values.list
    })
    .replace(/\{\{\s*card\s*\}\}/gi, values.card)
}

/**
 * Build the user turn: the card name + rule list as plain information, then
 * the preset's text (if one is chosen) directly in front of the typed request.
 *
 * `presetText` is already substituted; pass '' when no preset is in use.
 */
export function buildAiEditorTurn(
  cardName: string,
  visible: Array<Record<string, unknown>>,
  request: string,
  presetText = '',
): string {
  const list = visible.length ? JSON.stringify(visible, null, 2) : 'No character replacements exist yet.'
  const overlay = String(presetText ?? '').trim()
  const typed = String(request ?? '').trim()
  return `Card: ${cardName}

Current replacement list:
${list}

${overlay ? `${overlay}\n\n` : ''}User request:
${typed}`
}
