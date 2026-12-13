-- ══════════════════════════════════════════════════════════════════════
--  INVENTARIO POR OPCIÓN ELEGIDA (paquetes, mitades, bebidas, extras)
--  Correr DESPUÉS de fix-inventario-y-ventas.sql. Va en una transacción.
--
--  • Cada opción (modificador) se liga a un producto con receta
--    (Alfredo → Pasta Alfredo, Pepperoni → Pizza Pepperoni, Coca 600 → Coca 600)
--    o, si es un extra, a un insumo (Extra queso → Mix de quesos).
--  • Al vender se descuenta la receta de lo que se eligió.
--  • Mitades: 50% de cada sabor (la masa sale completa).
--  • Extras: la misma cantidad que ese insumo tiene en la receta de la pizza/platillo.
-- ══════════════════════════════════════════════════════════════════════
begin;

-- ─── 1. Columnas ──────────────────────────────────────────────────────
alter table public.modifiers add column if not exists recipe_product_id     uuid references public.products(id) on delete set null;
alter table public.modifiers add column if not exists recipe_product_ind_id uuid references public.products(id) on delete set null; -- versión individual (Paquete Pizza Individual)
alter table public.modifiers add column if not exists recipe_ingredient_id  uuid references public.ingredients(id) on delete set null; -- extras
alter table public.modifiers add column if not exists extra_qty             numeric(12,4);   -- extra: cantidad fija si el insumo no está en la receta
alter table public.modifiers add column if not exists recipe_factor         numeric(6,3) not null default 1;
alter table public.modifiers add column if not exists link_status           text;            -- auto | manual | ambiguo | sin_liga | no_aplica

-- Lo que se eligió, con identificador (además del texto que ya existe en mods)
alter table public.sale_items    add column if not exists mods_json jsonb;
alter table public.account_items add column if not exists mods_json jsonb;

-- ─── 2. Ligado automático por nombre ─────────────────────────────────
create or replace function public.inv_norm(t text) returns text
language sql immutable as $$
  select trim(regexp_replace(translate(lower(coalesce(t, '')), 'áéíóúüñ', 'aeiouun'), '\s+', ' ', 'g'))
$$;

-- ¿El nombre del producto y el de la opción se contienen uno al otro?
-- Ignora acentos, mayúsculas y letras dobles (Pepperoni = Peperoni, Espaguetti = Espagueti).
create or replace function public.inv_coincide(producto text, opcion text) returns boolean
language sql immutable as $$
  select length(b) >= 3 and (a like '%' || b || '%' or (length(a) >= 4 and b like '%' || a || '%'))
  from (select regexp_replace(inv_norm(producto), '(.)\1+', '\1', 'g') a,
               regexp_replace(regexp_replace(inv_norm(opcion), '^(pizza|pasta)\s+', ''), '(.)\1+', '\1', 'g') b) x
$$;

-- Liga los modificadores de Pizza & Totó que no tengan liga manual.
-- Devuelve cuántos quedaron en cada estado.
create or replace function public.inv_autoligar_modificadores()
returns table(estado text, total bigint)
language plpgsql security definer set search_path = public as $$
declare
  m      record;
  kind   text;
  cands  uuid[];
  cands_ind uuid[];
  ing    uuid[];
  clean  text;
