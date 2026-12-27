/**
 * SillyTavern snapshot data is EXPLICIT-ONLY (changed 2026-12-16).
 *
 * It used to load by itself on every chat open / chat switch (`autoLoadStData`),
 * which silently wrote the embedded SillyTavern snapshot back over edits made in
 * Lumiverse: a cleared prefix or a changed prompt reappeared without anyone
 * asking. The user asked for it to become buttons only: one per card (character
 * tab) and one to restore everything (Rule tools), with the code kept for
 * emergencies.
 *
 * Pinned here:
 *  - nothing calls the ST snapshot loader automatically (no autoLoadStData call)
 *  - the loader is a function the user triggers (importStDataForCard), behind a
 *    confirmation modal
 *  - a "restore everything" button exists in Rule tools and sends `st_import`
 *  - the per-card button exists on the character tab
 *  - the snapshot helpers (characterSnapshot / embedded data / st_import) are
 *    still in the code, so a future restore is possible
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const stAuto = readFileSync(join(REPO, 'src', 'st-autoimport.ts'), 'utf8')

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

// ---- 1. no automatic call sites remain ----------------------------------
{
  check('autoLoadStData is gone from the frontend', !/autoLoadStData\s*\(/.test(frontend))
  check('the auto-load dedupe set is gone', !/stAutoLoadDone/.test(frontend))
  check('the chat-open path does not load ST data', !/void autoLoadStData/.test(frontend))
  // `prime()` and `watchActiveChat()` used to call it; neither may call ST import now.
  const primeStart = frontend.indexOf('async function prime()')
  const prime = frontend.slice(primeStart, frontend.indexOf('\n  /**', primeStart + 200))
  check('prime() does not call the ST import', !/importStDataForCard\s*\(|autoLoadStData\s*\(/.test(prime))
  const watchStart = frontend.indexOf('function watchActiveChat()')
  const watch = frontend.slice(watchStart, frontend.indexOf('\n  let chatWatchCleanup', watchStart))
  check('watchActiveChat() does not call the ST import', !/importStDataForCard\s*\(|autoLoadStData\s*\(/.test(watch))
  const switchStart = frontend.indexOf("ctx.events.on('CHAT_SWITCHED'")
  const switchBlock = frontend.slice(switchStart, switchStart + 3000)
  check('CHAT_SWITCHED does not call the ST import', !/importStDataForCard\s*\(|autoLoadStData\s*\(/.test(switchBlock))
}

// ---- 2. the explicit per-card import --------------------------------------
{
  check('there is a per-card import function', /async function importStDataForCard\(/.test(frontend))
  check(
    'the per-card import reads the snapshot and writes the card prefix',
    /importStDataForCard[\s\S]{0,2500}?characterSnapshot\(state\.charName\)[\s\S]{0,2500}?charPrefixes = perCardPatch/.test(frontend),
  )
  check(
    'the per-card button exists on the character tab',
    /Import SillyTavern data for this card/.test(frontend),
  )
  check(
    'the per-card import asks for confirmation first',
    /Import SillyTavern data for this card[\s\S]{0,700}?confirmModal\(/.test(frontend),
  )
  check(
    'the confirm modal has a Cancel path',
    /function confirmModal[\s\S]{0,900}?Cancel/.test(frontend),
  )
}

// ---- 3. the restore-everything button --------------------------------------
{
  check('there is a restore-everything button in Rule tools', /Restore everything from SillyTavern/.test(frontend))
  check(
    'the restore-everything button sends st_import',
    /Restore everything from SillyTavern[\s\S]{0,2600}?type: 'st_import'/.test(frontend),
  )
  check('the restore-everything button asks first', /Restore everything from SillyTavern[\s\S]{0,600}?confirmModal\(/.test(frontend))
  check('the backend still handles st_import', /if \(type === 'st_import'\)/.test(backend))
}

// ---- 4. the snapshot code is kept for emergencies ---------------------------
{
  check('characterSnapshot is still exported', /export function characterSnapshot\(/.test(stAuto))
  check('embedded data loader is still exported', /export async function loadEmbeddedData\(/.test(stAuto))
  check('st-data snapshot file is still present', /export const ST_DATA/.test(readFileSync(join(REPO, 'src', 'st-data.ts'), 'utf8')))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
