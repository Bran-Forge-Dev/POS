// ============================================================
// Entradas de mercancía: se capturan varios productos y se
// guardan juntos con pos_registrar_entrada. Abajo, el historial
// de movimientos de inventario (altas, entradas y ajustes).
// ============================================================

const TIPOS_MOV = { alta: "Alta", entrada: "Entrada", ajuste: "Ajuste", devolucion: "Devolución" };

let _productos = [];
let _proveedores = {};   // id -> nombre
let _usuarios = {};      // id -> cuenta
let _entrada = [];       // { producto, cantidad, costo }
let _actual = null;      // producto encontrado en el campo código

const $ = id => document.getElementById(id);
const _fmtFechaMov = iso => new Date(iso).toLocaleString("es-MX",
    { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

function _td(tr, texto, clase) {
    const td = document.createElement("td");
    td.textContent = texto;
    if (clase) td.className = clase;
    tr.appendChild(td);
    return td;
}

document.addEventListener("DOMContentLoaded", async () => {
    const hoy = new Date();
    const hace7 = new Date();
    hace7.setDate(hoy.getDate() - 7);
    $("movDesde").value = hace7.toLocaleDateString("en-CA");
    $("movHasta").value = hoy.toLocaleDateString("en-CA");

    $("codigo").addEventListener("input", () => buscarProducto(false));
    $("codigo").addEventListener("keydown", e => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (buscarProducto(true)) {
            $("cantidad").focus();
            $("cantidad").select();
        }
    });
    $("cantidad").addEventListener("keydown", e => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        $("costo").focus();
    });
    $("costo").addEventListener("keydown", e => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        agregar();
    });
    $("btnAgregar").addEventListener("click", agregar);
    $("btnLimpiar").addEventListener("click", limpiar);
    $("btnGuardar").addEventListener("click", guardar);
    $("btnHistorial").addEventListener("click", cargarHistorial);
    $("movBuscar").addEventListener("keydown", e => { if (e.key === "Enter") cargarHistorial(); });

    if (await puedeExportar()) {
        $("btnExportar").hidden = false;
        $("btnExportar").addEventListener("click", () => conBotonOcupado($("btnExportar"), exportarMovimientos));
    }

    await cargarCatalogos();
    renderEntrada();
    await cargarHistorial();
    $("codigo").focus();
});

async function cargarCatalogos() {
    const [prods, provs, perfiles] = await Promise.all([
        _supabase.from("pos_productos").select("id, codigo, descripcion, costo, cantidad").order("descripcion"),
        _supabase.from("pos_proveedores").select("id, nombre").order("nombre"),
        _supabase.from("pos_perfiles").select("id, cuenta")
    ]);
    if (prods.error) {
        toast("No se pudieron cargar los productos.", "error");
        return;
    }
    _productos = prods.data || [];

    const lista = $("listaProductos");
    lista.textContent = "";
    _productos.forEach(p => lista.appendChild(new Option(p.descripcion, p.codigo)));

    _proveedores = {};
    (provs.data || []).forEach(p => {
        _proveedores[p.id] = p.nombre;
        $("proveedor").add(new Option(p.nombre, p.id));
    });

    _usuarios = {};
    (perfiles.data || []).forEach(p => _usuarios[p.id] = p.cuenta);
}

// Busca por código exacto; con Enter también por nombre (si solo hay uno)
function buscarProducto(conEnter) {
    const q = $("codigo").value.trim();
    const info = $("infoProducto");
    info.classList.remove("error");
    _actual = null;
    if (!q) {
        info.textContent = "Escanea un producto y presiona Enter.";
        return false;
    }

    _actual = _productos.find(p => p.codigo === q) || null;
    if (!_actual && conEnter) {
        const qn = q.toLowerCase();
        const coincidencias = _productos.filter(p => p.descripcion.toLowerCase().includes(qn));
        if (coincidencias.length === 1) {
            _actual = coincidencias[0];
            $("codigo").value = _actual.codigo;
        } else if (coincidencias.length > 1) {
            info.textContent = `${coincidencias.length} productos coinciden; elige uno de la lista.`;
            return false;
        }
    }

    if (_actual) {
        const enLista = _entrada.find(i => i.producto.id === _actual.id);
        info.textContent = `${_actual.descripcion} · existencia ${_actual.cantidad} · costo ${formatoMoneda(_actual.costo)}`
            + (enLista ? ` · ya lleva ${enLista.cantidad} en esta entrada` : "");
        return true;
    }
    if (conEnter) {
        info.textContent = `No existe un producto con el código "${q}". Dalo de alta en Productos.`;
        info.classList.add("error");
    } else {
        info.textContent = "Escanea un producto y presiona Enter.";
    }
    return false;
}

