/**
 * Image-prompt processing engine, ported from the SillyTavern extension.
 *
 * Everything here is pure: no host APIs, no DOM. The semantics are the
 * original's, including the protected-segment pass, the CHILD/parent rule
 * ordering and the first_full short-tag behaviour.
 */

export type MatchMode = 'OR' | 'AND' | 'XOR' | 'NOR' | 'CHILD'
export type ReplaceMode = 'all' | 'first' | 'first_full'
export type FieldMode = 'tags' | 'caption' | 'krea2'
export type FilterAction = 'remove' | 'append' | 'replace'
export type FilterTarget = 'positive' | 'negative' | 'both'

export interface TriggerGroup {
  trigger: string
  matchMode: MatchMode
}

export interface Replacement {
  id: string
  name: string
  scope: 'global' | 'character'
  charId?: string | null
  trigger: string
  triggerGroups?: TriggerGroup[]
  matchMode?: MatchMode
  replacement: string
  caption?: string
  krea2?: string
  shortTag?: string
  replaceMode?: ReplaceMode
  priority?: number
  parentId?: string | null
  enabled: boolean
  folder?: string
}

export interface Filter {
  id: string
  name: string
  scope: 'global' | 'character'
  charId?: string | null
  trigger: string
  triggerGroups?: TriggerGroup[]
  matchMode?: MatchMode
  action: FilterAction
  actionText: string
  findText?: string
  target: FilterTarget
  enabled: boolean
}

export interface EngineSettings {
  replacementsEnabled: boolean
  invertProcessingOrder: boolean
  repFieldMode: FieldMode
  doubleCleaner: { mode: 'none' | 'all' | 'listed'; tags: string }
  loraCleaner: boolean
}

export interface Segment {
  text: string
  protected: boolean
}

export interface EngineContext {
  charId: string | null
  settings: EngineSettings
  replacements: Replacement[]
  filters: Filter[]
  charPrefix?: string
  /**
   * The global positive prefix, applied BEFORE `charPrefix`.
   *
   * Order matters and is the whole point: the global stack describes how images
   * are made, the character prefix describes who is in them, so the global one
   * goes first for every character. This is separate from `charPrefix` rather
   * than pre-joined so the two can never shadow each other.
   */
  globalPrefix?: string
  /**
   * The active model preset's own positive suffix.
   *
   * Leads the stack, before `globalPrefix` and `charPrefix`: it is wording about
   * the model itself (its quality stack, its house style). Empty adds nothing.
   */
  presetPrefix?: string
}

export function escRegex(value: string): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The words a replacement searches for.
 *
 * `trigger` is the canonical field, but the panel's editor only ever wrote the
 * first `triggerGroups` entry, so a rule authored in the UI has an empty
 * `trigger` and its words in the group list. Both are read, in that order, and
 * de-duplicated: this is what makes a hand-made rule behave exactly like an
 * imported one.
 */
export function triggerKeywords(rule: { trigger?: string | null; triggerGroups?: TriggerGroup[] | null }): string[] {
  const split = (value: string | null | undefined): string[] =>
    String(value ?? '')
      .split(',')
      .map((word) => word.trim())
      .filter(Boolean)
  // Union, never either/or: the panel has written the words to `trigger`, to the
  // first group, or to both depending on the build, and a word in one place must
  // not be ignored because the other place exists.
  const direct = split(rule?.trigger)
  const fromGroups = (Array.isArray(rule?.triggerGroups) ? rule.triggerGroups : [])
    .filter((group) => (group?.matchMode ?? 'OR') !== 'CHILD')
    .flatMap((group) => split(group?.trigger))
  return [...new Set([...direct, ...fromGroups])]
}

const REPLACE_MODES: ReplaceMode[] = ['all', 'first', 'first_full']
const GROUP_MODES: MatchMode[] = ['OR', 'AND', 'XOR', 'NOR', 'CHILD']

export function normalizeReplacementTriggerGroups(rule: Replacement): TriggerGroup[] {
  if (Array.isArray(rule?.triggerGroups) && rule.triggerGroups.length) {
    return rule.triggerGroups
      .map((group, index) => ({
        trigger: String(group?.trigger ?? '').trim(),
        matchMode: GROUP_MODES.includes(group?.matchMode as MatchMode) && (group.matchMode !== 'CHILD' || index === 0)
          ? (group.matchMode as MatchMode)
          : 'OR',
      }))
      .filter((group) => group.trigger)
  }
  const trigger = String(rule?.trigger ?? '').trim()
  return trigger ? [{ trigger, matchMode: (rule?.matchMode as MatchMode) || 'OR' }] : []
}

