// Push failure must not prevent the app's own offline support from installing.
try { importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js'); }
catch (error) { console.warn('Push no disponible; soporte sin conexión activo.', error); }
const CACHE = 'serveyourself-shell-v82';
const SHELL = ['/index.html','/vendor/supabase.js','/registro.html','/recuperar.html','/privacidad.html','/terminos.html','/eliminar-cuenta.html','/menu.html','/menu-publico.html','/restaurante.html','/qr.html','/admin.html','/pos.html','/caja.html','/cocina.html','/delivery.html','/repartidor.html','/repartidor-registro.html','/delivery-tracking.html','/platform-admin.html','/funciones.html','/cuenta.html','/perfil.html','/profile-editor.js','/password-change.js','/notification-controls.js','/cambiar-contrasena.html','/cashier-checkout.js','/order-tools.js','/product-variations.js','/select-controls.js','/date-controls.js','/time-controls.js','/cash-dispatch.js','/tailwind.generated.css','/styles.css','/theme.css','/theme.js','/business-image.js','/welcome-app.webp','/runtime.js','/guest-menu.js','/cash-ready.js','/cash-layout.js','/cash-shift-detail.js','/cash-online-history.js','/business-settings.js','/address-location.js','/kitchen-batches.js','/pickup-arrival.js','/app.js','/app-updates.js','/app-config.js','/manifest.webmanifest','/app-icon.svg','/app-icon-192.png','/app-icon-512.png','/logo.png','/favicon.svg'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL))));
self.addEventListener('message', event => {
    if (event.data?.type === 'SY_ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('serveyourself-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
    const request = event.request, url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    const navigation = request.mode === 'navigate';
    if (!navigation && !/\.(html|js|css|png|webp|svg|webmanifest)$/.test(url.pathname)) return;
    // Navigation parameters belong to the browser URL, not the static cache key.
    const key = navigation ? (url.pathname === '/' ? '/index.html' : url.pathname) : request;
    const cacheable = !navigation || SHELL.includes(key);
    const network = fetch(request);
    event.waitUntil(network.then(async response => {
        if (cacheable && response.ok && !response.redirected && response.type !== 'opaque') {
            const copy = response.clone();
            const cache = await caches.open(CACHE);
            await cache.put(key, copy);
        }
    }).catch(() => {}));
    event.respondWith(network.catch(async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(key);
        if (cached) return cached;
        if (navigation) {
            return new Response('<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width"><title>ServeYourself</title><script src="/theme.js"></script><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/theme.css"></head><body><main class="sy-policy-page"><section class="sy-policy-card"><h1>Sin conexión</h1><p>No se puede abrir esta pantalla. Recupera la conexión y vuelve a intentarlo.</p><button type="button" class="sy-config-primary" onclick="location.reload()">Reintentar</button></section></main></body></html>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
        return new Response('Recurso no disponible sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }));
});
