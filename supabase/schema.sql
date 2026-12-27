-- ============================================================
-- NeoVenta POS — Esquema multi-tienda (Supabase)
-- Ejecutar completo en: SQL Editor del proyecto en supabase.com
--
-- Multi-tenancy: cada usuario pertenece a una tienda y solo ve
-- sus datos. El RLS hace la separación, no el cliente.
-- 'superadmin' opera entre tiendas (tienda_id null).
--
-- Prefijo pos_ para coexistir con otras apps del mismo proyecto
-- (p. ej. inv_* de inventario).
-- ============================================================

-- ---------- TABLAS ----------

-- Una tienda = un tenant. es_demo marca la tienda del demo público.
create table if not exists pos_tiendas (
    id uuid primary key default gen_random_uuid(),
    nombre text not null,
    es_demo boolean not null default false,
    created_at timestamptz not null default now(),
    -- Licencia: pagada hasta este día (null = sin vencimiento).
    -- Tiendas nuevas empiezan con 15 días de prueba.
    licencia_hasta date default ((now() at time zone 'America/Mexico_City')::date + 15),
    licencia_plan text default 'prueba'
        check (licencia_plan in ('prueba', 'mensual', 'anual', 'cortesia')),
    -- Zona horaria de la tienda: fechas de reportes y licencia
    zona_horaria text not null default 'America/Mexico_City'
        constraint pos_tiendas_zona_horaria_check
        check (zona_horaria in (
            'America/Mexico_City', 'America/Cancun', 'America/Mazatlan',
            'America/Hermosillo', 'America/Tijuana', 'America/Matamoros',
            'America/Ciudad_Juarez'))
);

-- Perfil de usuario ligado a auth.users (cuenta + rol + tienda).
-- cuenta es única GLOBAL (es el login: cuenta@neoventa.local).
-- superadmin es el único rol sin tienda (opera entre tiendas).
create table if not exists pos_perfiles (
    id uuid primary key references auth.users(id) on delete cascade,
    tienda_id uuid references pos_tiendas(id),
    cuenta text not null unique,
    rol text not null default 'cajero' check (rol in ('admin', 'cajero', 'superadmin')),
    telefono text default '',
    correo text default '',
    fecha_nacimiento date,
    -- false = usuario desactivado (con historial: no se puede
    -- borrar auth.users porque ventas/cortes lo referencian)
    activo boolean not null default true,
    created_at timestamptz not null default now(),
    check (tienda_id is not null or rol = 'superadmin')
);

create table if not exists pos_productos (
    id bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    codigo text not null,
    descripcion text not null,
    costo numeric(10,2) not null default 0 check (costo >= 0),
    venta numeric(10,2) not null default 0 check (venta >= 0),
    mayoreo numeric(10,2) not null default 0 check (mayoreo >= 0),
    -- piezas desde las que se cobra mayoreo solo; null = solo con F4
    mayoreo_desde integer check (mayoreo_desde is null or mayoreo_desde >= 2),
    cantidad integer not null default 0 check (cantidad >= 0),
    minimo integer not null default 0,
    created_at timestamptz not null default now(),
    -- el código se repite entre tiendas, único solo dentro de cada una
    unique (tienda_id, codigo)
);

create table if not exists pos_proveedores (
    id bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    codigo text not null,
    nombre text not null,
    razon text default '',
    telefono text default '',
    direccion text default '',
    correo text default '',
    created_at timestamptz not null default now(),
    unique (tienda_id, codigo)
);

-- Corte de caja: apertura con fondo, cierre con arqueo
-- (esperado vs contado -> faltante/sobrante)
create table if not exists pos_cortes (
    id bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    cajero_id uuid not null references auth.users(id),  -- quien abrió
    abierto_en timestamptz not null default now(),
    cerrado_en timestamptz,
    fondo_inicial numeric(10,2) not null default 0 check (fondo_inicial >= 0),
    total_ventas numeric(12,2),
    num_ventas integer,
    ventas_efectivo numeric(12,2),     -- efectivo neto (recibido - cambio)
    ventas_tarjeta numeric(12,2),
    ventas_transferencia numeric(12,2),
    devoluciones numeric(12,2),           -- reembolsos hechos en este corte
    efectivo_esperado numeric(12,2),   -- fondo + ventas en efectivo
    efectivo_contado numeric(12,2),    -- lo contado físicamente
    diferencia numeric(12,2),          -- contado - esperado (- faltante / + sobrante)
    estado text not null default 'abierto' check (estado in ('abierto', 'cerrado'))
);

-- Una sola caja abierta por tienda a la vez
create unique index if not exists pos_cortes_una_abierta
    on pos_cortes (tienda_id) where estado = 'abierto';

-- Encabezado de venta; el folio ES la llave primaria (global,
-- no reinicia por tienda — para folios por tienda haría falta
-- una secuencia por tenant, overkill por ahora)
create table if not exists pos_ventas (
    folio bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    cajero_id uuid not null references auth.users(id),
    corte_id bigint references pos_cortes(id),  -- corte vigente al vender
    fecha timestamptz not null default now(),
    total numeric(12,2) not null check (total >= 0),
    pago numeric(12,2) not null check (pago >= 0),
    cambio numeric(12,2) not null check (cambio >= 0),
    -- desglose del pago (pago = suma de los tres; el cambio sale del efectivo)
    pago_efectivo numeric(12,2) not null default 0 check (pago_efectivo >= 0),
    pago_tarjeta numeric(12,2) not null default 0 check (pago_tarjeta >= 0),
    pago_transferencia numeric(12,2) not null default 0 check (pago_transferencia >= 0),
    referencia_pago text,
    devuelto numeric(12,2) not null default 0,   -- suma de devoluciones parciales
    -- cancelación: la venta no se borra, queda el audit trail
    cancelada boolean not null default false,
    cancelada_en timestamptz,
    cancelada_por uuid references auth.users(id),
    cancelada_motivo text
);

