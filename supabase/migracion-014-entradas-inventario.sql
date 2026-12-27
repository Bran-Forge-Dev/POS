-- ============================================================
-- Migración 014 — Entradas de mercancía y ajustes de stock
-- Ejecutar UNA VEZ después de la 013. Idempotente.
--
-- - pos_movimientos_inventario: historial de quién movió el
--   stock, cuándo y por qué (alta, entrada o ajuste).
-- - pos_registrar_entrada: admin y cajero suman mercancía.
-- - pos_ajustar_stock: solo admin; pide la cantidad real y motivo.
-- - La cantidad de pos_productos ya no se edita directo: solo
--   cambia con ventas, cancelaciones, entradas y ajustes.
-- ============================================================

create table if not exists pos_movimientos_inventario (
    id bigint generated always as identity primary key,
    tienda_id uuid not null references pos_tiendas(id),
    producto_id bigint references pos_productos(id) on delete set null,
    codigo text not null,
    descripcion text not null,
    tipo text not null check (tipo in ('alta', 'entrada', 'ajuste')),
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
