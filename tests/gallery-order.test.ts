/**
 * Gallery order and arrow direction.
 *
 * The gallery is deliberately NEWEST-FIRST: with 60+ images the latest must sit
 * at the top so it is never a scroll away. That order is correct and must not be
 * "fixed".
 *
 * What WAS wrong is the arrow mapping. With newest-first, a higher index is an
 * OLDER image, so the raw array mapping made `‹` advance toward newer pictures
 * and `›` go backwards — the opposite of what a right arrow should do.
 *
 * Pinned here:
 *  - the grid and the viewer both receive newest-first
 *  - storage still prepends (newest first)
 *  - `›` goes to a LOWER index (toward the newest), `‹` to a HIGHER one
 *  - the slideshow walks the same direction and holds at the newest
 *  - "a new image arrived" jumps to index 0, not the last entry
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasNewArrival, nextSlideshowIndex } from '../src/viewer'

const REPO = join(import.meta.dir, '..')
const frontend = readFileSync(join(REPO, 'src', 'frontend.ts'), 'utf8')
const viewer = readFileSync(join(REPO, 'src', 'image-stage.ts'), 'utf8')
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

// ---- 1. newest-first is preserved everywhere ---------------------------
{
  check('storage prepends new entries', /return \[next, \.\.\.entries\]/.test(gallery))
  check('the viewer receives the raw newest-first list', /getEntries: \(\) => \(state\.gallery \?\? \[\]\)\.map/.test(frontend))
  check('no reverse() sneaks into getEntries', !/\[\.\.\.\(state\.gallery[\s\S]{0,120}?\.reverse\(\)/.test(frontend))
  check('no index translation shim remains', !/toViewerIndex/.test(frontend))
  check('openViewer passes the index straight through', /viewer\.open\(index\)/.test(frontend))
  check('the studio grid renders newest first', !/const ordered = \[\.\.\.entries\]\.reverse\(\)/.test(frontend))
  check(
    'the studio grid iterates the stored order directly',
    /for \(const entry of entries\) \{\n\s+const figure = el\('figure', 'iai-studio-cell'\)/.test(frontend),
  )
}

// ---- 2. arrows --------------------------------------------------------
{
  const prevBlock = viewer.slice(viewer.indexOf("const older = button("), viewer.indexOf("const newer = button("))
  const nextBlock = viewer.slice(viewer.indexOf("const newer = button("), viewer.indexOf("const play = button("))

  check('left arrow is labelled older', /'Older image'/.test(prevBlock))
  check('right arrow is labelled newer', /'Newer image'/.test(nextBlock))
  check('left arrow walks to a higher index', /goTo\(index \+ 1\)/.test(prevBlock) || /index \+= 1/.test(prevBlock))
  check('right arrow walks to a lower index', /goTo\(index - 1\)/.test(nextBlock) || /index -= 1/.test(nextBlock))
  check('right arrow is disabled at the newest image', /newer\.disabled = index <= 0/.test(nextBlock))
  check('left arrow is disabled at the oldest image', /older\.disabled = index >= list\.length - 1/.test(prevBlock))
  check('the reason is documented', /NEWEST-FIRST|newest-first/i.test(viewer))
}

// ---- 3. slideshow follows the same direction --------------------------
{
  check('slideshow advances toward older', nextSlideshowIndex(2, 3) === 1)
  check('slideshow holds at the newest', nextSlideshowIndex(0, 3) === null)
  check('empty gallery holds', nextSlideshowIndex(0, 0) === null)
  check('arrival is detected when the gallery grows', hasNewArrival(5, 6) === true)

  check('toggling the slideshow starts at the newest', /if \(list\.length\) index = 0/.test(viewer))
  check(
    'a new arrival jumps to index 0',
    /hasNewArrival\(lastSeenCount, now\.length\)[\s\S]{0,200}?index = 0/.test(viewer) &&
      /hasNewArrival\(lastSeenCount, list\.length\)[\s\S]{0,200}?index = 0/.test(viewer),
  )
  check('no jump to the last entry remains', !/index = now\.length - 1/.test(viewer))
}

console.log('')
if (failed > 0) {
  console.error(`${failed} failed, ${passed} passed`)
  process.exit(1)
}
console.log(`all ${passed} checks passed`)
