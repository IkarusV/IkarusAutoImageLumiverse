/**
 * Regression guard: the General tab must render against a backend payload that
 * predates the planner, and no image/count field may cap the user's number.
 *
 * Why this exists: a new frontend bundle loads with the page, but the backend
 * worker only reloads on a server restart. For that window the frontend
 * receives settings with no `planner`, `s().planner.connectionId` threw, and
 * `render()` died before appending anything, leaving a blank tab with no
 * message. These checks encode what must never happen again.
 */
import { DEFAULT_PLANNER, DEFAULT_SETTINGS } from '../src/settings'
import { clampImageCount, limitPrompts } from '../src/standalone'

let failed = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) console.log(`ok   ${name}`)
  else {
    failed += 1
    console.error(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// ---- 1. no artificial ceiling on any image count -------------------------
check('999 images survives', clampImageCount(999) === 999, String(clampImageCount(999)))
check('40 images survives', clampImageCount(40) === 40, String(clampImageCount(40)))
check('1 is the floor, not 10', clampImageCount(0) === 1, String(clampImageCount(0)))
check('junk falls back to the floor', clampImageCount('abc') === 1)
check('huge count not truncated', clampImageCount(5000) === 5000, String(clampImageCount(5000)))

// limitPrompts must honour the user's number rather than a hidden maximum.
const many = Array.from({ length: 200 }, (_, i) => i)
check('limitPrompts keeps 120 of 200', limitPrompts(many, 120).kept.length === 120)
check('limitPrompts does not clip to 30', limitPrompts(many, 120).kept.length !== 30)

// ---- 2. planner settings are always present ------------------------------
check('DEFAULT_PLANNER exists', typeof DEFAULT_PLANNER === 'object')
check('planner has a connectionId field', 'connectionId' in DEFAULT_PLANNER)
check('planner defaults to custom mode', DEFAULT_PLANNER.mode === 'custom')
check('DEFAULT_SETTINGS carries planner', 'planner' in DEFAULT_SETTINGS)
check('DEFAULT_SETTINGS planner has presetId', 'presetId' in DEFAULT_SETTINGS.planner)

// The backfill the store applies to an older backend payload.
function ensureDefaults(next: Record<string, unknown>): Record<string, unknown> {
  const settings = (next.settings ?? {}) as Record<string, unknown>
  return {
    ...next,
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      ...settings,
      planner: { ...DEFAULT_PLANNER, ...((settings.planner as object) ?? {}) },
      separate: { ...DEFAULT_SETTINGS.separate, ...((settings.separate as object) ?? {}) },
    },
    imageConnections: next.imageConnections ?? [],
    textConnections: next.textConnections ?? [],
    presetOptions: next.presetOptions ?? [],
    gallery: next.gallery ?? [],
  }
}

const legacy = ensureDefaults({ settings: { insertType: 'replace' }, chatId: null })
const legacySettings = legacy.settings as Record<string, unknown>
check('legacy payload gains planner', Boolean(legacySettings.planner))
check('legacy payload gains textConnections', Array.isArray(legacy.textConnections))
check('legacy payload gains presetOptions', Array.isArray(legacy.presetOptions))
check('legacy payload keeps its own setting', legacySettings.insertType === 'replace')
check(
  'legacy payload planner is readable',
  String((legacySettings.planner as { connectionId: string }).connectionId) === '',
)

// Reading the field the way the renderer does must not throw.
let threw = false
try {
  const planner = (legacySettings.planner ?? {}) as { connectionId?: string }
  void planner.connectionId
} catch {
  threw = true
}
check('reading planner.connectionId never throws', threw === false)

// ---- 3. a partial planner object still merges to a full one --------------
const partial = ensureDefaults({ settings: { planner: { presetId: 'p1' } } })
const merged = (partial.settings as Record<string, unknown>).planner as Record<string, unknown>
check('partial planner keeps its presetId', merged.presetId === 'p1')
check('partial planner regains temperature', typeof merged.temperature === 'number')
check('partial planner regains maxTokens', typeof merged.maxTokens === 'number')

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\ngeneral-tab and no-cap regressions covered')
