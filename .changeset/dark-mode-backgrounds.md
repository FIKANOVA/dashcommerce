---
"@dashcommerce/core": minor
---

Hero slides, banners and section bands can carry a second background image and video for dark mode. The background-type field in the admin shows the new `bg_image_dark` and `bg_video_url_dark` fields with the ones they replace, and the focal point for videos as well as images.

In the starter, background videos now respect reduced motion and data saver, load only once they are on screen, and show their poster until they play. A button on the hero pauses the slides, videos and marquee. New text keys: `home.pauseMotion` and `home.playMotion`.
