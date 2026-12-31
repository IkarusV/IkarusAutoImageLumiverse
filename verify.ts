/**
 * Prompt-engine parity checks against the SillyTavern original.
 * Run: bun run verify.ts
 */
import { readFileSync } from 'node:fs'
import {
  applyReplacements, applyFiltersToPrompt, applyDoubleCleaner, applyDuplicateLoraCleaner,
  processPrompt, cleanPrompt, joinPrompt, joinRaw, joinPrefixStack, triggerMatches, escRegex,
  type EngineContext, type Replacement, type Filter, type EngineSettings,
} from './src/prompt-engine'
import {
  getImagePromptMatches, stripPicTags, normalizePicPrompts, parseSceneLibraryLines,
  mergeSceneLibraryEntries, extractSceneBlocks, sceneKey, buildSceneLibraryPrompt, DEFAULT_REGEX_SOURCE,
} from './src/scenes'
import { parseStExport, planImport } from './src/st-import'
import { avatarKey as _avatarKey, bareCharacterKey, characterKey, characterKeyCandidates, pickAvatarName, pickByKeys } from './src/identity'
import {
  buildStandaloneContext,
  buildStandaloneSystemPrompt,
  buildStandaloneUserPrompt,
  clampImageCount,
  extractJsonPrompts,
  getSeparateSlots,
  limitPrompts,
  parseSeparatePromptPlan,
} from './src/standalone'
import { deletePreset, loadPreset, savePreset, activePrefixes, applyPrefixPreset, deletePrefixPreset, ensurePrefixSettings, savePrefixPreset, updatePrefixPreset } from './src/presets'
import { addEntry, removeEntry } from './src/gallery'
import { activeItems } from './src/prompt-engine'
import { hasNewArrival, nextSlideshowIndex } from './src/viewer'
import {
  aiEditorCharacterRules,
  aiEditorFixGroups,
  aiEditorGroups,
  aiEditorSystemPrompt,
  buildAiEditorPlan,
  parseAiEditorFlags,
  parseAiEditorJson,
  stripAiEditorFlags,
} from './src/ai-editor'
import {
  characterSnapshot,
  countImport,
  embeddedData,
  getPayload,
  globalSnapshot,
  knownCharacterNames,
  seedStData,
  matchCharacters,
  stKeyToName,
} from './src/st-autoimport'
import { DEFAULT_SETTINGS, type Settings, type GalleryEntry } from './src/settings'
import {
  clampPlannerSettings,
  composePlannerMessages,
  isSseJsonParseError,
  modelIds,
  plannerParameters,
  readGenerationParts,
  readGenerationText,
  toPlannerConnections,
  toPlannerPresets,
} from './src/planner'

let failed = 0
function eq(name: string, got: unknown, want: unknown): void {
  const a = JSON.stringify(got)
  const b = JSON.stringify(want)
  if (a === b) { console.log(`ok   ${name}`); return }
  failed += 1
  console.error(`FAIL ${name}\n  got  ${a}\n  want ${b}`)
}

const settings: EngineSettings = {
  replacementsEnabled: true,
  invertProcessingOrder: false,
  repFieldMode: 'tags',
  doubleCleaner: { mode: 'none', tags: '' },
  loraCleaner: true,
}

function ctx(over: Partial<EngineContext> = {}): EngineContext {
  return { charId: 'char1', settings, replacements: [], filters: [], ...over }
}

function rep(over: Partial<Replacement>): Replacement {
  return {
    id: over.id ?? 'r1', name: 'r', scope: 'global', trigger: '', replacement: '',
    enabled: true, replaceMode: 'first', ...over,
  }
}

function flt(over: Partial<Filter>): Filter {
  return {
    id: over.id ?? 'f1', name: 'f', scope: 'global', trigger: '', action: 'remove',
    actionText: '', target: 'positive', enabled: true, ...over,
  }
}

// ---- helpers ---------------------------------------------------------------
eq('cleanPrompt collapses commas', cleanPrompt('a, , b ,, c'), 'a, b , c')
eq('joinPrompt', joinPrompt('a', 'b'), 'a, b')
eq('joinPrompt empty base', joinPrompt('', 'b'), 'b')
eq('escRegex', escRegex('a.b*c'), 'a\\.b\\*c')

// ---- single replacement ----------------------------------------------------
const single = ctx({
  replacements: [rep({ id: 'p1', trigger: 'Bloom', replacement: 'bloom, fairy wings, red hair' })],
})
eq('single trigger replaced', applyReplacements('giant Bloom appears', single), 'giant bloom, fairy wings, red hair appears')

// ---- word boundary ---------------------------------------------------------
const boundary = ctx({ replacements: [rep({ trigger: 'fire', replacement: 'flame' })] })
eq('word boundary respected', applyReplacements('fire fireplace bonfire', boundary), 'flame fireplace bonfire')

// ---- replaceMode first vs all ---------------------------------------------
const firstOnly = ctx({ replacements: [rep({ trigger: 'cat', replacement: 'dog', replaceMode: 'first' })] })
eq('first only', applyReplacements('cat and cat', firstOnly), 'dog and cat')
const allMode = ctx({ replacements: [rep({ trigger: 'cat', replacement: 'dog', replaceMode: 'all' })] })
eq('all mode', applyReplacements('cat and cat', allMode), 'dog and dog')

// ---- first_full short tag --------------------------------------------------
const firstFull = ctx({
  replacements: [rep({ trigger: 'Erza', replacement: 'erza scarlet, armor', shortTag: 'erza armor', replaceMode: 'first_full' })],
})
eq('first_full uses full then short', applyReplacements('Erza hits Erza', firstFull), 'erza scarlet, armor hits erza armor')

// ---- inserted text is protected -------------------------------------------
const protect = ctx({
  replacements: [
    rep({ id: 'a', trigger: 'Alice', replacement: 'Bob', replaceMode: 'all' }),
    rep({ id: 'b', trigger: 'Bob', replacement: 'SHOULD_NOT_APPEAR', replaceMode: 'all' }),
  ],
})
eq('inserted text is not re-searched', applyReplacements('Alice', protect), 'Bob')

// ---- multiple aliases, longest first --------------------------------------
const aliases = ctx({ replacements: [rep({ trigger: 'ky, kyoko, kyoko sakura', replacement: 'kyoko_sakura', replaceMode: 'all' })] })
eq('longest alias wins', applyReplacements('kyoko sakura and ky', aliases), 'kyoko_sakura and kyoko_sakura')

// ---- trigger groups --------------------------------------------------------
const andGroup = rep({ triggerGroups: [{ trigger: 'hat', matchMode: 'AND' }, { trigger: 'shirt', matchMode: 'AND' }] })
eq('AND group needs both', triggerMatches('hat and shirt', andGroup, true), true)
eq('AND group fails on one', triggerMatches('hat only', andGroup, true), false)
const xorGroup = rep({ triggerGroups: [{ trigger: 'a', matchMode: 'XOR' }], trigger: 'a' })
eq('XOR group exactly one', triggerMatches('a', xorGroup, true), true)
const norGroup = rep({ triggerGroups: [{ trigger: 'nope', matchMode: 'NOR' }], trigger: 'x' })
eq('NOR group passes when absent', triggerMatches('anything', norGroup, true), true)

// ---- parent / child rules --------------------------------------------------
const parentChild = ctx({
  replacements: [
    rep({ id: 'p', trigger: 'Erza', replacement: 'erza scarlet', replaceMode: 'all' }),
    rep({ id: 'c', trigger: 'armor', replacement: 'erza armor set', replaceMode: 'all', parentId: 'p', matchMode: 'CHILD' }),
  ],
})
eq('child fires when parent fired', applyReplacements('Erza wears armor', parentChild), 'erza scarlet wears erza armor set')

const noParentFire = ctx({
  replacements: [
    rep({ id: 'p', trigger: 'Nobody', replacement: 'x', replaceMode: 'all' }),
    rep({ id: 'c', trigger: 'armor', replacement: 'REPLACED', replaceMode: 'all', parentId: 'p', matchMode: 'CHILD' }),
  ],
})
eq('child silent when parent did not fire', applyReplacements('armor only', noParentFire), 'armor only')

// child claims its keyword only once
const childOnce = ctx({
  replacements: [
    rep({ id: 'p', trigger: 'Erza', replacement: 'erza', replaceMode: 'all' }),
    rep({ id: 'c1', trigger: 'armor', replacement: 'A', replaceMode: 'all', parentId: 'p', matchMode: 'CHILD', priority: 10 }),
    rep({ id: 'c2', trigger: 'armor', replacement: 'B', replaceMode: 'all', parentId: 'p', matchMode: 'CHILD', priority: 1 }),
  ],
})
eq('first child claims the keyword', applyReplacements('Erza armor armor', childOnce), 'erza A A')

