// Draws /likeum-jar from /api/um-jar through the rules in um-jar.js: the jar,
// the totals, the breakdown by word, by speaker and by episode.
// Text goes in through textContent only.
import {
  BUBBLE_WORDS,
  normalizeJar, fillFraction, nextMilestone, ummiest, fmt, plural, minuteLabel, speakerName, describeCounts,
  pctLabel, everyLabel, meter, awards, chipperName, coverComment, EVERYDAY_UMS, umsPer100,
} from '/assets/js/um-jar.js'
import { invoiceAmountProblem } from '/assets/js/bolt11-amount.js'

const $ = (id) => document.getElementById(id)

function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'text') el.textContent = v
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

// The jar's sats as a level: the fill rect rises from the jar's floor.
const JAR_FLOOR = 226
const JAR_TOP = 70

function setFill(sats) {
  const frac = fillFraction(sats)
  const y = JAR_FLOOR - frac * (JAR_FLOOR - JAR_TOP)
  $('umjar-fill')?.setAttribute('y', String(y))
  const surface = $('umjar-surface')
  if (surface) {
    surface.setAttribute('transform', `translate(0 ${y - JAR_FLOOR})`)
    surface.style.display = frac > 0 ? '' : 'none'
  }
  $('umjar-figure')?.setAttribute('aria-label', `A jar holding ${fmt(sats)} sats`)
}

function stat(label, value, sub) {
  return h('div', { class: 'umjar-stat' }, [
    h('dt', { text: label }),
    h('dd', {}, [h('span', { class: 'umjar-stat-num', text: value }), sub ? h('span', { class: 'umjar-stat-sub', text: sub }) : null]),
  ])
}

function drawStats(j) {
  $('umjar-stats').replaceChildren(
    stat('Ums', fmt(j.ums - j.uhs), j.satsPerUm ? `${plural(j.satsPerUm, 'sat')} each` : null),
    stat('Uhs', fmt(j.uhs), j.satsPerUm ? `${plural(j.satsPerUm, 'sat')} each, like an um` : null),
    stat('Likes', fmt(j.likes), j.satsPerLike ? `${plural(j.satsPerLike, 'sat')} each` : null),
    stat('Words said', fmt(j.words), j.pct != null ? `${pctLabel(j.pct)} fillers` : null),
    stat('Sats in the jar', fmt(j.jarSats), j.jarSats ? `next stop: ${fmt(nextMilestone(j.jarSats))}` : null),
  )
}

function drawMeter(j) {
  if (j.pct == null) { $('umjar-meter').hidden = true; return }
  const m = meter(j.pct)
  $('umjar-meter-pct').textContent = pctLabel(j.pct)
  $('umjar-meter-needle').style.setProperty('--at', `${(m.at * 100).toFixed(1)}%`)
  $('umjar-meter-label').textContent = `${m.label}:`
  $('umjar-meter-every').textContent = `${everyLabel(j.ums + j.likes, j.words)}, across ${fmt(j.words)} words.`
  $('umjar-meter-dial').setAttribute('aria-label', `Filler-o-meter at ${pctLabel(j.pct)}: ${m.label}`)
  // Compared with everyday talk: ums and uhs only, as the study counted.
  const ours = umsPer100(j.ums, j.words)
  const vs = $('umjar-meter-vs')
  if (vs && ours != null) {
    $('umjar-meter-everyday').style.setProperty('--at', `${(meter(EVERYDAY_UMS.per100).at * 100).toFixed(1)}%`)
    const word = ours < EVERYDAY_UMS.per100 * 0.9 ? 'less than' : ours > EVERYDAY_UMS.per100 * 1.1 ? 'more than' : 'about as much as'
    vs.replaceChildren(
      `In everyday conversation people say “um” or “uh” about ${EVERYDAY_UMS.per100.toFixed(1)} times in every 100 words (`,
      h('a', { href: EVERYDAY_UMS.url, target: '_blank', rel: 'noopener', text: EVERYDAY_UMS.source }),
      `). On YATA it’s ${ours.toFixed(1)}, so the show ums ${word} the average person.`)
    vs.hidden = false
    $('umjar-meter-everyday').hidden = false
  }
  $('umjar-meter').hidden = false
}

