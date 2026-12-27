-- ============================================================
-- Migración 016 — Mayoreo automático por cantidad
-- Ejecutar UNA VEZ después de la 015, ANTES de publicar la app. Idempotente.
--
-- - pos_productos.mayoreo_desde: piezas desde las que el precio
--   de mayoreo se aplica solo. Vacío = solo con F4.
-- - pos_registrar_venta aplica el mayoreo automático y rechaza
--   el mayoreo en productos sin precio de mayoreo ($0.00).
-- - pos_detalle_venta.mayoreo: marca las líneas cobradas a mayoreo.
-- ============================================================

alter table pos_productos add column if not exists mayoreo_desde integer;
alter table pos_productos drop constraint if exists pos_productos_mayoreo_desde_check;
alter table pos_productos add constraint pos_productos_mayoreo_desde_check
    check (mayoreo_desde is null or mayoreo_desde >= 2);

alter table pos_detalle_venta add column if not exists mayoreo boolean not null default false;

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

grant execute on function pos_registrar_venta(jsonb, numeric, numeric, numeric, text) to authenticated;
