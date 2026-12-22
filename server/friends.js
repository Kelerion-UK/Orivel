// The friends list kept by a network's services: people who agreed to see when the other is around. Only on networks
// that offer it in the form below (docs/friends.md); everywhere else nothing is shown.
//
// Finding out must be harmless on a network whose /friends is something else, so first we only look: "WHO Friends" has
// to show a network service (an operator) whose description starts with "Friends lists". Then "FRIENDS APP", a server
// alias, asks for the list; services send it whole, and again whenever it changes, until we disconnect:
//   :Friends NOTICE me :APP 1 BEGIN message|notice|off on|off 100      alerts, hiding, most friends allowed
//   :Friends NOTICE me :APP 1 FRIENDS bob/on carol/away/Carol_ dan/off     (the third part: the nick in use, if another)
//   :Friends NOTICE me :APP 1 IN ann/1797870000     … OUT eve/1797870000     … BLOCKED fred     … END
// "FRIENDS APP ADD bob" and the other changes answer "APP 1 RE text", then "APP 1 DONE".
// 421 (unknown command) and 440 (services are down) mean it isn't there, or not now.

export const name = "friends";
export const serviceAliases = { friends: "Friends" }; // /friends typed in a channel is answered there

const SERVICE = "friends";
const CHANGES = new Set(["ADD", "ACCEPT", "DECLINE", "CANCEL", "REMOVE", "BLOCK", "UNBLOCK", "ALERTS", "HIDE"]);
const NICK = /^[^\s:,!@/#&][^\s,!@/]{0,49}$/;
const FORMATTING = /\x03(?:\d{1,2}(?:,\d{1,2})?)?|[\x02\x0f\x16\x1d\x1e\x1f]/g;
const ANSWER_MS = 10_000;
const LOOK_AGAIN_MS = [2 * 60_000, 10 * 60_000]; // services may have been away just as we connected
const AGAIN_MS = 5 * 60_000; // services forget who asked when they restart, so ask again now and then
const MAX_ITEMS = 1000;

const lower = (s) => String(s || "").toLowerCase();

// Kept on the Network (net.friendsApp), not in this module: a hot update loads the module afresh, and the new one has
// to be able to stop the old one's timer.
function stop(net) {
	const st = net.friendsApp;
	if (!st) return;
	clearTimeout(st.timer);
	for (const p of st.queue) {
		clearTimeout(p.timer);
		p.resolve({ ok: false, error: "The connection was closed" });
	}
	net.friendsApp = null;
}

function later(net, st, ms, fn) {
	clearTimeout(st.timer);
	st.timer = setTimeout(() => net.friendsApp === st && fn(), ms);
	st.timer.unref?.();
}

// Is there a friends service here at all?
function look(net, st) {
	if (!net.conn?.registered) return;
	st.looking = true;
	st.found = false;
	net.conn.raw("WHO", ["Friends"]);
	later(net, st, ANSWER_MS, () => looked(net, st)); // a server that doesn't answer
}
function looked(net, st) {
	st.looking = false;
	if (st.found) {
		net.friendsService = st.found; // kept on the Network, so a hot update needn't look again
		return ask(net, st);
	}
	const wait = LOOK_AGAIN_MS[st.looks++];
	if (wait) later(net, st, wait, () => look(net, st));
	else clearTimeout(st.timer);
}

function ask(net, st) {
	if (!net.conn?.registered) return;
	st.asking = true;
	st.answered = false;
	net.conn.raw("FRIENDS", ["APP"]);
	later(net, st, ANSWER_MS, () => {
		if (!st.answered) net.setAddonData(name, null);
		st.asking = false;
		if (!st.known) return; // it never answered in our form: leave it alone
		later(net, st, AGAIN_MS, () => ask(net, st));
	});
}

export function onLogin({ net }) {
	stop(net);
	if (!net.conn?.account) return net.setAddonData(name, null);
	const st = (net.friendsApp = { queue: [], building: null, asking: false, answered: false, looking: false, found: false, looks: 0, known: !!(net.addonData?.[name] && net.friendsService), timer: null });
	// not everyone in the same second after an update or a server restart
	later(net, st, (net.addonData?.[name] ? 2000 : 500) + Math.random() * 1500, () => (st.known ? ask(net, st) : look(net, st)));
}

export function onDisconnect({ net }) {
	stop(net);
	net.friendsService = null;
	net.setAddonData?.(name, null);
}

export function parseLine(text, data) {
	const [kind, ...items] = text.split(" ").filter(Boolean);
	const add = (list, x) => list.length < MAX_ITEMS && list.push(x);
	if (kind === "BEGIN") return { alerts: ["notice", "off"].includes(items[0]) ? items[0] : "message", hide: items[1] === "on", max: parseInt(items[2], 10) || 100, friends: [], in: [], out: [], blocked: [] };
	if (!data) return null;
	for (const it of items) {
		const [who, a, nick] = it.split("/");
		if (kind === "FRIENDS") add(data.friends, { name: who, state: a === "on" || a === "away" ? a : "off", nick: nick || who });
		else if (kind === "IN") add(data.in, { name: who, at: Number(a) * 1000 || 0 });
		else if (kind === "OUT") add(data.out, { name: who, at: Number(a) * 1000 || 0 });
		else if (kind === "BLOCKED") add(data.blocked, who);
	}
	return data;
}

export function onLine({ net, msg }) {
	const st = net.friendsApp;
	if (!st) return false;
	if (msg.command !== "NOTICE") {
		if (st.looking && msg.command === "352" && lower(msg.params[5]) === SERVICE) {
			// 352 <me> <channel> <user> <host> <server> <nick> <flags> :<hops> <description>     ("*" in the flags: an operator)
			if (String(msg.params[6]).includes("*") && /^\d+ Friends lists\b/i.test(msg.params[7] || "")) st.found = lower(`${msg.params[2]}@${msg.params[3]}`);
			return true;
		}
		if (st.looking && msg.command === "315" && lower(msg.params[1]) === SERVICE) {
			looked(net, st);
			return true;
		}
		// 421 <me> FRIENDS :Unknown command     440 <me> Friends :Services are currently down
		if ((msg.command !== "421" && msg.command !== "440") || lower(msg.params[1]) !== SERVICE) return false;
		if (st.queue[0]?.sent) finish(net, st, { ok: false, error: "The friends service isn't available right now" });
		else if (!st.asking) return false; // the answer to a /friends typed by hand
		st.asking = false;
		net.setAddonData(name, null);
		if (msg.command === "421" || !st.known) clearTimeout(st.timer); // no such feature here: don't ask again
		else later(net, st, 60_000, () => ask(net, st));
		return true;
	}
	if (lower(msg.nick) !== SERVICE) return false;
	// Only the service WHO showed (same user@host): anyone can take the nick Friends where it isn't reserved,
	// and on a network without the service at all, a "list" from them would be shown and the notices hidden.
	if (!net.friendsService || lower(`${msg.user}@${msg.host}`) !== net.friendsService) return false;
	const text = String(msg.params[1] ?? "").replace(FORMATTING, "");
	const m = /^APP 1 (.*)$/.exec(text);
	if (!m) {
		if (!st.asking || !/^Unknown command/i.test(text)) return false;
		clearTimeout(st.timer); // a friends service that can't do this
		st.asking = false;
		return true;
	}
	const line = m[1];
	st.answered = st.known = true;
	if (line === "LOGIN" || line === "CLOSED") {
		st.building = null;
		net.setAddonData(name, null);
	} else if (line === "END") {
		if (st.building) net.setAddonData(name, st.building);
		st.building = null;
	} else if (line === "DONE") finish(net, st, { ok: true, text: st.reply || "" });
	else if (line.startsWith("RE ")) st.reply = ((st.reply ? st.reply + " " : "") + line.slice(3)).slice(0, 2000); // a reply is a sentence or two
	else st.building = parseLine(line, st.building);
	return true;
}

function finish(net, st, result) {
	const p = st.queue[0];
	st.reply = "";
	if (!p?.sent) return;
	st.queue.shift();
	clearTimeout(p.timer);
	p.resolve(result);
	next(net, st);
}

// One change at a time, so that each answer belongs to the right one
function next(net, st) {
	const p = st.queue[0];
	if (!p || p.sent) return;
	p.sent = true;
	st.reply = "";
	net.conn.raw("FRIENDS", ["APP", p.cmd, p.arg]);
	p.timer = setTimeout(() => finish(net, st, { ok: false, error: "No answer from the friends service" }), ANSWER_MS);
	p.timer.unref?.();
}

export function onRequest({ net, session, m }) {
	const cmd = String(m.cmd || "").toUpperCase();
	const arg = String(m.arg || "").trim();
	if (!CHANGES.has(cmd)) return { ok: false, error: "Unknown request" };
	if (cmd === "ALERTS" ? !["message", "notice", "off"].includes(arg) : cmd === "HIDE" ? !["on", "off"].includes(arg) : !NICK.test(arg)) return { ok: false, error: "That isn't a nickname" };
	const st = net.friendsApp;
	if (!st || !net.conn?.registered || !net.addonData?.[name]) return { ok: false, error: "The friends service isn't available right now" };
	if (session.guestAllow?.(name, 20, 60_000) === false || st.queue.length >= 10) return { ok: false, error: "You're doing that too quickly. Wait a moment" };
	return new Promise((resolve) => {
		st.queue.push({ cmd, arg, resolve, sent: false, timer: null });
		next(net, st);
	});
}
