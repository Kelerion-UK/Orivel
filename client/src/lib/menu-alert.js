// The phone's ☰ button, which hides the conversation list: does anything new wait behind it?
// "hl" for a DM or a mention (the sidebar's red badges), "new" for other new messages in a channel,
// null for nothing. The open conversation, muted ones, and message requests don't count.
export function menuAlert(buffers, activeId) {
	let alert = null;
	for (const b of buffers) {
		if (b.id === activeId || b.muted || b.request || !b.unread) continue;
		if (b.type === "query" || b.highlights) return "hl";
		if (b.type === "channel") alert = "new";
	}
	return alert;
}
