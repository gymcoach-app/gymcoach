import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Exercise images (public/exercise-media, about 10.9 MB) are no longer
// precached at install (precache about 13.6 MB before, 2.6 MB after): the service worker keeps each one the first time it is
// shown (CacheFirst), so the app shell installs light and a seen image still
// works offline.

const require = createRequire(import.meta.url);
type Matcher = (context: { url: URL; sameOrigin: boolean }) => boolean;
const { isExerciseMedia, PUBLIC_PRECACHE_EXCLUDES, EXERCISE_MEDIA_CACHE } =
  require('./pwa-runtime-caching.cjs') as {
    isExerciseMedia: Matcher;
    PUBLIC_PRECACHE_EXCLUDES: string[];
    EXERCISE_MEDIA_CACHE: {
      urlPattern: Matcher;
      handler: string;
      options: {
        cacheName: string;
        cacheableResponse: { statuses: number[] };
        expiration: { maxEntries: number; maxAgeSeconds: number; purgeOnQuotaError: boolean };
      };
    };
  };

const ORIGIN = 'https://gym.example';
const at = (href: string) => ({ url: new URL(ORIGIN + href), sameOrigin: true });
const ROOT = path.join(__dirname, '..');

describe('isExerciseMedia (service worker `exercise-media` cache)', () => {
  // Workbox writes the matcher into sw.js from its source text.
  const rebuilt = new Function(`return (${isExerciseMedia.toString()});`)() as Matcher;

  it.each([isExerciseMedia, rebuilt])('matches the exercise images, raw or optimized (%#)', (matches) => {
    expect(matches(at('/exercise-media/free-exercise-db/Barbell_Squat/0.jpg'))).toBe(true);
    expect(
      matches(
        at('/_next/image?url=%2Fexercise-media%2Ffree-exercise-db%2FBarbell_Squat%2F0.jpg&w=96&q=75'),
      ),
    ).toBe(true);
  });

  it.each([isExerciseMedia, rebuilt])('leaves every other request alone (%#)', (matches) => {
    expect(matches(at('/icons/icon-192.png'))).toBe(false);
    expect(matches(at('/_next/image?url=%2Ficons%2Ficon-192.png&w=96&q=75'))).toBe(false);
    expect(matches(at('/_next/image'))).toBe(false);
    expect(matches(at('/_next/static/chunks/app.js'))).toBe(false);
    expect(matches(at('/exercise-media-help'))).toBe(false);
    expect(matches(at('/api/exercise-media/free-exercise-db/x/0.jpg'))).toBe(false);
    expect(matches(at('/exercises/abc'))).toBe(false);
    // Another origin, even on the same path.
    expect(
      matches({
        url: new URL('https://cdn.example/exercise-media/free-exercise-db/Barbell_Squat/0.jpg'),
        sameOrigin: false,
      }),
    ).toBe(false);
    // An optimizer source that climbs out of the folder or names another host.
    expect(matches(at('/_next/image?url=/exercise-media/../api/x&w=96&q=75'))).toBe(false);
    expect(matches(at('/_next/image?url=%2Fexercise-media%2F..%2Fapi%2Fx&w=96&q=75'))).toBe(false);
    expect(matches(at('/_next/image?url=/exercise-media//evil.example/x.jpg&w=96'))).toBe(false);
  });
});

describe('the exercise media runtime rule', () => {
  it('is CacheFirst in its own bounded cache, storing only a 200', () => {
    expect(EXERCISE_MEDIA_CACHE.urlPattern).toBe(isExerciseMedia);
    expect(EXERCISE_MEDIA_CACHE.handler).toBe('CacheFirst');
    expect(EXERCISE_MEDIA_CACHE.options).toEqual({
      cacheName: 'exercise-media',
      // Not 0: an opaque response, whose status is unknown, is never stored.
      cacheableResponse: { statuses: [200] },
      expiration: {
        maxEntries: 200,
        maxAgeSeconds: 90 * 24 * 60 * 60,
        purgeOnQuotaError: true,
      },
    });
  });

  it('is wired into next.config.js before the static assets, with the other rules intact', () => {
    const config = readFileSync(path.join(ROOT, 'next.config.js'), 'utf8');
    expect(config).toMatch(/publicExcludes: PUBLIC_PRECACHE_EXCLUDES,/);
    const media = config.indexOf('      EXERCISE_MEDIA_CACHE,');
    expect(media).toBeGreaterThan(-1);
    expect(media).toBeLessThan(config.indexOf("cacheName: 'static-assets'"));
    expect(config).toMatch(
      /urlPattern: isCacheablePage,\s+handler: 'NetworkFirst',\s+options: \{\s+cacheName: 'pages'/,
    );
    expect(config).toContain("cacheName: 'api-get'");
  });
});

describe('the precache manifest', () => {
  // The public-folder globs of @ducanh2912/next-pwa, run with the fast-glob
  // the plugin itself resolves, so this is the list the build precaches.
  const pluginRequire = createRequire(require.resolve('@ducanh2912/next-pwa'));
  const fg = pluginRequire('fast-glob') as { sync: (p: string[], o: { cwd: string }) => string[] };
  const precached = (excludes: string[]) =>
    fg.sync(
      [
        '**/*',
        '!{workbox,fallback,swe-worker,worker}-*.js',
        '!{workbox,fallback,swe-worker,worker}-*.js.map',
        '!sw.js',
        '!sw.js.map',
        ...excludes,
      ],
      { cwd: path.join(ROOT, 'public') },
    );

  it('keeps the plugin default and leaves out every exercise image', () => {
    expect(PUBLIC_PRECACHE_EXCLUDES).toEqual(['!noprecache/**/*', '!exercise-media/**/*']);
    const before = precached(['!noprecache/**/*']);
    const after = precached(PUBLIC_PRECACHE_EXCLUDES);

    expect(before.some((file) => file.startsWith('exercise-media/'))).toBe(true);
    expect(after.filter((file) => file.startsWith('exercise-media/'))).toEqual([]);
    // The app shell's public files stay precached.
    expect(after).toEqual(expect.arrayContaining(['manifest.json', 'icons/icon-192.png']));
    expect(after).toEqual(before.filter((file) => !file.startsWith('exercise-media/')));
  });
});
