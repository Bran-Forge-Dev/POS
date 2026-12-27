-- ============================================================
-- Migración 017 — Zona horaria por tienda
-- Ejecutar UNA VEZ después de la 016. Idempotente.
--
-- Cada tienda guarda su zona (por defecto la del centro, así las
-- tiendas existentes no cambian). Más vendidos, el estado de la
-- licencia y Renovar usan la zona de cada tienda. Solo el
-- superadmin la cambia (política tiendas_superadmin).
-- ============================================================

alter table pos_tiendas
    add column if not exists zona_horaria text not null default 'America/Mexico_City';

do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'pos_tiendas_zona_horaria_check') then
        alter table pos_tiendas add constraint pos_tiendas_zona_horaria_check
            check (zona_horaria in (
                'America/Mexico_City', 'America/Cancun', 'America/Mazatlan',
                'America/Hermosillo', 'America/Tijuana', 'America/Matamoros',
                'America/Ciudad_Juarez'));
    end if;
end $$;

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

-- La versión de un solo parámetro (siempre hora del centro) ya no se usa
drop function if exists pos_licencia_estado(date);

-- Top productos: cada venta cuenta en el día de su propia tienda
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

revoke all on function pos_hoy(uuid) from public;
grant execute on function pos_hoy(uuid) to authenticated;
revoke all on function pos_mi_licencia() from public;
grant execute on function pos_mi_licencia() to authenticated;
revoke all on function pos_renovar_licencia(uuid, text, int, date) from public;
grant execute on function pos_renovar_licencia(uuid, text, int, date) to authenticated;
revoke all on function pos_validar_licencia() from public;
revoke all on function pos_top_productos(date, date, int) from public;
grant execute on function pos_top_productos(date, date, int) to authenticated;
