// Runs the Supabase migrations in PGlite and exercises the booking lifecycle.
// Usage: npm run test:db   (runs every migration in PGlite and walks a booking through its lifecycle)
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url));
const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
let failures = 0;
const ok = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
};
const expectError = async (sql, params, pattern, label) => {
  try {
    await db.query(sql, params);
    ok(false, `${label} (no error raised)`);
  } catch (e) {
    ok(pattern.test(e.message), `${label} → "${e.message}"`);
  }
};

// --- Supabase stand-ins: auth schema, roles, extensions schema
await db.exec(`
  create schema extensions;
  create schema auth;
  create table auth.users (id uuid primary key, email text, phone text, phone_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
`);

for (const file of readdirSync(join(root, 'supabase/migrations')).sort()) {
  try {
    await db.exec(readFileSync(join(root, 'supabase/migrations', file), 'utf8'));
    ok(true, `migration ${file}`);
  } catch (e) {
    ok(false, `migration ${file}: ${e.message}`);
    process.exit(1);
  }
}
// Supabase's default privileges: API roles can reach public tables; RLS decides rows.
await db.exec(`grant usage on schema public to anon, authenticated; grant select, insert, update, delete on all tables in schema public to anon, authenticated; grant usage, select on all sequences in schema public to anon, authenticated;`);
// …then the column privileges the migrations set on top (call masking hides contact columns of rides).
await db.exec(`select public.apply_ride_column_privileges()`);
await db.exec(readFileSync(join(root, 'supabase/seed.sql'), 'utf8'));
await db.exec(readFileSync(join(root, 'supabase/seed.sql'), 'utf8')); // idempotent
ok((await db.query('select count(*)::int n from cars')).rows[0].n === 11, 'seed: 11 fleet cars (re-run safe)');
ok((await db.query("select count(*)::int n from cars where category not in ('SUV', 'Luxury')")).rows[0].n === 0, 'seed: fleet is SUV and Luxury only');

// Test fixtures with fixed prices, so these checks don't depend on the live fleet's rates.
await db.exec(`
  insert into cars (id, name, brand, model, year, category, price_per_day, price_per_hour, transmission, fuel_type, seats, doors, image_path) values
    ('car-audi-r8', 'Fixture Sports', 'Test', 'S', 2024, 'Sports', 800000, 150000, 'Automatic', 'Petrol', 2, 2, '/x.jpg'),
    ('car-range-rover', 'Fixture SUV', 'Test', 'U', 2024, 'SUV', 800000, 180000, 'Automatic', 'Hybrid', 5, 4, '/x.jpg'),
    ('car-bmw-m4', 'Fixture Coupe', 'Test', 'C', 2024, 'Sports', 800000, 200000, 'Automatic', 'Petrol', 4, 2, '/x.jpg'),
    ('car-g63-amg', 'Fixture Luxury', 'Test', 'L', 2024, 'Luxury', 800000, 200000, 'Automatic', 'Petrol', 5, 4, '/x.jpg');
  insert into rate_packages (id, car_id, name, description, duration_unit, duration, price, includes, pickup_days) values
    ('pkg-weekend-car-range-rover', 'car-range-rover', 'Weekend Escape', '', 'day', 3, 2200000, '{}', array[5]),
    ('pkg-redcarpet-car-range-rover', 'car-range-rover', 'Red Carpet & Wedding', '', 'hour', 6, 1400000, '{}', '{}'),
    ('pkg-weekend-car-audi-r8', 'car-audi-r8', 'Weekend Escape', '', 'day', 3, 2200000, '{}', array[5]);
`);

// --- users
const CUSTOMER = '11111111-1111-1111-1111-111111111111';
const STAFF = '22222222-2222-2222-2222-222222222222';
const OTHER = '33333333-3333-3333-3333-333333333333';
await db.exec(`
  insert into auth.users (id, email) values ('${CUSTOMER}', 'ada@example.com'), ('${STAFF}', 'ops@example.com'), ('${OTHER}', 'bo@example.com');
  update profiles set role = 'staff', full_name = 'Ops' where id = '${STAFF}';
  insert into app_settings values ('ops_email', 'ops@aurevon.example');
  -- Older fixtures predate phone verification (tested on its own further down).
  insert into app_settings values ('require_phone_verification', 'off');
  -- Existing, already-screened customers for the booking lifecycle tests.
  insert into customer_verifications (customer_id, status, date_of_birth, licence, identity, consent, submitted_at, reviewed_at)
  select id, 'verified', '1988-04-01', '{"number":"LAG-12345","expiry":"2031-01-01"}', '{"type":"passport","number":"A0000001"}', true, now(), now()
  from profiles where id in ('${CUSTOMER}', '${OTHER}');
`);
ok((await db.query('select count(*)::int n from profiles')).rows[0].n === 3, 'profiles auto-created for new auth users');
const as = (uid) => db.exec(`select set_config('test.uid', '${uid}', false)`);

// Protected columns: a customer can't promote themselves
await as(CUSTOMER);
await db.exec(`update profiles set role = 'admin', notes = 'hacked', phone = '+2348000000000' where id = '${CUSTOMER}'`);
const me = (await db.query(`select role, notes, phone from profiles where id = '${CUSTOMER}'`)).rows[0];
ok(me.role === 'customer' && me.notes === '' && me.phone === '+2348000000000', 'customer cannot change own role/notes, can change phone');

// --- create_booking: 3-day Audi R8 with insurance + DRIVE20
const tomorrow = (await db.query(`select (now() at time zone 'Africa/Lagos')::date + 2 as d`)).rows[0].d.toISOString().slice(0, 10);
const plus = async (n) => (await db.query(`select $1::date + $2::int as d`, [tomorrow, n])).rows[0].d.toISOString().slice(0, 10);
const ret = await plus(3);
const driver = JSON.stringify({ fullName: 'Ada Lovelace', email: 'ada@example.com', phone: '+234 801 234 5678', licenseNumber: 'lag-12345', ageConfirmed: true });
const create = `select * from create_booking($1, $2, '10:00 AM', $3, '10:00 AM', 'loc-1', 'loc-1', $4, $5, $6::jsonb, 'Paystack', $7)`;
const b1 = (await db.query(create, ['car-audi-r8', tomorrow, ret, 'day', ['insurance-full'], driver, 'drive20'])).rows[0];
// JS: base 800000*3=2,400,000; extras 25000*3=75,000; tax round(2,475,000*0.08)=198,000; subtotal 2,673,000; 20% = 534,600 → 2,138,400
ok(b1.base_price === 2400000 && b1.extras_total === 75000 && b1.tax_amount === 198000, 'pricing matches client (base/extras/tax)');
ok(b1.discount === 534600 && b1.total_amount === 2138400, `promo DRIVE20 applied → total ${b1.total_amount}`);
ok(b1.status === 'pending' && b1.payment_status === 'unpaid', 'new booking is pending + unpaid');
ok((await db.query(`select licence_number from profiles where id = '${CUSTOMER}'`)).rows[0].licence_number === 'LAG-12345', 'customer profile filled from driver details');

// Hourly pricing: 5 hours G63 → 200000*5 = 1,000,000 + tax 80,000
const h = (await db.query(`select * from create_booking('car-g63-amg', $1, '09:00 AM', $1, '02:00 PM', 'loc-2', 'loc-2', 'hour', '{}', $2::jsonb, 'Paystack')`, [tomorrow, driver])).rows[0];
ok(h.duration_value === 5 && h.total_amount === 1080000, `hourly: 5 h → ${h.total_amount}`);

// Overlap is refused (by function check and by the exclusion constraint)
await as(OTHER);
await expectError(create, ['car-audi-r8', await plus(1), await plus(5), 'day', [], driver.replace('Ada Lovelace', 'Bo Smith'), null], /already booked|just booked/, 'overlapping booking refused');
const back2back = (await db.query(create, ['car-audi-r8', ret, await plus(5), 'day', [], driver, null])).rows[0];
ok(Boolean(back2back.id), 'back-to-back booking (return 10:00 → pick-up 10:00) allowed');
await expectError(create, ['car-audi-r8', tomorrow, ret, 'day', [], driver, 'NOPE'], /promo code/, 'invalid promo refused');

// Availability RPCs
const unavailable = (await db.query(`select unavailable_car_ids($1, '10:00 AM', $2, '10:00 AM') ids`, [tomorrow, ret])).rows[0].ids;
ok(unavailable.includes('car-audi-r8') && !unavailable.includes('car-bmw-m4'), `unavailable_car_ids → ${unavailable.join(', ')}`);
const days = (await db.query(`select car_booked_days('car-audi-r8', $1, $2) d`, [tomorrow, await plus(10)])).rows[0].d;
ok(days.length === 6, `car_booked_days → ${days.length} days`);

// RLS: other customer can't see Ada's booking (run as role authenticated)
await db.exec(`set role authenticated`);
const visible = (await db.query(`select id from bookings`)).rows.map((r) => r.id);
ok(!visible.includes(b1.id) && visible.includes(back2back.id), 'RLS: customers only see their own bookings');
await expectError(`insert into bookings (id) values ('x')`, [], /row-level security|permission|null value/, 'RLS: direct insert into bookings blocked');
const fleet = (await db.query(`select changed_at from fleet_changes`)).rows.length;
ok(fleet === 1, 'RLS: fleet heartbeat readable by customers');
await db.exec(`reset role`);

// --- staff workflow
await as(CUSTOMER);
await expectError(`select set_booking_status($1, 'confirmed')`, [b1.id], /Staff only/, 'customer cannot confirm bookings');
await as(STAFF);
await db.query(`select set_booking_status($1, 'confirmed')`, [b1.id]);
await expectError(`select set_booking_status($1, 'active')`, [b1.id], /agreement/, 'cannot start trip before agreement signed');
await expectError(`select set_booking_status($1, 'completed')`, [b1.id], /Can’t change/, 'invalid transition refused');