function agregar() {
    if (!_actual && !buscarProducto(true)) {
        $("codigo").focus();
        return;
    }
    const cantidad = Number($("cantidad").value);
    if (!Number.isInteger(cantidad) || cantidad < 1) {
        toast("La cantidad debe ser un número entero mayor a 0.", "error");
        $("cantidad").focus();
        return;
    }
    const costoTxt = $("costo").value.trim();
    const costo = costoTxt === "" ? null : Number(costoTxt);
    if (costo !== null && (isNaN(costo) || costo < 0)) {
        toast("Revisa el costo.", "error");
        $("costo").focus();
        return;
    }

    // El mismo producto escaneado dos veces se suma en una sola fila
    const existente = _entrada.find(i => i.producto.id === _actual.id);
    if (existente) {
        existente.cantidad += cantidad;
        if (costo !== null) existente.costo = costo;
    } else {
        _entrada.push({ producto: _actual, cantidad, costo });
    }

    _actual = null;
    $("codigo").value = "";
    $("cantidad").value = 1;
    $("costo").value = "";
    $("infoProducto").textContent = "Escanea un producto y presiona Enter.";
    renderEntrada();
    $("codigo").focus();
}

function renderEntrada() {
    const tbody = $("tbodyEntrada");
    tbody.textContent = "";
    let piezas = 0;

    _entrada.forEach((item, i) => {
        const p = item.producto;
        const tr = document.createElement("tr");
        _td(tr, p.codigo);
        _td(tr, p.descripcion);
        _td(tr, String(p.cantidad), "num");
        _td(tr, "+" + item.cantidad, "num entra");
        _td(tr, String(p.cantidad + item.cantidad), "num");
        const tdCosto = _td(tr, formatoMoneda(item.costo ?? p.costo), "num");
        if (item.costo !== null && Number(item.costo) !== Number(p.costo)) {
            tdCosto.classList.add("costo-nuevo");
            tdCosto.title = "Antes " + formatoMoneda(p.costo);
        }
        const tdQuitar = document.createElement("td");
        tdQuitar.className = "col-icono";
        tdQuitar.innerHTML = '<i class="las la-trash-alt"></i>';
        tdQuitar.addEventListener("click", () => {
            _entrada.splice(i, 1);
            renderEntrada();
        });
        tr.appendChild(tdQuitar);
        tbody.appendChild(tr);
        piezas += item.cantidad;
    });

    const n = _entrada.length;
    $("resumenEntrada").textContent =
        `${n} ${n === 1 ? "producto" : "productos"} · ${piezas} ${piezas === 1 ? "pieza" : "piezas"}`;
    $("entradaVacia").hidden = n > 0;
    $("btnGuardar").disabled = n === 0;
}

async function limpiar() {
    if (_entrada.length && !await confirmar("¿Quitar todos los productos de esta entrada?")) return;
    _entrada = [];
    $("nota").value = "";
    $("proveedor").value = "";
    renderEntrada();
    $("codigo").focus();
}

async function guardar() {
    if (!_entrada.length) return;
    const btn = $("btnGuardar");
    btn.disabled = true;

    const items = _entrada.map(i => ({
        producto_id: i.producto.id,
        cantidad: i.cantidad,
        costo: i.costo
    }));
    const { data, error } = await _supabase.rpc("pos_registrar_entrada", {
        p_items: items,
        p_proveedor: $("proveedor").value ? Number($("proveedor").value) : null,
        p_nota: $("nota").value.trim() || null
    });

    if (error) {
        toast("No se pudo guardar la entrada: " + error.message, "error");
        btn.disabled = false;
        return;
    }

    toast(`Entrada guardada: ${data.productos} ${data.productos === 1 ? "producto" : "productos"}, ${data.piezas} piezas.`, "ok");
    _entrada = [];
    $("nota").value = "";
    $("proveedor").value = "";
    await cargarCatalogos();
    renderEntrada();
    await cargarHistorial();
    $("codigo").focus();
}