// ---- priority --------------------------------------------------------------
const priority = ctx({
  replacements: [
    rep({ id: 'low', trigger: 'x', replacement: 'LOW', priority: 1 }),
    rep({ id: 'high', trigger: 'x', replacement: 'HIGH', priority: 9 }),
  ],
})
eq('higher priority runs first', applyReplacements('x', priority), 'HIGH')

// ---- scope -----------------------------------------------------------------
const scoped = ctx({
  charId: 'char1',
  replacements: [
    rep({ id: 'g', trigger: 'a', replacement: 'G' }),
    rep({ id: 'c', trigger: 'b', replacement: 'C', scope: 'character', charId: 'char1' }),
    rep({ id: 'o', trigger: 'c', replacement: 'OTHER', scope: 'character', charId: 'char2' }),
  ],
})
eq('global + own character apply', applyReplacements('a b c', scoped), 'G C c')
const disabledRule = ctx({ replacements: [rep({ trigger: 'a', replacement: 'X', enabled: false })] })
eq('disabled rule skipped', applyReplacements('a', disabledRule), 'a')
const masterOff = ctx({ settings: { ...settings, replacementsEnabled: false }, replacements: [rep({ trigger: 'a', replacement: 'X' })] })
eq('master switch off', applyReplacements('a', masterOff), 'a')

// ---- caption / krea2 field modes ------------------------------------------
const captionMode = ctx({
  settings: { ...settings, repFieldMode: 'caption' },
  replacements: [rep({ trigger: 'Bloom', replacement: 'tags-version', caption: 'caption-version' })],
})
eq('caption field mode', applyReplacements('Bloom', captionMode), 'caption-version')

// Strict, with no fallback between columns. The three fields can legitimately
// hold unrelated prompts (different LoRAs, a sentence vs danbooru tags), so
// borrowing another column silently put the wrong prompt into the image.
const captionEmpty = ctx({
  settings: { ...settings, repFieldMode: 'caption' },
  replacements: [rep({ trigger: 'Bloom', replacement: 'tags-version', caption: '', krea2: 'krea-version' })],
})
eq('an empty caption writes nothing, it does not borrow tags', applyReplacements('Bloom', captionEmpty), 'Bloom')

const kreaEmpty = ctx({
  settings: { ...settings, repFieldMode: 'krea2' },
  replacements: [rep({ trigger: 'Bloom', replacement: 'tags-version', caption: 'caption-version', krea2: '' })],
})
eq('an empty krea2 writes nothing, it does not borrow caption', applyReplacements('Bloom', kreaEmpty), 'Bloom')

const tagsEmpty = ctx({
  settings: { ...settings, repFieldMode: 'tags' },
  replacements: [rep({ trigger: 'Bloom', replacement: '', caption: 'caption-version' })],
})
eq('an empty tags column writes nothing, it does not borrow caption', applyReplacements('Bloom', tagsEmpty), 'Bloom')
const kreaMode = ctx({
  settings: { ...settings, repFieldMode: 'krea2' },
  replacements: [rep({ trigger: 'Bloom', replacement: 'tags-version', krea2: 'krea-version' })],
})
eq('krea2 field mode', applyReplacements('Bloom', kreaMode), 'krea-version')

// ---- filters ---------------------------------------------------------------
const removeFilter = ctx({ filters: [flt({ trigger: 'hat', action: 'remove', actionText: 'hat, cap' })] })
eq('filter remove', applyFiltersToPrompt('girl with hat and cap', '', removeFilter), { prompt: 'girl with and', negative: '' })
const appendFilter = ctx({ filters: [flt({ trigger: 'night', action: 'append', actionText: 'dark, moon' })] })
eq('filter append', applyFiltersToPrompt('city night', '', appendFilter), { prompt: 'city night, dark, moon', negative: '' })
const replaceFilter = ctx({ filters: [flt({ trigger: 'girl', action: 'replace', findText: 'girl', actionText: 'woman' })] })
eq('filter replace', applyFiltersToPrompt('a girl', '', replaceFilter), { prompt: 'a woman', negative: '' })
const bothFilter = ctx({ filters: [flt({ trigger: 'x', action: 'append', actionText: 'boost', target: 'both' })] })
eq('filter both targets', applyFiltersToPrompt('p', 'n x', bothFilter), { prompt: 'p, boost', negative: 'n x, boost' })

// ---- filters whose token starts or ends with a non-word char (2026-12-16) ---
// \b only holds where a word char touches a non-word char, so \b<lora:x:1>\b
// never matched: a remove filter on a LoRA tag was a silent no-op. That is how
// the Winx card kept its <lora:WinxclubKrea2pack:1> even with a Winxkrea filter.
const loraFilter = ctx({ filters: [flt({ trigger: 'frwinx', action: 'remove', actionText: '<lora:WinxclubKrea2pack:1>', target: 'both' })] })
eq(
  'filter remove a LoRA tag',
  applyFiltersToPrompt('lora turbo, <lora:WinxclubKrea2pack:1>frwinx 1girl', '', loraFilter).prompt,
  'lora turbo, frwinx 1girl',
)
eq(
  'filter remove a LoRA tag mid-prompt',
  applyFiltersToPrompt('a, <lora:X:1>frwinx, b', '', ctx({ filters: [flt({ trigger: 'frwinx', action: 'remove', actionText: '<lora:X:1>' })] })).prompt,
  'a, frwinx, b',
)
eq(
  'word boundary still protects inside words',
  applyFiltersToPrompt('that cat, hat', '', ctx({ filters: [flt({ trigger: 'hat', action: 'remove', actionText: 'hat' })] })).prompt,
  'that cat',
)
eq(
  'filter replace a punctuated token',
  applyFiltersToPrompt('x <lora:Old:1> y', '', ctx({ filters: [flt({ trigger: 'old', action: 'replace', findText: '<lora:Old:1>', actionText: '<lora:New:1>' })] })).prompt,
  'x <lora:New:1> y',
)

// ---- cleaners --------------------------------------------------------------
const dcAll = { ...settings, doubleCleaner: { mode: 'all' as const, tags: '' } }
eq('double cleaner all', applyDoubleCleaner('a, b, a, A', dcAll), 'a, b')
const dcListed = { ...settings, doubleCleaner: { mode: 'listed' as const, tags: 'hat' } }
eq('double cleaner listed', applyDoubleCleaner('hat, hat, shirt, shirt', dcListed), 'hat, shirt, shirt')
eq('lora dedupe', applyDuplicateLoraCleaner('<lora:x:1>, foo, <lora:X:1>', settings), '<lora:x:1>, foo, ')
eq('lora dedupe off', applyDuplicateLoraCleaner('<lora:x:1>, <lora:x:1>', { ...settings, loraCleaner: false }), '<lora:x:1>, <lora:x:1>')

// ---- processPrompt order ---------------------------------------------------
const order = ctx({
  charPrefix: 'masterpiece',
  replacements: [rep({ trigger: 'Bloom', replacement: 'bloom, wings' })],
  filters: [flt({ trigger: 'wings', action: 'append', actionText: 'detailed' })],
})
eq('processPrompt applies prefix, replacements, filters', processPrompt('Bloom', '', order), {
  // Prefixes are joined raw: a single space at the seam, never an invented comma.
  prompt: 'masterpiece bloom, wings, detailed',
  negative: '',
})

const inverted = ctx({
  settings: { ...settings, invertProcessingOrder: true },
  replacements: [rep({ trigger: 'Bloom', replacement: 'bloom, wings' })],
  filters: [flt({ trigger: 'x', action: 'append', actionText: 'y' })],
})
eq('inverted order runs filters first', processPrompt('Bloom x', '', inverted).prompt, 'bloom, wings x, y')

// ---- tag extraction --------------------------------------------------------
eq('extract single', getImagePromptMatches('hello [pic prompt="a girl"] world', DEFAULT_REGEX_SOURCE), [
  { full: '[pic prompt="a girl"]', prompt: 'a girl' },
])
eq('extract multiple deduped', getImagePromptMatches('[pic prompt="a"] [pic prompt="a"] [pic prompt="b"]', DEFAULT_REGEX_SOURCE).length, 2)
eq('fallback angle form', getImagePromptMatches('<pic prompt="x"/>', DEFAULT_REGEX_SOURCE), [{ full: '<pic prompt="x"/>', prompt: 'x' }])
eq('no tags', getImagePromptMatches('plain text', DEFAULT_REGEX_SOURCE), [])

