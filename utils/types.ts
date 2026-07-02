// ── OCR / pipeline types ────────────────────────────────────

/** Axis-aligned box in NATURAL image pixels (img.naturalWidth/Height space). */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface OcrWord {
  text: string
  bbox: Box
}

export interface OcrLine {
  text: string
  bbox: Box
}

export interface OcrRegion {
  id: string
  bbox: Box
  text: string
  words: OcrWord[]
  lines: OcrLine[]
  vertical?: boolean
  source: 'tesseract' | 'server'
  /** Sampled bubble background color, e.g. "rgb(255,255,255)". */
  bgColor?: string
}

export type TranslationMode = 'off' | 'words' | 'full'

// ── Settings ────────────────────────────────────────────────

export interface Settings {
  /** Language of the manga itself ('auto' lets OCR/translate detect). */
  sourceLanguage: string
  /** Language the user wants to read in (full-mode overlay target, word-click target on original text). */
  readingLanguage: string
  /** Native language — target when clicking words of the translated overlay. */
  nativeLanguage: string
  mode: TranslationMode
  primaryTranslation: 'google' | 'reverso'
  serverUrl: string
}

export const DEFAULT_SETTINGS: Settings = {
  sourceLanguage: 'en',
  readingLanguage: 'pl',
  nativeLanguage: 'de',
  mode: 'words',
  primaryTranslation: 'google',
  serverUrl: 'http://127.0.0.1:8787',
}

// ── Lookup results (reused from language-reactor-clone) ─────

export interface TranslationResult {
  text: string
  alternatives: string[]
}

export interface ReversoResult {
  translations: string[]
  examples: { source: string; target: string }[]
}

export interface DictEntry {
  word: string
  phonetic?: string
  partOfSpeech: string
  definitions: string[]
  examples: string[]
}

export interface VocabEntry {
  id: string
  word: string
  translation: string
  contextSentence: string
  language: string
  timestamp: number
  reviewCount: number
}

// ── Messaging ───────────────────────────────────────────────

export type Message =
  | { type: 'TRANSLATE'; payload: { text: string; from: string; to: string } }
  | { type: 'TRANSLATE_BATCH'; payload: { texts: string[]; from: string; to: string } }
  | { type: 'DICTIONARY_LOOKUP'; payload: { word: string; lang: string } }
  | { type: 'REVERSO_LOOKUP'; payload: { text: string; from: string; to: string } }
  | { type: 'SAVE_VOCAB'; payload: { word: string; translation: string; context: string; language: string } }
  | { type: 'GET_SETTINGS' }
  | { type: 'SETTINGS_UPDATED'; payload: Settings }
  | { type: 'GET_VOCABULARY' }
  | { type: 'EXPORT_CSV' }
  | { type: 'SERVER_STATUS' }

/** Port protocol: content → background. */
export type OcrRequest = {
  type: 'OCR_PAGE'
  imageId: string
  url: string
  lang: string
  /** Set when the page uses blob: URLs the background cannot fetch. */
  dataUrl?: string
}

/** Port protocol: background → content. */
export type OcrEvent =
  | { type: 'REGIONS'; imageId: string; regions: OcrRegion[] }
  | { type: 'REGION_TRANSLATED'; imageId: string; regionId: string; translatedText: string }
  | { type: 'OCR_ERROR'; imageId: string; error: string }
  | { type: 'SERVER_REQUIRED'; imageId: string }