export function normalizeFilterTriggerGroups(rule: Filter): TriggerGroup[] {
  if (Array.isArray(rule?.triggerGroups) && rule.triggerGroups.length) {
    return rule.triggerGroups
      .map((group) => ({
        trigger: String(group?.trigger ?? '').trim(),
        matchMode: (['OR', 'AND', 'XOR', 'NOR'] as MatchMode[]).includes(group?.matchMode as MatchMode)
          ? (group.matchMode as MatchMode)
          : 'OR',
      }))
      .filter((group) => group.trigger)
  }
  const trigger = String(rule?.trigger ?? '').trim()
  return trigger ? [{ trigger, matchMode: rule?.matchMode === 'AND' ? 'AND' : 'OR' }] : []
}

export function triggerGroupMatches(lowerText: string, group: TriggerGroup): boolean {
  const words = String(group.trigger ?? '')
    .split(',')
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean)
  if (words.length === 0) return false
  const hits = words.filter((word) => lowerText.includes(word)).length
  if (group.matchMode === 'AND') return hits === words.length
  if (group.matchMode === 'XOR') return hits === 1
  if (group.matchMode === 'NOR') return hits === 0
  return hits > 0
}

/** All groups must pass; the leading CHILD group is the parent gate, checked elsewhere. */
export function triggerMatches(text: string, rule: Replacement | Filter, isReplacement = true): boolean {
  const lower = String(text ?? '').toLowerCase()
  const groups = Array.isArray(rule?.triggerGroups) && rule.triggerGroups.length
    ? (isReplacement ? normalizeReplacementTriggerGroups(rule as Replacement) : normalizeFilterTriggerGroups(rule as Filter))
    : [{ trigger: rule?.trigger ?? '', matchMode: (rule?.matchMode as MatchMode) || 'OR' }]
  // The gate must look for the same words the replacement searches for. With the
  // words split between `trigger` and the first group, checking only the groups
  // meant a rule could be skipped before its own words were ever considered.
  const words = triggerKeywords(rule)
  const gated = groups.map((group, index) =>
    index === 0 && group.matchMode !== 'CHILD' && words.length
      ? { ...group, trigger: words.join(',') }
      : group)
  return gated.every((group, index) => (group.matchMode === 'CHILD' && index === 0 ? true : triggerGroupMatches(lower, group)))
}

/** Groups after the first must match, which is how a child rule narrows its parent. */
export function replacementConditionsMatch(text: string, rule: Replacement): boolean {
  const groups = normalizeReplacementTriggerGroups(rule)
  return groups.slice(1).every((group) => triggerGroupMatches(String(text ?? '').toLowerCase(), group))
}

export interface FieldModeInfo {
  mode: FieldMode
  /** Human name for the picker. */
  label: string
  /** The rule property this mode reads. */
  column: keyof Replacement
}

/**
 * The field the prompt is being written into.
 *
 * Strict, with no fallback between columns. A rule can legitimately carry a
 * different idea in each field (different LoRAs, different tags), so reading
 * "caption, or the tags column if that is empty" silently makes a caption build
 * use Illustrious-style tags it was never meant to use. If the chosen field is
 * empty for a rule, that rule writes nothing - exactly as if the character had
 * no replacement at all.
 */
export function fieldModeInfo(mode: FieldMode): FieldModeInfo {
  if (mode === 'caption') return { mode, label: 'Caption', column: 'caption' }
  if (mode === 'krea2') return { mode, label: 'Krea 2', column: 'krea2' }
  return { mode: 'tags', label: 'Tags', column: 'replacement' }
}

/** The value a rule writes for the active field. Empty means "this rule is off". */
export function activeText(rule: Replacement, fieldMode: FieldMode): string {
  const { column } = fieldModeInfo(fieldMode)
  return String(rule[column] ?? '').trim()
}

