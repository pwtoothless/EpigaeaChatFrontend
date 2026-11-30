const CACHE_NAME = 'epigaea-pwa-v1';

self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
    // Pass-through fetch handler so browsers recognize Epigaea as an installable PWA
    // while keeping chat, auth, and media requests fresh.
    if (event.request.method !== 'GET') return;
    event.respondWith(fetch(event.request));
});
