import { DEFAULT_REGEX_SOURCE, type SceneCategoryConfig } from './scenes'
import type { EngineSettings, Filter, Replacement } from './prompt-engine'

export const INSERT_TYPE = { DISABLED: 'disabled', INLINE: 'inline', NEW_MESSAGE: 'new', REPLACE: 'replace' } as const
export type InsertType = (typeof INSERT_TYPE)[keyof typeof INSERT_TYPE]

export const PROMPT_POSITIONS = ['deep_system', 'deep_user', 'deep_assistant', 'append_user', 'macro'] as const
export type PromptPosition = (typeof PROMPT_POSITIONS)[number]

export const GENERATION_MODES = ['together', 'separate', 'standalone'] as const
export type GenerationMode = (typeof GENERATION_MODES)[number]

/** How the planner call turns a chosen preset into a request. */
export const PLANNER_MODES = ['custom', 'host'] as const
export type PlannerMode = (typeof PLANNER_MODES)[number]

/**
 * The prompt template a fresh install starts with (and the one `-- Default --`
 * restores). It carries both macros so a new user immediately sees where the
 * per-card prompt and the scene library go: `{CharacterPersonalised-prompt}` is
 * replaced by the active character slot, `{SceneCharacterLibrary}` by the scene
 * library (see `buildInjectionText` in backend.ts).
 */
export const DEFAULT_PROMPT = `<image_generation>

You are a CREATIVE DIRECTOR with a camera. You generate images to bring the story to life — not to document it, but to DIRECT it. Think like a filmmaker: choose the shots that matter, frame them beautifully, and make every image tell a story.

FORMAT: [pic prompt="your detailed prompt here"]
Place it wherever the image should appear in your response text.

---

{CharacterPersonalised-prompt}

{SceneCharacterLibrary}

</image_generation>`

export interface PromptPreset {
  id: string
  name: string
  prompt: string
  regex: string
  position: PromptPosition
  depth: number
}

export interface PromptInjection {
  enabled: boolean
  prompt: string
  regex: string
  position: PromptPosition
  depth: number
}

export interface SceneLibrarySettings {
  /**
   * Retired global switch. The library is ON per CHARACTER now
   * (`charSceneEnabled`); this value is kept only so old settings files parse
   * and is IGNORED — a clean start, since nobody remembers which cards used it.
   */
  enabled?: boolean
  /**
   * Run a second, cheap model call after every batch of image prompts to decide
   * whether anything recurring should be remembered.
   *
   * The library cannot be filled from the prompts alone: which of "a hand raised",
   * "the door creaks" or "Amelia, blonde hair, green eyes" is worth remembering is
   * a judgement call. The reviewer only ever ADDS entries with names that are not
   * already there; it can never edit or delete one, so a bad guess cannot overwrite
   * a good memory.
   */
  review: boolean
  /**
   * Lock: only the user edits the library. The review is skipped and the model is
   * told not to emit a block, which is what keeps a bad guess out of the memory.
   */
  manual?: boolean
}

/**
 * A remembered viewer zoom, as the fraction of the image that is visible.
 *
 * Stored as text so it survives `deepMerge` and so a malformed value degrades to
 * "fit" instead of breaking the panel. `src/zoom.ts` owns the interpretation.
 */
export interface ViewerZoomSettings {
  scale: number
  nx: number
  ny: number
}

/**
 * Which LLM writes the image prompts (the "planner").
 *
 * This is deliberately separate from the image connection: the planner is a
 * text model and only produces prompt text, while the picture itself must go
 * through the host's native image pipeline so the user's sampler, steps, CFG
 * and resolution stay in charge.
 */
