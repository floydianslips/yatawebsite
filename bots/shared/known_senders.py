"""Npubs for supporters whose boosts carry only a display name.

Some apps send a boost with a name and no Nostr identity, so the ledger and
the boost wall have no npub for it and the site shows no avatar. Josh confirmed
these by hand (2026-12-16). The match is EXACT: the name as the boost carries
it, no case folding, no trimming, no fuzzy match, because a near-miss name is
somebody else until someone says otherwise. An npub the boost carries itself
always wins.

Applied where a sender_npub is filled: sats-log's apply_manual_overrides (every
boost row, every run), its stream aggregates (build_node_stream_rows for
keysend and Castamatic, supporter_to_row for Fountain) and their split-snapshot
key (_row_split_key), and boost_wall.build_record (both wall writers). Zap rows
always carry an npub and no name, so they need nothing.
"""

KNOWN_SENDER_NPUBS = {
    # Chad Farrow, BoostMeBitch's developer: his own name, and the name BMB
    # gives a group boost he sends.
    "ChadF":               "npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7",
    "ChadF and 33 others": "npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7",
    # The ₿ is U+20BF, as the boosts spell it.
    "The Bullish ₿itcoiner": "npub15ypxpg429uyjmp0zczuza902chuvvr4pn35wfzv8rx6cej4z8clq6jmpcx",
    # Sir TJ the Wrathful, under the three spellings his boosts carry.
    "Sir TJ The Wrathful": "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9",
    "Wrathful T":          "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9",
    "Wrathful-T":          "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9",
}


def known_sender_npub(sender_npub, sender_name):
    """The npub to record: the boost's own when it has one, else the known
    npub for exactly this name, else the (empty) value it came with."""
    if sender_npub:
        return sender_npub
    return KNOWN_SENDER_NPUBS.get(sender_name or "", sender_npub)
