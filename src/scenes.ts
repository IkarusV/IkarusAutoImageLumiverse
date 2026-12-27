/**
 * Tag extraction and scene-library parsing, ported from the SillyTavern
 * extension. Pure functions only.
 */

export const DEFAULT_REGEX_SOURCE = '\\[pic[^\\]]*?prompt="([^"]*)"[^\\]]*?\\]'
export const FALLBACK_PIC_REGEX = /[\[<]pic\b[^>\]]*?prompt="([^"]*)"[^>\]]*?[\]>]/gi

export interface ImagePromptMatch {
  full: string
  prompt: string
}

/** Accepts a "/pattern/flags" literal or a bare pattern; invalid input returns null. */
export function regexFromString(source: string): RegExp | null {
  const raw = String(source ?? '').trim()
  if (!raw) return null
  const literal = raw.match(/^\/([\s\S]*)\/([gimsuy]*)$/)
  try {
    return literal ? new RegExp(literal[1], literal[2]) : new RegExp(raw, 'gi')
  } catch {
    return null
  }
}

/** Strip the leading/trailing slashes so the pattern can be rebuilt with new flags. */
export function regexBody(source: string): string {
  return String(source ?? '').trim().replace(/^\/|\/[gimsuy]*$/g, '')
}

export function getImagePromptMatches(text: string, regexSource: string): ImagePromptMatch[] {
  const found: ImagePromptMatch[] = []
  const seen = new Set<string>()
  const add = (full: string | undefined, prompt: string | undefined) => {
    if (!full || typeof prompt !== 'string' || seen.has(full)) return
    seen.add(full)
    found.push({ full, prompt })
  }

  const source = String(text ?? '')
  const configured = regexFromString(regexSource)
  if (configured) {
    if (configured.global) {
      for (const match of source.matchAll(configured)) add(match?.[0], match?.[1])
    } else {
      const match = source.match(configured)
      add(match?.[0], match?.[1])
    }
  }

  FALLBACK_PIC_REGEX.lastIndex = 0
  for (const match of source.matchAll(FALLBACK_PIC_REGEX)) add(match?.[0], match?.[1])
  return found
}

/**
 * Normalizes malformed pic tags: *pic prompt=".."*, (pic prompt=".."),
 * {pic prompt=".."}, <pic prompt="..">, and bare `pic prompt=".."`.
 */
export function normalizePicPrompts(text: string): string {
  let result = String(text ?? '').replace(
    /(?:[*_~`]+\s*|[(\[{<]\s*)pic\s+prompt\s*=\s*"([^"]*?)"\s*(?:[*_~`]+|[)\]}>])/gi,
    (_match, prompt: string) => `[pic prompt="${prompt}"]`,
  )
  result = result.replace(
    /(?<![[\w])pic\s+prompt\s*=\s*"([^"]*?)"(?![^\s\]]*\])/gi,
    (_match, prompt: string) => `[pic prompt="${prompt}"]`,
  )
  return result
}

/** Removes every pic tag (and the surrounding padding) from a message body. */
export function stripPicTags(text: string, regexSource: string): string {
  const body = regexBody(regexSource || DEFAULT_REGEX_SOURCE)
  try {
    return String(text ?? '').replace(new RegExp(body, 'gi'), '').trim()
  } catch {
    return String(text ?? '')
  }
}

// ---- scene / character library --------------------------------------------

export const SCENE_TYPES = ['location', 'character', 'outfit', 'object'] as const
export type SceneType = (typeof SCENE_TYPES)[number]

export const SCENE_TYPE_ALIASES: Record<string, SceneType> = {
  place: 'location',
  setting: 'location',
  room: 'location',
  area: 'location',
  person: 'character',
  npc: 'character',
  char: 'character',
  creature: 'character',
  clothing: 'outfit',
  clothes: 'outfit',
  costume: 'outfit',
  armor: 'outfit',
  armour: 'outfit',
  item: 'object',
  prop: 'object',
  weapon: 'object',
  vehicle: 'object',
}

export const SCENE_MAX_NEW_PER_TURN = 12
export const SCENE_BLOCK_REGEX = /(?:```[a-z]*[ \t]*\n?)?<scene_library>([\s\S]*?)<\/scene_library>(?:[ \t]*\n?```)?/gi

