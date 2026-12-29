// Registra el service worker (sw.js, en la raíz del sitio) para que
// NeoVenta se pueda instalar como aplicación.
if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        const manifiesto = document.querySelector('link[rel="manifest"]');
        if (!manifiesto) return;
        const sw = new URL("sw.js", manifiesto.href);
        navigator.serviceWorker.register(sw, { scope: new URL("./", sw).pathname })
            .catch(err => console.warn("No se pudo registrar el service worker:", err.message));
    });
}
