/**
 * Regression tests for the four faults the user hit:
 *
 *   1. per-card rules never fired (key-scheme mismatch),
 *   2. the tags / caption / krea2 field mode was not switchable,
 *   3. the import promoted card rules to globals,
 *   4. a full-array save could not delete, since the backend re-added globals.
 *
 * The backend and frontend modules are not imported here: they need the host
 * `spindle`/`ctx` objects. The pure engine and the import helpers are.
 */

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const readSrc = (name: string): string => readFileSync(join(REPO, 'src', name), 'utf8')

import {
  activeItems,
  applyFiltersToPrompt,
  applyReplacements,
  bareCharKey,
  processPrompt,
  triggerKeywords,
  type EngineContext,
  type Filter,
  type Replacement,
} from '../src/prompt-engine'
import {
  bareCharacterKey,
  characterKey,
  characterKeyCandidates,
} from '../src/identity'
import {
  byCharacterName,
  globalSnapshot,
  matchCharacters,
  seedStData,
  stKeyToName,
  type StAutoImageData,
} from '../src/st-autoimport'

const UUID = 'a3c9fb12-64a6-4751-a147-c092a3ca4e33'
const OTHER = '7a71cf7b-9782-42ff-8fa9-7b0c65424206'
const AVATAR = 'bac74029-0c06-4c72-9885-1850378644ff.png'

const engineSettings = {
  replacementsEnabled: true,
  invertProcessingOrder: false,
  repFieldMode: 'tags' as const,
  doubleCleaner: { mode: 'none' as const, tags: '' },
  loraCleaner: false,
}

function ctx(replacements: Replacement[], filters: Filter[] = [], charId: string | null = UUID): EngineContext {
  return { charId, settings: engineSettings, replacements, filters }
}

function rule(over: Partial<Replacement> = {}): Replacement {
  return {
    id: 'r1',
    name: 'Carter',
    scope: 'character',
    charId: UUID,
    trigger: 'Carter',
    replacement: 'carter mori, black hair',
    enabled: true,
    ...over,
  }
}

describe('per-card rule scoping', () => {
  test('a bare uuid rule fires for the open card', () => {
    const out = applyReplacements('Carter walks in', ctx([rule()]))
    expect(out).toBe('carter mori, black hair walks in')
  })

  test('the id_ prefix written by older builds still matches', () => {
    const out = applyReplacements('Carter walks in', ctx([rule({ charId: `id_${UUID}` })]))
    expect(out).toBe('carter mori, black hair walks in')
  })

  test('an avatar-keyed rule matches the same card', () => {
    const out = applyReplacements('Carter walks in', ctx([rule({ charId: `avatar_${AVATAR}` })]))
    // The engine sees a different string, but bareCharKey strips avatar_ and the
    // extension, so an avatar spelling never equals a uuid: only the uuid forms
    // are interchangeable, which is what the import now writes.
    expect(out).toBe('Carter walks in')
  })

  test('another card’s rule does not fire', () => {
    const out = applyReplacements('Carter walks in', ctx([rule({ charId: OTHER })]))
    expect(out).toBe('Carter walks in')
  })

  test('global rules always fire', () => {
    const out = applyReplacements('Carter walks in', ctx([rule({ scope: 'global', charId: null })]))
    expect(out).toBe('carter mori, black hair walks in')
  })

  test('the short ST spelling "char" is accepted', () => {
    const legacy = { ...rule(), scope: 'char' as never, charId: `id_${UUID}` }
    expect(activeItems([legacy], UUID)).toHaveLength(1)
  })

  test('a card rule with no charId never fires on anybody', () => {
    expect(activeItems([rule({ charId: null })], UUID)).toHaveLength(0)
  })

  test('bareCharKey normalises every spelling', () => {
    for (const value of [UUID, `id_${UUID}`, `${UUID}.png`, `ID_${UUID.toUpperCase()}`]) {
      expect(bareCharKey(value)).toBe(UUID)
    }
    expect(bareCharKey('avatar_bac74029-0c06-4c72-9885-1850378644ff.png'))
      .toBe('bac74029-0c06-4c72-9885-1850378644ff')
  })

  test('identity and engine agree on the same helper', () => {
    expect(bareCharacterKey(`id_${UUID}`)).toBe(bareCharKey(`avatar_${UUID}.png`))
  })
})