export interface PlannerSettings {
  /** Connection profile id. Empty = the chat's / user's active connection. */
  connectionId: string
  /** Model override for that connection. Empty = the connection's own model. */
  model: string
  /**
   * Loom preset id. Empty = the chat's active preset.
   *
   * `custom` assembles with `spindle.generate.dryRun` + `quiet` so the chosen
   * preset actually shapes the prompt. `host` uses the plain `quiet` call,
   * which binds the connection but not a preset.
   */
  presetId: string
  mode: PlannerMode
  /** Sampling parameters sent with every planner call. */
  temperature: number
  maxTokens: number
}

/**
 * A direct connection to the image backend, bypassing the host pipeline.
 *
 * Why this exists: the host's `generate()` sends `model` and `parameters` in the
 * request body, and A1111/Forge Neo **ignores** the checkpoint field — it writes
 * into the server's global options instead, which is why every generation used
 * "the last model loaded in the UI". Presets here post to `/sdapi/v1/options`
 * before generating, so the checkpoint, VAE, text encoder and sampler really do
 * change per request.
 */
export interface DirectPreset {
  id: string
  name: string
  /** Backend base URL, e.g. http://127.0.0.1:7860 */
  apiUrl: string
  /**
   * Provider family.
   *  - `sdapi`        real Forge Neo / A1111: global options are switched per run,
   *                   then txt2img, then restored.
   *  - `fakeforgeneo` a middleman (e.g. the ComfyUI-cloud proxy) that speaks the
   *                   A1111 routes but is NOT Forge: no global options, the
   *                   checkpoint is passed per request, no restore, long timeout.
   *  - `comfy`        a ComfyUI server (or anything that speaks ComfyUI's own
   *                   HTTP API: POST /prompt, GET /history, GET /view). The
   *                   preset carries an API-format workflow with `%token%`
   *                   placeholders that are filled from the preset fields.
   */
  kind: 'sdapi' | 'fakeforgeneo' | 'comfy'
  /** `sd_model_checkpoint` — the Forge preset name, not the model title. */
  model: string
  /** Forge preset (anima / krea / flux / …). Empty = leave the server's own. */
  forgePreset: string
  /** `sd_vae`. Empty = leave alone. */
  vae: string
  /** `forge_additional_modules` — VAE + text encoder paths, as Forge lists them. */
  modules: string[]
  width: number
  height: number
  steps: number
  cfg: number
  /** Forge's second CFG (dcfg); krea/anima models use it. 0 = omit. */
  dcfg: number
  sampler: string
  scheduler: string
  /** Clip skip, 1 = off. */
  clipSkip: number
  /**
   * Positive head for this model: prepended before the global prefix.
   *
   * This is where a model's own head belongs - a Qwen/Anima quality stack, a
   * house style line, `this is an anime illustration inspired by solo leveling:`.
   * It leads the whole stack so the model-specific wording comes first, before
   * anything shared across models.
   */
  positiveHead: string
  /**
   * Negative head for this model: prepended before the global negative prefix.
   *
   * The natural place for a model's own house negative (`worst quality, lowres`,
   * Krea's greyscale list), so switching models does not mean retyping it.
   */
  negativeHead: string
  /** Optional negative prompt appended after the global one. */
  negative: string
  /** Extra raw fields merged into /sdapi/v1/options (advanced escape hatch). */
  options: Record<string, unknown>
  /**
   * ComfyUI only: the workflow in **API format** (`{ "3": { class_type, inputs } }`).
   * Every `%token%` written in it is replaced before submitting:
   *
   *   %prompt% %negative%                 the prompts
   *   %width% %height% %rotation%          the shared size / rotation controls
   *   %steps% %cfg%                        the preset's sampling fields
   *   %sampler% %scheduler% %model% %vae%  the preset's pickers
   *   %seed%                               a fresh random seed, same for every node in one run
   *   %anything_else%                      a custom value from `vars`
   *
   * A whole-value placeholder keeps its JSON type (`"steps": "%steps%"` -> 24);
   * one inside text is filled as a string. Tokens the workflow does not write
   * are simply not replaced, so a workflow can hard-code everything and still
   * be sent as-is.
   */
  workflow?: string
  /**
   * ComfyUI only: custom `%token%` values, keyed by token name (no % signs).
   * Set from the panel: clicking a custom token chip asks for its value. This
   * is how a workflow can take anything that is not one of the fields above
   * (a CLIP file name, a LoRA, a strength…) without adding a UI field for it.
   */
  vars?: Record<string, string>
}

