-- Aurevon — phone verification (SMS or WhatsApp), demand heat map, call masking (number privacy),
-- multi-stop rides, and region-limited promo codes.

-- ================================================================ phone verification
alter table public.profiles add column if not exists phone_verified_at timestamptz;

-- Supabase Auth confirms phones (phone sign-in, or updateUser({ phone }) for email/Google/Facebook accounts);
-- copy the confirmed number onto the profile.
create or replace function public.sync_auth_phone() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.phone_confirmed_at is not null and coalesce(new.phone, '') <> '' then
    perform set_config('aurevon.trusted', 'on', true);
    update public.profiles set phone = '+' || ltrim(new.phone, '+'), phone_verified_at = new.phone_confirmed_at where id = new.id;
    perform set_config('aurevon.trusted', '', true);
  end if;
  return new;
end $$;
create trigger on_auth_user_phone after insert or update of phone, phone_confirmed_at on auth.users
  for each row execute function public.sync_auth_phone();
update public.profiles p set phone_verified_at = u.phone_confirmed_at
from auth.users u where u.id = p.id and u.phone_confirmed_at is not null and p.phone_verified_at is null;

-- As in 20261130000013, plus: phone_verified_at is server-only, and editing the phone by hand un-verifies it.
create or replace function public.guard_profile_admin_fields() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.trusted_write() then
    new.deactivated_at := old.deactivated_at;
    new.deactivation_reason := old.deactivation_reason;
    new.phone_verified_at := case when new.phone is distinct from old.phone then null else old.phone_verified_at end;
  end if;
  if new.deactivated_at is not null then new.driver_online := false; end if;
  if new.driver_online and not old.driver_online and auth.uid() is not null and not public.trusted_write() and not public.driver_docs_ok(new.id) then
    raise exception 'Your documents must be approved before you can go online. Upload them under Driver → Documents.';
  end if;
  return new;
end $$;

-- Customers book only with a verified phone (setting require_phone_verification, default on). Staff bookings are exempt.
create or replace function public.require_verified_phone() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.setting('require_phone_verification', 'on') = 'on'
     and coalesce(to_jsonb(new) ->> 'booked_via', 'app') = 'app'   -- bookings have no booked_via column
     and new.customer_id is not null
     and not exists (select 1 from public.profiles where id = new.customer_id and phone_verified_at is not null) then
    raise exception 'Please verify your phone number first — Profile → Verify phone (SMS or WhatsApp).';
  end if;
  return new;
end $$;
create trigger rides_require_phone before insert on public.rides for each row execute function public.require_verified_phone();
create trigger bookings_require_phone before insert on public.bookings for each row execute function public.require_verified_phone();

-- Which channel the next sign-in / verification code should use for a number. Set by the app just before it asks
-- Supabase for a code; read by the send-sms-hook function (WhatsApp, falling back to SMS). Kept 15 minutes.
create table public.otp_channel_prefs (
  phone_digits text primary key,
  channel      text not null check (channel in ('sms', 'whatsapp')),
  set_at       timestamptz not null default now()
);
alter table public.otp_channel_prefs enable row level security;   -- no policies: functions only

create or replace function public.set_otp_channel(p_phone text, p_channel text) returns void
language plpgsql security definer set search_path = public as $$
declare d text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
begin
  if char_length(d) < 8 or char_length(d) > 15 then raise exception 'Enter a valid phone number.'; end if;
  if p_channel not in ('sms', 'whatsapp') then raise exception 'Choose SMS or WhatsApp.'; end if;
  insert into public.otp_channel_prefs (phone_digits, channel) values (d, p_channel)
  on conflict (phone_digits) do update set channel = excluded.channel, set_at = now();
end $$;

