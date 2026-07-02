import './style.css'
import { pickAdapter, registerAdapter } from '../../sites/adapter'
import { mangadexAdapter } from '../../sites/mangadex'
import { weebcentralAdapter } from '../../sites/weebcentral'
import { genericAdapter } from '../../sites/generic'
import { getSettings, saveSettings } from '../../utils/storage'
import { Pipeline } from '../../shared/pipeline'
import { MangaTooltip } from '../../shared/tooltip'
import { ModeButton } from '../../shared/mode-button'
import type { Message, Settings } from '../../utils/types'

registerAdapter(mangadexAdapter)
registerAdapter(weebcentralAdapter)
registerAdapter(genericAdapter)

export default defineContentScript({
  matches: [
    '*://mangadex.org/*',
    '*://*.mangadex.org/*',
    '*://*.weebcentral.com/*',
    '*://weebcentral.com/*',
  ],
  cssInjectionMode: 'manifest',

  async main() {
    console.log(`[MT] content script loaded on ${location.href}`)
    const adapter = pickAdapter(new URL(location.href))
    if (!adapter) {
      console.log('[MT] no site adapter matched — inactive')
      return
    }

    const settings = await getSettings()
    console.log(`[MT] Manga Translator active — adapter: ${adapter.id}, mode: ${settings.mode}`)

    const tooltip = new MangaTooltip((msg: Message) => browser.runtime.sendMessage(msg))
    tooltip.setPrimaryTranslation(settings.primaryTranslation)
    tooltip.attach()

    const pipeline = new Pipeline(adapter, settings)
    pipeline.start()

    const modeButton = new ModeButton(settings.mode, async (mode) => {
      const current = await getSettings()
      const next: Settings = { ...current, mode }
      await saveSettings(next)
      pipeline.updateSettings(next)
    })

    browser.runtime.onMessage.addListener((message: any) => {
      if (message?.type === 'SETTINGS_UPDATED') {
        const s = message.payload as Settings
        tooltip.setPrimaryTranslation(s.primaryTranslation)
        modeButton.setMode(s.mode)
        pipeline.updateSettings(s)
      }
    })
  },
})
