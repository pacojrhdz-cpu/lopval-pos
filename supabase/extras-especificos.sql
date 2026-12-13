-- ══════════════════════════════════════════════════════════════════════
--  EXTRAS ESPECÍFICOS (Pizza & Totó)
--  Reemplaza "Extra de Proteínas" y "Extra de Frutos o Vegetales" por un
--  extra por insumo, para que cada uno descuente exacto del inventario.
--
--  • Se crean en los mismos grupos donde estaban los genéricos (3 sucursales).
--  • Los genéricos se DESACTIVAN (no se borran: las ventas viejas los conservan).
--  • Se puede correr más de una vez: no duplica.
--
--  Para cambiar la lista o precios, edita la sección LISTA antes de correr.
--  Correr DESPUÉS de inventario-paquetes.sql.
-- ══════════════════════════════════════════════════════════════════════
begin;

-- Camarón no existe en inventario: se da de alta
insert into public.ingredients (name, unit, category, cost_per_unit, active)
select 'Camarón', 'KG', 'PROTEINA', 0, true
where not exists (select 1 from public.ingredients where inv_norm(name) = 'camaron');

drop table if exists _extras; drop table if exists _grupos;
create temporary table _extras (
  tipo      text,      -- 'proteina' | 'fruto'
  opcion    text,      -- nombre que ve el cajero
  insumo    text,      -- nombre exacto en inventario
  precio    numeric,
  orden     int
);

-- ─── LISTA (editar aquí) ──────────────────────────────────────────────
insert into _extras values
  ('proteina', 'Extra Jamón',        'Jamón',        30, 1),
  ('proteina', 'Extra Pepperoni',    'Pepperoni',    30, 2),
  ('proteina', 'Extra Salami',       'Salami',       30, 3),
  ('proteina', 'Extra Tocino',       'Tocino',       30, 4),
  ('proteina', 'Extra Chorizo',      'Chorizo',      30, 5),
  ('proteina', 'Extra Pollo',        'Pollo',        30, 6),
  ('proteina', 'Extra Pastor',       'Carne Pastor', 30, 7),
  ('proteina', 'Extra Prosciutto',   'Proscuitto',   30, 8),
  ('proteina', 'Extra Camarón',      'Camarón',      60, 9),
  ('fruto',    'Extra Fresa',        'Fresa',        30, 1),
  ('fruto',    'Extra Arándano',     'Arándano',     30, 2),
  ('fruto',    'Extra Blueberry',    'Mora Azul',    30, 3),
  ('fruto',    'Extra Zarzamora',    'Zarzamora',    30, 4);
-- ──────────────────────────────────────────────────────────────────────

-- Grupos donde estaban los extras genéricos, solo de Pizza & Totó
create temporary table _grupos as
select distinct m.group_id,
       case when inv_norm(m.name) ~ 'prote' then 'proteina' else 'fruto' end as tipo,
       coalesce(m.sort_order, 0) as base_orden
from public.modifiers m
where (inv_norm(m.name) ~ 'extra de prote' or inv_norm(m.name) ~ 'extra de frutos')
  and exists (select 1 from public.product_modifier_group_assignments a
              join public.products p on p.id = a.product_id
              where a.group_id = m.group_id
                and p.branch_id in ('aaaaaaaa-0000-0000-0000-000000000001',
                                    'aaaaaaaa-0000-0000-0000-000000000003',
                                    'aaaaaaaa-0000-0000-0000-000000000004'));

-- Crear los extras específicos ya ligados a su insumo
insert into public.modifiers (group_id, name, price_extra, active, sort_order,
                              recipe_ingredient_id, recipe_factor, link_status)
select g.group_id, e.opcion, e.precio, true, g.base_orden + e.orden,
       i.id, 1, 'manual'
from _grupos g
join _extras e on e.tipo = g.tipo
join lateral (select id from public.ingredients
              where inv_norm(name) = inv_norm(e.insumo) order by active desc limit 1) i on true
where not exists (select 1 from public.modifiers x
                  where x.group_id = g.group_id and inv_norm(x.name) = inv_norm(e.opcion));

-- Desactivar los genéricos
update public.modifiers m set active = false, link_status = 'no_aplica'
where m.group_id in (select group_id from _grupos)
  and (inv_norm(m.name) ~ 'extra de prote' or inv_norm(m.name) ~ 'extra de frutos');

commit;

-- Resultado: qué quedó (grupos = en cuántas sucursales/grupos aparece)
select m.name as opcion, m.price_extra as precio, i.name as insumo,
       count(*) as grupos, bool_and(m.active) as activo
from public.modifiers m
left join public.ingredients i on i.id = m.recipe_ingredient_id
where m.group_id in (select group_id from _grupos)
  and m.name ilike 'extra%'
group by m.name, m.price_extra, i.name
order by bool_and(m.active) desc, m.price_extra desc, m.name;
