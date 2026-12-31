---
"@dashcommerce/core": minor
---

Skins can have a light and a dark mode. A light skin names one of its colour schemes as `darkScheme` in the manifest; the storefront then follows the visitor's system setting, and the new `ColorModeToggle.astro` lets them switch between auto, light and dark. The choice is kept in their browser and applied before the first paint.

`getActiveSkin()` returns `darkMode`, which is true when the switch should be shown. The merchant's own colours apply in light mode. Skins without `darkScheme` are unchanged. New text keys: `header.colorModeAuto`, `header.colorModeLight` and `header.colorModeDark`.

A skin option can no longer use `data-color-mode`, which the light and dark switch sets.
