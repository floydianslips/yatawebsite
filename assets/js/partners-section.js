// Draws the "Support the Algorithm" list (the homepage's #support-band and
// /support, both an #partners-list) from data/partners.json through the
// rules in partners.js.
// Text goes in through textContent only.
import { normalizePartners } from '/assets/js/partners.js'

function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'text') el.textContent = v
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v)
  }
  for (const c of [].concat(children)) {
    if (c == null) continue
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return el
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Older Safari / an insecure context: the textarea trick.
    const ta = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;opacity:0' })
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch {}
    ta.remove()
    return ok
  }
}

function codeRow(code) {
  const btn = h('button', { type: 'button', class: 'partner-copy', 'aria-label': `Copy code ${code}` }, 'Copy')
  btn.addEventListener('click', async () => {
    const ok = await copyText(code)
    btn.textContent = ok ? 'Copied' : 'Copy failed'
    setTimeout(() => { btn.textContent = 'Copy' }, 1800)
  })
  return h('div', { class: 'partner-code' }, [
    h('span', { class: 'partner-code-label', text: 'Code' }),
    h('code', { text: code }),
    btn,
  ])
}

function card(f) {
  const host = new URL(f.url).hostname.replace(/^www\./, '')
  return h('li', { class: 'partner-card' }, [
    h('div', { class: 'partner-head' }, [
      h('h2', { class: 'partner-name' }, h('a', { href: f.url, target: '_blank', rel: 'noopener sponsored', text: f.name })),
      f.payment ? h('span', { class: 'partner-pay', text: f.payment === 'Fiat or Bitcoin' ? 'Fiat or Bitcoin' : `${f.payment} accepted` }) : null,
    ]),
    f.blurb ? h('p', { class: 'partner-blurb', text: f.blurb }) : null,
    h('div', { class: 'partner-actions' }, [
      h('a', { class: 'partner-visit', href: f.url, target: '_blank', rel: 'noopener sponsored' }, `Visit ${host} →`),
      f.code ? codeRow(f.code) : null,
    ]),
  ])
}

async function main() {
  const root = document.getElementById('partners-list')
  if (!root) return
  try {
    const res = await fetch('/data/partners.json', { cache: 'no-cache' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const partners = normalizePartners(await res.json())
    root.innerHTML = ''
    if (!partners.length) {
      root.appendChild(h('li', { class: 'partner-empty', text: 'Nothing listed yet.' }))
      return
    }
    for (const f of partners) root.appendChild(card(f))
  } catch (e) {
    console.warn('[partners] list unavailable', e)
    root.innerHTML = ''
    root.appendChild(h('li', { class: 'partner-empty', text: 'Couldn’t load the list right now. Try a reload.' }))
  }
}

main()
