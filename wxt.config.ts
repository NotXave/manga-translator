import { defineConfig } from 'wxt'

export default defineConfig({
  suppressWarnings: { firefoxDataCollection: true },
  manifest: ({ browser }) => ({
    name: 'Manga Translator',
    version: '0.1.0',
    description: 'Translate manga pages in place — full-chapter overlays or click single words',
    permissions: ['storage', 'downloads', ...(browser === 'chrome' ? ['offscreen'] : [])],
    ...(browser === 'chrome' && {
      // Tesseract's WASM needs this under MV3
      content_security_policy: {
        extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      },
    }),
    host_permissions: [
      // Manga page images live on ever-changing CDN hosts (MD@Home nodes,
      // scanlation CDNs) — a fixed list breaks constantly, so allow all.
      '*://*/*',
      // Local OCR companion server
      'http://127.0.0.1/*',
      'http://localhost/*',
    ],
    action: {
      default_title: 'Manga Translator',
    },
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          id: 'manga-translator@example.com',
          strict_min_version: '121.0',
        },
      },
    }),
  }),
})
