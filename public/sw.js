const CACHE_NAME = 'sample-v2';
const ASSETS = [
    '/index.html',
    '/styles.css',
    '/manifest.json'
    // config.js 제외 — API 키 포함, 키 교체 시 즉시 반영돼야 함
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    // config.js, API 호출, Firebase는 항상 네트워크에서 가져옴 (캐시 금지)
    if (event.request.url.includes('config.js') ||
        event.request.url.includes('googleapis.com') ||
        event.request.url.includes('firebasestorage.app') ||
        event.request.url.includes('firebaseio.com')) {
        return;
    }

    event.respondWith(
        fetch(event.request)
            .then(response => {
                const clone = response.clone();
                caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
                return response;
            })
            .catch(() => caches.match(event.request))
    );
});
