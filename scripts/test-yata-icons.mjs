// The site's small icons: every static copy (an <svg data-yi="<name>">) in
// the partials, the pages and the /ep### template is the drawing in
// assets/js/yata-icons.js, and every place that used an emoji for one now
// uses the drawing. Run: node scripts/test-yata-icons.mjs
// Fix a drift with: node scripts/apply-yata-icons.mjs && node scripts/sync-partials.js
import { readFileSync, readdirSync } from 'node:fs'
import { ICONS, yataIcon } from '../assets/js/yata-icons.js'
import { COPY_RE } from './apply-yata-icons.mjs'

let fails = 0
const ok = (name, cond, detail = '') => {
  if (cond) { console.log('ok   ' + name); return }
  fails++
  console.log('FAIL ' + name + (detail ? '\n     ' + detail : ''))
}
const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

// The drawings: every name draws, and only from the known classes.
for (const [name, body] of Object.entries(ICONS)) {
  ok(`${name} has shapes`, /<(path|circle)\b/.test(body))
  const bad = [...body.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/))
    .filter((c) => !['f', 's', 'c', 'cf', 'r', 'o', 'b', 'm', 'p', 'n', 'heart', 'ring', 'needle', 'pin'].includes(c))
  ok(`${name} uses only the print classes`, bad.length === 0, bad.join(' '))
  ok(`${name} has no script or handler`, !/<script|\bon[a-z]+=|href=/i.test(body))
}
let threw = false
try { yataIcon('nope') } catch { threw = true }
ok('an unknown name throws', threw)

// Every static copy matches its drawing.
const files = ['partials/nav.html', 'partials/footer.html', 'functions/_middleware.js',
  ...readdirSync(new URL('..', import.meta.url)).filter((f) => f.endsWith('.html'))]
for (const rel of files) {
  const src = read(rel)
  let n = 0, drift = []
  for (const m of src.matchAll(COPY_RE)) {
    n++
    if (!(m[1] in ICONS)) { drift.push('unknown ' + m[1]); continue }
    if (m[0] !== yataIcon(m[1])) drift.push(m[1])
  }
  ok(`${rel}: ${n} copies match`, drift.length === 0, drift.join(', '))
}

// The places that carried an emoji for an icon now carry the drawing.
const footer = read('partials/footer.html')
ok('footer has no emoji icons', !/[🎙🎧📡✉🟣💻⚡]/u.test(footer))
ok('footer: 11 icons', (footer.match(COPY_RE) || []).length === 11)
const nav = read('partials/nav.html')
ok('nav: 14 icons', (nav.match(COPY_RE) || []).length === 14)
const index = read('index.html')
ok('quick links draw their icons', /class="quick-link-icon" aria-hidden="true"><svg class="nav-ico" data-yi="episodes"/.test(index))
for (const rel of ['index.html', 'episodes.html', 'functions/_middleware.js']) {
  ok(`${rel}: Subscribe draws the rss icon`, read(rel).includes('data-yi="rss" viewBox="0 0 24 24" aria-hidden="true">') && !read(rel).includes('📡 Subscribe'))
}
for (const rel of ['assets/js/boost-actions.js', 'assets/js/calendar-events.js']) {
  const js = read(rel)
  ok(`${rel} imports yataIcon`, js.includes("import { yataIcon } from '/assets/js/yata-icons.js'"))
  ok(`${rel} has no emoji action icons`, !/lb-icon" aria-hidden="true">[💬🔁♡♥⚡]/u.test(js))
  ok(`${rel} never swaps the heart's glyph`, !/textContent = '[♥♡]'/.test(js))
}

console.log(fails ? `\n${fails} failed` : '\nall passed')
process.exit(fails ? 1 : 0)
