/**
 * Gallery shortcut.
 *
 * Reaching the standalone gallery used to mean opening the drawer tab, finding
 * the launch button, and switching studio tabs. It is now one right-click away,
 * plus a bubble button.
 *
 * Pinned here:
 *  - the message context menu gains a gallery entry next to the generate entry
 *  - the entry opens the studio ON the gallery tab, centred
 *  - a bubble-row shortcut exists too
 *  - the menu injection watches the DOM instead of a single 40 ms retry (the
 *    host mounts the menu from React state; a one-shot retry silently misses)
 *  - both entries share the same injection so they cannot drift apart
 *  - the watcher is disposed
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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

const start = frontend.indexOf('function installMessageButtons(')
const end = frontend.indexOf('/** Route a message click to the right mode')
const hook = frontend.slice(start, end)

// ---- 1. the menu entries -------------------------------------------------
{
  check('the hook exists', start > 0 && hook.length > 800, `${hook.length} chars`)
  check('it injects a generate entry', /menuItem\(menu, 'generate'/.test(hook))
  check('it injects a gallery entry', /menuItem\(menu, 'gallery'/.test(hook))
  check(
    'the gallery entry is labelled for the gallery',
    /'🗂️ Open standalone gallery'/.test(hook),
  )
  check('the gallery entry opens the centred gallery', /openGalleryCentered\(\)/.test(hook))
  check('both entries come from one shared builder', /const menuItem = \(/.test(hook))
}

// ---- 2. it opens on the gallery tab -------------------------------------
{
  const openGallery = frontend.slice(
    frontend.indexOf('function openGalleryCentered('),
    frontend.indexOf('function openGalleryCentered(') + 700,
  )
  check('openGalleryCentered exists', openGallery.length > 200)
  check('it opens the studio', /openStudio\(\)/.test(openGallery))
  check('it selects the gallery tab', /studioTab = 'gallery'/.test(openGallery))
  check('it re-renders', /renderStudio\(\)/.test(openGallery))
  check('it centres the window', /moveTo\(/.test(openGallery))
}

// ---- 3. a bubble shortcut exists ---------------------------------------
{
  check('a bubble gallery button is created', /galleryBtn/.test(hook))
  check('it opens the gallery', /galleryBtn\.addEventListener\('click'[\s\S]{0,200}?openGalleryCentered\(\)/.test(hook))
}

// ---- 4. robust menu injection ------------------------------------------
{
  check('it watches the DOM for the menu', /MutationObserver/.test(hook))
  check('no bare 40 ms single retry remains', !/setTimeout\(\(\) => addMenuEntry/.test(hook))
  check('it retries on the next frame first', /requestAnimationFrame/.test(hook))
  check('it gives up after a bounded wait', /10_000/.test(hook))
  check('it stops watching once injected', /stopWatching\(\)/.test(hook))
  check('the watcher is disposed on teardown', /stopWatching\(\)\s*\n\s*\}/.test(hook))
  check('it does not double-inject', /if \(menu\.querySelector\('\[data-iai-action\]'\)\) return true/.test(hook))
}

// ---- 5. the labels stay distinct ---------------------------------------
{
  check('the generate entry still exists and says image', /Generate image from this message/.test(hook))
  check('the two entries use different action ids', /'generate'/.test(hook) && /'gallery'/.test(hook))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