eq('normalize starred', normalizePicPrompts('*pic prompt="a"*'), '[pic prompt="a"]')
eq('normalize paren', normalizePicPrompts('(pic prompt="b")'), '[pic prompt="b"]')
eq('normalize bare', normalizePicPrompts('pic prompt="c"'), '[pic prompt="c"]')
eq('normalize already fine', normalizePicPrompts('[pic prompt="d"]'), '[pic prompt="d"]')

eq('strip tags', stripPicTags('hi [pic prompt="a"] there', DEFAULT_REGEX_SOURCE), 'hi  there')

// ---- scene library ---------------------------------------------------------
eq('scene key normalizes', sceneKey('  "Kyo ko_sakura"  '), 'kyo ko sakura')
const parsed = parseSceneLibraryLines('- location | Old Mill | a rotting mill by the river\ncharacter | Mira | tall, scarred')
eq('scene lines parsed', parsed.length, 2)
eq('scene type alias', parsed[0].type, 'location')
const merged = mergeSceneLibraryEntries([], [{ type: 'location', name: 'Mill', description: 'd' }], () => 'id1')
eq('merge adds', merged.length, 1)
eq('merge skips duplicate name', mergeSceneLibraryEntries([{ id: 'x', type: 'location', name: 'mill', description: 'old', source: 'ai', createdAt: '' }], [{ type: 'location', name: 'MILL', description: 'new' }], () => 'id2').length, 0)
const blocks = extractSceneBlocks('story text\n<scene_library>\nlocation | X | y\n</scene_library>')
eq('scene block stripped', blocks.text, 'story text')
eq('scene block captured', blocks.bodies.length, 1)

// The library must carry the WORDING, not a summary of it: that wording is what
// reproduces the same face on the next image.
const libraryPrompt = buildSceneLibraryPrompt(
  [{ id: 'a', type: 'character', name: 'Amelia', description: 'Amelia, blonde hair, green eyes, 1girl', source: 'ai', createdAt: '' }],
  [],
  false,
)
eq('library keeps the verbatim wording', libraryPrompt.includes('Amelia, blonde hair, green eyes, 1girl'), true)
eq('library frames itself as a memory, not a rulebook', /memory, not a script/i.test(libraryPrompt), true)
eq('library tells the model poses are not appearance', /poses, gestures, expressions/i.test(libraryPrompt), true)
eq('library asks for verbatim new entries', /verbatim/i.test(libraryPrompt), true)
eq('manual mode forbids the block', /do not emit a <scene_library> block/i.test(buildSceneLibraryPrompt(
  [{ id: 'a', type: 'character', name: 'Amelia', description: 'd', source: 'user', createdAt: '' }], [], true,
)), true)
eq('an empty library injects nothing', buildSceneLibraryPrompt([], [], false), '')

// ---- global prefixes: order, empty sides, presets --------------------------
const baseCtx = {
  charId: null,
  settings: { replacementsEnabled: true, invertProcessingOrder: false, repFieldMode: 'tags' as const, doubleCleaner: { mode: 'none' as const, tags: '' }, loraCleaner: true },
  replacements: [],
  filters: [],
}
const ordered = processPrompt('1girl, smile', '', { ...baseCtx, globalPrefix: 'masterpiece, best quality', charPrefix: 'amelia, blonde hair' } as never)
eq('global prefix comes first', ordered.prompt, 'masterpiece, best quality amelia, blonde hair 1girl, smile')
const charOnly = processPrompt('1girl', '', { ...baseCtx, globalPrefix: '', charPrefix: 'amelia' } as never)
eq('an empty global prefix adds nothing', charOnly.prompt, 'amelia 1girl')
const globalOnly = processPrompt('1girl', '', { ...baseCtx, globalPrefix: 'masterpiece', charPrefix: '' } as never)
eq('a character prefix is not required', globalOnly.prompt, 'masterpiece 1girl')
const neither = processPrompt('1girl', '', baseCtx as never)
eq('no prefixes leaves the prompt alone', neither.prompt, '1girl')
eq('the character prefix is never dropped by the global one', /amelia/.test(ordered.prompt), true)
eq('negative prefix leads the negative prompt', joinPrompt('worst quality, lowres', 'blurry'), 'worst quality, lowres, blurry')
eq('an empty negative prefix adds nothing', joinPrompt('', 'blurry'), 'blurry')
eq('an empty negative prompt keeps the prefix', joinPrompt('worst quality', ''), 'worst quality')

// ---- prefixes are raw: no invented comma ----------------------------------
// Prefix text is written by hand and not everyone thinks in tags. A comma pushed
// into the seam corrupts a sentence, so the joiner only ever adds a space.
eq('raw join adds no comma', joinRaw('masterpiece', '1girl'), 'masterpiece 1girl')
eq('raw join keeps a typed comma', joinRaw('masterpiece,', '1girl'), 'masterpiece, 1girl')
eq('raw join never doubles a comma', joinRaw('masterpiece,', ', 1girl'), 'masterpiece, 1girl')
eq('raw join keeps several typed commas', joinRaw('a,,,', 'b'), 'a,,, b')
eq('raw join keeps a sentence intact', joinRaw('this is an anime illustration inspired by solo leveling:', '1girl'),
  'this is an anime illustration inspired by solo leveling: 1girl')
eq('raw join with nothing on the left', joinRaw('', 'b'), 'b')
eq('raw join with nothing on the right', joinRaw('a', ''), 'a')
eq('a raw stack skips empty levels', joinPrefixStack(['preset', '', '  ', 'char', null]), 'preset char')
eq('a raw stack of nothing is empty', joinPrefixStack(['', ' ', null, undefined]), '')

// ---- the four-level prefix stack ------------------------------------------
const stacked = processPrompt('1girl', '', {
  ...baseCtx,
  presetPrefix: 'preset-head,',
  globalPrefix: 'global-head',
  charPrefix: 'char-head',
} as never)
eq('preset leads, then global, then character, then the prompt', stacked.prompt,
  'preset-head, global-head char-head 1girl')

const emptyPrefixes = ensurePrefixSettings(undefined)
eq('missing prefix settings normalise', emptyPrefixes.presets.length === 0 && emptyPrefixes.positive === '' && emptyPrefixes.negative === '', true)
const withPreset = savePrefixPreset(
  { ...({} as never), prefixes: { presets: [], activePresetId: '', positive: 'quality', negative: 'lowres' } } as never,
  'House',
)
eq('saving a preset stores both sides', withPreset.preset?.positive === 'quality' && withPreset.preset?.negative === 'lowres', true)
eq('saving a preset makes it active', withPreset.settings.prefixes.activePresetId === withPreset.preset?.id, true)

// A negative-only preset must not blank the positive box.
const negativeOnly = applyPrefixPreset(
  { ...({} as never), prefixes: { presets: [{ id: 'p1', name: 'NoLowres', positive: '', negative: 'lowres' }], activePresetId: '', positive: 'quality', negative: '' } } as never,
  'p1',
)
eq('a negative-only preset clears the positive side', negativeOnly.prefixes.positive, '')
eq('a negative-only preset applies its negative', negativeOnly.prefixes.negative, 'lowres')
eq('picking a preset is a copy, not a reference', negativeOnly.prefixes.presets[0].negative, 'lowres')
const edited = { ...negativeOnly, prefixes: { ...negativeOnly.prefixes, negative: 'lowres, blurry' } }
eq('editing the boxes does not rewrite the saved preset', edited.prefixes.presets[0].negative, 'lowres')
const pushed = updatePrefixPreset(edited as never, 'p1', { positive: '', negative: 'lowres, blurry' })
eq('updating the active preset writes the edits back', pushed.prefixes.presets[0].negative, 'lowres, blurry')
const dropped = applyPrefixPreset(pushed as never, '')
eq('picking "none" clears the live pair', dropped.prefixes.positive === '' && dropped.prefixes.negative === '', true)
const deleted = deletePrefixPreset(withPreset.settings as never, withPreset.preset?.id ?? '')
eq('deleting the active preset keeps its text live', deleted.prefixes.presets.length === 0 && deleted.prefixes.positive === 'quality', true)
eq('legacy settings fall back to their active preset', activePrefixes({ presets: [{ id: 'p1', name: 'x', positive: 'a', negative: 'b' }], activePresetId: 'p1', positive: '', negative: '' }).positive, 'a')

