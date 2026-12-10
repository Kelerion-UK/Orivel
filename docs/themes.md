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
              "selfBubble": "…", "otherBubble": "…", "actionText": "…", "eventText": "…", "codeBg": "…",
              "success": "…", "warning": "…", "danger": "…" },
  "customCSS": ".msg-nick { letter-spacing: .02em }"
}
```

`actionText` colours `/me` lines and is optional: without it they use `text`. Colours accept `#rgb`, `#rrggbb` or `#rrggbbaa`. Use alpha on surfaces so a wallpaper shows through. In custom CSS, `@import` and remote `url()`s are stripped, so a theme someone shares with you can't track you.
