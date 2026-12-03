// Service worker route matchers, shared by next.config.js and the tests.
//
// Workbox writes each matcher into sw.js as source text (Function#toString),
// so a matcher must not use anything defined outside its own body.

// App pages kept for offline use: every page navigation except the API and
// the login and signup pages. Those two are useless offline, and before #593
// a form submitted before the page was interactive reached them as
// `/login?email=...&password=...`, a URL that must never be stored.
function isCacheablePage({ request, url }) {
  return (
    request.mode === 'navigate' &&
    !url.pathname.startsWith('/api/') &&
    url.pathname !== '/login' &&
    url.pathname !== '/signup'
  );
}

// Exercise technique images (public/exercise-media, about 10.9 MB of JPEGs;
// leaving them out takes the precache from about 13.6 MB to 2.6 MB).
// They are not precached: every install would download all of them, even for
// exercises the user never opens. They are cached when first shown instead,
// as the file itself (the technique dialog and the catalog thumbnails load it
// unoptimized) or through the Next image optimizer (the session strip).
// Same origin only. The optimizer's `url` parameter is not normalized like a
// path, so a source with `..` or `//` (`/exercise-media/../api/x`) is refused.
function isExerciseMedia({ url, sameOrigin }) {
  if (!sameOrigin) return false;
  if (url.pathname.startsWith('/exercise-media/')) return true;
  if (url.pathname !== '/_next/image') return false;
  const source = url.searchParams.get('url');
  return (
    source !== null &&
    source.startsWith('/exercise-media/') &&
    !source.includes('..') &&
    !source.includes('//')
  );
}

// Public files left out of the precache manifest (next-pwa `publicExcludes`).
// The first entry is the plugin's default, which an explicit list replaces.
const PUBLIC_PRECACHE_EXCLUDES = ['!noprecache/**/*', '!exercise-media/**/*'];

// The runtime rule for exercise media: CacheFirst, so an image seen once works
// offline, bounded so the cache cannot grow without limit. Only a 200 is
// stored: an opaque, failed or partial response is never cached.
const EXERCISE_MEDIA_CACHE = {
  urlPattern: isExerciseMedia,
  handler: 'CacheFirst',
  options: {
    cacheName: 'exercise-media',
    cacheableResponse: { statuses: [200] },
    expiration: {
      maxEntries: 200,
      maxAgeSeconds: 90 * 24 * 60 * 60,
      purgeOnQuotaError: true,
    },
  },
};

module.exports = {
  isCacheablePage,
  isExerciseMedia,
  PUBLIC_PRECACHE_EXCLUDES,
  EXERCISE_MEDIA_CACHE,
};
