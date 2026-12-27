/**
 * The image stage: everything the floating viewer and the sidebar viewer share.
 *
 * Both surfaces need the same gestures, the same slideshow and the same
 * remembered framing. Only the chrome around them differs: the float widget is
 * dragged and resized by the user, the sidebar tab is sized by the drawer. So the
 * stage, arrows, play button, zoom maths and prompt foot live here, and each
 * surface provides just a host element and a header.
 *
 * `viewer.ts` (float widget) and `sidebar-gallery.ts` (drawer tab) are thin
 * wrappers over this, which is what keeps "nothing really changes" true.
 */

import {
  ZOOM_FIT,
  ZOOM_STEP,
  isZoomed,
  panBy,
  stepZoom,
  zoomAtPoint,
  zoomLabel,
  zoomTransform,
  type ZoomState,
} from './zoom'

export interface StageEntry {
  /** Stable identity, so a refresh can follow the image rather than the slot. */
  id?: string
  url: string
  prompt?: string
  createdAt?: number
}

export interface StageOptions {
  /** Gallery contents in display order (newest first). */
  getEntries: () => StageEntry[]
  /** Slideshow cooldown, in seconds. */
  getCooldown: () => number
  /** The framing to carry across images and sessions. */
  getZoom?: () => ZoomState | null
  /** Called whenever the user zooms, pans or resets. */
  setZoom?: (state: ZoomState) => void
  /**
   * Whether to open on the remembered framing.
   *
   * The float viewer wants it: it is usually reopened at the same size, so the
   * detail you were inspecting is usually still the one you want. In a narrow
   * drawer that same zoom means the picture is cropped to a corner on arrival,
   * which reads as broken — there it starts fitted.
   */
  restoreZoom?: () => boolean
  /** Close request: the float widget hides, the drawer tab shows the grid again. */
  onClose: () => void
  /**
   * Where to draw. `head` receives the chrome and `stage`/`foot` are rebuilt on
   * every image change, so a surface can place its own title row above them.
   */
  createButton: (label: string, cls: string, title: string) => HTMLButtonElement
  createEl: <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => HTMLElementTagNameMap[K]
}

export interface StageHandle {
  /** Switch to an image, keeping the remembered zoom. */
  show: (index: number) => void
  /** Re-read the gallery; follows new arrivals while the slideshow runs. */
  refresh: () => void
  /** Index currently shown. */
  index: () => number
  /** Stop timers and drop listeners. */
  destroy: () => void
  /** True while the slideshow is running. */
  playing: () => boolean
  /** Toggle the slideshow from outside (the sidebar's play button). */
  toggleSlideshow: () => void
  /** Current image, for an "open original" action elsewhere. */
  current: () => StageEntry | null
  /** Release the reader's hold so new arrivals can take over again. */
  unpin: () => void
}

/**
 * Where the slideshow goes next. `null` means "hold and wait": we are on the last
 * image and the set has not grown, which is the original's "waiting for a new
 * image" state rather than wrapping to the start.
 */
export function nextSlideshowIndex(current: number, count: number): number | null {
  if (count <= 0) return null
  // Newest-first list: advancing through the story means a LOWER index, with
  // index 0 the newest image. Holding at 0 waits for the next arrival.
  if (current > 0) return current - 1
  return null
}

/** True when the gallery grew since the slideshow last looked. */
export function hasNewArrival(seenCount: number, count: number): boolean {
  return count > seenCount
}

/**
 * Build the interactive image stage into `host`.
 *
 * The host is emptied on every image change, so it must be a container the
 * surface owns and nothing else lives inside.
 */
