document.addEventListener("DOMContentLoaded", async function () {
    // Si ya hay sesión activa, ir directo a la pantalla de su rol
    const sesion = await getSesion();
    if (sesion) {
        window.location.replace("html/" + paginaInicio(await getPerfil()));
        return;
    }

    const form = document.getElementById("formLogin");
    const usuarioInput = document.getElementById("usuario");
    const passwordInput = document.getElementById("password");
    const mensajeError = document.getElementById("mensajeError");
    const btnEntrar = document.getElementById("btnlogin");
    const btnVer = document.getElementById("verPassword");
    const avisoMayus = document.getElementById("avisoMayus");

    function mostrarError(texto) {
        mensajeError.textContent = texto;
        mensajeError.hidden = false;
    }

    btnVer.addEventListener("click", function () {
        const visible = passwordInput.type === "text";
        passwordInput.type = visible ? "password" : "text";
        btnVer.firstElementChild.className = visible ? "las la-eye" : "las la-eye-slash";
        const etiqueta = visible ? "Mostrar contraseña" : "Ocultar contraseña";
        btnVer.setAttribute("aria-label", etiqueta);
        btnVer.title = etiqueta;
        passwordInput.focus();
    });

    passwordInput.addEventListener("keyup", function (e) {
        if (e.getModifierState) avisoMayus.hidden = !e.getModifierState("CapsLock");
    });
    passwordInput.addEventListener("blur", function () {
        avisoMayus.hidden = true;
    });

    form.addEventListener("submit", async function (e) {
        e.preventDefault();

        const cuenta = usuarioInput.value.trim().toLowerCase();
        const clave = passwordInput.value;
        mensajeError.hidden = true;

        if (!cuenta || !clave) {
            mostrarError("Escribe tu usuario y tu contraseña.");
            (cuenta ? passwordInput : usuarioInput).focus();
            return;
        }

        btnEntrar.disabled = true;
        btnEntrar.textContent = "Entrando…";

        const { error } = await _supabase.auth.signInWithPassword({
            email: `${cuenta}@${DOMINIO_USUARIOS}`,
            password: clave
        });

        if (!error) {
            // El caché puede tener el perfil de otra cuenta previa
            limpiarPerfilCache();
            window.location.href = "html/" + paginaInicio(await getPerfil());
            return;
        }

        console.error("Error de login:", error.message);
        const sinConexion = !navigator.onLine || /fetch|network/i.test(error.message);
        mostrarError(sinConexion
            ? "No hay conexión con el servidor. Revisa el internet e inténtalo de nuevo."
            : "Usuario o contraseña incorrectos.");

        btnEntrar.disabled = false;
        btnEntrar.textContent = "Entrar";
        passwordInput.value = "";
        passwordInput.focus();
    });
});
