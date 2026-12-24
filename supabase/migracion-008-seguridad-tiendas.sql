-- ============================================================
-- Migración 008 — Cierra huecos en la separación por tienda
-- Ejecutar UNA VEZ después de migracion-007-usuarios-activos.sql
--
-- 1. Un admin ya no puede asignar el rol superadmin (antes podía
--    subirse a sí mismo o a otro usuario y ver todas las tiendas).
-- 2. Ventas y detalle ya no se insertan directo desde el cliente:
--    solo por pos_registrar_venta (antes se podía ligar una venta
--    al corte de otra tienda y alterar su arqueo).
-- 3. Los cortes ya no se crean ni editan directo: solo con
--    pos_abrir_corte / pos_cerrar_corte.
-- 4. Las funciones de venta y caja rechazan usuarios desactivados
--    (usan pos_mi_tienda(), que exige activo).
-- Idempotente: se puede volver a correr.
-- ============================================================

-- 1. Perfiles: solo el superadmin asigna el rol superadmin
drop policy if exists "perfiles_admin_insert" on pos_perfiles;
create policy "perfiles_admin_insert" on pos_perfiles
    for insert to authenticated
    with check (
        pos_es_superadmin()
        or (pos_es_admin() and tienda_id = pos_mi_tienda() and rol <> 'superadmin')
    );

drop policy if exists "perfiles_admin_update" on pos_perfiles;
create policy "perfiles_admin_update" on pos_perfiles
    for update to authenticated
    using (pos_es_superadmin() or (pos_es_admin() and tienda_id = pos_mi_tienda()))
    with check (
        pos_es_superadmin()
        or (pos_es_admin() and tienda_id = pos_mi_tienda() and rol <> 'superadmin')
    );

-- 2. Ventas y detalle: sin insert directo
drop policy if exists "ventas_insert" on pos_ventas;
drop policy if exists "detalle_insert" on pos_detalle_venta;

-- 3. Cortes: sin insert/update directo
drop policy if exists "cortes_insert" on pos_cortes;
drop policy if exists "cortes_update" on pos_cortes;

-- 4. Funciones de venta y caja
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

    select coalesce(sum(total), 0), count(*)
    into v_total, v_num
    from pos_ventas
    where corte_id = v_corte.id
      and tienda_id = v_tienda
      and not cancelada;

    update pos_cortes set
        estado            = 'cerrado',
        cerrado_en        = now(),
        total_ventas      = v_total,
        num_ventas        = v_num,
        efectivo_esperado = fondo_inicial + v_total,
        efectivo_contado  = p_contado,
        diferencia        = p_contado - (fondo_inicial + v_total)
    where id = v_corte.id
    returning * into v_corte;

    return row_to_json(v_corte);
end;
$$;

create or replace function pos_registrar_venta(p_items jsonb, p_pago numeric)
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
        if prod.cantidad < (item->>'cantidad')::int then
            raise exception 'Sin existencia suficiente para % (disponible: %)',
                prod.descripcion, prod.cantidad;
        end if;

        -- El servidor decide el precio; el cliente solo pide la modalidad
        v_precio := case when coalesce((item->>'es_mayoreo')::boolean, false)
                         then prod.mayoreo else prod.venta end;
        v_total := v_total + v_precio * (item->>'cantidad')::int;
    end loop;

    if p_pago < v_total then
        raise exception 'Pago insuficiente: faltan %', (v_total - p_pago);
    end if;

    insert into pos_ventas (cajero_id, tienda_id, corte_id, total, pago, cambio)
    values (auth.uid(), v_tienda, v_corte, v_total, p_pago, p_pago - v_total)
    returning folio into v_folio;

    for item in select * from jsonb_array_elements(p_items) loop
        update pos_productos
        set cantidad = cantidad - (item->>'cantidad')::int
        where id = (item->>'producto_id')::bigint
          and tienda_id = v_tienda;

        insert into pos_detalle_venta (venta_id, producto_id, codigo, descripcion, precio, cantidad)
        select v_folio, p.id, p.codigo, p.descripcion,
               case when coalesce((item->>'es_mayoreo')::boolean, false)
                    then p.mayoreo else p.venta end,
               (item->>'cantidad')::int
        from pos_productos p
        where p.id = (item->>'producto_id')::bigint
          and p.tienda_id = v_tienda;
    end loop;

    return v_folio;
end;
$$;

create or replace function pos_cancelar_venta(p_folio bigint)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
    v_tienda uuid;
    v_venta pos_ventas;
begin
    v_tienda := pos_mi_tienda();  -- null si no tiene perfil o está desactivado
    if v_tienda is null then
        raise exception 'Usuario no autorizado en NeoVenta';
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
        cancelada_por  = auth.uid()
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
