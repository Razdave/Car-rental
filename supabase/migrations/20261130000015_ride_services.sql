-- Aurevon — chauffeur services. Customers choose a service (airport transfer, events, inter-state), then a vehicle
-- from that service's list, in the order below. Hourly rates and minimum hours are placeholders: edit them in the
-- ride_classes and ride_service_vehicles tables (or ask for an editor in the dashboard).

-- ================================================================ vehicles and services
alter table public.ride_classes
  add column if not exists category text not null default '',
  add column if not exists listed   boolean not null default true;   -- false = kept for old rides, not offered

create table public.ride_services (
  id          text primary key,
  name        text not null,
  description text not null default '',
  sort        int  not null default 0,
  active      boolean not null default true
);

-- Which vehicles each service offers (and in what order), with the service's minimum booking.
create table public.ride_service_vehicles (
  service_id    text not null references public.ride_services on delete cascade,
  ride_class_id text not null references public.ride_classes on delete cascade,
  min_hours     int  not null default 1 check (min_hours between 1 and 12),
  sort          int  not null default 0,
  primary key (service_id, ride_class_id)
);

-- The three generic classes stay for existing rides and history, but are no longer offered.
update public.ride_classes set listed = false where id in ('executive-suv', 'luxury-suv', 'people-carrier');

insert into public.ride_classes (id, name, category, description, seats, price_per_hour, min_hours, active, listed, sort) values
  ('mercedes-s-class', 'Mercedes-Benz S-Class', 'Executive sedan', 'Executive sedan · up to 3 passengers', 3, 120000, 1, true, true, 10),
  ('bmw-7-series', 'BMW 7 Series', 'Executive sedan', 'Executive sedan · up to 3 passengers', 3, 110000, 1, true, true, 11),
  ('audi-a8', 'Audi A8', 'Executive sedan', 'Executive sedan · up to 3 passengers', 3, 100000, 1, true, true, 12),
  ('genesis-g90', 'Genesis G90', 'Executive sedan', 'Executive sedan · up to 3 passengers', 3, 90000, 1, true, true, 13),
  ('mercedes-gls', 'Mercedes-Benz GLS', 'Luxury SUV', 'Luxury SUV · up to 6 passengers', 6, 100000, 1, true, true, 14),
  ('range-rover-autobiography', 'Range Rover Autobiography', 'Luxury SUV', 'Luxury SUV · up to 4 passengers', 4, 130000, 1, true, true, 15),
  ('lexus-lx-600', 'Lexus LX 600', 'Luxury SUV', 'Luxury SUV · up to 6 passengers', 6, 110000, 1, true, true, 16),
  ('toyota-land-cruiser-300', 'Toyota Land Cruiser 300', 'Full-size SUV', 'Full-size SUV · up to 6 passengers', 6, 80000, 1, true, true, 17),
  ('toyota-alphard', 'Toyota Alphard', 'Luxury people carrier', 'Luxury people carrier · up to 6 passengers', 6, 85000, 1, true, true, 18),
  ('cadillac-escalade', 'Cadillac Escalade', 'Luxury SUV', 'Luxury SUV · up to 6 passengers', 6, 110000, 1, true, true, 19),
  ('toyota-prado', 'Toyota Prado', 'SUV', 'SUV · up to 6 passengers', 6, 50000, 1, true, true, 20),
  ('lexus-gx', 'Lexus GX', 'SUV', 'SUV · up to 6 passengers', 6, 60000, 1, true, true, 21),
  ('bmw-x7', 'BMW X7', 'Luxury SUV', 'Luxury SUV · up to 6 passengers', 6, 100000, 1, true, true, 22),
  ('nissan-patrol', 'Nissan Patrol', 'Full-size SUV', 'Full-size SUV · up to 6 passengers', 6, 70000, 1, true, true, 23),
  ('infiniti-qx80', 'Infiniti QX80', 'Full-size SUV', 'Full-size SUV · up to 6 passengers', 6, 75000, 1, true, true, 24)
on conflict (id) do update set name = excluded.name, category = excluded.category, description = excluded.description,
  seats = excluded.seats, listed = true, active = true, sort = excluded.sort;

insert into public.ride_services (id, name, description, sort) values
  ('airport-transfer', 'Airport pickup & transfer', 'Meet-and-greet at arrivals or a timely drop-off for your flight. Flight-delay friendly.', 1),
  ('events', 'Events pickup & drop-off', 'Weddings, galas, red-carpet and corporate events — on time, dressed for the occasion.', 2),
  ('interstate', 'Inter-state trips', 'City-to-city travel in rugged, comfortable SUVs with experienced long-distance drivers.', 3)
on conflict (id) do update set name = excluded.name, description = excluded.description, sort = excluded.sort;

