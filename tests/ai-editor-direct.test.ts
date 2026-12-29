/**
 * AI replacement editor: direct model call, macro presets, multi-turn.
 *
 * The editor used to ride the planner call (`dryRun` + `quiet`): that assembled
 * the roleplay preset, dragged the whole chat in and died on relays that answer
 * SSE to a non-stream request ("JSON Parse error: Unexpected identifier data"),
 * while a 2-minute frontend timeout cut it off. It is now a plain direct call
 * (`raw` / `rawStream`) with only the task messages, an optional preset text
 * placed in front of the typed request, and a long list is processed over
 * several turns.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_AI_EDITOR, DEFAULT_SETTINGS } from '../src/settings'
import { directCallParameters, needsAnotherTurn } from '../src/planner'
import {
  applyPreset, buildAiEditorTurn, presetRuleLines,
} from '../src/ai-editor'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const manager = readFileSync(join(REPO, 'src', 'manager-ui.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')
const aiEditorSource = () => readFileSync(join(REPO, 'src', 'ai-editor.ts'), 'utf8')

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { passed += 1; console.log(`ok   ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}

// ---- 0. the rule list actually finds the card's rules ----------------------
import { aiEditorCharacterRules } from '../src/ai-editor'
const scopeRules = [
  { id: 'r1', name: 'tokisaki kurumi', trigger: 'Kurumi', replacement: 'x', enabled: true, scope: 'character', charId: 'abc-1' },
  { id: 'r2', name: 'yui', trigger: 'Yui', replacement: 'y', enabled: true, scope: 'char', charId: 'id_abc-1' },
  { id: 'r3', name: 'other', trigger: 'Other', replacement: 'z', enabled: true, scope: 'character', charId: 'zzz-2' },
  { id: 'r4', name: 'child of r1', trigger: 'k', replacement: 'c', enabled: true, scope: 'character', charId: 'abc-1', parentId: 'r1' },
  { id: 'r5', name: 'disabled', trigger: 'd', replacement: 'd', enabled: false, scope: 'character', charId: 'abc-1' },
] as never
const foundRules = aiEditorCharacterRules(scopeRules, 'abc-1', false)
check('scope "character" rules are found (not only "char")', foundRules.some((r) => r.id === 'r1'))
check('id_ prefixed charId matches too', foundRules.some((r) => r.id === 'r2'))
check('another card’s rules are excluded', !foundRules.some((r) => r.id === 'r3'))
check('children are excluded without Ultimate', !foundRules.some((r) => r.id === 'r4'))
check('children are included with Ultimate', aiEditorCharacterRules(scopeRules, 'abc-1', true).some((r) => r.id === 'r4'))
check('disabled rules are excluded', !foundRules.some((r) => r.id === 'r5'))

// ---- 1. the editor has its own settings ----------------------------------
check('aiEditor exists in DEFAULT_SETTINGS', 'aiEditor' in DEFAULT_SETTINGS)
check('defaults to the active chat connection', DEFAULT_AI_EDITOR.connectionId === '')
check('starts with no presets and no preset chosen', DEFAULT_AI_EDITOR.presets.length === 0 && DEFAULT_AI_EDITOR.activePresetId === '')

// ---- 2. the call is a direct raw call, no planner/preset ------------------
const directCall = backend.slice(backend.indexOf('async function directModelCall('), backend.indexOf('async function resolveDirectConnectionId('))
check('directModelCall uses spindle.generate.raw', /spindle\.generate\.raw\(request\)/.test(directCall))
check('the raw request carries only the messages', /type: 'raw',\s*messages,/.test(directCall))
check('no chatId/preset leaks into the request', !/chatId|presetId|dryRun|connection_id: *undefined/.test(directCall.replace(/connection_id: connectionId/, '')))
check('SSE-on-nonstream falls back to rawStream', /isSseJsonParseError\(err\)/.test(directCall) && /spindle\.generate\.rawStream\(request\)/.test(directCall))
const handler = backend.slice(backend.indexOf("if (type === 'ask_model')"), backend.indexOf("if (type === 'planner_options')"))
check('ask_model no longer calls askPlanner', !/askPlanner/.test(handler))
check('ask_model calls askDirectModel', /askDirectModel\(/.test(handler))
check('ask_model returns the turns', /turns: reply\.turns/.test(handler))
check('ask_model still tolerates the old system/user shape', /p\.system\b/.test(handler) && /p\.user\b/.test(handler))

// ---- 3. multi-turn ---------------------------------------------------------
check('the loop stops when a reply is complete', needsAnotherTurn('{"operations":[{"action":"update"}]}') === false)
check('an unbalanced JSON reply asks for another turn', needsAnotherTurn('{"operations":[{"action":"update"') === true)
check('an unbalanced paren asks for another turn', needsAnotherTurn('yui(blonde hair, red eyes') === true)
check('a "continue" sentence asks for another turn', needsAnotherTurn('Part 1 of 3 done. Should I continue with the next characters?') === true)
check('a complete macro line does not', needsAnotherTurn('yui(blonde hair, red eyes)') === false)
const loop = backend.slice(backend.indexOf('async function askDirectModel('), backend.indexOf('function clampAiEditor('))
check('the loop appends the assistant turn then a continue user turn', /conversation\.push\(\{ role: 'assistant'/.test(loop) && /Continue exactly where you stopped/.test(loop))
check('the loop respects maxTurns', /turn === maxTurns - 1/.test(loop) && /Math\.min\(20/.test(loop))
check('every turn is returned', /turns\.push\(text\)/.test(loop) && /return \{ text: turns\.join\(''\), turns \}/.test(loop))
check('directCallParameters omits zero max tokens', !('max_tokens' in directCallParameters({ temperature: 0.3, maxTokens: 0 })))
check('directCallParameters sends the model when set', directCallParameters({ model: 'x' }).model === 'x')

// ---- 4. preset overlay: text placed IN FRONT of the typed request -----------
// The preset is not a mode and does not replace the request. It is a block of
// text prepended to whatever the user types. "No preset" = only the typed text.
const rules = [
  { id: 'a', name: 'tokisaki kurumi', trigger: 'Kurumi', replacement: 'tokisaki kurumi, date a live, 1girl, cleavage', caption: 'old caption', krea2: 'krea old', enabled: true },
  { id: 'b', name: 'yui', trigger: 'Yui', replacement: 'yui, blonde', caption: 'old yui', krea2: '', enabled: true },
]
const captionLines = presetRuleLines(rules, 'caption')
check('the list reads the caption column', captionLines.includes('old caption') && captionLines.includes('old yui'))
check('the list falls back to tags when caption is blank', presetRuleLines([{ id: 'c', name: 'n', trigger: 'n', replacement: 'raw tags' }], 'caption') === 'raw tags')
check('the list can read the krea2 column', presetRuleLines(rules, 'krea2').includes('krea old'))

const applied = applyPreset('Do it for {{card}}. Here:\n{{list}}\nEnd.', { card: 'Carter', list: 'L1' })
check('{{list}} and {{card}} are substituted', applied === 'Do it for Carter. Here:\nL1\nEnd.')
check('{{list:replacement}} picks the tags list', applyPreset('{{list:replacement}}', { card: '', list: 'cap', listReplacement: 'tags' }) === 'tags')
check('{{list:krea2}} picks the krea list', applyPreset('{{list:krea2}}', { card: '', list: 'cap', listKrea2: 'krea' }) === 'krea')

const turnNoPreset = buildAiEditorTurn('Carter', [{ id: 'a' }], 'make her hair red')
check('no preset: the request is the only instruction', turnNoPreset.endsWith('User request:\nmake her hair red') && !turnNoPreset.includes('\n\n\n'))
check('the card name is given as plain info', /^Card: Carter\n\nCurrent replacement list:\n/.test(turnNoPreset))
const turnOverlay = buildAiEditorTurn('Carter', [{ id: 'a' }], 'make her hair red', 'RULES: follow the list format.')
const overlayAt = turnOverlay.indexOf('RULES: follow the list format.')
const typedAt = turnOverlay.indexOf('make her hair red')
check('a preset is placed IN FRONT of the typed request', overlayAt > -1 && typedAt > overlayAt && turnOverlay.indexOf('User request:') > overlayAt)
check('the typed request is still sent after the preset', turnOverlay.slice(typedAt).trim() === 'make her hair red')
check('an empty overlay adds nothing', turnNoPreset === buildAiEditorTurn('Carter', [{ id: 'a' }], 'make her hair red', '   '))

// ---- 5. the panel: request box always live, preset via dropdown -----------
check('the modal has a connection picker', /Active chat connection/.test(manager) && /deps\.saveAiEditor\(\{ connectionId/.test(manager))
check('there is a request textarea always in the DOM', /const request = el\('textarea', 'iam-area'\)/.test(manager))
check('the request box is never disabled', !/request\.disabled/.test(manager))
check('there is no "My request / Saved preset" mode switch', !/setUsePreset|usePresetNow|button\('My request'|button\('Saved preset'/.test(manager))
check('there is no macro-mode code left', !/buildAiEditorPlanFromMacro|applyMacroPrompt|buildMacroList|MACRO_SYSTEM_PROMPT|parseMacroOutput/.test(manager) && !/buildAiEditorPlanFromMacro|applyMacroPrompt|buildMacroList|MACRO_SYSTEM_PROMPT|parseMacroOutput/.test(aiEditorSource()))
check('a preset dropdown starts with "No preset"', /const none = el\('option'\) as HTMLOptionElement[\s\S]{0,80}none\.textContent = 'No preset'/.test(manager))
check('picking a preset persists activePresetId', /saveAiEditor\(\{ activePresetId: presetSelect\.value \}\)/.test(manager))
check('the preset is optional and empty means no overlay', /const chosen = chosenPreset\(\)/.test(manager) && /const overlay = presetBody\.trim\(\)/.test(manager))
check('the preset text is put in front of the typed request (turn builder)', /buildAiEditorTurn\(charName, visible, typed, overlay\)/.test(manager))
check('presets can be saved, created and deleted', /Save preset/.test(manager) && /New preset/.test(manager) && /Delete preset/.test(manager))
check('the modal sends the conversation (no system/user pair)', /deps\.askModel\(\[\s*\{ role: 'system'/.test(manager))
check('the plain JSON plan is still the one used', /buildAiEditorPlan\(raw, mode, flags, rules, ultimate\)/.test(manager))
check('the request hint explains the preset is only put in front', /put in front|in front of|preset/i.test(manager))
check('the frontend sends messages + a long timeout', /type: 'ask_model', requestId, messages/.test(frontend) && /600_000/.test(frontend))
check('the frontend keeps the returned turns', /pending\.resolve\(\{ text: msg\.text, turns:/.test(frontend))
check('AI_EDITOR settings are backfilled', /aiEditor: \{/.test(frontend))
check('the settings type declares transitions', /interface AiEditorSettings/.test(settings) && /presets: AiEditorPreset\[\]/.test(settings))

// ---- 6. what runs -----------------------------------------------------------
const manifest = JSON.parse(readFileSync(join(REPO, 'spindle.json'), 'utf8')) as { version: string }
check('the manifest version is 3.x', /^3\./.test(manifest.version), manifest.version)

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log(`\nall ${passed} ai-editor-direct checks passed`)
