import type { VocabEntry, OcrRequest, OcrEvent, OcrRegion } from '../utils/types'
import { translate, translateBatch } from '../utils/translate'
import { getSettings, saveVocabularyEntry, getVocabulary, exportVocabularyCsv } from '../utils/storage'
import { lookupWiktionary } from '../utils/dictionary'
import { lookupReverso } from '../utils/reverso'
import { toTesseractLangs } from '../utils/ocr/langs'
import { checkServerHealth, serverOcr, serverDetect } from '../utils/ocr/server-client'

// ── Tesseract backend ───────────────────────────────────────
// Firefox MV2: persistent background page can host the Tesseract worker.
// Chrome MV3: service workers cannot spawn workers → offscreen document.

const isFirefox = import.meta.env.FIREFOX

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk))
  }
  return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`
}

let offscreenReady: Promise<void> | null = null

function ensureOffscreen(): Promise<void> {
  if (!offscreenReady) {
    offscreenReady = (async () => {
      const offscreen = (globalThis as any).chrome?.offscreen
      if (!offscreen) throw new Error('offscreen API unavailable')
      if (await offscreen.hasDocument?.()) return
      await offscreen.createDocument({
        url: browser.runtime.getURL('/offscreen.html'),
        reasons: ['WORKERS'],
        justification: 'Runs the Tesseract OCR engine in a web worker',
      })
    })().catch(err => {
      offscreenReady = null
      throw err
    })
  }
  return offscreenReady
}

async function offscreenOcr(blob: Blob, lang: string, mode: 'page' | 'crop', ox = 0, oy = 0): Promise<OcrRegion[]> {
  await ensureOffscreen()
  const dataUrl = await blobToDataUrl(blob)
  const resp: any = await browser.runtime.sendMessage({
    type: 'OFFSCREEN_OCR',
    payload: { dataUrl, lang, mode, ox, oy },
  })
  if (!resp || resp.error) throw new Error(resp?.error || 'offscreen OCR: no response')
  return resp.regions as OcrRegion[]
}

async function tesseractOcr(blob: Blob, lang: string): Promise<OcrRegion[]> {
  if (isFirefox) {
    const { recognizePage } = await import('../utils/ocr/tesseract-host')
    return recognizePage(blob, lang)
  }
  return offscreenOcr(blob, lang, 'page')
}

async function tesseractCropOcr(blob: Blob, lang: string, ox: number, oy: number): Promise<OcrRegion[]> {
  if (isFirefox) {
    const { recognizeCrop } = await import('../utils/ocr/tesseract-host')
    return recognizeCrop(blob, lang, ox, oy)
  }
  return offscreenOcr(blob, lang, 'crop', ox, oy)
}

/**
 * Hybrid tier for latin-script manga: the server's comic-text-detector finds
 * the bubbles (whole-page Tesseract segmentation is unreliable on busy manga
 * art), then Tesseract reads each cropped bubble — which it does well.
 */
async function hybridOcr(blob: Blob, lang: string, serverUrl: string): Promise<OcrRegion[]> {
  const detected = await serverDetect(serverUrl, blob)
  if (detected.length === 0) return []

  const bmp = await createImageBitmap(blob)
  const out: OcrRegion[] = []
  let seq = 0
  try {
    for (const det of detected) {
      const pad = Math.round(Math.max(det.bbox.w, det.bbox.h) * 0.06) + 4
      const x = Math.max(0, det.bbox.x - pad)
      const y = Math.max(0, det.bbox.y - pad)
      const w = Math.min(bmp.width - x, det.bbox.w + pad * 2)
      const h = Math.min(bmp.height - y, det.bbox.h + pad * 2)
      if (w < 8 || h < 8) continue

      const canvas = new OffscreenCanvas(w, h)
      canvas.getContext('2d')!.drawImage(bmp, x, y, w, h, 0, 0, w, h)
      const cropBlob = await canvas.convertToBlob({ type: 'image/png' })

      for (const region of await tesseractCropOcr(cropBlob, lang, x, y)) {
        region.id = `r${seq++}`
        out.push(region)
      }
    }
  } finally {
    bmp.close()
  }
  return out
}

// ── OCR pipeline (long-lived Port per tab) ──────────────────

const ocrCache = new Map<string, OcrRegion[]>() // key: url|lang

function cacheOcr(key: string, regions: OcrRegion[]) {
  ocrCache.set(key, regions)
  if (ocrCache.size > 60) {
    const firstKey = ocrCache.keys().next().value
    if (firstKey) ocrCache.delete(firstKey)
  }
}

const MAX_CONCURRENT_OCR = 2
let activeOcrJobs = 0
const ocrQueue: (() => Promise<void>)[] = []

function enqueueOcr(job: () => Promise<void>) {
  ocrQueue.push(job)
  pumpOcrQueue()
}

function pumpOcrQueue() {
  while (activeOcrJobs < MAX_CONCURRENT_OCR && ocrQueue.length > 0) {
    const job = ocrQueue.shift()!
    activeOcrJobs++
    job().finally(() => {
      activeOcrJobs--
      pumpOcrQueue()
    })
  }
}

async function fetchImageBlob(url: string): Promise<Blob> {
  const resp = await fetch(url, { credentials: 'omit' })
  if (!resp.ok) throw new Error(`image fetch HTTP ${resp.status}`)
  return await resp.blob()
}

/** Sample pixels around each region's border to find the bubble color. */
async function annotateRegionColors(blob: Blob, regions: OcrRegion[]): Promise<void> {
  if (regions.length === 0) return
  try {
    const bmp = await createImageBitmap(blob)
    const canvas = new OffscreenCanvas(bmp.width, bmp.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(bmp, 0, 0)
    bmp.close()

    for (const r of regions) {
      const pad = Math.max(4, Math.round(Math.min(r.bbox.w, r.bbox.h) * 0.08))
      const x0 = Math.max(0, r.bbox.x - pad)
      const y0 = Math.max(0, r.bbox.y - pad)
      const x1 = Math.min(canvas.width - 1, r.bbox.x + r.bbox.w + pad)
      const y1 = Math.min(canvas.height - 1, r.bbox.y + r.bbox.h + pad)

      const samples: [number, number, number][] = []
      const steps = 6
      for (let i = 0; i <= steps; i++) {
        const fx = Math.round(x0 + ((x1 - x0) * i) / steps)
        const fy = Math.round(y0 + ((y1 - y0) * i) / steps)
        for (const [px, py] of [[fx, y0], [fx, y1], [x0, fy], [x1, fy]]) {
          const d = ctx.getImageData(px, py, 1, 1).data
          samples.push([d[0], d[1], d[2]])
        }
      }
      // Prefer the brighter samples: the bubble interior is usually lighter
      // than the surrounding art/screentone the border also touches.
      samples.sort(
        (a, b) =>
          0.299 * a[0] + 0.587 * a[1] + 0.114 * a[2] -
          (0.299 * b[0] + 0.587 * b[1] + 0.114 * b[2]),
      )
      const pick = samples[Math.floor(samples.length * 0.8)]
      r.bgColor = `rgb(${pick[0]},${pick[1]},${pick[2]})`
    }
  } catch {
    // color sampling is best-effort
  }
}

function handleOcrPort(port: any) {
  const post = (event: OcrEvent) => {
    try { port.postMessage(event) } catch { /* port closed */ }
  }

  port.onMessage.addListener((msg: OcrRequest) => {
    if (msg.type !== 'OCR_PAGE') return

    enqueueOcr(async () => {
      // Tier selection: Japanese needs the server; latin scripts use the
      // server's detector + Tesseract when available (hybrid — whole-page
      // Tesseract segmentation is unreliable on busy manga art), otherwise
      // plain Tesseract.
      const tesseractLangs = toTesseractLangs(msg.lang)
      const settings = await getSettings()
      const serverUp = await checkServerHealth(settings.serverUrl)

      if (!tesseractLangs && !serverUp) {
        post({ type: 'SERVER_REQUIRED', imageId: msg.imageId })
        return
      }
      const tier = !tesseractLangs ? 'server' : serverUp ? 'hybrid' : 'tesseract'

      const cacheKey = `${msg.url}|${msg.lang}|${tier}`
      const cached = ocrCache.get(cacheKey)
      if (cached) {
        post({ type: 'REGIONS', imageId: msg.imageId, regions: cached })
        return
      }

      try {
        const blob = msg.dataUrl
          ? await (await fetch(msg.dataUrl)).blob()
          : await fetchImageBlob(msg.url)

        let regions: OcrRegion[]
        if (tier === 'server') {
          regions = await serverOcr(settings.serverUrl, blob, msg.lang)
        } else if (tier === 'hybrid') {
          try {
            regions = await hybridOcr(blob, msg.lang, settings.serverUrl)
          } catch (err) {
            console.warn('[MT] hybrid OCR failed, falling back to plain Tesseract:', err)
            regions = await tesseractOcr(blob, msg.lang)
          }
        } else {
          regions = await tesseractOcr(blob, msg.lang)
        }

        await annotateRegionColors(blob, regions)
        cacheOcr(cacheKey, regions)
        console.log(`[MT] OCR done (${tier}): ${regions.length} region(s)`)
        post({ type: 'REGIONS', imageId: msg.imageId, regions })
      } catch (err: any) {
        console.error('[MT] OCR failed for', msg.url, err)
        post({ type: 'OCR_ERROR', imageId: msg.imageId, error: err.message || String(err) })
      }
    })
  })
}

export default defineBackground(() => {
  browser.runtime.onConnect.addListener((port) => {
    if (port.name === 'ocr') handleOcrPort(port)
  })

  // sendResponse + `return true` instead of returning a promise:
  // Chrome's onMessage ignores promise return values.
  browser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'OFFSCREEN_OCR') return // handled by the offscreen document
    handleMessage(message).then(sendResponse)
    return true
  })

  async function handleMessage(message: any): Promise<any> {
    try {
      switch (message.type) {
        case 'TRANSLATE': {
          const { text, from, to } = message.payload
          return await translate(text, from, to)
        }

        case 'TRANSLATE_BATCH': {
          const { texts, from, to } = message.payload
          return await translateBatch(texts, from, to)
        }

        case 'DICTIONARY_LOOKUP': {
          const { word, lang } = message.payload
          try {
            return await lookupWiktionary(word, lang)
          } catch {
            return []
          }
        }

        case 'REVERSO_LOOKUP': {
          const { text, from, to } = message.payload
          try {
            return await lookupReverso(text, from, to)
          } catch {
            return { translations: [], examples: [] }
          }
        }

        case 'SAVE_VOCAB': {
          const entry: VocabEntry = {
            id: `${message.payload.word}-${Date.now()}`,
            word: message.payload.word,
            translation: message.payload.translation,
            contextSentence: message.payload.context || '',
            language: message.payload.language,
            timestamp: Date.now(),
            reviewCount: 0,
          }
          await saveVocabularyEntry(entry)
          return { success: true }
        }

        case 'GET_SETTINGS':
          return await getSettings()

        case 'GET_VOCABULARY':
          return await getVocabulary()

        case 'EXPORT_CSV':
          return await exportVocabularyCsv()

        default:
          return { error: 'Unknown message type' }
      }
    } catch (err: any) {
      console.error('[MT Background]', err)
      return { error: err.message }
    }
  }
})