create or replace function public.otp_channel_for(p_phone text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select channel from public.otp_channel_prefs
                   where phone_digits = regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') and set_at > now() - interval '15 minutes'), 'sms')
$$;

-- ================================================================ demand heat map
-- Ride requests in the last p_hours, grouped into ~1.1 km squares (0.01°). Drivers see only squares with
-- at least 2 requests, so a single customer's pick-up point is never revealed; staff see everything.
create or replace function public.demand_heatmap(p_hours int default 2)
returns table (lat double precision, lng double precision, requests int, waiting int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_staff() or public.is_driver()) then raise exception 'Drivers and staff only.'; end if;
  if p_hours is null or p_hours < 1 or p_hours > 168 then raise exception 'Choose 1 to 168 hours.'; end if;
  return query
    select round(pt.la / 0.01) * 0.01, round(pt.ln / 0.01) * 0.01, count(*)::int, count(*) filter (where pt.status = 'requested')::int
    from (
      select coalesce(r.pickup_lat, z.center_lat) la, coalesce(r.pickup_lng, z.center_lng) ln, r.status
      from public.rides r left join public.service_zones z on z.id = r.zone_id
      where r.created_at > now() - make_interval(hours => p_hours)
        and not (r.status = 'cancelled' and r.cancelled_by = 'customer' and r.cancelled_at < r.created_at + interval '2 minutes')  -- instant change of mind isn't demand
    ) pt
    where pt.la is not null and pt.ln is not null
    group by 1, 2
    having public.is_staff() or count(*) >= 2;
end $$;

-- ================================================================ call masking
-- Customers and drivers can no longer read each other's phone or email from rides at all: those columns are
-- withheld from the API roles, ride-returning functions blank them, and calls go through the masked-call
-- Edge Function (Twilio click-to-call from a shared number). Staff read contacts through staff_rides().
-- Later migrations that add columns to rides must run `select public.apply_ride_column_privileges();`.
create or replace function public.apply_ride_column_privileges() returns void
language plpgsql security definer set search_path = public as $$
declare cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'rides' and column_name not in ('customer_phone', 'driver_phone', 'customer_email');
  execute 'revoke select on public.rides from anon, authenticated';
  execute format('grant select (%s) on public.rides to authenticated', cols);
end $$;
revoke all on function public.apply_ride_column_privileges from public, anon, authenticated;

create or replace function public.mask_ride(r public.rides) returns public.rides
language plpgsql stable security definer set search_path = public as $$
begin
  if r.id is null or public.is_staff() then return r; end if;
  if r.customer_id = auth.uid() then
    r.driver_phone := null;
  else
    r.customer_phone := '';
    r.customer_email := '';
  end if;
  return r;
end $$;

create or replace function public.staff_rides(p_limit int default 500) returns setof public.rides
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  return query select * from public.rides order by scheduled_at desc limit least(coalesce(p_limit, 500), 2000);
end $$;

-- While masking is off (no telephony provider yet), the app may call the other party directly.
create or replace function public.ride_contact_phone(p_ride text) returns text
language plpgsql stable security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_ride;
  if not found then raise exception 'Ride not found.'; end if;
  if public.setting('call_masking', 'off') = 'on' then raise exception 'Calls go through the Aurevon line — use Call in the app.'; end if;
  if r.status not in ('accepted', 'in_progress') and not public.is_staff() then raise exception 'Calls are available during the ride.'; end if;
  if r.customer_id = auth.uid() then return r.driver_phone; end if;
  if r.driver_id = auth.uid() then return r.customer_phone; end if;
  if public.is_staff() then return r.customer_phone; end if;
  raise exception 'Ride not found.';
end $$;

create table public.masked_calls (
  id          bigint generated always as identity primary key,
  ride_id     text not null references public.rides on delete cascade,
  caller_id   uuid not null references public.profiles on delete cascade,
  caller_role text not null check (caller_role in ('customer', 'driver')),
  provider_ref text,
  created_at  timestamptz not null default now()
);
alter table public.masked_calls enable row level security;
create policy "masked calls: staff read" on public.masked_calls for select using (public.is_staff());

-- Ride-returning functions keep their names; the originals move to *_core and the public versions blank
-- the other party's contact details on the way out.
alter function public.request_ride(text, text, text, timestamptz, int, int, text, jsonb, text, numeric, text, double precision, double precision) rename to request_ride_core;
alter function public.cancel_ride(text, text) rename to cancel_ride_core;
alter function public.reschedule_ride(text, timestamptz) rename to reschedule_ride_core;
alter function public.accept_ride(text) rename to accept_ride_core;
alter function public.start_ride(text) rename to start_ride_core;
alter function public.complete_ride(text) rename to complete_ride_core;
alter function public.pay_ride_with_wallet(text) rename to pay_ride_with_wallet_core;
alter function public.add_ride_toll(text, text) rename to add_ride_toll_core;

create function public.request_ride(
  p_class_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz, p_hours int, p_passengers int,
  p_notes text default '', p_contact jsonb default '{}', p_promo_code text default null, p_expected_surge numeric default null,
  p_zone_id text default null, p_pickup_lat double precision default null, p_pickup_lng double precision default null
) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.request_ride_core(p_class_id, p_pickup, p_dropoff, p_scheduled_at, p_hours, p_passengers, p_notes, p_contact,
                                                    p_promo_code, p_expected_surge, p_zone_id, p_pickup_lat, p_pickup_lng))
