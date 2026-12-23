import { describe, expect, test } from "bun:test";
import { darkVersion, planVideo, type VideoConditions } from "../src/lib/background-media";

const both = { light: "/day.mp4", dark: "/night.mp4" };
const now = (over: Partial<VideoConditions> = {}): VideoConditions => ({
	dark: false,
	reducedMotion: false,
	saveData: false,
	paused: false,
	visible: true,
	hasPoster: true,
	...over,
});

describe("planVideo", () => {
	test("plays the version for the page's mode", () => {
		expect(planVideo(both, now())).toEqual({ src: "/day.mp4", load: true, play: true });
		expect(planVideo(both, now({ dark: true })).src).toBe("/night.mp4");
	});

	test("uses the light version in both modes when there is no dark one", () => {
		expect(planVideo({ light: "/day.mp4", dark: "" }, now({ dark: true })).src).toBe("/day.mp4");
	});

	test("fetches nothing while out of sight", () => {
		expect(planVideo(both, now({ visible: false }))).toMatchObject({ load: false, play: false });
	});

	test("never moves for visitors who prefer reduced motion or save data", () => {
		for (const still of [{ reducedMotion: true }, { saveData: true }]) {
			expect(planVideo(both, now(still))).toMatchObject({ load: false, play: false });
			// No poster: the first frame is the picture.
			expect(planVideo(both, now({ ...still, hasPoster: false }))).toMatchObject({ load: true, play: false });
		}
	});

	test("stays on its frame when the visitor pauses it", () => {
		expect(planVideo(both, now({ paused: true }))).toMatchObject({ load: true, play: false });
	});
});

describe("darkVersion", () => {
	test("counts only when the skin has a dark mode", () => {
		expect(darkVersion("/night.jpg", true)).toBe("/night.jpg");
		expect(darkVersion("/night.jpg", false)).toBeNull();
		expect(darkVersion("/night.jpg", undefined)).toBeNull();
		expect(darkVersion("", true)).toBeNull();
	});
});
