// Emoji in message text: whole sequences (skin tones, flags, families, keycaps). RGI_Emoji needs the
// regex "v" flag; older browsers get an equivalent built from Unicode properties.
export const EMOJI_RE = (() => {
	try {
		return new RegExp("\\p{RGI_Emoji}", "gv");
	} catch {
		return /(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)/gu;
	}
})();

/** Any emoji in the text? (Resets the global regex's position first.) */
export function hasEmoji(text) {
	EMOJI_RE.lastIndex = 0;
	return EMOJI_RE.test(text);
}

/** Split text into plain and emoji pieces: [{ text, emoji: bool }]. */
export function splitEmoji(text) {
	const out = [];
	let last = 0;
	EMOJI_RE.lastIndex = 0;
	for (const m of text.matchAll(EMOJI_RE)) {
		if (m.index > last) out.push({ text: text.slice(last, m.index), emoji: false });
		out.push({ text: m[0], emoji: true });
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last), emoji: false });
	return out;
}

// Names for every emoji (Unicode's emoji-test.txt, see assets/emoji-names.LICENSE), loaded on first use
let names = null;
let loading = null;
export function emojiName(ch) {
	if (names) return names[ch] || names[ch.replace(/\uFE0F/g, "")] || null;
	loading ||= import("../assets/emoji-names.json").then((m) => (names = m.default));
	return loading.then(() => emojiName(ch));
}

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "😮", "😢", "👀", "🙏"];

// Common :shortcodes: for tab-completion and the picker.
export const EMOJI = {
	smileys: { smile: "😄", grin: "😁", joy: "😂", rofl: "🤣", wink: "😉", blush: "😊", innocent: "😇", heart_eyes: "😍", star_struck: "🤩", kiss: "😘", yum: "😋", stuck_out_tongue: "😛", zany: "🤪", thinking: "🤔", shush: "🤫", neutral: "😐", expressionless: "😑", smirk: "😏", unamused: "😒", roll_eyes: "🙄", grimace: "😬", relieved: "😌", pensive: "😔", sleepy: "😪", sleeping: "😴", mask: "😷", nerd: "🤓", sunglasses: "😎", confused: "😕", worried: "😟", open_mouth: "😮", astonished: "😲", flushed: "😳", pleading: "🥺", cry: "😢", sob: "😭", scream: "😱", angry: "😠", rage: "😡", skull: "💀", poop: "💩", clown: "🤡", ghost: "👻", alien: "👽", robot: "🤖", upside_down: "🙃", melting: "🫠", salute: "🫡", facepalm: "🤦", shrug: "🤷" },
	gestures: { thumbsup: "👍", "+1": "👍", thumbsdown: "👎", "-1": "👎", ok_hand: "👌", v: "✌️", crossed_fingers: "🤞", wave: "👋", clap: "👏", raised_hands: "🙌", pray: "🙏", handshake: "🤝", muscle: "💪", point_up: "☝️", eyes: "👀", brain: "🧠", writing: "✍️", fist: "✊" },
	hearts: { heart: "❤️", orange_heart: "🧡", yellow_heart: "💛", green_heart: "💚", blue_heart: "💙", purple_heart: "💜", black_heart: "🖤", broken_heart: "💔", sparkling_heart: "💖", two_hearts: "💕" },
	nature: { sun: "☀️", moon: "🌙", star: "⭐", sparkles: "✨", zap: "⚡", fire: "🔥", rainbow: "🌈", snowflake: "❄️", cloud: "☁️", umbrella: "☔", seedling: "🌱", cherry_blossom: "🌸", rose: "🌹", cat: "🐱", dog: "🐶", fox: "🦊", panda: "🐼", penguin: "🐧", unicorn: "🦄", bug: "🐛", turtle: "🐢", snake: "🐍", crab: "🦀", octopus: "🐙" },
	food: { coffee: "☕", tea: "🍵", beer: "🍺", beers: "🍻", wine: "🍷", pizza: "🍕", burger: "🍔", fries: "🍟", taco: "🌮", sushi: "🍣", ramen: "🍜", cake: "🍰", cookie: "🍪", doughnut: "🍩", apple: "🍎", avocado: "🥑", popcorn: "🍿" },
	objects: { tada: "🎉", confetti: "🎊", gift: "🎁", trophy: "🏆", medal: "🏅", rocket: "🚀", bulb: "💡", lock: "🔒", key: "🔑", hammer: "🔨", wrench: "🔧", gear: "⚙️", computer: "💻", keyboard: "⌨️", phone: "📱", bell: "🔔", mega: "📣", book: "📖", memo: "📝", pushpin: "📌", link: "🔗", package: "📦", hourglass: "⏳", alarm: "⏰", money: "💰", gem: "💎", game: "🎮", music: "🎵", headphones: "🎧", camera: "📷" },
	symbols: { check: "✅", white_check_mark: "✅", x: "❌", warning: "⚠️", no_entry: "⛔", question: "❓", exclamation: "❗", "100": "💯", recycle: "♻️", infinity: "♾️", arrow_up: "⬆️", arrow_down: "⬇️", arrow_right: "➡️", new: "🆕", ok: "🆗", cool: "🆒", soon: "🔜", top: "🔝", zzz: "💤", boom: "💥", speech: "💬", thought: "💭" },
};

export const EMOJI_FLAT = Object.assign({}, ...Object.values(EMOJI));

export function searchEmoji(prefix, limit = 8) {
	const p = prefix.toLowerCase();
	return Object.entries(EMOJI_FLAT)
		.filter(([k]) => k.startsWith(p))
		.slice(0, limit)
		.map(([name, char]) => ({ name, char }));
}

/** Replace :shortcode: in outgoing text. */
export function replaceShortcodes(text) {
	return text.replace(/(^|\s):([a-z0-9_+-]{1,30}):(?=\s|$)/gi, (m, pre, code) => (EMOJI_FLAT[code.toLowerCase()] ? pre + EMOJI_FLAT[code.toLowerCase()] : m));
}