$$;
create function public.cancel_ride(p_id text, p_reason text default '') returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.cancel_ride_core(p_id, p_reason)) $$;
create function public.reschedule_ride(p_id text, p_scheduled_at timestamptz) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.reschedule_ride_core(p_id, p_scheduled_at)) $$;
create function public.accept_ride(p_id text) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.accept_ride_core(p_id)) $$;
create function public.start_ride(p_id text) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.start_ride_core(p_id)) $$;
create function public.complete_ride(p_id text) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.complete_ride_core(p_id)) $$;
create function public.pay_ride_with_wallet(p_id text) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.pay_ride_with_wallet_core(p_id)) $$;
create function public.add_ride_toll(p_ride text, p_gate text) returns public.rides language sql security definer set search_path = public as $$
  select public.mask_ride(public.add_ride_toll_core(p_ride, p_gate)) $$;

-- Notification texts no longer include the driver's number when masking is on.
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
  v_body text := case when p_to <> 'staff' and public.setting('call_masking', 'off') = 'on'
                      then regexp_replace(p_body, ' \(\+?[0-9][0-9 ()-]{6,}\)', '', 'g') else p_body end;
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
    values (p_ride.id, v_uid, p_event, 'email', v_email, p_subject, v_body, v_url, v_key || ':email')
    on conflict (dedupe_key) do nothing;
  end if;
  if ('sms' = any (p_channels) or (v_uid is null and coalesce(v_email, '') = '' and 'email' = any (p_channels)))
     and coalesce(v_profile.sms_opt_in, true) and coalesce(v_phone, '') <> '' then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'sms', v_phone, p_subject, v_body, v_url, v_key || ':sms')
    on conflict (dedupe_key) do nothing;
  end if;
  if v_uid is not null and 'push' = any (p_channels) and exists (select 1 from public.push_subscriptions where user_id = v_uid) then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride.id, v_uid, p_event, 'push', v_uid::text, p_subject, v_body, v_url, v_key || ':push')
    on conflict (dedupe_key) do nothing;
  end if;
end $$;

-- ================================================================ multiple stops
alter table public.rides add column if not exists stops jsonb not null default '[]';
select public.apply_ride_column_privileges();

