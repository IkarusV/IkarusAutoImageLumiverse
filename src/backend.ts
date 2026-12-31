declare const spindle: import('lumiverse-spindle-types').SpindleAPI
import { imageService } from './image-service'

import {
  DEFAULT_SETTINGS, type Settings, type BackendState, type FrontendToBackend, type BackendToFrontend,
  type PromptInjection, type DirectPreset, type StandaloneJob,
} from './settings'
import {
  getImagePromptMatches, stripPicTags, normalizePicPrompts, extractSceneBlocks, parseSceneLibraryLines,
  mergeSceneLibraryEntries, buildSceneLibraryPrompt, activateSceneEntries, sceneTriggerSource,
  DEFAULT_SCENE_CATEGORIES, enabledSceneCategories,
  type SceneEntry, type SceneCategoryConfig,
} from './scenes'
import { getSeparateSlots, parseSeparatePromptPlan, extractJsonPrompts } from './standalone'
import {
  clampPlannerSettings,
  composePlannerMessages,
  directCallParameters,
  isSseJsonParseError,
  modelIds,
  needsAnotherTurn,
  plannerParameters,
  readGenerationParts,
  readGenerationText,
  toPlannerConnections,
  toPlannerPresets,
  type PlannerConnection,
  type PlannerDispatch,
  type PlannerPreset,
} from './planner'
import { bareCharKey, joinPrefixStack, processPrompt, type EngineContext, type Replacement, type Filter } from './prompt-engine'
import { addEntry, readGallery, removeEntry, withGallery } from './gallery'
import { generateDirect, readCatalog } from './direct'
import { comfyValues, prepareWorkflow, readComfyCatalog } from './comfy'
import { limitPrompts } from './standalone'
import {
  byCharacterName,
  countImport,
  globalSnapshot,
  loadStData,
  matchCharacters,
  remapRuleCharacter,
  seedStData,
  stKeyToName,
  ST_SNAPSHOT_FILE,
  type StAutoImageData,
} from './st-autoimport'
import { idKey } from './identity'
import { activePrefixes, ensurePrefixSettings } from './presets'

/** Chunk buffers for the payload pushed from the frontend. */
const seedBuffers = new Map<string, { parts: string[]; total: number }>()

/**
 * An empty backend catalog. ComfyUI presets do not use the A1111 pickers
 * (checkpoint / VAE / sampler lists), so "Read backend" answers with this plus
 * a note rather than firing /sdapi/v1/options at a server that has no such route.
 */
function emptyCatalog(note: string) {
  return {
    models: [] as Array<{ value: string; name: string; title: string; hash: string }>,
    vaes: [] as string[],
    samplers: [] as string[],
    schedulers: [] as string[],
    presets: [] as string[],
    textEncoders: [] as string[],
    currentModel: '',
    error: '',
    note,
  }
}

/**
 * Read the SillyTavern snapshot once; never throw.
 *
 * The snapshot is NOT bundled on shared builds (it is personal data). A user
 * who also runs the SillyTavern IkarusAutoImage extension keeps theirs in this
 * extension's storage as `st-snapshot.json`; without that file this returns the
 * empty bundled object and every import button reports "no data".
 */
let stDataCache: Awaited<ReturnType<typeof loadStData>> | null = null
async function loadData() {
  if (!stDataCache) {
    try {
      const stored = await readOwnJson<StAutoImageData>(ST_SNAPSHOT_FILE, {} as StAutoImageData)
      if (stored && typeof stored === 'object' && Object.keys(stored).length > 0) {
        seedStData(stored)
        stDataCache = stored
        return stored
      }
    } catch {
      /* no stored snapshot: fall through to the (empty) bundled one */
    }
    stDataCache = await loadStData()
  }
  return stDataCache ?? {}
}
import {
  buildStandaloneContext,
  buildStandaloneSystemPrompt,
  buildStandaloneUserPrompt,
  clampImageCount,
} from './standalone'

const LOG = '[ikarus_auto_image]'
const SETTINGS_FILE = 'settings.json'
const SCENE_KEY = 'ikarus_scene_library'
/**
 * Where the last raw planner reply is kept when the user opts in.
 *
 * In the extension's own storage, never on an arbitrary disk path: it is wiped at
 * the start of every standalone run, so it always describes the most recent one
 * and never becomes a growing transcript of the user's chats.
 */
const RAW_OUTPUT_FILE = 'last-raw-output.json'

let settings: Settings = clone(DEFAULT_SETTINGS)
let lastUserId: string | null = null
/**
 * The chat the panel last reported. Every state echo is built against it so a
 * settings push can never come back with `charId: null`, which used to blank the
 * card name and re-scope the rule lists to "no card" mid-edit.
 */
let lastChatId: string | null = null
const chatUsers = new Map<string, string>()
const chatChars = new Map<string, { characterId: string; name: string }>()

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function log(message: string): void {
  spindle.log.info(`${LOG} ${message}`)
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base
  const out = { ...(base as Record<string, unknown>) } as Record<string, unknown>
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    const current = out[key]
    if (value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object' && !Array.isArray(current)) {
      out[key] = deepMerge(current, value)
    } else {
      out[key] = value
    }
  }
  return out as T
}

/**
 * Read a JSON file from the extension's own data folder.
 *
 * A GitHub install is operator-scoped: the host treats the extension's data as
 * per-account, and `spindle.storage` resolves to a shared folder nobody wrote
 * to. The user's real files (settings.json, st-snapshot.json, the raw output)
 * live in their personal storage, so every read and write names the user
 * explicitly and falls back to the shared folder only for user-scoped installs
 * (where the host fills the owner in itself).
 */
async function readOwnJson<T>(file: string, fallback: T): Promise<T> {
  const uid = userFor()
  try {
    if (uid) return await spindle.userStorage.getJson<T>(file, { fallback, userId: uid })
    return await spindle.storage.getJson<T>(file, { fallback })
  } catch (err) {
    log(`could not read ${file}: ${String((err as Error)?.message ?? err)}`)
    return fallback
  }
}

async function writeOwnJson(file: string, value: unknown, indent = 2): Promise<void> {
  const uid = userFor()
  try {
    if (uid) await spindle.userStorage.setJson(file, value, { indent, userId: uid })
    else await spindle.storage.setJson(file, value, { indent })
  } catch (err) {
    log(`could not write ${file}: ${String((err as Error)?.message ?? err)}`)
  }
}

async function writeOwnText(file: string, text: string): Promise<void> {
  const uid = userFor()
  try {
    if (uid) await spindle.userStorage.write(file, text, uid)
    else await spindle.storage.write(file, text)
  } catch (err) {
    log(`could not write ${file}: ${String((err as Error)?.message ?? err)}`)
  }
}

async function readOwnText(file: string): Promise<string | null> {
  const uid = userFor()
  try {
    if (uid) return await spindle.userStorage.read(file, uid)
    return await spindle.storage.read(file)
  } catch {
    return null
  }
}

async function deleteOwnFile(file: string): Promise<void> {
  const uid = userFor()
  try {
    if (uid) await spindle.userStorage.delete(file, uid)
    else await spindle.storage.delete(file)
  } catch {
    /* nothing to delete */
  }
}

/**
 * Load the settings for the account currently in focus.
 *
 * At boot an operator-scoped install has no user id yet, so the first read can
 * only see the shared folder — which is empty for a GitHub install. The real
 * file lives in the user's own storage, and `ensureSettingsFor` reloads it the
 * moment the panel says who it is (the first frontend message carries the id).
 * `settingsLoadedFor` remembers which account's file is in memory so a chat
 * switch or a second tab never re-reads or overwrites it.
 */
let settingsLoadedFor: string | null = null
let settingsLoadedFromDisk = false

async function loadSettings(): Promise<void> {
  const uid = userFor()
  const stored = await readOwnJson<Partial<Settings>>(SETTINGS_FILE, {})
  settings = deepMerge(clone(DEFAULT_SETTINGS), stored ?? {})
  // A settings file written before the global prefixes existed has no shape here;
  // normalising once on load means every reader can trust the fields.
  settings.prefixes = ensurePrefixSettings(settings.prefixes)
  settingsLoadedFor = uid ?? null
  settingsLoadedFromDisk = Object.keys(stored ?? {}).length > 0
}

/** Reload settings from `userId`'s storage if that account's file is not in memory yet. */
async function ensureSettingsFor(userId: string): Promise<void> {
  if (!userId) return
  if (settingsLoadedFor === userId && settingsLoadedFromDisk) return
  const stored = await spindle.userStorage
    .getJson<Partial<Settings>>(SETTINGS_FILE, { fallback: {}, userId })
    .catch(() => ({} as Partial<Settings>))
  // Never replace what the panel already changed in this session: only fill in
  // when the in-memory copy is still the untouched default from boot.
  if (!settingsLoadedFromDisk && Object.keys(stored ?? {}).length > 0) {
    settings = deepMerge(clone(DEFAULT_SETTINGS), stored ?? {})
    settings.prefixes = ensurePrefixSettings(settings.prefixes)
  }
  settingsLoadedFor = userId
  settingsLoadedFromDisk = settingsLoadedFromDisk || Object.keys(stored ?? {}).length > 0
}

/**
 * Rules are now edited one at a time (`save_replacement` / `save_filter`), which
 * is the only safe way to change a list this size. A whole-array write through
 * `save_settings` is still accepted for the manager's bulk operations, but it
 * must never silently truncate: the case that wiped the user's data was a panel
 * sending the one rule it could see over the ~470 that were migrated.
 */
const RULE_ARRAY_KEYS = ['replacements', 'filters'] as const
/** A bulk write is only believed when it keeps most of what is stored. */
const RULE_ARRAY_SHRINK_FLOOR = 0.5

async function saveSettings(): Promise<void> {
  await writeOwnJson(SETTINGS_FILE, settings, 2)
}

function rememberUser(chatId: string | null | undefined, userId: string | null | undefined): void {
  if (!chatId || !userId) return
  if (chatUsers.has(chatId)) chatUsers.delete(chatId)
  else if (chatUsers.size >= 2000) {
    const oldest = chatUsers.keys().next().value
    if (oldest !== undefined) chatUsers.delete(oldest)
  }
  chatUsers.set(chatId, userId)
}

/**
 * Wrap an async callback so a rejection is logged instead of escaping. The
 * runtime only catches synchronous throws in event and frontend-message
 * handlers, so an unhandled rejection would kill the whole extension process
 * (host shows "Runtime exited (code=1)").
 */
function guarded<Args extends unknown[]>(label: string, fn: (...args: Args) => Promise<unknown>): (...args: Args) => void {
  return (...args: Args) => {
    fn(...args).catch((err) => {
      spindle.log.error(`${LOG} ${label} failed: ${String((err as Error)?.message ?? err)}`)
    })
  }
}

function send(payload: BackendToFrontend, userId?: string | null): void {
  const target = userId ?? lastUserId
  if (!target) return
  spindle.sendToFrontend(payload as unknown, target)
}

/**
 * Resolve the user a per-user host call belongs to.
 *
 * A GitHub install is operator-scoped: the host does not know which account
 * called and rejects any per-user API that arrives without a userId
 * ("userId is required for operator-scoped extensions"). The userId handed to
 * our own handlers is therefore the first source, falling back to the last
 * account that talked to the panel. Every helper below names it explicitly.
 */
function userFor(prefer?: string | null): string | undefined {
  return prefer || lastUserId || chatUsers.values().next().value || undefined
}

/** True for host errors caused only by a missing/foreign userId (scope, not bug). */
function isScopeError(err: unknown): boolean {
  return /userId is required|operator-scoped/i.test(String((err as Error)?.message ?? err))
}

/**
 * Run a user-scoped host call. When the extension is user-scoped the host
 * infers the owner, so a missing id is fine; when it is operator-scoped and no
 * id is known yet, the call is skipped instead of throwing unhandled (which
 * would take the whole worker down).
 */
async function withUser<T>(userId: string | null | undefined, fn: (uid: string) => Promise<T>): Promise<T | null> {
  const uid = userFor(userId)
  if (!uid) return null
  try {
    return await fn(uid)
  } catch (err) {
    if (isScopeError(err)) return null
    throw err
  }
}

function toast(tone: 'success' | 'info' | 'warning' | 'error', text: string, userId: string): void {
  if (settings.hideToasts) return
  const uid = userFor(userId)
  if (!uid) return
  try {
    spindle.toast?.[tone]?.(text, { userId: uid })
  } catch (err) {
    log(`toast skipped: ${String((err as Error)?.message ?? err)}`)
  }
}

// ---------------------------------------------------------------- engine ----

function engineContext(chatId: string | null, characterId: string | null, cfg = settings): EngineContext {
  const key = characterKey(characterId)
  const global = activePrefixes(cfg.prefixes)
  return {
    charId: key,
    settings: cfg,
    replacements: cfg.replacements ?? [],
    filters: cfg.filters ?? [],
    charPrefix: String(perCardLookup(cfg.charPrefixes, characterId) ?? ''),
    // Preset first, then global, then character � the engine joins them in that
    // order. Never merged here: an empty level must add nothing at all.
    globalPrefix: global.positive,
    presetPrefix: activeDirectPreset(cfg)?.positiveHead ?? '',
  }
}

/**
 * Character-scoped rules key off the character id so they survive renames.
 *
 * This stays a bare id on purpose: `prompt-engine.inScope` compares bare keys,
 * so `id_`-prefixed rules written by older builds and the `avatar_<file>` keys
 * used by the per-card maps all resolve to the same card.
 */
function characterKey(characterId: string | null): string | null {
  return characterId ? characterId : null
}

/**
 * Read a per-card map under every key this character may have been stored as.
 *
 * The maps are keyed `avatar_<file>` by the SillyTavern import, `id_<uuid>` by
 * the panel's own editor (identity.characterKeyCandidates puts `id_` first, and
 * that is the key the "Appended prefix" / slot editors write to) and the bare
 * uuid by older builds. The READ ORDER MUST MATCH THE WRITE ORDER: the panel
 * wrote the cleared/edited value to `id_<uuid>` while this lookup returned the
 * bare uuid first, so an edit made in the panel was never the value the
 * generation path read - the old prefix kept coming back.
 */
function perCardLookup<T>(
  map: Record<string, T> | undefined,
  characterId: string | null,
  avatar?: string | null,
): T | undefined {
  if (!map || !characterId) return undefined
  const candidates: string[] = []
  // id_ first: identity.characterKey() writes new per-card data there.
  candidates.push(`id_${characterId}`, characterId)
  const bare = bareCharKey(avatar)
  if (bare) candidates.push(`avatar_${String(avatar).trim()}`, bare)
  candidates.push(bareCharKey(characterId))
  for (const key of candidates) {
    if (key && Object.prototype.hasOwnProperty.call(map, key)) return map[key]
  }
  // Last resort: compare bare keys, which tolerates a different file extension.
  const wanted = bareCharKey(characterId)
  for (const [key, value] of Object.entries(map)) {
    if (bareCharKey(key) === wanted) return value
  }
  return undefined
}

function charPrefixFor(characterId: string | null, avatar?: string | null): string {
  return String(perCardLookup(settings.charPrefixes, characterId, avatar) ?? '')
}

function charPromptFor(characterId: string | null, avatar?: string | null): string {
  const key = characterKey(characterId)
  if (!key) return ''
  const slots = perCardLookup(settings.charPrompts, characterId, avatar) ?? []
  const active = Number(perCardLookup(settings.activeCharSlot, characterId, avatar) ?? 0) || 0
  return String(slots[active] ?? '').trim()
}

function buildInjectionText(characterId: string | null, sceneText: string): string {
  let text = settings.promptInjection?.prompt || ''
  const charPrompt = charPromptFor(characterId)
  text = text.replace(/\{CharacterPersonalised-prompt\}/gi, charPrompt)
  if (/\{SceneCharacterLibrary\}/i.test(text)) {
    text = text.replace(/\{SceneCharacterLibrary\}/gi, () => sceneText)
  } else if (sceneText) {
    text = text ? `${text}\n\n${sceneText}` : sceneText
  }
  return text
}

// ------------------------------------------------------------- scene lib ----

/**
 * Every write to the scene library goes through this queue.
 *
 * A run writes twice � the prompts it used, then the entries it remembered � and
 * the review runs after the run has finished. Two overlapping read-modify-write
 * cycles over `chat.metadata` lose one of them entirely, which is exactly how a
 * library appears to "never update": the entries were written, then overwritten
 * by a save built from the copy read before them.
 */
let sceneWriteQueue: Promise<unknown> = Promise.resolve()

function inSceneQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = sceneWriteQueue.then(task, task)
  // Keep the chain alive after a failure, but do not swallow it for the caller.
  sceneWriteQueue = run.catch(() => undefined)
  return run
}

