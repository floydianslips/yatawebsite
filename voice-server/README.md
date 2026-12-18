# voice.youarethealgo.com: voice boosts, held for review

The boost forms on youarethealgo.com record a voice message (up to 3:00,
64 kbps mono MP3, about 1.45 MB) and upload it here before the boost is
paid. The clip's link goes into the boost message. **Nothing plays until
Josh approves it** on the review page; until then the link answers 404 and
the site's player says "Voice message awaiting review". A deleted clip
answers 410 ("Voice message removed") and the same bytes cannot be uploaded
again.

What deleting can't do: the link text stays in the payment, the Nostr notes
and other apps (Fountain, Helipad) for good, and anyone who downloaded an
approved clip keeps their copy.

## Files

| File | What it is |
| --- | --- |
| `yata_voice.py` | The service and its command line (Python standard library only) |
| `test_yata_voice.py` | Its tests: `python3 -I voice-server/test_yata_voice.py` |
| `Caddyfile.voice` | The Caddy site block (approved clips from disk, the rest to the service) |
| `yata-voice.service` | systemd unit for the service, as user `yata-voice` |
| `yata-voice-purge.service` / `.timer` | Daily: delete unpaid uploads older than 7 days |

## On the VPS

- `/opt/yata-voice/yata_voice.py`: the code (root-owned, read-only).
- `/srv/yata-voice/pending/` (700): uploads waiting for review.
- `/srv/yata-voice/approved/` (755): what Caddy serves.
- `/srv/yata-voice/removed/` (700): one empty tombstone per deleted clip.
- The review page reads the bots' ledger at `/srv/yata-data/sats.json` to show
  which boost carried each clip.

Review: `https://voice.youarethealgo.com/review` (Caddy basic auth), or on
the server:

```
runuser -u yata-voice -- python3 -I /opt/yata-voice/yata_voice.py list
runuser -u yata-voice -- python3 -I /opt/yata-voice/yata_voice.py approve <sha256>
runuser -u yata-voice -- python3 -I /opt/yata-voice/yata_voice.py delete <sha256>
```

## Email alert

When `/etc/yata-voice/alert.env` (root, mode 600) sets `VOICE_ALERT_TO` and
`VOICE_SMTP_HOST`, a new upload emails Josh "N voice boosts waiting for
review" with the review link; nothing about the clip or the listener is in
it. Clips arriving close together share one email, at most one every 10
minutes. Settings: `VOICE_ALERT_TO`, `VOICE_ALERT_FROM` (defaults to the
SMTP user), `VOICE_SMTP_HOST`, `VOICE_SMTP_PORT` (587 STARTTLS, or 465),
`VOICE_SMTP_USER`, `VOICE_SMTP_PASSWORD`, `VOICE_ALERT_MIN_SECONDS` (600),
`VOICE_ALERT_DELAY_SECONDS` (60). Check the login with
`set -a; . /etc/yata-voice/alert.env; set +a; runuser -u yata-voice -- python3 -I /opt/yata-voice/yata_voice.py test-alert`
(as root), and restart the service after editing the file.

## Limits (environment variables on the unit, defaults shown)

`VOICE_MAX_BYTES` 2000000 · `VOICE_MAX_SECONDS` 181 · 64 kbps mono layer III
only · `VOICE_UPLOADS_PER_HOUR` 10 per IP · `VOICE_PENDING_CAP_BYTES` 500 MB
· `VOICE_PURGE_DAYS` 7. The widget's side is
`login-widget/src/lib/voiceMessage.js` (`VOICE_SERVER`, `VOICE_MAX_SECONDS`)
and `voiceUpload.js`; the player is `assets/js/voice-player.js` (`VOICE_HOST`).
Change the host in all three, and in `ALLOWED_ORIGIN_RE` / `PUBLIC_BASE` here.