/**
 * Which categories this card's library may use.
 *
 * The user picks them per character: one card wants characters and places, a
 * card whose outfit matters wants outfits too. Anything not enabled is never
 * sent, never asked for, and never added — the harvest drops those candidates
 * silently, which is what stops "a bit random" clothing lines appearing in a
 * library that was meant to describe people and rooms.
 */
export interface SceneCategoryConfig {
  character: boolean
  outfit: boolean
  location: boolean
  object: boolean
  /** Legacy free-form list: no parent/child nesting, one plain line per entry. */
  flat: boolean
  /** Smart triggers: entries whose triggers are not in the message are hidden. */
  triggers: boolean
}

export const DEFAULT_SCENE_CATEGORIES: SceneCategoryConfig = {
  character: true,
  outfit: true,
  location: true,
  object: true,
  flat: false,
  triggers: false,
}

/** Categories in the order they are ticked and listed. */
export const SCENE_CATEGORY_ORDER: SceneType[] = ['character', 'outfit', 'location', 'object']

/** Human labels, shared by the panel and the prompt text. */
export const SCENE_CATEGORY_LABEL: Record<SceneType, string> = {
  character: 'character',
  outfit: 'outfit',
  location: 'location',
  object: 'object',
}

export const SCENE_CATEGORY_PLURAL: Record<SceneType, string> = {
  character: 'characters',
  outfit: 'outfits',
  location: 'locations',
  object: 'objects',
}

/** Which category flags are on, in listing order. */
export function enabledSceneCategories(config: Partial<SceneCategoryConfig> | undefined): SceneType[] {
  const merged = { ...DEFAULT_SCENE_CATEGORIES, ...(config ?? {}) }
  return SCENE_CATEGORY_ORDER.filter((type) => merged[type] !== false)
}

