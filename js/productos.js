// Productos desde Supabase (tabla pos_productos)
let productos = [];
let puedeAjustar = false;   // ajustes de stock: solo admin y superadmin

const tablaBody = document.getElementById("tablaProductosBody");

function celda(texto, clase) {
    const td = document.createElement("td");
    td.textContent = texto;
    if (clase) td.className = clase;
    return td;
}

function celdaIcono(clase, onClick) {
    const td = document.createElement("td");
    td.className = "col-icono";
    const icono = document.createElement("i");
    icono.className = `las ${clase} icono-tabla`;
    td.addEventListener("click", onClick);
    td.appendChild(icono);
    return td;
}

// Precio de mayoreo y, si aplica solo, desde cuántas piezas
function celdaMayoreo(p) {
    if (!(Number(p.mayoreo) > 0)) return celda("—", "num");
    const td = celda("", "num");
    const valor = document.createElement("span");
    valor.textContent = formatoMoneda(p.mayoreo);
    if (p.mayoreo_desde) {
        const desde = document.createElement("small");
        desde.className = "mayoreo-desde";
        desde.textContent = `desde ${p.mayoreo_desde} pzas`;
        valor.appendChild(desde);
    }
    td.appendChild(valor);
    return td;
}

// Valida precio de mayoreo + piezas mínimas (vacío = solo con F4)
function validarMayoreo(mayoreo, desdeTexto) {
    const desde = String(desdeTexto ?? "").trim();
    if (!desde) return { ok: true, valor: null };
    const n = Number(desde);
    if (!Number.isInteger(n) || n < 2) {
        return { ok: false, msg: "\"Mayoreo desde\" debe ser un número entero de 2 piezas o más." };
    }
    if (!(Number(mayoreo) > 0)) {
        return { ok: false, msg: "Para aplicar mayoreo desde ciertas piezas, pon primero el precio de mayoreo." };
    }
    return { ok: true, valor: n };
}

/**
 * Renderiza la lista de productos en el HTML
 */
function renderizarProductos() {
    if (!tablaBody) {
        console.error("No se encontró el elemento con ID 'tablaProductosBody'");
        return;
    }
    tablaBody.innerHTML = "";

    productos.forEach((producto, index) => {
        const fila = document.createElement("tr");
        fila.appendChild(celda(producto.codigo));
        fila.appendChild(celda(producto.descripcion));
        fila.appendChild(celda(formatoMoneda(producto.costo), "num"));
        fila.appendChild(celda(formatoMoneda(producto.venta), "num"));
        fila.appendChild(celdaMayoreo(producto));
        const tdCantidad = celda(String(producto.cantidad), "num");
        // Stock bajo: en o por debajo del mínimo configurado
        if (Number(producto.minimo) > 0 && producto.cantidad <= producto.minimo) {
            tdCantidad.classList.add("stock-bajo");
            tdCantidad.title = `Stock bajo (mínimo ${producto.minimo})`;
        }
        fila.appendChild(tdCantidad);
        fila.appendChild(celdaIcono("la-trash-alt", () => eliminarProducto(index)));
        fila.appendChild(celdaIcono("la-edit", () => editarProducto(index)));
        if (puedeAjustar) fila.appendChild(celdaIcono("la-balance-scale", () => ajustarStock(index)));
        tablaBody.appendChild(fila);
    });
}

async function cargarProductos() {
    const { data, error } = await _supabase
        .from("pos_productos")
        .select("*")
        .order("codigo");

    if (error) {
        console.error("Error cargando productos:", error.message);
        toast("No se pudieron cargar los productos.", "error");
        return;
    }
    productos = data;
    renderizarProductos();
}

/**
 * Elimina un producto por su índice
 * @param {number} index - Posición del producto en el array
 */
async function eliminarProducto(index) {
    if (!await confirmar("¿Estás seguro de que deseas eliminar este producto?")) return;

    const { error } = await _supabase
        .from("pos_productos")
        .delete()
        .eq("id", productos[index].id);

    if (error) {
        toast("No se pudo eliminar: " + error.message, "error");
        return;
    }
    toast("Producto eliminado.", "ok");
    productos.splice(index, 1);
    renderizarProductos();
}

/**
 * Edita un producto por su índice
 * @param {number} index - Posición del producto en el array
 */
