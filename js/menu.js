// ============================================================
// Resumen del día (admin / superadmin). El cajero entra
// directo al Punto de venta.
// ============================================================

const _hora = iso => new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

document.addEventListener("DOMContentLoaded", async function () {
    const perfil = await getPerfil();
    if (perfil && paginaInicio(perfil) !== "menu.html") {
        window.location.replace(paginaInicio(perfil));
        return;
    }

    const fecha = new Date().toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });
    const tienda = perfil && perfil.pos_tiendas ? ` · ${perfil.pos_tiendas.nombre}` : " · Todas las tiendas";
    document.getElementById("fechaHoy").textContent = fecha.charAt(0).toUpperCase() + fecha.slice(1) + tienda;

    await Promise.all([cargarCaja(perfil && perfil.rol === "superadmin"), cargarVentas(), cargarBajos()]);
});

function _celda(tr, texto, clase) {
    const td = document.createElement("td");
    td.textContent = texto;
    if (clase) td.className = clase;
    tr.appendChild(td);
}

async function cargarCaja(todas) {
    const { data } = await _supabase
        .from("pos_cortes")
        .select("abierto_en, fondo_inicial")
        .eq("estado", "abierto");
    const abiertas = data || [];
    const corte = abiertas[0];
    const ind = document.getElementById("indCaja");
    ind.classList.toggle("ok", !!corte);
    ind.classList.toggle("alerta", !corte);
    if (todas) {
        document.getElementById("cajaEstado").textContent = `${abiertas.length} ${abiertas.length === 1 ? "abierta" : "abiertas"}`;
        document.getElementById("cajaDetalle").textContent = "Cajas abiertas en todas las tiendas";
        return;
    }
    document.getElementById("cajaEstado").textContent = corte ? "Abierta" : "Cerrada";
    document.getElementById("cajaDetalle").textContent = corte
        ? `Desde las ${_hora(corte.abierto_en)} · fondo ${formatoMoneda(corte.fondo_inicial)}`
        : "Abre un corte para poder cobrar";
}

async function cargarVentas() {
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    const { data } = await _supabase
        .from("pos_ventas")
        .select("folio, fecha, total, cancelada, pago_tarjeta, pago_transferencia")
        .gte("fecha", hoy.toISOString())
        .order("folio", { ascending: false });

    // Devoluciones hechas hoy (aunque la venta sea de otro día)
    const { data: devs } = await _supabase
        .from("pos_devoluciones")
        .select("total, forma")
        .gte("fecha", hoy.toISOString());
    const devoluciones = devs || [];
    const devuelto = forma => devoluciones
        .filter(d => !forma || d.forma === forma)
        .reduce((s, d) => s + Number(d.total), 0);

    const ventas = data || [];
    const activas = ventas.filter(v => !v.cancelada);
    const total = activas.reduce((s, v) => s + Number(v.total), 0) - devuelto();
    const canceladas = ventas.length - activas.length;

    document.getElementById("totalHoy").textContent = formatoMoneda(total);
    const tarjeta = activas.reduce((s, v) => s + Number(v.pago_tarjeta || 0), 0) - devuelto("tarjeta");
    const transferencia = activas.reduce((s, v) => s + Number(v.pago_transferencia || 0), 0) - devuelto("transferencia");
    const desglose = [`${activas.length} ${activas.length === 1 ? "venta" : "ventas"}`];
    if (tarjeta !== 0 || transferencia !== 0) {
        desglose.push("efectivo " + formatoMoneda(total - tarjeta - transferencia));
        if (tarjeta > 0) desglose.push("tarjeta " + formatoMoneda(tarjeta));
        if (transferencia > 0) desglose.push("transf. " + formatoMoneda(transferencia));
    }
    document.getElementById("ventasHoy").textContent = desglose.join(" · ");
    document.getElementById("ticketPromedio").textContent = formatoMoneda(activas.length ? total / activas.length : 0);
    const incidencias = [];
    if (canceladas) incidencias.push(`${canceladas} ${canceladas === 1 ? "cancelada" : "canceladas"}`);
    if (devoluciones.length) {
        incidencias.push(`${devoluciones.length} ${devoluciones.length === 1 ? "devolución" : "devoluciones"} (${formatoMoneda(devuelto())})`);
    }
    document.getElementById("canceladasHoy").textContent = incidencias.length
        ? incidencias.join(" · ")
        : "Sin cancelaciones ni devoluciones";

    const tbody = document.getElementById("tbodyUltimas");
    tbody.textContent = "";
    ventas.slice(0, 6).forEach(v => {
        const tr = document.createElement("tr");
        if (v.cancelada) tr.className = "cancelada";
        _celda(tr, "#" + v.folio);
        _celda(tr, _hora(v.fecha));
        _celda(tr, formatoMoneda(v.total), "num");
        tbody.appendChild(tr);
    });
    document.getElementById("ultimasVacio").hidden = ventas.length > 0;
}

async function cargarBajos() {
    const { data } = await _supabase
        .from("pos_productos")
        .select("codigo, descripcion, cantidad, minimo");

    const bajos = (data || [])
        .filter(p => Number(p.minimo) > 0 && Number(p.cantidad) <= Number(p.minimo))
        .sort((a, b) => (a.cantidad - a.minimo) - (b.cantidad - b.minimo));

    const ind = document.getElementById("indStock");
    document.getElementById("numBajos").textContent = bajos.length;
    ind.classList.toggle("alerta", bajos.length > 0);

    const tbody = document.getElementById("tbodyBajos");
    tbody.textContent = "";
    bajos.slice(0, 6).forEach(p => {
        const tr = document.createElement("tr");
        _celda(tr, p.descripcion);
        _celda(tr, p.cantidad, "num falta");
        _celda(tr, p.minimo, "num");
        tbody.appendChild(tr);
    });
    document.getElementById("bajosVacio").hidden = bajos.length > 0;
}
