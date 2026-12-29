// Service worker de NeoVenta: guarda las pantallas de la app para
// abrirla como aplicación instalada. Nunca guarda datos: Supabase y
// los CDN no pasan por aquí. Siempre pide primero la versión nueva al
// servidor y solo usa la copia guardada si no hay conexión.
const CACHE = "neoventa-app-v2";

const ARCHIVOS = [
    "./", "index.html", "plan.html", "manifest.webmanifest",
    "html/menu.html", "html/PuntodeVenta.html", "html/ventas.html",
    "html/productos.html", "html/AgregarProductos.html", "html/entradas.html",
    "html/proveedores.html", "html/agregar-proveedor.html",
    "html/ControlUsuarios.html", "html/AgregarUsuarios.html",
    "html/tiendas.html", "html/Catalogos.html",
    "css/base.css", "css/style.css", "css/menu.css", "css/punto_venta.css",
    "css/ventas.css", "css/productos.css", "css/agregar-producto.css",
    "css/entradas.css", "css/proveedores.css", "css/agregar-proveedor.css",
    "css/control-usuarios.css", "css/agregar-usuario.css", "css/plan.css",
    "js/supabase-config.js", "js/auth.js", "js/formato.js", "js/ui.js",
    "js/nav.js", "js/pwa.js", "js/script.js", "js/menu.js", "js/puntoventa.js",
    "js/ticket.js", "js/ventas.js", "js/exportar.js", "js/productos.js",
    "js/agregar-producto.js", "js/entradas.js", "js/proveedores.js",
    "js/agregar-proveedor.js", "js/control-usuarios.js", "js/agregarusuario.js",
    "js/tiendas.js",
    "imagenes/icono.svg", "imagenes/icono-32.png", "imagenes/icono-180.png",
    "imagenes/icono-192.png", "imagenes/icono-512.png", "imagenes/fondo.jpg"
];

self.addEventListener("install", evento => {
    // Un archivo que falle no debe impedir instalar la app
    evento.waitUntil(caches.open(CACHE).then(cache =>
        Promise.allSettled(ARCHIVOS.map(a => cache.add(new Request(a, { cache: "reload" }))))
    ).then(() => self.skipWaiting()));
});

self.addEventListener("activate", evento => {
    evento.waitUntil(caches.keys()
        .then(claves => Promise.all(claves.filter(c => c !== CACHE).map(c => caches.delete(c))))
        .then(() => self.clients.claim()));
});

self.addEventListener("fetch", evento => {
    const req = evento.request;
    if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

    evento.respondWith((async () => {
        try {
            // "no-cache": revalida con el servidor; así cada cambio publicado
            // se ve al recargar normal, sin Ctrl + Shift + R
            const resp = await fetch(req.mode === "navigate"
                ? new Request(req.url, { cache: "no-cache", credentials: "same-origin", redirect: "manual" })
                : new Request(req, { cache: "no-cache" }));
            if (resp.ok) {
                const copia = resp.clone();
                caches.open(CACHE).then(cache => cache.put(req, copia));
            }
            return resp;
        } catch (err) {
            const guardada = await caches.match(req, { ignoreSearch: true });
            if (guardada) return guardada;
            if (req.mode === "navigate") {
                return new Response(
                    "<!DOCTYPE html><meta charset='utf-8'><meta name='viewport' content='width=device-width'>" +
                    "<title>NeoVenta</title><body style='font-family:system-ui;text-align:center;padding:3rem;color:#111827'>" +
                    "<h2>Sin conexión</h2><p>NeoVenta necesita internet. Revisa la conexión y vuelve a intentarlo.</p>",
                    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
            }
            throw err;
        }
    })());
});
