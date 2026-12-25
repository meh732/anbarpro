/**
 * AnbarMeh ERP - Industrial Progressive Web App (PWA) Service Worker
 * Version: 2.5.0
 * Features: Offline Caching, Stale-While-Revalidate, Network-First for API
 */

const CACHE_NAME = 'anbarmeh-pwa-v2.7';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.ico',
  '/app-logo.png',
  '/icon-192.png',
  '/icon-512.png',
  '/maskable-icon-512.png'
];

// 1. Install Event: Pre-cache core shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('[PWA ServiceWorker] Pre-cache warning:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// 2. Activate Event: Clean up old versions & claim clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    }).then(() => self.clients.claim())
  );
});

// 3. Fetch Event: Same-origin offline caching only (zero external internet dependency)
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Ignore non-GET requests, browser extensions, or cross-origin requests
  if (
    request.method !== 'GET' ||
    !url.protocol.startsWith('http') ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Strategy A: API Requests (/api/*) -> Network-First with Cache fallback (skip SSE/streams)
  if (url.pathname.startsWith('/api/')) {
    if (request.headers.get('accept')?.includes('text/event-stream')) {
      return;
    }
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const responseClone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return response;
        })
        .catch(async () => {
          const cachedResponse = await caches.match(request);
          if (cachedResponse) {
            return cachedResponse;
          }
          return new Response(
            JSON.stringify({ offline: true, error: 'Offline mode active - using local database' }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        })
    );
    return;
  }

  // Strategy B: Navigation Requests (HTML) -> Network-First falling back to /index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const responseClone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return response;
        })
        .catch(async () => {
          const cachedIndex = await caches.match('/index.html');
          if (cachedIndex) return cachedIndex;
          return caches.match('/');
        })
    );
    return;
  }

  // Strategy C: Static Assets (JS, CSS, Images, Local Fonts) -> Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

// 4. Push Event: Display incoming server push notifications cleanly
self.addEventListener('push', (event) => {
  let payload = {
    title: 'اعلان سامانه انبار‌مه',
    body: 'رویداد جدیدی در کارتابل ثبت شده است.',
    tag: `anbarmeh-push-${Date.now()}`,
    linkTab: 'dashboard',
    metadata: {},
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        title: String(parsed?.title || payload.title).slice(0, 140),
        body: String(parsed?.body || parsed?.message || payload.body).slice(0, 400),
        tag: String(parsed?.tag || payload.tag).slice(0, 100),
        linkTab: typeof parsed?.linkTab === 'string' ? parsed.linkTab.slice(0, 64) : 'dashboard',
        metadata: parsed?.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {},
      };
    } catch {
      const txt = event.data.text();
      if (txt) payload.body = txt.slice(0, 400);
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: payload.tag,
      renotify: true,
      vibrate: [180, 90, 180],
      data: {
        linkTab: payload.linkTab,
        metadata: payload.metadata,
        url: '/',
      },
    })
  );
});

// 5. Notification Click Event: Focus existing window & route directly to target tab
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const linkTab = typeof data.linkTab === 'string' ? data.linkTab : undefined;
  const metadata = data.metadata && typeof data.metadata === 'object' ? data.metadata : undefined;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && 'focus' in client) {
          client.postMessage({
            type: 'NOTIFICATION_CLICK',
            linkTab,
            metadata,
          });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});

// 6. Message Event: Communication with client app
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
