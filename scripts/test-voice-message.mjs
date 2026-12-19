// Voice boosts: the rules that put a clip's link into a boost, and the page
// wiring that fails silently if lost. Ported from upstream Local Bitcoiners
// (lb-v120); YATA hosts the clips on voice.youarethealgo.com, held for
// approval (voice-server/), so the URL rule, the player's held line and the
// upload's lack of a Nostr identity are YATA's own.
//
//   node scripts/test-voice-message.mjs
//
// Since lb-v167 the message carries a voost line with a 12-hex clip code
// instead of the link (Josh: listen on the next episode). It goes last and
// the text yields to it; the show note (site-signed, validated by /api/sign-boost) and the
// donor's own note must both carry it whole. A retry must report the message
// the initial run sent, link included. Every page's CSP must allow blob:
// media, or the recorder's review player is refused without a word.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  composeVoiceMessage, voiceClipHash, voiceFilename, formatClock, bucketPeaks,
  VOICE_TEXT_MAX, VOICE_URL_LENGTH, VOICE_MAX_SECONDS, VOICE_SERVER, voiceClipUrl,
  voostLine, VOOST_LINE_LENGTH,
} from '../login-widget/src/lib/voiceMessage.js'
import { buildShowSiteNoteTemplate, buildEpisodeBoostShareTemplate, SHOW_NOTE_MAX_MESSAGE } from '../login-widget/src/lib/boostagram.js'
import { validateShowBoostTemplate } from '../functions/api/sign-boost.js'
import { voiceSaveName, waveformPeaks, poolPeaks, barsFor, WAVE_BARS, WAVE_RES, voiceStatusText, isShowVoiceUrl, VOICE_HOST } from '../assets/js/voice-player.js'
import { mediaKindOf, stripBoilerplate } from '../assets/js/note-media.js'

let passed = 0
function ok(label, fn) {
  try { fn(); passed++; console.log(`  ✓ ${label}`) }
  catch (err) { console.error(`  ✗ ${label}\n    ${err.message}`); process.exitCode = 1 }
}

const HASH = '2973aed99108267b2b1c4cd1e4749b8edb1fe62d1c96a0cf2b152cb6926e23bb'
const CLIP = `https://voice.youarethealgo.com/${HASH}.mp3`

console.log('voiceClipHash')
ok('the show server’s answer for an MP3 is accepted and yields its hash', () => {
  assert.equal(CLIP.length, VOICE_URL_LENGTH)
  assert.equal(voiceClipHash(CLIP), HASH)
  assert.equal(voiceClipUrl(HASH), CLIP)
  assert.equal(new URL(VOICE_SERVER).hostname, VOICE_HOST)
})
ok('any other host, scheme, extension or hash shape is refused', () => {
  assert.equal(voiceClipHash(CLIP.replace('https:', 'http:')), '')
  assert.equal(voiceClipHash(CLIP.replace('voice.youarethealgo.com', 'evil.test')), '')
  assert.equal(voiceClipHash(`https://blossom.primal.net/${HASH}.mp3`), '')
  assert.equal(voiceClipHash(CLIP.replace('voice.', 'voice.youarethealgo.com.evil.')), '')
  assert.equal(voiceClipHash(CLIP.replace('.mp3', '.mp4')), '')
  assert.equal(voiceClipHash(CLIP.replace(HASH, HASH.toUpperCase())), '')
  assert.equal(voiceClipHash(CLIP.replace(HASH, HASH.slice(1))), '')
  assert.equal(voiceClipHash(`${CLIP}?x=1`), '')
  assert.equal(voiceClipHash(''), '')
})

console.log('composeVoiceMessage')
const LINE = voostLine(HASH)
ok('the voost line names the clip by its first 12 hex, and never carries the link', () => {
  assert.equal(LINE, `🎤 Voost! Listen to the next YATA episode to hear nostr:npub1zqdpzty2mshxncqqxy2078qax6mlehsxmpx5095wtxw4tpepkr0s2ce6fj play it. (clip ${HASH.slice(0, 12)})`)
  assert.equal(LINE.length, VOOST_LINE_LENGTH)
  assert.ok(!composeVoiceMessage('hi', CLIP).includes('https://'))
})
ok('text, then the voost line on its own line', () => {
  assert.equal(composeVoiceMessage('  Great episode!  ', CLIP), `Great episode!\n${LINE}`)
})
ok('no text is the line alone; no clip, or an unexpected address, is the text alone', () => {
  assert.equal(composeVoiceMessage('', CLIP), LINE)
  assert.equal(composeVoiceMessage('   ', CLIP), LINE)
  assert.equal(composeVoiceMessage('hello', ''), 'hello')
  assert.equal(composeVoiceMessage('hello', `https://evil.test/${HASH}.mp3`), 'hello')
})
ok('a text too long for the show note is cut so the line survives', () => {
  const out = composeVoiceMessage('x'.repeat(3000), CLIP)
  assert.ok(out.length <= SHOW_NOTE_MAX_MESSAGE)
  assert.ok(out.endsWith(`\n${LINE}`))
  assert.equal(VOICE_TEXT_MAX + 1 + VOOST_LINE_LENGTH, SHOW_NOTE_MAX_MESSAGE)
  assert.equal(composeVoiceMessage('y'.repeat(VOICE_TEXT_MAX), CLIP).length, SHOW_NOTE_MAX_MESSAGE)
})
ok('the cut never leaves half an emoji', () => {
  const out = composeVoiceMessage('😀'.repeat(1000), CLIP)
  assert.ok(out.length <= SHOW_NOTE_MAX_MESSAGE)
  assert.ok(out.endsWith(`\n${LINE}`))
  assert.ok(!/[\uD800-\uDBFF]\n/.test(out), 'a lone high surrogate before the line')
})

