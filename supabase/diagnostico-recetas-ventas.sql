-- ══════════════════════════════════════════════════════════════════════
--  DIAGNÓSTICO (solo lectura, no cambia nada)
--  Recetas que no descuentan + ventas de Cuentas sin productos
--  Correr completo en Supabase → SQL Editor y copiar la tabla de resultados.
-- ══════════════════════════════════════════════════════════════════════
with
pt(id, nombre) as (values
  ('aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'Matilde'),
  ('aaaaaaaa-0000-0000-0000-000000000003'::uuid, 'Puebla'),
  ('aaaaaaaa-0000-0000-0000-000000000004'::uuid, 'Explanada')),
ventas as (
  select s.id, s.branch_id, s.created_at,
         exists (select 1 from accounts a where a.sale_id = s.id) as de_cuenta,
         (select count(*) from sale_items i where i.sale_id = s.id) as n_items
  from sales s
  where s.status = 'completed' and s.created_at > now() - interval '30 days')

-- 1. ¿Existe el trigger que descuenta?
select '1 trigger' as seccion, t.tgname::text as detalle,
       case t.tgenabled when 'D' then 'DESACTIVADO' else 'activo' end as valor
from pg_trigger t where t.tgrelid = 'public.sale_items'::regclass and not t.tgisinternal

union all
-- 2. Tipos permitidos en inventory_movements (si no incluye 'salida', el trigger truena)
select '2 regla tipos movimiento', conname::text, pg_get_constraintdef(oid)
from pg_constraint where conrelid = 'public.inventory_movements'::regclass and contype = 'c'

union all
-- 3. Ventas últimos 30 días SIN productos guardados (mostrador vs cuentas)
select '3 ventas sin productos (30 días)',
       case when de_cuenta then 'Cuentas' else 'Mostrador' end,
       count(*) filter (where n_items = 0) || ' de ' || count(*)
from ventas group by de_cuenta

union all
-- 4. Ventas sin sucursal (el trigger las ignora)
select '4 ventas sin sucursal (30 días)', '', count(*)::text
from ventas where branch_id is null

union all
-- 5. Productos con receta por sucursal
select '5 productos con receta', pt.nombre,
       count(distinct r.product_id) || ' de ' ||
       (select count(*) from products p2 where p2.branch_id = pt.id and p2.active)
from pt
left join products p on p.branch_id = pt.id and p.active
left join recipes r on r.product_id = p.id
group by pt.id, pt.nombre

union all
-- 6. Insumos de recetas SIN fila de inventario en la sucursal (no se pueden descontar)
select '6 insumos de receta sin inventario', pt.nombre, count(distinct r.ingredient_id)::text
from pt
join products p on p.branch_id = pt.id and p.active
join recipes r on r.product_id = p.id
where not exists (select 1 from inventory v where v.branch_id = pt.id and v.ingredient_id = r.ingredient_id)
group by pt.nombre

union all
-- 7. Inventario en cero (con GREATEST(0, …) ya no baja más)
select '7 insumos con existencia 0', pt.nombre,
       count(*) filter (where coalesce(v.quantity,0) = 0) || ' de ' || count(*)
from pt join inventory v on v.branch_id = pt.id
group by pt.nombre

union all
-- 8. Movimientos por venta registrados últimos 30 días
select '8 movimientos de venta (30 días)', coalesce(m.type, '—'), count(*)::text
from inventory_movements m
where m.created_at > now() - interval '30 days' and m.notes like 'Venta:%'
group by m.type

union all
-- 9. Ventas de Cuentas: ¿guardan caja?
select '9 ventas de cuentas sin caja (30 días)', '', count(*)::text
from ventas v join sales s on s.id = v.id
where v.de_cuenta and s.cash_register_id is null

order by 1, 2;