export interface DirectSettings {
  /**
   * Master switch. When on, a chosen preset's URL/settings are used and the
   * result is uploaded into Lumiverse so galleries and ownership still work.
   */
  enabled: boolean
  /** Preset id; empty = host pipeline. */
  activePresetId: string
  presets: DirectPreset[]
  /** Read the model/sampler/etc. list from a backend URL. */
  browseUrl: string
  /** Skip `sd_vae`/`forge_additional_modules` when the model switched cleanly. */
  strictApply: boolean
  /**
   * Generation size, shared by every preset.
   *
   * Resolution is a property of the picture you want right now, not of a
   * checkpoint, so it lives outside the presets: switch it once and every preset
   * follows. A preset still carries its own width/height as a fallback for
   * data written before this field existed.
   */
  width: number
  height: number
  /**
   * Master rotation. `/sdapi/v1/options` only carries the text-to-image
   * rotation, so making it global is safe: presets cannot disagree about it.
   */
  masterRotation: number
}

export interface SeparatorPlaceholder {}

export interface SeparateSettings {
  enabled: boolean
  imageCount: number
  contextSize: number
  slotPrompt: string
  promptPosition: PromptPosition
  promptDepth: number
  profile: string
}

export interface StandaloneSettings {
  enabled: boolean
  /**
   * Where clicking a gallery thumbnail opens the image.
   *
   * `float` is the detached window, which can hover over the roleplay but fights
   * it for pixels on a narrow screen. `sidebar` shows the same stage inside a
   * drawer tab, so the layout makes room and any aspect ratio fits whatever width
   * the user gives the sidebar.
   */
  viewerPlacement: 'float' | 'sidebar'
  /** 0 = whole chat, N = last N messages as context. */
  contextSize: number
  imageCount: number
  slideshowSeconds: number
  /** Connection profile id; empty = current. */
  profile: string
  systemPrompt: string
  includeCharacterCard: boolean
  includeFirstMessage: boolean
  includeExtensionPrompts: boolean
  /** Active lorebook / world info entries. */
  includeWorldInfo: boolean
  hideBubble: boolean
  /**
   * Generate automatically every time a new assistant reply lands.
   *
   * This is the whole point of standalone: an isolated image stream that follows
   * the narration in order without touching the roleplay. Off by default so it
   * never spends credits unasked.
   */
  autoGenerate: boolean
  /**
   * Keep the raw planner reply so it can be inspected.
   *
   * Off by default and never written to disk: it lives in the extension's own
   * storage so `Open last raw output` in the assistant menu can show exactly what
   * the model returned, including reasoning. Each new standalone request clears it
   * first, so it always describes the most recent run and never accumulates.
   */
  saveRawOutput: boolean
}

/**
 * A reusable pair of prefixes, applied to EVERY prompt in every chat.
 *
 * `charPrefixes` covers one card; this covers the things that hold for the whole
 * session — a quality stack, a style LoRA, a house negative. Both sets apply;
 * neither replaces the other, because a character prefix is a fact about the
 * character and this is a fact about how you like images made.
 */
export interface PrefixPreset {
  id: string
  name: string
  /** Joined in front of every prompt. */
  positive: string
  /** Prepended to every negative. */
  negative: string
}

/**
 * How the global prefixes are used.
 *
 * `presets` holds the saved pairs, `activePresetId` the one in force, and
 * `positive`/`negative` the live pair that is actually applied. Activating a
 * preset COPIES it into the live pair rather than pointing at it, so editing the
 * boxes afterwards cannot silently rewrite a preset the user meant to keep — the
 * "Save as new preset" button is what writes their edits back.
 */
