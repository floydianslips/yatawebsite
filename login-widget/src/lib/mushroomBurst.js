/**
 * The boost celebration: a burst of linocut mushrooms (replaced the
 * confetti of lb-v158 and earlier; Josh, 2026-12-17).
 *
 * Fired once when a boost lands (BoostProgressView: every leg paid;
 * ExternalBoostModal: the first paid leg, latched). Dependency-free: one
 * full-screen canvas, a few dozen gravity-driven mushrooms, removed when
 * the burst ends.
 *
 * THE DRAWING is the site's own print, not a new one: the spotted mushroom
 * is the homepage divider's (`.yata-rule svg` in index.html, viewBox 30×28)
 * and the gilled one the Episodes icon's (`ICONS.episodes` in
 * assets/js/yata-icons.js, viewBox 24×24), both drawn here with the
 * divider's ink outline. Change those drawings and change these paths.
 *
 * THE COLOURS are read from the page at fire time so light and dark both
 * print right: caps from nav.css's print colours (--ni-red, -ochre, -blue,
 * -moss, -plum: deep on light, bright under data-theme="dark"), stems and
 * spots --ni-bone, the outline theme.css's --ink (dark brown on light, the
 * light ink in dark mode, so it stays visible on a dark modal). Each has a
 * literal fallback equal to its light token for a page without nav.css.
 *
 * prefers-reduced-motion: no flying pieces; four mushrooms sit still near
 * the origin and fade in and out (opacity only), then go.
 */

const FALLBACK = {
  caps: ['#c9442a', '#b97a1c', '#3d5e93', '#5c7d40', '#8d4a6c'],
  bone: '#dccba5',
  ink: '#2d2010',
}

function readColors() {
  const out = { caps: [...FALLBACK.caps], bone: FALLBACK.bone, ink: FALLBACK.ink }
  try {
    const cs = getComputedStyle(document.documentElement)
    const get = (name) => cs.getPropertyValue(name).trim()
    const caps = ['--ni-red', '--ni-ochre', '--ni-blue', '--ni-moss', '--ni-plum'].map(get)
    caps.forEach((c, i) => { if (c) out.caps[i] = c })
    out.bone = get('--ni-bone') || out.bone
    out.ink = get('--ink') || out.ink
  } catch { /* no computed style: the fallbacks stand */ }
  return out
}

// Each shape: its viewBox size, the paths, and spots / gouges.
let SHAPES = null
function shapes() {
  if (SHAPES) return SHAPES
  SHAPES = [
    { // the divider's spotted mushroom
      w: 30, h: 28,
      cap: new Path2D('M2.5 14.5C3.5 6.5 9 2.5 15 2.5s11.5 4 12.5 12z'),
      stem: new Path2D('M11.5 14.5h7l1 11h-9z'),
      spots: [[9, 9.5, 1.7], [16.5, 6.6, 1.4], [22, 10.5, 1.6]],
      gouge: null,
    },
    { // the Episodes icon's gilled mushroom
      w: 24, h: 24,
      cap: new Path2D('M4.6 10.8C5 5.6 8.1 2.6 12 2.6s7 3 7.4 8.1z'),
      stem: new Path2D('M9.7 10.4h4.6l-.5 7.1H10.1z'),
      spots: [],
      gouge: new Path2D('M7.6 9.2l.6-2.4M10.6 9.4l.2-3.6M13.6 9.4l-.1-3.6M16.5 9.2l-.6-2.4'),
    },
  ]
  return SHAPES
}

// Draw one mushroom centred on (0,0), `size` CSS px wide (before dpr).
function drawMushroom(ctx, shape, size, cap, colors) {
  const k = size / shape.w
  ctx.scale(k, k)
  ctx.translate(-shape.w / 2, -shape.h / 2)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.lineWidth = 1.6
  ctx.strokeStyle = colors.ink
  ctx.fillStyle = colors.bone
  ctx.fill(shape.stem)
  ctx.stroke(shape.stem)
  ctx.fillStyle = cap
  ctx.fill(shape.cap)
  ctx.stroke(shape.cap)
  if (shape.gouge) {
    ctx.strokeStyle = colors.bone
    ctx.lineWidth = 1.3
    ctx.stroke(shape.gouge)
  }
  ctx.fillStyle = colors.bone
  for (const [x, y, r] of shape.spots) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
}