// --- digital agreement
await as(CUSTOMER);
const terms = 'Aurevon Rental Agreement '.repeat(20);
await expectError(`select sign_agreement($1, '2026-11', $2, 'Someone Else', 'data:image/png;base64,AAA')`, [b1.id, terms], /exactly/, 'agreement name must match driver');
await db.query(`select sign_agreement($1, '2026-11', $2, ' ada lovelace ', 'data:image/png;base64,AAA', 'test')`, [b1.id, terms]);
const ag = (await db.query(`select terms_sha256 from rental_agreements where booking_id = $1`, [b1.id])).rows[0];
ok(ag && ag.terms_sha256.length === 64, 'agreement stored with SHA-256 of the signed text');
await expectError(`select sign_agreement($1, '2026-11', $2, 'Ada Lovelace', 'data:image/png;base64,AAA')`, [b1.id, terms], /already signed/, 'cannot sign twice');

await as(STAFF);
await expectError(`select set_booking_status($1, 'active')`, [b1.id], /Payment/, 'cannot start trip before payment');
await db.query(`select set_payment_status($1, 'paid')`, [b1.id]);
await expectError(`select set_booking_status($1, 'active')`, [b1.id], /security deposit/, 'cannot start trip before the deposit is held');
ok(b1.deposit_amount === 500000 && b1.deposit_status === 'pending', 'sports car deposit of ₦500,000 required at booking');
await db.exec(`update bookings set deposit_status = 'held', deposit_ref = 'dep-test-1' where id = '${b1.id}'`); // as Paystack would
await db.query(`select set_booking_status($1, 'active')`, [b1.id]);
await expectError(`select settle_deposit($1, 0, '')`, [b1.id], /Complete the trip/, 'deposit can’t be released mid-trip');

// Extension while active: +1 day blocked by back-to-back booking
await as(CUSTOMER);
await expectError(`select extend_booking($1, 1)`, [b1.id], /booked straight after/, 'extension refused when next booking follows');
await as(STAFF);
await db.query(`select set_booking_status($1, 'completed')`, [b1.id]);

// --- reviews
await as(CUSTOMER);
const before = (await db.query(`select rating::float r, review_count n from cars where id = 'car-audi-r8'`)).rows[0];
const rv = (await db.query(`select * from submit_review($1, 4, 'Great car')`, [b1.id])).rows[0];
ok(rv.author_name === 'Ada L.', `review author anonymised → ${rv.author_name}`);
const after = (await db.query(`select rating::float r, review_count n from cars where id = 'car-audi-r8'`)).rows[0];
ok(after.n === before.n + 1 && after.r < before.r, `car rating updated ${before.r} → ${after.r}`);
await expectError(`select submit_review($1, 5, 'again')`, [b1.id], /already reviewed/, 'one review per trip');
await as(STAFF);
await db.exec(`update reviews set hidden = true where id = '${rv.id}'`);
const hidden = (await db.query(`select rating::float r, review_count n from cars where id = 'car-audi-r8'`)).rows[0];
ok(hidden.n === before.n && Math.abs(hidden.r - before.r) < 0.011, 'hiding a review reverts the rating');

// --- messages
await as(CUSTOMER);
await db.query(`insert into messages (customer_id, sender_id, sender_role, body) values ($1, $1, 'customer', 'Can you deliver to VI?')`, [CUSTOMER]);
await db.exec(`set role authenticated`);
await expectError(`insert into messages (customer_id, sender_id, sender_role, body) values ($1, $1, 'staff', 'fake staff')`, [CUSTOMER], /row-level security/, 'RLS: customer cannot post as staff');
await db.exec(`reset role`);
const msg = (await db.query(`select sender_name from messages limit 1`)).rows[0];
ok(msg.sender_name === 'Ada Lovelace', 'message sender name filled in');

// --- cancellation + automated messages
await as(OTHER);
await db.query(`select cancel_booking($1)`, [back2back.id]);
const events = (await db.query(`select event, channel from notifications_outbox order by id`)).rows.map((r) => `${r.event}/${r.channel}`);
for (const e of ['booking.received/email', 'staff.booking.received/email', 'booking.confirmed/email', 'booking.confirmed/sms', 'agreement.signed/email', 'payment.received/email', 'trip.started/email', 'trip.completed/email', 'booking.cancelled/sms']) {
  ok(events.includes(e), `outbox has ${e}`);
}
const dupes = (await db.query(`select count(*)::int n from (select dedupe_key from notifications_outbox group by 1 having count(*) > 1) x`)).rows[0].n;
ok(dupes === 0, 'no duplicate notifications');

// --- scheduled jobs: unpaid pending older than 30 min is released
await db.exec(`update bookings set created_at = now() - interval '1 hour' where id = '${h.id}'`);
await db.exec(`select run_scheduled_jobs()`);
const expired = (await db.query(`select status, payment_status from bookings where id = $1`, [h.id])).rows[0];
ok(expired.status === 'cancelled' && expired.payment_status === 'failed', 'unpaid booking released after 30 minutes');

// --- fixed-price packages
await as(CUSTOMER);
const iso = (d) => d.toISOString().slice(0, 10);
const friday = iso((await db.query(`select d::date d from generate_series(current_date + 2, current_date + 9, interval '1 day') d where extract(dow from d) = 5 limit 1`)).rows[0].d);
const day = async (base, n) => iso((await db.query(`select $1::date + $2::int d`, [base, n])).rows[0].d);
const pkgCreate = `select * from create_booking('car-range-rover', $1, '10:00 AM', $2, $3, 'loc-1', 'loc-1', $4, '{}', $5::jsonb, 'Paystack', $6, $7)`;
const weekend = (await db.query(pkgCreate, [friday, await day(friday, 3), '10:00 AM', 'day', driver, null, 'pkg-weekend-car-range-rover'])).rows[0];
ok(weekend.base_price === 2200000 && weekend.total_amount === 2376000, `weekend package fixed price → ${weekend.total_amount}`);
ok(weekend.package_name === 'Weekend Escape' && weekend.duration_value === 3, 'package name and duration stored on booking');
await expectError(pkgCreate, [await day(friday, 1), await day(friday, 4), '10:00 AM', 'day', driver, null, 'pkg-weekend-car-range-rover'], /allowed pick-up day/, 'weekend package refused on a Saturday pick-up');
await expectError(pkgCreate, [await day(friday, 7), await day(friday, 11), '10:00 AM', 'day', driver, null, 'pkg-weekend-car-range-rover'], /return time is set/, 'package return must match its duration');
await expectError(pkgCreate, [await day(friday, 7), await day(friday, 10), '10:00 AM', 'day', driver, 'DRIVE20', 'pkg-weekend-car-range-rover'], /Promo codes/, 'promo codes refused on packages');
await expectError(pkgCreate, [await day(friday, 7), await day(friday, 10), '10:00 AM', 'day', driver, null, 'pkg-weekend-car-audi-r8'], /no longer available/, 'package must belong to the car');
const wedding = (await db.query(pkgCreate, [await day(friday, 9), await day(friday, 9), '04:00 PM', 'hour', driver, null, 'pkg-redcarpet-car-range-rover'])).rows[0];
ok(wedding.base_price === 1400000 && wedding.total_amount === 1512000 && wedding.duration_value === 6, `red-carpet 6-hour block → ${wedding.total_amount}`);
await as(STAFF);
await db.query(`select set_booking_status($1, 'confirmed')`, [weekend.id]);
await as(CUSTOMER);
await expectError(`select extend_booking($1, 1)`, [weekend.id], /can’t be extended online/, 'package bookings cannot be extended online');
await db.exec(`set role anon`);
const pubPkgs = (await db.query(`select count(*)::int n from rate_packages`)).rows[0].n;
await db.exec(`reset role`);
const allActive = (await db.query(`select count(*)::int n from rate_packages p join cars c on c.id = p.car_id where p.active and c.is_available`)).rows[0].n;
await db.exec(`set role anon`);
ok(pubPkgs === allActive && pubPkgs > 3, `packages are publicly readable (${pubPkgs})`);
const tampered = await db.query(`update rate_packages set price = 1 where id = 'pkg-weekend-car-range-rover'`);
ok(tampered.affectedRows === 0, 'RLS: customer update of a package price affects 0 rows');
await db.exec(`reset role`);
const price = (await db.query(`select price from rate_packages where id = 'pkg-weekend-car-range-rover'`)).rows[0].price;
ok(price === 2200000, 'package price unchanged after customer update attempt');

// --- customer experience: loyalty perks, service recovery, replies, review requests
// Ada has 1 completed trip; complete two more → 3 = Silver (additional driver free).
await db.exec(`update bookings set status = 'completed' where id in ('${weekend.id}', '${wedding.id}')`);
ok((await db.query(`select completed_trips($1) n, loyalty_tier(completed_trips($1)) t`, [CUSTOMER])).rows[0].t === 'silver', 'three completed trips → Silver tier');
await as(CUSTOMER);
const loyal = (await db.query(
  `select * from create_booking('car-bmw-m4', $1, '10:00 AM', $2, '10:00 AM', 'loc-3', 'loc-3', 'day', array['additional-driver', 'insurance-full'], $3::jsonb, 'Paystack')`,
  [await day(friday, 20), await day(friday, 22), driver]
)).rows[0];
// 2 days: base 1,600,000; insurance 25,000×2 = 50,000; additional driver free (Silver); tax 8% of 1,650,000 = 132,000
ok(loyal.extras_total === 50000 && loyal.total_amount === 1782000, `Silver perk: additional driver free, rate unchanged → ${loyal.total_amount}`);
const freeLine = (await db.query(`select price_per_day from booking_extras where booking_id = $1 and service_id = 'additional-driver'`, [loyal.id])).rows[0];
ok(freeLine.price_per_day === 0, 'perk recorded at ₦0 on the booking');
await as(OTHER);
const notLoyal = (await db.query(
  `select * from create_booking('car-g63-amg', $1, '10:00 AM', $2, '10:00 AM', 'loc-3', 'loc-3', 'day', array['additional-driver'], $3::jsonb, 'Paystack')`,
  [await day(friday, 20), await day(friday, 22), driver.replace('Ada Lovelace', 'Bo Smith')]
)).rows[0];
ok(notLoyal.extras_total === 30000, 'new customers pay for the add-on');

