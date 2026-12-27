/**
 * The planner's max-token budget must not be capped by the extension.
 *
 * The panel showed "Max tokens" with a hard 32000 ceiling and the value was
 * clamped again on save, so a user who wanted more could not enter it — the
 * field silently snapped back. Which limit applies is the connection's and the
 * model's business, not ours.
 *
 * Pinned here:
 *  - `clampPlannerSettings` applies no upper bound
 *  - a zero/empty budget is omitted from the request instead of sent as 0
 *  - a large budget survives a round trip unchanged
 *  - the panel's input has no max attribute
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clampPlannerSettings, plannerParameters } from '../src/planner'

const REPO = join(import.meta.dir, '..')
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

// ---- 1. the clamp has no ceiling ----------------------------------------
{
  const huge = 500_000
  const got = clampPlannerSettings({ maxTokens: huge }).maxTokens
  check('a large budget is preserved', got === huge, `${got}`)

  const million = 1_000_000
  check('a million tokens is preserved', clampPlannerSettings({ maxTokens: million }).maxTokens === million)

  // The old cap would have turned these into 32000.
  check('32000 is no longer the ceiling', clampPlannerSettings({ maxTokens: 40000 }).maxTokens === 40000)
}

// ---- 2. degenerate input is still sane ----------------------------------
{
  check('negative becomes 0', clampPlannerSettings({ maxTokens: -5 }).maxTokens === 0)
  check('NaN falls back to 0', clampPlannerSettings({ maxTokens: Number.NaN }).maxTokens === 0)
  check('undefined falls back to 0', clampPlannerSettings({}).maxTokens === 0)
  check('empty budget is 0, not a cap', clampPlannerSettings({ maxTokens: 0 }).maxTokens === 0)
}

// ---- 3. what actually goes over the wire --------------------------------
{
  const zero = plannerParameters({ connectionId: '', model: '', presetId: '', mode: 'custom', temperature: 0.7, maxTokens: 0 })
  check('a zero budget is omitted entirely', !('max_tokens' in zero), JSON.stringify(zero))

  const big = plannerParameters({
    connectionId: '', model: '', presetId: '', mode: 'custom', temperature: 0.7, maxTokens: 200_000,
  })
  check('a large budget is sent as-is', big.max_tokens === 200_000, String(big.max_tokens))
  check('temperature is unaffected', big.temperature === 0.7)
}

// ---- 4. the panel control has no max ------------------------------------
{
  const line = frontend.split('\n').find((text) => text.includes("'Max tokens'")) ?? ''
  check('the Max tokens field exists', line.length > 0)
  check('the old 32000 ceiling is gone from the panel', !/32000|32_000/.test(frontend))
  check('no max argument is passed to numberInput', /numberInput\(s\(\)\.planner\.maxTokens,[\s\S]{0,120}?\}\), 0\)/.test(frontend))
  check('the hint explains 0 means the connection default', /connection's own limit/.test(frontend))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)