-- Detalle: copia codigo/descripcion/precio para conservar
-- el histórico aunque el producto cambie o se borre después.
-- Su tienda se hereda de la venta padre (join en las políticas).
create table if not exists pos_detalle_venta (
    id bigint generated always as identity primary key,
    venta_id bigint not null references pos_ventas(folio) on delete cascade,
    producto_id bigint references pos_productos(id) on delete set null,
    codigo text not null,
    descripcion text not null,
    precio numeric(10,2) not null,
    cantidad integer not null check (cantidad > 0),
    devuelto integer not null default 0,  -- piezas ya devueltas
    mayoreo boolean not null default false  -- se cobró a precio de mayoreo
);

-- ---------- FUNCIONES DE ROL / TENANT ----------

-- security definer evita recursión con las políticas de perfiles

-- Tienda del usuario autenticado (null si es superadmin)
create or replace function pos_mi_tienda()
returns uuid
language sql stable security definer
set search_path = public
as $$
    select tienda_id from pos_perfiles
    where id = auth.uid() and activo
$$;

create or replace function pos_es_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
    select exists (
        select 1 from pos_perfiles
        where id = auth.uid() and rol = 'admin' and activo
    );
$$;

create or replace function pos_es_superadmin()
returns boolean
language sql stable security definer
set search_path = public
as $$
    select exists (
        select 1 from pos_perfiles
        where id = auth.uid() and rol = 'superadmin' and activo
    );
$$;

-- ¿Es usuario del POS? En proyecto compartido, "authenticated"
-- no basta: también entrarían los usuarios de la app inv_*.
create or replace function pos_tiene_perfil()
returns boolean
language sql stable security definer
set search_path = public
as $$
    select exists (
        select 1 from pos_perfiles
        where id = auth.uid() and activo
    );
$$;

-- Los inserts del cliente no mandan tienda_id: la columna la
-- llena sola con la tienda del usuario autenticado.
alter table pos_perfiles    alter column tienda_id set default pos_mi_tienda();
alter table pos_productos   alter column tienda_id set default pos_mi_tienda();
alter table pos_proveedores alter column tienda_id set default pos_mi_tienda();
alter table pos_ventas      alter column tienda_id set default pos_mi_tienda();

create index if not exists idx_pos_productos_tienda on pos_productos(tienda_id);
create index if not exists idx_pos_proveedores_tienda on pos_proveedores(tienda_id);
create index if not exists idx_pos_ventas_tienda_fecha on pos_ventas(tienda_id, fecha);
create index if not exists idx_pos_ventas_corte on pos_ventas(corte_id);
create index if not exists idx_pos_cortes_tienda on pos_cortes(tienda_id);
create index if not exists idx_pos_perfiles_tienda on pos_perfiles(tienda_id);

-- ---------- CORTE DE CAJA (RPC) ----------

-- Abrir caja: una sola abierta por tienda (índice lo garantiza)
create or replace function pos_abrir_corte(p_fondo numeric)
returns bigint
language plpgsql security definer
set search_path = public
as $$
declare
    v_tienda uuid;
    v_id bigint;
begin
    v_tienda := pos_mi_tienda();  -- null si no tiene perfil o está desactivado
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
    end if;
    if exists (select 1 from pos_cortes where tienda_id = v_tienda and estado = 'abierto') then
        raise exception 'Ya hay un corte abierto en esta tienda';
    end if;

    insert into pos_cortes (tienda_id, cajero_id, fondo_inicial)
    values (v_tienda, auth.uid(), p_fondo)
    returning id into v_id;

    return v_id;
end;
$$;

-- Cerrar caja: arqueo en una transacción, devuelve el corte como json
create or replace function pos_cerrar_corte(p_contado numeric)
returns json
language plpgsql security definer
set search_path = public
as $$
declare
    v_tienda uuid;
    v_corte pos_cortes;
    v_total numeric;
    v_num int;
    v_efectivo numeric;
    v_tarjeta numeric;
    v_transferencia numeric;
    v_dev numeric;
    v_dev_efectivo numeric;
    v_dev_tarjeta numeric;
    v_dev_transferencia numeric;
begin
    v_tienda := pos_mi_tienda();  -- null si no tiene perfil o está desactivado
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
    end if;

    select * into v_corte
    from pos_cortes
    where tienda_id = v_tienda and estado = 'abierto'
    for update;

    if not found then
        raise exception 'No hay corte abierto en esta tienda';
    end if;

    select coalesce(sum(total), 0), count(*),
           coalesce(sum(pago_efectivo - cambio), 0),
           coalesce(sum(pago_tarjeta), 0),
           coalesce(sum(pago_transferencia), 0)
    into v_total, v_num, v_efectivo, v_tarjeta, v_transferencia
    from pos_ventas
    where corte_id = v_corte.id
      and tienda_id = v_tienda
      and not cancelada;

    select coalesce(sum(total), 0),
           coalesce(sum(total) filter (where forma = 'efectivo'), 0),
           coalesce(sum(total) filter (where forma = 'tarjeta'), 0),
           coalesce(sum(total) filter (where forma = 'transferencia'), 0)
    into v_dev, v_dev_efectivo, v_dev_tarjeta, v_dev_transferencia
    from pos_devoluciones
    where corte_id = v_corte.id;

    update pos_cortes set
        estado            = 'cerrado',
        cerrado_en        = now(),
        total_ventas      = v_total - v_dev,
        num_ventas        = v_num,
        ventas_efectivo   = v_efectivo - v_dev_efectivo,
        ventas_tarjeta    = v_tarjeta - v_dev_tarjeta,
        ventas_transferencia = v_transferencia - v_dev_transferencia,
        devoluciones      = v_dev,
        efectivo_esperado = fondo_inicial + v_efectivo - v_dev_efectivo,
        efectivo_contado  = p_contado,
        diferencia        = p_contado - (fondo_inicial + v_efectivo - v_dev_efectivo)
    where id = v_corte.id
    returning * into v_corte;

    return row_to_json(v_corte);