/**
 * Replace trigger words in the unprotected segments only. Text inserted by a
 * previous rule is marked protected and never searched again, so an inserted
 * name cannot match its own alias later in the pass.
 *
 * The words come from `trigger`, and when that is blank from the first
 * `triggerGroups` entry. Rules created in the panel keep their words in the group
 * list and leave `trigger` empty, so reading `trigger` alone made every hand-made
 * rule a no-op while imported ones (which set both) kept working.
 */
export function replaceOriginalSegments(
  segments: Segment[],
  rule: Replacement,
  settings: EngineSettings,
): { segments: Segment[]; count: number } {
  const keywords = [...new Set(triggerKeywords(rule))]
  if (keywords.length === 0) return { segments, count: 0 }
  keywords.sort((a, b) => b.length - a.length)

  // A rule whose chosen field is empty writes nothing at all. It must not quietly
  // borrow another column: the three columns can hold unrelated prompts.
  const text = activeText(rule, settings.repFieldMode)
  if (!text) return { segments, count: 0 }

  const regex = new RegExp(`\\b(?:${keywords.map(escRegex).join('|')})\\b`, 'gi')
  const mode = rule.replaceMode || 'first'

  const out: Segment[] = []
  let count = 0

  for (const part of segments) {
    if (part.protected || (count && mode !== 'all' && mode !== 'first_full')) {
      out.push(part)
      continue
    }
    regex.lastIndex = 0
    let cursor = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(part.text))) {
      if (match.index > cursor) out.push({ text: part.text.slice(cursor, match.index), protected: false })
      const replacement = mode === 'first_full' && count > 0
        ? String(rule.shortTag || match[0]).trim()
        : text
      out.push({ text: replacement, protected: true })
      count++
      cursor = regex.lastIndex
      if (mode !== 'all' && mode !== 'first_full') break
    }
    if (cursor < part.text.length) out.push({ text: part.text.slice(cursor), protected: false })
  }

  return { segments: out, count }
}

