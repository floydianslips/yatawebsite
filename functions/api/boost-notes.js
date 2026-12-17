// GET /api/boost-notes → { paused }: the widget asks before posting a boost
// note. The rule is functions/_shared/boost-notes-pause.js.
import { boostNotesPaused } from '../_shared/boost-notes-pause.js'

export async function onRequestGet({ request, env }) {
  const paused = boostNotesPaused(env, new URL(request.url).host)
  return new Response(JSON.stringify({ paused }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}