end;
$$;

-- ---------- VENTA ATÓMICA (RPC) ----------

-- Registra la venta + detalle + descuento de inventario en UNA
-- transacción, limitada a la tienda del cajero. El cajero no
-- tiene permiso directo de UPDATE en productos, así que esta
-- función corre como definer.
drop function if exists pos_registrar_venta(jsonb, numeric);
-- p_pago = efectivo recibido; tarjeta y transferencia no dan cambio
create or replace function pos_registrar_venta(
    p_items jsonb,
    p_pago numeric,
    p_tarjeta numeric default 0,
    p_transferencia numeric default 0,
    p_referencia text default null
)
returns bigint
language plpgsql security definer
set search_path = public
as $$
declare
    v_folio bigint;
    v_tienda uuid;
    v_corte bigint;
    v_precio numeric;
    v_total numeric := 0;
    item jsonb;
    prod record;
    v_efectivo numeric;
    v_tarjeta numeric;
    v_transferencia numeric;
    v_pagado numeric;
    v_cant integer;
    v_pide_mayoreo boolean;
    v_mayoreo boolean;
begin
    v_tienda := pos_mi_tienda();  -- null si no tiene perfil o está desactivado
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
    end if;

    -- Corte abierto obligatorio: sin caja abierta no se vende
    select id into v_corte
    from pos_cortes
    where tienda_id = v_tienda and estado = 'abierto';

    if v_corte is null then
        raise exception 'La caja está cerrada. Abre un corte en la sección Ventas antes de cobrar.';
    end if;

    -- Validar existencia y calcular total en el servidor,
    -- solo contra productos de la propia tienda
    -- (nunca confiar en el total que manda el cliente)
    for item in select * from jsonb_array_elements(p_items) loop
        select * into prod
        from pos_productos
        where id = (item->>'producto_id')::bigint
          and tienda_id = v_tienda
        for update;

        if not found then
            raise exception 'Producto % no existe en esta tienda', item->>'producto_id';
        end if;
        v_cant := (item->>'cantidad')::int;
        if v_cant is null or v_cant <= 0 then
            raise exception 'Cantidad inválida para %', prod.descripcion;
        end if;
        if prod.cantidad < v_cant then
            raise exception 'Sin existencia suficiente para % (disponible: %)',
                prod.descripcion, prod.cantidad;
        end if;

        -- El servidor decide el precio. Mayoreo: pedido con F4 o
        -- automático al llegar a mayoreo_desde; nunca sin precio.
        v_pide_mayoreo := coalesce((item->>'es_mayoreo')::boolean, false);
        if v_pide_mayoreo and prod.mayoreo <= 0 then
            raise exception '% no tiene precio de mayoreo', prod.descripcion;
        end if;
        v_mayoreo := prod.mayoreo > 0 and (v_pide_mayoreo
                     or (prod.mayoreo_desde is not null and v_cant >= prod.mayoreo_desde));
        v_precio := case when v_mayoreo then prod.mayoreo else prod.venta end;
        v_total := v_total + v_precio * v_cant;
    end loop;

    v_efectivo := coalesce(p_pago, 0);
    v_tarjeta := coalesce(p_tarjeta, 0);
    v_transferencia := coalesce(p_transferencia, 0);
    if v_efectivo < 0 or v_tarjeta < 0 or v_transferencia < 0 then
        raise exception 'Los montos de pago no pueden ser negativos';
    end if;
    if v_tarjeta + v_transferencia > v_total then
        raise exception 'Tarjeta y transferencia no pueden pasar del total';
    end if;
    v_pagado := v_efectivo + v_tarjeta + v_transferencia;
    if v_pagado < v_total then
        raise exception 'Pago insuficiente: faltan %', (v_total - v_pagado);
    end if;

    insert into pos_ventas (cajero_id, tienda_id, corte_id, total, pago, cambio,
                            pago_efectivo, pago_tarjeta, pago_transferencia, referencia_pago)
    values (auth.uid(), v_tienda, v_corte, v_total, v_pagado, v_pagado - v_total,
            v_efectivo, v_tarjeta, v_transferencia,
            nullif(left(btrim(coalesce(p_referencia, '')), 60), ''))
    returning folio into v_folio;

    for item in select * from jsonb_array_elements(p_items) loop
        v_cant := (item->>'cantidad')::int;
        update pos_productos
        set cantidad = cantidad - v_cant
        where id = (item->>'producto_id')::bigint
          and tienda_id = v_tienda
        returning * into prod;

        v_mayoreo := prod.mayoreo > 0 and (coalesce((item->>'es_mayoreo')::boolean, false)
                     or (prod.mayoreo_desde is not null and v_cant >= prod.mayoreo_desde));
        insert into pos_detalle_venta (venta_id, producto_id, codigo, descripcion, precio, cantidad, mayoreo)
        values (v_folio, prod.id, prod.codigo, prod.descripcion,
                case when v_mayoreo then prod.mayoreo else prod.venta end, v_cant, v_mayoreo);
    end loop;

    return v_folio;