export interface PrefixSettings {
  presets: PrefixPreset[]
  activePresetId: string
  positive: string
  negative: string
}

export interface Settings extends EngineSettings {
  insertType: InsertType
  generationMode: GenerationMode
  presets: PromptPreset[]
  activePresetId: string
  promptInjection: PromptInjection
  replacements: Replacement[]
  filters: Filter[]
  /** Avatar/id → free text appended before that character's prompts. */
  /** Avatar/id → free text appended before that character's prompts. */
  charPrefixes: Record<string, string>
  /** Global positive/negative prefixes, with reusable pairs. */
  prefixes: PrefixSettings
  /** Avatar/id → up to 5 prompt slots. */
  charPrompts: Record<string, string[]>
  activeCharSlot: Record<string, number>
  /**
   * Avatar/id → whether the scene / character library is ON for that card.
   *
   * The library is per-character, like the rule lists: Naruto's chats remember
   * their cast and One Piece's stay off, without the user flipping a global
   * switch every time they change chats. A character with no entry here is OFF.
   */
  charSceneEnabled: Record<string, boolean>
  /**
   * Avatar/id → which categories that card's library uses.
   *
   * One card may only want characters and places; a card whose outfit matters
   * ticks outfits too. Unticked categories are not sent, not asked for and not
   * added — the write path drops them, so the model cannot smuggle them in.
   */
  charSceneCategories: Record<string, SceneCategoryConfig>
  repFolders: string[]
  /** Category names; each may hold several folders. */
  repCategories: string[]
  /** folder name → category name */
  folderCategories: Record<string, string>
  /** Saved reusable casts (folders of characters). */
  characterLibrary: { folders: Array<Record<string, unknown>> }
  sceneLibrary: SceneLibrarySettings
  /**
   * Remembered media-viewer zoom, so the same detail can be inspected on every
   * new picture without re-zooming. Absent/1 = fitted.
   */
  viewerZoom?: ViewerZoomSettings
  standalone: StandaloneSettings
  /** Bypass Lumiverse and drive the image backend directly. */
  direct: DirectSettings
  autoClean: boolean
  /**
   * Replace every image at the end instead of one at a time.
   *
   * Each `updateMessage` makes the host re-render the bubble, and that re-render
   * scrolls to the end of the message — jarring while you are reading it. Writing
   * once per message costs the "image pops in as it finishes" feel but leaves the
   * view still. Off by default so the live behaviour is unchanged.
   */
  insertAllAtOnce: boolean
  autoFixPicFormat: boolean
  hideToasts: boolean
  separate: SeparateSettings
  /** Which LLM writes the prompts. Image generation is always the host's own. */
  planner: PlannerSettings
  /** The AI replacement editor's own direct call (connection, model, presets). */
  aiEditor: AiEditorSettings
  imageConnectionId: string
  imageModel: string
  /** The negative prompt every image starts from, before presets. */
  negativePrompt: string
  /** Max images generated per message. */
  maxPerMessage: number
  /** Run the prompt pipeline on native /sd prompts before generation. */
  filterNativeSd: boolean
  /** Wrap /imagine so extension-originated calls cannot bypass processing. */
  filterImagine: boolean
}

export const CHAR_PROMPT_SLOTS = 5

/**
 * The AI replacement editor's model call.
 *
 * This is a plain direct API call (`spindle.generate.raw`) — no roleplay
 * context, no preset assembly, no world book, no character card. The editor
 * only needs the task and the list; dragging the chat in is what made it slow,
 * made it fail on relays that answer SSE to a non-stream request, and made the
 * model see a story instead of an editing job.
 */
