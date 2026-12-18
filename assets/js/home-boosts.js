// The homepage's tail: the boost wall, newest first, as a sideways carousel
// that drifts on its own (Josh, 2026-12-17), 25 cards at a time, the next 25
// drawn out of sight before the row runs out, then looping back to the
// newest (Reed, 2026-11-08: "that way the homepage kind of never ends"). The cards
// are boosts-thread.js's (the booster's own note when the wall record has
// one, the show's otherwise); sort and window read the record's settled time
// through boost-record.js, never the shown note's. No New Member badge: that
// is the boosts page's by design. No Reply / Repost / Like / Zap bar either
// (Josh, 2026-12-17, lb-v160: few readers act on a card here, and the room
// went to bigger cards and text); the full bar stays on /boosts, /ep###
// and the stats page.
import { fetchBoostThread, renderChildCards, getBoostMeta } from '/assets/js/boosts-thread.js'
import { boostTimeOf } from '/assets/js/boost-record.js'

const PAGE = 25

const $section = document.getElementById('home-boosts')
const $loading = document.getElementById('home-boosts-loading')
const $error = document.getElementById('home-boosts-error')
const $list = document.getElementById('home-boosts-list')
const $arrows = document.getElementById('home-boosts-arrows')
const $rewind = document.getElementById('home-boosts-rewind')

// shown: how many of the wall are drawn; rot: how many cards the endless
// loop has moved from the front to the back (kept so a repaint, a like or a
// new boost, draws the row in the order the reader is looking at).
const state = { rootEvent: null, childrenOf: new Map(), shown: PAGE, total: 0, rot: 0 }

function boostTime(ev) { return boostTimeOf(ev, getBoostMeta(ev.id)) }

function paint() {
  if (!state.rootEvent) return
  const all = (state.childrenOf.get(state.rootEvent.id) || []).slice().sort((a, b) => boostTime(b) - boostTime(a))
  state.total = all.length
  $loading.style.display = 'none'
  // A repaint (more cards, a like, a new boost) rebuilds the track: keep
  // the reader where they were in it.
  const scrolledTo = track()?.scrollLeft || 0
  $list.innerHTML = ''
  if (!all.length) {
    $list.appendChild(Object.assign(document.createElement('p'), { className: 'home-boosts-note', textContent: 'No boosts yet. Send one and it shows up here.' }))
    return
  }
  // renderChildCards reads its list from a Map keyed by the parent id; the
  // cards are cached by boosts-thread.js, so a repaint reuses the DOM.
  let page = all.slice(0, state.shown)
  if (state.rot && page.length) {
    const r = state.rot % page.length
    page = page.slice(r).concat(page.slice(0, r))
  }
  renderChildCards(state.rootEvent.id, new Map([[state.rootEvent.id, page]]), $list)
  const t = track()
  if (t) {
    t.scrollLeft = scrolledTo
    drift.pos = t.scrollLeft
    if (!t.dataset.hbBound) {
      t.dataset.hbBound = '1'
      t.addEventListener('scroll', onScroll, { passive: true })
    }
  }
  syncArrows()
  markClamped()
}

// A note body cut at its max-height fades out at the cut (home-rails.css);
// pictures load late, so look again once they have had a moment.
function markClamped() {
  const run = () => $list.querySelectorAll('.note-card > .note-body').forEach((b) => {
    b.classList.toggle('hb-clamped', b.scrollHeight > b.clientHeight + 2)
  })
  run()
  clearTimeout(markClamped.timer)
  markClamped.timer = setTimeout(run, 2000)
}

// The carousel is renderChildCards' own list, laid out sideways by
// home-rails.css; the cards inside it are the boosts page's.
function track() { return $list.querySelector(':scope > .reply-children') }