// Low rating → follow-up + personal message; review still published
await as(CUSTOMER);
const low = (await db.query(`select * from submit_review($1, 2, 'Car was late and not clean')`, [wedding.id])).rows[0];
ok(low.follow_up === 'open' && low.hidden === false, 'low rating opens a follow-up and stays published');
const apology = (await db.query(`select sender_role, sender_name from messages where booking_id = $1`, [wedding.id])).rows[0];
ok(apology?.sender_role === 'staff' && apology.sender_name === 'Aurevon concierge', 'customer gets a personal message from the team');
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'staff.review.low'`)).rows[0].n === 1, 'staff alerted about the low rating');
const high = (await db.query(`select follow_up from reviews where booking_id = $1`, [b1.id])).rows[0];
ok(high.follow_up === 'none', 'good ratings need no follow-up');

// Staff reply + resolve
await as(STAFF);
await db.query(`update reviews set staff_reply = 'Sorry — we’ve retrained the delivery team.', follow_up = 'resolved' where id = $1`, [low.id]);
const replied = (await db.query(`select staff_reply_at, follow_up from reviews where id = $1`, [low.id])).rows[0];
ok(replied.staff_reply_at !== null && replied.follow_up === 'resolved', 'staff reply time-stamped and follow-up resolved');
await as(CUSTOMER);
await db.exec(`set role authenticated`);
const forged = await db.query(`update reviews set staff_reply = 'fake reply' where id = $1`, [low.id]);
await db.exec(`reset role`);
ok(forged.affectedRows === 0, 'RLS: customers cannot write staff replies');

// Review request goes out 2 hours after completion, only if no review yet
await db.exec(`set session_replication_role = replica; update bookings set updated_at = now() - interval '3 hours' where id = '${weekend.id}'; set session_replication_role = origin;`);
await db.exec(`select run_cx_jobs()`);
const requests = (await db.query(`select booking_id from notifications_outbox where event = 'review.request'`)).rows.map((r) => r.booking_id);
ok(requests.includes(weekend.id) && !requests.includes(wedding.id) && !requests.includes(b1.id), 'review request sent only for unreviewed trips');
await db.exec(`select run_cx_jobs()`);
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'review.request' and channel = 'email'`)).rows[0].n === requests.length, 'review requests are not repeated');

// --- customer screening (KYC)
const NEW = '44444444-4444-4444-4444-444444444444';
await db.exec(`insert into auth.users (id, email) values ('${NEW}', 'cy@example.com')`);
await as(NEW);
const cyDriver = driver.replace('Ada Lovelace', 'Cy Young');
await expectError(`select * from create_booking('car-bmw-m4', $1, '10:00 AM', $2, '10:00 AM', 'loc-1', 'loc-1', 'day', '{}', $3::jsonb, 'Paystack')`,
  [await day(friday, 40), await day(friday, 42), cyDriver], /verify your identity/, 'unverified customers cannot book');
const doc = (n) => `${NEW}/${n}.jpg`;
const kyc = {
  dateOfBirth: '1992-05-20',
  licence: { number: 'LAG98765AB', country: 'Nigeria', licenceClass: 'B', expiry: '2030-06-30', frontDoc: doc('lic-front'), backDoc: doc('lic-back') },
  identity: { type: 'national_id', number: '12345678901', expiry: '', doc: doc('nin') },
  selfieDoc: doc('selfie'),
  employment: { type: 'employed', employer: 'Dangote Group', jobTitle: 'Engineer', workEmail: 'cy@dangote.example', corporateAccount: '', doc: doc('letter') },
  record: { convictions: false, accidents: false, suspensions: false, details: '', doc: '' },
  consent: true
};
await expectError(`select submit_verification($1::jsonb)`, [JSON.stringify({ ...kyc, dateOfBirth: '2005-01-01' })], /25 or older/, 'under-25 drivers refused');
await expectError(`select submit_verification($1::jsonb)`, [JSON.stringify({ ...kyc, licence: { ...kyc.licence, expiry: '2020-01-01' } })], /expired/, 'expired licence refused');
await expectError(`select submit_verification($1::jsonb)`, [JSON.stringify({ ...kyc, selfieDoc: `${CUSTOMER}/selfie.jpg` })], /selfie/, 'documents must be in the customer’s own folder');
await expectError(`select submit_verification($1::jsonb)`, [JSON.stringify({ ...kyc, record: { ...kyc.record, accidents: true } })], /record/, 'declared incidents need details');
const submitted = (await db.query(`select * from submit_verification($1::jsonb)`, [JSON.stringify(kyc)])).rows[0];
ok(submitted.status === 'pending' && submitted.checks.licence.status === 'pending', 'verification submitted for review');
const pendingBooking = (await db.query(`select * from create_booking('car-bmw-m4', $1, '10:00 AM', $2, '10:00 AM', 'loc-1', 'loc-1', 'day', '{}', $3::jsonb, 'Paystack')`,
  [await day(friday, 40), await day(friday, 42), cyDriver])).rows[0];
ok(Boolean(pendingBooking.id), 'customers in review can request a booking');
await expectError(`select * from create_booking('car-bmw-m4', $1, '10:00 AM', $2, '10:00 AM', 'loc-1', 'loc-1', 'day', '{}', $3::jsonb, 'Paystack')`,
  ['2030-06-28', '2030-07-02', cyDriver], /expires before the end/, 'licence must be valid through the return date');
await db.exec(`set role authenticated`);
const selfApprove = await db.query(`update customer_verifications set status = 'verified' where customer_id = $1`, [NEW]);
await db.exec(`reset role`);
ok(selfApprove.affectedRows === 0, 'RLS: customers cannot approve themselves');

await as(STAFF);
await expectError(`select set_booking_status($1, 'confirmed')`, [pendingBooking.id], /must be verified/, 'staff cannot confirm an unverified customer');
const approveAll = { licence: { status: 'approved' }, identity: { status: 'approved' }, selfie: { status: 'approved' }, employment: { status: 'approved' }, record: { status: 'approved' } };
await expectError(`select review_verification($1, $2::jsonb, '')`, [NEW, JSON.stringify({ ...approveAll, selfie: { status: 'rejected' } })], /reason/, 'rejections need a reason');
const rejected = (await db.query(`select * from review_verification($1, $2::jsonb, 'Selfie is blurry')`, [NEW, JSON.stringify({ ...approveAll, selfie: { status: 'rejected', reason: 'Too blurry to match the ID' } })])).rows[0];
ok(rejected.status === 'rejected', 'one rejected check → verification rejected');
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'verification.rejected'`)).rows[0].n === 1, 'customer told what to fix');
await as(NEW);
const resubmitted = (await db.query(`select * from submit_verification($1::jsonb)`, [JSON.stringify({ ...kyc, selfieDoc: doc('selfie-2') })])).rows[0];
ok(resubmitted.checks.licence.status === 'approved' && resubmitted.checks.selfie.status === 'pending', 'resubmitting keeps approved checks');
await as(STAFF);
const verified = (await db.query(`select * from review_verification($1, $2::jsonb, '')`, [NEW, JSON.stringify(approveAll)])).rows[0];
ok(verified.status === 'verified', 'all checks approved → verified');
await db.query(`select set_booking_status($1, 'confirmed')`, [pendingBooking.id]);
ok((await db.query(`select count(*)::int n from audit_log where action = 'verification.reviewed'`)).rows[0].n === 2, 'verification decisions are audited');

// Expiry job
await db.exec(`update customer_verifications set licence = jsonb_set(licence, '{expiry}', '"2020-01-01"') where customer_id = '${NEW}'`);
await db.exec(`select run_screening_jobs()`);
ok((await db.query(`select status from customer_verifications where customer_id = $1`, [NEW])).rows[0].status === 'expired', 'expired licence → verification expires');

// --- deposit settlement after the trip (b1 completed earlier)
await as(CUSTOMER);
await expectError(`select settle_deposit($1, 0, '')`, [b1.id], /Staff only/, 'customers cannot release deposits');
await as(STAFF);
await expectError(`select settle_deposit($1, 900000, 'too much')`, [b1.id], /between/, 'cannot keep more than the deposit');
await expectError(`select settle_deposit($1, 50000, '')`, [b1.id], /reason/, 'keeping part of a deposit needs a reason');
const settled = (await db.query(`select * from settle_deposit($1, 50000, 'Fuel below pick-up level')`, [b1.id])).rows[0];
ok(settled.deposit_status === 'captured' && settled.deposit_captured === 50000, 'deposit settled: ₦50,000 kept with reason');
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'deposit.captured' and booking_id = $1`, [b1.id])).rows[0].n >= 1, 'customer told how much was kept and why');

// --- electric cars are no longer offered
await expectError(`insert into cars (id, name, brand, year, category, price_per_day, price_per_hour, transmission, fuel_type, seats, doors, image_path) values ('car-ev', 'EV', 'Any', 2025, 'Electric', 800000, 150000, 'Automatic', 'Electric', 5, 4, '/x.jpg')`, [], /cars_no_electric/, 'electric listings are refused');
ok((await db.query("select count(*)::int n from cars where category = 'Electric' or fuel_type = 'Electric'")).rows[0].n === 0, 'no electric cars in the fleet');

// ================================================================ phone & social sign-in profiles
const PHONE_USER = '55555555-5555-5555-5555-555555555555';
const GOOGLE_USER = '66666666-6666-6666-6666-666666666666';
await as('');
await db.exec(`
  insert into auth.users (id, email, phone) values ('${PHONE_USER}', null, '2348031112222');
  insert into auth.users (id, email, raw_user_meta_data) values ('${GOOGLE_USER}', 'gina@example.com', '{"name":"Gina Okafor","picture":"https://example.com/g.png"}');
`);
const phoneProfile = (await db.query(`select email, phone from profiles where id = $1`, [PHONE_USER])).rows[0];
ok(phoneProfile.email === '' && phoneProfile.phone === '+2348031112222', 'phone sign-up → profile with +E.164 phone, no email');
const googleProfile = (await db.query(`select full_name, avatar_url from profiles where id = $1`, [GOOGLE_USER])).rows[0];
ok(googleProfile.full_name === 'Gina Okafor' && googleProfile.avatar_url === 'https://example.com/g.png', 'Google/Facebook sign-up → name and picture');
await as(PHONE_USER);
await expectError(`update profiles set email = 'not-an-email' where id = '${PHONE_USER}'`, [], /valid email/, 'phone account: invalid contact email refused');
await db.exec(`update profiles set email = 'Phone@Example.com' where id = '${PHONE_USER}'`);
await db.exec(`update profiles set email = 'other@example.com' where id = '${PHONE_USER}'`);
ok((await db.query(`select email from profiles where id = $1`, [PHONE_USER])).rows[0].email === 'phone@example.com', 'phone account can add a contact email once, then it is fixed');

