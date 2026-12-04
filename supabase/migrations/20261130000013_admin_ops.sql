-- Aurevon — operations console: account deactivation, roles & settings, driver documents, service areas
-- (geofences) with per-area fares, tolls, per-customer coupons, broadcasts, live driver locations, manual dispatch.
-- Seeded areas, fares and toll amounts are placeholders: edit them in /admin → Areas & fares and → Tolls.

-- ================================================================ accounts
alter table public.profiles
  add column if not exists deactivated_at       timestamptz,
  add column if not exists deactivation_reason  text,
  add column if not exists marketing_opt_in     boolean not null default false;

-- A deactivated account keeps its history but loses staff/driver powers at once (every policy and
-- function goes through my_role()). Edge Function admin-users also bans the login itself.
create or replace function public.my_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select case when deactivated_at is not null then 'customer'::public.user_role else role end
  from public.profiles where id = auth.uid()
$$;

create or replace function public.setting(p_key text, p_default text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.app_settings where key = p_key), p_default)
$$;

-- ================================================================ driver documents
create table public.driver_documents (
  driver_id    uuid not null references public.profiles on delete cascade,
  kind         text not null check (kind in ('licence', 'vehicle_registration', 'insurance', 'roadworthiness')),
  doc_ref      text not null,
  number       text not null default '',
  expiry       date,
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reason       text,
  submitted_at timestamptz not null default now(),
  reviewed_at  timestamptz,
  reviewed_by  uuid references public.profiles on delete set null,
  primary key (driver_id, kind)
);

