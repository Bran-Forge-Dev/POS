-- ============================================================
-- Migración 011 — Fechas del reporte en hora de México
-- Ejecutar UNA VEZ después de la 010.
--
-- La base guarda las fechas en UTC y el reporte de productos más
-- vendidos las cortaba con fecha::date: una venta de las 6:00 p.m.
-- en adelante (hora del centro) contaba como del día siguiente.
-- Misma firma: no requiere cambios en la app. Idempotente.
-- ============================================================

-- Top productos por rango de fechas. El cajero ve solo lo suyo,
-- el admin toda su tienda y el superadmin todas las tiendas.
-- Las fechas se toman en hora del centro de México (la base guarda UTC).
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
      and (v.fecha at time zone 'America/Mexico_City')::date between p_desde and p_hasta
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
