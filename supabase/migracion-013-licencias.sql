-- ============================================================
-- Migración 013 — Licencias por tienda
-- Ejecutar UNA VEZ después de la 012. Idempotente.
--
-- - pos_tiendas guarda hasta qué día está pagada la licencia
--   (licencia_hasta) y el plan. Tiendas nuevas: prueba de 15 días.
--   Las tiendas que ya existen quedan sin vencimiento hasta que
--   el superadmin les ponga fecha.
-- - Estados: activa, por_vencer (7 días o menos), gracia (1 a 3
--   días después de vencer, todavía se vende), vencida y
--   sin_vencimiento.
-- - Vencida: la tienda entra y ve sus datos y puede cerrar su
--   corte, pero la base rechaza vender y abrir caja.
-- - pos_renovar_licencia: solo superadmin.
-- ============================================================

alter table pos_tiendas add column if not exists licencia_hasta date;
alter table pos_tiendas add column if not exists licencia_plan text;
alter table pos_tiendas alter column licencia_hasta
    set default ((now() at time zone 'America/Mexico_City')::date + 15);
alter table pos_tiendas alter column licencia_plan set default 'prueba';

alter table pos_tiendas drop constraint if exists pos_tiendas_licencia_plan_check;
alter table pos_tiendas add constraint pos_tiendas_licencia_plan_check
    check (licencia_plan in ('prueba', 'mensual', 'anual', 'cortesia'));

-- Estado de una licencia según su fecha (hora del centro de México)
create or replace function pos_licencia_estado(p_hasta date)
returns text
language sql stable
set search_path = public
as $$
    select case
        when p_hasta is null then 'sin_vencimiento'
        when p_hasta - (now() at time zone 'America/Mexico_City')::date > 7 then 'activa'
        when p_hasta - (now() at time zone 'America/Mexico_City')::date >= 0 then 'por_vencer'
        when p_hasta - (now() at time zone 'America/Mexico_City')::date >= -3 then 'gracia'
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
        'dias', licencia_hasta - (now() at time zone 'America/Mexico_City')::date,
        'estado', pos_licencia_estado(licencia_hasta)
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
    v_hoy date := (now() at time zone 'America/Mexico_City')::date;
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

    if pos_licencia_estado(v_hasta) = 'vencida' then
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

revoke all on function pos_mi_licencia() from public;
grant execute on function pos_mi_licencia() to authenticated;
revoke all on function pos_renovar_licencia(uuid, text, int, date) from public;
grant execute on function pos_renovar_licencia(uuid, text, int, date) to authenticated;
revoke all on function pos_validar_licencia() from public;