begin
  for m in
    -- La sucursal del grupo se toma de los productos a los que está asignado
    -- (los grupos de Pizza & Totó no tienen branch_id). Si un grupo se comparte
    -- entre sucursales, se liga con la primera; al vender se busca el producto
    -- del mismo nombre en la sucursal de la venta.
    select mo.id, mo.name, g.name as gname, gb.branch_id
    from modifiers mo
    join modifier_groups g on g.id = mo.group_id
    join lateral (
      select coalesce(g.branch_id, min(p.branch_id::text)::uuid) as branch_id
      from product_modifier_group_assignments a
      join products p on p.id = a.product_id
      where a.group_id = g.id
    ) gb on true
    where gb.branch_id in ('aaaaaaaa-0000-0000-0000-000000000001',
                          'aaaaaaaa-0000-0000-0000-000000000003',
                          'aaaaaaaa-0000-0000-0000-000000000004')
      and coalesce(mo.link_status, '') <> 'manual'
  loop
    clean := inv_norm(m.name);
    kind := case
      when inv_norm(m.gname) ~ 'tipo de pasta'               then 'otro'   -- las recetas ya usan Pasta Mix
      when inv_norm(m.gname) ~ 'extra|adicional|agrega'      then 'extra'
      when inv_norm(m.gname) ~ 'bebida|refresco'             then 'bebida'
      when inv_norm(m.gname) ~ 'pasta|lasa|ensalada'         then 'pasta'
      when inv_norm(m.gname) ~ 'pizza|mitad|sabor'           then 'pizza'
      else 'otro' end;

    if kind = 'extra' then
      clean := trim(regexp_replace(clean, '^(extra|doble|adicional)\s+(de\s+)?', ''));
      select array_agg(i.id order by length(i.name)) into ing
      from ingredients i
      where i.active is not false and length(clean) >= 3
        and (inv_norm(i.name) like '%' || clean || '%' or clean like '%' || inv_norm(i.name) || '%');
      update modifiers set
        recipe_ingredient_id = ing[1], recipe_product_id = null, recipe_product_ind_id = null,
        link_status = case when ing is null then 'sin_liga'
                           when array_length(ing, 1) = 1 then 'auto' else 'ambiguo' end
      where id = m.id;
      continue;
    end if;

    if kind = 'otro' or clean in ('ninguno', 'ninguna', 'sin', 'normal', 'no') then
      update modifiers set link_status = 'no_aplica',
        recipe_product_id = null, recipe_product_ind_id = null, recipe_ingredient_id = null
      where id = m.id;
      continue;
    end if;

    -- Productos de la misma sucursal cuyo nombre contiene el de la opción
    select array_agg(p.id order by (regexp_replace(inv_norm(p.name), '^(pizza|pasta|ensalada)\s+', '') = clean) desc, length(p.name)) into cands
    from products p
    left join categories c on c.id = p.category_id
    where p.branch_id = m.branch_id and p.active
      and coalesce(p.is_combo, false) = false
      and inv_norm(c.name) !~ 'paquete|promo|combo'
      and inv_coincide(p.name, clean)
      and inv_norm(p.name) !~ 'individual'
      and case kind
            when 'pizza'  then inv_norm(c.name) ~ 'pizza'
            when 'pasta'  then inv_norm(c.name) ~ 'pasta|lasa|ensalada|entrada' or inv_norm(p.name) ~ 'pasta|lasa|ensalada'
            when 'bebida' then inv_norm(c.name) ~ 'bebida|refresco'
            else true end;

    cands_ind := null;
    if kind = 'pizza' then
      select array_agg(p.id order by length(p.name)) into cands_ind
      from products p
      where p.branch_id = m.branch_id and p.active
        and inv_coincide(p.name, clean)
        and inv_norm(p.name) ~ 'individual'
        and coalesce(p.is_combo, false) = false;
    end if;

    update modifiers set
      recipe_product_id     = cands[1],
      recipe_product_ind_id = cands_ind[1],
      recipe_ingredient_id  = null,
      link_status = case when cands is null then 'sin_liga'
                         when array_length(cands, 1) = 1 then 'auto' else 'ambiguo' end
    where id = m.id;
  end loop;

  return query
    select coalesce(mo.link_status, 'sin_revisar'), count(*)
    from modifiers mo
    where exists (select 1 from product_modifier_group_assignments a
                  join products p on p.id = a.product_id
                  where a.group_id = mo.group_id
                    and p.branch_id in ('aaaaaaaa-0000-0000-0000-000000000001',
                                        'aaaaaaaa-0000-0000-0000-000000000003',
                                        'aaaaaaaa-0000-0000-0000-000000000004'))
    group by 1 order by 1;
end $$;

