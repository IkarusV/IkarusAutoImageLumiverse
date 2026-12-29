/**
 * AI replacement editor: direct model call, macro presets, multi-turn.
 *
 * The editor used to ride the planner call (`dryRun` + `quiet`): that assembled
 * the roleplay preset, dragged the whole chat in and died on relays that answer
 * SSE to a non-stream request ("JSON Parse error: Unexpected identifier data"),
 * while a 2-minute frontend timeout cut it off. It is now a plain direct call
 * (`raw` / `rawStream`) with only the task messages, a macro preset replaces
 * the built-in prompt, and a long list is processed over several turns.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_AI_EDITOR, DEFAULT_AI_EDITOR_PRESET, DEFAULT_SETTINGS } from '../src/settings'
import { directCallParameters, needsAnotherTurn } from '../src/planner'
import {
  applyMacroPrompt, buildAiEditorPlanFromMacro, buildMacroList, parseMacroOutput,
} from '../src/ai-editor'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const manager = readFileSync(join(REPO, 'src', 'manager-ui.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')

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
check('defaults to the caption field', DEFAULT_AI_EDITOR_PRESET.field === 'caption')
check('default preset asks for first_full', DEFAULT_AI_EDITOR_PRESET.replaceMode === 'first_full')
check('the default preset carries the list macro', DEFAULT_AI_EDITOR_PRESET.prompt.includes('{{list}}'))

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

// ---- 4. macro helpers -------------------------------------------------------
const rules = [
  { id: 'a', name: 'tokisaki kurumi', trigger: 'Kurumi', replacement: 'tokisaki kurumi, date a live, 1girl, cleavage', caption: 'old caption', enabled: true },
  { id: 'b', name: 'yui', trigger: 'Yui', replacement: 'yui, blonde', caption: 'old yui', enabled: true },
]
const macroList = buildMacroList(rules, 'caption')
check('the list reads the caption column', macroList.includes('old caption') && macroList.includes('old yui'))
check('the list falls back to tags when caption is blank', buildMacroList([{ id: 'c', name: 'n', trigger: 'n', replacement: 'raw tags' }], 'caption') === 'raw tags')

const applied = applyMacroPrompt('Do it for {{card}}. Here:\n{{list}}\nEnd.', { card: 'Carter', list: 'L1' })
check('{{list}} and {{card}} are substituted', applied === 'Do it for Carter. Here:\nL1\nEnd.')
check('{{list:replacement}} picks the tags list', applyMacroPrompt('{{list:replacement}}', { card: '', list: 'cap', listReplacement: 'tags' }) === 'tags')
check('{{list:krea2}} picks the krea list', applyMacroPrompt('{{list:krea2}}', { card: '', list: 'cap', listKrea2: 'krea' }) === 'krea')

const raw = [
  '```',
  'tokisaki kurumi(date a live, heterochromia, red eyes, clock eyes, black hair, long hair, twintails, medium breasts,)',
  '2. yui(blonde hair, red eyes,)',
  'not a line',
  '',
  '```',
].join('\n')
const parsed = parseMacroOutput(raw)
check('macro lines parse', parsed.length === 2 && parsed[0].name === 'tokisaki kurumi' && parsed[1].name === 'yui')
check('the text is name(inner) without a trailing comma outside', parsed[0].text === 'tokisaki kurumi(date a live, heterochromia, red eyes, clock eyes, black hair, long hair, twintails, medium breasts,)')

check('an empty parenthesis line still parses', (() => {
  const p = parseMacroOutput('Rubyog()')
  return p.length === 1 && p[0].name === 'Rubyog' && p[0].text === 'Rubyog()'
})())

const plan = buildAiEditorPlanFromMacro(raw, DEFAULT_AI_EDITOR_PRESET, rules)
check('the plan updates the matching rules', plan.plan.length === 2 && plan.plan.every((p) => p.type === 'update'))
const first = plan.plan[0] as Extract<typeof plan.plan[0], { type: 'update' }>
check('the caption gets the formatted line', first.fields.caption === parsed[0].text)
check('the replacement text is untouched by the caption field', first.fields.replacement === undefined)
check('replaceMode is first_full', first.fields.replaceMode === 'first_full')
check('shortTag is the bare name (dedupe)', first.fields.shortTag === 'tokisaki kurumi')
check('an unknown name is ignored, not fatal', buildAiEditorPlanFromMacro('ghost(no such rule)', DEFAULT_AI_EDITOR_PRESET, rules).ignored.length === 1)
check('the caption’s leading name matches a rule whose name differs', (() => {
  const odd = [{ id: 'o', name: 'Ruby(Krea)', trigger: 'Ruby', caption: 'rubyog(krea, old)', replacement: 'rubyog, krea' }]
  const p = buildAiEditorPlanFromMacro('rubyog(krea, red)', DEFAULT_AI_EDITOR_PRESET, odd)
  return p.plan.length === 1 && p.plan[0].type === 'update' && p.ignored.length === 0
})())
check('a line identical to the current caption is pruned', buildAiEditorPlanFromMacro('yui(old yui)', DEFAULT_AI_EDITOR_PRESET, [{ ...rules[1], caption: 'yui(old yui)' }]).plan.length === 0)
check('field=all writes all three columns', (() => {
  const p = buildAiEditorPlanFromMacro('yui(new text)', { ...DEFAULT_AI_EDITOR_PRESET, field: 'all' }, rules).plan[0] as Extract<PlanItem, { type: 'update' }>
  return p.fields.caption === 'yui(new text)' && p.fields.replacement === 'yui(new text)' && p.fields.krea2 === 'yui(new text)'
})())

// ---- 5. the panel: picker, tick box, presets -------------------------------
check('the modal has a connection picker', /Active chat connection/.test(manager) && /deps\.saveAiEditor\(\{ connectionId/.test(manager))
check('the modal has a request / saved-preset switch', /button\('My request'/.test(manager) && /button\('Saved preset'/.test(manager) && /function setUsePreset\(on: boolean\)/.test(manager))
check('switching to a saved preset persists usePreset', /deps\.saveAiEditor\(\{ usePreset: usePresetNow, activePresetId/.test(manager))
check('the editor always opens on My request (usePreset is a session view)', /let usePresetNow = false/.test(manager) && !/presetTick\.checked/.test(manager))
check('the preset choice persists the active preset', /saveAiEditor\(\{ activePresetId: presetSelect\.value \}\)/.test(manager))
check('presets can be saved, created and deleted', /Save preset/.test(manager) && /New preset/.test(manager) && /Delete preset/.test(manager))
check('the modal uses the macro plan when ticked', /buildAiEditorPlanFromMacro\(raw, preset, rules\)/.test(manager))
check('the modal sends the conversation (no system/user pair)', /deps\.askModel\(\[\s*\{ role: 'system'/.test(manager))
check('the request box is disabled only when a saved preset is active', /request\.disabled = active/.test(manager))
check('an empty preset never locks the request box', /String\(preset\.prompt \?\? ''\)\.trim\(\)\.length > 0/.test(manager) && /const viewPreset = usePresetNow === true/.test(manager))
check('no preset is seeded into the request on first open', !/const seeded = \[\{ \.\.\.DEFAULT_AI_EDITOR_PRESET \}\]/.test(manager) && !/presetTick/.test(manager))
check('the request textarea stays in the DOM (hidden, not removed)', /requestWrap\.style\.display = viewPreset \? 'none' : ''/.test(manager) && /request\.value\.trim\(\)/.test(manager))
check('a new preset starts empty and is focused for typing', /prompt: '',\s*\n\s*field: 'caption'/.test(manager) && /presetText\.focus\(\)/.test(manager))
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
