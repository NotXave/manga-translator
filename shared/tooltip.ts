import type { Message, DictEntry, ReversoResult } from '../utils/types'

interface LookupData {
  word: string
  googleText: string
  googleAlternatives: string[]
  definitions: DictEntry[]
  reverso: ReversoResult
  isPhrase: boolean
  pendingSources: number
}

interface LookupTarget {
  from: string
  to: string
  context: string
}

function targetForSpan(span: HTMLElement): LookupTarget {
  const layer = span.closest('[data-from]') as HTMLElement | null
  const region = span.closest('[data-context]') as HTMLElement | null
  return {
    from: layer?.dataset.from || 'en',
    to: layer?.dataset.to || 'en',
    context: region?.dataset.context || '',
  }
}

export class MangaTooltip {
  private tooltip: HTMLElement | null = null
  private primaryTranslation: 'google' | 'reverso' = 'google'
  private lookupSeq = 0
  private ddOpen = false
  private activeWord = ''
  private openedAtScrollY = 0

  constructor(private sendMessage: (msg: Message) => Promise<any>) {}

  setPrimaryTranslation(source: 'google' | 'reverso') {
    this.primaryTranslation = source
  }

  private static hasSelection(): boolean {
    const sel = window.getSelection()
    return !!sel && !sel.isCollapsed && sel.toString().trim().length > 0
  }

