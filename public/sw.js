const CACHE_NAME = 'sample-v3';
const ASSETS = ['/index.html', '/styles.css', '/manifest.json'];
const STATIC_FILES = new Set([...ASSETS, '/', '/privacy.html', '/hq.css', '/workflow.css', '/hq-web.css', '/manager-mobile.css', '/og.png', '/config.js']);

function isStaticAsset(url) {
    if (url.origin !== self.location.origin) return false;
    // 앱 자산의 버전 쿼리만 허용한다. 초대 주소처럼 다른 쿼리가 있는 주소는 저장하지 않는다.
    if (url.search && !/^\?v=\d+$/.test(url.search)) return false;
    return STATIC_FILES.has(url.pathname)
        || /^\/js\/.+\.js$/.test(url.pathname)
        || /^\/fonts\/pretendard\/[^/]+\.(?:css|woff2)$/.test(url.pathname);
}

function cacheable(response) {
    const policy = response.headers.get('Cache-Control') || '';
    return response.status === 200 && response.type === 'basic' && !response.redirected
        && !/(?:^|,)\s*(?:no-store|private)\b/i.test(policy);
}

async function installAssets() {
    const entries = await Promise.all(ASSETS.map(async path => {
        const response = await fetch(path, { cache: 'reload' });
        if (!cacheable(response)) throw new Error('초기 캐시 파일을 확인할 수 없습니다: ' + path);
        return [path, response];
    }));
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(entries.map(([path, response]) => cache.put(path, response)));
    await self.skipWaiting();
}

self.addEventListener('install', event => event.waitUntil(installAssets()));

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => /^sample-v\d+$/.test(k) && k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    const { request } = event;
    if (request.method !== 'GET' || request.cache === 'no-store' || request.headers.has('Authorization') || request.headers.has('Range')) return;
    const url = new URL(request.url);
    if (!isStaticAsset(url)) return;

    // 온라인 HTTP 응답은 그대로 보여주고, 연결이 실패했을 때만 이전 정상본을 연다.
    event.respondWith(
        fetch(request).then(response => {
            if (cacheable(response)) {
                const clone = response.clone();
                // 응답을 먼저 전달하고 캐시 쓰기가 끝날 때까지 워커를 살려 둔다.
                event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, clone))
                    .catch(() => { /* 캐시 쓰기 실패가 온라인 응답에 영향을 주지 않는다. */ }));
            }
            return response;
        }, async () => {
            const cache = await caches.open(CACHE_NAME);
            // index.html 은 styles.css?v=N 을 부르는데 설치 때는 /styles.css 로 받아 둔다 — 정확한 판이 없으면 그걸로.
            const saved = (await cache.match(request)) || (url.search ? await cache.match(url.pathname) : undefined);
            if (saved) return saved;
            if (url.pathname === '/' && !url.search) return (await cache.match('/index.html')) || Response.error();
            return Response.error();
        })
    );
});