async function getChat(chatId: string, userId?: string | null): Promise<Awaited<ReturnType<typeof spindle.chats.get>> | null> {
  // Operator-installed extensions must name the owning user on every call.
  const uid = userFor(userId ?? chatOwner(chatId))
  if (!uid) return null
  try {
    return (await spindle.chats.get(chatId, uid)) ?? null
  } catch {
    return null
  }
}

function chatMetaKey(chatId: string): string {
  return chatId
}

function chatOwner(chatId: string): string | null {
  return chatUsers.get(chatId) ?? lastUserId
}

async function readSceneLibrary(chatId: string): Promise<{ entries: SceneEntry[]; lastPrompts: string[]; manual: boolean } | null> {
  const chat = await getChat(chatId)
  const raw = (chat?.metadata?.[SCENE_KEY] ?? null) as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object') return null
  return {
    entries: Array.isArray(raw.entries) ? (raw.entries as SceneEntry[]) : [],
    lastPrompts: Array.isArray(raw.lastPrompts) ? (raw.lastPrompts as string[]) : [],
    manual: raw.manual === true,
  }
}

/**
 * The raw write. Never queues, so it is safe to call from inside the queue.
 *
 * Calling the queued `writeSceneLibrary` from inside an `inSceneQueue` task
 * deadlocked the run: the inner task waited for the chain to drain while its own
 * caller held it, so nothing after it ever ran - which is why the studio sat on
 * "harvesting scene blocks" and the image backend was never contacted.
 */
async function writeSceneLibraryNow(chatId: string, library: { entries: SceneEntry[]; lastPrompts: string[]; manual: boolean }): Promise<void> {
  const chat = await getChat(chatId)
  if (!chat) return
  // `enabled` in the metadata is an informational copy of the per-character
  // switch, not the switch itself: that lives in settings.charSceneEnabled.
  const characterId = chat.character_id ?? chatChars.get(chatId)?.characterId ?? null
  const on = perCardLookup(settings.charSceneEnabled, characterId) === true
  await spindle.chats.update(chatId, {
    metadata: { ...(chat.metadata ?? {}), [SCENE_KEY]: { ...library, enabled: on } },
  }, userFor(chatOwner(chatId)) ?? undefined)
}

/** Queue-safe external entry point for a library write. */
async function writeSceneLibrary(chatId: string, library: { entries: SceneEntry[]; lastPrompts: string[]; manual: boolean }): Promise<void> {
  return inSceneQueue(() => writeSceneLibraryNow(chatId, library))
}

/**
 * Whether the scene library is ON for a chat, decided by its CHARACTER.
 *
 * Per character only: a card with no entry is OFF. The old global switch was
 * finicky and nobody remembers which cards ever used it, so it is not consulted
 * as a fallback any more — the card's own flag is the only truth.
 */
async function sceneCardId(chatId: string): Promise<string | null> {
  const known = chatChars.get(chatId)?.characterId
  if (known) return known
  const chat = await getChat(chatId)
  const characterId = chat?.character_id ?? null
  if (characterId) chatChars.set(chatId, { characterId, name: '' })
  return characterId
}

async function sceneEnabled(chatId: string): Promise<boolean> {
  const characterId = await sceneCardId(chatId)
  return perCardLookup(settings.charSceneEnabled, characterId) === true
}

/**
 * The category ticks for this chat's card.
 *
 * Missing map entry = the defaults (everything on, nesting on, triggers off), so
 * a card that has never been configured behaves exactly like the old full list.
 */
async function sceneCategories(chatId: string): Promise<SceneCategoryConfig> {
  const characterId = await sceneCardId(chatId)
  const stored = perCardLookup(settings.charSceneCategories, characterId)
  return { ...DEFAULT_SCENE_CATEGORIES, ...(stored ?? {}) }
}

/**
 * True when the library is locked to the user.
 *
 * Two switches can lock it � the chat's own flag and the global setting � because
 * the chat flag predates the global one and is already set on existing chats.
 * Anything the AI would write is skipped while locked, so a bad guess can never
 * get into a library the user is curating by hand.
 */
function sceneLocked(library?: { manual: boolean } | null): boolean {
  return settings.sceneLibrary.manual === true || library?.manual === true
}

async function harvestScene(chatId: string, text: string): Promise<{ text: string; added: number; droppedCategories: number }> {
  if (!(await sceneEnabled(chatId))) return { text, added: 0, droppedCategories: 0 }
  const { text: stripped, bodies } = extractSceneBlocks(text)
  if (bodies.length === 0) return { text, added: 0, droppedCategories: 0 }

  const categories = await sceneCategories(chatId)
  const allowed = new Set(enabledSceneCategories(categories))

  // The read and the write happen INSIDE the queue: reading outside it means a
  // concurrent recordScenePrompts can replace the metadata this write is based on,
  // and the freshly parsed entries vanish.
  let added = 0
  let droppedCategories = 0
  await inSceneQueue(async () => {
    const library = (await readSceneLibrary(chatId)) ?? { entries: [], lastPrompts: [], manual: false }
    if (sceneLocked(library)) return
    const candidates = bodies.flatMap(parseSceneLibraryLines)
    // Category ticks are enforced here, on the write path, because the prompt
    // is advice: a clothing line emitted while outfits are off is dropped
    // silently instead of cluttering a card that asked for people and places.
    droppedCategories = candidates.filter((candidate) => !allowed.has(candidate.type)).length
    let counter = 0
    const fresh = mergeSceneLibraryEntries(library.entries, candidates, () => {
      counter += 1
      return `scene_${Date.now().toString(36)}_${counter}`
    }, { categories })
    if (fresh.length > 0) {
      // Already inside inSceneQueue: write directly, never re-queue.
      await writeSceneLibraryNow(chatId, { ...library, entries: [...library.entries, ...fresh] })
      added = fresh.length
      log(`scene library: added ${fresh.length} entr${fresh.length === 1 ? 'y' : 'ies'}`)
      void refreshScenePanel(chatId)
    }
    if (droppedCategories > 0) {
      log(`scene library: ignored ${droppedCategories} entr${droppedCategories === 1 ? 'y' : 'ies'} in unticked categories`)
    }
  })
  return { text: stripped, added, droppedCategories }
}

async function recordScenePrompts(chatId: string, prompts: string[]): Promise<void> {
  if (!(await sceneEnabled(chatId))) return
  const list = (prompts || []).map((p) => String(p ?? '').trim()).filter(Boolean).slice(0, 30)
  if (list.length === 0) return
  await inSceneQueue(async () => {
    const library = (await readSceneLibrary(chatId)) ?? { entries: [], lastPrompts: [], manual: false }
    await writeSceneLibraryNow(chatId, { ...library, lastPrompts: list })
  })
}

/**
 * Push the library to the panel.
 *
 * Without this the review's additions existed only in chat metadata: the panel
 * kept whatever it loaded when the chat opened, which is the "it never updates
 * the list" symptom. The panel refreshes on every write now, whichever code path
 * made it.
 */
async function refreshScenePanel(chatId: string): Promise<void> {
  const library = await readSceneLibrary(chatId)
  send({
    type: 'scene_state',
    chatId,
    entries: library?.entries ?? [],
    lastPrompts: library?.lastPrompts ?? [],
    manual: library?.manual === true,
  }, chatOwner(chatId))
}

/**
 * The continuity block for this message.
 *
 * `messageText` is the ONLY thing the smart-trigger scan may look at: the
 * visible message text (plus, from the callers, the prompts the planner just
 * wrote for it). Never the character card, personality or lorebook — those
 * mention every name the card knows and would fire every trigger on every turn.
 *
 * Returns the visible entries as well, so callers can report what was hidden.
 */
async function scenePromptFor(
  chatId: string,
  messageText: string,
): Promise<{ text: string; hidden: string[]; categories: SceneCategoryConfig }> {
  const categories = await sceneCategories(chatId)
  if (!(await sceneEnabled(chatId))) return { text: '', hidden: [], categories }
  const library = await readSceneLibrary(chatId)
  if (!library) return { text: '', hidden: [], categories }
  const activation = activateSceneEntries({
    entries: library.entries,
    categories,
    text: messageText,
  })
  const hidden = library.entries
    .filter((entry) => entry.id && activation.hiddenIds.has(entry.id))
    .map((entry) => entry.name)
  const text = buildSceneLibraryPrompt(library.entries, library.lastPrompts, sceneLocked(library), {
    categories,
    hiddenIds: activation.hiddenIds,
  })
  return { text, hidden, categories }
}

async function scenePromptText(chatId: string, messageText = ''): Promise<string> {
  return (await scenePromptFor(chatId, messageText)).text
}

/**
 * Ask a cheap model call whether anything from these prompts should be remembered.
 *
 * Why a second call instead of parsing the prompts: a prompt contains both the
 * lasting and the momentary � "Amelia, blonde hair, green eyes, raising a hand" �
 * and only judgement separates them. The reviewer is told to keep what describes
 * how someone or somewhere *is* and drop what they are *doing*, to quote the
 * wording verbatim (so the next prompt reproduces the same tags), and to emit
 * nothing at all when the prompts hold nothing new.
 *
 * It returns candidates only. `harvestScene` merges them add-only, so an existing
 * entry can never be rewritten or removed by the model � the user keeps that
 * power, which is what stops one bad guess from poisoning the memory.
 */
async function reviewSceneLibrary(chatId: string, prompts: string[], owner: string): Promise<void> {
  if (!settings.sceneLibrary.review) return
  if (!(await sceneEnabled(chatId))) return
  const library = (await readSceneLibrary(chatId)) ?? { entries: [], lastPrompts: [], manual: false }
  if (sceneLocked(library)) return
  const clean = (prompts || []).map((p) => String(p ?? '').trim()).filter(Boolean)
  if (!clean.length) return

  const categories = await sceneCategories(chatId)
  const allowed = enabledSceneCategories(categories)
  const known = library.entries
    .filter((entry) => String(entry?.name ?? '').trim() && allowed.includes(entry.type))
    .map((entry) => {
      const parent = entry.parentId ? library.entries.find((candidate) => candidate.id === entry.parentId) : undefined
      return `${entry.type} | ${parent ? `${parent.name} > ` : ''}${entry.name}`
    })
    .join('\n')
  const categoriesPhrase = allowed.length ? allowed.join(', ') : 'none'

  const system = [
    'You are a continuity librarian for image prompts in a roleplay chat.',
    'You are given the image prompts the director just wrote and the entries already remembered.',
    'Your job: decide which visual details must stay identical in future images of the same',
    'character, place, outfit or object, and record them EXACTLY as worded in the prompts.',
    '',
    'Rules:',
    `- Only record these categories: ${categoriesPhrase}. Anything else is ignored.`,
    categories.flat ? '' : '- Outfits belong to a wearer: write "outfit | Character > Outfit name | wording" when the character is known.',
    '- Quote the prompt wording verbatim. Never paraphrase, reorder or "improve" it.',
    '  If the prompt said "Amelia, blonde hair, green eyes, 1girl", the entry says that.',
    '  If it said "Amelia is a tall woman with sun-bleached blonde hair and a scar over one eye", the entry says that.',
    '- Record only what describes how something IS: hair, eyes, body, skin, markings, missing or extra',
    '  limbs, permanent curses and conditions, architecture, layout, fixed furniture, a room\'s colours,',
    '  a garment\'s cut and material.',
    '- Do NOT record what something is DOING: poses, gestures, expressions, held items, damage that will',
    '  heal, lighting, camera angle, weather, mood. A raised hand is not part of an appearance.',
    '- A permanent condition IS part of the appearance even if it looks like an action or state:',
    '  a curse that always makes them levitate, a third arm, a mechanical leg, glowing eyes.',
    '- One entry per subject. Do not repeat a name that is already remembered, in any spelling or case,',
    '  and do not restate an existing entry with extra words — if a name is already listed, skip it.',
    '- Be conservative. Three good entries beat twelve noisy ones. If nothing qualifies, output nothing.',
    '',
    'Output format, and nothing else — one line per entry:',
    '<scene_library>',
    'type | Name | the exact wording used in the prompt',
    '</scene_library>',
    `type is one of: ${allowed.join(', ') || 'none'}.`,
  ].filter(Boolean).join('\n')

  const user = [
    known ? `ALREADY REMEMBERED (these names are taken — do not repeat them):\n${known}` : 'Nothing is remembered yet for this chat.',
    '',
    'THE IMAGE PROMPTS JUST WRITTEN:',
    ...clean.map((p, i) => `${i + 1}. ${p}`),
  ].join('\n')

  const reply = await askPlanner({ system, user, chatId, userId: owner })
  const text = String(reply.text ?? '').trim()
  if (!text) return
  // Reuse the same harvest path as a reply block: it strips the block, parses the
  // lines and merges add-only, so there is exactly one place entries can be born.
  const { added } = await harvestScene(chatId, text)
  if (added > 0) log(`scene review: remembered ${added} entr${added === 1 ? 'y' : 'ies'}`)
}

// ------------------------------------------------------------ planner ------

/** Providers that actually generate images. Used to reject text profiles. */
const IMAGE_PROVIDERS = new Set([
  'sdapi', 'civitai', 'comfyui', 'automatic1111', 'a1111', 'forge', 'novelai',
  'openai', 'dalle', 'gemini', 'google', 'stability', 'replicate', 'fal',
  'together', 'nano-banana', 'image', 'drawthings', 'swarmui', 'fooocus',
])

/**
 * How long a planner call may go unanswered.
 *
 * Deliberately generous: a cold local model can take a minute to load. It exists
 * so "calling planner" ends in a reported error rather than hanging the studio
 * forever with no way to tell whether anything was sent.
 */
const PLANNER_TIMEOUT_MS = 180_000

/** Cached planner option lists so the panel can render them without a round trip. */let plannerConnections: PlannerConnection[] = []
let plannerPresets: PlannerPreset[] = []
/** Why the preset list is empty, when it is empty for a reason worth showing. */
let plannerPresetsNote = ''

/**
 * The one place that talks to the planner LLM.
 *
 * Order matters: resolve connection → resolve preset → assemble → dispatch.
 * Any step may legitimately fail (deprecated host, no preset, no chat), and a
 * planner call must never be the reason an image fails to appear, so every
 * failure degrades to the plain `quiet` path with a note rather than throwing.
 */
async function runPlanner(input: {
  system: string
  user: string
  chatId: string | null
  userId: string
  /** The connection the planner should dispatch to, already resolved. */
  connectionId?: string
}): Promise<PlannerDispatch> {
  const plan = clampPlannerSettings(settings.planner)
  const connectionId = input.connectionId || plan.connectionId || undefined
  const parameters = plannerParameters(plan)

  /**
   * No preset selected in the extension: use the chat's OWN active preset.
   *
   * `host` mode used to mean "no preset at all", which sent the planner a bare
   * instruction with no character card, no world book and no history - nothing
   * like the prompt a roleplay turn would send. Passing a null preset makes
   * `dryRun` fall through to `resolveActivePresetId`, which is exactly the preset
   * the chat is using, so host mode assembles the real thing.
   */
  if (!input.chatId) {
    return {
      messages: composePlannerMessages(null, input.system, input.user),
      connectionId,
      parameters,
      via: 'host',
      presetId: null,
      note: 'No chat: the plain instruction was used.',
    }
  }

  const explicitPreset = plan.mode === 'host' ? null : plan.presetId || null
  try {
    const dry = (await spindle.generate.dryRun(
      {
        chatId: input.chatId,
        connectionId,
        // A null id means "whatever this chat is using" - the host resolves it.
        ...(explicitPreset ? { presetId: explicitPreset, forcePresetId: true } : {}),
        includeRequestMessages: true,
        // `normal`, not `quiet`: a quiet assembly skips the profile binding and
        // returns a thinner graph. A rolereplay-shaped request is what we want.
        generationType: 'normal',
        parameters,
      } as never,
      input.userId,
    )) as unknown as {
      request_messages?: Array<{ role?: string; content?: string }>
      messages?: Array<{ role?: string; content?: string }>
    }

    const assembledRaw = dry?.request_messages ?? dry?.messages ?? []
    const assembled = assembledRaw
      .map((message) => ({ role: String(message?.role ?? 'user'), content: String(message?.content ?? '') }))
      .filter((message) => message.content.trim())

    if (!assembled.length) throw new Error('the preset assembled no messages')

    return {
      messages: composePlannerMessages(assembled, input.system, input.user),
      connectionId,
      parameters,
      via: 'custom',
      presetId: plan.presetId,
    }
  } catch (err) {
    log(`warn: planner preset assembly failed: ${(err as Error)?.message ?? err}`)
    return {
      messages: composePlannerMessages(null, input.system, input.user),
      connectionId,
      parameters,
      via: 'host',
      presetId: null,
      note: `Preset could not be applied (${(err as Error)?.message ?? err}); the connection default was used.`,
    }
  }
}

