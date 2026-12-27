/**
 * Scene library v2: category ticks, smart triggers, nested outfits, legacy form.
 *
 * The complaints this pins down:
 *  a) "It puts something there a bit random" — the model added clothing to a
 *     card that only wanted characters and places. Categories are now ticked
 *     per card, and the write path drops unticked candidates.
 *  b) "I want Yui and her clothing to react to a trigger" — entries may carry
 *     lorebook-style keys that are matched against the MESSAGE TEXT ONLY.
 *  c) "A more organised list" — outfits hang under their character.
 *  d) "Support the old free-form list" — flat mode, and an outfit whose wearer
 *     is unknown is kept as a plain entry instead of being lost.
 */
import {
  DEFAULT_SCENE_CATEGORIES, activateSceneEntries, buildSceneLibraryPrompt, enabledSceneCategories,
  mergeSceneLibraryEntries, parseSceneLibraryLine, parseSceneLibraryLines, parseSceneTriggers,
  sceneCategoryPhrase, sceneTree, sceneTriggerMatches, sceneKey,
  sceneNameTriggers, resolveSceneTriggers, entryTriggersForDisplay, sceneEntryMatches,
  type SceneEntry,
} from '../src/scenes'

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

const NOW = '2025-01-01T00:00:00.000Z'
let counter = 0
const makeId = (): string => `t${++counter}`
const entry = (patch: Partial<SceneEntry>): SceneEntry => ({
  id: makeId(),
  type: 'character',
  name: 'X',
  description: 'x',
  source: 'ai',
  createdAt: NOW,
  ...patch,
})

// ---- 1. categories --------------------------------------------------------
check('defaults tick every category', enabledSceneCategories(DEFAULT_SCENE_CATEGORIES).length === 4)
check('flat defaults off', DEFAULT_SCENE_CATEGORIES.flat === false)
check('triggers default off', DEFAULT_SCENE_CATEGORIES.triggers === false)
check(
  'unticking outfit removes only outfit',
  JSON.stringify(enabledSceneCategories({ ...DEFAULT_SCENE_CATEGORIES, outfit: false })) === '["character","location","object"]',
)
check('phrase reads naturally', sceneCategoryPhrase(['character', 'location']) === 'characters and locations')
check('single category phrase', sceneCategoryPhrase(['character']) === 'characters')

// ---- 2. the write path enforces categories --------------------------------
const unticked = mergeSceneLibraryEntries([], [
  { type: 'character', name: 'Yui', description: 'blonde, 1girl', parentName: null },
  { type: 'outfit', name: 'Yui red bra', description: 'red lace bra', parentName: null },
  { type: 'location', name: 'Dorm', description: 'small dorm room', parentName: null },
], makeId, { categories: { ...DEFAULT_SCENE_CATEGORIES, outfit: false } })
check('a clothing line is dropped when outfits are off', unticked.map((e) => e.name).join(',') === 'Yui,Dorm', unticked.map((e) => e.name).join(','))

// ---- 3. nesting -----------------------------------------------------------
check('nested line parses', (() => {
  const parsed = parseSceneLibraryLine('outfit | Yui > red bra | red lace bra')
  return parsed?.type === 'outfit' && parsed.name === 'red bra' && parsed.parentName === 'Yui'
})())
check('arrow separator parses', parseSceneLibraryLine('outfit | Yui → red bra | red lace bra')?.parentName === 'Yui')
check('a comma in a name is not a parent', (() => {
  const parsed = parseSceneLibraryLine('character | Yui, the alchemist | blonde')
  return parsed?.name === 'Yui, the alchemist' && parsed.parentName === null
})())
check('flat line still parses', parseSceneLibraryLine('character | Mira | tall, scarred')?.parentName === null)

const yui = entry({ type: 'character', name: 'Yui', description: 'blonde, 1girl' })
const nested = mergeSceneLibraryEntries([yui], [
  { type: 'outfit', name: 'red bra', description: 'red lace bra', parentName: 'Yui' },
], makeId, { categories: DEFAULT_SCENE_CATEGORIES })
check('a nested outfit gets its wearer as parent', nested[0]?.parentId === yui.id)
const orphan = mergeSceneLibraryEntries([], [
  { type: 'outfit', name: 'red bra', description: 'red lace bra', parentName: 'Nobody' },
], makeId, { categories: DEFAULT_SCENE_CATEGORIES })
check('an outfit with an unknown wearer is kept free-form', orphan.length === 1 && !orphan[0].parentId)

