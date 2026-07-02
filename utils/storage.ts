import type { Settings, VocabEntry } from './types'
import { DEFAULT_SETTINGS } from './types'

export async function getSettings(): Promise<Settings> {
  const { settings } = await browser.storage.local.get('settings')
  return { ...DEFAULT_SETTINGS, ...((settings as Partial<Settings>) ?? {}) }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ settings })
}

export async function getVocabulary(): Promise<VocabEntry[]> {
  const { vocabulary } = await browser.storage.local.get('vocabulary')
  return (vocabulary as VocabEntry[]) ?? []
}

export async function saveVocabularyEntry(entry: VocabEntry): Promise<void> {
  const vocab = await getVocabulary()
  const existing = vocab.findIndex(e => e.word === entry.word && e.language === entry.language)
  if (existing >= 0) {
    vocab[existing] = {
      ...vocab[existing],
      reviewCount: vocab[existing].reviewCount + 1,
      timestamp: Date.now(),
    }
  } else {
    vocab.unshift(entry)
  }
  await browser.storage.local.set({ vocabulary: vocab.slice(0, 5000) })
}

export async function exportVocabularyCsv(): Promise<string> {
  const vocab = await getVocabulary()
  const header = 'word,translation,context,language,timestamp,reviewCount'
  const rows = vocab.map(v =>
    [
      `"${v.word.replace(/"/g, '""')}"`,
      `"${v.translation.replace(/"/g, '""')}"`,
      `"${v.contextSentence.replace(/"/g, '""')}"`,
      v.language,
      v.timestamp,
      v.reviewCount,
    ].join(',')
  )
  return [header, ...rows].join('\n')
}