export interface AiEditorSettings {
  /** Connection profile id. Empty = the chat's/active connection. */
  connectionId: string
  /** Model override on that connection. Empty = the connection's own model. */
  model: string
  temperature: number
  /** Empty or 0 = the connection's own limit. */
  maxTokens: number
  /**
   * Saved task prompts ("macro presets"). A preset is the instruction text the
   * editor sends as the user turn, with `{{list}}` standing for the current
   * rules. One is ticked as active, so the same wording is reused every time.
   */
  presets: AiEditorPreset[]
  activePresetId: string
  /**
   * When true and a preset is active, the editor sends the macro text as the
   * whole request (after substituting the list) instead of the built-in
   * engineer prompt. Unchecked = use the built-in prompt and the preset is
   * only inserted into the text box.
   */
  usePreset: boolean
  /**
   * Turn limit for the automatic multi-turn pass. A long list may not fit in
   * one reply; the model that says "continue" gets up to this many turns.
   */
  maxTurns: number
}

export interface AiEditorPreset {
  id: string
  name: string
  /** Task text; `{{list}}` and `{{card}}` are replaced at send time. */
  prompt: string
  /** Replacement mode applied to every rule the plan touches. '' = leave. */
  replaceMode: string
  /** Replacement field the macro result lands in: tags | caption | krea2 | all. */
  field: string
}

export const DEFAULT_AI_EDITOR_PRESET: AiEditorPreset = {
  id: 'macro_default',
  name: 'Caption cleanup (character list)',
  prompt: [
    'You are given the list of captions of every character of the current card and a list of corrections to apply.',
    '',
    'Use a different format than the raw list: first the character name, then the rest in parentheses.',
    'Example input:',
    '"tokisaki kurumi, date a live, 1girl, lolita hairband, heterochromia, red eyes, yellow eyes, clock eyes, black hair, long hair, twintails, medium breasts, large breasts, cleavage, bare shoulders"',
    'Example output:',
    'tokisaki kurumi(date a live, heterochromia, red eyes, yellow eyes, clock eyes, black hair, long hair, twintails, medium breasts, large breasts,)',
    '',
    'Rules:',
    '- Keep the character name first, then parentheses with the remaining tags, comma separated, ending with a comma before the closing parenthesis.',
    '- Remove 1girl, cleavage, and any body-size/age wording that is not essential.',
    '- Remove hats and clothing; keep small accessories such as hair pin, hair ribbon, bunny ears.',
    '- Keep everything else that is essential: series, eyes, hair, skin, markings.',
    '- Do not invent tags that are not in the input.',
    '',
    'Now here is the list:',
    '{{list}}',
  ].join('\n'),
  replaceMode: 'first_full',
  field: 'caption',
}

export const DEFAULT_AI_EDITOR: AiEditorSettings = {
  connectionId: '',
  model: '',
  temperature: 0.3,
  maxTokens: 0,
  presets: [],
  activePresetId: '',
  usePreset: false,
  maxTurns: 8,
}

export const DEFAULT_PLANNER: PlannerSettings = {
  connectionId: '',
  model: '',
  presetId: '',
  mode: 'custom',
  temperature: 0.7,
  maxTokens: 900,
}

export const DEFAULT_DIRECT: DirectSettings = {
  enabled: false,
  activePresetId: '',
  presets: [],
  browseUrl: '',
  strictApply: false,
  width: 1024,
  height: 1024,
  masterRotation: 0,
}