export function cleanPrompt(text: string): string {
  return String(text ?? '')
    .replace(/,\s*,/g, ',')
    .replace(/^\s*,\s*/g, '')
    .replace(/\s*,\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * Join two prompt pieces **raw**: no separator is ever inserted.
 *
 * Prefixes are written by hand and not everyone thinks in tags. Someone writes
 * `this is an anime illustration inspired by solo leveling:` and expects that
 * sentence, colon included, glued straight onto the prompt - dropping a comma
 * into it would corrupt it. The only tidying done is to make the seams legal:
 *
 *  - whatever punctuation the user typed at the end of a piece is kept as-is;
 *  - a piece already ending in `,` does not get a second one, so typing your own
 *    comma (or several) never produces `,,`;
 *  - the next piece drops a leading comma, because the previous piece already
 *    ended with one;
 *  - pieces are separated by a single space when neither side supplies
 *    punctuation.
 *
 * `joinPrompt` stays the tag-style joiner (it owns its own comma); this is the
 * one every prefix goes through.
 */
export function joinRaw(base: string, addition: string): string {
  const left = String(base ?? '').trim()
  const right = String(addition ?? '').trim()
  if (!left) return right
  if (!right) return left
  if (left.endsWith(',')) return left + ' ' + right.replace(/^,+/, '').trim()
  if (right.startsWith(',')) return left + ' ' + right
  return left + ' ' + right
}

/**
 * The full prefix stack, in the only order that makes sense:
 * **preset suffix -> global -> character suffix**.
 *
 * The per-preset value is the model's own head (a Qwen/Anima quality stack, a
 * house style), the global one is how you like images made generally, and the
 * character one is who is in them. Empty levels add nothing at all.
 */
export function joinPrefixStack(levels: Array<string | null | undefined>): string {
  return levels
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
    .reduce((acc, value) => joinRaw(acc, value), '')
}

export function joinPrompt(base: string, addition: string): string {
  const b = String(base ?? '').trim()
  const a = String(addition ?? '').trim()
  if (!b) return a
  if (!a) return b
  return `${b}, ${a}`
}

/**
 * Strip the storage prefixes from a character key so a rule matches whichever
 * form it was written in.
 *
 * The port has written `charId` three different ways over time (`<uuid>`,
 * `id_<uuid>`, `avatar_<file>.png`) while the per-card maps are keyed by
 * `avatar_*`/`id_*`. Comparing the raw strings meant a rule written by the
 * SillyTavern import (bare uuid) never matched the open card, so every card
 * rule looked dead. Both sides are reduced to the bare identity here.
 */
export function bareCharKey(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/^avatar_/i, '')
    .replace(/^id_/i, '')
    .replace(/^group_/i, '')
    .replace(/\.(png|jpe?g|webp|json)$/i, '')
    .trim()
    .toLowerCase()
}

function inScope(rule: { scope: string; charId?: string | null }, charId: string | null): boolean {
  // SillyTavern files and the original extension both use the short `char`
  // spelling in places; accept either so imported data does not silently apply
  // to the wrong card.
  const scope = rule.scope === 'char' ? 'character' : rule.scope
  if (scope === 'global') return true
  const wanted = bareCharKey(charId)
  if (!wanted) return false
  const own = bareCharKey(rule.charId)
  // An unnamed card rule cannot be attributed to anybody, so it must not fire.
  return Boolean(own) && own === wanted
}

export function activeItems<T extends { enabled: boolean; scope: 'global' | 'character'; charId?: string | null }>(
  list: T[],
  charId: string | null,
): T[] {
  return (list || []).filter((item) => item.enabled && inScope(item, charId))
}

export function applyReplacements(text: string, ctx: EngineContext): string {
  const settings = ctx.settings
  if (settings.replacementsEnabled === false) return text

  const all = activeItems(ctx.replacements, ctx.charId)
  if (all.length === 0) return text

  const original = String(text ?? '')
  let segments: Segment[] = [{ text: original, protected: false }]
  const firedParents = new Set<string>()
  const byPriority = (a: Replacement, b: Replacement) => (b.priority || 0) - (a.priority || 0)

  const apply = (rule: Replacement) => {
    const next = replaceOriginalSegments(segments, rule, settings)
    segments = next.segments
    return next.count > 0
  }

  for (const parent of all.filter((rule) => !rule.parentId).sort(byPriority)) {
    if (triggerMatches(original, parent, true) && apply(parent)) firedParents.add(parent.id)
  }

  const claimedKeywords = new Set<string>()
  for (const child of all.filter((rule) => rule.parentId).sort(byPriority)) {
    if ((child.matchMode || 'OR') === 'CHILD') {
      if (!child.parentId || !firedParents.has(child.parentId)) continue
      if (!replacementConditionsMatch(original, child)) continue
      const keywords = triggerKeywords(child).map((word) => word.toLowerCase())
      if (keywords.some((word) => claimedKeywords.has(word))) continue
      if (apply(child)) keywords.forEach((word) => claimedKeywords.add(word))
    } else if (triggerMatches(original, child, true)) {
      apply(child)
    }
  }

  return cleanPrompt(segments.map((part) => part.text).join(''))
}

/**
 * Regex for one literal token, tolerant of tokens that start or end with a
 * non-word character.
 *
 * `\b` only holds where a word char touches a non-word char, so `\b<lora:x:1>\b`
 * can NEVER match: `<` and `>` are both non-word, so there is no boundary on
 * either side. Every remove/replace filter whose text is a LoRA tag, an HTML
 * snippet or anything else punctuated was therefore a silent no-op - which is
 * how a "Winxkrea" filter removing `<lora:WinxclubKrea2pack:1>` left the LoRA
 * in the prompt. A boundary is only added on the side that is a word character:
 * the non-word edge already delimits the token itself, so `<lora:x:1>frwinx`
 * matches while `hat` still does not match inside `that`.
 */
function literalTokenRegex(token: string): RegExp {
  const body = escRegex(token)
  const left = /^\w/.test(token) ? '\\b' : ''
  const right = /\w$/.test(token) ? '\\b' : ''
  return new RegExp(`${left}${body}${right}`, 'gi')
}

export function applyFiltersToPrompt(
  prompt: string,
  negative: string,
  ctx: EngineContext,
): { prompt: string; negative: string } {
  const rules = activeItems(ctx.filters, ctx.charId)
  if (rules.length === 0) return { prompt, negative }

  let p = String(prompt ?? '')
  let n = String(negative ?? '')
  const combined = `${p} ${n}`

  for (const rule of rules) {
    if (!triggerMatches(combined, rule, false)) continue
    const target = rule.target || 'positive'
    const action = rule.action || 'remove'

    if (action === 'remove') {
      const pattern = String(rule.actionText ?? '').trim()
      if (!pattern) continue
      for (const token of pattern.split(',').map((part) => part.trim()).filter(Boolean)) {
        const regex = literalTokenRegex(token)
        if (target === 'positive' || target === 'both') p = p.replace(regex, '')
        if (target === 'negative' || target === 'both') n = n.replace(regex, '')
      }
    } else if (action === 'append') {
      const appendText = String(rule.actionText ?? '').trim()
      if (!appendText) continue
      if (target === 'positive' || target === 'both') p = joinPrompt(p, appendText)
      if (target === 'negative' || target === 'both') n = joinPrompt(n, appendText)
    } else if (action === 'replace') {
      const find = String(rule.findText ?? '').trim()
      const replaceWith = String(rule.actionText ?? '').trim()
      if (!find) continue
      const regex = literalTokenRegex(find)
      if (target === 'positive' || target === 'both') p = p.replace(regex, replaceWith)
      if (target === 'negative' || target === 'both') n = n.replace(regex, replaceWith)
    }
  }

  return { prompt: cleanPrompt(p), negative: cleanPrompt(n) }
}

export function applyDoubleCleaner(text: string, settings: EngineSettings): string {
  const config = settings.doubleCleaner
  if (!config || config.mode === 'none') return text

  const tokens = String(text ?? '').split(',').map((token) => token.trim()).filter(Boolean)
  if (tokens.length <= 1) return text

  if (config.mode === 'all') {
    const seen = new Set<string>()
    const unique: string[] = []
    for (const token of tokens) {
      const key = token.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        unique.push(token)
      }
    }
    return unique.join(', ')
  }

  const watchList = new Set(String(config.tags ?? '').split(',').map((token) => token.trim().toLowerCase()).filter(Boolean))
  if (watchList.size === 0) return text

  const seenWatched = new Set<string>()
  const result: string[] = []
  for (const token of tokens) {
    const key = token.toLowerCase()
    if (watchList.has(key)) {
      if (!seenWatched.has(key)) {
        seenWatched.add(key)
        result.push(token)
      }
    } else {
      result.push(token)
    }
  }
  return result.join(', ')
}

