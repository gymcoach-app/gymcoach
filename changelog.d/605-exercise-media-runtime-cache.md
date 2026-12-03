---
section: Changed
---
Installing the app no longer downloads every exercise image: the service
worker precached all 164 technique frames (about 10.4 MB) at install, even for
exercises a user never opens. It now keeps each image the first time it is
shown (cache first, at most 200 images for 90 days, only successful
responses), so an image seen once still works offline. The app shell and pages
are precached as before. Offline, an image never viewed shows a short notice
in the technique dialog, and the catalog and workout thumbnails fall back to
their no-image look instead of a broken image (#605).