end;
$$;

-- Cancelar venta: la marca (sin borrarla) y regresa el stock
-- en una transacción. admin cancela cualquiera de su tienda;
-- el cajero solo las suyas mientras su corte siga abierto.
drop function if exists pos_cancelar_venta(bigint);
create or replace function pos_cancelar_venta(p_folio bigint, p_motivo text default null)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
    v_tienda uuid;
    v_venta pos_ventas;
    v_motivo text := left(btrim(coalesce(p_motivo, '')), 200);
begin
    v_tienda := pos_mi_tienda();  -- null si no tiene perfil o está desactivado
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
    end if;
    if length(v_motivo) < 3 then
        raise exception 'Escribe el motivo de la cancelación';
    end if;

    select * into v_venta
    from pos_ventas
    where folio = p_folio and tienda_id = v_tienda
    for update;

    if not found then
        raise exception 'La venta no existe en esta tienda';
    end if;
    if v_venta.cancelada then
        raise exception 'La venta ya está cancelada';
    end if;
    if v_venta.devuelto > 0 then
        raise exception 'La venta tiene devoluciones; devuelve el resto de los productos en lugar de cancelarla';
    end if;

    if not pos_es_admin() then
        if v_venta.cajero_id <> auth.uid() then
            raise exception 'Solo un admin puede cancelar ventas de otros';
        end if;
        if v_venta.corte_id is null or not exists (
            select 1 from pos_cortes
            where id = v_venta.corte_id and estado = 'abierto'
        ) then
            raise exception 'El corte ya está cerrado; pide a un admin cancelarla';
        end if;
    end if;

    update pos_ventas set
        cancelada      = true,
        cancelada_en   = now(),
        cancelada_por  = auth.uid(),
        cancelada_motivo = v_motivo
    where folio = p_folio;

    update pos_productos p
    set cantidad = p.cantidad + d.cantidad
    from pos_detalle_venta d
    where d.venta_id = p_folio
      and p.id = d.producto_id
      and p.tienda_id = v_tienda;

    return true;
end;
$$;

revoke all on function pos_registrar_venta(jsonb, numeric, numeric, numeric, text) from public;
grant execute on function pos_registrar_venta(jsonb, numeric, numeric, numeric, text) to authenticated;
revoke all on function pos_abrir_corte(numeric) from public;
revoke all on function pos_cerrar_corte(numeric) from public;
grant execute on function pos_abrir_corte(numeric) to authenticated;
grant execute on function pos_cerrar_corte(numeric) to authenticated;
revoke all on function pos_cancelar_venta(bigint, text) from public;
grant execute on function pos_cancelar_venta(bigint, text) to authenticated;

-- ---------- REPORTES (RPC) ----------

-- Top productos por rango de fechas. El cajero ve solo lo suyo,
-- el admin toda su tienda y el superadmin todas las tiendas.
-- Cada venta cuenta en el día de su tienda (zona_horaria; la base guarda UTC).
create or replace function pos_top_productos(p_desde date, p_hasta date, p_limite int default 20)
returns table(codigo text, descripcion text, unidades bigint, importe numeric)
language sql stable security definer
set search_path = public
as $$
    select d.codigo,
           d.descripcion,
           sum(d.cantidad - d.devuelto)::bigint as unidades,
           sum(d.precio * (d.cantidad - d.devuelto)) as importe
    from pos_detalle_venta d
    join pos_ventas v on v.folio = d.venta_id
    join pos_tiendas t on t.id = v.tienda_id
    where not v.cancelada
      and (v.fecha at time zone t.zona_horaria)::date between p_desde and p_hasta
      and (
            pos_es_superadmin()
         or (v.tienda_id = pos_mi_tienda()
             and (pos_es_admin() or v.cajero_id = auth.uid()))
      )
    group by d.codigo, d.descripcion
    having sum(d.cantidad - d.devuelto) > 0
    order by unidades desc
    limit p_limite;
$$;

revoke all on function pos_top_productos(date, date, int) from public;
grant execute on function pos_top_productos(date, date, int) to authenticated;

-- ---------- LICENCIAS ----------

-- Fecha de hoy en la zona de la tienda (centro si no hay tienda)
create or replace function pos_hoy(p_tienda uuid)
returns date
language sql stable security definer
set search_path = public
as $$
    select (now() at time zone coalesce(
        (select zona_horaria from pos_tiendas where id = p_tienda),
        'America/Mexico_City'))::date
$$;

-- Estado de una licencia según su fecha y el día de hoy de la tienda
create or replace function pos_licencia_estado(p_hasta date, p_tienda uuid)
returns text
language sql stable
set search_path = public
as $$
    select case
        when p_hasta is null then 'sin_vencimiento'
        when p_hasta - pos_hoy(p_tienda) > 7 then 'activa'
        when p_hasta - pos_hoy(p_tienda) >= 0 then 'por_vencer'
        when p_hasta - pos_hoy(p_tienda) >= -3 then 'gracia'
        else 'vencida'
    end
$$;

-- Licencia de la tienda del usuario (null para superadmin)
create or replace function pos_mi_licencia()
returns json
language sql stable security definer
set search_path = public
as $$
    select json_build_object(
        'plan', licencia_plan,
        'hasta', licencia_hasta,
        'dias', licencia_hasta - pos_hoy(id),
        'estado', pos_licencia_estado(licencia_hasta, id)
    )
    from pos_tiendas
    where id = pos_mi_tienda()
$$;