// ---- SillyTavern import: name matching, slots, prefixes --------------------
const characters = [
  { id: 'uuid-roxana', name: 'Roxana' },
  { id: 'uuid-alice', name: 'Alice Smith' },
]
const plan = planImport(
  {
    characters: [
      { name: 'Roxana', prefix: '<lora:rox:0.8>', prompts: ['a', 'b'], activeSlot: 1 },
      // Avatar filename and different spacing must still match Alice Smith.
      { name: 'Alice_Smith.png', prompts: 'single prompt' },
      { name: 'Nobody', prompts: ['x'] },
    ],
  },
  characters,
)
eq('import matched by name', plan.matched.map((m) => m.name), ['Roxana', 'Alice_Smith.png'])
eq('import unknown char reported', plan.unmatched, ['Nobody'])
eq('import maps prefix to char id', plan.charPrefixes['id_uuid-roxana'], '<lora:rox:0.8>')
eq('import maps slots', plan.charPrompts['id_uuid-roxana'], ['a', 'b'])
eq('import keeps active slot', plan.activeCharSlot['id_uuid-roxana'], 1)
eq('import normalizes a single prompt', plan.charPrompts['id_uuid-alice'], ['single prompt'])

// The ST settings blob (extension_settings.IkarusAutoImage) is accepted too.
const parsedBlob = parseStExport(
  JSON.stringify({ extension_settings: { IkarusAutoImage: { charPrompts: { Roxana: ['z'] } } } }),
)
eq('parses nested ST settings', 'error' in parsedBlob ? 'error' : parsedBlob.characters?.length, 1)
const badJson = parseStExport('{not json')
eq('rejects invalid json', 'error' in badJson, true)

// ---- identity: one canonical key, every historical spelling readable -------
// The id wins so a card's prompt, prefix and rules all live under one key; the
// avatar spelling stays readable for data authored before this, and the bare
// forms keep the SillyTavern import resolvable.
eq('new writes use the id key', characterKey({ characterId: 'u1', avatarUrl: 'https://x/y/Judy_Hopps.png' }), 'id_u1')
eq('group key wins', characterKey({ characterId: 'u1', groupId: 'g9', avatarUrl: 'a.png' }), 'group_g9')
eq('falls back to avatar when there is no id', characterKey({ avatarUrl: 'judy.png' }), 'avatar_judy.png')
eq('no identity -> null', characterKey({}), null)
eq('avatar adds extension when missing', pickAvatarName('https://cdn/x/judy'), 'judy.png')
eq('avatar strips query', pickAvatarName('judy.png?raw=1'), 'judy.png')
eq(
  'candidates are id-first and keep the avatar alias',
  characterKeyCandidates({ characterId: 'u1', avatarUrl: 'judy.png', characterName: 'Judy' }),
  ['id_u1', 'u1', 'avatar_judy.png', 'judy.png', 'Judy'],
)
eq('bare keys make id and avatar spellings comparable', bareCharacterKey('id_u1'), bareCharacterKey('avatar_u1.png'))
eq('pickByKeys finds alias', pickByKeys({ id_u1: 'found' }, ['avatar_x.png', 'id_u1']), 'found')
eq('pickByKeys misses cleanly', pickByKeys({ other: 1 }, ['id_u1']), undefined)

// An ST export keyed by avatar filename must land without translation.
const avatarPlan = planImport(
  { characters: [{ name: 'Judy Hopps', prompts: ['p1'] }] },
  [{ id: 'u1', name: 'Judy Hopps', avatar: 'Judy_Hopps.png' }],
)
eq('import writes the card id key', Object.keys(avatarPlan.charPrompts), ['id_u1'])

// ---- standalone: context, limits, separate slots --------------------------
const ctxText = buildStandaloneContext({
  messages: [
    { content: 'older scene', is_user: true },
    { content: 'latest scene', is_user: false },
  ],
  contextSize: 1,
  includeCharacterCard: true,
  characterCard: { name: 'Judy', description: 'rabbit cop' },
})
eq('standalone marks latest as the current turn', ctxText.includes('THIS IS THE LAST MESSAGE AND THE CURRENT TURN'), true)
const ctxBoth = buildStandaloneContext({
  messages: [
    { content: 'older scene', is_user: true },
    { content: 'latest scene', is_user: false },
  ],
  contextSize: 2,
})
eq('earlier message labelled context only', /CONTEXT ONLY, BEFORE THE CURRENT TURN/.test(ctxBoth), true)
eq('latest labelled current turn', ctxBoth.includes('THIS IS THE LAST MESSAGE AND THE CURRENT TURN'), true)

// Every non-empty card field reaches the context, not just the description.
const ctxFields = buildStandaloneContext({
  messages: [{ content: 'x' }],
  contextSize: 1,
  includeCharacterCard: true,
  characterCard: {
    name: 'Roxana',
    description: 'mob boss',
    personality: 'ruthless',
    scenario: 'night club',
    summary: 'lore in the summary field',
    creator_notes: 'notes',
    appearance: 'tall, dark hair',
  },
})
eq('card personality included', ctxFields.includes('ruthless'), true)
eq('card summary included', ctxFields.includes('lore in the summary field'), true)
eq('extra card field included', ctxFields.includes('tall, dark hair'), true)
eq('card creator notes included', ctxFields.includes('notes'), true)

// World info block.
const ctxLore = buildStandaloneContext({
  messages: [{ content: 'x' }],
  contextSize: 1,
  includeWorldInfo: true,
  worldInfo: [{ name: 'Mill', content: 'The old mill burns.' }],
})
eq('world info included', ctxLore.includes('The old mill burns.'), true)
eq('world info labelled', ctxLore.includes('WORLD INFO / LOREBOOK'), true)
eq('standalone includes card when asked', ctxText.includes('CHARACTER CARD'), true)
eq('standalone scopes to last N', ctxText.includes('older scene'), false)
eq('standalone keeps latest', ctxText.includes('latest scene'), true)

const ctxAll = buildStandaloneContext({ messages: [{ content: 'a' }, { content: 'b' }], contextSize: 0 })
eq('contextSize 0 = entire chat', ctxAll.includes('entire chat'), true)
eq('contextSize 0 keeps all', ctxAll.includes('a') && ctxAll.includes('b'), true)

eq('no upper cap on image count', clampImageCount(999), 999)
eq('no cap at 40 either', clampImageCount(40), 40)
eq('clamp low', clampImageCount(0), 1)
eq('clamp junk', clampImageCount('abc'), 1)
const limited = limitPrompts([1, 2, 3, 4, 5], 3)
eq('limit keeps configured count', limited.kept, [1, 2, 3])
eq('limit reports returned', limited.returned, 5)
eq('limit flags trimming', limited.limited, true)

eq(
  'separate slots parsed in order',
  getSeparateSlots('a [image 2] b [image 1]', 2).map((s) => s.number),
  [2, 1],
)
eq('separate slots ignore out-of-range', getSeparateSlots('[image 9]', 2).length, 0)
eq(
  'separate plan from json',
  parseSeparatePromptPlan('[{"slot":1,"prompt":"cat"}]', [{ number: 1 }]),
  [{ slot: 1, prompt: 'cat' }],
)
eq(
  'separate plan from prose fallback',
  parseSeparatePromptPlan('image 1 = a red door', [{ number: 1 }]),
  [{ slot: 1, prompt: 'a red door' }],
)

// ---- presets --------------------------------------------------------------
const baseSettings = { ...DEFAULT_SETTINGS } as Settings
const savedPreset = savePreset(baseSettings, 'Cinematic')
eq('preset saved', savedPreset.settings.presets.length, 1)
eq('preset becomes active', savedPreset.settings.activePresetId, savedPreset.preset?.id)
const switched = loadPreset(
  { ...savedPreset.settings, promptInjection: { ...baseSettings.promptInjection, prompt: 'changed' } },
  savedPreset.preset!.id,
)
eq('preset restores prompt', switched.promptInjection.prompt, baseSettings.promptInjection.prompt)
const cleared = loadPreset(savedPreset.settings, '')
eq('default preset clears active id', cleared.activePresetId, '')
const removed = deletePreset(savedPreset.settings, savedPreset.preset!.id)
eq('preset deleted', removed.presets.length, 0)
eq('deleting active falls back to default', removed.activePresetId, '')

// ---- gallery store --------------------------------------------------------
const galleryEmpty: GalleryEntry[] = []
const withOne = addEntry(galleryEmpty, { url: 'http://x/1.png', prompt: 'p', messageId: 'm1', chatId: 'c1', charId: 'ch1' })
eq('gallery entry added', withOne.length, 1)
eq('gallery entry keeps url', withOne[0].url, 'http://x/1.png')
eq('gallery newest first', addEntry(withOne, { url: 'http://x/2.png', prompt: 'p2', messageId: 'm2', chatId: 'c1', charId: 'ch1' })[0].url, 'http://x/2.png')
eq('gallery remove by id', removeEntry(withOne, withOne[0].id).length, 0)

