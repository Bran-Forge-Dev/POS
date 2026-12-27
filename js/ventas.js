// ============================================================
// Panel de caja: estado del corte, ventas del día e historial.
// Abrir/cerrar van por RPC (cálculo del arqueo en el servidor).
// ============================================================

const _fmt = formatoMoneda;

const _CAMPOS_PAGO = "pago_efectivo, pago_tarjeta, pago_transferencia, referencia_pago";

function _formaPago(v) {
    const medios = [
        ["Efectivo", v.pago_efectivo],
        ["Tarjeta", v.pago_tarjeta],
        ["Transferencia", v.pago_transferencia]
    ].filter(([, monto]) => Number(monto) > 0).map(([nombre]) => nombre);
    if (!medios.length) return "Efectivo";
    return medios.length > 1 ? "Mixto: " + medios.join(" + ") : medios[0];
}
const _fmtFecha = iso => new Date(iso).toLocaleString("es-MX",
    { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

let _perfiles = {};   // id -> cuenta
let _corteAbierto = null;
let _esSuperadmin = false;

const FORMAS_REEMBOLSO = { efectivo: "Efectivo", tarjeta: "Tarjeta", transferencia: "Transferencia" };

// Estado de la venta según cancelación y lo devuelto
function _estadoVenta(v) {
    if (v.cancelada) return "Cancelada";
    const devuelto = Number(v.devuelto || 0);
    if (devuelto <= 0) return "Activa";
    return devuelto >= Number(v.total) ? "Devuelta" : "Devolución parcial";
}

document.addEventListener("DOMContentLoaded", async function () {
    document.getElementById("btnAbrir").addEventListener("click", abrirCorte);
    document.getElementById("btnCerrar").addEventListener("click", cerrarCorte);
    document.getElementById("btnReporte").addEventListener("click", cargarReporte);
    document.getElementById("btnDevolucion").addEventListener("click", buscarFolioDevolucion);

    const perfil = await getPerfil();
    _esSuperadmin = !!perfil && perfil.rol === "superadmin";
    // El superadmin no opera caja: las devoluciones las hace la tienda
    if (_esSuperadmin) document.getElementById("btnDevolucion").style.display = "none";

    // Rango por defecto del reporte: últimos 30 días
    const hoy = new Date();
    const hace30 = new Date();
    hace30.setDate(hoy.getDate() - 30);
    // en-CA da AAAA-MM-DD en hora local (toISOString usa UTC y de noche daba mañana)
    document.getElementById("repDesde").value = hace30.toLocaleDateString("en-CA");
    document.getElementById("repHasta").value = hoy.toLocaleDateString("en-CA");

    await cargarPanel();
    await cargarReporte();
    await iniciarExportar();
});

async function cargarPanel() {
    const { data: perfiles } = await _supabase.from("pos_perfiles").select("id, cuenta");
    _perfiles = {};
    (perfiles || []).forEach(p => _perfiles[p.id] = p.cuenta);

    await Promise.all([cargarCorte(), cargarVentasHoy(), cargarHistorial()]);
}

// ---------- Corte de caja ----------

async function cargarCorte() {
    const { data } = await _supabase
        .from("pos_cortes")
        .select("*")
        .eq("estado", "abierto")
        .limit(1);
    _corteAbierto = data && data[0];

    const panel = document.getElementById("corteEstado");
    const btnAbrir = document.getElementById("btnAbrir");
    const btnCerrar = document.getElementById("btnCerrar");
    panel.textContent = "";

    const badge = document.createElement("span");
    const detalle = document.createElement("div");
    detalle.className = "corte-detalle";

    if (_corteAbierto) {
        // Totales en vivo de las ventas de este corte
        const { data: ventas } = await _supabase
            .from("pos_ventas")
            .select("total, cambio, pago_efectivo, pago_tarjeta, pago_transferencia")
            .eq("corte_id", _corteAbierto.id)
            .eq("cancelada", false);
        // Devoluciones hechas en este corte (salen de este cajón aunque
        // la venta sea de otro día); se restan de su forma de reembolso
        const { data: devs } = await _supabase
            .from("pos_devoluciones")
            .select("total, forma")
            .eq("corte_id", _corteAbierto.id);
        const lista = ventas || [];
        const listaDev = devs || [];
        const suma = f => lista.reduce((s, v) => s + f(v), 0);
        const dev = forma => listaDev
            .filter(d => !forma || d.forma === forma)
            .reduce((s, d) => s + Number(d.total), 0);
        const num = lista.length;
        const total = suma(v => Number(v.total)) - dev();
        const efectivo = suma(v => Number(v.pago_efectivo) - Number(v.cambio)) - dev("efectivo");
        const tarjeta = suma(v => Number(v.pago_tarjeta)) - dev("tarjeta");
        const transferencia = suma(v => Number(v.pago_transferencia)) - dev("transferencia");
        const esperado = Number(_corteAbierto.fondo_inicial) + efectivo;

        badge.className = "badge badge-abierto";
        badge.textContent = "Caja abierta";
        detalle.append(
            _linea("Abierta por", `${_perfiles[_corteAbierto.cajero_id] || "?"} · ${_fmtFecha(_corteAbierto.abierto_en)}`),
            _linea("Fondo inicial", _fmt(_corteAbierto.fondo_inicial)),
            _linea("Ventas", `${num} ticket(s)`),
            _linea("En efectivo", _fmt(efectivo)),
            _linea("Con tarjeta", _fmt(tarjeta)),
            _linea("Transferencias", _fmt(transferencia)),
            ...(listaDev.length
                ? [_linea(`Devoluciones (${listaDev.length}, ya descontadas)`, "−" + _fmt(dev()))]
                : []),
            _linea("Total vendido", _fmt(total)),
            _linea("Efectivo esperado en caja", _fmt(esperado), true)
        );
        btnAbrir.style.display = "none";
        btnCerrar.style.display = "";
    } else {
        badge.className = "badge badge-cerrado";
        badge.textContent = "Caja cerrada";
        const nota = document.createElement("p");
        nota.className = "corte-nota";
        nota.textContent = "Abre un corte para empezar a registrar ventas en caja.";
        detalle.appendChild(nota);
        btnAbrir.style.display = "";
        btnCerrar.style.display = "none";
    }

    panel.append(badge, detalle);
}

function _linea(etiqueta, valor, fuerte) {
    const div = document.createElement("div");
    div.className = "corte-linea" + (fuerte ? " fuerte" : "");
    const span1 = document.createElement("span");
    span1.textContent = etiqueta;
    const span2 = document.createElement("span");
    span2.textContent = valor;
    div.append(span1, span2);
    return div;
}

async function abrirCorte() {
    const input = await preguntar("Fondo inicial en caja (efectivo con el que empiezas)", "0");
    if (input === null) return;
    const fondo = parseFloat(input);
    if (isNaN(fondo) || fondo < 0) {
        toast("Fondo inválido.", "error");
        return;
    }
    const { error } = await _supabase.rpc("pos_abrir_corte", { p_fondo: fondo });
    if (error) {
        toast("No se pudo abrir el corte: " + error.message, "error");
        return;
    }
    toast("Corte abierto.", "ok");
    await cargarPanel();
}

async function cerrarCorte() {
    const input = await preguntar("Efectivo contado físicamente en caja", "");
    if (input === null) return;
    const contado = parseFloat(input);
    if (isNaN(contado) || contado < 0) {
        toast("Cantidad inválida.", "error");
        return;
    }
    const { data: c, error } = await _supabase.rpc("pos_cerrar_corte", { p_contado: contado });
    if (error) {
        toast("No se pudo cerrar el corte: " + error.message, "error");
        return;
    }
    const dif = Number(c.diferencia);
    const etiqueta = dif < 0 ? " (FALTANTE)" : dif > 0 ? " (sobrante)" : " (cuadro exacto)";
    await alerta(
        `Ventas: ${c.num_ventas}\n` +
        `En efectivo: ${_fmt(c.ventas_efectivo)}\n` +
        `Con tarjeta: ${_fmt(c.ventas_tarjeta)} (compáralo con tu terminal)\n` +
        `Transferencias: ${_fmt(c.ventas_transferencia)}\n` +
        (Number(c.devoluciones) > 0 ? `Devoluciones (ya descontadas): ${_fmt(c.devoluciones)}\n` : "") +
        `Total vendido: ${_fmt(c.total_ventas)}\n` +
        `Fondo inicial: ${_fmt(c.fondo_inicial)}\n` +
        `Efectivo esperado: ${_fmt(c.efectivo_esperado)}\n` +
        `Efectivo contado: ${_fmt(c.efectivo_contado)}\n` +
        `Diferencia: ${_fmt(dif)}${etiqueta}`,
        "Corte cerrado"
    );
    await cargarPanel();
}

// ---------- Ventas de hoy ----------

async function cargarVentasHoy() {
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    const { data: ventas } = await _supabase
        .from("pos_ventas")
        .select(`folio, cajero_id, fecha, total, pago, cambio, ${_CAMPOS_PAGO}, devuelto, cancelada, cancelada_en, cancelada_por, cancelada_motivo`)
        .gte("fecha", hoy.toISOString())
        .order("folio", { ascending: false });

    const tbody = document.getElementById("tbodyVentas");
    tbody.textContent = "";
    let totalDia = 0;

    (ventas || []).forEach(v => {
        const tr = document.createElement("tr");
        _td(tr, "#" + v.folio);
        _td(tr, _fmtFecha(v.fecha));
        _td(tr, _perfiles[v.cajero_id] || "?");
        _td(tr, _fmt(v.total), "num");
        const tdForma = _td(tr, _formaPago(v));
        if (v.referencia_pago) tdForma.title = "Ref. " + v.referencia_pago;
        _td(tr, _fmt(v.pago), "num");
        _td(tr, _fmt(v.cambio), "num");
        const estado = _estadoVenta(v);
        const tdEstado = _td(tr, estado);
        const devuelto = Number(v.devuelto || 0);
        if (!v.cancelada && devuelto > 0) {
            tdEstado.classList.add(estado === "Devuelta" ? "estado-devuelta" : "estado-parcial");
            const det = document.createElement("small");
            det.className = "cancel-detalle";
            det.textContent = "Devuelto " + _fmt(devuelto);
            tdEstado.appendChild(det);
        }

        const tdAccion = document.createElement("td");
        const iconoTicket = document.createElement("i");
        iconoTicket.className = "las la-receipt icono-ticket";
        iconoTicket.title = "Ver / reimprimir ticket";
        iconoTicket.addEventListener("click", () => reimprimirTicket(v));
        tdAccion.appendChild(iconoTicket);

        if (v.cancelada) {
            tr.classList.add("venta-cancelada");
            tdEstado.classList.add("estado-cancelada");
            const quien = _perfiles[v.cancelada_por] || "?";
            const cuando = v.cancelada_en ? " · " + _fmtFecha(v.cancelada_en) : "";
            const detalle = document.createElement("small");
            detalle.className = "cancel-detalle";
            detalle.textContent = `por ${quien}${cuando}`;
            tdEstado.appendChild(detalle);
            if (v.cancelada_motivo) {
                const motivo = document.createElement("small");
                motivo.className = "cancel-detalle";
                motivo.textContent = `Motivo: ${v.cancelada_motivo}`;
                tdEstado.appendChild(motivo);
            }
        } else {
            // El servidor valida el permiso real (admin o cajero con corte abierto)
            if (!_esSuperadmin && devuelto < Number(v.total)) {
                const iconoDev = document.createElement("i");
                iconoDev.className = "las la-undo icono-devolver";
                iconoDev.title = "Devolución";
                iconoDev.addEventListener("click", () => abrirDevolucion(v.folio));
                tdAccion.appendChild(iconoDev);
            }
            // Con devoluciones ya no se cancela (el stock regresaría dos veces)
            if (devuelto === 0) {
                const icono = document.createElement("i");
                icono.className = "las la-ban icono-cancelar";
                icono.title = "Cancelar venta";
                icono.addEventListener("click", () => cancelarVenta(v.folio));
                tdAccion.appendChild(icono);
            }
        }
        tr.appendChild(tdAccion);

        if (!v.cancelada) totalDia += Number(v.total) - devuelto;
        tbody.appendChild(tr);
    });

    const activas = (ventas || []).filter(v => !v.cancelada).length;
    document.getElementById("totalHoy").textContent =
        activas ? ` — ${activas} venta(s), ${_fmt(totalDia)}` : "";
}

// Cancelar venta: el servidor valida permisos y regresa el stock
async function cancelarVenta(folio) {
    let motivo = "";
    while (motivo.length < 3) {
        const r = await preguntar(`Motivo para cancelar la venta #${folio} (el stock regresará al inventario)`, motivo);
        if (r === null) return;
        motivo = r.trim();
        if (motivo.length < 3) toast("Escribe el motivo de la cancelación.", "error");
    }

    const { error } = await _supabase.rpc("pos_cancelar_venta", { p_folio: folio, p_motivo: motivo });
    if (error) {
        toast("No se pudo cancelar: " + error.message, "error");
        return;
    }
    toast(`Venta #${folio} cancelada, stock regresado.`, "ok");
    await cargarPanel();
}

// Reimprimir ticket: trae el detalle de la venta y lo manda al
// ticket compartido (js/ticket.js). Incluye sello si está cancelada.
async function reimprimirTicket(venta) {
    const { data: detalle, error } = await _supabase
        .from("pos_detalle_venta")
        .select("descripcion, cantidad, precio, mayoreo")
        .eq("venta_id", venta.folio);

    if (error || !detalle) {
        toast("No se pudo cargar el ticket.", "error");
        return;
    }

    const perfil = await getPerfil();
    nvTicket({
        folio: venta.folio,
        tienda: perfil && perfil.pos_tiendas ? perfil.pos_tiendas.nombre : "NeoVenta",
        cajero: _perfiles[venta.cajero_id] || "",
        fecha: venta.fecha,
        items: detalle.map(d => ({
            cantidad: d.cantidad,
            descripcion: d.descripcion,
            importe: Number(d.precio) * d.cantidad,
            mayoreo: d.mayoreo
        })),
        total: venta.total,
        pago: venta.pago,
        cambio: venta.cambio,
        pago_efectivo: venta.pago_efectivo,
        pago_tarjeta: venta.pago_tarjeta,
        pago_transferencia: venta.pago_transferencia,
        referencia_pago: venta.referencia_pago,
        devuelto: venta.devuelto,
        cancelada: venta.cancelada
    });
}

// ---------- Devoluciones parciales ----------
// El servidor (pos_devolver_productos) valida permisos, caja abierta
// y que no se devuelvan más piezas de las vendidas.

async function buscarFolioDevolucion() {
    const r = await preguntar("Folio de la venta a devolver (viene en el ticket)");
    if (r === null) return;
    const folio = parseInt(r.replace(/\D/g, ""), 10);
    if (!folio) {
        toast("Escribe el folio de la venta.", "error");
        return;
    }
    await abrirDevolucion(folio);
}

async function abrirDevolucion(folio) {
    if (!_corteAbierto) {
        toast("Abre la caja para hacer devoluciones: el reembolso sale del corte de hoy.", "error");
        return;
    }
    const { data: venta } = await _supabase
        .from("pos_ventas")
        .select(`folio, cajero_id, fecha, total, devuelto, cancelada, ${_CAMPOS_PAGO}`)
        .eq("folio", folio)
        .maybeSingle();
    if (!venta) {
        toast(`No se encontró la venta #${folio}.`, "error");
        return;
    }
    if (venta.cancelada) {
        toast(`La venta #${folio} está cancelada; no tiene nada que devolver.`, "error");
        return;
    }
    const { data: detalle, error } = await _supabase
        .from("pos_detalle_venta")
        .select("id, codigo, descripcion, precio, cantidad, devuelto")
        .eq("venta_id", folio)
        .order("id");
    if (error || !detalle) {
        toast("No se pudo cargar el detalle de la venta.", "error");
        return;
    }
    if (!detalle.some(d => d.cantidad - (d.devuelto || 0) > 0)) {
        toast(`La venta #${folio} ya se devolvió completa.`, "info");
        return;
    }

    const datos = await _modalDevolucion(venta, detalle);
    if (!datos) return;

    const { data: res, error: errDev } = await _supabase.rpc("pos_devolver_productos", {
        p_folio: folio,
        p_items: datos.items.map(i => ({ detalle_id: i.id, cantidad: i.cantidad })),
        p_motivo: datos.motivo,
        p_forma: datos.forma
    });
    if (errDev) {
        toast("No se pudo registrar la devolución: " + errDev.message, "error");
        return;
    }
    toast(`Devolución de la venta #${folio}: ${_fmt(res.total)} en ${FORMAS_REEMBOLSO[datos.forma].toLowerCase()}.`, "ok");

    const perfil = await getPerfil();
    nvTicket({
        folio,
        tienda: perfil && perfil.pos_tiendas ? perfil.pos_tiendas.nombre : "NeoVenta",
        cajero: perfil ? perfil.cuenta : "",
        fecha: new Date().toISOString(),
        items: datos.items.map(i => ({
            cantidad: i.cantidad,
            descripcion: i.descripcion,
            importe: Number(i.precio) * i.cantidad
        })),
        total: res.total,
        devolucion: {
            forma: FORMAS_REEMBOLSO[datos.forma],
            motivo: datos.motivo,
            fechaVenta: venta.fecha
        }
    });
    await Promise.all([cargarPanel(), cargarReporte()]);
}

// Ventana de devolución: piezas por producto, motivo y reembolso.
// Resuelve con { items, motivo, forma } o null si se cancela.
function _modalDevolucion(venta, detalle) {
    return new Promise(resolve => {
        const overlay = document.createElement("div");
        overlay.className = "nv-overlay";
        const modal = document.createElement("div");
        modal.className = "nv-modal dev-modal";

        const h3 = document.createElement("h3");
        h3.textContent = `Devolución · venta #${venta.folio}`;
        const info = document.createElement("p");
        info.className = "dev-info";
        info.textContent = `${_fmtFecha(venta.fecha)} · ${_perfiles[venta.cajero_id] || "?"} · ` +
            `${_formaPago(venta)} · Total ${_fmt(venta.total)}`;

        const cont = document.createElement("div");
        cont.className = "dev-tabla-cont";
        const tabla = document.createElement("table");
        tabla.className = "tabla dev-tabla";
        tabla.innerHTML = `<thead><tr><th>Producto</th><th class="num">Vendidas</th>
            <th class="num">Devueltas</th><th class="num">Devolver</th><th class="num">Importe</th></tr></thead>`;
        const tbody = document.createElement("tbody");
        const filas = detalle.map(d => {
            const disponibles = d.cantidad - (d.devuelto || 0);
            const tr = document.createElement("tr");
            if (!disponibles) tr.className = "dev-agotada";
            const tdProd = _td(tr, d.descripcion);
            tdProd.title = `${d.codigo} · ${_fmt(d.precio)} c/u`;
            const sub = document.createElement("small");
            sub.className = "dev-sub";
            sub.textContent = `Vendidas ${d.cantidad} · devueltas ${d.devuelto || 0}`;
            tdProd.appendChild(sub);
            _td(tr, d.cantidad, "num");
            _td(tr, d.devuelto || 0, "num");
            const tdCant = document.createElement("td");
            tdCant.className = "num";
            const inp = document.createElement("input");
            inp.type = "number";
            inp.min = "0";
            inp.max = String(disponibles);
            inp.step = "1";
            inp.value = "0";
            inp.disabled = !disponibles;
            inp.className = "dev-cantidad";
            inp.setAttribute("aria-label", `Piezas a devolver de ${d.descripcion}`);
            tdCant.appendChild(inp);
            tr.appendChild(tdCant);
            const tdImp = _td(tr, _fmt(0), "num");
            tbody.appendChild(tr);
            return { d, inp, tdImp, disponibles };
        });
        tabla.appendChild(tbody);
        cont.appendChild(tabla);

        const totalDiv = document.createElement("div");
        totalDiv.className = "dev-total";
        const totalLbl = document.createElement("span");
        totalLbl.textContent = "A devolver";
        const totalVal = document.createElement("b");
        totalDiv.append(totalLbl, totalVal);

        const lblMotivo = document.createElement("label");
        lblMotivo.textContent = "Motivo";
        const motivo = document.createElement("input");
        motivo.type = "text";
        motivo.maxLength = 200;
        motivo.placeholder = "Ej. producto dañado, no era el que buscaba";

        // Reembolso: efectivo siempre; tarjeta/transferencia solo si se pagó así
        const lblForma = document.createElement("label");
        lblForma.textContent = "Forma de reembolso";
        const forma = document.createElement("select");
        forma.add(new Option("Efectivo (sale del cajón)", "efectivo"));
        if (Number(venta.pago_tarjeta) > 0) forma.add(new Option("Tarjeta (en la terminal)", "tarjeta"));
        if (Number(venta.pago_transferencia) > 0) forma.add(new Option("Transferencia", "transferencia"));
        forma.value = Number(venta.pago_efectivo) > 0 ? "efectivo"
            : Number(venta.pago_tarjeta) > 0 ? "tarjeta"
            : Number(venta.pago_transferencia) > 0 ? "transferencia" : "efectivo";

        const btns = document.createElement("div");
        btns.className = "nv-botones";
        const btnCancel = document.createElement("button");
        btnCancel.type = "button";
        btnCancel.className = "nv-btn nv-btn-cancelar";
        btnCancel.textContent = "Cancelar";
        const btnOk = document.createElement("button");
        btnOk.type = "button";
        btnOk.className = "nv-btn nv-btn-aceptar";
        btns.append(btnCancel, btnOk);

        const leer = () => filas.map(f => {
            let n = parseInt(f.inp.value, 10);
            if (isNaN(n) || n < 0) n = 0;
            return { ...f.d, cantidad: Math.min(n, f.disponibles), pedido: n };
        });
        const actualizar = () => {
            const items = leer();
            let total = 0;
            items.forEach((it, i) => {
                const imp = Number(it.precio) * it.cantidad;
                total += imp;
                filas[i].tdImp.textContent = _fmt(imp);
                filas[i].inp.classList.toggle("dev-excede", it.pedido > filas[i].disponibles);
            });
            totalVal.textContent = _fmt(total);
            btnOk.textContent = total > 0 ? `Devolver ${_fmt(total)}` : "Devolver";
        };
        filas.forEach(f => f.inp.addEventListener("input", actualizar));
        actualizar();

        const cerrar = valor => {
            overlay.remove();
            document.removeEventListener("keydown", onKey);
            resolve(valor);
        };
        const aceptar = () => {
            const items = leer();
            const excede = items.find((it, i) => it.pedido > filas[i].disponibles);
            if (excede) {
                toast(`De "${excede.descripcion}" solo quedan ${excede.cantidad} pieza(s) por devolver.`, "error");
                return;
            }
            const elegidos = items.filter(it => it.cantidad > 0);
            if (!elegidos.length) {
                toast("Escribe cuántas piezas regresan.", "error");
                (filas.find(f => !f.inp.disabled) || filas[0]).inp.focus();
                return;
            }
            const m = motivo.value.trim();
            if (m.length < 3) {
                toast("Escribe el motivo de la devolución.", "error");
                motivo.focus();
                return;
            }
            cerrar({ items: elegidos, motivo: m, forma: forma.value });
        };
        btnCancel.addEventListener("click", () => cerrar(null));
        btnOk.addEventListener("click", aceptar);
        const onKey = e => {
            if (e.key === "Escape") cerrar(null);
            if (e.key === "Enter") {
                e.preventDefault();
                aceptar();
            }
        };
        document.addEventListener("keydown", onKey);
        overlay.addEventListener("click", e => {
            if (e.target === overlay) cerrar(null);
        });

        modal.append(h3, info, cont, totalDiv, lblMotivo, motivo, lblForma, forma, btns);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        // Si solo hay un producto con piezas, empieza en 1
        const libres = filas.filter(f => f.disponibles > 0);
        if (libres.length === 1 && libres[0].disponibles === 1) {
            libres[0].inp.value = "1";
            actualizar();
        }
        libres[0].inp.focus();
        libres[0].inp.select();
    });
}

// ---------- Reporte: productos más vendidos ----------

async function cargarReporte() {
    const desde = document.getElementById("repDesde").value;
    const hasta = document.getElementById("repHasta").value;
    if (!desde || !hasta) {
        toast("Elige el rango de fechas.", "error");
        return;
    }

    const { data, error } = await _supabase.rpc("pos_top_productos", {
        p_desde: desde,
        p_hasta: hasta,
        p_limite: 20
    });

    if (error) {
        toast("No se pudo generar el reporte: " + error.message, "error");
        return;
    }

    const tbody = document.getElementById("tbodyReporte");
    tbody.textContent = "";

    (data || []).forEach((p, i) => {
        const tr = document.createElement("tr");
        _td(tr, i + 1);
        _td(tr, p.codigo);
        _td(tr, p.descripcion);
        _td(tr, p.unidades, "num");
        _td(tr, _fmt(p.importe), "num");
        tbody.appendChild(tr);
    });

    if (!data || !data.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.textContent = "Sin ventas en ese rango.";
        td.style.textAlign = "center";
        td.style.color = "#999";
        tr.appendChild(td);
        tbody.appendChild(tr);
    }
}

// ---------- Historial de cortes ----------

async function cargarHistorial() {
    const { data: cortes } = await _supabase
        .from("pos_cortes")
        .select("*")
        .order("abierto_en", { ascending: false })
        .limit(20);

    const tbody = document.getElementById("tbodyCortes");
    tbody.textContent = "";

    (cortes || []).forEach(c => {
        const tr = document.createElement("tr");
        const hora = iso => new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false });
        const dia = new Date(c.abierto_en).toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit" });
        const fin = c.estado === "abierto" ? "abierto" : hora(c.cerrado_en);
        _td(tr, `${dia} · ${hora(c.abierto_en)}–${fin}`);
        _td(tr, _perfiles[c.cajero_id] || "?");
        _td(tr, _fmt(c.fondo_inicial), "num");
        _td(tr, c.num_ventas ?? "—", "num");
        const monto = v => v != null ? _fmt(v) : "—";
        _td(tr, monto(c.ventas_efectivo), "num");
        _td(tr, monto(c.ventas_tarjeta), "num");
        _td(tr, monto(c.ventas_transferencia), "num");
        const tdTotal = _td(tr, monto(c.total_ventas), "num");
        if (Number(c.devoluciones) > 0) {
            tdTotal.title = "Ya descontadas las devoluciones";
            const dev = document.createElement("small");
            dev.className = "corte-dev";
            dev.textContent = "dev. −" + _fmt(c.devoluciones);
            tdTotal.appendChild(dev);
        }
        _td(tr, monto(c.efectivo_esperado), "num");
        _td(tr, monto(c.efectivo_contado), "num");
        const tdDif = _td(tr, c.diferencia != null ? _fmt(c.diferencia) : "—", "num");
        if (c.diferencia != null) {
            const dif = Number(c.diferencia);
            if (dif !== 0) tdDif.classList.add(dif < 0 ? "dif-neg" : "dif-pos");
        }
        tbody.appendChild(tr);
    });
}

