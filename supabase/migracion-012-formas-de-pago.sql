-- ============================================================
-- Migración 012 — Formas de pago (efectivo, tarjeta, transferencia y mixto)
-- Ejecutar UNA VEZ después de la 011. Idempotente.
--
-- - pos_ventas guarda el desglose del pago; las ventas anteriores
--   quedan como efectivo.
-- - pos_registrar_venta acepta tarjeta y transferencia (opcionales:
--   la app anterior sigue funcionando, todo cuenta como efectivo).
-- - pos_cerrar_corte calcula el efectivo esperado solo con lo cobrado
--   en efectivo y guarda los totales por forma de pago.
-- ============================================================

alter table pos_ventas add column if not exists pago_efectivo numeric(12,2) not null default 0 check (pago_efectivo >= 0);
alter table pos_ventas add column if not exists pago_tarjeta numeric(12,2) not null default 0 check (pago_tarjeta >= 0);
alter table pos_ventas add column if not exists pago_transferencia numeric(12,2) not null default 0 check (pago_transferencia >= 0);
alter table pos_ventas add column if not exists referencia_pago text;

update pos_ventas set pago_efectivo = pago
where pago_efectivo = 0 and pago_tarjeta = 0 and pago_transferencia = 0 and pago > 0;

alter table pos_cortes add column if not exists ventas_efectivo numeric(12,2);
alter table pos_cortes add column if not exists ventas_tarjeta numeric(12,2);
alter table pos_cortes add column if not exists ventas_transferencia numeric(12,2);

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

revoke all on function pos_registrar_venta(jsonb, numeric, numeric, numeric, text) from public;
grant execute on function pos_registrar_venta(jsonb, numeric, numeric, numeric, text) to authenticated;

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

    update pos_cortes set
        estado            = 'cerrado',
        cerrado_en        = now(),
        total_ventas      = v_total,
        num_ventas        = v_num,
        ventas_efectivo   = v_efectivo,
        ventas_tarjeta    = v_tarjeta,
        ventas_transferencia = v_transferencia,
        efectivo_esperado = fondo_inicial + v_efectivo,
        efectivo_contado  = p_contado,
        diferencia        = p_contado - (fondo_inicial + v_efectivo)
    where id = v_corte.id
    returning * into v_corte;

    return row_to_json(v_corte);
end;
$$;