-- ─── 3. Descuento ─────────────────────────────────────────────────────
create or replace function public.inv_descontar_receta(
  p_branch uuid, p_product uuid, p_units numeric, p_sale uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare r record; v_prod uuid := p_product;
begin
  if p_product is null or coalesce(p_units, 0) = 0 then return; end if;
  -- Grupos compartidos: usar el producto equivalente de la sucursal de la venta
  if not exists (select 1 from products where id = p_product and branch_id = p_branch) then
    select p2.id into v_prod
    from products p1 join products p2 on inv_norm(p2.name) = inv_norm(p1.name)
    where p1.id = p_product and p2.branch_id = p_branch
    order by p2.active desc limit 1;
    v_prod := coalesce(v_prod, p_product);
  end if;
  for r in select ingredient_id, quantity from recipes where product_id = v_prod loop
    perform inv_descontar_insumo(p_branch, r.ingredient_id, r.quantity * p_units, p_sale, p_note);
  end loop;
end $$;

create or replace function public.inv_descontar_insumo(
  p_branch uuid, p_ingredient uuid, p_qty numeric, p_sale uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_ingredient is null or coalesce(p_qty, 0) = 0 then return; end if;
  insert into inventory (branch_id, ingredient_id, quantity, updated_at)
  values (p_branch, p_ingredient, -p_qty, now())
  on conflict (branch_id, ingredient_id) do update
    set quantity = inventory.quantity - p_qty, updated_at = now();
  insert into inventory_movements (branch_id, ingredient_id, type, quantity, reference_id, notes, created_at)
  values (p_branch, p_ingredient, 'exit', -p_qty, p_sale, p_note, now());
end $$;

-- Trigger: receta del producto + receta de cada opción elegida
create or replace function public.fn_auto_deduct_inventory()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_branch   uuid;
  v_ind      boolean;
  v_note     text;
  base_factor numeric := 1;
  el         jsonb;
  mo         record;
  v_slot     int;
  v_half     boolean;
  slots_pizza int;
  rec        record;
  qty        numeric;
  pizza_prod uuid;
begin
  if current_setting('lopval.skip_inventory', true) = 'on' then return new; end if;
  select branch_id into v_branch from sales where id = new.sale_id;
  if v_branch is null or new.product_id is null then return new; end if;
  v_note := 'Venta: ' || coalesce(new.product_name, '');
  v_ind  := inv_norm(new.product_name) ~ 'individual';

  begin
    -- Opciones elegidas con su liga
    create temporary table if not exists _inv_mods (
      modifier_id uuid, grp text, slot int, is_half boolean, is_flavor boolean,
      prod uuid, ingr uuid, extra_qty numeric, factor numeric) on commit drop;
    truncate _inv_mods;

    if jsonb_typeof(new.mods_json) = 'array' then
      for el in select * from jsonb_array_elements(new.mods_json) loop
        select * into mo from modifiers where id = nullif(el->>'id', '')::uuid;
        if mo.id is null then continue; end if;
        v_slot := coalesce((regexp_match(inv_norm(el->>'group'), 'pizza\s*(\d+)'))[1]::int, 0);
        v_half := inv_norm(el->>'group') ~ 'mitad';
        insert into _inv_mods values (
          mo.id, el->>'group', v_slot, v_half,
          (not v_half) and inv_norm(el->>'group') ~ 'pizza|sabor',
          case when v_ind and mo.recipe_product_ind_id is not null then mo.recipe_product_ind_id else mo.recipe_product_id end,
          mo.recipe_ingredient_id, mo.extra_qty, coalesce(mo.recipe_factor, 1));
      end loop;
    end if;

    -- Si solo hay una pizza en el producto, las mitades sin número son de esa pizza
    select count(distinct slot) into slots_pizza from _inv_mods where is_flavor;
    if slots_pizza = 1 then
      update _inv_mods m set slot = (select min(x.slot) from _inv_mods x where x.is_flavor)
      where m.is_half and m.slot = 0;
    end if;

    -- Mitades parten en 2: 50% sabor principal + 50% mitad
    update _inv_mods f set factor = f.factor * 0.5
    where f.is_flavor and exists (select 1 from _inv_mods h where h.is_half and h.slot = f.slot);
    update _inv_mods m set factor = m.factor * 0.5 where m.is_half;
    -- Mitad sin sabor elegido en su lugar = mitad del producto base (pizza suelta)
    if exists (select 1 from _inv_mods h where h.is_half
               and not exists (select 1 from _inv_mods f where f.is_flavor and f.slot = h.slot)) then
      base_factor := 0.5;
    end if;

    -- 1) Receta del producto vendido (paquete: solo lo fijo, si tiene receta)
    perform inv_descontar_receta(v_branch, new.product_id, base_factor * new.quantity, new.sale_id, v_note);

    -- 2) Receta de cada opción ligada a producto
    for rec in select * from _inv_mods where prod is not null loop
      perform inv_descontar_receta(v_branch, rec.prod, rec.factor * new.quantity, new.sale_id,
                                   v_note || ' · ' || coalesce(rec.grp, 'opción'));
    end loop;

    -- 3) Extras ligados a insumo: misma cantidad que tiene ese insumo en la receta
    --    de la pizza/platillo de su lugar (o del producto vendido)
    for rec in select * from _inv_mods where ingr is not null and prod is null loop
      select x.prod into pizza_prod from _inv_mods x where x.is_flavor and x.slot = rec.slot limit 1;
      select r.quantity into qty from recipes r
      where r.ingredient_id = rec.ingr and r.product_id = coalesce(pizza_prod, new.product_id);
      qty := coalesce(qty, rec.extra_qty);
      if qty is null then
        insert into inventory_errors (sale_id, product_id, product_name, error)
        values (new.sale_id, new.product_id, new.product_name,
                'Extra sin cantidad: el insumo no está en la receta y la opción no tiene cantidad fija');
      else
        perform inv_descontar_insumo(v_branch, rec.ingr, qty * rec.factor * new.quantity, new.sale_id, v_note || ' · extra');
      end if;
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

revoke all on function public.inv_autoligar_modificadores() from public, anon;
grant execute on function public.inv_autoligar_modificadores() to authenticated;
revoke all on function public.inv_descontar_receta(uuid, uuid, numeric, uuid, text) from public, anon, authenticated;
revoke all on function public.inv_descontar_insumo(uuid, uuid, numeric, uuid, text) from public, anon, authenticated;

commit;

-- ─── 4. Ligar ahora (correr aparte y revisar el resultado) ───────────
select * from public.inv_autoligar_modificadores();

-- Lista para revisar lo que no se ligó o tiene varias opciones:
-- (más fácil: Admin → Ligas inventario)
