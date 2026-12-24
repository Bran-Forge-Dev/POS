-- ============================================================
-- Migración 010 — Productos más vendidos para el superadmin
-- Ejecutar UNA VEZ después de la 009 (también funciona sin ella).
--
-- Antes el reporte filtraba por pos_mi_tienda(), que es null para el
-- superadmin, y le salía vacío. Ahora el superadmin ve todas las
-- tiendas; admin y cajero siguen viendo solo la suya.
-- Misma firma: no requiere cambios en la app. Idempotente.
-- ============================================================

create or replace function pos_top_productos(p_desde date, p_hasta date, p_limite int default 20)
returns table(codigo text, descripcion text, unidades bigint, importe numeric)
language sql stable security definer
set search_path = public
as $$
    select d.codigo,
           d.descripcion,
           sum(d.cantidad)::bigint as unidades,
           sum(d.precio * d.cantidad) as importe
    from pos_detalle_venta d
    join pos_ventas v on v.folio = d.venta_id
    where not v.cancelada
      and v.fecha::date between p_desde and p_hasta
      and (
            pos_es_superadmin()
         or (v.tienda_id = pos_mi_tienda()
             and (pos_es_admin() or v.cajero_id = auth.uid()))
      )
    group by d.codigo, d.descripcion
    order by unidades desc
    limit p_limite;
$$;

revoke all on function pos_top_productos(date, date, int) from public;
grant execute on function pos_top_productos(date, date, int) to authenticated;
