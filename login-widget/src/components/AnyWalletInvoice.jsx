/**
 * The "Pay with any wallet" screen: one invoice, as a QR code to scan or a
 * link that opens the wallet app on this device. No wallet is connected.
 *
 * By the time this mounts the boost's kind 30078 is already on the relays
 * (prepareShowInvoice), so the boost counts even if the donor pays and closes
 * the page: the bots find the record by the payment's hash. Staying open only
 * buys the "Paid" screen and the note posted right away.
 *
 * Nothing here is counted as an in-flight boost, deliberately: that arms a
 * beforeunload prompt, which some phones raise on the tap that opens the
 * wallet app.
 */

import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { confirmInvoiceSettled } from '../lib/boostagram.js'
import { bolt11ExpiresAt, watchInvoice } from '../lib/invoiceWatch.js'

export default function AnyWalletInvoice({ invoice, paymentHash, verifyUrl, sats, onPaid, onBack, onRenew }) {
  const [expired, setExpired] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const onPaidRef = useRef(onPaid)
  onPaidRef.current = onPaid

  useEffect(() => {
    const ctrl = new AbortController()
    setExpired(false)
    watchInvoice({
      check: () => confirmInvoiceSettled(verifyUrl, paymentHash, { attempts: 1 }),
      expiresAt: bolt11ExpiresAt(invoice),
      signal: ctrl.signal,
    }).then((end) => {
      if (ctrl.signal.aborted) return
      if (end === 'settled') onPaidRef.current?.()
      else if (end === 'expired') setExpired(true)
    })
    return () => ctrl.abort()
  }, [invoice, paymentHash, verifyUrl])

  async function copy() {
    try {
      await navigator.clipboard.writeText(invoice)
      setCopyFailed(false)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopyFailed(true)
    }
  }

  const secondary = 'w-full py-2.5 px-4 rounded-lg bg-[var(--modal-field,#fffdf7)] hover:bg-[var(--modal-inset,#f1e8d2)] text-[var(--ink,#2d2010)] text-sm border border-[var(--modal-line,#d4c4a0)] transition-colors'
  const primary = 'w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#a85500)] hover:bg-[var(--brand-ddd,#8a4500)] text-white text-sm font-medium transition-colors flex items-center justify-center'

  if (expired) {
    return (
      <div className="space-y-4 text-center py-4" role="status">
        <p className="text-base font-semibold text-[var(--ink,#2d2010)]">This code has expired</p>
        <p className="text-xs text-[var(--muted,#6b5a3e)] leading-relaxed">
          We didn’t see a payment. Get a new code to try again. Your message is still here.
        </p>
        <button type="button" onClick={onRenew} className={primary}>Get a new code</button>
        <button type="button" onClick={onBack} className={secondary}>Back to my boost</button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="text-center space-y-1">
        <p className="text-base font-semibold text-[var(--ink,#2d2010)]">Pay {sats.toLocaleString()} sats</p>
        <p className="text-xs text-[var(--muted,#6b5a3e)] leading-relaxed">
          Scan this with any Lightning wallet, such as Wallet of Satoshi, Primal or Coinos.
          Paying on this device? Tap “Open in wallet”.
        </p>
      </div>

      {/* White whatever the theme: a scanner needs the contrast and the quiet
          zone. Upper case makes a smaller QR and reads as the same invoice. */}
      <div className="flex justify-center">
        <div className="p-3 bg-white rounded-lg border border-[var(--modal-line,#d4c4a0)]">
          <QRCodeSVG value={invoice.toUpperCase()} size={232} title="Lightning invoice QR code" />
        </div>
      </div>

      <a href={`lightning:${invoice}`} className={primary} style={{ textDecoration: 'none' }}>
        Open in wallet
      </a>
      <button type="button" onClick={copy} className={secondary}>
        {copied ? 'Copied!' : 'Copy invoice'}
      </button>
      {copyFailed && (
        <textarea
          readOnly
          rows={3}
          value={invoice}
          onFocus={(e) => e.target.select()}
          aria-label="Lightning invoice"
          className="w-full bg-[var(--modal-field,#fffdf7)] border border-[var(--modal-line,#d4c4a0)] rounded-lg px-3 py-2 text-xs text-[var(--ink,#2d2010)] font-mono"
        />
      )}

      {verifyUrl && (
        <p className="flex items-center justify-center gap-2 text-xs text-[var(--muted,#6b5a3e)]" role="status">
          <span className="inline-block w-2 h-2 rounded-full bg-[var(--brand,#f7931a)] animate-pulse" aria-hidden="true" />
          Waiting for your payment…
        </p>
      )}
      <p className="text-[11px] text-[var(--muted,#6b5a3e)] text-center leading-snug">
        {verifyUrl
          ? 'This changes to “Paid” when it arrives. If you close the page after paying, your boost still counts.'
          : 'We can’t see the payment from here, so check your wallet to be sure it went through. Your boost still counts.'}
      </p>

      <button type="button" onClick={onBack} className={secondary}>Back</button>
    </div>
  )
}