/** Dispatch an already-assembled planner request and return its text. */
async function askPlannerDispatch(
  dispatch: PlannerDispatch,
  owner: string,
  signal?: AbortSignal,
): Promise<{ text: string; reasoning: string; via: PlannerDispatch['via']; presetId: string | null; note?: string }> {
  // Prefer the caller's signal. Without one, bound the call: a provider that
  // accepts the request and never answers would otherwise leave the studio on
  // "calling planner" with no error and no way to tell it apart from work.
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timeout = setTimeout(() => controller.abort(), PLANNER_TIMEOUT_MS)
  try {
    // EXPERIMENT: no signal passed, to test whether the abort wiring is what
    // wedges the bridge. Revert once the cause is known.
    const result = await spindle.generate.quiet({
      messages: dispatch.messages,
      connection_id: dispatch.connectionId,
      parameters: dispatch.parameters,
      userId: userFor(owner),
    } as never)
    const parts = readGenerationParts(result)
    return { text: parts.content, reasoning: parts.reasoning, via: dispatch.via, presetId: dispatch.presetId, note: dispatch.note }
  } catch (err) {
    /**
     * Some OpenAI-compatible relays answer `stream: false` with an SSE body
     * (`data: {...}\n\n`). The host's non-stream path then dies in
     * `JSON.parse` with "JSON Parse error: Unexpected identifier 'data'" and
     * the whole run fails even though the model did answer.
     *
     * When that exact error comes back, retry the same request through
     * `quietStream()`, which reads SSE properly and hands back the aggregated
     * content and reasoning. Anything else is rethrown unchanged.
     */
    if (!isSseJsonParseError(err)) throw err
    log(`planner: non-stream reply was SSE (${String((err as Error)?.message ?? err).slice(0, 80)}); retrying as a stream`)
    let content = ''
    let reasoning = ''
    try {
      for await (const chunk of spindle.generate.quietStream({
        messages: dispatch.messages,
        connection_id: dispatch.connectionId,
        parameters: dispatch.parameters,
        userId: userFor(owner),
      } as never)) {
        if (chunk.type === 'token') content += chunk.token
        else if (chunk.type === 'reasoning') reasoning += chunk.token
        else if (chunk.type === 'done') {
          if (chunk.content) content = chunk.content
          if (chunk.reasoning) reasoning = chunk.reasoning
        }
      }
    } catch (streamErr) {
      throw new Error(
        `${String((err as Error)?.message ?? err)} (stream retry also failed: ${String((streamErr as Error)?.message ?? streamErr).slice(0, 200)})`,
      )
    }
    return {
      text: content,
      reasoning,
      via: dispatch.via,
      presetId: dispatch.presetId,
      note: dispatch.note ? `${dispatch.note} (streamed: the relay ignored stream:false)` : 'Streamed: the relay ignored stream:false.',
    }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Dispatch a planner request and return its text. */
async function askPlanner(input: {
  system: string
  user: string
  chatId: string | null
  userId: string
  /** Aborts the planner call (Stop during planning). */
  signal?: AbortSignal
}): Promise<{ text: string; reasoning: string; via: PlannerDispatch['via']; presetId: string | null; note?: string }> {
  const dispatch = await runPlanner(input)
  return askPlannerDispatch(dispatch, input.userId, input.signal)
}

// ------------------------------------------------------- direct model call --

/**
 * One raw model call: task messages only, no roleplay context.
 *
 * `spindle.generate.raw` binds the connection (and its model) but assembles
 * nothing: no preset, no world book, no character card, no chat history. That
 * is what the AI replacement editor wants — a straight API call with the task
 * and the list, nothing else.
 *
 * Some relays answer `stream: false` with an SSE body; when that exact
 * JSON-parse error comes back the same request is retried through `rawStream`,
 * which reads SSE and returns the aggregated content.
 */
async function directModelCall(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  connectionId: string | undefined,
  parameters: Record<string, unknown>,
  model: string,
  userId?: string,
): Promise<string> {
  // `raw` reads the model from the REQUEST top level (unlike `quiet`, which
  // reads `parameters.model`): an empty top-level model reached the provider as
  // "" and the relay answered 400 "No … virtual model matched .". `model` is
  // therefore always the resolved connection model when the editor left it blank.
  const request = {
    type: 'raw',
    messages,
    connection_id: connectionId,
    parameters,
    ...(userId ? { userId } : {}),
    ...(model ? { model } : {}),
  } as never
  try {
    const result = await spindle.generate.raw(request)
    return readGenerationParts(result).content
  } catch (err) {
    if (!isSseJsonParseError(err)) throw err
    log(`editor: non-stream reply was SSE (${String((err as Error)?.message ?? err).slice(0, 80)}); retrying as a stream`)
    let content = ''
    for await (const chunk of spindle.generate.rawStream(request)) {
      if (chunk.type === 'token') content += chunk.token
      else if (chunk.type === 'done') {
        if (chunk.content) content = chunk.content
      }
    }
    return content
  }
}

/**
 * Resolve the connection the editor's direct call should use.
 *
 * `raw` needs an explicit connection id (there is no implicit default except
 * via the quiet path). When the user left "Active chat connection" the default
 * profile is used, so the call still works without configuration.
 */
async function resolveDirectConnectionId(preferred: string, userId: string): Promise<string | undefined> {
  if (preferred) return preferred
  try {
    const list = (await spindle.connections.list(userId)) as unknown as Array<Record<string, unknown>>
    const fallback = list.find((c) => c?.is_default === true) ?? list[0]
    const id = String(fallback?.id ?? '')
    return id || undefined
  } catch {
    return undefined
  }
}

/**
 * The model a direct call must name.
 *
 * `raw` does not fall back to the connection's model (unlike `quiet`): an empty
 * `model` reached the provider as an empty string and the relay rejected it
 * ("No enabled endpoint prefix or virtual model matched"). So when the editor
 * leaves the model blank the connection's own model is looked up and sent.
 */
async function resolveDirectModelId(connectionId: string | undefined, chosen: string, userId: string): Promise<string> {
  if (chosen) return chosen
  if (!connectionId) return ''
  try {
    const connection = (await spindle.connections.get(connectionId, userId)) as unknown as Record<string, unknown> | null
    return String(connection?.model ?? connection?.default_model ?? '')
  } catch {
    return ''
  }
}

/**
 * Run the AI editor request, possibly over several turns.
 *
 * A character with fifty captions cannot be reformatted in one answer: the
 * model truncates. Instead of hoping it fits, the loop asks the model to carry
 * on whenever its reply is incomplete (unbalanced JSON or parens) or says
 * "continue", appending a short "continue" user turn each time, up to
 * `maxTurns`. The returned `turns` holds every assistant reply so the editor
 * can parse the whole conversation (the last turn alone would be a fragment).
 */
async function askDirectModel(
  input: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
    maxTurns?: number
  },
  userId: string,
): Promise<{ text: string; turns: string[] }> {
  const settingsBlock = clampAiEditor(settings.aiEditor)
  const connectionId = await resolveDirectConnectionId(settingsBlock.connectionId, userId)
  const model = await resolveDirectModelId(connectionId, settingsBlock.model, userId)
  const parameters = directCallParameters({ ...settingsBlock, model })

  const conversation = input.messages.map((message) => ({ role: message.role, content: String(message.content ?? '') }))
  const turns: string[] = []
  const maxTurns = Math.max(1, Math.min(20, Math.round(Number(input.maxTurns ?? settingsBlock.maxTurns) || 8)))

  for (let turn = 0; turn < maxTurns; turn++) {
    const reply = await directModelCall(conversation, connectionId, parameters, model, userFor(userId))
    const text = String(reply ?? '').trim()
    turns.push(text)
    if (!text) break
    conversation.push({ role: 'assistant', content: text })
    if (!needsAnotherTurn(text)) break
    if (turn === maxTurns - 1) break
    conversation.push({ role: 'user', content: 'Continue exactly where you stopped. Output only the next part.' })
  }
  return { text: turns.join(''), turns }
}

/** Normalise the AI editor's settings block, tolerating an older stored shape. */
function clampAiEditor(input: unknown): {
  connectionId: string
  model: string
  temperature: number
  maxTokens: number
  maxTurns: number
} {
  const raw = (input ?? {}) as Record<string, unknown>
  const num = (value: unknown, fallback: number): number => {
    const n = Number(value)
    return Number.isFinite(n) ? n : fallback
  }
  return {
    connectionId: String(raw.connectionId ?? ''),
    model: String(raw.model ?? ''),
    temperature: Math.min(2, Math.max(0, num(raw.temperature, 0.3))),
    maxTokens: Math.max(0, Math.round(num(raw.maxTokens, 0))),
    maxTurns: Math.max(1, Math.round(num(raw.maxTurns, 8))),
  }
}

/** Refresh the cached connection/preset lists for the panel. */
async function refreshPlannerOptions(userId: string): Promise<void> {
  try {
    const connections = (await spindle.connections.list(userId)) as unknown as Array<Record<string, unknown>>
    const models = new Map<string, string[]>()
    const listModels = spindle.connections.getModels
    if (typeof listModels === 'function') {
      await Promise.all(
        connections.slice(0, 24).map(async (connection) => {
          const id = String(connection?.id ?? '')
          if (!id) return
          try {
            const rows = (await listModels.call(spindle.connections, id, userId)) as unknown as Array<Record<string, unknown>>
            models.set(id, modelIds(rows as never))
          } catch {
            // A provider that cannot enumerate models must not hide the connection.
            models.set(id, [])
          }
        }),
      )
    }
    plannerConnections = toPlannerConnections(connections as never, models)
  } catch (err) {
    log(`warn: planner connections unavailable: ${(err as Error)?.message ?? err}`)
    plannerConnections = []
  }

  try {
    const listed = (await spindle.presets.list({ limit: 200, userId })) as unknown as { data?: Array<Record<string, unknown>> }
    plannerPresets = toPlannerPresets((listed?.data ?? []) as never)
    plannerPresetsNote = ''
  } catch (err) {
    const message = String((err as Error)?.message ?? err)
    log(`warn: planner presets unavailable: ${message}`)
    plannerPresets = []
    // This used to be an empty catch, which rendered as "you have no presets".
    // In practice it is almost always the `presets` grant, which is privileged
    // and must be approved by hand, so say so instead of going quiet.
    plannerPresetsNote = /permission|denied|not granted/i.test(message)
      ? 'Presets permission is not approved. Enable it for this extension in Settings, then press Refresh.'
      : `Could not read presets: ${message}`
  }
}

// ------------------------------------------------------------ interceptor ---

spindle.registerInterceptor(async (messages, context) => {
  const ctx = (context ?? {}) as { chatId?: string; dryRun?: boolean; userId?: string }
  // The interceptor context always names the account being generated for: it is
  // the only user id an operator-scoped install gets before the panel speaks.
  if (ctx.userId) lastUserId = ctx.userId
  if (settings.insertType === 'disabled') return messages
  if (!settings.promptInjection?.enabled) return messages

  const chatId = ctx.chatId
  const characterId = chatId ? chatChars.get(chatId)?.characterId ?? null : null

  /**
   * The only text a smart trigger may look at: the visible roleplay messages
   * the model is about to receive — never the card, personality or lorebook,
   * which name everyone the card knows and would fire every trigger.
   */
  const messageText = sceneTriggerSource(...messages.map((message) => (
    typeof message?.content === 'string' ? message.content : ''
  )))

  // Macro mode injects nothing natively: the user placed a macro in the preset.
  if (settings.promptInjection.position === 'macro') {
    const sceneText = chatId ? await scenePromptText(chatId, messageText) : ''
    spindle.updateMacroValue?.('ikarus_image_prompt', buildInjectionText(characterId, sceneText))
    return messages
  }

  const sceneText = chatId ? await scenePromptText(chatId, messageText) : ''
  const text = buildInjectionText(characterId, sceneText)
  if (!text.trim()) return messages

  const role = settings.promptInjection.position === 'deep_user'
    ? 'user'
    : settings.promptInjection.position === 'deep_assistant'
      ? 'assistant'
      : 'system'

  // append_user: attach to the last user turn so the preset's collapse keeps it.
  if (settings.promptInjection.position === 'append_user') {
    const next = messages.slice()
    for (let i = next.length - 1; i >= 0; i--) {
      if (next[i].role === 'user') {
        const content = typeof next[i].content === 'string' ? next[i].content : ''
        next[i] = { ...next[i], content: `${content}\n\n${text}` } as (typeof next)[number]
        return next
      }
    }
    return [{ role: 'system', content: text } as typeof messages[number], ...messages]
  }

  // Depth counts back from the end of the history, like the original.
  const depth = Math.max(0, Number(settings.promptInjection.depth) || 0)
  const insertAt = Math.max(0, messages.length - depth)
  const injected = { role, content: text } as typeof messages[number]
  return {
    messages: [...messages.slice(0, insertAt), injected, ...messages.slice(insertAt)],
    breakdown: [{ messageIndex: insertAt, name: 'Image prompt instructions' }],
  }
}, 60)

// ------------------------------------------------------------ generation ----

interface GenerateOutcome {
  imageId: string | null
  imageUrl: string | null
  prompt: string
}

interface GeneratePersistence {
  chatId: string
  messageId: string
  charId: string | null
}

async function uploadImageWithRetry(
  dataUrl: string,
  originalFilename: string,
  chat: { id: string; character_id: string },
  userId: string,
): Promise<{ id?: string; url?: string }> {
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const uploaded = await spindle.images.uploadFromDataUrl(dataUrl, {
        originalFilename,
        owner_character_id: chat.character_id,
        owner_chat_id: chat.id,
        userId,
      })
      if (uploaded?.id || uploaded?.url) return uploaded
      throw new Error('image upload returned no id or URL')
    } catch (err) {
      lastError = err
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 500))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'image upload failed'))
}

function imageUrlFromId(imageId: unknown, imageUrl: unknown, mediaUrl?: unknown): string | null {
  const explicit = [imageUrl, mediaUrl].find((value) => typeof value === 'string' && value.trim())
  if (explicit) return String(explicit)
  const id = typeof imageId === 'string' ? imageId.trim() : ''
  return id ? `/api/v1/image-gen/results/${encodeURIComponent(id)}` : null
}

async function generateOneUnlocked(
  prompt: string,
  chat: { id: string; character_id: string },
  userId: string,
  /** The negative AFTER the pipeline ran, so filters and cleaners apply to it. */
  negative = negativeBase(),
  persist?: GeneratePersistence,
  cfg: Settings = settings,
): Promise<GenerateOutcome | null> {
  // Direct path: bypass the host entirely. See direct.ts for why — A1111/Forge
  // ignores the request-body model field, so the host pipeline can never switch
  // checkpoints and silently reuses whatever the user last loaded.
  const direct = cfg.direct
  const preset = direct?.enabled
    ? (direct.presets ?? []).find((item) => item.id === direct.activePresetId)
    : undefined

  if (direct?.enabled && !preset) {
    throw new Error('Direct generation is on but no preset is selected')
  }

  if (preset) {
    const result = await generateDirect({
      preset,
      prompt,
      negativePrompt: negative,
      // Resolution and rotation are global on purpose: one setting for every
      // preset instead of editing and re-saving a preset to change size.
      width: direct.width,
      height: direct.height,
      rotation: direct.masterRotation,
      userId,
    })
    // Persist through the host so the image still belongs to this chat: gallery,
    // viewer and ownership all key off the images table.
    const filename = `ikarus_${Date.now()}.${result.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`
  const uploaded = await uploadImageWithRetry(
      `data:${result.mimeType};base64,${result.base64}`,
      filename,
      chat,
      userId,
    )
    log(`direct: ${String(result.applied.sd_model_checkpoint ?? preset.model)} ${preset.width}x${preset.height} ` +
      `steps=${preset.steps} cfg=${preset.cfg} ${preset.sampler || 'default sampler'}`)
    return { imageId: uploaded?.id ?? null, imageUrl: uploaded?.url ?? null, prompt }
  }

  const imageGen = spindle.imageGen
  if (!imageGen?.generate) throw new Error('image generation is unavailable on this host')
  const upstream = cfg.imageConnectionId
    ? await imageGen.getConnection(cfg.imageConnectionId, userId)
    : (await imageGen.listConnections(userId)).find(c => c.is_default)
  if (upstream?.provider === 'custom_openai' && upstream.api_url && new URL(upstream.api_url).port === '5252')
    throw Error('Choose a real image connection in Auto Image. Ikarus Relay cannot be its own upstream.')

  const result = await imageGen.generate({
    prompt,
    negativePrompt: negative,
    connection_id: cfg.imageConnectionId || undefined,
    model: cfg.imageModel || undefined,
    // Keep the worker RPC compact. A 1024px PNG data URL can exceed Lumiverse's
    // provider-result transport limit; the host must persist it and return only
    // imageId/imageUrl to this extension.
    includeDataUrl: false,
    owner_character_id: chat.character_id,
    owner_chat_id: chat.id,
    userId,
  } as never)

    // The host persists the provider bytes and intentionally omits them from the
    // worker response to stay below the 1 MiB RPC limit. A missing id is a real
    // host persistence failure; do not try to move a giant base64 payload through
    // the extension boundary.
    const r = result as { imageId?: string; imageUrl?: string; mediaUrl?: string } | null
    if (!r) return null
    const url = imageUrlFromId(r.imageId, r.imageUrl, r.mediaUrl)
    if (!url) {
      log(`image provider returned no persisted imageId/URL for prompt: ${prompt.slice(0, 120)}`)
      return null
    }
    const outcome = { imageId: r.imageId ?? null, imageUrl: url, prompt }
    return outcome
}