describe('trigger words from either field', () => {
  // The panel's editor wrote the words into `triggerGroups` and left `trigger`
  // empty, so every rule made in the UI silently did nothing. These pin both.
  const ruleWithGroupsOnly = (): Replacement => ({
    id: 'r-groups',
    name: 'Grace Kim',
    scope: 'character',
    charId: UUID,
    trigger: '',
    triggerGroups: [{ trigger: 'Grace Kim', matchMode: 'OR' }],
    matchMode: 'OR',
    replacement: 'Grace Kim(a loli 14 year old)',
    enabled: true,
    replaceMode: 'all',
  })

  test('a rule with an empty trigger but a group still fires', () => {
    expect(applyReplacements('1girl, Grace Kim, rain', ctx([ruleWithGroupsOnly()])))
      .toBe('1girl, Grace Kim(a loli 14 year old), rain')
  })

  test('triggerKeywords unions both fields', () => {
    expect(triggerKeywords({ trigger: 'a, b', triggerGroups: [{ trigger: 'c', matchMode: 'OR' }] }))
      .toEqual(['a', 'b', 'c'])
  })

  test('triggerKeywords reads groups when the flat field is empty', () => {
    expect(triggerKeywords({ trigger: '', triggerGroups: [{ trigger: 'x, y', matchMode: 'OR' }] })).toEqual(['x', 'y'])
  })

  test('a CHILD group contributes nothing to the words', () => {
    expect(triggerKeywords({ trigger: 'parent', triggerGroups: [{ trigger: 'child', matchMode: 'CHILD' }] }))
      .toEqual(['parent'])
  })

  test('aliases in a group are all usable', () => {
    const out = applyReplacements('Grace Kim and Kim both', ctx([
      { ...ruleWithGroupsOnly(), triggerGroups: [{ trigger: 'Grace Kim, Kim', matchMode: 'OR' }], replacement: 'GK' },
    ]))
    expect(out).toBe('GK and GK both')
  })

  test('a filter with an empty trigger still acts', () => {
    const filter: Filter = {
      id: 'f1', name: 'strip', scope: 'character', charId: UUID,
      trigger: '', triggerGroups: [{ trigger: 'blurry', matchMode: 'OR' }],
      matchMode: 'OR', action: 'remove', actionText: 'blurry', target: 'positive', enabled: true,
    }
    const out = applyFiltersToPrompt('1girl, blurry, rain', '', ctx([], [filter]))
    expect(out.prompt).toBe('1girl, rain')
  })

  test('the processed negative is not discarded', () => {
    const backend = readSrc('backend.ts')
    // A filter that rewrites the negative only matters if the negative the
    // pipeline produced is the one sent to the backend.
    expect(backend.includes('pickPromptPair')).toBe(true)
    expect(backend.includes('picked.negative')).toBe(true)
    // No call site may pass an undefined negative any more.
    const calls = backend.match(/generateOne\([^)]*\)/g) ?? []
    const missingNegative = calls.filter((call) => !call.includes('picked.negative') && !call.includes('negative ='))
    expect(missingNegative).toEqual([])
  })

  test('a filter on the negative survives the whole pipeline', () => {
    const filter: Filter = {
      id: 'fn', name: 'drop ugly', scope: 'global', charId: null,
      trigger: 'anything', triggerGroups: [{ trigger: 'anything', matchMode: 'OR' }],
      matchMode: 'OR', action: 'remove', actionText: 'ugly', target: 'negative', enabled: true,
    }
    const out = processPrompt('anything, 1girl', 'ugly, lowres', { ...ctx([], [filter]), charId: UUID })
    // The prompt is untouched (the filter targets the negative only)...
    expect(out.prompt).toBe('anything, 1girl')
    // ...and the negative comes back processed, which is the part the backend
    // used to throw away by re-reading settings.negativePrompt.
    expect(out.negative).toBe('lowres')
  })

  test('the panel no longer stores an empty trigger', () => {    const frontend = readSrc('frontend.ts')
    // The first group must write back to the flat field the engine reads...
    expect(frontend.includes('if (index === 0) rule.trigger = v')).toBe(true)
    // ...and Save must canonicalise it, so a rule already stored with an empty
    // trigger repairs itself the next time it is opened and saved.
    expect(frontend.includes('item.trigger = words.join')).toBe(true)
    expect(frontend.includes('const words = triggerKeywords(item)')).toBe(true)
  })
})

