/**
 * Background videos on hero slides, banners and section bands
 * (src/components/BackgroundMedia.astro).
 */

export interface VideoSources {
	light: string;
	/** Shown instead while the page is dark. Empty: the light one is used in both. */
	dark: string;
}

export interface VideoConditions {
	/** The page is showing its dark colours. */
	dark: boolean;
	reducedMotion: boolean;
	/** The visitor asked their browser to save data. */
	saveData: boolean;
	/** The visitor pressed the pause button. */
	paused: boolean;
	/** On screen, and not on a slide that is out of sight. */
	visible: boolean;
	/** There is an image to show in place of the video. */
	hasPoster: boolean;
}

export type VideoPlan = {
	src: string;
	/** Fetch the file now. */
	load: boolean;
	play: boolean;
};

export function planVideo(sources: VideoSources, now: VideoConditions): VideoPlan {
	const src = (now.dark && sources.dark) || sources.light;
	const still = now.reducedMotion || now.saveData;
	return {
		src,
		// With no poster, a still first frame stands in for it.
		load: now.visible && (!still || !now.hasPoster),
		play: now.visible && !still && !now.paused,
	};
}

/** A dark version only counts when the active skin has a dark mode. */
export function darkVersion<T>(value: T | null | undefined, darkMode: boolean | undefined): T | null {
	return darkMode && value ? value : null;
}
