# Themes

Back to the [README](../README.md).


You'll find themes under **Settings → Themes**. To make your own, click **Create theme**, or the pencil icon on any theme to duplicate and edit it. The whole app updates live while you edit.

A theme is a small JSON file. See [`themes/`](../themes/) for two example themes you can import. All supported keys:

```jsonc
{
  "name": "My Theme", "dark": true,
  "radius": 12, "fontSize": 15, "fontUi": "…", "fontMono": "…",
  "nickSaturation": 65, "nickLightness": 68,
  "wallpaper": "linear-gradient(…) or https://…", "wallpaperDim": 40, "blur": 8,
  "colors": { "bg": "#14161f", "bgSidebar": "…", "bgElevated": "…", "bgInput": "…", "bgHover": "…", "bgActive": "…",
              "border": "…", "text": "…", "textMuted": "…", "textFaint": "…", "link": "…",
              "accent": "…", "accentText": "…", "mentionBg": "…", "mentionBorder": "…", "unread": "…", "highlightBadge": "…",
              "selfBubble": "…", "otherBubble": "…", "actionText": "…", "joinHighlight": "…", "eventText": "…", "codeBg": "…",
              "success": "…", "warning": "…", "danger": "…" },
  "customCSS": ".msg-nick { letter-spacing: .02em }"
}
```

`fontUi` and `fontMono` are CSS font lists (family names, quotes and commas only). Orivel ships Inter, Nunito, Atkinson Hyperlegible Next, Lexend, IBM Plex Sans, Source Serif 4, Lora, OpenDyslexic, Comic Neue, JetBrains Mono, Fira Code, Source Code Pro, IBM Plex Mono and Cascadia Code (all SIL OFL), served from your own server, and a browser only downloads the ones its theme uses. Any other name works if that font is installed on the device. `actionText` colours `/me` lines and is optional: without it they use `text`. The sidebar colours are optional too: `sidebarText`, `sidebarTextMuted`, `sidebarHover`, `sidebarActive` and `sidebarBorder` apply in the channel list only, for a dark sidebar beside a light chat (the built-in The Lounge theme uses them); without them the sidebar uses the main colours. Colours accept `#rgb`, `#rrggbb` or `#rrggbbaa`. Use alpha on surfaces so a wallpaper shows through. In custom CSS, `@import` and remote `url()`s are stripped, and an `https://` wallpaper is loaded through your Orivel server (it shows after you sign in), so a theme someone shares with you can't track you.
