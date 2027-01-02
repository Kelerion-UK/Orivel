// What the search box in Settings can find. Each `label` is text that's really on screen there (so we can
// scroll to it; test/settings-index.test.js checks), `more` is other words people might type.
//   tab      a Settings tab        network  in the network's settings window
//   menu     not in Settings at all: say where it is instead
export const SETTINGS_INDEX = [
	{ tab: "appearance", label: "Language", more: "translation english" },
	{ tab: "appearance", label: "Windows", more: "tiled floating panes layout split" },
	{ tab: "appearance", label: "Size", more: "zoom text bigger smaller font scale" },
	{ tab: "appearance", label: "Pulse conversations with new messages", more: "unread flash" },
	{ tab: "appearance", label: "Subtle unread counts", more: "badge" },
	{ tab: "appearance", label: "Message layout", more: "bubbles classic modern" },
	{ tab: "appearance", label: "Show avatars", more: "pictures photos" },
	{ tab: "appearance", label: "Colours in messages", more: "colors mirc" },
	{ tab: "appearance", label: "Coloured nicks", more: "colors names" },
	{ tab: "appearance", label: "Clock", more: "time 24h 12h timestamps seconds" },
	{ tab: "themes", label: "Create theme", more: "dark light colours colors wallpaper" },
	{ tab: "chat", label: "Show joins, parts & quits", more: "events hide join part" },
	{ tab: "chat", label: "Link previews", more: "url cards" },
	{ tab: "chat", label: "Show images & videos automatically", more: "pictures media load" },
	{ tab: "chat", label: "Save folder for downloads", more: "download files" },
	{ tab: "chat", label: "Emoji reactions when hovering a message", more: "react" },
	{ tab: "chat", label: "@ button for nicks (phones)", more: "at sign mention tab complete nick list phone keyboard", touch: true },
	{ tab: "chat", label: "Voice notes", more: "microphone audio speech recording" },
	{ tab: "chat", label: "Show typing indicators", more: "is typing" },
	{ tab: "chat", label: "Typing history", more: "up arrow clear recall" },
	{ tab: "chat", label: "Enter sends", more: "return new line keyboard" },
	{ tab: "chat", label: "Word suggestions", more: "predictive autocomplete" },
	{ tab: "chat", label: "Suggest fixes for typos", more: "spelling did you mean" },
	{ tab: "chat", label: "/whois opens a conversation", more: "whois" },
	{ tab: "chat", label: "Quit message", more: "part leave goodbye" },
	{ tab: "chat", label: "Open irc:// links here", more: "protocol handler", account: true },
	{ tab: "notifications", label: "Push Notifications", more: "alerts phone desktop" },
	{ tab: "notifications", label: "Sound on this device", more: "ping mute noise" },
	{ tab: "notifications", label: "Quiet hours", more: "do not disturb night silent dnd" },
	{ tab: "notifications", label: "Highlights", more: "highlight rules mentions keywords words notify" },
	{ tab: "privacy", label: "Message requests", more: "strangers unknown spam dm" },
	{ tab: "privacy", label: "Ignored people", more: "ignore unignore block mute person" },
	{ tab: "privacy", label: "Hidden lines", more: "filter hide text phrases spam" },
	{ tab: "privacy", label: "Voice calls", more: "ring video call allow", calls: true },
	{ tab: "privacy", label: "Send typing notifications", more: "is typing" },
	{ tab: "privacy", label: "Mark me away when no browser is open", more: "away status afk" },
	{ tab: "account", label: "Password", more: "change login", account: true },
	{ tab: "account", label: "Two-factor sign-in codes", more: "2fa totp authenticator security", account: true },
	{ tab: "account", label: "Passkeys", more: "fingerprint face webauthn security", account: true },
	{ tab: "account", label: "Signed-in devices", more: "sessions sign out logout", account: true },
	{ tab: "account", label: "Your uploads", more: "files pastes delete uploaded", account: true },
	{ tab: "profile", label: "Avatar URL", more: "picture photo upload" },
	{ tab: "profile", label: "Display name", more: "pronouns status website name colour" },
	{ tab: "menus", label: "Menu profile", more: "right-click actions operator commands" },
	{ tab: "about", label: "Keyboard shortcuts", more: "keys hotkeys help" },
	{ network: true, label: "Nickname", more: "nick name channels join real name", account: true },
	{ network: true, label: "Take my nickname back when it's free", more: "reclaim ghost nick", account: true },
	{ network: true, label: "Rejoin a channel after being kicked", more: "kick auto rejoin", account: true },
	{ network: true, label: "Commands on connect", more: "perform nickserv identify oper", account: true },
	{ network: true, label: "Sign-in", more: "sasl account nickserv password certificate", account: true },
	{ menu: /* i18n */ "A channel's ⋯ button → Channel settings", label: "Channel settings…", more: "topic modes bans ban list" },
	{ menu: /* i18n */ "A conversation's ⋯ button", label: "Notify for every message", more: "channel notifications level mute" },
	{ menu: /* i18n */ "A conversation's ⋯ button", label: "Clear history", more: "delete erase messages" },
	{ menu: /* i18n */ "A conversation's ⋯ button", label: "Links and files", more: "shared urls uploads" },
	{ menu: /* i18n */ "A conversation's ⋯ button", label: "Jump to date…", more: "history day calendar" },
	{ menu: /* i18n */ "A message's ⋯ button; the list is in Search → Saved", label: "Save message", more: "bookmark star saved", account: true },
];

/** Entries matching every word typed, in what's on screen (translated or not) or the extra words. */
export function searchSettings(query, translate, available = () => true) {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	return SETTINGS_INDEX.filter((e) => {
		if (!available(e)) return false;
		const text = `${translate(e.label)} ${e.label} ${e.more}`.toLowerCase();
		return words.every((w) => text.includes(w));
	});
}