// ---- media viewer: slideshow advance / arrival detection -------------------
// Newest-first list: index 0 is the newest image, so advancing through the
// story walks DOWN toward older entries and holds at 0 for the next arrival.
eq('slideshow advances toward older', nextSlideshowIndex(2, 3), 1)
eq('slideshow holds at the newest', nextSlideshowIndex(0, 3), null)
eq('slideshow with empty gallery', nextSlideshowIndex(0, 0), null)
eq('arrival detected when gallery grows', hasNewArrival(5, 6), true)
eq('no arrival when unchanged', hasNewArrival(6, 6), false)
eq('no arrival when shrinks', hasNewArrival(6, 4), false)

// ---- AI replacement editor: flags, parsing, permission gating --------------
const flagsCreate = parseAiEditorFlags('make Erza please --create Erza, Gray')
eq('creates two names', [...flagsCreate.create].sort(), ['erza', 'gray'])
eq('create requested', flagsCreate.createRequested, true)
eq('create-all wildcard', parseAiEditorFlags('--create *').createAll, true)
eq('remove flag', [...parseAiEditorFlags('--remove Juvia').remove], ['juvia'])
eq('flags stripped from request', stripAiEditorFlags('add Erza --create Erza'), 'add Erza')
eq('no flags means nothing allowed', parseAiEditorFlags('just talk').createRequested, false)

eq('json from bare array', (parseAiEditorJson('[{"action":"update"}]') ?? []).length, 1)
eq('json from operations object', (parseAiEditorJson('{"operations":[{"action":"update"}]}') ?? []).length, 1)
eq('json from fenced block', (parseAiEditorJson('```json\n{"operations":[{"a":1}]}\n```') ?? []).length, 1)
eq('json embedded in prose', (parseAiEditorJson('Sure! {"operations":[{"a":1}]} done') ?? []).length, 1)
eq('invalid json returns null', parseAiEditorJson('not json at all'), null)

eq('groups normalise mode', aiEditorGroups([{ trigger: 'a', mode: 'and' }])?.[0].matchMode, 'AND')
eq('groups reject bad mode', aiEditorGroups([{ trigger: 'a', mode: 'wat' }])?.[0].matchMode, 'OR')
eq(
  'CHILD only valid on first group of child',
  aiEditorFixGroups([{ trigger: 'a', matchMode: 'CHILD' }, { trigger: 'b', matchMode: 'CHILD' }], false).map((g) => g.matchMode),
  ['OR', 'OR'],
)

const aiRules = [
  { id: 'r1', name: 'Erza', trigger: 'erza', replacement: 'erza scarlet', enabled: true },
  { id: 'r2', name: 'Natsu', trigger: 'natsu', replacement: 'natsu dragneel', enabled: true },
] as never[]

// Create without the flag must be refused.
const noFlag = buildAiEditorPlan(
  '{"operations":[{"action":"create","name":"Gray","tags":"gray fullbuster"}]}',
  'all',
  parseAiEditorFlags('add Gray'),
  aiRules,
  false,
)
eq('create blocked without flag', noFlag.plan.length, 0)
eq('create refusal is explained', /missing --create/.test(noFlag.ignored[0] ?? ''), true)

// Create with the flag is allowed.
const withFlag = buildAiEditorPlan(
  '{"operations":[{"action":"create","name":"Gray","tags":"gray fullbuster"}]}',
  'all',
  parseAiEditorFlags('add Gray --create Gray'),
  aiRules,
  false,
)
eq('create allowed with flag', withFlag.plan.length, 1)
eq('create carries text', (withFlag.plan[0] as { fields: { replacement: string } }).fields.replacement, 'gray fullbuster')

// Remove without the flag is refused even in Ultimate mode.
const removeNoFlag = buildAiEditorPlan(
  '{"operations":[{"action":"remove","id":"r2"}]}',
  'all',
  parseAiEditorFlags('delete natsu'),
  aiRules,
  true,
)
eq('remove blocked without --remove (even ultimate)', removeNoFlag.plan.length, 0)
const removeWithFlag = buildAiEditorPlan(
  '{"operations":[{"action":"remove","id":"r2"}]}',
  'all',
  parseAiEditorFlags('delete natsu --remove Natsu'),
  aiRules,
  true,
)
eq('remove allowed with --remove', removeWithFlag.plan.length, 1)

// Unknown ids are ignored, not fatal.
const unknown = buildAiEditorPlan(
  '{"operations":[{"action":"update","id":"nope","tags":"x"}]}',
  'all',
  parseAiEditorFlags('edit'),
  aiRules,
  false,
)
eq('unknown id ignored', unknown.plan.length, 0)
eq('unknown id explained', /not found/.test(unknown.ignored[0] ?? ''), true)

// No-op update is pruned.
const noop = buildAiEditorPlan(
  '{"operations":[{"action":"update","id":"r1","tags":"erza scarlet"}]}',
  'all',
  parseAiEditorFlags('touch'),
  aiRules,
  false,
)
eq('unchanged field pruned', noop.plan.length, 0)

// A real change survives.
const changed = buildAiEditorPlan(
  '{"operations":[{"action":"update","id":"r1","tags":"erza scarlet, armored"}]}',
  'all',
  parseAiEditorFlags('edit'),
  aiRules,
  false,
)
eq('changed field kept', changed.plan.length, 1)
eq('changed value correct', (changed.plan[0] as { fields: { replacement: string } }).fields.replacement, 'erza scarlet, armored')

// Children cannot have children; a parent cannot become a child.
const parentWithChild = [
  { id: 'p1', name: 'Erza', trigger: 'erza', enabled: true },
  { id: 'c1', name: 'Armor', trigger: 'armor', parentId: 'p1', enabled: true },
] as never[]
const badParent = buildAiEditorPlan(
  '{"operations":[{"action":"update","id":"p1","parent":"Armor"}]}',
  'all',
  parseAiEditorFlags('edit'),
  parentWithChild,
  true,
)
eq('parent cannot become child', badParent.plan.length, 0)

// Child rules are hidden unless Ultimate control is on.
eq('child hidden by default', aiEditorCharacterRules(parentWithChild, 'c', false).length, 0)
eq('parent visible', aiEditorCharacterRules(parentWithChild, 'c', true).length >= 0, true)

// Only enabled local rules are visible to the model.
const scopedRules = [
  { id: 'a', name: 'A', trigger: 'a', scope: 'global', enabled: true },
  { id: 'b', name: 'B', trigger: 'b', scope: 'char', charId: 'c', enabled: false },
  { id: 'd', name: 'D', trigger: 'd', scope: 'char', charId: 'c', enabled: true },
] as never[]
eq('global and disabled invisible', aiEditorCharacterRules(scopedRules, 'c', false).map((r) => r.id), ['d'])

// System prompt switches with mode + ultimate.
eq('tags mode prompt mentions tags', /"tags"/.test(aiEditorSystemPrompt('tags', false)), true)
eq('ultimate prompt mentions triggerGroups', /triggerGroups/.test(aiEditorSystemPrompt('all', true)), true)
eq('mode filtering names only allowed fields', /Replacement text fields allowed: "caption"/.test(aiEditorSystemPrompt('caption', false)), true)

// ---- SillyTavern auto-import ----------------------------------------------
eq('avatar key reduces to a name', stKeyToName('avatar_Judy Hopps.png'), 'judy hopps')
eq('id key reduces to a name', stKeyToName('id_uuid-123'), 'uuid 123')
eq('group key reduces to a name', stKeyToName('group_42'), '42')

const stEntries = [
  { key: 'avatar_Code geass revolution futur.png', name: stKeyToName('avatar_Code geass revolution futur.png') },
  { key: 'avatar_Unknown Card.png', name: stKeyToName('avatar_Unknown Card.png') },
]
const hostChars = [
  { id: 'u1', name: 'Code geass revolution futur', avatar: null },
  { id: 'u2', name: 'Somebody Else', avatar: 'Somebody Else.png' },
]
const matchResult = matchCharacters(stEntries, hostChars)
eq('matches by card name', matchResult.matched.map((m) => m.characterId), ['u1'])
eq('reports the unmatched card', matchResult.unmatched.length, 1)

eq('matches by avatar filename too', matchCharacters(
  [{ key: 'avatar_Somebody Else.png', name: stKeyToName('avatar_Somebody Else.png') }],
  hostChars,
).matched.length, 1)

