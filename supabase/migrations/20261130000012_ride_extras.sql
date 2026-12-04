-- Aurevon — driver profiles and ratings, surge pricing and promo codes for rides, wallet, referrals,
-- SOS alerts, live tracking with share links, and driver ↔ customer chat.
-- Placeholder business values live in app_settings: referral_reward (₦), ride_surge ('auto' or 1–3), ride_surge_cap, ops_phone.

-- ================================================================ profiles
alter table public.profiles
  add column if not exists vehicle_model       text not null default '',
  add column if not exists vehicle_colour      text not null default '',
  add column if not exists vehicle_plate       text not null default '',
  add column if not exists driver_rating       numeric(3,2),
  add column if not exists driver_rating_count int  not null default 0,
  add column if not exists referral_code       text unique,
  add column if not exists referred_by         uuid references public.profiles on delete set null;

create or replace function public.new_referral_code(p_name text) returns text
language sql volatile as $$
  select upper(substr(regexp_replace(coalesce(p_name, '') || 'AUR', '[^A-Za-z]', '', 'g'), 1, 3))
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6))
$$;

create or replace function public.set_referral_code() returns trigger
language plpgsql as $$
begin
  if new.referral_code is null then new.referral_code := public.new_referral_code(new.full_name); end if;
  return new;
end $$;
create trigger profiles_referral_code before insert on public.profiles for each row execute function public.set_referral_code();
update public.profiles set referral_code = public.new_referral_code(full_name) where referral_code is null;

-- Server functions that must write protected columns set this for the rest of the transaction.
create or replace function public.trusted_write() returns boolean
language sql stable as $$ select coalesce(current_setting('aurevon.trusted', true), '') = 'on' $$;

-- As in 20261130000011, plus: ratings, referral fields are server-only; drivers edit their own vehicle.
create or replace function public.protect_profile_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.trusted_write() then return new; end if;   -- service role / SQL editor / trusted functions
  if old.email <> '' then
    new.email := old.email;
  elsif new.email <> '' and new.email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address.';
  end if;
  new.email := lower(new.email);
  new.driver_rating := old.driver_rating;
  new.driver_rating_count := old.driver_rating_count;
  new.referral_code := old.referral_code;
  new.referred_by := old.referred_by;
  if not public.is_staff() then
    new.role := old.role;
    new.licence_verified_at := old.licence_verified_at;
    new.notes := old.notes;
    new.blocked_at := old.blocked_at;
  elsif not public.is_admin() then
    new.role := old.role;
  end if;
  if new.role <> 'driver' then new.driver_online := false; end if;
  new.vehicle_model := left(btrim(new.vehicle_model), 60);
  new.vehicle_colour := left(btrim(new.vehicle_colour), 30);
  new.vehicle_plate := upper(left(btrim(new.vehicle_plate), 15));
  if new.avatar_url <> '' and new.avatar_url !~ '^https://' then
    raise exception 'Profile photos must be uploaded through the app.';
  end if;
  return new;
end $$;

-- ================================================================ promo codes for rides
alter table public.promo_codes
  add column if not exists applies_to  text not null default 'all' check (applies_to in ('all', 'rentals', 'rides')),
  add column if not exists description text not null default '',
  add column if not exists created_at  timestamptz not null default now();

-- create_booking() predates applies_to; refuse ride-only codes on rentals here.
create or replace function public.check_booking_promo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.promo_code is not null and exists (select 1 from public.promo_codes where code = new.promo_code and applies_to = 'rides') then
    raise exception 'That promo code is for chauffeur rides only.';
  end if;
  return new;
end $$;
create trigger bookings_check_promo before insert on public.bookings for each row execute function public.check_booking_promo();

-- ================================================================ rides: pricing, payment, driver snapshot, sharing
alter table public.rides
  add column if not exists surge_multiplier numeric(4,2) not null default 1 check (surge_multiplier between 1 and 3),
  add column if not exists base_amount      int,
  add column if not exists promo_code       text references public.promo_codes,
  add column if not exists discount         int not null default 0,
  add column if not exists payment_method   text,
  add column if not exists paid_at          timestamptz,
  add column if not exists driver_vehicle   text,
  add column if not exists share_token      uuid unique;
update public.rides set base_amount = unit_price * hours where base_amount is null;