function syncArrows() {
  const t = track()
  if (!$arrows) return
  const overflow = t && t.scrollWidth > t.clientWidth + 4
  $arrows.hidden = !overflow
  if (!overflow) return
  const [prev, next] = $arrows.querySelectorAll('.hb-arrow[data-dir]')
  prev.disabled = t.scrollLeft <= 4
  if ($rewind) $rewind.disabled = t.scrollLeft <= 4 && !state.rot
  next.disabled = t.scrollLeft + t.clientWidth >= t.scrollWidth - 4
}

// The next 25, drawn while two screens of cards are still ahead, so the row
// never reaches an end someone can see (by hand or by drift). The cards are
// already fetched: this is drawing, not loading.
function topUp(t) {
  if (state.shown >= state.total || state.rot) return false
  if (t.scrollWidth - t.scrollLeft - t.clientWidth > 2 * t.clientWidth) return false
  state.shown += PAGE
  paint()
  return true
}

function onScroll() {
  syncArrows()
  const t = track()
  if (t) topUp(t)
}

// The arrows' slide: an eased glide rather than the browser's smooth
// scroll, which fights the row's mandatory scroll-snap and stutters. Snap is
// held off while it moves and put back when it lands on a card; a touch,
// wheel or key stops it where it is. Under prefers-reduced-motion it is a cut.
const GLIDE_MS = 650
let glide = null
const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2)
function stopGlide() {
  if (!glide) return
  cancelAnimationFrame(glide.raf)
  glide = null
  snapBack()
}
function glideTo(t, left) {
  stopGlide()
  const max = t.scrollWidth - t.clientWidth
  left = Math.max(0, Math.min(left, max))
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { t.scrollLeft = left; return }
  const from = t.scrollLeft
  if (Math.abs(left - from) < 1) return
  const start = performance.now()
  t.style.scrollSnapType = 'none'
  glide = { t, raf: 0 }
  const frame = (now) => {
    const p = Math.min(1, (now - start) / GLIDE_MS)
    t.scrollLeft = from + (left - from) * easeInOut(p)
    if (p < 1) glide.raf = requestAnimationFrame(frame)
    else { glide = null; snapBack() }
  }
  glide.raf = requestAnimationFrame(frame)
}

// The scroll position that puts a card at the row's left edge.
function cardLeft(t, card) {
  return t.scrollLeft + card.getBoundingClientRect().left - t.getBoundingClientRect().left - 4
}

$arrows?.addEventListener('click', (e) => {
  const btn = e.target.closest('.hb-arrow[data-dir]')
  const t = track()
  if (!btn || !t) return
  // Card to card, by the cards' own positions, so none is cut off.
  const cards = [...t.querySelectorAll(':scope > li')]
  const box = t.getBoundingClientRect()
  const current = Math.max(0, cards.findIndex((c) => c.getBoundingClientRect().left >= box.left - 2))
  const target = cards[Math.max(0, Math.min(cards.length - 1, current + Number(btn.dataset.dir)))]
  if (target) glideTo(t, cardLeft(t, target))
})
window.addEventListener('resize', syncArrows, { passive: true })

// Back to the start (Josh, 2026-12-17: "a start from the beginning"): the
// newest boost at the left edge again. Before the loop has turned it glides
// back; once cards have moved to the back (state.rot), the row is redrawn in
// wall order and set at the start in one step, since a glide over a
// reordered row would pass the newest cards on the way. The drift holds for
// RESUME_MS like any other use of the row, then carries on from there.
$rewind?.addEventListener('click', () => {
  const t = track()
  if (!t) return
  stopGlide()
  if (state.rot) {
    state.rot = 0
    t.scrollLeft = 0
    paint()
    const fresh = track()
    if (fresh) { fresh.scrollLeft = 0; drift.pos = 0 }
    syncArrows()
  } else {
    drift.pos = 0
    glideTo(t, 0)
  }
})