  attach() {
    // Capture-phase mousedown: keep reader keyboard/click handlers from
    // hijacking clicks and drag-selections that start on an OCR word.
    document.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest?.('.mt-word')) {
        e.stopPropagation()
      }
    }, true)

    document.addEventListener('click', (e) => {
      if (this.tooltip?.contains(e.target as Node)) return
      const span = (e.target as HTMLElement).closest?.('.mt-word') as HTMLElement | null
      if (!span) return
      if (MangaTooltip.hasSelection()) return // selection in progress → handled on mouseup
      e.preventDefault()
      e.stopPropagation()
      const word = span.getAttribute('data-word') || span.textContent
      if (!word || !word.trim()) return
      const rect = span.getBoundingClientRect()
      this.startLookup(word.trim(), rect.left, rect.bottom + 4, false, targetForSpan(span))
    }, true)

    // Click outside tooltip (and not on a word) → close tooltip
    document.addEventListener('click', (e) => {
      if (!this.tooltip) return
      const t = e.target as HTMLElement
      if (this.tooltip.contains(t)) return
      if (t.closest?.('.mt-word')) return
      if (MangaTooltip.hasSelection()) return
      this.closeTooltip()
    }, true)

    // Multi-word selection → snap to whole words, translate the phrase
    document.addEventListener('mouseup', () => {
      setTimeout(() => {
        const sel = window.getSelection()
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
        const range = sel.getRangeAt(0)
        const words = (Array.from(document.querySelectorAll('.mt-word')) as HTMLElement[])
          .filter(w => range.intersectsNode(w))
        if (words.length === 0) return

        if (words.length === 1) {
          // Partial drag inside a single word → treat as a normal word click
          sel.removeAllRanges()
          const w = words[0]
          const word = (w.getAttribute('data-word') || w.textContent || '').trim()
          if (!word || (word === this.activeWord && this.tooltip)) return
          const rect = w.getBoundingClientRect()
          this.startLookup(word, rect.left, rect.bottom + 4, false, targetForSpan(w))
          return
        }

        // Snap the visible selection to whole-word boundaries
        try {
          range.setStartBefore(words[0])
          range.setEndAfter(words[words.length - 1])
          sel.removeAllRanges()
          sel.addRange(range)
        } catch {}

        const text = words
          .map(w => (w.getAttribute('data-word') || w.textContent || '').trim())
          .filter(Boolean)
          .join(' ')
        if (!text || text.length > 300) return
        const rect = range.getBoundingClientRect()
        this.startLookup(text, rect.left, rect.bottom + 4, true, targetForSpan(words[0]))
      }, 0)
    })

    // Escape always closes — clicking outside is blocked while a text
    // selection lingers, which can otherwise leave the tooltip stuck.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.tooltip) {
        window.getSelection()?.removeAllRanges()
        this.closeTooltip()
      }
    })

    // Reading on — scrolling away dismisses the tooltip
    window.addEventListener('scroll', () => {
      if (this.tooltip && Math.abs(window.scrollY - this.openedAtScrollY) > 80) {
        this.closeTooltip()
      }
    }, { passive: true })

    // Right-click on a word → translate the whole bubble
    document.addEventListener('contextmenu', (e) => {
      const span = (e.target as HTMLElement).closest?.('.mt-word') as HTMLElement | null
      if (!span) return
      e.preventDefault()
      e.stopPropagation()
      const target = targetForSpan(span)
      if (target.context && target.context.trim()) {
        const rect = span.getBoundingClientRect()
        this.startLookup(target.context.trim(), rect.left, rect.bottom + 4, true, target)
      }
    }, true)
  }

  private closeTooltip() {
    this.tooltip?.remove()
    this.tooltip = null
    this.activeWord = ''
    this.lookupSeq++ // invalidate in-flight lookups
  }

  private msgWithTimeout(msg: Message, ms = 8000): Promise<any> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { resolve('') }, ms)
      this.sendMessage(msg).then((r: any) => { clearTimeout(timer); resolve(r) }).catch(() => { clearTimeout(timer); resolve('') })
    })
  }

  private chooseTranslation(data: LookupData): string {
    const reversoText = data.reverso.translations[0] || ''
    if (this.primaryTranslation === 'reverso' && reversoText) return reversoText
    return data.googleText || reversoText
  }

  // Progressive lookup: render as soon as the first source answers,
  // update the tooltip as the remaining sources arrive.
  private startLookup(text: string, x: number, y: number, isPhrase: boolean, target: LookupTarget) {
    const seq = ++this.lookupSeq
    this.activeWord = text
    this.ddOpen = false
    this.openedAtScrollY = window.scrollY

    const label = isPhrase && text.length > 60 ? text.slice(0, 60) + '…' : text
    this.showLoadingTooltip(label, x, y)

    const { from, to, context } = target

    const data: LookupData = {
      word: label,
      googleText: '',
      googleAlternatives: [],
      definitions: [],
      reverso: { translations: [], examples: [] },
      isPhrase,
      pendingSources: isPhrase ? 2 : 3,
    }

    let saved = false
    const render = () => {
      if (seq !== this.lookupSeq) return
      const translation = this.chooseTranslation(data)
      if (!translation && data.pendingSources > 0) return // nothing to show yet
      this.showTooltip(data, translation || '(no translation)', x, y)
      if (translation && !saved) {
        saved = true
        this.saveVocab(text, translation, context, from)
      }
    }

    const done = () => {
      data.pendingSources--
      render()
    }

    this.msgWithTimeout({ type: 'TRANSLATE', payload: { text, from, to } }, 12000).then((r) => {
      if (r && typeof r === 'object') {
        data.googleText = (r as { text: string }).text || ''
        data.googleAlternatives = (r as { alternatives: string[] }).alternatives || []
      } else if (typeof r === 'string') {
        data.googleText = r
      }
      done()
    })

    this.msgWithTimeout({ type: 'REVERSO_LOOKUP', payload: { text, from, to } }, 8000).then((r) => {
      if (r && typeof r === 'object') data.reverso = r as ReversoResult
      done()
    })

    if (!isPhrase) {
      this.msgWithTimeout({ type: 'DICTIONARY_LOOKUP', payload: { word: text, lang: from } }, 8000).then((r) => {
        if (Array.isArray(r)) data.definitions = r
        done()
      })
    }
  }

  private saveVocab(word: string, translation: string, context: string, language: string) {
    this.sendMessage({
      type: 'SAVE_VOCAB',
      payload: { word, translation, context, language },
    }).catch(() => {})
  }

  private tooltipBaseStyle(x: number, y: number, width: number) {
    // Flip above the click point when there is no room below
    const flip = y > window.innerHeight - 220
    return {
      position: 'fixed',
      top: flip ? '' : `${y + 6}px`,
      bottom: flip ? `${window.innerHeight - y + 30}px` : '',
      left: `${Math.max(4, Math.min(x, window.innerWidth - width))}px`,
      zIndex: '2147483647',
      background: '#1a1a2e',
      color: '#fff',
      padding: '10px 14px',
      borderRadius: '8px',
      boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
      fontFamily: 'sans-serif',
      fontSize: '13px',
      lineHeight: '1.5',
      textAlign: 'left' as const,
    }
  }

  // Reuse the tooltip element across updates — recreating it would replay
  // the fade-in animation on every progressive render (visible blinking).
  private ensureTooltip(): HTMLElement {
    if (!this.tooltip || !this.tooltip.isConnected) {
      this.tooltip = document.createElement('div')
      this.tooltip.id = 'mt-tooltip'
      document.body.appendChild(this.tooltip)
    }
    return this.tooltip
  }

  private showLoadingTooltip(word: string, x: number, y: number) {
    const el = this.ensureTooltip()
    el.removeAttribute('style')
    Object.assign(el.style, this.tooltipBaseStyle(x, y, 180), { color: '#999' })
    el.textContent = `⏳ ${word}`
  }

  private showTooltip(data: LookupData, translation: string, x: number, y: number) {
    this.tooltip = this.ensureTooltip()
    this.tooltip.removeAttribute('style')

    const esc = (s: string) => this.esc(s)

    const dropdownItems: string[] = []

    const googleItems = data.googleAlternatives.length > 0
      ? data.googleAlternatives
      : (data.googleText ? [data.googleText] : [])
    if (googleItems.length > 0) {
      dropdownItems.push(`<div class="mt-dd-source">Google Translate</div>`)
      googleItems.forEach((alt) => {
        const checked = alt === translation ? '#8ab4f8' : 'transparent'
        dropdownItems.push(`<div class="mt-dd-item" data-value="${esc(alt)}"><span class="mt-check" style="color:${checked}">✓</span>${esc(alt)}</div>`)
      })
    }

    if (data.reverso.translations.length > 0) {
      dropdownItems.push(`<div class="mt-dd-source">Reverso Context</div>`)
      data.reverso.translations.slice(0, 6).forEach((t) => {
        const checked = t === translation ? '#8ab4f8' : 'transparent'
        dropdownItems.push(`<div class="mt-dd-item" data-value="${esc(t)}"><span class="mt-check" style="color:${checked}">✓</span>${esc(t)}</div>`)
      })
    }

    if (data.reverso.examples.length > 0) {
      dropdownItems.push(`<div class="mt-dd-source">Examples (Reverso)</div>`)
      data.reverso.examples.slice(0, 4).forEach((ex) => {
        dropdownItems.push(`<div class="mt-dd-example"><span style="color:#ddd">${esc(ex.source)}</span><br/><span style="color:#8ab4f8">${esc(ex.target)}</span></div>`)
      })
    }

    if (data.definitions.length > 0) {
      dropdownItems.push(`<div class="mt-dd-source">Wiktionary</div>`)
      data.definitions.slice(0, 3).forEach((d) => {
        const pos = d.partOfSpeech ? `<span style="color:#aaa;font-size:11px;display:block">${esc(d.partOfSpeech)}</span>` : ''
        const defs = d.definitions.slice(0, 3).map((def) => `<div style="font-size:12px;padding-left:4px">${esc(def)}</div>`).join('')
        dropdownItems.push(`<div style="padding:3px 4px;border-top:1px solid #1a1a30">${pos}${defs}</div>`)
      })
    }

    const stillLoading = data.pendingSources > 0
    if (stillLoading) {
      dropdownItems.push(`<div style="padding:4px;color:#666;font-size:11px;text-align:center">⏳ Loading more sources…</div>`)
    }

    const dropdownContent = dropdownItems.length > 0
      ? dropdownItems.join('')
      : '<div style="padding:8px 4px;color:#666;font-size:12px;text-align:center">No additional meanings found</div>'

    const hasDropdown = dropdownItems.length > 0

    Object.assign(this.tooltip.style, this.tooltipBaseStyle(x, y, 380), {
      maxWidth: '380px',
      minWidth: '180px',
    })

    this.tooltip.innerHTML = `
      <div style="display:flex;align-items:baseline;gap:8px;margin-bottom:2px">
        <span style="font-size:${data.isPhrase ? 13 : 16}px;font-weight:600;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(data.word)}</span>
        <span class="mt-dd-toggle" style="cursor:${hasDropdown ? 'pointer' : 'default'};color:#8ab4f8;font-size:14px;display:inline-flex;align-items:center;gap:4px">
          <span class="mt-dd-current">${esc(translation)}</span>
          <span class="mt-dd-arrow" style="font-size:10px;transition:transform 0.15s">${hasDropdown ? '▶' : ''}</span>
        </span>
        <span class="mt-tooltip-close" style="margin-left:auto;cursor:pointer;color:#555;font-size:12px;padding-left:6px">✕</span>
      </div>
      <div class="mt-dd-body" style="display:${this.ddOpen ? 'block' : 'none'};margin-top:4px;max-height:300px;overflow-y:auto;padding:4px;background:#16162a;border-radius:6px">
        ${dropdownContent}
      </div>
      <div style="margin-top:6px;font-size:10px;color:#555;border-top:1px solid #1a1a30;padding-top:4px">
        ✓ Saved to word list${stillLoading ? ' · loading…' : ''}
      </div>
    `

    const toggle = this.tooltip.querySelector('.mt-dd-toggle') as HTMLElement | null
    const arrow = this.tooltip.querySelector('.mt-dd-arrow') as HTMLElement | null
    const body = this.tooltip.querySelector('.mt-dd-body') as HTMLElement | null

    if (arrow && this.ddOpen) arrow.style.transform = 'rotate(90deg)'

    if (toggle && body && arrow) {
      toggle.addEventListener('click', (e) => {
        e.stopPropagation()
        this.ddOpen = !this.ddOpen
        body.style.display = this.ddOpen ? 'block' : 'none'
        arrow.style.transform = this.ddOpen ? 'rotate(90deg)' : 'rotate(0deg)'
      })
    }

    if (body) {
      body.addEventListener('click', (e) => {
        const item = (e.target as HTMLElement).closest('.mt-dd-item') as HTMLElement | null
        if (!item) return
        e.stopPropagation()
        const val = item.getAttribute('data-value') || ''
        const current = this.tooltip?.querySelector('.mt-dd-current')
        if (current) current.textContent = val
        body.querySelectorAll('.mt-check').forEach(el => {
          (el as HTMLElement).style.color = 'transparent'
        })
        const activeCheck = item.querySelector('.mt-check') as HTMLElement | null
        if (activeCheck) activeCheck.style.color = '#8ab4f8'
        this.ddOpen = false
        body.style.display = 'none'
        if (arrow) arrow.style.transform = 'rotate(0deg)'
      })
    }

    this.tooltip.querySelector('.mt-tooltip-close')?.addEventListener('click', () => {
      this.closeTooltip()
    })
  }

  private esc(s: string): string {
    if (!s) return ''
    const div = document.createElement('div')
    div.textContent = s
    return div.innerHTML
  }
}
