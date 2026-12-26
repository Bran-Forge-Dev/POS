document.addEventListener("DOMContentLoaded", async function () {
    await requerirSesion();

    // Catálogo real desde Supabase (tabla pos_productos)
    let productos = [];
    async function cargarCatalogo() {
        const { data, error } = await _supabase
            .from("pos_productos")
            .select("*")
            .order("codigo");
        if (error) {
            toast("No se pudo cargar el catálogo de productos.", "error");
            return;
        }
        productos = data;
    }
    await cargarCatalogo();

    // Aviso temprano: el servidor rechaza ventas si no hay corte abierto
    const { data: cortesAbiertos } = await _supabase
        .from("pos_cortes").select("id").eq("estado", "abierto").limit(1);
    const cajaAbierta = cortesAbiertos && cortesAbiertos.length > 0;
    // Licencia vencida: el servidor rechaza la venta; se avisa desde el inicio
    const licencia = await getLicencia();
    const licenciaVencida = licencia && licencia.estado === "vencida";
    if (licenciaVencida) {
        toast("La licencia de la tienda venció: no se puede cobrar hasta renovarla.", "error");
    } else if (!cajaAbierta) {
        toast("La caja está cerrada: abre un corte en Ventas para poder cobrar.", "error");
    }
    const estadoCaja = document.getElementById("estadoCaja");
    estadoCaja.textContent = cajaAbierta ? "Caja abierta" : "Caja cerrada";
    estadoCaja.classList.toggle("cerrada", !cajaAbierta);
    estadoCaja.hidden = false;
    if (licenciaVencida) {
        estadoCaja.textContent = "Licencia vencida";
        estadoCaja.classList.add("cerrada");
    }

    // Perfil en caché para datos del ticket (tienda + cajero)
    const perfil = await getPerfil();
    if (perfil) {
        const tienda = perfil.pos_tiendas ? perfil.pos_tiendas.nombre : "";
        document.getElementById("pvMeta").textContent =
            [perfil.cuenta, tienda].filter(Boolean).join(" · ");
    }

    // Búsqueda insensible a acentos y mayúsculas:
    // "sabritas" encuentra "Sábritas", "coca" encuentra "Coca Cola"
    const norm = s => (s || "").normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

    // Elementos del DOM
    const btnAgregar = document.querySelector(".btn-agregar");
    const inputCodigo = document.getElementById("codigo");
    const tbody = document.querySelector(".tabla tbody");
    const totalDiv = document.getElementById("total");
    const ticketVacio = document.getElementById("ticketVacio");
    const botonCobrar = document.getElementById("btnCobrar");
    const botonCancelar = document.getElementById("btnCancelar");
    const botonEliminar = document.getElementById("btnEliminar");
    const botonCambiar = document.getElementById("btnCambiar");
    const botonMayoreo = document.getElementById("btnMayoreo");
    const contadorProductos = document.getElementById("contadorProductos");
    const inputPago = document.getElementById("pagoCliente");
    const inputTarjeta = document.getElementById("pagoTarjeta");
    const inputTransferencia = document.getElementById("pagoTransferencia");
    const inputReferencia = document.getElementById("pagoReferencia");
    const cambioCaja = document.getElementById("cambioCaja");
    const cambioEtiqueta = document.getElementById("cambioEtiqueta");
    const cambioMonto = document.getElementById("montoCambio");

    let total = 0;
    let filaSeleccionada = null;

    function celda(texto, clase) {
        const td = document.createElement("td");
        td.textContent = texto;
        if (clase) td.className = clase;
        return td;
    }

    function recalcularTotalesYUI() {
        total = 0;
        [...tbody.rows].forEach(row => {
            const importe = leerMoneda(row.cells[4].textContent);
            total += importe;
        });
        totalDiv.textContent = formatoMoneda(total);
        ticketVacio.hidden = tbody.rows.length > 0;
        actualizarCambio();
    }

    function montoCampo(input) {
        const n = parseFloat(input.value);
        return isNaN(n) ? 0 : n;
    }

    function leerPagos() {
        const efectivo = montoCampo(inputPago);
        const tarjeta = montoCampo(inputTarjeta);
        const transferencia = montoCampo(inputTransferencia);
        return { efectivo, tarjeta, transferencia, pagado: efectivo + tarjeta + transferencia };
    }

    // Cambio en vivo mientras se captura el pago (solo el efectivo da cambio)
    function actualizarCambio() {
        const p = leerPagos();
        inputReferencia.hidden = p.tarjeta <= 0 && p.transferencia <= 0;
        cambioCaja.classList.remove("ok", "falta");
        if (p.pagado <= 0 || total === 0) {
            cambioEtiqueta.textContent = "Cambio";
            cambioMonto.textContent = formatoMoneda(0);
            return;
        }
        const excedente = p.tarjeta + p.transferencia - total;
        if (excedente > 0.005) {
            cambioEtiqueta.textContent = "Excede el total";
            cambioMonto.textContent = formatoMoneda(excedente);
            cambioCaja.classList.add("falta");
            return;
        }
        const diferencia = p.pagado - total;
        const falta = diferencia < -0.005;
        cambioEtiqueta.textContent = falta ? "Faltan" : "Cambio";
        cambioMonto.textContent = formatoMoneda(Math.abs(diferencia));
        cambioCaja.classList.add(falta ? "falta" : "ok");
    }

    // Tarjeta / Transferencia: cobra con ese medio lo que falte
    function cobrarRestoCon(input, otro) {
        if (total === 0) return;
        const otroMonto = montoCampo(otro);
        if (montoCampo(inputPago) >= total - otroMonto - 0.005) inputPago.value = "";
        const resto = total - otroMonto - montoCampo(inputPago);
        input.value = resto > 0 ? resto.toFixed(2) : "";
        actualizarCambio();
        input.focus();
        input.select();
    }

    function actualizarContadorProductos() {
        let totalProductos = 0;
        for (let i = 0; i < tbody.rows.length; i++) {
            const cantidad = parseInt(tbody.rows[i].cells[3].textContent, 10) || 0;
            totalProductos += cantidad;
        }
        contadorProductos.textContent = `${totalProductos} producto${totalProductos !== 1 ? "s" : ""}`;
    }

    function seleccionarFila(fila, forzar) {
        if (filaSeleccionada) filaSeleccionada.classList.remove("seleccionada");
        filaSeleccionada = (filaSeleccionada === fila && !forzar) ? null : fila;
        if (filaSeleccionada) {
            filaSeleccionada.classList.add("seleccionada");
            filaSeleccionada.scrollIntoView({ block: "nearest" });
        }
    }

    function limpiarTicket() {
        tbody.innerHTML = "";
        filaSeleccionada = null;
        total = 0;
        inputPago.value = "";
        inputTarjeta.value = "";
        inputTransferencia.value = "";
        inputReferencia.value = "";
        recalcularTotalesYUI();
        actualizarContadorProductos();
        inputCodigo.value = "";
        inputCodigo.focus();
    }

    // ---------- Búsqueda por nombre con sugerencias ----------
    const campoBusqueda = inputCodigo.parentElement;
    const sugDiv = document.createElement("div");
    sugDiv.className = "nv-sugerencias";
    sugDiv.hidden = true;
    campoBusqueda.appendChild(sugDiv);

    let sugerencias = [];
    let sugSel = -1;

    function ocultarSugerencias() {
        sugDiv.hidden = true;
        sugerencias = [];
        sugSel = -1;
    }

    // Código: prefijo (para escáneres que teclean parcial);
    // descripción: contiene (para buscar por nombre)
    function buscarProductos(qn) {
        if (!qn) return [];
        return productos.filter(p =>
            norm(p.codigo).startsWith(qn) || norm(p.descripcion).includes(qn)
        ).slice(0, 8);
    }

    function renderSugerencias(lista) {
        sugerencias = lista;
        sugSel = -1;
        if (!lista.length) {
            ocultarSugerencias();
            return;
        }
        sugDiv.textContent = "";
        lista.forEach((p, i) => {
            const item = document.createElement("div");
            item.className = "sug";
            const nombre = document.createElement("span");
            nombre.textContent = p.descripcion;
            const info = document.createElement("small");
            info.textContent = `${p.codigo} · ${formatoMoneda(p.venta)}`;
            item.append(nombre, info);
            // mousedown llega antes que el blur del input
            item.addEventListener("mousedown", e => {
                e.preventDefault();
                agregarProducto(p);
                ocultarSugerencias();
            });
            sugDiv.appendChild(item);
        });
        sugDiv.hidden = false;
    }

    function moverSeleccion(delta) {
        if (!sugerencias.length) return;
        sugSel = (sugSel + delta + sugerencias.length) % sugerencias.length;
        [...sugDiv.children].forEach((el, i) =>
            el.classList.toggle("activa", i === sugSel));
    }

    // Agrega o incrementa la fila del producto en el ticket
    function agregarProducto(producto) {
        const filaExistente = [...tbody.rows].find(r => r.cells[0].textContent === producto.codigo);
        let cantidadEnTicket;
        if (filaExistente) {
            const cantidadCell = filaExistente.cells[3];
            const importeCell = filaExistente.cells[4];
            cantidadEnTicket = parseInt(cantidadCell.textContent, 10) + 1;
            if (cantidadEnTicket > producto.cantidad) {
                toast(`Sin existencia suficiente. Disponible: ${producto.cantidad}`, "error");
                inputCodigo.value = "";
                inputCodigo.focus();
                return;
            }
            cantidadCell.textContent = cantidadEnTicket;
            seleccionarFila(filaExistente, true);
            // respeta el precio aplicado en la fila (venta o mayoreo)
            const precioUnit = leerMoneda(filaExistente.cells[2].textContent);
            importeCell.textContent = formatoMoneda(precioUnit * cantidadEnTicket);
        } else {
            cantidadEnTicket = 1;
            if (producto.cantidad < 1) {
                toast("Producto sin existencia.", "error");
                inputCodigo.value = "";
                inputCodigo.focus();
                return;
            }
            const fila = document.createElement("tr");
            fila.appendChild(celda(producto.codigo));
            fila.appendChild(celda(producto.descripcion));
            fila.appendChild(celda(formatoMoneda(producto.venta), "num"));
            fila.appendChild(celda("1", "num"));
            fila.appendChild(celda(formatoMoneda(producto.venta), "num"));
            fila.appendChild(celda(String(producto.cantidad), "num"));
            fila.addEventListener("click", () => seleccionarFila(fila));
            tbody.appendChild(fila);
            seleccionarFila(fila, true);
        }

        // Aviso de stock bajo al quedar en o por debajo del mínimo
        const restante = producto.cantidad - cantidadEnTicket;
        if (Number(producto.minimo) > 0 && restante <= Number(producto.minimo)) {
            toast(`Stock bajo: ${producto.descripcion} quedará en ${restante} (mínimo ${producto.minimo})`, "info");
        }

        recalcularTotalesYUI();
        actualizarContadorProductos();
        inputCodigo.value = "";
        inputCodigo.focus();
    }

    // Resuelve lo escrito a un producto: código exacto, sugerencia
    // elegida con flechas, o coincidencia única por nombre
    function resolverProducto() {
        const q = inputCodigo.value.trim();
        if (!q) {
            toast("Ingresa un código o nombre.", "error");
            return null;
        }

        let producto = productos.find(p => p.codigo === q);
        if (!producto) {
            const coincidencias = buscarProductos(norm(q));
            if (sugSel >= 0 && sugerencias[sugSel]) {
                producto = sugerencias[sugSel];
            } else if (coincidencias.length === 1 && !/^\d+$/.test(q)) {
                // Por nombre: una sola coincidencia se agrega directo.
                // Los puros dígitos exigen elegir de la lista para que
                // un código escaneado desconocido no agregue otro producto.
                producto = coincidencias[0];
            } else if (coincidencias.length > 0) {
                toast("Hay varias coincidencias: elige de la lista (flechas o clic).", "info");
                return null;
            } else {
                toast("Producto no encontrado.", "error");
                inputCodigo.value = "";
                inputCodigo.focus();
                return null;
            }
        }
        ocultarSugerencias();
        return producto;
    }

    // Agregar producto al ticket
    btnAgregar.addEventListener("click", function () {
        const producto = resolverProducto();
        if (producto) agregarProducto(producto);
    });

    // Sugerencias mientras se escribe
    inputCodigo.addEventListener("input", function () {
        const q = inputCodigo.value.trim();
        if (q.length < 2 || productos.some(p => p.codigo === q)) {
            ocultarSugerencias();
            return;
        }
        renderSugerencias(buscarProductos(norm(q)));
    });
    inputCodigo.addEventListener("blur", () => setTimeout(ocultarSugerencias, 150));

    // Cancelar: limpia todo el ticket
    botonCancelar.addEventListener("click", async function () {
        if (tbody.rows.length === 0) return;
        if (await confirmar("¿Cancelar la venta y vaciar el ticket?")) limpiarTicket();
    });

    // Pago: cambio en vivo, montos rápidos y Enter para cobrar
    [inputPago, inputTarjeta, inputTransferencia, inputReferencia].forEach(input => {
        input.addEventListener("input", actualizarCambio);
        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                botonCobrar.click();
            }
        });
    });
    document.getElementById("btnTarjeta").addEventListener("click", () => cobrarRestoCon(inputTarjeta, inputTransferencia));
    document.getElementById("btnTransferencia").addEventListener("click", () => cobrarRestoCon(inputTransferencia, inputTarjeta));
    document.querySelectorAll("[data-pago]").forEach(btn => {
        btn.addEventListener("click", function () {
            const valor = btn.dataset.pago;
            const otros = montoCampo(inputTarjeta) + montoCampo(inputTransferencia);
            inputPago.value = valor === "exacto" ? Math.max(total - otros, 0).toFixed(2) : valor;
            actualizarCambio();
            inputPago.focus();
        });
    });

    // Eliminar: quita la fila seleccionada del ticket
    botonEliminar.addEventListener("click", function () {
        if (!filaSeleccionada) {
            toast("Selecciona un producto del ticket primero (clic en la fila).", "error");
            return;
        }
        const siguiente = filaSeleccionada.nextElementSibling || filaSeleccionada.previousElementSibling;
        filaSeleccionada.remove();
        filaSeleccionada = null;
        if (siguiente) seleccionarFila(siguiente, true);
        recalcularTotalesYUI();
        actualizarContadorProductos();
    });

    // Cambiar: edita la cantidad de la fila seleccionada
    botonCambiar.addEventListener("click", async function () {
        if (!filaSeleccionada) {
            toast("Selecciona un producto del ticket primero (clic en la fila).", "error");
            return;
        }
        const codigo = filaSeleccionada.cells[0].textContent;
        const producto = productos.find(p => p.codigo === codigo);
        const actual = parseInt(filaSeleccionada.cells[3].textContent, 10);
        const entrada = await preguntar("Nueva cantidad", actual);
        if (entrada === null) return;

        const nueva = parseInt(entrada, 10);
        if (isNaN(nueva) || nueva <= 0) {
            toast("Cantidad inválida.", "error");
            return;
        }
        if (nueva > producto.cantidad) {
            toast(`Sin existencia suficiente. Disponible: ${producto.cantidad}`, "error");
            return;
        }
        filaSeleccionada.cells[3].textContent = nueva;
        // respeta el precio aplicado en la fila (venta o mayoreo)
        const precioUnit = leerMoneda(filaSeleccionada.cells[2].textContent);
        filaSeleccionada.cells[4].textContent = formatoMoneda(precioUnit * nueva);
        recalcularTotalesYUI();
        actualizarContadorProductos();
    });

    // Mayoreo: alterna el precio de la fila seleccionada entre
    // precio de venta y precio de mayoreo del catálogo
    botonMayoreo.addEventListener("click", function () {
        if (!filaSeleccionada) {
            toast("Selecciona un producto del ticket primero (clic en la fila).", "error");
            return;
        }
        const codigo = filaSeleccionada.cells[0].textContent;
        const producto = productos.find(p => p.codigo === codigo);
        const cantidad = parseInt(filaSeleccionada.cells[3].textContent, 10);
        const precioCell = filaSeleccionada.cells[2];
        const esMayoreo = filaSeleccionada.dataset.mayoreo === "1";

        const precioNuevo = esMayoreo ? Number(producto.venta) : Number(producto.mayoreo);
        filaSeleccionada.dataset.mayoreo = esMayoreo ? "" : "1";
        precioCell.textContent = formatoMoneda(precioNuevo);
        precioCell.classList.toggle("precio-mayoreo", !esMayoreo);
        filaSeleccionada.cells[4].textContent = formatoMoneda(precioNuevo * cantidad);

        recalcularTotalesYUI();
        actualizarContadorProductos();
    });

    // Cobrar: valida pago, descuenta inventario y registra la venta
    botonCobrar.addEventListener("click", async function (e) {
        e.preventDefault();
        recalcularTotalesYUI();

        const totalActual = total || 0;
        const pagos = leerPagos();

        if (totalActual === 0) {
            toast("No hay productos para cobrar.", "error");
            return;
        }
        if (pagos.efectivo < 0 || pagos.tarjeta < 0 || pagos.transferencia < 0) {
            toast("Los montos de pago no pueden ser negativos.", "error");
            return;
        }
        if (pagos.pagado <= 0) {
            toast("Ingrese el efectivo recibido o el monto con tarjeta o transferencia.", "error");
            return;
        }
        if (pagos.tarjeta + pagos.transferencia > totalActual + 0.005) {
            toast("Tarjeta y transferencia no pueden pasar del total; el cambio solo se da en efectivo.", "error");
            return;
        }
        if (pagos.pagado < totalActual - 0.005) {
            toast(`El pago es insuficiente. Faltan ${formatoMoneda(totalActual - pagos.pagado)}.`, "error");
            return;
        }

        const cambioTotal = Math.max(pagos.pagado - totalActual, 0);
        const referencia = inputReferencia.hidden ? "" : inputReferencia.value.trim();

        // Registrar la venta en el servidor: valida stock, calcula
        // el total y descuenta inventario en UNA transacción
        const items = [...tbody.rows].map(row => {
            const codigo = row.cells[0].textContent;
            const producto = productos.find(p => p.codigo === codigo);
            return {
                producto_id: producto.id,
                cantidad: parseInt(row.cells[3].textContent, 10),
                es_mayoreo: row.dataset.mayoreo === "1"
            };
        });

        const { data: folio, error } = await _supabase.rpc("pos_registrar_venta", {
            p_items: items,
            p_pago: pagos.efectivo,
            p_tarjeta: pagos.tarjeta,
            p_transferencia: pagos.transferencia,
            p_referencia: referencia || null
        });

        if (error) {
            toast("No se pudo registrar la venta: " + error.message, "error");
            return;
        }

        // Ticket imprimible con los precios aplicados en cada fila
        const ticketItems = [...tbody.rows].map(row => ({
            cantidad: parseInt(row.cells[3].textContent, 10),
            descripcion: row.cells[1].textContent,
            importe: leerMoneda(row.cells[4].textContent)
        }));
        nvTicket({
            folio,
            tienda: perfil && perfil.pos_tiendas ? perfil.pos_tiendas.nombre : "NeoVenta",
            cajero: perfil ? perfil.cuenta : "",
            items: ticketItems,
            total: totalActual,
            pago: pagos.pagado,
            cambio: cambioTotal,
            pago_efectivo: pagos.efectivo,
            pago_tarjeta: pagos.tarjeta,
            pago_transferencia: pagos.transferencia,
            referencia_pago: referencia
        }, limpiarTicket);

        // Reflejar el nuevo stock en el catálogo local
        items.forEach(it => {
            const p = productos.find(x => x.id === it.producto_id);
            if (p) p.cantidad -= it.cantidad;
        });
    });

    // El ticket lo renderiza js/ticket.js (nvTicket)

    // Enter para agregar desde campo código + detección de escáner
    // (los escáneres teclean muy rápido; si no mandan Enter, agregamos al detectar la ráfaga)
    let ultimaTecla = 0;
    let timerEscaneo = null;
    inputCodigo.addEventListener("keydown", function (e) {
        const ahora = Date.now();
        const esRafaga = ahora - ultimaTecla < 40;
        ultimaTecla = ahora;
        clearTimeout(timerEscaneo);

        if (e.key === "ArrowDown") {
            e.preventDefault();
            moverSeleccion(1);
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            moverSeleccion(-1);
            return;
        }
        if (e.key === "Escape") {
            ocultarSugerencias();
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            btnAgregar.click();
            return;
        }
        timerEscaneo = setTimeout(() => {
            if (esRafaga && inputCodigo.value.trim().length >= 4) {
                btnAgregar.click();
            }
        }, 90);
    });

    // Atajos de teclado: F1 buscar, F2 cantidad, F4 mayoreo, F8 tarjeta,
    // F9 transferencia, Supr quitar, F12 cobrar. No aplican con un modal o el ticket abierto.
    const atajos = {
        F1: () => { inputCodigo.focus(); inputCodigo.select(); },
        F2: () => botonCambiar.click(),
        F4: () => botonMayoreo.click(),
        F8: () => cobrarRestoCon(inputTarjeta, inputTransferencia),
        F9: () => cobrarRestoCon(inputTransferencia, inputTarjeta),
        F12: () => botonCobrar.click()
    };
    document.addEventListener("keydown", function (e) {
        const ticketAbierto = document.getElementById("nvTicketOverlay");
        if (document.querySelector(".nv-overlay") || (ticketAbierto && !ticketAbierto.hidden)) return;
        if (atajos[e.key]) {
            e.preventDefault();
            atajos[e.key]();
            return;
        }
        // Supr solo quita la fila si no se está escribiendo en un campo con texto
        if (e.key === "Delete" && filaSeleccionada) {
            const campo = document.activeElement;
            if (campo && campo.tagName === "INPUT" && campo.value) return;
            e.preventDefault();
            botonEliminar.click();
        }
    });

    // Inicializar
    recalcularTotalesYUI();
    actualizarContadorProductos();
});