// The burst's origin in CSS px: an element's centre, a point, or a touch
// above the middle of the screen (where the boost modal sits).
function originOf(origin) {
  try {
    if (origin && typeof origin.getBoundingClientRect === 'function') {
      const r = origin.getBoundingClientRect()
      if (r.width || r.height) return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    }
    if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) return { x: origin.x, y: origin.y }
  } catch { /* fall through */ }
  return { x: window.innerWidth / 2, y: window.innerHeight * 0.42 }
}

function reducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  } catch { return false }
}

/**
 * Fire the burst. opts: origin (Element or {x, y}, CSS px), count
 * (25–40 reads well), durationMs.
 */
export function fireMushroomBurst({ origin = null, count = 32, durationMs = 2600 } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (typeof Path2D === 'undefined') return

  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.className = 'yata-mushroom-burst'
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    // Above the modal (z-71) and the boost banner (z-110).
    zIndex: '2147483647',
  })
  document.body.appendChild(canvas)

  const ctx = canvas.getContext('2d')
  if (!ctx) { canvas.remove(); return }

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const W = canvas.width = Math.floor(window.innerWidth * dpr)
  const H = canvas.height = Math.floor(window.innerHeight * dpr)
  const colors = readColors()
  const kinds = shapes()
  const o = originOf(origin)
  const ox = o.x * dpr
  const oy = o.y * dpr
  const still = reducedMotion()

  const pieces = []
  if (still) {
    // A small static cluster, no movement: four mushrooms around the origin.
    const spots = [[-34, -6, -10], [-6, -20, 6], [24, -2, 14], [6, 18, -4]]
    spots.forEach(([dx, dy, deg], i) => pieces.push({
      x: ox + dx * dpr, y: oy + dy * dpr, vx: 0, vy: 0,
      rot: (deg * Math.PI) / 180, vrot: 0, flip: i % 2 ? -1 : 1,
      size: (30 + (i % 2) * 6) * dpr,
      shape: kinds[i % kinds.length], cap: colors.caps[i % colors.caps.length],
    }))
    durationMs = Math.min(durationMs, 1600)
  } else {
    for (let i = 0; i < count; i++) {
      // Mostly upward, fanning out, so they pop out and then fall.
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.3
      const speed = (5 + Math.random() * 7) * dpr
      pieces.push({
        x: ox + (Math.random() - 0.5) * 16 * dpr,
        y: oy + (Math.random() - 0.5) * 10 * dpr,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2 * dpr,
        rot: (Math.random() - 0.5) * 0.8,
        vrot: (Math.random() - 0.5) * 0.12,
        flip: Math.random() < 0.5 ? -1 : 1,
        size: (26 + Math.random() * 16) * dpr,
        shape: kinds[(Math.random() * kinds.length) | 0],
        // Walk the palette so every colour shows even in a small burst.
        cap: colors.caps[i % colors.caps.length],
      })
    }
  }

  const gravity = 0.22 * dpr
  const drag = 0.985
  const start = performance.now()
  let raf = 0

  function frame(now) {
    const t = Math.min(1, (now - start) / durationMs)
    // Still: fade in over the first fifth, out over the last half.
    // Moving: full until 60%, then fade out.
    const alpha = still
      ? Math.min(1, t / 0.2, (1 - t) / 0.5)
      : (t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.4))
    ctx.clearRect(0, 0, W, H)
    ctx.globalAlpha = Math.max(0, alpha)
    for (const p of pieces) {
      p.vx *= drag
      p.vy = p.vy * drag + (still ? 0 : gravity)
      p.x += p.vx
      p.y += p.vy
      p.rot += p.vrot
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.rot)
      ctx.scale(p.flip, 1)
      drawMushroom(ctx, p.shape, p.size, p.cap, colors)
      ctx.restore()
    }
    if (t < 1) raf = requestAnimationFrame(frame)
    else canvas.remove()
  }
  raf = requestAnimationFrame(frame)

  // A backgrounded tab stalls rAF; never leave the canvas behind.
  setTimeout(() => {
    if (canvas.isConnected) { cancelAnimationFrame(raf); canvas.remove() }
  }, durationMs + 1500)
}
