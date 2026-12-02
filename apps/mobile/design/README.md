# Mobile design sources

## icon.svg

The launcher mark (owner design 2026-12-02): the Android robot head as
the tree's canopy, a trunk descending, roots spreading below — growth
on the Android platform. Palette: the app's ecash orange scale
(#fb923c 400 head, #f97316 500 trunk, #ea580c 600 roots) on the
launcher's black background (#000000, values/ic_launcher_background.xml).

Geometry: 108dp adaptive-icon canvas, all art within the 66dp safe
circle (max radius 32.5dp, verified programmatically). Regenerate the
res/ PNGs with inkscape + PIL (foreground 108dp set; legacy square +
round from the central crop at ~92%).

The preview renders live in tmp/icon-design/ (gitignored scratch).