/**
 * Serialize every image request made by this extension, regardless of entry path.
 *
 * `direct.ts` already serializes its own backend URL, but that does not cover
 * host `imageGen.generate()` calls or two different callers (auto-scan,
 * together-mode, and standalone) entering this function at the same time. The
 * provider can therefore receive request N+1 while N is still being persisted.
 * Keep the entire generate -> receive -> upload lifecycle exclusive.
 */
let imageGenerationTail: Promise<void> = Promise.resolve()

function withImageGenerationLock<T>(task: () => Promise<T>): Promise<T> {
  const run = imageGenerationTail.catch(() => undefined).then(task)
  imageGenerationTail = run.then(() => undefined, () => undefined)
  return run
}

function generateOne(
  prompt: string,
  chat: { id: string; character_id: string },
  userId: string,
  negative = negativeBase(),
  persist?: GeneratePersistence,
): Promise<GenerateOutcome | null> {
  return withImageGenerationLock(async () => {
    const outcome = await generateOneUnlocked(prompt, chat, userId, negative, persist)
    if (outcome?.imageUrl && persist) {
      await recordImage(persist.chatId, persist.messageId, outcome.imageUrl, prompt, persist.charId)
    }
    return outcome
  })
}

/**
 * Returns the processed prompt AND the processed negative. The negative used to
 * be dropped on the floor here, then re-added raw at generation time, so a filter
 * that strips or rewrites something in the negative never took effect.
 */
function pickPromptPair(matchPrompt: string, ctx: EngineContext): { prompt: string; negative: string } {
  const out = processPrompt(matchPrompt, negativeBase(), ctx)
  return { prompt: out.prompt, negative: out.negative }
}

/**
 * The negative a generation starts from: the **active preset's own negative
 * prefix**, then the global negative prefix, then the plain negative prompt.
 *
 * Every level is kept, and joined raw. A preset's negative is the model's house
 * list ("worst quality, lowres"), the global prefix is your general one, and the
 * negative prompt field holds the longer per-chat list; none may replace another.
 * The preset's own trailing-append `negative` is still added later, inside
 * `generateOne`, because it belongs to the request rather than to the prompt.
 */
function negativeBase(cfg = settings, extra = ''): string {
  const global = activePrefixes(cfg.prefixes)
  const preset = activeDirectPreset(cfg)
  return joinPrefixStack([preset?.negativeHead, global.negative, cfg.negativePrompt, extra])
}

/** The direct preset the next generation will use, for its prefix and suffix. */
function activeDirectPreset(cfg = settings): DirectPreset | null {
  const presets = cfg.direct?.presets ?? []
  if (!presets.length) return null
  const wanted = cfg.direct?.activePresetId
  return presets.find((entry) => entry.id === wanted) ?? presets[0] ?? null
}

function pickPrompt(matchPrompt: string, ctx: EngineContext): string {
  return pickPromptPair(matchPrompt, ctx).prompt
}

/**
 * Turn a message's pic tags into images. Behaviour mirrors the original: the
 * replacement rewrites the tag in place, inline leaves the text untouched and
 * attaches the image, new-message lets the host append it.
 */
async function processMessage(
  chatId: string,
  messageId: string,
  persist: boolean,
  userId: string,
): Promise<{ generated: number; failed: number; error?: string }> {
  const chat = await getChat(chatId, userId)
  if (!chat) return { generated: 0, failed: 0, error: 'chat not found' }

  const all = await spindle.chat.getMessages(chatId, { includeExtra: true })
  const message = all.find((m) => m.id === messageId)
  if (!message) return { generated: 0, failed: 0, error: 'message not found' }
  if (message.is_user) return { generated: 0, failed: 0 }

  chatChars.set(chatId, { characterId: chat.character_id, name: '' })
  const engine = engineContext(chatId, chat.character_id)

  let text = message.content
  if (settings.autoFixPicFormat) {
    const fixed = normalizePicPrompts(text)
    if (fixed !== text) {
      text = fixed
      if (persist) await spindle.chat.updateMessage(chatId, messageId, { content: fixed })
    }
  }

  // Scene blocks never reach the reader, and new entries are stored first.
  const harvested = await harvestScene(chatId, text)
  if (harvested.text !== text) {
    text = harvested.text
    if (persist) await spindle.chat.updateMessage(chatId, messageId, { content: text })
  }

  const matches = getImagePromptMatches(text, settings.promptInjection.regex).slice(0, Math.max(1, settings.maxPerMessage))
  if (matches.length === 0) return { generated: 0, failed: 0 }
  await recordScenePrompts(chatId, matches.map((m) => m.prompt))

  let generated = 0
  let failed = 0
  let out = text

  /**
   * Write the accumulated text now.
   *
   * Flushing after every image makes them appear one by one, but each
   * `updateMessage` makes the host re-render the bubble and scroll to the end of
   * the message. `settings.insertAllAtOnce` therefore skips the per-image flush
   * and writes once at the end, which keeps the reader's place.
   *
   * Writes are queued per message so two runs (a rescan plus a MESSAGE_SENT, or
   * two rescan clicks) cannot interleave and lose an image.
   */
  const persistNow = async (): Promise<void> => {
    if (!persist) return
    try {
      await enqueueWrite(chatId, messageId, out)
    } catch (err) {
      log(`rewrite FAILED for ${messageId}: ${String((err as Error)?.message ?? err)}`)
    }
  }

  for (const match of matches) {
    const picked = pickPromptPair(match.prompt, engine)
    const prompt = picked.prompt
    if (!prompt) continue
    try {
      const image = await generateOne(prompt, chat, userId, picked.negative, {
        chatId,
        messageId,
        charId: chat.character_id,
      })
      if (!image) {
        failed++
        continue
      }
      generated++
      const url = image.imageUrl ?? ''
      // The generation helper commits the gallery before releasing its global
      // generation lock. Do not perform a second metadata write here.
      if (url) {
        // recordImage already ran inside generateOne; keep this branch only for
        // the message rewrite below.
      }
      if (settings.insertType === 'new') {
        out = `${out}\n\n<img src="${escapeAttr(url)}">`
      } else {
        // replace and inline both swap the tag for the image: Lumiverse renders
        // message content as markdown, so there is no separate attachment layer
        // to hang an inline image on. Inline keeps the tag text when the swap
        // fails, which is the behaviour that matters.
        out = out.replace(match.full, `<img src="${escapeAttr(url)}">`)
      }
      // Publish this image immediately instead of waiting for the rest — unless
      // the user asked for one write per message, because every write makes the
      // host re-render the bubble and jump the reader to the end of the message.
      if (!settings.insertAllAtOnce) await persistNow()
      log(`image ${generated}/${matches.length} written into ${messageId}`)
    } catch (err) {
      failed++
      const message = String((err as Error)?.message ?? err)
      if (/too many requests|429/i.test(message)) {
        toast('warning', 'Image provider rate limit reached, stopping.', userId)
        break
      }
      log(`generation failed: ${message}`)
    }
  }

  // One last flush: covers autoClean stripping leftover tags, and the case where
  // nothing was generated but the text still changed (e.g. scene blocks removed).
  if (persist && out !== text) await persistNow()
  else if (persist) log(`rewrite skipped for ${messageId}: out === text (generated=${generated})`)
  if (persist && settings.autoClean) {
    const cleaned = stripPicTags(out, settings.promptInjection.regex)
    if (cleaned !== out) {
      out = cleaned
      await persistNow()
    }
  }

  return { generated, failed }
}

function escapeAttr(value: string): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

/**
 * Serialise message writes.
 *
 * Progressive injection issues one write per image. Two runs touching the same
 * message (a rescan plus a MESSAGE_SENT, or a double click) would otherwise
 * interleave and the slower write would drop the faster one's images. Each key
 * has its own promise chain; failures do not poison the chain.
 */
const writeChains = new Map<string, Promise<void>>()

function enqueueWrite(chatId: string, messageId: string, content: string): Promise<void> {
  const key = `${chatId}:${messageId}`
  const previous = writeChains.get(key) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(() => spindle.chat.updateMessage(chatId, messageId, { content }))
    .then(() => undefined)
  writeChains.set(key, next)
  // Drop the entry once it settles and is still the tail, so the map cannot grow.
  void next.finally(() => {
    if (writeChains.get(key) === next) writeChains.delete(key)
  })
  return next
}

// -------------------------------------------------------------- lifecycle ---

spindle.on('MESSAGE_SENT', guarded('MESSAGE_SENT', async (raw: unknown, userId?: string) => {
  const payload = raw as { chatId?: string; message?: { id: string; is_user: boolean } }
  if (!payload?.chatId || !payload.message || payload.message.is_user) return
  if (settings.insertType === 'disabled') return
  const chatId = payload.chatId
  const messageId = payload.message.id
  const owner = userId ?? lastUserId ?? ''
  if (!owner) return

  rememberUser(chatId, owner)
  await getChat(chatId)

  try {
    const result = await processMessage(chatId, messageId, true, owner)
    if (result.generated > 0) toast('success', `${result.generated} image(s) generated`, owner)
    else if (result.error) log(`message processing failed: ${result.error}`)
    else log(`no image for ${messageId}: no pic match, bad connection, or insertType disabled`)
  } catch (err) {
    log(`MESSAGE_SENT handler failed: ${String(err)}`)
    toast('error', `Image generation failed: ${String((err as Error)?.message ?? err)}`, owner)
  }
}))

/**
 * Auto-scan for finished replies.
 *
 * `MESSAGE_SENT` is the wrong signal on this host: generate.service stages the
 * assistant message **empty** before streaming (that emits MESSAGE_SENT), then
 * fills it in with `updateMessage` (which emits MESSAGE_EDITED). By the time the
 * tags exist the MESSAGE_SENT handler has long since found an empty string. That
 * is why "together" mode only ever worked after pressing Rescan.
 *
 * So the trigger is a content change: MESSAGE_EDITED with pic tags in it, or the
 * generation completing. Both funnel into one debounced sweep, which dedupes on
 * the exact text so our own rewrites cannot retrigger it.
 */
const AUTO_SCAN_MIN_LENGTH = 8
interface AutoScanTarget {
  chatId: string
  messageId: string
  content: string
}

/** Last text we already handled, so a rewrite loop is impossible. */
const scannedText = new Map<string, string>()
/** Messages currently generating, to collapse MESSAGE_EDITED + GENERATION_ENDED. */
const autoScanBusy = new Set<string>()
/** Pending debounce timers keyed by message. */
const autoScanTimers = new Map<string, ReturnType<typeof setTimeout>>()

function autoScanKey(chatId: string, messageId: string): string {
  return `${chatId}:${messageId}`
}

async function considerAutoScan(chatId: string, messageId: string, owner: string): Promise<void> {
  if (settings.insertType === 'disabled') return
  if (!settings.promptInjection?.enabled) return

  const key = autoScanKey(chatId, messageId)
  if (autoScanBusy.has(key)) return

  // Clear any pending debounce: the newest edit wins.
  const pending = autoScanTimers.get(key)
  if (pending) clearTimeout(pending)
  autoScanTimers.set(
    key,
    setTimeout(() => {
      autoScanTimers.delete(key)
      void runAutoScan(key, chatId, messageId, owner)
    }, 1200),
  )
}

async function runAutoScan(key: string, chatId: string, messageId: string, owner: string): Promise<void> {
  if (autoScanBusy.has(key)) return
  autoScanBusy.add(key)
  try {
    const target = await readAutoScanTarget(chatId, messageId)
    if (!target) return
    if (!target.content.trim() || target.content.trim().length < AUTO_SCAN_MIN_LENGTH) return

    const matches = getImagePromptMatches(target.content, settings.promptInjection.regex)
      .slice(0, Math.max(1, settings.maxPerMessage))

    // Nothing to do: remember the text so we do not re-read it on every edit.
    if (matches.length === 0) {
      scannedText.set(key, target.content)
      return
    }

    // Already handled this exact text (e.g. our own image rewrite echoed back).
    if (scannedText.get(key) === target.content) return
    scannedText.set(key, target.content)

    log(`auto-scan ${messageId}: ${matches.length} tag(s) in a finished reply`)
    const result = await processMessage(chatId, messageId, true, owner)
    if (result.generated > 0) {
      toast('success', `${result.generated} image(s) generated`, owner)
      // Our own rewrite changed the text; record it so it cannot retrigger.
      const after = await readAutoScanTarget(chatId, messageId)
      if (after) scannedText.set(key, after.content)
    } else if (result.error) {
      log(`auto-scan failed for ${messageId}: ${result.error}`)
    }
  } catch (err) {
    log(`auto-scan failed: ${String((err as Error)?.message ?? err)}`)
  } finally {
    autoScanBusy.delete(key)
  }
}

// ------------------------------------------------------- auto standalone ----
//
// Standalone's automatic pass. Two lessons are baked in here:
//
//  1. `MESSAGE_SENT` is the wrong signal (see the note above): it fires while the
//     assistant message is still empty, so a planner reading the chat finds
//     nothing. The reply only becomes readable on MESSAGE_EDITED and
//     GENERATION_ENDED — the same pair that made `together` mode work.
//  2. It must run in the *backend*. The frontend's copy of the event is not
//     reliably delivered, and the backend already owns the chat, the planner and
//     the gallery, so a trigger there needs no round trip.

/** Last text auto-standalone already handled, so the same reply runs once. */
const standaloneHandled = new Map<string, string>()
/** Chats with a run in flight, so a fast edit + generation-ended cannot double up. */
const standaloneAutoBusy = new Set<string>()
const standaloneAutoTimers = new Map<string, ReturnType<typeof setTimeout>>()
let standaloneAutoSeq = 0

/**
 * The run in progress, if any. Exactly one, process-wide.
 *
 * This used to be frontend state. Consequences, all three reported by the user:
 * closing the studio lost "Generating 3 / 7" and showed "Ready" while a batch was
 * still spending credits; Stop only invalidated a frontend `runId`, so the
 * backend loop carried on and sent images 6 and 7; and because nothing backend-side
 * remembered a run was active, a second trigger could start a parallel batch �
 * the duplicate images.
 *
 * Keeping it here fixes all three by construction: progress is a fact the backend
 * publishes, Stop flips a flag the loop reads between images, and "one at a time"
 * is enforced where the loop actually runs.
 */
let activeJob: StandaloneJob | null = null
/** Who to address job messages to; the job record itself stays serialisable. */
let activeJobOwner: string | null = null
/** Set by `standalone_stop`; the generation loop checks it before every image. */
let jobStopRequested = false
/** Aborts the in-flight planner call, so Stop acts during planning too. */
let jobPlannerController: AbortController | null = null
let jobSeq = 0
/** Publish the job to every open surface for this chat (panel, studio, viewer). */
function echoJob(chatId?: string | null): void {
  const job = activeJob && (!chatId || activeJob.chatId === chatId) ? { ...activeJob } : null
  send({ type: 'standalone_job', chatId: chatId ?? activeJob?.chatId ?? null, job }, activeJobOwner)
}

function startJob(chatId: string, origin: 'auto' | 'manual', total: number, owner: string): StandaloneJob {
  jobStopRequested = false
  activeJobOwner = owner
  activeJob = {
    id: `job-${++jobSeq}`,
    chatId,
    phase: 'planning',
    done: 0,
    total: Math.max(0, total),
    status: origin === 'auto' ? 'Reading the new story beat�' : 'Reading story context�',
    origin,
    startedAt: Date.now(),
    generated: 0,
  }
  echoJob(chatId)
  return activeJob
}

