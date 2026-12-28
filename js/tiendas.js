// ===============================
// Tiendas (solo superadmin)
// Lista las tiendas del proyecto, da de alta una nueva con
// su usuario admin en un solo paso (Edge Function) y renueva
// la licencia de cada tienda (pos_renovar_licencia) y cambia su
// zona horaria.
// ===============================
document.addEventListener("DOMContentLoaded", async function () {
    await requerirSesion();

    const perfil = await getPerfil();
    if (!perfil || perfil.rol !== "superadmin") {
        window.location.href = "menu.html";
        return;
    }

    await cargarTiendas();
    document.getElementById("btnNuevaTienda")
        .addEventListener("click", nuevaTienda);
});

async function cargarTiendas() {
    const [{ data: tiendas, error: e1 }, { data: admins, error: e2 }] =
        await Promise.all([
            _supabase.from("pos_tiendas").select("*").order("created_at"),
            _supabase.from("pos_perfiles")
                .select("tienda_id, cuenta")
                .eq("rol", "admin")
        ]);

    if (e1 || e2) {
        toast("No se pudieron cargar las tiendas.", "error");
        return;
    }

    const adminPorTienda = {};
    (admins || []).forEach(a => {
        adminPorTienda[a.tienda_id] = adminPorTienda[a.tienda_id]
            ? adminPorTienda[a.tienda_id] + ", " + a.cuenta
            : a.cuenta;
    });

    const tbody = document.getElementById("tbodyTiendas");
    tbody.innerHTML = "";
    const conteo = { por_vencer: 0, gracia: 0, vencida: 0 };
    tiendas.forEach(t => {
        const estado = estadoLicencia(t.licencia_hasta, t.zona_horaria);
        if (estado in conteo) conteo[estado]++;

        const fila = document.createElement("tr");
        const celdas = [
            t.nombre,
            t.es_demo ? "Demo" : "Producción",
            adminPorTienda[t.id] || "—",
            PLANES[t.licencia_plan] || "—",
            t.licencia_hasta ? fechaLicencia(t.licencia_hasta) : "—"
        ];
        celdas.forEach(txt => {
            const td = document.createElement("td");
            td.textContent = txt;
            fila.appendChild(td);
        });

        const tdEstado = document.createElement("td");
        const etiqueta = document.createElement("span");
        etiqueta.className = "licencia licencia-" + estado;
        etiqueta.textContent = ESTADOS[estado];
        tdEstado.appendChild(etiqueta);
        fila.appendChild(tdEstado);

        const tdZona = document.createElement("td");
        const btnZona = document.createElement("button");
        btnZona.type = "button";
        btnZona.className = "btn-zona";
        btnZona.title = "Cambiar zona horaria";
        btnZona.innerHTML = '<i class="las la-clock"></i><span></span>';
        btnZona.querySelector("span").textContent = nombreZona(t.zona_horaria);
        btnZona.addEventListener("click", () => cambiarZona(t));
        tdZona.appendChild(btnZona);
        fila.appendChild(tdZona);

        const tdAlta = document.createElement("td");
        tdAlta.textContent = new Date(t.created_at).toLocaleDateString("es-MX");
        fila.appendChild(tdAlta);

        const tdAccion = document.createElement("td");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-renovar";
        btn.innerHTML = '<i class="las la-sync"></i>Renovar';
        btn.addEventListener("click", () => renovar(t));
        tdAccion.appendChild(btn);
        fila.appendChild(tdAccion);

        tbody.appendChild(fila);
    });

    const partes = [];
    if (conteo.por_vencer) partes.push(`${conteo.por_vencer} vence${conteo.por_vencer === 1 ? "" : "n"} esta semana`);
    if (conteo.gracia) partes.push(`${conteo.gracia} en días de gracia`);
    if (conteo.vencida) partes.push(`${conteo.vencida} vencida${conteo.vencida === 1 ? "" : "s"}`);
    const resumen = document.getElementById("resumenLicencias");
    resumen.textContent = partes.join(" · ");
    resumen.hidden = partes.length === 0;
}

// ---------- Licencias ----------
// Mismos cortes que pos_licencia_estado en la base: por vencer a 7 días
// o menos, 3 días de gracia después de vencer y luego vencida.
const PLANES = { prueba: "Prueba", mensual: "Mensual", anual: "Anual", cortesia: "Cortesía" };
const ESTADOS = {
    sin_vencimiento: "Sin vencimiento",
    activa: "Activa",
    por_vencer: "Por vencer",
    gracia: "En gracia",
    vencida: "Vencida"
};

