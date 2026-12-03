---
section: Changed
---
Installing the app no longer downloads every exercise image: the service
worker precached all 164 technique frames (about 10.9 MB, taking the precache
from about 13.6 MB to 2.6 MB once removed) at install, even for exercises a
user never opens. It now keeps each image the first time it is
shown (cache first, at most 200 images for 90 days, only successful
responses), so an image seen once still works offline. The app shell and pages
are precached as before. On an existing install, the update drops the
precached images: each one works offline again only after it has been viewed
online once. Offline, an image never viewed shows a short notice
in the technique dialog, and the catalog and workout thumbnails fall back to
their no-image look instead of a broken image (#606).
