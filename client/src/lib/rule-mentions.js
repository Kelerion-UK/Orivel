// Which highlight rule each mention matches. The server doesn't record that, so the browser re-tests the messages
// in Mentions (your newest 200) with the very same matcher the server uses (server/highlight.js).
import { compileHighlighter, normalizeRules } from "../../../server/highlight.js";

/** True if this mention (a search result: { netId, buffer, msg }) matches the rule. */
export function mentionMatches(rule, r, exceptions = []) {
	const match = compileHighlighter({ rules: [{ ...rule, enabled: true }], exceptions, highlightNick: false });
	return matchOne(match, r);
}

function matchOne(match, r) {
	const m = r.msg || {};
	const mask = m.nick ? `${m.nick}!${m.user || "*"}@${m.host || "*"}` : "";
	return match(m.text || "", { fromNick: m.nick, fromMask: mask, channel: r.buffer, networkId: r.netId, rulesOnly: true }).length > 0;
}

/** { ruleId: count } over these mentions, for every rule with a pattern (switched-off ones too). */
export function countByRule(rules, results, exceptions = []) {
	const out = {};
	for (const rule of rules || []) {
		if (!String(rule.pattern || "").trim()) continue;
		const match = compileHighlighter({ rules: [{ ...rule, enabled: true }], exceptions, highlightNick: false });
		out[rule.id] = (results || []).filter((r) => matchOne(match, r)).length;
	}
	return out;
}

/**
 * The colour chosen for a highlighted message: that of the first rule in the list that has one and matches.
 * Returns (msg, bufferName, netId) => "#rrggbb" | null. Worked out when a message is shown, not stored with it, so
 * changing a rule's colour recolours what's already there. Only rules with a colour are compiled.
 */
export function compileColours(rules) {
	const coloured = normalizeRules(rules).filter((r) => r.enabled && r.color);
	if (!coloured.length) return () => null;
	const match = compileHighlighter({ rules: coloured, highlightNick: false });
	return (msg, buffer, netId) => {
		if (!msg?.highlight) return null; // the server decided, exceptions ("never highlight from") included
		const hit = new Set(match(msg.text || "", { fromNick: msg.nick, channel: buffer, networkId: netId }).map((h) => h.ruleId));
		return coloured.find((r) => hit.has(r.id))?.color || null;
	};
}
