// Apply the last-used theme before the app loads to avoid a flash of the wrong colours.
try {
	var css = localStorage.getItem("orivel.themeCSS") || localStorage.getItem("lumen.themeCSS"); // lumen.: before the rename
	if (css) {
		var s = document.createElement("style");
		s.id = "orivel-theme-boot";
		s.textContent = css;
		document.head.appendChild(s);
	}
} catch (e) {}
