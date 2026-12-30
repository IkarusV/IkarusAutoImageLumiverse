import type { SpindleFrontendContext, SpindleFloatWidgetHandle } from 'lumiverse-spindle-types'
import {
  DEFAULT_SETTINGS, DEFAULT_PLANNER, INSERT_TYPE, PROMPT_POSITIONS, type BackendState, type BackendToFrontend,
  type FrontendToBackend, type InsertType, type PromptPosition, type Settings, type DirectPreset,
  type RawOutput,
} from './settings'
import type { Filter, Replacement, MatchMode, ReplaceMode, FieldMode } from './prompt-engine'
import { joinPrefixStack, processPrompt, triggerKeywords } from './prompt-engine'
import { bareCharacterKey, characterKeyCandidates, pickByKeys } from './identity'
import {
  clampImageCount,
} from './standalone'
import {
  activePrefixes,
  applyPrefixPreset,
  deletePrefixPreset,
  deletePreset,
  ensurePrefixSettings,
  loadPreset,
  savePrefixPreset,
  savePreset,
  updatePrefixPreset,
} from './presets'
import { createViewer } from './viewer'
import { BUILTIN_TOKENS } from './comfy'
import { createSidebarGallery } from './sidebar-gallery'
import { parseZoom } from './zoom'
import { createManager } from './manager-ui'
import { characterSnapshot, loadEmbeddedData, seedStData as seedStSnapshot } from './st-autoimport'
import {
  SCENE_TYPES, SCENE_CATEGORY_ORDER, SCENE_CATEGORY_PLURAL, DEFAULT_SCENE_CATEGORIES,
  sceneTree, parseSceneTriggers, sceneNameTriggers, entryTriggersForDisplay, sceneEntryMatches,
  type SceneCategoryConfig, type SceneEntry,
} from './scenes'
import type { GenerationMode } from './settings'
import { DEFAULT_AI_EDITOR, PLANNER_MODES } from './settings'
import type { StandaloneJob } from './settings'

/** Character list requests resolved by the backend (ctx.characters has no list). */
const pendingCharacters = new Map<string, (value: Array<{ id: string; name: string }>) => void>()