/** Move the job to a new phase and republish it; the message carries both. */
function jobProgress(
  phase: StandaloneJob['phase'],
  done: number,
  total: number,
  status: string,
  current?: string,
): void {
  if (!activeJob) return
  activeJob.phase = phase
  activeJob.done = done
  activeJob.total = total
  activeJob.status = status
  activeJob.current = current
  send({
    type: 'standalone_progress',
    requestId: activeJob.id,
    phase,
    done,
    total,
    message: current,
    job: { ...activeJob },
  }, activeJobOwner)
}

function finishJob(phase: 'done' | 'stopped' | 'error', status: string, error?: string): void {
  if (!activeJob) return
  activeJob.phase = phase
  activeJob.status = status
  activeJob.error = error
  activeJob.endedAt = Date.now()
  activeJob.current = undefined
  const job = { ...activeJob }
  // A terminal job stays in memory long enough for a surface that opens right
  // after it to render the outcome, then is cleared on the next start.
  activeJob = null
  jobStopRequested = false
  jobPlannerController = null
  send({ type: 'standalone_job', chatId: job.chatId, job }, activeJobOwner)
  activeJobOwner = null
}

/**
 * True when automatic standalone generation is switched on.
 *
 * Deliberately does NOT require `standalone.enabled`: that flag is a legacy
 * carry-over from the SillyTavern port with no control anywhere in the UI, so it
 * is always false — gating on it meant auto-generation could never fire no
 * matter what the user ticked. The Auto checkbox IS the switch.
 */
function standaloneAutoEnabled(): boolean {
  return Boolean(settings.standalone?.autoGenerate)
}

/**
 * Queue an automatic standalone run for a finished reply.
 *
 * Debounced per chat because a single completion can fire both MESSAGE_EDITED
 * (per chunk) and GENERATION_ENDED; the newest call wins.
 */
async function considerAutoStandalone(chatId: string, messageId: string, owner: string): Promise<void> {
  if (!standaloneAutoEnabled()) return

  const key = autoScanKey(chatId, messageId)
  if (standaloneAutoBusy.has(key)) return

  const pending = standaloneAutoTimers.get(key)
  if (pending) clearTimeout(pending)
  standaloneAutoTimers.set(
    key,
    setTimeout(() => {
      standaloneAutoTimers.delete(key)
      void runAutoStandalone(key, chatId, messageId, owner)
    }, 1500),
  )
}

async function runAutoStandalone(key: string, chatId: string, messageId: string, owner: string): Promise<void> {
  if (standaloneAutoBusy.has(key)) return
  standaloneAutoBusy.add(key)
  try {
    const target = await readAutoScanTarget(chatId, messageId)
    if (!target) return
    const text = target.content.trim()
    if (text.length < AUTO_SCAN_MIN_LENGTH) return

    // Only act when this reply actually changed: an image rewrite of our own, or
    // a second edit, must not queue another batch.
    if (standaloneHandled.get(key) === text) return

    const chat = await getChat(chatId, owner)
    if (!chat) return

    // Mark before generating: generation can take minutes, and a mid-run edit
    // would otherwise start a second batch against the same reply.
    standaloneHandled.set(key, text)

    await runStandaloneJob({
      chatId,
      chat,
      request: '',
      auto: true,
      owner,
      requestId: `auto-${++standaloneAutoSeq}`,
    })
  } catch (err) {
    log(`auto-standalone failed: ${String((err as Error)?.message ?? err)}`)
  } finally {
    standaloneAutoBusy.delete(key)
  }
}

/**
 * The one place a standalone batch actually runs.
 *
 * Both the manual studio button and the automatic per-reply pass come through
 * here, so they cannot drift apart in progress reporting, cancellation or the
 * scene review. The run owns no UI: every state change is published, and whichever
 * surfaces are open render from it.
 */
async function runStandaloneJob(input: {
  chatId: string
  chat: { id: string; character_id: string }
  request: string
  auto: boolean
  owner: string
  requestId: string
  /** Prompts the frontend already planned, if any. */
  prompts?: string[]
}): Promise<void> {
  const { chatId, chat, owner, requestId, auto } = input
  const count = clampImageCount(settings.standalone.imageCount)

  if (activeJob) {
    throw new Error(`A run is already in progress for chat ${activeJob.chatId}`)
  }
  startJob(chatId, auto ? 'auto' : 'manual', count, owner)

  /**
   * Clear the previous raw reply before anything else happens.
   *
   * The saved output describes one run, not a log. Wiping here means the file can
   * never hold an older chat's content, and "open last raw output" is always the
   * most recent request even if planning fails and nothing is written.
   */
  if (settings.standalone.saveRawOutput) {
    void deleteOwnFile(RAW_OUTPUT_FILE)
  }
  // Captured before any await: the scene review must file into the chat the run
  // started in, even if the user switches chats mid-batch.
  const sceneChat = chatId
  /**
   * Visible conversation text for the smart-trigger scan.
   *
   * Standalone plans from the chat's own messages, so this is exactly what the
   * model will read — never the character card, even when the card is included
   * in the planner context.
   */
  let sceneScanText = ''
  let generated = 0
  // Set once a terminal state has been published, so the `finally` below cannot
  // overwrite a real outcome (or emit a second one).
  let settled = false
  const settle = (phase: 'done' | 'stopped' | 'error', status: string, error?: string): void => {
    if (settled) return
    settled = true
    finishJob(phase, status, error)
  }

  try {
    let prompts = (input.prompts ?? []).filter((entry) => typeof entry === 'string' && entry.trim())

    /**
     * Trace through the job status line.
     *
     * Defined at function scope, not inside the planning branch: it is also used
     * after planning (recording prompts, generating images), and leaving it in the
     * block made every later call throw "trace is not defined" - which aborted the
     * run before any image request was made.
     */
    const trace = (step: string, done = 0): void => {
      log(`step: ${step}`)
      jobProgress('planning', done, count, `Step: ${step}`)
    }

    if (!prompts.length) {
      trace('begin')
      trace('reading messages')

      const messages = await spindle.chat.getMessages(chatId, { includeExtra: false })
      sceneScanText = sceneTriggerSource(...messages.map((message) => message.content))
      trace(`messages ${messages.length}`)
      const character = await spindle.characters.get(chat.character_id, userFor(owner)).catch(() => null)
      const card = character as unknown as Record<string, unknown> | null
      trace(`card ${card ? String(card.name ?? '?') : 'none'}`)

      const context = buildStandaloneContext({
        messages: messages.map((m) => ({ content: String(m.content ?? ''), is_user: m.is_user })),
        contextSize: settings.standalone.contextSize,
        characterCard: card
          ? {
              name: (card.name as string) ?? null,
              description: (card.description as string) ?? null,
              personality: (card.personality as string) ?? null,
              scenario: (card.scenario as string) ?? null,
              system_prompt: (card.system_prompt as string) ?? null,
              first_mes: (card.first_mes as string) ?? null,
            }
          : null,
        includeCharacterCard: settings.standalone.includeCharacterCard,
        includeFirstMessage: settings.standalone.includeFirstMessage,
      })

      // The library is read fresh for this call: the previous turn's additions,
      // made by the review below, are only useful if they reach the next prompt.
      trace('reading scene library')
      const scene = await scenePromptFor(sceneChat, sceneScanText)
      const sceneText = scene.text
      if (scene.hidden.length) {
        trace(`scene ${sceneText.length} chars, ${scene.hidden.length} hidden by triggers`)
      } else {
        trace(`scene ${sceneText.length} chars`)
      }
      // The same substitution the roleplay interceptor does: {CharacterPersonalised-prompt}
      // becomes the active character prompt and {SceneCharacterLibrary} the scene
      // list. Standalone used to pass the raw template through, so the model saw
      // the literal placeholder instead of the character's own prompt.
      const injection = buildInjectionText(chat.character_id, sceneText)
      const system = buildStandaloneSystemPrompt(injection, settings, count)
      const user = buildStandaloneUserPrompt(input.request, context, count, auto)
      trace(`prompts built ${system.length}/${user.length}`)

      /**
       * Name the preset that is actually in force.
       *
       * "The prompt never changes when I switch preset" is unanswerable without
       * this: the extension keeps its own prompt presets AND appends them after a
       * Loom preset, so a reader cannot tell which text reached the model. The
       * name, the character count and a fingerprint of the first lines make a
       * switch either visibly true or visibly not.
       */
      const activePreset = (settings.presets ?? []).find((entry) => entry.id === settings.activePresetId)
      const probe = system.replace(/\s+/g, ' ').trim()
      let fingerprint = 0
      for (let i = 0; i < probe.length; i++) fingerprint = (fingerprint * 31 + probe.charCodeAt(i)) % 2147483647
      trace(`preset ${activePreset ? activePreset.name : 'Default'} #${fingerprint.toString(36)}`)

      jobPlannerController = new AbortController()
      trace('calling planner')
      // Split the two awaits so a stall distinguishes preset assembly from the
      // provider call. `dryRun` can hang on its own; knowing which is which is
      // the difference between fixing the planner and fixing the model request.
      const dispatch = await runPlanner({ system, user, chatId, userId: owner })
      trace(`assembled via ${dispatch.via}${dispatch.note ? ' (note)' : ''}`)

      /**
       * Record the request shape BEFORE dispatching it.
       *
       * The whole point of using the host assembly is that it *is* the roleplay
       * request, so the counts matter: how many messages, which roles, how much
       * text. "1 msg (user:1)" means the assembly degraded and the preset is not
       * being used - the exact failure this replaced. It sat after the dispatch
       * before, so it could never describe the request that actually went out.
       */
      const roles = dispatch.messages.reduce<Record<string, number>>((acc, m) => {
        acc[m.role] = (acc[m.role] ?? 0) + 1
        return acc
      }, {})
      const totalChars = dispatch.messages.reduce((sum, m) => sum + String(m.content ?? '').length, 0)
      const shape =
        `${dispatch.messages.length} msg ` +
        `(${Object.entries(roles).map(([r, n]) => `${r}:${n}`).join(' ') || 'none'}), ` +
        `${totalChars} ch`
      log(`planner request: ${shape} via ${dispatch.via}`)
      // Also published, because the host console is not visible to the user.
      jobProgress('planning', 0, count, `Assembled ${shape}`)

      trace(`dispatching to ${dispatch.connectionId ?? 'connection default'}`)
      const planned = await askPlannerDispatch(dispatch, owner, jobPlannerController.signal)
      jobPlannerController = null
      trace(`planner returned ${String(planned.text ?? '').length} chars`)

      /**
       * Keep the raw reply when the user asked for it.
       *
       * Written before any parsing, so it is what the model actually said -
       * including reasoning delimiters, malformed tags and all. This is the only
       * way to tell "the model ignored the format" from "the parser dropped it",
       * and it is opt-in because it is the user's chat content.
       */
      if (settings.standalone.saveRawOutput) {
        void writeOwnText(
          RAW_OUTPUT_FILE,
          JSON.stringify(
            {
              savedAt: new Date().toISOString(),
              chatId: sceneChat,
              preset: (settings.presets ?? []).find((entry) => entry.id === settings.activePresetId)?.name ?? '(chat default)',
              via: dispatch.via,
              requestMessages: dispatch.messages.length,
              requestChars: dispatch.messages.reduce((sum, m) => sum + String(m.content ?? '').length, 0),
              replyChars: String(planned.text ?? '').length,
              reply: String(planned.text ?? ''),
              reasoning: String(planned.reasoning ?? ''),
              note: planned.note,
            },
            null,
            2,
          ),
        )
      }
      if (jobStopRequested) {
        settle('stopped', 'Stopped while planning.', undefined)
        send({ type: 'standalone_result', requestId, generated: 0, exitStopped: true }, owner)
        return
      }

      trace('harvesting scene blocks')
      trace('harvest: checking scene enabled')
      const enabledNow = await sceneEnabled(sceneChat)
      trace(`harvest: enabled=${enabledNow}`)
      const harvested = await harvestScene(sceneChat, planned.text ?? '')
      trace(`harvested added=${harvested.added}`)
      const matches = getImagePromptMatches(normalizePicPrompts(harvested.text), settings.promptInjection.regex)
      trace(`matches ${matches.length}`)
      /**
       * Structured replies only.
       *
       * A model told to answer with `[pic prompt="�"]` sometimes answers in
       * JSON instead (`{"prompts": [...]}`, `{"images":[{"caption":"�"}]}`, a
       * bare array, �). The regex cannot see those, so the JSON shapes are
       * understood too.
       *
       * There used to be a final fallback that treated any plain line of the
       * reply as an image prompt. That turned a planner which had answered with
       * prose (or a story continuation) into ten images generated from random
       * sentences of narration. An answer without tags or JSON is not a prompt
       * list, and is now reported as such below instead of being guessed at.
       */
      if (!matches.length) {
        const jsonPrompts = extractJsonPrompts(harvested.text)
        if (jsonPrompts.length) {
          log(`standalone ${requestId}: no [pic] tags; read ${jsonPrompts.length} prompt(s) from JSON`)
          prompts = limitPrompts(jsonPrompts, count).kept.map((line) => line)
          trace(`json ${prompts.length} prompt(s)`)
        }
      }
      if (!matches.length && !prompts.length) {
        // Say why: a planner reply that holds no `[pic prompt="�"]` and the regex
        // used to look for one are both needed to tell "model ignored the format"
        // apart from "the pattern is wrong".
        log(`standalone ${requestId}: no prompts. raw=${JSON.stringify(String(planned.text ?? '').slice(0, 300))}`)
        log(`standalone ${requestId}: regex=${JSON.stringify(settings.promptInjection.regex)}`)
        log(`standalone ${requestId}: planner returned no prompts`)
        settle('done', 'The planner returned no image prompts.')
        // The raw reply is included while diagnosing: "no prompts" alone cannot
        // distinguish an empty answer, a timeout, and a model that ignored the
        // bracket format.
        const raw = String(planned.text ?? '').trim()
        send(
          {
            type: 'standalone_result',
            requestId,
            generated: 0,
            exitStopped: false,
            error: raw
              ? `The assistant returned no image prompts. Reply began: ${JSON.stringify(raw.slice(0, 160))}`
              : 'The assistant returned an empty reply.',
          },
          owner,
        )
        return
      }
      // Only overwrite with regex matches when there are some; the JSON path
      // above may already have supplied prompts.
      const limited = limitPrompts(matches, count)
      if (limited.kept.length) prompts = limited.kept.map((match) => match.prompt)
    }

    const { kept, returned, limited } = limitPrompts(prompts, count)
    if (limited) log(`standalone: limited ${returned} prompts to ${kept.length}`)

    // What the model actually wrote, recorded for continuity of wording. This is
    // the raw prompt text, exactly as used � that is what makes the next turn
    // describe the same character the same way.
    trace(`recording scene prompts (${kept.length})`)
    await recordScenePrompts(sceneChat, kept)
    trace('scene prompts recorded')

    const generatedNow = await generatePlanned(
      chatId,
      chat,
      kept,
      owner,
      (phase, done, total, message) => jobProgress(
        'generating',
        done,
        total,
        // The image being worked on is done+1: "Generating 1 / 7" while the first
        // is in flight, which is what the counter is read as. Showing "0 / 7"
        // looked like nothing had started.
        `Generating ${Math.min(done + 1, total)} / ${total}`,
        message,
      ),
      () => jobStopRequested,
    )
    generated = generatedNow
    // A stop means the loop broke early: say "stopped", not "done 3 of 7".
    await pushGalleryTo(chatId, owner)
    const stopped = jobStopRequested
    settle(stopped ? 'stopped' : 'done', stopped
      ? `Stopped after ${generated} image(s).`
      : `${generated} image(s) added to this chat.`)
    send({ type: 'standalone_result', requestId, generated, exitStopped: stopped }, owner)
    if (generated > 0) toast('success', `${generated} gallery image(s) added`, owner)

    // The review is fire-and-forget so a slow model cannot hold the run open, and
    // it never blocks the images the user is waiting for.
    void reviewSceneLibrary(sceneChat, kept, owner).catch((err) =>
      log(`scene review failed: ${String((err as Error)?.message ?? err)}`),
    )
  } catch (err) {
    const message = String((err as Error)?.message ?? err)
    const aborted = jobStopRequested || /abort/i.test(message)
    log(`standalone ${requestId} failed: ${message}`)
    /**
     * Leave the failure where "Open last raw output" can show it.
     *
     * The saved file is cleared at the start of every run, so a failed run used
     * to leave nothing behind and the viewer said "no raw output saved yet"
     * exactly when it was most needed. The error is stored as a record with an
     * `error` field so the viewer can show why the run failed instead of only
     * that it did.
     */
    if (settings.standalone.saveRawOutput && !aborted) {
      void writeOwnText(
        RAW_OUTPUT_FILE,
        JSON.stringify(
          {
            savedAt: new Date().toISOString(),
            chatId: sceneChat,
            preset: (settings.presets ?? []).find((entry) => entry.id === settings.activePresetId)?.name ?? '(chat default)',
            via: 'error',
            requestMessages: 0,
            requestChars: 0,
            replyChars: 0,
            reply: '',
            reasoning: '',
            error: message,
          },
          null,
          2,
        ),
      )
    }
    settle(aborted ? 'stopped' : 'error', aborted ? 'Stopped.' : `Error: ${message}`, aborted ? undefined : message)
    send(
      { type: 'standalone_result', requestId, generated, exitStopped: aborted, error: aborted ? undefined : message },
      owner,
    )
  } finally {
    // Belt and braces. Every path above settles its own job, but a throw between
    // `startJob` and the `try` (or inside the catch) would otherwise leave
    // `activeJob` set forever, and that single leak blocks every future run:
    // the panel reads "working", Generate does nothing, Stop cannot clear it.
    if (!settled) {
      settle('error', 'The run ended unexpectedly.')
      log(`standalone ${requestId}: exited without settling, job cleared`)
    }
  }
}

