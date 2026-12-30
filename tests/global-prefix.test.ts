/**
 * Global positive/negative prefixes, with reusable pairs.
 *
 * Requested because Lumiverse has no native prompt-prefix feature (SillyTavern's
 * image extension does), so the only prefix was the per-card one. That left the
 * quality stack / style LoRA / house negative to be retyped into every character.
 *
 * The rules pinned here:
 *  1. BOTH apply — the global pair is prepended, then the character prefix, then
 *     the prompt. The character prefix is never replaced or dropped.
 *  2. Order is global first. Chaining two `joinPrompt` calls silently put the
 *     character prefix in front; that is what this guards against.
 *  3. An empty side adds nothing, in either direction: a negative-only preset
 *     must not blank the positive, and a positive-only preset must not clear the
 *     negative prompt.
 *  4. The negative prefix leads the existing negative prompt; both survive.
 *  5. Presets are a copy on activate, so editing the boxes cannot silently
 *     rewrite a saved preset.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { processPrompt, joinPrompt } from '../src/prompt-engine'
import {
  activePrefixes,
  applyPrefixPreset,
  deletePrefixPreset,
  ensurePrefixSettings,
  savePrefixPreset,
  updatePrefixPreset,
} from '../src/presets'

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
function eq(name: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  check(name, ok, ok ? '' : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
}

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')

const BASE = {
  charId: null,
  settings: {
    replacementsEnabled: true,
    invertProcessingOrder: false,
    repFieldMode: 'tags' as const,
    doubleCleaner: { mode: 'none' as const, tags: '' },
    loraCleaner: true,
  },
  replacements: [],
  filters: [],
}

// ---- 1. order and coexistence (the part that was wrong) ----------------
{
  const both = processPrompt('1girl, smile', '', { ...BASE, globalPrefix: 'masterpiece, best quality', charPrefix: 'amelia, blonde hair' } as never)
  // Prefixes are joined RAW: a single space at the seam, never an invented comma.
  // The user's own commas inside each prefix are what separate their tags.
  eq('global prefix goes first, then the character prefix', both.prompt, 'masterpiece, best quality amelia, blonde hair 1girl, smile')
  check('the character prefix survives the global one', /amelia/.test(both.prompt))
  check('the global prefix survives the character one', /masterpiece/.test(both.prompt))

  eq('an empty global prefix adds nothing', processPrompt('1girl', '', { ...BASE, globalPrefix: '', charPrefix: 'amelia' } as never).prompt, 'amelia 1girl')
  eq('a missing character prefix is fine', processPrompt('1girl', '', { ...BASE, globalPrefix: 'masterpiece', charPrefix: '' } as never).prompt, 'masterpiece 1girl')
  eq('no prefixes at all leaves the prompt alone', processPrompt('1girl', '', BASE as never).prompt, '1girl')
  eq('whitespace-only prefixes are ignored', processPrompt('1girl', '', { ...BASE, globalPrefix: '   ', charPrefix: ' \n ' } as never).prompt, '1girl')

  // Replacements still apply to the prompt after the prefixes are joined; the
  // prefix must not become an un-replaced island.
  const rule = { id: 'r1', name: 'girl', scope: 'global', trigger: '1girl', triggerGroups: [], replacement: '2girls', matchMode: 'OR', replaceMode: 'first_full', enabled: true }
  const withRule = processPrompt('1girl', '', { ...BASE, replacements: [rule], globalPrefix: 'masterpiece' } as never)
  eq('replacements still see the prompt body', withRule.prompt, 'masterpiece 2girls')
}

// ---- 2. the negative side ---------------------------------------------
{
  eq('the negative prefix leads the negative prompt', joinPrompt('worst quality, lowres', 'blurry'), 'worst quality, lowres, blurry')
  eq('an empty negative prefix adds nothing', joinPrompt('', 'blurry'), 'blurry')
  eq('an empty negative prompt keeps the prefix', joinPrompt('worst quality', ''), 'worst quality')
  eq('both empty stays empty', joinPrompt('', ''), '')
  // Both are kept: a prefix must not shadow the field the user filled in years ago.
  check('prefix and negative prompt are never either/or', joinPrompt('a', 'b').split(', ').length === 2)
}

// ---- 3. presets: activation is a copy ---------------------------------
{
  const fresh = ensurePrefixSettings(undefined)
  eq('missing settings normalise to empty', [fresh.presets.length, fresh.positive, fresh.negative], [0, '', ''])
  eq('junk presets are dropped, not trusted', ensurePrefixSettings({ presets: [null, { id: 'x', name: 'y', positive: 'a', negative: 'b' }] } as never).presets.length, 1)

  const shell = { prefixes: { presets: [], activePresetId: '', positive: 'quality', negative: 'lowres' } } as never
  const saved = savePrefixPreset(shell, 'House')
  eq('saving stores both sides', [saved.preset?.positive, saved.preset?.negative], ['quality', 'lowres'])
  eq('saving activates it', saved.settings.prefixes.activePresetId, saved.preset?.id)
  eq('a blank name saves nothing', savePrefixPreset(shell, '   ').preset, null)

  // Negative-only: the positive box goes empty, and that is correct.
  const negOnly = applyPrefixPreset(
    { prefixes: { presets: [{ id: 'p1', name: 'NoLowres', positive: '', negative: 'lowres' }], activePresetId: '', positive: 'quality, lora', negative: '' } } as never,
    'p1',
  )
  eq('a negative-only preset applies its negative', negOnly.prefixes.negative, 'lowres')
  eq('a negative-only preset empties the positive box', negOnly.prefixes.positive, '')

  const posOnly = applyPrefixPreset(
    { prefixes: { presets: [{ id: 'p2', name: 'Style', positive: '<lora:style:0.8>', negative: '' }], activePresetId: '', positive: '', negative: 'blurry' } } as never,
    'p2',
  )
  eq('a positive-only preset applies its positive', posOnly.prefixes.positive, '<lora:style:0.8>')
  eq('a positive-only preset empties the negative box', posOnly.prefixes.negative, '')

  // Copy, not reference.
  const edited = { ...posOnly, prefixes: { ...posOnly.prefixes, positive: '<lora:style:1.0>' } } as never
  eq('editing the boxes does not rewrite the saved preset', edited.prefixes.presets[0].positive, '<lora:style:0.8>')
  const pushed = updatePrefixPreset(edited, 'p2', { positive: '<lora:style:1.0>', negative: '' })
  eq('"Update active preset" writes the edits back', pushed.prefixes.presets[0].positive, '<lora:style:1.0>')
  eq('updating a preset that does not exist is a no-op', updatePrefixPreset(pushed, 'nope', { positive: 'x', negative: 'y' }).prefixes.presets[0].positive, '<lora:style:1.0>')

  const none = applyPrefixPreset(pushed, '')
  eq('picking none clears the live pair', [none.prefixes.positive, none.prefixes.negative, none.prefixes.activePresetId], ['', '', ''])

  const del = deletePrefixPreset(saved.settings, saved.preset?.id ?? '')
  eq('deleting removes the preset', del.prefixes.presets.length, 0)
  eq('deleting the active one keeps its text applied', del.prefixes.positive, 'quality')
  eq('deleting clears the selection', del.prefixes.activePresetId, '')

  // A settings file written before the live boxes existed: active preset, empty boxes.
  eq(
    'legacy settings fall back to the active preset',
    activePrefixes({ presets: [{ id: 'p1', name: 'x', positive: 'a', negative: 'b' }], activePresetId: 'p1', positive: '', negative: '' }),
    { positive: 'a', negative: 'b' },
  )
  eq('the live boxes win over the preset', activePrefixes({ presets: [{ id: 'p1', name: 'x', positive: 'a', negative: 'b' }], activePresetId: 'p1', positive: 'mine', negative: '' }), { positive: 'mine', negative: '' })
}

// ---- 4. it is wired into every generation path ------------------------
{
  check('the settings type exists', /export interface PrefixSettings/.test(settings))
  check('it defaults to empty', /prefixes: \{ presets: \[\], activePresetId: '', positive: '', negative: '' \}/.test(settings))
  check('old settings files are normalised on load', /settings\.prefixes = ensurePrefixSettings\(settings\.prefixes\)/.test(backend))
  check('the engine context carries the global prefix', /globalPrefix: global\.positive/.test(backend))
  check(
    'the negative base is preset head, then global, then the negative prompt',
    /function negativeBase\(cfg = settings, extra = ''\)[\s\S]{0,420}?joinPrefixStack\(\[preset\?\.negativeHead, global\.negative, cfg\.negativePrompt, extra\]\)/.test(backend),
  )
  check('generateOne starts from that base', /negative = negativeBase\(\)/.test(backend))
  check('the prompt tester previews the prefix', /globalPrefix: activePrefixes\(s\(\)\.prefixes\)\.positive/.test(frontend))
  check(
    'the prompt tester previews the negative stack the backend uses',
    /joinPrefixStack\(\[[\s\S]{0,160}?activePrefixes\(s\(\)\.prefixes\)\.negative[\s\S]{0,80}?testerNegative/.test(frontend),
  )
  check('the panel has a presets card', /function renderPrefixCard/.test(frontend))
  check('the card is on the Global tab', /wrap\.appendChild\(renderPrefixCard\(\)\)/.test(frontend))
  check('the studio can switch the live pair', /prefixSelect[\s\S]{0,400}?applyPrefixPreset\(s\(\), prefixSelect\.value\)/.test(frontend))
  check('the card spells out the order', /Order: \$\{order\}/.test(frontend))
  check('the card warns that edits do not rewrite the preset', /Update active preset/.test(frontend))
  check('nothing in the card writes charPrefixes', !/renderPrefixCard[\s\S]{0,4000}?charPrefixes:/.test(frontend.slice(frontend.indexOf('function renderPrefixCard'), frontend.indexOf('function renderPrefixCard') + 5000)))

  // ---- 5. what the user actually runs --------------------------------
  const manifest = readFileSync(join(REPO, 'spindle.json'), 'utf8')
  check('the manifest version is bumped', /"version": "(?:2\.(?:[4-9]|[1-9]\d)|3\.)\d+\.\d+"/.test(manifest))
  let shipped = false
  try {
    const builtFront = readFileSync(join(REPO, 'dist', 'frontend.js'), 'utf8')
    const builtBack = readFileSync(join(REPO, 'dist', 'backend.js'), 'utf8')
    shipped = /Global positive prefix/.test(builtFront) && /negativeBase/.test(builtBack)
  } catch {
    shipped = false
  }
  check('the shipped bundle has the prefix card and the negative base', shipped, shipped ? '' : 'run bun run build')
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