function requestIdSafe(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

const STYLES = `
.iai-root { display: flex; flex-direction: column; gap: 10px; padding: 12px; color: var(--lumiverse-text); }
.iai-general { display: flex; flex-direction: column; gap: 10px; }
.iai-tabstrip { display: flex; gap: 6px; flex-wrap: wrap; }.iai-tab {
  padding: 5px 10px; cursor: pointer; font-size: 12px;
  background: var(--lumiverse-fill); color: var(--lumiverse-text-muted);
  border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius);
}
.iai-tab.active { color: var(--lumiverse-primary); border-color: var(--lumiverse-primary); }
/* In-panel name dialog. Window.prompt is suppressed inside the host shell, so
   saving a preset needed a real dialog rather than a browser one. */
.iai-modalback { position: fixed; inset: 0; z-index: 2147483000; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; padding: 20px; }
.iai-modal { width: min(380px, 100%); display: flex; flex-direction: column; gap: 9px; padding: 13px; box-sizing: border-box; background: var(--lumiverse-bg-elevated,#1c1c1f); border: 1px solid var(--lumiverse-border); border-radius: calc(var(--lumiverse-radius) + 2px); box-shadow: 0 16px 48px rgba(0,0,0,.55); }

/* ---- the sidebar gallery tab ----
   A drawer tab is inside the layout, so the chat column makes room for it and
   the image never has to hover over the text. Nothing here sets a width: the
   drawer does, and the stage fills it. */
.iasg-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: #0b0b0b; color: #e8e8e8; }
.iasg-head { display: flex; align-items: center; gap: 8px; padding: 7px 10px; flex: 0 0 auto;
  background: linear-gradient(90deg, #1b1410, #12100d); border-bottom: 1px solid rgba(255,255,255,.1); }
.iasg-title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.iasg-count { font-size: 10px; color: #a7a7a7; flex: 0 0 auto; }
.iasg-btn { background: #2a1d14; border: 1px solid #6d4c2a; color: #f0d3ac; border-radius: 6px;
  padding: 3px 8px; font-size: 11px; cursor: pointer; flex: 0 0 auto; }
.iasg-btn:hover { background: #3a2718; }
.iasg-auto { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: #f0d3ac; cursor: pointer; white-space: nowrap; flex: 0 0 auto; user-select: none; }
.iasg-auto .iasg-auto-box { margin: 0; accent-color: #c2803c; cursor: pointer; }
.iasg-auto-on { font-size: 9px; padding: 0 5px; border-radius: 999px; color: #0b0b0b; background: #c2803c; font-weight: 700; }
.iasg-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
/* Grid mode scrolls; stage mode must not, or the image gets a scrollbar it can
   never use. */
.iasg-body.iasg-grid { overflow-y: auto; display: grid; align-content: start;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; padding: 8px; }
.iasg-body.iasg-stage-body { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
/* The stage sizes itself from the picture (see viewer.ts); the sidebar only has
   to give it a box to be centred in. Do not set flex here: forcing it to grow
   put a landscape picture in a taller black frame, which is the wasted space. */
.iasg-stage-body .iav-stage { min-height: 0; }
/* In the drawer the chrome is always visible: there is no window to hover into,
   and the arrows are the main way through the set. */
.iasg-root .iav-head { display: none; }
.iasg-root .iav-nav, .iasg-root .iav-play, .iasg-root .iav-zoom-badge { opacity: 1; }
.iasg-root .iav-foot { flex-wrap: wrap; }
.iasg-root .iav-foot .iav-count { flex: 1 1 100%; white-space: normal; }
.iai-card {
  display: flex; flex-direction: column; gap: 10px; padding: 12px;
  background: var(--lumiverse-fill-subtle); border: 1px solid var(--lumiverse-border);
  border-radius: var(--lumiverse-radius);
}
.iai-title { font-weight: 600; }
.iai-row { display: flex; align-items: center; gap: 8px; }
.iai-row > label { flex: 1; }
.iai-field { display: flex; flex-direction: column; gap: 4px; }
.iai-field > span { font-size: 12px; color: var(--lumiverse-text-muted); }
.iai-input, .iai-select, .iai-area {
  width: 100%; padding: 6px 10px; color: var(--lumiverse-text);
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: var(--lumiverse-radius); font-family: inherit;
}
.iai-area { min-height: 90px; resize: vertical; font-family: var(--lumiverse-font-mono); font-size: 12px; }
.iai-btn {
  padding: 5px 10px; cursor: pointer; color: var(--lumiverse-text);
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: var(--lumiverse-radius);
}
.iai-btn:hover { background: var(--lumiverse-bg-elevated); }
.iai-btn.primary { color: var(--lumiverse-primary); border-color: var(--lumiverse-primary); }
.iai-btn.danger { color: var(--lumiverse-danger); border-color: var(--lumiverse-danger); }
.iai-hint { font-size: 12px; color: var(--lumiverse-text-muted); }
.iai-scope-section { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
.iai-scope-head {
  display: flex; align-items: center; gap: 8px; padding: 5px 2px;
  border-bottom: 1px solid var(--lumiverse-border);
}
.iai-scope-head > b { font-size: 12px; }
.iai-scope-head > .iai-hint { flex: 1; min-width: 0; text-align: right; }
/* Icon action buttons on a rule card, like the SillyTavern originals. */
.iai-actions { display: flex; align-items: center; gap: 3px; margin-left: auto; }
.iai-icon {
  width: 26px; height: 24px; padding: 0; display: inline-flex;
  align-items: center; justify-content: center; cursor: pointer;
  font-size: 13px; line-height: 1; color: var(--lumiverse-text);
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-icon:hover { background: var(--lumiverse-bg-elevated); border-color: var(--lumiverse-primary); }
.iai-icon.danger:hover { border-color: var(--lumiverse-danger); }
.iai-item.off { opacity: .55; }
.iai-item.off .name { text-decoration: line-through; }
/* Per-message generate button injected into the host's action row. */
.iai-msg-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0; margin: 0 2px; cursor: pointer;
  font-size: 12px; line-height: 1; color: var(--lumiverse-text-muted);
  background: transparent; border: 1px solid transparent; border-radius: 4px;
}
.iai-msg-btn:hover { color: var(--lumiverse-primary); border-color: var(--lumiverse-border); background: var(--lumiverse-fill); }
.iai-list { display: flex; flex-direction: column; gap: 6px; }
.iai-item {
  display: flex; flex-direction: column; gap: 4px; padding: 8px;
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-item .head { display: flex; align-items: center; gap: 8px; }
.iai-item .head .name { flex: 1; font-weight: 600; font-size: 13px; }
/* A collapsible group in the scene library: 50 outfits under one character must
   not turn the list into a wall of text. The summary line stays visible when
   collapsed and carries the character's own definition. It is built as stacked
   layers - name on its own full-width line, then the meta pills, then the
   definition - because one long row crushed the name to "Ko..." on a narrow
   drawer. */
.iai-group { display: flex; flex-direction: column; gap: 6px; }
.iai-group-head {
  display: flex; flex-direction: column; gap: 5px; padding: 7px 8px; cursor: pointer;
  background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-group-head:hover { border-color: var(--lumiverse-primary); }
.iai-group-top { display: flex; align-items: center; gap: 6px; }
.iai-group-top .caret { flex: 0 0 auto; width: 12px; text-align: center; font-size: 10px; color: var(--lumiverse-text-muted); }
.iai-group-top .name { flex: 1 1 auto; min-width: 0; font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.iai-group-top .iai-actions { margin-left: 0; flex: 0 0 auto; }
.iai-group-top .iai-btn { padding: 2px 7px; font-size: 11px; white-space: nowrap; }
.iai-group-top .iai-icon { width: 24px; height: 22px; }
.iai-group-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; padding-left: 18px; }
.iai-group-meta .brief { flex: 1 1 100%; min-width: 0; font-size: 11px; color: var(--lumiverse-text-muted); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.iai-group-body { display: flex; flex-direction: column; gap: 6px; padding-left: 14px; border-left: 1px solid var(--lumiverse-border); margin-left: 6px; }
.iai-scene-head { display: flex; gap: 6px; align-items: center; }
.iai-scene-head > input { flex: 1 1 auto; min-width: 0; }
.iai-scene-head > button { flex: 0 0 auto; white-space: nowrap; }
.iai-item .triggers { font-size: 11px; }
.iai-item .meta { font-size: 11px; color: var(--lumiverse-text-muted); }
.iai-pill {
  font-size: 10px; padding: 1px 6px; border-radius: 999px;
  border: 1px solid var(--lumiverse-border); color: var(--lumiverse-text-muted);
}
.iai-ok { color: var(--lumiverse-success); }
.iai-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
.iai-cell { position: relative; aspect-ratio: 1 / 1; overflow: hidden; border-radius: calc(var(--lumiverse-radius) - 2px); border: 1px solid var(--lumiverse-border); }
.iai-thumb { width: 100%; height: 100%; object-fit: cover; cursor: zoom-in; display: block; }
.iai-cell-x {
  position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0;
  font-size: 11px; line-height: 16px; cursor: pointer; color: var(--lumiverse-danger);
  background: var(--lumiverse-bg-elevated); border: 1px solid var(--lumiverse-border); border-radius: 999px;
}
.iai-viewer { display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; padding: 8px; color: var(--lumiverse-text); }
.iai-stage {
  flex: 1; min-height: 0; overflow: auto; display: flex; align-items: center; justify-content: center;
  background: var(--lumiverse-fill-subtle); border: 1px solid var(--lumiverse-border);
  border-radius: calc(var(--lumiverse-radius) - 2px);
}
.iai-full { max-width: 100%; max-height: 100%; transition: transform .12s ease; transform-origin: center center; }
.iai-studio { display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; min-height: 0; padding: 10px; color: var(--lumiverse-text); box-sizing: border-box; }
/* The host mounts our root inside its own content box, which does not stretch
   its children — without an explicit 100% the panel collapses to content height. */
.iai-studio, .its-player { align-self: stretch; }
.iai-studio-head { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.iai-studio-head > b { flex: 1; }
.iai-studio-tabs { display: flex; gap: 6px; flex: 0 0 auto; }
.iai-studio-tabs .iai-tab { flex: 1; text-align: center; }
.iai-studio-bar { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; font-size: 12px; }
.iai-studio-bar > button { margin-left: auto; }
.iai-studio-gallery { flex: 1; min-height: 0; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; align-content: start; }
.iai-studio-cell { margin: 0; display: flex; flex-direction: column; gap: 3px; }
.iai-studio-cell .iai-thumb { height: 110px; }
.iai-studio-cell figcaption { display: flex; gap: 4px; justify-content: flex-end; }
.iai-studio-cell figcaption button { padding: 0 6px; font-size: 11px; }
.iai-studio-chat { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.iai-studio-line { padding: 6px 8px; border-radius: calc(var(--lumiverse-radius) - 2px); }
.iai-studio-line.user { background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border); }
.iai-studio-line.assistant { color: var(--lumiverse-text-muted); }
.iai-studio-foot { display: flex; gap: 6px; align-items: stretch; flex: 0 0 auto; }
.iai-studio-foot > textarea { flex: 1; min-width: 0; min-height: 46px; }
.iai-studio-foot > button { align-self: stretch; }
.iai-err { color: var(--lumiverse-danger); }
`

const ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4 4 3 3-2 4 3"/></svg>'
/** The gallery tab's icon: stacked frames, distinct from the settings tab. */
const GALLERY_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="14" height="12" rx="2"/><path d="M7 4h12a2 2 0 0 1 2 2v10"/><circle cx="7.5" cy="11" r="1.3"/><path d="m3.5 17 4-3 3 2 2-1.5 4.5 3"/></svg>'

type TabKey = 'global' | 'character'
/** Which rule list the character tab is showing. SillyTavern's two sub-tabs. */
type RuleView = 'replacements' | 'filters'

const REPLACE_MODES: ReplaceMode[] = ['first', 'all', 'first_full']
const MATCH_MODES: MatchMode[] = ['OR', 'AND', 'XOR', 'NOR', 'CHILD']

export function setup(ctx: SpindleFrontendContext): () => void {
  const removeStyle = ctx.dom.addStyle(STYLES)

  const tab = ctx.ui.registerDrawerTab({
    id: 'ikarus_auto_image_tab',
    title: 'Ikarus Auto Image',
    shortName: 'AutoImg',
    description: 'Pic-tag prompts, replacements, filters and per-character prompts',
    keywords: ['image', 'sd', 'pic', 'prompt', 'danbooru', 'tags'],
    iconSvg: ICON,
  })

  const root = document.createElement('div')
  root.className = 'iai-root'
  tab.root.appendChild(root)

  /**
   * The gallery viewer as its own drawer tab.
   *
   * Registered up front, like the settings tab, so switching it on needs no
   * reload. It shares the stage with the float viewer, so arrows, slideshow, zoom
   * and the remembered framing are identical; only the container differs.
   */
  const viewerTab = ctx.ui.registerDrawerTab({
    id: 'ikarus_auto_image_gallery',
    title: 'Ikarus Image Gallery',
    shortName: 'Gallery',
    headerTitle: 'Gallery',
    description: 'Full-size image viewer for this chat, inside the sidebar',
    keywords: ['gallery', 'image', 'viewer', 'slideshow', 'zoom', 'preview'],
    iconSvg: GALLERY_ICON,
  })
  const viewerTabRoot = document.createElement('div')
  viewerTabRoot.className = 'iai-root'
  viewerTab.root.appendChild(viewerTabRoot)


  let state: BackendState = {
    settings: structuredClone(DEFAULT_SETTINGS),
    chatId: null,
    charId: null,
    charName: null,
    charAvatar: null,
    imageConnections: [],
    textConnections: [],
    presetOptions: [],
    gallery: [],
  }
  let activeTab: TabKey = 'global'
  /** Which of the character tab's two lists is showing. */
  let ruleView: RuleView = 'replacements'
  /**
   * Scene library UI state, kept across re-renders.
   *
   * Groups are collapsed by default: a character with fifty outfits must show
   * one summary line, not fifty editable boxes. `expanded` remembers per card
   * which groups the user opened; the search box opens every matching group
   * without clearing those choices.
   */
  let sceneExpanded = new Set<string>()
  let sceneSearch = ''
  let notice = ''
  let busy = false
  /** Direct-backend browsing state, mirrored across re-renders. */
  let directNotice = ''
  /**
   * The catalog lists currently in `catalog` belong to this backend: the key is
   * `kind|url` of the request that filled them. Reading the lists again is
   * needed whenever the active preset's kind or URL changes, so a ComfyUI preset
   * never shows A1111 lists (and the other way round).
   */
  let catalogKey = ''
  let catalogKind: 'sdapi' | 'comfy' | '' = ''
  let catalogLoading = false
  /** requestId of the catalog read whose answer is still wanted. */
  let catalogRequestKey = ''
  /** Last error text when a read failed (kept so a repaint can show it and retry). */
  let catalogError = ''
  /**
   * The direct-preset editor's draft object.
   *
   * renderDirectCard() runs on every render() and rebuilds every input, so the
   * object the inputs write into has to outlive a repaint. Before this, `edit`
   * was `active` or a fresh `blankDirectPreset()` per render: choosing "ComfyUI"
   * in the Provider select called render() and the select was straight back on
   * Forge Neo, because the draft that had been switched was thrown away.
   * The draft is kept until the stored preset changes underneath it.
   */
  let directDraft: DirectPreset | null = null
  /** JSON of the stored preset the draft was copied from ('' for a blank draft). */
  let directDraftSource = ''
  const catalog = {
    models: [] as Array<{ value: string; name: string; title: string; hash: string }>,
    vaes: [] as string[],
    samplers: [] as string[],
    schedulers: [] as string[],
    presets: [] as string[],
    textEncoders: [] as string[],
    loras: [] as string[],
    checkpoints: [] as string[],
    unets: [] as string[],
    currentModel: '',
    error: '',
  }
  const editing = { replacement: null as Replacement | null, filter: null as Filter | null }
  /** Live filter text for the replacements list. */
  let repFilter = ''
  /** Per-chat scene library, mirrored from chat metadata. */
  let sceneEntries: SceneEntry[] = []
  let sceneLastPrompts: string[] = []
  /** The chat's lock flag, mirrored from chat metadata alongside the entries. */
  let sceneManual = false
  /** Prompt tester state (survives re-renders). */
  let testerPrompt = ''
  let testerNegative = ''
  let testerOutput: string | null = null
  let testerNegativeOutput = ''

  const s = () => state.settings

  /**
   * Opt-in re-render subscribers.
   *
   * `save()` is optimistic AND notifies every live surface — panel, modals,
   * studio, viewer — so pressing "+" repaints immediately instead of waiting for
   * the backend echo (which modal/studio UI never received at all, hence the
   * "close and reopen to see it" behaviour).
   */
  const settingsListeners = new Set<() => void>()

  function onSettingsChanged(listener: () => void): () => void {
    settingsListeners.add(listener)
    return () => settingsListeners.delete(listener)
  }

  function notifySettingsChanged(): void {
    for (const listener of [...settingsListeners]) {
      try {
        listener()
      } catch {
        /* one broken surface must not block the others */
      }
    }
  }

  /** Deep-merge a patch so nested settings keep their siblings. */
  function mergeSettings(base: Settings, patch: Record<string, unknown>): Settings {
    const out = { ...(base as unknown as Record<string, unknown>) }
    for (const [key, value] of Object.entries(patch)) {
      const current = out[key]
      const bothObjects =
        value && typeof value === 'object' && !Array.isArray(value)
        && current && typeof current === 'object' && !Array.isArray(current)
      out[key] = bothObjects
        ? mergeSettings(current as Settings, value as Record<string, unknown>)
        : value
    }
    return out as unknown as Settings
  }

  /** Ask the backend to re-send its state (used after a refused write). */
  function reloadState(): void {
    ctx.sendToBackend({ type: 'hello', chatId: state.chatId } satisfies FrontendToBackend)
  }

  /**
   * Writes in flight, keyed by revision.
   *
   * `save()` used to fire `save_settings` and never hear back; the backend then
   * pushed a whole new state on every write, which re-rendered the panel and
   * dropped whatever was still in a field. Saves now carry a revision and the
   * backend answers with a small ack, so the panel is only repainted by its own
   * explicit `render()` calls and never loses an in-progress edit.
   */
  const pendingSaves = new Map<number, { patch: Record<string, unknown>; resolve: () => void }>()
  let saveRevision = 0
  /** Set when the backend rejects a write, so the UI can say so instead of lying. */
  let saveError = ''

  function save(patch: Record<string, unknown>): void {
    // Apply locally first: the UI must reflect the change on the same tick.
    state.settings = mergeSettings(state.settings, patch)
    const revision = ++saveRevision
    pendingSaves.set(revision, { patch, resolve: () => undefined })
    // A save that never gets an ack must not leak the map forever.
    window.setTimeout(() => pendingSaves.delete(revision), 30_000)
    ctx.sendToBackend({
      type: 'save_settings',
      patch,
      revision,
      requestId: requestIdSafe(),
    } satisfies FrontendToBackend)
    notifySettingsChanged()
  }

  /** Persist the per-chat scene library through the backend. */
  function persistScene(): void {
    if (!state.chatId) return
    ctx.sendToBackend({
      type: 'scene_save',
      chatId: state.chatId,
      entries: sceneEntries,
      lastPrompts: sceneLastPrompts,
      // Sent so a manual switch can never be undone by a later panel save.
      manual: sceneManual,
    } as unknown as FrontendToBackend)
  }

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  /**
   * Ask for a name.
   *
   * `window.prompt` is not usable here: inside the host shell it is suppressed and
   * returns `null`, so "Save preset" quietly did nothing at all. This is a real
   * in-panel dialog instead.
   */
  function askName(title: string, initial: string, confirmLabel: string): Promise<string | null> {
    return new Promise((resolve) => {
      const back = el('div', 'iai-modalback')
      const box = el('div', 'iai-modal')
      box.appendChild(el('div', 'iai-title', title))
      const input = el('input', 'iai-input') as HTMLInputElement
      input.value = initial
      input.placeholder = 'Name'
      box.appendChild(input)
      const foot = el('div', 'iai-row')
      const done = (value: string | null): void => {
        back.remove()
        resolve(value)
      }
      foot.append(button(confirmLabel, () => done(input.value.trim() || null), 'primary'), button('Cancel', () => done(null)))
      box.appendChild(foot)
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          done(input.value.trim() || null)
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          done(null)
        }
      })
      back.appendChild(box)
      back.addEventListener('click', (event) => {
        if (event.target === back) done(null)
      })
      document.body.appendChild(back)
      input.focus()
      input.select()
    })
  }

  /**
   * Custom token value dialog: Set, Delete (only when the token already has a
   * value) or Cancel. Resolves to { value }, { remove: true } or null.
   */
  function askTokenValue(title: string, initial: string, allowDelete: boolean): Promise<{ value?: string; remove?: boolean } | null> {
    return new Promise((resolve) => {
      const back = el('div', 'iai-modalback')
      const box = el('div', 'iai-modal')
      box.appendChild(el('div', 'iai-title', title))
      const input = el('input', 'iai-input') as HTMLInputElement
      input.value = initial
      input.placeholder = 'Value'
      box.appendChild(input)
      const foot = el('div', 'iai-row')
      foot.style.flexWrap = 'wrap'
      const done = (value: { value?: string; remove?: boolean } | null): void => {
        back.remove()
        resolve(value)
      }
      foot.appendChild(button('Set', () => done({ value: input.value.trim() }), 'primary'))
      if (allowDelete) foot.appendChild(button('Delete', () => done({ remove: true }), 'danger'))
      foot.appendChild(button('Cancel', () => done(null)))
      box.appendChild(foot)
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          done({ value: input.value.trim() })
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          done(null)
        }
      })
      back.appendChild(box)
      back.addEventListener('click', (event) => {
        if (event.target === back) done(null)
      })
      document.body.appendChild(back)
      input.focus()
      input.select()
    })
  }

  /** `<option>` with a value and a label. */
  function optionFor(value: string, label: string): HTMLOptionElement {
    const opt = document.createElement('option')
    opt.value = value
    opt.textContent = label
    return opt
  }

  /** Last path segment of a Forge module path, for readable labels. */
  function shortPath(path: string): string {
    const parts = String(path ?? '').split(/[\\/]/).filter(Boolean)
    return parts.length ? parts[parts.length - 1] : String(path ?? '')
  }

  /** A fresh direct preset bound to the URL the user is already browsing. */
  function blankDirectPreset(): DirectPreset {
    return {
      id: `direct_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      name: '',
      apiUrl: catalog.currentModel ? s().direct.browseUrl : (s().direct.presets[0]?.apiUrl ?? ''),
      kind: 'sdapi',
      model: '',
      forgePreset: '',
      vae: '',
      modules: [],
      width: 1024,
      height: 1024,
      steps: 24,
      cfg: 4.5,
      dcfg: 0,
      sampler: '',
      scheduler: '',
      clipSkip: 1,
      positiveHead: '',
      negativeHead: '',
      negative: '',
      options: {},
      workflow: '',
      vars: {},
    }
  }

  function card(titleText?: string): HTMLElement {    const node = el('div', 'iai-card')
    if (titleText) node.appendChild(el('div', 'iai-title', titleText))
    return node
  }

  function field(label: string, node: HTMLElement, hint?: string): HTMLElement {
    const wrap = el('div', 'iai-field')
    wrap.appendChild(el('span', undefined, label))
    wrap.appendChild(node)
    if (hint) wrap.appendChild(el('div', 'iai-hint', hint))
    return wrap
  }

  function textInput(value: string, commit: (v: string) => void, mono = false): HTMLInputElement {
    const input = el('input', mono ? 'iai-input mono' : 'iai-input')
    input.value = value
    input.addEventListener('change', () => commit(input.value))
    return input
  }

  function area(value: string, commit: (v: string) => void): HTMLTextAreaElement {
    const node = el('textarea', 'iai-area')
    node.value = value
    node.addEventListener('change', () => commit(node.value))
    return node
  }

  /**
   * Numeric field with no ceiling by default.
   *
   * Counts here are the user's call: 40 images, 200 context messages, whatever
   * they want. A cap only exists when a value is genuinely invalid for a
   * provider (temperature above 2 is rejected upstream), never because a
   * number felt large.
   */
  function numberInput(value: number, commit: (v: number) => void, min = 0, max?: number): HTMLInputElement {
    const input = el('input', 'iai-input')
    input.type = 'number'
    input.min = String(min)
    if (typeof max === 'number') input.max = String(max)
    input.value = String(value)
    input.addEventListener('change', () => {
      const next = Number(input.value)
      if (!Number.isFinite(next)) {
        commit(value)
        return
      }
      const floored = Math.max(min, next)
      commit(typeof max === 'number' ? Math.min(max, floored) : floored)
    })
    return input
  }

  /**
   * Segmented control for the tags / caption / krea2 column choice.
   *
   * A plain <select> hid the current mode and every option behind a click, so a
   * mis-set mode looked like "my replacements do nothing". All three are visible
   * and the active one is highlighted.
   */
  function fieldModePicker(value: FieldMode, commit: (v: FieldMode) => void): HTMLElement {
    const FieldModes: FieldMode[] = ['tags', 'caption', 'krea2']
    const wrap = el('div', 'iai-row')
    for (const mode of FieldModes) {
      const active = mode === value
      const node = el('button', `iai-tab${active ? ' active' : ''}`, mode)
      node.title = mode === 'tags'
        ? 'Use each rule’s Replacement column'
        : mode === 'caption'
          ? 'Use each rule’s Caption variant column'
          : 'Use each rule’s Krea variant column'
      node.addEventListener('click', () => commit(mode))
      wrap.appendChild(node)
    }
    wrap.appendChild(el('span', 'iai-pill', `active: ${value}`))
    return wrap
  }

  function selectInput<T extends string>(value: T, options: readonly T[], commit: (v: T) => void): HTMLSelectElement {    const node = el('select', 'iai-select')
    for (const option of options) {
      const opt = el('option')
      opt.value = option
      opt.textContent = option
      node.appendChild(opt)
    }
    node.value = value
    node.addEventListener('change', () => commit(node.value as T))
    return node
  }

  function toggleRow(label: string, checked: boolean, commit: (v: boolean) => void): HTMLElement {
    const row = el('div', 'iai-row')
    row.appendChild(el('label', undefined, label))
    const box = el('input')
    box.type = 'checkbox'
    box.checked = checked
    box.addEventListener('change', () => commit(box.checked))
    row.appendChild(box)
    return row
  }

  function button(label: string, onClick: () => void, variant?: 'primary' | 'danger'): HTMLButtonElement {    const node = el('button', variant ? `iai-btn ${variant}` : 'iai-btn', label)
    node.addEventListener('click', onClick)
    return node
  }

  // ------------------------------------------------------------- tabs ------

  function renderTabStrip(): HTMLElement {
    const wrap = el('div')
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;'

    // Two tabs, like the SillyTavern panel: Global and this character. Nothing
    // else needs a tab — settings, prompt injection, rules and the gallery all
    // fit on the Global page, and the character page holds that card's own
    // rules, filters and personalised prompt. More tabs made the panel harder to
    // use, not easier.
    const strip = el('div', 'iai-tabstrip')
    const tabs: Array<[TabKey, string]> = [
      ['global', 'Global'],
      ['character', state.charName ? state.charName : 'Character'],
    ]
    for (const [key, label] of tabs) {
      const node = el('button', key === activeTab ? 'iai-tab active' : 'iai-tab', label)
      if (key === 'character' && !state.charId) node.title = 'Open a chat to edit this card’s rules and prompt'
      node.addEventListener('click', () => { activeTab = key; render() })
      strip.appendChild(node)
    }
    wrap.appendChild(strip)
    return wrap
  }

  // ----------------------------------------------------------- general -----

  /**
   * Direct backend card.
   *
   * The host cannot switch A1111/Forge checkpoints (it puts `model` in the body,
   * which the server ignores). This is the escape hatch: talk to Forge directly,
   * apply the checkpoint through /sdapi/v1/options, and upload the result back so
   * the gallery and ownership still work.
   */
  /** Drop the lists of the other provider family (they do not describe this one). */
  function clearCatalog(): void {
    catalog.models = []
    catalog.vaes = []
    catalog.samplers = []
    catalog.schedulers = []
    catalog.presets = []
    catalog.textEncoders = []
    catalog.loras = []
    catalog.checkpoints = []
    catalog.unets = []
    catalog.currentModel = ''
    catalog.error = ''
  }

  function renderDirectCard(): HTMLElement {
    const direct = s().direct
    const wrap = card('Image backend (direct)')

    // Fetch the server's lists the first time this card is shown, so the pickers
    // are populated without the user having to press "Read backend" first.
    // The request carries the KIND too: an A1111 server answers /sdapi/v1/*
    // lists, a ComfyUI server answers /object_info/<node> lists. Caching by
    // "kind|url" means switching a preset from Forge Neo to ComfyUI (or to
    // another server) reads the right lists instead of showing the old ones.
    // The call happens below, against the DRAFT being edited (not the stored
    // preset): a blank draft being turned into a ComfyUI preset must read its
    // own URL, not the active A1111 preset's.
    function ensureCatalog(preset: DirectPreset | undefined, urlOverride?: string): void {
      const kind: 'sdapi' | 'comfy' = preset?.kind === 'comfy' ? 'comfy' : 'sdapi'
      const url = urlOverride ?? preset?.apiUrl ?? s().direct.browseUrl ?? ''
      if (!url) return
      const key = `${kind}|${url}`
      // One read per kind|url: the same key again (including a FAILED one) waits
      // for the user's "Read backend" click instead of hammering a dead URL on
      // every repaint.
      if (key === catalogKey) return
      // The lists belong to the other provider family: drop them so the
      // pickers never show A1111 names in a ComfyUI preset (or the reverse).
      if (catalogKind && catalogKind !== kind) clearCatalog()
      // A request may still be running for the OLD kind|url (the user switched
      // provider while A1111 lists were on their way). Supersede it: its answer
      // is ignored when it lands (see the result handler), and the new read is
      // sent right away — waiting for the old one would show the wrong lists.
      catalogLoading = true
      catalogKind = kind
      catalogKey = key
      catalogError = ''
      catalogRequestKey = requestId()
      ctx.sendToBackend({
        type: 'direct_catalog',
        requestId: catalogRequestKey,
        url,
        kind,
        // A ComfyUI preset is not the "sdapi" family even when its URL is a
        // /sdapi route; the backend only needs to know whether to ask
        // /object_info instead of /sdapi/v1/sd-models.
      } as unknown as FrontendToBackend)
    }

    const toggle = el('input') as HTMLInputElement
    toggle.type = 'checkbox'
    toggle.checked = direct.enabled
    toggle.addEventListener('change', () => {
      save({ direct: { ...s().direct, enabled: toggle.checked } })
      render()
    })
    const toggleRow = el('div', 'iai-row')
    toggleRow.append(toggle, el('span', undefined, 'Bypass Lumiverse and do image generation directly to the image backend'))
    wrap.appendChild(field('Direct generation', toggleRow,
      'Bypass Lumiverse image generation and talk straight to your own server (Forge Neo, ComfyUI). Each preset holds one server + its settings.'))

    // ---- preset picker ----------------------------------------------------
    const pick = el('select', 'iai-select') as HTMLSelectElement
    const none = el('option') as HTMLOptionElement
    none.value = ''
    none.textContent = direct.presets.length ? '-- Use the direct preset --' : '-- No presets yet --'
    pick.appendChild(none)
    for (const preset of direct.presets) {
      const opt = el('option') as HTMLOptionElement
      opt.value = preset.id
      opt.textContent = `${preset.name}${preset.model ? ` · ${preset.model}` : ''}`
      pick.appendChild(opt)
    }
    pick.value = direct.activePresetId
    pick.addEventListener('change', () => {
      save({ direct: { ...s().direct, activePresetId: pick.value } })
      render()
    })
    wrap.appendChild(field('Preset in use', pick,
      'An “anima” preset, a “krea2” preset, etc. Each one carries its own checkpoint, sampler and steps.'))

    // ---- generation size: one control for every preset ---------------------
    const directNow = s().direct
    const sizeRow = el('div', 'iai-row')
    const sizeNumber = (value: number, commit: (n: number) => void): HTMLInputElement => {
      const input = el('input', 'iai-input') as HTMLInputElement
      input.type = 'number'
      input.min = '64'
      input.max = '4096'
      input.step = '64'
      input.value = String(value)
      input.addEventListener('change', () => {
        const parsed = Number(input.value)
        commit(Number.isFinite(parsed) ? Math.min(4096, Math.max(64, parsed)) : 1024)
      })
      return input
    }
    sizeRow.append(
      sizeNumber(directNow.width, (n) => { save({ direct: { ...s().direct, width: n } }); render() }),
      el('span', undefined, '×'),
      sizeNumber(directNow.height, (n) => { save({ direct: { ...s().direct, height: n } }); render() }),
    )
    // The two sizes people actually use, so a portrait/landscape swap is one click.
    const presets1024 = el('div', 'iai-row')
    for (const [label, w, h] of [['Portrait 832×1216', 832, 1216], ['Landscape 1216×832', 1216, 832], ['Square 1024×1024', 1024, 1024]] as Array<[string, number, number]>) {
      presets1024.appendChild(button(label, () => {
        save({ direct: { ...s().direct, width: w, height: h } })
        render()
      }))
    }
    const rotationSelect = selectInput<'0' | '90' | '180' | '270'>(
      String((directNow.masterRotation ?? 0)) as '0' | '90' | '180' | '270',
      ['0', '90', '180', '270'],
      (v) => save({ direct: { ...s().direct, masterRotation: Number(v) } }),
    )
    sizeRow.appendChild(el('span', undefined, 'rotation'))
    sizeRow.appendChild(rotationSelect)
    wrap.appendChild(field('Size (all presets)', sizeRow,
      'Shared by every preset, so changing it once changes the picture size everywhere. Presets keep their own size only as a fallback.'))
    wrap.appendChild(presets1024)

    // ---- the editor -------------------------------------------------------
    // The draft survives repaints: picking another provider (or loading catalog
    // lists) calls render(), and a draft rebuilt from the stored preset each time
    // would throw the choice away. It is re-copied only when the stored preset
    // itself changed (pick another preset, save, or delete), or when the card is
    // reopened for a different preset.
    const active = direct.presets.find((preset) => preset.id === direct.activePresetId)
    const storedJson = active ? JSON.stringify(active) : ''
    if (!directDraft || directDraftSource !== storedJson || (active && directDraft.id !== active.id)) {
      directDraft = active ? (JSON.parse(storedJson) as DirectPreset) : blankDirectPreset()
      directDraftSource = storedJson
    }
    // A blank draft can be created before the backend state arrives (presets still
    // empty), which left its URL blank for good. Borrow one once the lists exist.
    if (!active && directDraft && !directDraft.apiUrl) {
      directDraft.apiUrl = directDraft.kind === 'comfy' ? (s().direct.browseUrl || '') : (s().direct.presets[0]?.apiUrl ?? s().direct.browseUrl ?? '')
    }
    const edit = directDraft

    // Populate the pickers for the draft being edited (one read per kind|url).
    if (direct.enabled) ensureCatalog(edit)

    const nameInput = textInput(edit.name, (v) => { edit.name = v })
    const urlInput = textInput(edit.apiUrl, (v) => {
      edit.apiUrl = v
      // A different server has different lists: re-read them for this preset.
      ensureCatalog(edit, v)
    })
    urlInput.placeholder = 'http://127.0.0.1:7860'

    const modelSelect = el('select', 'iai-select') as HTMLSelectElement
    const modelCustom = textInput(edit.model, (v) => { edit.model = v })
    modelCustom.placeholder = 'unet_DeltaMix 3.8B V8'

    const vaeSelect = el('select', 'iai-select') as HTMLSelectElement
    // Text encoder is a separate picker: Forge Neo stores both encoders and VAEs
    // in forge_additional_modules, so the two lists overlap by name.
    const teSelect = el('select', 'iai-select') as HTMLSelectElement
    const note = el('div', 'iai-hint')
    const samplerSelect = el('select', 'iai-select') as HTMLSelectElement
    samplerSelect.appendChild(optionFor('', '(backend default)'))
    const schedulerSelect = el('select', 'iai-select') as HTMLSelectElement
    schedulerSelect.appendChild(optionFor('', '(backend default)'))
    samplerSelect.value = edit.sampler
    schedulerSelect.value = edit.scheduler
    samplerSelect.addEventListener('change', () => { edit.sampler = samplerSelect.value })
    schedulerSelect.addEventListener('change', () => { edit.scheduler = schedulerSelect.value })

    /** Rebuild the sampler/scheduler selects from whatever the catalog holds. */
    function fillSamplers(): void {
      for (const [select, values, current] of [
        [samplerSelect, catalog.samplers, edit.sampler],
        [schedulerSelect, catalog.schedulers, edit.scheduler],
      ] as Array<[HTMLSelectElement, string[], string]>) {
        select.textContent = ''
        select.appendChild(optionFor('', '(backend default)'))
        for (const name of values) select.appendChild(optionFor(name, name))
        // Keep an unknown value visible instead of losing it on save.
        if (current && !values.includes(current)) {
          select.appendChild(optionFor(current, `${current} (not listed)`))
        }
        select.value = current
      }
    }
    fillSamplers()

    function fillCatalog(): void {
      modelSelect.textContent = ''
      modelSelect.appendChild(optionFor('', '(current / unchanged)'))
      for (const model of catalog.models) {
        // The option value MUST be the settable checkpoint string, not model_name.
        modelSelect.appendChild(optionFor(model.value, model.title.replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, '')))
      }
      const known = catalog.models.find((model) => model.value === edit.model)
      modelSelect.value = known ? known.value : ''
      modelSelect.onchange = () => {
        edit.model = modelSelect.value
        modelCustom.value = modelSelect.value
      }

      vaeSelect.textContent = ''
      vaeSelect.appendChild(optionFor('', '(leave the server’s VAE)'))
      vaeSelect.appendChild(optionFor('Automatic', 'Automatic (bake-in)'))
      for (const path of catalog.vaes) vaeSelect.appendChild(optionFor(path, shortPath(path)))
      // A VAE saved before the list loaded must not silently reset.
      if (edit.vae && edit.vae !== 'Automatic' && !catalog.vaes.includes(edit.vae)) {
        vaeSelect.appendChild(optionFor(edit.vae, `${shortPath(edit.vae)} (not listed)`))
      }
      vaeSelect.value = edit.vae === '' ? '' : edit.vae
      vaeSelect.onchange = () => { edit.vae = vaeSelect.value }

      // Text encoder / additional modules: Forge Neo puts these in the same
      // `forge_additional_modules` folder pool as the VAE, which is why the two
      // lists look alike. They are separate fields here so a checkpoint that
      // needs a Qwen text encoder can be selected without touching the VAE.
      const current = edit.modules ?? []
      teSelect.textContent = ''
      teSelect.appendChild(optionFor('', '(none — the model’s own)'))
      for (const path of catalog.textEncoders) teSelect.appendChild(optionFor(path, shortPath(path)))
      for (const path of current) {
        if (!catalog.textEncoders.includes(path)) {
          teSelect.appendChild(optionFor(path, `${shortPath(path)} (not listed)`))
        }
      }
      // A single encoder is the normal case; a multi-select would be noise here.
      teSelect.multiple = false
      teSelect.value = current[0] ?? ''
      teSelect.onchange = () => {
        const picked = teSelect.value
        edit.modules = picked ? [picked, ...current.filter((m) => /vae/i.test(m))] : current.filter((m) => /vae/i.test(m))
      }

      // A real list means the user should be picking, not typing. The escape
      // hatch below stays available for a stale catalog.
      const listed = catalog.models.length + catalog.samplers.length + catalog.schedulers.length + catalog.vaes.length
      note.textContent = listed
        ? `Loaded ${catalog.models.length} checkpoints, ${catalog.samplers.length} samplers, ${catalog.schedulers.length} schedulers, ${catalog.vaes.length} VAEs, ${catalog.textEncoders.length} text encoders.`
        : 'No lists loaded yet — press “Read backend” to fetch this server’s models, samplers, VAEs and text encoders.'
    }
    fillCatalog()

    const moduleList = el('div', 'iai-hint')
    const paintModules = (): void => {
      const list = edit.modules.length ? edit.modules.map(shortPath).join(' + ') : '(none — the model’s own)'
      moduleList.textContent = `Modules: ${list}`
    }
    paintModules()

    const number = (value: number, set: (n: number) => void, min: number, max: number): HTMLInputElement => {
      const input = el('input') as HTMLInputElement
      input.type = 'number'
      input.className = 'iai-input'
      input.min = String(min)
      input.max = String(max)
      input.value = String(value)
      input.addEventListener('change', () => {
        const parsed = Number(input.value)
        set(Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : min)
      })
      return input
    }

    const stepRow = el('div', 'iai-row')
    stepRow.append(
      el('span', undefined, 'steps'),
      number(edit.steps, (n) => { edit.steps = n }, 1, 150),
      el('span', undefined, 'cfg'),
      number(edit.cfg, (n) => { edit.cfg = n }, 0, 30),
    )
    // dcfg and clip skip only exist on some sampler families; show them when the
    // preset already uses a value or the sampler can, instead of always.
    if (edit.dcfg > 0 || /krea|anima|dpm/i.test(edit.sampler)) {
      stepRow.append(el('span', undefined, 'dcfg'), number(edit.dcfg, (n) => { edit.dcfg = n }, 0, 30))
    }
    if (edit.clipSkip > 1 || /krea|anima|illustrious|pony/i.test(edit.sampler + edit.model)) {
      stepRow.append(el('span', undefined, 'clip'), number(edit.clipSkip, (n) => { edit.clipSkip = n }, 1, 12))
    }

    const negativeInput = textInput(edit.negative, (v) => { edit.negative = v })

    const browseBtn = button('Read backend', async () => {
      directNotice = 'Reading backend…'
      catalogKey = ''
      catalogError = ''
      ensureCatalog(edit)
      render()
    })
    const testBtn = button('Test preset', () => {
      if (!active) {
        directNotice = '!Save the preset first.'
        render()
        return
      }
      directNotice = 'Testing…'
      render()
      ctx.sendToBackend({
        type: 'direct_test',
        requestId: requestId(),
        id: active.id,
      } as unknown as FrontendToBackend)
    })

    const saveBtn = button('Save preset', () => {
      if (!edit.name.trim()) {
        directNotice = '!Give the preset a name.'
        render()
        return
      }
      const preset = { ...edit, name: edit.name.trim() }
      ctx.sendToBackend({ type: 'direct_save_preset', preset } as unknown as FrontendToBackend)
      // Local echo so the picker updates on the same tick.
      const list = (s().direct.presets ?? []).slice()
      const index = list.findIndex((item) => item.id === preset.id)
      if (index === -1) list.push(preset)
      else list[index] = preset
      save({ direct: { ...s().direct, presets: list, activePresetId: preset.id } })
      // The stored preset is now this draft: the next render starts from it.
      directDraft = null
      directDraftSource = ''
      directNotice = `Preset “${preset.name}” saved.`
      render()
    }, 'primary')

    const deleteBtn = button('Delete', () => {
      if (!active) return
      ctx.sendToBackend({ type: 'direct_delete_preset', id: active.id } as unknown as FrontendToBackend)
      save({
        direct: {
          ...s().direct,
          presets: (s().direct.presets ?? []).filter((item) => item.id !== active.id),
          activePresetId: '',
        },
      })
      directNotice = 'Preset deleted.'
      render()
    }, 'danger')

    const buttons = el('div', 'iai-row')
    buttons.append(browseBtn, testBtn, saveBtn, deleteBtn)

    // Provider family. Forge Neo / A1111 switches the server's global options
    // before every run. FakeForgNeo is a testing provider (stateless, checkpoint
    // in the request body). ComfyUI runs the preset's own API-format workflow
    // with %token% placeholders.
    const providerSelect = el('select', 'iai-select') as HTMLSelectElement
    for (const [value, label] of [
      ['sdapi', 'Forge Neo / A1111'],
      ['fakeforgeneo', 'FakeForgNeo (testing provider)'],
      ['comfy', 'ComfyUI'],
    ] as Array<[DirectPreset['kind'], string]>) {
      providerSelect.appendChild(optionFor(value, label))
    }
    providerSelect.value = edit.kind === 'fakeforgeneo' ? 'fakeforgeneo' : edit.kind === 'comfy' ? 'comfy' : 'sdapi'
    providerSelect.addEventListener('change', () => {
      edit.kind = providerSelect.value as DirectPreset['kind']
      // The chosen kind now lives in the persistent draft, so the repaint draws
      // the selected provider and its fields. The lists belong to the other
      // server family: ask for this one's.
      catalogKey = ''
      catalogError = ''
      ensureCatalog(edit)
      render()
    })
    const isComfy = edit.kind === 'comfy'

    const body = el('div', 'iai-direct')
    nameInput.placeholder = 'Name for the preset'
    body.appendChild(field('Name', nameInput))
    body.appendChild(field('Provider', providerSelect))
    urlInput.placeholder = isComfy ? 'http://127.0.0.1:8188' : 'http://127.0.0.1:7860'
    body.appendChild(field('Backend URL', urlInput))

    if (isComfy) {
      // ---- ComfyUI ------------------------------------------------------------
      // Only fields the preset really has are here: model, vae, steps, cfg,
      // sampler, scheduler, negative prompt. %tokens% in the workflow are replaced from
      // those (and from the size / rotation above). Anything else the workflow
      // writes (%clip%, %lora%…) is a custom token: click it, give it a value.
      const comfyPick = (options: string[], current: string, set: (value: string) => void, placeholder = ''): HTMLElement => {
        const row = el('div', 'iai-row')
        const select = el('select', 'iai-select') as HTMLSelectElement
        select.appendChild(optionFor('', options.length ? '(pick)' : '(none listed)'))
        for (const name of options) select.appendChild(optionFor(name, shortPath(name)))
        if (current && !options.includes(current)) select.appendChild(optionFor(current, current))
        select.value = current
        const input = textInput(current, (v) => { set(v); select.value = options.includes(v) ? v : '' })
        input.placeholder = placeholder
        input.style.flex = '1 1 80px'
        select.style.flex = '1 1 110px'
        select.onchange = () => {
          if (!select.value) return
          set(select.value)
          input.value = select.value
        }
        row.append(select, input)
        return row
      }

      const comfySampling = el('div', 'iai-row')
      comfySampling.append(
        el('span', undefined, 'steps'), number(edit.steps, (n) => { edit.steps = n }, 1, 150),
        el('span', undefined, 'cfg'), number(edit.cfg, (n) => { edit.cfg = n }, 0, 30),
      )

      body.appendChild(field('Model', comfyPick([...catalog.checkpoints, ...catalog.unets], edit.model, (v) => { edit.model = v }, '%model% value')))
      body.appendChild(field('VAE', comfyPick(catalog.vaes, edit.vae, (v) => { edit.vae = v }, '%vae% value')))
      body.appendChild(field('Sampling', comfySampling))
      body.appendChild(field('Sampler', comfyPick(catalog.samplers, edit.sampler, (v) => { edit.sampler = v }, '%sampler% value')))
      body.appendChild(field('Scheduler', comfyPick(catalog.schedulers, edit.scheduler, (v) => { edit.scheduler = v }, '%scheduler% value')))
      body.appendChild(field('Negative prompt', negativeInput))

      const workflowInput = area(String(edit.workflow ?? ''), (v) => { edit.workflow = v })
      workflowInput.style.minHeight = '200px'
      workflowInput.placeholder = '{\n  "3": { "class_type": "KSampler", "inputs": { "seed": "%seed%", "steps": "%steps%", "cfg": "%cfg%", "sampler_name": "%sampler%", "scheduler": "%scheduler%", "denoise": 1, "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0] } },\n  "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "%prompt%", "clip": ["4", 1] } },\n  "7": { "class_type": "CLIPTextEncode", "inputs": { "text": "%negative%", "clip": ["4", 1] } },\n  "5": { "class_type": "EmptyLatentImage", "inputs": { "width": "%width%", "height": "%height%", "batch_size": 1 } }\n}'
      body.appendChild(field('Workflow (API format)', workflowInput))

      const COMFY_TEMPLATE_CHECKPOINT = JSON.stringify({
        '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '%model%' } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%', clip: ['4', 1] } },
        '7': { class_type: 'CLIPTextEncode', inputs: { text: '%negative%', clip: ['4', 1] } },
        '5': { class_type: 'EmptyLatentImage', inputs: { width: '%width%', height: '%height%', batch_size: 1 } },
        '3': { class_type: 'KSampler', inputs: { seed: '%seed%', steps: '%steps%', cfg: '%cfg%', sampler_name: '%sampler%', scheduler: '%scheduler%', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
        '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'ikarus' } },
      })
      const COMFY_TEMPLATE_ANIMA = JSON.stringify({
        '1': { class_type: 'UNETLoader', inputs: { unet_name: '%model%', weight_dtype: 'default' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: '%clip%', type: 'stable_diffusion', device: 'default' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: '%vae%' } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%', clip: ['2', 0] } },
        '7': { class_type: 'CLIPTextEncode', inputs: { text: '%negative%', clip: ['2', 0] } },
        '5': { class_type: 'EmptyLatentImage', inputs: { width: '%width%', height: '%height%', batch_size: 1 } },
        '4': { class_type: 'KSampler', inputs: { seed: '%seed%', steps: '%steps%', cfg: '%cfg%', sampler_name: '%sampler%', scheduler: '%scheduler%', denoise: 1, model: ['1', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['4', 0], vae: ['3', 0] } },
        '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'ikarus' } },
      })

      const templateRow = el('div', 'iai-row')
      templateRow.style.flexWrap = 'wrap'
      const filePick = document.createElement('input') as HTMLInputElement
      filePick.type = 'file'
      filePick.accept = '.json,application/json'
      filePick.style.display = 'none'
      filePick.addEventListener('change', () => {
        const file = filePick.files?.[0]
        if (!file) return
        const reader = new FileReader()
        reader.onload = () => {
          workflowInput.value = String(reader.result ?? '')
          edit.workflow = workflowInput.value
          filePick.value = ''
        }
        reader.readAsText(file)
      })
      templateRow.appendChild(button('Load file', () => filePick.click()))
      templateRow.appendChild(button('Checkpoint template', () => { workflowInput.value = COMFY_TEMPLATE_CHECKPOINT; edit.workflow = workflowInput.value }))
      templateRow.appendChild(button('Anima template', () => {
        workflowInput.value = COMFY_TEMPLATE_ANIMA
        edit.workflow = workflowInput.value
        // %clip% is a custom token; %vae% is the VAE picker above: fill both once.
        edit.vars = { clip: 'qwen_3_06b_base.safetensors', ...(edit.vars ?? {}) }
        if (!edit.vae) edit.vae = 'qwen_image_vae.safetensors'
      }))
      templateRow.appendChild(filePick)
      body.appendChild(templateRow)

      // Token chips. Built-in tokens have a field above; anything else is a
      // custom token whose value lives in this preset's vars. Click a custom
      // token to open its value (Set / Delete / Cancel).
      const tokenRow = el('div', 'iai-row')
      tokenRow.style.flexWrap = 'wrap'
      const insertToken = (token: string): void => {
        const at = workflowInput.selectionStart ?? workflowInput.value.length
        const end = workflowInput.selectionEnd ?? at
        workflowInput.value = workflowInput.value.slice(0, at) + token + workflowInput.value.slice(end)
        edit.workflow = workflowInput.value
        workflowInput.focus()
        workflowInput.setSelectionRange(at + token.length, at + token.length)
      }
      const customTokens = new Set<string>(Object.keys(edit.vars ?? {}))
      for (const match of String(edit.workflow ?? '').matchAll(/%([a-zA-Z_][a-zA-Z0-9_]*)%/g)) {
        if (!(BUILTIN_TOKENS as readonly string[]).includes(match[1])) customTokens.add(match[1])
      }
      for (const name of BUILTIN_TOKENS) {
        const chip = button(`%${name}%`, () => insertToken(`%${name}%`))
        chip.style.fontFamily = 'monospace'
        tokenRow.appendChild(chip)
      }
      for (const name of customTokens) {
        const token = `%${name}%`
        const value = (edit.vars ?? {})[name]
        const chip = button(value !== undefined ? `${token} = ${value}` : token, () => {
          void (async () => {
            const answer = await askTokenValue(`Value for ${token}`, String((edit.vars ?? {})[name] ?? ''), value !== undefined)
            if (answer === null) return
            if (answer.remove) {
              const next = { ...(edit.vars ?? {}) }
              delete next[name]
              edit.vars = next
              render()
              return
            }
            edit.vars = { ...(edit.vars ?? {}), [name]: answer.value ?? '' }
            if (!String(workflowInput.value).includes(token)) insertToken(token)
            render()
          })()
        })
        chip.style.fontFamily = 'monospace'
        tokenRow.appendChild(chip)
      }
      body.appendChild(tokenRow)

      const addRow = el('div', 'iai-row')
      addRow.style.flexWrap = 'wrap'
      addRow.appendChild(button('+ custom token', () => {
        void (async () => {
          const raw = await askName('Custom token name', '', 'Add')
          if (!raw) return
          const name = raw.replace(/%/g, '').trim()
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
            directNotice = '!Token names use letters, digits and _ only.'
            render()
            return
          }
          const answer = await askTokenValue(`Value for %${name}%`, String((edit.vars ?? {})[name] ?? ''), (edit.vars ?? {})[name] !== undefined)
          if (answer === null) return
          if (answer.remove) {
            const next = { ...(edit.vars ?? {}) }
            delete next[name]
            edit.vars = next
            render()
            return
          }
          edit.vars = { ...(edit.vars ?? {}), [name]: answer.value ?? '' }
          insertToken(`%${name}%`)
          render()
        })()
      }))
      body.appendChild(addRow)

    } else {
    body.appendChild(note)
    body.appendChild(field('Checkpoint', modelSelect))
    body.appendChild(field('Checkpoint (exact name)', modelCustom,
      'Use this when the list is stale. Must match /sdapi/v1/sd-models exactly.'))
    body.appendChild(field('VAE', vaeSelect, '“Automatic” keeps whatever the model bakes in.'))
    body.appendChild(field('Text encoder', teSelect,
      'Forge Neo keeps text encoders and VAEs in the same module folder, so the names look alike. Pick the encoder the checkpoint expects, e.g. a Qwen one for Anima/Illustrious.'))
    body.appendChild(field('Sampling', stepRow))
    body.appendChild(field('Sampler', samplerSelect))
    body.appendChild(field('Scheduler', schedulerSelect))
    // The model's own head and tail. These are what make a preset a *model* preset
    // rather than a sampler configuration: a Qwen quality stack or a Krea house
    // negative belongs to the model, not to your global prompt.
    body.appendChild(
      field(
        'Positive head',
        area(edit.positiveHead, (v) => {
          edit.positiveHead = v
        }),
        'Goes before the global prefix. Raw text, no comma is added: write your own, or a whole sentence.',
      ),
    )
    body.appendChild(
      field(
        'Negative head',
        area(edit.negativeHead, (v) => {
          edit.negativeHead = v
        }),
        'Goes before the global negative prefix. Order: preset head, global, character.',
      ),
    )
    body.appendChild(field('Negative prompt', negativeInput, 'Added after the global negative prompt.'))
    body.appendChild(el('div', 'iai-hint', 'Size is set above and applies to every preset.'))
    }
    body.appendChild(buttons)

    if (directNotice) body.appendChild(el('div', directNotice.startsWith('!') ? 'iai-hint iai-warn' : 'iai-hint', directNotice.replace(/^!/, '')))
    if (catalog.error) body.appendChild(el('div', 'iai-hint iai-warn', `Backend: ${catalog.error}`))
    if (catalog.currentModel) body.appendChild(el('div', 'iai-hint', `Server currently has: ${catalog.currentModel}`))

    if (direct.enabled) wrap.appendChild(body)
    else wrap.appendChild(el('div', 'iai-hint', 'Enable direct generation to configure presets.'))

    return wrap
  }

  function renderGeneral(): HTMLElement {    // A real element, not a DocumentFragment: the panel appends the result
    // directly, and a fragment has no class to hang the flex/gap layout on.
    const wrap = el('div', 'iai-general')

    const behaviour = card('Behaviour')
    behaviour.appendChild(field('Insert mode', selectInput<InsertType>(s().insertType, Object.values(INSERT_TYPE), (v) => {
      save({ insertType: v })
      render()
    }), s().insertType === 'disabled'
      ? 'Disabled: tags are ignored and no prompt is injected.'
      : s().insertType === 'replace'
        ? 'The pic tag is replaced by the generated image.'
        : s().insertType === 'new'
          ? 'Images are appended below the message.'
          : 'Images are attached without rewriting the tag text.'))

    behaviour.appendChild(
      toggleRow('Replace all images at once', s().insertAllAtOnce, (v) => {
        save({ insertAllAtOnce: v })
        render()
      }),
    )
    behaviour.appendChild(
      el(
        'div',
        'iai-hint',
        s().insertAllAtOnce
          ? 'Images appear together when the message is finished, so the chat does not scroll while you read. Slower to show the first picture.'
          : 'Images appear one by one as each finishes. Every update makes the host re-render the message, which can scroll you to its end — enable this if that is jarring.',
      ),
    )

    const conn = el('select', 'iai-select')
    const none = el('option')
    none.value = ''
    none.textContent = 'Default image connection'
    conn.appendChild(none)
    for (const connection of state.imageConnections ?? []) {
      const opt = el('option')
      opt.value = connection.id
      opt.textContent = `${connection.name} (${connection.provider})`
      conn.appendChild(opt)
    }
    conn.value = s().imageConnectionId
    conn.addEventListener('change', () => save({ imageConnectionId: conn.value }))
    behaviour.appendChild(field('Image connection', conn))

    const chosenImage = (state.imageConnections ?? []).find((c) => c.id === s().imageConnectionId)
    const imageModels = chosenImage?.models?.length
      ? chosenImage.models
      : chosenImage?.model
        ? [chosenImage.model]
        : []

    // A picker, not a text box: the provider publishes its models, so typing a
    // name by hand can only introduce typos. The free-text field remains below
    // for providers that cannot enumerate (and for pinning an exact id).
    if (imageModels.length) {
      const modelPick = el('select', 'iai-select')
      const inherit = el('option')
      inherit.value = ''
      inherit.textContent = chosenImage?.model
        ? `Connection default (${chosenImage.model})`
        : 'Connection default'
      modelPick.appendChild(inherit)
      for (const model of imageModels) {
        const opt = el('option')
        opt.value = model
        opt.textContent = model
        modelPick.appendChild(opt)
      }
      // Keep a value the picker does not know about selectable rather than
      // silently dropping it on the next save.
      if (s().imageModel && !imageModels.includes(s().imageModel)) {
        const stale = el('option')
        stale.value = s().imageModel
        stale.textContent = `${s().imageModel} (not listed by this provider)`
        modelPick.appendChild(stale)
      }
      modelPick.value = s().imageModel
      modelPick.addEventListener('change', () => {
        save({ imageModel: modelPick.value })
        render()
      })
      behaviour.appendChild(field('Model', modelPick, `${imageModels.length} model(s) from ${chosenImage?.name ?? 'the connection'}.`))
    } else {
      behaviour.appendChild(
        field(
          'Model',
          textInput(s().imageModel, (v) => save({ imageModel: v.trim() }), true),
          chosenImage
            ? `${chosenImage.name} (${chosenImage.provider}) does not list its models; type one, or leave blank for its default.`
            : 'Pick an image connection first to load its model list.',
        ),
      )
    }

    if (imageModels.length) {
      behaviour.appendChild(
        field(
          'Model (exact id)',
          textInput(s().imageModel, (v) => save({ imageModel: v.trim() }), true),
          'Only needed when the list above is out of date.',
        ),
      )
    }

    // ---- planner LLM: separate from the image connection on purpose --------
    const planner = card('Prompt planner')
    planner.appendChild(
      el(
        'div',
        'iai-hint',
        'The text model that writes image prompts. Kept apart from the image connection: the picture always goes through Lumiverse native image generation, so your sampler, steps, CFG and resolution stay in charge.',
      ),
    )

    const plannerConn = el('select', 'iai-select')
    const plannerDefault = el('option')
    plannerDefault.value = ''
    plannerDefault.textContent = 'Active chat connection'
    plannerConn.appendChild(plannerDefault)
    for (const connection of state.textConnections ?? []) {
      const opt = el('option')
      opt.value = connection.id
      opt.textContent = `${connection.name} (${connection.provider})`
      plannerConn.appendChild(opt)
    }
    if (s().planner.connectionId && !(state.textConnections ?? []).some((c) => c.id === s().planner.connectionId)) {
      const stale = el('option')
      stale.value = s().planner.connectionId
      stale.textContent = '(missing connection — reselect)'
      plannerConn.appendChild(stale)
    }
    plannerConn.value = s().planner.connectionId
    plannerConn.addEventListener('change', () => {
      // A model belongs to its connection, so switching connection clears it.
      save({ planner: { ...s().planner, connectionId: plannerConn.value, model: '' } })
    })
    planner.appendChild(field('Planner connection', plannerConn))

    const chosen = (state.textConnections ?? []).find((c) => c.id === s().planner.connectionId)
    const modelOptions = chosen?.models?.length ? chosen.models : (chosen?.model ? [chosen.model] : [])
    if (modelOptions.length) {
      const plannerModel = el('select', 'iai-select')
      const blank = el('option')
      blank.value = ''
      blank.textContent = chosen?.model ? `Connection default (${chosen.model})` : 'Connection default'
      plannerModel.appendChild(blank)
      for (const model of modelOptions) {
        const opt = el('option')
        opt.value = model
        opt.textContent = model
        plannerModel.appendChild(opt)
      }
      plannerModel.value = s().planner.model
      plannerModel.addEventListener('change', () => save({ planner: { ...s().planner, model: plannerModel.value } }))
      planner.appendChild(field('Planner model', plannerModel))
    } else {
      planner.appendChild(
        field(
          'Planner model',
          textInput(s().planner.model, (v) => save({ planner: { ...s().planner, model: v.trim() } }), true),
          chosen ? 'This provider does not list models; type one or leave blank for the connection default.' : 'Pick a connection first.',
        ),
      )
    }

    const plannerPresetSelect = el('select', 'iai-select')
    const presetDefault = el('option')
    presetDefault.value = ''
    presetDefault.textContent = 'Active chat preset'
    plannerPresetSelect.appendChild(presetDefault)
    for (const preset of state.presetOptions ?? []) {
      const opt = el('option')
      opt.value = preset.id
      opt.textContent = preset.provider ? `${preset.name} (${preset.provider})` : preset.name
      plannerPresetSelect.appendChild(opt)
    }
    plannerPresetSelect.value = s().planner.presetId
    plannerPresetSelect.addEventListener('change', () => save({ planner: { ...s().planner, presetId: plannerPresetSelect.value } }))
    planner.appendChild(
      field(
        'Planner preset',
        plannerPresetSelect,
        'The preset’s system blocks and world info are assembled, then the planner instructions are appended last so the JSON format always wins.',
      ),
    )
    if (state.presetOptionsNote) {
      planner.appendChild(el('div', 'iai-hint iai-err', state.presetOptionsNote))
    } else if (!state.presetOptions.length) {
      planner.appendChild(
        el('div', 'iai-hint', 'No presets listed yet. Press Refresh; if it stays empty, check the Presets permission for this extension.'),
      )
    }

    const modeSelect = el('select', 'iai-select')
    for (const value of PLANNER_MODES) {
      const opt = el('option')
      opt.value = value
      opt.textContent = value === 'custom' ? 'Assemble with the chosen preset' : 'Host default (no preset assembly)'
      modeSelect.appendChild(opt)
    }
    modeSelect.value = s().planner.mode
    modeSelect.addEventListener('change', () => save({ planner: { ...s().planner, mode: modeSelect.value as typeof PLANNER_MODES[number] } }))
    planner.appendChild(field('Planner mode', modeSelect))

    const sampling = el('div', 'iai-row')
    sampling.appendChild(field('Temperature', numberInput(s().planner.temperature, (v) => save({ planner: { ...s().planner, temperature: v } }), 0, 2)))
    // No max argument: the field must accept any budget. Empty or 0 means "use
    // the connection's own limit", so nothing is sent for it.
    sampling.appendChild(
      field(
        'Max tokens',
        numberInput(s().planner.maxTokens, (v) => save({ planner: { ...s().planner, maxTokens: v } }), 0),
        'Empty or 0 = the connection\'s own limit. No upper cap is applied here.',
      ),
    )
    planner.appendChild(sampling)

    planner.appendChild(
      button('Refresh connections & presets', () => {
        ctx.sendToBackend({ type: 'planner_options', requestId: requestId() } as unknown as FrontendToBackend)
        notice = 'Refreshing planner connections and presets…'
        render()
      }),
    )
    if (chosen && !chosen.models.length) {
      planner.appendChild(el('div', 'iai-hint', 'Model list unavailable for this provider — the connection default will be used.'))
    }
    behaviour.appendChild(planner)
    behaviour.appendChild(field('Negative prompt', textInput(s().negativePrompt, (v) => save({ negativePrompt: v })), 'Applied to every generated prompt.'))
    behaviour.appendChild(field('Max images per message', numberInput(s().maxPerMessage, (v) => save({ maxPerMessage: v }), 1)))
    behaviour.appendChild(toggleRow('Auto-fix malformed pic tags', s().autoFixPicFormat, (v) => save({ autoFixPicFormat: v })))
    behaviour.appendChild(toggleRow('Strip tags after generating', s().autoClean, (v) => save({ autoClean: v })))
    behaviour.appendChild(toggleRow('Hide toast notifications', s().hideToasts, (v) => save({ hideToasts: v })))
    behaviour.appendChild(toggleRow('Filter native /sd prompts', s().filterNativeSd, (v) => save({ filterNativeSd: v })))
    behaviour.appendChild(toggleRow('Wrap /imagine command', s().filterImagine, (v) => save({ filterImagine: v })))
    wrap.appendChild(behaviour)

    wrap.appendChild(renderPrefixCard())

    // ---- generation mode: together / separate / standalone ----------------
    const mode = card('Generation mode')
    mode.appendChild(
      field(
        'Mode',
        selectInput<GenerationMode>(s().generationMode, ['together', 'separate', 'standalone'], (v) => {
          save({ generationMode: v })
          render()
        }),
        s().generationMode === 'together'
          ? 'Together: the roleplay prompt asks the model for [pic prompt="…"] tags, and they become images.'
          : s().generationMode === 'separate'
            ? 'Separate: a second pass scans the finished reply and fills its [image N] slots. The roleplay text is not otherwise touched.'
            : 'Standalone: nothing is injected into the roleplay. A separate director asks for prompts on demand and files them in this chat\'s gallery.',
      ),
    )
    // Which column the replacements write sits next to the mode, because it is the
    // same kind of decision and the same class of mistake: pick the wrong one and
    // every rule silently reads a field the model never uses.
    mode.appendChild(
      field(
        'Replacement field',
        fieldModePicker(s().repFieldMode, (v) => {
          save({ repFieldMode: v })
          render()
        }),
        'Which column of each rule is written into the prompt. Strict: a rule whose chosen field is empty writes nothing at all, even if another field has text.',
      ),
    )

    const presetRow = el('div', 'iai-row')
    const presetSelect = el('select', 'iai-select') as HTMLSelectElement
    const defaultOpt = el('option') as HTMLOptionElement
    defaultOpt.value = ''
    defaultOpt.textContent = '-- Default --'
    presetSelect.appendChild(defaultOpt)
    for (const preset of s().presets) {
      const opt = el('option') as HTMLOptionElement
      opt.value = preset.id
      opt.textContent = preset.name
      presetSelect.appendChild(opt)
    }
    presetSelect.value = s().activePresetId || ''
    presetSelect.addEventListener('change', () => {
      const next = loadPreset(s(), presetSelect.value)
      save({ presets: next.presets, activePresetId: next.activePresetId, promptInjection: next.promptInjection })
      render()
    })
    presetRow.appendChild(presetSelect)

    const savePresetBtn = button('Save preset', async () => {
      const name = await askName('Save prompt preset', '', 'Save')
      if (!name?.trim()) return
      const result = savePreset(s(), name)
      if (!result.preset) return
      save({ presets: result.settings.presets, activePresetId: result.settings.activePresetId })
      notice = `Preset "${result.preset.name}" saved.`
      render()
    })
    const deletePresetBtn = button('Delete', () => {
      if (!s().activePresetId) {
        notice = '!No preset selected.'
        render()
        return
      }
      const next = deletePreset(s(), s().activePresetId)
      save({ presets: next.presets, activePresetId: next.activePresetId, promptInjection: next.promptInjection })
      render()
    })
    presetRow.append(savePresetBtn, deletePresetBtn)
    mode.appendChild(field('Prompt preset', presetRow, 'A preset stores the whole injection: prompt, regex, position and depth.'))

    wrap.appendChild(mode)
    wrap.appendChild(renderDirectCard())

    // The managers are rarely used; they are appended at the end of the page.
    // The SillyTavern paste-import and the one-click import were removed: the
    // extension now picks up a card's data on its own, and both buttons only
    // ever produced a second, mis-scoped copy of the rules.

    // ---- standalone studio ------------------------------------------------
    if (s().generationMode === 'standalone') {
      const studio = card('Standalone image studio')
      studio.appendChild(
        el('div', 'iai-hint', 'Isolated from the roleplay: it reads chat context on demand and never injects tags or rewrites messages.'),
      )
      studio.appendChild(
        field('Context messages', numberInput(s().standalone.contextSize, (v) => save({ standalone: { ...s().standalone, contextSize: v } }), 0),
          '0 = the entire chat, N = the last N messages.'),
      )
      studio.appendChild(
        field('Images per request', numberInput(s().standalone.imageCount, (v) => save({ standalone: { ...s().standalone, imageCount: v } }), 1)),
      )
      studio.appendChild(
        field('Slideshow seconds', numberInput(s().standalone.slideshowSeconds, (v) => save({ standalone: { ...s().standalone, slideshowSeconds: v } }), 1)),
      )
      studio.appendChild(
        field(
          'Gallery viewer',
          selectInput<'float' | 'sidebar'>(s().standalone.viewerPlacement ?? 'float', ['float', 'sidebar'], (v) => {
            save({ standalone: { ...s().standalone, viewerPlacement: v } })
          }),
          'Where clicking a thumbnail opens the image. Sidebar puts it in its own drawer tab, so the chat text makes room instead of the image hovering over it - and the image follows the width you drag the sidebar to.',
        ),
      )
      studio.appendChild(
        field('Additional standalone prompt', area(s().standalone.systemPrompt, (v) => save({ standalone: { ...s().standalone, systemPrompt: v } })),
          'Appended to the director prompt. Use it to steer tone and avoid unwanted subjects.'),
      )
      studio.appendChild(
        toggleRow('Include the character card', s().standalone.includeCharacterCard, (v) => save({ standalone: { ...s().standalone, includeCharacterCard: v } })),
      )
      studio.appendChild(
        toggleRow('Include the first message', s().standalone.includeFirstMessage, (v) => save({ standalone: { ...s().standalone, includeFirstMessage: v } })),
      )
      /**
       * Show the reply the model actually produced on the last run.
       *
       * Read from the backend every time rather than cached here: the file is wiped
       * and rewritten by each generation, so a cached copy would go stale and show
       * an older chat's content.
       */
      const openRawOutput = openRawOutputModal

      const launch = el('div', 'iai-row')
      launch.appendChild(button('Open standalone studio', () => openStudio(), 'primary'))
      launch.appendChild(button('Open gallery centered', () => openGalleryCentered()))
      // The saved reply is the previous run's, so this always reads from the
      // backend rather than from anything this window remembers.
      launch.appendChild(button('Open last raw output', () => void openRawOutput()))
      studio.appendChild(launch)
      wrap.appendChild(studio)
    }

    const fragment = el('div')
    fragment.style.display = 'flex'
    fragment.style.flexDirection = 'column'
    fragment.style.gap = '10px'
    fragment.appendChild(wrap)
    return fragment
  }

  /** Generate / rescan controls, plus the panel's status line. */
  function renderActionsCard(): HTMLElement {
    const actions = card('Actions')
    const row = el('div', 'iai-row')
    row.appendChild(button(busy ? 'Working…' : 'Generate for last reply', () => runOnLast(false), 'primary'))
    row.appendChild(button('Rescan last 3', () => runRescan(3, true)))
    row.appendChild(button('Rescan last 10', () => runRescan(10, true)))
    actions.appendChild(row)
    // A run keeps going with the studio shut, so its state belongs on the panel
    // too — that is the surface you see when you close the studio window.
    if (studioBusy()) {
      const line = el('div', 'iai-row')
      line.appendChild(el('div', 'iai-hint iai-ok', studioProgress()))
      const stopAll = el('button', 'iai-btn danger', 'Stop')
      stopAll.addEventListener('click', () => {
        ctx.sendToBackend({
          type: 'standalone_stop',
          chatId: studioJob?.chatId ?? state.chatId ?? null,
          jobId: studioJob?.id,
        } satisfies FrontendToBackend)
      })
      line.appendChild(stopAll)
      actions.appendChild(line)
      if (studioJob?.current) {
        actions.appendChild(el('div', 'iai-hint', studioJob.current))
      }
    }
    if (state.chatId) actions.appendChild(el('div', 'iai-hint', `Chat: ${state.chatId}`))
    else actions.appendChild(el('div', 'iai-hint', 'Open a chat to run generation.'))
    if (notice) {
      actions.appendChild(el('div', notice.startsWith('!') ? 'iai-hint iai-err' : 'iai-hint iai-ok', notice.replace(/^!/, '')))
    }
    if (saveError) {
      actions.appendChild(el('div', 'iai-hint iai-err', `A save was rejected: ${saveError}`))
    }
    return actions
  }

  // ------------------------------------------------------ global prefixes ----

  /**
   * The global positive/negative prefix card.
   *
   * Lives in Global (not per card) because it is about how the user wants images
   * made — a quality stack, a style LoRA, a house negative — while the character
   * tab's "Appended prefix" is about who is in the picture. Both are applied;
   * the global one first. Nothing here ever writes to `charPrefixes`.
   */
  function renderPrefixCard(): HTMLElement {
    const box = card('Global prompt prefix & presets')
    box.appendChild(
      el('div', 'iai-hint',
        'Prepended to every prompt in every chat. The positive goes in first, then the character\'s own '
        + '"Appended prefix" from its card, so the character prefix is never replaced. A preset can hold only a '
        + 'negative or only a positive: the empty side simply adds nothing.'),
    )

    const prefixes = ensurePrefixSettings(s().prefixes)
    const live = activePrefixes(prefixes)

    // Where the two parts actually land, spelled out: the order is the whole point
    // and it is invisible once the tags are joined.
    const character = pickByKeys(s().charPrefixes, currentKeys()) ?? ''
    const order = [
      live.positive ? 'global positive' : '',
      character.trim() ? 'this character\'s prefix' : '',
      'your prompt',
    ].filter(Boolean).join(' → ')
    box.appendChild(el('div', 'iai-hint', `Order: ${order}`))
    box.appendChild(
      field(
        'Global positive prefix',
        area(prefixes.positive, (v) => save({ prefixes: { ...ensurePrefixSettings(s().prefixes), positive: v } })),
        'Joined in front of every prompt, before the character prefix.',
      ),
    )
    box.appendChild(
      field(
        'Global negative prefix',
        area(prefixes.negative, (v) => save({ prefixes: { ...ensurePrefixSettings(s().prefixes), negative: v } })),
        'Prepended to the negative above it. Both are kept — the prefix leads, your negative prompt follows.',
      ),
    )

    // ---- presets ----
    const listHost = el('div', 'iai-list')
    const paint = (): void => {
      listHost.textContent = ''
      const current = ensurePrefixSettings(s().prefixes)
      if (current.presets.length === 0) {
        listHost.appendChild(el('div', 'iai-hint', 'No prefix presets yet. Fill the boxes above, then save them as one below.'))
        return
      }
      for (const preset of current.presets) {
        const item = el('div', 'iai-item')
        const head = el('div', 'head')
        head.appendChild(el('span', 'name', preset.name || '(unnamed)'))
        if (preset.id === current.activePresetId) head.appendChild(el('span', 'iai-pill', 'active'))
        const actions = el('div', 'iai-actions')
        const use = el('button', 'iai-btn', 'Use')
        use.title = 'Copy this preset into the boxes above'
        use.addEventListener('click', () => {
          save({ prefixes: applyPrefixPreset(s(), preset.id).prefixes })
          render()
        })
        actions.appendChild(use)
        head.appendChild(actions)
        item.appendChild(head)
        if (preset.positive.trim()) item.appendChild(el('div', 'meta', `+ ${preset.positive.slice(0, 160)}`))
        if (preset.negative.trim()) item.appendChild(el('div', 'meta', `− ${preset.negative.slice(0, 160)}`))
        listHost.appendChild(item)
      }
    }
    box.appendChild(field('Prefix presets', listHost))
    paint()

    const saveRow = el('div', 'iai-row')
    saveRow.appendChild(
      button('Save current as preset', async () => {
        const name = await askName('Save prefix preset', '', 'Save')
        if (!name?.trim()) return
        save({ prefixes: savePrefixPreset(s(), name, live).settings.prefixes })
        paint()
      }, 'primary'),
    )
    if (prefixes.activePresetId) {
      // Editing the boxes does not rewrite the saved preset — that is deliberate —
      // so there has to be an explicit way to push the edits back.
      saveRow.appendChild(
        button('Update active preset', () => {
          save({ prefixes: updatePrefixPreset(s(), s().prefixes.activePresetId, live).prefixes })
          paint()
        }),
      )
      saveRow.appendChild(
        button('Delete preset', () => {
          save({ prefixes: deletePrefixPreset(s(), s().prefixes.activePresetId).prefixes })
          paint()
        }, 'danger'),
      )
    }
    box.appendChild(saveRow)
    if (prefixes.activePresetId) {
      const active = prefixes.presets.find((entry) => entry.id === prefixes.activePresetId)
      box.appendChild(
        el('div', 'iai-hint', active
          ? `Editing the boxes changes this generation only — press "Update active preset" to change "${active.name}" too.`
          : 'The preset this pointed at no longer exists; the boxes are still applied.'),
      )
    }
    return box
  }

  // ------------------------------------------------------------ prompt -----

  function renderPrompt(globalOnly = false): HTMLElement {
    const wrap = el('div')
    wrap.style.display = 'flex'
    wrap.style.flexDirection = 'column'
    wrap.style.gap = '10px'

    // ---- presets: the whole injection envelope ----
    const presets = card('Prompt presets')
    const presetRow = el('div', 'iai-row')
    const presetSelect = el('select', 'iai-select') as HTMLSelectElement
    const defaultOpt = el('option') as HTMLOptionElement
    defaultOpt.value = ''
    defaultOpt.textContent = `-- Default -- (${s().presets.length} preset(s) imported)`
    presetSelect.appendChild(defaultOpt)
    for (const preset of s().presets) {
      const opt = el('option') as HTMLOptionElement
      opt.value = preset.id
      opt.textContent = preset.name
      presetSelect.appendChild(opt)
    }
    presetSelect.value = s().activePresetId || ''
    presetSelect.addEventListener('change', () => {
      const next = loadPreset(s(), presetSelect.value)
      save({
        presets: next.presets,
        activePresetId: next.activePresetId,
        promptInjection: next.promptInjection,
      })
      render()
    })
    presetRow.appendChild(presetSelect)

    presetRow.appendChild(button('Save as preset', async () => {
      const name = await askName('Save prompt preset', '', 'Save')
      if (!name?.trim()) return
      const result = savePreset(s(), name)
      if (!result.preset) return
      save({ presets: result.settings.presets, activePresetId: result.settings.activePresetId })
      notice = `Preset "${result.preset.name}" saved.`
      render()
    }))

    presetRow.appendChild(button('Delete preset', () => {
      if (!s().activePresetId) {
        notice = '!Select a preset first.'
        render()
        return
      }
      const next = deletePreset(s(), s().activePresetId)
      save({ presets: next.presets, activePresetId: next.activePresetId, promptInjection: next.promptInjection })
      render()
    }, 'danger'))
    presets.appendChild(field('Preset', presetRow, 'A preset stores the whole injection: prompt, regex, position and depth.'))
    wrap.appendChild(presets)

    const injection = card('Prompt injection')
    injection.appendChild(toggleRow('Enabled', s().promptInjection.enabled, (v) => save({ promptInjection: { enabled: v } })))
    injection.appendChild(field('Position', selectInput<PromptPosition>(s().promptInjection.position, PROMPT_POSITIONS, (v) => save({ promptInjection: { position: v } })),
      s().promptInjection.position === 'macro'
        ? 'No prompt is injected. Use {{ikarus_image_prompt}} anywhere in your preset.'
        : s().promptInjection.position === 'append_user'
          ? 'Appended to the last user turn.'
          : 'Inserted as its own message at the given depth from the end.'))
    injection.appendChild(field('Depth', numberInput(s().promptInjection.depth, (v) => save({ promptInjection: { depth: v } }), 0)))
    injection.appendChild(field('Tag regex', textInput(s().promptInjection.regex, (v) => save({ promptInjection: { regex: v } }), true),
      'The first capture group is used as the image prompt. The built-in fallback also accepts <pic prompt="…"/>.'
    ))
    injection.appendChild(field('Prompt template', area(s().promptInjection.prompt, (v) => save({ promptInjection: { prompt: v } })),
      '{CharacterPersonalised-prompt} is replaced by the active character slot; {SceneCharacterLibrary} by the scene library.'))
    wrap.appendChild(injection)

    const separate = card('Separate mode')
    // Only meaningful when the generation mode actually uses it. Rendering an
    // empty card with a "not available" hint is exactly the wasted space this
    // layout was rebuilt to remove — the Generation mode select reveals it.
    if (globalOnly && s().generationMode !== 'separate') {
      // nothing to show
    } else {
      separate.appendChild(toggleRow('Enabled', s().separate.enabled, (v) => save({ separate: { enabled: v } })))
      separate.appendChild(field('Image slots per reply', numberInput(s().separate.imageCount, (v) => save({ separate: { imageCount: v } }), 1)))
      separate.appendChild(field('Context messages', numberInput(s().separate.contextSize, (v) => save({ separate: { contextSize: v } }), 0), '0 sends the whole preceding chat.'))
      separate.appendChild(field('Slot instruction', area(s().separate.slotPrompt, (v) => save({ separate: { slotPrompt: v } })),
        '{{image_count}} and {{image_slots}} are filled in before injection.'))
      wrap.appendChild(separate)
    }

    // ---- prompt processing tester: no image is generated ----
    // On the character page, where rules are being wired up. It is the fastest way
    // to see whether a replacement, a filter or a cleaner actually fires.
    if (!globalOnly) {
    const tester = card('Prompt processing tester')
    tester.appendChild(
      el('div', 'iai-hint',
        'Runs the current character prefix, replacements, filters, processing order and double cleaner on a prompt — without generating an image.'),
    )
    const testInput = el('textarea', 'iai-area') as HTMLTextAreaElement
    testInput.placeholder = 'Paste a prompt to process, e.g. naruto style, standing in the rain'
    testInput.value = testerPrompt
    testInput.addEventListener('input', () => {
      testerPrompt = testInput.value
    })
    tester.appendChild(field('Input prompt', testInput))

    const testNegative = el('input', 'iai-input') as HTMLInputElement
    testNegative.placeholder = 'Negative prompt (optional)'
    testNegative.value = testerNegative
    testNegative.addEventListener('input', () => {
      testerNegative = testNegative.value
    })
    tester.appendChild(field('Negative prompt', testNegative))

    tester.appendChild(button('Run pipeline', () => {
      void runPromptTester()
    }, 'primary'))

    if (testerOutput !== null) {
      const out = el('textarea', 'iai-area') as HTMLTextAreaElement
      out.readOnly = true
      out.value = testerOutput
      out.style.minHeight = '90px'
      tester.appendChild(field('Processed prompt', out))

      const neg = el('textarea', 'iai-area') as HTMLTextAreaElement
      neg.readOnly = true
      neg.value = testerNegativeOutput
      neg.style.minHeight = '46px'
      tester.appendChild(field('Processed negative', neg))
    }
    wrap.appendChild(tester)
    }

    return wrap
  }

  /**
   * Run the real pipeline locally: same prefix, replacements, filters, order and
   * cleaner the generation path uses, so the tester cannot drift from it.
   */
  async function runPromptTester(): Promise<void> {
    const input = testerPrompt.trim()
    if (!input) {
      notice = '!Enter a prompt to test.'
      render()
      return
    }
    try {
      const keys = currentKeys()
      const ctxEngine = {
        settings: {
          replacementsEnabled: s().replacementsEnabled,
          invertProcessingOrder: s().invertProcessingOrder,
          repFieldMode: s().repFieldMode,
          doubleCleaner: s().doubleCleaner,
          loraCleaner: s().loraCleaner,
        },
        // The engine compares bare character keys, so hand it the same form the
        // backend does. Passing the raw uuid here made the tester show "nothing
        // happens" even when the rules were fine.
        charId: state.charId ? bareCharacterKey(state.charId) : null,
        charPrefix: pickByKeys(s().charPrefixes, keys) ?? '',
        // The tester must show what the backend will send, prefix included, or it
        // stops being a tester.
        globalPrefix: activePrefixes(s().prefixes).positive,
        // Same preset level the backend reads, so the tester cannot disagree.
        presetPrefix: (s().direct.presets ?? []).find((p) => p.id === s().direct.activePresetId)?.positiveHead
          ?? (s().direct.presets ?? [])[0]?.positiveHead
          ?? '',
        replacements: s().replacements as never,
        filters: s().filters as never,
      }
      // Start from what the backend starts from: the active preset's negative
      // prefix, then the global negative prefix, then the plain negative prompt.
      // The tester used to show only the typed negative.
      const activePreset = (s().direct.presets ?? []).find((p) => p.id === s().direct.activePresetId)
        ?? (s().direct.presets ?? [])[0]
      const negativeStart = joinPrefixStack([
        activePreset?.negativeHead,
        activePrefixes(s().prefixes).negative,
        testerNegative,
      ])
      const result = processPrompt(input, negativeStart, ctxEngine as never)
      testerOutput = result.prompt
      testerNegativeOutput = result.negative
    } catch (err) {
      testerOutput = `Error: ${String((err as Error)?.message ?? err)}`
      testerNegativeOutput = ''
    }
    render()
  }

  // ------------------------------------------------------ replacements -----

  function blankReplacement(): Replacement {
    return {
      id: `rep_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: 'New replacement',
      scope: 'global',
      charId: state.charId,
      trigger: '',
      triggerGroups: [{ trigger: '', matchMode: 'OR' }],
      matchMode: 'OR',
      replacement: '',
      caption: '',
      krea2: '',
      shortTag: '',
      replaceMode: 'first',
      priority: 0,
      parentId: null,
      enabled: true,
    }
  }

  /**
   * The toggles that belong above a rule list, shown once per scope.
   *
   * These live on the list rather than on a settings page because they change
   * what the list means: which column a rule writes, whether filters run first,
   * and how duplicates are cleaned.
   */
  function scopeControls(kind: 'replacements' | 'filters', scope: 'global' | 'character'): HTMLElement {
    const box = el('div')
    box.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:8px;'
    if (scope === 'global') {
      if (kind === 'replacements') {
        box.appendChild(toggleRow('Replacements enabled', s().replacementsEnabled, (v) => save({ replacementsEnabled: v })))
        box.appendChild(toggleRow('Run filters before replacements', s().invertProcessingOrder, (v) => save({ invertProcessingOrder: v })))
        box.appendChild(field('Field written into the prompt', fieldModePicker(s().repFieldMode, (v) => {
          save({ repFieldMode: v })
          render()
        }), 'Applies to every rule, global and per-character.'))
        box.appendChild(field('Duplicate cleaner', selectInput<'none' | 'all' | 'listed'>(s().doubleCleaner.mode, ['none', 'all', 'listed'], (v) => save({ doubleCleaner: { mode: v } }))))
        if (s().doubleCleaner.mode === 'listed') {
          box.appendChild(field('Tags to deduplicate', textInput(s().doubleCleaner.tags, (v) => save({ doubleCleaner: { tags: v } })),
            'Comma separated. Only these tags are deduplicated.'))
        }
        box.appendChild(toggleRow('Remove duplicate LoRA tags', s().loraCleaner, (v) => save({ loraCleaner: v })))
      } else {
        box.appendChild(el('div', 'iai-hint', 'Global filters run on every character, after that character’s own filters.'))
      }
    }
    return box
  }

  /**
   * One rule list, as SillyTavern shows it: the rules for this scope, then an
   * Add button at the bottom.
   *
   * `scope` is 'global' for the Global page or 'character' for this card's page.
   * Nothing from another card is ever listed: those rules stay stored and keep
   * working, they are simply not this card's business. Showing hundreds of them
   * made the panel unreadable.
   */
  function renderReplacements(scope: 'global' | 'character'): HTMLElement {
    const mine = scope === 'global'
      ? (rule: Replacement): boolean => String(rule.scope) !== 'character' && String(rule.scope) !== 'char'
      : (rule: Replacement): boolean => (String(rule.scope) === 'character' || String(rule.scope) === 'char')
        && Boolean(state.charId) && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId)

    const wrap = card(scope === 'global' ? 'Global replacements' : `Replacements — ${state.charName ?? 'this character'}`)
    wrap.appendChild(
      el('div', 'iai-hint',
        'Find trigger words and swap them in place. The first group holds the words to find; extra groups narrow when the rule applies. '
        + 'The 👶 button adds a child rule that wins over its parent.'),
    )
    wrap.appendChild(scopeControls('replacements', scope))

    const search = el('input', 'iai-input') as HTMLInputElement
    search.placeholder = 'Search name or trigger…'
    search.addEventListener('input', () => paint(search.value))
    if (s().replacements.length > 25) wrap.appendChild(field('Search', search))

    const listHost = el('div', 'iai-rep-list')
    wrap.appendChild(listHost)

    function paint(term = ''): void {
      listHost.textContent = ''
      const lower = term.trim().toLowerCase()
      const rules = s().replacements.filter(mine).filter((rule) =>
        !lower
        || (rule.name || '').toLowerCase().includes(lower)
        || (rule.trigger || '').toLowerCase().includes(lower))

      if (rules.length === 0) {
        listHost.appendChild(el('div', 'iai-hint', lower
          ? 'Nothing matches that search.'
          : scope === 'global'
            ? 'No global replacements yet.'
            : 'No replacements stored for this character yet.'))
      } else {
        // Children indent under their parent so the hierarchy is visible.
        const byParent = new Map<string, Replacement[]>()
        for (const rule of rules) {
          if (!rule.parentId) continue
          const bucket = byParent.get(rule.parentId) ?? []
          bucket.push(rule)
          byParent.set(rule.parentId, bucket)
        }
        const renderRule = (rule: Replacement, depth: number): void => {
          const item = el('div', `iai-item${rule.enabled === false ? ' off' : ''}`)
          if (depth > 0) item.style.marginLeft = `${depth * 18}px`
          const headRow = el('div', 'head')
          headRow.appendChild(el('span', 'name', `${depth > 0 ? '↳ ' : ''}${rule.name || '(unnamed)'}`))
          if (rule.priority) headRow.appendChild(el('span', 'iai-pill', `p${rule.priority}`))
          if (rule.enabled === false) headRow.appendChild(el('span', 'iai-pill', 'off'))

          // ---- action buttons, matching the SillyTavern card exactly ----
          const actions = el('div', 'iai-actions')
          const iconBtn = (label: string, title: string, onClick: () => void, cls = ''): void => {
            const node = el('button', `iai-icon ${cls}`.trim(), label)
            node.title = title
            node.addEventListener('click', (event) => {
              event.stopPropagation()
              onClick()
            })
            actions.appendChild(node)
          }

          // Add child: only for top-level rules (children cannot have children).
          if (depth === 0) {
            iconBtn('👶', 'Add a child rule', () => {
              const child = blankReplacement()
              child.parentId = rule.id
              child.scope = rule.scope === 'global' ? 'global' : 'character'
              child.charId = child.scope === 'character' ? state.charId : null
              child.name = `${rule.name || 'Rule'} — child`
              child.triggerGroups = [{ trigger: '', matchMode: 'CHILD' as MatchMode }]
              child.matchMode = 'CHILD'
              editing.replacement = child
              render()
            })
          }

          // Transfer between global and this character.
          const toGlobal = String(rule.scope) !== 'global'
          iconBtn(toGlobal ? '🌍' : '👤', toGlobal ? 'Move to global (always active)' : 'Move to this character only', () => {
            void saveRuleAndConfirm({
              ...rule,
              scope: toGlobal ? 'global' : 'character',
              charId: toGlobal ? null : state.charId,
            })
          })

          iconBtn(rule.enabled === false ? '⬜' : '✅', rule.enabled === false ? 'Enable' : 'Disable', () => {
            void saveRuleAndConfirm({ ...rule, enabled: rule.enabled === false })
          })

          iconBtn('✏️', 'Edit this rule', () => {
            editing.replacement = { ...rule }
            render()
          })

          iconBtn('🗑️', 'Delete this rule and its children', () => {
            void deleteRule(rule.id)
            if (editing.replacement?.id === rule.id) editing.replacement = null
          }, 'danger')

          headRow.appendChild(actions)
          item.appendChild(headRow)

          // The same preview lines the SillyTavern card shows. The words come from
          // either field, so a rule made in the panel no longer previews as blank.
          const find = triggerKeywords(rule).join(', ')
          if (find) item.appendChild(el('div', 'meta', `Find: ${find} (${rule.matchMode || 'OR'})`))
          const shown = String(rule.replacement ?? '').trim()
          if (shown) item.appendChild(el('div', 'meta', `→ ${shown.slice(0, 140)}`))

          listHost.appendChild(item)
          for (const child of byParent.get(rule.id) ?? []) renderRule(child, depth + 1)
        }
        for (const rule of rules.filter((entry) => !entry.parentId)) renderRule(rule, 0)
      }

      // Add button at the bottom of the list, exactly like the SillyTavern tab.
      const addRow = el('div', 'iai-row')
      addRow.style.marginTop = '10px'
      addRow.appendChild(button(scope === 'global' ? '+ Add global replacement' : '+ Add replacement', () => {
        if (scope === 'character' && !state.charId) {
          notice = '!Open a chat to add a character replacement.'
          render()
          return
        }
        const blank = blankReplacement()
        blank.scope = scope === 'global' ? 'global' : 'character'
        blank.charId = scope === 'global' ? null : state.charId
        editing.replacement = blank
        render()
      }, 'primary'))
      listHost.appendChild(addRow)
    }
    paint()

    if (editing.replacement) wrap.appendChild(renderReplacementEditor(editing.replacement))
    return wrap
  }

  /** Delete one rule (and its children) with an immediate local list update. */
  async function deleteRule(id: string): Promise<void> {
    const before = s().replacements
    const after = before.filter((rule) => rule.id !== id && rule.parentId !== id)
    state.settings = mergeSettings(state.settings, { replacements: after })
    editing.replacement = null
    render()
    const requestId = requestIdSafe()
    const ok = await new Promise<boolean>((resolve) => {
      pendingRuleSave.set(requestId, resolve)
      ctx.sendToBackend({ type: 'delete_replacement', id, requestId } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId)) resolve(false)
      }, 8000)
    })
    if (!ok) {
      state.settings = mergeSettings(state.settings, { replacements: before })
      notice = '!The backend did not confirm the delete; the rule is back.'
    } else {
      notice = 'Rule deleted.'
    }
    render()
    notifySettingsChanged()
  }

  /** Delete one filter with an immediate local list update. */
  async function deleteFilter(id: string): Promise<void> {
    const before = s().filters
    state.settings = mergeSettings(state.settings, { filters: before.filter((rule) => rule.id !== id) })
    editing.filter = null
    render()
    const requestId = requestIdSafe()
    const ok = await new Promise<boolean>((resolve) => {
      pendingRuleSave.set(requestId, resolve)
      ctx.sendToBackend({ type: 'delete_filter', id, requestId } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId)) resolve(false)
      }, 8000)
    })
    if (!ok) {
      state.settings = mergeSettings(state.settings, { filters: before })
      notice = '!The backend did not confirm the delete; the filter is back.'
    } else {
      notice = 'Filter deleted.'
    }
    render()
    notifySettingsChanged()
  }

  function renderReplacementEditor(rule: Replacement): HTMLElement {
    const editor = card('Edit rule')

    editor.appendChild(field('Name', textInput(rule.name, (v) => { rule.name = v })))
    editor.appendChild(field('Scope', selectInput<'global' | 'character'>(rule.scope === 'character' ? 'character' : 'global', ['global', 'character'], (v) => {
      rule.scope = v
      rule.charId = v === 'character' ? state.charId : null
    }), state.charName ? `"this card" applies only to ${state.charName}.` : 'Open a chat to scope rules to a card.'))

    const groups = rule.triggerGroups?.length ? rule.triggerGroups : [{ trigger: '', matchMode: 'OR' as MatchMode }]
    rule.triggerGroups = groups
    const groupWrap = el('div', 'iai-list')
    groups.forEach((group, index) => {
      const gRow = el('div', 'iai-row')
      const trigger = textInput(group.trigger, (v) => {
        group.trigger = v
        // Keep the flat field in step with the first group. Only writing the group
        // left `trigger` empty, and a rule with an empty `trigger` silently did
        // nothing — which is why every rule made in the panel looked broken.
        if (index === 0) rule.trigger = v
      })
      trigger.placeholder = 'name, alias, alias2'
      gRow.appendChild(trigger)
      const modeSelect = selectInput<MatchMode>(group.matchMode, MATCH_MODES, (v) => { group.matchMode = v })
      gRow.appendChild(modeSelect)
      if (index > 0) gRow.appendChild(button('×', () => { groups.splice(index, 1); render() }))
      groupWrap.appendChild(gRow)
    })
    editor.appendChild(field('Trigger groups', groupWrap, 'OR: any alias. AND: all. XOR: exactly one. NOR: none. CHILD: only after the parent fired.'))
    editor.appendChild(button('Add trigger group', () => { groups.push({ trigger: '', matchMode: 'OR' }); render() }))

    editor.appendChild(field('Replacement', area(rule.replacement, (v) => { rule.replacement = v })))
    editor.appendChild(field('Caption variant', area(rule.caption ?? '', (v) => { rule.caption = v })))
    editor.appendChild(field('Krea variant', area(rule.krea2 ?? '', (v) => { rule.krea2 = v })))
    editor.appendChild(field('Short tag (used after the first match)', textInput(rule.shortTag ?? '', (v) => { rule.shortTag = v }, true)))
    editor.appendChild(field('Replace mode', selectInput<ReplaceMode>(rule.replaceMode ?? 'first', REPLACE_MODES, (v) => { rule.replaceMode = v }),
      'first_full: the first match uses the full text, later matches use the short tag.'))
    editor.appendChild(field('Priority', numberInput(rule.priority ?? 0, (v) => { rule.priority = v }, -999, 999)))
    editor.appendChild(field('Parent rule id', textInput(rule.parentId ?? '', (v) => { rule.parentId = v.trim() || null }, true)))
    editor.appendChild(toggleRow('Enabled', rule.enabled, (v) => { rule.enabled = v }))

    const actions = el('div', 'iai-row')
    const saveBtn = button('Save rule', () => {
      // Normalise scope before it leaves the panel: the engine compares the bare
      // character id, so a rule left on the short `char` spelling or with a stale
      // charId would be stored but never fire.
      const item: Replacement = {
        ...rule,
        scope: rule.scope === 'character' ? 'character' : 'global',
      }
      item.charId = item.scope === 'character' ? (state.charId ?? item.charId ?? null) : null
      // Canonicalise the trigger: whatever ends up in the groups is also written to
      // the flat field the engine reads, so an existing rule stored with an empty
      // `trigger` repairs itself the next time it is saved.
      const words = triggerKeywords(item)
      item.trigger = words.join(', ')
      if (!words.length) {
        notice = '!That rule has no trigger words, so it can never match. Fill in the first group.'
        render()
        return
      }
      if (!item.name?.trim()) item.name = words[0]
      void saveRuleAndConfirm(item)
    }, 'primary')
    actions.appendChild(saveBtn)
    actions.appendChild(button('Cancel', () => { editing.replacement = null; render() }))
    editor.appendChild(actions)
    return editor
  }

  /**
   * Write one rule and wait for the backend to confirm it.
   *
   * The panel used to fire `save_replacement`, clear the draft and show "saved"
   * without waiting, so a rejected write looked identical to a successful one
   * and the list snapped back to the old rule. Now the draft stays put until the
   * ack arrives, and a failure is reported instead of being swallowed.
   */
  async function saveRuleAndConfirm(item: Replacement): Promise<void> {
    const requestId = requestIdSafe()
    const ok = await new Promise<boolean>((resolve) => {
      pendingRuleSave.set(requestId, resolve)
      ctx.sendToBackend({ type: 'save_replacement', item, requestId } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId)) resolve(false)
      }, 8000)
    })
    if (!ok) {
      notice = '!The backend did not confirm the save. Your rule is still in the editor.'
      render()
      return
    }
    // Adopt the saved copy locally so the list shows it without another push.
    const list = [...s().replacements]
    const index = list.findIndex((entry) => entry.id === item.id)
    if (index === -1) list.push(item)
    else list[index] = item
    state.settings = mergeSettings(state.settings, { replacements: list })
    editing.replacement = null
    notice = `Saved “${item.name}”.`
    render()
    notifySettingsChanged()
  }

  // ----------------------------------------------------------- filters -----

  function blankFilter(): Filter {
    return {
      id: `flt_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: 'New filter',
      scope: 'global',
      charId: state.charId,
      trigger: '',
      triggerGroups: [{ trigger: '', matchMode: 'OR' }],
      matchMode: 'OR',
      action: 'remove',
      actionText: '',
      findText: '',
      target: 'positive',
      enabled: true,
    }
  }

  /**
   * One filter list for one scope, with Add at the bottom — the same shape as the
   * replacements list and the SillyTavern character tab. No other card's filters
   * are listed.
   */
  function renderFilters(scope: 'global' | 'character'): HTMLElement {
    const mine = scope === 'global'
      ? (rule: Filter): boolean => String(rule.scope) !== 'character' && String(rule.scope) !== 'char'
      : (rule: Filter): boolean => (String(rule.scope) === 'character' || String(rule.scope) === 'char')
        && Boolean(state.charId) && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId)

    const wrap = card(scope === 'global' ? 'Global filters' : `Filters — ${state.charName ?? 'this character'}`)
    wrap.appendChild(
      el('div', 'iai-hint',
        'A filter removes, appends or replaces words when its trigger matches. '
        + 'Use it to strip something the prompt planner keeps emitting, or to add a fixed tail.'),
    )
    wrap.appendChild(scopeControls('filters', scope))

    const rules = s().filters.filter(mine)
    const listHost = el('div', 'iai-rep-list')
    if (rules.length === 0) {
      listHost.appendChild(el('div', 'iai-hint', scope === 'global'
        ? 'No global filters yet.'
        : 'No filters stored for this character yet.'))
    }
    for (const rule of rules) {
      const item = el('div', `iai-item${rule.enabled === false ? ' off' : ''}`)
      const headRow = el('div', 'head')
      headRow.appendChild(el('span', 'name', rule.name || '(unnamed)'))
      headRow.appendChild(el('span', 'iai-pill', rule.action))
      if (rule.target !== 'positive') headRow.appendChild(el('span', 'iai-pill', rule.target))
      if (rule.enabled === false) headRow.appendChild(el('span', 'iai-pill', 'off'))

      const actions = el('div', 'iai-actions')
      const iconBtn = (label: string, title: string, onClick: () => void, cls = ''): void => {
        const node = el('button', `iai-icon ${cls}`.trim(), label)
        node.title = title
        node.addEventListener('click', (event) => {
          event.stopPropagation()
          onClick()
        })
        actions.appendChild(node)
      }

      // Transfer between global and this character.
      const toGlobal = String(rule.scope) !== 'global'
      iconBtn(toGlobal ? '🌍' : '👤', toGlobal ? 'Move to global (always active)' : 'Move to this character only', () => {
        void saveFilterAndConfirm({
          ...rule,
          scope: toGlobal ? 'global' : 'character',
          charId: toGlobal ? null : state.charId,
        })
      })

      iconBtn(rule.enabled === false ? '⬜' : '✅', rule.enabled === false ? 'Enable' : 'Disable', () => {
        void saveFilterAndConfirm({ ...rule, enabled: rule.enabled === false })
      })

      iconBtn('✏️', 'Edit this filter', () => {
        editing.filter = { ...rule }
        render()
      })

      iconBtn('🗑️', 'Delete this filter', () => {
        void deleteFilter(rule.id)
      }, 'danger')

      headRow.appendChild(actions)
      item.appendChild(headRow)
      const find = triggerKeywords(rule).join(', ')
      if (find) item.appendChild(el('div', 'meta', `When: ${find}`))
      item.appendChild(el('div', 'meta', `${rule.action} ${(rule.actionText || '').slice(0, 120)}`))
      listHost.appendChild(item)
    }

    const addRow = el('div', 'iai-row')
    addRow.style.marginTop = '10px'
    addRow.appendChild(button(scope === 'global' ? '+ Add global filter' : '+ Add filter', () => {
      if (scope === 'character' && !state.charId) {
        notice = '!Open a chat to add a character filter.'
        render()
        return
      }
      const blank = blankFilter()
      blank.scope = scope === 'global' ? 'global' : 'character'
      blank.charId = scope === 'global' ? null : state.charId
      editing.filter = blank
      render()
    }, 'primary'))
    listHost.appendChild(addRow)
    wrap.appendChild(listHost)

    if (editing.filter) wrap.appendChild(renderFilterEditor(editing.filter))
    return wrap
  }

  function renderFilterEditor(rule: Filter): HTMLElement {
    const editor = card('Edit filter')
    editor.appendChild(field('Name', textInput(rule.name, (v) => { rule.name = v })))

    // Trigger groups: row 1 is the trigger; extra rows are conditions that must
    // also hold. Filters never use CHILD (that is replacement-only).
    const filterModes: MatchMode[] = ['OR', 'AND', 'XOR', 'NOR']
    const groups = (rule as unknown as { triggerGroups?: Array<{ trigger: string; matchMode: string }> }).triggerGroups
      ?? [{ trigger: rule.trigger ?? '', matchMode: rule.matchMode === 'AND' ? 'AND' : 'OR' }]
    ;(rule as unknown as { triggerGroups?: unknown }).triggerGroups = groups

    const groupsHost = el('div', 'iai-list')
    const paintGroups = (): void => {
      groupsHost.textContent = ''
      groups.forEach((group, index) => {
        const row = el('div', 'iai-row')
        const trigger = textInput(group.trigger, (v) => {
          group.trigger = v
          if (index === 0) rule.trigger = v
        })
        trigger.placeholder = index === 0 ? 'e.g. hat, shirt' : 'additional condition'
        row.appendChild(trigger)
        row.appendChild(selectInput<MatchMode>(group.matchMode as MatchMode, filterModes, (v) => {
          group.matchMode = v
          if (index === 0) rule.matchMode = v
        }))
        if (index > 0) {
          row.appendChild(button('✕', () => {
            groups.splice(index, 1)
            paintGroups()
          }, 'danger'))
        } else {
          row.appendChild(button('+ condition', () => {
            groups.push({ trigger: '', matchMode: 'AND' })
            paintGroups()
          }))
        }
        groupsHost.appendChild(row)
      })
    }
    paintGroups()
    editor.appendChild(field('When these words appear', groupsHost,
      'First row is the trigger (comma-separated aliases). Extra rows add conditions that must also hold.'))

    editor.appendChild(field('Action', selectInput<'remove' | 'append' | 'replace'>(rule.action, ['remove', 'append', 'replace'], (v) => {
      rule.action = v
      render()
    })))
    if (rule.action === 'replace') {
      editor.appendChild(field('Find', textInput(rule.findText ?? '', (v) => { rule.findText = v })))
    }
    editor.appendChild(field('Action text', area(rule.actionText, (v) => { rule.actionText = v })))
    editor.appendChild(field('Target', selectInput<'positive' | 'negative' | 'both'>(rule.target, ['positive', 'negative', 'both'], (v) => { rule.target = v })))
    editor.appendChild(toggleRow('Enabled', rule.enabled, (v) => { rule.enabled = v }))
    const actions = el('div', 'iai-row')
    actions.appendChild(button('Save filter', () => {
      const item: Filter = {
        ...rule,
        scope: rule.scope === 'character' ? 'character' : 'global',
      }
      item.charId = item.scope === 'character' ? (state.charId ?? item.charId ?? null) : null
      const words = triggerKeywords(item)
      item.trigger = words.join(', ')
      if (!words.length) {
        notice = '!That filter has no trigger words, so it can never match. Fill in the first group.'
        render()
        return
      }
      if (!item.name?.trim()) item.name = words[0]
      void saveFilterAndConfirm(item)
    }, 'primary'))
    actions.appendChild(button('Cancel', () => { editing.filter = null; render() }))
    editor.appendChild(actions)
    return editor
  }

  /** Write one filter and wait for the backend ack; keep the draft on failure. */
  async function saveFilterAndConfirm(item: Filter): Promise<void> {
    const requestId = requestIdSafe()
    const ok = await new Promise<boolean>((resolve) => {
      pendingRuleSave.set(requestId, resolve)
      ctx.sendToBackend({ type: 'save_filter', item, requestId } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingRuleSave.delete(requestId)) resolve(false)
      }, 8000)
    })
    if (!ok) {
      notice = '!The backend did not confirm the save. Your filter is still in the editor.'
      render()
      return
    }
    const list = [...s().filters]
    const index = list.findIndex((entry) => entry.id === item.id)
    if (index === -1) list.push(item)
    else list[index] = item
    state.settings = mergeSettings(state.settings, { filters: list })
    editing.filter = null
    notice = `Saved “${item.name}”.`
    render()
    notifySettingsChanged()
  }

  // -------------------------------------------------------- characters -----

  function renderCharacters(): HTMLElement {
    const wrap = el('div')
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;'

    if (!state.charId) {
      const empty = card('No character')
      empty.appendChild(el('div', 'iai-hint', 'Open a chat to edit this character’s replacements, filters and personalised prompt.'))
      wrap.appendChild(empty)
      return wrap
    }

    // Which of this character's rule lists is showing. SillyTavern splits them
    // into two tabs for the same reason: 80 rules and 20 filters in one column is
    // unreadable, and they are edited differently.
    const sub = el('div', 'iai-tabstrip')
    for (const [key, label] of [
      ['replacements', 'Replacements'],
      ['filters', 'Filters'],
    ] as Array<[RuleView, string]>) {
      const count = key === 'replacements'
        ? s().replacements.filter((rule) => (String(rule.scope) === 'character' || String(rule.scope) === 'char')
          && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId)).length
        : s().filters.filter((rule) => (String(rule.scope) === 'character' || String(rule.scope) === 'char')
          && bareCharacterKey(rule.charId) === bareCharacterKey(state.charId)).length
      const node = el('button', key === ruleView ? 'iai-tab active' : 'iai-tab', `${label} (${count})`)
      node.addEventListener('click', () => { ruleView = key; editing.replacement = null; editing.filter = null; render() })
      sub.appendChild(node)
    }
    wrap.appendChild(sub)

    wrap.appendChild(ruleView === 'filters' ? renderFilters('character') : renderReplacements('character'))

    // The card's own prompt and prefix. Kept below the rules because it is set
    // once per card, not tuned per scene.
    const keys = currentKeys()
    const slots = pickByKeys(s().charPrompts, keys) ?? []
    const active = pickByKeys(s().activeCharSlot, keys) ?? 0

    const info = card('Character prompt')
    info.appendChild(el('div', 'iai-hint', 'Stored for this character only and reused every time you open one of their chats.'))
    info.appendChild(field('Appended prefix', area(pickByKeys(s().charPrefixes, keys) ?? '', (v) => save({ charPrefixes: perCardPatch(s().charPrefixes, v) })),
      'Joined in front of every generated prompt for this character.'))

    const slotRow = el('div', 'iai-row')
    for (let i = 0; i < 5; i++) {
      const node = el('button', i === active ? 'iai-tab active' : 'iai-tab', `Slot ${i + 1}`)
      node.addEventListener('click', () => {
        save({ activeCharSlot: perCardPatch(s().activeCharSlot, i) })
        render()
      })
      slotRow.appendChild(node)
    }
    info.appendChild(field('Active slot', slotRow, 'The active slot replaces {CharacterPersonalised-prompt} in the template.'))
    info.appendChild(field(`Slot ${active + 1} prompt`, area(slots[active] ?? '', (v) => {
      const next = [...slots]
      while (next.length < 5) next.push('')
      next[active] = v
      save({ charPrompts: perCardPatch(s().charPrompts, next) })
    })))
    // Explicit only: the SillyTavern snapshot is never applied on its own any
    // more. A button that overwrites this card's stored values, after a confirm.
    const stRow = el('div', 'iai-row')
    const stImport = el('button', 'iai-btn', 'Import SillyTavern data for this card')
    stImport.title = 'Overwrite this card\'s stored prefix, prompts and rules with the embedded SillyTavern snapshot.'
    stImport.addEventListener('click', () => {
      void (async () => {
        const ok = await confirmModal(
          `Import SillyTavern data for ${state.charName ?? 'this card'}?`,
          [
            'This overwrites the prefix, prompt slots and rules stored for this card with the SillyTavern snapshot.',
            'Changes you made in Lumiverse for this card will be replaced.',
          ],
          'Import',
        )
        if (ok) await importStDataForCard()
      })()
    })
    stRow.appendChild(stImport)
    info.appendChild(stRow)
    wrap.appendChild(info)

    // ---- scene / character library: per-card notebook of recurring elements ----
    wrap.appendChild(renderSceneLibrary())

    // Prompt tester: on the character page, under the rules it is meant to check.
    wrap.appendChild(renderPrompt(false))

    return wrap
  }

  /**
   * The scene / character library card.
   *
   * Everything on this card is per character:
   *  - ON/OFF (`charSceneEnabled`);
   *  - which categories may be listed, asked for and added (`charSceneCategories`),
   *    so a card that only needs people and places never gets random clothing;
   *  - legacy free-form vs nested (outfits under their wearer);
   *  - smart triggers, which hide entries whose keys are absent from the message.
   * The entries themselves stay per chat, because two chats with one card are
   * two different stories.
   */
  function renderSceneLibrary(): HTMLElement {
    const keys = currentKeys()
    const enabled = pickByKeys(s().charSceneEnabled, keys) === true
    const stored = pickByKeys(s().charSceneCategories, keys)
    const categories: SceneCategoryConfig = { ...DEFAULT_SCENE_CATEGORIES, ...(stored ?? {}) }

    const scene = card('Scene / character library')
    scene.appendChild(
      el('div', 'iai-hint',
        'A memory of how things were described before, so a character keeps the same hair, eyes and '
        + 'build instead of being reinvented every message. Entries hold the exact wording the prompt used — not a '
        + 'summary — because that wording is what reproduces the look. Place {SceneCharacterLibrary} in the prompt to '
        + 'choose its position; otherwise it is appended.'),
    )
    scene.appendChild(
      toggleRow(
        `Enable the library for ${state.charName ?? 'this character'}`,
        enabled,
        (v) => {
          save({ charSceneEnabled: perCardPatch(s().charSceneEnabled, v) })
          render()
        },
      ),
    )
    scene.appendChild(
      el('div', 'iai-hint', 'Saved per character: it stays on for this card’s chats and off for every other card’s.'),
    )

    if (!enabled) return scene

    const saveCategories = (patch: Partial<SceneCategoryConfig>): void => {
      save({ charSceneCategories: perCardPatch(s().charSceneCategories, { ...categories, ...patch }) })
      render()
    }

    // ---- categories: what this card is allowed to send and remember ---------
    const categoryRow = el('div', 'iai-row')
    const categoryToggles = el('div', 'iai-list')
    for (const type of SCENE_CATEGORY_ORDER) {
      categoryToggles.appendChild(
        toggleRow(
          type.charAt(0).toUpperCase() + type.slice(1) + 's',
          categories[type] !== false,
          (v) => saveCategories({ [type]: v } as Partial<SceneCategoryConfig>),
        ),
      )
    }
    categoryRow.appendChild(categoryToggles)
    scene.appendChild(field('Categories this card uses', categoryRow,
      'Unticked categories are not sent, not asked for and not remembered: a clothing line the model invents while '
      + 'outfits are off is silently dropped.'))
    const activeCount = SCENE_CATEGORY_ORDER.filter((type) => categories[type] !== false).length
    if (activeCount === 0) {
      scene.appendChild(el('div', 'iai-hint iai-err', 'No category is ticked: the library sends nothing and the AI is told not to add entries.'))
    }

    scene.appendChild(
      toggleRow(
        categories.flat ? 'List form: free-form (no nesting)' : 'List form: outfits nested under their wearer',
        categories.flat,
        (v) => saveCategories({ flat: v }),
      ),
    )
    scene.appendChild(
      el('div', 'iai-hint', categories.flat
        ? 'Every entry is one plain line, the way the library worked before. Use this if nesting confuses the cards.'
        : 'An outfit is listed under the character who wears it ("Yui > red bra"). If the AI writes an outfit whose wearer is unknown, it is kept as a plain top-level entry, like the free-form form.'),
    )

    scene.appendChild(
      toggleRow('Smart triggers', categories.triggers === true, (v) => saveCategories({ triggers: v })),
    )
    scene.appendChild(
      el('div', 'iai-hint',
        'Lorebook-style keys: an entry is only sent when one of its triggers appears in the message text. '
        + 'Only the visible messages are scanned — never the character card, personality or lorebook — so a trigger '
        + 'cannot fire just because the card mentions the name. An entry with no trigger is always on. '
        + 'Characters fill in their own name and its parts automatically ("Kotegawa Yui, Yui, Kotegawa"); '
        + 'the box is always there, so you can edit or delete them.'),
    )

    scene.appendChild(
      toggleRow(
        'Review prompts and remember new details',
        s().sceneLibrary.review !== false,
        (v) => {
          save({ sceneLibrary: { ...s().sceneLibrary, review: v } })
          render()
        },
      ),
    )
    scene.appendChild(
      el('div', 'iai-hint',
        'Review = one cheap model call after each batch decides whether anything lasting should be remembered. '
        + 'It only sees the ticked categories and can only ADD names that are not there yet; it can never edit or '
        + 'delete an entry — that stays yours.'),
    )
    scene.appendChild(
      toggleRow(
        'Lock: only I edit this library',
        sceneManual,
        (v) => {
          sceneManual = v
          persistScene()
          render()
        },
      ),
    )

    const entries = sceneEntries
    const persistAndRepaint = (): void => {
      persistScene()
      paintScene()
    }

    /**
     * Triggers shown for an entry in the box.
     *
     * A character that has never had its triggers written gets its own name
     * keys ("Kotegawa Yui, Yui, Kotegawa") from `entryTriggersForDisplay` — they
     * are visible and editable, not a hidden default. Saving the box writes the
     * list, so deleting one sticks even though it came from the name.
     */
    const triggersBox = (entry: SceneEntry): HTMLInputElement => {
      const triggerInput = el('input', 'iai-input triggers') as HTMLInputElement
      triggerInput.value = entryTriggersForDisplay(entry).join(', ')
      triggerInput.placeholder = 'Triggers — e.g. Yui, Ruby (comma separated)'
      triggerInput.title = entry.type === 'character'
        ? 'The character’s name and name parts are filled in automatically; edit or delete them freely.'
        : 'Only sent when one of these words appears in the message text. Empty = always on.'
      triggerInput.addEventListener('change', () => {
        entry.triggers = parseSceneTriggers(triggerInput.value)
        persistAndRepaint()
      })
      return triggerInput
    }

    /**
     * One entry row.
     *
     * `depth` indents an outfit under its wearer when the group is open; the
     * parent's group header carries the count instead so the summary stays a
     * single line when collapsed.
     */
    const renderEntry = (entry: SceneEntry, depth: number): HTMLElement => {
      const item = el('div', 'iai-item')
      if (depth > 0) item.style.marginLeft = `${depth * 14}px`
      const headRow = el('div', 'head')
      headRow.appendChild(el('span', 'name', entry.name || '(unnamed)'))
      headRow.appendChild(el('span', 'iai-pill', entry.type || 'entry'))
      headRow.appendChild(el('span', 'iai-pill', entry.source === 'manual' || entry.source === 'user' ? 'you' : 'AI'))
      if (entry.disabled === true) headRow.appendChild(el('span', 'iai-pill', 'off'))

      const actions = el('div', 'iai-actions')
      const onOff = el('button', 'iai-btn', entry.disabled === true ? 'Turn on' : 'Turn off')
      onOff.title = 'Turned-off entries are hidden from the generation and never updated.'
      onOff.addEventListener('click', (event) => {
        event.stopPropagation()
        entry.disabled = entry.disabled !== true
        persistAndRepaint()
      })
      actions.appendChild(onOff)
      const del = el('button', 'iai-icon danger', '🗑️')
      del.title = 'Remove this entry and everything nested under it'
      del.addEventListener('click', (event) => {
        event.stopPropagation()
        const idx = entries.indexOf(entry)
        if (idx >= 0) entries.splice(idx, 1)
        // Deleting a wearer takes their outfits with them: a child whose parent
        // is gone has nowhere to be shown from.
        for (const child of [...entries]) {
          if (child.parentId !== entry.id) continue
          const childIndex = entries.indexOf(child)
          if (childIndex >= 0) entries.splice(childIndex, 1)
        }
        persistAndRepaint()
      })
      actions.appendChild(del)
      headRow.appendChild(actions)
      item.appendChild(headRow)

      // Editable in place, and the box is tall on purpose: an entry holds the
      // whole wording used for that subject, which is often a full tag list.
      const desc = el('textarea', 'iai-input') as HTMLTextAreaElement
      desc.value = entry.description ?? ''
      desc.rows = Math.min(6, Math.max(2, Math.ceil((entry.description ?? '').length / 70)))
      desc.placeholder = 'Exactly how the prompt described this — e.g. "Amelia, blonde hair, green eyes, 1girl"'
      desc.addEventListener('change', () => {
        entry.description = desc.value.trim()
        // A user edit makes the entry theirs: the AI must never revise it.
        entry.source = 'manual'
        persistAndRepaint()
      })
      item.appendChild(desc)

      // Outfits can be re-homed: an outfit saved free-form can be attached to a
      // character, and an outfit can be detached back to free-form.
      if (entry.type === 'outfit') {
        const wearers = entries.filter((candidate) => candidate.type === 'character' && candidate.id !== entry.id)
        if (wearers.length) {
          const parentSelect = el('select', 'iai-select') as HTMLSelectElement
          const none = el('option') as HTMLOptionElement
          none.value = ''
          none.textContent = 'No wearer (free-form)'
          parentSelect.appendChild(none)
          for (const wearer of wearers) {
            const opt = el('option') as HTMLOptionElement
            opt.value = wearer.id
            opt.textContent = `Worn by ${wearer.name}`
            parentSelect.appendChild(opt)
          }
          parentSelect.value = entry.parentId ?? ''
          parentSelect.addEventListener('change', () => {
            entry.parentId = parentSelect.value || null
            persistAndRepaint()
          })
          item.appendChild(parentSelect)
        }
      }

      // The trigger box is always editable, even with smart triggers off: the
      // keys are the entry's own data, and turning triggers on later must not
      // mean typing fifty names.
      item.appendChild(triggersBox(entry))
      return item
    }

    /** The one-line summary a collapsed group shows instead of its outfits. */
    const groupBrief = (entry: SceneEntry, children: SceneEntry[]): string => {
      const desc = String(entry.description ?? '').replace(/\s+/g, ' ').trim()
      const off = children.filter((child) => child.disabled === true).length
      const count = `${children.length} outfit${children.length === 1 ? '' : 's'}${off ? `, ${off} off` : ''}`
      return desc ? `${desc} · ${count}` : count
    }

    /**
     * A collapsible character group: the summary line is the character row's
     * header (name, pills, Turn off, delete) plus the brief definition, and the
     * body is that character's own editable card followed by its outfits.
     *
     * With no search and the group closed, the body is not built at all — a
     * list with fifty outfits belonging to ten characters stays ten lines.
     */
    const renderGroup = (root: SceneEntry, children: SceneEntry[], open: boolean): HTMLElement => {
      const group = el('div', 'iai-group')
      const head = el('div', 'iai-group-head')
      head.title = open ? 'Click to collapse' : 'Click to open'

      // Layer 1: caret + name on their own line, full width. Actions sit at
      // the right end of this line so the name never competes with them.
      const topRow = el('div', 'iai-group-top')
      topRow.appendChild(el('span', 'caret', open ? '▾' : '▸'))
      topRow.appendChild(el('span', 'name', root.name || '(unnamed)'))

      const onOff = el('button', 'iai-btn', root.disabled === true ? 'On' : 'Off')
      onOff.title = root.disabled === true
        ? 'Currently off: shown again when turned on'
        : 'Turned-off entries are hidden from the generation and never updated.'
      onOff.addEventListener('click', (event) => {
        event.stopPropagation()
        root.disabled = root.disabled !== true
        persistAndRepaint()
      })
      const del = el('button', 'iai-icon danger', '🗑️')
      del.title = 'Remove this character and everything nested under it'
      del.addEventListener('click', (event) => {
        event.stopPropagation()
        const index = entries.indexOf(root)
        if (index >= 0) entries.splice(index, 1)
        for (const child of [...entries]) {
          if (child.parentId !== root.id) continue
          const childIndex = entries.indexOf(child)
          if (childIndex >= 0) entries.splice(childIndex, 1)
        }
        persistAndRepaint()
      })
      const actions = el('div', 'iai-actions')
      actions.append(onOff, del)
      topRow.appendChild(actions)
      head.appendChild(topRow)

      // Layer 2: pills, and the definition under them on its own lines.
      const meta = el('div', 'iai-group-meta')
      meta.appendChild(el('span', 'iai-pill', root.type || 'entry'))
      meta.appendChild(el('span', 'iai-pill', `${children.length} nested`))
      meta.appendChild(el('span', 'iai-pill', root.source === 'manual' || root.source === 'user' ? 'you' : 'AI'))
      if (root.disabled === true) meta.appendChild(el('span', 'iai-pill', 'off'))
      meta.appendChild(el('span', 'brief', groupBrief(root, children)))
      head.appendChild(meta)

      head.addEventListener('click', () => {
        if (sceneExpanded.has(root.id)) sceneExpanded.delete(root.id)
        else sceneExpanded.add(root.id)
        paintScene()
      })
      group.appendChild(head)

      if (open) {
        const body = el('div', 'iai-group-body')
        body.appendChild(renderEntry(root, 0))
        for (const child of children) body.appendChild(renderEntry(child, 1))
        group.appendChild(body)
      }
      return group
    }

    const listHost = el('div', 'iai-list')
    const paintScene = (): void => {
      listHost.textContent = ''
      if (entries.length === 0) {
        listHost.appendChild(el('div', 'iai-hint', 'No entries yet. The AI adds them as the story introduces people and places, or add one below.'))
        return
      }
      const query = sceneSearch.trim().toLowerCase()
      if (categories.flat) {
        // Legacy form: one plain list, no indentation, no groups.
        const shown = entries.filter((entry) => sceneEntryMatches(entry, query))
        if (shown.length === 0) {
          listHost.appendChild(el('div', 'iai-hint', 'No entry matches that search.'))
          return
        }
        for (const entry of shown) listHost.appendChild(renderEntry(entry, 0))
        return
      }
      const tree = sceneTree(entries)
      let shownCount = 0
      for (const root of tree.roots) {
        const rootMatches = sceneEntryMatches(root.entry, query)
        const matchingChildren = query
          ? root.children.filter((child) => sceneEntryMatches(child, query))
          : root.children
        // A group is a hit when it or any of its children matches; a search
        // opens every hit so the reason it matches is visible right away.
        const showGroup = rootMatches || matchingChildren.length > 0
        if (!showGroup) continue
        shownCount += 1
        const open = Boolean(query) || sceneExpanded.has(root.entry.id)
        const childrenToShow = rootMatches && query ? root.children : matchingChildren
        listHost.appendChild(renderGroup(root.entry, childrenToShow, open))
      }
      // An outfit whose wearer was deleted (or never stored) is still shown, as
      // a plain row — there is no group to hang it from.
      for (const orphan of tree.orphans) {
        if (!sceneEntryMatches(orphan, query)) continue
        shownCount += 1
        listHost.appendChild(renderEntry(orphan, 0))
      }
      if (shownCount === 0) {
        listHost.appendChild(el('div', 'iai-hint', 'No entry matches that search.'))
      }
    }

    // ---- the list: search bar + entries + collapse all ----------------------
    const searchRow = el('div', 'iai-scene-head')
    const searchInput = el('input', 'iai-input') as HTMLInputElement
    searchInput.type = 'search'
    searchInput.placeholder = 'Search entries — name, wording or trigger'
    searchInput.value = sceneSearch
    searchInput.addEventListener('input', () => {
      sceneSearch = searchInput.value
      paintScene()
    })
    searchRow.appendChild(searchInput)
    searchRow.appendChild(button('Fold all', () => {
      sceneExpanded = new Set()
      sceneSearch = ''
      searchInput.value = ''
      paintScene()
    }))
    scene.appendChild(field(categories.flat ? 'Entries' : 'Entries (outfits are nested under their wearer)', searchRow))
    scene.appendChild(listHost)

    const addEntry = (type: SceneEntry['type'], name: string, description: string): SceneEntry => {
      const entry: SceneEntry = {
        id: `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        name,
        description,
        source: 'manual',
        createdAt: new Date().toISOString(),
        parentId: null,
      }
      // A hand-added character also gets its name keys, like an AI-added one.
      if (type === 'character') entry.triggers = sceneNameTriggers(name)
      entries.push(entry)
      return entry
    }

    const addRow = el('div', 'iai-row')
    const kind = el('select', 'iai-select') as HTMLSelectElement
    for (const value of SCENE_TYPES) {
      // Only the ticked categories can be added by hand, for the same reason the
      // AI cannot add them: the list should match what the card sends.
      if (categories[value] === false) continue
      const opt = el('option') as HTMLOptionElement
      opt.value = value
      opt.textContent = value
      kind.appendChild(opt)
    }
    const nameInput = el('input', 'iai-input') as HTMLInputElement
    nameInput.placeholder = 'Name'
    const descInput = el('input', 'iai-input') as HTMLInputElement
    descInput.placeholder = 'The wording to reuse — "Amelia, blonde hair, green eyes"'
    addRow.append(kind, nameInput, descInput)
    const addButton = button('Add entry', () => {
      const name = nameInput.value.trim()
      const type = kind.value as SceneEntry['type']
      if (!type) {
        notice = '!Tick a category first.'
        render()
        return
      }
      if (!name) {
        notice = '!Give the entry a name.'
        render()
        return
      }
      // The AI may only add entries with new names — same rule here.
      if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
        notice = '!That name already exists in this chat’s library.'
        render()
        return
      }
      addEntry(type, name, descInput.value.trim())
      persistScene()
      nameInput.value = ''
      descInput.value = ''
      paintScene()
    }, 'primary')
    // No ticked category means nothing can be added by hand either: the list
    // must match what the card actually sends.
    if (kind.options.length === 0) addButton.disabled = true
    addRow.appendChild(addButton)
    if (kind.options.length === 0) {
      scene.appendChild(el('div', 'iai-hint', 'Tick a category above to add entries by hand.'))
    }
    scene.appendChild(field('Add an entry', addRow))

    const clearRow = el('div', 'iai-row')
    clearRow.appendChild(button('Clear library', () => {
      entries.length = 0
      persistAndRepaint()
    }, 'danger'))
    if (sceneLastPrompts.length) {
      clearRow.appendChild(button('Clear caught prompts', () => {
        sceneLastPrompts.length = 0
        persistScene()
        render()
      }))
    }
    scene.appendChild(clearRow)

    if (sceneLastPrompts.length) {
      scene.appendChild(field('Prompts caught last turn', el('div', 'iai-hint', sceneLastPrompts.join(' · '))))
    }

    paintScene()
    return scene
  }

  // -------------------------------------------------------------- run ------

  function requestId(): string {
    return ctx.uuid?.v4() ?? `${Date.now()}-${Math.random()}`
  }

  async function runOnLast(persist: boolean): Promise<void> {
    if (!state.chatId) { notice = '!Open a chat first.'; render(); return }
    busy = true
    notice = 'Generating…'
    render()
    const all = (await ctx.messages?.list?.(state.chatId).catch(() => null)) ?? []
    const last = all.filter((m) => !m.is_user).pop()
    if (!last) {
      busy = false
      notice = '!No assistant message in this chat.'
      render()
      return
    }
    ctx.sendToBackend({ type: 'run_message', requestId: requestId(), chatId: state.chatId, messageId: last.id, persist } satisfies FrontendToBackend)
  }

  function runRescan(count: number, persist: boolean): void {
    if (!state.chatId) { notice = '!Open a chat first.'; render(); return }
    busy = true
    notice = `Rescanning ${count} message(s)…`
    render()
    ctx.sendToBackend({ type: 'rescan', requestId: requestId(), chatId: state.chatId, count, persist } satisfies FrontendToBackend)
  }

  // ----------------------------------------------------------- render ------

  function render(): void {
    root.textContent = ''
    root.appendChild(renderTabStrip())
    // A throw inside one tab must never leave a blank panel with no clue why:
    // render the failure in place, with the message, so it is diagnosable from
    // the UI instead of only the console.
    try {
      root.appendChild(activeTab === 'character' ? renderCharacters() : renderGlobal())
    } catch (err) {
      const cardEl = el('div', 'iai-card')
      cardEl.appendChild(el('div', 'iai-title', `The ${activeTab} tab failed to render`))
      cardEl.appendChild(el('div', 'iai-hint iai-err', String((err as Error)?.message ?? err)))
      cardEl.appendChild(el('div', 'iai-hint', 'Reload the tab. If it persists, the installed build may be half-updated: rebuild and re-import the extension.'))
      cardEl.appendChild(
        button('Retry', () => {
          render()
        }),
      )
      root.appendChild(cardEl)
    }
  }

  /** The Global page: everything that is not tied to one character. */
  function renderGlobal(): HTMLElement {
    const wrap = el('div', 'iai-general')
    wrap.appendChild(renderActionsCard())
    wrap.appendChild(renderGeneral())
    wrap.appendChild(renderReplacements('global'))
    wrap.appendChild(renderFilters('global'))
    wrap.appendChild(renderPrompt(true))
    wrap.appendChild(renderGallery())

    // Folder/category management, bulk import and the AI rule editor live here
    // rather than at the top: they are for setup days, not for every reply.
    const tools = card('Rule tools')
    tools.appendChild(
      el('div', 'iai-hint',
        'Folder and category management, bulk import/export, the reusable character library, and the AI rule editor. '
        + 'The plain lists above cover everyday editing.'),
    )
    const toolsRow = el('div', 'iai-row')
    toolsRow.appendChild(button('Global replacements manager', () => manager.openGlobal()))
    toolsRow.appendChild(button('Character library', () => manager.openLibrary()))
    toolsRow.appendChild(button('AI replacement editor', () => manager.openAiEditor()))
    tools.appendChild(toolsRow)

    // Explicit-only escape hatch: re-import the whole embedded SillyTavern
    // snapshot (presets, global rules, per-card maps, folders). It never runs on
    // its own; the automatic per-card load that used to do this was removed
    // because it silently overwrote edits made in Lumiverse.
    const restoreRow = el('div', 'iai-row')
    const restoreAll = el('button', 'iai-btn danger', 'Restore everything from SillyTavern…')
    restoreAll.title = 'Re-import the embedded SillyTavern snapshot for ALL cards, global rules and presets.'
    restoreAll.addEventListener('click', () => {
      void (async () => {
        const ok = await confirmModal(
          'Restore everything from the SillyTavern snapshot?',
          [
            'This re-imports the embedded SillyTavern snapshot: presets, global rules, folders and per-card prefixes/prompts.',
            'Rules authored or edited in Lumiverse with the same id will be overwritten. Use it only to recover.',
          ],
          'Restore everything',
        )
        if (!ok) return
        const rid = requestIdSafe()
        pendingStImport.set(rid, (result) => {
          notice = result.ok
            ? `SillyTavern restore: ${result.counts?.replacements ?? 0} replacement(s), ${result.counts?.filters ?? 0} filter(s), ${result.counts?.charPrefixes ?? 0} card prefix(es) imported.`
            : `!SillyTavern restore failed: ${result.error ?? 'unknown error'}`
          render()
        })
        ctx.sendToBackend({ type: 'st_import', requestId: rid } as unknown as FrontendToBackend)
        window.setTimeout(() => {
          if (pendingStImport.delete(rid)) {
            notice = '!SillyTavern restore timed out.'
            render()
          }
        }, 120_000)
      })()
    })
    restoreRow.appendChild(restoreAll)
    tools.appendChild(restoreRow)
    wrap.appendChild(tools)
    return wrap
  }

  // ------------------------------------------------------------- managers ----
  // Declared after state/save/render exist: createManager runs eagerly and its
  // deps call s(), which reads `state`. Placed earlier it hit the temporal dead
  // zone and threw, which silently killed setup() and the whole panel with it.
  // ---- management modals: global manager, character library, AI editor ----
  const pendingModel = new Map<string, { resolve: (reply: { text: string; turns: string[] }) => void; reject: (error: Error) => void }>()

  /**
   * The AI editor's direct model call. Sends the whole conversation so the
   * backend can continue over several turns when the list is too long for one
   * reply. The timeout is generous (10 minutes) because the old 2-minute one
   * cut off long passes mid-flight.
   */
  function askModel(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  ): Promise<{ text: string; turns: string[] }> {
    const requestId = requestIdSafe()
    return new Promise((resolve, reject) => {
      pendingModel.set(requestId, { resolve, reject })
      ctx.sendToBackend({ type: 'ask_model', requestId, messages } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingModel.delete(requestId)) reject(new Error('The AI did not answer in time.'))
      }, 600_000)
    })
  }

  const manager = createManager({
    getReplacements: () => s().replacements as unknown as Replacement[],
    getFilters: () => s().filters as unknown as Filter[],
    getFolders: () => s().repFolders ?? [],
    getCategories: () => s().repCategories ?? [],
    getFolderCategories: () => s().folderCategories ?? {},
    getCharId: () => state.charId,
    getCharName: () => state.charName,
    getLibraries: () => (s().characterLibrary?.folders ?? []) as never,
    getCharPrefix: () => pickByKeys(s().charPrefixes, currentKeys()) ?? '',
    getCharPrompts: () => pickByKeys(s().charPrompts, currentKeys()) ?? null,
    savePatch: (patch) => save(patch as never),
    onSettingsChanged,
    showModal: (options) => ctx.ui.showModal(options) as never,
    toast: (kind, message) => {
      notice = kind === 'success' ? message : `!${message}`
      render()
    },
    newId: () => `ik_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    askModel,
    getConnections: () => (state.textConnections ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      provider: c.provider,
      model: c.model,
      models: c.models ?? [],
    })),
    getAiEditor: () => s().aiEditor,
    // Only the changed keys are sent: the backend deep-merges them over the
    // stored aiEditor. Sending `{...s().aiEditor, ...patch}` used to wipe the
    // saved connection/model whenever the modal was opened before the state
    // push arrived (s().aiEditor was still the placeholder defaults then).
    saveAiEditor: (patch) => save({ aiEditor: patch }),
    addStyle: (css) => ctx.dom.addStyle(css),
  })

  // ------------------------------------------------------- standalone studio --
  //
  // A float widget rather than a modal: the original is a movable, resizable
  // window you keep beside the chat, with its own Assistant and Gallery tabs and
  // a separate detached image viewer.

  let studioWidget: SpindleFloatWidgetHandle | null = null
  let studioRoot: HTMLElement | null = null
  let studioTab: 'assistant' | 'gallery' = 'gallery'
  /**
   * Mirror of the backend's job record — NOT the source of truth.
   *
   * These used to be authoritative (`studioBusy`, `studioProgress`, `studioRunId`)
   * and lived only while the window existed. The backend now owns the run and
   * echoes it, so closing and reopening the studio mid-batch shows the real
   * progress and a working Stop.
   */
  let studioJob: StandaloneJob | null = null
  let studioLog: Array<{ role: 'user' | 'assistant'; text: string }> = []
  let studioCount = 3
  /** Composer text, preserved across re-renders (the panel is rebuilt often). */
  let studioDraft = ''

  /**
   * A job is "running" only while it can still change; a terminal echo is history.
   *
   * The backend clears a dead job itself, but the panel must not be its own
   * hostage either: this used to read `phase` alone, so one stuck echo disabled
   * Generate and Stop for good. The age check means a run that stopped reporting
   * stops blocking the UI even if no message ever arrives.
   */
  const STUDIO_JOB_MAX_AGE_MS = 10 * 60 * 1000
  const studioBusy = (): boolean => {
    if (!studioJob) return false
    if (studioJob.phase !== 'planning' && studioJob.phase !== 'generating') return false
    const started = Number(studioJob.startedAt) || 0
    if (started && Date.now() - started > STUDIO_JOB_MAX_AGE_MS) {
      // Deliberately not cleared here: rendering stays a pure read. Dropping it
      // is enough to unblock the buttons, and the backend will echo the truth.
      return false
    }
    return true
  }
  const studioProgress = (): string => studioJob?.status ?? ''

  // Studio is its own DOM tree: repaint it whenever settings change so the
  // gallery and toolbar reflect a new image count / context size immediately.
  const offSettingsStudio = onSettingsChanged(() => {
    if (!studioRoot) return
    studioCount = clampImageCount(s().standalone.imageCount)
    renderStudio()
  })

  function openStudio(): void {
    studioCount = clampImageCount(s().standalone.imageCount)
    // Opening the studio is also how a user finds out what the current chat is
    // doing, so always ask for its gallery and job — not only on first open.
    if (!studioWidget) {      studioWidget = ctx.ui.createFloatWidget({
        width: 720,
        height: 540,
        // Open in the upper-right, clear of the message composer at the bottom.
        initialPosition: { x: Math.max(40, window.innerWidth - 760), y: 56 },
        snapToEdge: false,
        tooltip: 'Standalone Image Studio',
      })
      studioRoot = el('div', 'iai-studio')
      studioWidget!.root.appendChild(studioRoot)
      // The host's content box does not stretch its children, so give the
      // wrapper an explicit height or the panel collapses to content height.
      studioWidget!.root.style.height = '100%'
      studioWidget!.root.style.display = 'flex'
      studioWidget!.root.style.minHeight = '0'
    }
    studioTab = 'gallery'
    // Ask for the current gallery: `hello` only covers the moment the frontend
    // booted, so a studio opened later showed a stale count ("Gallery 0") even
    // though the chat already held images.
    if (state.chatId) {
      requestGallery()
      // Catch up on a run that started (or finished) while this window was shut:
      // the images are still being generated, and the user must be able to stop.
      ctx.sendToBackend({ type: 'standalone_status', chatId: state.chatId } satisfies FrontendToBackend)
    }
    renderStudio()
  }

  /**
   * Re-read this chat's gallery from the backend.
   *
   * One function so every caller asks the same way, and so a manual refresh is
   * possible: the images are files, and the panel has no way to know one was
   * deleted or added outside it.
   */
  function requestGallery(): void {
    if (!state.chatId) return
    ctx.sendToBackend({ type: 'gallery_get', chatId: state.chatId } satisfies FrontendToBackend)
  }

  /**
   * Update only the status line and the assistant log. Rebuilding the whole
   * studio on every progress tick wiped the composer and re-printed the
   * "Prepared…" line, which is what made the log loop.
   */
  function updateStudioProgress(): void {
    if (!studioRoot) return
    const status = studioRoot.querySelector('.iai-studio-status')
    if (status) status.textContent = studioBusy() ? studioProgress() || 'Working…' : 'Ready'
    const log = studioRoot.querySelector('.iai-studio-chat')
    if (log) {
      // Append only what is missing rather than re-rendering the transcript.
      const rendered = log.querySelectorAll('.iai-studio-line').length
      for (let i = rendered; i < studioLog.length; i++) {
        const line = studioLog[i]
        const node = el('div', `iai-studio-line ${line.role}`, line.text)
        log.appendChild(node)
        log.scrollTop = log.scrollHeight
      }
    }
    // Stop/Generate follow the job, not a local flag: mid-run reopen has to show
    // Stop as pressable. Generate is left enabled - disabling it was the visible
    // half of the job gate and made a stale echo look like a dead panel.
    const send = studioRoot.querySelector('.iai-studio-send') as HTMLButtonElement | null
    const stop = studioRoot.querySelector('.iai-studio-stop') as HTMLButtonElement | null
    if (send) send.disabled = false
    if (stop) stop.disabled = !studioJob || (studioJob.phase !== 'planning' && studioJob.phase !== 'generating')
  }

  function closeStudio(): void {
    if (studioWidget) {
      try {
        studioWidget.destroy()
      } catch {
        /* host already removed it */
      }
      studioWidget = null
      studioRoot = null
    }
  }

  /** Open the studio on the gallery tab, centered — the original's second button. */
  function openGalleryCentered(): void {
    openStudio()
    studioTab = 'gallery'
    renderStudio()
    try {
      studioWidget?.moveTo(Math.max(20, Math.round((window.innerWidth - 760) / 2)), 56)
      studioWidget?.setSize(760, 560)
    } catch {
      /* older host */
    }
  }

  function renderStudio(): void {
    if (!studioRoot) return
    studioRoot.textContent = ''

    const head = el('div', 'iai-studio-head')
    const title = el('b', undefined, 'Standalone Image Studio')
    const status = el('span', 'iai-hint iai-studio-status', studioBusy() ? studioProgress() || 'Working…' : 'Ready')
    // A job may belong to another chat if the user switched mid-batch: say so,
    // because the counter would otherwise look wrong for the chat on screen.
    if (studioJob && state.chatId && studioJob.chatId !== state.chatId) {
      status.textContent = `${studioJob.status} (another chat)`
    }
    const close = el('button', 'iai-btn', '✕')
    close.title = 'Close to the panel'
    close.addEventListener('click', closeStudio)
    head.append(title, status, close)
    studioRoot.appendChild(head)

    const tabs = el('div', 'iai-studio-tabs')
    for (const [key, label] of [
      ['assistant', 'Assistant'],
      ['gallery', `Gallery ${(state.gallery ?? []).length}`],
    ] as Array<[typeof studioTab, string]>) {
      const tabButton = el('button', `iai-tab${studioTab === key ? ' active' : ''}`, label)
      tabButton.addEventListener('click', () => {
        studioTab = key
        renderStudio()
      })
      tabs.appendChild(tabButton)
    }
    studioRoot.appendChild(tabs)

    // toolbar: live controls, not read-only mirrors. In the original these ARE
    // the authoritative settings; the extension panel is the backup mirror.
    const bar = el('div', 'iai-studio-bar')

    // Context size with arrow steppers. 0 = every AI message in the chat.
    const ctxWrap = el('label', 'iai-hint')
    ctxWrap.appendChild(document.createTextNode('Context '))
    const ctxDown = el('button', 'iai-btn', '▾')
    ctxDown.title = 'Less context'
    const ctxInput = el('input') as HTMLInputElement
    ctxInput.type = 'number'
    ctxInput.min = '0'
    ctxInput.value = String(s().standalone.contextSize ?? 5)
    ctxInput.style.width = '52px'
    const ctxUp = el('button', 'iai-btn', '▴')
    ctxUp.title = 'More context'
    const setContext = (value: number): void => {
      const next = Math.max(0, Math.floor(value))
      ctxInput.value = String(next)
      save({ standalone: { ...s().standalone, contextSize: next } })
    }
    ctxDown.addEventListener('click', () => setContext((s().standalone.contextSize ?? 5) - 1))
    ctxUp.addEventListener('click', () => setContext((s().standalone.contextSize ?? 5) + 1))
    ctxInput.addEventListener('change', () => setContext(Number(ctxInput.value) || 0))
    ctxWrap.append(ctxDown, ctxInput, ctxUp)
    bar.appendChild(ctxWrap)

    // Image count with arrow steppers.
    const countWrap = el('label', 'iai-hint')
    countWrap.appendChild(document.createTextNode('Images '))
    const countDown = el('button', 'iai-btn', '▾')
    countDown.title = 'Fewer images'
    const countInput = el('input') as HTMLInputElement
    countInput.type = 'number'
    countInput.min = '1'
    countInput.removeAttribute('max')
    countInput.value = String(clampImageCount(s().standalone.imageCount))
    countInput.style.width = '46px'
    const countUp = el('button', 'iai-btn', '▴')
    countUp.title = 'More images'
    const setCount = (value: number): void => {
      const next = clampImageCount(value)
      countInput.value = String(next)
      studioCount = next
      save({ standalone: { ...s().standalone, imageCount: next } })
    }
    countDown.addEventListener('click', () => setCount(clampImageCount(s().standalone.imageCount) - 1))
    countUp.addEventListener('click', () => setCount(clampImageCount(s().standalone.imageCount) + 1))
    countInput.addEventListener('change', () => setCount(Number(countInput.value) || 1))
    countWrap.append(countDown, countInput, countUp)
    bar.appendChild(countWrap)

    // Diaporama cooldown, matching the original's per-second setting.
    const diaRow = el('label', 'iai-hint')
    diaRow.appendChild(document.createTextNode('Diaporama '))
    const diaInput = el('input') as HTMLInputElement
    diaInput.type = 'number'
    diaInput.min = '1'
    diaInput.value = String(Math.max(1, s().standalone.slideshowSeconds || 5))
    diaInput.style.width = '46px'
    diaInput.addEventListener('change', () => {
      const next = Math.max(1, Number(diaInput.value) || 5)
      save({ standalone: { ...s().standalone, slideshowSeconds: next } })
    })
    diaRow.append(diaInput, document.createTextNode(' s'))
    bar.appendChild(diaRow)

    // Context sources: the original exposes these in the studio itself.
    const sources = el('div', 'iai-studio-sources')
    const sourceToggle = (
      label: string,
      checked: boolean,
      onChange: (value: boolean) => void,
      title?: string,
    ) => {
      const wrap = el('label', 'iai-hint')
      wrap.title = title ?? ''
      const box = el('input') as HTMLInputElement
      box.type = 'checkbox'
      box.checked = checked
      box.addEventListener('change', () => onChange(box.checked))
      wrap.append(box, document.createTextNode(` ${label}`))
      return wrap
    }

    sources.appendChild(
      sourceToggle(
        'Character card',
        Boolean(s().standalone.includeCharacterCard),
        (value) => save({ standalone: { ...s().standalone, includeCharacterCard: value } }),
        'Every non-empty V2/V3 card field: description, personality, scenario, summary, creator notes, appearance, system prompt',
      ),
    )
    sources.appendChild(
      sourceToggle(
        'First message',
        Boolean(s().standalone.includeFirstMessage),
        (value) => save({ standalone: { ...s().standalone, includeFirstMessage: value } }),
      ),
    )
    sources.appendChild(
      sourceToggle(
        'Tracker / prompt injection',
        Boolean(s().standalone.includeExtensionPrompts),
        (value) => save({ standalone: { ...s().standalone, includeExtensionPrompts: value } }),
        'Extensions, trackers and injected prompt blocks that parse data outside the chat',
      ),
    )
    sources.appendChild(
      sourceToggle(
        'World info / lorebook',
        Boolean(s().standalone.includeWorldInfo),
        (value) => save({ standalone: { ...s().standalone, includeWorldInfo: value } }),
        'Active lorebook entries for this card',
      ),
    )
    bar.appendChild(sources)

    // The auto switch: the studio's whole reason to exist. When it is on, every
    // finished reply feeds a chronological image sequence without touching the
    // roleplay. The Generate button stays for one-offs and follow-ups.
    const autoWrap = el('label', 'iai-hint')
    autoWrap.title =
      'When on, every new assistant reply automatically produces its images, in story order, without altering the roleplay.'
    const autoBox = el('input') as HTMLInputElement
    autoBox.type = 'checkbox'
    autoBox.checked = Boolean(s().standalone.autoGenerate)
    autoBox.addEventListener('change', () => {
      save({ standalone: { ...s().standalone, autoGenerate: autoBox.checked } })
      renderStudio()
    })
    autoWrap.append(autoBox, document.createTextNode(' Auto'))
    if (s().standalone.autoGenerate) {
      autoWrap.appendChild(el('span', 'iai-pill', 'on'))
    }
    bar.appendChild(autoWrap)

    // Opt-in only, and wiped at the start of every run: it holds the model's raw
    // reply for the most recent generation, which is the user's own chat content.
    const rawWrap = el('label', 'iai-hint')
    rawWrap.title =
      'Keep the last raw planner reply (including reasoning) so it can be checked from the assistant menu. Overwritten by the next run.'
    const rawBox = el('input') as HTMLInputElement
    rawBox.type = 'checkbox'
    rawBox.checked = Boolean(s().standalone.saveRawOutput)
    rawBox.addEventListener('change', () => {
      save({ standalone: { ...s().standalone, saveRawOutput: rawBox.checked } })
      renderStudio()
    })
    rawWrap.append(rawBox, document.createTextNode(' Save raw output'))
    if (s().standalone.saveRawOutput) {
      rawWrap.appendChild(el('span', 'iai-pill', 'on'))
    }
    bar.appendChild(rawWrap)

    // Open the last saved planner reply without leaving the studio: the checkbox
    // above only decides whether one is kept, and until now the only way to read
    // it was the General tab's menu.
    const rawOpen = el('button', 'iai-btn', 'Raw output')
    rawOpen.title = 'Show the last raw planner reply (and its reasoning), exactly as the model returned it.'
    rawOpen.addEventListener('click', () => openRawOutputModal())
    bar.appendChild(rawOpen)

    // The global prefix is set once on the Global tab but it is what every image
    // in this window carries, so show which one is live and let it be switched
    // without closing the studio.
    const livePrefix = activePrefixes(s().prefixes)
    const prefixBox = el('label', 'iai-hint')
    prefixBox.title = 'Global prefix applied to every prompt. Edit the pair or save presets on the Global tab.'
    prefixBox.appendChild(document.createTextNode('Prefix '))
    const prefixSelect = el('select', 'iai-select') as HTMLSelectElement
    const noneOpt = el('option') as HTMLOptionElement
    noneOpt.value = ''
    noneOpt.textContent = livePrefix.positive || livePrefix.negative ? 'Live pair' : '— none —'
    prefixSelect.appendChild(noneOpt)
    for (const preset of ensurePrefixSettings(s().prefixes).presets) {
      const opt = el('option') as HTMLOptionElement
      opt.value = preset.id
      opt.textContent = preset.name || '(unnamed)'
      prefixSelect.appendChild(opt)
    }
    prefixSelect.value = ensurePrefixSettings(s().prefixes).activePresetId
    prefixSelect.addEventListener('change', () => {
      // Picking the blank entry keeps the live pair as it is; picking a preset
      // copies it in, exactly like the Global tab's "Use" button.
      if (prefixSelect.value) save({ prefixes: applyPrefixPreset(s(), prefixSelect.value).prefixes })
      renderStudio()
    })
    prefixBox.appendChild(prefixSelect)
    bar.appendChild(prefixBox)

    const clear = el('button', 'iai-btn', 'Clear gallery')
    clear.addEventListener('click', () => {
      if (!state.chatId) return
      ctx.sendToBackend({ type: 'gallery_clear', chatId: state.chatId } satisfies FrontendToBackend)
    })
    bar.appendChild(clear)
    studioRoot.appendChild(bar)

    if (studioTab === 'gallery') {
      const body = el('div', 'iai-studio-gallery')
      const entries = state.gallery ?? []
      if (entries.length === 0) {
        body.appendChild(el('div', 'iai-hint', 'This chat has no standalone images yet.'))
        // The viewer is an independent window; let it be opened (and positioned)
        // before the first image exists.
        const openEmpty = el('button', 'iai-btn', 'Open image viewer window')
        openEmpty.addEventListener('click', () => openViewer(0))
        body.appendChild(openEmpty)
      } else {
        // `state.gallery` is already newest-first (addEntry prepends), so render
        // it as-is. Reversing here put the OLDEST image at the top, which is what
        // made the first thumbnail open image 33/33.
        for (const entry of entries) {
          const figure = el('figure', 'iai-studio-cell')
          const img = el('img', 'iai-thumb') as HTMLImageElement
          img.src = entry.url
          img.loading = 'lazy'
          img.alt = entry.prompt || 'generated image'
          // `entries.indexOf(entry)` is a newest-first index; openViewer converts it.
          img.addEventListener('click', () => openViewer(entries.indexOf(entry)))
          const caption = el('figcaption')
          const detach = el('button', 'iai-btn', '↗')
          detach.title = s().standalone.viewerPlacement === 'sidebar'
            ? 'Open in the sidebar gallery'
            : 'Open detached viewer'
          detach.addEventListener('click', () => openViewer(entries.indexOf(entry)))
          const remove = el('button', 'iai-btn danger', '✕')
          remove.title = 'Delete image'
          remove.addEventListener('click', () => {
            if (!state.chatId) return
            ctx.sendToBackend({ type: 'gallery_remove', chatId: state.chatId, id: entry.id } satisfies FrontendToBackend)
          })
          caption.append(detach, remove)
          figure.append(img, caption)
          body.appendChild(figure)
        }
      }
      studioRoot.appendChild(body)
    } else {
      const body = el('div', 'iai-studio-chat')
      if (studioLog.length === 0) {
        body.appendChild(
          el('div', 'iai-hint', 'Ask for one image or a chronological sequence. Story context is added automatically.'),
        )
      }
      for (const line of studioLog) {
        body.appendChild(el('div', `iai-studio-line ${line.role}`, line.text))
      }
      studioRoot.appendChild(body)
    }

    // footer: request + generate/stop
    const foot = el('div', 'iai-studio-foot')
    const input = el('textarea', 'iai-area') as HTMLTextAreaElement
    input.rows = 2
    input.placeholder = 'Describe an image, or ask for a chronological sequence… (Enter sends, Shift+Enter newline)'
    input.style.minHeight = '46px'
    // Keep whatever the user typed across the many re-renders.
    input.value = studioDraft
    input.addEventListener('input', () => {
      studioDraft = input.value
    })
    const send = el('button', 'iai-btn primary iai-studio-send', 'Generate')
    const stop = el('button', 'iai-btn iai-studio-stop', 'Stop')
    // Generate is never disabled: a disabled button with no explanation is
    // indistinguishable from a broken panel, and it was the visible symptom of
    // the job gate. Stop only needs a job to exist.
    stop.disabled = !studioJob || (studioJob.phase !== 'planning' && studioJob.phase !== 'generating')

    const submit = (): void => {
      const text = input.value.trim()
      if (!text) return
      if (!state.chatId) {
        notice = '!Open a chat first.'
        render()
        return
      }
      studioDraft = ''
      input.value = ''
      void runStandalone(text)
    }

    // Enter sends, Shift+Enter makes a new line (the original behaves this way).
    input.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        submit()
      }
    })
    send.addEventListener('click', submit)
    stop.addEventListener('click', () => {
      // Ask the backend to stop. The loop reads the flag between images and the
      // planner call is aborted, so this interrupts a batch even now that this
      // window is not the one running it. The status comes back from the backend,
      // which is why nothing is set locally here.
      ctx.sendToBackend({
        type: 'standalone_stop',
        chatId: state.chatId ?? null,
        jobId: studioJob?.id,
      } satisfies FrontendToBackend)
      if (studioJob) studioJob = { ...studioJob, status: 'Stopping…' }
      updateStudioProgress()
    })
    foot.append(input, send, stop)
    studioRoot.appendChild(foot)
  }

  /**
   * Start a standalone batch.
   *
   * Planning and generation both happen in the backend job, in ONE request: the
   * job echoes progress as it goes, so this window never has to hold the run
   * together. Asking the backend to plan first and then to generate (the old
   * two-call shape) meant the planning call was not cancellable and a closed
   * window could not resume the count.
   */
  async function runStandalone(request: string, options?: { auto?: boolean }): Promise<void> {
    if (!state.chatId) {
      notice = '!Open a chat first.'
      render()
      return
    }
    // No guard here on purpose. Gating the send on the last echoed job meant a
    // stale or half-finished echo disabled Generate for good: the click returned
    // before sending anything, so the panel looked broken with no error. The
    // backend accepts a run whenever asked; if one is already going, its own
    // messages report what happened.
    const auto = Boolean(options?.auto)
    studioLog = [{ role: 'user', text: request || 'Create images from this story context.' }]
    // An automatic run must not steal the user's attention from a one-off they
    // are reading; only jump to the assistant tab when a human asked.
    if (!auto) {
      studioTab = 'assistant'
      studioDraft = ''
    }
    renderStudio()

    ctx.sendToBackend({
      type: 'standalone_run',
      requestId: requestId(),
      chatId: state.chatId,
      request,
      auto,
    } satisfies FrontendToBackend)
  }

  // -------------------------------------------------------------- gallery ---

  /** Per-chat image history: the list here, the viewer in a floating window. */
  function renderGallery(): HTMLElement {
    const box = card(
      state.charName
        ? `Gallery — ${state.charName}`
        : state.chatId
          ? 'Gallery — this chat'
          : 'Gallery',
    )

    const entries = state.gallery ?? []
    if (!state.chatId) {
      box.appendChild(el('div', 'iai-hint', 'Open a chat to see the images generated in it.'))
      return box
    }
    if (entries.length === 0) {
      box.appendChild(
        el('div', 'iai-hint', 'No images yet in this chat. Generate one, or run a rescan on the last messages.'),
      )
      return box
    }

    box.appendChild(el('div', 'iai-hint', `${entries.length} image(s) stored for this chat.`))

    const grid = el('div', 'iai-gallery')
    for (const entry of entries) {
      const cell = el('div', 'iai-cell')
      const img = el('img', 'iai-thumb') as HTMLImageElement
      img.src = entry.url
      img.loading = 'lazy'
      img.alt = entry.prompt || 'generated image'
      img.addEventListener('click', () => openViewer(entries.indexOf(entry)))
      const remove = el('button', 'iai-cell-x', '✕')
      remove.title = 'Remove from this chat'
      remove.addEventListener('click', (event) => {
        event.stopPropagation()
        ctx.sendToBackend({ type: 'gallery_remove', chatId: state.chatId!, id: entry.id } satisfies FrontendToBackend)
      })
      cell.append(img, remove)
      grid.appendChild(cell)
    }
    box.appendChild(grid)

    const actions = el('div', 'iai-row')
    const open = el('button', 'iai-btn primary', 'Open viewer')
    open.addEventListener('click', () => openViewer(0))
    const clear = el('button', 'iai-btn danger', 'Clear this chat')
    clear.addEventListener('click', () => {
      ctx.sendToBackend({ type: 'gallery_clear', chatId: state.chatId! } satisfies FrontendToBackend)
      notice = 'Gallery cleared for this chat.'
      render()
    })
    actions.append(open, clear)
    box.appendChild(actions)

    return box
  }

  // Detached media viewer: its own floating window, so closing the studio leaves
  // the image open. Survives studio close by design (that was the complaint).
  const viewer = createViewer({
    // Newest first, exactly as the grid shows it. With 60+ images the newest must
    // be at the top so the latest picture is never a scroll away — the *order* is
    // deliberate. Only the arrow behaviour was wrong, and that lives in the viewer.
    getEntries: () => (state.gallery ?? []).map((entry) => ({
      id: entry.id,
      url: entry.url,
      prompt: entry.prompt,
      createdAt: entry.createdAt,
    })),
    getCooldown: () => s().standalone.slideshowSeconds,
    createFloatWidget: (options) => ctx.ui.createFloatWidget(options) as never,
    addStyle: (css) => ctx.dom.addStyle(css),
    // The zoom is remembered in settings, so the same detail comes back on the
    // next picture and after a restart. Most generations share a resolution, so
    // the stored framing usually lands where the user left it.
    getZoom: () => parseZoom(JSON.stringify(s().viewerZoom ?? { scale: 1, nx: 0, ny: 0 })),
    setZoom: (state) => {
      save({ viewerZoom: { scale: state.scale, nx: state.nx, ny: state.ny } })
    },
    getDrawerWidth: () => {
      const panel = root.closest('[class*="drawer"]') as HTMLElement | null
      return Math.round(panel?.getBoundingClientRect().width ?? 0)
    },
  })

  /**
   * The same stage, in a drawer tab.
   *
   * Both surfaces read the same gallery and the same remembered zoom, so switching
   * placement never changes what you see, only where it lives.
   */
  const sidebarGallery = createSidebarGallery({
    getEntries: () => (state.gallery ?? []).map((entry) => ({
      id: entry.id,
      url: entry.url,
      prompt: entry.prompt,
      createdAt: entry.createdAt,
    })),
    getCooldown: () => s().standalone.slideshowSeconds,
    getZoom: () => parseZoom(JSON.stringify(s().viewerZoom ?? { scale: 1, nx: 0, ny: 0 })),
    setZoom: (state) => {
      save({ viewerZoom: { scale: state.scale, nx: state.nx, ny: state.ny } })
    },
    getTitle: () => state.charName ? `Gallery - ${state.charName}` : 'Gallery',
    // The same Auto switch the studio toolbar has (standalone.autoGenerate), so
    // toggling auto image generation no longer requires opening the floating
    // studio. save() persists it through the backend and repaints the studio if
    // it happens to be open.
    getAuto: () => Boolean(s().standalone?.autoGenerate),
    setAuto: (value) => {
      save({ standalone: { ...s().standalone, autoGenerate: Boolean(value) } })
      notice = value ? 'Auto image generation is on.' : 'Auto image generation is off.'
      if (studioRoot) renderStudio()
    },
    onRequestRefresh: () => requestGallery(),
    onClose: () => sidebarGallery.showGrid(),
    onDelete: (url) => {
      const match = (state.gallery ?? []).find((entry) => entry.url === url)
      if (!match || !state.chatId) return
      ctx.sendToBackend({ type: 'gallery_remove', chatId: state.chatId, id: match.id } satisfies FrontendToBackend)
    },
    onOpenFloat: (index) => viewer.open(index),
  })
  viewerTabRoot.appendChild(sidebarGallery.root)

  /** Keep the tab's badge and contents in step with the gallery. */
  function syncViewerTab(): void {
    const count = (state.gallery ?? []).length
    try {
      viewerTab.setBadge(count ? String(count) : null)
    } catch {
      /* older host */
    }
    sidebarGallery.refresh()
  }

  // Land on the grid whenever the tab is opened, so a stale full-size image from
  // an earlier visit is never what greets the user.
  viewerTab.onActivate(() => {
    sidebarGallery.activate()
  })

  function openViewer(index: number): void {
    // Callers pass an index into `state.gallery`, which the viewer now receives
    // in the same newest-first order, so no translation is needed.
    if (s().standalone.viewerPlacement === 'sidebar') {
      // The drawer surface, so the chat column makes room for the picture.
      const list = state.gallery ?? []
      if (!list.length && index === 0) {
        // Nothing to show yet: still worth opening, it explains itself.
        syncViewerTab()
        viewerTab.activate()
        return
      }
      syncViewerTab()
      sidebarGallery?.show(index)
      viewerTab.activate()
      return
    }
    viewer.open(index)
  }

  function closeViewer(): void {
    viewer.close()
  }

  const offBackend = ctx.onBackendMessage((payload) => {
    const msg = payload as BackendToFrontend
    if (msg.type === 'rule_saved') {
      const resolver = pendingRuleSave.get(msg.requestId)
      if (resolver) {
        pendingRuleSave.delete(msg.requestId)
        resolver(!msg.error)
      }
      if (msg.error) notice = `!${msg.error}`
      return
    }
    if (msg.type === 'state_saved') {
      const pending = pendingSaves.get(msg.revision)
      if (pending) {
        pendingSaves.delete(msg.revision)
        if (msg.error) {
          // The backend refused the write: pull the stored truth back so the panel
          // stops showing a change that never landed.
          saveError = msg.error
          reloadState()
          pending.resolve()
          return
        }
        saveError = ''
        pending.resolve()
      }
      return
    }
    if (msg.type === 'state') {
      const sameChat = msg.state.chatId === state.chatId
      // The frontend bundle reloads with the page, but the backend worker only
      // reloads when the server restarts. During that window a new frontend can
      // receive settings from an older backend that has no `planner`. Backfill
      // defaults so one lagging field cannot blank a whole tab.
      //
      // An open rule/filter editor holds a draft that is not in `state` yet, so a
      // push landing mid-edit would discard the user's typing. Keep the draft and
      // skip the repaint; the next explicit render picks the new state up.
      state = ensureDefaults(msg.state)
      if (!sameChat && !editing.replacement && !editing.filter) notice = ''
      if (!editing.replacement && !editing.filter) render()
      // Modals, studio and viewer live outside `root`; they only learn about new
      // settings through this notification.
      notifySettingsChanged()
      return
    }
    if (msg.type === 'character_list') {
      const resolver = pendingCharacters.get(msg.requestId)
      if (resolver) {
        pendingCharacters.delete(msg.requestId)
        resolver(msg.characters ?? [])
      }
      return
    }
    if (msg.type === 'direct_catalog_result') {
      // A late answer for an old kind|url (the user switched provider while it
      // was in flight) must not overwrite the lists that belong to the current
      // one. Only the latest request's answer is applied.
      if (catalogRequestKey && msg.requestId !== catalogRequestKey) return
      catalogLoading = false
      if (msg.catalog) {
        catalog.models = msg.catalog.models ?? []
        catalog.vaes = msg.catalog.vaes ?? []
        catalog.samplers = msg.catalog.samplers ?? []
        catalog.schedulers = msg.catalog.schedulers ?? []
        catalog.presets = msg.catalog.presets ?? []
        catalog.textEncoders = msg.catalog.textEncoders ?? []
        catalog.currentModel = msg.catalog.currentModel ?? ''
        catalog.error = msg.catalog.error ?? ''
        catalog.loras = msg.catalog.loras ?? []
        catalog.checkpoints = msg.catalog.checkpoints ?? []
        catalog.unets = msg.catalog.unets ?? []
        catalogError = ''
        directNotice = msg.note === 'comfy' || msg.catalog.note
          ? (msg.catalog.models?.length
            ? `ComfyUI: ${catalog.checkpoints.length} checkpoint(s), ${catalog.unets.length} UNET(s), ${catalog.vaes.length} VAE(s), ${catalog.textEncoders.length} CLIP(s), ${catalog.samplers.length} sampler(s), ${catalog.loras.length} LoRA(s).`
            : 'ComfyUI server reachable, but it listed no models.')
          : `Loaded ${catalog.models.length} checkpoints, ${catalog.samplers.length} samplers, ${catalog.vaes.length} VAEs, ${catalog.textEncoders.length} text encoders.`
      } else {
        catalog.error = msg.error ?? 'Could not read the backend.'
        directNotice = `!${catalog.error}`
        // Keep catalogKey as-is: the next repaint must NOT re-read the same dead
        // URL. Only the user's "Read backend" click clears it and tries again.
        catalogError = catalog.error
      }
      render()
      return
    }
    if (msg.type === 'direct_test_result') {
      directNotice = msg.ok ? (msg.note ?? 'Backend reachable.') : `!${msg.error ?? 'Test failed'}`
      render()
      return
    }
    if (msg.type === 'chat_resolved') {
      const pending = pendingResolve.get(msg.requestId)
      if (pending) {
        pendingResolve.delete(msg.requestId)
        pending({
          characterId: msg.characterId ?? null,
          charName: msg.charName ?? null,
          charAvatar: msg.charAvatar ?? null,
        })
      }
      return
    }
    if (msg.type === 'separate_planned') {
      const pending = pendingSeparate.get(msg.requestId)
      if (pending) {
        pendingSeparate.delete(msg.requestId)
        pending({ plan: msg.plan, slots: msg.slots, error: msg.error })
      }
      return
    }
    if (msg.type === 'separate_generated') {
      const pending = pendingSeparateGeneration.get(msg.requestId)
      if (pending) {
        pendingSeparateGeneration.delete(msg.requestId)
        pending(msg.url ? { url: msg.url } : null)
      }
      return
    }
    if (msg.type === 'separate_applied') {
      if (!msg.ok) notice = `!${msg.error ?? 'Could not write the images into the message.'}`
      render()
      return
    }
    if (msg.type === 'planner_options_result') {
      state.textConnections = msg.connections ?? []
      state.presetOptions = msg.presets ?? []
      state.presetOptionsNote = msg.note
      notice = msg.error
        ? `!${msg.error}`
        : msg.note
          ? `!${msg.note}`
          : `Planner options refreshed: ${state.textConnections.length} connection(s), ${state.presetOptions.length} preset(s).`
      // Connections arrived after the panel opened: let open modals (the AI
      // editor's connection picker) repaint with the fresh list.
      notifySettingsChanged()
      render()
      return
    }
    if (msg.type === 'raw_output') {
      const pending = pendingRawOutput.get(msg.requestId)
      if (pending) {
        pendingRawOutput.delete(msg.requestId)
        pending(msg.output ?? null, msg.error)
      }
      return
    }
    if (msg.type === 'st_import_result') {
      const pending = pendingStImport.get(msg.requestId)
      if (pending) {
        pendingStImport.delete(msg.requestId)
        pending(msg)
      }
      return
    }
    if (msg.type === 'st_snapshot_result') {
      const pending = pendingStSnapshot.get(msg.requestId)
      if (pending) {
        pendingStSnapshot.delete(msg.requestId)
        pending({ data: msg.data, counts: msg.counts, error: msg.error })
      }
      return
    }
    if (msg.type === 'scene_state') {
      if (msg.chatId === state.chatId) {
        sceneEntries = (msg.entries ?? []) as SceneEntry[]
        sceneLastPrompts = msg.lastPrompts ?? []
        sceneManual = msg.manual === true
        render()
      }
      return
    }
    if (msg.type === 'model_reply') {
      const pending = pendingModel.get(msg.requestId)
      if (pending) {
        pendingModel.delete(msg.requestId)
        if (msg.error) pending.reject(new Error(msg.error))
        else pending.resolve({ text: msg.text, turns: msg.turns?.length ? msg.turns : [msg.text] })
      }
      return
    }
    // `standalone_planned` is no longer requested (planning happens inside the
    // job), but an older backend may still send it; ignore it rather than throw.
    if (msg.type === 'standalone_planned') {
      return
    }
    if (msg.type === 'standalone_job') {
      // The backend's job is the truth. Adopt it verbatim so a studio opened
      // mid-batch immediately shows "Generating 3 / 7" and a live Stop.
      const previous = studioJob
      studioJob = msg.job ?? null
      // A job echo is proof the run is alive or over, so the panel's button label
      // must not stay on "Working…" from an earlier click.
      busy = false
      if (studioJob && !studioLog.length) {
        studioLog = [{
          role: 'user',
          text: studioJob.origin === 'auto'
            ? 'Create images from the new story activity.'
            : 'Create images from this story context.',
        }]
      }
      // Announce the batch size once, when planning turns into generating. This
      // used to be written by the frontend after its own planning call; the run
      // plans inside the backend now, so the count arrives with the job.
      if (
        studioJob
        && studioJob.phase === 'generating'
        && studioJob.total > 0
        && (previous?.total !== studioJob.total || previous?.phase !== 'generating')
      ) {
        studioLog.push({ role: 'assistant', text: `Prepared ${studioJob.total} image prompt(s). Generating…` })
      }
      if (studioRoot) renderStudio()
      // The panel's Actions card shows the same status, so repaint it too.
      render()
      return
    }
    if (msg.type === 'standalone_progress') {
      // Never re-render the whole studio here: that destroys the composer and
      // re-prints the log. Only the status line changes.
      if (msg.job) studioJob = msg.job
      updateStudioProgress()
      return
    }
    if (msg.type === 'standalone_result') {
      const stopped = msg.exitStopped
      if (msg.error) studioLog.push({ role: 'assistant', text: `Error: ${msg.error}` })
      else if (stopped) studioLog.push({ role: 'assistant', text: `Stopped — ${msg.generated} image(s) added.` })
      else studioLog.push({ role: 'assistant', text: `Done — ${msg.generated} image(s) added to this chat.` })
      if (msg.generated > 0) studioTab = 'gallery'
      // The terminal `standalone_job` clears the busy state; render once so the
      // transcript shows on top of the refreshed gallery.
      renderStudio()
      return
    }
    if (msg.type === 'gallery') {
      if (msg.chatId === state.chatId) {
        state.gallery = msg.entries
        // Keep an open viewer in sync so a slideshow picks up new arrivals.
        viewer.refresh()
  syncViewerTab()
        renderStudio()
        render()
      }
      return
    }
    if (msg.type === 'run_result') {
      busy = false
      notice = msg.error
        ? `!${msg.error}`
        : msg.generated > 0
          ? `Generated ${msg.generated} image(s)${msg.failed ? `, ${msg.failed} failed` : ''}.`
          : msg.failed
            ? `!${msg.failed} generation(s) failed.`
            : 'No pic tags found in those messages.'
      render()
      return
    }
  })

  /** Fill in anything an older backend did not send, so renders never throw. */
  /**
   * Fill in what an older build's state is missing, and adopt renamed fields.
   *
   * `positive`/`negativeSuffix` on a direct preset became `positiveHead`/
   * `negativeHead` when the naming settled: they lead the prompt, they do not
   * trail it. A preset saved before the rename would otherwise come back with
   * empty heads and silently stop contributing its quality stack.
   */
  function adoptRenamedPresetFields(raw: unknown): unknown {
    if (!raw || typeof raw !== 'object') return raw
    const direct = (raw as { direct?: { presets?: unknown[] } }).direct
    if (!direct || !Array.isArray(direct.presets)) return raw
    const presets = direct.presets.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry
      const preset = entry as Record<string, unknown>
      const positiveHead = typeof preset.positiveHead === 'string' ? preset.positiveHead : String(preset.positive ?? '')
      const negativeHead = typeof preset.negativeHead === 'string' ? preset.negativeHead : String(preset.negativeSuffix ?? '')
      const { positive: _dropPositive, negativeSuffix: _dropNegative, ...rest } = preset
      return { ...rest, positiveHead, negativeHead }
    })
    return { ...(raw as Record<string, unknown>), direct: { ...direct, presets } }
  }

  function ensureDefaults(next: BackendState): BackendState {
    next = adoptRenamedPresetFields(next) as BackendState
    return {
      ...next,
      settings: {
        ...structuredClone(DEFAULT_SETTINGS),
        ...(next.settings ?? {}),
        planner: { ...DEFAULT_PLANNER, ...((next.settings ?? {}) as Partial<Settings>).planner },
        aiEditor: {
          ...DEFAULT_AI_EDITOR,
          ...(next.settings ?? {}).aiEditor,
          presets: Array.isArray((next.settings ?? {}).aiEditor?.presets) ? (next.settings ?? {}).aiEditor!.presets : [],
        },
        separate: { ...DEFAULT_SETTINGS.separate, ...(next.settings ?? {}).separate },
        standalone: { ...DEFAULT_SETTINGS.standalone, ...(next.settings ?? {}).standalone },
        promptInjection: { ...DEFAULT_SETTINGS.promptInjection, ...(next.settings ?? {}).promptInjection },
        sceneLibrary: { ...DEFAULT_SETTINGS.sceneLibrary, ...(next.settings ?? {}).sceneLibrary },
        charPrompts: (next.settings ?? {}).charPrompts ?? {},
        charPrefixes: (next.settings ?? {}).charPrefixes ?? {},
        charSceneEnabled: (next.settings ?? {}).charSceneEnabled ?? {},
        charSceneCategories: (next.settings ?? {}).charSceneCategories ?? {},
        prefixes: ensurePrefixSettings((next.settings ?? {}).prefixes),
        activeCharSlot: (next.settings ?? {}).activeCharSlot ?? {},
        presets: (next.settings ?? {}).presets ?? [],
        replacements: (next.settings ?? {}).replacements ?? [],
        filters: (next.settings ?? {}).filters ?? [],
        repFolders: (next.settings ?? {}).repFolders ?? [],
        repCategories: (next.settings ?? {}).repCategories ?? [],
        folderCategories: (next.settings ?? {}).folderCategories ?? {},
      },
      imageConnections: next.imageConnections ?? [],
      textConnections: next.textConnections ?? [],
      presetOptions: next.presetOptions ?? [],
      presetOptionsNote: next.presetOptionsNote,
      gallery: next.gallery ?? [],
    }
  }

  async function prime(): Promise<void> {
    // Three sources, because each can be the only one ready at mount time:
    //   1. ctx.getActiveChat()  – synchronous, documented as reliable on load
    //   2. ctx.chats.getActive() – async host query
    //   3. the URL (/chat/<id>)  – always correct for a chat page
    const fromUrl = chatIdFromUrl()

    const apply = async (chatId: string | null, characterId?: string | null) => {
      if (!chatId) return false
      state.chatId = chatId
      // Ask the backend: it has the full spindle API, whereas the frontend
      // helpers may be missing or not ready at mount time.
      if (!characterId) {
        const resolved = await resolveChat(chatId)
        if (resolved?.characterId) {
          state.charId = resolved.characterId
          state.charName = resolved.charName
          state.charAvatar = resolved.charAvatar ?? undefined
          if (!state.charName) state.charName = `character ${resolved.characterId.slice(0, 8)}`
          return true
        }
      }
      state.charId = characterId ?? null
      const character = characterId
        ? await ctx.characters?.get?.(characterId).catch(() => null)
        : null
      state.charName = (character as { name?: string } | null)?.name ?? state.charName
      state.charAvatar = avatarOf(character) ?? state.charAvatar
      // Never leave a chat without a name: the panel keys per-card data on it.
      if (!state.charName && state.charId) state.charName = `character ${state.charId.slice(0, 8)}`
      return true
    }

    try {
      const sync = ctx.getActiveChat?.()
      if (sync?.chatId) {
        // Resolve the character even when the sync helper omits it.
        if (await apply(sync.chatId, sync.characterId ?? undefined)) {
          ctx.sendToBackend({ type: 'hello', chatId: state.chatId } satisfies FrontendToBackend)
          if (state.chatId) {
            ctx.sendToBackend({ type: 'scene_get', chatId: state.chatId } as unknown as FrontendToBackend)
          }
          render()
          return
        }
      }
    } catch {
      /* host without the sync helper */
    }

    for (const delay of [0, 400, 1200, 2500, 4000]) {
      if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay))
      try {
        const active = await ctx.chats?.getActive?.()
        if (active?.id && (await apply(active.id, active.character_id))) break
      } catch {
        /* not ready yet */
      }
      if (!state.chatId && fromUrl && (await apply(fromUrl))) break
    }

    // Last resort: trust the URL even if the host query never answers.
    if (!state.chatId && fromUrl) await apply(fromUrl)

    ctx.sendToBackend({ type: 'hello', chatId: state.chatId } satisfies FrontendToBackend)
    if (state.chatId) {
      ctx.sendToBackend({ type: 'scene_get', chatId: state.chatId } as unknown as FrontendToBackend)
    }
    render()
  }

  /**
   * Keep the character in sync for the life of the panel.
   *
   * `prime()` only runs once at mount, so any later chat switch, reload or slow
   * host start left the panel showing "(unnamed chat)" or "No character" — the
   * bug that kept coming back. This polls cheaply (URL + a sync host call) and
   * only does real work when the chat id actually changes.
   */
  let lastSeenChatId: string | null = null

  function watchActiveChat(): void {
    const tick = async (): Promise<void> => {
      try {
        const fromUrl = chatIdFromUrl()
        let chatId = fromUrl
        if (!chatId) {
          const sync = ctx.getActiveChat?.()
          chatId = sync?.chatId ?? null
        }
        if (!chatId) return
        // Only skip when this exact chat is already resolved. The old guard also
        // accepted "any character is known", so a chat switch that reported the
        // same chat id once (or a route change the URL regex missed) froze the
        // panel on the previous card and every per-card rule stayed invisible.
        if (chatId === state.chatId && state.charId) return
        lastSeenChatId = chatId

        // Resolve through the backend: the frontend helpers are unreliable.
        const resolved = await resolveChat(chatId)
        if (resolved?.characterId) {
          state.chatId = chatId
          state.charId = resolved.characterId
          state.charName = resolved.charName ?? `character ${resolved.characterId.slice(0, 8)}`
          state.charAvatar = resolved.charAvatar ?? undefined
          editing.replacement = null
          editing.filter = null
          // Entries belong to the chat, so drop the previous chat's copy and
          // ask for this one's; otherwise the list on screen (and the next
          // save) would still be the old chat's.
          sceneEntries = []
          sceneLastPrompts = []
          sceneManual = false
          // Groups belong to the previous chat's entries; start folded there too.
          sceneExpanded = new Set()
          ctx.sendToBackend({ type: 'scene_get', chatId } as unknown as FrontendToBackend)
          render()
        }
      } catch {
        /* host not ready */
      }
    }

    void tick()
    const interval = window.setInterval(() => void tick(), 1500)
    chatWatchCleanup = () => window.clearInterval(interval)
  }

  let chatWatchCleanup: (() => void) | null = null

  /** Resolve a chat's character through the backend (frontend helpers may be absent). */
  function resolveChat(chatId: string): Promise<{ characterId: string | null; charName: string | null; charAvatar: string | null } | null> {
    const requestId = requestIdSafe()
    return new Promise((resolve) => {
      pendingResolve.set(requestId, resolve)
      ctx.sendToBackend({ type: 'resolve_chat', requestId, chatId } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingResolve.delete(requestId)) resolve(null)
      }, 8000)
    })
  }

  /** Outstanding chat-resolution requests. */
  const pendingRuleSave = new Map<string, (ok: boolean) => void>()
  const pendingResolve = new Map<
    string,
    (value: { characterId: string | null; charName: string | null; charAvatar: string | null } | null) => void
  >()

  /**
   * SillyTavern snapshot import — EXPLICIT ONLY.
   *
   * This used to run by itself on every chat open / chat switch (`autoLoadStData`),
   * which silently wrote the embedded SillyTavern snapshot back over whatever the
   * user had changed in Lumiverse: a cleared prefix or edited prompt came back
   * without anyone asking. The snapshot is now only read when the user clicks a
   * button: one per card (this function) and one to restore everything (Rule
   * tools → `st_import`). Nothing in here runs on its own.
   */
  async function importStDataForCard(): Promise<void> {
    if (!state.charId || !state.charName) return
    await loadEmbeddedData()
    const hasSnapshot = await ensureStSnapshot()
    if (!hasSnapshot) {
      notice = '!No SillyTavern snapshot stored. Add st-snapshot.json to the extension storage (built from your SillyTavern settings.json) to import from SillyTavern.'
      render()
      return
    }
    const snapshot = characterSnapshot(state.charName)
    if (!snapshot) {
      notice = `!No SillyTavern data found for ${state.charName}.`
      render()
      return
    }

    const charId = state.charId
    const patch: Record<string, unknown> = {}

    // Overwrite this card's stored values with the snapshot's: the user asked
    // for a restore, so the snapshot wins for this card only.
    if (snapshot.prefix !== null) {
      patch.charPrefixes = perCardPatch(s().charPrefixes, snapshot.prefix)
    }
    if (snapshot.prompts?.length) {
      patch.charPrompts = perCardPatch(s().charPrompts, snapshot.prompts)
    }
    if (snapshot.activeSlot !== undefined && snapshot.activeSlot !== null) {
      patch.activeCharSlot = perCardPatch(s().activeCharSlot, snapshot.activeSlot)
    }
    if (Object.keys(patch).length) save(patch)

    // Rules: write the snapshot's rules for this card one at a time through the
    // same ack'd endpoints the editor uses (a whole-array save_settings write is
    // refused by the truncation guard, and one-at-a-time is the safe path).
    let restored = 0
    for (const rule of snapshot.replacements) {
      const item = { ...rule, scope: 'character', charId } as unknown as Replacement
      if (!item.id) continue
      await saveRuleAndConfirm(item)
      restored++
    }
    for (const rule of snapshot.filters) {
      const item = { ...rule, scope: 'character', charId } as unknown as Filter
      if (!item.id) continue
      await saveFilterAndConfirm(item)
      restored++
    }

    notice = `Restored SillyTavern data for ${snapshot.name}: prefix, prompts and ${restored} rule(s).`
    render()
  }

  /** Ask before an explicit restore overwrites this card's stored values. */
  function confirmModal(title: string, lines: string[], confirmLabel: string): Promise<boolean> {
    return new Promise((resolve) => {
      const back = el('div', 'iai-modalback')
      const box = el('div', 'iai-modal')
      box.appendChild(el('div', 'iai-title', title))
      for (const line of lines) box.appendChild(el('div', 'iai-hint', line))
      const foot = el('div', 'iai-row')
      const done = (value: boolean): void => {
        back.remove()
        resolve(value)
      }
      foot.append(button(confirmLabel, () => done(true), 'danger'), button('Cancel', () => done(false)))
      box.appendChild(foot)
      back.appendChild(box)
      back.addEventListener('click', (event) => {
        if (event.target === back) done(false)
      })
      document.body.appendChild(back)
    })
  }

  /** Outstanding separate-mode plans. */
  const pendingSeparate = new Map<
    string,
    (result: {
      plan?: Array<{ slot: number; prompt: string }>
      slots?: Array<{ number: number; marker: string }>
      error?: string
    }) => void
  >()
  const pendingSeparateGeneration = new Map<string, (result: { url?: string } | null) => void>()
  /** Outstanding requests for the saved planner reply. */
  const pendingRawOutput = new Map<
    string,
    (output: RawOutput | null, error?: string) => void
  >()
  /** Outstanding explicit SillyTavern restores (Rule tools → restore everything). */
  const pendingStImport = new Map<
    string,
    (result: { ok: boolean; error?: string; counts?: Record<string, number> }) => void
  >()
  /** Outstanding requests for the stored SillyTavern snapshot. */
  const pendingStSnapshot = new Map<
    string,
    (result: { data?: unknown; counts?: Record<string, number>; error?: string }) => void
  >()

  /**
   * Make sure the snapshot helpers hold the user's stored SillyTavern snapshot.
   *
   * The snapshot is no longer bundled (it is personal data): the backend keeps
   * it in the extension's storage as `st-snapshot.json`. Ask for it once per
   * session; when the user has none the answer is `{}` and the caller reports
   * "no SillyTavern data" instead of restoring somebody else's rules.
   */
  let stSnapshotRequested = false
  async function ensureStSnapshot(): Promise<boolean> {
    if (stSnapshotRequested) return true
    const result = await new Promise<{ data?: unknown } | null>((resolve) => {
      const rid = requestIdSafe()
      pendingStSnapshot.set(rid, (answer) => {
        pendingStSnapshot.delete(rid)
        resolve(answer.data && typeof answer.data === 'object' ? answer : null)
      })
      ctx.sendToBackend({ type: 'st_snapshot_get', requestId: rid } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingStSnapshot.delete(rid)) resolve(null)
      }, 15_000)
    })
    if (result?.data) {
      seedStSnapshot(result.data as never)
      stSnapshotRequested = true
      return true
    }
    return false
  }

  /**
   * Show the reply the model actually produced on the last run.
   *
   * Read from the backend every time rather than cached here: the file is wiped
   * and rewritten by each generation, so a cached copy would go stale and show
   * an older chat's content. Shared by the General tab's menu and the studio
   * toolbar so both open the same modal.
   */
  function openRawOutputModal(): void {
    const rid = requestIdSafe()
    pendingRawOutput.set(rid, (output, error) => {
      if (!output && !error) {
        notice = '!No raw output saved yet. Tick "Save raw output" in the studio and run a generation.'
        render()
        return
      }
      if (error) {
        notice = `!${error}`
        render()
        return
      }
      if (!output) return

      const back = el('div', 'iai-modalback')
      const box = el('div', 'iai-modal iai-rawmodal')
      box.appendChild(el('div', 'iai-mtitle', 'Last raw output'))

      const meta = el('div', 'iai-hint')
      meta.textContent =
        `${new Date(output.savedAt).toLocaleString()} - ${output.preset} - via ${output.via} - ` +
        `${output.requestMessages} request message(s), ${output.requestChars.toLocaleString()} chars in, ` +
        `${output.replyChars.toLocaleString()} chars out` +
        (output.reasoning ? `, ${output.reasoning.length.toLocaleString()} chars reasoning` : '')
      box.appendChild(meta)

      if (output.note) {
        box.appendChild(el('div', 'iai-hint', output.note))
      }
      if (output.chatId !== state.chatId) {
        box.appendChild(
          el('div', 'iai-hint iai-err', 'This output is from a different chat than the one open now.'),
        )
      }
      if (output.error) {
        box.appendChild(el('div', 'iai-hint iai-err', `Run failed: ${output.error}`))
      }

      const replyText = output.reply ?? ''
      const reasoningText = output.reasoning ?? ''

      const body = el('textarea', 'iai-area iai-rawtext') as HTMLTextAreaElement
      body.readOnly = true
      body.value = replyText || (output.error ? '' : '(empty reply)')
      body.placeholder = output.error ? 'The run failed before a reply was returned.' : ''
      body.rows = reasoningText ? 14 : 22
      body.spellcheck = false
      box.appendChild(body)

      if (reasoningText) {
        box.appendChild(el('div', 'iai-hint', `Reasoning / chain of thought (${reasoningText.length.toLocaleString()} chars)`))
        const reason = el('textarea', 'iai-area iai-rawtext') as HTMLTextAreaElement
        reason.readOnly = true
        reason.value = reasoningText
        reason.rows = 12
        reason.spellcheck = false
        box.appendChild(reason)
      }

      const foot = el('div', 'iai-modalrow')
      foot.appendChild(
        button('Copy', () => {
          void navigator.clipboard?.writeText(replyText).catch(() => undefined)
        }),
      )
      if (reasoningText) {
        foot.appendChild(
          button('Copy reasoning', () => {
            void navigator.clipboard?.writeText(reasoningText).catch(() => undefined)
          }),
        )
      }
      foot.appendChild(
        button('Delete', () => {
          const clearId = requestIdSafe()
          pendingRawOutput.set(clearId, () => {
            notice = 'Raw output cleared.'
            back.remove()
            render()
          })
          ctx.sendToBackend({ type: 'raw_output_clear', requestId: clearId } satisfies FrontendToBackend)
        }),
      )
      foot.appendChild(button('Close', () => back.remove()))
      box.appendChild(foot)

      back.appendChild(box)
      back.addEventListener('click', (event) => {
        if (event.target === back) back.remove()
      })
      document.body.appendChild(back)
    })
    ctx.sendToBackend({ type: 'raw_output_get', requestId: rid } satisfies FrontendToBackend)
  }

  /**
   * Separate mode: scan a finished reply for [image N] slots, ask a planner for
   * one prompt per slot, generate them, and write the images back into the
   * message. The roleplay text itself is never rewritten.
   */
  async function runSeparateMode(messageId: string): Promise<void> {
    if (!state.chatId) {
      notice = '!Open a chat first.'
      render()
      return
    }
    const requestId = requestIdSafe()
    notice = 'Separate mode: planning slot prompts…'
    render()

    const planned = await new Promise<{
      plan?: Array<{ slot: number; prompt: string }>
      slots?: Array<{ number: number; marker: string }>
      error?: string
    }>((resolve) => {
      pendingSeparate.set(requestId, resolve)
      ctx.sendToBackend({
        type: 'separate_plan',
        requestId,
        chatId: state.chatId,
        messageId,
        imageCount: s().separate.imageCount,
        contextSize: s().separate.contextSize,
      } as unknown as FrontendToBackend)
      window.setTimeout(() => {
        if (pendingSeparate.delete(requestId)) resolve({ error: 'The planner timed out.' })
      }, 120_000)
    })

    if (planned.error || !planned.plan?.length) {
      notice = `!${planned.error ?? 'The planner returned no prompts.'}`
      render()
      return
    }

    notice = `Separate mode: generating ${planned.plan.length} image(s)…`
    render()

    const images: Array<{ marker: string; url: string; slot: number }> = []
    for (const item of planned.plan) {
      const marker = planned.slots?.find((slot) => slot.number === item.slot)?.marker ?? ''
      const generated = await new Promise<{ url?: string } | null>((resolve) => {
        const id = requestIdSafe()
        pendingSeparateGeneration.set(id, resolve)
        ctx.sendToBackend({
          type: 'separate_generate',
          requestId: id,
          chatId: state.chatId,
          prompt: item.prompt,
        } as unknown as FrontendToBackend)
        window.setTimeout(() => {
          if (pendingSeparateGeneration.delete(id)) resolve(null)
        }, 180_000)
      })
      if (generated?.url) images.push({ marker, url: generated.url, slot: item.slot })
    }

    if (!images.length) {
      notice = '!Separate mode: no images were returned.'
      render()
      return
    }

    ctx.sendToBackend({
      type: 'separate_apply',
      chatId: state.chatId,
      messageId,
      images,
    } as unknown as FrontendToBackend)
    notice = `Separate mode: ${images.length} image(s) inserted.`
    render()
  }

  /**
   * Per-message generate button, injected into the host's message action row so
   * you can generate from any message — the SillyTavern behaviour the port was
   * missing.
   *
   * Two entry points, because the host offers no extension hook for either:
   *  1. an inline 🖼️ button appended to the bubble's action row when one exists
   *  2. an entry injected into the message context menu — the same proven
   *     technique the TTS port uses (the action row is virtualised and often
   *     has no stable class at all, so the menu is the reliable path)
   */
  function installMessageButtons(): () => void {
    const generate = (messageId: string): void => {
      void generateFromMessage(messageId)
    }

    const decorateRow = (): void => {
      for (const bubble of Array.from(document.querySelectorAll('[data-message-id]'))) {
        const row = bubble.querySelector('.mes_buttons, [class*="message-actions"], [class*="messageActions"]')
        if (!row || row.querySelector('.iai-msg-btn')) continue
        const id = bubble.getAttribute('data-message-id')
        if (!id) continue
        const node = document.createElement('button')
        node.className = 'iai-msg-btn'
        node.type = 'button'
        node.title = 'Generate an image from this message'
        node.textContent = '🖼️'
        node.addEventListener('click', (event) => {
          event.stopPropagation()
          generate(id)
        })
        row.appendChild(node)

        // Gallery shortcut on the bubble too, so the studio is one click away
        // without hunting through the drawer tabs.
        const galleryBtn = document.createElement('button')
        galleryBtn.className = 'iai-msg-btn'
        galleryBtn.type = 'button'
        galleryBtn.title = 'Open the standalone gallery'
        galleryBtn.textContent = '🖼'
        galleryBtn.style.marginLeft = '2px'
        galleryBtn.addEventListener('click', (event) => {
          event.stopPropagation()
          openGalleryCentered()
        })
        row.appendChild(galleryBtn)
      }
    }


  /** One menu item. Shared by both entries. */    const menuItem = (menu: HTMLElement, action: string, label: string, run: () => void): void => {
      const item = document.createElement('button')
      item.setAttribute('data-iai-action', action)
      item.type = 'button'
      item.textContent = label
      item.className = 'iai-msg-btn'
      item.style.cssText = 'display:block;width:100%;text-align:left;margin:2px 0;'
      item.addEventListener('click', (clickEvent) => {
        clickEvent.stopPropagation()
        clickEvent.preventDefault()
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        run()
      })
      menu.appendChild(item)
    }

    let pending: string | null = null
    let watcher: MutationObserver | null = null

    const inject = (): boolean => {
      if (!pending) return true
      const menu = document.querySelector(
        '[role="menu"], [data-radix-menu-content], .context-menu, [class*="contextMenu"]',
      ) as HTMLElement | null
      if (!menu) return false
      if (menu.querySelector('[data-iai-action]')) return true
      const messageId = pending
      menuItem(menu, 'generate', '🖼️ Generate image from this message', () => generate(messageId))
      menuItem(menu, 'gallery', '🗂️ Open standalone gallery', () => openGalleryCentered())
      return true
    }

    const stopWatching = (): void => {
      watcher?.disconnect()
      watcher = null
    }

    /**
     * The host mounts the menu from React state after the contextmenu event and
     * the bubble list is virtualised, so a single 40 ms retry silently missed it
     * — the same trap the TTS port hit. Watch the DOM until the menu appears.
     */
    const watch = (): void => {
      if (watcher) return
      watcher = new MutationObserver(() => {
        if (inject()) {
          stopWatching()
          pending = null
        }
      })
      watcher.observe(document.body, { childList: true, subtree: true })
      window.setTimeout(() => {
        stopWatching()
        pending = null
      }, 10_000)
    }

    const onContext = (event: Event): void => {
      const target = event.target as HTMLElement | null
      const bubble = target?.closest?.('[data-message-id]') as HTMLElement | null
      if (!bubble) return
      const messageId = bubble.getAttribute('data-message-id')
      if (!messageId) return
      pending = messageId
      window.requestAnimationFrame(() => {
        if (inject()) pending = null
        else watch()
      })
    }
    document.addEventListener('contextmenu', onContext, true)

    const observer = new MutationObserver(() => decorateRow())
    observer.observe(document.body, { childList: true, subtree: true })
    decorateRow()

    return () => {
      observer.disconnect()
      document.removeEventListener('contextmenu', onContext, true)
      stopWatching()
    }
  }

  /** Route a message click to the right mode, like the original's dispatcher. */
  async function generateFromMessage(messageId: string): Promise<void> {
    const mode = s().generationMode
    if (mode === 'together') {
      notice = '!Selected-message generation works in Separate or Standalone mode.'
      render()
      return
    }
    if (mode === 'separate') {
      await runSeparateMode(messageId)
      return
    }
    openStudio()
    await runStandalone('Create images from the selected target message.')
  }

  function chatIdFromUrl(): string | null {
    const match = /\/chat\/([0-9a-zA-Z-]{8,})/.exec(window.location.pathname || '')
    return match ? match[1] : null
  }

  /** Any avatar-ish field the host exposes on a character record. */
  function avatarOf(character: unknown): string | null {
    const record = character as Record<string, unknown> | null
    if (!record) return null
    // `avatar_path` is the real filename the host stores; the URL fields are
    // often a derived route, so the filename has to win for key matching.
    for (const key of ['avatar_path', 'avatar_filename', 'avatar_url', 'avatarUrl', 'avatar', 'image_url', 'imageUrl', 'image']) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value
    }
    const meta = record.metadata as Record<string, unknown> | undefined
    if (meta) {
      for (const key of ['avatar', 'image']) {
        const value = meta[key]
        if (typeof value === 'string' && value.trim()) return value
      }
    }
    return null
  }

  /** Keys this character's per-card data may be stored under. */
  function currentKeys(): string[] {
    return characterKeyCandidates({
      characterId: state.charId,
      characterName: state.charName,
      avatarUrl: state.charAvatar ?? null,
    })
  }

  /**
   * Build a per-card map patch that writes `value` under the canonical key AND
   * under every alias key that already exists for this character.
   *
   * The same card has been stored under `id_<uuid>`, the bare uuid and
   * `avatar_<file>.png` by different builds. Writing only the canonical key left
   * the old value sitting in an alias, and any reader that prefers a different
   * key (or a user switching between builds) kept seeing the stale one - the
   * "I cleared the prefix but it still comes back" bug. Overwriting every alias
   * that exists makes the edit true wherever the value is read from.
   */
  function perCardPatch(
    map: Record<string, unknown>,
    value: unknown,
  ): Record<string, unknown> {
    const keys = currentKeys()
    const next: Record<string, unknown> = { ...map }
    const targets = keys.filter((k) => k === keys[0] || Object.prototype.hasOwnProperty.call(map, k))
    for (const k of targets) next[k] = value
    if (!targets.length && keys[0]) next[keys[0]] = value
    return next
  }

  /**
   * Standalone's automatic pass.
   *
   * The point of standalone is an isolated stream: every finished assistant reply
   * becomes its own chronological image sequence, generated quietly into the
   * gallery, with the roleplay text left untouched. Nothing is gated: a trigger
   * that arrives while another run is going is simply another run, and the
   * backend reports each one separately.
   */
  /**
   * Separate mode's automatic pass: a finished assistant reply gets its slots
   * filled without any click. MESSAGE_SENT is the only reliable completion
   * signal the host exposes for extensions.
   */
  const offImageService = ctx.events.on('ikarus_image_v1', (id) => {
    if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
      ctx.sendToBackend({ type: 'image_service_start', id })
  })
  const offAutoSeparate = ctx.events.on('MESSAGE_SENT', (payload) => {
    if (!s().separate.enabled) return
    if (s().generationMode !== 'separate') return
    const record = payload as { messageId?: string; message?: { id?: string; is_user?: boolean } }
    const id = record?.messageId ?? record?.message?.id
    if (!id) return
    if (record?.message?.is_user) return
    window.setTimeout(() => {
      void runSeparateMode(id)
    }, 400)
  })

  const offChatSwitch = ctx.events.on('CHAT_SWITCHED', async (payload) => {
    const chatId = (payload as { chatId?: string | null } | undefined)?.chatId ?? null
    if (!chatId) {
      state.chatId = null
      state.charId = null
      state.charName = null
      state.charAvatar = undefined
      editing.replacement = null
      editing.filter = null
      render()
      return
    }
    // The event carries the chat but not the card, and `ctx.chats.get` /
    // `ctx.characters.get` are frequently absent on this host. Resolve through
    // the backend, which owns the spindle API, and fall back to the route.
    lastSeenChatId = chatId
    const resolved = await resolveChat(chatId)
    state.chatId = chatId
    if (resolved?.characterId) {
      state.charId = resolved.characterId
      state.charName = resolved.charName ?? `character ${resolved.characterId.slice(0, 8)}`
      state.charAvatar = resolved.charAvatar ?? undefined
    } else {
      state.charId = null
      state.charName = null
      state.charAvatar = undefined
    }
    editing.replacement = null
    editing.filter = null
    // The gallery is per-chat, so it must be re-read here. Without this the
    // viewer kept showing the previous chat's images: `hello` only covers the
    // moment the frontend booted, and nothing else asked again on a switch.
    state.gallery = []
    // Same for the scene library: the entries live in the chat's metadata, so
    // the previous chat's list must not stay on screen (or be saved into this
    // chat). Ask for this chat's copy.
    sceneEntries = []
    sceneLastPrompts = []
    sceneManual = false
    sceneExpanded = new Set()
    ctx.sendToBackend({ type: 'scene_get', chatId } as unknown as FrontendToBackend)
    requestGallery()
    render()
  })

  render()
  void prime()
  watchActiveChat()
  const offMessageButtons = installMessageButtons()

  return () => {
    offMessageButtons()
    offAutoSeparate()
    offImageService()
    chatWatchCleanup?.()
    offBackend()
    offChatSwitch()
    offSettingsStudio()
    manager.destroy()
    closeViewer()
    closeStudio()
    sidebarGallery.destroy()
    try {
      viewerTab.destroy()
    } catch {
      /* host already removed it */
    }
    tab.destroy()
    removeStyle()
    ctx.dom.cleanup()
  }
}