// The drift (Josh, 2026-12-17: "just scroll continuously, same speed"): a
// steady SPEED px/s, the pace of the old one card every 3 s (80 since the
// cards were drawn 20% smaller, lb-v148; 64 since Josh's "slow the
// slider down 20%", lb-v149; 51
// at "20% slower again", lb-v150; 41 at the same again, lb-v151), with snap held
// off while it moves. A mouse resting over the row slows it to HOVER_SPEED
// (never a stop: a stop under a resting mouse read as broken, lb-v144) so a
// button can be hit; speed changes ease in, never jump. It holds for
// RESUME_MS after someone uses the row (a tap, a swipe, a sideways wheel, a
// key, an arrow), stops while a reply is typed in it, in a hidden tab, off
// screen, and for good once the Pause button is pressed. Under
// prefers-reduced-motion it does not move by itself at all. With every
// boost drawn, the card that has left at the front moves to the back and
// the scroll shifts by its width in the same frame: an endless loop with
// no rewind.
const SPEED = 41
const HOVER_SPEED = 8
const RESUME_MS = 8000
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const auto = { typing: false, stopped: false, pausedUntil: 0, hover: false }
const drift = { pos: 0, speed: 0, last: 0 }
const holdAuto = () => { auto.pausedUntil = Date.now() + RESUME_MS; drift.speed = 0 }
const $toggle = document.getElementById('home-boosts-autoplay')
const PAUSE_SVG = '<svg viewBox="0 0 12 12" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M2.2 1.6h2.7v8.8H2.2zM7.1 1.6h2.7v8.8H7.1z"/></svg>'
const PLAY_SVG = '<svg viewBox="0 0 12 12" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M3 1.4l7.4 4.6L3 10.6z"/></svg>'

// Put the row's snap back once nothing moves it (a hold, the Pause button),
// so a hand swipe lands on a card again.
function snapBack() {
  const t = track()
  if (t && !glide && t.style.scrollSnapType) t.style.scrollSnapType = ''
}

// Why the row is still, for anyone checking: type __hbAuto in the console
// (or load the page with ?hbdebug to log each change).
const hbDebug = /[?&]hbdebug\b/.test(location.search)
window.__hbAuto = { reason: 'not started', px: 0, reducedMotion: !!reduceMotion?.matches }
function report(reason) {
  const st = window.__hbAuto
  if (hbDebug && reason !== st.reason) console.info('[home-boosts] drift:', reason)
  st.reason = reason
}

// On screen: some of the row lies in the middle 60% of the window.
function rowOnScreen() {
  const r = $list.getBoundingClientRect()
  const top = innerHeight * 0.2, bottom = innerHeight * 0.8
  return r.height > 0 && r.bottom > top && r.top < bottom
}

function stillReason(t) {
  if (reduceMotion?.matches) return 'reduced motion is on'
  if (auto.stopped) return 'paused by the Pause button'
  if (auto.typing) return 'a reply is being typed'
  if (document.hidden) return 'tab hidden'
  if (Date.now() < auto.pausedUntil) return 'held after someone used the row'
  if (glide) return 'an arrow is gliding'
  if (!t) return 'no boosts yet'
  if (t.scrollWidth <= t.clientWidth + 4) return 'everything fits, nothing to scroll'
  if (!rowOnScreen()) return 'off screen'
  return ''
}

// With every boost drawn, move the front card to the back once it has left
// the view, shifting the scroll by its width so nothing on screen moves.
function loopFront(t) {
  if (state.shown < state.total && !state.rot) return
  const first = t.firstElementChild
  if (!first || t.children.length < 3) return
  const w = first.getBoundingClientRect().width + (parseFloat(getComputedStyle(t).columnGap) || 0)
  if (drift.pos < w + 8) return
  t.appendChild(first)
  drift.pos -= w
  t.scrollLeft = drift.pos
  state.rot = (state.rot + 1) % Math.max(1, state.total)
}

