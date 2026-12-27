/**
 * Import helpers for SillyTavern IkarusAutoImage data.
 *
 * The snapshot is OPTIONAL on purpose. Older builds bundled the author's own
 * SillyTavern data inside `src/st-data.ts`; that leaked personal presets, rules
 * and prompts into every copy of the extension. The bundled snapshot is now
 * EMPTY. A user who also runs the SillyTavern extension keeps their own snapshot
 * in this extension's storage as `st-snapshot.json` (the backend reads it with
 * `spindle.storage.getJson`, see `stSnapshotFromStorage` in backend.ts). Without
 * that file every import button reports "no SillyTavern data" — nothing is
 * injected on anybody's behalf.
 *
 * The pure helpers below (name matching, snapshots, counts) work on whatever
 * `seedStData` provides: the stored file, or anything a test passes in.
 */

/** File name (in the extension's own storage) that may hold the user's ST snapshot. */
export const ST_SNAPSHOT_FILE = 'st-snapshot.json'

/** The ST snapshot bundled with the build. Always `{}` on shared builds. */
import { ST_DATA } from './st-data'

let cachedData: StAutoImageData | null = null

/** Give the helpers the snapshot to work on (from storage, or a test fixture). */
export async function loadEmbeddedData(): Promise<StAutoImageData> {
  if (!cachedData) cachedData = (ST_DATA ?? {}) as unknown as StAutoImageData
  return cachedData
}

/** Synchronous accessor for anything that already awaited `loadEmbeddedData`. */
export function embeddedDataSync(): StAutoImageData {
  return cachedData ?? (ST_DATA as unknown as StAutoImageData) ?? {}
}

/**
 * Seed the snapshot the helpers work on.
 *
 * Backend: called with the content of `st-snapshot.json` (or an incoming import).
 * Tests: called with a fixture. Nothing else calls it, so a missing file simply
 * leaves the helpers on the empty bundled object.
 */
export function seedStData(data: StAutoImageData | null | undefined): void {
  if (!data || typeof data !== 'object') return
  cachedData = data
}

/** The bundled snapshot (empty on shared builds). */
export function getPayload(): StAutoImageData {
  return (ST_DATA ?? {}) as unknown as StAutoImageData
}

/** Split the bundled payload into bridge-sized JSON chunks (empty on shared builds). */
export function payloadChunks(chunkChars = 180_000): string[] {
  const json = JSON.stringify(ST_DATA ?? {})
  const chunks: string[] = []
  for (let i = 0; i < json.length; i += chunkChars) chunks.push(json.slice(i, i + chunkChars))
  return chunks
}

export function loadStData(): Promise<StAutoImageData> {
  return Promise.resolve(cachedData ?? ((ST_DATA ?? {}) as unknown as StAutoImageData))
}

export interface StAutoImageData {
  presets?: unknown[]
  replacements?: unknown[]
  filters?: unknown[]
  charPrompts?: Record<string, unknown>
  charPrefixes?: Record<string, unknown>
  activeCharSlot?: Record<string, unknown>
  repFolders?: string[]
  repCategories?: string[]
  folderCategories?: Record<string, string>
  characterLibrary?: { folders?: unknown[] }
  standalone?: { libraries?: Record<string, unknown>; contextSize?: number; imageCount?: number; slideshowSeconds?: number }
  aiEditor?: unknown
  insertType?: string
  promptInjection?: unknown
  replacementsEnabled?: boolean
  invertProcessingOrder?: boolean
  doubleCleaner?: unknown
  loraCleaner?: boolean
  autoClean?: boolean
  autoFixPicFormat?: boolean
  negativePrompt?: string
  maxPerMessage?: number
  [key: string]: unknown
}

/** Pull only our slice out of a giant ST settings document. */
export function sliceAutoImage(settingsJson: string): StAutoImageData | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(settingsJson)
  } catch {
    return { error: 'The SillyTavern settings file is not valid JSON.' }
  }
  const ext = (parsed as { extension_settings?: Record<string, unknown> })?.extension_settings
  if (!ext || typeof ext !== 'object') {
    return { error: 'No extension_settings block found in that file.' }
  }

  // The extension registers as IkarusAutoImage; tolerate older spellings.
  const keys = Object.keys(ext)
  const named = keys.filter((key) => /ikarus.*auto.*image|auto.*image.*ikarus/i.test(key))
  const best =
    named.find((key) => Array.isArray((ext[key] as StAutoImageData | undefined)?.replacements))
    ?? named[0]
    ?? (ext.IkarusAutoImage ? 'IkarusAutoImage' : null)

  if (!best) return { error: 'IkarusAutoImage data was not found in that settings file.' }
  const data = ext[best] as StAutoImageData
  if (!data || typeof data !== 'object') return { error: 'IkarusAutoImage data is empty.' }
  return data
}

