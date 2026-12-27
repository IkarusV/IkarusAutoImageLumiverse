/**
 * One run, tracked by the backend, stoppable from anywhere.
 *
 * Three symptoms, one cause: the run lived in the studio window.
 *
 *  a) Closing the window lost "Generating 3 / 7" and showed "Ready" while the
 *     batch was still spending credits.
 *  b) Stop only bumped a frontend `runId`; the backend loop never looked, so a
 *     7-image batch kept going after image 5.
 *  c) Nothing backend-side knew a run was active, so a second trigger started a
 *     parallel batch — twice the images, in two interleaved rows.
 *
 * The fix pinned here: the backend owns the job (`activeJob`), publishes it on
 * every transition, exposes `standalone_status` so a freshly opened window can
 * catch up, and checks `jobStopRequested` before every single image.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const settings = readFileSync(join(REPO, 'src', 'settings.ts'), 'utf8')
// The host file lives in the Lumiverse source tree, not in this repository.
// A public clone does not have it, so the host checks only run when it exists.
let host = ''
try {
  host = readFileSync(join(REPO, '..', '..', '..', '..', 'src', 'spindle', 'worker-host-image-gen-api.ts'), 'utf8')
} catch {
  host = ''
}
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

const jobStart = backend.indexOf('async function runStandaloneJob(')
const job = backend.slice(jobStart, backend.indexOf("/** Read a message's current active-swipe text"))
const genStart = backend.indexOf('async function generatePlanned(')
const gen = backend.slice(genStart, backend.indexOf('spindle.onFrontendMessage('))
const stopHandler = backend.slice(backend.indexOf("if (type === 'standalone_stop')"), backend.indexOf("if (type === 'standalone_status')"))

if (host) {
  // 2026-11: the host's persistResult is best-effort now (no retry loop, no
  // "persistence failed" error): it saves the data URL and returns imageId.
  check('the host persists generated images', /saveImageFromDataUrl\(/.test(host))
  check('the host returns the persisted image id', /imageId = image\.id/.test(host))
}

// ---- 1. the backend owns the run --------------------------------------
{
  check('a job record type exists', /export interface StandaloneJob/.test(settings))
  check('the job is module state, not window state', /let activeJob: StandaloneJob \| null = null/.test(backend))
  check('start publishes immediately', /function startJob[\s\S]{0,700}?echoJob\(chatId\)/.test(backend))
  check('progress republishes the whole job', /function jobProgress[\s\S]{0,900}?job: \{ \.\.\.activeJob \}/.test(backend))
  check('the terminal state is broadcast', /function finishJob[\s\S]{0,900}?type: 'standalone_job'/.test(backend))
}

// ---- 2. a reopened window can catch up --------------------------------
{
  check('there is a status request', /type: 'standalone_status'/.test(settings))
  check('the backend answers it', /if \(type === 'standalone_status'\)[\s\S]{0,300}?type: 'standalone_job'/.test(backend))
  check('opening the studio asks for it', /function openStudio[\s\S]{0,1600}?standalone_status/.test(frontend))
  check(
    'the frontend mirrors the backend job rather than owning it',
    /let studioJob: StandaloneJob \| null = null/.test(frontend)
      && /const studioBusy = \(\): boolean => \{/.test(frontend)
      && /studioJob\.phase !== 'planning' && studioJob\.phase !== 'generating'/.test(frontend),
  )
  check('a finished job no longer reads as busy', /studioJob\.phase !== 'generating'/.test(frontend))
  // The panel must not be held hostage by a job that stopped reporting: one
  // stuck echo used to disable Generate and Stop for good.
  check(
    'an abandoned job stops blocking the panel',
    /STUDIO_JOB_MAX_AGE_MS = [\d\s*]+/.test(frontend)
      && /Date\.now\(\) - started > STUDIO_JOB_MAX_AGE_MS/.test(frontend)
      && /started > STUDIO_JOB_MAX_AGE_MS\) \{[\s\S]{0,200}?return false/.test(frontend),
  )
  check('the old local run id is gone', !/let studioRunId|studioRunId \+=|studioRunId =/.test(frontend))
  check('the status line comes from the job', /const studioProgress = \(\): string => studioJob\?\.status/.test(frontend))
  check('a job for another chat is labelled', /\(another chat\)/.test(frontend))
}

// ---- 3. stop actually stops -------------------------------------------
{
  check('stop is a message type', /type: 'standalone_stop'/.test(settings))
  check('the frontend sends it instead of faking it locally', /type: 'standalone_stop'/.test(frontend))
  check('the studio Stop button sends it', /stop\.addEventListener\('click'[\s\S]{0,900}?standalone_stop/.test(frontend))
  check('the panel offers Stop too, with the studio closed', /function renderActionsCard[\s\S]{0,1600}?standalone_stop/.test(frontend))
  check('the backend flips the flag', /if \(type === 'standalone_stop'\)[\s\S]{0,900}?jobStopRequested = true/.test(stopHandler))
  check('the planner call is aborted', /jobPlannerController\?\.abort\(\)/.test(stopHandler))
  check('a stop for another chat is ignored', /activeJob\.chatId !== p\.chatId/.test(stopHandler))
  check(
    'the loop checks the flag before EVERY image',
    /for \(let i = 0[\s\S]{0,400}?if \(shouldStop\?\.\(\)\)[\s\S]{0,200}?break/.test(gen),
  )
  check('standalone keeps image RPC compact', /includeDataUrl: false/.test(backend))
  check('direct uploads retry transient host failures', /function uploadImageWithRetry[\s\S]{0,900}?attempt <= 3/.test(backend))
  check('all image generation entry paths share one mutex', /function withImageGenerationLock[\s\S]{0,500}?generateOneUnlocked/.test(backend))
  check('the mutex covers host and direct generation through generateOne', /function generateOne\([\s\S]{0,260}?withImageGenerationLock/.test(backend))
  check('a second standalone batch cannot replace the active job', /if \(activeJob\) \{[\s\S]{0,140}?A run is already in progress/.test(job))

  check('gallery writes retry transient chat update failures', /async function recordImage[\s\S]{0,700}?attempt <= 3/.test(backend))

  // Every terminal state goes through `settle`, so the `finally` can guarantee
  // the job is cleared even when a path forgets.
  check('a stopped run reports "stopped", not "done"', /settle\(stopped \? 'stopped' : 'done'/.test(job))
  check('stopping during planning is honoured', /jobStopRequested\)[\s\S]{0,220}?settle\('stopped'/.test(job))
  check('progress stops at the image that was reached', /Stopped after \$\{generated\} image/.test(job))
  // The leak that broke standalone: a path that never finished left activeJob
  // set, which gates every future run. The `finally` is outside the slice above,
  // so this reads the whole backend.
  check(
    'a run that exits without settling still clears its job',
    /finally \{[\s\S]{0,400}?if \(!settled\) \{[\s\S]{0,160}?settle\('error'/.test(backend),
  )
  check('a finished job cannot be settled twice', /if \(settled\) return/.test(job))
  check('a stale job is reaped instead of blocking forever', /STUDIO_JOB_MAX_AGE_MS/.test(frontend))
  check('Stop clears a run that will not stop itself', /jobStopRequested = true/.test(stopHandler))
}

// ---- 4. two batches cannot overlap ------------------------------------
{
  check('a second run is refused in the runner', /function runStandaloneJob[\s\S]{0,900}?activeJob[\s\S]{0,180}?A run is already in progress/.test(backend))
  check('the refusal is reported, not silent', /A run is already in progress/.test(job))
  check('the auto pass checks for any run, not just its own', /if \(activeJob\)[\s\S]{0,180}?A run is already in progress/.test(backend))
  check(
    'the auto pass marks the reply BEFORE generating',
    /standaloneHandled\.set\(key, text\)[\s\S]{0,300}?runStandaloneJob\(/.test(backend),
  )
  check('there is exactly one generatePlanned call site in the runner', (job.match(/await generatePlanned\(/g) ?? []).length === 1)
  check('the manual handler delegates to the runner', /if \(type === 'standalone_run'\)[\s\S]{0,1400}?await runStandaloneJob\(/.test(backend))
}

// ---- 5. the scene library is fed, and only ever by addition -----------
{
  const review = backend.slice(backend.indexOf('async function reviewSceneLibrary('), backend.indexOf('async function recordScenePrompts') > 0 ? backend.indexOf('async function reviewSceneLibrary(') + 7000 : undefined)
  check('a review call exists', /async function reviewSceneLibrary\(/.test(backend))
  check('it is gated on the setting', /settings\.sceneLibrary\.review/.test(review))
  check('it is skipped while locked', /sceneLocked\(library\)\) return/.test(review))
  check('it quotes the wording verbatim', /verbatim/i.test(review))
  check('it excludes poses and gestures', /poses, gestures, expressions/i.test(review))
  check('it keeps permanent conditions', /permanent condition/i.test(review))
  check('it refuses to repeat known names', /do not repeat them/i.test(review))
  check('it may output nothing', /output nothing/i.test(review))
  check('it can only add (add-only merge is the only path)', /harvestScene\(chatId, text\)/.test(review))
  check('the run triggers it after generating', /void reviewSceneLibrary\(/.test(job))
  check(
    'a failed review never breaks the run',
    /reviewSceneLibrary\([\s\S]{0,200}?\.catch\(/.test(job),
  )
}

// ---- 6. the library reaches the next prompt, and the panel ------------
{
  check('the run injects the library into the plan', /const scene = await scenePromptFor\(sceneChat, sceneScanText\)/.test(job) && /const sceneText = scene\.text/.test(job))
  check('its prompts are recorded verbatim', /await recordScenePrompts\(sceneChat, kept\)/.test(job))
  check('the review files into the chat the run started in', /const sceneChat = chatId/.test(job))
  check(
    'scene writes are serialised so metadata cannot be lost',
    /let sceneWriteQueue/.test(backend) && /function writeSceneLibrary[\s\S]{0,200}?inSceneQueue/.test(backend),
  )
  check('harvest reads and writes inside the queue', /await inSceneQueue\(async \(\) => \{[\s\S]{0,400}?readSceneLibrary/.test(backend))
  check('every write refreshes the panel', /void refreshScenePanel\(chatId\)/.test(backend))
  check('the panel accepts the refresh for its chat', /msg\.type === 'scene_state'[\s\S]{0,200}?msg\.chatId === state\.chatId/.test(frontend))
}

// ---- 7. the panel can edit an entry, and review has a switch ----------
{
  check('entries are editable', /const desc = el\('textarea'[\s\S]{0,400}?entry\.description = desc\.value/.test(frontend))
  check('a user edit claims the entry', /entry\.source = 'manual'/.test(frontend))
  check('entries show who made them', /entry\.source === 'manual'/.test(frontend))
  check('the review toggle exists', /s\(\)\.sceneLibrary\.review !== false/.test(frontend))
  check('review defaults on', /sceneLibrary: \{ review: true/.test(settings))
  check('the lock defaults off', /sceneLibrary: \{ review: true, manual: false \}/.test(settings))
  check('the lock wins over the chat flag', /function sceneLocked[\s\S]{0,220}?settings\.sceneLibrary\.manual === true \|\| library\?\.manual === true/.test(backend))
  check('the lock has a switch in the panel', /Lock: only I edit this library/.test(frontend))
  check('the panel explains the wording doctrine', /exact wording the prompt used/.test(frontend))
}

// ---- 8. the build the user runs contains all of it --------------------
{
  const spindle = readFileSync(join(REPO, 'spindle.json'), 'utf8')
  const version = /"version":\s*"([\d.]+)"/.exec(spindle)?.[1] ?? '0.0.0'
  const [major, minor] = version.split('.').map((part) => Number(part) || 0)
  check(
    'the manifest version is past the pre-fix 2.2.0 so the host reloads',
    major > 2 || (major === 2 && minor >= 3),
    version,
  )
  const distBackend = join(REPO, 'dist', 'backend.js')
  const distFrontend = join(REPO, 'dist', 'frontend.js')
  let hasDist = true
  try {
    const built = readFileSync(distBackend, 'utf8')
    hasDist = /standalone_stop/.test(built) && /reviewSceneLibrary/.test(built) && /runStandaloneJob/.test(built)
  } catch {
    hasDist = false
  }
  check('the shipped backend bundle has the job runner', hasDist, hasDist ? '' : 'run bun run build')
  let frontOk = false
  try {
    const built = readFileSync(distFrontend, 'utf8')
    frontOk = /standalone_stop/.test(built) && /standalone_status/.test(built) && /iai-studio-stop/.test(built)
  } catch {
    frontOk = false
  }
  check('the shipped frontend bundle asks for the job and can stop it', frontOk, frontOk ? '' : 'run bun run build')
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