-- Stops between pick-up and the final drop-off; customers add them when booking or during the ride (up to 5).
-- The fare is hourly, so stops are included within the booked hours.
create or replace function public.add_ride_stop(p_ride text, p_address text, p_lat double precision default null, p_lng double precision default null)
returns public.rides language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_ride for update;
  if not found or not (r.customer_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status not in ('requested', 'accepted', 'in_progress') then raise exception 'Stops can be added until the ride ends.'; end if;
  if char_length(btrim(coalesce(p_address, ''))) < 3 or char_length(p_address) > 300 then raise exception 'Enter the stop’s address.'; end if;
  if jsonb_array_length(r.stops) >= 5 then raise exception 'A ride can have up to 5 stops.'; end if;
  if (p_lat is null) <> (p_lng is null) or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'Invalid map point.'; end if;
  update public.rides
  set stops = stops || jsonb_build_object('address', btrim(p_address), 'lat', p_lat, 'lng', p_lng, 'status', 'pending', 'addedAt', now(),
                                          'addedDuringRide', r.status <> 'requested')
  where id = p_ride returning * into r;
  if r.status in ('accepted', 'in_progress') then
    perform public.enqueue_ride_event(r, 'ride.stop_added', 'driver', 'New stop on ride ' || r.id, btrim(p_address), array['push'],
                                      jsonb_array_length(r.stops)::text);
  end if;
  return public.mask_ride(r);
end $$;

create or replace function public.remove_ride_stop(p_ride text, p_index int) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_ride for update;
  if not found or not (r.customer_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status not in ('requested', 'accepted', 'in_progress') then raise exception 'This ride has ended.'; end if;
  if p_index < 0 or p_index >= jsonb_array_length(r.stops) then raise exception 'Stop not found.'; end if;
  if r.stops -> p_index ->> 'status' <> 'pending' then raise exception 'That stop has already been made.'; end if;
  update public.rides set stops = stops - p_index where id = p_ride returning * into r;
  if r.status in ('accepted', 'in_progress') then
    perform public.enqueue_ride_event(r, 'ride.stop_removed', 'driver', 'A stop was removed from ride ' || r.id, 'Check the updated route.', array['push'],
                                      extract(epoch from now())::bigint::text);
  end if;
  return public.mask_ride(r);
end $$;

create or replace function public.set_ride_stop_status(p_ride text, p_index int, p_status text) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_ride for update;
  if not found or not (r.driver_id = auth.uid() or public.is_staff()) then raise exception 'Ride not found.'; end if;
  if r.status <> 'in_progress' then raise exception 'Start the ride first.'; end if;
  if p_status not in ('done', 'skipped') then raise exception 'Mark the stop done or skipped.'; end if;
  if p_index < 0 or p_index >= jsonb_array_length(r.stops) then raise exception 'Stop not found.'; end if;
  update public.rides set stops = jsonb_set(jsonb_set(stops, array[p_index::text, 'status'], to_jsonb(p_status)), array[p_index::text, 'at'], to_jsonb(now()))
  where id = p_ride returning * into r;
  return public.mask_ride(r);
end $$;

-- ================================================================ region-limited promo codes
alter table public.promo_codes
  add column if not exists zone_ids     text[],   -- rides: only in these service areas (null = everywhere)
  add column if not exists location_ids text[];   -- rentals: only from these pick-up hubs (null = everywhere)

drop function if exists public.check_promo_restrictions(text, uuid, text, text);
create or replace function public.check_promo_restrictions(p_code text, p_customer uuid, p_kind text, p_ignore text, p_zone text default null, p_location text default null)
returns void language plpgsql stable security definer set search_path = public as $$
declare p public.promo_codes;
begin
  if p_code is null then return; end if;
  select * into p from public.promo_codes where code = p_code;
  if p_kind = 'rental' and p.applies_to = 'rides' then raise exception 'That promo code is for chauffeur rides only.'; end if;
  if p.customer_id is not null and p.customer_id is distinct from p_customer then raise exception 'That promo code belongs to another account.'; end if;
  if p_kind = 'ride' and p.zone_ids is not null and not (coalesce(p_zone, '') = any (p.zone_ids)) then raise exception 'That promo code isn’t valid in this area.'; end if;
  if p_kind = 'rental' and p.location_ids is not null and not (coalesce(p_location, '') = any (p.location_ids)) then raise exception 'That promo code isn’t valid at this pick-up location.'; end if;
  if p.once_per_customer and (
       exists (select 1 from public.rides where promo_code = p_code and customer_id = p_customer and id <> coalesce(p_ignore, '') and status <> 'cancelled')
    or exists (select 1 from public.bookings where promo_code = p_code and customer_id = p_customer and id <> coalesce(p_ignore, '') and status <> 'cancelled')) then
    raise exception 'You’ve already used this code.';
  end if;
end $$;

create or replace function public.check_booking_promo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_promo_restrictions(new.promo_code, new.customer_id, 'rental', new.id, null, new.pickup_location_id);
  return new;
end $$;
create or replace function public.check_ride_promo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_promo_restrictions(new.promo_code, new.customer_id, 'ride', new.id, new.zone_id, null);
  return new;
end $$;

drop function if exists public.ride_promo_preview(text, int);
create or replace function public.ride_promo_preview(p_code text, p_subtotal int, p_zone text default null) returns int
language plpgsql stable security definer set search_path = public as $$
declare v public.promo_codes;
begin
  if auth.uid() is null then raise exception 'Please sign in.'; end if;
  select * into v from public.promo_codes
  where code = upper(btrim(coalesce(p_code, ''))) and active and applies_to in ('all', 'rides')
    and (valid_from is null or valid_from <= now()) and (valid_to is null or valid_to >= now())
    and (max_uses is null or uses < max_uses);
  if not found then raise exception 'The promo code is invalid or has expired.'; end if;
  perform public.check_promo_restrictions(v.code, auth.uid(), 'ride', null, p_zone, null);
  return case when v.kind = 'percent' then round(greatest(p_subtotal, 0) * v.value / 100.0)::int else least(v.value, greatest(p_subtotal, 0)) end;
end $$;

-- ================================================================ settings: two new switches
create or replace function public.get_app_settings() returns table (key text, value text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  return query select s.key, s.value from public.app_settings s
    where s.key in ('ops_email', 'ops_phone', 'referral_reward', 'ride_surge', 'ride_surge_cap', 'driver_docs_required',
                    'require_phone_verification', 'call_masking');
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
    when 'driver_docs_required', 'require_phone_verification', 'call_masking' then if v not in ('on', 'off') then raise exception 'Use on or off.'; end if;
    when 'ride_surge' then perform public.set_ride_surge(v); return;
    else raise exception 'Unknown setting.';
  end case;
  insert into public.app_settings (key, value) values (p_key, v) on conflict (key) do update set value = excluded.value;
  perform public.log_action('settings.changed', 'setting', p_key, jsonb_build_object('value', v));
end $$;

-- Lets the app show whether calls are masked (no other settings are exposed).
create or replace function public.call_masking_enabled() returns boolean
language sql stable security definer set search_path = public as $$ select public.setting('call_masking', 'off') = 'on' $$;

-- ================================================================ grants
revoke all on function public.request_ride, public.cancel_ride, public.reschedule_ride, public.accept_ride, public.start_ride,
  public.complete_ride, public.pay_ride_with_wallet, public.add_ride_toll, public.add_ride_stop, public.remove_ride_stop,
  public.set_ride_stop_status, public.demand_heatmap, public.staff_rides, public.ride_contact_phone, public.ride_promo_preview,
  public.get_app_settings, public.set_app_setting
  from public;
grant execute on function public.request_ride, public.cancel_ride, public.reschedule_ride, public.accept_ride, public.start_ride,
  public.complete_ride, public.pay_ride_with_wallet, public.add_ride_toll, public.add_ride_stop, public.remove_ride_stop,
  public.set_ride_stop_status, public.demand_heatmap, public.staff_rides, public.ride_contact_phone, public.ride_promo_preview,
  public.get_app_settings, public.set_app_setting
  to authenticated;
grant execute on function public.set_otp_channel, public.call_masking_enabled to anon, authenticated;
revoke all on function public.request_ride_core, public.cancel_ride_core, public.reschedule_ride_core, public.accept_ride_core,
  public.start_ride_core, public.complete_ride_core, public.pay_ride_with_wallet_core, public.add_ride_toll_core,
  public.otp_channel_for, public.mask_ride
  from public, anon, authenticated;
grant execute on function public.otp_channel_for to service_role;

-- Drivers see a request's stops (addresses only) before accepting.
drop function if exists public.open_ride_requests();
create or replace function public.open_ride_requests()
returns table (
  id text, ride_class_id text, ride_class_name text, pickup_address text, dropoff_address text, scheduled_at timestamptz,
  ends_at timestamptz, is_asap boolean, hours int, passengers int, notes text, total_amount int, customer_first_name text,
  created_at timestamptz, stops jsonb, zone_name text
)
language sql stable security definer set search_path = public as $$
  select r.id, r.ride_class_id, r.ride_class_name, r.pickup_address, r.dropoff_address, r.scheduled_at, r.ends_at, r.is_asap,
         r.hours, r.passengers, r.notes, r.total_amount, split_part(r.customer_name, ' ', 1), r.created_at,
         (select coalesce(jsonb_agg(jsonb_build_object('address', s ->> 'address', 'status', s ->> 'status')), '[]') from jsonb_array_elements(r.stops) s),
         r.zone_name
  from public.rides r
  where public.is_driver() and r.status = 'requested' and r.ends_at > now()
    and not exists (select 1 from public.ride_rejections x where x.ride_id = r.id and x.driver_id = auth.uid())
  order by r.is_asap desc, r.scheduled_at
  limit 100
$$;
revoke all on function public.open_ride_requests from public;
grant execute on function public.open_ride_requests to authenticated;