-- Surge: staff can fix a multiplier ('1.5') or leave it on 'auto', where it follows demand —
-- open requests in the last 30 minutes per online driver. Rides more than 2 hours ahead never surge.
create or replace function public.ride_surge(p_at timestamptz default null) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v_setting text; v_open int; v_drivers int; v_ratio numeric; v_cap numeric;
begin
  if p_at is not null and p_at > now() + interval '2 hours' then return 1; end if;
  select value into v_setting from public.app_settings where key = 'ride_surge';
  if coalesce(v_setting, 'auto') <> 'auto' then return v_setting::numeric; end if;
  select count(*) into v_open from public.rides
  where status = 'requested' and created_at > now() - interval '30 minutes' and scheduled_at < now() + interval '2 hours';
  select count(*) into v_drivers from public.profiles where role = 'driver' and driver_online;
  v_ratio := v_open::numeric / greatest(v_drivers, 1);
  v_cap := coalesce((select value::numeric from public.app_settings where key = 'ride_surge_cap'), 2);
  return least(v_cap, case when v_ratio < 1 then 1 when v_ratio < 2 then 1.25 when v_ratio < 3 then 1.5 else 2 end);
end $$;

create or replace function public.ride_surge_setting() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  return coalesce((select value from public.app_settings where key = 'ride_surge'), 'auto');
end $$;

