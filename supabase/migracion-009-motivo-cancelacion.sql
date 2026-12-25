-- ============================================================
-- Migración 009 — Motivo de cancelación
-- Ejecutar UNA VEZ después de migracion-008-seguridad-tiendas.sql
--
-- Agrega pos_ventas.cancelada_motivo y hace que pos_cancelar_venta
-- pida un motivo (mínimo 3 letras). Quién y cuándo ya se guardaban
-- en cancelada_por / cancelada_en.
-- Idempotente: se puede volver a correr.
-- ============================================================

alter table pos_ventas add column if not exists cancelada_motivo text;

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

revoke all on function pos_cancelar_venta(bigint, text) from public;
grant execute on function pos_cancelar_venta(bigint, text) to authenticated;