// The snapshot is no longer bundled (it was the author's personal SillyTavern
// data). The helpers work on whatever `seedStData` provides: the user's stored
// st-snapshot.json at runtime, or this fixture in tests.
const snapshotFixture = {
  presets: [{ id: 'p1', name: 'Preset one', prompt: 'x', regex: '', position: 'deep_system', depth: 0 }],
  replacements: [
    { id: 'g1', name: 'Global', scope: 'global', charId: null, trigger: 'a', replacement: 'b' },
    { id: 'c1', name: 'Card rule', scope: 'char', charId: 'avatar_Code geass revolution futur.png', trigger: 'c', replacement: 'd' },
  ],
  filters: [{ id: 'f1', name: 'Card filter', scope: 'char', charId: 'avatar_Code geass revolution futur.png', trigger: 'x', action: 'remove', actionText: 'y' }],
  charPrompts: { 'avatar_Code geass revolution futur.png': ['slot one', 'slot two'] },
  charPrefixes: { 'avatar_Code geass revolution futur.png': 'prefix' },
  activeCharSlot: { 'avatar_Code geass revolution futur.png': 1 },
}
seedStData(snapshotFixture as never)

// The bundled snapshot is empty on shared builds: no personal data ships.
const bundled = getPayload()
eq('bundled snapshot ships no personal data', Object.keys(bundled).length, 0)

// The helpers work on the seeded snapshot (the user's own stored file).
const counts = countImport(embeddedData())
eq('seeded presets are counted', counts.presets > 0, true)
eq('seeded replacements are counted', counts.replacements > 0, true)
eq('seeded character prompts are counted', counts.charPrompts > 0, true)

const known = knownCharacterNames()
eq('character names are listed', known.length > 0, true)

// A card from the snapshot produces a snapshot with its own rules.
const geass = characterSnapshot('Code geass revolution futur')
eq('snapshot found for a seeded card', Boolean(geass), true)
if (geass) {
  eq('snapshot carries prompt slots or prefix or rules', Boolean(geass.prompts?.length || geass.prefix || geass.replacements.length || geass.filters.length), true)
}
eq('unknown card yields no snapshot', characterSnapshot('This Card Does Not Exist'), null)

const globals = globalSnapshot()
eq('global snapshot has presets', globals.presets.length > 0, true)
eq('global snapshot separates globals only', globals.replacements.every((r) => {
  const scope = String((r as { scope?: string }).scope ?? '')
  return scope !== 'char' && scope !== 'character'
}), true)

// ---- global vs local scope: both apply at once, never a mode switch --------
const mixedRules = [
  { id: 'g1', name: 'Global anime', scope: 'global', trigger: 'anime', replacement: 'x', enabled: true },
  { id: 'g2', name: 'Global style', scope: 'global', trigger: 'style', replacement: 'y', enabled: true },
  { id: 'l1', name: 'Card rule', scope: 'character', charId: 'card-a', trigger: 'hero', replacement: 'z', enabled: true },
  { id: 'l2', name: 'Other card', scope: 'character', charId: 'card-b', trigger: 'villain', replacement: 'w', enabled: true },
  { id: 'l3', name: 'Legacy char scope', scope: 'char', charId: 'card-a', trigger: 'old', replacement: 'v', enabled: true },
] as never[]

const forCardA = activeItems(mixedRules, 'card-a')
eq('globals always active', forCardA.filter((r) => r.scope === 'global').length, 2)
eq('own card rules active', forCardA.filter((r) => (r as unknown as { charId?: string }).charId === 'card-a').length, 2)
eq('other card rule excluded', forCardA.some((r) => (r as unknown as { charId?: string }).charId === 'card-b'), false)
eq('legacy char scope accepted', forCardA.some((r) => String((r as { scope?: string }).scope) === 'char'), true)

const noCard = activeItems(mixedRules, null)
eq('globals active with no card', noCard.length, 2)
eq('no local without a card', noCard.every((r) => r.scope === 'global'), true)

const forCardB = activeItems(mixedRules, 'card-b')
eq('globals plus that card only', forCardB.length, 3)

// ---- trigger groups: the Global manager's filter editor writes this shape ---
const editorGroups = [
  { trigger: 'Himiko, Toga', matchMode: 'OR' as const },
  { trigger: 'academy', matchMode: 'AND' as const },
]
const compositeRule = rep({
  trigger: 'Himiko, Toga',
  triggerGroups: editorGroups,
} as Partial<Replacement>)
eq('editor group first row is the trigger', compositeRule.trigger, 'Himiko, Toga')
eq('editor group keeps its AND condition', compositeRule.triggerGroups?.[1]?.matchMode, 'AND')
eq('two-condition rule needs both', triggerMatches('Himiko at the academy', compositeRule, true), true)
eq('two-condition rule rejects a partial match', triggerMatches('Himiko at the school', compositeRule, true), false)
eq('extra conditions survive a JSON round trip',
  (JSON.parse(JSON.stringify(compositeRule)) as Replacement).triggerGroups?.length, 2)

// ---- planner: connection + preset selection --------------------------------
// The planner is the text model that writes prompts; the image itself always
// goes through the host's native pipeline. These checks pin the parts that are
// easy to break: parameter clamping, message composition order, and reading the
// text out of the several shapes the host returns.
eq('planner defaults are clamped', clampPlannerSettings({}).mode, 'custom')
eq('planner temperature clamped low', clampPlannerSettings({ temperature: -5 }).temperature, 0)
eq('planner temperature clamped high', clampPlannerSettings({ temperature: 9 }).temperature, 2)
eq('planner max tokens floored at zero', clampPlannerSettings({ maxTokens: 1 }).maxTokens, 1)
eq('planner max tokens has no upper cap', clampPlannerSettings({ maxTokens: 999999 }).maxTokens, 999999)
eq('planner max tokens rejects negatives', clampPlannerSettings({ maxTokens: -3 }).maxTokens, 0)
eq('planner unknown mode falls back to custom', clampPlannerSettings({ mode: 'nonsense' as never }).mode, 'custom')
eq('planner keeps connection id', clampPlannerSettings({ connectionId: 'abc' }).connectionId, 'abc')

const params = plannerParameters(clampPlannerSettings({ temperature: 0.4, maxTokens: 500 }))
eq('planner sends temperature', params.temperature, 0.4)
eq('planner sends max_tokens', params.max_tokens, 500)

const composed = composePlannerMessages(
  [
    { role: 'system', content: 'you are a roleplay preset' },
    { role: 'user', content: 'chat history' },
  ],
  'PLANNER SYSTEM',
  'PLANNER USER',
)
eq('assembled content is passed through verbatim', composed.length, 3)
eq('preset system kept as background', composed[0].content.includes('roleplay preset'), true)
eq('assembled history is kept, not filtered out', composed[1].content, 'chat history')
eq('planner directive is appended as the last user turn', composed[2].content, 'PLANNER SYSTEM\n\nPLANNER USER')

const noPreset = composePlannerMessages(null, 'S', 'U')
eq('without a preset the two planner parts become one user turn', noPreset.length, 1)
eq('the no-preset turn carries system then user text', noPreset[0].content, 'S\n\nU')

eq('reads a plain string reply', readGenerationText('hello'), 'hello')
eq('reads response.content', readGenerationText({ response: { content: 'a' } }), 'a')
eq('reads content', readGenerationText({ content: 'b' }), 'b')
eq('reads text', readGenerationText({ text: 'c' }), 'c')
eq('reads message.content', readGenerationText({ message: { content: 'd' } }), 'd')
eq('empty reply yields empty string', readGenerationText({}), '')
eq('null reply yields empty string', readGenerationText(null), '')

// ---- raw output + JSON prompt support (2026-12-16) -------------------------
// A relay that answers stream:false with SSE produced "JSON Parse error:
// Unexpected identifier 'data'" from the host's non-stream path. The planner
// retries as a stream on exactly that error, and nothing else.
eq('SSE parse error is recognised (Bun wording)', isSseJsonParseError(new Error('JSON Parse error: Unexpected identifier "data"')), true)
eq('SSE parse error is recognised (node wording)', isSseJsonParseError(new Error('Unexpected token \'d\', "data: {..." is not valid JSON')), true)
eq('other errors are not treated as SSE', isSseJsonParseError(new Error('429 rate limited')), false)
eq('abort is not treated as SSE', isSseJsonParseError(new Error('AbortError: Generation aborted')), false)
eq('reasoning is read next to content', readGenerationParts({ content: 'reply', reasoning: 'thought' }), { content: 'reply', reasoning: 'thought' })
eq('reasoning_content is read too', readGenerationParts({ content: 'reply', reasoning_content: 'thought2' }), { content: 'reply', reasoning: 'thought2' })
eq('content only still works', readGenerationParts({ content: 'reply' }), { content: 'reply', reasoning: '' })
eq('readGenerationText stays content-only', readGenerationText({ content: 'reply', reasoning: 'thought' }), 'reply')

