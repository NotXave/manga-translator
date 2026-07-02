import type { TranslationMode } from '../utils/types'

const ORDER: TranslationMode[] = ['off', 'words', 'full']
const LABELS: Record<TranslationMode, string> = {
  off: 'MT · off',
  words: 'MT · words',
  full: 'MT · full',
}

export class ModeButton {
  private el: HTMLElement

  constructor(
    private mode: TranslationMode,
    onChange: (mode: TranslationMode) => void,
  ) {
    this.el = document.createElement('button')
    this.el.className = 'mt-mode-btn'
    this.el.title = 'Manga Translator: cycle mode (off → word click → full page)'
    this.el.addEventListener('click', () => {
      const next = ORDER[(ORDER.indexOf(this.mode) + 1) % ORDER.length]
      this.setMode(next)
      onChange(next)
    })
    this.render()
    document.body.appendChild(this.el)
  }

  setMode(mode: TranslationMode): void {
    this.mode = mode
    this.render()
  }

  private render(): void {
    this.el.textContent = LABELS[this.mode]
    this.el.classList.toggle('mt-active', this.mode !== 'off')
  }
}
