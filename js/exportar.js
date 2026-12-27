// ============================================================
// Exportar a Excel (.xlsx). SheetJS se descarga solo al exportar.
// Solo admin y superadmin ven los botones de exportar.
// ============================================================

const _XLSX_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
let _xlsxCarga = null;

function _cargarXLSX() {
    if (window.XLSX) return Promise.resolve();
    if (!_xlsxCarga) {
        _xlsxCarga = new Promise((resolve, reject) => {
            const s = document.createElement("script");
            s.src = _XLSX_URL;
            s.onload = resolve;
            s.onerror = () => { _xlsxCarga = null; reject(new Error("sin conexión")); };
            document.head.appendChild(s);
        });
    }
    return _xlsxCarga;
}

async function puedeExportar() {
    const perfil = await getPerfil();
    return !!perfil && (perfil.rol === "admin" || perfil.rol === "superadmin");
}

// id -> nombre de tienda; solo para el superadmin (ve varias tiendas)
async function nombresTiendas() {
    const perfil = await getPerfil();
    if (!perfil || perfil.rol !== "superadmin") return null;
    const { data } = await _supabase.from("pos_tiendas").select("id, nombre");
    const mapa = {};
    (data || []).forEach(t => mapa[t.id] = t.nombre);
    return mapa;
}

// Supabase devuelve máximo 1000 filas por consulta: pide por páginas
async function traerTodo(crearConsulta) {
    const filas = [];
    const PAGINA = 1000;
    for (let desde = 0; ; desde += PAGINA) {
        const { data, error } = await crearConsulta().range(desde, desde + PAGINA - 1);
        if (error) throw error;
        filas.push(...data);
        if (data.length < PAGINA) return filas;
    }
}

function fechaExcel(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleString("es-MX", {
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit", hour12: false
    }).replace(",", "");
}

function _anchoColumna(titulo, filas, i) {
    let max = titulo.length;
    for (const f of filas) {
        const largo = String(f[i] ?? "").length;
        if (largo > max) max = largo;
    }
    return { wch: Math.min(max + 2, 50) };
}

/**
 * Descarga un archivo .xlsx
 * @param {string} archivo - Nombre del archivo, p. ej. "ventas_2026-12-01_2026-12-26.xlsx"
 * @param {Array} hojas - [{ nombre, columnas: [{ titulo, tipo: "dinero" | undefined }], filas: [[...]] }]
 */
async function exportarExcel(archivo, hojas) {
    try {
        await _cargarXLSX();
    } catch {
        toast("No se pudo cargar el exportador. Revisa tu conexión.", "error");
        return false;
    }

    const libro = XLSX.utils.book_new();
    hojas.forEach(h => {
        const hoja = XLSX.utils.aoa_to_sheet([h.columnas.map(c => c.titulo), ...h.filas]);
        hoja["!cols"] = h.columnas.map((c, i) => _anchoColumna(c.titulo, h.filas, i));
        if (h.filas.length) hoja["!autofilter"] = { ref: hoja["!ref"] };
        h.columnas.forEach((c, i) => {
            if (c.tipo !== "dinero") return;
            for (let r = 1; r <= h.filas.length; r++) {
                const celda = hoja[XLSX.utils.encode_cell({ r, c: i })];
                if (celda && celda.t === "n") celda.z = '"$"#,##0.00';
            }
        });
        XLSX.utils.book_append_sheet(libro, hoja, h.nombre.slice(0, 31));
    });
    XLSX.writeFile(libro, archivo);
    return true;
}

// Botón en estado "Exportando…" mientras se arma el archivo
async function conBotonOcupado(boton, tarea) {
    const html = boton.innerHTML;
    boton.disabled = true;
    boton.textContent = "Exportando…";
    try {
        await tarea();
    } catch (e) {
        toast("No se pudo exportar: " + (e.message || e), "error");
    } finally {
        boton.disabled = false;
        boton.innerHTML = html;
    }
}
