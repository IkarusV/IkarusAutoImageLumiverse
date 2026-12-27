/**
 * Import plan from a SillyTavern IkarusAutoImage export.
 *
 * Two shapes are accepted, because the original wrote both:
 *
 *  - a **characters array** — `{ characters: [{ name, prefix, prompts, activeSlot }] }`,
 *    which is what the extension's own "export" produced;
 *  - the **settings blob** — `{ extension_settings: { IkarusAutoImage: { … } } }`,
 *    which is what you get by copying SillyTavern's settings.json.
 *
 * Nothing here touches the host: this turns an export into a *plan* (which card
 * gets which prefix, prompts and active slot, keyed canonically), and the caller
 * decides what to write. That keeps the matching rules testable without a host.
 *
 * Name matching is deliberately forgiving. ST keys prompts by character *name*,
 * sometimes with the avatar filename (`Alice_Smith.png`), and Lumiverse has no
 * idea about either, so both spellings are reduced to a comparable form and
 * looked up against the card's name and avatar.
 */

import { characterKey, pickByKeys } from './identity'

/** One entry of a characters-array export. */
interface StCharacterEntry {
  name?: unknown
  prefix?: unknown
  prompts?: unknown
  activeSlot?: unknown
}

/** The subset of an ST export this importer understands. */
export interface StExport {
  characters?: StCharacterEntry[]
  // The settings-blob shape, flattened by `parseStExport`.
  charPrefixes?: Record<string, unknown>
  charPrompts?: Record<string, unknown>
  activeCharSlot?: Record<string, unknown>
}

export interface ImportPlan {
  /** Card key (`id_…` / `avatar_…`) to prefix. */
  charPrefixes: Record<string, string>
  /** Card key to the slot list. */
  charPrompts: Record<string, string[]>
  /** Card key to the active slot index. */
  activeCharSlot: Record<string, number>
  /**
   * Export entries that resolved to a card, in export order.
   *
   * Kept because "12 matched, 3 did not" is the only honest summary an import can
   * give, and the names are what the user needs to fix a typo.
   */
  matched: Array<{ name: string; key: string }>
  /** Export names that matched no card, so the UI can say so. */
  unmatched: string[]
}

/** What a Lumiverse card looks like to the matcher. */
export interface ImportTarget {
  id?: string | null
  name?: string | null
  avatar?: string | null
}

/**
 * Reduce a name or avatar filename to something comparable.
 *
 * `Alice_Smith.png` -> `alicesmith`, `Alice Smith` -> `alicesmith`. Extensions and
 * separators are dropped rather than normalised to one, so `Alice_Smith`,
 * `Alice Smith` and `AliceSmith` all meet.
 */
export function matchKey(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\.(png|jpe?g|webp|gif)$/i, '')
    .replace(/[^a-z0-9]+/g, '')
}

/** A prompts value is either one string or a list; both become a list. */
function asPrompts(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry ?? '').trim()).filter(Boolean)
  }
  const single = String(value ?? '').trim()
  return single ? [single] : []
}

/** A slot index, or nothing when it is not a sane number. */
function asSlot(value: unknown): number | null {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.trunc(n)
}

/** Pick the card an export entry belongs to, by name or avatar. */
function resolveTarget(name: unknown, targets: ImportTarget[]): ImportTarget | null {
  const wanted = matchKey(name)
  if (!wanted) return null
  for (const target of targets) {
    const byName = matchKey(target.name)
    const byAvatar = matchKey(target.avatar)
    if (byName === wanted || (byAvatar && byAvatar === wanted)) return target
  }
  // A last, forgiving pass: the export may carry `Bloom_winx` for a card named
  // "Bloom" (or the reverse), so accept one containing the other when the
  // shorter side is long enough to be meaningful.
  for (const target of targets) {
    const byName = matchKey(target.name)
    if (byName.length >= 3 && wanted.length >= 3 && (byName.includes(wanted) || wanted.includes(byName))) {
      return target
    }
  }
  return null
}

