#!/usr/bin/env node
// Rewrites every static copy of a site icon from assets/js/yata-icons.js,
// the one source of the drawings. A copy is an <svg … data-yi="<name>" …>
// in STATIC_FILES (the quick links, the Subscribe buttons and the partials);
// edit the drawing in yata-icons.js, then run
//   node scripts/apply-yata-icons.mjs && node scripts/sync-partials.js
// (the second pushes the nav and footer partials into every page and the
// /ep### template). scripts/test-yata-icons.mjs fails while a copy differs.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { yataIcon } from '../assets/js/yata-icons.js'

export const STATIC_FILES = ['partials/nav.html', 'partials/footer.html', 'index.html', 'episodes.html', 'functions/_middleware.js']
export const COPY_RE = /<svg\b[^>]*\bdata-yi="([a-z]+)"[^>]*>(?:(?!<\/svg>)[\s\S])*<\/svg>/g

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const rel of STATIC_FILES) {
    const p = join(ROOT, rel)
    const before = readFileSync(p, 'utf8')
    let n = 0
    const after = before.replace(COPY_RE, (_, name) => { n++; return yataIcon(name) })
    if (after !== before) writeFileSync(p, after)
    console.log(`${after !== before ? '✓' : '·'} ${rel} (${n} icons)`)
  }
}