function drawAwards(j) {
  const list = awards(j)
  if (!list.length) { $('umjar-awards').hidden = true; return }
  $('umjar-award-list').replaceChildren(...list.map((a) => {
    const who = a.episode
      ? h('a', { class: 'umjar-award-who', href: `/ep${a.episode}`, text: a.who })
      : h('span', { class: 'umjar-award-who', text: a.who })
    return h('li', { class: `umjar-award umjar-award-${a.key}` }, [
      h('span', { class: 'umjar-award-title', text: a.title }),
      who,
      h('span', { class: 'umjar-award-line', text: a.line }),
    ])
  }))
  $('umjar-awards').hidden = false
}

// The fillers that drop into the jar now and then, and one more for every
// click on it, taking turns through every word the jar counts (Josh,
// 2026-12-20: "alternating all the filler words that are counted").
// Decoration only: hidden from screen readers and still under
// prefers-reduced-motion.
let bubbleTurn = 0
function dropBubble(word) {
  const box = $('umjar-bubbles')
  if (!box) return
  const b = h('span', { class: 'umjar-bubble', text: word || BUBBLE_WORDS[bubbleTurn++ % BUBBLE_WORDS.length] })
  // Words vanish at the top of the lid (Josh, 2026-12-21: "disappear at the
  // top of the lid"): the bubbles' box ends at the lid's top edge and clips
  // them there, and each lands somewhere across the lid.
  const lid = document.querySelector('#umjar-figure .umjar-lid')?.getBoundingClientRect()
  const at = box.getBoundingClientRect()
  if (lid && lid.width) {
    const lidTop = Math.max(0, lid.top - at.top)
    box.style.height = `${lidTop}px`
    b.style.setProperty('--fall', `${lidTop + 4}px`)
    b.style.setProperty('--x', `${lid.left - at.left + lid.width * (0.25 + Math.random() * 0.5)}px`)
  } else {
    b.style.setProperty('--x', `${35 + Math.random() * 30}%`)
  }
  b.style.setProperty('--tilt', `${Math.round(Math.random() * 30 - 15)}deg`)
  b.addEventListener('animationend', () => b.remove())
  box.appendChild(b)
}

function startBubbles() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  let n = 0
  const timer = setInterval(() => {
    if (document.hidden) return
    dropBubble()
    if (++n > 40) clearInterval(timer)
  }, 2600)
  $('umjar-jar-wrap')?.addEventListener('click', () => dropBubble())
}

function drawTip(j) {
  const box = $('umjar-tip')
  if (!j.address) { box.hidden = true; return }
  const btn = h('button', { type: 'button', class: 'umjar-copy', 'aria-label': `Copy ${j.address}` }, 'Copy')
  btn.addEventListener('click', async () => {
    const ok = await copyText(j.address)
    btn.textContent = ok ? 'Copied' : 'Copy failed'
    setTimeout(() => { btn.textContent = 'Copy' }, 1800)
  })
  $('umjar-tip-row').replaceChildren(
    h('code', { class: 'umjar-address', text: j.address }),
    btn,
    h('a', { class: 'umjar-open', href: `lightning:${j.address}`, text: 'Open in wallet' }),
  )
  box.hidden = false
}

// One breakdown row: name · bar · count · sats · share.
function row(name, share, countText, sats, cls = '', sub = null) {
  const bar = h('span', { class: 'umjar-bar', 'aria-hidden': 'true' })
  bar.style.setProperty('--w', `${Math.round(share * 100)}%`)
  return h('li', { class: 'umjar-host' + (cls ? ' ' + cls : '') }, [
    h('span', { class: 'umjar-host-name' }, [name, sub ? h('small', { class: 'umjar-host-sub', text: sub }) : null]),
    bar,
    h('span', { class: 'umjar-host-ums', text: countText }),
    h('span', { class: 'umjar-host-sats', text: `${fmt(sats)} sats` }),
    h('span', { class: 'umjar-host-share', text: `${Math.round(share * 100)}%` }),
  ])
}