/**
 * Turn an export into a plan, keyed by canonical card key.
 *
 * `targets` are the cards that exist now; an export entry that matches none of
 * them is reported in `unmatched` instead of being dropped silently.
 */
export function planImport(raw: StExport, targets: ImportTarget[]): ImportPlan {
  const plan: ImportPlan = { charPrefixes: {}, charPrompts: {}, activeCharSlot: {}, matched: [], unmatched: [] }

  const apply = (name: unknown, prefix: unknown, prompts: unknown, slot: unknown): void => {
    const label = String(name ?? '').trim()
    const target = resolveTarget(name, targets)
    if (!target) {
      if (label) plan.unmatched.push(label)
      return
    }
    // The id wins so a card's data lives under one key even if it is renamed.
    const key = characterKey({ characterId: target.id, avatarUrl: target.avatar })
    if (!key) {
      if (label) plan.unmatched.push(label)
      return
    }
    plan.matched.push({ name: label, key })
    const cleanPrefix = String(prefix ?? '').trim()
    if (cleanPrefix) plan.charPrefixes[key] = cleanPrefix
    const list = asPrompts(prompts)
    if (list.length) plan.charPrompts[key] = list
    const activeSlot = asSlot(slot)
    if (activeSlot !== null) plan.activeCharSlot[key] = activeSlot
  }

  // ---- shape 1: a characters array ----
  if (Array.isArray(raw?.characters)) {
    for (const entry of raw.characters) {
      if (!entry || typeof entry !== 'object') continue
      apply(entry.name, entry.prefix, entry.prompts, entry.activeSlot)
    }
    return plan
  }

  // ---- shape 2: the flattened settings blob ----
  // Each map is keyed by the ST character name, so the keys themselves are what
  // gets matched. Slot maps are read too, keyed the same way.
  const ids = new Set<string>([
    ...Object.keys(raw?.charPrefixes ?? {}),
    ...Object.keys(raw?.charPrompts ?? {}),
    ...Object.keys(raw?.activeCharSlot ?? {}),
  ])
  for (const name of ids) {
    apply(name, raw?.charPrefixes?.[name], raw?.charPrompts?.[name], raw?.activeCharSlot?.[name])
  }
  return plan
}

/**
 * Parse an export file, in either shape.
 *
 * Always returns something: an unreadable file comes back as `{ error }` so the
 * caller can show why instead of claiming "nothing to import".
 */
export function parseStExport(text: string): StExport | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(String(text ?? ''))
  } catch {
    return { error: 'That file is not valid JSON.' }
  }
  if (!parsed || typeof parsed !== 'object') return { error: 'That file does not contain an object.' }
  const root = parsed as Record<string, unknown>

  // A copied settings.json nests the extension data one level down.
  const nested = (root.extension_settings as Record<string, unknown> | undefined)?.IkarusAutoImage
  const body = (nested && typeof nested === 'object' ? nested : root) as Record<string, unknown>

  if (Array.isArray(body.characters)) {
    return { characters: body.characters as StCharacterEntry[] }
  }

  const asMap = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

  const charPrefixes = asMap(body.charPrefixes)
  const charPrompts = asMap(body.charPrompts)
  const activeCharSlot = asMap(body.activeCharSlot)

  // A characters-style array is also accepted under `characters` in the blob,
  // but a blob with only maps is the common case: synthesise entries so the
  // caller sees one shape.
  const names = new Set([
    ...Object.keys(charPrefixes),
    ...Object.keys(charPrompts),
    ...Object.keys(activeCharSlot),
  ])
  if (!names.size) return { error: 'No Ikarus Auto Image data found in that file.' }

  // Normalise a blob to the characters-array shape: one entry per key it
  // mentions, so every caller only ever has to handle one shape.
  const characters: StCharacterEntry[] = [...names].map((name) => ({
    name,
    prefix: charPrefixes[name],
    prompts: charPrompts[name],
    activeSlot: activeCharSlot[name],
  }))
  return { characters }
}

/** Re-exported for callers that only need the lookup helpers. */
export { pickByKeys }
