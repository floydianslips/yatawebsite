// Draws /friends from data/friends.json through the rules in friends.js.
// Text goes in through textContent only.
import { normalizeFriends } from '/assets/js/friends.js'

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
  const btn = h('button', { type: 'button', class: 'friend-copy', 'aria-label': `Copy code ${code}` }, 'Copy')
  btn.addEventListener('click', async () => {
    const ok = await copyText(code)
    btn.textContent = ok ? 'Copied' : 'Copy failed'
    setTimeout(() => { btn.textContent = 'Copy' }, 1800)
  })
  return h('div', { class: 'friend-code' }, [
    h('span', { class: 'friend-code-label', text: 'Code' }),
    h('code', { text: code }),
    btn,
  ])
}

function card(f) {
  const host = new URL(f.url).hostname.replace(/^www\./, '')
  return h('li', { class: 'friend-card' }, [
    h('div', { class: 'friend-head' }, [
      h('h2', { class: 'friend-name' }, h('a', { href: f.url, target: '_blank', rel: 'noopener sponsored', text: f.name })),
      f.payment ? h('span', { class: 'friend-pay', text: f.payment === 'Fiat or Bitcoin' ? 'Fiat or Bitcoin' : `${f.payment} accepted` }) : null,
    ]),
    f.blurb ? h('p', { class: 'friend-blurb', text: f.blurb }) : null,
    h('div', { class: 'friend-actions' }, [
      h('a', { class: 'friend-visit', href: f.url, target: '_blank', rel: 'noopener sponsored' }, `Visit ${host} →`),
      f.code ? codeRow(f.code) : null,
    ]),
  ])
}

async function main() {
  const root = document.getElementById('friends-list')
  if (!root) return
  try {
    const res = await fetch('/data/friends.json', { cache: 'no-cache' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const friends = normalizeFriends(await res.json())
    root.innerHTML = ''
    if (!friends.length) {
      root.appendChild(h('li', { class: 'friend-empty', text: 'No friends listed yet. Lonely in here.' }))
      return
    }
    for (const f of friends) root.appendChild(card(f))
  } catch (e) {
    console.warn('[friends] list unavailable', e)
    root.innerHTML = ''
    root.appendChild(h('li', { class: 'friend-empty', text: 'Couldn’t load the list right now. Try a reload.' }))
  }
}

main()
