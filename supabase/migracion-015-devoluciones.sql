-- ============================================================
-- Migración 015 — Devoluciones parciales
-- Ejecutar UNA VEZ después de la 014. Idempotente.
--
-- - pos_devoluciones + pos_detalle_devolucion: qué se devolvió,
--   cuánto, cómo se reembolsó, por qué, quién y en qué corte.
-- - pos_devolver_productos: regresa piezas de una venta, suma el
--   stock y lo deja en el historial de inventario ("devolucion").
--   Mismos permisos que cancelar: el cajero solo ventas suyas de
--   su corte abierto; el admin cualquiera de su tienda.
-- - El corte donde se hace la devolución la descuenta (el dinero
--   sale del cajón de hoy, aunque la venta sea de otro día).
-- - Una venta con devoluciones ya no se puede cancelar.
-- ============================================================

alter table pos_ventas add column if not exists devuelto numeric(12,2) not null default 0;
alter table pos_detalle_venta add column if not exists devuelto integer not null default 0;
alter table pos_cortes add column if not exists devoluciones numeric(12,2);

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

-- Historial de inventario: nuevo tipo "devolucion"
alter table pos_movimientos_inventario
    drop constraint if exists pos_movimientos_inventario_tipo_check;
alter table pos_movimientos_inventario
    add constraint pos_movimientos_inventario_tipo_check
    check (tipo in ('alta', 'entrada', 'ajuste', 'devolucion'));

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

-- Cancelar: una venta con devoluciones ya no se cancela completa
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

-- Cerrar caja: las devoluciones hechas en este corte se restan de
-- su forma de pago; el efectivo esperado descuenta lo regresado.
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

-- Más vendidos: resta las piezas devueltas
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
    where not v.cancelada
      and (v.fecha at time zone 'America/Mexico_City')::date between p_desde and p_hasta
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
