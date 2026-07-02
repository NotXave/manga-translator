import type { OcrRegion } from '../utils/types'

export interface LayerLangs {
  from: string
  to: string
}

interface LayerEntry {
  layer: HTMLElement
  img: HTMLImageElement
  resizeObserver: ResizeObserver
}

function splitIntoWordSpans(text: string, className: string): DocumentFragment {
  const frag = document.createDocumentFragment()
  const parts = text.split(/(\s+)/)
  for (const part of parts) {
    if (!part) continue
    if (/^\s+$/.test(part)) {
      frag.appendChild(document.createTextNode(' '))
      continue
    }
    const span = document.createElement('span')
    span.className = className
    // Strip surrounding punctuation for the lookup word, keep it in display
    span.dataset.word = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || part
    span.textContent = part
    frag.appendChild(span)
  }
  return frag
}

export class OverlayRenderer {
  private layers = new Map<string, LayerEntry>()

  private createLayer(img: HTMLImageElement, imageId: string): HTMLElement | null {
    this.removeLayer(imageId)

    const parent = img.parentElement
    if (!parent) return null
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative'
    }

    const layer = document.createElement('div')
    layer.className = 'mt-layer'
    layer.dataset.imageId = imageId

    const position = () => {
      layer.style.left = `${img.offsetLeft}px`
      layer.style.top = `${img.offsetTop}px`
      layer.style.width = `${img.offsetWidth}px`
      layer.style.height = `${img.offsetHeight}px`
    }
    position()

    const resizeObserver = new ResizeObserver(position)
    resizeObserver.observe(img)

    parent.appendChild(layer)
    this.layers.set(imageId, { layer, img, resizeObserver })
    return layer
  }

  private applyBox(el: HTMLElement, bbox: { x: number; y: number; w: number; h: number }, nw: number, nh: number) {
    el.style.left = `${(bbox.x / nw) * 100}%`
    el.style.top = `${(bbox.y / nh) * 100}%`
    el.style.width = `${(bbox.w / nw) * 100}%`
    el.style.height = `${(bbox.h / nh) * 100}%`
  }

  /** Word-click mode: invisible clickable spans over the original text. */
  renderWordLayer(img: HTMLImageElement, imageId: string, regions: OcrRegion[], langs: LayerLangs): void {
    const layer = this.createLayer(img, imageId)
    if (!layer) return
    layer.dataset.from = langs.from
    layer.dataset.to = langs.to

    const nw = img.naturalWidth || 1
    const nh = img.naturalHeight || 1

    for (const region of regions) {
      const regionEl = document.createElement('div')
      regionEl.className = 'mt-region'
      regionEl.dataset.regionId = region.id
      regionEl.dataset.context = region.text

      // Server OCR (Japanese) has no word boxes — whole lines are the
      // clickable unit instead.
      const units = region.words.length > 0 ? region.words : region.lines
      for (const unit of units) {
        const span = document.createElement('span')
        span.className = 'mt-word mt-oword'
        span.dataset.word = unit.text
        span.textContent = unit.text
        this.applyBox(span, unit.bbox, nw, nh)
        regionEl.appendChild(span)
      }
      layer.appendChild(regionEl)
    }
  }

  /**
   * Full-page mode: opaque patches over each bubble, filled with the
   * translated text once it arrives. Translated words are clickable with
   * their own language pair (reading language → native language).
   */
  renderFullLayer(
    img: HTMLImageElement,
    imageId: string,
    regions: OcrRegion[],
    patchLangs: LayerLangs,
  ): void {
    const layer = this.createLayer(img, imageId)
    if (!layer) return

    const nw = img.naturalWidth || 1
    const nh = img.naturalHeight || 1

    for (const region of regions) {
      const patch = document.createElement('div')
      patch.className = 'mt-patch mt-pending'
      patch.dataset.regionId = region.id
      patch.dataset.from = patchLangs.from
      patch.dataset.to = patchLangs.to
      if (region.bgColor) patch.dataset.bg = region.bgColor
      patch.title = region.text
      this.applyBox(patch, region.bbox, nw, nh)
      layer.appendChild(patch)
    }
  }

  private applyPatchColor(patch: HTMLElement): void {
    const bg = patch.dataset.bg
    if (!bg) return
    const m = bg.match(/rgb\((\d+),(\d+),(\d+)\)/)
    if (!m) return
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b
    patch.style.background = bg
    patch.style.color = luminance > 140 ? '#111' : '#fff'
    patch.style.boxShadow = `0 0 0 3px ${bg}, 0 1px 4px rgba(0,0,0,0.25)`
  }

  fillPatch(imageId: string, regionId: string, translatedText: string): void {
    const entry = this.layers.get(imageId)
    if (!entry) return
    const patch = entry.layer.querySelector(`.mt-patch[data-region-id="${regionId}"]`) as HTMLElement | null
    if (!patch) return

    patch.classList.remove('mt-pending')
    this.applyPatchColor(patch)
    patch.dataset.context = translatedText
    patch.textContent = ''

    // Inline wrapper: a flex patch would swallow whitespace-only text nodes,
    // gluing the words together.
    const textWrap = document.createElement('span')
    textWrap.className = 'mt-patch-text'
    textWrap.appendChild(splitIntoWordSpans(translatedText, 'mt-word mt-tword'))
    patch.appendChild(textWrap)

    // Hover the eye to peek at the original bubble
    const peek = document.createElement('span')
    peek.className = 'mt-peek'
    peek.textContent = '👁'
    peek.title = 'Peek at original'
    patch.appendChild(peek)

    this.fitText(patch)
  }

  /** Grow the font to fill the patch, then shrink until it fits. */
  private fitText(patch: HTMLElement): void {
    const overflows = () =>
      patch.scrollHeight > patch.clientHeight + 2 || patch.scrollWidth > patch.clientWidth + 2

    const max = Math.max(12, Math.min(34, Math.floor(patch.clientHeight / 2)))
    let size = 12
    patch.style.fontSize = `${size}px`
    while (size < max && !overflows()) {
      size += 2
      patch.style.fontSize = `${size}px`
    }
    while (size > 7 && overflows()) {
      size--
      patch.style.fontSize = `${size}px`
    }
  }

  getLayer(imageId: string): HTMLElement | null {
    return this.layers.get(imageId)?.layer ?? null
  }

  removeLayer(imageId: string): void {
    const entry = this.layers.get(imageId)
    if (!entry) return
    entry.resizeObserver.disconnect()
    entry.layer.remove()
    this.layers.delete(imageId)
  }

  removeAll(): void {
    for (const id of Array.from(this.layers.keys())) {
      this.removeLayer(id)
    }
  }
}