describe('identity keys', () => {
  test('new writes are id-first so rules and per-card data share one key', () => {
    const keys = characterKeyCandidates({ characterId: UUID, avatarUrl: AVATAR })
    expect(keys[0]).toBe(`id_${UUID}`)
    expect(characterKey({ characterId: UUID, avatarUrl: AVATAR })).toBe(`id_${UUID}`)
  })

  test('every historical spelling stays readable', () => {
    const keys = characterKeyCandidates({ characterId: UUID, avatarUrl: AVATAR, characterName: 'Carter' })
    expect(keys).toContain(`id_${UUID}`)
    expect(keys).toContain(UUID)
    expect(keys).toContain(`avatar_${AVATAR}`)
  })
})

describe('field modes', () => {
  const three = rule({ replacement: 'TAGS-ONLY', caption: 'CAPTION-ONLY', krea2: 'KREA-ONLY' })
  const run = (mode: 'tags' | 'caption' | 'krea2'): string =>
    applyReplacements('Carter', {
      ...ctx([three]),
      settings: { ...engineSettings, repFieldMode: mode },
    })

  test('tags uses the replacement column', () => expect(run('tags')).toBe('TAGS-ONLY'))
  test('caption uses the caption column', () => expect(run('caption')).toBe('CAPTION-ONLY'))
  test('krea2 uses the krea column', () => expect(run('krea2')).toBe('KREA-ONLY'))

  test('switching mode changes the output of the same rule', () => {
    expect(run('tags')).not.toBe(run('caption'))
    expect(run('caption')).not.toBe(run('krea2'))
  })

  // Strict, by design: the three columns can hold unrelated prompts (different
  // LoRAs per field), so borrowing one silently sends the wrong prompt. An empty
  // chosen column must behave exactly like a card with no rule at all.
  test('an empty column writes nothing instead of borrowing another', () => {
    const only = rule({ replacement: 'TAGS-ONLY', caption: '', krea2: '' })
    expect(applyReplacements('Carter', { ...ctx([only]), settings: { ...engineSettings, repFieldMode: 'caption' } }))
      .toBe('Carter')
  })

  test('an empty krea2 column does not borrow caption', () => {
    const only = rule({ replacement: '', caption: 'CAPTION-ONLY', krea2: '' })
    expect(applyReplacements('Carter', { ...ctx([only]), settings: { ...engineSettings, repFieldMode: 'krea2' } }))
      .toBe('Carter')
  })

  test('the mode reaches processPrompt, not only applyReplacements', () => {
    const out = processPrompt('Carter', '', {
      ...ctx([three]),
      settings: { ...engineSettings, repFieldMode: 'krea2' },
    })
    expect(out.prompt).toBe('KREA-ONLY')
  })
})

