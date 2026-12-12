/** Is `pending` (sent from this page, not yet echoed) already in `msgs`? By its temporary id, or the way a
 *  live echo without labeled-response is matched: your own line with the same text, sent since. The server's
 *  time may come from the IRC server's clock, hence the slack. */
export function sentCopy(msgs, pending) {
	return msgs.some((m) => (m.tempId && m.tempId === pending.id) || (m.self && m.text === pending.text && m.time >= pending.time - 60_000));
}

/** How long an unsent message waits for the connection to come back before it's given up on: sent much later,
 *  it would arrive out of place in the conversation. */
export const OUTBOX_MAX_AGE = 10 * 60_000;

/** After a reconnect, of the unconfirmed messages carried over (not in the backlog): which to send again, and
 *  which have waited too long. */
export function resendPlan(pend, now) {
	const resend = [];
	const expire = [];
	for (const m of pend) (m.out && now - m.time < OUTBOX_MAX_AGE ? resend : expire).push(m);
	return { resend, expire };
}