export const DEFAULT_SETTINGS: Settings = {
  insertType: INSERT_TYPE.DISABLED,
  generationMode: 'together',
  presets: [],
  activePresetId: '',
  standalone: {
    enabled: false,
    viewerPlacement: 'float',
    contextSize: 5,
    imageCount: 3,
    slideshowSeconds: 5,
    profile: '',
    systemPrompt: '',
    includeCharacterCard: false,
    includeFirstMessage: false,
    includeExtensionPrompts: false,
    includeWorldInfo: false,
    hideBubble: false,
    autoGenerate: false,
    saveRawOutput: false,
  },
  promptInjection: {
    enabled: true,
    prompt: DEFAULT_PROMPT,
    regex: DEFAULT_REGEX_SOURCE,
    position: 'deep_system',
    depth: 0,
  },
  replacements: [],
  filters: [],
  charPrefixes: {},
  prefixes: { presets: [], activePresetId: '', positive: '', negative: '' },
  charPrompts: {},
  activeCharSlot: {},
  charSceneEnabled: {},
  charSceneCategories: {},
  repFolders: [],
  repCategories: [],
  folderCategories: {},
  characterLibrary: { folders: [] },
  replacementsEnabled: true,
  invertProcessingOrder: false,
  repFieldMode: 'tags',
  doubleCleaner: { mode: 'none', tags: '' },
  loraCleaner: true,
  sceneLibrary: { review: true, manual: false },
  viewerZoom: { scale: 1, nx: 0, ny: 0 },
  direct: DEFAULT_DIRECT,
  autoClean: false,
  insertAllAtOnce: false,
  autoFixPicFormat: false,
  hideToasts: false,
  separate: {
    enabled: true,
    imageCount: 1,
    contextSize: 1,
    slotPrompt:
      'Separate image mode: place exactly {{image_count}} image slot marker(s) in your roleplay response: {{image_slots}}. Place each marker on its own line after the paragraph or scene it illustrates, in chronological order. Use every marker exactly once. Do not write image prompts, URLs, Markdown images, HTML, or explanations inside the markers. The markers will be replaced with generated images after your response is complete.',
    promptPosition: 'deep_system',
    promptDepth: 0,
    profile: '',
  },
  imageConnectionId: '',
  imageModel: '',
  planner: {
    connectionId: '',
    model: '',
    presetId: '',
    mode: 'custom',
    temperature: 0.7,
    maxTokens: 900,
  },
  aiEditor: {
    connectionId: '',
    model: '',
    temperature: 0.3,
    maxTokens: 0,
    presets: [],
    activePresetId: '',
    usePreset: false,
    maxTurns: 8,
  },
  negativePrompt: '',
  maxPerMessage: 4,
  filterNativeSd: true,
  filterImagine: false,
}

export interface GalleryEntry {
  id: string
  url: string
  prompt: string
  messageId: string
  chatId: string
  charId: string | null
  createdAt: number
}

export interface BackendState {
  settings: Settings
  chatId: string | null
  charId: string | null
  charName: string | null
  /** Avatar URL/filename, used to derive the SillyTavern-compatible data key. */
  charAvatar?: string | null
  imageConnections: Array<{ id: string; name: string; provider: string; model: string; models?: string[] }>
  /** Text connections the planner may use (id/name/provider + models). */
  textConnections: PlannerConnection[]
  /** Loom presets the planner may use. */
  presetOptions: PlannerPreset[]
  /** Set when presetOptions is empty for a reason the user can act on. */
  presetOptionsNote?: string
  gallery: GalleryEntry[]
}

export interface PlannerConnection {
  id: string
  name: string
  provider: string
  model: string
  models: string[]
}

export interface PlannerPreset {
  id: string
  name: string
  provider: string
}

/**
 * A standalone run as the BACKEND knows it — the single source of truth.
 *
 * The run used to live in the studio's local variables (`studioBusy`,
 * `studioProgress`, `studioRunId`). Closing the window destroyed that state, so a
 * batch kept spending credits with nothing on screen showing "3 / 7", the Stop
 * button could not reach the loop inside the backend, and a second trigger could
 * start an overlapping batch. Everything about a run is therefore owned here and
 * echoed to whichever surfaces open.
 */
export interface StandaloneJob {
  /** Stable id; also the key the frontend uses to ignore foreign runs. */
  id: string
  chatId: string
  /** planning | generating | done | stopped | error */
  phase: 'planning' | 'generating' | 'done' | 'stopped' | 'error'
  /** Images finished (0-based count of completions). */
  done: number
  total: number
  /** Human status line, e.g. "Generating 3 / 7". */
  status: string
  /** The prompt currently in the image pipeline, first ~80 chars. */
  current?: string
  /** 'auto' when a finished reply started it, 'manual' when the user did. */
  origin: 'auto' | 'manual'
  startedAt: number
  /** Set once the run reaches a terminal phase. */
  endedAt?: number
  error?: string
  /** Images produced by this run. */
  generated: number
}