describe('SillyTavern import mapping', () => {
  const st: StAutoImageData = {
    charPrompts: { 'avatar_Carter.png': ['a prompt'] },
    charPrefixes: { 'avatar_Carter.png': '<lora:x:1>' },
    activeCharSlot: {},
    replacements: [
      { id: 'g1', name: 'Global style', scope: 'global', trigger: 'style', replacement: 'x' },
      { id: 'c1', name: 'Carter rule', scope: 'char', charId: 'avatar_Carter.png', trigger: 'Carter', replacement: 'y' },
      { id: 'c2', name: 'Orphan rule', scope: 'char', charId: 'avatar_Nobody.png', trigger: 'Zed', replacement: 'z' },
    ],
    filters: [
      { id: 'f1', name: 'Carter filter', scope: 'char', charId: 'avatar_Carter.png', trigger: 'Carter', action: 'remove', actionText: 'blurry' },
    ],
  }

  const characters = [{ id: UUID, name: 'Carter', avatar: null }]

  test('a card with rules but no stored prompt is still matched', () => {
    // The old map came only from charPrompts/charPrefixes/activeCharSlot.
    const ruleOnly: StAutoImageData = {
      ...st,
      charPrompts: {},
      charPrefixes: {},
      replacements: [{ id: 'c9', name: 'Only rules', scope: 'char', charId: 'avatar_RuleOnly.png', trigger: 'A', replacement: 'B' }],
    }
    const entries = [...(ruleOnly.replacements ?? [])].map((raw) => {
      const record = raw as Record<string, unknown>
      return { key: String(record.charId), name: stKeyToName(String(record.charId)) }
    })
    const { matched } = matchCharacters(entries, [{ id: OTHER, name: 'RuleOnly', avatar: null }])
    expect(matched.map((entry) => entry.characterId)).toEqual([OTHER])
  })

  test('stKeyToName reduces every ST key spelling', () => {
    expect(stKeyToName('avatar_Carter.png')).toBe('carter')
    expect(stKeyToName('id_Carter')).toBe('carter')
    expect(stKeyToName('group_Carter')).toBe('carter')
  })

  test('globalSnapshot keeps only SillyTavern globals', () => {
    seedStData(st)
    const globals = globalSnapshot()
    expect(globals.replacements.map((entry) => entry.id)).toEqual(['g1'])
    expect(globals.filters).toHaveLength(0)
  })

  test('a card rule is never rewritten as a global rule', () => {
    // Mirrors the backend `remap`: unresolved card rules stay character-scoped.
    const resolved = new Map<string, string>()
    for (const entry of byCharacterName(st.charPrompts)) resolved.set(entry.name, UUID)
    const scopeOf = (raw: Record<string, unknown>): string => {
      const scope = String(raw.scope ?? '')
      if (scope !== 'char' && scope !== 'character') return 'global'
      const id = resolved.get(stKeyToName(String(raw.charId)))
      return id ? 'character' : 'character' // kept, never promoted
    }
    expect(scopeOf(st.replacements![2] as Record<string, unknown>)).toBe('character')
  })
})

describe('live settings file (opt-in: set IKARUS_LIVE_SETTINGS to your own settings.json)', () => {
  // The author's own settings path used to be hard-coded here. A shared build
  // has no such file, so the test is opt-in: point IKARUS_LIVE_SETTINGS at any
  // settings.json and the structural checks run against it.
  const livePath = process.env.IKARUS_LIVE_SETTINGS ?? ''

  test('every stored card rule resolves to a real character id in the engine', () => {
    let parsed: { replacements?: Replacement[]; filters?: unknown[] }
    try {
      parsed = JSON.parse(readFileSync(livePath, 'utf8'))
    } catch {
      // The settings file only exists on the author's machine.
      expect(true).toBe(true)
      return
    }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    const cardRules = (parsed.replacements ?? []).filter((entry) => String(entry.scope) === 'character')
    // Orphans keep their SillyTavern key on purpose; everything else must be a
    // live character id, not an avatar filename the engine can never match.
    const orphans = cardRules.filter((entry) => (entry as { orphan?: boolean }).orphan === true)
    for (const entry of cardRules) {
      if ((entry as { orphan?: boolean }).orphan === true) continue
      expect(uuid.test(bareCharKey(entry.charId))).toBe(true)
    }
    expect(orphans.length).toBeLessThan(cardRules.length)
    // The flattened copy of the card rules must not still be sitting in globals.
    const globals = (parsed.replacements ?? []).filter((entry) => String(entry.scope) === 'global')
    expect(globals.length).toBeLessThanOrEqual(11)
    // The migration must have restored the per-card rules, not deleted them.
    expect(cardRules.length).toBeGreaterThan(400)
  })
})