/** Read a message's current active-swipe text, tolerating a missing user id. */
async function readAutoScanTarget(chatId: string, messageId: string): Promise<AutoScanTarget | null> {
  try {    const messages = await spindle.chat.getMessages(chatId, { includeExtra: true })
    const message = messages.find((m) => m.id === messageId)
    if (!message || message.is_user) return null
    return { chatId, messageId, content: String(message.content ?? '') }
  } catch {
    return null
  }
}

spindle.on('MESSAGE_EDITED', guarded('MESSAGE_EDITED', async (raw: unknown, userId?: string) => {
  const payload = raw as { chatId?: string; message?: { id: string; is_user: boolean; content?: string } }
  const chatId = payload?.chatId
  const messageId = payload?.message?.id
  if (!chatId || !messageId) return
  if (payload.message?.is_user) return
  const owner = userId ?? lastUserId ?? ''
  if (!owner) return
  rememberUser(chatId, owner)
  await considerAutoScan(chatId, messageId, owner)
  await considerAutoStandalone(chatId, messageId, owner)
}))

spindle.on('GENERATION_ENDED', guarded('GENERATION_ENDED', async (raw: unknown, userId?: string) => {
  const payload = raw as { chatId?: string; messageId?: string; error?: string }
  if (!payload?.chatId || !payload.messageId) return
  if (payload.error) return
  const owner = userId ?? lastUserId ?? ''
  if (!owner) return
  rememberUser(payload.chatId, owner)
  await considerAutoScan(payload.chatId, payload.messageId, owner)
  await considerAutoStandalone(payload.chatId, payload.messageId, owner)
}))

spindle.on('GENERATION_STOPPED', async (raw: unknown, userId?: string) => {
  const payload = raw as { chatId?: string }
  void payload
  void userId
  // A stopped generation still leaves a partial reply that may carry tags. The
  // MESSAGE_EDITED path covers it, so nothing is needed here beyond clearing the
  // busy flag on the next edit.
})

spindle.on('CHAT_SWITCHED', guarded('CHAT_SWITCHED', async (raw: unknown, userId) => {
  const payload = raw as { chatId?: string | null }
  const chatId = payload?.chatId ?? null
  if (!chatId) return
  const owner = userId ?? lastUserId
  if (!owner) return
  // Remember the switch so any state echo built later carries the new chat and
  // therefore the new card, instead of reporting the previous one.
  lastChatId = chatId
  rememberUser(chatId, owner)
  await getChat(chatId)
}))

// ---------------------------------------------------------------- bridge ----

async function buildState(chatId: string | null): Promise<BackendState> {
  let characterId: string | null = null
  let charName: string | null = null
  let gallery: Awaited<ReturnType<typeof readGallery>> = []

  if (chatId) {
    const chat = await getChat(chatId)
    if (chat) {
      characterId = chat.character_id
      gallery = readGallery(chat)
      const character = await spindle.characters.get(chat.character_id, userFor()).catch(() => null)
      charName = character?.name ?? null
    }
  }

  let connections: BackendState['imageConnections'] = []
  try {
    // Image connections live in their own table, NOT in `connections` (which is
    // the text/LLM profile list). Using the text list is why "Myhub" — an AI
    // connection with no image provider — appeared in the image picker.
    const imageApi = spindle.imageGen
    if (imageApi?.listConnections) {
      const list = await imageApi.listConnections(userFor())
      connections = (list ?? []).map((c) => ({
        id: String(c.id ?? ''),
        name: String(c.name ?? c.id ?? ''),
        provider: String((c as { provider?: string }).provider ?? ''),
        model: String((c as { model?: string }).model ?? ''),
        models: [] as string[],
      }))
    } else {
      // Fallback for older hosts: filter the generic list to image providers so
      // a text profile can never be selected as an image connection.
      const list = await spindle.connections.list(userFor())
      connections = (list ?? [])
        .filter((c) => IMAGE_PROVIDERS.has(String(c.provider ?? '').toLowerCase()))
        .map((c) => ({ id: c.id, name: c.name, provider: c.provider, model: c.model, models: [] as string[] }))
    }

    // Enumerate each connection's models so the panel can offer a picker instead
    // of asking the user to type a model name from memory. Best effort per
    // connection: a provider that cannot list models keeps an empty list and the
    // panel falls back to the connection default.
    const modelApi = spindle.imageGen as unknown as {
      getModels?: (id: string, userId?: string) => Promise<Array<{ id: string; label?: string }>>
    }
    if (typeof modelApi?.getModels === 'function') {
      await Promise.all(
        connections.slice(0, 24).map(async (connection) => {
          if (!connection.id) return
          try {
            const rows = await modelApi.getModels!(connection.id, userFor())
            const ids = modelIds((rows ?? []) as never)
            connection.models = ids
          } catch {
            connection.models = []
          }
        }),
      )
    }
  } catch (err) {
    log(`warn: image connections unavailable: ${(err as Error)?.message ?? err}`)
    connections = []
  }

  // Planner lists are refreshed on demand; ship whatever is cached so the panel
  // can render its selects immediately after a reload.
  if (!plannerConnections.length || !plannerPresets.length) {
    await refreshPlannerOptions(userFor() ?? '')
  }

  return {
    settings,
    chatId,
    charId: characterId,
    charName,
    imageConnections: connections,
    textConnections: plannerConnections,
    presetOptions: plannerPresets,
    presetOptionsNote: plannerPresetsNote,
    gallery,
  }
}

/**
 * Merge imported rules over the stored ones by id, keeping local-only rules.
 *
 * The import used to REPLACE both lists with whatever SillyTavern held, which
 * discarded rules authored inside Lumiverse. Imported ids win (that is what
 * makes a re-import update a rule in place), and stored rules the import does
 * not mention are appended unchanged.
 */
function mergeRuleLists<T extends { id?: string }>(stored: T[], imported: T[]): T[] {
  const byId = new Map<string, T>()
  for (const rule of imported) {
    if (rule?.id) byId.set(String(rule.id), rule)
  }
  const out: T[] = [...byId.values()]
  const seen = new Set(byId.keys())
  for (const rule of stored ?? []) {
    const id = String(rule?.id ?? '')
    if (id && seen.has(id)) continue
    out.push(rule)
  }
  return out
}

/** Serialize all chat metadata read-modify-write operations. */
const galleryWriteChains = new Map<string, Promise<void>>()

function enqueueGalleryWrite(chatId: string, task: () => Promise<void>): Promise<void> {
  const previous = galleryWriteChains.get(chatId) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  galleryWriteChains.set(chatId, next)
  void next.finally(() => {
    if (galleryWriteChains.get(chatId) === next) galleryWriteChains.delete(chatId)
  })
  return next
}

/** Persist a chat's gallery into its metadata (metadata writes are full replaces). */
async function writeGallery(chatId: string, entries: ReturnType<typeof readGallery>): Promise<void> {
  if (!chatId) return
  return enqueueGalleryWrite(chatId, async () => {
    const chat = await getChat(chatId)
    if (!chat) return
    await withUser(chatOwner(chatId), (uid) => spindle.chats.update(chatId, { metadata: withGallery(chat, entries) }, uid))
  })
}

/** Append one generated image to its chat's history. */
async function recordImage(chatId: string, messageId: string, url: string, prompt: string, charId: string | null): Promise<void> {
  if (!chatId || !url) return
  return enqueueGalleryWrite(chatId, async () => {
    let lastError: unknown
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const chat = await getChat(chatId)
        if (!chat) throw new Error(`chat not found: ${chatId}`)
        // Read inside the per-chat queue. Every append therefore sees the
        // previous append's committed metadata instead of a stale snapshot.
        const entries = addEntry(readGallery(chat), { url, prompt, messageId, chatId, charId })
        await spindle.chats.update(chatId, { metadata: withGallery(chat, entries) }, userFor() ?? undefined)
        return
      } catch (err) {
        lastError = err
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 400))
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'gallery write failed'))
  })
}

/**
 * Send the chat's current gallery to the frontend.
 *
 * Recording an image is not enough: the panel only learns about new entries from
 * a `gallery` message, so without this the images were on disk but the studio
 * kept showing 0. Pushing after each image is also what makes them appear one by
 * one — there is no roleplay bubble here to re-render, so nothing can jump.
 */
async function pushGalleryTo(chatId: string, userId: string): Promise<void> {
  const fresh = await getChat(chatId, userId)
  send({ type: 'gallery', chatId, entries: readGallery(fresh) }, userId ?? null)
}

/**
 * Generate an already-planned list of prompts, publishing each image as it lands.
 * Shared by the manual studio run and the automatic per-reply run so the two can
 * never drift apart.
 */
async function generatePlanned(
  chatId: string,
  chat: { id: string; character_id: string },
  prompts: string[],
  userId: string,
  progress: (phase: string, done: number, total: number, message?: string) => void,
  /**
   * Consulted before every image. Stop must be able to interrupt a batch part-way
   * � a run of seven used to keep calling the provider for images 6 and 7 because
   * the only "stop" lived in the window that had already been closed.
   */
  shouldStop?: () => boolean,
): Promise<number> {
  let generated = 0
  for (let i = 0; i < prompts.length; i++) {
    if (shouldStop?.()) {
      log(`standalone: stopped before image ${i + 1} of ${prompts.length}`)
      break
    }
    const picked = pickPromptPair(prompts[i], engineContext(chatId, chat.character_id))
    const prompt = picked.prompt
    progress('generating', i, prompts.length, prompt.slice(0, 80))
    try {
      const image = await generateOne(prompt, chat, userId, picked.negative, {
        chatId,
        messageId: '',
        charId: chat.character_id,
      })
      if (!image?.imageUrl) {
        log(`standalone: image ${i + 1} produced no usable imageId/URL, skipping`)
        continue
      }
      generated++
      if (activeJob) activeJob.generated = generated
      await pushGalleryTo(chatId, userId)
    } catch (err) {
      const message = String((err as Error)?.message ?? err)
      log(`standalone generation failed: ${message}`)
      if (/too many requests|429/i.test(message)) break
    }
  }
  return generated
}

// A service call may run while another account has the settings drawer open.
const service = imageService(spindle, (uid, job) => withImageGenerationLock(async () => {
  const chat = await getChat(job.chatId, uid)
  if (!chat) throw Error('Image chat unavailable')
  const stored = await spindle.userStorage.getJson<Partial<Settings>>(SETTINGS_FILE, { userId: uid, fallback: {} })
  const cfg = deepMerge(clone(DEFAULT_SETTINGS), stored)
  cfg.prefixes = ensurePrefixSettings(cfg.prefixes)
  const pair = processPrompt(job.prompt, negativeBase(cfg, job.negativePrompt), engineContext(chat.id, chat.character_id, cfg))
  if (!pair.prompt.trim()) throw Error('Empty image prompt after processing')
  const output = await generateOneUnlocked(pair.prompt, chat, uid, pair.negative, undefined, cfg)
  if (!output?.imageId) throw Error('Image was not stored')
  return output.imageId
}))

