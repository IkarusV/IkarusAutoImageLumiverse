/**
 * Standalone auto must fire on the same signals as `together` mode, and the
 * gallery viewer must walk the story forwards in time.
 *
 * Two bugs, both pinned here:
 *
 * 1. AUTO NEVER FIRED. `standaloneAutoEnabled()` required
 *    `settings.standalone.enabled` AND `autoGenerate`, but `enabled` has no
 *    control anywhere in the UI and defaults to false — so the Auto checkbox
 *    could be ticked forever and the gate still refused. Together mode worked
 *    because it only checks its own settings.
 *
 * 2. ARROWS WENT BACKWARDS. The gallery is stored newest-first, but the viewer
 *    walked the array directly, so `‹` moved toward newer images and `›` toward
 *    older ones. `›` must mean "one step forward in the story".
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const viewer = readFileSync(join(REPO, 'src', 'viewer.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')
const gallery = readFileSync(join(REPO, 'src', 'gallery.ts'), 'utf8')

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

// ---- 1. the auto gate no longer depends on a dead flag ------------------
{
  const gateStart = backend.indexOf('function standaloneAutoEnabled')
  const gate = backend.slice(Math.max(0, gateStart - 700), gateStart + 400)
  check('the gate exists', gateStart > 0)
  check('it checks autoGenerate', /standalone\?\.autoGenerate/.test(gate))
  check('it does NOT require the unused enabled flag', !/standalone\?\.enabled/.test(gate))
  check(
    'the reason is documented',
    /no control anywhere in the UI/.test(gate) || /always false/.test(gate),
  )
  // `enabled` must still exist in the type (other code reads it) but must not gate.
  check('standalone.enabled still exists as a field', /enabled: boolean/.test(settings))
}

// ---- 2. the trigger matches together mode -------------------------------
{
  const edited = backend.slice(backend.indexOf("spindle.on('MESSAGE_EDITED'"), backend.indexOf("spindle.on('GENERATION_STOPPED'"))
  check('MESSAGE_EDITED drives together mode', /considerAutoScan/.test(edited))
  check('MESSAGE_EDITED drives standalone', /considerAutoStandalone/.test(edited))
  check('GENERATION_ENDED drives together mode', /GENERATION_ENDED[\s\S]{0,400}?considerAutoScan/.test(edited))
  check('GENERATION_ENDED drives standalone', /GENERATION_ENDED[\s\S]{0,400}?considerAutoStandalone/.test(edited))
}

// ---- 3. the gallery is newest-first -------------------------------------
//
// Ordering is covered in detail by tests/gallery-order.test.ts; the only thing
// asserted here is the storage convention the two tests share.
{
  check('storage prepends new entries', /return \[next, \.\.\.entries\]/.test(gallery))
}

// ---- 4. arrow direction is pinned in tests/gallery-order.test.ts ---------
// (Left/right mapping moved there once the list order was settled: newest-first
// display is deliberate, only the arrows were wrong.)

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
