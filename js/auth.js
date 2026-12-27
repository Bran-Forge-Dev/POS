// ============================================================
// Autenticación y sesión — Supabase Auth (NeoVenta)
// El login usa email sintético: cuenta@neoventa.local
// El rol vive en pos_perfiles y se cachea en sessionStorage.
// ============================================================

const NEOV_PERFIL_KEY = "neov_perfil";
const DOMINIO_USUARIOS = "neoventa.local";

let _perfilCache = null;

// Sesión activa de Supabase Auth (null si no hay)
async function getSesion() {
    const { data: { session } } = await _supabase.auth.getSession();
    return session;
}

// Perfil del usuario (cuenta, rol...) cacheado por pestaña
async function getPerfil() {
    if (_perfilCache) return _perfilCache;

    const cached = sessionStorage.getItem(NEOV_PERFIL_KEY);
    if (cached) {
        _perfilCache = JSON.parse(cached);
        return _perfilCache;
    }

    const { data: { user } } = await _supabase.auth.getUser();
    if (!user) return null;

    // Trae también el nombre de la tienda (embed por FK tienda_id)
    const { data: perfil } = await _supabase
        .from("pos_perfiles")
        .select("*, pos_tiendas(nombre, zona_horaria)")
        .eq("id", user.id)
        .single();

    if (perfil) {
        _perfilCache = perfil;
        sessionStorage.setItem(NEOV_PERFIL_KEY, JSON.stringify(perfil));
    }
    return perfil;
}

// Llamar al inicio de cada página interna: rebota al login si no hay sesión
async function requerirSesion() {
    const sesion = await getSesion();
    if (!sesion) {
        window.location.replace("../index.html");
    }
}

// Para páginas restringidas por rol: rebota al menú si el rol
// no está entre los permitidos. requerirRol("admin", "superadmin")
async function requerirRol(...roles) {
    const perfil = await getPerfil();
    if (!perfil || !roles.includes(perfil.rol)) {
        window.location.replace("menu.html");
    }
}

// Pantalla de entrada según el rol: el cajero va directo a vender
function paginaInicio(perfil) {
    return perfil && perfil.rol === "cajero" ? "PuntodeVenta.html" : "menu.html";
}

// Licencia de la tienda del usuario: { plan, hasta, dias, estado }.
// null para superadmin. Se consulta una vez por página (no se cachea
// en sessionStorage para que el vencimiento se note el mismo día).
let _licenciaPromesa = null;
function getLicencia() {
    if (!_licenciaPromesa) {
        _licenciaPromesa = _supabase.rpc("pos_mi_licencia")
            .then(({ data, error }) => (error ? null : data));
    }
    return _licenciaPromesa;
}

// "2027-01-15" -> "15/01/2027" (fecha sin hora, no pasa por UTC)
function fechaLicencia(iso) {
    const [a, m, d] = iso.split("-");
    return `${d}/${m}/${a}`;
}

// ---------- Fechas en la zona horaria de la tienda ----------
// La base guarda UTC; las horas y el "hoy" se muestran en la zona de
// la tienda, no en la del equipo. El superadmin (sin tienda) usa la
// zona del equipo.
const ZONA_DEFECTO = "America/Mexico_City";

function zonaHoraria() {
    const perfil = _perfilCache || JSON.parse(sessionStorage.getItem(NEOV_PERFIL_KEY) || "null");
    if (!perfil || !perfil.tienda_id) return Intl.DateTimeFormat().resolvedOptions().timeZone;
    return (perfil.pos_tiendas && perfil.pos_tiendas.zona_horaria) || ZONA_DEFECTO;
}

// fechaHora(iso, { hour: "2-digit", minute: "2-digit" }) en la zona de la tienda
function fechaHora(iso, opciones, zona) {
    return new Date(iso ?? Date.now()).toLocaleString("es-MX",
        { ...opciones, timeZone: zona || zonaHoraria() });
}

// Hoy como "AAAA-MM-DD" en la zona de la tienda (o la indicada)
function hoyISO(zona) {
    return new Date().toLocaleDateString("en-CA", { timeZone: zona || zonaHoraria() });
}

// "AAAA-MM-DD" + n días (sin pasar por la zona del equipo)
function sumarDias(fecha, n) {
    const [a, m, d] = fecha.split("-").map(Number);
    return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

// Diferencia en ms entre la hora local de la zona y UTC en ese instante
function _desfaseZona(ms, zona) {
    const p = {};
    new Intl.DateTimeFormat("en-US", {
        timeZone: zona, hourCycle: "h23", year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    }).formatToParts(new Date(ms)).forEach(x => p[x.type] = Number(x.value));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

// Inicio del día "AAAA-MM-DD" en la zona de la tienda, como ISO UTC
// para filtrar columnas timestamptz (.gte("fecha", inicioDia(hoyISO())))
function inicioDia(fecha, zona) {
    zona = zona || zonaHoraria();
    const [a, m, d] = fecha.split("-").map(Number);
    const base = Date.UTC(a, m - 1, d);
    const t = base - _desfaseZona(base, zona);
    return new Date(base - _desfaseZona(t, zona)).toISOString();
}

// Limpia el perfil cacheado (al cerrar sesión o al entrar con
// otra cuenta: el caché de la anterior no debe seguir sirviendo)
function limpiarPerfilCache() {
    _perfilCache = null;
    sessionStorage.removeItem(NEOV_PERFIL_KEY);
}

async function cerrarSesion() {
    await _supabase.auth.signOut();
    limpiarPerfilCache();
}