// How YATA stacks up against other podcasts (Josh, 2026-12-21).
function drawCompare(j) {
  const box = $('umjar-compare')
  if (!box) return
  if (!j.compare.length) { box.hidden = true; return }
  const top = Math.max(...j.compare.map((r) => r.per100)) || 1
  $('umjar-compare-list').replaceChildren(...j.compare.map((r) => {
    const bar = h('span', { class: 'umjar-bar', 'aria-hidden': 'true' })
    bar.style.setProperty('--w', `${Math.round((r.per100 / top) * 100)}%`)
    const sub = r.everyday ? 'study average, counted by hand'
      : `${plural(r.episodes, 'episode')} · ${fmt(r.words)} words`
    return h('li', { class: 'umjar-host' + (r.yata ? ' is-yata' : r.everyday ? ' is-everyday' : '') }, [
      h('span', { class: 'umjar-host-name' }, [r.name, h('small', { class: 'umjar-host-sub', text: sub })]),
      bar,
      h('span', { class: 'umjar-host-ums', text: r.per100.toFixed(1) }),
      h('span', { class: 'umjar-host-sats', text: 'per 100 words' }),
    ])
  }))
  box.hidden = false
}

function drawWords(j) {
  const all = j.ums + j.likes
  if (!all) { $('umjar-words').hidden = true; return }
  $('umjar-words-list').replaceChildren(...j.byWord.map((w) =>
    row(`“${w.word}”`, w.count / all, plural(w.count, 'time'), w.sats)))
  $('umjar-words').hidden = false
}

function drawHosts(j) {
  if (!j.hosts.length) { $('umjar-hosts').hidden = true; return }
  const canCover = !!j.address
  $('umjar-hosts-list').replaceChildren(...j.hosts.map((p) => {
    const tab = p.name == null ? null
      : p.pays ? (p.paidIn && !p.left ? `paid up · ${fmt(p.paidIn)} sats in`
        : p.paidIn ? `on the tab · ${fmt(p.paidIn)} of ${fmt(p.sats)} sats paid` : 'on the tab')
        : p.covered ? `on the house · ${fmt(p.covered)} sats covered by listeners`
          : 'on the house'
    const li = row(speakerName(p.name), p.share, describeCounts(p), p.sats,
      [p.name == null ? 'is-unnamed' : '', p.name == null ? '' : p.pays ? 'is-payer' : 'is-free'].filter(Boolean).join(' '),
      [p.role && p.role !== 'Host' ? p.role.toLowerCase() : null, tab,
        p.pct != null ? `${pctLabel(p.pct)} of ${fmt(p.words)} words` : null].filter(Boolean).join(' · ') || null)
    if (canCover && p.name != null) {
      const btn = h('button', { type: 'button', class: 'umjar-cover-btn', text: p.pays ? 'Chip in' : 'Cover their ums' })
      btn.addEventListener('click', () => pickCover(p.name, p.pays ? 0 : p.left))
      li.querySelector('.umjar-host-name').appendChild(btn)
    }
    return li
  }))
  $('umjar-hosts').hidden = false
}

// Who pays: the payers' own tab, and what is on the house.
function drawTab(j) {
  const box = $('umjar-tab')
  if (!j.payers.length || !(j.ums + j.likes)) { box.hidden = true; return }
  const names = j.payers.join(' and ')
  const free = { ums: j.ums - j.billed.ums, uhs: j.uhs - j.billed.uhs, likes: j.likes - j.billed.likes }
  const freeSats = free.ums * j.satsPerUm + free.likes * j.satsPerLike
  $('umjar-tab-text').replaceChildren(
    h('strong', { text: `${names} agreed to pay ${plural(j.satsPerUm, 'sat')} per filler.` }), ' ',
    `Their tab: ${describeCounts(j.billed)}, or ${fmt(j.billed.sats)} sats.`,
    j.paidSats ? ` So far they’ve paid in ${fmt(j.paidSats)} sats.` : '',
    (free.ums + free.likes) ? ` Everyone else’s ${describeCounts(free)} (${fmt(freeSats)} sats) are on the house, unless a listener covers them.` : '',
  )
  box.hidden = false
}

// A listener pays for someone's ums: an invoice from the jar's own lightning
// address, its comment naming who it covers so the bot credits it to them.
let coverJar = null
function pickCover(name, sats) {
  const who = $('umjar-cover-who')
  if (who) who.value = name || ''
  if (sats > 0 && $('umjar-cover-sats')) $('umjar-cover-sats').value = String(Math.min(sats, 1_000_000))
  $('umjar-cover-out')?.replaceChildren()
  $('umjar-cover')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  $('umjar-cover-sats')?.focus({ preventScroll: true })
}

