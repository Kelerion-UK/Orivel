/** Is `pending` (sent from this page, not yet echoed) already in `msgs`? By its temporary id, or the way a
 *  live echo without labeled-response is matched: your own line with the same text, sent since. The server's
 *  time may come from the IRC server's clock, hence the slack. */
export function sentCopy(msgs, pending) {
	return msgs.some((m) => (m.tempId && m.tempId === pending.id) || (m.self && m.text === pending.text && m.time >= pending.time - 60_000));
}
