const CACHE_NAME = 'sample-v1';
const ASSETS = [
    '/index.html',
    '/styles.css',
    '/app.js',
    '/config.js'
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
    // API 호출과 Firebase는 캐시하지 않음
    if (event.request.url.includes('googleapis.com') ||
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