// ================================================================ rides
const DRIVER = '77777777-7777-7777-7777-777777777777';
const DRIVER2 = '88888888-8888-8888-8888-888888888888';
await as('');
await db.exec(`
  insert into auth.users (id, email, phone) values ('${DRIVER}', 'tunde@example.com', '2348050000001'), ('${DRIVER2}', 'kemi@example.com', '2348050000002');
  update profiles set role = 'driver', full_name = 'Tunde Bakare' where id = '${DRIVER}';
  update profiles set role = 'driver', full_name = 'Kemi Ade' where id = '${DRIVER2}';
  -- Drivers need approved documents to go online (20261130000013).
  insert into driver_documents (driver_id, kind, doc_ref, status)
  select d, k, d || '/' || k || '.jpg', 'approved'
  from unnest(array['${DRIVER}', '${DRIVER2}']::uuid[]) d, unnest(array['licence', 'vehicle_registration', 'insurance', 'roadworthiness']) k;
`);
const contact = JSON.stringify({ fullName: 'Ada Lovelace', phone: '+234 801 234 5678', email: 'ada@example.com' });
const requestRide = `select * from request_ride($1, '12 Marian Road, Calabar', 'Margaret Ekpo Airport', $2::timestamptz, $3, $4, 'Two bags', $5::jsonb, p_zone_id => 'calabar')`;

await as(CUSTOMER);
const r1 = (await db.query(requestRide, ['executive-suv', null, 2, 3, contact])).rows[0];
ok(r1.status === 'requested' && r1.is_asap && r1.total_amount === 97200, `ASAP ride requested: 2 h × ₦45,000 + 8% tax → ${r1.total_amount}`);
await expectError(requestRide, ['executive-suv', null, 2, 7, contact], /seats up to 6/, 'too many passengers refused');
await expectError(requestRide, ['luxury-suv', null, 1, 2, contact], /2 to 12 hours/, 'minimum hours per class enforced');
await expectError(`select * from request_ride('executive-suv', 'A', 'Airport', null, 2, 1, '', $1::jsonb, p_zone_id => 'calabar')`, [contact], /pick-up address/, 'pick-up address required');
await expectError(requestRide, ['executive-suv', new Date(Date.now() + 10 * 60000).toISOString(), 2, 1, contact], /30 minutes/, 'scheduled rides need 30 minutes notice');
await expectError(requestRide, ['executive-suv', null, 2, 1, JSON.stringify({ fullName: 'Ada', phone: 'call me' })], /phone number/, 'a callable phone number is required');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.requested' and channel = 'email'`, [r1.id])).rows[0].n === 1, 'customer emailed that the request was received');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'staff.ride.requested'`, [r1.id])).rows[0].n === 1, 'ops emailed about the new ride request');

// Request board: drivers see the request without the customer's contact details; customers can't use it.
ok((await db.query(`select count(*)::int n from open_ride_requests()`)).rows[0].n === 0, 'customers get nothing from the driver request board');
await as(DRIVER);
const board = (await db.query(`select * from open_ride_requests()`)).rows;
ok(board.some((x) => x.id === r1.id) && !('customer_phone' in board[0]) && board[0].customer_first_name === 'Ada', 'driver board lists the request (first name only, no phone)');
await db.exec(`set role authenticated`);
ok((await db.query(`select count(*)::int n from rides where id = $1`, [r1.id])).rows[0].n === 0, 'RLS: drivers cannot read unassigned ride rows');
await db.exec(`reset role`);

await expectError(`select accept_ride($1)`, [r1.id], /Go online/, 'offline driver cannot accept');
await as(CUSTOMER);
await db.exec(`update profiles set driver_online = true where id = '${CUSTOMER}'`);
ok((await db.query(`select driver_online from profiles where id = $1`, [CUSTOMER])).rows[0].driver_online === false, 'only drivers can go online');
await expectError(`select accept_ride($1)`, [r1.id], /Driver accounts only/, 'customers cannot accept rides');
await as(DRIVER2);
await db.exec(`update profiles set driver_online = true where id = '${DRIVER2}'`);
await db.query(`select reject_ride($1, 'Too far')`, [r1.id]);
ok(!(await db.query(`select id from open_ride_requests()`)).rows.some((x) => x.id === r1.id), 'declined request disappears from that driver’s board');
await as(DRIVER);
await db.exec(`update profiles set driver_online = true where id = '${DRIVER}'`);
const accepted = (await db.query(`select * from accept_ride($1)`, [r1.id])).rows[0];
ok(accepted.status === 'accepted' && accepted.driver_id === DRIVER && accepted.driver_name === 'Tunde Bakare' && accepted.driver_phone === '+2348050000001', 'driver accepts → name and phone shared with the customer');
await as(DRIVER2);
await expectError(`select accept_ride($1)`, [r1.id], /just taken/, 'a second driver cannot take an accepted ride');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.accepted' and channel in ('email', 'sms')`, [r1.id])).rows[0].n === 2, 'customer told by email and SMS who the driver is');
await as(DRIVER);
await db.exec(`set role authenticated`);
ok((await db.query(`select customer_name from rides where id = $1`, [r1.id])).rows[0]?.customer_name === 'Ada Lovelace', 'RLS: assigned driver can read the ride');
await expectError(`select customer_phone from rides where id = $1`, [r1.id], /permission denied/, 'call masking: drivers cannot read the customer’s phone');
await db.exec(`reset role`);

// Overlap: the same driver can't hold two rides at once.
await as(CUSTOMER);
const r2 = (await db.query(requestRide, ['people-carrier', null, 3, 5, contact])).rows[0];
await as(DRIVER);
await expectError(`select accept_ride($1)`, [r2.id], /already have a ride/, 'driver cannot accept an overlapping ride');

// Trip: start → complete
await expectError(`select complete_ride($1)`, [r1.id], /Start the ride/, 'cannot complete before starting');
await db.query(`select start_ride($1)`, [r1.id]);
const done = (await db.query(`select * from complete_ride($1)`, [r1.id])).rows[0];
ok(done.status === 'completed' && done.completed_at, 'driver starts and completes the ride');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.completed'`, [r1.id])).rows[0].n === 1, 'receipt emailed on completion');
await as(CUSTOMER);
await expectError(`select cancel_ride($1)`, [r1.id], /no longer be cancelled/, 'completed ride cannot be cancelled');

// Scheduled ride → accepted → rescheduled goes back to drivers
const later = new Date(Date.now() + 2 * 86400000).toISOString();
const r3 = (await db.query(requestRide, ['executive-suv', later, 2, 2, contact])).rows[0];
ok(!r3.is_asap && new Date(r3.ends_at) - new Date(r3.scheduled_at) === 2 * 3600000, 'scheduled ride blocks 2 hours from the chosen time');
await as(DRIVER);
await db.query(`select accept_ride($1)`, [r3.id]);
await as(OTHER);
await expectError(`select reschedule_ride($1, $2)`, [r3.id, new Date(Date.now() + 3 * 86400000).toISOString()], /not found/, 'other customers cannot reschedule');
await as(CUSTOMER);
const moved = (await db.query(`select * from reschedule_ride($1, $2)`, [r3.id, new Date(Date.now() + 3 * 86400000).toISOString()])).rows[0];
ok(moved.status === 'requested' && moved.driver_id === null, 'reschedule releases the driver and re-offers the ride');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.rescheduled'`, [r3.id])).rows[0].n === 1, 'customer emailed the new time');

// Driver releases an accepted ride; once every online driver has declined, ops are alerted
await as(DRIVER);
await db.query(`select accept_ride($1)`, [r3.id]);
await db.query(`select reject_ride($1, 'Car trouble')`, [r3.id]);
ok((await db.query(`select status, driver_id from rides where id = $1`, [r3.id])).rows[0].status === 'requested', 'driver can release an accepted ride');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.driver_released' and channel = 'sms'`, [r3.id])).rows[0].n === 1, 'customer texted that a new driver is being found');
await as(DRIVER2);
await db.query(`select reject_ride($1, '')`, [r3.id]);
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'staff.ride.no_driver'`, [r3.id])).rows[0].n === 1, 'ops alerted when every online driver declined');

// Staff dispatch
await as(CUSTOMER);
await expectError(`select assign_ride($1, $2)`, [r3.id, DRIVER2], /Staff only/, 'customers cannot assign drivers');
await as(STAFF);
await expectError(`select assign_ride($1, $2)`, [r3.id, CUSTOMER], /driver account/, 'only driver accounts can be assigned');
const assigned = (await db.query(`select * from assign_ride($1, $2)`, [r3.id, DRIVER2])).rows[0];
ok(assigned.status === 'accepted' && assigned.driver_id === DRIVER2, 'staff assign a driver directly');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.assigned' and channel = 'sms' and recipient = '+2348050000002'`, [r3.id])).rows[0].n === 1, 'assigned driver texted');
const paid = (await db.query(`select * from set_ride_payment($1, 'paid')`, [r3.id])).rows[0];
ok(paid.payment_status === 'paid', 'staff mark a ride paid');
const staffCancel = (await db.query(`select * from cancel_ride($1, 'Customer called to cancel')`, [r3.id])).rows[0];
ok(staffCancel.status === 'cancelled' && staffCancel.payment_status === 'refunded' && staffCancel.cancelled_by === 'staff', 'staff cancel → paid ride marked refunded');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.cancelled' and recipient = '+2348050000002'`, [r3.id])).rows[0].n === 1, 'assigned driver told the ride was cancelled');