-- Renovar: p_meses suma desde el vencimiento (o desde hoy si ya
-- venció); p_hasta pone una fecha exacta. Cortesía sin fecha = sin vencimiento.
create or replace function pos_renovar_licencia(
    p_tienda uuid,
    p_plan text,
    p_meses int default null,
    p_hasta date default null
)
returns date
language plpgsql security definer
set search_path = public
as $$
declare
    v_hoy date := pos_hoy(p_tienda);
    v_actual date;
    v_nueva date;
begin
    if not pos_es_superadmin() then
        raise exception 'Solo el superadmin puede renovar licencias';
    end if;
    if p_plan not in ('prueba', 'mensual', 'anual', 'cortesia') then
        raise exception 'Plan no válido';
    end if;

    select licencia_hasta into v_actual
    from pos_tiendas where id = p_tienda
    for update;
    if not found then
        raise exception 'La tienda no existe';
    end if;

    if p_hasta is not null then
        if p_hasta < v_hoy then
            raise exception 'La fecha no puede ser anterior a hoy';
        end if;
        v_nueva := p_hasta;
    elsif p_meses is not null then
        if p_meses < 1 or p_meses > 36 then
            raise exception 'Meses no válidos';
        end if;
        v_nueva := (greatest(coalesce(v_actual, v_hoy), v_hoy)
                    + make_interval(months => p_meses))::date;
    elsif p_plan = 'cortesia' then
        v_nueva := null;
    else
        raise exception 'Indica los meses o la fecha';
    end if;

    update pos_tiendas
    set licencia_hasta = v_nueva, licencia_plan = p_plan
    where id = p_tienda;

    return v_nueva;
end;
$$;

-- Bloqueo en la base: con licencia vencida no se vende ni se abre caja.
-- Aplica también dentro de pos_registrar_venta / pos_abrir_corte.
create or replace function pos_validar_licencia()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
    v_hasta date;
begin
    select licencia_hasta into v_hasta
    from pos_tiendas where id = new.tienda_id;

    if pos_licencia_estado(v_hasta, new.tienda_id) = 'vencida' then
        raise exception 'La licencia de esta tienda venció el %. Contacta a soporte para renovarla.',
            to_char(v_hasta, 'DD/MM/YYYY');
    end if;
    return new;
end;
$$;

drop trigger if exists pos_ventas_licencia on pos_ventas;
create trigger pos_ventas_licencia
    before insert on pos_ventas
    for each row execute function pos_validar_licencia();

drop trigger if exists pos_cortes_licencia on pos_cortes;
create trigger pos_cortes_licencia
    before insert on pos_cortes
    for each row execute function pos_validar_licencia();

revoke all on function pos_hoy(uuid) from public;
grant execute on function pos_hoy(uuid) to authenticated;
revoke all on function pos_mi_licencia() from public;
grant execute on function pos_mi_licencia() to authenticated;
revoke all on function pos_renovar_licencia(uuid, text, int, date) from public;
grant execute on function pos_renovar_licencia(uuid, text, int, date) to authenticated;
revoke all on function pos_validar_licencia() from public;

-- ---------- INVENTARIO: ENTRADAS Y AJUSTES ----------

create table if not exists pos_movimientos_inventario (
    id bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    producto_id bigint references pos_productos(id) on delete set null,
    codigo text not null,
    descripcion text not null,
    tipo text not null check (tipo in ('alta', 'entrada', 'ajuste', 'devolucion')),
    cantidad integer not null,
    antes integer not null,
    despues integer not null,
    costo numeric(10,2),
    proveedor_id bigint references pos_proveedores(id) on delete set null,
    nota text,
    usuario_id uuid references auth.users(id),
    fecha timestamptz not null default now()
);

create index if not exists idx_pos_movimientos_tienda_fecha
    on pos_movimientos_inventario(tienda_id, fecha desc);
create index if not exists idx_pos_movimientos_producto
    on pos_movimientos_inventario(producto_id);

alter table pos_movimientos_inventario enable row level security;

-- Toda la tienda ve su historial; solo se escribe por las funciones
drop policy if exists "movimientos_lectura" on pos_movimientos_inventario;
create policy "movimientos_lectura" on pos_movimientos_inventario
    for select to authenticated
    using (tienda_id = pos_mi_tienda() or pos_es_superadmin());

-- La cantidad no se cambia con un UPDATE directo desde la app.
-- Las funciones security definer (ventas, cancelaciones, entradas
-- y ajustes) corren como su dueño y sí pueden.
create or replace function pos_proteger_cantidad()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    if new.cantidad is distinct from old.cantidad
       and current_user in ('authenticated', 'anon') then
        raise exception 'La cantidad solo cambia con entradas, ajustes o ventas';
    end if;
    return new;
end;
$$;

drop trigger if exists pos_productos_cantidad on pos_productos;
create trigger pos_productos_cantidad
    before update on pos_productos
    for each row execute function pos_proteger_cantidad();

-- Alta de producto con existencia inicial: queda como primer movimiento
create or replace function pos_registrar_alta()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
    if new.cantidad > 0 then
        insert into pos_movimientos_inventario
            (tienda_id, producto_id, codigo, descripcion, tipo, cantidad,
             antes, despues, costo, nota, usuario_id)
        values (new.tienda_id, new.id, new.codigo, new.descripcion, 'alta', new.cantidad,
                0, new.cantidad, new.costo, 'Alta del producto', auth.uid());
    end if;
    return new;
end;
$$;

drop trigger if exists pos_productos_alta on pos_productos;
create trigger pos_productos_alta
    after insert on pos_productos
    for each row execute function pos_registrar_alta();

