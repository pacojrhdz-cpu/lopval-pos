-- ══════════════════════════════════════════════════════════════════════
--  ASISTENCIA V2 — Solo sucursales Pizza & Totó
--  (Matilde 001, Puebla 003, Explanada Pachuca 004)
--  Foviste (002) y Portón (005) siguen con el reloj anterior sin cambios.
--
--  Ejecutar UNA vez en Supabase → SQL Editor. Todo va en una transacción:
--  si algo falla, no se aplica nada.
-- ══════════════════════════════════════════════════════════════════════
begin;

create extension if not exists pgcrypto;

-- ─── 1. Qué sucursales usan el sistema nuevo ─────────────────────────
alter table public.branches add column if not exists asistencia_v2 boolean not null default false;

update public.branches set asistencia_v2 = true
where id in ('aaaaaaaa-0000-0000-0000-000000000001',   -- Matilde (Pizza & Totó)
             'aaaaaaaa-0000-0000-0000-000000000003',   -- Puebla
             'aaaaaaaa-0000-0000-0000-000000000004');  -- Explanada Pachuca

-- Helpers
create or replace function public.asist_es_v2(p_branch uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select asistencia_v2 from branches where id = p_branch), false)
$$;

create or replace function public.asist_es_gestor()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles
                 where id = auth.uid() and role in ('admin','manager','encargado'))
$$;

create or replace function public.asist_es_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

-- ─── 2. Configuración por sucursal ───────────────────────────────────
create table if not exists public.attendance_settings (
  branch_id          uuid primary key references public.branches(id) on delete cascade,
  open_time          time    not null default '12:00',
  close_time         time    not null default '21:00',
  lunch_minutes      int     not null default 60  check (lunch_minutes between 0 and 180),
  lunch_min_hours    numeric(4,2) not null default 6 check (lunch_min_hours >= 0),  -- comida se descuenta si el turno dura al menos esto
  weekly_max_hours   numeric(5,2) not null default 46 check (weekly_max_hours > 0), -- tope legal semanal (46 h en 2027)
  late_tolerance_min int     not null default 10  check (late_tolerance_min between 0 and 120),
  max_shift_hours    numeric(4,2) not null default 14 check (max_shift_hours between 4 and 24), -- más de esto sin salida = "salida faltante"
  require_photo      boolean not null default true,
  updated_at         timestamptz not null default now(),
  updated_by         uuid
);

-- Tope 48 h mientras siga 2026; cambiar a 46 el 1 de enero de 2027 (Configuración)
insert into public.attendance_settings (branch_id, open_time, close_time, weekly_max_hours) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '13:00', '21:00', 48),   -- Matilde
  ('aaaaaaaa-0000-0000-0000-000000000003', '12:00', '21:00', 48),   -- Puebla
  ('aaaaaaaa-0000-0000-0000-000000000004', '12:00', '21:00', 48)    -- Explanada
on conflict (branch_id) do nothing;

-- ─── 3. Empleados: tipo, días, horario propio y PIN cifrado ──────────
alter table public.employees alter column pin drop not null;
alter table public.employees add column if not exists pin_hash        text;
alter table public.employees add column if not exists employment_type text not null default 'completo';
alter table public.employees add column if not exists work_days       int[];     -- 1=Lun … 7=Dom; null = todos
alter table public.employees add column if not exists shift_start     time;      -- null = horario de la sucursal
alter table public.employees add column if not exists shift_end       time;

do $$ begin
  alter table public.employees add constraint employees_employment_type_chk
    check (employment_type in ('completo','fin_semana'));
exception when duplicate_object then null; end $$;

-- Cifrar los PIN actuales de Pizza & Totó y borrar el texto plano
update public.employees
set pin_hash = crypt(pin, gen_salt('bf')),
    pin      = null
where pin is not null
  and public.asist_es_v2(branch_id);