// Mismas zonas que la restricción pos_tiendas_zona_horaria_check
const ZONAS = [
    ["America/Mexico_City", "Centro (CDMX, Guadalajara, Monterrey)"],
    ["America/Cancun", "Sureste (Quintana Roo)"],
    ["America/Mazatlan", "Pacífico (Sinaloa, Nayarit, BCS)"],
    ["America/Hermosillo", "Sonora"],
    ["America/Tijuana", "Noroeste (Baja California)"],
    ["America/Matamoros", "Frontera noreste (Matamoros, Reynosa, N. Laredo)"],
    ["America/Ciudad_Juarez", "Ciudad Juárez"]
];

function nombreZona(zona) {
    const z = ZONAS.find(([id]) => id === zona);
    return z ? z[1].replace(/ \(.*\)$/, "") : (zona || "Centro");
}

// La licencia se cuenta con el "hoy" de cada tienda
function estadoLicencia(hasta, zona) {
    if (!hasta) return "sin_vencimiento";
    const dias = Math.round((Date.parse(hasta) - Date.parse(hoyISO(zona || ZONA_DEFECTO))) / 86400000);
    if (dias > 7) return "activa";
    if (dias >= 0) return "por_vencer";
    if (dias >= -3) return "gracia";
    return "vencida";
}

async function renovar(t) {
    const vence = t.licencia_hasta ? fechaLicencia(t.licencia_hasta) : "sin vencimiento";
    const valores = await preguntarCampos(`Renovar: ${t.nombre}`, [
        {
            label: `Hoy vence: ${vence}`,
            opciones: [
                ["mensual", "+1 mes (mensual)"],
                ["anual", "+1 año (anual)"],
                ["fecha", "Fecha exacta"],
                ["cortesia", "Sin vencimiento (cortesía)"]
            ]
        },
        { label: "Fecha exacta (solo si la elegiste arriba)", tipo: "date" }
    ]);
    if (!valores) return;

    const [opcion, fecha] = valores;
    const params = { p_tienda: t.id };
    if (opcion === "mensual") Object.assign(params, { p_plan: "mensual", p_meses: 1 });
    else if (opcion === "anual") Object.assign(params, { p_plan: "anual", p_meses: 12 });
    else if (opcion === "cortesia") params.p_plan = "cortesia";
    else {
        if (!fecha) {
            toast("Elige la fecha exacta.", "error");
            return;
        }
        Object.assign(params, { p_plan: t.licencia_plan || "mensual", p_hasta: fecha });
    }

    const { data, error } = await _supabase.rpc("pos_renovar_licencia", params);
    if (error) {
        toast("No se pudo renovar: " + error.message, "error");
        return;
    }
    toast(data
        ? `"${t.nombre}" queda activa hasta el ${fechaLicencia(data)}.`
        : `"${t.nombre}" queda sin vencimiento.`, "ok");
    await cargarTiendas();
}

async function cambiarZona(t) {
    const valores = await preguntarCampos(`Zona horaria: ${t.nombre}`, [
        { label: "Zona de la tienda", opciones: ZONAS, valor: t.zona_horaria || ZONA_DEFECTO }
    ]);
    if (!valores || valores[0] === t.zona_horaria) return;

    const { error } = await _supabase.from("pos_tiendas")
        .update({ zona_horaria: valores[0] })
        .eq("id", t.id);
    if (error) {
        toast("No se pudo cambiar la zona: " + error.message, "error");
        return;
    }
    toast(`"${t.nombre}" ahora usa la hora de ${nombreZona(valores[0])}. Sus usuarios la verán al volver a entrar.`, "ok");
    await cargarTiendas();
}

// Alta: tienda + auth user + perfil admin en una sola llamada
async function nuevaTienda() {
    const valores = await preguntarCampos("Nueva tienda", [
        { label: "Nombre de la tienda" },
        { label: "Cuenta del admin" },
        { label: "Correo del dueño (contacto)" },
        { label: "Contraseña temporal", tipo: "password" }
    ]);
    if (!valores) return;

    const [nombre, cuenta, correo, clave] = valores.map(v => v.trim());
    if (!nombre || !/^[a-z0-9_]{3,30}$/.test(cuenta.toLowerCase()) || clave.length < 6
        || (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo))) {
        toast("Revisa los datos: cuenta con letras/números/_ (3-30), correo válido y clave mínimo 6.", "error");
        return;
    }

    const { error } = await _supabase.functions.invoke("superadmin-crear-tienda", {
        body: {
            nombre_tienda: nombre,
            cuenta: cuenta.toLowerCase(),
            correo: correo.toLowerCase(),
            clave
        }
    });

    if (error) {
        let detalle = error.message;
        try {
            const cuerpo = await error.context?.json();
            if (cuerpo?.error) detalle = cuerpo.error;
        } catch { /* respuesta sin cuerpo */ }
        toast("No se pudo crear: " + detalle, "error");
        return;
    }

    toast(`Tienda "${nombre}" lista con 30 días de prueba. El admin entra con la cuenta "${cuenta.toLowerCase()}".`, "ok");
    await cargarTiendas();
}