// Unaccepted requests expire
await as('');
await db.query(`update rides set scheduled_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' where id = $1`, [r2.id]);
await db.exec(`select run_ride_jobs()`);
const expiredRide = (await db.query(`select status, cancelled_by from rides where id = $1`, [r2.id])).rows[0];
ok(expiredRide.status === 'cancelled' && expiredRide.cancelled_by === 'system', 'unaccepted ride cancelled automatically after its time passes');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event in ('ride.cancelled', 'staff.ride.no_driver')`, [r2.id])).rows[0].n >= 2, 'customer and ops told no driver was available');


// ================================================================ ride extras: profiles, surge, promos, wallet, referrals, ratings, tracking, chat, SOS
const authed = async (uid, fn) => { await as(uid); await db.exec(`set role authenticated`); try { return await fn(); } finally { await db.exec(`reset role`); } };

// Driver profile: vehicle editable, rating and referral fields protected
await as(DRIVER);
await db.exec(`update profiles set vehicle_model = 'Toyota Prado', vehicle_colour = 'Black', vehicle_plate = 'lag-123ab', driver_rating = 5, referral_code = 'HACKED' where id = '${DRIVER}'`);
const drv = (await db.query(`select vehicle_plate, driver_rating, referral_code from profiles where id = $1`, [DRIVER])).rows[0];
ok(drv.vehicle_plate === 'LAG-123AB' && drv.driver_rating === null && drv.referral_code !== 'HACKED', 'driver edits vehicle; rating and referral code are protected');
ok((await db.query(`select count(*)::int n from profiles where referral_code is null`)).rows[0].n === 0, 'every profile has a referral code');

// Referrals
const customerCode = (await db.query(`select referral_code from profiles where id = $1`, [CUSTOMER])).rows[0].referral_code;
const phoneCode = (await db.query(`select referral_code from profiles where id = $1`, [PHONE_USER])).rows[0].referral_code;
await as(PHONE_USER);
await expectError(`select apply_referral_code($1)`, [phoneCode], /own code/, 'cannot use your own referral code');
await expectError(`select apply_referral_code('NOPE00000')`, [], /doesn’t exist/, 'unknown referral code refused');
await db.query(`select apply_referral_code($1)`, [customerCode.toLowerCase()]);
ok((await db.query(`select referred_by from profiles where id = $1`, [PHONE_USER])).rows[0].referred_by === CUSTOMER, 'new customer applies a friend’s code (case-insensitive)');
await expectError(`select apply_referral_code($1)`, [customerCode], /already used/, 'a referral code can only be applied once');
await as(CUSTOMER);
await expectError(`select apply_referral_code($1)`, [phoneCode], /new customers/, 'customers with completed trips cannot use referral codes');

// Surge pricing
await as(CUSTOMER);
await expectError(`select set_ride_surge('1.5')`, [], /Staff only/, 'customers cannot set surge');
await as(STAFF);
await expectError(`select set_ride_surge('5')`, [], /from 1 to 3/, 'surge limited to ×1–×3');
await db.query(`select set_ride_surge('1.5')`);
await as(OTHER);
const surged = (await db.query(requestRide, ['executive-suv', null, 2, 1, contact])).rows[0];
ok(Number(surged.surge_multiplier) === 1.5 && surged.base_amount === 135000 && surged.total_amount === 145800, `surge ×1.5: 2 h × ₦45,000 × 1.5 + tax → ${surged.total_amount}`);
await expectError(`select * from request_ride('executive-suv', 'Hotel lobby', 'Airport', null, 2, 1, '', $1::jsonb, null, 1.25, 'calabar')`, [contact], /Demand just went up/, 'request refused if surge rose above the fare shown');
const farAhead = (await db.query(requestRide, ['executive-suv', new Date(Date.now() + 86400000).toISOString(), 2, 1, contact])).rows[0];
ok(Number(farAhead.surge_multiplier) === 1, 'rides scheduled more than 2 h ahead never surge');
await db.query(`select cancel_ride($1)`, [surged.id]);
await db.query(`select cancel_ride($1)`, [farAhead.id]);
await as(STAFF);
await db.query(`select set_ride_surge('1')`);
ok(Number((await db.query(`select ride_surge() s`)).rows[0].s) === 1, 'staff can switch surge off');

// Promo codes for rides
await as('');
await db.exec(`insert into promo_codes (code, kind, value, applies_to) values ('RIDE10', 'percent', 10, 'rides'), ('RENT5', 'fixed', 5000, 'rentals')`);
await as(PHONE_USER);
const phoneContact = JSON.stringify({ fullName: 'Femi Ade', phone: '+2348031112222', email: '' });
const promoRide = `select * from request_ride('executive-suv', '5 Bayside Road', 'Marina Resort', null, 2, 1, '', $1::jsonb, $2, p_zone_id => 'calabar')`;
await expectError(promoRide, [phoneContact, 'RENT5'], /invalid or has expired/, 'rental-only promo refused on rides');
const p1 = (await db.query(promoRide, [phoneContact, 'ride10'])).rows[0];
ok(p1.discount === 9720 && p1.total_amount === 87480 && p1.promo_code === 'RIDE10', `ride promo RIDE10: 10% off ₦97,200 → ${p1.total_amount}`);
await as(CUSTOMER);
await expectError(create, ['car-bmw-m4', await plus(30), await plus(31), 'day', [], driver, 'RIDE10'], /chauffeur rides only/, 'ride-only promo refused on rentals');

// Wallet
await as(PHONE_USER);
await expectError(`select pay_ride_with_wallet($1)`, [p1.id], /Not enough money/, 'cannot pay with an empty wallet');
await authed(PHONE_USER, () => expectError(`select wallet_post($1, 1000000, 'topup', null, 'free-money')`, [PHONE_USER], /permission denied/, 'customers cannot credit their own wallet'));
await as('');
await db.exec(`insert into wallet_topups (reference, user_id, amount) values ('WAL-TEST1', '${PHONE_USER}', 100000)`);
await expectError(`select credit_wallet_topup('WAL-TEST1', 99999)`, [], /does not match/, 'top-up amount must match Paystack');
await db.query(`select credit_wallet_topup('WAL-TEST1', 100000)`);
await db.query(`select credit_wallet_topup('WAL-TEST1', 100000)`);
const bal = async (uid) => (await db.query(`select coalesce((select balance from wallets where user_id = $1), 0) b`, [uid])).rows[0].b;
ok((await bal(PHONE_USER)) === 100000, 'Paystack top-up credited once (idempotent)');
await as(PHONE_USER);
const paidRide = (await db.query(`select * from pay_ride_with_wallet($1)`, [p1.id])).rows[0];
ok(paidRide.payment_status === 'paid' && paidRide.payment_method === 'Wallet' && paidRide.paid_at && (await bal(PHONE_USER)) === 12520, 'ride paid from wallet → balance ₦12,520');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.paid' and recipient = 'phone@example.com'`, [p1.id])).rows[0].n === 1, 'payment receipt emailed');
await expectError(`select pay_ride_with_wallet($1)`, [p1.id], /already paid/, 'cannot pay twice');
await db.query(`select cancel_ride($1)`, [p1.id]);
ok((await bal(PHONE_USER)) === 100000, 'cancelled wallet-paid ride refunded to the wallet');
ok(await authed(OTHER, async () => (await db.query(`select count(*)::int n from wallet_transactions`)).rows[0].n === 0), 'RLS: customers only see their own wallet');
await as(STAFF);
await expectError(`select adjust_wallet($1, 1000, 'goodwill credit')`, [PHONE_USER], /Managers only/, 'only managers adjust wallets');

// First completed ride pays both referral rewards; ride gets the driver's vehicle
await as(PHONE_USER);
const first = (await db.query(promoRide, [phoneContact, null])).rows[0];
await as(DRIVER);
const firstAccepted = (await db.query(`select * from accept_ride($1)`, [first.id])).rows[0];
ok(firstAccepted.driver_vehicle === 'Black Toyota Prado · LAG-123AB', `driver’s vehicle shown on the ride → ${firstAccepted.driver_vehicle}`);

// Live tracking + share link
await db.query(`select post_ride_position($1, 4.9757, 8.3417, 90, 40, 12)`, [first.id]);
await db.query(`select post_ride_position($1, 4.9760, 8.3420, 90, 40, 12)`, [first.id]);
ok((await db.query(`select count(*)::int n from ride_positions where ride_id = $1`, [first.id])).rows[0].n === 1, 'positions throttled to one every 4 s');
await as(OTHER);
await expectError(`select post_ride_position($1, 1, 1)`, [first.id], /not found/, 'only the assigned driver can post its location');
await expectError(`select share_ride($1)`, [first.id], /Only an upcoming/, 'only the customer can create a share link');
ok(await authed(OTHER, async () => (await db.query(`select count(*)::int n from ride_positions`)).rows[0].n === 0), 'RLS: other customers cannot see a ride’s location');
await as(PHONE_USER);
const token = (await db.query(`select share_ride($1) t`, [first.id])).rows[0].t;
ok((await db.query(`select share_ride($1) t`, [first.id])).rows[0].t === token, 'share link is stable');
await db.exec(`set role anon`);
const tracked = (await db.query(`select get_tracked_ride($1) j`, [token])).rows[0].j;
await db.exec(`reset role`);
ok(!tracked.expired && tracked.position?.lat === 4.9757 && tracked.driverFirstName === 'Tunde' && !JSON.stringify(tracked).includes('+234'), 'share link (anonymous): live position, first names, no phone numbers');
ok((await db.query(`select get_tracked_ride(gen_random_uuid()) j`)).rows[0].j.expired === true, 'unknown share link shows as expired');

// Chat between customer and driver
await db.query(`select send_ride_message($1, 'I’m by the blue gate')`, [first.id]);
await as(DRIVER);
await db.query(`select send_ride_message($1, 'Two minutes away')`, [first.id]);
await as(OTHER);
await expectError(`select send_ride_message($1, 'hi')`, [first.id], /not found/, 'outsiders cannot join a ride chat');
ok(await authed(OTHER, async () => (await db.query(`select count(*)::int n from ride_messages`)).rows[0].n === 0), 'RLS: ride chat private to customer, driver and staff');
ok(await authed(PHONE_USER, async () => (await db.query(`select count(*)::int n from ride_messages where ride_id = $1`, [first.id])).rows[0].n === 2), 'customer sees both chat messages');