-- ─── 4. Turnos y bitácora ─────────────────────────────────────────────
create table if not exists public.attendance_shifts (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id) on delete cascade,
  branch_id          uuid not null references public.branches(id),
  work_date          date not null,                 -- fecha local (México) de la entrada
  check_in           timestamptz not null,
  check_out          timestamptz,
  check_in_photo     text,
  check_out_photo    text,
  scheduled_start    time,
  late_minutes       int  not null default 0,
  worked_minutes     int,                           -- salida − entrada
  lunch_minutes      int,                           -- comida descontada (se congela al cerrar)
  paid_minutes       int,                           -- worked − lunch
  status             text not null default 'abierto'
                     check (status in ('abierto','cerrado','salida_faltante','anulado')),
  corrected          boolean not null default false,
  imported           boolean not null default false,
  created_at         timestamptz not null default now()
);
create index if not exists idx_ashifts_emp    on public.attendance_shifts(employee_id, check_in desc);
create index if not exists idx_ashifts_branch on public.attendance_shifts(branch_id, work_date);
-- Un empleado no puede tener dos turnos abiertos
create unique index if not exists uq_ashifts_open
  on public.attendance_shifts(employee_id) where status = 'abierto';

create table if not exists public.attendance_events (
  id           uuid primary key default gen_random_uuid(),
  shift_id     uuid references public.attendance_shifts(id) on delete cascade,
  employee_id  uuid references public.employees(id) on delete cascade,
  branch_id    uuid references public.branches(id),
  event        text not null
               check (event in ('entrada','salida','correccion','alta_manual','anulacion',
                                'salida_faltante','pin_fallido')),
  at           timestamptz not null default now(),
  actor        uuid,          -- usuario con sesión (cajero o admin)
  reason       text,
  detail       jsonb
);
create index if not exists idx_aevents_branch on public.attendance_events(branch_id, at desc);
create index if not exists idx_aevents_shift  on public.attendance_events(shift_id);

