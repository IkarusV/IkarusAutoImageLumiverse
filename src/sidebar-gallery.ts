/**
 * The gallery as a drawer tab.
 *
 * Why this exists next to the floating viewer: a float widget has to hover over
 * the roleplay, and the host will push or clip it against the drawer, so on a
 * narrow window the image and the text fight for the same pixels. A drawer tab is
 * *inside* the layout instead — the chat column shrinks and both stay readable.
 *
 * Everything interactive is the shared stage (`image-stage.ts`), so this is the
 * same viewer with different chrome:
 *
 *   grid  -> click a thumbnail to view it full-size in the drawer
 *   stage -> arrows, slideshow, zoom at the click point, remembered framing
 *
 * The drawer sizes the tab, so nothing here sets a width: the stage is a flex
 * column and the image uses `contain`, which is what makes any aspect ratio fit
 * whatever width the user drags the sidebar to.
 */

import { createStage, stageCounter, type StageEntry, type StageHandle } from './image-stage'
import { ZOOM_FIT, type ZoomState } from './zoom'

export interface SidebarGalleryDeps {
  /** Gallery contents, newest first, exactly as the studio grid shows them. */
  getEntries: () => StageEntry[]
  getCooldown: () => number
  getZoom?: () => ZoomState | null
  setZoom?: (state: ZoomState) => void
  /** Ask the host for the tab; the wrapper decides which surface to show. */
  onClose: () => void
  /** Delete one image from this chat's gallery. */
  onDelete?: (url: string) => void
  /** Open the image in the floating viewer instead. */
  onOpenFloat?: (index: number) => void
  /** Ask for a fresh read of the current chat's gallery. */
  onRequestRefresh?: () => void
  /** Title for the header, e.g. the character name. */
  getTitle: () => string
  /**
   * The standalone "Auto" switch (settings.standalone.autoGenerate).
   *
   * It used to live only in the floating studio's toolbar, so switching auto
   * image generation on/off meant opening that window every time. The gallery
   * tab is the other place the images already are, so the same switch is here.
   */
  getAuto?: () => boolean
  setAuto?: (value: boolean) => void
}

export interface SidebarGalleryHandle {
  root: HTMLElement
  /** Show a specific image (used when a thumbnail is clicked). */
  show: (index: number) => void
  /** Return to the thumbnail grid. */
  showGrid: () => void
  /** Gallery changed (new generation, deletion). */
  refresh: () => void
  /** Switch to the grid, e.g. when the tab is activated. */
  activate: () => void
  destroy: () => void
}