// SOS
await as('');
await db.exec(`insert into app_settings values ('ops_phone', '+2348000000999') on conflict (key) do update set value = excluded.value`);
await as(OTHER);
await expectError(`select raise_sos($1)`, [first.id], /not found/, 'cannot raise SOS on someone else’s ride');
await as(PHONE_USER);
const sos = (await db.query(`select * from raise_sos($1, null, 4.9757, 8.3417, 15, 'Driver is unwell')`, [first.id])).rows[0];
const sosAgain = (await db.query(`select * from raise_sos($1, null, 4.98, 8.35, 10, '')`, [first.id])).rows[0];
ok(sos.status === 'open' && sos.role === 'customer' && sosAgain.id === sos.id && sosAgain.lat === 4.98, 'SOS raised; a second press updates the same alert’s location');
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'staff.sos' and dedupe_key like $1`, [`sos:${sos.id}:%`])).rows[0].n === 2, 'safety team alerted by email and SMS with a map link');
await as(DRIVER);
ok((await db.query(`select role from raise_sos($1)`, [first.id])).rows[0].role === 'driver', 'drivers can raise SOS on their ride');
await as(CUSTOMER);
await expectError(`select resolve_sos($1)`, [sos.id], /Staff only/, 'customers cannot resolve SOS alerts');
await as(STAFF);
await db.query(`select resolve_sos($1, 'Called the customer; driver replaced')`, [sos.id]);
await expectError(`select resolve_sos($1)`, [sos.id], /already resolved/, 'an alert resolves once');

// Complete → referral rewards; then ratings
await as(DRIVER);
await db.query(`select start_ride($1)`, [first.id]);
await db.query(`select complete_ride($1)`, [first.id]);
ok((await bal(CUSTOMER)) === 5000 && (await bal(PHONE_USER)) === 105000, 'first completed trip pays ₦5,000 to referrer and new customer');
await as(PHONE_USER);
await expectError(`select send_ride_message($1, 'thanks')`, [first.id], /closes when it ends/, 'chat closes when the ride ends');
await as(OTHER);
await expectError(`select rate_ride($1, 5)`, [first.id], /not found/, 'only the customer can rate the ride');
await as(PHONE_USER);
await expectError(`select rate_ride($1, 6)`, [first.id], /1 to 5/, 'ratings are 1–5 stars');
await db.query(`select rate_ride($1, 2, 'Late and drove too fast', array['Late', 'Unsafe driving'])`, [first.id]);
await expectError(`select rate_ride($1, 5)`, [first.id], /already rated/, 'a ride is rated once');
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'staff.ride.low_rating' and ride_id = $1`, [first.id])).rows[0].n === 1, 'low rating alerts the team');
await as(CUSTOMER);
await db.query(`select rate_ride($1, 5, 'Excellent')`, [r1.id]);
const rated = (await db.query(`select driver_rating, driver_rating_count from profiles where id = $1`, [DRIVER])).rows[0];
ok(Number(rated.driver_rating) === 3.5 && rated.driver_rating_count === 2, `driver rating averages customer ratings → ${rated.driver_rating}★ (${rated.driver_rating_count})`);
await as(PHONE_USER);
const second = (await db.query(promoRide, [phoneContact, null])).rows[0];
await expectError(`select rate_ride($1, 4)`, [second.id], /once it’s completed/, 'cannot rate a ride before it’s completed');
const summary = (await db.query(`select * from referral_summary()`)).rows[0];
ok(summary.code === phoneCode && summary.referred_by_name, 'referral summary for the signed-in user');
await as(CUSTOMER);
const refSummary = (await db.query(`select * from referral_summary()`)).rows[0];
ok(refSummary.joined === 1 && refSummary.rewarded === 1 && refSummary.earned === 5000, 'referrer sees 1 friend joined, ₦5,000 earned');


// ================================================================ operations console (20261130000013)
const MANAGER = '99999999-9999-9999-9999-999999999999';
const ADMIN = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const NEWDRIVER = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
await as('');
await db.exec(`
  insert into auth.users (id, email, phone) values ('${MANAGER}', 'mgr@example.com', null), ('${ADMIN}', 'boss@example.com', null), ('${NEWDRIVER}', 'new.driver@example.com', '2348050000009');
  update profiles set role = 'manager', full_name = 'Mo Manager' where id = '${MANAGER}';
  update profiles set role = 'admin', full_name = 'Ada Admin' where id = '${ADMIN}';
  update profiles set role = 'driver', full_name = 'Nuel New' where id = '${NEWDRIVER}';
`);

// Geofence + area fares
await as(OTHER);
const outside = `select * from request_ride('executive-suv', 'Abuja hotel', 'Abuja airport', null, 2, 1, '', $1::jsonb, p_pickup_lat => 9.0765, p_pickup_lng => 7.3986)`;
await expectError(outside, [contact], /don’t pick up at that location/, 'geofence: pick-up outside every service area refused');
await expectError(`select * from request_ride('executive-suv', 'Somewhere', 'Airport', null, 2, 1, '', $1::jsonb)`, [contact], /Choose your pick-up area/, 'geofence: an area or pin is required');
const airportRide = (await db.query(`select * from request_ride('executive-suv', 'Arrivals hall', 'Ikoyi', null, 2, 1, '', $1::jsonb, p_pickup_lat => 6.5770, p_pickup_lng => 3.3210)`, [contact])).rows[0];
// Lagos airport: ×1.2 → ₦54,000/h × 2 = 108,000 + ₦10,000 pickup fee; tax 8% of 118,000 = 9,440
ok(airportRide.zone_id === 'lagos-airport' && airportRide.unit_price === 54000 && airportRide.pickup_fee === 10000 && airportRide.total_amount === 127440,
  `pin at the airport → most specific area, area rate and pickup fee → ${airportRide.total_amount}`);
await as('');
await db.exec(`insert into zone_fares values ('lagos-island', 'executive-suv', 50000)`);
await as(OTHER);
const vi = (await db.query(`select * from request_ride('executive-suv', 'Eko Hotel', 'Lekki', null, 2, 1, '', $1::jsonb, p_zone_id => 'lagos-island')`, [contact])).rows[0];
ok(vi.unit_price === 50000 && vi.zone_name === 'Lagos Island, VI & Lekki', 'fixed per-area fare overrides the class rate × multiplier');
await authed(CUSTOMER, () => expectError(`insert into service_zones (id, name, center_lat, center_lng, radius_km) values ('hack', 'X', 1, 1, 1)`, [], /row-level|permission/, 'customers cannot create areas'));
ok(await authed(OTHER, async () => (await db.query(`select count(*)::int n from service_zones`)).rows[0].n === 5), 'service areas readable by customers (for the request form)');

// Tolls
await as(DRIVER2);
await db.query(`select accept_ride($1)`, [vi.id]);
const tolled = (await db.query(`select * from add_ride_toll($1, 'lekki-toll-plaza')`, [vi.id])).rows[0];
ok(tolled.toll_amount === 300 && tolled.total_amount === vi.total_amount + 300 && tolled.tolls[0].name === 'Lekki Toll Plaza', 'driver adds a toll → added to the fare');
await as(OTHER);
await expectError(`select add_ride_toll($1, 'lekki-toll-plaza')`, [vi.id], /not found/, 'customers cannot add tolls');
await as('');
await db.exec(`update rides set payment_status = 'paid', payment_method = 'Cash / transfer' where id = '${vi.id}'`);
await as(DRIVER2);
await expectError(`select add_ride_toll($1, 'lekki-ikoyi-link')`, [vi.id], /collect the .* toll in cash/, 'toll on a cash-paid ride must be collected in cash');

// Driver documents gate going online
await as(NEWDRIVER);
await expectError(`update profiles set driver_online = true where id = '${NEWDRIVER}'`, [], /documents must be approved/, 'drivers cannot go online without approved documents');
await expectError(`select submit_driver_document('licence', 'someone-else/x.jpg')`, [], /Upload the document/, 'documents must be the driver’s own uploads');
for (const k of ['licence', 'vehicle_registration', 'insurance', 'roadworthiness']) {
  await db.query(`select submit_driver_document($1, $2, 'ABC123', (now() + interval '1 year')::date)`, [k, `${NEWDRIVER}/${k}.jpg`]);
}
await as(STAFF);
await expectError(`select review_driver_document($1, 'insurance', 'rejected', '')`, [NEWDRIVER], /reason/, 'rejecting a document needs a reason');
for (const k of ['licence', 'vehicle_registration', 'insurance', 'roadworthiness']) await db.query(`select review_driver_document($1, $2, 'approved')`, [NEWDRIVER, k]);
ok((await db.query(`select count(*)::int n from notifications_outbox where event = 'driver.document.approved' and recipient = 'new.driver@example.com'`)).rows[0].n === 4, 'driver emailed each document decision');
await as(NEWDRIVER);
await db.exec(`update profiles set driver_online = true where id = '${NEWDRIVER}'`);
ok((await db.query(`select driver_online from profiles where id = $1`, [NEWDRIVER])).rows[0].driver_online === true, 'approved driver can go online');
await as('');
await db.exec(`update driver_documents set expiry = '2020-01-01' where driver_id = '${NEWDRIVER}' and kind = 'insurance'`);
await db.exec(`select run_admin_jobs()`);
ok((await db.query(`select driver_online from profiles where id = $1`, [NEWDRIVER])).rows[0].driver_online === false, 'expired document takes the driver offline');

// Driver location for the live map
await as('');
await db.exec(`update driver_documents set expiry = null where driver_id = '${NEWDRIVER}'; update profiles set driver_online = true where id = '${NEWDRIVER}'`);
await as(NEWDRIVER);
await db.query(`select update_driver_location(4.97, 8.34, 90)`);
ok(await authed(STAFF, async () => (await db.query(`select count(*)::int n from driver_locations where driver_id = $1`, [NEWDRIVER])).rows[0].n === 1), 'staff see online drivers on the map');
ok(await authed(OTHER, async () => (await db.query(`select count(*)::int n from driver_locations`)).rows[0].n === 0), 'RLS: customers cannot see driver locations');

