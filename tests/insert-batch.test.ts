/**
 * "Replace all images at once" — the scroll-preserving option.
 *
 * Progressive injection writes the message after every image. Each write makes
 * the host re-render the bubble, and that re-render scrolls to the end of the
 * message, so a reader is yanked away mid-paragraph. This option batches the
 * writes into one at the end.
 *
 * What these checks pin:
 *  - the setting exists, defaults to off, and is typed
 *  - the per-image flush is skipped only when the option is on
 *  - the single end-of-run flush still happens either way, so nothing is lost
 *  - the panel exposes a real checkbox that saves the setting
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')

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

// ---- 1. the setting -----------------------------------------------------
{
  check('the setting is declared on Settings', /insertAllAtOnce: boolean/.test(settings))
  check('it defaults to off', /insertAllAtOnce: false/.test(settings))
  check('the default keeps live per-image insertion', /insertAllAtOnce: false/.test(settings))
}

// ---- 2. the write path --------------------------------------------------
{
  // The per-image flush must be guarded, the final flush must not be.
  check(
    'the per-image flush is skipped when batching',
    /if \(!settings\.insertAllAtOnce\) await persistNow\(\)/.test(backend),
  )
  const guarded = backend.match(/if \(!settings\.insertAllAtOnce\) await persistNow\(\)/g) ?? []
  check('exactly one per-image flush is guarded', guarded.length === 1, `${guarded.length} guard(s)`)

  // The end-of-run flush has to remain unconditional, or a batched run would
  // write nothing at all.
  check(
    'the end-of-run flush is unconditional',
    /if \(persist && out !== text\) await persistNow\(\)/.test(backend),
  )
  check('the autoClean flush is unconditional', /await persistNow\(\)\s*\n\s*\}\s*\n\s*\}\s*\n\s*\n\s*return \{ generated, failed \}/.test(backend))
}

// ---- 3. the panel control ----------------------------------------------
{
  check('the panel renders a checkbox for it', /toggleRow\('Replace all images at once'/.test(frontend))
  check('the checkbox writes the setting', /save\(\{ insertAllAtOnce: v \}\)/.test(frontend))
  check('the checkbox is a real boolean control', /s\(\)\.insertAllAtOnce, \(v\) =>/.test(frontend))
  check(
    'the hint explains the trade-off either way',
    /Images appear together when the message is finished/.test(frontend) &&
      /Images appear one by one as each finishes/.test(frontend),
  )
  check(
    'the hint names the real cause, not a guess',
    /re-render the message, which can scroll you to its end/.test(frontend),
  )
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
