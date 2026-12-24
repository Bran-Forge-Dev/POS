document.addEventListener("DOMContentLoaded", async function () {
    const perfil = await getPerfil();
    if (!perfil) return;

    document.getElementById("saludo").textContent = `Hola, ${perfil.cuenta}`;
    const tienda = perfil.pos_tiendas ? perfil.pos_tiendas.nombre : "";
    document.getElementById("detalle").textContent = [tienda, perfil.rol].filter(Boolean).join(" · ");

    const esAdmin = perfil.rol === "admin" || perfil.rol === "superadmin";
    document.getElementById("accesoUsuarios").hidden = !esAdmin;
    document.getElementById("accesoTiendas").hidden = perfil.rol !== "superadmin";
});