-- Entrada de mercancía: varios productos en una transacción.
-- p_items: [{ "producto_id": 1, "cantidad": 12, "costo": 12.50 }]
-- costo es opcional; si viene, actualiza el costo del producto.
create or replace function pos_registrar_entrada(
    p_items jsonb,
    p_proveedor bigint default null,
    p_nota text default null
)
returns json
language plpgsql security definer
set search_path = public
as $$
declare
    v_tienda uuid;
    v_nota text := nullif(left(btrim(coalesce(p_nota, '')), 120), '');
    v_prod pos_productos;
    v_cant int;
    v_costo numeric;
    v_piezas int := 0;
    item jsonb;
begin
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
        raise exception 'Agrega al menos un producto';
    end if;

    v_tienda := pos_mi_tienda();
    if v_tienda is null and pos_es_superadmin() then
        select tienda_id into v_tienda from pos_productos
        where id = (p_items->0->>'producto_id')::bigint;
    end if;
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
    end if;

    if p_proveedor is not null and not exists (
        select 1 from pos_proveedores where id = p_proveedor and tienda_id = v_tienda
    ) then
        raise exception 'El proveedor no existe en esta tienda';
    end if;

    for item in select * from jsonb_array_elements(p_items) loop
        v_cant := (item->>'cantidad')::int;
        v_costo := nullif(item->>'costo', '')::numeric;
        if v_cant is null or v_cant < 1 or v_cant > 100000 then
            raise exception 'Cantidad no válida';
        end if;
        if v_costo is not null and v_costo < 0 then
            raise exception 'El costo no puede ser negativo';
        end if;

        select * into v_prod from pos_productos
        where id = (item->>'producto_id')::bigint and tienda_id = v_tienda
        for update;
        if not found then
            raise exception 'Producto % no existe en esta tienda', item->>'producto_id';
        end if;

        update pos_productos
        set cantidad = cantidad + v_cant,
            costo = coalesce(v_costo, costo)
        where id = v_prod.id;

        insert into pos_movimientos_inventario
            (tienda_id, producto_id, codigo, descripcion, tipo, cantidad,
             antes, despues, costo, proveedor_id, nota, usuario_id)
        values (v_tienda, v_prod.id, v_prod.codigo, v_prod.descripcion, 'entrada', v_cant,
                v_prod.cantidad, v_prod.cantidad + v_cant, coalesce(v_costo, v_prod.costo),
                p_proveedor, v_nota, auth.uid());

        v_piezas := v_piezas + v_cant;
    end loop;

    return json_build_object(
        'productos', (select count(distinct x->>'producto_id') from jsonb_array_elements(p_items) x),
        'piezas', v_piezas
    );
end;
$$;

-- Ajuste por conteo físico, merma o daño: solo admin.
-- Recibe la cantidad real y devuelve la diferencia aplicada.
create or replace function pos_ajustar_stock(
    p_producto bigint,
    p_cantidad int,
    p_motivo text
)
returns int
language plpgsql security definer
set search_path = public
as $$
declare
    v_motivo text := left(btrim(coalesce(p_motivo, '')), 120);
    v_prod pos_productos;
begin
    if not (pos_es_admin() or pos_es_superadmin()) then
        raise exception 'Solo un admin puede ajustar el stock';
    end if;
    if p_cantidad is null or p_cantidad < 0 or p_cantidad > 1000000 then
        raise exception 'Cantidad no válida';
    end if;
    if length(v_motivo) < 3 then
        raise exception 'Escribe el motivo del ajuste';
    end if;

    select * into v_prod from pos_productos
    where id = p_producto
      and (tienda_id = pos_mi_tienda() or pos_es_superadmin())
    for update;
    if not found then
        raise exception 'El producto no existe en esta tienda';
    end if;
    if p_cantidad = v_prod.cantidad then
        raise exception 'La cantidad es la misma; no hay nada que ajustar';
    end if;

    update pos_productos set cantidad = p_cantidad where id = v_prod.id;

    insert into pos_movimientos_inventario
        (tienda_id, producto_id, codigo, descripcion, tipo, cantidad,
         antes, despues, costo, nota, usuario_id)
    values (v_prod.tienda_id, v_prod.id, v_prod.codigo, v_prod.descripcion, 'ajuste',
            p_cantidad - v_prod.cantidad, v_prod.cantidad, p_cantidad, v_prod.costo,
            v_motivo, auth.uid());

    return p_cantidad - v_prod.cantidad;
end;
$$;

revoke all on function pos_registrar_entrada(jsonb, bigint, text) from public;
grant execute on function pos_registrar_entrada(jsonb, bigint, text) to authenticated;
revoke all on function pos_ajustar_stock(bigint, int, text) from public;
grant execute on function pos_ajustar_stock(bigint, int, text) to authenticated;
revoke all on function pos_registrar_alta() from public;

-- ---------- ROW LEVEL SECURITY ----------

alter table pos_tiendas enable row level security;
alter table pos_cortes enable row level security;
alter table pos_perfiles enable row level security;
alter table pos_productos enable row level security;
alter table pos_proveedores enable row level security;
alter table pos_ventas enable row level security;
alter table pos_detalle_venta enable row level security;

-- tiendas: cada usuario lee la suya; superadmin las gestiona todas
create policy "tiendas_lectura" on pos_tiendas
    for select to authenticated
    using (id = pos_mi_tienda() or pos_es_superadmin());
create policy "tiendas_superadmin" on pos_tiendas
    for all to authenticated
    using (pos_es_superadmin())
    with check (pos_es_superadmin());

-- cortes: visibles para toda la tienda (la caja se comparte).
-- Sin políticas de escritura: solo se abren y cierran con
-- pos_abrir_corte / pos_cerrar_corte.
create policy "cortes_lectura" on pos_cortes
    for select to authenticated
    using (tienda_id = pos_mi_tienda() or pos_es_superadmin());