function drawCover(j) {
  const box = $('umjar-cover')
  if (!j.address) { box.hidden = true; return }
  coverJar = j
  const who = $('umjar-cover-who')
  who.replaceChildren(h('option', { value: '', text: 'The jar in general' }),
    ...j.hosts.filter((p) => p.name != null).map((p) =>
      h('option', { value: p.name, text: `${p.name}${p.pays ? '' : ' (on the house)'}` })))
  const first = j.hosts.find((p) => p.name != null && !p.pays && p.left > 0)
  if (first) { who.value = first.name; $('umjar-cover-sats').value = String(Math.min(first.left, 1_000_000)) }
  box.hidden = false
}

async function getCoverInvoice(ev) {
  ev.preventDefault()
  const out = $('umjar-cover-out')
  const sats = Math.floor(Number($('umjar-cover-sats').value))
  if (!coverJar || !Number.isSafeInteger(sats) || sats < 1 || sats > 1_000_000) {
    out.replaceChildren(h('p', { class: 'umjar-cover-err', text: 'Pick an amount from 1 to 1,000,000 sats.' }))
    return
  }
  const name = $('umjar-cover-who').value || null
  const btn = $('umjar-cover-go')
  btn.disabled = true
  out.replaceChildren(h('p', { text: 'Asking the jar for an invoice…' }))
  try {
    const q = new URLSearchParams({ addr: coverJar.address, amount: String(sats * 1000), comment: coverComment(name) })
    const res = await fetch(`/api/lnurl?${q}`)
    const body = await res.json().catch(() => ({}))
    if (!res.ok || typeof body.pr !== 'string') throw new Error(body.reason || `the jar's wallet answered ${res.status}`)
    const problem = invoiceAmountProblem(body.pr, sats * 1000)
    if (problem) throw new Error(problem)
    const copy = h('button', { type: 'button', class: 'umjar-copy', text: 'Copy invoice' })
    copy.addEventListener('click', async () => {
      copy.textContent = (await copyText(body.pr)) ? 'Copied' : 'Copy failed'
      setTimeout(() => { copy.textContent = 'Copy invoice' }, 1800)
    })
    out.replaceChildren(
      h('p', { text: `${fmt(sats)} sats${name ? ` for ${name}’s ums` : ''}. Pay it from any Lightning wallet:` }),
      h('div', { class: 'umjar-tip-row' }, [
        h('a', { class: 'umjar-open', href: `lightning:${body.pr}`, text: 'Open in wallet' }), copy,
      ]),
      h('code', { class: 'umjar-invoice', text: body.pr }),
      h('p', { class: 'umjar-cover-note', text: 'It shows up under “Chipped in” the next time the jar is counted.' }),
    )
  } catch (e) {
    out.replaceChildren(h('p', { class: 'umjar-cover-err', text: `No invoice: ${e.message || e}` }))
  } finally {
    btn.disabled = false
  }
}

// Credit where it's due: who has put sats in for the fillers.
function drawChipped(j) {
  const box = $('umjar-chipped')
  const c = j.chippedIn
  if (!c) { box.hidden = true; return }
  if (!c.totalSats) {
    $('umjar-chipped-total').textContent = 'Nobody yet. Be the first: cover someone’s ums above, or boost the show and mention the “um jar”.'
    $('umjar-chipped-list').replaceChildren()
    $('umjar-chipped-recent').replaceChildren()
    box.hidden = false
    return
  }
  $('umjar-chipped-total').replaceChildren(
    h('strong', { text: `${fmt(c.totalSats)} sats` }),
    ` from ${plural(c.people.length, 'listener')}, in ${plural(c.count, 'payment')}. Thank you!`,
  )
  $('umjar-chipped-list').replaceChildren(...c.people.map((p) =>
    row(chipperName(p), p.sats / c.totalSats, plural(p.count, 'time'), p.sats, 'is-chipper',
      p.for.length ? `for ${p.for.join(' & ')}` : 'for the jar')))
  $('umjar-chipped-recent').replaceChildren(...c.recent.slice(0, 8).filter((r) => r.message).map((r) =>
    h('li', {}, [
      h('span', { class: 'umjar-chip-who', text: `${chipperName(r)} · ${fmt(r.sats)} sats${r.date ? ` · ${r.date}` : ''}` }),
      h('q', { text: r.message }),
    ])))
  box.hidden = false
}