// Manual dispatch
await as(CUSTOMER);
await expectError(`select staff_create_ride('{}'::jsonb, 'executive-suv', 'calabar', 'A', 'B', null, 2, 1)`, [], /Staff only/, 'customers cannot use manual dispatch');
await as(STAFF);
const walkIn = (await db.query(`select * from staff_create_ride($1::jsonb, 'executive-suv', 'calabar', 'Calabar Mall', 'Tinapa', null, 2, 2, 'Called the office', null, $2)`,
  [JSON.stringify({ fullName: 'Walk-in Caller', phone: '+2348077777777' }), NEWDRIVER])).rows[0];
ok(walkIn.customer_id === null && walkIn.booked_via === 'staff' && walkIn.status === 'accepted' && walkIn.driver_id === NEWDRIVER && walkIn.total_amount === 97200,
  'phone booking without an account, driver assigned at once, app pricing');
ok((await db.query(`select count(*)::int n from notifications_outbox where ride_id = $1 and event = 'ride.accepted' and channel = 'sms' and recipient = '+2348077777777'`, [walkIn.id])).rows[0].n === 1,
  'walk-in caller texted the driver details');
const forCustomer = (await db.query(`select * from staff_create_ride('{}'::jsonb, 'executive-suv', 'calabar', 'Hotel', 'Airport', $1, 2, 1, '', $2)`,
  [new Date(Date.now() + 3 * 86400000).toISOString(), CUSTOMER])).rows[0];
ok(forCustomer.customer_id === CUSTOMER && forCustomer.customer_email === 'ada@example.com' && forCustomer.status === 'requested', 'staff schedule a ride for an existing customer (details filled from the account)');

// Coupons
await as('');
await db.exec(`insert into promo_codes (code, kind, value, applies_to, customer_id) values ('ADAONLY', 'fixed', 5000, 'rides', '${CUSTOMER}');
               insert into promo_codes (code, kind, value, applies_to, once_per_customer) values ('FIRST10', 'percent', 10, 'all', true);`);
await as(OTHER);
await expectError(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, 'ADAONLY', p_zone_id => 'calabar')`, [contact], /another account/, 'personal coupon refused for other customers');
const f1 = (await db.query(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, 'FIRST10', p_zone_id => 'calabar')`, [contact])).rows[0];
ok(f1.discount > 0, 'once-per-customer code works the first time');
await expectError(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, 'FIRST10', p_zone_id => 'calabar')`, [contact], /already used/, 'once-per-customer code refused the second time');
ok((await db.query(`select uses from promo_codes where code = 'FIRST10'`)).rows[0].uses === 1, 'refused use does not count');

// Deactivation
await as(STAFF);
await expectError(`select set_user_active($1, false, 'Abusive to drivers')`, [OTHER], /Managers only/, 'staff cannot deactivate accounts');
await as(MANAGER);
await expectError(`select set_user_active($1, false, 'x')`, [OTHER], /reason/, 'deactivation needs a reason');
await expectError(`select set_user_active($1, false, 'Testing team rules')`, [STAFF], /Only admins/, 'managers cannot deactivate team members');
await db.query(`select set_user_active($1, false, 'Repeated no-shows')`, [OTHER]);
await as(OTHER);
await expectError(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, p_zone_id => 'calabar')`, [contact], /can’t request rides/, 'deactivated customer cannot request rides');
await db.exec(`update profiles set deactivated_at = null where id = '${OTHER}'`);
ok((await db.query(`select deactivated_at from profiles where id = $1`, [OTHER])).rows[0].deactivated_at !== null, 'users cannot reactivate themselves');
await as(MANAGER);
await db.query(`select set_user_active($1, false, 'Documents fraud investigation')`, [NEWDRIVER]);
ok((await db.query(`select driver_online from profiles where id = $1`, [NEWDRIVER])).rows[0].driver_online === false, 'deactivated driver goes offline');
await as(NEWDRIVER);
await expectError(`select update_driver_location(4.9, 8.3)`, [], /Driver accounts only/, 'deactivated driver loses driver powers at once');
await as(ADMIN);
await db.query(`select set_user_active($1, false, 'Left the company')`, [STAFF]);
await as(STAFF);
await expectError(`select set_ride_payment($1, 'paid')`, [walkIn.id], /Staff only/, 'deactivated staff lose dashboard powers at once');
await as(ADMIN);
await db.query(`select set_user_active($1, true)`, [STAFF]);
await db.query(`select set_user_active($1, true)`, [OTHER]);

// Roles and settings
await as(MANAGER);
await expectError(`select set_user_role($1, 'staff')`, [OTHER], /Only admins/, 'managers cannot change roles');
await expectError(`select set_app_setting('referral_reward', '9000')`, [], /Only admins/, 'managers cannot change settings');
ok((await db.query(`select count(*)::int n from get_app_settings()`)).rows[0].n >= 2, 'managers can read business settings');
await as(ADMIN);
await expectError(`select set_user_role($1, 'customer')`, [ADMIN], /own role/, 'admins cannot demote themselves');
await db.query(`select set_user_role($1, 'staff')`, [PHONE_USER]);
ok((await db.query(`select role from profiles where id = $1`, [PHONE_USER])).rows[0].role === 'staff', 'admin promotes a user to staff');
await db.query(`select set_user_role($1, 'customer')`, [PHONE_USER]);
await expectError(`select set_app_setting('ops_phone', '0803')`, [], /\+234/, 'settings are validated');
await expectError(`select set_app_setting('cron_secret', 'x')`, [], /Unknown setting/, 'secrets cannot be changed from the dashboard');
await db.query(`select set_app_setting('referral_reward', '7500')`);
ok((await db.query(`select value from app_settings where key = 'referral_reward'`)).rows[0].value === '7500', 'admin changes the referral reward');

// Broadcasts
await as('');
await db.exec(`update profiles set marketing_opt_in = true where id = '${PHONE_USER}'; insert into push_subscriptions (user_id, endpoint, subscription) values ('${PHONE_USER}', 'https://push.example/1', '{}')`);
await as(STAFF);
await expectError(`select send_broadcast('customers', 'service', 'Hello', 'Body', array['push'])`, [], /Managers only/, 'staff cannot broadcast');
await as(MANAGER);
await expectError(`select send_broadcast('customers', 'promotion', 'Deal', 'Body', array['push'], 'https://evil.example')`, [], /page in the app/, 'broadcast links stay inside the app');
const promoB = (await db.query(`select * from send_broadcast('customers', 'promotion', 'Weekend deal', '20% off rides this weekend', array['push', 'email'], '/rides/new', null, 'RIDE10')`)).rows[0];
ok(promoB.recipients === 1, `promotion reaches only opted-in customers → ${promoB.recipients}`);
const serviceB = (await db.query(`select * from send_broadcast('customers', 'service', 'Service update', 'Calabar airport pick-ups move to Gate 2', array['email'])`)).rows[0];
ok(serviceB.recipients >= 2, `service message reaches every customer with an email → ${serviceB.recipients}`);
ok((await db.query(`select count(*)::int n from notifications_outbox where dedupe_key like $1`, [`broadcast:${promoB.id}:%`])).rows[0].n === 2, 'promotion queued as push + email');


// ================================================================ phone verification, heat map, call masking, stops, region promos (…014)
const VERIFY = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
await as('');
await db.exec(`insert into auth.users (id, email) values ('${VERIFY}', 'new.user@example.com');
               update app_settings set value = 'on' where key = 'require_phone_verification';`);
await as(VERIFY);
await expectError(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, p_zone_id => 'calabar')`, [contact], /verify your phone/, 'unverified phone cannot book a ride');
await db.exec(`update profiles set phone = '+2348011110000' where id = '${VERIFY}'`);
ok((await db.query(`select phone_verified_at from profiles where id = $1`, [VERIFY])).rows[0].phone_verified_at === null, 'typing a phone number does not verify it');
await as('');
await db.exec(`update auth.users set phone = '2348011110000', phone_confirmed_at = now() where id = '${VERIFY}'`);   // Supabase confirms the OTP
const phoneVerified = (await db.query(`select phone, phone_verified_at from profiles where id = $1`, [VERIFY])).rows[0];
ok(phoneVerified.phone === '+2348011110000' && phoneVerified.phone_verified_at !== null, 'confirmed phone (SMS/WhatsApp code) is copied to the profile');
await as(VERIFY);
const vr = (await db.query(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, p_zone_id => 'calabar')`, [contact])).rows[0];
ok(Boolean(vr.id), 'verified customer can book');
await db.exec(`update profiles set phone = '+2348099990000' where id = '${VERIFY}'`);
ok((await db.query(`select phone_verified_at from profiles where id = $1`, [VERIFY])).rows[0].phone_verified_at === null, 'changing the phone by hand needs verifying again');
await as(STAFF);
ok(Boolean((await db.query(`select * from staff_create_ride($1::jsonb, 'executive-suv', 'calabar', 'Desk', 'Airport', null, 2, 1, '', $2)`, [JSON.stringify({}), VERIFY])).rows[0].id),
  'staff bookings for unverified customers still work');
await as('');
await db.exec(`update app_settings set value = 'off' where key = 'require_phone_verification'`);

// OTP channel preference (read by send-sms-hook)
await db.exec(`set role anon`);
await db.query(`select set_otp_channel('+234 801 111 0000', 'whatsapp')`);
await expectError(`select set_otp_channel('123', 'whatsapp')`, [], /valid phone/, 'channel preference needs a real number');
await expectError(`select otp_channel_for('2348011110000')`, [], /permission denied/, 'only the server can read channel preferences');
await db.exec(`reset role`);
ok((await db.query(`select otp_channel_for('2348011110000') c`)).rows[0].c === 'whatsapp', 'hook sees WhatsApp for that number');
ok((await db.query(`select otp_channel_for('2348000000001') c`)).rows[0].c === 'sms', 'numbers without a preference default to SMS');

// Heat map
await as(CUSTOMER);
await expectError(`select * from demand_heatmap(24)`, [], /Drivers and staff only/, 'customers cannot see the heat map');
await as(STAFF);
const heatStaff = (await db.query(`select * from demand_heatmap(24)`)).rows;
ok(heatStaff.length > 0 && heatStaff.every((c) => c.requests >= 1), `staff heat map → ${heatStaff.length} squares`);
await as(DRIVER);
const heatDriver = (await db.query(`select * from demand_heatmap(24)`)).rows;
ok(heatDriver.every((c) => c.requests >= 2) && heatDriver.length < heatStaff.length + 1, 'drivers only see squares with 2+ requests (no single pick-up revealed)');
await expectError(`select * from demand_heatmap(500)`, [], /1 to 168/, 'heat map window is limited');