-- perfiles: usuarios de la misma tienda se ven entre sí
-- (necesario para el listado de Control de Usuarios).
-- Solo el superadmin puede asignar el rol superadmin.
create policy "perfiles_lectura" on pos_perfiles
    for select to authenticated
    using (id = auth.uid() or tienda_id = pos_mi_tienda() or pos_es_superadmin());
create policy "perfiles_admin_insert" on pos_perfiles
    for insert to authenticated
    with check (
        pos_es_superadmin()
        or (pos_es_admin() and tienda_id = pos_mi_tienda() and rol <> 'superadmin')
    );
create policy "perfiles_admin_update" on pos_perfiles
    for update to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()))
    with check (
        pos_es_superadmin()
        or (pos_es_admin() and tienda_id = pos_mi_tienda() and rol <> 'superadmin')
    );
create policy "perfiles_admin_delete" on pos_perfiles
    for delete to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));

-- productos: la tienda los lee; solo su admin escribe
create policy "productos_lectura" on pos_productos
    for select to authenticated
    using (tienda_id = pos_mi_tienda() or pos_es_superadmin());
create policy "productos_admin_insert" on pos_productos
    for insert to authenticated
    with check (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));
create policy "productos_admin_update" on pos_productos
    for update to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()))
    with check (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));
create policy "productos_admin_delete" on pos_productos
    for delete to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));

-- proveedores: igual que productos
create policy "proveedores_lectura" on pos_proveedores
    for select to authenticated
    using (tienda_id = pos_mi_tienda() or pos_es_superadmin());
create policy "proveedores_admin_insert" on pos_proveedores
    for insert to authenticated
    with check (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));
create policy "proveedores_admin_update" on pos_proveedores
    for update to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()))
    with check (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));
create policy "proveedores_admin_delete" on pos_proveedores
    for delete to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()));

-- ventas: cajero ve las suyas; admin todas las de su tienda;
-- superadmin todo. Sin política de insert: las ventas solo
-- entran por pos_registrar_venta.
create policy "ventas_lectura" on pos_ventas
    for select to authenticated
    using (
        pos_es_superadmin()
        or (tienda_id = pos_mi_tienda() and (cajero_id = auth.uid() or pos_es_admin()))
    );

-- detalle_venta: sigue el acceso de su venta padre
create policy "detalle_lectura" on pos_detalle_venta
    for select to authenticated
    using (
        exists (
            select 1 from pos_ventas v
            where v.folio = pos_detalle_venta.venta_id
              and (
                    pos_es_superadmin()
                    or (v.tienda_id = pos_mi_tienda()
                        and (v.cajero_id = auth.uid() or pos_es_admin()))
                  )
        )
    );

-- ---------- Devoluciones parciales ----------
-- El dinero sale del corte abierto donde se hace la devolución.
create table if not exists pos_devoluciones (
    id bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    venta_id bigint not null references pos_ventas(folio) on delete cascade,
    corte_id bigint references pos_cortes(id),   -- corte donde salió el dinero
    usuario_id uuid references auth.users(id),
    fecha timestamptz not null default now(),
    total numeric(12,2) not null check (total >= 0),
    forma text not null check (forma in ('efectivo', 'tarjeta', 'transferencia')),
    motivo text not null
);

create table if not exists pos_detalle_devolucion (
    id bigint generated always as identity primary key,
    devolucion_id bigint not null references pos_devoluciones(id) on delete cascade,
    detalle_id bigint references pos_detalle_venta(id) on delete set null,
    producto_id bigint references pos_productos(id) on delete set null,
    codigo text not null,
    descripcion text not null,
    precio numeric(10,2) not null,
    cantidad integer not null check (cantidad > 0)
);

create index if not exists idx_pos_devoluciones_venta on pos_devoluciones(venta_id);
create index if not exists idx_pos_devoluciones_corte on pos_devoluciones(corte_id);
create index if not exists idx_pos_devoluciones_tienda_fecha on pos_devoluciones(tienda_id, fecha desc);
create index if not exists idx_pos_detalle_devolucion on pos_detalle_devolucion(devolucion_id);

alter table pos_devoluciones enable row level security;
alter table pos_detalle_devolucion enable row level security;

-- Igual que las ventas: el cajero ve las suyas, el admin toda su tienda
drop policy if exists "devoluciones_lectura" on pos_devoluciones;
create policy "devoluciones_lectura" on pos_devoluciones
    for select to authenticated
    using (
        pos_es_superadmin()
        or (tienda_id = pos_mi_tienda() and (usuario_id = auth.uid() or pos_es_admin()))
    );

drop policy if exists "detalle_devolucion_lectura" on pos_detalle_devolucion;
create policy "detalle_devolucion_lectura" on pos_detalle_devolucion
    for select to authenticated
    using (
        exists (
            select 1 from pos_devoluciones d
            where d.id = pos_detalle_devolucion.devolucion_id
              and (
                    pos_es_superadmin()
                    or (d.tienda_id = pos_mi_tienda()
                        and (d.usuario_id = auth.uid() or pos_es_admin()))
                  )
        )
    );

-- Devolver piezas de una venta.
-- p_items: [{ "detalle_id": 15, "cantidad": 1 }]
-- p_forma: efectivo | tarjeta | transferencia. Por tarjeta o
-- transferencia no se puede regresar más de lo que se pagó así.
create or replace function pos_devolver_productos(
    p_folio bigint,
    p_items jsonb,
    p_motivo text,
    p_forma text default 'efectivo'
)
returns json
language plpgsql security definer
set search_path = public
as $$
declare
    v_tienda uuid;
    v_venta pos_ventas;
    v_corte bigint;
    v_motivo text := left(btrim(coalesce(p_motivo, '')), 200);
    v_det pos_detalle_venta;
    v_prod pos_productos;
    v_cant int;
    v_total numeric := 0;
    v_previo numeric;
    v_limite numeric;
    v_id bigint;
    item jsonb;