/** "character, location and object" — the phrase the prompt uses. */
export function sceneCategoryPhrase(types: SceneType[]): string {
  const words = types.map((type) => SCENE_CATEGORY_PLURAL[type])
  if (words.length === 0) return 'nothing'
  if (words.length === 1) return words[0]
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

// ---- entries: parents, triggers -------------------------------------------

export interface SceneEntry {
  id: string
  type: SceneType
  name: string
  description: string
  /** 'user' is a legacy spelling of 'manual' found in older stored data. */
  source: 'ai' | 'manual' | 'user'
  createdAt: string
  /**
   * The entry this one belongs to, for outfits.
   *
   * An outfit is worn by a character, so the outfit hangs under that character
   * instead of floating on its own: "Yui | red bra | ...". A missing parent is a
   * legacy free-form entry and is displayed at the top level.
   */
  parentId?: string | null
  /**
   * Lorebook-style keys: the entry is only sent when one of these appears in
   * the visible message text. Empty = always on.
   */
  triggers?: string[]
  /** The user turned this entry off by hand, so it is hidden and not updated. */
  disabled?: boolean
}

export function sceneKey(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .replace(/^[\s"'`*]+|[\s"'`*]+$/g, '')
    .trim()
}

/**
 * Split a trigger string into keys.
 *
 * `,`/`;`/`|` separate triggers, each one is matched as a whole word, so "Yui"
 * does not fire on "Yuito" and "yuisa".
 */
export function parseSceneTriggers(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((value) => String(value ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean))]
  }
  return [...new Set(
    String(raw ?? '')
      .split(/[,;|\n]/)
      .map((value) => value.replace(/\s+/g, ' ').trim())
      .filter(Boolean),
  )]
}

/** Escape a trigger so it is matched literally, not as a regex. */
function triggerPattern(trigger: string): string {
  const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  // Whole words only where the trigger starts/ends with a word character, so
  // "red bra" matches "the red bra" but never "bread brand".
  const left = /^[\p{L}\p{N}]/u.test(trigger) ? '(?<![\\p{L}\\p{N}])' : ''
  const right = /[\p{L}\p{N}]$/u.test(trigger) ? '(?![\\p{L}\\p{N}])' : ''
  return `${left}${escaped}${right}`
}

/**
 * Does the message text mention any of these triggers?
 *
 * Only the message text is scanned — never the character card, personality or
 * lorebook — because those mention every name the card knows and would fire
 * every trigger on every turn.
 */
export function sceneTriggerMatches(text: string, triggers: string[] | undefined): boolean {
  const keys = parseSceneTriggers(triggers)
  if (keys.length === 0) return false
  const haystack = String(text ?? '')
  if (!haystack.trim()) return false
  for (const key of keys) {
    try {
      if (new RegExp(triggerPattern(key), 'iu').test(haystack)) return true
    } catch {
      if (haystack.toLowerCase().includes(key.toLowerCase())) return true
    }
  }
  return false
}

/** Text sent to the trigger scanner: the plan target plus the context around it. */
export function sceneTriggerSource(...parts: Array<string | null | undefined>): string {
  return parts.map((part) => String(part ?? '')).filter((part) => part.trim()).join('\n')
}

/**
 * The triggers a character's own name implies.
 *
 * "Kotegawa Yui" also answers to "Yui" and "Kotegawa", and a written message
 * rarely uses the full name. Typing those into every character by hand is what
 * made turning smart triggers on for a fifty-card list a chore, so they are
 * derived from the name instead — and shown, editable, in the triggers box, so
 * they stay the user's to change or delete rather than a hidden default.
 *
 * Only the name is used: no punctuation-only pieces, no single letters, no
 * duplicates, and nothing shorter than two characters ("Al" is a name, "Y" is
 * not). The full name always comes first.
 */
export function sceneNameTriggers(name: string): string[] {
  const full = String(name ?? '').replace(/\s+/g, ' ').trim()
  if (!full) return []
  const parts = full
    .split(/[\s,'"()\[\]{}:;.!?/\\]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2 && /[\p{L}\p{N}]/u.test(part))
  const out: string[] = []
  const seen = new Set<string>()
  for (const candidate of [full, ...parts]) {
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
  }
  return out
}

/**
 * The triggers an entry is matched against.
 *
 * A stored list wins — including an EMPTY one, so clearing the box means "no
 * trigger" instead of silently restoring the name. A character that has never
 * had its triggers written gets the keys its name implies, which is what makes
 * smart triggers usable on a library of fifty characters without typing fifty
 * sets of names; the panel shows those keys, so they stay visible and editable.
 */
export function resolveSceneTriggers(entry: SceneEntry): string[] {
  // Present = the stored list, even when empty (see the doc above).
  if (Array.isArray(entry?.triggers)) return parseSceneTriggers(entry.triggers)
  return entry?.type === 'character' ? sceneNameTriggers(entry.name) : []
}

/**
 * The triggers the panel shows in the box — always the same list the matcher
 * uses, so what the user reads is what fires.
 */
export function entryTriggersForDisplay(entry: SceneEntry): string[] {
  return resolveSceneTriggers(entry)
}

// ---- searching the list ---------------------------------------------------

/**
 * Does an entry (or anything nested under it) match the search box?
 *
 * Searches the names, the wording and the triggers, so "long hair" finds the
 * character who has long hair in her description, and "yui" finds both Yui and
 * everything filed under her.
 */
export function sceneEntryMatches(entry: SceneEntry, query: string): boolean {
  const needle = String(query ?? '').trim().toLowerCase()
  if (!needle) return true
  const words = needle.split(/\s+/).filter(Boolean)
  const haystack = [
    entry?.name ?? '',
    entry?.description ?? '',
    entry?.type ?? '',
    ...(entryTriggersForDisplay(entry)),
  ].join('\n').toLowerCase()
  return words.every((word) => haystack.includes(word))
}

// ---- the tree -------------------------------------------------------------

export interface SceneTree {
  /** Top-level entries, each with the outfits nested under it. */
  roots: SceneTreeRoot[]
  /** Entries whose parent is missing (or not a character), shown at the top level. */
  orphans: SceneEntry[]
  /** Every entry once, parent → children order. Original objects, never copies. */
  ordered: SceneEntry[]
}

/**
 * A root holds the ORIGINAL entry (never a copy) so the panel's edits and
 * deletes act on the stored object, not on a clone.
 */
export interface SceneTreeRoot {
  entry: SceneEntry
  children: SceneEntry[]
}

/**
 * Arrange entries for display.
 *
 * Outfits follow their character; anything whose parent is missing stays at the
 * top level so a legacy entry never disappears. The parent must be a character:
 * an outfit naming a location is treated as free-form rather than inventing a
 * nesting the prompt never describes.
 */
export function sceneTree(entries: SceneEntry[]): SceneTree {
  const list = (entries || []).filter((entry) => entry && String(entry?.name ?? '').trim())
  const byId = new Map(list.filter((entry) => entry.id).map((entry) => [entry.id, entry]))

  /** The character a child attaches to, or null when it stays free-form. */
  const parentFor = (entry: SceneEntry): SceneEntry | null => {
    if (!entry.parentId) return null
    const parent = byId.get(entry.parentId)
    if (!parent || parent === entry || parent.type !== 'character') return null
    return parent
  }

  const roots: SceneTreeRoot[] = []
  const rootByEntry = new Map<SceneEntry, SceneTreeRoot>()
  for (const entry of list) {
    if (parentFor(entry)) continue
    const root: SceneTreeRoot = { entry, children: [] }
    roots.push(root)
    rootByEntry.set(entry, root)
  }

  const orphans: SceneEntry[] = []
  const nested = new Set<SceneEntry>()
  for (const entry of list) {
    const parent = parentFor(entry)
    if (!parent) continue
    const root = rootByEntry.get(parent)
    if (!root) {
      orphans.push(entry)
      continue
    }
    root.children.push(entry)
    nested.add(entry)
  }
  // A character that is itself a child (cannot happen through the UI) stays
  // visible: it is already a root only when it has no parent of its own.
  for (const entry of list) {
    if (nested.has(entry) || rootByEntry.has(entry)) continue
    if (!orphans.includes(entry)) orphans.push(entry)
  }

  const ordered: SceneEntry[] = []
  for (const root of roots) ordered.push(root.entry, ...root.children)
  for (const orphan of orphans) ordered.push(orphan)
  return { roots, orphans, ordered }
}

// ---- parsing what the model wrote -----------------------------------------

export interface ParsedSceneLine {
  type: SceneType
  name: string
  description: string
  /** Name of the parent the model named (resolved later against the library). */
  parentName: string | null
}

/**
 * Parse `<scene_library>` lines.
 *
 * Both shapes are accepted, because a model given the nested format sometimes
 * falls back to the flat one (and vice versa):
 *
 *   type | Name | description              (free-form)
 *   type | Parent > Name | description     (nested, an outfit under a character)
 */
export function parseSceneLibraryLine(rawLine: string): ParsedSceneLine | null {
  let line = String(rawLine ?? '').trim().replace(/^(?:[-*\u2022]\s*|\d+[.)]\s+)/, '')
  if (!line || line.startsWith('#')) return null
  const parts = line.split('|').map((piece) => piece.trim())
  if (parts.length < 3) return null
  const rawType = parts[0].toLowerCase().replace(/[\[\]()]/g, '').trim()
  const type = SCENE_TYPE_ALIASES[rawType] ?? (rawType as SceneType)
  if (!(SCENE_TYPES as readonly string[]).includes(type)) return null
  const label = parts[1].replace(/^["'`*]+|["'`*]+$/g, '').trim()
  const description = parts.slice(2).join(' | ').trim().slice(0, 500)
  if (!label || !description) return null

  // "Parent > Name": the separator is a chevron or an arrow, never a comma —
  // a comma is part of the name ("Yui, the alchemist").
  const split = label.match(/^(.*?)\s*(?:>|→|\/)\s*([^>→/]+)$/)
  if (split) {
    const parentName = split[1].replace(/^["'`*]+|["'`*]+$/g, '').trim().slice(0, 80)
    const name = split[2].replace(/^["'`*]+|["'`*]+$/g, '').trim().slice(0, 80)
    if (parentName && name) return { type, name, description, parentName }
  }
  return { type, name: label.slice(0, 80), description, parentName: null }
}

export function parseSceneLibraryLines(body: string): ParsedSceneLine[] {
  const out: ParsedSceneLine[] = []
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const parsed = parseSceneLibraryLine(line)
    if (parsed) out.push(parsed)
  }
  return out
}

export interface SceneMergeOptions {
  /** Categories this card accepts; anything else is dropped silently. */
  categories: SceneCategoryConfig
  limit?: number
  now?: string
}

/**
 * Add-only merge: an existing name is skipped, never modified.
 *
 * Categories and nesting are enforced here, on the write path, because the
 * prompt is advice and the model may ignore it: a clothing line emitted while
 * outfits are off is dropped, and an outfit whose parent is unknown becomes a
 * free-form top-level entry instead of inventing a parent.
 */
export function mergeSceneLibraryEntries(
  existing: SceneEntry[],
  candidates: ParsedSceneLine[],
  makeId: () => string,
  limitOrOptions: number | SceneMergeOptions = SCENE_MAX_NEW_PER_TURN,
  nowArg?: string,
): SceneEntry[] {
  const options: SceneMergeOptions = typeof limitOrOptions === 'number'
    ? { categories: DEFAULT_SCENE_CATEGORIES, limit: limitOrOptions, now: nowArg }
    : limitOrOptions
  const allowed = new Set(enabledSceneCategories(options.categories))
  const limit = Math.max(1, Number(options.limit ?? SCENE_MAX_NEW_PER_TURN) || SCENE_MAX_NEW_PER_TURN)
  const now = options.now ?? nowArg ?? new Date().toISOString()

  const byName = new Map<string, SceneEntry>()
  for (const entry of existing || []) {
    const key = sceneKey(entry?.name)
    if (key) byName.set(key, entry)
  }
  /**
   * The identity a duplicate check compares.
   *
   * A nested outfit is identified by its wearer too — two characters can both
   * own a "red bra", and the second one is not a duplicate. A free-form entry
   * (legacy and current both) keeps the old rule: the name alone.
   */
  const identity = (name: string, parentId: string | null): string =>
    `${parentId ? `by:${parentId}|` : ''}${sceneKey(name)}`

  const existingParentOf = (entry: SceneEntry): string => {
    const parent = entry?.parentId ? (existing || []).find((candidate) => candidate.id === entry.parentId) : undefined
    return parent && parent.type === 'character' ? parent.id : ''
  }
  const keys = new Set(
    (existing || [])
      .map((entry) => identity(entry?.name, existingParentOf(entry) || null))
      .filter(Boolean),
  )

  const added: SceneEntry[] = []
  for (const candidate of candidates || []) {
    if (added.length >= limit) break
    if (!allowed.has(candidate.type)) continue
    const nameKey = sceneKey(candidate.name)
    if (!nameKey) continue

    // A nested outfit keeps its wearer when that character is already stored;
    // otherwise it is filed free-form, which is exactly the legacy behaviour.
    let parentId: string | null = null
    if (candidate.parentName) {
      const parent = byName.get(sceneKey(candidate.parentName))
      if (parent && parent.type === 'character') parentId = parent.id
    }

    const key = identity(candidate.name, parentId)
    // Free-form entries keep the old rule: a name already stored anywhere is
    // taken, so the legacy list never gains a second "Mill".
    if (keys.has(key) || (!parentId && keys.has(identity(candidate.name, null)))) continue
    keys.add(key)

    const entry: SceneEntry = {
      id: makeId(),
      type: candidate.type,
      name: candidate.name,
      description: candidate.description,
      source: 'ai',
      createdAt: now,
      parentId,
    }
    // A new character is born knowing its own name: the full name and each
    // part, written visibly so the user can edit or delete them.
    if (candidate.type === 'character') entry.triggers = sceneNameTriggers(candidate.name)
    added.push(entry)
    byName.set(nameKey, entry)
  }
  return added
}

// ---- what actually reaches the model --------------------------------------

export interface SceneActivationInput {
  entries: SceneEntry[]
  categories: Partial<SceneCategoryConfig> | undefined
  /** Concatenated message text (nothing else) for the trigger scan. */
  text: string
}

export interface SceneActivation {
  /** Entries that may be sent, parents before children. */
  visible: SceneEntry[]
  /** Ids the trigger scan hid (or the user disabled). */
  hiddenIds: Set<string>
  /** True when smart triggers are off, so nothing was hidden. */
  triggersOff: boolean
}

/**
 * Decide which entries may reach the generation for this message.
 *
 * Rules, in order:
 *  1. The entry's category must be ticked for this card, and it must not be
 *     disabled by the user.
 *  2. With smart triggers OFF nothing else hides anything.
 *  3. With smart triggers ON, an entry with no trigger is always shown; an
 *     entry with triggers is shown only when one appears in the message text.
 *  4. A child (an outfit under a character) is never shown without its parent:
 *     a firing child pulls its parent in, and a hidden parent hides the child.
 *     A child with no trigger of its own follows its parent — it does not add
 *     every outfit the wearer owns to every scene they appear in.
 *
 * Triggers are matched as whole words, so "Yui" never fires on "Yuito".
 */
export function activateSceneEntries(input: SceneActivationInput): SceneActivation {
  const config = { ...DEFAULT_SCENE_CATEGORIES, ...(input.categories ?? {}) }
  const allowed = new Set(enabledSceneCategories(config))
  const triggersOff = config.triggers !== true
  const list = (input.entries || []).filter((entry) => entry && String(entry?.name ?? '').trim())
  const byId = new Map(list.filter((entry) => entry.id).map((entry) => [entry.id, entry]))
  const text = String(input.text ?? '')

  const eligible = (entry: SceneEntry): boolean => allowed.has(entry.type) && entry.disabled !== true
  /**
   * The triggers this entry answers to: its own list, or for a character with
   * none stored, the keys derived from its name (see `resolveSceneTriggers`).
   */
  const triggersOf = (entry: SceneEntry): string[] => resolveSceneTriggers(entry)
  const hasTrigger = (entry: SceneEntry): boolean => triggersOf(entry).length > 0
  /** An entry without a trigger is always on; one with triggers needs a match. */
  const fires = (entry: SceneEntry): boolean =>
    triggersOff || !hasTrigger(entry) || sceneTriggerMatches(text, triggersOf(entry))

  /** A real parent: a character that exists, is eligible, and is not the entry itself. */
  const parentOf = (entry: SceneEntry): SceneEntry | null => {
    if (!entry.parentId) return null
    const parent = byId.get(entry.parentId)
    if (!parent || parent === entry) return null
    return eligible(parent) ? parent : null
  }

  const visibleIds = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const entry of list) {
      if (!entry.id || !eligible(entry) || visibleIds.has(entry.id)) continue
      const parent = parentOf(entry)

      if (!parent) {
        // A top-level entry: shown when its own trigger fires.
        if (fires(entry)) {
          visibleIds.add(entry.id)
          changed = true
        }
        continue
      }

      if (hasTrigger(entry)) {
        // A child with its own trigger stands on its own — but only when it
        // fires, and it then brings its wearer along (an outfit is never shown
        // without the person wearing it).
        if (!fires(entry)) continue
        if (!visibleIds.has(parent.id)) visibleIds.add(parent.id)
        visibleIds.add(entry.id)
        changed = true
        continue
      }

      // A trigger-less child follows its wearer: visible exactly when the
      // parent is, so hiding "Yui" also hides everything she was wearing.
      if (visibleIds.has(parent.id)) {
        visibleIds.add(entry.id)
        changed = true
      }
    }
  }

  const hiddenIds = new Set<string>()
  for (const entry of list) {
    if (entry.id && !visibleIds.has(entry.id)) hiddenIds.add(entry.id)
  }
  const tree = sceneTree(list)
  const visible = tree.ordered.filter((entry) => entry.id && visibleIds.has(entry.id))
  // Entries without an id cannot be addressed by a trigger; show them so data
  // written by an older build is never silently dropped.
  for (const entry of tree.ordered) if (!entry.id) visible.push(entry)
  return { visible: dedupe(visible), hiddenIds, triggersOff }
}

function dedupe(entries: SceneEntry[]): SceneEntry[] {
  const seen = new Set<string>()
  const out: SceneEntry[] = []
  for (const entry of entries) {
    const key = entry.id || sceneKey(entry.name)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
  }
  return out
}

/** Split `<scene_library>` blocks out of a reply. Returns the cleaned text and the raw bodies. */
export function extractSceneBlocks(text: string): { text: string; bodies: string[] } {
  const bodies: string[] = []
  const stripped = String(text ?? '').replace(SCENE_BLOCK_REGEX, (_match, body: string) => {
    bodies.push(body)
    return ''
  })
  if (bodies.length === 0) return { text: String(text ?? ''), bodies }
  return { text: stripped.replace(/\n{3,}/g, '\n\n').trim(), bodies }
}

export interface ScenePromptOptions {
  /** Which categories may be listed and asked for. Omitted = everything. */
  categories?: Partial<SceneCategoryConfig>
  /**
   * Entries to leave out: the ones the trigger scan hid (or the user disabled).
   * The ids in `hiddenIds` are not listed at all, and are never names the model
   * is told to keep consistent.
   */
  hiddenIds?: Set<string>
  /** The categories phrase used in the "only add …" instruction. */
  now?: string
}

/**
 * Build the continuity block sent with every image prompt.
 *
 * With category ticks on, the model is told — in words, not as an honour system
 * — which categories it may list and add, so a card showing only characters
 * and places is never given "outfit | Yui red bra" to copy. Smart triggers hide
 * whole branches: a hidden entry is absent from the list, so the model has no
 * reason to describe it and no remembered wording to drift back to.
 */
export function buildSceneLibraryPrompt(
  entries: SceneEntry[],
  lastPrompts: string[],
  manual: boolean,
  options: ScenePromptOptions = {},
): string {
  const config = { ...DEFAULT_SCENE_CATEGORIES, ...(options.categories ?? {}) }
  const allowed = new Set(enabledSceneCategories(config))
  const hidden = options.hiddenIds ?? new Set<string>()
  const triggersOn = config.triggers === true

  const usable = (entries || []).filter((entry) => {
    if (!String(entry?.name ?? '').trim()) return false
    if (!allowed.has(entry.type)) return false
    if (entry.disabled === true) return false
    if (entry.id && hidden.has(entry.id)) return false
    return true
  })
  const prompts = (lastPrompts || []).filter(Boolean)
  const categoriesPhrase = sceneCategoryPhrase([...allowed])

  // Nothing remembered and nothing caught: stay silent. Filling an empty library
  // is the review call's job, not something to repeat on every prompt.
  if (usable.length === 0 && prompts.length === 0) return ''

  const lines: string[] = []
  if (usable.length > 0) {
    lines.push('## Remember how you described these before')
    lines.push(
      'Each line below is the exact wording an earlier image prompt used for that character, place, outfit or ' +
      'object. When one of them appears again, describe it the same way so the look does not drift between images: ' +
      'same hair, same eyes, same build, same room layout, same garment. Keep the wording itself — it is written the ' +
      'way the image model reads it.',
    )
    lines.push(
      'This is a memory, not a script. You may add to an entry when the story reveals something new and you may ' +
      'leave it out when the shot does not show it. What matters is that what is shown matches what was shown before, ' +
      'and that poses, gestures, expressions and one-off actions are NOT treated as part of someone\'s appearance. ' +
      'Never rename these.',
    )
    if (!config.flat) {
      lines.push(
        'Outfits are worn by a character and are listed under them. An outfit line names its wearer: ' +
        'outfit | Yui > red bra | the wording. Places, characters and objects stand on their own.',
      )
    }
    for (const entry of sceneTree(usable).ordered) {
      const parent = entry.parentId ? usable.find((candidate) => candidate.id === entry.parentId) : undefined
      const label = parent ? `${parent.name} > ${entry.name}` : entry.name
      lines.push(`- ${entry.type} | ${label} | ${entry.description}`)
    }
  }
  if (prompts.length > 0) {
    lines.push('')
    lines.push('## Image prompts used in the last turn')
    lines.push('For continuity of wording only — depict the current moment, do not copy them blindly.')
    for (const prompt of prompts) lines.push(`- ${prompt}`)
  }
  lines.push('')
  if (allowed.size > 0) {
    lines.push(`To remember a NEW subject that is not listed above, end your reply with one block.`)
    lines.push('Only add and update these categories: ' + categoriesPhrase + '.')
    lines.push('<scene_library>')
    if (config.flat) {
      lines.push('type | Name | the exact wording you used for it in your prompt')
    } else {
      lines.push('type | Name | the exact wording you used for it in your prompt')
      lines.push('outfit | Character > Outfit name | the exact wording you used for it in your prompt')
    }
    lines.push('</scene_library>')
  } else {
    lines.push('No categories are enabled for this library: do not emit a <scene_library> block.')
  }
  lines.push(
    'Copy the wording verbatim from your own prompt — do not summarise or improve it. Record only what describes ' +
    'how something IS (hair, eyes, skin, body, markings, permanent conditions such as a curse or a missing or extra ' +
    'limb, architecture, colours, fixed furniture, a garment\'s cut and material), never what it is DOING. One line ' +
    'per subject, new names only, and emit nothing at all when there is nothing new.',
  )
  if (triggersOn) {
    lines.push(
      'Some subjects above are only shown when the story mentions them. Never add a new outfit for a character ' +
      'unless that character is part of the current scene, and never invent a variant of an existing outfit ' +
      '(a different colour or style of something already listed) — use the wording above.',
    )
  }
  if (manual) {
    lines.push('Only the user edits the library: do not emit a <scene_library> block.')
  }
  return lines.join('\n')
}