-- ─── 5. Cálculos ──────────────────────────────────────────────────────
-- Recalcula minutos, comida y retardo de un turno a partir de sus horas
create or replace function public.asist_recalcular(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  s   attendance_shifts;
  cfg attendance_settings;
  emp employees;
  w int; l int; sched time; local_in time;
begin
  select * into s from attendance_shifts where id = p_shift;
  select * into cfg from attendance_settings where branch_id = s.branch_id;
  select * into emp from employees where id = s.employee_id;

  sched    := coalesce(emp.shift_start, cfg.open_time);
  local_in := (s.check_in at time zone 'America/Mexico_City')::time;

  update attendance_shifts set
    work_date       = (s.check_in at time zone 'America/Mexico_City')::date,
    scheduled_start = sched,
    late_minutes    = case
                        when sched is null then 0
                        when extract(epoch from (local_in - sched)) / 60 > coalesce(cfg.late_tolerance_min, 0)
                          then floor(extract(epoch from (local_in - sched)) / 60)::int
                        else 0 end
  where id = p_shift;

  if s.check_out is not null then
    w := floor(extract(epoch from (s.check_out - s.check_in)) / 60)::int;
    l := case when w >= coalesce(cfg.lunch_min_hours, 6) * 60 then coalesce(cfg.lunch_minutes, 60) else 0 end;
    update attendance_shifts set
      worked_minutes = w,
      lunch_minutes  = l,
      paid_minutes   = greatest(w - l, 0)
    where id = p_shift;
  else
    update attendance_shifts set worked_minutes = null, lunch_minutes = null, paid_minutes = null
    where id = p_shift;
  end if;
end $$;

-- Marca como "salida faltante" los turnos abiertos demasiado tiempo
create or replace function public.asist_marcar_vencidos(p_branch uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  for r in
    select s.id, s.employee_id, s.branch_id
    from attendance_shifts s
    join attendance_settings c on c.branch_id = s.branch_id
    where s.status = 'abierto'
      and (p_branch is null or s.branch_id = p_branch)
      and now() - s.check_in > make_interval(mins => (c.max_shift_hours * 60)::int)
  loop
    update attendance_shifts set status = 'salida_faltante' where id = r.id;
    insert into attendance_events (shift_id, employee_id, branch_id, event, reason)
    values (r.id, r.employee_id, r.branch_id, 'salida_faltante', 'Turno abierto más tiempo del permitido');
    n := n + 1;
  end loop;
  return n;
end $$;

-- ─── 6. RELOJ: la única forma de checar ──────────────────────────────
-- Requiere sesión iniciada (computadora de caja). Usa la hora del servidor.
create or replace function public.asistencia_checar(p_branch uuid, p_pin text, p_photo text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cfg     attendance_settings;
  emp     employees;
  s       attendance_shifts;
  last_at timestamptz;
  fails   int;
  new_id  uuid;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión iniciada en la sucursal';
  end if;
  if not asist_es_v2(p_branch) then
    raise exception 'Esta sucursal no usa el reloj nuevo';
  end if;
  if p_pin !~ '^\d{4}$' then
    raise exception 'PIN inválido';
  end if;

  select * into cfg from attendance_settings where branch_id = p_branch;
  if cfg.require_photo and p_photo is null then
    -- No bloqueamos: se registra y queda marcado "sin foto"
    null;
  end if;

  -- Freno a intentos: 8 PIN fallidos en 5 min bloquean la sucursal 5 min
  select count(*) into fails from attendance_events
  where branch_id = p_branch and event = 'pin_fallido' and at > now() - interval '5 minutes';
  if fails >= 8 then
    raise exception 'Demasiados intentos. Espera 5 minutos.';
  end if;

  select * into emp from employees
  where branch_id = p_branch and active = true
    and pin_hash is not null and pin_hash = crypt(p_pin, pin_hash)
  limit 1;

  if emp.id is null then
    -- Se devuelve (no se lanza error) para que el intento fallido sí quede guardado
    insert into attendance_events (branch_id, event, actor) values (p_branch, 'pin_fallido', auth.uid());
    return jsonb_build_object('error', 'PIN incorrecto');
  end if;

  -- Evita doble toque: 2 minutos entre checadas del mismo empleado
  select max(at) into last_at from attendance_events
  where employee_id = emp.id and event in ('entrada','salida');
  if last_at is not null and now() - last_at < interval '2 minutes' then
    raise exception 'Ya registraste hace un momento. Espera 2 minutos.';
  end if;

  perform asist_marcar_vencidos(p_branch);

  select * into s from attendance_shifts where employee_id = emp.id and status = 'abierto';

  if s.id is not null then
    -- SALIDA
    update attendance_shifts set check_out = now(), check_out_photo = p_photo, status = 'cerrado'
    where id = s.id;
    perform asist_recalcular(s.id);
    insert into attendance_events (shift_id, employee_id, branch_id, event, actor, detail)
    values (s.id, emp.id, p_branch, 'salida', auth.uid(), jsonb_build_object('foto', p_photo is not null));
    select * into s from attendance_shifts where id = s.id;
    return jsonb_build_object(
      'accion', 'salida', 'nombre', emp.name, 'hora', s.check_out,
      'entrada', s.check_in, 'minutos_pagados', s.paid_minutes);
  else
    -- ENTRADA
    insert into attendance_shifts (employee_id, branch_id, work_date, check_in, check_in_photo, status)
    values (emp.id, p_branch, (now() at time zone 'America/Mexico_City')::date, now(), p_photo, 'abierto')
    returning id into new_id;
    perform asist_recalcular(new_id);
    insert into attendance_events (shift_id, employee_id, branch_id, event, actor, detail)
    values (new_id, emp.id, p_branch, 'entrada', auth.uid(), jsonb_build_object('foto', p_photo is not null));
    select * into s from attendance_shifts where id = new_id;
    return jsonb_build_object(
      'accion', 'entrada', 'nombre', emp.name, 'hora', s.check_in,
      'retardo_min', s.late_minutes,
      'dia_no_programado', emp.work_days is not null
        and not (extract(isodow from (now() at time zone 'America/Mexico_City'))::int = any(emp.work_days)));
  end if;
end $$;

-- ─── 7. Correcciones (solo admin / encargado) ────────────────────────
-- p_shift null = alta manual de un turno (p_employee obligatorio)
create or replace function public.asistencia_corregir(
  p_shift uuid, p_employee uuid, p_check_in timestamptz, p_check_out timestamptz, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  antes jsonb; s attendance_shifts; emp employees; sid uuid;
begin
  if not asist_es_gestor() then raise exception 'Sin permiso'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  if p_check_in is null then raise exception 'La entrada es obligatoria'; end if;
  if p_check_out is not null and p_check_out <= p_check_in then
    raise exception 'La salida debe ser después de la entrada';
  end if;

  if p_shift is null then
    select * into emp from employees where id = p_employee;
    if emp.id is null or not asist_es_v2(emp.branch_id) then raise exception 'Empleado no válido'; end if;
    insert into attendance_shifts (employee_id, branch_id, work_date, check_in, check_out, status, corrected)
    values (emp.id, emp.branch_id, (p_check_in at time zone 'America/Mexico_City')::date,
            p_check_in, p_check_out,
            case when p_check_out is null then 'abierto' else 'cerrado' end, true)
    returning id into sid;
    perform asist_recalcular(sid);
    insert into attendance_events (shift_id, employee_id, branch_id, event, actor, reason, detail)
    values (sid, emp.id, emp.branch_id, 'alta_manual', auth.uid(), p_reason,
            jsonb_build_object('entrada', p_check_in, 'salida', p_check_out));
    return sid;
  end if;

  select * into s from attendance_shifts where id = p_shift;
  if s.id is null then raise exception 'Turno no encontrado'; end if;
  antes := jsonb_build_object('entrada', s.check_in, 'salida', s.check_out, 'estado', s.status);

  update attendance_shifts set
    check_in  = p_check_in,
    check_out = p_check_out,
    status    = case when p_check_out is null then 'abierto' else 'cerrado' end,
    corrected = true
  where id = p_shift;
  perform asist_recalcular(p_shift);

  insert into attendance_events (shift_id, employee_id, branch_id, event, actor, reason, detail)
  values (p_shift, s.employee_id, s.branch_id, 'correccion', auth.uid(), p_reason,
          jsonb_build_object('antes', antes,
                             'despues', jsonb_build_object('entrada', p_check_in, 'salida', p_check_out)));
  return p_shift;
end $$;

create or replace function public.asistencia_anular(p_shift uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare s attendance_shifts;
begin
  if not asist_es_gestor() then raise exception 'Sin permiso'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  select * into s from attendance_shifts where id = p_shift;
  if s.id is null then raise exception 'Turno no encontrado'; end if;
  update attendance_shifts set status = 'anulado', corrected = true where id = p_shift;
  insert into attendance_events (shift_id, employee_id, branch_id, event, actor, reason, detail)
  values (p_shift, s.employee_id, s.branch_id, 'anulacion', auth.uid(), p_reason,
          jsonb_build_object('entrada', s.check_in, 'salida', s.check_out, 'estado', s.status));
end $$;

-- Asignar / cambiar PIN (se guarda cifrado; único dentro de la sucursal)
create or replace function public.asistencia_set_pin(p_employee uuid, p_pin text)
returns void language plpgsql security definer set search_path = public as $$
declare emp employees;
begin
  if not asist_es_gestor() then raise exception 'Sin permiso'; end if;
  if p_pin !~ '^\d{4}$' then raise exception 'El PIN debe tener 4 dígitos'; end if;
  select * into emp from employees where id = p_employee;
  if emp.id is null then raise exception 'Empleado no encontrado'; end if;
  if not asist_es_v2(emp.branch_id) then raise exception 'La sucursal no usa el reloj nuevo'; end if;
  if exists (select 1 from employees
             where branch_id = emp.branch_id and id <> emp.id and active
               and pin_hash is not null and pin_hash = crypt(p_pin, pin_hash)) then
    raise exception 'Ese PIN ya lo usa otro empleado de la sucursal';
  end if;
  update employees set pin_hash = crypt(p_pin, gen_salt('bf')), pin = null where id = p_employee;
end $$;

-- ─── 8. Pasar registros anteriores de Pizza & Totó ───────────────────
insert into public.attendance_shifts
  (employee_id, branch_id, work_date, check_in, check_out, status, imported)
select a.employee_id, coalesce(a.branch_id, e.branch_id), a.work_date, a.check_in, a.check_out,
       case when a.check_out is null then 'salida_faltante' else 'cerrado' end, true
from public.attendance a
join public.employees e on e.id = a.employee_id
where a.check_in is not null
  and public.asist_es_v2(coalesce(a.branch_id, e.branch_id))
  and not exists (select 1 from public.attendance_shifts s
                  where s.employee_id = a.employee_id and s.check_in = a.check_in);

do $$ declare r record; begin
  for r in select id from public.attendance_shifts where imported loop
    perform public.asist_recalcular(r.id);
  end loop;
end $$;

-- ─── 9. Permisos (RLS) ────────────────────────────────────────────────
alter table public.attendance_settings enable row level security;
alter table public.attendance_shifts   enable row level security;
alter table public.attendance_events   enable row level security;

drop policy if exists "asist_settings_read"  on public.attendance_settings;
drop policy if exists "asist_settings_write" on public.attendance_settings;
create policy "asist_settings_read"  on public.attendance_settings for select to authenticated using (true);
create policy "asist_settings_write" on public.attendance_settings for update to authenticated
  using (public.asist_es_admin()) with check (public.asist_es_admin());

-- Turnos y bitácora: solo lectura para admin/encargado. Escritura solo vía funciones.
drop policy if exists "asist_shifts_read" on public.attendance_shifts;
drop policy if exists "asist_events_read" on public.attendance_events;
create policy "asist_shifts_read" on public.attendance_shifts for select to authenticated using (public.asist_es_gestor());
create policy "asist_events_read" on public.attendance_events for select to authenticated using (public.asist_es_gestor());

-- employees: Pizza & Totó deja de ser visible sin sesión.
-- Foviste/Portón conservan exactamente el comportamiento anterior.
drop policy if exists "anon_read_employees" on public.employees;
create policy "anon_read_employees" on public.employees for select to anon
  using (active = true and not public.asist_es_v2(branch_id));

drop policy if exists "auth_full_employees" on public.employees;
create policy "auth_full_employees" on public.employees for all to authenticated
  using (public.asist_es_gestor() or not public.asist_es_v2(branch_id))
  with check (public.asist_es_gestor() or not public.asist_es_v2(branch_id));

-- attendance (tabla vieja): ya no se puede escribir en filas de Pizza & Totó sin sesión
drop policy if exists "anon_read_attendance"   on public.attendance;
drop policy if exists "anon_insert_attendance" on public.attendance;
drop policy if exists "anon_update_attendance" on public.attendance;
create policy "anon_read_attendance"   on public.attendance for select to anon
  using (not public.asist_es_v2(branch_id));
create policy "anon_insert_attendance" on public.attendance for insert to anon
  with check (not public.asist_es_v2(branch_id));
create policy "anon_update_attendance" on public.attendance for update to anon
  using (not public.asist_es_v2(branch_id)) with check (not public.asist_es_v2(branch_id));

-- Funciones: quién puede llamarlas
revoke all on function public.asistencia_checar(uuid, text, text)                                   from public, anon;
revoke all on function public.asistencia_corregir(uuid, uuid, timestamptz, timestamptz, text)       from public, anon;
revoke all on function public.asistencia_anular(uuid, text)                                         from public, anon;
revoke all on function public.asistencia_set_pin(uuid, text)                                        from public, anon;
revoke all on function public.asist_recalcular(uuid)                                                from public, anon, authenticated;
revoke all on function public.asist_marcar_vencidos(uuid)                                           from public, anon;
grant execute on function public.asistencia_checar(uuid, text, text)                               to authenticated;
grant execute on function public.asistencia_corregir(uuid, uuid, timestamptz, timestamptz, text)   to authenticated;
grant execute on function public.asistencia_anular(uuid, text)                                     to authenticated;
grant execute on function public.asistencia_set_pin(uuid, text)                                    to authenticated;
grant execute on function public.asist_marcar_vencidos(uuid)                                       to authenticated;

-- ─── 10. Fotos (Storage, bucket privado) ─────────────────────────────
insert into storage.buckets (id, name, public) values ('asistencia', 'asistencia', false)
on conflict (id) do nothing;

drop policy if exists "asist_fotos_subir" on storage.objects;
drop policy if exists "asist_fotos_ver"   on storage.objects;
create policy "asist_fotos_subir" on storage.objects for insert to authenticated
  with check (bucket_id = 'asistencia');
create policy "asist_fotos_ver" on storage.objects for select to authenticated
  using (bucket_id = 'asistencia' and public.asist_es_gestor());

commit;

-- ─── Verificación (correr aparte) ─────────────────────────────────────
-- select b.name, s.* from attendance_settings s join branches b on b.id = s.branch_id;
-- select name, branch_id, pin is null as pin_borrado, pin_hash is not null as pin_cifrado
--   from employees order by branch_id, name;
-- select count(*) as turnos_importados from attendance_shifts where imported;