function drawEpisodes(j) {
  const list = $('umjar-eps')
  if (!j.episodes.length) {
    list.replaceChildren(h('li', { class: 'umjar-empty', text: 'No episode has a transcript yet. The jar is waiting.' }))
    return
  }
  const top = new Set(ummiest(j.episodes, 1).map((e) => e.episode))
  const max = Math.max(1, ...j.episodes.map((e) => e.fillers))
  list.replaceChildren(...j.episodes.map((e) => {
    // One bar, the ums part and the likes part, against the busiest episode.
    const bar = h('span', { class: 'umjar-bar umjar-bar-split', 'aria-hidden': 'true' }, [
      h('span', { class: 'umjar-bar-um' }), h('span', { class: 'umjar-bar-like' }),
    ])
    bar.firstChild.style.width = `${(e.ums / max) * 100}%`
    bar.lastChild.style.width = `${(e.likes / max) * 100}%`
    const meta = []
    if (e.pct != null) meta.push(`${pctLabel(e.pct)} of ${fmt(e.words)} words`)
    if (e.bySpeaker.length) meta.push(e.bySpeaker.map((p) => `${p.name}: ${describeCounts(p)}${p.pct != null ? ` (${pctLabel(p.pct)})` : ''}`).join('; '))
    if (e.paidSats) meta.push(`${fmt(e.paidSats)} sats paid in`)
    else if (e.owedSats) meta.push(`${fmt(e.owedSats)} sats owed`)
    if (e.peak) meta.push(`busiest minute ${minuteLabel(e.peak.minute)} (${e.peak.fillers})`)
    return h('li', { class: 'umjar-ep' + (top.has(e.episode) ? ' is-top' : '') }, [
      h('a', { class: 'umjar-ep-title', href: `/ep${e.episode}` }, [
        h('span', { class: 'umjar-ep-num', text: `Ep ${Number(e.episode)}` }),
        h('span', { text: e.title || '' }),
      ]),
      h('div', { class: 'umjar-ep-count' }, [bar, h('span', { class: 'umjar-ep-ums', text: describeCounts(e) })]),
      meta.length ? h('p', { class: 'umjar-ep-meta', text: meta.join(' · ') }) : null,
    ])
  }))
}

function drawEmpty() {
  setFill(0)
  $('umjar-stats').replaceChildren(stat('Ums', '0'), stat('Uhs', '0'), stat('Likes', '0'), stat('Words said', '0'), stat('Sats in the jar', '0'))
  $('umjar-eps').replaceChildren(h('li', { class: 'umjar-empty', text: 'The jar opens soon. The first count lands after the next run.' }))
}

async function load() {
  let raw
  try {
    const res = await fetch('/api/um-jar', { headers: { Accept: 'application/json' } })
    if (res.status === 404) return drawEmpty()
    if (!res.ok) throw new Error(String(res.status))
    raw = await res.json()
  } catch {
    $('umjar-eps').replaceChildren(h('li', { class: 'umjar-empty', text: 'Couldn’t reach the jar just now. Try again in a minute.' }))
    return
  }
  const j = normalizeJar(raw)
  setFill(j.jarSats)
  drawStats(j)
  drawMeter(j)
  drawCompare(j)
  drawAwards(j)
  drawTip(j)
  drawWords(j)
  drawTab(j)
  drawHosts(j)
  drawCover(j)
  drawChipped(j)
  drawEpisodes(j)
  $('umjar-rate').textContent = j.satsPerUm ? plural(j.satsPerUm, 'sat') : 'a few sats'
  $('umjar-note').hidden = !j.anyUnnamed
  if (j.generatedAt) {
    const d = new Date(j.generatedAt)
    if (!isNaN(d)) $('umjar-updated').textContent = `Counted ${d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`
  }
}

$('umjar-cover-form')?.addEventListener('submit', getCoverInvoice)
load()
startBubbles()
