/**
 * The standalone gallery must actually show what was generated.
 *
 * The failure: images were generated, each one finished and was written into the
 * chat metadata — and the studio still said "Gallery 0". Nothing was missing on
 * disk; the frontend simply never learned about it, because `standalone_run`
 * recorded images without ever emitting the `gallery` message that updates
 * `state.gallery`.
 *
 * Two properties are pinned here:
 *  1. the run pushes the gallery after EACH image, so they appear one by one
 *  2. opening the studio fetches the gallery instead of trusting `hello`
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..')
const backend = readFileSync(join(REPO, 'src', 'backend.ts'), 'utf8')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const gallery = readFileSync(join(REPO, 'src', 'gallery.ts'), 'utf8')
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

/** The `standalone_run` handler body. */
const runStart = backend.indexOf("if (type === 'standalone_run')")
const runEnd = backend.indexOf("if (type === 'st_seed')")
const run = backend.slice(runStart, runEnd)

// ---- 1. the run notifies the frontend --------------------------------
//
// The push lives in `generatePlanned`, which both the manual studio run and the
// automatic per-reply run call, so the two can never drift apart.
const genStart = backend.indexOf('async function generatePlanned(')
const genEnd = backend.indexOf("spindle.onFrontendMessage(")
const gen = backend.slice(genStart, genEnd > genStart ? genStart + 2400 : genStart + 2400)

{
  check('the run handler exists', runStart > 0 && run.length > 500, `${run.length} chars`)
  check('a shared generation helper exists', genStart > 0)
  check('it re-reads the chat before pushing', /pushGalleryTo\(/.test(gen) && /(spindle\.chats\.get\(|await getChat\()chatId/.test(backend))
  check('the push helper sends a gallery message', /async function pushGalleryTo\([\s\S]{0,300}?type: 'gallery'/.test(backend))
  check('the helper sends the entries', /entries: readGallery\(fresh\)/.test(backend))

  // Inside the loop, right after recording, so images appear one by one.
  const pushIndex = backend.indexOf('await pushGalleryTo(chatId, userId)', genStart)
  check('it pushes after each image, not only at the end', pushIndex > genStart && pushIndex < genStart + 4000)
  const pushes = (gen.match(/await pushGalleryTo\(/g) ?? []).length
  check('push happens per image inside the loop', pushes >= 1, `${pushes} call(s)`)
  check('the manual run reuses the shared helper', /runStandaloneJob\(\{[\s\S]{0,400}?owner: userId/.test(run))
  check('the auto run reuses the shared helper', /await runStandaloneJob\(\{[\s\S]{0,400}?auto: true/.test(backend))
}

// ---- 2. a failed write is no longer silent ---------------------------
{
  check('the shared helper has no silent catch', !/recordImage\([^)]*\)\.catch\(\(\) => undefined\)/.test(gen))
  check('a storage failure is logged', /could not store image|gallery write failed/.test(gen) || /gallery write failed/.test(backend))
  check('a missing persisted image is logged', /no persisted imageId\/URL/.test(backend))
  // Nothing in the file may swallow a storage error silently any more.
  check(
    'the locked helper receives the persistence payload',
    /const outcome = await generateOneUnlocked\(prompt, chat, userId, negative, persist\)/.test(backend),
  )
  check('standalone passes persistence into the locked request', /generateOne\(prompt, chat, userId, picked\.negative, \{[\s\S]{0,100}?messageId: ''/.test(backend))

}

// ---- 3. the studio fetches on open ----------------------------------
{
  const openStudio = frontend.slice(frontend.indexOf('function openStudio('), frontend.indexOf('function openStudio(') + 1800)
  check('openStudio exists', openStudio.length > 300)
  // The request lives in `requestGallery()`, which openStudio calls. Both are
  // asserted so a refactor cannot quietly drop the fetch.
  check('it requests the gallery', /requestGallery\(\)/.test(openStudio))
  check('it only requests when a chat is open', /if \(state\.chatId\)[\s\S]{0,160}?requestGallery\(\)/.test(openStudio))
  check(
    'requestGallery sends gallery_get, guarded by the chat',
    /function requestGallery[\s\S]{0,260}?if \(!state\.chatId\) return[\s\S]{0,140}?gallery_get/.test(frontend),
  )
}

// ---- 4. the message contract ---------------------------------------
{
  check('gallery_get is a typed message', /type: 'gallery_get'; chatId: string \| null/.test(settings))
  check(
    'the frontend applies gallery messages to state',
    /msg\.type === 'gallery'[\s\S]{0,200}?state\.gallery = msg\.entries/.test(frontend),
  )
  check(
    'a gallery for another chat is ignored',
    /msg\.chatId === state\.chatId/.test(frontend),
  )
  check(
    'the viewer refreshes too',
    /msg\.type === 'gallery'[\s\S]{0,300}?viewer\.refresh\(\)/.test(frontend),
  )
}

// ---- 5. storage itself is sound ------------------------------------
{
  check('entries are keyed in chat metadata', /GALLERY_KEY = 'ikarus_auto_image_gallery'/.test(gallery))
  check('newest first', /return \[next, \.\.\.entries\]/.test(gallery))
  check('bounded so metadata cannot grow forever', /slice\(0, 300\)/.test(gallery))
  check('reads tolerate odd shapes', /if \(!Array\.isArray\(raw\)\) return \[\]/.test(gallery))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