// ---------- Exportar a Excel (solo admin) ----------

async function iniciarExportar() {
    if (!(await puedeExportar())) return;
    const hoy = new Date();
    const inicioMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    document.getElementById("expDesde").value = inicioMes.toLocaleDateString("en-CA");
    document.getElementById("expHasta").value = hoy.toLocaleDateString("en-CA");
    document.getElementById("btnExportarVentas").addEventListener("click", exportarVentas);
    document.getElementById("bloqueExportar").hidden = false;
}

async function exportarVentas() {
    const desde = document.getElementById("expDesde").value;
    const hasta = document.getElementById("expHasta").value;
    if (!desde || !hasta || desde > hasta) {
        toast("Revisa el rango de fechas.", "error");
        return;
    }
    const inicio = new Date(desde + "T00:00:00").toISOString();
    const finDia = new Date(hasta + "T00:00:00");
    finDia.setDate(finDia.getDate() + 1);
    const fin = finDia.toISOString();

    await conBotonOcupado(document.getElementById("btnExportarVentas"), async () => {
        const [ventas, cortes, devoluciones, tiendas] = await Promise.all([
            traerTodo(() => _supabase
                .from("pos_ventas")
                .select(`folio, tienda_id, cajero_id, fecha, total, devuelto, cambio, ${_CAMPOS_PAGO}, cancelada, cancelada_por, cancelada_motivo, pos_detalle_venta(codigo, descripcion, precio, cantidad, devuelto)`)
                .gte("fecha", inicio).lt("fecha", fin)
                .order("folio")),
            traerTodo(() => _supabase
                .from("pos_cortes")
                .select("*")
                .gte("abierto_en", inicio).lt("abierto_en", fin)
                .order("abierto_en")),
            traerTodo(() => _supabase
                .from("pos_devoluciones")
                .select("id, tienda_id, venta_id, usuario_id, fecha, forma, motivo, total, pos_detalle_devolucion(codigo, descripcion, precio, cantidad)")
                .gte("fecha", inicio).lt("fecha", fin)
                .order("id")),
            nombresTiendas()
        ]);
        if (!ventas.length && !cortes.length && !devoluciones.length) {
            toast("No hay ventas ni cortes en ese rango.", "info");
            return;
        }

        const colTienda = tiendas ? [{ titulo: "Tienda" }] : [];
        const tienda = id => tiendas ? [tiendas[id] || ""] : [];
        const num = v => v == null ? "" : Number(v);
        const estado = _estadoVenta;

        const filasVentas = ventas.map(v => [
            ...tienda(v.tienda_id), v.folio, fechaExcel(v.fecha), _perfiles[v.cajero_id] || "",
            estado(v), num(v.total), num(v.devuelto || 0), num(v.pago_efectivo), num(v.cambio), num(v.pago_tarjeta),
            num(v.pago_transferencia), _formaPago(v), v.referencia_pago || "",
            v.cancelada ? (_perfiles[v.cancelada_por] || "") : "", v.cancelada_motivo || ""
        ]);
        const filasDetalle = ventas.flatMap(v => (v.pos_detalle_venta || []).map(d => [
            ...tienda(v.tienda_id), v.folio, fechaExcel(v.fecha), d.codigo, d.descripcion,
            d.cantidad, d.devuelto || 0, num(d.precio),
            Math.round((d.cantidad - (d.devuelto || 0)) * d.precio * 100) / 100, estado(v)
        ]));
        const filasDevoluciones = devoluciones.flatMap(dv => (dv.pos_detalle_devolucion || []).map(d => [
            ...tienda(dv.tienda_id), dv.venta_id, fechaExcel(dv.fecha), _perfiles[dv.usuario_id] || "",
            FORMAS_REEMBOLSO[dv.forma] || dv.forma, dv.motivo, d.codigo, d.descripcion, d.cantidad,
            num(d.precio), Math.round(d.cantidad * d.precio * 100) / 100
        ]));
        const filasCortes = cortes.map(c => [
            ...tienda(c.tienda_id), fechaExcel(c.abierto_en), fechaExcel(c.cerrado_en),
            _perfiles[c.cajero_id] || "", c.estado === "abierto" ? "Abierto" : "Cerrado",
            num(c.fondo_inicial), num(c.num_ventas), num(c.ventas_efectivo), num(c.ventas_tarjeta),
            num(c.ventas_transferencia), num(c.devoluciones), num(c.total_ventas), num(c.efectivo_esperado),
            num(c.efectivo_contado), num(c.diferencia)
        ]);
        const DIN = "dinero";

        await exportarExcel(`ventas_${desde}_${hasta}.xlsx`, [
            {
                nombre: "Ventas",
                columnas: [...colTienda, { titulo: "Folio" }, { titulo: "Fecha" }, { titulo: "Cajero" },
                    { titulo: "Estado" }, { titulo: "Total", tipo: DIN }, { titulo: "Devuelto", tipo: DIN },
                    { titulo: "Efectivo recibido", tipo: DIN },
                    { titulo: "Cambio", tipo: DIN }, { titulo: "Tarjeta", tipo: DIN }, { titulo: "Transferencia", tipo: DIN },
                    { titulo: "Forma de pago" }, { titulo: "Referencia" }, { titulo: "Cancelada por" },
                    { titulo: "Motivo de cancelación" }],
                filas: filasVentas
            },
            {
                nombre: "Productos vendidos",
                columnas: [...colTienda, { titulo: "Folio" }, { titulo: "Fecha" }, { titulo: "Código" },
                    { titulo: "Producto" }, { titulo: "Cantidad" }, { titulo: "Devueltas" },
                    { titulo: "Precio", tipo: DIN }, { titulo: "Importe neto", tipo: DIN },
                    { titulo: "Estado de la venta" }],
                filas: filasDetalle
            },
            {
                nombre: "Devoluciones",
                columnas: [...colTienda, { titulo: "Folio de venta" }, { titulo: "Fecha" }, { titulo: "Usuario" },
                    { titulo: "Reembolso" }, { titulo: "Motivo" }, { titulo: "Código" }, { titulo: "Producto" },
                    { titulo: "Cantidad" }, { titulo: "Precio", tipo: DIN }, { titulo: "Importe", tipo: DIN }],
                filas: filasDevoluciones
            },
            {
                nombre: "Cortes",
                columnas: [...colTienda, { titulo: "Apertura" }, { titulo: "Cierre" }, { titulo: "Cajero" },
                    { titulo: "Estado" }, { titulo: "Fondo", tipo: DIN }, { titulo: "Ventas" },
                    { titulo: "Efectivo", tipo: DIN }, { titulo: "Tarjeta", tipo: DIN },
                    { titulo: "Transferencia", tipo: DIN }, { titulo: "Devoluciones", tipo: DIN },
                    { titulo: "Total vendido", tipo: DIN },
                    { titulo: "Efectivo esperado", tipo: DIN }, { titulo: "Contado", tipo: DIN },
                    { titulo: "Diferencia", tipo: DIN }],
                filas: filasCortes
            }
        ]);
    });
}

function _td(tr, texto, clase) {
    const td = document.createElement("td");
    td.textContent = texto;
    if (clase) td.className = clase;
    tr.appendChild(td);
    return td;
}
