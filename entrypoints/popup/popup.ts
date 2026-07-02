import type { Settings, VocabEntry, TranslationMode } from '../../utils/types'
import { getSettings, saveSettings, getVocabulary } from '../../utils/storage'

const LANGUAGES = [
  { code: 'ar', name: 'Arabic' }, { code: 'zh-CN', name: 'Chinese (Simplified)' },
  { code: 'cs', name: 'Czech' }, { code: 'da', name: 'Danish' }, { code: 'nl', name: 'Dutch' },
  { code: 'en', name: 'English' }, { code: 'fi', name: 'Finnish' }, { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' }, { code: 'el', name: 'Greek' }, { code: 'hi', name: 'Hindi' },
  { code: 'hu', name: 'Hungarian' }, { code: 'id', name: 'Indonesian' }, { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' }, { code: 'ko', name: 'Korean' }, { code: 'no', name: 'Norwegian' },
  { code: 'pl', name: 'Polish' }, { code: 'pt', name: 'Portuguese' }, { code: 'ro', name: 'Romanian' },
  { code: 'ru', name: 'Russian' }, { code: 'es', name: 'Spanish' }, { code: 'sv', name: 'Swedish' },
  { code: 'th', name: 'Thai' }, { code: 'tr', name: 'Turkish' }, { code: 'uk', name: 'Ukrainian' },
  { code: 'vi', name: 'Vietnamese' },
]

function populateLanguageSelects() {
  const options = LANGUAGES.map(l => `<option value="${l.code}">${l.name}</option>`).join('')
  for (const id of ['source-lang', 'reading-lang', 'native-lang']) {
    const el = document.getElementById(id) as HTMLSelectElement
    if (el) el.innerHTML = options
  }
  const source = document.getElementById('source-lang') as HTMLSelectElement
  if (source) source.insertAdjacentHTML('afterbegin', '<option value="auto">Auto-detect</option>')
}

// ── Tabs ────────────────────────────────────────────────────

document.querySelectorAll('.tab-button').forEach(btn => {
  btn.addEventListener('click', () => {
    const tab = (btn as HTMLElement).dataset.tab
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'))
    document.querySelectorAll('.tab-button').forEach(b => b.classList.remove('active'))
    btn.classList.add('active')
    document.getElementById(`tab-${tab}`)?.classList.add('active')
    if (tab === 'vocabulary') loadVocabulary()
  })
})

// ── Settings ────────────────────────────────────────────────

function setSelect(id: string, value: string) {
  const el = document.getElementById(id) as HTMLSelectElement
  if (el) el.value = value
}

function getSelect(id: string, fallback: string): string {
  const el = document.getElementById(id) as HTMLSelectElement
  return el?.value ?? fallback
}

function renderModeButtons(mode: TranslationMode) {
  document.querySelectorAll('.mode-btn').forEach(b => {
    b.classList.toggle('active', (b as HTMLElement).dataset.mode === mode)
  })
}

async function loadSettingsUi() {
  const s = await getSettings()
  setSelect('source-lang', s.sourceLanguage)
  setSelect('reading-lang', s.readingLanguage)
  setSelect('native-lang', s.nativeLanguage)
  setSelect('primary-translation', s.primaryTranslation)
  renderModeButtons(s.mode)
}

async function persistSettings(patch: Partial<Settings>) {
  const prev = await getSettings()
  const settings: Settings = { ...prev, ...patch }
  await saveSettings(settings)
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    if (tab?.id) {
      await browser.tabs.sendMessage(tab.id, { type: 'SETTINGS_UPDATED', payload: settings })
    }
  } catch { /* tab may not have content script loaded */ }
}

document.addEventListener('change', (e) => {
  const target = e.target as HTMLElement
  if (!target.matches('#source-lang, #reading-lang, #native-lang, #primary-translation')) return
  persistSettings({
    sourceLanguage: getSelect('source-lang', 'auto'),
    readingLanguage: getSelect('reading-lang', 'pl'),
    nativeLanguage: getSelect('native-lang', 'de'),
    primaryTranslation: getSelect('primary-translation', 'google') as Settings['primaryTranslation'],
  })
})

document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    const mode = (btn as HTMLElement).dataset.mode as TranslationMode
    renderModeButtons(mode)
    await persistSettings({ mode })
  })
})

// ── Server status ───────────────────────────────────────────

async function checkServer() {
  const dot = document.getElementById('server-dot')
  if (!dot) return
  try {
    const s = await getSettings()
    const resp = await fetch(`${s.serverUrl}/health`, { signal: AbortSignal.timeout(1500) })
    const ok = resp.ok
    dot.classList.toggle('online', ok)
    dot.title = ok ? 'OCR server: online' : 'OCR server: offline'
  } catch {
    dot.classList.remove('online')
    dot.title = 'OCR server: offline (needed for Japanese)'
  }
}

// ── Vocabulary ──────────────────────────────────────────────

function esc(s: string): string {
  if (!s) return ''
  const div = document.createElement('div')
  div.textContent = s
  return div.innerHTML
}

async function loadVocabulary() {
  const words: VocabEntry[] = await getVocabulary()
  const list = document.getElementById('vocab-list')!
  const count = document.getElementById('vocab-count')!
  count.textContent = `(${words.length})`

  if (words.length === 0) {
    list.innerHTML = '<div style="color:#666;text-align:center;padding:20px">No words saved yet.<br/>Click any word in a manga bubble to save it.</div>'
    return
  }

  words.sort((a, b) => b.reviewCount - a.reviewCount || b.timestamp - a.timestamp)
  list.innerHTML = words.slice(0, 200).map(v => `
    <div class="vocab-item">
      <div class="word-row">
        <div class="word">${esc(v.word)}</div>
        <div class="count">${v.reviewCount + 1}×</div>
      </div>
      <div class="translation">${esc(v.translation)}</div>
      <div class="context">${esc((v.contextSentence || '').slice(0, 80))}${(v.contextSentence || '').length > 80 ? '…' : ''}</div>
    </div>
  `).join('')
}

document.getElementById('export-csv')?.addEventListener('click', async () => {
  const words = await getVocabulary()
  words.sort((a, b) => b.reviewCount - a.reviewCount || b.timestamp - a.timestamp)
  const header = 'word,translation,context,language,frequency,lastSeen'
  const rows = words.map(v =>
    [
      `"${v.word.replace(/"/g, '""')}"`,
      `"${v.translation.replace(/"/g, '""')}"`,
      `"${(v.contextSentence || '').replace(/"/g, '""')}"`,
      v.language,
      v.reviewCount + 1,
      new Date(v.timestamp).toISOString(),
    ].join(','),
  )
  // BOM so Excel opens umlauts correctly
  const csv = '﻿' + [header, ...rows].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const filename = `manga-wordlist-${new Date().toISOString().slice(0, 10)}.csv`
  try {
    await browser.downloads.download({ url, filename })
  } catch {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
  }
  setTimeout(() => URL.revokeObjectURL(url), 10000)
})

document.getElementById('clear-vocab')?.addEventListener('click', async () => {
  if (confirm('Delete all saved words? This cannot be undone.')) {
    await browser.storage.local.set({ vocabulary: [] })
    loadVocabulary()
  }
})

// ── Init ────────────────────────────────────────────────────

populateLanguageSelects()
loadSettingsUi()
loadVocabulary()
checkServer()