spindle.onFrontendMessage(async (raw: unknown, userId: string) => {
  if (userId && (raw as any)?.type === 'image_service_start') {
    await service.start(userId, (raw as any).id).catch(e => spindle.log.warn(String(e)))
    return
  }
  const payload = raw as FrontendToBackend & Record<string, unknown>
  lastUserId = userId
  const type = String(payload?.type ?? '')
  try {
  // The first message tells us who the user is: now their settings file (which
  // lives in their own storage, not the shared one an operator-scoped install
  // starts in) can be loaded before anything reads it.
  await ensureSettingsFor(userId)

  if (type === 'hello') {
    try { if (userId) service.announce(userId) } catch { /* Older hosts lack account-scoped RPC. */ }
    const chatId = (payload as { chatId?: string | null }).chatId ?? null
    if (chatId) lastChatId = chatId
    rememberUser(chatId, userId)
    send({ type: 'state', state: await buildState(lastChatId) }, userId)
    return
  }

  if (type === 'save_settings') {
    const patch = (payload.patch ?? {}) as Record<string, unknown>

    // A whole-array write through save_settings must not truncate the rule
    // lists: a panel holding a stale or partial state would otherwise replace
    // hundreds of migrated rules with the handful it knows about. Refusing keeps
    // the stored copy intact and reports it instead of losing data.
    const rejected: string[] = []
    for (const key of RULE_ARRAY_KEYS) {
      const incoming = patch[key]
      if (!Array.isArray(incoming)) continue
      const stored = ((settings[key] ?? []) as unknown as unknown[]).length
      if (stored > 8 && incoming.length < stored * RULE_ARRAY_SHRINK_FLOOR) {
        delete patch[key]
        rejected.push(`${key} ${stored}->${incoming.length}`)
      }
    }
    if (rejected.length) {
      log(`save_settings: refused to truncate ${rejected.join(', ')}`)
      if (payload.revision !== undefined) {
        send(
          {
            type: 'state_saved',
            requestId: String(payload.requestId ?? ''),
            revision: Number(payload.revision) || 0,
            error: `Refused to replace ${rejected.join(', ')}; delete rules one at a time in the editor.`,
          },
          userId,
        )
        return
      }
    }

    // Individual rules are edited through save_replacement / save_filter. A
    // whole-array write is still accepted here for bulk operations, and the old
    // guard that "preserved" existing global rules whenever an incoming array
    // carried none is gone: it silently undid deletes and scope moves, so an
    // edit appeared to save and then reverted.
    settings = deepMerge(settings, patch)
    await saveSettings()
    if (payload.revision !== undefined) {
      send(
        { type: 'state_saved', requestId: String(payload.requestId ?? ''), revision: Number(payload.revision) || 0 },
        userId,
      )
      return
    }
    send({ type: 'state', state: await buildState(lastChatId) }, userId)
    return
  }

  if (type === 'save_replacement') {
    const item = payload.item as Replacement
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    if (!item?.id) {
      send({ type: 'rule_saved', requestId, kind: 'replacement', id: '', error: 'The rule arrived without an id.' }, userId)
      return
    }
    const index = settings.replacements.findIndex((r) => r.id === item.id)
    if (index === -1) settings.replacements.push(item)
    else settings.replacements[index] = item
    await saveSettings()
    // A full state push here re-rendered the panel on every write and dropped a
    // draft the user was still editing. The caller gets an ack and repaints its
    // own list from the copy it just sent.
    send({ type: 'rule_saved', requestId, kind: 'replacement', id: item.id }, userId)
    return
  }

  if (type === 'delete_replacement') {
    const id = String((payload as { id?: string }).id ?? '')
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    settings.replacements = settings.replacements.filter((r) => r.id !== id && r.parentId !== id)
    await saveSettings()
    send({ type: 'rule_saved', requestId, kind: 'replacement', id, deleted: true }, userId)
    return
  }

  if (type === 'save_filter') {
    const item = payload.item as Filter
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    if (!item?.id) {
      send({ type: 'rule_saved', requestId, kind: 'filter', id: '', error: 'The filter arrived without an id.' }, userId)
      return
    }
    const index = settings.filters.findIndex((f) => f.id === item.id)
    if (index === -1) settings.filters.push(item)
    else settings.filters[index] = item
    await saveSettings()
    send({ type: 'rule_saved', requestId, kind: 'filter', id: item.id }, userId)
    return
  }

  if (type === 'delete_filter') {
    const id = String((payload as { id?: string }).id ?? '')
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    settings.filters = settings.filters.filter((f) => f.id !== id)
    await saveSettings()
    send({ type: 'rule_saved', requestId, kind: 'filter', id, deleted: true }, userId)
    return
  }

  if (type === 'direct_catalog') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    const url = String((payload as { url?: string }).url ?? settings.direct?.browseUrl ?? '')
    if (!url.trim()) {
      send({ type: 'direct_catalog_result', requestId, catalog: null, error: 'Enter the backend URL first' }, userId)
      return
    }
    try {
      // A ComfyUI server has no /sdapi routes. Its lists come from
      // /object_info/<node>: checkpoints, UNETs, CLIPs, VAEs, samplers, LoRAs.
      const kind = String((payload as { kind?: string }).kind ?? '')
      if (kind === 'comfy') {
        try {
          const comfy = await readComfyCatalog(url.trim())
          // browseUrl is the A1111 default URL; a ComfyUI read must not point it
          // at a ComfyUI address (the next blank preset would suggest it as an
          // A1111 server). The ComfyUI URL lives on the preset itself.
          const catalog = {
            ...emptyCatalog(`ComfyUI server: ${url.trim()}`),
            models: [...comfy.checkpoints, ...comfy.unets].map((name) => ({ value: name, name, title: name, hash: '' })),
            vaes: comfy.vaes,
            samplers: comfy.samplers,
            schedulers: comfy.schedulers,
            textEncoders: comfy.clips,
            presets: comfy.clipTypes,
            loras: comfy.loras,
            checkpoints: comfy.checkpoints,
            unets: comfy.unets,
          }
          send({ type: 'direct_catalog_result', requestId, catalog, note: 'comfy' }, userId)
        } catch (err) {
          send({ type: 'direct_catalog_result', requestId, catalog: null, error: String((err as Error)?.message ?? err) }, userId)
        }
        return
      }
      const catalog = await readCatalog(url.trim())
      settings.direct.browseUrl = url.trim()
      await saveSettings()
      send({ type: 'direct_catalog_result', requestId, catalog }, userId)
    } catch (err) {
      send({ type: 'direct_catalog_result', requestId, catalog: null, error: String((err as Error)?.message ?? err) }, userId)
    }
    return
  }

  if (type === 'direct_save_preset') {
    const item = payload.preset as DirectPreset | undefined
    if (!item?.id) return
    const list = settings.direct.presets ?? []
    const index = list.findIndex((preset) => preset.id === item.id)
    if (index === -1) list.push(item)
    else list[index] = item
    await saveSettings()
    send({ type: 'state', state: await buildState(lastChatId) }, userId)
    return
  }

  if (type === 'direct_delete_preset') {
    const id = String((payload as { id?: string }).id ?? '')
    settings.direct.presets = (settings.direct.presets ?? []).filter((preset) => preset.id !== id)
    if (settings.direct.activePresetId === id) settings.direct.activePresetId = ''
    await saveSettings()
    send({ type: 'state', state: await buildState(lastChatId) }, userId)
    return
  }

  if (type === 'direct_test') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    const id = String((payload as { id?: string }).id ?? '')
    const preset = (settings.direct.presets ?? []).find((item) => item.id === id)
    if (!preset) {
      send({ type: 'direct_test_result', requestId, ok: false, error: 'Preset not found' }, userId)
      return
    }
    if (preset.kind === 'comfy') {
      // ComfyUI: check the workflow parses, then check the server is reachable
      // (GET /system_stats is the cheapest route every ComfyUI answers).
      try {
        const values = comfyValues({ preset, prompt: 'test', negative: '', width: preset.width || 1024, height: preset.height || 1024 })
        const prepared = prepareWorkflow(preset, values)
        if (!prepared.workflow) throw new Error(prepared.error ?? 'Workflow could not be prepared')
        const base = String(preset.apiUrl ?? '').trim().replace(/\/+$/, '')
        if (!base) throw new Error('Enter the ComfyUI server URL first')
        await spindle.cors(`${base}/system_stats`, { method: 'GET' } as never)
        const filled = prepared.filled.length
          ? ` Filled: ${prepared.filled.map((name) => `%${name}%`).join(' ')}.`
          : ' No placeholders used, the workflow is sent as-is.'
        const unknown = prepared.unknownTokens.length ? ` No value yet for: ${prepared.unknownTokens.map((name) => `%${name}%`).join(' ')}.` : ''
        send({
          type: 'direct_test_result',
          requestId,
          ok: true,
          note: `Workflow OK, ComfyUI reachable.${filled}${unknown}`,
        }, userId)
      } catch (err) {
        send({ type: 'direct_test_result', requestId, ok: false, error: String((err as Error)?.message ?? err) }, userId)
      }
      return
    }
    try {
      const catalog = await readCatalog(preset.apiUrl)
      const applied = catalog.currentModel
      send({
        type: 'direct_test_result',
        requestId,
        ok: true,
        note: `Reachable. ${catalog.models.length} checkpoints, ${catalog.samplers.length} samplers. Loaded: ${applied || '(unknown)'}`,
      }, userId)
    } catch (err) {
      send({ type: 'direct_test_result', requestId, ok: false, error: String((err as Error)?.message ?? err) }, userId)
    }
    return
  }

  if (type === 'list_characters') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    try {
      const page = await spindle.characters.list({ limit: 200, userId })
      send(
        {
          type: 'character_list',
          requestId,
          characters: page.data.map((c) => {
            const record = c as unknown as Record<string, unknown>
            const meta = record.metadata as Record<string, unknown> | undefined
            const avatar =
              (typeof record.avatar_url === 'string' && record.avatar_url) ||
              (typeof record.avatarUrl === 'string' && record.avatarUrl) ||
              (typeof record.avatar === 'string' && record.avatar) ||
              (typeof meta?.avatar === 'string' && meta.avatar) ||
              null
            return { id: c.id, name: c.name, avatar: avatar || null }
          }),
        },
        userId,
      )
    } catch (err) {
      send({ type: 'character_list', requestId, characters: [], error: String((err as Error)?.message ?? err) }, userId)
    }
    return
  }

  if (type === 'standalone_run') {
    const p = payload as { requestId?: string; chatId?: string; request?: string; auto?: boolean; prompts?: string[] }
    const requestId = String(p.requestId ?? '')
    const chatId = String(p.chatId ?? '')
    void (async () => {
      try {
        const chat = chatId ? await getChat(chatId, userId) : null
        if (!chat) {
          send({ type: 'standalone_result', requestId, generated: 0, exitStopped: false, error: 'Chat not found' }, userId)
          return
        }
        // Same runner as the automatic pass: one code path for progress,
        // cancellation and the scene review, so the two cannot drift apart.
        await runStandaloneJob({
          chatId,
          chat,
          request: String(p.request ?? ''),
          auto: Boolean(p.auto),
          owner: userId,
          requestId,
          prompts: (p.prompts ?? []).filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())),
        })
      } catch (err) {
        send(
          { type: 'standalone_result', requestId, generated: 0, exitStopped: false, error: String((err as Error)?.message ?? err) },
          userId,
        )
      }
    })()
    return
  }

  if (type === 'standalone_stop') {
    const p = payload as { chatId?: string | null; jobId?: string }
    // A stop for another chat must not kill this one's run.
    if (activeJob && p.chatId && activeJob.chatId !== p.chatId) {
      send({ type: 'standalone_job', chatId: p.chatId, job: null }, userId)
      return
    }
    // Just set the flag and abort the planner. The run itself is the only thing
    // that clears the job: it checks the flag before every image and between
    // phases, so it settles on its own. An extra timer here used to clear the
    // job out from under the run, which then wrote a second terminal state over
    // a job that no longer existed - Start and Stop both looked dead afterwards.
    jobStopRequested = true
    try {
      jobPlannerController?.abort()
    } catch {
      /* already settled */
    }
    if (activeJob) {
      activeJob.status = 'Stopping.'
      echoJob(activeJob.chatId)
      log(`standalone: stop requested at ${activeJob.done}/${activeJob.total}`)
    } else {
      send({ type: 'standalone_job', chatId: p.chatId ?? null, job: null }, userId)
    }
    return
  }

  if (type === 'standalone_status') {
    const chatId = (payload as { chatId?: string | null }).chatId ?? null
    send({ type: 'standalone_job', chatId, job: activeJob ? { ...activeJob } : null }, userId)
    return
  }

  if (type === 'st_snapshot_get') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    void (async () => {
      try {
        const data = await loadData()
        send(
          {
            type: 'st_snapshot_result',
            requestId,
            data,
            counts: countImport(data) as unknown as Record<string, number>,
          },
          userId,
        )
      } catch (err) {
        send({ type: 'st_snapshot_result', requestId, error: String((err as Error)?.message ?? err) }, userId)
      }
    })()
    return
  }

  if (type === 'st_seed') {
    // Payload arrives in ordered chunks because a single 1 MB bridge message is
    // rejected. Accumulate until the last one lands, then seed.
    const p = payload as { requestId?: string; chunk?: string; index?: number; total?: number }
    const seedKey = 'st-seed'
    const store = seedBuffers.get(seedKey) ?? { parts: [] as string[], total: Number(p.total ?? 1) }
    store.total = Number(p.total ?? store.total ?? 1)
    store.parts[Number(p.index ?? 0)] = String(p.chunk ?? '')
    seedBuffers.set(seedKey, store)
    if (store.parts.filter((part) => typeof part === 'string').length >= store.total) {
      try {
        const data = JSON.parse(store.parts.join('')) as StAutoImageData
        seedStData(data)
        stDataCache = null
        // Persist the snapshot in the extension's own storage so the import
        // survives a backend restart without re-sending ~1 MB over the bridge.
        void writeOwnJson(ST_SNAPSHOT_FILE, data, 0)
      } catch {
        /* leave whatever we had */
      }
      seedBuffers.delete(seedKey)
    }
    send({ type: 'st_seeded', requestId: String(p.requestId ?? '') }, userId)
    return
  }

  if (type === 'st_import') {
    const p = payload as { requestId?: string; dryRun?: boolean }
    const requestId = String(p.requestId ?? '')
    void (async () => {
      try {
        // Prefer the payload the frontend pushed; fall back to whatever this
        // process already holds.
        const incoming = (payload as { data?: unknown }).data
        const data: StAutoImageData =
          incoming && typeof incoming === 'object'
            ? (incoming as StAutoImageData)
            : await loadData()
        seedStData(data)
        const counts = countImport(data)
        // No snapshot = nothing to import. The bundled snapshot is empty on
        // shared builds (it was the author's personal SillyTavern data), so a
        // fresh install must be told so instead of having its presets, prompt
        // and folders overwritten with blanks.
        const total = Object.values(counts).reduce((sum, n) => sum + Number(n || 0), 0)
        if (total === 0) {
          send(
            {
              type: 'st_import_result',
              requestId,
              ok: false,
              counts,
              error: 'No SillyTavern snapshot found. Put your own st-snapshot.json in this extension\'s storage (built from your SillyTavern settings.json) and try again.',
            },
            userId,
          )
          return
        }
        if (p.dryRun) {
          send({ type: 'st_import_result', requestId, ok: true, counts, matched: [], unmatched: [] }, userId)
          return
        }

        // Match per-character data to the user's Lumiverse cards BY NAME.
        //
        // The previous build built the name→id map from `charPrompts` /
        // `charPrefixes` / `activeCharSlot` only, so a card that had rules but no
        // stored prompt was reported "not present" and its rules were dropped —
        // and every rule whose key did not resolve fell through to the `else`
        // branch that rewrote it as a GLOBAL rule. That is what flooded the
        // global list with hundreds of per-character rules.
        const page = await spindle.characters.list({ limit: 500, userId })
        const characters = page.data.map((character) => {
          const record = character as unknown as Record<string, unknown>
          const avatar =
            (typeof record.avatar_path === 'string' && record.avatar_path) ||
            (typeof record.avatar === 'string' && record.avatar) ||
            null
          return { id: character.id, name: character.name, avatar }
        })

        const promptEntries = byCharacterName(data.charPrompts)
        const prefixEntries = byCharacterName(data.charPrefixes)
        const slotEntries = byCharacterName(data.activeCharSlot)
        // Rules are a name source too: a card may only ever have had rules.
        const ruleEntries = [...(data.replacements ?? []), ...(data.filters ?? [])]
          .filter((rule) => ['char', 'character'].includes(String((rule as Record<string, unknown>)?.scope ?? '')))
          .map((rule) => {
            const raw = String((rule as Record<string, unknown>)?.charId ?? '')
            return { key: raw, name: stKeyToName(raw) }
          })
        const allEntries = [...promptEntries, ...prefixEntries, ...slotEntries, ...ruleEntries]
          .filter((entry) => entry.name.length > 0)
          .map((entry) => ({ key: entry.key, name: entry.name }))
        const { matched, unmatched } = matchCharacters(allEntries, characters)
        const idByStName = new Map(matched.map((entry) => [entry.name, entry.characterId]))
        // Rules are stored under the bare character id, which is what
        // `prompt-engine.inScope` compares against. The per-card maps keep their
        // `avatar_`/`id_` keys so the existing editor and older data still read.
        const charPrompts: Record<string, unknown> = {}
        for (const entry of promptEntries) {
          const id = idByStName.get(entry.name)
          if (id) charPrompts[idKey(id)] = entry.value
        }
        const charPrefixes: Record<string, unknown> = {}
        for (const entry of prefixEntries) {
          const id = idByStName.get(entry.name)
          if (id) charPrefixes[idKey(id)] = entry.value
        }
        const activeCharSlot: Record<string, unknown> = {}
        for (const entry of slotEntries) {
          const id = idByStName.get(entry.name)
          if (id) activeCharSlot[idKey(id)] = entry.value
        }

        const remap = (rule: unknown): Record<string, unknown> | null => {
          const record = { ...(rule as Record<string, unknown>) }
          const scope = String(record.scope ?? '')
          if (scope === 'char' || scope === 'character') {
            const id = remapRuleCharacter(record, idByStName)
            // A rule for a card the user has not imported yet is KEPT as a card
            // rule under its SillyTavern key, never promoted to a global one:
            // promoting it changed the meaning of the rule (it would then fire on
            // every card) and staged a second flood of globals.
            if (!id) {
              record.scope = 'character'
              record.charId = String(record.charId ?? '')
              record.orphan = true
              return record
            }
            record.charId = id
            record.scope = 'character'
            record.orphan = false
          } else {
            record.scope = 'global'
            record.charId = null
            record.orphan = false
          }
          return record
        }

        const globals = globalSnapshot()
        // Only SillyTavern's own global rules and the imported card rules land in
        // the rule lists. Anything the user authored inside Lumiverse is merged
        // in afterwards, so an import can never silently delete local work.
        const importedReplacements = (data.replacements ?? [])
          .map(remap)
          .filter((rule): rule is Record<string, unknown> => Boolean(rule))
        const importedFilters = (data.filters ?? [])
          .map(remap)
          .filter((rule): rule is Record<string, unknown> => Boolean(rule))
        const replacements = mergeRuleLists(settings.replacements as never, importedReplacements as never)
        const filters = mergeRuleLists(settings.filters as never, importedFilters as never)

        const patch: Record<string, unknown> = {
          presets: globals.presets,
          replacements,
          filters,
          repFolders: globals.repFolders,
          repCategories: globals.repCategories,
          folderCategories: globals.folderCategories,
          characterLibrary: globals.characterLibrary,
        }
        // Merge the per-card maps instead of replacing them: a card that has no
        // prompt in SillyTavern must keep the one authored in Lumiverse.
        if (Object.keys(charPrompts).length) patch.charPrompts = { ...settings.charPrompts, ...charPrompts }
        if (Object.keys(charPrefixes).length) patch.charPrefixes = { ...settings.charPrefixes, ...charPrefixes }
        if (Object.keys(activeCharSlot).length) patch.activeCharSlot = { ...settings.activeCharSlot, ...activeCharSlot }
        if (data.promptInjection) patch.promptInjection = data.promptInjection
        if (typeof data.negativePrompt === 'string') patch.negativePrompt = data.negativePrompt
        if (typeof data.maxPerMessage === 'number') patch.maxPerMessage = data.maxPerMessage
        if (typeof data.autoClean === 'boolean') patch.autoClean = data.autoClean
        if (typeof data.autoFixPicFormat === 'boolean') patch.autoFixPicFormat = data.autoFixPicFormat
        if (data.standalone) {
          patch.standalone = {
            ...settings.standalone,
            contextSize: data.standalone.contextSize ?? settings.standalone.contextSize,
            imageCount: data.standalone.imageCount ?? settings.standalone.imageCount,
            slideshowSeconds: data.standalone.slideshowSeconds ?? settings.standalone.slideshowSeconds,
          }
        }

        settings = deepMerge(settings, patch)
        await saveSettings()

        // Echo the whole state so every surface repaints from the truth. Without
        // this the panel kept its pre-import settings object and the global
        // rules never appeared until a manual reload.
        send({ type: 'state', state: await buildState(lastChatId) }, userId)

        send(
          {
            type: 'st_import_result',
            requestId,
            ok: true,
            counts,
            matched: matched.map((entry) => ({ name: entry.name, characterName: entry.characterName })),
            unmatched,
            patch,
          },
          userId,
        )
      } catch (err) {
        send(
          { type: 'st_import_result', requestId, ok: false, error: String((err as Error)?.message ?? err) },
          userId,
        )
      }
    })()
    return
  }

  if (type === 'raw_output_get') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    try {
      const raw = await readOwnText(RAW_OUTPUT_FILE)
      if (!raw || !raw.trim()) {
        send({ type: 'raw_output', requestId }, userId)
        return
      }
      // Stored as JSON; anything unreadable is reported rather than swallowed,
      // because "the file is there but broken" is a real state after a bad write.
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        send({ type: 'raw_output', requestId, error: 'The saved output is not valid JSON.' }, userId)
        return
      }
      send({ type: 'raw_output', requestId, output: parsed as never }, userId)
    } catch {
      // A missing file is the normal state before the first run.
      send({ type: 'raw_output', requestId }, userId)
    }
    return
  }

  if (type === 'raw_output_clear') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    try {
      await deleteOwnFile(RAW_OUTPUT_FILE)
    } catch {
      /* already gone */
    }
    send({ type: 'raw_output', requestId }, userId)
    return
  }

  if (type === 'ask_model') {
    const p = payload as {
      requestId?: string
      messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
      maxTurns?: number
      /** Legacy shape (pre direct-call builds): a system + user pair. */
      system?: string
      user?: string
    }
    const requestId = String(p.requestId ?? '')
    try {
      // Accept both shapes: the current one carries the whole conversation so
      // multi-turn continuations work, the old one a system/user pair.
      const messages = Array.isArray(p.messages) && p.messages.length
        ? p.messages
        : [
            ...(p.system ? [{ role: 'system' as const, content: String(p.system) }] : []),
            ...(p.user ? [{ role: 'user' as const, content: String(p.user) }] : []),
          ]
      if (!messages.length) throw new Error('The AI editor sent an empty request.')
      const reply = await askDirectModel({ messages, maxTurns: p.maxTurns }, userId)
      send({ type: 'model_reply', requestId, text: reply.text, turns: reply.turns }, userId)
    } catch (err) {
      send({ type: 'model_reply', requestId, text: '', error: String((err as Error)?.message ?? err) }, userId)
    }
    return
  }

  if (type === 'planner_options') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    await refreshPlannerOptions(userId)
    send(
      {
        type: 'planner_options_result',
        requestId,
        connections: plannerConnections,
        presets: plannerPresets,
        note: plannerPresetsNote || undefined,
      },
      userId,
    )
    return
  }

  if (type === 'separate_generate') {
    const p = payload as { requestId?: string; chatId?: string; prompt?: string }
    const requestId = String(p.requestId ?? '')
    void (async () => {
      try {
        const chatId = String(p.chatId ?? '')
        const chat = chatId ? await getChat(chatId, userId) : null
        if (!chat) throw new Error('Chat not found')
        const picked = pickPromptPair(String(p.prompt ?? ''), engineContext(chatId, chat.character_id))
        const prompt = picked.prompt
        if (!prompt) throw new Error('Empty prompt after processing')
        const image = await generateOne(prompt, chat, userId, picked.negative, {
          chatId,
          messageId: '',
          charId: chat.character_id,
        })
        if (!image?.imageUrl) throw new Error('No image returned')
        send({ type: 'separate_generated', requestId, url: image.imageUrl }, userId)
      } catch (err) {
        send(
          { type: 'separate_generated', requestId, error: String((err as Error)?.message ?? err) },
          userId,
        )
      }
    })()
    return
  }

  if (type === 'separate_plan') {
    const p = payload as { requestId?: string; chatId?: string; messageId?: string; imageCount?: number; contextSize?: number }
    const requestId = String(p.requestId ?? '')
    void (async () => {
      try {
        const chatId = String(p.chatId ?? '')
        const messageId = String(p.messageId ?? '')
        const chat = chatId ? await getChat(chatId, userId) : null
        if (!chat) throw new Error('Chat not found')

        const messages = await spindle.chat.getMessages(chatId, { includeExtra: true })
        const targetIndex = messages.findIndex((m) => m.id === messageId)
        if (targetIndex === -1) throw new Error('Message not found')
        const target = messages[targetIndex]
        const original = String(target.content ?? '')
        if (!original.trim()) throw new Error('The target message is empty')

        const imageCount = Math.max(1, Math.floor(Number(p.imageCount) || 1))
        let slots = getSeparateSlots(original, imageCount)
        // Older messages predate slot mode: virtual slots append at the end.
        if (!slots.length) {
          slots = Array.from({ length: imageCount }, (_, i) => ({
            number: i + 1,
            marker: '',
            index: original.length + i,
          }))
        }

        const contextSize = Math.max(0, Number(p.contextSize ?? settings.separate.contextSize ?? 1))
        const preceding = messages.slice(0, targetIndex).filter((m) => String(m.content ?? '').trim())
        const contextMessages =
          contextSize === 0 ? preceding : preceding.slice(-Math.max(0, contextSize - 1))
        const contextBlock = contextMessages
          .map((m, i) => `CONTEXT ONLY ${i + 1} (${m.is_user ? 'user' : 'character'}):\n${m.content}`)
          .join('\n\n---\n\n')

        const slotList = slots.map((slot) => slot.number).join(', ')
        // The same memory the standalone planner gets: separate mode invents
        // prompts too, so it drifts in exactly the same way without it. The scan
        // text is the target message plus its visible context — never the card.
        const sceneScan = sceneTriggerSource(original, ...contextMessages.map((m) => m.content))
        const sceneText = await scenePromptText(chatId, sceneScan)
        const systemPrompt =
          'You are an image prompt planner. Return strict JSON only, with no Markdown or commentary. ' +
          'Output one object for each requested slot using this exact schema: [{"slot":1,"prompt":"visual description"}]. ' +
          'The prompt must describe the visual moment immediately before its slot in the target message. ' +
          'Preserve chronological order. Never rewrite the story.\n\n' +
          `Image-prompt guidance:\n${settings.promptInjection.prompt}` +
          (sceneText ? `\n\n${sceneText}` : '')
        const userPrompt =
          `Create prompts only for slots ${slotList}. Messages after TARGET MESSAGE are intentionally excluded.\n\n` +
          `<context>\n${contextBlock}\n</context>\n\n<TARGET_MESSAGE>\n${original}\n</TARGET_MESSAGE>`

        const planned = await askPlanner({ system: systemPrompt, user: userPrompt, chatId, userId })
        const raw = planned.text

        const plan = parseSeparatePromptPlan(raw, slots)
        if (!plan.length) throw new Error('The planner returned no valid slot prompts')

        // Separate mode's prompts are as much a record of how things look as the
        // standalone ones, so they feed the same memory.
        await recordScenePrompts(chatId, plan.map((item) => item.prompt))
        void reviewSceneLibrary(chatId, plan.map((item) => item.prompt), userId).catch((err) =>
          log(`scene review failed: ${String((err as Error)?.message ?? err)}`),
        )

        send(
          {
            type: 'separate_planned',
            requestId,
            plan,
            slots: slots.map((slot) => ({ number: slot.number, marker: slot.marker })),
          },
          userId,
        )
      } catch (err) {
        send(
          { type: 'separate_planned', requestId, error: String((err as Error)?.message ?? err) },
          userId,
        )
      }
    })()
    return
  }

  if (type === 'separate_apply') {
    const p = payload as {
      chatId?: string
      messageId?: string
      images?: Array<{ marker: string; url: string; slot: number }>
    }
    const chatId = String(p.chatId ?? '')
    const messageId = String(p.messageId ?? '')
    void (async () => {
      try {
        const messages = await spindle.chat.getMessages(chatId, { includeExtra: true })
        const target = messages.find((m) => m.id === messageId)
        if (!target) throw new Error('Message not found')
        let content = String(target.content ?? '')
        for (const image of p.images ?? []) {
          const html = `<img src="${image.url}" alt="Generated image ${image.slot}">`
          if (image.marker && content.includes(image.marker)) {
            content = content.replace(image.marker, html)
          } else {
            content = `${content}\n\n${html}`
          }
        }
        await spindle.chat.updateMessage(chatId, messageId, { content })
        send({ type: 'separate_applied', ok: true }, userId)
      } catch (err) {
        send({ type: 'separate_applied', ok: false, error: String((err as Error)?.message ?? err) }, userId)
      }
    })()
    return
  }

  if (type === 'scene_get') {
    const chatId = String((payload as { chatId?: string }).chatId ?? '')
    const library = chatId ? await readSceneLibrary(chatId) : null
    send(
      {
        type: 'scene_state',
        chatId,
        entries: library?.entries ?? [],
        lastPrompts: library?.lastPrompts ?? [],
        manual: library?.manual ?? false,
      },
      userId,
    )
    return
  }

  if (type === 'scene_save') {
    const p = payload as {
      chatId?: string
      entries?: unknown[]
      lastPrompts?: string[]
      manual?: boolean
    }
    const chatId = String(p.chatId ?? '')
    if (chatId) {
      await writeSceneLibrary(chatId, {
        entries: (p.entries ?? []) as never,
        lastPrompts: Array.isArray(p.lastPrompts) ? p.lastPrompts : [],
        manual: p.manual === true,
      })
    }
    // Echo what is STORED, not what was sent: a review that added entries between
    // the panel's read and this write would otherwise be invisible to the panel,
    // and the next edit from the panel would silently delete it.
    if (chatId) {
      await refreshScenePanel(chatId)
    } else {
      send(
        { type: 'scene_state', chatId, entries: [], lastPrompts: [], manual: false },
        userId,
      )
    }
    return
  }

  if (type === 'resolve_chat') {
    const p = payload as { requestId?: string; chatId?: string }
    const requestId = String(p.requestId ?? '')
    const chatId = String(p.chatId ?? '')
    try {
      const chat = chatId ? await getChat(chatId, userId) : null
      if (!chat) {
        send({ type: 'chat_resolved', requestId, characterId: null, charName: null, charAvatar: null }, userId)
        return
      }
      const character = chat.character_id
        ? await spindle.characters.get(chat.character_id, userFor(userId)).catch(() => null)
        : null
      const record = character as unknown as Record<string, unknown> | null
      const avatar =
        (typeof record?.avatar_path === 'string' && record.avatar_path) ||
        (typeof record?.avatar === 'string' && record.avatar) ||
        null
      send(
        {
          type: 'chat_resolved',
          requestId,
          characterId: chat.character_id ?? null,
          charName: (record?.name as string) ?? null,
          charAvatar: avatar,
        },
        userId,
      )
    } catch (err) {
      send(
        {
          type: 'chat_resolved',
          requestId,
          characterId: null,
          charName: null,
          charAvatar: null,
          error: String((err as Error)?.message ?? err),
        },
        userId,
      )
    }
    return
  }

  if (type === 'standalone_plan') {
    const p = payload as { requestId?: string; chatId?: string; request?: string; auto?: boolean }
    const requestId = String(p.requestId ?? '')
    void (async () => {
      try {
        const chatId = String(p.chatId ?? '')
        const chat = chatId ? await getChat(chatId, userId) : null
        if (!chat) throw new Error('Chat not found')

        const messages = await spindle.chat.getMessages(chatId, { includeExtra: false })
        const character = await spindle.characters.get(chat.character_id, userFor(userId)).catch(() => null)
        const card = character as unknown as Record<string, unknown> | null

        const context = buildStandaloneContext({
          messages: messages.map((m) => ({ content: String(m.content ?? ''), is_user: m.is_user })),
          contextSize: settings.standalone.contextSize,
          characterCard: card
            ? {
                name: (card.name as string) ?? null,
                description: (card.description as string) ?? null,
                personality: (card.personality as string) ?? null,
                scenario: (card.scenario as string) ?? null,
                system_prompt: (card.system_prompt as string) ?? null,
                first_mes: (card.first_mes as string) ?? null,
              }
            : null,
          includeCharacterCard: settings.standalone.includeCharacterCard,
          includeFirstMessage: settings.standalone.includeFirstMessage,
        })

        const count = clampImageCount(settings.standalone.imageCount)
        // Same substitution as the run path: character prompt + scene list. The
        // trigger scan sees the visible messages only, never the card.
        const sceneScan = sceneTriggerSource(...messages.map((message) => message.content))
        const sceneText = await scenePromptText(chatId, sceneScan)
        const system = buildStandaloneSystemPrompt(buildInjectionText(chat.character_id, sceneText), settings, count)
        const user = buildStandaloneUserPrompt(String(p.request ?? ''), context, count, Boolean(p.auto))

        send({ type: 'standalone_progress', requestId, phase: 'planning', done: 0, total: count }, userId)

        const planned = await askPlanner({ system, user, chatId, userId })
        const text = planned.text

        send({ type: 'standalone_planned', requestId, text }, userId)
      } catch (err) {
        send(
          { type: 'standalone_planned', requestId, text: '', error: String((err as Error)?.message ?? err) },
          userId,
        )
      }
    })()
    return
  }

  if (type === 'gallery_get') {
    const chatId = (payload as { chatId?: string | null }).chatId ?? null
    const chat = chatId ? await getChat(chatId, userId) : null
    send({ type: 'gallery', chatId, entries: readGallery(chat) }, userId)
    return
  }

  if (type === 'gallery_add') {
    const p = payload as { chatId?: string; messageId?: string; url?: string; prompt?: string }
    if (p.chatId && p.url) await recordImage(p.chatId, p.messageId ?? '', p.url, p.prompt ?? '', null)
    const chat = p.chatId ? await getChat(p.chatId, userId) : null
    send({ type: 'gallery', chatId: p.chatId ?? null, entries: readGallery(chat) }, userId)
    return
  }

  if (type === 'gallery_remove') {
    const p = payload as { chatId?: string; id?: string }
    if (p.chatId && p.id) {
      await enqueueGalleryWrite(p.chatId, async () => {
        const chat = await getChat(p.chatId!, userId)
        if (chat) await spindle.chats.update(p.chatId!, { metadata: withGallery(chat, removeEntry(readGallery(chat), p.id!)) }, userFor(userId) ?? undefined)
      })
    }
    const chat = p.chatId ? await getChat(p.chatId, userId) : null
    send({ type: 'gallery', chatId: p.chatId ?? null, entries: readGallery(chat) }, userId)
    return
  }

  if (type === 'gallery_clear') {
    const chatId = (payload as { chatId?: string }).chatId ?? ''
    if (chatId) await writeGallery(chatId, [])
    send({ type: 'gallery', chatId: chatId || null, entries: [] }, userId)
    return
  }

  if (type === 'run_message' || type === 'rescan') {
    const requestId = String((payload as { requestId?: string }).requestId ?? '')
    const chatId = String((payload as { chatId?: string }).chatId ?? '')
    if (!chatId) return
    try {
      if (type === 'run_message') {
        const messageId = String((payload as { messageId?: string }).messageId ?? '')
        const persist = (payload as { persist?: boolean }).persist !== false
        const result = await processMessage(chatId, messageId, persist, userId)
        send({ type: 'run_result', requestId, generated: result.generated, failed: result.failed, error: result.error }, userId)
        return
      }
      const count = Math.max(1, Number((payload as { count?: number }).count) || 1)
      const persist = (payload as { persist?: boolean }).persist !== false
      const messages = await spindle.chat.getMessages(chatId, { tail: count * 2, includeExtra: true })
      const targets = messages.filter((m) => !m.is_user).slice(-count)
      let generated = 0
      let failed = 0
      for (const message of targets) {
        const result = await processMessage(chatId, message.id, persist, userId)
        generated += result.generated
        failed += result.failed
      }
      send({ type: 'run_result', requestId, generated, failed }, userId)
    } catch (err) {
      send({ type: 'run_result', requestId, generated: 0, failed: 0, error: String((err as Error)?.message ?? err) }, userId)
    }
  }
  } catch (err) {
    // A rejection escaping this handler takes the whole worker down (the host
    // shows "Runtime exited (code=1)"). Log it and keep the process alive.
    log(`frontend message ${type} failed: ${String((err as Error)?.message ?? err)}`)
  }
})

// ------------------------------------------------------------- bootstrap ----

// Macro mode needs the prompt as a push-model macro value.
spindle.registerMacro?.({
  name: 'ikarus_image_prompt',
  category: 'extension:ikarus_auto_image',
  description: 'Image-generation instructions for the current chat',
  returnType: 'string',
  volatile: true,
  handler: '',
})

await loadSettings()
log(`ready (insert=${settings.insertType}, position=${settings.promptInjection.position})`)
