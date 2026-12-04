-- Aurevon — phone and social sign-in profiles, chauffeur ride requests and driver dispatch.
-- Ride pricing mirrors src/lib/rides.ts (hourly rate × hours + 8% tax).

-- ================================================================ profiles: phone & social sign-in
alter table public.profiles
  add column if not exists avatar_url    text    not null default '',
  add column if not exists driver_online boolean not null default false;

-- New auth user → profile. Phone sign-ups have no email; Google/Facebook send a name and picture.
-- auth.users.phone is stored without '+', e.g. 2348012345678.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  insert into public.profiles (id, email, phone, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    case when coalesce(new.phone, '') = '' then '' when new.phone like '+%' then new.phone else '+' || new.phone end,
    coalesce(nullif(m ->> 'full_name', ''), nullif(m ->> 'name', ''), ''),
    coalesce(nullif(m ->> 'avatar_url', ''), nullif(m ->> 'picture', ''), '')
  )
  on conflict (id) do nothing;
  return new;
end $$;

-- Same rules as before, plus: phone-only accounts may add a contact email (once), and only drivers go online.
create or replace function public.protect_profile_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;           -- service role / SQL editor
  if old.email <> '' then
    new.email := old.email;
  elsif new.email <> '' and new.email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address.';
  end if;
  new.email := lower(new.email);
  if not public.is_staff() then
    new.role := old.role;
    new.licence_verified_at := old.licence_verified_at;
    new.notes := old.notes;
    new.blocked_at := old.blocked_at;
  elsif not public.is_admin() then
    new.role := old.role;                                    -- only admins change roles
  end if;
  if new.role <> 'driver' then new.driver_online := false; end if;
  return new;
end $$;

create or replace function public.is_driver() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'driver', false)
$$;

-- ================================================================ rides
create type public.ride_status as enum ('requested', 'accepted', 'in_progress', 'completed', 'cancelled');

-- Chauffeur service levels. The driver brings a vehicle of this class, so rides don't
-- take cars out of the self-drive rental fleet.
create table public.ride_classes (
  id             text primary key,
  name           text not null,
  description    text not null default '',
  seats          int  not null check (seats between 1 and 14),
  price_per_hour int  not null check (price_per_hour > 0),
  min_hours      int  not null default 1 check (min_hours between 1 and 12),
  active         boolean not null default true,
  sort           int  not null default 0
);

insert into public.ride_classes (id, name, description, seats, price_per_hour, min_hours, sort) values
  ('executive-suv',  'Executive SUV',  'Toyota Land Cruiser Prado, LC300 or similar', 6, 45000, 1, 1),
  ('luxury-suv',     'Luxury SUV',     'Cadillac Escalade, Mercedes-Benz GLE or similar', 6, 90000, 2, 2),
  ('people-carrier', 'People carrier', 'Mercedes-Benz V-Class, Toyota Granvia or similar', 7, 60000, 2, 3)
on conflict (id) do nothing;

