/**
 * Viewer zoom: click a spot to zoom into it, drag to pan, and the state is
 * remembered so the same framing comes back on every image.
 *
 * The SillyTavern original did the first two but reset to fit whenever the image
 * changed, and kept its state in pixels. These checks pin the maths (anchoring,
 * clamping, resolution independence) and the remembered-state contract.
 */
import { describe, expect, test } from 'bun:test'
import {
  ZOOM_FIT,
  ZOOM_MAX,
  ZOOM_STEP,
  clampScale,
  isZoomed,
  maxOffset,
  panBy,
  parseZoom,
  stepZoom,
  zoomAtPoint,
  zoomLabel,
  zoomTransform,
  type ZoomState,
} from '../src/zoom'
import { defaultViewerSize } from '../src/viewer'

const W = 1000
const H = 1000

describe('click to zoom', () => {
  test('zoom at the centre keeps the centre centred', () => {
    const next = zoomAtPoint(ZOOM_FIT, W / 2, H / 2, W, H)
    expect(next.scale).toBe(ZOOM_STEP)
    // visible region is 1/2.5 = 0.4 wide, centred => 0.3 .. 0.7
    expect(next.nx).toBeCloseTo(0.3, 5)
    expect(next.ny).toBeCloseTo(0.3, 5)
  })

  test('zoom at the left edge shows the left edge', () => {
    const next = zoomAtPoint(ZOOM_FIT, 0, 0, W, H)
    expect(next.nx).toBe(0)
    expect(next.ny).toBe(0)
  })

  test('zoom at the right edge clamps to the last visible column', () => {
    const next = zoomAtPoint(ZOOM_FIT, W, H, W, H)
    expect(next.nx).toBeCloseTo(maxOffset(ZOOM_STEP), 6)
    expect(next.nx).toBeCloseTo(0.6, 6)
  })

  test('the clicked point stays under the cursor', () => {
    // u = nx + px/(w*scale) must be the same before and after.
    const px = 700
    const before = ZOOM_FIT
    const after = zoomAtPoint(before, px, 0, W, H)
    const uBefore = before.nx + px / (W * before.scale)
    const uAfter = after.nx + px / (W * after.scale)
    expect(uAfter).toBeCloseTo(uBefore, 6)
  })

  test('a second click does not zoom deeper (one click in, one out)', () => {
    const zoomed = zoomAtPoint(ZOOM_FIT, 400, 400, W, H)
    const again = zoomAtPoint(zoomed, 400, 400, W, H)
    expect(again).toEqual(zoomed)
  })

  test('an explicit target scale is honoured', () => {
    expect(zoomAtPoint(ZOOM_FIT, 10, 10, W, H, 4).scale).toBe(4)
  })

  test('a zero-sized box cannot divide by zero', () => {
    const next = zoomAtPoint(ZOOM_FIT, 100, 100, 0, 0)
    expect(next).toEqual(ZOOM_FIT)
  })
})

describe('panning', () => {
  const zoomed = zoomAtPoint(ZOOM_FIT, W / 2, H / 2, W, H)

  test('dragging right shows an earlier part of the image', () => {
    const moved = panBy(zoomed, 100, 0, W, H)
    expect(moved.nx).toBeLessThan(zoomed.nx)
  })

  test('dragging never reveals empty stage', () => {
    const hard = panBy(zoomed, 100000, 100000, W, H)
    expect(hard.nx).toBe(0)
    expect(hard.ny).toBe(0)
    const other = panBy(zoomed, -100000, -100000, W, H)
    expect(other.nx).toBeCloseTo(maxOffset(zoomed.scale), 6)
    expect(other.ny).toBeCloseTo(maxOffset(zoomed.scale), 6)
  })

  test('pan follows the pointer exactly at this zoom', () => {
    // 100 px of drag at 2.5x moves the visible window by 100/(1000*2.5) = 0.04
    const moved = panBy(zoomed, 100, 0, W, H)
    expect(zoomed.nx - moved.nx).toBeCloseTo(0.04, 6)
  })

  test('panning at fit does nothing', () => {
    expect(panBy(ZOOM_FIT, 50, 50, W, H)).toEqual(ZOOM_FIT)
  })
})

