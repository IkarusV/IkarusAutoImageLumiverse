/**
 * Checks for the shared image stage and the sidebar gallery tab.
 *
 * The behaviour must be identical in both surfaces (that was the point of the
 * split), so most of these assert that the logic lives in exactly one place and
 * that both wrappers delegate to it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextSlideshowIndex, hasNewArrival, stageCounter } from './src/image-stage'

const repo = join(import.meta.dir, '.')
const read = (file: string): string => readFileSync(join(repo, 'src', file), 'utf8')

let failed = 0
function check(label: string, ok: boolean): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
}

const stage = read('image-stage.ts')
const viewer = read('viewer.ts')
const sidebar = read('sidebar-gallery.ts')
const frontend = read('frontend.ts')
const settings = read('settings.ts')

// ---- slideshow order -------------------------------------------------------
// The gallery is newest-first, so advancing through the story means a lower index.
check('slideshow steps toward older images', nextSlideshowIndex(5, 10) === 4)
check('slideshow holds at the newest image', nextSlideshowIndex(0, 10) === null)
check('an empty gallery has nowhere to go', nextSlideshowIndex(0, 0) === null)
check('a new arrival is only "new" when the set grew', hasNewArrival(3, 4) && !hasNewArrival(4, 4))

// ---- counter ---------------------------------------------------------------
check('counter is one-based', stageCounter(0, 73) === '1 / 73')
check('counter clamps an out-of-range index', stageCounter(99, 3) === '3 / 3')
check('an empty gallery says so', stageCounter(0, 0) === 'waiting for an image')

// ---- one implementation, two surfaces --------------------------------------
check('the stage owns the gestures and zoom', /function wireStage/.test(stage) && /function applyZoom/.test(stage))
check('the stage owns the slideshow', /function schedule\(/.test(stage) && /function toggleSlideshow/.test(stage))
check('the float viewer no longer duplicates them', !/function wireStage/.test(viewer) && !/function applyZoom/.test(viewer))
check('the float viewer uses the shared stage', /createStage\(/.test(viewer))
check('the sidebar uses the shared stage', /createStage\(/.test(sidebar))
check('both surfaces read the same entries and zoom', /getEntries/.test(viewer) && /getEntries/.test(sidebar) && /setZoom/.test(viewer) && /setZoom/.test(sidebar))

// ---- the sidebar is a real drawer tab --------------------------------------
check('a second drawer tab is registered for the gallery', /registerDrawerTab\(\{[\s\S]{0,220}id: 'ikarus_auto_image_gallery'/.test(frontend))
check('the tab carries a badge with the image count', /viewerTab\.setBadge\(/.test(frontend))
check('the tab switches to the grid when opened', /viewerTab\.onActivate\(/.test(frontend))
check('the tab is torn down with the rest', /viewerTab\.destroy\(\)/.test(frontend) && /sidebarGallery\.destroy\(\)/.test(frontend))
check('thumbnail clicks respect the placement setting', /viewerPlacement === 'sidebar'/.test(frontend))
check('the setting exists and defaults to the float viewer', /viewerPlacement: 'float'/.test(settings))
check('the setting is offered in the studio panel', /Gallery viewer/.test(frontend))

// ---- the drawer sizes the image, not the other way round -------------------
check('the sidebar never sets its own width', !/style\.width\s*=/.test(sidebar))
check('the image is contained so any aspect ratio fits', /objectFit = 'contain'/.test(stage))
check('the stage fills its container instead of scrolling', /\.iasg-body\.iasg-stage-body \{ display: flex; flex-direction: column; min-height: 0; overflow: hidden; \}/.test(frontend))
check('the sidebar hides the float-only header', /\.iasg-root \.iav-head \{ display: none; \}/.test(frontend))
check('the sidebar keeps the arrows visibly on', /\.iasg-root \.iav-nav, \.iasg-root \.iav-play, \.iasg-root \.iav-zoom-badge \{ opacity: 1; \}/.test(frontend))

// ---- open-in-float still works from the sidebar ---------------------------
check('the sidebar can hand an image to the float viewer', /onOpenFloat/.test(sidebar) && /viewer\.open\(index\)/.test(frontend))
check('deleting from the sidebar goes through the backend', /gallery_remove/.test(sidebar) || /onDelete/.test(sidebar))
// A remembered 2.5x in a narrow drawer opens cropped to a corner, which reads as
// broken. The float viewer keeps the framing; the sidebar starts fitted.
check('the float viewer restores the remembered framing', /restoreZoom: \(\) => true/.test(viewer))
check('the sidebar starts fitted whatever is remembered', /restoreZoom: \(\) => false/.test(sidebar))
check('the stage honours that flag', /options\.restoreZoom\?\.\(\) \?\? true/.test(stage))

console.log('')
if (failed) {
  console.error(`${failed} failed`)
  process.exit(1)
}
console.log('all gallery checks passed')
