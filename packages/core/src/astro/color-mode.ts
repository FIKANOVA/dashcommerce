/** Light and dark mode for skins with a `darkScheme` (docs/specs/templates-and-skins.md §3). */

export const COLOR_MODE_STORAGE_KEY = "dc_color_mode";

export type ColorMode = "auto" | "light" | "dark";

/**
 * The mode after a press of the switch. From auto it goes to the opposite of
 * what the visitor sees, so the first press always changes something, then to
 * the other mode, then back to auto.
 */
export function nextColorMode(current: ColorMode, systemDark: boolean): ColorMode {
	const opposite: ColorMode = systemDark ? "light" : "dark";
	const same: ColorMode = systemDark ? "dark" : "light";
	if (current === "auto") return opposite;
	return current === opposite ? same : "auto";
}

/** Applies a saved choice in <head>, before the first paint. */
export const COLOR_MODE_HEAD_SCRIPT = `try{var m=localStorage.getItem("${COLOR_MODE_STORAGE_KEY}");if(m==="light"||m==="dark")document.documentElement.dataset.colorMode=m}catch(e){}`;
