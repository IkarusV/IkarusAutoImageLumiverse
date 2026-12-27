/**
 * Character identity keys.
 *
 * SillyTavern's original eats per-character data under `avatar_<filename>`
 * (e.g. `avatar_judy_hopps.png`), plus `group_<id>` for group chats. The port
 * writes `avatar_<file>` when the host exposes an avatar and falls back to
 * `id_<uuid>`, and reads both plus the bare forms, because the same card has
 * been stored under each of them across builds.
 */

export interface IdentitySource {
  characterId?: string | null
  characterName?: string | null
  /** Lumiverse avatar / image URL or filename, when the host exposes one. */
  avatarUrl?: string | null
  groupId?: string | null
}

/** ST's group key. */
export function groupKey(groupId: string): string {
  return `group_${groupId}`
}

/** ST's character key, derived from an avatar filename when we can get one. */
export function avatarKey(avatar: string): string {
  return `avatar_${avatar}`
}

/** Fallback key for hosts that expose no avatar: stable on the character id. */
export function idKey(characterId: string): string {
  return `id_${characterId}`
}

/**
 * Strip the storage prefixes so two spellings of one card compare equal.
 * Mirrors `prompt-engine.bareCharKey`, which is what rule scoping uses.
 */
export function bareCharacterKey(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/^avatar_/i, '')
    .replace(/^id_/i, '')
    .replace(/^group_/i, '')
    .replace(/\.(png|jpe?g|webp|json)$/i, '')
    .trim()
    .toLowerCase()
}

/**
 * The key NEW per-card data is written under.
 *
 * Rules are scoped to the bare character id (`prompt-engine.inScope` compares
 * bare keys), so writing prompts and prefixes under the avatar filename put the
 * two halves of one card under different keys and the personalised prompt came
 * back empty. The stable id wins; the avatar alias stays readable.
 */
export function characterKey(source: IdentitySource): string | null {
  if (source.groupId) return groupKey(source.groupId)
  if (source.characterId) return idKey(source.characterId)
  const avatar = pickAvatarName(source.avatarUrl)
  if (avatar) return avatarKey(avatar)
  return null
}

/** Turn an avatar URL/path into the bare filename ST would use as its key. */
export function pickAvatarName(value: string | null | undefined): string | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  // Strip query/hash, then take the last path segment.
  const clean = raw.split(/[?#]/)[0]
  const segment = clean.split(/[\\/]/).filter(Boolean).pop() ?? ''
  if (!segment) return null
  // ST stores the filename with its extension; add one if the URL omitted it.
  return /\.[a-z0-9]{2,5}$/i.test(segment) ? segment : `${segment}.png`
}

/**
 * All keys a lookup should try for one character, most specific first. Reading
 * several aliases means old exports and new installs keep working.
 */
export function characterKeyCandidates(source: IdentitySource): string[] {
  const keys: string[] = []
  if (source.groupId) {
    keys.push(groupKey(source.groupId))
    return keys
  }
  // New writes use the id; the avatar spelling stays readable so data authored
  // before this change (and every SillyTavern import) keeps resolving.
  if (source.characterId) keys.push(idKey(source.characterId), source.characterId)
  const avatar = pickAvatarName(source.avatarUrl)
  if (avatar) keys.push(avatarKey(avatar), avatar)
  // Name-based keys appear in some older ST builds.
  const name = String(source.characterName ?? '').trim()
  if (name) keys.push(name)
  return [...new Set(keys)]
}

/** Read a value stored under any of a character's aliases. */
export function pickByKeys<T>(map: Record<string, T> | undefined, candidates: string[]): T | undefined {
  if (!map) return undefined
  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key]
  }
  return undefined
}