export interface ImportCounts {
  presets: number
  replacements: number
  filters: number
  charPrompts: number
  charPrefixes: number
  libraryFolders: number
  folders: number
  categories: number
  standaloneLibraries: number
}

export function countImport(data: StAutoImageData): ImportCounts {
  return {
    presets: Array.isArray(data.presets) ? data.presets.length : 0,
    replacements: Array.isArray(data.replacements) ? data.replacements.length : 0,
    filters: Array.isArray(data.filters) ? data.filters.length : 0,
    charPrompts: data.charPrompts ? Object.keys(data.charPrompts).length : 0,
    charPrefixes: data.charPrefixes ? Object.keys(data.charPrefixes).length : 0,
    libraryFolders: data.characterLibrary?.folders?.length ?? 0,
    folders: Array.isArray(data.repFolders) ? data.repFolders.length : 0,
    categories: Array.isArray(data.repCategories) ? data.repCategories.length : 0,
    standaloneLibraries: data.standalone?.libraries ? Object.keys(data.standalone.libraries).length : 0,
  }
}

const normalizeName = (value: string): string =>
  String(value ?? '')
    .toLowerCase()
    .replace(/\.(png|jpg|jpeg|webp|json)$/i, '')
    .replace(/[\s_-]+/g, ' ')
    .trim()

/**
 * `avatar_Judy Hopps.png` → `judy hopps`, so an ST key can be matched against a
 * Lumiverse character name without the caller knowing ST's prefix scheme.
 */
export function stKeyToName(key: string): string {
  const bare = String(key ?? '').replace(/^avatar_/i, '').replace(/^id_/i, '').replace(/^group_/i, '')
  return normalizeName(bare)
}

export interface StNamedPayload<T> {
  /** The original ST key (`avatar_X.png`). */
  key: string
  /** Normalised character name used for matching. */
  name: string
  value: T
}

/**
 * Re-key the ST per-character maps by normalised NAME so they can be matched to
 * Lumiverse cards, whichever id scheme the host uses.
 */
export function byCharacterName<T>(map: Record<string, T> | undefined): StNamedPayload<T>[] {
  if (!map || typeof map !== 'object') return []
  return Object.entries(map)
    .map(([key, value]) => ({ key, name: stKeyToName(key), value }))
    .filter((entry) => entry.name.length > 0)
}

export interface CharacterMatch {
  key: string
  name: string
  characterId: string
  characterName: string
}

/**
 * Match ST per-character entries to Lumiverse characters.
 * Name is the reliable join key; the avatar filename is tried as a fallback.
 */
export function matchCharacters(
  stEntries: Array<{ key: string; name: string }>,
  characters: Array<{ id: string; name: string; avatar?: string | null }>,
): { matched: CharacterMatch[]; unmatched: string[] } {
  const byName = new Map<string, { id: string; name: string }>()
  for (const character of characters) {
    byName.set(normalizeName(character.name), { id: character.id, name: character.name })
    if (character.avatar) {
      const avatarKey = normalizeName(character.avatar)
      if (avatarKey && !byName.has(avatarKey)) byName.set(avatarKey, { id: character.id, name: character.name })
    }
  }

  const matched: CharacterMatch[] = []
  const unmatched: string[] = []
  const seen = new Set<string>()

  for (const entry of stEntries) {
    const hit = byName.get(entry.name)
    if (!hit) {
      unmatched.push(entry.name)
      continue
    }
    if (seen.has(hit.id)) continue
    seen.add(hit.id)
    matched.push({ key: entry.key, name: entry.name, characterId: hit.id, characterName: hit.name })
  }

  return { matched, unmatched }
}

/**
 * Remap `charId` on ST rules onto Lumiverse character ids. ST rules carry either
 * `char_<n>` or `avatar_<file>`; both reduce to a name that we match.
 */
export function remapRuleCharacter(
  rule: Record<string, unknown>,
  matchedByStName: Map<string, string>,
): string | null {
  const raw = String(rule.charId ?? '')
  if (!raw) return null
  return matchedByStName.get(stKeyToName(raw)) ?? null
}

// ---------------------------------------------------------------- snapshot ---

/**
 * The snapshot the helpers work on: whatever `seedStData` was given (the user's
 * stored `st-snapshot.json`, an incoming import, or a test fixture), or the
 * empty bundled object when there is none.
 */
export function embeddedData(): StAutoImageData {
  return (cachedData ?? ST_DATA ?? {}) as unknown as StAutoImageData
}

