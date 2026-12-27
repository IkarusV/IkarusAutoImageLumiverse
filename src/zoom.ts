/**
 * Viewer zoom maths, ported from IkarusAutoImage's stage.
 *
 * The original kept `{ scale, x, y }` in pixels and reset it whenever the shown
 * image changed. Pixels are the wrong unit for a remembered zoom: they depend on
 * the window size and on the fitted size of the picture, so the same numbers
 * frame a different part of the next image.
 *
 * Everything here is expressed as the normalised top-left corner of the visible
 * region — `nx`, `ny` in 0…1 of the image — plus `scale`. At `scale` the visible
 * region covers exactly `1/scale` of the image, so `nx` is bounded by
 * `1 - 1/scale`. That makes a remembered state reproduce the same framing on any
 * image of the same aspect ratio, at any pixel size, which is what "keep the zoom
 * constant" needs.
 *
 * Pure: no DOM, so the behaviour is unit-tested instead of eyeballed.
 */

export interface ZoomState {
  /** 1 = fit. Above 1 shows part of the image. */
  scale: number
  /** Left edge of the visible region, 0…1 of the image width. */
  nx: number
  /** Top edge of the visible region, 0…1 of the image height. */
  ny: number
}

/** The original's single click step. One click in, one click out. */
export const ZOOM_STEP = 2.5
export const ZOOM_MIN = 1
export const ZOOM_MAX = 6

export const ZOOM_FIT: ZoomState = { scale: 1, nx: 0, ny: 0 }

/** Clamp a scale into the usable range; junk becomes 1. */
export function clampScale(value: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 1
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, parsed))
}

/**
 * The largest allowed `nx`/`ny` at this scale. At scale 1 the whole image is
 * visible, so there is nothing to pan and the only legal offset is 0.
 */
export function maxOffset(scale: number): number {
  const s = clampScale(scale)
  return Math.max(0, 1 - 1 / s)
}

/** Keep the visible region inside the image, so panning never shows empty stage. */
export function clampZoom(state: ZoomState): ZoomState {
  const scale = clampScale(state?.scale)
  if (scale <= 1) return { ...ZOOM_FIT }
  const limit = maxOffset(scale)
  const nx = Math.min(limit, Math.max(0, Number(state?.nx) || 0))
  const ny = Math.min(limit, Math.max(0, Number(state?.ny) || 0))
  return { scale, nx, ny }
}

/**
 * Zoom in at a point, keeping that point where the user clicked.
 *
 * `px`/`py` are offsets inside the laid-out image box (the fitted, on-screen
 * size), matching `offsetWidth`/`offsetHeight`. The point under them is
 *
 *     u = nx + px / (w * scale)
 *
 * and after zooming the same point must still sit at `px`, which gives
 *
 *     nx' = nx + (px / w) * (1/scale - 1/scale')
 *
 * Both edges are handled by the clamp: clicking the far right of a 2.5× zoom
 * lands on the last visible column rather than past it.
 */
export function zoomAtPoint(
  state: ZoomState,
  px: number,
  py: number,
  width: number,
  height: number,
  targetScale = ZOOM_STEP,
): ZoomState {
  const from = clampZoom(state)
  const scale = clampScale(targetScale)
  const w = Number(width) > 0 ? Number(width) : 0
  const h = Number(height) > 0 ? Number(height) : 0
  if (!w || !h || scale === from.scale) return from

  const fx = Math.min(1, Math.max(0, Number(px) / w || 0))
  const fy = Math.min(1, Math.max(0, Number(py) / h || 0))
  const nx = from.nx + fx * (1 / from.scale - 1 / scale)
  const ny = from.ny + fy * (1 / from.scale - 1 / scale)
  return clampZoom({ scale, nx, ny })
}

/**
 * Translate the visible region by a drag, in screen pixels.
 *
 * Dragging right must move the picture right, which means showing an earlier
 * part of it: `nx` decreases. The drag is divided by the scaled image size so the
 * picture follows the pointer exactly at any zoom.
 */
export function panBy(state: ZoomState, dx: number, dy: number, width: number, height: number): ZoomState {
  const from = clampZoom(state)
  if (from.scale <= 1) return from
  const w = Number(width) > 0 ? Number(width) : 1
  const h = Number(height) > 0 ? Number(height) : 1
  const nx = from.nx - Number(dx || 0) / (w * from.scale)
  const ny = from.ny - Number(dy || 0) / (h * from.scale)
  return clampZoom({ scale: from.scale, nx, ny })
}

/** Step the scale from the −/fit/+ buttons, keeping the visible centre. */
export function stepZoom(state: ZoomState, direction: -1 | 1 | 0): ZoomState {
  const from = clampZoom(state)
  if (direction === 0) return { ...ZOOM_FIT }
  const scale = clampScale(Number((from.scale + direction * 0.5).toFixed(2)))
  if (scale <= 1) return { ...ZOOM_FIT }
  // Keep the centre of what is currently visible at the centre.
  const centreX = from.nx + 0.5 / from.scale
  const centreY = from.ny + 0.5 / from.scale
  return clampZoom({ scale, nx: centreX - 0.5 / scale, ny: centreY - 0.5 / scale })
}

/**
 * CSS transform for a state, given the image's laid-out size.
 *
 * `transform-origin` must be `0 0`; the translate moves the scaled image so that
 * the normalised top-left of the visible region sits at the box origin.
 */
export function zoomTransform(state: ZoomState, width: number, height: number): {
  translateX: number
  translateY: number
  scale: number
  css: string
} {
  const { scale, nx, ny } = clampZoom(state)
  if (scale <= 1) return { translateX: 0, translateY: 0, scale: 1, css: '' }
  const w = Number(width) > 0 ? Number(width) : 0
  const h = Number(height) > 0 ? Number(height) : 0
  const translateX = Math.round(-nx * w * scale)
  const translateY = Math.round(-ny * h * scale)
  return {
    translateX,
    translateY,
    scale,
    css: `translate(${translateX}px, ${translateY}px) scale(${scale})`,
  }
}

/**
 * Read a remembered state back, or fit if it is missing or malformed.
 *
 * Persisted JSON is untrusted input: an old build wrote `{x, y, scale}` in
 * pixels, and a NaN there would leave the image invisible.
 */
export function parseZoom(raw: string | null | undefined): ZoomState {
  if (!raw) return { ...ZOOM_FIT }
  try {
    const parsed = JSON.parse(raw) as Partial<ZoomState> & { x?: number; y?: number }
    if (typeof parsed.scale !== 'number') return { ...ZOOM_FIT }
    // A pixel state from an older build cannot be converted; start fitted.
    if (typeof parsed.nx !== 'number' || typeof parsed.ny !== 'number') return { ...ZOOM_FIT }
    return clampZoom({ scale: parsed.scale, nx: parsed.nx, ny: parsed.ny })
  } catch {
    return { ...ZOOM_FIT }
  }
}

/** True when the state actually crops the image. */
export function isZoomed(state: ZoomState): boolean {
  return clampZoom(state).scale > 1
}

/**
 * A short label for the zoom control, e.g. `2.5×` or `fit`.
 * Rounded to one decimal so the badge does not jitter while stepping.
 */
export function zoomLabel(state: ZoomState): string {
  const { scale } = clampZoom(state)
  if (scale <= 1) return 'fit'
  return `${Number(scale.toFixed(1))}×`
}