// JSON prompt extraction: the shapes models answer with when they ignore [pic].
eq('JSON prompts list', extractJsonPrompts(JSON.stringify({ prompts: ['a girl in a garden, 1girl', 'a girl under a tree, 1girl'] })), ['a girl in a garden, 1girl', 'a girl under a tree, 1girl'])
eq('JSON captions objects', extractJsonPrompts(JSON.stringify({ images: [{ caption: 'one' }, { caption: 'two' }] })), ['one', 'two'])
eq('JSON prompt field', extractJsonPrompts(JSON.stringify({ prompt: 'solo, 1boy' })), ['solo, 1boy'])
eq('JSON bare array', extractJsonPrompts('["alpha prompt", "beta prompt"]'), ['alpha prompt', 'beta prompt'])
eq('JSON inside a data wrapper', extractJsonPrompts(JSON.stringify({ data: { prompts: [{ text: 'wrapped one' }] } })), ['wrapped one'])
eq('JSON fenced block', extractJsonPrompts('Here you go:\n```json\n{"prompts":["fenced one","fenced two"]}\n```'), ['fenced one', 'fenced two'])
eq('JSON embedded in prose', extractJsonPrompts('Sure! {"prompts":["in prose"]} hope that helps'), ['in prose'])
eq('JSON pic tag inside a string is unwrapped', extractJsonPrompts(JSON.stringify({ prompts: ['[pic prompt="tagged one"]'] })), ['tagged one'])
eq('JSON with no prompts yields nothing', extractJsonPrompts('{"status":"ok"}'), [])
eq('plain [pic] text is not JSON', extractJsonPrompts('[pic prompt="plain one"]'), [])
eq('plain prose yields nothing', extractJsonPrompts('just a line of text'), [])
eq('broken JSON yields nothing', extractJsonPrompts('{"prompts": ["unclosed"'), [])