console.log('the notes carry the voost line whole')
const episode = { number: 106, title: 'YATA • #106 Something', guid: 'abc-123' }
ok('the site-signed show note carries the line, and /api/sign-boost accepts it', () => {
  const message = composeVoiceMessage('Loved this one. '.repeat(120), CLIP)
  const tpl = buildShowSiteNoteTemplate({
    paidSats: 2100, intendedSats: 2100, legsFailed: 0, message, senderName: '',
    episode, pageUrl: 'https://youarethealgo.com', boostSession: '7d0f1a52-3c43-4b0e-9a55-1d1b2f0c9e11',
  })
  assert.ok(tpl.content.includes(`\n${LINE}\n`), 'the line is on its own line, uncut')
  assert.ok(!tpl.content.includes('voice.youarethealgo.com'))
  const signed = validateShowBoostTemplate({ ...tpl, created_at: Math.floor(Date.now() / 1000) })
  assert.equal(signed.content, tpl.content)
})
ok('a show note with only a clip says 💬 and the line', () => {
  const tpl = buildShowSiteNoteTemplate({
    paidSats: 500, intendedSats: 500, legsFailed: 0, message: composeVoiceMessage('', CLIP), senderName: 'Sam',
    episode: { number: null, title: '', guid: '', kind: 'show' }, pageUrl: 'https://youarethealgo.com',
    boostSession: '7d0f1a52-3c43-4b0e-9a55-1d1b2f0c9e11',
  })
  assert.ok(tpl.content.split('\n').includes(`💬 ${LINE}`))
})
ok('the donor’s own note carries the line as the message’s last line', () => {
  const tpl = buildEpisodeBoostShareTemplate({
    amountSats: 1000, message: composeVoiceMessage('Hi Permanerd', CLIP), episode,
    pageUrl: 'https://youarethealgo.com', boostSession: '7d0f1a52-3c43-4b0e-9a55-1d1b2f0c9e11',
  })
  assert.ok(tpl.content.includes(`Hi Permanerd\n${LINE}\n`))
})
ok('older boosts with the link still read as audio, and the boilerplate strip keeps the link and the line', () => {
  assert.equal(mediaKindOf(CLIP), 'audio')
  assert.equal(stripBoilerplate(`Great show\n${CLIP}`), `Great show\n${CLIP}`)
  assert.equal(stripBoilerplate(`Great show\n${LINE}`), `Great show\n${LINE}`)
})

