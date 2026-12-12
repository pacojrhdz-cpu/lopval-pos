-- ══════════════════════════════════════════════════════════════════════
--  FIX: recetas que no descuentan + ventas que se guardan sin productos
--
--  Causa: el trigger fn_auto_deduct_inventory registraba el movimiento
--  con tipo 'salida', pero inventory_movements solo acepta 'exit'.
--  Ese error tumbaba el INSERT completo de sale_items: la venta quedaba
--  sin productos (no se ven en historial ni en reimpresión) y el
--  inventario no se descontaba.
--
--  Ejecutar UNA vez en Supabase → SQL Editor. Va en una transacción.
-- ══════════════════════════════════════════════════════════════════════
begin;

-- ─── 1. Origen de la venta (mostrador / cuenta) para filtros ─────────
alter table public.sales add column if not exists origin     text;
alter table public.sales add column if not exists table_name text;

update public.sales s
set origin = 'cuenta', table_name = a.table_name
from public.accounts a
where a.sale_id = s.id and s.origin is null;

update public.sales set origin = 'mostrador' where origin is null;

-- ─── 2. Bitácora de errores de inventario (ya no frenan la venta) ────
create table if not exists public.inventory_errors (
  id           uuid primary key default gen_random_uuid(),
  sale_id      uuid,
  product_id   uuid,
  product_name text,
  error        text,
  created_at   timestamptz not null default now()
);
alter table public.inventory_errors disable row level security;

-- ─── 3. Trigger corregido ─────────────────────────────────────────────
--  • tipo 'exit' y cantidad negativa (misma convención que update_stock)
--  • si el insumo no tiene fila en inventario de la sucursal, la crea
--  • deja que la existencia quede negativa: así se ve lo que falta por
--    dar de entrada (antes se quedaba en 0 y parecía que no descontaba)
--  • cualquier error se guarda en inventory_errors y la venta SIEMPRE se guarda
create or replace function public.fn_auto_deduct_inventory()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_branch uuid;
  r        record;
begin
  -- Permite recuperar ventas pasadas sin volver a descontar
  if current_setting('lopval.skip_inventory', true) = 'on' then return new; end if;

  select branch_id into v_branch from sales where id = new.sale_id;
  if v_branch is null or new.product_id is null then return new; end if;

  begin
    for r in select ingredient_id, quantity from recipes where product_id = new.product_id loop
      insert into inventory (branch_id, ingredient_id, quantity, updated_at)
      values (v_branch, r.ingredient_id, -(r.quantity * new.quantity), now())
      on conflict (branch_id, ingredient_id) do update
        set quantity   = inventory.quantity - (r.quantity * new.quantity),
            updated_at = now();

      insert into inventory_movements (branch_id, ingredient_id, type, quantity, reference_id, notes, created_at)
      values (v_branch, r.ingredient_id, 'exit', -(r.quantity * new.quantity), new.sale_id,
              'Venta: ' || coalesce(new.product_name, ''), now());
    end loop;
  exception when others then
    insert into inventory_errors (sale_id, product_id, product_name, error)
    values (new.sale_id, new.product_id, new.product_name, sqlerrm);
  end;

  return new;
end $$;

drop trigger if exists trg_auto_deduct_inventory on public.sale_items;
create trigger trg_auto_deduct_inventory
  after insert on public.sale_items
  for each row execute function public.fn_auto_deduct_inventory();

-- ─── 4. Recuperar productos de ventas de Cuentas que quedaron vacías ─
--  Los productos siguen guardados en account_items. Se copian a sale_items
--  SIN descontar inventario otra vez (ya no se sabe el stock de ese día).
select set_config('lopval.skip_inventory', 'on', true);

insert into public.sale_items (sale_id, product_id, product_name, quantity, unit_price, subtotal, mods)
select s.id, ai.product_id, ai.product_name, ai.quantity, ai.unit_price,
       ai.unit_price * ai.quantity, ai.mods
from public.sales s
join public.accounts a       on a.sale_id = s.id
join public.account_items ai on ai.account_id = a.id
where not exists (select 1 from public.sale_items si where si.sale_id = s.id);

select set_config('lopval.skip_inventory', 'off', true);

commit;

-- ─── Verificación (correr aparte) ─────────────────────────────────────
-- select origin, count(*) from sales group by origin;
-- select count(*) as ventas_sin_productos from sales s
--   where status = 'completed' and not exists (select 1 from sale_items i where i.sale_id = s.id);
-- select * from inventory_errors order by created_at desc limit 20;