export interface RawOutput {
  savedAt: string
  chatId: string
  preset: string
  via: string
  requestMessages: number
  requestChars: number
  replyChars: number
  reply: string
  /** Chain-of-thought the host returned next to the reply, when it did. */
  reasoning?: string
  /** Planner note, e.g. "streamed: the relay ignored stream:false". */
  note?: string
  /** Set when the run failed before a reply existed (the raw error text). */
  error?: string
}

export type FrontendToBackend =
  | { type: 'hello'; chatId: string | null }
  | {
      /**
       * A settings patch. When `revision` is present the backend answers with
       * `state_saved` instead of a full state push, so the panel can confirm a
       * write without being reset to a fresh render mid-edit.
       */
      type: 'save_settings'
      patch: Record<string, unknown>
      revision?: number
      requestId?: string
    }
  | { type: 'save_replacement'; item: Replacement; requestId?: string }
  /** Read or clear the saved planner reply. */
  | { type: 'raw_output_get'; requestId: string }
  | { type: 'raw_output_clear'; requestId: string }
  | { type: 'delete_replacement'; id: string; requestId?: string }
  | { type: 'save_filter'; item: Filter; requestId?: string }
  | { type: 'delete_filter'; id: string; requestId?: string }
  | { type: 'run_message'; requestId: string; chatId: string; messageId: string; persist: boolean }
  | { type: 'rescan'; requestId: string; chatId: string; count: number; persist: boolean }
  | { type: 'gallery_get'; chatId: string | null }
  | { type: 'gallery_add'; chatId: string; messageId: string; url: string; prompt: string }
  | { type: 'gallery_remove'; chatId: string; id: string }
  | { type: 'gallery_clear'; chatId: string }
  | { type: 'list_characters'; requestId: string }
  | { type: 'direct_catalog'; requestId: string; url: string }
  | { type: 'direct_save_preset'; preset: DirectPreset }
  | { type: 'direct_delete_preset'; id: string }
  | { type: 'direct_test'; requestId: string; id: string }  | { type: 'resolve_chat'; requestId: string; chatId: string }
  | { type: 'scene_get'; chatId: string }
  | { type: 'scene_save'; chatId: string; entries: unknown[]; lastPrompts: string[]; manual?: boolean }
  | { type: 'planner_options'; requestId: string }
  | { type: 'separate_plan'; requestId: string; chatId: string; messageId: string; imageCount?: number; contextSize?: number }
  | { type: 'separate_apply'; chatId: string; messageId: string; images: Array<{ marker: string; url: string; slot: number }> }
  | { type: 'separate_generate'; requestId: string; chatId: string; prompt: string }
  | {
      /**
       * The AI replacement editor's model call: a plain direct API request
       * with only the task messages (no roleplay context, no preset).
       */
      type: 'ask_model'
      requestId: string
      /** Full conversation so far (system + user + assistant turns). */
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
      /** Multi-turn ceiling; the handler stops when the model stops asking. */
      maxTurns?: number
    }
  | { type: 'st_import'; requestId: string; path?: string; dryRun?: boolean; data?: unknown }
  | { type: 'st_seed'; requestId: string; chunk?: string; index?: number; total?: number }
  /** Ask for the stored SillyTavern snapshot (st-snapshot.json, or the empty bundled one). */
  | { type: 'st_snapshot_get'; requestId: string }
  | {
      type: 'standalone_run'
      requestId: string
      chatId: string
      request: string
      auto: boolean
      /** Planner output when the frontend already produced it. */
      prompts?: string[]
    }
  | { type: 'standalone_plan'; requestId: string; chatId: string; request: string; auto: boolean }
  /** Stop a run from any surface: the backend loop is the one that must obey. */
  | { type: 'standalone_stop'; chatId?: string | null; jobId?: string }
  /** Ask for the current job (a studio opened mid-run must be able to catch up). */
  | { type: 'standalone_status'; chatId?: string | null }

