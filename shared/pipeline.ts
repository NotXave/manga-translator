import type { SiteAdapter } from '../sites/adapter'
import type { Settings, OcrEvent, OcrRequest, OcrRegion, Message } from '../utils/types'
import { OverlayRenderer } from './overlay-renderer'

interface TrackedImage {
  img: HTMLImageElement
  url: string
  requested: boolean
  regions: OcrRegion[] | null
  translations: Map<string, string> | null
  translating: boolean
  badge: HTMLElement | null
}

export class Pipeline {
  private port: ReturnType<typeof browser.runtime.connect> | null = null
  private renderer = new OverlayRenderer()
  private tracked = new Map<string, TrackedImage>()
  private idSeq = 0
  private intersection: IntersectionObserver
  private stopAdapter: (() => void) | null = null
  private banner: HTMLElement | null = null

  constructor(
    private adapter: SiteAdapter,
    private settings: Settings,
  ) {
    // OCR images shortly before they scroll into view
    this.intersection = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const imageId = (entry.target as HTMLElement).dataset.mtId
          if (imageId) this.requestOcr(imageId)
        }
      },
      { rootMargin: '800px' },
    )
  }

  start(): void {
    this.stopAdapter = this.adapter.observe(imgs => {
      for (const img of imgs) this.track(img)
    })
  }

  stop(): void {
    this.stopAdapter?.()
    this.intersection.disconnect()
    this.renderer.removeAll()
    this.port?.disconnect()
    this.port = null
    this.tracked.clear()
    this.banner?.remove()
    this.banner = null
  }

  updateSettings(settings: Settings): void {
    const ocrLangChanged = settings.sourceLanguage !== this.settings.sourceLanguage
    const targetsChanged =
      settings.readingLanguage !== this.settings.readingLanguage ||
      settings.nativeLanguage !== this.settings.nativeLanguage
    const modeChanged = settings.mode !== this.settings.mode
    this.settings = settings

    if (settings.mode === 'off') {
      this.renderer.removeAll()
      return
    }

    if (ocrLangChanged) {
      this.renderer.removeAll()
      for (const t of this.tracked.values()) {
        t.requested = false
        t.regions = null
        t.translations = null
      }
      for (const [id, t] of this.tracked) {
        if (this.isNearViewport(t.img)) this.requestOcr(id)
      }
      return
    }

    if (targetsChanged) {
      for (const t of this.tracked.values()) t.translations = null
    }

    if (modeChanged || targetsChanged) {
      for (const [id, t] of this.tracked) {
        if (t.regions) this.render(id)
        else if (!t.requested && this.isNearViewport(t.img)) this.requestOcr(id)
      }
    }
  }

  private isNearViewport(img: HTMLImageElement): boolean {
    const r = img.getBoundingClientRect()
    return r.bottom > -800 && r.top < window.innerHeight + 800
  }

  private track(img: HTMLImageElement): void {
    const imageId = `img${this.idSeq++}`
    img.dataset.mtId = imageId
    const url = this.adapter.getImageUrl(img)
    this.tracked.set(imageId, {
      img,
      url,
      requested: false,
      regions: null,
      translations: null,
      translating: false,
      badge: null,
    })
    console.log(`[MT] tracking ${imageId}: ${url.slice(0, 120)}`)
    this.intersection.observe(img)
  }

  private async toDataUrl(img: HTMLImageElement, url: string): Promise<string> {
    // blob: URLs belong to the page — the background cannot fetch them.
    try {
      const blob = await (await fetch(url)).blob()
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
      })
    } catch {
      // Fallback: draw the already-decoded image (fails if canvas is tainted)
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d')!.drawImage(img, 0, 0)
      return canvas.toDataURL('image/png')
    }
  }

  private ensurePort() {
    if (this.port) return this.port
    this.port = browser.runtime.connect({ name: 'ocr' })
    this.port.onMessage.addListener((event: OcrEvent) => this.onOcrEvent(event))
    this.port.onDisconnect.addListener(() => {
      this.port = null
      for (const t of this.tracked.values()) {
        if (!t.regions) t.requested = false
      }
    })
    return this.port
  }

  private requestOcr(imageId: string): void {
    if (this.settings.mode === 'off') return
    const t = this.tracked.get(imageId)
    if (!t || t.requested) return
    t.requested = true

    const request: OcrRequest = {
      type: 'OCR_PAGE',
      imageId,
      url: t.url,
      lang: this.settings.sourceLanguage,
    }

    const send = async () => {
      if (t.url.startsWith('blob:') || t.url.startsWith('data:')) {
        try {
          request.dataUrl = await this.toDataUrl(t.img, t.url)
        } catch (err) {
          console.warn(`[MT] could not read image data for ${imageId}:`, err)
          t.requested = false
          return
        }
      }
      console.log(`[MT] OCR requested for ${imageId} (lang: ${request.lang})`)
      this.showBadge(t, request.lang)
      this.ensurePort().postMessage(request)
    }
    void send()
  }

  private showBadge(t: TrackedImage, lang: string): void {
    const parent = t.img.parentElement
    if (!parent || t.badge?.isConnected) return
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative'
    const badge = document.createElement('div')
    badge.className = 'mt-ocr-badge'
    // CPU inference for Japanese takes noticeably longer than Tesseract
    badge.textContent = lang === 'ja' ? '⏳ OCR (Japanese, can take ~1 min)…' : '⏳ OCR…'
    badge.style.left = `${t.img.offsetLeft + 8}px`
    badge.style.top = `${t.img.offsetTop + 8}px`
    parent.appendChild(badge)
    t.badge = badge
  }

  private clearBadge(t: TrackedImage): void {
    t.badge?.remove()
    t.badge = null
  }

  private onOcrEvent(event: OcrEvent): void {
    const t = this.tracked.get(event.imageId)
    if (!t) return

    this.clearBadge(t)

    switch (event.type) {
      case 'REGIONS': {
        console.log(`[MT] ${event.regions.length} text region(s) on ${event.imageId}`)
        t.regions = event.regions
        if (this.settings.mode !== 'off') this.render(event.imageId)
        break
      }
      case 'SERVER_REQUIRED': {
        this.showBanner(
          'Manga Translator: Japanese OCR needs the local companion server. ' +
          'Start it with "python server.py" in the extension’s server folder (see server/README.md), then reload this page.',
        )
        break
      }
      case 'OCR_ERROR': {
        console.warn(`[MT] OCR error on ${event.imageId}: ${event.error}`)
        break
      }
    }
  }

  private render(imageId: string): void {
    const t = this.tracked.get(imageId)
    if (!t?.regions) return

    if (this.settings.mode === 'words') {
      this.renderer.renderWordLayer(t.img, imageId, t.regions, {
        from: this.settings.sourceLanguage,
        to: this.settings.readingLanguage,
      })
      return
    }

    // Full-page mode: patches first (shimmer), then fill as translations arrive.
    // Clicking translated words looks them up reading language → native language.
    this.renderer.renderFullLayer(t.img, imageId, t.regions, {
      from: this.settings.readingLanguage,
      to: this.settings.nativeLanguage,
    })
    void this.translateRegions(imageId)
  }

  private async translateRegions(imageId: string): Promise<void> {
    const t = this.tracked.get(imageId)
    if (!t?.regions || t.regions.length === 0) return

    if (t.translations) {
      for (const region of t.regions) {
        const text = t.translations.get(region.id)
        if (text) this.renderer.fillPatch(imageId, region.id, text)
      }
      return
    }

    if (t.translating) return
    t.translating = true
    try {
      const texts = t.regions.map(r => r.text)
      const msg: Message = {
        type: 'TRANSLATE_BATCH',
        payload: { texts, from: this.settings.sourceLanguage, to: this.settings.readingLanguage },
      }
      const results: string[] = await browser.runtime.sendMessage(msg)
      if (!Array.isArray(results)) return

      const map = new Map<string, string>()
      t.regions.forEach((region, i) => {
        const translated = results[i] || ''
        if (translated) map.set(region.id, translated)
      })
      t.translations = map

      if (this.settings.mode === 'full') {
        for (const region of t.regions) {
          const text = map.get(region.id)
          if (text) this.renderer.fillPatch(imageId, region.id, text)
        }
      }
    } finally {
      t.translating = false
    }
  }

  private showBanner(text: string): void {
    if (this.banner?.isConnected) return
    const banner = document.createElement('div')
    banner.className = 'mt-banner'
    banner.textContent = text
    const close = document.createElement('span')
    close.className = 'mt-banner-close'
    close.textContent = '✕'
    close.addEventListener('click', () => banner.remove())
    banner.appendChild(close)
    document.body.appendChild(banner)
    this.banner = banner
  }
}
