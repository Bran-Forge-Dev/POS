// ============================================================
// Ticket de venta compartido (80mm, imprimible).
// Uso:
//   nvTicket({ folio, tienda, cajero, fecha, items, total,
//              pago, cambio, cancelada }, onCerrar)
//     items: [{ cantidad, descripcion, importe, mayoreo }]
//     cancelada: opcional -> imprime sello CANCELADA
//     devuelto: opcional -> línea con lo ya devuelto
//     devolucion: opcional { forma, motivo, fechaVenta } -> comprobante
//                 de devolución (items y total son lo devuelto)
//     onCerrar: callback opcional al cerrar el modal
//
// Los estilos del ticket van INLINE: el CSS de las páginas usa
// selectores de elemento (ej. ".totales div") que pintarían el
// ticket si solo usáramos clases.
// ============================================================

(function () {
    const css = `
        .nv-ticket-overlay {
            position: fixed; inset: 0;
            background: rgba(0,0,0,.5);
            display: flex !important; flex-direction: column;
            align-items: center; justify-content: center;
            gap: 18px; z-index: 150;
        }
        .nv-ticket-overlay[hidden] { display: none !important; }
        .nv-ticket-acciones { display: flex; gap: 12px; }
        .nv-ticket-acciones button {
            padding: 10px 24px; border-radius: 6px; font: 600 15px 'Inter', sans-serif;
            cursor: pointer; border: 1px solid transparent;
        }
        .nv-ticket-acciones .verde { background: var(--ok, #15803D); color: #fff; }
        .nv-ticket-acciones .gris { background: #fff; color: var(--texto, #111827); border-color: #D0D5DD; }

        @media print {
            body > *:not(#nvTicketOverlay) { display: none !important; }
            .nv-ticket-overlay {
                position: static !important; background: none !important;
                padding: 0 !important; display: block !important;
            }
            .nv-ticket {
                width: 72mm !important; max-height: none !important;
                overflow: visible !important; box-shadow: none !important;
                padding: 0 2mm !important; margin-left: 12mm !important;
            }
            .nv-ticket-acciones { display: none !important; }
            @page { margin: 10mm 5mm 10mm 0; }
        }
    `;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
})();

// ---------- helpers de estilo inline ----------
const TK = {
    ticket: "width:72mm;background:#fff;background-color:#fff;padding:6mm 4mm;box-sizing:border-box;" +
        "font-family:Consolas,'Courier New',monospace;font-size:13px;color:#000;" +
        "text-align:left;box-shadow:0 4px 20px rgba(0,0,0,.3);max-height:80vh;overflow-y:auto;" +
        "opacity:1;filter:none;mix-blend-mode:normal;isolation:isolate;",
    enc: "display:block;text-align:left;border-bottom:1px dashed #000;padding-bottom:8px;margin-bottom:6px;",
    negocio: "display:block;text-align:center;font-weight:700;font-size:16px;text-transform:uppercase;margin:0 0 2px;",
    sub: "display:block;text-align:center;font-size:11px;color:#333;margin:0 0 8px;",
    datos: "display:block;font-size:12px;",
    datoFila: "display:flex;justify-content:space-between;margin:0 0 3px;font-size:12px;",
    sello: "text-align:center;font-weight:700;font-size:16px;color:#c62828;" +
        "border:2px solid #c62828;margin:6px 0;padding:4px;",
    tabla: "width:100%;border-collapse:collapse;",
    th: "border-bottom:1px dashed #000;padding:3px 2px;text-align:left;font-size:12px;font-weight:700;",
    td: "padding:3px 2px;vertical-align:top;font-size:13px;",
    num: "text-align:right;white-space:nowrap;",
    tot: "display:block;border-top:1px dashed #000;margin-top:6px;padding-top:6px;",
    totFila: "display:flex;justify-content:space-between;padding:2px 0;font-size:13px;background:#fff;color:#000;",
    totGrande: "font-weight:700;font-size:15px;",
    gracias: "display:block;text-align:center;font-weight:700;border-top:1px dashed #000;margin-top:6px;padding-top:8px;"
};

let _nvTicketCerrar = null;