begin
    v_tienda := pos_mi_tienda();  -- null si no tiene perfil o está desactivado
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
    end if;
    if length(v_motivo) < 3 then
        raise exception 'Escribe el motivo de la devolución';
    end if;
    if p_forma is null or p_forma not in ('efectivo', 'tarjeta', 'transferencia') then
        raise exception 'Forma de reembolso no válida';
    end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
        raise exception 'Elige al menos un producto a devolver';
    end if;

    select * into v_venta
    from pos_ventas
    where folio = p_folio and tienda_id = v_tienda
    for update;
    if not found then
        raise exception 'La venta no existe en esta tienda';
    end if;
    if v_venta.cancelada then
        raise exception 'La venta está cancelada';
    end if;

    if not pos_es_admin() then
        if v_venta.cajero_id <> auth.uid() then
            raise exception 'Solo un admin puede hacer devoluciones de ventas de otros';
        end if;
        if v_venta.corte_id is null or not exists (
            select 1 from pos_cortes
            where id = v_venta.corte_id and estado = 'abierto'
        ) then
            raise exception 'El corte de esa venta ya está cerrado; pide a un admin la devolución';
        end if;
    end if;

    -- El dinero sale del cajón de hoy: hace falta caja abierta
    select id into v_corte from pos_cortes
    where tienda_id = v_tienda and estado = 'abierto';
    if v_corte is null then
        raise exception 'Abre la caja para hacer la devolución';
    end if;

    insert into pos_devoluciones (tienda_id, venta_id, corte_id, usuario_id, total, forma, motivo)
    values (v_tienda, p_folio, v_corte, auth.uid(), 0, p_forma, v_motivo)
    returning id into v_id;

    for item in select * from jsonb_array_elements(p_items) loop
        v_cant := (item->>'cantidad')::int;
        if v_cant is null or v_cant < 1 then
            raise exception 'Cantidad no válida';
        end if;

        select * into v_det from pos_detalle_venta
        where id = (item->>'detalle_id')::bigint and venta_id = p_folio
        for update;
        if not found then
            raise exception 'El producto no pertenece a la venta #%', p_folio;
        end if;
        if v_det.devuelto + v_cant > v_det.cantidad then
            raise exception 'De "%" solo quedan % pieza(s) por devolver',
                v_det.descripcion, v_det.cantidad - v_det.devuelto;
        end if;

        update pos_detalle_venta set devuelto = devuelto + v_cant where id = v_det.id;
        v_total := v_total + v_det.precio * v_cant;

        insert into pos_detalle_devolucion
            (devolucion_id, detalle_id, producto_id, codigo, descripcion, precio, cantidad)
        values (v_id, v_det.id, v_det.producto_id, v_det.codigo, v_det.descripcion, v_det.precio, v_cant);

        select * into v_prod from pos_productos
        where id = v_det.producto_id and tienda_id = v_tienda
        for update;
        if found then
            update pos_productos set cantidad = cantidad + v_cant where id = v_prod.id;
            insert into pos_movimientos_inventario
                (tienda_id, producto_id, codigo, descripcion, tipo, cantidad,
                 antes, despues, nota, usuario_id)
            values (v_tienda, v_prod.id, v_prod.codigo, v_prod.descripcion, 'devolucion', v_cant,
                    v_prod.cantidad, v_prod.cantidad + v_cant,
                    left('Venta #' || p_folio || ': ' || v_motivo, 120), auth.uid());
        end if;
    end loop;

    if p_forma <> 'efectivo' then
        select coalesce(sum(total), 0) into v_previo
        from pos_devoluciones
        where venta_id = p_folio and forma = p_forma and id <> v_id;
        v_limite := case p_forma when 'tarjeta' then v_venta.pago_tarjeta
                                 else v_venta.pago_transferencia end;
        if v_previo + v_total > v_limite then
            raise exception 'No se puede regresar por % más de lo que se pagó así', p_forma;
        end if;
    end if;

    update pos_devoluciones set total = v_total where id = v_id;
    update pos_ventas set devuelto = devuelto + v_total where folio = p_folio;

    return json_build_object('id', v_id, 'total', v_total, 'corte_id', v_corte);
end;
$$;

revoke all on function pos_devolver_productos(bigint, jsonb, text, text) from public;
grant execute on function pos_devolver_productos(bigint, jsonb, text, text) to authenticated;

-- ============================================================
-- SETUP INICIAL (después de correr este archivo):
--
-- 1. Crear la(s) tienda(s):
--      insert into pos_tiendas (nombre) values ('Mi Tienda');
--
-- 2. Crear el primer superadmin en Authentication → Users
--    (email: root@neoventa.local, Auto Confirm ON) y luego:
--      insert into pos_perfiles (id, cuenta, rol)
--      values ('UUID-DEL-USUARIO', 'root', 'superadmin');
--
--    O para un admin de tienda (flujo normal):
--      insert into pos_perfiles (id, tienda_id, cuenta, rol)
--      values ('UUID', (select id from pos_tiendas where nombre='Mi Tienda'), 'admin', 'admin');
--
-- 3. Para el demo público: correr seed.sql (crea 'Tienda Demo'
--    con productos) y registrar sus usuarios con tienda_id = la
--    tienda demo. Las credenciales demo van en el portafolio.
-- ============================================================