create or replace function public.set_ride_surge(p_value text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  if p_value <> 'auto' and (p_value !~ '^[0-9](\.[0-9]{1,2})?$' or p_value::numeric < 1 or p_value::numeric > 3) then
    raise exception 'Surge must be auto, or a multiplier from 1 to 3.';
  end if;
  insert into public.app_settings (key, value) values ('ride_surge', p_value) on conflict (key) do update set value = excluded.value;
  perform public.log_action('ride.surge', 'setting', 'ride_surge', jsonb_build_object('value', p_value));
end $$;

-- Replaces the 20261130000011 version: adds surge and promo codes. p_expected_surge is the multiplier the
-- customer was shown; if demand rose since, the request is refused so the fare never changes silently.
drop function if exists public.request_ride(text, text, text, timestamptz, int, int, text, jsonb);
create or replace function public.request_ride(
  p_class_id text, p_pickup text, p_dropoff text, p_scheduled_at timestamptz, p_hours int, p_passengers int,
  p_notes text default '', p_contact jsonb default '{}', p_promo_code text default null, p_expected_surge numeric default null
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
  v_code text := nullif(upper(btrim(coalesce(p_promo_code, ''))), '');
  v_promo public.promo_codes;
  v_surge numeric;
  v_base int; v_tax int; v_subtotal int; v_discount int := 0;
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

  v_surge := public.ride_surge(case when v_asap then null else v_at end);
  if p_expected_surge is not null and v_surge > p_expected_surge then
    raise exception 'Demand just went up: fares are now ×%. Check the new price and request again.', v_surge;
  end if;
  v_base := (round(v_class.price_per_hour * p_hours * v_surge / 100.0) * 100)::int;
  v_tax := round(v_base * 0.08)::int;
  v_subtotal := v_base + v_tax;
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
    hours, passengers, notes, unit_price, base_amount, surge_multiplier, tax_amount, discount, promo_code, total_amount,
    customer_name, customer_phone, customer_email
  ) values (
    v_uid, v_class.id, v_class.name, btrim(p_pickup), btrim(p_dropoff), v_at, v_at + make_interval(hours => p_hours), v_asap,
    p_hours, p_passengers, btrim(coalesce(p_notes, '')), v_class.price_per_hour, v_base, v_surge, v_tax, v_discount, v_code,
    greatest(0, v_subtotal - v_discount), v_name, v_phone, coalesce(nullif(v_email, ''), v_profile.email)
  ) returning * into r;

  update public.profiles
  set full_name = case when full_name = '' then v_name else full_name end,
      phone = case when phone = '' then v_phone else phone end
  where id = v_uid and (full_name = '' or phone = '');

  perform public.log_action('ride.requested', 'ride', r.id, jsonb_build_object('class', v_class.id, 'scheduled_at', v_at, 'surge', v_surge, 'promo', v_code));
  return r;
end $$;

-- Driver's vehicle is copied onto the ride when a driver is assigned; paid_at is stamped on payment.
create or replace function public.ride_before_update() returns trigger
language plpgsql security definer set search_path = public as $$
declare p public.profiles;
begin
  if new.driver_id is null then
    new.driver_vehicle := null;
  elsif new.driver_id is distinct from old.driver_id then
    select * into p from public.profiles where id = new.driver_id;
    new.driver_vehicle := nullif(concat_ws(' · ', nullif(btrim(p.vehicle_colour || ' ' || p.vehicle_model), ''), nullif(p.vehicle_plate, '')), '');
  end if;
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    new.paid_at := now();
    new.payment_method := coalesce(new.payment_method, 'Cash / transfer');
  end if;
  return new;
end $$;
create trigger rides_before_update before update on public.rides for each row execute function public.ride_before_update();

-- ================================================================ wallet
create table public.wallets (
  user_id    uuid primary key references public.profiles on delete cascade,
  balance    int not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create table public.wallet_transactions (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references public.profiles on delete cascade,
  amount        int not null check (amount <> 0),                -- + credit, − debit (naira)
  kind          text not null check (kind in ('topup', 'referral', 'ride_payment', 'refund', 'adjustment')),
  ride_id       text references public.rides on delete set null,
  reference     text not null unique,                             -- idempotency key
  note          text not null default '',
  balance_after int not null,
  created_at    timestamptz not null default now()
);
create index on public.wallet_transactions (user_id, created_at desc);

create table public.wallet_topups (
  reference  text primary key,
  user_id    uuid not null references public.profiles on delete cascade,
  amount     int not null check (amount between 1000 and 1000000),
  status     text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  created_at timestamptz not null default now()
);

-- The only way money moves. Returns the existing row if the reference was already posted.
create or replace function public.wallet_post(p_user uuid, p_amount int, p_kind text, p_ride text, p_reference text, p_note text default '')
returns public.wallet_transactions
language plpgsql security definer set search_path = public as $$
declare v_balance int; t public.wallet_transactions;
begin
  select * into t from public.wallet_transactions where reference = p_reference;
  if found then return t; end if;
  insert into public.wallets (user_id) values (p_user) on conflict (user_id) do nothing;
  begin
    update public.wallets set balance = balance + p_amount, updated_at = now() where user_id = p_user returning balance into v_balance;
  exception when check_violation then
    raise exception 'Not enough money in your wallet.';
  end;
  insert into public.wallet_transactions (user_id, amount, kind, ride_id, reference, note, balance_after)
  values (p_user, p_amount, p_kind, p_ride, p_reference, coalesce(p_note, ''), v_balance)
  returning * into t;
  return t;
end $$;

create or replace function public.pay_ride_with_wallet(p_id text) returns public.rides
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_id for update;
  if not found or r.customer_id is distinct from auth.uid() then raise exception 'Ride not found.'; end if;
  if r.status = 'cancelled' then raise exception 'This ride was cancelled.'; end if;
  if r.payment_status = 'paid' then raise exception 'This ride is already paid.'; end if;
  perform public.wallet_post(auth.uid(), -r.total_amount, 'ride_payment', r.id, 'ride:' || r.id, 'Ride ' || r.id);
  update public.rides set payment_status = 'paid', payment_method = 'Wallet' where id = p_id returning * into r;
  return r;
end $$;

-- Wallet-paid rides that are cancelled are refunded to the wallet; every payment gets a receipt.
create or replace function public.on_ride_payment_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.payment_status = 'paid' and new.payment_status = 'refunded' and old.payment_method = 'Wallet' then
    perform public.wallet_post(new.customer_id, new.total_amount, 'refund', new.id, 'refund:ride:' || new.id, 'Refund for ride ' || new.id);
  end if;
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    perform public.enqueue_ride_event(new, 'ride.paid', 'customer', 'Payment received for ride ' || new.id,
      'Thanks — ₦' || to_char(new.total_amount, 'FM999,999,999,990') || ' received (' || coalesce(new.payment_method, 'payment') ||
      '). Your invoice is in the app.', array['email']);
  end if;
  return new;
end $$;
create trigger rides_payment after update of payment_status on public.rides for each row execute function public.on_ride_payment_change();

-- Paystack top-up, confirmed server-side by settlePayment() in the Edge Functions (service role only).
create or replace function public.credit_wallet_topup(p_reference text, p_amount int) returns public.wallet_transactions
language plpgsql security definer set search_path = public as $$
declare v public.wallet_topups;
begin
  select * into v from public.wallet_topups where reference = p_reference for update;
  if not found then raise exception 'Unknown top-up reference.'; end if;
  if v.amount <> p_amount then raise exception 'Top-up amount does not match.'; end if;
  update public.wallet_topups set status = 'paid' where reference = p_reference;
  return public.wallet_post(v.user_id, v.amount, 'topup', null, 'topup:' || p_reference, 'Wallet top-up');
end $$;

-- Support corrections by managers, always with a reason.
create or replace function public.adjust_wallet(p_user uuid, p_amount int, p_note text) returns public.wallet_transactions
language plpgsql security definer set search_path = public as $$
declare t public.wallet_transactions;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Give a reason for the adjustment.'; end if;
  t := public.wallet_post(p_user, p_amount, 'adjustment', null, 'adjust:' || gen_random_uuid(), btrim(p_note));
  perform public.log_action('wallet.adjusted', 'wallet', p_user::text, jsonb_build_object('amount', p_amount, 'note', p_note));
  return t;
end $$;

-- ================================================================ referrals
create table public.referral_rewards (
  referred_id uuid primary key references public.profiles on delete cascade,
  referrer_id uuid not null references public.profiles on delete cascade,
  amount      int not null,
  created_at  timestamptz not null default now()
);

create or replace function public.apply_referral_code(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare v_me public.profiles; v_ref public.profiles;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  select * into v_me from public.profiles where id = auth.uid();
  if v_me.referred_by is not null then raise exception 'You’ve already used a referral code.'; end if;
  select * into v_ref from public.profiles where referral_code = upper(btrim(coalesce(p_code, '')));
  if not found then raise exception 'That referral code doesn’t exist.'; end if;
  if v_ref.id = v_me.id then raise exception 'You can’t use your own code.'; end if;
  if v_me.created_at < now() - interval '30 days' then raise exception 'Referral codes must be used within 30 days of joining.'; end if;
  if exists (select 1 from public.rides where customer_id = v_me.id and status = 'completed')
     or exists (select 1 from public.bookings where customer_id = v_me.id and status = 'completed') then
    raise exception 'Referral codes are for new customers, before their first trip.';
  end if;
  perform set_config('aurevon.trusted', 'on', true);
  update public.profiles set referred_by = v_ref.id where id = v_me.id;
  perform set_config('aurevon.trusted', '', true);
  perform public.log_action('referral.applied', 'profile', v_me.id::text, jsonb_build_object('referrer', v_ref.id));
  return coalesce(nullif(split_part(v_ref.full_name, ' ', 1), ''), 'your friend');
end $$;

-- Called when a customer completes their first ride or rental: both people get the reward once.
create or replace function public.grant_referral_reward(p_uid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_me public.profiles; v_amount int;
begin
  select * into v_me from public.profiles where id = p_uid;
  if v_me.referred_by is null or exists (select 1 from public.referral_rewards where referred_id = p_uid) then return; end if;
  v_amount := coalesce((select value::int from public.app_settings where key = 'referral_reward'), 5000);
  insert into public.referral_rewards (referred_id, referrer_id, amount) values (p_uid, v_me.referred_by, v_amount);
  perform public.wallet_post(v_me.referred_by, v_amount, 'referral', null, 'referral:' || p_uid || ':referrer', 'Referral reward — a friend took their first trip');
  perform public.wallet_post(p_uid, v_amount, 'referral', null, 'referral:' || p_uid || ':referred', 'Welcome reward for joining with a referral code');
  insert into public.notifications_outbox (user_id, event, channel, recipient, subject, body, url, dedupe_key)
  select x.id, 'referral.reward', 'email', x.email, '₦' || to_char(v_amount, 'FM999,999,990') || ' added to your Aurevon wallet',
         'Thanks for spreading the word. Use it on your next ride.', '/wallet', 'referral.reward:' || p_uid || ':' || x.id
  from public.profiles x where x.id in (p_uid, v_me.referred_by) and x.email <> ''
  on conflict (dedupe_key) do nothing;
end $$;

create or replace function public.on_trip_completed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    perform public.grant_referral_reward(new.customer_id);
  end if;
  return new;
end $$;
create trigger rides_referral after update of status on public.rides for each row execute function public.on_trip_completed();
create trigger bookings_referral after update of status on public.bookings for each row execute function public.on_trip_completed();

create or replace function public.referral_summary()
returns table (code text, joined int, rewarded int, earned int, reward_amount int, referred_by_name text)
language sql stable security definer set search_path = public as $$
  select p.referral_code,
         (select count(*)::int from public.profiles x where x.referred_by = p.id),
         (select count(*)::int from public.referral_rewards x where x.referrer_id = p.id),
         (select coalesce(sum(amount), 0)::int from public.referral_rewards x where x.referrer_id = p.id),
         coalesce((select value::int from public.app_settings where key = 'referral_reward'), 5000),
         (select nullif(split_part(r.full_name, ' ', 1), '') from public.profiles r where r.id = p.referred_by)
  from public.profiles p where p.id = auth.uid()
$$;

-- ================================================================ ratings (customer → driver)
create table public.ride_ratings (
  ride_id     text primary key references public.rides on delete cascade,
  customer_id uuid not null references public.profiles on delete cascade,
  driver_id   uuid references public.profiles on delete set null,
  rating      int  not null check (rating between 1 and 5),
  comment     text not null default '' check (char_length(comment) <= 1000),
  tags        text[] not null default '{}',
  created_at  timestamptz not null default now()
);

create or replace function public.rate_ride(p_id text, p_rating int, p_comment text default '', p_tags text[] default '{}')
returns public.ride_ratings
language plpgsql security definer set search_path = public as $$
declare r public.rides; v public.ride_ratings;
begin
  select * into r from public.rides where id = p_id;
  if not found or r.customer_id is distinct from auth.uid() then raise exception 'Ride not found.'; end if;
  if r.status <> 'completed' then raise exception 'You can rate a ride once it’s completed.'; end if;
  if r.completed_at < now() - interval '30 days' then raise exception 'Ratings close 30 days after the ride.'; end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then raise exception 'Choose 1 to 5 stars.'; end if;
  if exists (select 1 from public.ride_ratings where ride_id = p_id) then raise exception 'You’ve already rated this ride.'; end if;
  if coalesce(array_length(p_tags, 1), 0) > 6 or exists (select 1 from unnest(p_tags) t where char_length(t) > 40) then
    raise exception 'Too many tags.';
  end if;
  insert into public.ride_ratings (ride_id, customer_id, driver_id, rating, comment, tags)
  values (p_id, r.customer_id, r.driver_id, p_rating, btrim(coalesce(p_comment, '')), coalesce(p_tags, '{}'))
  returning * into v;
  return v;
end $$;

create or replace function public.after_ride_rating() returns trigger
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  if new.driver_id is not null then
    perform set_config('aurevon.trusted', 'on', true);       -- driver_rating is server-only
    update public.profiles p
    set driver_rating = s.avg_rating, driver_rating_count = s.n
    from (select round(avg(rating), 2) avg_rating, count(*)::int n from public.ride_ratings where driver_id = new.driver_id) s
    where p.id = new.driver_id;
    perform set_config('aurevon.trusted', '', true);
  end if;
  if new.rating <= 3 then
    select * into r from public.rides where id = new.ride_id;
    perform public.enqueue_ride_event(r, 'ride.low_rating', 'staff', new.rating || '★ rating for ride ' || r.id,
      coalesce(r.driver_name, 'Driver') || ' · ' || r.customer_name || ' (' || r.customer_phone || '): ' || coalesce(nullif(new.comment, ''), 'no comment'),
      array['email']);
  end if;
  return new;
end $$;
create trigger ride_ratings_after after insert on public.ride_ratings for each row execute function public.after_ride_rating();

-- ================================================================ live tracking & share links
create table public.ride_positions (
  id          bigint generated always as identity primary key,
  ride_id     text not null references public.rides on delete cascade,
  lat         double precision not null check (lat between -90 and 90),
  lng         double precision not null check (lng between -180 and 180),
  heading     int check (heading between 0 and 360),
  speed_kmh   int check (speed_kmh between 0 and 300),
  accuracy_m  int,
  recorded_at timestamptz not null default now()
);
create index on public.ride_positions (ride_id, recorded_at desc);

create or replace function public.post_ride_position(
  p_ride text, p_lat double precision, p_lng double precision, p_heading int default null, p_speed_kmh int default null, p_accuracy_m int default null
) returns void
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_ride;
  if not found or r.driver_id is distinct from auth.uid() then raise exception 'Ride not found.'; end if;
  if r.status not in ('accepted', 'in_progress') then raise exception 'Location is only shared during a ride.'; end if;
  -- One point every 4 seconds is plenty for a map.
  if exists (select 1 from public.ride_positions where ride_id = p_ride and recorded_at > now() - interval '4 seconds') then return; end if;
  insert into public.ride_positions (ride_id, lat, lng, heading, speed_kmh, accuracy_m)
  values (p_ride, p_lat, p_lng, p_heading, p_speed_kmh, p_accuracy_m);
end $$;

create or replace function public.share_ride(p_id text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  update public.rides set share_token = coalesce(share_token, gen_random_uuid())
  where id = p_id and customer_id = auth.uid() and status in ('requested', 'accepted', 'in_progress')
  returning share_token into v;
  if v is null then raise exception 'Only an upcoming or ongoing ride can be shared.'; end if;
  return v;
end $$;

-- Public, read-only view for a share link: no phone numbers, no prices, location only during the ride.
create or replace function public.get_tracked_ride(p_token uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.rides; p public.ride_positions;
begin
  select * into r from public.rides where share_token = p_token;
  if not found or r.status = 'cancelled' or (r.status = 'completed' and r.completed_at < now() - interval '1 hour') then
    return jsonb_build_object('expired', true);
  end if;
  if r.status in ('accepted', 'in_progress') then
    select * into p from public.ride_positions where ride_id = r.id order by recorded_at desc limit 1;
  end if;
  return jsonb_build_object(
    'expired', false, 'id', r.id, 'status', r.status, 'rideClassName', r.ride_class_name,
    'pickupAddress', r.pickup_address, 'dropoffAddress', r.dropoff_address, 'scheduledAt', r.scheduled_at, 'isAsap', r.is_asap,
    'passengerFirstName', split_part(r.customer_name, ' ', 1), 'driverFirstName', split_part(r.driver_name, ' ', 1),
    'driverVehicle', r.driver_vehicle, 'startedAt', r.started_at, 'completedAt', r.completed_at,
    'position', case when p.id is null then null else jsonb_build_object('lat', p.lat, 'lng', p.lng, 'heading', p.heading, 'speedKmh', p.speed_kmh, 'recordedAt', p.recorded_at) end
  );
end $$;

-- ================================================================ driver ↔ customer chat
create table public.ride_messages (
  id          bigint generated always as identity primary key,
  ride_id     text not null references public.rides on delete cascade,
  sender_id   uuid not null references public.profiles on delete cascade,
  sender_role text not null check (sender_role in ('customer', 'driver')),
  body        text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at  timestamptz not null default now()
);
create index on public.ride_messages (ride_id, created_at);

create or replace function public.send_ride_message(p_ride text, p_body text) returns public.ride_messages
language plpgsql security definer set search_path = public as $$
declare r public.rides; v_role text; m public.ride_messages; v_to uuid;
begin
  select * into r from public.rides where id = p_ride;
  if not found then raise exception 'Ride not found.'; end if;
  if r.customer_id = auth.uid() then v_role := 'customer'; v_to := r.driver_id;
  elsif r.driver_id = auth.uid() then v_role := 'driver'; v_to := r.customer_id;
  else raise exception 'Ride not found.';
  end if;
  if r.status not in ('accepted', 'in_progress') or r.driver_id is null then
    raise exception 'Chat opens when a driver accepts the ride and closes when it ends.';
  end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 then raise exception 'Type a message.'; end if;
  insert into public.ride_messages (ride_id, sender_id, sender_role, body) values (p_ride, auth.uid(), v_role, btrim(p_body))
  returning * into m;
  if exists (select 1 from public.push_subscriptions where user_id = v_to) then
    insert into public.notifications_outbox (ride_id, user_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (r.id, v_to, 'ride.message', 'push', v_to::text,
            case when v_role = 'driver' then coalesce(r.driver_name, 'Your driver') else split_part(r.customer_name, ' ', 1) || ' (ride ' || r.id || ')' end,
            left(m.body, 140), case when v_role = 'driver' then '/rides/' || r.id || '?chat=1' else '/driver?chat=' || r.id end,
            'ride.message:' || m.id)
    on conflict (dedupe_key) do nothing;
  end if;
  return m;
end $$;

-- ================================================================ SOS
create table public.sos_alerts (
  id              bigint generated always as identity primary key,
  user_id         uuid not null references public.profiles on delete cascade,
  role            text not null check (role in ('customer', 'driver')),
  ride_id         text references public.rides on delete set null,
  booking_id      text references public.bookings on delete set null,
  lat             double precision check (lat between -90 and 90),
  lng             double precision check (lng between -180 and 180),
  accuracy_m      int,
  message         text not null default '' check (char_length(message) <= 500),
  status          text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by     uuid references public.profiles on delete set null,
  resolution_note text,
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz
);
create index on public.sos_alerts (status, created_at desc);

-- Alerts the safety team at once by email and SMS (app_settings ops_email / ops_phone).
-- A second press within 2 minutes updates the location on the same alert instead of opening another.
create or replace function public.raise_sos(
  p_ride text default null, p_booking text default null, p_lat double precision default null, p_lng double precision default null,
  p_accuracy_m int default null, p_message text default ''
) returns public.sos_alerts
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_me public.profiles; v_role text := 'customer'; r public.rides; a public.sos_alerts;
  v_ops_email text; v_ops_phone text; v_body text; v_subject text;
begin
  if v_uid is null then raise exception 'Please sign in.'; end if;
  select * into v_me from public.profiles where id = v_uid;
  if p_ride is not null then
    select * into r from public.rides where id = p_ride;
    if not found then raise exception 'Ride not found.'; end if;
    if r.driver_id = v_uid then v_role := 'driver';
    elsif r.customer_id is distinct from v_uid then raise exception 'Ride not found.';
    end if;
  elsif p_booking is not null and not exists (select 1 from public.bookings where id = p_booking and customer_id = v_uid) then
    raise exception 'Booking not found.';
  end if;

  select * into a from public.sos_alerts where user_id = v_uid and status = 'open' and created_at > now() - interval '2 minutes'
  order by created_at desc limit 1;
  if found then
    update public.sos_alerts set lat = coalesce(p_lat, lat), lng = coalesce(p_lng, lng), accuracy_m = coalesce(p_accuracy_m, accuracy_m),
      message = coalesce(nullif(btrim(p_message), ''), message)
    where id = a.id returning * into a;
    return a;
  end if;

  insert into public.sos_alerts (user_id, role, ride_id, booking_id, lat, lng, accuracy_m, message)
  values (v_uid, v_role, p_ride, p_booking, p_lat, p_lng, p_accuracy_m, left(btrim(coalesce(p_message, '')), 500))
  returning * into a;

  v_subject := '[SOS] ' || initcap(v_role) || ' emergency — ' || coalesce(nullif(v_me.full_name, ''), v_me.phone);
  v_body := coalesce(nullif(v_me.phone, ''), 'no phone') ||
    coalesce(' · ride ' || p_ride, '') || coalesce(' · booking ' || p_booking, '') ||
    case when p_lat is not null then ' · https://maps.google.com/?q=' || p_lat || ',' || p_lng else ' · location not shared' end ||
    coalesce(' · "' || nullif(btrim(p_message), '') || '"', '');
  select value into v_ops_email from public.app_settings where key = 'ops_email';
  select value into v_ops_phone from public.app_settings where key = 'ops_phone';
  if v_ops_email is not null then
    insert into public.notifications_outbox (ride_id, booking_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride, p_booking, 'staff.sos', 'email', v_ops_email, v_subject, v_body, '/admin?tab=rides', 'sos:' || a.id || ':email');
  end if;
  if v_ops_phone is not null then
    insert into public.notifications_outbox (ride_id, booking_id, event, channel, recipient, subject, body, url, dedupe_key)
    values (p_ride, p_booking, 'staff.sos', 'sms', v_ops_phone, v_subject, v_body, '/admin?tab=rides', 'sos:' || a.id || ':sms');
  end if;
  perform public.log_action('sos.raised', 'sos', a.id::text, jsonb_build_object('ride', p_ride, 'booking', p_booking));
  return a;
end $$;

create or replace function public.resolve_sos(p_id bigint, p_note text default '') returns public.sos_alerts
language plpgsql security definer set search_path = public as $$
declare a public.sos_alerts;
begin
  if not public.is_staff() then raise exception 'Staff only.'; end if;
  update public.sos_alerts set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution_note = nullif(btrim(p_note), '')
  where id = p_id and status = 'open' returning * into a;
  if not found then raise exception 'This alert is already resolved.'; end if;
  perform public.log_action('sos.resolved', 'sos', p_id::text, jsonb_build_object('note', p_note));
  return a;
end $$;

-- ================================================================ RLS
alter table public.wallets             enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.wallet_topups       enable row level security;
alter table public.referral_rewards    enable row level security;
alter table public.ride_ratings        enable row level security;
alter table public.ride_positions      enable row level security;
alter table public.ride_messages       enable row level security;
alter table public.sos_alerts          enable row level security;

create policy "wallets: own or staff" on public.wallets for select using (user_id = auth.uid() or public.is_staff());
create policy "wallet tx: own or staff" on public.wallet_transactions for select using (user_id = auth.uid() or public.is_staff());
create policy "topups: own or staff" on public.wallet_topups for select using (user_id = auth.uid() or public.is_staff());
create policy "referral rewards: own or staff" on public.referral_rewards for select
  using (referrer_id = auth.uid() or referred_id = auth.uid() or public.is_staff());
create policy "ride ratings: parties or staff" on public.ride_ratings for select
  using (customer_id = auth.uid() or driver_id = auth.uid() or public.is_staff());
create policy "ride positions: parties or staff" on public.ride_positions for select
  using (exists (select 1 from public.rides r where r.id = ride_positions.ride_id and (r.customer_id = auth.uid() or r.driver_id = auth.uid() or public.is_staff())));
create policy "ride messages: parties or staff" on public.ride_messages for select
  using (exists (select 1 from public.rides r where r.id = ride_messages.ride_id and (r.customer_id = auth.uid() or r.driver_id = auth.uid() or public.is_staff())));
create policy "sos: own or staff" on public.sos_alerts for select using (user_id = auth.uid() or public.is_staff());

-- Profile photos: public bucket, each user writes only inside their own folder.
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
    execute $p$ create policy "avatars: own upload" on storage.objects for insert to authenticated
      with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text) $p$;
    execute $p$ create policy "avatars: own update" on storage.objects for update to authenticated
      using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text) $p$;
  end if;
end $$;

-- ================================================================ grants, Realtime
revoke all on function public.ride_surge, public.ride_surge_setting, public.set_ride_surge, public.request_ride,
  public.pay_ride_with_wallet, public.apply_referral_code, public.referral_summary, public.rate_ride, public.post_ride_position,
  public.share_ride, public.get_tracked_ride, public.send_ride_message, public.raise_sos, public.resolve_sos, public.adjust_wallet
  from public;
grant execute on function public.ride_surge, public.get_tracked_ride to anon, authenticated;
grant execute on function public.ride_surge_setting, public.set_ride_surge, public.request_ride, public.pay_ride_with_wallet,
  public.apply_referral_code, public.referral_summary, public.rate_ride, public.post_ride_position, public.share_ride,
  public.send_ride_message, public.raise_sos, public.resolve_sos, public.adjust_wallet
  to authenticated;
revoke all on function public.wallet_post, public.grant_referral_reward, public.credit_wallet_topup from public, anon, authenticated;
grant execute on function public.credit_wallet_topup to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.wallets, public.ride_positions, public.ride_messages, public.sos_alerts, public.ride_ratings;
  end if;
end $$;

-- Lets the request form show a promo discount before submitting (codes themselves stay unreadable to customers).
create or replace function public.ride_promo_preview(p_code text, p_subtotal int) returns int
language plpgsql stable security definer set search_path = public as $$
declare v public.promo_codes;
begin
  if auth.uid() is null then raise exception 'Please sign in.'; end if;
  select * into v from public.promo_codes
  where code = upper(btrim(coalesce(p_code, ''))) and active and applies_to in ('all', 'rides')
    and (valid_from is null or valid_from <= now()) and (valid_to is null or valid_to >= now())
    and (max_uses is null or uses < max_uses);
  if not found then raise exception 'The promo code is invalid or has expired.'; end if;
  return case when v.kind = 'percent' then round(greatest(p_subtotal, 0) * v.value / 100.0)::int else least(v.value, greatest(p_subtotal, 0)) end;
end $$;
revoke all on function public.ride_promo_preview from public;
grant execute on function public.ride_promo_preview to authenticated;