export function createStage(host: HTMLElement, options: StageOptions): StageHandle {
  const { createEl: el, createButton: button } = options

  let index = 0
/**
 * The entry the reader is actually looking at.
 *
 * Held by identity, not by index: the gallery is newest-first, so any insertion
 * shifts every index and an index alone would silently point somewhere else.
 * `readerPinned` is false while the slideshow drives, true once a human picks an
 * image - that is the difference between "follow the story" and "leave me here".
 */
let current: StageEntry | null = null
let readerPinned = false
  /**
   * The remembered zoom, or fitted when the surface says so.
   *
   * Kept across images on purpose: most generations share a resolution, so the
   * same framing is usually what the user wants to see again. `restoreZoom` is
   * what lets a narrow surface opt out of inheriting it on open.
   */
  let zoom: ZoomState = (options.restoreZoom?.() ?? true) ? options.getZoom?.() ?? { ...ZOOM_FIT } : { ...ZOOM_FIT }
  let slideshow = false
  let timer: number | null = null
  let lastSeenCount = 0
  /** The resize hook for the image currently on the stage, if any. */
  let resizeCleanup: (() => void) | null = null
  let destroyed = false

  function entries(): StageEntry[] {
    return options.getEntries() ?? []
  }

  function stopTimer(): void {
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
  }

  /**
   * Slideshow: advance on the configured cooldown. At the last image, poll once a
   * second and continue as soon as the gallery grows.
   */
  function schedule(): void {
    stopTimer()
    if (!slideshow || destroyed) return
    const list = entries()
    const hasNext = nextSlideshowIndex(index, list.length) !== null
    const waitMs = Math.max(1, Number(options.getCooldown()) || 5) * 1000

    if (hasNext) {
      timer = window.setTimeout(() => {
        if (!slideshow || destroyed) return
        const next = nextSlideshowIndex(index, entries().length)
        if (next !== null) index = next
        render()
        schedule()
      }, waitMs)
      return
    }

    // End of the list: poll for arrivals without disturbing the current image.
    timer = window.setTimeout(() => {
      if (!slideshow || destroyed) return
      const now = entries()
      if (hasNewArrival(lastSeenCount, now.length)) {
        lastSeenCount = now.length
        // Newest-first: a new arrival is prepended, so it lands at index 0.
        index = 0
        render()
      }
      schedule()
    }, 1000)
  }

  function toggleSlideshow(): void {
    slideshow = !slideshow
    lastSeenCount = entries().length
    if (slideshow) {
      const list = entries()
      if (list.length) index = 0
      render()
      schedule()
    } else {
      stopTimer()
      render()
    }
  }

  /**
   * Push the current zoom onto the image.
   *
   * `transform-origin` is `0 0` (set in the stylesheet) and the translate is
   * computed from the image's laid-out size, which is the *fitted* size — the
   * maths does not care how wide the surface is, only that the state is a
   * fraction of the image. That is why the same state reframes identically on the
   * next picture, in the sidebar, and after a resize.
   */
  function applyZoom(img: HTMLImageElement): void {
    const width = img.clientWidth || img.naturalWidth
    const height = img.clientHeight || img.naturalHeight
    const out = zoomTransform(zoom, width, height)
    img.style.transform = out.css
    const stage = img.parentElement
    if (stage) {
      stage.classList.toggle('zoomed', out.scale > 1)
      const badge = stage.querySelector('.iav-zoom-badge')
      if (badge) badge.textContent = zoomLabel(zoom)
    }
  }

  /** Re-derive the stage shape; called whenever the zoom changes. */
  function refitStage(img: HTMLImageElement): void {
    const stage = img.parentElement
    if (!stage) return
    if (zoom.scale > 1) {
      stage.style.width = ''
      stage.style.height = ''
      return
    }
    const box = stage.parentElement?.getBoundingClientRect()
    if (!box || !box.width || !box.height || !img.naturalWidth || !img.naturalHeight) return
    const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight)
    stage.style.width = `${Math.max(1, Math.round(img.naturalWidth * scale))}px`
    stage.style.height = `${Math.max(1, Math.round(img.naturalHeight * scale))}px`
  }
  /** Store the zoom, but only when the user actually changed it. */
  function commitZoom(next: ZoomState, img?: HTMLImageElement | null): void {
    zoom = next
    if (img) {
      refitStage(img)
      applyZoom(img)
    }
    options.setZoom?.(zoom)
  }

  /**
   * Stage gestures, matching the SillyTavern original:
   *   click             -> zoom into that spot at ZOOM_STEP (or back to fit when zoomed)
   *   drag while zoomed -> pan
   * A drag of more than 4 px counts as a pan, never as a click, so releasing a pan
   * does not also reset the zoom.
   */
  function wireStage(stage: HTMLElement, img: HTMLImageElement): void {
    let pointer: { x: number; y: number; start: ZoomState; moved: boolean } | null = null

    stage.addEventListener('pointerdown', (event: PointerEvent) => {
      if (event.button !== 0) return
      // Clicks on the chrome (arrows, badge, play) are not stage gestures.
      if ((event.target as HTMLElement).closest('button')) return
      pointer = { x: event.clientX, y: event.clientY, start: { ...zoom }, moved: false }
      stage.classList.toggle('panning', isZoomed(zoom))
      try {
        img.setPointerCapture(event.pointerId)
      } catch {
        /* capture unsupported */
      }
      event.preventDefault()
    })

    img.addEventListener('pointermove', (event: PointerEvent) => {
      if (!pointer) return
      const dx = event.clientX - pointer.x
      const dy = event.clientY - pointer.y
      if (Math.abs(dx) + Math.abs(dy) > 4) pointer.moved = true
      if (!pointer.moved || !isZoomed(zoom)) return
      const width = img.clientWidth || img.naturalWidth || 1
      const height = img.clientHeight || img.naturalHeight || 1
      // Pan from the state captured at pointerdown so a long drag does not drift.
      zoom = panBy(pointer.start, dx, dy, width, height)
      applyZoom(img)
    })

    const end = (event: PointerEvent): void => {
      const active = pointer
      pointer = null
      stage.classList.remove('panning')
      try {
        img.releasePointerCapture(event.pointerId)
      } catch {
        /* already released */
      }
      if (!active || active.moved || event.type === 'pointercancel') {
        // A real drag: keep the panned view and remember it once, not per frame.
        if (active?.moved) options.setZoom?.(zoom)
        return
      }
      const width = img.clientWidth || img.naturalWidth || 0
      const height = img.clientHeight || img.naturalHeight || 0
      const next = isZoomed(zoom)
        ? { ...ZOOM_FIT }
        : zoomAtPoint(
            zoom,
            event.clientX - img.getBoundingClientRect().left,
            event.clientY - img.getBoundingClientRect().top,
            width,
            height,
            Math.max(ZOOM_STEP, zoom.scale),
          )
      commitZoom(next, img)
    }

    img.addEventListener('pointerup', end)
    img.addEventListener('pointercancel', end)
  }

  /** Copy the prompt, with a clipboard fallback for non-secure origins. */
  function copyPrompt(text: string, node: HTMLButtonElement): void {
    void (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))).catch(() => {
      const area = document.createElement('textarea')
      area.value = text
      document.body.appendChild(area)
      area.select()
      try {
        document.execCommand('copy')
      } catch {
        /* nothing else to try */
      }
      area.remove()
    })
    node.textContent = '✓'
    window.setTimeout(() => {
      node.textContent = '⧉'
    }, 1200)
  }

  /**
   * Move to an image by hand.
   *
   * Pins the reader so an arriving image cannot move them, and records the entry
   * itself rather than the index, because the index means something different the
   * moment the list grows.
   */
  function goTo(at: number): void {
    const list = entries()
    if (list.length === 0) return
    index = Math.min(Math.max(0, at), list.length - 1)
    current = list[index] ?? null
    readerPinned = true
    // The zoom is deliberately NOT reset: the next picture is almost always the
    // same size, so the spot you are inspecting is still the interesting one.
    render()
    schedule()
  }

  function render(): void {
    if (destroyed) return
    // The stage is about to be rebuilt, so drop the previous image's resize hook.
    if (resizeCleanup) window.removeEventListener('resize', resizeCleanup)
    resizeCleanup = null

    const list = entries()
    // Whatever is about to be drawn is now what the reader is looking at. Keeping
    // this in one place means refresh, nav and show can never disagree.
    current = list[Math.min(index, Math.max(0, list.length - 1))] ?? null
    host.textContent = ''
    host.classList.toggle('iav-pinned', slideshow)

    if (list.length === 0) {
      const stage = el('div', 'iav-stage')
      stage.appendChild(el('div', 'iav-count', 'No images in this chat yet.'))
      host.appendChild(stage)
      return
    }

    index = Math.max(0, Math.min(index, list.length - 1))
    const item = list[index]

    // ---- stage: contained image + hover chrome ----
    const stage = el('div', 'iav-stage')
    const img = el('img', 'iav-img') as HTMLImageElement
    img.src = item.url
    img.alt = item.prompt || 'generated image'
    // `contain` + black stage: ultra-wide art gets bars instead of distortion.
    img.style.objectFit = 'contain'

    /**
     * Size the stage to the picture, inside the box, in both directions.
     *
     * `aspect-ratio` alone does not do this: with `height: auto` a portrait stage
     * computes its height from the width and blows past the box (measured 1762px
     * inside 808px). Computing the contained size directly is the only reliable
     * way, and it is a couple of lines.
     *
     * The result is that a portrait or square picture gets a portrait stage, so
     * the black bars around it collapse and the arrows, badge and play button sit
     * on the picture's band instead of out in the empty black.
     */
    const fitStageToImage = (): void => {
      if (zoom.scale > 1) {
        // Zoomed in: the visible crop may be any shape, so the stage returns to
        // the full box and the transform does the framing.
        stage.style.width = ''
        stage.style.height = ''
        return
      }
      if (!img.naturalWidth || !img.naturalHeight) return
      const box = stage.parentElement?.getBoundingClientRect()
      if (!box || !box.width || !box.height) return
      const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight)
      const w = Math.max(1, Math.round(img.naturalWidth * scale))
      const h = Math.max(1, Math.round(img.naturalHeight * scale))
      stage.style.width = `${w}px`
      stage.style.height = `${h}px`
    }

    const syncZoom = (): void => {
      fitStageToImage()
      applyZoom(img)
    }
    if (img.complete) window.requestAnimationFrame(syncZoom)
    else img.addEventListener('load', syncZoom, { once: true })
    // A surface resize changes the fitted size, so re-derive the transform. The
    // state itself is size independent and does not change.
    const onResize = (): void => applyZoom(img)
    window.addEventListener('resize', onResize)
    resizeCleanup = onResize

    const badge = button(zoomLabel(zoom), 'iav-zoom-badge', 'Click the image to zoom where you click, drag to move, click again to fit')
    badge.addEventListener('click', (event) => {
      event.stopPropagation()
      commitZoom({ ...ZOOM_FIT }, img)
    })
    stage.appendChild(img)
    stage.appendChild(badge)
    wireStage(stage, img)

    // Arrow behaviour. The list STAYS newest-first: with 60+ images the latest
    // must be first, so the grid order is deliberate. Newest-first means a HIGHER
    // index is OLDER, therefore:
    //   `‹` (left)  -> next index, one step toward the OLDEST image
    //   `›` (right) -> previous index, one step toward the NEWEST image
    const older = button('‹', 'iav-nav iav-prev', 'Older image') as HTMLButtonElement
    older.disabled = index >= list.length - 1
    older.addEventListener('click', () => {
      if (index < list.length - 1) goTo(index + 1)
    })

    const newer = button('›', 'iav-nav iav-next', 'Newer image') as HTMLButtonElement
    newer.disabled = index <= 0
    newer.addEventListener('click', () => {
      if (index > 0) goTo(index - 1)
    })

    const play = button(slideshow ? '■' : '▶', `iav-play${slideshow ? ' playing' : ''}`, slideshow ? 'Stop slideshow' : 'Play slideshow')
    play.addEventListener('click', toggleSlideshow)

    stage.append(older, newer, play)

    // ---- foot: zoom controls, open, copy, prompt ----
    const foot = el('div', 'iav-foot')
    const zoomOut = button('−', '', 'Zoom out')
    zoomOut.addEventListener('click', () => commitZoom(stepZoom(zoom, -1), img))
    const zoomFit = button(zoomLabel(zoom), '', 'Reset zoom to fit')
    zoomFit.addEventListener('click', () => commitZoom({ ...ZOOM_FIT }, img))
    const zoomIn = button('+', '', 'Zoom in')
    zoomIn.addEventListener('click', () => commitZoom(stepZoom(zoom, 1), img))
    const open = button('↗', '', 'Open original')
    open.addEventListener('click', () => window.open(item.url, '_blank'))
    const copy = button('⧉', '', 'Copy prompt')
    copy.addEventListener('click', () => copyPrompt(item.prompt ?? '', copy))
    const prompt = el('span', 'iav-count', (item.prompt ?? '').slice(0, 90) || 'no prompt stored')
    prompt.title = item.prompt ?? ''
    foot.append(zoomOut, zoomFit, zoomIn, open, copy, prompt)

    host.append(stage, foot)
  }

  const api: StageHandle = {
    show(at: number): void {
      index = Math.max(0, at)
      // A human chose this image: stop following new arrivals, and remember WHICH
      // image rather than which slot.
      readerPinned = true
      current = entries()[index] ?? null
      // The zoom is intentionally kept: it is the remembered framing, and the
      // gallery is almost always one resolution.
      lastSeenCount = entries().length
      render()
    },
    refresh(): void {
      const list = entries()
      if (list.length === 0) {
        render()
        return
      }
      /**
       * Keep the reader on the image they are looking at.
       *
       * The gallery is newest-first, so a new arrival is PREPENDED: every index
       * shifts by one. Holding the number meant the same index pointed at a
       * different picture, which is the "it jumps to the next image" report - and
       * the clamp below then slid to a third one on the way back.
       *
       * Identity is the entry id, so the cursor is re-found by id. Only when the
       * current image is gone from the list (deleted) does the index fall back.
       */
      if (readerPinned) {
        const wanted = current?.id ?? current?.url ?? ''
        const found = wanted ? list.findIndex((entry) => (entry.id ?? entry.url) === wanted) : -1
        // Clamp both ends: a deleted current image falls to the nearest slot, and
        // the result must never be negative.
        index = found >= 0 ? found : Math.min(Math.max(0, index), list.length - 1)
        // A pinned reader is watching one image; new arrivals must not move it.
        lastSeenCount = list.length
        render()
        return
      }

      if (slideshow && hasNewArrival(lastSeenCount, list.length)) {
        // Following the story: a new image landed at index 0.
        lastSeenCount = list.length
        index = 0
      }
      index = Math.min(index, list.length - 1)
      render()
    },
    index: () => index,
    playing: () => slideshow,
    toggleSlideshow,
    current: () => entries()[index] ?? null,
    /** Give up the pin so the slideshow may follow new arrivals again. */
    unpin(): void {
      readerPinned = false
      lastSeenCount = entries().length
    },
    destroy(): void {
      destroyed = true
      stopTimer()
      if (resizeCleanup) window.removeEventListener('resize', resizeCleanup)
      resizeCleanup = null
      host.textContent = ''
    },
  }

  render()
  return api
}

/** Count label shared by both surfaces: `3 / 73`. */
export function stageCounter(index: number, count: number): string {
  if (!count) return 'waiting for an image'
  return `${Math.min(index + 1, count)} / ${count}`
}
