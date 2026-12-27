/**
 * The floating image viewer.
 *
 * A dashed-off window: the user drags and resizes it, so it can sit beside the
 * roleplay without taking the drawer. All the actual behaviour — gestures,
 * slideshow, remembered framing — lives in `image-stage.ts`, which the sidebar
 * gallery uses too. That is deliberate: the two surfaces must not drift.
 *
 * The only things here are the host float widget, the header row, and the
 * resize grip the host does not provide.
 */

import { createStage, stageCounter, type StageEntry, type StageHandle } from './image-stage'
import { ZOOM_FIT, parseZoom, type ZoomState } from './zoom'

export interface ViewerDeps {
  /** Current gallery contents, newest first is NOT assumed — index order is used as-is. */
  getEntries: () => StageEntry[]
  /** Slideshow cooldown in seconds. */
  getCooldown: () => number
  /** Host float-widget factory. */
  createFloatWidget: (options: {
    width?: number
    height?: number
    initialPosition?: { x: number; y: number }
    snapToEdge?: boolean
    tooltip?: string
  }) => {
    root: HTMLElement
    setSize: (w: number, h: number) => void
    setVisible: (visible: boolean) => void
    isVisible?: () => boolean
    moveTo: (x: number, y: number) => void
    destroy: () => void
  }
  addStyle: (css: string) => () => void
  /**
   * The zoom to keep across images and sessions. Returning a state that is not
   * fitted makes the viewer open already zoomed.
   */
  getZoom?: () => ZoomState | null
  /** Called whenever the user zooms, pans or resets, so the state can be stored. */
  setZoom?: (state: ZoomState) => void
  /**
   * Width of the side panel the viewer is opened from. Subtracted from the
   * opening position and size so the frame does not start underneath it.
   */
  getDrawerWidth?: () => number
}

const MIN_W = 360
const MIN_H = 300
/** The original's lightbox: big, but always inside the viewport. */
const DEFAULT_W_RATIO = 0.7
const DEFAULT_H_RATIO = 0.86
const DEFAULT_MAX_W = 1180
const DEFAULT_MAX_H = 820

/**
 * The size to open at.
 *
 * The SillyTavern original used `min(1180px, 88vw)` by `min(820px, 88vh)`. A
 * fixed 900 px is wrong on a wide window: the host clamps a float widget inside
 * the viewport, so half the frame ends up off-screen behind the edge and the
 * picture looks cropped. This keeps the same "large but bounded" intent using the
 * room that is actually there, less the drawer, so the image is never hidden.
 */
export function defaultViewerSize(viewport: { width: number; height: number }, drawerWidth = 0): {
  width: number
  height: number
} {
  const usableWidth = Math.max(320, viewport.width - Math.max(0, drawerWidth))
  return {
    width: Math.max(MIN_W, Math.min(DEFAULT_MAX_W, Math.round(usableWidth * DEFAULT_W_RATIO))),
    height: Math.max(MIN_H, Math.min(DEFAULT_MAX_H, Math.round(viewport.height * DEFAULT_H_RATIO))),
  }
}

// Re-exported so existing callers and tests keep working after the split.
export { hasNewArrival, nextSlideshowIndex } from './image-stage'