// Two characters may each own a "red bra"; a free-form duplicate is still skipped.
const ruby = entry({ type: 'character', name: 'Ruby', description: 'redhead' })
const twoBras = mergeSceneLibraryEntries([yui, ruby, nested[0]], [
  { type: 'outfit', name: 'red bra', description: 'red lace bra', parentName: 'Ruby' },
  { type: 'outfit', name: 'red bra', description: 'red lace bra', parentName: 'Yui' },
], makeId, { categories: DEFAULT_SCENE_CATEGORIES })
check('a second wearer may own the same outfit name', twoBras.length === 1 && twoBras[0].parentId === ruby.id, `${twoBras.length}`)
check('the same wearer + name is still a duplicate', mergeSceneLibraryEntries([yui, nested[0]], [
  { type: 'outfit', name: 'RED BRA', description: 'x', parentName: 'Yui' },
], makeId, { categories: DEFAULT_SCENE_CATEGORIES }).length === 0)

const bra = entry({ type: 'outfit', name: 'red bra', description: 'red lace bra', parentId: yui.id })
const other = entry({ type: 'location', name: 'Dorm', description: 'dorm room' })
const tree = sceneTree([other, bra, yui])
check('the tree hangs the outfit under the character', tree.roots.length === 2 && tree.roots.find((r) => r.entry.name === 'Yui')?.children.length === 1)
check('the tree keeps the original entries, not copies', tree.roots.find((r) => r.entry.name === 'Yui')?.entry === yui)
check('parents come before their children when ordered', (() => {
  const names = tree.ordered.map((e) => e.name)
  return names.indexOf('Yui') < names.indexOf('red bra')
})())

// ---- 4. smart triggers match message text, whole words only ---------------
check('a trigger fires on the word', sceneTriggerMatches('Yui walked in.', ['Yui']))
check('a trigger does not fire inside a longer word', !sceneTriggerMatches('Yuito waved.', ['Yui']))
check('case does not matter', sceneTriggerMatches('yui smiled', ['Yui']))
check('multi-word triggers match', sceneTriggerMatches('she wore her red bra', ['red bra']))
check('a regex character is literal', sceneTriggerMatches('costs $5', ['$5']) && !sceneTriggerMatches('costs 55', ['$5']))
check('empty triggers match nothing', !sceneTriggerMatches('anything', []))
check('no text matches nothing', !sceneTriggerMatches('', ['Yui']))
check('trigger list splits on commas and lines', parseSceneTriggers('Yui, Ruby\nKai').join('|') === 'Yui|Ruby|Kai')

// ---- 5. activation: trigger + nesting + categories ------------------------
const yuiT = entry({ type: 'character', name: 'Yui', description: 'blonde', triggers: ['Yui'] })
const rubyT = entry({ type: 'character', name: 'Ruby', description: 'redhead', triggers: ['Ruby'] })
const braT = entry({ type: 'outfit', name: 'red bra', description: 'red lace', parentId: yuiT.id })
const room = entry({ type: 'location', name: 'Dorm', description: 'dorm' })

const withTriggers = { ...DEFAULT_SCENE_CATEGORIES, triggers: true }
const yuiScene = activateSceneEntries({
  entries: [yuiT, rubyT, braT, room],
  categories: withTriggers,
  text: 'Yui sat on the bed.',
})
const yuiNames = yuiScene.visible.map((e) => e.name)
check('Yui is visible when mentioned', yuiNames.includes('Yui'))
check('an untriggered character is hidden', !yuiNames.includes('Ruby'))
check('a trigger-less place is always visible', yuiNames.includes('Dorm'))
check('a trigger-less outfit follows its visible wearer', yuiNames.includes('red bra'))
check('the hidden set names the hidden entry', [...yuiScene.hiddenIds].includes(rubyT.id))

const nobodyScene = activateSceneEntries({
  entries: [yuiT, rubyT, braT, room],
  categories: withTriggers,
  text: 'The room was empty.',
})
check('Yui and her outfit vanish when nobody is mentioned', !nobodyScene.visible.some((e) => e.name === 'Yui' || e.name === 'red bra'))
check('the trigger-less place survives', nobodyScene.visible.some((e) => e.name === 'Dorm'))

