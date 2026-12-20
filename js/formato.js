// Formato de dinero compartido: $1,234.50 (MXN, es-MX)
const _formatoMXN = new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN"
});

function formatoMoneda(n) {
    return _formatoMXN.format(Number(n) || 0);
}

// Convierte un texto ya formateado ("$1,234.50", "-$10.50") a número
function leerMoneda(texto) {
    return Number(String(texto).replace(/[^0-9.-]/g, "")) || 0;
}