console.log('small helpers')
ok('formatClock', () => {
  assert.equal(formatClock(0), '0:00')
  assert.equal(formatClock(65.9), '1:05')
  assert.equal(formatClock(VOICE_MAX_SECONDS), '3:00')
  assert.equal(formatClock(-3), '0:00')
})
ok('voiceFilename names the episode when there is one', () => {
  assert.equal(voiceFilename(106), 'yata-voice-boost-ep106.mp3')
  assert.equal(voiceFilename(7), 'yata-voice-boost-ep007.mp3')
  assert.equal(voiceFilename(null), 'yata-voice-boost.mp3')
})
ok('waveformPeaks: one bar per slice, loudest at 1, quiet lifted, silence flat', () => {
  // Four seconds at 8 kHz: silent, quiet, loud, quiet.
  const rate = 8000
  const samples = new Float32Array(rate * 4)
  for (let i = 0; i < samples.length; i++) {
    const amp = [0, 0.1, 0.8, 0.1][Math.floor(i / rate)]
    samples[i] = amp * Math.sin(i / 3)
  }
  const peaks = waveformPeaks(samples, 8)
  assert.equal(peaks.length, 8)
  assert.equal(Math.max(...peaks), 1)
  assert.ok(peaks[0] < peaks[2] && peaks[2] < peaks[4], peaks.join(' '))
  assert.ok(Math.abs(peaks[4] - peaks[5]) < 0.05 && Math.abs(peaks[2] - peaks[6]) < 0.05, peaks.join(' '))
  // Quiet speech still shows: a tenth of the loudest draws well over a tenth.
  assert.ok(peaks[2] > 0.3, String(peaks[2]))
  // Silence and an empty clip are the floor, never zero-height bars.
  assert.ok(peaks[0] > 0 && peaks[0] === peaks[1], peaks.join(' '))
  const empty = waveformPeaks(new Float32Array(0))
  assert.equal(empty.length, WAVE_BARS)
  assert.ok(empty.every((p) => p === empty[0] && p > 0))
  assert.ok(waveformPeaks(new Float32Array(100)).every((p) => p === empty[0]))
})
ok('a player draws one bar per 6 px, pooled from the finer peaks by their loudest', () => {
  assert.equal(barsFor(0), WAVE_BARS)
  assert.equal(barsFor(60), 24)
  assert.equal(barsFor(300), 50)
  assert.equal(barsFor(5000), WAVE_RES)
  assert.deepEqual(poolPeaks([0.2, 0.9, 0.3, 0.4], 2), [0.9, 0.4])
  assert.equal(poolPeaks(Array(WAVE_RES).fill(0.5), 50).length, 50)
  assert.deepEqual(poolPeaks([0.5], 3), [0.5, 0.5, 0.5])
  assert.equal(poolPeaks([], 4).length, 4)
})
ok('voiceSaveName shortens a hash name and keeps other names', () => {
  assert.equal(voiceSaveName(CLIP), 'yata-voice-boost-2973aed9.mp3')
  assert.equal(voiceSaveName('https://x.test/show/memo.m4a'), 'memo.m4a')
})
ok('bucketPeaks scales to the loudest bar and keeps silence visible', () => {
  const bars = bucketPeaks([0, 0.1, 0.2, 0.4, 0.2, 0.1, 0, 0], 4)
  assert.equal(bars.length, 4)
  assert.equal(Math.max(...bars), 1)
  assert.ok(bars.every(v => v >= 0.06 && v <= 1))
  assert.deepEqual(bucketPeaks([], 3), [0.06, 0.06, 0.06])
})

console.log('held clips')
ok('a clip on the show server that will not play says why, never links a dead file', () => {
  assert.ok(isShowVoiceUrl(CLIP))
  assert.ok(!isShowVoiceUrl('https://blossom.primal.net/x.mp3'))
  assert.ok(!isShowVoiceUrl('https://voice.youarethealgo.com.evil.test/x.mp3'))
  assert.equal(voiceStatusText(410), 'Voice message removed')
  assert.equal(voiceStatusText(404), 'Voice message awaiting review')
  assert.equal(voiceStatusText(0), 'Voice message awaiting review')
})
ok('the upload carries no Nostr identity and checks the answer', () => {
  const up = readFileSync(new URL('../login-widget/src/lib/voiceUpload.js', import.meta.url), 'utf8')
  assert.ok(!/Authorization|signWith|getNDK|24242/.test(up), 'voiceUpload.js signs or authorizes')
  assert.ok(up.includes('voiceClipHash(url) !== hash'))
})

console.log('wiring')
ok('a retry reports the message the initial run sent, never a fresh copy of the text box', () => {
  const src = readFileSync(new URL('../login-widget/src/components/MultiLegBoostForm.jsx', import.meta.url), 'utf8')
  assert.equal((src.match(/message:\s*(expandedMessage|message)\.trim\(\)/g) || []).length, 0)
  // Since lb-v169 the fallback is the mention-expanded text (test-mentions.mjs).
  assert.equal((src.match(/message:\s*sentMessageRef\.current \|\| expandedMessage\.trim\(\)/g) || []).length, 2)
  // The clip is uploaded before any payment, and its link composed into the message.
  const up = src.indexOf('uploadVoiceClip(clip.blob)')
  assert.ok(up > 0 && up < src.indexOf('submitBoost('), 'the upload comes before the payment')
  assert.ok(src.includes('trimmedMessage = composeVoiceMessage(trimmedMessage, clipUrl)'))
})
ok('the Feature boost has no voice message; show and episode boosts do', () => {
  const show = readFileSync(new URL('../login-widget/src/components/BoostModal.jsx', import.meta.url), 'utf8')
  const ep = readFileSync(new URL('../login-widget/src/components/EpisodeBoostModal.jsx', import.meta.url), 'utf8')
  assert.ok(show.includes('allowVoice={!feature}'))
  assert.ok(/<MultiLegBoostForm[\s\S]*?\ballowVoice\b[\s\S]*?\/>/.test(ep))
})
ok('every page’s CSP allows blob: media (the review player plays an object URL)', () => {
  const files = ['index.html', 'boosts.html', 'episodes.html', 'events.html', 'market.html', 'podcasts.html',
    'articles.html', 'stats.html', 'supporters.html', 'support.html', 'functions/_middleware.js']
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    const rules = src.match(/media-src[^;"]*/g) || []
    assert.ok(rules.length > 0, `${f} has no media-src`)
    for (const r of rules) assert.ok(/\bblob:/.test(r), `${f}: ${r}`)
  }
})

console.log(`\n${passed} passed`)