create or replace function public.driver_docs_ok(p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.setting('driver_docs_required', 'on') <> 'on' or (
    select count(*) = 4 from public.driver_documents d
    where d.driver_id = p_driver and d.status = 'approved' and (d.expiry is null or d.expiry >= (now() at time zone 'Africa/Lagos')::date)
  )
$$;

create or replace function public.submit_driver_document(p_kind text, p_doc_ref text, p_number text default '', p_expiry date default null)
returns public.driver_documents
language plpgsql security definer set search_path = public as $$
declare d public.driver_documents;
begin
  if public.my_role() <> 'driver' then raise exception 'Driver accounts only.'; end if;
  if p_kind not in ('licence', 'vehicle_registration', 'insurance', 'roadworthiness') then raise exception 'Unknown document.'; end if;
  if not public.own_doc(auth.uid(), p_doc_ref) then raise exception 'Upload the document first.'; end if;
  if p_expiry is not null and p_expiry < (now() at time zone 'Africa/Lagos')::date then raise exception 'This document has expired.'; end if;
  insert into public.driver_documents (driver_id, kind, doc_ref, number, expiry)
  values (auth.uid(), p_kind, p_doc_ref, left(btrim(coalesce(p_number, '')), 40), p_expiry)
  on conflict (driver_id, kind) do update
    set doc_ref = excluded.doc_ref, number = excluded.number, expiry = excluded.expiry, status = 'pending',
        reason = null, submitted_at = now(), reviewed_at = null, reviewed_by = null
  returning * into d;
  return d;
end $$;

create or replace function public.review_driver_document(p_driver uuid, p_kind text, p_status text, p_reason text default null)
returns public.driver_documents
language plpgsql security definer set search_path = public as $$
declare d public.driver_documents; p public.profiles;
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  if p_status not in ('approved', 'rejected') then raise exception 'Approve or reject.'; end if;
  if p_status = 'rejected' and char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Give the driver a reason.'; end if;
  update public.driver_documents
  set status = p_status, reason = case when p_status = 'rejected' then btrim(p_reason) end, reviewed_at = now(), reviewed_by = auth.uid()
  where driver_id = p_driver and kind = p_kind returning * into d;
  if not found then raise exception 'Document not found.'; end if;
  select * into p from public.profiles where id = p_driver;
  if p.email <> '' then
    insert into public.notifications_outbox (user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_driver, 'driver.document.' || p_status, 'email', p.email,
            case when p_status = 'approved' then 'Document approved: ' else 'Document needs attention: ' end || replace(initcap(replace(p_kind, '_', ' ')), 'Roadworthiness', 'Roadworthiness certificate'),
            coalesce(d.reason, 'Thanks — it’s been checked.'), '/driver/documents',
            'driver.document:' || p_driver || ':' || p_kind || ':' || extract(epoch from now())::bigint)
    on conflict (dedupe_key) do nothing;
  end if;
  perform public.log_action('driver.document.' || p_status, 'profile', p_driver::text, jsonb_build_object('kind', p_kind, 'reason', p_reason));
  return d;
end $$;

-- Guards on profiles that sit alongside protect_profile_columns():
-- deactivation fields are server-only, and drivers go online only when active with approved documents.
create or replace function public.guard_profile_admin_fields() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.trusted_write() then
    new.deactivated_at := old.deactivated_at;
    new.deactivation_reason := old.deactivation_reason;
  end if;
  if new.deactivated_at is not null then new.driver_online := false; end if;
  if new.driver_online and not old.driver_online and auth.uid() is not null and not public.trusted_write() and not public.driver_docs_ok(new.id) then
    raise exception 'Your documents must be approved before you can go online. Upload them under Driver → Documents.';
  end if;
  return new;
end $$;
create trigger profiles_zguard before update on public.profiles for each row execute function public.guard_profile_admin_fields();

-- ================================================================ team, roles, settings
create or replace function public.set_user_active(p_user uuid, p_active boolean, p_reason text default '')
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare t public.profiles;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if p_user = auth.uid() then raise exception 'You can’t deactivate your own account.'; end if;
  select * into t from public.profiles where id = p_user;
  if not found then raise exception 'User not found.'; end if;
  if t.role in ('staff', 'manager', 'admin') and not public.is_admin() then raise exception 'Only admins can deactivate team members.'; end if;
  if not p_active and char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Give a reason for deactivating the account.'; end if;
  perform set_config('aurevon.trusted', 'on', true);
  update public.profiles
  set deactivated_at = case when p_active then null else now() end,
      deactivation_reason = case when p_active then null else btrim(p_reason) end,
      driver_online = case when p_active then driver_online else false end
  where id = p_user returning * into t;
  perform set_config('aurevon.trusted', '', true);
  perform public.log_action(case when p_active then 'user.reactivated' else 'user.deactivated' end, 'profile', p_user::text, jsonb_build_object('reason', p_reason));
  return t;
end $$;

create or replace function public.set_user_role(p_user uuid, p_role public.user_role) returns public.profiles
language plpgsql security definer set search_path = public as $$
declare t public.profiles;
begin
  if not public.is_admin() then raise exception 'Only admins change roles.'; end if;
  if p_user = auth.uid() then raise exception 'You can’t change your own role.'; end if;
  perform set_config('aurevon.trusted', 'on', true);
  update public.profiles set role = p_role, driver_online = case when p_role = 'driver' then driver_online else false end
  where id = p_user returning * into t;
  perform set_config('aurevon.trusted', '', true);
  if not found then raise exception 'User not found.'; end if;
  perform public.log_action('user.role', 'profile', p_user::text, jsonb_build_object('role', p_role));
  return t;
end $$;

-- Business settings editable in the dashboard (others stay SQL-only, e.g. cron_secret).
create or replace function public.get_app_settings() returns table (key text, value text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  return query select s.key, s.value from public.app_settings s
    where s.key in ('ops_email', 'ops_phone', 'referral_reward', 'ride_surge', 'ride_surge_cap', 'driver_docs_required');
end $$;

create or replace function public.set_app_setting(p_key text, p_value text) returns void
language plpgsql security definer set search_path = public as $$
declare v text := btrim(coalesce(p_value, ''));
begin
  if not public.is_admin() then raise exception 'Only admins change settings.'; end if;
  case p_key
    when 'ops_email' then if v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Enter a valid email.'; end if;
    when 'ops_phone' then if v !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'Enter the phone in +234… format.'; end if;
    when 'referral_reward' then if v !~ '^[0-9]{1,6}$' then raise exception 'Enter an amount in naira.'; end if;
    when 'ride_surge_cap' then if v !~ '^[0-9](\.[0-9]{1,2})?$' or v::numeric < 1 or v::numeric > 3 then raise exception 'The cap must be from 1 to 3.'; end if;
    when 'driver_docs_required' then if v not in ('on', 'off') then raise exception 'Use on or off.'; end if;
    when 'ride_surge' then perform public.set_ride_surge(v); return;
    else raise exception 'Unknown setting.';
  end case;
  insert into public.app_settings (key, value) values (p_key, v) on conflict (key) do update set value = excluded.value;
  perform public.log_action('settings.changed', 'setting', p_key, jsonb_build_object('value', v));
end $$;

-- ================================================================ service areas (geofences) and fares
create table public.service_zones (
  id              text primary key check (id ~ '^[a-z0-9-]{2,40}$'),
  name            text not null,
  city            text not null default '',
  center_lat      double precision not null check (center_lat between -90 and 90),
  center_lng      double precision not null check (center_lng between -180 and 180),
  radius_km       numeric(6,2) not null check (radius_km between 0.2 and 200),
  fare_multiplier numeric(4,2) not null default 1 check (fare_multiplier between 0.5 and 3),
  pickup_fee      int not null default 0 check (pickup_fee between 0 and 500000),
  active          boolean not null default true,
  created_at      timestamptz not null default now()
);

-- Optional fixed hourly rate per vehicle class in an area (otherwise class rate × area multiplier).
create table public.zone_fares (
  zone_id        text not null references public.service_zones on delete cascade,
  ride_class_id  text not null references public.ride_classes on delete cascade,
  price_per_hour int  not null check (price_per_hour > 0),
  primary key (zone_id, ride_class_id)
);

insert into public.service_zones (id, name, city, center_lat, center_lng, radius_km, fare_multiplier, pickup_fee) values
  ('calabar',         'Calabar',                       'Calabar', 4.9757, 8.3417, 15,  1,    0),
  ('calabar-airport', 'Margaret Ekpo Airport (CBQ)',   'Calabar', 4.9760, 8.3470, 1,   1,    5000),
  ('lagos-island',    'Lagos Island, VI & Lekki',      'Lagos',   6.4400, 3.4700, 14,  1.2,  0),
  ('lagos-mainland',  'Lagos Mainland & Ikeja',        'Lagos',   6.5900, 3.3500, 16,  1.1,  0),
  ('lagos-airport',   'Murtala Muhammed Airport (LOS)', 'Lagos',  6.5774, 3.3212, 2,   1.2,  10000)
on conflict (id) do nothing;

create or replace function public.km_between(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 6371 * 2 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2) + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

-- The most specific (smallest) active area containing the point, so an airport inside a city wins.
create or replace function public.zone_for_point(p_lat double precision, p_lng double precision) returns public.service_zones
language sql stable security definer set search_path = public as $$
  select z.* from public.service_zones z
  where z.active and public.km_between(z.center_lat, z.center_lng, p_lat, p_lng) <= z.radius_km
  order by z.radius_km limit 1
$$;

-- Hourly rate and pickup fee for a class in an area (shared by customer requests and manual dispatch).
create or replace function public.ride_rate(p_class public.ride_classes, p_zone public.service_zones, out hourly int, out pickup_fee int)
language sql stable security definer set search_path = public as $$
  select coalesce(
           (select f.price_per_hour from public.zone_fares f where f.zone_id = p_zone.id and f.ride_class_id = p_class.id),
           (round(p_class.price_per_hour * coalesce(p_zone.fare_multiplier, 1) / 100.0) * 100)::int),
         coalesce(p_zone.pickup_fee, 0)
$$;

-- ================================================================ tolls
create table public.toll_gates (
  id         text primary key check (id ~ '^[a-z0-9-]{2,40}$'),
  name       text not null,
  amount     int  not null check (amount between 1 and 100000),
  zone_id    text references public.service_zones on delete set null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
insert into public.toll_gates (id, name, amount, zone_id) values
  ('lekki-toll-plaza',  'Lekki Toll Plaza',          300, 'lagos-island'),
  ('lekki-ikoyi-link',  'Lekki–Ikoyi Link Bridge',   250, 'lagos-island')
on conflict (id) do nothing;

-- ================================================================ rides: area, pin, fees, tolls; staff-made rides
alter table public.rides
  alter column customer_id drop not null,
  add column if not exists zone_id      text references public.service_zones on delete set null,
  add column if not exists zone_name    text,
  add column if not exists pickup_lat   double precision check (pickup_lat between -90 and 90),
  add column if not exists pickup_lng   double precision check (pickup_lng between -180 and 180),
  add column if not exists pickup_fee   int not null default 0,
  add column if not exists toll_amount  int not null default 0,
  add column if not exists tolls        jsonb not null default '[]',
  add column if not exists created_by   uuid references public.profiles on delete set null,
  add column if not exists booked_via   text not null default 'app' check (booked_via in ('app', 'staff'));

-- Shared request logic. Geofence: the pin (if given) must fall inside an active area; otherwise the
-- customer's chosen area is used. With active areas configured, one of the two is required.
create or replace function public.resolve_ride_zone(p_zone_id text, p_lat double precision, p_lng double precision) returns public.service_zones
language plpgsql stable security definer set search_path = public as $$
declare z public.service_zones;
begin
  if p_lat is not null and p_lng is not null then
    z := public.zone_for_point(p_lat, p_lng);
    if z.id is null then raise exception 'Sorry — we don’t pick up at that location yet. Choose a point inside one of our service areas.'; end if;
    return z;
  end if;
  if p_zone_id is not null then
    select * into z from public.service_zones where id = p_zone_id and active;
    if not found then raise exception 'We don’t operate in that area yet.'; end if;
    return z;
  end if;
  if exists (select 1 from public.service_zones where active) then raise exception 'Choose your pick-up area.'; end if;
  return null;
end $$;

-- Replaces the 20261130000012 version: adds service area, map pin and area pricing.
drop function if exists public.request_ride(text, text, text, timestamptz, int, int, text, jsonb, text, numeric);
create or replace function public.request_ride(
  p_class_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz, p_hours int, p_passengers int,
  p_notes text default '', p_contact jsonb default '{}', p_promo_code text default null, p_expected_surge numeric default null,
  p_zone_id text default null, p_pickup_lat double precision default null, p_pickup_lng double precision default null
) returns public.rides
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_class public.ride_classes;
  v_zone public.service_zones;
  v_asap boolean := p_scheduled_at is null;
  v_at timestamptz := coalesce(p_scheduled_at, now());
  v_name text := btrim(coalesce(p_contact ->> 'fullName', ''));
  v_phone text := btrim(coalesce(p_contact ->> 'phone', ''));
  v_email text := lower(btrim(coalesce(p_contact ->> 'email', '')));
  v_code text := nullif(upper(btrim(coalesce(p_promo_code, ''))), '');
  v_promo public.promo_codes;
  v_surge numeric; v_hourly int; v_fee int;
  v_base int; v_tax int; v_subtotal int; v_discount int := 0;
  r public.rides;
begin
  if v_uid is null then raise exception 'Please sign in to request a ride.'; end if;
  select * into v_profile from public.profiles where id = v_uid;
  if v_profile.blocked_at is not null or v_profile.deactivated_at is not null then
    raise exception 'Your account can’t request rides right now. Please contact us.';
  end if;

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
  v_zone := public.resolve_ride_zone(p_zone_id, p_pickup_lat, p_pickup_lng);

  v_surge := public.ride_surge(case when v_asap then null else v_at end);
  if p_expected_surge is not null and v_surge > p_expected_surge then
    raise exception 'Demand just went up: fares are now ×%. Check the new price and request again.', v_surge;
  end if;
  select x.hourly, x.pickup_fee into v_hourly, v_fee from public.ride_rate(v_class, v_zone) x;
  v_base := (round(v_hourly * p_hours * v_surge / 100.0) * 100)::int;
  v_tax := round((v_base + v_fee) * 0.08)::int;
  v_subtotal := v_base + v_fee + v_tax;
  if v_code is not null then
    select * into v_promo from public.promo_codes
    where code = v_code and active and applies_to in ('all', 'rides')
      and (valid_from is null or valid_from <= now()) and (valid_to is null or valid_to >= now())
      and (max_uses is null or uses < max_uses)
    for update;
    if not found then raise exception 'The promo code is invalid or has expired.'; end if;
    v_discount := case when v_promo.kind = 'percent' then round(v_subtotal * v_promo.value / 100.0)::int else least(v_promo.value, v_subtotal) end;
    update public.promo_codes set uses = uses + 1 where code = v_code;
  end if;

  insert into public.rides (
    customer_id, ride_class_id, ride_class_name, pickup_address, dropoff_address, scheduled_at, ends_at, is_asap,
    hours, passengers, notes, unit_price, base_amount, surge_multiplier, pickup_fee, tax_amount, discount, promo_code, total_amount,
    customer_name, customer_phone, customer_email, zone_id, zone_name, pickup_lat, pickup_lng
  ) values (
    v_uid, v_class.id, v_class.name, btrim(p_pickup), btrim(p_dropoff), v_at, v_at + make_interval(hours => p_hours), v_asap,
    p_hours, p_passengers, btrim(coalesce(p_notes, '')), v_hourly, v_base, v_surge, v_fee, v_tax, v_discount, v_code,
    greatest(0, v_subtotal - v_discount), v_name, v_phone, coalesce(nullif(v_email, ''), v_profile.email),
    v_zone.id, v_zone.name, p_pickup_lat, p_pickup_lng
  ) returning * into r;

  update public.profiles
  set full_name = case when full_name = '' then v_name else full_name end,
      phone = case when phone = '' then v_phone else phone end
  where id = v_uid and (full_name = '' or phone = '');

  perform public.log_action('ride.requested', 'ride', r.id, jsonb_build_object('class', v_class.id, 'zone', v_zone.id, 'surge', v_surge, 'promo', v_code));
  return r;
end $$;

-- Manual dispatch: staff book a ride for a caller (existing customer or just a name and phone),
-- optionally assigning a driver straight away. Same pricing and geofence as the app; no surge.
create or replace function public.staff_create_ride(
  p_contact jsonb, p_class_id text, p_zone_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz,
  p_hours int, p_passengers int, p_notes text default '', p_customer uuid default null, p_driver uuid default null,
  p_pickup_lat double precision default null, p_pickup_lng double precision default null
) returns public.rides
language plpgsql security definer set search_path = public as $$
declare
  v_class public.ride_classes; v_zone public.service_zones; v_cust public.profiles;
  v_hourly int; v_fee int; v_base int; v_tax int; v_at timestamptz := coalesce(p_scheduled_at, now());
  v_name text := btrim(coalesce(p_contact ->> 'fullName', ''));
  v_phone text := btrim(coalesce(p_contact ->> 'phone', ''));
  v_email text := lower(btrim(coalesce(p_contact ->> 'email', '')));
  r public.rides;
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  if p_customer is not null then
    select * into v_cust from public.profiles where id = p_customer;
    if not found then raise exception 'Customer not found.'; end if;
    if v_cust.deactivated_at is not null then raise exception 'That account is deactivated.'; end if;
    v_name := coalesce(nullif(v_name, ''), v_cust.full_name);
    v_phone := coalesce(nullif(v_phone, ''), v_cust.phone);
    v_email := coalesce(nullif(v_email, ''), v_cust.email);
  end if;
  select * into v_class from public.ride_classes where id = p_class_id and active;
  if not found then raise exception 'That vehicle class isn’t available.'; end if;
  if p_hours is null or p_hours < 1 or p_hours > 12 then raise exception 'Book 1 to 12 hours.'; end if;
  if p_passengers is null or p_passengers < 1 or p_passengers > v_class.seats then raise exception 'The % seats up to % passengers.', v_class.name, v_class.seats; end if;
  if char_length(btrim(coalesce(p_pickup, ''))) < 3 or char_length(btrim(coalesce(p_dropoff, ''))) < 3 then raise exception 'Enter the pick-up and drop-off.'; end if;
  if char_length(v_name) < 2 then raise exception 'Enter the passenger’s name.'; end if;
  if v_phone !~ '^\+?[0-9 ()-]{7,20}$' then raise exception 'Enter the passenger’s phone number.'; end if;
  if v_at < now() - interval '10 minutes' then raise exception 'Choose a pick-up time from now on.'; end if;
  v_zone := public.resolve_ride_zone(p_zone_id, p_pickup_lat, p_pickup_lng);
  select x.hourly, x.pickup_fee into v_hourly, v_fee from public.ride_rate(v_class, v_zone) x;
  v_base := v_hourly * p_hours;
  v_tax := round((v_base + v_fee) * 0.08)::int;
  insert into public.rides (
    customer_id, ride_class_id, ride_class_name, pickup_address, dropoff_address, scheduled_at, ends_at, is_asap,
    hours, passengers, notes, unit_price, base_amount, pickup_fee, tax_amount, total_amount,
    customer_name, customer_phone, customer_email, zone_id, zone_name, pickup_lat, pickup_lng, created_by, booked_via
  ) values (
    p_customer, v_class.id, v_class.name, btrim(p_pickup), btrim(p_dropoff), v_at, v_at + make_interval(hours => p_hours), p_scheduled_at is null,
    p_hours, p_passengers, btrim(coalesce(p_notes, '')), v_hourly, v_base, v_fee, v_tax, v_base + v_fee + v_tax,
    v_name, v_phone, v_email, v_zone.id, v_zone.name, p_pickup_lat, p_pickup_lng, auth.uid(), 'staff'
  ) returning * into r;
  perform public.log_action('ride.dispatched', 'ride', r.id, jsonb_build_object('customer', p_customer, 'driver', p_driver));
  if p_driver is not null then r := public.assign_ride(r.id, p_driver); end if;
  return r;
end $$;

-- Customer notifications now also reach walk-in/phone customers without an account (email/SMS only).
create or replace function public.enqueue_ride_event(
  p_ride public.rides, p_event text, p_to text, p_subject text, p_body text, p_channels text[], p_key text default ''
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := case p_to when 'customer' then p_ride.customer_id when 'driver' then p_ride.driver_id end;
  v_profile public.profiles;
  v_email text; v_phone text;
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
  if v_uid is null and p_to <> 'customer' then return; end if;
  if v_uid is not null then select * into v_profile from public.profiles where id = v_uid; end if;
  v_email := case when p_to = 'customer' then coalesce(nullif(p_ride.customer_email, ''), v_profile.email) else v_profile.email end;
  v_phone := case when p_to = 'customer' then coalesce(nullif(p_ride.customer_phone, ''), v_profile.phone) else v_profile.phone end;

  if 'email' = any (p_channels) and coalesce(v_email, '') <> '' then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'email', v_email, p_subject, p_body, v_url, v_key || ':email')
    on conflict (dedupe_key) do nothing;
  end if;
  -- Staff-booked rides without an account get texts even when email was the only requested channel.
  if ('sms' = any (p_channels) or (v_uid is null and coalesce(v_email, '') = '' and 'email' = any (p_channels)))
     and coalesce(v_profile.sms_opt_in, true) and coalesce(v_phone, '') <> '' then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'sms', v_phone, p_subject, p_body, v_url, v_key || ':sms')
    on conflict (dedupe_key) do nothing;
  end if;
  if v_uid is not null and 'push' = any (p_channels) and exists (select 1 from public.push_subscriptions where user_id = v_uid) then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'push', v_uid::text, p_subject, p_body, v_url, v_key || ':push')
    on conflict (dedupe_key) do nothing;
  end if;
end $$;

-- Drivers (or staff) record tolls on a ride; they're added to the fare. If the ride was already paid
-- from the wallet, the toll is charged to the wallet too; otherwise paid rides need the toll collected in cash.
create or replace function public.add_ride_toll(p_ride text, p_gate text) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides; g public.toll_gates; n int;
begin
  select * into r from public.rides where id = p_ride for update;
  if not found or not (r.driver_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status not in ('accepted', 'in_progress') and not (public.is_staff() and r.status = 'completed') then
    raise exception 'Tolls can be added during the ride.';
  end if;
  select * into g from public.toll_gates where id = p_gate and active;
  if not found then raise exception 'Choose a toll from the list.'; end if;
  n := jsonb_array_length(r.tolls);
  if n >= 20 then raise exception 'Too many tolls on one ride — contact the office.'; end if;
  if r.payment_status = 'paid' then
    if r.payment_method = 'Wallet' and r.customer_id is not null then
      perform public.wallet_post(r.customer_id, -g.amount, 'ride_payment', r.id, 'toll:' || r.id || ':' || n, g.name || ' toll, ride ' || r.id);
    else
      raise exception 'This ride is already paid — collect the % toll in cash.', g.name;
    end if;
  end if;
  update public.rides
  set tolls = tolls || jsonb_build_object('gateId', g.id, 'name', g.name, 'amount', g.amount, 'at', now()),
      toll_amount = toll_amount + g.amount, total_amount = total_amount + g.amount
  where id = p_ride returning * into r;
  perform public.log_action('ride.toll', 'ride', r.id, jsonb_build_object('gate', g.id, 'amount', g.amount));
  return r;
end $$;

-- ================================================================ coupons: one customer, or once per customer
alter table public.promo_codes
  add column if not exists customer_id       uuid references public.profiles on delete cascade,
  add column if not exists once_per_customer boolean not null default false;

create or replace function public.check_promo_restrictions(p_code text, p_customer uuid, p_kind text, p_ignore text)
returns void language plpgsql stable security definer set search_path = public as $$
declare p public.promo_codes;
begin
  if p_code is null then return; end if;
  select * into p from public.promo_codes where code = p_code;
  if p_kind = 'rental' and p.applies_to = 'rides' then raise exception 'That promo code is for chauffeur rides only.'; end if;
  if p.customer_id is not null and p.customer_id is distinct from p_customer then raise exception 'That promo code belongs to another account.'; end if;
  if p.once_per_customer and (
       exists (select 1 from public.rides where promo_code = p_code and customer_id = p_customer and id <> coalesce(p_ignore, '') and status <> 'cancelled')
    or exists (select 1 from public.bookings where promo_code = p_code and customer_id = p_customer and id <> coalesce(p_ignore, '') and status <> 'cancelled')) then
    raise exception 'You’ve already used this code.';
  end if;
end $$;

create or replace function public.check_booking_promo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_promo_restrictions(new.promo_code, new.customer_id, 'rental', new.id);
  return new;
end $$;

create or replace function public.check_ride_promo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_promo_restrictions(new.promo_code, new.customer_id, 'ride', new.id);
  return new;
end $$;
create trigger rides_check_promo before insert on public.rides for each row execute function public.check_ride_promo();

-- ================================================================ broadcasts (push / email / SMS)
create table public.broadcasts (
  id          bigint generated always as identity primary key,
  audience    text not null check (audience in ('customers', 'drivers', 'staff', 'everyone', 'user')),
  user_id     uuid references public.profiles on delete set null,
  kind        text not null check (kind in ('service', 'promotion')),
  title       text not null check (char_length(title) between 3 and 80),
  body        text not null check (char_length(body) between 1 and 300),
  url         text not null default '/',
  channels    text[] not null,
  promo_code  text references public.promo_codes on delete set null,
  recipients  int not null default 0,
  created_by  uuid references public.profiles on delete set null,
  created_at  timestamptz not null default now()
);

-- Promotions reach only people who opted in to offers; service messages reach everyone in the audience.
create or replace function public.send_broadcast(
  p_audience text, p_kind text, p_title text, p_body text, p_channels text[], p_url text default '/', p_user uuid default null,
  p_promo_code text default null
) returns public.broadcasts
language plpgsql security definer set search_path = public as $$
declare b public.broadcasts; t record; v_n int := 0; v_any boolean;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if p_audience = 'user' and p_user is null then raise exception 'Choose who to send it to.'; end if;
  if coalesce(array_length(p_channels, 1), 0) = 0 or exists (select 1 from unnest(p_channels) c where c not in ('push', 'email', 'sms')) then
    raise exception 'Choose push, email and/or SMS.';
  end if;
  if coalesce(p_url, '/') !~ '^/' then raise exception 'Links must be to a page in the app, e.g. /rides/new.'; end if;
  insert into public.broadcasts (audience, user_id, kind, title, body, url, channels, promo_code, created_by)
  values (p_audience, p_user, p_kind, btrim(p_title), btrim(p_body), coalesce(p_url, '/'), p_channels, nullif(upper(btrim(coalesce(p_promo_code, ''))), ''), auth.uid())
  returning * into b;

  for t in
    select p.* from public.profiles p
    where p.deactivated_at is null
      and case p_audience
            when 'customers' then p.role = 'customer'
            when 'drivers' then p.role = 'driver'
            when 'staff' then p.role in ('staff', 'manager', 'admin')
            when 'everyone' then true
            else p.id = p_user end
      and (p_kind = 'service' or p.marketing_opt_in)
  loop
    v_any := false;
    if 'push' = any (p_channels) and exists (select 1 from public.push_subscriptions s where s.user_id = t.id) then
      insert into public.notifications_outbox (user_id, event, channel, recipient, subject, body, url, dedupe_key)
      values (t.id, 'broadcast.' || p_kind, 'push', t.id::text, b.title, b.body, b.url, 'broadcast:' || b.id || ':' || t.id || ':push');
      v_any := true;
    end if;
    if 'email' = any (p_channels) and t.email <> '' then
      insert into public.notifications_outbox (user_id, event, channel, recipient, subject, body, url, dedupe_key)
      values (t.id, 'broadcast.' || p_kind, 'email', t.email, b.title,
              b.body || coalesce(' Use code ' || b.promo_code || '.', ''), b.url, 'broadcast:' || b.id || ':' || t.id || ':email');
      v_any := true;
    end if;
    if 'sms' = any (p_channels) and t.sms_opt_in and t.phone <> '' then
      insert into public.notifications_outbox (user_id, event, channel, recipient, subject, body, url, dedupe_key)
      values (t.id, 'broadcast.' || p_kind, 'sms', t.phone, b.title,
              b.body || coalesce(' Code ' || b.promo_code || '.', ''), b.url, 'broadcast:' || b.id || ':' || t.id || ':sms');
      v_any := true;
    end if;
    if v_any then v_n := v_n + 1; end if;
  end loop;
  update public.broadcasts set recipients = v_n where id = b.id returning * into b;
  perform public.log_action('broadcast.sent', 'broadcast', b.id::text, jsonb_build_object('audience', p_audience, 'recipients', v_n));
  return b;
end $$;

-- ================================================================ live driver locations (bird's-eye map)
create table public.driver_locations (
  driver_id  uuid primary key references public.profiles on delete cascade,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  heading    int check (heading between 0 and 360),
  updated_at timestamptz not null default now()
);

create or replace function public.update_driver_location(p_lat double precision, p_lng double precision, p_heading int default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_driver() then raise exception 'Driver accounts only.'; end if;
  if not exists (select 1 from public.profiles where id = auth.uid() and driver_online) then return; end if;
  insert into public.driver_locations (driver_id, lat, lng, heading) values (auth.uid(), p_lat, p_lng, p_heading)
  on conflict (driver_id) do update set lat = excluded.lat, lng = excluded.lng, heading = excluded.heading, updated_at = now()
  where public.driver_locations.updated_at < now() - interval '8 seconds';
end $$;

-- Daily-ish housekeeping (runs every 5 minutes): drivers whose documents lapse go offline.
create or replace function public.run_admin_jobs() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('aurevon.trusted', 'on', true);
  update public.profiles set driver_online = false where driver_online and not public.driver_docs_ok(id);
  perform set_config('aurevon.trusted', '', true);
end $$;

-- ================================================================ RLS
alter table public.driver_documents enable row level security;
alter table public.service_zones    enable row level security;
alter table public.zone_fares       enable row level security;
alter table public.toll_gates       enable row level security;
alter table public.broadcasts       enable row level security;
alter table public.driver_locations enable row level security;

create policy "driver docs: own or staff" on public.driver_documents for select using (driver_id = auth.uid() or public.is_staff());
create policy "zones: public read active" on public.service_zones for select using (active or public.is_staff());
create policy "zones: manager write" on public.service_zones for all using (public.is_manager()) with check (public.is_manager());
create policy "zone fares: public read" on public.zone_fares for select using (true);
create policy "zone fares: manager write" on public.zone_fares for all using (public.is_manager()) with check (public.is_manager());
create policy "tolls: read" on public.toll_gates for select using (active or public.is_staff());
create policy "tolls: manager write" on public.toll_gates for all using (public.is_manager()) with check (public.is_manager());
create policy "broadcasts: staff read" on public.broadcasts for select using (public.is_staff());
create policy "driver locations: own or staff" on public.driver_locations for select using (driver_id = auth.uid() or public.is_staff());

-- ================================================================ grants, Realtime, cron
revoke all on function public.submit_driver_document, public.review_driver_document, public.set_user_active, public.set_user_role,
  public.get_app_settings, public.set_app_setting, public.request_ride, public.staff_create_ride, public.add_ride_toll,
  public.send_broadcast, public.update_driver_location
  from public;
grant execute on function public.submit_driver_document, public.review_driver_document, public.set_user_active, public.set_user_role,
  public.get_app_settings, public.set_app_setting, public.request_ride, public.staff_create_ride, public.add_ride_toll,
  public.send_broadcast, public.update_driver_location
  to authenticated;
revoke all on function public.run_admin_jobs, public.check_promo_restrictions, public.resolve_ride_zone from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.driver_locations, public.driver_documents, public.service_zones, public.toll_gates;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('aurevon-admin-jobs', '*/5 * * * *', 'select public.run_admin_jobs()');
  end if;
end $$;