// A child's own trigger pulls its wearer in: you cannot show a bra alone.
const braOwn = entry({ type: 'outfit', name: 'red bra', description: 'red lace', parentId: yuiT.id, triggers: ['lingerie'] })
const pulled = activateSceneEntries({
  entries: [yuiT, braOwn],
  categories: withTriggers,
  text: 'She pulled out her lingerie.',
})
check('a firing outfit brings its wearer with it', pulled.visible.some((e) => e.name === 'Yui') && pulled.visible.some((e) => e.name === 'red bra'))

// Turning triggers off restores the always-on behaviour.
const offScene = activateSceneEntries({ entries: [yuiT, rubyT, braT], categories: DEFAULT_SCENE_CATEGORIES, text: '' })
check('triggers off shows everything', offScene.visible.length === 3 && offScene.hiddenIds.size === 0)

// Category ticks also filter what is sent.
const noOutfitList = activateSceneEntries({
  entries: [yuiT, bra],
  categories: { ...DEFAULT_SCENE_CATEGORIES, outfit: false },
  text: 'Yui',
})
check('an outfit is never sent when outfits are off', !noOutfitList.visible.some((e) => e.type === 'outfit'))

// A user-disabled entry is hidden even without triggers.
const disabled = entry({ type: 'character', name: 'Ghost', description: 'x', disabled: true })
check('a disabled entry is hidden', !activateSceneEntries({ entries: [disabled], categories: DEFAULT_SCENE_CATEGORIES, text: 'Ghost' }).visible.length)

// ---- 6. the prompt says which categories are allowed ----------------------
const allOn = buildSceneLibraryPrompt([yui, bra], [], false, { categories: DEFAULT_SCENE_CATEGORIES })
check('the prompt nests an outfit under its wearer', allOn.includes('outfit | Yui > red bra |'))
check('the prompt asks for outfits with a wearer', allOn.includes('outfit | Character > Outfit name |'))
check('the prompt lists only the ticked categories', (() => {
  const limited = buildSceneLibraryPrompt([yui, room], [], false, {
    categories: { ...DEFAULT_SCENE_CATEGORIES, outfit: false, object: false },
  })
  return limited.includes('Only add and update these categories: characters and locations.')
})())
check('the prompt names hidden entries by omission', (() => {
  const limited = buildSceneLibraryPrompt([yuiT, rubyT], [], false, {
    categories: withTriggers,
    hiddenIds: new Set([rubyT.id]),
  })
  return limited.includes('Yui') && !limited.includes('Ruby')
})())

const flatPrompt = buildSceneLibraryPrompt([yui, bra], [], false, { categories: { ...DEFAULT_SCENE_CATEGORIES, flat: true } })
check('flat mode does not advertise nesting', !flatPrompt.includes('Character > Outfit name'))
check('the prompt warns against outfit variants under triggers', (() => {
  const t = buildSceneLibraryPrompt([yuiT], [], false, { categories: withTriggers })
  return /never invent a variant of an existing outfit/i.test(t)
})())
check('an empty library with no caught prompts stays silent', buildSceneLibraryPrompt([], [], false) === '')
check('every category off sends nothing at all', (() => {
  const none = buildSceneLibraryPrompt([yui], [], false, {
    categories: { character: false, outfit: false, location: false, object: false },
  })
  return none === ''
})())
check('every category off still tells the model not to add, when prompts were caught', (() => {
  const none = buildSceneLibraryPrompt([yui], ['a caught prompt'], false, {
    categories: { character: false, outfit: false, location: false, object: false },
  })
  return /No categories are enabled/i.test(none) && !none.includes('- character | Yui')
})())

// ---- 7. legacy data keeps working ----------------------------------------
const legacy: SceneEntry[] = [
  { id: 'a', type: 'character', name: 'Old Mira', description: 'tall', source: 'ai', createdAt: NOW },
  { id: 'b', type: 'clothing' as never, name: 'Old Cape', description: 'cape', source: 'user', createdAt: NOW },
]
check('legacy entries parse into a tree', sceneTree(legacy).ordered.length === 2 && sceneTree(legacy).roots.length === 2)
check('an out-of-category legacy entry is still shown in the panel tree', sceneTree(legacy).ordered.some((e) => e.name === 'Old Cape'))
check('legacy duplicates stay deduped on merge', mergeSceneLibraryEntries(
  [{ id: 'x', type: 'location', name: 'Mill', description: 'old', source: 'ai', createdAt: NOW }],
  [{ type: 'location', name: 'MILL', description: 'new', parentName: null }],
  makeId, { categories: DEFAULT_SCENE_CATEGORIES },
).length === 0)
check('sceneKey is unchanged for legacy names', sceneKey('  "Kyo ko_sakura"  ') === 'kyo ko sakura')