const STYLE = `
.iav-root {
  position: relative; display: flex; flex-direction: column;
  width: 100%; height: 100%; min-height: 0;
  background: #0b0b0b; color: #e8e8e8; overflow: hidden;
  border-radius: 10px; box-sizing: border-box;
}
.iav-head {
  display: flex; align-items: center; gap: 8px; padding: 7px 10px;
  background: linear-gradient(90deg, #1b1410, #12100d);
  border-bottom: 1px solid rgba(255,255,255,.1); flex: 0 0 auto;
  opacity: 0; transition: opacity .18s;
}
.iav-root:hover .iav-head, .iav-root.iav-pinned .iav-head { opacity: 1; }
.iav-title { flex: 1; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.iav-count { font-size: 10px; color: #a7a7a7; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.iav-head button {
  background: #2a1d14; border: 1px solid #6d4c2a; color: #f0d3ac;
  border-radius: 6px; padding: 3px 8px; font-size: 11px; cursor: pointer;
}
.iav-head button:hover { background: #3a2718; }

/* Stage: black surround + contain, so wide art is letterboxed, never stretched.
   The stage takes the PICTURE's aspect ratio (set from JS as an inline
   aspect-ratio), capped by the box, so a portrait image does not sit in a
   landscape frame with black bars on both sides. The buttons live on the
   stage, so they end up on the picture's own band. */
.iav-stage {
  position: relative;
  /* JS sets an explicit width/height for the contained picture, so the stage is
     exactly the image's shape and nothing is wasted around it. flex must not
     grow it: 0 0 auto keeps the JS size, or the picture sits in a taller box. */
  flex: 0 0 auto;
  align-self: center;
  margin: auto;
  max-width: 100%;
  max-height: 100%;
  display: flex; align-items: center; justify-content: center;
  background: #000; overflow: hidden;
}
/* While zoomed the crop is arbitrary, so the stage returns to the full box.
   The inline width/height JS sets while fitted need !important to be beaten. */
.iav-stage.zoomed { flex: 1 1 auto; width: 100% !important; height: auto !important; align-self: stretch; aspect-ratio: auto; }
.iav-img {
  max-width: 100%; max-height: 100%; width: auto; height: auto;
  object-fit: contain; display: block; cursor: zoom-in;
  transform-origin: 0 0; user-select: none; -webkit-user-drag: none;
  touch-action: none;
}
.iav-stage.zoomed .iav-img { cursor: grab; }
.iav-stage.panning .iav-img { cursor: grabbing; }
.iav-nav {
  position: absolute; top: 50%; transform: translateY(-50%);
  width: 34px; height: 54px; display: flex; align-items: center; justify-content: center;
  background: rgba(20,16,12,.72); border: 1px solid rgba(255,255,255,.16);
  color: #f0d3ac; font-size: 22px; line-height: 1; cursor: pointer;
  border-radius: 8px; opacity: 0; transition: opacity .15s;
}
.iav-stage:hover .iav-nav { opacity: 1; }
.iav-nav:disabled { opacity: .18; cursor: default; }
.iav-prev { left: 8px; }
.iav-next { right: 8px; }
.iav-play {
  position: absolute; right: 8px; bottom: 8px;
  width: 34px; height: 34px; border-radius: 50%; cursor: pointer;
  background: rgba(20,16,12,.8); border: 1px solid rgba(255,255,255,.2);
  color: #f0d3ac; font-size: 15px; line-height: 1; opacity: 0; transition: opacity .15s;
}
.iav-stage:hover .iav-play, .iav-play.playing { opacity: 1; }
.iav-play.playing { border-color: #b3383a; color: #ff8f8f; }
.iav-zoom-badge {
  position: absolute; left: 8px; bottom: 8px; padding: 2px 8px;
  font-size: 10px; border-radius: 999px; cursor: pointer;
  background: rgba(20,16,12,.8); border: 1px solid rgba(255,255,255,.2); color: #f0d3ac;
  opacity: 0; transition: opacity .15s;
}
.iav-stage:hover .iav-zoom-badge, .iav-stage.zoomed .iav-zoom-badge { opacity: 1; }
.iav-foot {
  display: flex; align-items: center; gap: 6px; padding: 5px 8px;
  background: #12100d; border-top: 1px solid rgba(255,255,255,.1); flex: 0 0 auto;
  min-height: 26px;
}
.iav-foot button {
  background: #241a12; border: 1px solid #4e3823; color: #e9d3b3;
  border-radius: 5px; padding: 1px 7px; font-size: 11px; cursor: pointer;
}
.iav-foot button:hover { background: #35251a; }
.iav-root.details-hidden .iav-foot { display: none; }
.iav-grip {
  position: absolute; right: 0; bottom: 0; width: 16px; height: 16px;
  cursor: nwse-resize; z-index: 5;
  background: linear-gradient(135deg, transparent 45%, rgba(240,211,172,.5) 45%, rgba(240,211,172,.5) 55%, transparent 55%);
}
`

