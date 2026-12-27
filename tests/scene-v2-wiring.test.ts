import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '../src/settings'
import { DEFAULT_SCENE_CATEGORIES } from '../src/scenes'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed += 1
    console.log(`ok   ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ---- settings -------------------------------------------------------------
check('charSceneCategories exists and defaults empty', 'charSceneCategories' in DEFAULT_SETTINGS && Object.keys(DEFAULT_SETTINGS.charSceneCategories).length === 0)
check('the retired global switch no longer ships a value', !('enabled' in DEFAULT_SETTINGS.sceneLibrary) || DEFAULT_SETTINGS.sceneLibrary.enabled === undefined)

// ---- backend: categories and triggers are per card ------------------------
const sceneSection = backend.slice(backend.indexOf('async function sceneCardId('), backend.indexOf('async function recordScenePrompts('))
check('the backend reads categories per card', /perCardLookup\(settings\.charSceneCategories, characterId\)/.test(sceneSection))
check('missing categories fall back to the defaults', /\.\.\.DEFAULT_SCENE_CATEGORIES/.test(sceneSection))
check('harvest drops unticked categories', /mergeSceneLibraryEntries\(library\.entries, candidates, \(\) => \{[\s\S]{0,200}?\{ categories \}\)/.test(backend) || /mergeSceneLibraryEntries\([\s\S]{0,400}?categories/.test(backend))
check('the review is told which categories to use', /enabledSceneCategories\(categories\)/.test(backend))
check('the prompt receives the per-card categories', /buildSceneLibraryPrompt\(library\.entries, library\.lastPrompts, sceneLocked\(library\), \{\s*categories/.test(backend))

// ---- backend: triggers scan message text only -----------------------------
const interceptor = backend.slice(backend.indexOf('spindle.registerInterceptor('), backend.indexOf('// ------------------------------------------------------------ generation'))
check('the interceptor builds the scan text from messages', /sceneTriggerSource\(\.\.\.messages\.map/.test(interceptor))
check('the interceptor passes it to the scene prompt', /scenePromptText\(chatId, messageText\)/.test(interceptor))
check('the interceptor never scans the character card', !/card|personality|lorebook/i.test(interceptor.slice(interceptor.indexOf('const messageText'), interceptor.indexOf('const messageText') + 400)))
check('standalone scans its own messages', /sceneScanText = sceneTriggerSource\(\.\.\.messages\.map/.test(backend))
check('separate scans the target plus context', /const sceneScan = sceneTriggerSource\(original, \.\.\.contextMessages/.test(backend))
check('the preview path scans its messages too', /const sceneScan = sceneTriggerSource\(\.\.\.messages\.map/.test(backend))

// ---- frontend: the controls are per card ---------------------------------
const card = frontend.slice(frontend.indexOf('function renderSceneLibrary('), frontend.indexOf('// -------------------------------------------------------------- run ------'))
check('categories are toggled per card', /charSceneCategories: perCardPatch\(s\(\)\.charSceneCategories/.test(card))
check('all four categories have a toggle', /for \(const type of SCENE_CATEGORY_ORDER\)/.test(card))
check('a flat/legacy list switch exists', /flat: v/.test(card) && /No wearer \(free-form\)/.test(card))
check('a smart-trigger switch exists', /Smart triggers/.test(card) && /triggers: v/.test(card))
check('an entry can be turned off', /entry\.disabled = entry\.disabled !== true/.test(card))
check('an entry has a trigger box', /parseSceneTriggers\(triggerInput\.value\)/.test(card))
check('deleting a wearer deletes its outfits', /child\.parentId !== entry\.id/.test(card))
check('flat mode renders a plain list', /if \(categories\.flat\)/.test(card))
check('nested mode indents children', /renderEntry\(child, 1\)/.test(card))
check('groups are collapsible and start folded', /sceneExpanded\.has\(root\.entry\.id\)/.test(card) && /let sceneExpanded = new Set<string>\(\)/.test(frontend))
check('a collapsed group shows the brief definition', /groupBrief\(root, children\)/.test(card))
check('a closed group does not build its rows', /if \(open\) \{/.test(card))
check('the list has a search box', /Search entries — name, wording or trigger/.test(card))
check('a search opens matching groups', /const open = Boolean\(query\)/.test(card))
check('the trigger box is always editable', /item\.appendChild\(triggersBox\(entry\)\)/.test(card))
check('name keys are shown, not hidden', /entryTriggersForDisplay\(entry\)\.join/.test(card))
check('a hand-added character gets its name keys', /if \(type === 'character'\) entry\.triggers = sceneNameTriggers\(name\)/.test(card))
check('only ticked categories can be added by hand', /if \(categories\[value\] === false\) continue/.test(card))

const ensureBlock = frontend.slice(frontend.indexOf('function ensureDefaults('), frontend.indexOf('async function prime('))
check('an old backend payload gains charSceneCategories', /charSceneCategories: \(next\.settings \?\? \{\}\)\.charSceneCategories \?\? \{\}/.test(ensureBlock))

// The category helper is in the shipped flow, not dead code.
check('DEFAULT_SCENE_CATEGORIES is used by the panel', /DEFAULT_SCENE_CATEGORIES/.test(frontend))

// ---- what runs ------------------------------------------------------------
const manifest = JSON.parse(readFileSync(join(REPO, 'spindle.json'), 'utf8')) as { version: string }
check('the manifest version is bumped for the host reload', /^3\./.test(manifest.version), manifest.version)
let shipped = false
try {
  const builtFront = readFileSync(join(REPO, 'dist', 'frontend.js'), 'utf8')
  const builtBack = readFileSync(join(REPO, 'dist', 'backend.js'), 'utf8')
  shipped = /charSceneCategories/.test(builtFront)
    && /activateSceneEntries/.test(builtBack)
    && /sceneTriggerSource/.test(builtBack)
} catch {
  shipped = false
}
check('the shipped bundles contain categories and triggers', shipped, shipped ? '' : 'run bun run build')

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log(`\nall ${passed} scene-v2 wiring checks passed`)
