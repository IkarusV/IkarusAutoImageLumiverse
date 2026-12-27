/**
 * Standalone auto-generation must actually fire on its own.
 *
 * The bug this pins: the trigger listened to `MESSAGE_SENT` in the *frontend*.
 * On this host `generate.service` stages the assistant message EMPTY before
 * streaming (that is MESSAGE_SENT), then fills it in with `updateMessage` (which
 * is MESSAGE_EDITED). So by the time a usable reply exists the handler had long
 * since seen an empty string — nothing fired. The same comment already existed
 * in this codebase for `together` mode's auto-scan; standalone repeated the
 * mistake.
 *
 * Correct trigger, matching auto-scan: MESSAGE_EDITED + GENERATION_ENDED, in the
 * backend, where the chat, planner and gallery already live.
 *
 * Pinned here:
 *  - the trigger lives in the backend and uses the proven event pair
 *  - MESSAGE_SENT is NOT used for standalone
 *  - both events funnel into one debounced, deduped, single-flight runner
 *  - the runner plans, generates and pushes the gallery
 *  - the frontend has no competing trigger (no double firing)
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

const bodyStart = backend.indexOf('// ------------------------------------------------------- auto standalone ----')
const bodyEnd = backend.indexOf("spindle.on('MESSAGE_EDITED'")
const auto = backend.slice(bodyStart, bodyEnd > bodyStart ? bodyEnd : bodyStart + 6000)
const editedHandler = backend.slice(backend.indexOf("spindle.on('MESSAGE_EDITED'"), backend.indexOf("spindle.on('GENERATION_STOPPED'"))
/** The shared job runner both entry points funnel into. */
const jobStart = backend.indexOf('async function runStandaloneJob(')
const job = backend.slice(jobStart, backend.indexOf('/** Read a message\'s current active-swipe text'))

// ---- 1. the setting ------------------------------------------------------
{
  check('autoGenerate exists', /autoGenerate: boolean/.test(settings))
  check('it defaults to off', /autoGenerate: false/.test(settings))
}

// ---- 2. the trigger is backend-side and uses the right events -----------
{
  check('an auto-standalone section exists', bodyStart > 0)
  check('MESSAGE_EDITED calls it', /MESSAGE_EDITED[\s\S]{0,600}?considerAutoStandalone/.test(editedHandler))
  check('GENERATION_ENDED calls it', /GENERATION_ENDED[\s\S]{0,400}?considerAutoStandalone/.test(editedHandler))

  // The wrong signal must be gone from the standalone path.
  check('the frontend no longer triggers standalone on MESSAGE_SENT', !/offAutoStandalone/.test(frontend))
  check('no standalone MESSAGE_SENT handler remains', !/standalone[\s\S]{0,80}?MESSAGE_SENT/.test(frontend))
}

// ---- 3. the runner is safe ----------------------------------------------
{
  check('a consider helper exists', /async function considerAutoStandalone\(/.test(auto))
  check('a run function exists', /async function runAutoStandalone\(/.test(auto))
  check('it is gated on autoGenerate', /standaloneAutoEnabled\(\)/.test(auto))
  check(
    'gating uses autoGenerate only (the enabled flag has no UI and is always false)',
    !/standalone\?\.enabled/.test(
      backend.slice(backend.indexOf('function standaloneAutoEnabled'), backend.indexOf('function standaloneAutoEnabled') + 200),
    ),
  )
  check('it debounces per message', /standaloneAutoTimers/.test(auto))
  check('it is single-flight', /standaloneAutoBusy\.has\(key\)/.test(auto))
  check('it dedupes on the reply text', /standaloneHandled\.get\(key\) === text/.test(auto))
  check('it ignores short replies', /length < AUTO_SCAN_MIN_LENGTH/.test(auto))
  check('it clears the in-flight flag', /standaloneAutoBusy\.delete\(key\)/.test(auto))
}

// ---- 4. the runner does the whole job ----------------------------------
{
  check('it reads the chat', /spindle\.chats\.get\(chatId\)/.test(auto) || /runStandaloneJob\(/.test(auto))
  check('it builds context', /buildStandaloneContext\(/.test(job))
  check('it uses the auto prompt', /buildStandaloneUserPrompt\(input\.request, context, count, auto\)/.test(job))
  check('it plans', /askPlannerDispatch\(|askPlanner\(/.test(job))
  check('it extracts [pic prompt] entries', /getImagePromptMatches\(/.test(job))
  check('it enforces the image count', /limitPrompts\(/.test(job))
  check('it generates', /generatePlanned\(/.test(job))
  check('it pushes the gallery', /pushGalleryTo\(/.test(job))
  check('it reports a result', /type: 'standalone_result'/.test(job))
  check('it never edits the chat', !/updateMessage/.test(job))
}

// ---- 5. shared generation path -----------------------------------------
{
  check('generatePlanned is shared', /async function generatePlanned\(/.test(backend))
  const gen = backend.slice(backend.indexOf('async function generatePlanned('), backend.indexOf('async function generatePlanned(') + 2200)
  check('it publishes per image', /await pushGalleryTo\(chatId, userId\)/.test(gen))
  check('the manual run reuses it', /runStandaloneJob\(\{[\s\S]{0,400}?owner: userId/.test(backend))
  check('a storage failure is logged, not swallowed', /gallery write failed/.test(backend) && /could not store image|standalone generation failed/.test(gen))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