create table public.rides (
  id               text primary key default 'RD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  customer_id      uuid not null references public.profiles on delete restrict,
  driver_id        uuid references public.profiles on delete set null,
  ride_class_id    text not null references public.ride_classes,
  ride_class_name  text not null,
  pickup_address   text not null check (char_length(btrim(pickup_address)) between 3 and 300),
  dropoff_address  text not null check (char_length(btrim(dropoff_address)) between 3 and 300),
  scheduled_at     timestamptz not null,
  ends_at          timestamptz not null check (ends_at > scheduled_at),
  is_asap          boolean not null default false,
  hours            int  not null check (hours between 1 and 12),
  passengers       int  not null check (passengers between 1 and 14),
  notes            text not null default '' check (char_length(notes) <= 500),
  -- price snapshot (never recomputed after creation)
  unit_price       int  not null,
  tax_amount       int  not null,
  total_amount     int  not null,
  status           public.ride_status not null default 'requested',
  payment_status   public.payment_status not null default 'unpaid',
  -- contact snapshots, so customers and drivers never need to read each other's profiles
  customer_name    text not null,
  customer_phone   text not null,
  customer_email   text not null default '',
  driver_name      text,
  driver_phone     text,
  cancelled_by     text check (cancelled_by in ('customer', 'driver', 'staff', 'system')),
  cancel_reason    text,
  accepted_at      timestamptz,
  started_at       timestamptz,
  completed_at     timestamptz,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index on public.rides (status, scheduled_at);
create index on public.rides (customer_id, scheduled_at desc);
create index on public.rides (driver_id, scheduled_at desc);
create trigger rides_touch before update on public.rides for each row execute function public.touch_updated_at();

-- A driver who declines a request stops seeing it.
create table public.ride_rejections (
  ride_id    text not null references public.rides on delete cascade,
  driver_id  uuid not null references public.profiles on delete cascade,
  reason     text not null default '',
  created_at timestamptz not null default now(),
  primary key (ride_id, driver_id)
);

-- Heartbeat for the driver request board (drivers can't read unassigned ride rows directly).
create table public.ride_board (
  id         int primary key default 1 check (id = 1),
  changed_at timestamptz not null default now()
);
insert into public.ride_board default values;

alter table public.notifications_outbox add column if not exists ride_id text references public.rides on delete cascade;

-- ---------------------------------------------------------------- RLS
alter table public.ride_classes    enable row level security;
alter table public.rides           enable row level security;
alter table public.ride_rejections enable row level security;
alter table public.ride_board      enable row level security;

create policy "ride_classes: public read" on public.ride_classes for select using (active or public.is_staff());
create policy "ride_classes: manager write" on public.ride_classes for all using (public.is_manager()) with check (public.is_manager());
-- Customers see their own rides, drivers the rides assigned to them, staff everything.
-- Open requests reach drivers through open_ride_requests(), which leaves out the customer's contact details.
-- All writes go through the functions below.
create policy "rides: own, assigned or staff" on public.rides for select
  using (customer_id = auth.uid() or driver_id = auth.uid() or public.is_staff());
create policy "ride_rejections: own or staff" on public.ride_rejections for select
  using (driver_id = auth.uid() or public.is_staff());
create policy "ride_board: drivers and staff" on public.ride_board for select
  using (public.is_driver() or public.is_staff());

-- ---------------------------------------------------------------- helpers
create or replace function public.driver_is_free(p_driver uuid, p_from timestamptz, p_to timestamptz, p_ignore text default null)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
    select 1 from public.rides r
    where r.driver_id = p_driver and r.status in ('accepted', 'in_progress')
      and r.id is distinct from p_ignore
      and tstzrange(r.scheduled_at, r.ends_at, '[)') && tstzrange(p_from, p_to, '[)'))
$$;

create or replace function public.ride_time_text(p_ride public.rides) returns text
language sql stable as $$
  select case when p_ride.is_asap then 'as soon as possible'
              else to_char(p_ride.scheduled_at at time zone 'Africa/Lagos', 'Dy DD Mon, HH12:MI AM') end
$$;

-- ---------------------------------------------------------------- customer: request / cancel / reschedule
-- p_scheduled_at null = "now" (as soon as possible).
create or replace function public.request_ride(
  p_class_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz, p_hours int, p_passengers int,
  p_notes text default '', p_contact jsonb default '{}'
) returns public.rides
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_class public.ride_classes;
  v_asap boolean := p_scheduled_at is null;
  v_at timestamptz := coalesce(p_scheduled_at, now());
  v_name text := btrim(coalesce(p_contact ->> 'fullName', ''));
  v_phone text := btrim(coalesce(p_contact ->> 'phone', ''));
  v_email text := lower(btrim(coalesce(p_contact ->> 'email', '')));
  v_base int;
  v_tax int;
  r public.rides;
begin
  if v_uid is null then raise exception 'Please sign in to request a ride.'; end if;
  select * into v_profile from public.profiles where id = v_uid;
  if v_profile.blocked_at is not null then raise exception 'Your account can’t request rides right now. Please contact us.'; end if;

  select * into v_class from public.ride_classes where id = p_class_id and active;
  if not found then raise exception 'That vehicle class isn’t available.'; end if;
  if p_hours is null or p_hours < v_class.min_hours or p_hours > 12 then
    raise exception 'Book the % for % to 12 hours.', v_class.name, v_class.min_hours;
  end if;
  if p_passengers is null or p_passengers < 1 or p_passengers > v_class.seats then
    raise exception 'The % seats up to % passengers.', v_class.name, v_class.seats;
  end if;
  if char_length(btrim(coalesce(p_pickup, ''))) < 3 then raise exception 'Enter the pick-up address.'; end if;
  if char_length(btrim(coalesce(p_dropoff, ''))) < 3 then raise exception 'Enter the drop-off address.'; end if;
  if char_length(coalesce(p_notes, '')) > 500 then raise exception 'Keep notes for the driver under 500 characters.'; end if;
  if char_length(v_name) < 2 then raise exception 'Enter the passenger’s name.'; end if;
  if v_phone !~ '^\+?[0-9 ()-]{7,20}$' then raise exception 'Enter a phone number the driver can call.'; end if;
  if v_email <> '' and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Enter a valid email address.'; end if;
  if not v_asap and v_at < now() + interval '30 minutes' then
    raise exception 'Schedule rides at least 30 minutes ahead, or choose “Now”.';
  end if;
  if v_at > now() + interval '90 days' then raise exception 'Rides can be scheduled up to 90 days ahead.'; end if;
  if (select count(*) from public.rides where customer_id = v_uid and status = 'requested') >= 3 then
    raise exception 'You already have 3 rides waiting for a driver. Cancel one or wait for a driver to accept.';
  end if;

  v_base := v_class.price_per_hour * p_hours;
  v_tax := round(v_base * 0.08)::int;
  insert into public.rides (
    customer_id, ride_class_id, ride_class_name, pickup_address, dropoff_address, scheduled_at, ends_at, is_asap,
    hours, passengers, notes, unit_price, tax_amount, total_amount, customer_name, customer_phone, customer_email
  ) values (
    v_uid, v_class.id, v_class.name, btrim(p_pickup), btrim(p_dropoff), v_at, v_at + make_interval(hours => p_hours), v_asap,
    p_hours, p_passengers, btrim(coalesce(p_notes, '')), v_class.price_per_hour, v_tax, v_base + v_tax,
    v_name, v_phone, coalesce(nullif(v_email, ''), v_profile.email)
  ) returning * into r;

  -- Fill gaps in the profile from the first ride (phone sign-ups have no name yet).
  update public.profiles
  set full_name = case when full_name = '' then v_name else full_name end,
      phone = case when phone = '' then v_phone else phone end
  where id = v_uid and (full_name = '' or phone = '');

  perform public.log_action('ride.requested', 'ride', r.id, jsonb_build_object('class', v_class.id, 'scheduled_at', v_at));
  return r;
end $$;

-- Customers cancel their own rides before they start; staff can cancel any open ride.
create or replace function public.cancel_ride(p_id text, p_reason text default '') returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides; v_by text;
begin
  select * into r from public.rides where id = p_id for update;
  if not found then raise exception 'Ride not found.'; end if;
  if public.is_staff() then v_by := 'staff';
  elsif r.customer_id = auth.uid() then v_by := 'customer';
  else raise exception 'Ride not found.';
  end if;
  if not (r.status in ('requested', 'accepted') or (v_by = 'staff' and r.status = 'in_progress')) then
    raise exception 'This ride can no longer be cancelled.';
  end if;
  update public.rides
  set status = 'cancelled', cancelled_by = v_by, cancel_reason = nullif(btrim(coalesce(p_reason, '')), ''), cancelled_at = now(),
      payment_status = case when payment_status = 'paid' then 'refunded'::public.payment_status else payment_status end
  where id = p_id returning * into r;
  perform public.log_action('ride.cancelled', 'ride', r.id, jsonb_build_object('by', v_by, 'reason', r.cancel_reason));
  return r;
end $$;

-- A new time goes back to every driver (the assigned driver may not be free).
create or replace function public.reschedule_ride(p_id text, p_scheduled_at timestamptz) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_id for update;
  if not found or not (r.customer_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status not in ('requested', 'accepted') then raise exception 'Only rides that haven’t started can be rescheduled.'; end if;
  if p_scheduled_at is null or p_scheduled_at < now() + interval '30 minutes' then
    raise exception 'Choose a time at least 30 minutes from now.';
  end if;
  if p_scheduled_at > now() + interval '90 days' then raise exception 'Rides can be scheduled up to 90 days ahead.'; end if;
  if p_scheduled_at = r.scheduled_at then return r; end if;

  delete from public.ride_rejections where ride_id = p_id;  -- drivers who declined the old time may take the new one
  update public.rides
  set scheduled_at = p_scheduled_at, ends_at = p_scheduled_at + make_interval(hours => r.hours), is_asap = false,
      status = 'requested', driver_id = null, driver_name = null, driver_phone = null, accepted_at = null
  where id = p_id returning * into r;
  perform public.log_action('ride.rescheduled', 'ride', r.id, jsonb_build_object('scheduled_at', p_scheduled_at));
  return r;
end $$;

-- ---------------------------------------------------------------- driver: request board, accept / reject / start / complete
create or replace function public.open_ride_requests()
returns table (
  id text, ride_class_id text, ride_class_name text, pickup_address text, dropoff_address text, scheduled_at timestamptz,
  ends_at timestamptz, is_asap boolean, hours int, passengers int, notes text, total_amount int, customer_first_name text,
  created_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select r.id, r.ride_class_id, r.ride_class_name, r.pickup_address, r.dropoff_address, r.scheduled_at, r.ends_at, r.is_asap,
         r.hours, r.passengers, r.notes, r.total_amount, split_part(r.customer_name, ' ', 1), r.created_at
  from public.rides r
  where public.is_driver() and r.status = 'requested' and r.ends_at > now()
    and not exists (select 1 from public.ride_rejections x where x.ride_id = r.id and x.driver_id = auth.uid())
  order by r.is_asap desc, r.scheduled_at
  limit 100
$$;

-- First driver to accept gets the ride (the row lock makes a second accept wait, then fail).
create or replace function public.accept_ride(p_id text) returns public.rides
language plpgsql security definer set search_path = public as $$
declare v_me public.profiles; r public.rides;
begin
  if not public.is_driver() then raise exception 'Driver accounts only.'; end if;
  select * into v_me from public.profiles where id = auth.uid();
  if not v_me.driver_online then raise exception 'Go online to accept rides.'; end if;
  select * into r from public.rides where id = p_id for update;
  if not found or r.status <> 'requested' then raise exception 'This ride was just taken by another driver or cancelled.'; end if;
  if exists (select 1 from public.ride_rejections where ride_id = p_id and driver_id = auth.uid()) then
    raise exception 'You declined this ride.';
  end if;
  if not public.driver_is_free(auth.uid(), r.scheduled_at, r.ends_at, r.id) then
    raise exception 'You already have a ride at that time.';
  end if;
  update public.rides
  set status = 'accepted', driver_id = auth.uid(), driver_name = coalesce(nullif(v_me.full_name, ''), 'Your driver'),
      driver_phone = v_me.phone, accepted_at = now()
  where id = p_id returning * into r;
  perform public.log_action('ride.accepted', 'ride', r.id);
  return r;
end $$;

-- Decline an open request (it disappears from your board), or release a ride you accepted
-- (it goes back to the other drivers). Ops are alerted when every online driver has declined.
create or replace function public.reject_ride(p_id text, p_reason text default '') returns void
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  if not public.is_driver() then raise exception 'Driver accounts only.'; end if;
  select * into r from public.rides where id = p_id for update;
  if not found then raise exception 'Ride not found.'; end if;
  if r.status = 'accepted' and r.driver_id = auth.uid() then
    update public.rides set status = 'requested', driver_id = null, driver_name = null, driver_phone = null, accepted_at = null
    where id = p_id returning * into r;
  elsif r.status <> 'requested' then
    raise exception 'This ride can’t be declined now.';
  end if;
  insert into public.ride_rejections (ride_id, driver_id, reason) values (p_id, auth.uid(), btrim(coalesce(p_reason, '')))
  on conflict (ride_id, driver_id) do update set reason = excluded.reason, created_at = now();
  perform public.log_action('ride.rejected', 'ride', p_id, jsonb_build_object('reason', p_reason));

  if not exists (
    select 1 from public.profiles p
    where p.role = 'driver' and p.driver_online
      and not exists (select 1 from public.ride_rejections x where x.ride_id = p_id and x.driver_id = p.id)
  ) then
    perform public.enqueue_ride_event(r, 'ride.no_driver', 'staff', 'Every online driver declined ' || r.id,
      r.ride_class_name || ', ' || public.ride_time_text(r) || ', from ' || r.pickup_address || '. Assign a driver in the dashboard.',
      array['email']);
  end if;
end $$;

create or replace function public.start_ride(p_id text) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_id for update;
  if not found or not (r.driver_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status <> 'accepted' then raise exception 'Only an accepted ride can be started.'; end if;
  if now() < r.scheduled_at - interval '2 hours' then raise exception 'You can start this ride from 2 hours before pick-up.'; end if;
  update public.rides set status = 'in_progress', started_at = now() where id = p_id returning * into r;
  perform public.log_action('ride.started', 'ride', r.id);
  return r;
end $$;

create or replace function public.complete_ride(p_id text) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_id for update;
  if not found or not (r.driver_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status <> 'in_progress' then raise exception 'Start the ride before completing it.'; end if;
  update public.rides set status = 'completed', completed_at = now() where id = p_id returning * into r;
  perform public.log_action('ride.completed', 'ride', r.id);
  return r;
end $$;

-- ---------------------------------------------------------------- staff: dispatch
create or replace function public.assign_ride(p_id text, p_driver uuid) returns public.rides
language plpgsql security definer set search_path = public as $$
declare v_driver public.profiles; r public.rides;
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  select * into v_driver from public.profiles where id = p_driver and role = 'driver';
  if not found then raise exception 'Choose a driver account.'; end if;
  select * into r from public.rides where id = p_id for update;
  if not found then raise exception 'Ride not found.'; end if;
  if r.status not in ('requested', 'accepted') then raise exception 'Only rides that haven’t started can be assigned.'; end if;
  if r.driver_id = p_driver then return r; end if;
  if not public.driver_is_free(p_driver, r.scheduled_at, r.ends_at, r.id) then
    raise exception 'That driver already has a ride at that time.';
  end if;
  update public.rides
  set status = 'accepted', driver_id = p_driver, driver_name = coalesce(nullif(v_driver.full_name, ''), 'Your driver'),
      driver_phone = v_driver.phone, accepted_at = now()
  where id = p_id returning * into r;
  perform public.log_action('ride.assigned', 'ride', r.id, jsonb_build_object('driver', p_driver));
  return r;
end $$;

create or replace function public.set_ride_payment(p_id text, p_status public.payment_status) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  update public.rides set payment_status = p_status where id = p_id returning * into r;
  if not found then raise exception 'Ride not found.'; end if;
  perform public.log_action('ride.payment', 'ride', r.id, jsonb_build_object('status', p_status));
  return r;
end $$;

-- ================================================================ ride notifications (email / SMS / push)
-- Mirrors rideEventsForChange() in src/lib/backend/notifications.ts.
-- p_to: 'customer' | 'driver' | 'staff'. p_key distinguishes repeatable events (new driver, new time).
create or replace function public.enqueue_ride_event(
  p_ride public.rides, p_event text, p_to text, p_subject text, p_body text, p_channels text[], p_key text default ''
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := case p_to when 'customer' then p_ride.customer_id when 'driver' then p_ride.driver_id end;
  v_profile public.profiles;
  v_email text;
  v_phone text;
  v_url text := case p_to when 'driver' then '/driver' when 'staff' then '/admin?tab=rides' else '/rides/' || p_ride.id end;
  v_key text := p_event || ':' || p_ride.id || ':' || p_to || case when coalesce(p_key, '') <> '' then ':' || p_key else '' end;
  v_ops text;
begin
  if p_to = 'staff' then
    select value into v_ops from public.app_settings where key = 'ops_email';
    if v_ops is not null then
      insert into public.notifications_outbox (ride_id, event, channel, recipient, subject, body, url, dedupe_key)
      values (p_ride.id, 'staff.' || p_event, 'email', v_ops, '[Staff] ' || p_subject, p_body, v_url, 'staff.' || v_key)
      on conflict (dedupe_key) do nothing;
    end if;
    return;
  end if;
  if v_uid is null then return; end if;

  select * into v_profile from public.profiles where id = v_uid;
  v_email := case when p_to = 'customer' then coalesce(nullif(p_ride.customer_email, ''), v_profile.email) else v_profile.email end;
  v_phone := case when p_to = 'customer' then coalesce(nullif(p_ride.customer_phone, ''), v_profile.phone) else v_profile.phone end;

  if 'email' = any (p_channels) and coalesce(v_email, '') <> '' then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'email', v_email, p_subject, p_body, v_url, v_key || ':email')
    on conflict (dedupe_key) do nothing;
  end if;
  if 'sms' = any (p_channels) and coalesce(v_profile.sms_opt_in, true) and coalesce(v_phone, '') <> '' then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'sms', v_phone, p_subject, p_body, v_url, v_key || ':sms')
    on conflict (dedupe_key) do nothing;
  end if;
  if 'push' = any (p_channels) and exists (select 1 from public.push_subscriptions where user_id = v_uid) then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'push', v_uid::text, p_subject, p_body, v_url, v_key || ':push')
    on conflict (dedupe_key) do nothing;
  end if;
end $$;

-- Push a new (or re-opened) request to every online driver who hasn't declined it.
create or replace function public.notify_drivers_of_ride(p_ride public.rides) returns void
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  for d in
    select p.id from public.profiles p
    where p.role = 'driver' and p.driver_online
      and exists (select 1 from public.push_subscriptions s where s.user_id = p.id)
      and not exists (select 1 from public.ride_rejections x where x.ride_id = p_ride.id and x.driver_id = p.id)
  loop
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, d.id, 'ride.offer', 'push', d.id::text, 'New ride request: ' || p_ride.ride_class_name,
            initcap(public.ride_time_text(p_ride)) || ' · ' || p_ride.pickup_address || ' → ' || p_ride.dropoff_address, '/driver',
            'ride.offer:' || p_ride.id || ':' || d.id || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint)
    on conflict (dedupe_key) do nothing;
  end loop;
end $$;

create or replace function public.on_ride_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_when text := public.ride_time_text(new);
  v_key text := coalesce(new.driver_id::text, '') || ':' || floor(extract(epoch from new.scheduled_at))::bigint;
  v_refund text := case when new.payment_status = 'refunded' then ' Your payment will be refunded.' else '' end;
begin
  update public.ride_board set changed_at = now() where id = 1;

  if tg_op = 'INSERT' then
    perform public.enqueue_ride_event(new, 'ride.requested', 'customer', 'We’re finding you a driver (' || new.id || ')',
      new.ride_class_name || ' from ' || new.pickup_address || ', ' || v_when || '. We’ll let you know as soon as a driver accepts.',
      array['email', 'push']);
    perform public.enqueue_ride_event(new, 'ride.requested', 'staff', 'New ride request ' || new.id,
      new.customer_name || ' · ' || new.ride_class_name || ' · ' || v_when || ' · ' || new.pickup_address || ' → ' || new.dropoff_address,
      array['email']);
    perform public.notify_drivers_of_ride(new);
    return new;
  end if;

  if new.scheduled_at is distinct from old.scheduled_at then
    perform public.enqueue_ride_event(new, 'ride.rescheduled', 'customer', 'Ride ' || new.id || ' moved to ' || v_when,
      'We’re confirming a driver for the new time and will let you know when one accepts.', array['email', 'push'], v_key);
    if old.driver_id is not null then
      perform public.enqueue_ride_event(old, 'ride.unassigned', 'driver', 'Ride ' || old.id || ' was rescheduled',
        'The customer changed the time, so the ride has been released. It will show in your requests if you’re free.',
        array['push'], v_key);
    end if;
  end if;

  if new.status = old.status then
    -- Staff swapped the driver on an accepted ride.
    if new.status = 'accepted' and new.driver_id is distinct from old.driver_id then
      perform public.enqueue_ride_event(new, 'ride.accepted', 'customer', 'Your driver is now ' || new.driver_name,
        new.driver_name || coalesce(' (' || nullif(new.driver_phone, '') || ')', '') || ' will pick you up ' || v_when || ' at ' || new.pickup_address || '.',
        array['email', 'sms', 'push'], v_key);
      perform public.enqueue_ride_event(new, 'ride.assigned', 'driver', 'You’ve been assigned ride ' || new.id,
        initcap(v_when) || ' · ' || new.pickup_address || ' → ' || new.dropoff_address, array['push', 'sms'], v_key);
      if old.driver_id is not null then
        perform public.enqueue_ride_event(old, 'ride.unassigned', 'driver', 'Ride ' || old.id || ' was reassigned',
          'Our team gave this ride to another driver.', array['push'], v_key);
      end if;
    end if;
    return new;
  end if;

  case new.status
    when 'accepted' then
      perform public.enqueue_ride_event(new, 'ride.accepted', 'customer', 'Your driver is confirmed: ' || new.driver_name,
        new.driver_name || coalesce(' (' || nullif(new.driver_phone, '') || ')', '') || ' will pick you up ' || v_when || ' at ' || new.pickup_address || '.',
        array['email', 'sms', 'push'], v_key);
      if auth.uid() is distinct from new.driver_id then         -- assigned by staff rather than accepted by the driver
        perform public.enqueue_ride_event(new, 'ride.assigned', 'driver', 'You’ve been assigned ride ' || new.id,
          initcap(v_when) || ' · ' || new.pickup_address || ' → ' || new.dropoff_address, array['push', 'sms'], v_key);
      end if;
    when 'requested' then
      -- A driver released the ride (a reschedule is announced above): offer it again.
      if old.status = 'accepted' and new.scheduled_at = old.scheduled_at then
        perform public.enqueue_ride_event(new, 'ride.driver_released', 'customer', 'We’re finding you another driver',
          'Your driver can no longer make ride ' || new.id || '. We’re offering it to other drivers now.',
          array['sms', 'push'], coalesce(old.driver_id::text, '') || ':' || v_key);
      end if;
      perform public.notify_drivers_of_ride(new);
    when 'in_progress' then
      perform public.enqueue_ride_event(new, 'ride.started', 'customer', 'Your ride has started',
        'Enjoy the trip with ' || coalesce(new.driver_name, 'your driver') || '.', array['push']);
    when 'completed' then
      perform public.enqueue_ride_event(new, 'ride.completed', 'customer', 'Thanks for riding with Aurevon — receipt ' || new.id,
        new.ride_class_name || ', ' || new.hours || ' h with ' || coalesce(new.driver_name, 'your driver') || '. Total ₦' ||
        to_char(new.total_amount, 'FM999,999,999,990') || ' (incl. tax).', array['email']);
    when 'cancelled' then
      perform public.enqueue_ride_event(new, 'ride.cancelled', 'customer', 'Ride ' || new.id || ' cancelled',
        case new.cancelled_by
          when 'system' then 'Sorry — no driver was available for ' || v_when || '. Please request again or message us.'
          when 'customer' then 'You cancelled this ride.'
          else coalesce(new.cancel_reason || '. ', '') || 'Our team cancelled this ride. Reply in Messages if you need help.'
        end || v_refund,
        case when new.cancelled_by = 'customer' then array['email', 'push'] else array['email', 'sms', 'push'] end);
      if old.driver_id is not null and new.cancelled_by is distinct from 'driver' then
        perform public.enqueue_ride_event(old, 'ride.cancelled', 'driver', 'Ride ' || old.id || ' was cancelled',
          initcap(v_when) || ' · ' || old.pickup_address || '. You’re free for other requests.', array['push', 'sms']);
      end if;
      if new.cancelled_by = 'system' then
        perform public.enqueue_ride_event(new, 'ride.no_driver', 'staff', 'No driver took ride ' || new.id,
          'It was cancelled automatically. ' || new.customer_name || ' (' || new.customer_phone || ') may need help.', array['email']);
      end if;
    else
      null;
  end case;
  return new;
end $$;

create trigger rides_notify after insert or update of status, scheduled_at, driver_id on public.rides
  for each row execute function public.on_ride_change();

-- ---------------------------------------------------------------- scheduled ride jobs (every 5 minutes)
create or replace function public.run_ride_jobs() returns void
language plpgsql security definer set search_path = public as $$
declare r public.rides; v_key text;
begin
  -- No driver accepted in time: cancel, tell the customer and alert ops (via the trigger).
  update public.rides
  set status = 'cancelled', cancelled_by = 'system', cancel_reason = 'No driver was available', cancelled_at = now()
  where status = 'requested' and scheduled_at < now() - interval '20 minutes';

  -- Pick-up reminders an hour ahead.
  for r in
    select * from public.rides
    where status = 'accepted' and not is_asap and scheduled_at > now() and scheduled_at <= now() + interval '60 minutes'
  loop
    v_key := coalesce(r.driver_id::text, '') || ':' || floor(extract(epoch from r.scheduled_at))::bigint;
    perform public.enqueue_ride_event(r, 'ride.reminder', 'customer', 'Your driver arrives soon',
      coalesce(r.driver_name, 'Your driver') || ' will pick you up at ' || to_char(r.scheduled_at at time zone 'Africa/Lagos', 'HH12:MI AM') ||
      ' from ' || r.pickup_address || '.', array['sms', 'push'], v_key);
    perform public.enqueue_ride_event(r, 'ride.reminder', 'driver', 'Pick-up at ' || to_char(r.scheduled_at at time zone 'Africa/Lagos', 'HH12:MI AM'),
      r.customer_name || ' · ' || r.pickup_address || ' → ' || r.dropoff_address, array['push'], v_key);
  end loop;
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.request_ride, public.cancel_ride, public.reschedule_ride, public.open_ride_requests,
  public.accept_ride, public.reject_ride, public.start_ride, public.complete_ride, public.assign_ride, public.set_ride_payment
  from public;
grant execute on function public.request_ride, public.cancel_ride, public.reschedule_ride, public.open_ride_requests,
  public.accept_ride, public.reject_ride, public.start_ride, public.complete_ride, public.assign_ride, public.set_ride_payment
  to authenticated;
revoke all on function public.run_ride_jobs, public.enqueue_ride_event, public.notify_drivers_of_ride
  from public, anon, authenticated;

-- ---------------------------------------------------------------- Realtime + cron
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.rides, public.ride_board;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('aurevon-ride-jobs', '*/5 * * * *', 'select public.run_ride_jobs()');
  end if;
end $$;