// Call masking
await as(OTHER);
const mr = (await db.query(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, p_zone_id => 'calabar')`, [contact])).rows[0];
await as(DRIVER);
const mAccepted = (await db.query(`select * from accept_ride($1)`, [mr.id])).rows[0];
ok(mAccepted.customer_phone === '' && mAccepted.customer_email === '', 'functions return the ride without the customer’s contact details to the driver');
await as(OTHER);
const mine2 = await authed(OTHER, async () => (await db.query(`select id, driver_name from rides where id = $1`, [mr.id])).rows[0]);
ok(mine2.driver_name === 'Tunde Bakare', 'customer still sees the driver’s name');
await authed(OTHER, () => expectError(`select driver_phone from rides where id = $1`, [mr.id], /permission denied/, 'customers cannot read the driver’s phone'));
ok((await db.query(`select ride_contact_phone($1) p`, [mr.id])).rows[0].p === '+2348050000001', 'while masking is off, the app can still place a direct call');
await as('');
await db.exec(`insert into app_settings values ('call_masking', 'on') on conflict (key) do update set value = 'on'`);
await as(OTHER);
await expectError(`select ride_contact_phone($1)`, [mr.id], /Aurevon line/, 'with masking on, real numbers are never handed out');
await as(STAFF);
ok((await db.query(`select customer_phone from staff_rides(2000) where id = $1`, [mr.id])).rows[0].customer_phone === '+234 801 234 5678', 'staff still see contact details');
await authed(STAFF, () => expectError(`select customer_phone from rides limit 1`, [], /permission denied/, 'even staff read contacts only via staff_rides()'));

// Stops (multiple destinations)
await as(OTHER);
const s1 = (await db.query(`select * from add_ride_stop($1, 'Pharmacy on Ndidem Usang Iso Rd')`, [mr.id])).rows[0];
ok(s1.stops.length === 1 && s1.stops[0].status === 'pending' && s1.stops[0].addedDuringRide === true && s1.driver_phone === null, 'customer adds a stop to the ongoing ride');
for (let i = 0; i < 4; i++) await db.query(`select add_ride_stop($1, $2)`, [mr.id, `Stop ${i + 2}`]);
await expectError(`select add_ride_stop($1, 'Sixth stop')`, [mr.id], /up to 5 stops/, 'at most 5 stops');
await db.query(`select remove_ride_stop($1, 4)`, [mr.id]);
await as(CUSTOMER);
await expectError(`select add_ride_stop($1, 'Hijack')`, [mr.id], /not found/, 'other customers cannot add stops');
await as(DRIVER);
await expectError(`select set_ride_stop_status($1, 0, 'done')`, [mr.id], /Start the ride/, 'stops are marked once the ride has started');
await db.query(`select start_ride($1)`, [mr.id]);
const done1 = (await db.query(`select * from set_ride_stop_status($1, 0, 'done')`, [mr.id])).rows[0];
ok(done1.stops[0].status === 'done' && done1.stops.length === 4, 'driver marks a stop done');
await as(OTHER);
await expectError(`select remove_ride_stop($1, 0)`, [mr.id], /already been made/, 'completed stops cannot be removed');
await as('');
await db.exec(`update app_settings set value = 'off' where key = 'call_masking'`);

// Region promo codes
await db.exec(`insert into promo_codes (code, kind, value, applies_to, zone_ids) values ('LAGOS20', 'percent', 20, 'rides', array['lagos-island', 'lagos-mainland']);
               insert into promo_codes (code, kind, value, applies_to, location_ids) values ('CALHUB', 'fixed', 10000, 'rentals', array['loc-1']);`);
await as(OTHER);
await expectError(`select * from request_ride('executive-suv', 'Hotel', 'Airport', null, 2, 1, '', $1::jsonb, 'LAGOS20', p_zone_id => 'calabar')`, [contact], /isn’t valid in this area/, 'region code refused outside its areas');
const lagosRide = (await db.query(`select * from request_ride('executive-suv', 'Eko Hotel', 'Ikoyi', null, 2, 1, '', $1::jsonb, 'LAGOS20', p_zone_id => 'lagos-island')`, [contact])).rows[0];
ok(lagosRide.discount > 0 && lagosRide.zone_id === 'lagos-island', 'region code works inside its area');
await expectError(`select ride_promo_preview('LAGOS20', 100000, 'calabar')`, [], /isn’t valid in this area/, 'preview respects the region');
ok((await db.query(`select ride_promo_preview('LAGOS20', 100000, 'lagos-mainland') d`)).rows[0].d === 20000, 'preview shows the regional discount');
await as(CUSTOMER);
const lagosHub = `select * from create_booking('car-bmw-m4', $1, '10:00 AM', $2, '10:00 AM', 'loc-4', 'loc-4', 'day', '{}', $3::jsonb, 'Paystack', 'CALHUB')`;
await expectError(lagosHub, [await plus(40), await plus(41), driver], /valid at this pick-up location/, 'rental region code refused at another hub');
const calHub = (await db.query(`select * from create_booking('car-bmw-m4', $1, '10:00 AM', $2, '10:00 AM', 'loc-1', 'loc-1', 'day', '{}', $3::jsonb, 'Paystack', 'CALHUB')`, [await plus(40), await plus(41), driver])).rows[0];
ok(calHub.discount === 10000, 'rental region code works at its hub');


// ================================================================ chauffeur services (…015)
await as('');
await db.exec(`update rides set status = 'cancelled', cancelled_by = 'system', cancelled_at = now() where customer_id = '${OTHER}' and status = 'requested'`);
ok((await db.query(`select count(*)::int n from ride_service_vehicles where service_id = 'airport-transfer'`)).rows[0].n === 9, 'airport service offers 9 vehicles');
ok((await db.query(`select count(*)::int n from ride_service_vehicles where service_id = 'events'`)).rows[0].n === 8, 'events service offers 8 vehicles');
ok((await db.query(`select count(*)::int n from ride_service_vehicles where service_id = 'interstate'`)).rows[0].n === 9, 'inter-state service offers 9 vehicles');
const airportIds = (await db.query(`select ride_class_id from ride_service_vehicles where service_id = 'airport-transfer' order by sort`)).rows.map((r) => r.ride_class_id);
const eventIds = (await db.query(`select ride_class_id from ride_service_vehicles where service_id = 'events' order by sort`)).rows.map((r) => r.ride_class_id);
const interstateIds = (await db.query(`select ride_class_id from ride_service_vehicles where service_id = 'interstate' order by sort`)).rows.map((r) => r.ride_class_id);
ok(JSON.stringify(airportIds) === JSON.stringify(['mercedes-s-class','bmw-7-series','audi-a8','genesis-g90','mercedes-gls','range-rover-autobiography','lexus-lx-600','toyota-land-cruiser-300','toyota-alphard']), 'airport vehicle list matches specification');
ok(JSON.stringify(eventIds) === JSON.stringify(['mercedes-s-class','mercedes-gls','range-rover-autobiography','bmw-7-series','lexus-lx-600','cadillac-escalade','toyota-land-cruiser-300','toyota-alphard']), 'events vehicle list matches specification');
ok(JSON.stringify(interstateIds) === JSON.stringify(['toyota-land-cruiser-300','range-rover-autobiography','lexus-lx-600','mercedes-gls','toyota-prado','lexus-gx','bmw-x7','nissan-patrol','infiniti-qx80']), 'inter-state vehicle list matches specification');
ok((await db.query(`select count(*)::int n from ride_classes where listed and coalesce(image_path, '') <> ''`)).rows[0].n === 15, 'every offered chauffeur vehicle has a photo');
const firstAirport = (await db.query(`select ride_class_id from ride_service_vehicles where service_id = 'airport-transfer' order by sort limit 1`)).rows[0].ride_class_id;
ok(firstAirport === 'mercedes-s-class', 'vehicles keep the order given (S-Class first for airport)');
ok((await db.query(`select count(*)::int n from ride_classes where listed`)).rows[0].n === 15, '15 vehicle models offered; old generic classes kept but unlisted');
await as(OTHER);
await expectError(`select * from request_ride('audi-a8', 'Hotel', 'Abuja', null, 6, 1, '', $1::jsonb, p_zone_id => 'calabar', p_service_id => 'interstate')`, [contact], /isn’t offered for Inter-state/, 'a vehicle outside the service’s list is refused');
await expectError(`select * from request_ride('nissan-patrol', 'Hotel', 'Uyo', null, 2, 1, '', $1::jsonb, p_zone_id => 'calabar', p_service_id => 'interstate')`, [contact], /4 to 12 hours/, 'service minimum hours enforced (inter-state 4 h)');
const air = (await db.query(`select * from request_ride('mercedes-s-class', 'Arrivals', 'Eko Hotel', null, 2, 2, '', $1::jsonb, p_zone_id => 'lagos-airport', p_service_id => 'airport-transfer')`, [contact])).rows[0];
ok(air.service_name === 'Airport pickup & transfer' && air.ride_class_name === 'Mercedes-Benz S-Class' && air.unit_price === 144000, `airport S-Class at Lagos airport → ₦${air.unit_price}/h (₦120,000 × 1.2 area)`);
await expectError(`select * from request_ride('mercedes-s-class', 'Arrivals', 'Hotel', null, 2, 4, '', $1::jsonb, p_zone_id => 'calabar', p_service_id => 'airport-transfer')`, [contact], /seats up to 3/, 'sedans take up to 3 passengers');
await as(STAFF);
const staffInter = (await db.query(`select * from staff_create_ride($1::jsonb, 'toyota-land-cruiser-300', 'calabar', 'Calabar Mall', 'Uyo', null, 5, 3, '', p_service_id => 'interstate')`, [JSON.stringify({ fullName: 'Phone Caller', phone: '+2348066666666' })])).rows[0];
ok(staffInter.service_id === 'interstate', 'manual dispatch records the service');

console.log(failures ? `\n${failures} FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