/**
 * Everything authored for ONE character in SillyTavern, looked up by name.
 * This is what makes adding a card in Lumiverse just work.
 */
export interface CharacterSnapshot {
  name: string
  /** ST key the data was stored under (`avatar_<file>.png`). */
  stKey: string | null
  /** Up to 5 prompt slots. */
  prompts: string[] | null
  activeSlot: number
  prefix: string | null
  replacements: Array<Record<string, unknown>>
  filters: Array<Record<string, unknown>>
}

export function characterSnapshot(cardName: string): CharacterSnapshot | null {
  const data = embeddedData()
  const wanted = normalizeName(cardName)
  if (!wanted) return null
  const findIn = (map: Record<string, unknown> | undefined): { key: string; value: unknown } | null => {
    if (!map) return null
    for (const [key, value] of Object.entries(map)) {
      if (stKeyToName(key) === wanted) return { key, value }
    }
    return null
  }

  const promptHit = findIn(data.charPrompts)
  const prefixHit = findIn(data.charPrefixes)
  const slotHit = findIn(data.activeCharSlot)
  const ruleKeys = new Set(
    [promptHit?.key, prefixHit?.key].filter(Boolean).map((key) => stKeyToName(key as string)),
  )
  ruleKeys.add(wanted)

  const ownsCharacter = (rule: Record<string, unknown>): boolean => {
    const scope = String(rule.scope ?? '')
    if (scope !== 'char' && scope !== 'character') return false
    const raw = String(rule.charId ?? '')
    return ruleKeys.has(stKeyToName(raw))
  }

  const replacements = (data.replacements ?? [])
    .filter((rule): rule is Record<string, unknown> => Boolean(rule) && ownsCharacter(rule as Record<string, unknown>))
  const filters = (data.filters ?? [])
    .filter((rule): rule is Record<string, unknown> => Boolean(rule) && ownsCharacter(rule as Record<string, unknown>))

  if (!promptHit && !prefixHit && replacements.length === 0 && filters.length === 0) return null

  const rawPrompts = promptHit?.value
  let prompts: string[] | null = null
  if (Array.isArray(rawPrompts)) prompts = rawPrompts.map((entry) => String(entry ?? ''))
  else if (typeof rawPrompts === 'string' && rawPrompts.trim()) prompts = [rawPrompts]
  else if (rawPrompts && typeof rawPrompts === 'object') {
    const slot = (rawPrompts as { slots?: unknown }).slots
    if (Array.isArray(slot)) prompts = slot.map((entry) => String(entry ?? ''))
  }

  return {
    name: cardName,
    stKey: promptHit?.key ?? prefixHit?.key ?? slotHit?.key ?? null,
    prompts,
    activeSlot: Number(slotHit?.value ?? 0) || 0,
    prefix: typeof prefixHit?.value === 'string' ? prefixHit.value : null,
    replacements,
    filters,
  }
}

/** Every character name that has data in the ST install (for the UI list). */
export function knownCharacterNames(): string[] {
  const data = embeddedData()
  const names = new Set<string>()
  for (const map of [data.charPrompts, data.charPrefixes, data.activeCharSlot]) {
    for (const key of Object.keys(map ?? {})) {
      const name = stKeyToName(key)
      if (name) names.add(name)
    }
  }
  return [...names].sort()
}

/** Global rules/folders/categories, ready to merge into the port's settings. */
export function globalSnapshot(): {
  replacements: Array<Record<string, unknown>>
  filters: Array<Record<string, unknown>>
  presets: unknown[]
  repFolders: string[]
  repCategories: string[]
  folderCategories: Record<string, string>
  characterLibrary: { folders: unknown[] }
} {
  const data = embeddedData()
  const isGlobal = (rule: Record<string, unknown>): boolean => {
    const scope = String(rule.scope ?? '')
    return scope !== 'char' && scope !== 'character'
  }
  return {
    replacements: (data.replacements ?? []).filter(
      (rule): rule is Record<string, unknown> => Boolean(rule) && isGlobal(rule as Record<string, unknown>),
    ),
    filters: (data.filters ?? []).filter(
      (rule): rule is Record<string, unknown> => Boolean(rule) && isGlobal(rule as Record<string, unknown>),
    ),
    presets: (data.presets ?? []) as unknown[],
    repFolders: (data.repFolders ?? []) as string[],
    repCategories: (data.repCategories ?? []) as string[],
    folderCategories: (data.folderCategories ?? {}) as Record<string, string>,
    characterLibrary: (data.characterLibrary ?? { folders: [] }) as { folders: unknown[] },
  }
}

