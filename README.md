# Manga Translator

Browser extension that translates manga in place on reader sites
(mangadex.org, weebcentral.com). Text is read out of the page images with
OCR, so it works on any scanlation.

## Features

- **Full page mode** — every speech bubble is covered with a patch showing
  the translation in your *reading language*. Hover the eye icon to peek at
  the original.
- **Word click mode** — detected words become invisible click targets over
  the original text. Click one (or drag-select a phrase) for a tooltip with
  Google Translate, Reverso Context and Wiktionary results.
- **Three-language flow** — e.g. read an English manga translated into
  Polish, then click any Polish word you don't know to see it in German.
  Source, reading and native language are set in the popup.
- **Word list** — every looked-up word is saved and exportable as CSV.
- **Japanese support** via a local OCR companion server (see
  [server/README.md](server/README.md)). English/Polish OCR runs entirely
  in the browser (Tesseract).

## Build

```
npm install
npm run build          # Firefox (primary target) → .output/firefox-mv2
npm run build:chrome   # Chrome → .output/chrome-mv3
```

Load in Firefox: `about:debugging#/runtime/this-firefox` → *Load Temporary
Add-on* → pick `.output/firefox-mv2/manifest.json`.

Load in Chrome: `chrome://extensions` → enable Developer mode → *Load
unpacked* → pick the `.output/chrome-mv3` folder.

## Modes

The floating button at the bottom right of a chapter page cycles
Off → Word click → Full page. The popup has the same setting plus the
language configuration and the word list.
