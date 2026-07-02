// Chrome MV3 only: the service worker cannot spawn web workers, so this
// offscreen document hosts the Tesseract worker on its behalf.
import { recognizePage, recognizeCrop } from '../../utils/ocr/tesseract-host'

browser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
  if (message?.type !== 'OFFSCREEN_OCR') return
  ;(async () => {
    try {
      const { dataUrl, lang, mode, ox, oy } = message.payload
      const blob = await (await fetch(dataUrl)).blob()
      const regions = mode === 'crop'
        ? await recognizeCrop(blob, lang, ox || 0, oy || 0)
        : await recognizePage(blob, lang)
      sendResponse({ regions })
    } catch (err: any) {
      sendResponse({ error: err.message || String(err) })
    }
  })()
  return true
})