/** Removes only duplicate A1111 `<lora:name:weight>` tokens. */
export function applyDuplicateLoraCleaner(text: string, settings: EngineSettings): string {
  if (settings.loraCleaner === false) return text
  const seen = new Set<string>()
  return String(text ?? '').replace(/<lora\s*:\s*([^:>]+)\s*:\s*([^>]+)>/gi, (full, name: string, weight: string) => {
    const key = `${String(name).trim().toLowerCase()}:${String(weight).trim().toLowerCase()}`
    if (seen.has(key)) return ''
    seen.add(key)
    return full
  })
}

/**
 * Master pipeline: global prefix, character prefix, then replacements/filters in
 * the configured order, then cleaners.
 */
export function processPrompt(
  prompt: string,
  negative: string,
  ctx: EngineContext,
): { prompt: string; negative: string } {
  const settings = ctx.settings
  let p = String(prompt ?? '')
  let n = String(negative ?? '')

  // Preset first, then global, then character: the preset suffix is the model's
  // own head, the global pair is how the user wants images made, the character
  // prefix is who is in them. An empty level adds nothing at all.
  //
  // Joined raw, not with `joinPrompt`: prefix text is often a sentence rather
  // than tags, and a comma invented at the seam corrupts it.
  const lead = joinPrefixStack([ctx.presetPrefix, ctx.globalPrefix, ctx.charPrefix])
  if (lead) p = joinRaw(lead, p)

  if (settings.invertProcessingOrder) {
    const filtered = applyFiltersToPrompt(p, n, ctx)
    p = applyReplacements(filtered.prompt, ctx)
    n = filtered.negative
  } else {
    p = applyReplacements(p, ctx)
    const filtered = applyFiltersToPrompt(p, n, ctx)
    p = filtered.prompt
    n = filtered.negative
  }

  p = applyDuplicateLoraCleaner(p, settings)
  n = applyDuplicateLoraCleaner(n, settings)
  p = applyDoubleCleaner(p, settings)
  n = applyDoubleCleaner(n, settings)

  return { prompt: p, negative: n }
}