// ---------- Historial ----------

function _consultaMovimientos(desde, hasta) {
    const inicio = new Date(desde + "T00:00:00");
    const fin = new Date(hasta + "T00:00:00");
    fin.setDate(fin.getDate() + 1);
    let consulta = _supabase
        .from("pos_movimientos_inventario")
        .select("*")
        .gte("fecha", inicio.toISOString())
        .lt("fecha", fin.toISOString())
        .order("fecha", { ascending: false });
    if ($("movTipo").value) consulta = consulta.eq("tipo", $("movTipo").value);
    return consulta;
}

function _filtrarTexto(movs) {
    const q = $("movBuscar").value.trim().toLowerCase();
    return movs.filter(m => !q
        || m.codigo.toLowerCase().includes(q)
        || m.descripcion.toLowerCase().includes(q));
}

async function cargarHistorial() {
    const desde = $("movDesde").value;
    const hasta = $("movHasta").value;
    if (!desde || !hasta || desde > hasta) {
        toast("Revisa el rango de fechas.", "error");
        return;
    }
    const { data, error } = await _consultaMovimientos(desde, hasta).limit(500);
    if (error) {
        toast("No se pudo cargar el historial.", "error");
        return;
    }
    const movs = _filtrarTexto(data || []);

    const tbody = $("tbodyMovimientos");
    tbody.textContent = "";
    movs.forEach(m => {
        const tr = document.createElement("tr");
        _td(tr, _fmtFechaMov(m.fecha));
        _td(tr, m.descripcion).title = m.codigo;
        const tdTipo = _td(tr, "");
        const pill = document.createElement("span");
        pill.className = "mov-tipo mov-" + m.tipo;
        pill.textContent = TIPOS_MOV[m.tipo] || m.tipo;
        tdTipo.appendChild(pill);
        _td(tr, (m.cantidad > 0 ? "+" : "") + m.cantidad,
            "num " + (m.cantidad < 0 ? "mov-negativo" : "mov-positivo"));
        _td(tr, `${m.antes} → ${m.despues}`, "num");
        _td(tr, m.costo == null ? "—" : formatoMoneda(m.costo), "num");
        _td(tr, m.proveedor_id ? (_proveedores[m.proveedor_id] || "—") : "—");
        _td(tr, _usuarios[m.usuario_id] || "—");
        _td(tr, m.nota || "—", "mov-nota");
        tbody.appendChild(tr);
    });
    $("movVacio").hidden = movs.length > 0;
}

// ---------- Exportar a Excel (solo admin) ----------

async function exportarMovimientos() {
    const desde = $("movDesde").value;
    const hasta = $("movHasta").value;
    if (!desde || !hasta || desde > hasta) {
        toast("Revisa el rango de fechas.", "error");
        return;
    }
    const [todos, tiendas] = await Promise.all([
        traerTodo(() => _consultaMovimientos(desde, hasta)),
        nombresTiendas()
    ]);
    const movs = _filtrarTexto(todos);
    if (!movs.length) {
        toast("No hay movimientos con esos filtros.", "info");
        return;
    }
    const filas = movs.map(m => [
        ...(tiendas ? [tiendas[m.tienda_id] || ""] : []),
        fechaExcel(m.fecha), m.codigo, m.descripcion, TIPOS_MOV[m.tipo] || m.tipo,
        m.cantidad, m.antes, m.despues, m.costo == null ? "" : Number(m.costo),
        m.proveedor_id ? (_proveedores[m.proveedor_id] || "") : "",
        _usuarios[m.usuario_id] || "", m.nota || ""
    ]);
    await exportarExcel(`movimientos_${desde}_${hasta}.xlsx`, [{
        nombre: "Movimientos",
        columnas: [...(tiendas ? [{ titulo: "Tienda" }] : []), { titulo: "Fecha" }, { titulo: "Código" },
            { titulo: "Producto" }, { titulo: "Tipo" }, { titulo: "Cantidad" }, { titulo: "Antes" },
            { titulo: "Después" }, { titulo: "Costo", tipo: "dinero" }, { titulo: "Proveedor" },
            { titulo: "Usuario" }, { titulo: "Nota" }],
        filas
    }]);
}