insert into public.ride_service_vehicles (service_id, ride_class_id, min_hours, sort) values
  ('airport-transfer', 'mercedes-s-class', 2, 0),
  ('airport-transfer', 'bmw-7-series', 2, 1),
  ('airport-transfer', 'audi-a8', 2, 2),
  ('airport-transfer', 'genesis-g90', 2, 3),
  ('airport-transfer', 'mercedes-gls', 2, 4),
  ('airport-transfer', 'range-rover-autobiography', 2, 5),
  ('airport-transfer', 'lexus-lx-600', 2, 6),
  ('airport-transfer', 'toyota-land-cruiser-300', 2, 7),
  ('airport-transfer', 'toyota-alphard', 2, 8),
  ('events', 'mercedes-s-class', 3, 0),
  ('events', 'mercedes-gls', 3, 1),
  ('events', 'range-rover-autobiography', 3, 2),
  ('events', 'bmw-7-series', 3, 3),
  ('events', 'lexus-lx-600', 3, 4),
  ('events', 'cadillac-escalade', 3, 5),
  ('events', 'toyota-land-cruiser-300', 3, 6),
  ('events', 'toyota-alphard', 3, 7),
  ('interstate', 'toyota-land-cruiser-300', 4, 0),
  ('interstate', 'range-rover-autobiography', 4, 1),
  ('interstate', 'lexus-lx-600', 4, 2),
  ('interstate', 'mercedes-gls', 4, 3),
  ('interstate', 'toyota-prado', 4, 4),
  ('interstate', 'lexus-gx', 4, 5),
  ('interstate', 'bmw-x7', 4, 6),
  ('interstate', 'nissan-patrol', 4, 7),
  ('interstate', 'infiniti-qx80', 4, 8)
on conflict (service_id, ride_class_id) do update set min_hours = excluded.min_hours, sort = excluded.sort;

alter table public.ride_services enable row level security;
alter table public.ride_service_vehicles enable row level security;
create policy "ride services: public read" on public.ride_services for select using (active or public.is_staff());
create policy "ride services: manager write" on public.ride_services for all using (public.is_manager()) with check (public.is_manager());
create policy "service vehicles: public read" on public.ride_service_vehicles for select using (true);
create policy "service vehicles: manager write" on public.ride_service_vehicles for all using (public.is_manager()) with check (public.is_manager());

alter table public.rides
  add column if not exists service_id   text references public.ride_services,
  add column if not exists service_name text;
select public.apply_ride_column_privileges();

-- ================================================================ requests and manual dispatch know the service
drop function if exists public.request_ride(text, text, text, timestamptz, int, int, text, jsonb, text, numeric, text, double precision, double precision);
drop function if exists public.request_ride_core(text, text, text, timestamptz, int, int, text, jsonb, text, numeric, text, double precision, double precision);
drop function if exists public.staff_create_ride(jsonb, text, text, text, text, timestamptz, int, int, text, uuid, uuid, double precision, double precision);

create function public.request_ride_core(
  p_class_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz, p_hours int, p_passengers int,
  p_notes text default '', p_contact jsonb default '{}', p_promo_code text default null, p_expected_surge numeric default null,
  p_zone_id text default null, p_pickup_lat double precision default null, p_pickup_lng double precision default null,
  p_service_id text default null
) returns public.rides
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_class public.ride_classes;
  v_zone public.service_zones;
  v_service public.ride_services;
  v_min int;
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
  -- The service (airport, events, inter-state) decides which vehicles can be booked and the minimum hours.
  v_min := v_class.min_hours;
  if p_service_id is not null then
    select * into v_service from public.ride_services where id = p_service_id and active;
    if not found then raise exception 'That service isn’t available.'; end if;
    select sv.min_hours into v_min from public.ride_service_vehicles sv where sv.service_id = p_service_id and sv.ride_class_id = v_class.id;
    if not found then raise exception 'The % isn’t offered for %.', v_class.name, v_service.name; end if;
  end if;
  if p_hours is null or p_hours < v_min or p_hours > 12 then
    raise exception 'Book the % for % to 12 hours.', v_class.name, v_min;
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
    customer_name, customer_phone, customer_email, zone_id, zone_name, pickup_lat, pickup_lng, service_id, service_name
  ) values (
    v_uid, v_class.id, v_class.name, btrim(p_pickup), btrim(p_dropoff), v_at, v_at + make_interval(hours => p_hours), v_asap,
    p_hours, p_passengers, btrim(coalesce(p_notes, '')), v_hourly, v_base, v_surge, v_fee, v_tax, v_discount, v_code,
    greatest(0, v_subtotal - v_discount), v_name, v_phone, coalesce(nullif(v_email, ''), v_profile.email),
    v_zone.id, v_zone.name, p_pickup_lat, p_pickup_lng, v_service.id, v_service.name
  ) returning * into r;

  update public.profiles
  set full_name = case when full_name = '' then v_name else full_name end,
      phone = case when phone = '' then v_phone else phone end
  where id = v_uid and (full_name = '' or phone = '');

  perform public.log_action('ride.requested', 'ride', r.id, jsonb_build_object('class', v_class.id, 'service', v_service.id, 'zone', v_zone.id, 'surge', v_surge, 'promo', v_code));
  return r;