// ---- 8. no crash on malformed input --------------------------------------
const junk = parseSceneLibraryLines('not a line\n\n| | |\noutfit | Yui > red bra | red\n')
check('junk lines are skipped', junk.length === 1 && junk[0].name === 'red bra')
// An outfit whose wearer has been deleted is still shown, never dropped.
check('an outfit with a missing parent is kept free-form', activateSceneEntries({
  entries: [{ id: 'z', type: 'outfit', name: 'lost', description: 'd', source: 'ai', createdAt: NOW, parentId: 'gone' }],
  categories: DEFAULT_SCENE_CATEGORIES,
  text: '',
}).visible.length === 1)

// ---- 9. names become triggers, visibly and editably -----------------------
check('full name plus parts', sceneNameTriggers('Kotegawa Yui').join('|') === 'Kotegawa Yui|Kotegawa|Yui')
check('case-insensitive duplicates are dropped', sceneNameTriggers('Yui yui').join('|') === 'Yui yui|Yui')
check('a one-word name is not repeated', sceneNameTriggers('Yui').join('|') === 'Yui')
check('punctuation is not a part', sceneNameTriggers('Kotegawa, "Yui"').join('|') === 'Kotegawa, "Yui"|Kotegawa|Yui')
check('single letters are skipped', sceneNameTriggers('A Yui').join('|') === 'A Yui|Yui')
check('an empty name yields nothing', sceneNameTriggers('   ').length === 0)
check('stored triggers win over the name', resolveSceneTriggers({ ...yui, triggers: ['Kotegawa'] }).join() === 'Kotegawa')
check('an explicitly emptied list stays empty', resolveSceneTriggers({ ...yui, triggers: [] }).length === 0)
check('a character with no field derives its name', resolveSceneTriggers({ ...yui, triggers: undefined }).join('|') === 'Yui')
check('a location never derives a trigger', resolveSceneTriggers({ ...room, triggers: undefined }).length === 0)
check('the box shows the matcher list', entryTriggersForDisplay({ ...yui, triggers: undefined }).join('|') === entryTriggersForDisplay({ ...yui }).join('|'))

// A name-derived trigger fires in the message text.
const named = activateSceneEntries({
  entries: [{ ...yuiT, triggers: undefined }, rubyT, braT, room],
  categories: withTriggers,
  text: 'Yui smiled at the window.',
})
check('a name-derived trigger fires', named.visible.some((e) => e.name === 'Yui'))
check('another untriggered character stays hidden', !named.visible.some((e) => e.name === 'Ruby'))
check('a cleared trigger list means always on', activateSceneEntries({
  entries: [{ ...yuiT, triggers: [] }],
  categories: withTriggers,
  text: 'nobody here',
}).visible.some((e) => e.name === 'Yui'))

// New library entries carry their name keys.
check('a new character is born with name triggers', (() => {
  const added = mergeSceneLibraryEntries([], [
    { type: 'character', name: 'Kotegawa Yui', description: 'brown eyes', parentName: null },
  ], makeId, { categories: DEFAULT_SCENE_CATEGORIES })
  return added[0]?.triggers?.join('|') === 'Kotegawa Yui|Kotegawa|Yui'
})())
check('a new outfit has no name triggers', (() => {
  const added = mergeSceneLibraryEntries([], [
    { type: 'outfit', name: 'Yui red bra', description: 'red', parentName: null },
  ], makeId, { categories: DEFAULT_SCENE_CATEGORIES })
  return added[0]?.triggers === undefined
})())

// ---- 10. search -----------------------------------------------------------
check('search finds a name', sceneEntryMatches(yui, 'yui'))
check('search finds wording', sceneEntryMatches({ ...yui, description: 'long black hair' }, 'black hair'))
check('search finds a trigger', sceneEntryMatches({ ...yui, triggers: ['Kotegawa'] }, 'kotegawa'))
check('search needs every word', !sceneEntryMatches({ ...yui, description: 'short' }, 'long hair'))
check('an empty search matches everything', sceneEntryMatches(yui, '  '))

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log(`\nall ${passed} scene-v2 checks passed`)