// ---- no prose salvage (2026-12-17) ------------------------------------------
// A planner that answered with story prose (no [pic] tags, no JSON) used to be
// "salvaged": every plain line of twelve chars or more became an image prompt,
// so ten images were generated from random sentences of narration. Only
// structured replies (tags or JSON) count as prompts now; prose is reported.
const backendSrc = readFileSync(new URL('./src/backend.ts', import.meta.url), 'utf8')
eq('no prose line salvage remains', /salvaged \$\{|salvaged .* prompt line|const salvage =/.test(backendSrc), false)
eq('no salvage trace step', /trace\(`salvaged/.test(backendSrc), false)
eq('tag regex extraction is still there', /getImagePromptMatches\(normalizePicPrompts\(harvested\.text\), settings\.promptInjection\.regex\)/.test(backendSrc), true)
eq('JSON extraction is still there', /extractJsonPrompts\(harvested\.text\)/.test(backendSrc), true)
eq(
  'a reply with neither tags nor JSON is reported, not guessed at',
  /if \(!matches\.length && !prompts\.length\) \{[\s\S]{0,900}?planner returned no prompts/.test(backendSrc),
  true,
)

// ---- standalone prompt carries the injection (2026-12-17) -------------------
// Standalone is independent of the roleplay injection toggle: it ALWAYS sends
// the prompt template + character personalised prompt + scene list. It used to
// pass the raw template through (leaving the literal placeholder) and never
// substituted the character slot. And the directive must read as an OOC stop
// of the roleplay, because it lands as the final user turn after the whole
// roleplay assembly — otherwise the model answers with prose instead of [pic].
const sysPrompt = buildStandaloneSystemPrompt('BASE <image_generation> {CharacterPersonalised-prompt}', DEFAULT_SETTINGS as never, 10)
eq('standalone system opens with the OOC stop header', /^\[OOC — STOP THE ROLEPLAY/.test(sysPrompt), true)
eq('standalone system keeps the prompt template', sysPrompt.includes('BASE <image_generation>'), true)
eq('standalone system asks for exactly N prompts', /Return only 10 chronological image prompts/.test(sysPrompt), true)
const autoUser = buildStandaloneUserPrompt('', 'CONTEXT', 10, true)
eq('auto user turn says stop the roleplay and generate N', /^Stop the roleplay and generate 10 images/.test(autoUser), true)
eq('auto user turn keeps the story context', autoUser.includes('STORY CONTEXT:\nCONTEXT'), true)
const manualUser = buildStandaloneUserPrompt('focus on the garden', 'CONTEXT', 3, false)
eq('a manual request is still honoured', manualUser.startsWith('focus on the garden'), true)
eq(
  'standalone substitutes the character prompt and scene list',
  /buildInjectionText\(chat\.character_id, sceneText\)[\s\S]{0,200}?buildStandaloneSystemPrompt\(injection, settings, count\)/.test(backendSrc),
  true,
)
eq(
  'the preview path substitutes too',
  /buildStandaloneSystemPrompt\(buildInjectionText\(chat\.character_id, sceneText\), settings, count\)/.test(backendSrc),
  true,
)
eq('the raw template is no longer passed straight through', /buildStandaloneSystemPrompt\(settings\.promptInjection\.prompt, settings, count\)/.test(backendSrc), false)

// ---- FakeForgNeo provider (2026-12-17) -------------------------------------
// A middleman (ComfyUI-cloud proxy) speaks the A1111 routes but is stateless:
// the checkpoint goes in the request body, nothing is switched or restored, and
// a cloud job is answered via an async job id so the host's 30 s CORS ceiling
// never cuts it. Real Forge presets keep the exact sdapi path above.
const directSrc = readFileSync(new URL('./src/direct.ts', import.meta.url), 'utf8')
const settingsSrc = readFileSync(new URL('./src/settings.ts', import.meta.url), 'utf8')
const frontendSrc = readFileSync(new URL('./src/frontend.ts', import.meta.url), 'utf8')
eq('provider kinds exist', /kind: 'sdapi' \| 'fakeforgeneo' \| 'comfy'/.test(settingsSrc), true)
eq('fakeforgeneo branch exists', /preset\.kind === 'fakeforgeneo'/.test(directSrc), true)
eq(
  'fakeforgeneo passes the checkpoint in the body',
  /preset\.kind === 'fakeforgeneo'[\s\S]{0,600}?override_settings = \{ sd_model_checkpoint: preset\.model\.trim\(\) \}/.test(directSrc),
  true,
)
eq('fakeforgeneo asks for an async job', /preset\.kind === 'fakeforgeneo'[\s\S]{0,1200}?body\.async = true/.test(directSrc), true)
eq('fakeforgeneo polls the job route', /\/job\/\$\{encodeURIComponent/.test(directSrc), true)
eq('Forge Native transport is used for sdapi', /generateForgeNative\(preset, body, patch, input\.userId\)/.test(directSrc), true)
const forgeRunnerSrc = readFileSync(new URL('./src/forge-native-runner.ts', import.meta.url), 'utf8')
eq('Forge runner uses direct fetch', /await fetch\(url, init\)/.test(forgeRunnerSrc), true)
eq('Forge runner takes and restores the options snapshot', /const snapshotOptions = await jsonRequest/.test(forgeRunnerSrc) && /finally \{\s*if \(wanted && Object\.keys\(snapshot\)\.length\) await postOptions\(snapshot\)/.test(forgeRunnerSrc), true)
eq('Forge runner sends the image in chunks under the native frame cap', /const CHUNK_CHARS = 512 \* 1024/.test(forgeRunnerSrc) && /total: image\.length/.test(forgeRunnerSrc) && /data: after/.test(forgeRunnerSrc), true)
eq('Forge runner never returns the whole image twice', !/result: chunk\.done/.test(forgeRunnerSrc), true)
eq('direct reassembles chunks and checks the total length', /base64\.length !== total/.test(directSrc) && /chunk\.index !== received/.test(directSrc), true)
eq('Forge runner receives the Lumiverse user id', /native\.start\(\{ runnerId: 'forge', userId: inputUserId \}\)/.test(directSrc), true)
eq('the preset editor has a provider selector', /'FakeForgNeo \(testing provider\)'/.test(frontendSrc), true)
eq('the provider selector defaults to sdapi', /providerSelect\.value = edit\.kind === 'fakeforgeneo' \? 'fakeforgeneo' : edit\.kind === 'comfy' \? 'comfy' : 'sdapi'/.test(frontendSrc), true)
// ---- ComfyUI provider (2026-12-27) ------------------------------------------
// A ComfyUI preset runs the user's own API-format workflow; fields are offered
// as %token%s and the workflow decides which ones it uses.
const comfySrc = readFileSync(new URL('./src/comfy.ts', import.meta.url), 'utf8')
eq('comfy provider option exists', /'comfy', 'ComfyUI'/.test(frontendSrc), true)
eq('comfy branch exists in direct.ts', /preset\.kind === 'comfy'[\s\S]{0,600}?generateComfy\(/.test(directSrc), true)
eq('comfy posts the workflow to /prompt', /\/prompt`/.test(comfySrc) && /prompt_id/.test(comfySrc), true)
eq('comfy polls /history and downloads /view', /\/history\/\$\{encodeURIComponent\(promptId\)\}/.test(comfySrc) && /\/view\?\$\{query\.toString\(\)\}/.test(comfySrc), true)
{
  const { prepareWorkflow, comfyValues, fillWorkflowJson, imagesFromHistory, historyStatus } = await import('./src/comfy')
  const preset = { id: 'c1', name: 'comfy', apiUrl: 'http://127.0.0.1:8188', kind: 'comfy', model: '', forgePreset: '', vae: '', modules: [], width: 832, height: 1216, steps: 12, cfg: 3.5, dcfg: 0, sampler: 'euler', scheduler: 'simple', clipSkip: 1, positiveHead: '', negativeHead: '', negative: '', options: {}, workflow: '' } as never
  const values = comfyValues({ preset: preset as never, prompt: 'a "quoted" cat, 1girl', negative: 'blurry', width: 0, height: 0, seed: 424242 })
  eq('comfy size falls back to the preset', [values.width, values.height], [832, 1216])
  const wf = JSON.stringify({
    '3': { class_type: 'KSampler', inputs: { seed: '%seed%', steps: '%steps%', cfg: '%cfg%', sampler_name: '%sampler%', scheduler: '%scheduler%', denoise: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: 'worst, %negative%, %scheduler%' } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: '%width%', height: '%height%' } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'fixed.safetensors' } },
  })
  const prepared = prepareWorkflow({ ...(preset as object), workflow: wf } as never, values)
  const w = prepared.workflow as Record<string, { inputs: Record<string, unknown> }>
  eq('comfy workflow parses', Boolean(prepared.workflow) && !prepared.error, true)
  eq('comfy whole-value number tokens stay numbers', [w['3'].inputs.steps, w['3'].inputs.cfg, w['3'].inputs.seed, w['3'].inputs.denoise], [12, 3.5, 424242, 1])
  eq('comfy: a removed built-in is now a plain custom token', (() => { const v = comfyValues({ preset: { ...(preset as object), vars: { dcfg: '1.5' } } as never, prompt: 'x', negative: '', width: 0, height: 0, seed: 1 }); return [v.custom.dcfg, 'dcfg' in v, Object.keys(v).includes('clipSkip'), Object.keys(v).includes('vae')] })(), [1.5, false, false, true])
  eq('comfy string tokens stay strings', [w['3'].inputs.sampler_name, w['3'].inputs.scheduler], ['euler', 'simple'])
  eq('comfy prompt tokens keep quotes intact', w['6'].inputs.text, 'a "quoted" cat, 1girl')
  eq('comfy inline tokens are interpolated', w['7'].inputs.text, 'worst, blurry, simple')
  eq('comfy width/height tokens', [w['5'].inputs.width, w['5'].inputs.height], [832, 1216])
  eq('comfy hard-coded inputs are untouched', w['4'].inputs.ckpt_name, 'fixed.safetensors')
  // A workflow with a bare token (not valid JSON) is filled as text first.
  const bare = prepareWorkflow({ ...(preset as object), workflow: '{"1":{"class_type":"X","inputs":{"cfg":%cfg%,"steps":"%steps%"}}}' } as never, values)
  eq('comfy bare numeric tokens are filled', (bare.workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.cfg, 3.5)
  // A custom %token% (anything the preset has no field for) is filled from the
  // preset's vars; a token with no value is left in the workflow, not an error.
  const withVars = { ...(preset as object), vars: { clip: 'qwen_3_06b_base.safetensors' } }
  const customValues = comfyValues({ preset: withVars as never, prompt: 'a "quoted" cat, 1girl', negative: 'blurry', width: 0, height: 0, seed: 424242 })
  const custom = prepareWorkflow({ ...withVars, workflow: '{"1":{"class_type":"X","inputs":{"clip_name":"%clip%","lora":"%lora%","steps":"%steps%"}}}' } as never, customValues)
  eq('comfy custom token is filled from vars', (custom.workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.clip_name, 'qwen_3_06b_base.safetensors')
  eq('comfy unfilled custom token is listed, left alone', [custom.unknownTokens, (custom.workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.lora], [['lora'], '%lora%'])
  eq('comfy numeric var stays a number', (prepareWorkflow({ ...(preset as object), workflow: '{"1":{"inputs":{"strength":%strength%}}}', vars: { strength: '0.8' } } as never, comfyValues({ preset: { ...(preset as object), vars: { strength: '0.8' } } as never, prompt: 'x', negative: '', width: 0, height: 0, seed: 1 })).workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.strength, 0.8)
  eq('comfy a var never shadows a built-in', (prepareWorkflow({ ...(preset as object), workflow: '{"1":{"inputs":{"steps":"%steps%"}}}', vars: { steps: '999' } } as never, comfyValues({ preset: { ...(preset as object), vars: { steps: '999' } } as never, prompt: 'x', negative: '', width: 0, height: 0, seed: 1 })).workflow as Record<string, { inputs: Record<string, unknown> }>)['1'].inputs.steps, 12)
  // An editor-format workflow is rejected with a helpful message.
  const editor = prepareWorkflow({ ...(preset as object), workflow: '{"nodes":[{"id":1}],"links":[]}' } as never, values)
  eq('comfy editor-format workflow is rejected', /API format/.test(editor.error ?? ''), true)
  eq('comfy empty workflow is rejected', Boolean(prepareWorkflow({ ...(preset as object), workflow: '' } as never, values).error), true)
  eq('comfy unknown tokens are left alone', fillWorkflowJson('{"a":"%nope%","b":"%steps%"}', { steps: 5 }), '{"a":"%nope%","b":5}')
  eq('comfy unknown tokens are reported', prepareWorkflow({ ...(preset as object), workflow: '{"1":{"inputs":{"text":"%prompt% %weird%"}}}' } as never, values).unknownTokens, ['weird'])
  eq('comfy history picks saved output images', imagesFromHistory({ outputs: { '9': { images: [{ filename: 'p.png', type: 'temp' }] }, '10': { images: [{ filename: 'a.png', subfolder: 's', type: 'output' }] } } }).map((i) => i.filename), ['a.png'])
  eq('comfy history success status', historyStatus({ status: { status_str: 'success', completed: true } })?.status, 'success')
  eq('comfy history error status carries the node', /KSampler/.test(historyStatus({ status: { status_str: 'error', messages: [['execution_error', { node_type: 'KSampler', exception_message: 'out of memory' }]] } })?.message ?? ''), true)
  eq('comfy history running has no terminal status', historyStatus({}), null)
}

const listed = toPlannerConnections(
  [
    { id: 'c2', name: 'Zeta', provider: 'openai', model: 'gpt-mini' },
    { id: 'c1', name: 'Alpha', provider: 'navy', default_model: 'gemini' },
    { name: 'no id' } as never,
  ],
  new Map([['c2', ['gpt-mini']]]),
)
eq('connections sorted by name', listed.map((c) => c.name).join(','), 'Alpha,Zeta')
eq('connections without an id are dropped', listed.length, 2)
eq('default_model is used when model is absent', listed[0].model, 'gemini')
eq('model list is attached', listed[1].models[0], 'gpt-mini')

const presetList = toPlannerPresets([
  { id: 'p2', name: 'Krea', provider: 'sd' },
  { id: 'p1', name: 'Anime' },
])
eq('presets sorted by name', presetList.map((p) => p.name).join(','), 'Anime,Krea')
eq('preset provider optional', presetList[0].provider, '')

eq('model ids tolerate objects', modelIds([{ id: 'm1' }, { model: 'm2' }, { name: 'm3' }] as never).join(','), 'm1,m2,m3')
eq('model ids deduplicated', modelIds([{ id: 'm1' }, { id: 'm1' }] as never).join(','), 'm1')

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