describe('stepping with the buttons', () => {
  test('+ zooms in and keeps the visible centre', () => {
    const zoomed = zoomAtPoint(ZOOM_FIT, W / 2, H / 2, W, H)
    const centreBefore = zoomed.nx + 0.5 / zoomed.scale
    const stepped = stepZoom(zoomed, 1)
    expect(stepped.scale).toBeGreaterThan(zoomed.scale)
    expect(stepped.nx + 0.5 / stepped.scale).toBeCloseTo(centreBefore, 6)
  })

  test('− from the smallest zoom returns to fit', () => {
    const zoomed = zoomAtPoint(ZOOM_FIT, 500, 500, W, H)
    const out = stepZoom(zoomed, -1)
    const furtherOut = stepZoom(out, -1)
    const atFit = stepZoom(furtherOut, -1)
    expect(atFit).toEqual(ZOOM_FIT)
  })

  test('fit resets every field', () => {
    const zoomed = zoomAtPoint(ZOOM_FIT, 123, 456, W, H)
    expect(stepZoom(zoomed, 0)).toEqual(ZOOM_FIT)
  })

  test('the scale is capped', () => {
    let state: ZoomState = { scale: ZOOM_MAX, nx: 0, ny: 0 }
    state = stepZoom(state, 1)
    expect(state.scale).toBe(ZOOM_MAX)
    expect(clampScale(99)).toBe(ZOOM_MAX)
    expect(clampScale(-3)).toBe(1)
    expect(clampScale(Number.NaN)).toBe(1)
  })
})

describe('the remembered state is resolution independent', () => {
  test('the same state frames the same region at another size', () => {
    const small = zoomAtPoint(ZOOM_FIT, 200, 300, 512, 768)
    // Applying the remembered state to a 2x bigger box yields the same region.
    const big = zoomTransform(small, 1024, 1536)
    const smallBox = zoomTransform(small, 512, 768)
    expect(big.scale).toBe(smallBox.scale)
    // The visible region in normalised coordinates is identical...
    expect(-big.translateX / (1024 * big.scale)).toBeCloseTo(-smallBox.translateX / (512 * smallBox.scale), 6)
    expect(-big.translateY / (1536 * big.scale)).toBeCloseTo(-smallBox.translateY / (768 * smallBox.scale), 6)
  })

  test('a remembered state round-trips through storage', () => {
    const state = zoomAtPoint(ZOOM_FIT, 640, 480, W, H)
    expect(parseZoom(JSON.stringify(state))).toEqual(state)
  })

  test('a pixel state from an older build falls back to fit', () => {
    expect(parseZoom(JSON.stringify({ scale: 2.5, x: -120, y: -80 }))).toEqual(ZOOM_FIT)
  })

  test('junk falls back to fit', () => {
    expect(parseZoom('not json')).toEqual(ZOOM_FIT)
    expect(parseZoom(null)).toEqual(ZOOM_FIT)
    expect(parseZoom('{"scale":"big"}')).toEqual(ZOOM_FIT)
  })

  test('a stored offset beyond the limit is clamped on read', () => {
    const clamped = parseZoom(JSON.stringify({ scale: 2, nx: 5, ny: -5 }))
    expect(clamped.nx).toBeCloseTo(0.5, 6)
    expect(clamped.ny).toBe(0)
  })
})

describe('opening size', () => {
  test('a wide window gets the original maximum, not a huge frame', () => {
    const size = defaultViewerSize({ width: 2646, height: 989 })
    expect(size.width).toBeLessThanOrEqual(1180)
    expect(size.height).toBeLessThanOrEqual(820)
  })

  test('the frame fits inside the viewport after the host pads it', () => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }, { width: 2646, height: 989 }]) {
      const size = defaultViewerSize(viewport)
      expect(size.width).toBeLessThan(viewport.width)
      expect(size.height).toBeLessThan(viewport.height)
    }
  })

  test('a drawer narrows the frame instead of pushing it off-screen', () => {
    const plain = defaultViewerSize({ width: 1920, height: 1080 })
    const withDrawer = defaultViewerSize({ width: 1920, height: 1080 }, 500)
    expect(withDrawer.width).toBeLessThan(plain.width)
  })

  test('never smaller than the drag floor', () => {
    const tiny = defaultViewerSize({ width: 200, height: 200 })
    expect(tiny.width).toBeGreaterThanOrEqual(360)
    expect(tiny.height).toBeGreaterThanOrEqual(300)
  })
})

describe('transform and label', () => {  test('fit produces no transform', () => {
    expect(zoomTransform(ZOOM_FIT, W, H).css).toBe('')
  })

  test('the transform moves the scaled image to the visible corner', () => {
    const state: ZoomState = { scale: 2, nx: 0.25, ny: 0.1 }
    const out = zoomTransform(state, W, H)
    expect(out.translateX).toBe(-500)
    expect(out.translateY).toBe(-200)
    expect(out.css).toBe('translate(-500px, -200px) scale(2)')
  })

  test('the label reads fit or the multiplier', () => {
    expect(zoomLabel(ZOOM_FIT)).toBe('fit')
    expect(zoomLabel({ scale: 2.5, nx: 0, ny: 0 })).toBe('2.5×')
  })

  test('isZoomed tracks the scale', () => {
    expect(isZoomed(ZOOM_FIT)).toBe(false)
    expect(isZoomed({ scale: 1.01, nx: 0, ny: 0 })).toBe(true)
  })
})