/** The inline icon/close row the float widget draws above the stage. */
export function createViewer(deps: ViewerDeps): {
  open: (index: number) => void
  close: () => void
  isOpen: () => boolean
  refresh: () => void
  destroy: () => void
} {
  const removeStyle = deps.addStyle(STYLE)

  let widget: ReturnType<ViewerDeps['createFloatWidget']> | null = null
  let root: HTMLElement | null = null
  let stage: StageHandle | null = null
  let size = { w: DEFAULT_MAX_W, h: DEFAULT_MAX_H }

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  function button(label: string, cls: string, title: string): HTMLButtonElement {
    const node = el('button', cls, label)
    node.title = title
    node.type = 'button'
    return node
  }

  function ensureWidget(): void {
    if (widget) return
    // Opening size follows the room actually available, so the frame is never
    // clamped half off-screen by the host. The drawer is subtracted because the
    // image viewer is opened from it.
    const drawer = typeof deps.getDrawerWidth === 'function' ? deps.getDrawerWidth() : 0
    const fitted = defaultViewerSize({ width: window.innerWidth, height: window.innerHeight }, drawer)
    size = { w: fitted.width, h: fitted.height }
    widget = deps.createFloatWidget({
      width: size.w,
      height: size.h,
      // Centre in the area left of the drawer, not in the whole viewport.
      initialPosition: {
        x: Math.max(20, Math.round((window.innerWidth - drawer - size.w) / 2)),
        y: Math.max(20, Math.round((window.innerHeight - size.h) / 2)),
      },
      snapToEdge: false,
      tooltip: 'Image viewer',
    })
    // The host's content box does not stretch children.
    widget.root.style.height = '100%'
    widget.root.style.display = 'flex'
    widget.root.style.minHeight = '0'
    root = el('div', 'iav-root')
    widget.root.appendChild(root)
  }

  /** The header the float surface owns; the sidebar has its own. */
  function buildHead(): HTMLElement {
    const head = el('div', 'iav-head')
    const title = el('span', 'iav-title', 'Image')
    const count = el('span', 'iav-count', 'waiting for an image')
    const closeBtn = button('✕', '', 'Close viewer')
    closeBtn.addEventListener('click', () => api.close())
    head.append(title, count, closeBtn)
    return head
  }

  /** Keep the header in step with the stage without rebuilding the stage. */
  function syncHead(): void {
    if (!root) return
    const head = root.querySelector('.iav-head')
    if (!head) return
    const list = deps.getEntries() ?? []
    const at = stage?.index() ?? 0
    const title = head.querySelector('.iav-title')
    const count = head.querySelector('.iav-count')
    if (title) title.textContent = list.length ? `Image ${Math.min(at + 1, list.length)}` : 'Image'
    if (count) count.textContent = stageCounter(at, list.length)
  }

  function mount(): void {
    if (!root || stage) return
    const head = buildHead()
    const body = el('div', 'iav-body')
    const grip = buildGrip()
    root.append(head, body, grip)
    body.style.cssText = 'flex:1 1 auto;min-height:0;display:flex;flex-direction:column;'
    stage = createStage(body, {
      getEntries: () => deps.getEntries() ?? [],
      getCooldown: () => deps.getCooldown(),
      getZoom: () => deps.getZoom?.() ?? { ...ZOOM_FIT },
      // The float viewer inherits the remembered framing: it reopens at the size
      // you left it, so the detail you were inspecting is still the right one.
      restoreZoom: () => true,
      setZoom: (state) => deps.setZoom?.(state),
      onClose: () => api.close(),
      createButton: button,
      createEl: el,
    })
    // Any navigation inside the stage must refresh the counter.
    body.addEventListener('click', () => window.setTimeout(syncHead, 0))
    syncHead()
  }

  /** Bottom-right resize grip; drives widget.setSize (the host has none). */
  function buildGrip(): HTMLElement {
    const grip = el('div', 'iav-grip') as HTMLDivElement
    grip.title = 'Drag to resize'
    grip.setAttribute('data-spindle-float-resize-handle', '')
    grip.addEventListener('pointerdown', (event: PointerEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const startX = event.clientX
      const startY = event.clientY
      const startW = size.w
      const startH = size.h
      // Synthetic/edge-case pointers can reject capture; never let that abort
      // the resize itself.
      try {
        grip.setPointerCapture(event.pointerId)
      } catch {
        /* capture unsupported */
      }
      let pending = { w: startW, h: startH }
      let frame = 0

      const paint = () => {
        frame = 0
        try {
          widget!.setSize(pending.w, pending.h)
        } catch {
          /* host without setSize */
        }
      }

      const onMove = (move: PointerEvent) => {
        pending = {
          w: Math.max(MIN_W, Math.min(window.innerWidth - 40, startW + (move.clientX - startX))),
          h: Math.max(MIN_H, Math.min(window.innerHeight - 40, startH + (move.clientY - startY))),
        }
        if (!frame) frame = window.requestAnimationFrame(paint)
      }

      const onUp = () => {
        if (frame) window.cancelAnimationFrame(frame)
        frame = 0
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        try {
          grip.releasePointerCapture(event.pointerId)
        } catch {
          /* already released */
        }
        size = pending
        // Apply the final size directly: a queued animation frame may never run
        // in a background tab, which would leave the window unmoved.
        try {
          widget!.setSize(pending.w, pending.h)
        } catch {
          /* host without setSize */
        }
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    })
    return grip
  }

  const api = {
    open(at: number): void {
      ensureWidget()
      mount()
      // The zoom is intentionally kept: it is the remembered framing, and the
      // gallery is almost always one resolution.
      stage?.show(Math.max(0, at))
      syncHead()
      try {
        widget!.setVisible(true)
      } catch {
        /* older host */
      }
    },
    close(): void {
      try {
        widget?.setVisible(false)
      } catch {
        /* older host */
      }
    },
    isOpen(): boolean {
      try {
        return Boolean(widget?.isVisible?.())
      } catch {
        return false
      }
    },
    /** Gallery changed: keep the same image where possible, follow new arrivals. */
    refresh(): void {
      if (!widget || !stage) return
      stage.refresh()
      syncHead()
    },
    destroy(): void {
      stage?.destroy()
      stage = null
      try {
        widget?.destroy()
      } catch {
        /* host already tore it down */
      }
      widget = null
      root = null
      removeStyle()
    },
  }

  // `parseZoom` is imported for callers that store the zoom as JSON.
  void parseZoom

  return api
}