async function editarProducto(index) {
    const p = productos[index];
    const valores = await preguntarCampos("Editar producto", [
        { label: "Descripción", valor: p.descripcion },
        { label: "Precio costo", valor: p.costo },
        { label: "Precio venta", valor: p.venta },
        { label: "Precio mayoreo", valor: p.mayoreo },
        { label: "Mayoreo desde (piezas; vacío = solo con F4)", valor: p.mayoreo_desde ?? "", tipo: "number" }
    ]);
    if (!valores) return;

    const [descripcion, costo, venta, mayoreo, mayoreoDesde] = valores;
    const nums = [Number(costo), Number(venta), Number(mayoreo)];
    if (!descripcion.trim() || nums.some(isNaN)) {
        toast("Revisa los datos: los precios deben ser números.", "error");
        return;
    }
    const desde = validarMayoreo(nums[2], mayoreoDesde);
    if (!desde.ok) {
        toast(desde.msg, "error");
        return;
    }

    const cambios = {
        descripcion: descripcion.trim(),
        costo: nums[0],
        venta: nums[1],
        mayoreo: nums[2],
        mayoreo_desde: desde.valor
    };

    const { error } = await _supabase
        .from("pos_productos")
        .update(cambios)
        .eq("id", p.id);

    if (error) {
        toast("No se pudo actualizar: " + error.message, "error");
        return;
    }
    productos[index] = { ...p, ...cambios };
    renderizarProductos();
    toast("Producto actualizado.", "ok");
}

/**
 * Ajusta la existencia a la cantidad contada (queda en el historial)
 * @param {number} index - Posición del producto en el array
 */
async function ajustarStock(index) {
    const p = productos[index];
    const valores = await preguntarCampos(`Ajustar stock: ${p.descripcion}`, [
        { label: `Cantidad real (en sistema: ${p.cantidad})`, valor: p.cantidad, tipo: "number" },
        { label: "Motivo (conteo, merma, producto dañado…)", valor: "" }
    ]);
    if (!valores) return;

    const [cantidadTxt, motivo] = valores;
    const cantidad = Number(cantidadTxt);
    if (cantidadTxt.trim() === "" || !Number.isInteger(cantidad) || cantidad < 0) {
        toast("La cantidad debe ser un número entero de 0 o más.", "error");
        return;
    }
    if (motivo.trim().length < 3) {
        toast("Escribe el motivo del ajuste.", "error");
        return;
    }

    const { data, error } = await _supabase.rpc("pos_ajustar_stock", {
        p_producto: p.id,
        p_cantidad: cantidad,
        p_motivo: motivo.trim()
    });
    if (error) {
        toast("No se pudo ajustar: " + error.message, "error");
        return;
    }
    productos[index] = { ...p, cantidad };
    renderizarProductos();
    toast(`Stock ajustado (${data > 0 ? "+" : ""}${data}). Queda en el historial de Entradas.`, "ok");
}

// Inicializar al cargar la página
document.addEventListener("DOMContentLoaded", async () => {
    const perfil = await getPerfil();
    puedeAjustar = !!perfil && (perfil.rol === "admin" || perfil.rol === "superadmin");
    document.getElementById("thAjustar").hidden = !puedeAjustar;
    if (await puedeExportar()) {
        const boton = document.getElementById("btnExportar");
        boton.hidden = false;
        boton.addEventListener("click", () => conBotonOcupado(boton, exportarProductos));
    }
    await cargarProductos();
});

async function exportarProductos() {
    if (!productos.length) {
        toast("No hay productos para exportar.", "info");
        return;
    }
    const tiendas = await nombresTiendas();
    const filas = productos.map(p => [
        ...(tiendas ? [tiendas[p.tienda_id] || ""] : []),
        p.codigo, p.descripcion, Number(p.costo), Number(p.venta), Number(p.mayoreo),
        p.mayoreo_desde || "", p.cantidad, Number(p.minimo) || 0, Math.round(p.costo * p.cantidad * 100) / 100
    ]);
    await exportarExcel(`productos_${new Date().toLocaleDateString("en-CA")}.xlsx`, [{
        nombre: "Productos",
        columnas: [...(tiendas ? [{ titulo: "Tienda" }] : []), { titulo: "Código" }, { titulo: "Descripción" },
            { titulo: "Costo", tipo: "dinero" }, { titulo: "Precio venta", tipo: "dinero" },
            { titulo: "Precio mayoreo", tipo: "dinero" }, { titulo: "Mayoreo desde (pzas)" }, { titulo: "Existencia" }, { titulo: "Mínimo" },
            { titulo: "Valor en inventario (costo)", tipo: "dinero" }],
        filas
    }]);
}
