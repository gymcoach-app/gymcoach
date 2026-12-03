// PWA via @ducanh2912/next-pwa (the maintained successor to next-pwa, which
// did not support Next 15). Same NetworkFirst/CacheFirst strategy as before;
// the workbox-level options (runtimeCaching, buildExcludes, skipWaiting) now
// live under workboxOptions.
const {
  isCacheablePage,
  PUBLIC_PRECACHE_EXCLUDES,
  EXERCISE_MEDIA_CACHE,
} = require('./lib/pwa-runtime-caching.cjs');
const withPWA = require('@ducanh2912/next-pwa').default({
  dest: 'public',
  register: true,
  // Disabled in dev to avoid aggressive caching during hot-reload.
  disable: process.env.NODE_ENV === 'development',
  // Exercise images (about 10.9 MB) are cached when viewed, not at install.
  publicExcludes: PUBLIC_PRECACHE_EXCLUDES,
  workboxOptions: {
    skipWaiting: true,
    clientsClaim: true,
    // Do not pre-cache API routes: too volatile and auth-dependent.
    exclude: [/middleware-manifest\.json$/, /app-build-manifest\.json$/],
    runtimeCaching: [
      {
        // App pages: NetworkFirst, fall back to cache when offline.
        // Not the login and signup pages (lib/pwa-runtime-caching.cjs).
        urlPattern: isCacheablePage,
        handler: 'NetworkFirst',
        options: {
          cacheName: 'pages',
          networkTimeoutSeconds: 4,
          expiration: { maxEntries: 50, maxAgeSeconds: 7 * 24 * 60 * 60 },
        },
      },
      {
        // GET API: NetworkFirst (programs, sessions, exercises change over time).
        urlPattern: ({ url, request }) =>
          url.pathname.startsWith('/api/') && request.method === 'GET',
        handler: 'NetworkFirst',
        options: {
          cacheName: 'api-get',
          networkTimeoutSeconds: 4,
          expiration: { maxEntries: 100, maxAgeSeconds: 24 * 60 * 60 },
        },
      },
      // Exercise images: CacheFirst once viewed (lib/pwa-runtime-caching.cjs).
      EXERCISE_MEDIA_CACHE,
      {
        // Static assets: CacheFirst (long-lived).
        urlPattern: ({ url }) =>
          url.pathname.startsWith('/_next/static/') ||
          /\.(?:png|svg|webp|ico|woff2?)$/.test(url.pathname),
        handler: 'CacheFirst',
        options: {
          cacheName: 'static-assets',
          expiration: { maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 },
        },
      },
    ],
  },
});
const withNextIntl = require('next-intl/plugin')('./i18n/request.ts');
const { headers } = require('./lib/security-headers.cjs');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  headers,
};

module.exports = withPWA(withNextIntl(nextConfig));