end $$;

create function public.request_ride(
  p_class_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz, p_hours int, p_passengers int,
  p_notes text default '', p_contact jsonb default '{}', p_promo_code text default null, p_expected_surge numeric default null,
  p_zone_id text default null, p_pickup_lat double precision default null, p_pickup_lng double precision default null,
  p_service_id text default null
) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.request_ride_core(p_class_id, p_pickup, p_dropoff, p_scheduled_at, p_hours, p_passengers, p_notes, p_contact,
                                                    p_promo_code, p_expected_surge, p_zone_id, p_pickup_lat, p_pickup_lng, p_service_id))
$$;

create or replace function public.staff_create_ride(
  p_contact jsonb, p_class_id text, p_zone_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz,
  p_hours int, p_passengers int, p_notes text default '', p_customer uuid default null, p_driver uuid default null,
  p_pickup_lat double precision default null, p_pickup_lng double precision default null, p_service_id text default null
) returns public.rides
language plpgsql security definer set search_path = public as $$
declare
  v_class public.ride_classes; v_zone public.service_zones; v_cust public.profiles; v_service public.ride_services;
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
  if p_service_id is not null then
    select * into v_service from public.ride_services where id = p_service_id and active;
    if not found then raise exception 'That service isn’t available.'; end if;
    if not exists (select 1 from public.ride_service_vehicles where service_id = p_service_id and ride_class_id = v_class.id) then
      raise exception 'The % isn’t offered for %.', v_class.name, v_service.name;
    end if;
  end if;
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
    customer_name, customer_phone, customer_email, zone_id, zone_name, pickup_lat, pickup_lng, created_by, booked_via, service_id, service_name
  ) values (
    p_customer, v_class.id, v_class.name, btrim(p_pickup), btrim(p_dropoff), v_at, v_at + make_interval(hours => p_hours), p_scheduled_at is null,
    p_hours, p_passengers, btrim(coalesce(p_notes, '')), v_hourly, v_base, v_fee, v_tax, v_base + v_fee + v_tax,
    v_name, v_phone, v_email, v_zone.id, v_zone.name, p_pickup_lat, p_pickup_lng, auth.uid(), 'staff', v_service.id, v_service.name
  ) returning * into r;
  perform public.log_action('ride.dispatched', 'ride', r.id, jsonb_build_object('customer', p_customer, 'driver', p_driver));
  if p_driver is not null then r := public.assign_ride(r.id, p_driver); end if;
  return r;
end $$;

revoke all on function public.request_ride, public.staff_create_ride from public;
grant execute on function public.request_ride, public.staff_create_ride to authenticated;
revoke all on function public.request_ride_core from public, anon, authenticated;

-- The driver request board shows the service too.
drop function if exists public.open_ride_requests();
create or replace function public.open_ride_requests()
returns table (
  id text, ride_class_id text, ride_class_name text, pickup_address text, dropoff_address text, scheduled_at timestamptz,
  ends_at timestamptz, is_asap boolean, hours int, passengers int, notes text, total_amount int, customer_first_name text,
  created_at timestamptz, stops jsonb, zone_name text, service_id text, service_name text
)
language sql stable security definer set search_path = public as $$
  select r.id, r.ride_class_id, r.ride_class_name, r.pickup_address, r.dropoff_address, r.scheduled_at, r.ends_at, r.is_asap,
         r.hours, r.passengers, r.notes, r.total_amount, split_part(r.customer_name, ' ', 1), r.created_at,
         (select coalesce(jsonb_agg(jsonb_build_object('address', s ->> 'address', 'status', s ->> 'status')), '[]') from jsonb_array_elements(r.stops) s),
         r.zone_name, r.service_id, r.service_name
  from public.rides r
  where public.is_driver() and r.status = 'requested' and r.ends_at > now()
    and not exists (select 1 from public.ride_rejections x where x.ride_id = r.id and x.driver_id = auth.uid())
  order by r.is_asap desc, r.scheduled_at
  limit 100
$$;
revoke all on function public.open_ride_requests from public;
grant execute on function public.open_ride_requests to authenticated;