export function createSidebarGallery(deps: SidebarGalleryDeps): SidebarGalleryHandle {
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

  const root = el('div', 'iasg-root')

  const head = el('div', 'iasg-head')
  const titleNode = el('span', 'iasg-title', 'Gallery')
  const countNode = el('span', 'iasg-count', '')
  const backBtn = button('‹ Grid', 'iasg-btn', 'Back to the thumbnails')
  const floatBtn = button('⧉', 'iasg-btn', 'Open in the floating viewer')
  const closeBtn = button('✕', 'iasg-btn', 'Close the image')
  // The gallery is files on disk; the panel cannot know one appeared or went
  // away outside it, and a chat switch is not the only way the set changes.
  const refreshBtn = button('⟳', 'iasg-btn', 'Re-read this chat\'s images')
  refreshBtn.addEventListener('click', () => {
    deps.onRequestRefresh?.()
    refreshBtn.classList.add('iasg-spin')
    window.setTimeout(() => refreshBtn.classList.remove('iasg-spin'), 600)
  })

  // The auto-generation switch, right in the gallery header: the gallery tab is
  // where the images are, so it is where the user looks for "Auto" too.
  const autoWrap = el('label', 'iasg-auto')
  autoWrap.title =
    'Auto image generation: when on, every new assistant reply automatically produces its images, in story order. Same switch as the studio\'s Auto checkbox.'
  const autoBox = el('input') as HTMLInputElement
  autoBox.type = 'checkbox'
  autoBox.className = 'iasg-auto-box'
  autoBox.checked = Boolean(deps.getAuto?.())
  autoBox.addEventListener('change', () => {
    deps.setAuto?.(autoBox.checked)
    paintHead()
  })
  const autoPill = el('span', 'iasg-auto-on', 'on')
  autoWrap.append(autoBox, document.createTextNode(' Auto'), autoPill)

  head.append(titleNode, countNode, autoWrap, refreshBtn, backBtn, floatBtn, closeBtn)
  root.appendChild(head)

  const body = el('div', 'iasg-body')
  root.appendChild(body)

  let stage: StageHandle | null = null
  let showingStage = false

  function entries(): StageEntry[] {
    return deps.getEntries() ?? []
  }

  function paintHead(): void {
    const list = entries()
    titleNode.textContent = deps.getTitle() || 'Gallery'
    countNode.textContent = showingStage
      ? stageCounter(stage?.index() ?? 0, list.length)
      : `${list.length} image${list.length === 1 ? '' : 's'}`
    backBtn.style.display = showingStage ? '' : 'none'
    floatBtn.style.display = showingStage ? '' : 'none'
    closeBtn.style.display = showingStage ? '' : 'none'
    // The Auto switch can change elsewhere (the studio, another gallery), so
    // every repaint reads the truth instead of trusting the last click.
    const autoOn = Boolean(deps.getAuto?.())
    if (autoBox.checked !== autoOn) autoBox.checked = autoOn
    autoPill.style.display = autoOn ? '' : 'none'
  }

  /**
   * The thumbnail grid, mirroring the studio's so the two do not feel like
   * different features. Newest first, as stored.
   */
  function paintGrid(): void {
    showingStage = false
    stage?.destroy()
    stage = null
    body.textContent = ''
    body.classList.remove('iasg-stage-body')
    body.classList.add('iasg-grid')

    const list = entries()
    if (!list.length) {
      body.appendChild(el('div', 'iai-hint', 'No images in this chat yet. Generate one to see it here.'))
      paintHead()
      return
    }

    list.forEach((entry, at) => {
      const figure = el('figure', 'iai-studio-cell')
      const img = el('img', 'iai-thumb') as HTMLImageElement
      img.src = entry.url
      img.loading = 'lazy'
      img.alt = entry.prompt || 'generated image'
      img.addEventListener('click', () => api.show(at))

      const caption = el('figcaption')
      const del = button('✕', 'iai-btn danger', 'Delete image')
      del.addEventListener('click', (event) => {
        event.stopPropagation()
        deps.onDelete?.(entry.url)
      })
      caption.append(del)
      figure.append(img, caption)
      body.appendChild(figure)
    })
    paintHead()
  }

  /** Full-size view in the drawer. Sized by the drawer, never by us. */
  function paintStage(at: number): void {
    showingStage = true
    body.textContent = ''
    body.classList.remove('iasg-grid')
    body.classList.add('iasg-stage-body')
    stage = createStage(body, {
      getEntries: entries,
      getCooldown: () => deps.getCooldown(),
      getZoom: () => deps.getZoom?.() ?? { ...ZOOM_FIT },
      // A drawer is narrow and its width is the user's to drag. Inheriting a
      // remembered 2.5x here would open the image cropped to a corner, so the
      // sidebar always starts fitted; the contrast here is all in the chips.
      restoreZoom: () => false,
      setZoom: (state) => deps.setZoom?.(state),
      onClose: () => deps.onClose(),
      createButton: button,
      createEl: el,
    })
    stage.show(at)
    paintHead()
    // The stage owns its own chrome, but the counter in the tab header follows it.
    body.addEventListener('click', () => window.setTimeout(paintHead, 0))
  }

  backBtn.addEventListener('click', () => paintGrid())
  closeBtn.addEventListener('click', () => paintGrid())
  floatBtn.addEventListener('click', () => {
    const at = stage?.index() ?? 0
    deps.onOpenFloat?.(at)
  })

  const api: SidebarGalleryHandle = {
    root,
    show(at: number): void {
      paintStage(at)
    },
    showGrid(): void {
      paintGrid()
    },
    refresh(): void {
      if (!showingStage) {
        paintGrid()
        return
      }
      stage?.refresh()
      paintHead()
    },
    activate(): void {
      // Reopening the tab shows the grid: landing on a full-size image with no
      // context is confusing after the chat moved on.
      paintGrid()
    },
    destroy(): void {
      stage?.destroy()
      stage = null
      showingStage = false
      root.remove()
    },
  }

  paintGrid()
  return api
}