function _nvTicketDOM() {
    let overlay = document.getElementById("nvTicketOverlay");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "nvTicketOverlay";
    overlay.className = "nv-ticket-overlay";
    overlay.hidden = true;
    overlay.innerHTML = `
        <div class="nv-ticket" style="${TK.ticket}">
            <div style="${TK.enc}">
                <p style="${TK.negocio}" id="nvTkTienda"></p>
                <p style="${TK.sub}">NeoVenta · Punto de venta</p>
                <div style="${TK.datos}">
                    <div style="${TK.datoFila}"><span>Folio:</span><span id="nvTkFolio"></span></div>
                    <div style="${TK.datoFila}"><span>Fecha:</span><span id="nvTkFecha"></span></div>
                    <div style="${TK.datoFila}"><span>Atendió:</span><span id="nvTkCajero"></span></div>
                </div>
            </div>
            <div style="${TK.sello}" id="nvTkSello" hidden>— CANCELADA —</div>
            <table style="${TK.tabla}" id="nvTkItems"></table>
            <div style="${TK.tot}" id="nvTkTotales"></div>
            <p style="${TK.gracias}" id="nvTkPie">¡Gracias por su compra!</p>
        </div>
        <div class="nv-ticket-acciones">
            <button id="nvTkImprimir" class="btn verde" type="button">Imprimir</button>
            <button id="nvTkCerrar" class="btn gris" type="button">Cerrar</button>
        </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector("#nvTkImprimir").addEventListener("click", () => window.print());
    overlay.querySelector("#nvTkCerrar").addEventListener("click", () => {
        overlay.hidden = true;
        if (_nvTicketCerrar) {
            const cb = _nvTicketCerrar;
            _nvTicketCerrar = null;
            cb();
        }
    });
    return overlay;
}

function nvTicket(v, onCerrar) {
    _nvTicketCerrar = onCerrar || null;
    const overlay = _nvTicketDOM();

    document.getElementById("nvTkTienda").textContent = v.tienda || "NeoVenta";
        document.getElementById("nvTkFolio").textContent = String(v.folio).padStart(6, "0");
    document.getElementById("nvTkFecha").textContent = fechaHora(v.fecha,
        { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    document.getElementById("nvTkCajero").textContent = v.cajero || "";
    // Comprobante de devolución: mismo folio de la venta original
    const dev = v.devolucion;
    const sello = document.getElementById("nvTkSello");
    sello.hidden = !v.cancelada && !dev;
    sello.textContent = dev ? "— DEVOLUCIÓN —" : "— CANCELADA —";
    sello.style.color = sello.style.borderColor = dev ? "#000" : "#c62828";
    document.getElementById("nvTkPie").textContent = dev ? "Comprobante de devolución" : "¡Gracias por su compra!";

    const tabla = document.getElementById("nvTkItems");
    tabla.textContent = "";
    const enc = document.createElement("thead");
    const filaEnc = document.createElement("tr");
    ["Cant", "Producto", "Importe"].forEach((t, i) => {
        const th = document.createElement("th");
        th.textContent = t;
        th.style.cssText = TK.th + (i === 2 ? TK.num : "");
        filaEnc.appendChild(th);
    });
    enc.appendChild(filaEnc);
    tabla.appendChild(enc);

    const tb = document.createElement("tbody");
    v.items.forEach(it => {
        const tr = document.createElement("tr");
        const c1 = document.createElement("td");
        c1.textContent = it.cantidad;
        c1.style.cssText = TK.td;
        const c2 = document.createElement("td");
        c2.textContent = it.mayoreo ? `${it.descripcion} (mayoreo)` : it.descripcion;
        c2.style.cssText = TK.td;
        const c3 = document.createElement("td");
        c3.textContent = formatoMoneda(it.importe);
        c3.style.cssText = TK.td + TK.num;
        tr.append(c1, c2, c3);
        tb.appendChild(tr);
    });
    tabla.appendChild(tb);

    const tot = document.getElementById("nvTkTotales");
    tot.textContent = "";
    const linea = (lbl, val, grande) => {
        const d = document.createElement("div");
        d.style.cssText = TK.totFila + (grande ? TK.totGrande : "");
        const s1 = document.createElement("span");
        s1.textContent = lbl;
        const s2 = document.createElement("span");
        s2.textContent = formatoMoneda(val);
        d.append(s1, s2);
        return d;
    };
    const texto = txt => {
        const d = document.createElement("div");
        d.style.cssText = TK.totFila + "display:block;";
        d.textContent = txt;
        return d;
    };
    if (dev) {
        tot.append(linea("TOTAL DEVUELTO", v.total, true), texto("Reembolso: " + dev.forma));
        if (dev.fechaVenta) tot.appendChild(texto("Venta del " + fechaHora(dev.fechaVenta, { day: "2-digit", month: "2-digit", year: "numeric" })));
        if (dev.motivo) tot.appendChild(texto("Motivo: " + dev.motivo));
        overlay.hidden = false;
        return;
    }
    tot.append(linea("TOTAL", v.total, true));
    const desglose = [
        ["Efectivo", v.pago_efectivo],
        ["Tarjeta", v.pago_tarjeta],
        ["Transferencia", v.pago_transferencia]
    ].filter(([, monto]) => Number(monto) > 0);
    if (desglose.length) {
        desglose.forEach(([lbl, monto]) => tot.appendChild(linea(lbl, monto)));
    } else {
        tot.appendChild(linea("Pago", v.pago));
    }
    if (v.referencia_pago) {
        const ref = document.createElement("div");
        ref.style.cssText = TK.totFila;
        ref.textContent = "Ref. " + v.referencia_pago;
        tot.appendChild(ref);
    }
    tot.appendChild(linea("Cambio", v.cambio));
    if (Number(v.devuelto) > 0) tot.appendChild(linea("Devuelto", -Number(v.devuelto)));

    overlay.hidden = false;
}
