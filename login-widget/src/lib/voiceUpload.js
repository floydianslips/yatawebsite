/**
 * Upload a voice clip to the show's own server (voice.youarethealgo.com,
 * `voice-server/yata_voice.py`), Blossom's PUT /upload shape without the
 * Nostr auth event: the server identifies a clip by the sha256 of its bytes,
 * and a signed upload would put the booster's npub on a file whose boost may
 * be anonymous. Spam is bounded by the server's size, length and rate limits,
 * and nothing it stores is served until Josh approves it.
 *
 * Answers { url, sha256 }. The hash is the one computed here, and an answer
 * naming a different hash or another address is refused, so the URL that
 * goes into the payment names these bytes on this server.
 */
import { VOICE_SERVER, voiceClipHash, voiceClipUrl } from './voiceMessage.js'

async function sha256Hex(buffer) {
  if (!crypto?.subtle) throw new Error('voice upload needs HTTPS')
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function uploadVoiceClip(blob, { timeoutMs = 90_000 } = {}) {
  const buffer = await blob.arrayBuffer()
  const hash = await sha256Hex(buffer)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  let res
  try {
    res = await fetch(`${VOICE_SERVER}/upload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'audio/mpeg', 'X-SHA-256': hash },
      body: buffer,
      signal: ac.signal,
    })
  } catch (e) {
    throw new Error(ac.signal.aborted ? 'the upload timed out' : `the upload failed (${e?.message || e})`)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    const why = (res.headers.get('x-reason') || '').slice(0, 200)
    throw new Error(why || `the server answered ${res.status}`)
  }
  let data = null
  try { data = await res.json() } catch {}
  if (data?.sha256 && data.sha256 !== hash) throw new Error('the server stored different bytes than were sent')
  const url = data?.url || voiceClipUrl(hash)
  if (voiceClipHash(url) !== hash) throw new Error('the server answered with an unexpected address')
  return { url, sha256: hash }
}
