// ============================================================
// Barra lateral de navegación (NeoVenta)
// Se inserta en todas las pantallas internas. Marca la sección
// actual y muestra Usuarios/Tiendas según el rol del perfil.
// ============================================================

(function () {
    const SECCIONES = [
        { href: "menu.html", texto: "Resumen", icono: "la-home", roles: ["admin", "superadmin"] },
        { href: "PuntodeVenta.html", texto: "Punto de venta", icono: "la-cash-register" },
        { href: "ventas.html", texto: "Ventas y caja", icono: "la-receipt" },
        { href: "ventas.html#reportes", texto: "Reportes", icono: "la-chart-bar" },
        { href: "productos.html", texto: "Productos", icono: "la-box", tambien: ["AgregarProductos.html"] },
        { href: "entradas.html", texto: "Entradas", icono: "la-dolly" },
        { href: "proveedores.html", texto: "Proveedores", icono: "la-truck", tambien: ["agregar-proveedor.html"] },
        { href: "ControlUsuarios.html", texto: "Usuarios", icono: "la-user-friends", tambien: ["AgregarUsuarios.html"], roles: ["admin", "superadmin"] },
        { href: "tiendas.html", texto: "Tiendas", icono: "la-store-alt", roles: ["superadmin"] }
    ];

    function seccionActual() {
        const pagina = location.pathname.split("/").pop();
        const conHash = pagina + location.hash;
        const exacta = SECCIONES.find(s => s.href === conHash);
        if (exacta) return exacta;
        return SECCIONES.find(s => s.href === pagina || (s.tambien || []).includes(pagina));
    }

    function crearBarra() {
        const nav = document.createElement("nav");
        nav.className = "lateral";
        nav.setAttribute("aria-label", "Navegación principal");
        nav.innerHTML = `
            <div class="lateral-cabeza">
                <a href="menu.html" class="lateral-marca">NeoVenta</a>
                <button type="button" class="lateral-toggle" aria-label="Abrir menú" aria-expanded="false">
                    <i class="las la-bars"></i>
                </button>
            </div>
            <div class="lateral-cuerpo">
                <ul class="lateral-links"></ul>
                <div class="lateral-pie">
                    <div class="lateral-usuario">
                        <b id="navCuenta"></b>
                        <span id="navDetalle"></span>
                    </div>
                    <button type="button" class="lateral-accion" id="navClave"><i class="las la-key"></i>Cambiar contraseña</button>
                    <a class="lateral-accion" id="navSoporte" href="#" hidden><i class="las la-headset"></i>Soporte</a>
                    <a class="lateral-accion salir" id="navSalir" href="../index.html"><i class="las la-sign-out-alt"></i>Cerrar sesión</a>
                </div>
            </div>`;

        const lista = nav.querySelector(".lateral-links");
        SECCIONES.forEach(s => {
            const li = document.createElement("li");
            if (s.roles) {
                li.hidden = true;
                li.dataset.roles = s.roles.join(",");
            }
            const a = document.createElement("a");
            a.href = s.href;
            a.innerHTML = `<i class="las ${s.icono}"></i><span></span>`;
            a.querySelector("span").textContent = s.texto;
            li.appendChild(a);
            lista.appendChild(li);
        });
        marcarActual(nav);
        return nav;
    }

    function marcarActual(nav) {
        const actual = seccionActual();
        nav.querySelectorAll(".lateral-links a").forEach(a => {
            const activo = actual && a.getAttribute("href") === actual.href;
            a.classList.toggle("activo", activo);
            if (activo) a.setAttribute("aria-current", "page");
            else a.removeAttribute("aria-current");
        });
    }

    // Aviso de licencia: por vencer (solo admin), en gracia y vencida (todos)
    function avisoLicencia(lic, rol) {
        if (!lic || !lic.hasta) return null;
        const vence = fechaLicencia(lic.hasta);
        let texto;
        if (lic.estado === "por_vencer" && rol === "admin") {
            texto = lic.dias === 0
                ? "Tu licencia vence hoy."
                : `Tu licencia vence el ${vence} (${lic.dias === 1 ? "mañana" : "en " + lic.dias + " días"}).`;
        } else if (lic.estado === "gracia") {
            const [a, m, d] = lic.hasta.split("-").map(Number);
            const limite = new Date(a, m - 1, d + 3).toLocaleDateString("es-MX",
                { day: "2-digit", month: "2-digit", year: "numeric" });
            texto = `Tu licencia venció el ${vence}. Puedes seguir vendiendo hasta el ${limite}; después no se podrá vender ni abrir caja.`;
        } else if (lic.estado === "vencida") {
            texto = `La licencia venció el ${vence}. No se puede vender ni abrir caja hasta renovarla.`;
        } else {
            return null;
        }

        const aviso = document.createElement("div");
        aviso.className = "aviso-licencia" + (lic.estado === "por_vencer" ? "" : " grave");
        aviso.setAttribute("role", "status");
        const span = document.createElement("span");
        span.textContent = texto;
        aviso.appendChild(span);
        if (typeof SOPORTE_CORREO !== "undefined" && SOPORTE_CORREO) {
            const a = document.createElement("a");
            a.href = "mailto:" + SOPORTE_CORREO + "?subject="
                + encodeURIComponent("Renovar licencia NeoVenta");
            a.textContent = "Renovar con soporte";
            aviso.appendChild(a);
        }
        return aviso;
    }

    async function cambiarClave() {
        const valores = await preguntarCampos("Cambiar contraseña", [
            { label: "Nueva contraseña", tipo: "password" },
            { label: "Confirmar contraseña", tipo: "password" }
        ]);
        if (!valores) return;
        const [c1, c2] = valores;
        if (c1.length < 6) {
            toast("La contraseña debe tener mínimo 6 caracteres.", "error");
            return;
        }
        if (c1 !== c2) {
            toast("Las contraseñas no coinciden.", "error");
            return;
        }
        const { error } = await _supabase.auth.updateUser({ password: c1 });
        if (error) {
            toast("No se pudo cambiar: " + error.message, "error");
        } else {
            toast("Contraseña actualizada.", "ok");
        }
    }

    document.addEventListener("DOMContentLoaded", async function () {
        const nav = crearBarra();
        document.body.prepend(nav);
        document.body.classList.add("con-lateral");

        const toggle = nav.querySelector(".lateral-toggle");
        toggle.addEventListener("click", function () {
            const abierta = nav.classList.toggle("abierta");
            toggle.setAttribute("aria-expanded", String(abierta));
        });

        window.addEventListener("hashchange", () => marcarActual(nav));

        nav.querySelector("#navClave").addEventListener("click", cambiarClave);

        const soporte = nav.querySelector("#navSoporte");
        if (typeof SOPORTE_CORREO !== "undefined" && SOPORTE_CORREO) {
            soporte.href = "mailto:" + SOPORTE_CORREO
                + "?subject=" + encodeURIComponent("Soporte NeoVenta");
            soporte.hidden = false;
        }

        const salir = nav.querySelector("#navSalir");
        salir.addEventListener("click", async function (e) {
            e.preventDefault();
            if (await confirmar("¿Seguro que deseas cerrar sesión?")) {
                await cerrarSesion();
                window.location.href = salir.href;
            }
        });

        const perfil = await getPerfil();
        if (!perfil) return;
        nav.querySelector(".lateral-marca").href = paginaInicio(perfil);
        nav.querySelector("#navCuenta").textContent = perfil.cuenta;
        const tienda = perfil.pos_tiendas ? ` · ${perfil.pos_tiendas.nombre}` : "";
        nav.querySelector("#navDetalle").textContent = perfil.rol + tienda;
        nav.querySelectorAll("li[data-roles]").forEach(li => {
            li.hidden = !li.dataset.roles.split(",").includes(perfil.rol);
        });

        if (perfil.tienda_id) {
            const aviso = avisoLicencia(await getLicencia(), perfil.rol);
            if (aviso) nav.after(aviso);
        }
    });
})();
