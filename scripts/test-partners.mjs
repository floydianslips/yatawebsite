// Support the Algorithm: the list rules (assets/js/partners.js) and the
// shipped data/partners.json. Run: node scripts/test-partners.mjs
import { readFileSync } from 'node:fs'
import { normalizePartner, normalizePartners, safeHttpsUrl } from '../assets/js/partners.js'

let fails = 0
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { console.log('ok   ' + name); return }
  fails++
  console.log('FAIL ' + name + '\n     got  ' + g + '\n     want ' + w)
}

eq('https kept', safeHttpsUrl(' https://a.example/x?ref=1 '), 'https://a.example/x?ref=1')
eq('http refused', safeHttpsUrl('http://a.example'), null)
eq('javascript: refused', safeHttpsUrl('javascript:alert(1)//https://a.example'), null)
eq('bare domain refused', safeHttpsUrl('a.example'), null)
eq('missing name dropped', normalizePartner({ url: 'https://a.example' }), null)
eq('bad url dropped', normalizePartner({ name: 'A', url: 'a.example' }), null)
eq('unknown payment shows no tag',
  normalizePartner({ name: ' A ', url: 'https://a.example', payment: 'Gold' }),
  { name: 'A', url: 'https://a.example/', code: '', blurb: '', payment: '' })
eq('known payment kept', normalizePartner({ name: 'A', url: 'https://a.example', payment: 'Fiat or Bitcoin' }).payment, 'Fiat or Bitcoin')
eq('non-string fields ignored', normalizePartner({ name: 'A', url: 'https://a.example', code: 5 }).code, '')
eq('array or {partners} both read', normalizePartners([{ name: 'A', url: 'https://a.example' }]).length, 1)
eq('junk reads as empty', normalizePartners(null), [])

// The shipped file: valid JSON, and every entry survives the rules (a
// dropped entry means a typo that would silently vanish from the page).
const data = JSON.parse(readFileSync(new URL('../data/partners.json', import.meta.url), 'utf8'))
const raw = data.partners || []
const kept = normalizePartners(data)
eq('every shipped entry is valid', kept.map((f) => f.name), raw.map((f) => String(f.name || '').trim()))
for (const f of raw) {
  if (f.payment && !normalizePartner(f)?.payment) { fails++; console.log('FAIL unknown payment tag on ' + f.name + ': ' + f.payment) }
}

if (fails) { console.log(`\n${fails} failing`); process.exit(1) }
console.log('\nall ok')