function frame(now) {
  requestAnimationFrame(frame)
  const dt = Math.min(0.05, (now - (drift.last || now)) / 1000)
  drift.last = now
  const t = track()
  const why = stillReason(t)
  if (why) {
    drift.speed = 0
    if (why !== 'off screen' && why !== 'tab hidden') snapBack()
    return report(why)
  }
  // Someone scrolled it by hand since the last frame: carry on from there.
  if (Math.abs(t.scrollLeft - drift.pos) > 2) drift.pos = t.scrollLeft
  // Checked every frame: a repaint draws a fresh track with snap on.
  if (t.style.scrollSnapType !== 'none') t.style.scrollSnapType = 'none'
  const target = auto.hover ? HOVER_SPEED : SPEED
  drift.speed += (target - drift.speed) * Math.min(1, dt * 3)
  drift.pos += drift.speed * dt
  topUp(t)
  loopFront(t)
  const max = t.scrollWidth - t.clientWidth
  if (drift.pos >= max) {
    // Only reachable before the loop can start (every card still fits on
    // two screens): go back to the newest with a glide.
    report('at the end')
    drift.pos = 0
    glideTo(t, 0)
    return
  }
  t.scrollLeft = drift.pos
  window.__hbAuto.px += drift.speed * dt
  report(auto.hover ? 'slowed under the mouse' : 'drifting')
}

const isTextEntry = (el) => !!el?.matches?.('textarea, input, [contenteditable="true"]')

if ($section && $list) {
  $section.addEventListener('focusin', (e) => { auto.typing = isTextEntry(e.target) })
  $section.addEventListener('focusout', (e) => { if (!isTextEntry(e.relatedTarget) || !$section.contains(e.relatedTarget)) auto.typing = false })
  for (const type of ['pointerdown', 'touchstart', 'keydown']) {
    $list.addEventListener(type, () => { stopGlide(); holdAuto() }, { passive: true })
  }
  $list.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') auto.hover = true })
  $list.addEventListener('pointerleave', () => { auto.hover = false })
  $arrows?.addEventListener('pointerdown', holdAuto, { passive: true })
  // A sideways wheel or trackpad swipe is using the row; scrolling the page
  // down past it is not.
  $list.addEventListener('wheel', (e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { stopGlide(); holdAuto() } }, { passive: true })
  $toggle?.addEventListener('click', () => {
    auto.stopped = !auto.stopped
    $toggle.setAttribute('aria-pressed', auto.stopped ? 'true' : 'false')
    $toggle.setAttribute('aria-label', auto.stopped ? 'Play the boosts carousel' : 'Pause the boosts carousel')
    $toggle.innerHTML = auto.stopped ? PLAY_SVG : PAUSE_SVG
    auto.pausedUntil = 0
  })
  if (reduceMotion?.matches && $toggle) $toggle.hidden = true
  requestAnimationFrame(frame)
}

async function load() {
  let painted = false
  try {
    const { rootEvent, childrenOf, error } = await fetchBoostThread({
      onPartial: ({ rootEvent: r, childrenOf: c }) => {
        state.rootEvent = r
        state.childrenOf = c
        paint()
        painted = true
      },
    })
    if (error || !rootEvent) {
      // No boost-board root configured yet: say so rather than report an outage.
      if (error === 'invalid-root') { $loading.style.display = 'none'; $list.innerHTML = '<p class="replies-empty">No boosts yet.</p>'; return }
      if (!painted) showError()
      return
    }
    state.rootEvent = rootEvent
    state.childrenOf = childrenOf
    paint()
  } catch (e) {
    console.error('[home-boosts] failed', e)
    if (!painted) showError()
  }
}

function showError() {
  $loading.style.display = 'none'
  $error.style.display = 'block'
}

// Load as the section nears the viewport, like the rails above it.
if ($section && $list) {
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((en) => en.isIntersecting)) { io.disconnect(); load() }
    }, { rootMargin: '600px 0px' })
    io.observe($section)
  } else {
    load()
  }
}
