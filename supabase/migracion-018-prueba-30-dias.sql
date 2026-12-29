-- ============================================================
-- Migración 018 — Prueba de 30 días para tiendas nuevas
-- Ejecutar UNA VEZ después de la 017. Idempotente.
--
-- - Las tiendas nuevas empiezan con 30 días de prueba (antes 15).
-- - No cambia el vencimiento de las tiendas que ya existen.
-- ============================================================

alter table pos_tiendas alter column licencia_hasta
    set default ((now() at time zone 'America/Mexico_City')::date + 30);