export type BackendToFrontend =
  | { type: 'state'; state: BackendState }
  | {
      /** Ack for a `save_replacement` / `save_filter` write. */
      type: 'rule_saved'
      requestId: string
      kind: 'replacement' | 'filter'
      id: string
      deleted?: boolean
      error?: string
    }
  | {
      /** Ack for a `save_settings` that carried a revision. */
      type: 'state_saved'
      requestId: string
      revision: number
      error?: string
    }
  | {
      type: 'planner_options_result'
      requestId: string
      connections: PlannerConnection[]
      presets: PlannerPreset[]
      note?: string
      error?: string
    }
  | { type: 'run_result'; requestId: string; generated: number; failed: number; error?: string }
  | { type: 'gallery'; chatId: string | null; entries: GalleryEntry[] }
  | { type: 'standalone_progress'; requestId: string; phase: string; done: number; total: number; message?: string; job?: StandaloneJob | null }
  | { type: 'standalone_result'; requestId: string; generated: number; exitStopped: boolean; error?: string; job?: StandaloneJob | null }
  /** Echo of the backend's authoritative job state; null = nothing running. */
  | { type: 'standalone_job'; chatId?: string | null; job: StandaloneJob | null }
  | { type: 'standalone_planned'; requestId: string; text: string; error?: string }
  | {
      type: 'chat_resolved'
      requestId: string
      characterId: string | null
      charName: string | null
      charAvatar: string | null
      error?: string
    }
  | {
      type: 'model_reply'
      requestId: string
      text: string
      error?: string
      note?: string
      /** Every assistant turn of the multi-turn pass, in order. */
      turns?: string[]
    }
  /** The last saved planner reply, for "open last raw output". */
  | {
      type: 'raw_output'
      requestId: string
      output?: RawOutput
      error?: string
    }
  | {
      type: 'scene_state'
      chatId: string
      entries: unknown[]
      lastPrompts: string[]
      manual: boolean
    }
  | {
      type: 'separate_planned'
      requestId: string
      plan?: Array<{ slot: number; prompt: string }>
      slots?: Array<{ number: number; marker: string }>
      error?: string
    }
  | { type: 'separate_applied'; ok: boolean; error?: string }
  | { type: 'separate_generated'; requestId: string; url?: string; error?: string }
  | {
      type: 'st_import_result'
      requestId: string
      ok: boolean
      error?: string
      counts?: {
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
      matched?: Array<{ name: string; characterName: string }>
      unmatched?: string[]
      patch?: Record<string, unknown>
    }
  | { type: 'st_seeded'; requestId: string }
  /** The stored SillyTavern snapshot; `data` is {} when the user has none. */
  | { type: 'st_snapshot_result'; requestId: string; data?: unknown; counts?: Record<string, number>; error?: string }
  | {
      type: 'character_list'
      requestId: string
      characters: Array<{ id: string; name: string; avatar?: string | null }>
      error?: string
    }
  | {
      type: 'direct_catalog_result'
      requestId: string
      catalog: {
        models: Array<{ value: string; name: string; title: string; hash: string }>
        vaes: string[]
        samplers: string[]
        schedulers: string[]
        presets: string[]
        textEncoders: string[]
        currentModel: string
        error?: string
        note?: string
        /** ComfyUI only: LoRA names, and the checkpoint / UNET lists it really has. */
        loras?: string[]
        checkpoints?: string[]
        unets?: string[]
      } | null
      error?: string
      note?: string
    }
  | { type: 'direct_test_result'; requestId: string; ok: boolean; note?: string; error?: string }
