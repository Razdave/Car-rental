import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  Booking, BookingMessage, Car, CarBlock, Customer, CustomerVerification, DepositStatus, Driver, ManagementStatus, OutboxMessage,
  PaymentStatus, PromoCode, RatePackage, Review, Ride, RideChatMessage, RideClass, RideService, RidePosition, RideRating, Role, SosAlert,
  TrackedRide, WalletTransaction, Broadcast, DriverDetail, DriverDocument, DriverLocation, ServiceZone, TollGate, ZoneFare
} from '../../types/car';
import { emptyVerification } from '../verification';
import { AVAILABLE_LOCATIONS, INITIAL_EXTRA_SERVICES, USER_PROFILE } from '../../data/cars';
import { clientStatusFor } from '../api';
import { vehicleImage } from '../rides';
import type { Backend, CarInput, Profile } from './types';

/** All bookings, blocks and times are in the business's local time (Lagos, UTC+1, no DST). */
export const BUSINESS_TZ = 'Africa/Lagos';
const BUSINESS_OFFSET = '+01:00';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const locationName = (id: string) => AVAILABLE_LOCATIONS.find((l) => l.id === id)?.name ?? id;
const locationId = (name: string) => AVAILABLE_LOCATIONS.find((l) => l.name === name)?.id ?? name;

function imageUrl(client: SupabaseClient, path: string): string {
  if (!path) return '';
  if (path.startsWith('/') || /^https?:\/\//.test(path)) return path;
  return client.storage.from('car-images').getPublicUrl(path).data.publicUrl;
}

function mapCar(client: SupabaseClient, r: Row): Car {
  return {
    id: r.id,
    name: r.name,
    brand: r.brand,
    model: r.model,
    year: r.year,
    category: r.category,
    pricePerDay: r.price_per_day,
    pricePerHour: r.price_per_hour,
    rating: Number(r.rating),
    reviewCount: r.review_count,
    powerHp: r.power_hp ?? 0,
    acceleration0to100: Number(r.acceleration_0_100 ?? 0),
    topSpeedKmH: r.top_speed_kmh ?? 0,
    transmission: r.transmission,
    fuelType: r.fuel_type,
    seats: r.seats,
    doors: r.doors,
    color: r.color ?? '',
    imageUrl: imageUrl(client, r.image_path),
    galleryImages: (r.gallery_paths?.length ? r.gallery_paths : [r.image_path]).map((p: string) => imageUrl(client, p)),
    description: r.description ?? '',
    features: r.features ?? [],
    location: r.location ?? '',
    isAvailable: r.is_available,
    isPopular: r.is_popular,
    isFeatured: r.is_featured,
    hostName: r.host_name ?? 'Aurevon Fleet',
    hostRating: Number(r.host_rating ?? 5),
    mileageLimit: r.mileage_limit ?? '',
    rules: r.rules ?? [],
    depositAmount: r.deposit_amount ?? undefined,
    packages: (r.rate_packages ?? []).map(mapPackage).sort((a: RatePackage, b: RatePackage) => a.price - b.price)
  };
}

/** Listing editor → cars row. Image URLs from our bucket are stored as paths. */
function carRow(client: SupabaseClient, c: CarInput): Row {
  const bucketPrefix = client.storage.from('car-images').getPublicUrl('').data.publicUrl;
  const path = (u: string) => (u.startsWith(bucketPrefix) ? u.slice(bucketPrefix.length).replace(/^\//, '') : u);
  return {
    name: c.name, brand: c.brand, model: c.model, year: c.year, category: c.category,
    price_per_day: c.pricePerDay, price_per_hour: c.pricePerHour,
    power_hp: c.powerHp, acceleration_0_100: c.acceleration0to100, top_speed_kmh: c.topSpeedKmH,
    transmission: c.transmission, fuel_type: c.fuelType, seats: c.seats, doors: c.doors, color: c.color,
    image_path: path(c.imageUrl), gallery_paths: c.galleryImages.map(path),
    description: c.description, features: c.features, rules: c.rules ?? [], location: c.location,
    is_available: c.isAvailable, is_popular: Boolean(c.isPopular), is_featured: Boolean(c.isFeatured),
    deposit_amount: c.depositAmount ?? null,
    host_name: c.hostName, mileage_limit: c.mileageLimit
  };
}

function mapVerification(r: Row | null, customerId: string): CustomerVerification {
  const base = emptyVerification(customerId);
  if (!r) return base;
  return {
    ...base,
    customerId,
    status: r.status,
    checks: { ...base.checks, ...(r.checks ?? {}) },
    submittedAt: r.submitted_at,
    reviewedAt: r.reviewed_at,
    reviewerNote: r.reviewer_note,
    dateOfBirth: r.date_of_birth ?? '',
    licence: { ...base.licence, ...(r.licence ?? {}) },
    identity: { ...base.identity, ...(r.identity ?? {}) },
    selfieDoc: r.selfie_doc ?? '',
    employment: { ...base.employment, ...(r.employment ?? {}) },
    record: { ...base.record, ...(r.record ?? {}) },
    consent: Boolean(r.consent)
  };
}

function mapPackage(r: Row): RatePackage {
  return {
    id: r.id, name: r.name, description: r.description ?? '', durationUnit: r.duration_unit, duration: r.duration,
    price: r.price, includes: r.includes ?? [], pickupDays: r.pickup_days ?? [], active: r.active
  };
}

function mapReview(r: Row): Review {
  return {
    id: String(r.id), carId: r.car_id, bookingId: r.booking_id, authorName: r.author_name, rating: r.rating,
    comment: r.comment ?? '', createdAt: r.created_at, hidden: r.hidden,
    staffReply: r.staff_reply ?? null, staffReplyAt: r.staff_reply_at ?? null,
    followUp: r.follow_up ?? 'none', followUpNote: r.follow_up_note ?? null
  };
}

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

function mapBooking(client: SupabaseClient, r: Row): Booking {
  const status = r.status as ManagementStatus;
  const agreement = one(r.rental_agreements) as Row | null;
  const extraRows: Row[] = r.booking_extras ?? [];
  const extraIds: string[] = extraRows.map((x) => x.service_id);
  const chargedPrice = (id: string, fallback: number) => extraRows.find((x) => x.service_id === id)?.price_per_day ?? fallback;
  const d = r.driver ?? {};
  return {
    id: r.id,
    customerId: r.customer_id,
    carId: r.car_id,
    car: mapCar(client, r.car_snapshot),
    pickupDate: r.pickup_date,
    returnDate: r.return_date,
    pickupTime: r.pickup_time,
    returnTime: r.return_time,
    pickupLocation: locationName(r.pickup_location_id),
    returnLocation: locationName(r.return_location_id),
    durationUnit: r.duration_unit,
    durationValue: r.duration_value,
    totalDays: r.total_days,
    basePrice: r.base_price,
    extraServices: INITIAL_EXTRA_SERVICES.filter((s) => extraIds.includes(s.id)).map((s) => ({ ...s, selected: true, pricePerDay: chargedPrice(s.id, s.pricePerDay) })),
    discount: r.discount,
    taxAmount: r.tax_amount,
    totalAmount: r.total_amount,
    status: clientStatusFor(status),
    managementStatus: status,
    paymentStatus: r.payment_status as PaymentStatus,
    driverInfo: {
      fullName: d.fullName ?? '',
      email: d.email ?? '',
      phone: d.phone ?? '',
      licenseNumber: d.licenseNumber ?? '',
      ageConfirmed: d.ageConfirmed === true
    },
    paymentMethod: r.payment_method,
    packageId: r.package_id ?? null,
    packageName: r.package_name ?? null,
    depositAmount: r.deposit_amount ?? 0,
    depositStatus: (r.deposit_status ?? 'none') as DepositStatus,
    depositCaptured: r.deposit_captured ?? 0,
    depositNote: r.deposit_note ?? null,
    createdAt: r.created_at,
    digitalPassCode: r.pass_code,
    agreement: agreement
      ? { version: agreement.version, signedName: agreement.signed_name, signatureImage: agreement.signature_image, signedAt: agreement.signed_at }
      : null
  };
}

const BOOKING_SELECT = '*, booking_extras(service_id, price_per_day), rental_agreements(version, signed_name, signature_image, signed_at)';

function mapRide(r: Row): Ride {
  return {
    id: r.id,
    customerId: r.customer_id ?? '',
    driverId: r.driver_id ?? null,
    rideClassId: r.ride_class_id,
    rideClassName: r.ride_class_name,
    serviceId: r.service_id ?? null,
    serviceName: r.service_name ?? null,
    pickupAddress: r.pickup_address,
    dropoffAddress: r.dropoff_address,
    scheduledAt: r.scheduled_at,
    endsAt: r.ends_at,
    isAsap: r.is_asap,
    hours: r.hours,
    passengers: r.passengers,
    notes: r.notes ?? '',
    unitPrice: r.unit_price ?? 0,
    taxAmount: r.tax_amount ?? 0,
    totalAmount: r.total_amount,
    status: r.status ?? 'requested',
    paymentStatus: r.payment_status ?? 'unpaid',
    // open_ride_requests() returns only the first name, and no contact details.
    customerName: r.customer_name ?? r.customer_first_name ?? '',
    customerPhone: r.customer_phone ?? '',
    customerEmail: r.customer_email ?? '',
    driverName: r.driver_name ?? null,
    driverPhone: r.driver_phone ?? null,
    driverVehicle: r.driver_vehicle ?? null,
    surgeMultiplier: Number(r.surge_multiplier ?? 1),
    baseAmount: r.base_amount ?? (r.unit_price ?? 0) * (r.hours ?? 0),
    promoCode: r.promo_code ?? null,
    discount: r.discount ?? 0,
    paymentMethod: r.payment_method ?? null,
    paidAt: r.paid_at ?? null,
    zoneId: r.zone_id ?? null,
    zoneName: r.zone_name ?? null,
    pickupLat: r.pickup_lat ?? null,
    pickupLng: r.pickup_lng ?? null,
    pickupFee: r.pickup_fee ?? 0,
    tollAmount: r.toll_amount ?? 0,
    tolls: r.tolls ?? [],
    bookedVia: r.booked_via ?? 'app',
    stops: r.stops ?? [],
    cancelledBy: r.cancelled_by ?? null,
    cancelReason: r.cancel_reason ?? null,
    acceptedAt: r.accepted_at ?? null,
    startedAt: r.started_at ?? null,
    completedAt: r.completed_at ?? null,
    createdAt: r.created_at
  };
}

const mapRating = (r: Row): RideRating => ({ rideId: r.ride_id, rating: r.rating, comment: r.comment ?? '', tags: r.tags ?? [], createdAt: r.created_at });
const mapPosition = (r: Row): RidePosition => ({
  lat: r.lat, lng: r.lng, heading: r.heading ?? null, speedKmh: r.speed_kmh ?? r.speedKmh ?? null, recordedAt: r.recorded_at ?? r.recordedAt
});
const mapRideMessage = (r: Row): RideChatMessage => ({ id: String(r.id), rideId: r.ride_id, sender: r.sender_role, body: r.body, createdAt: r.created_at });
const mapPromo = (r: Row): PromoCode => ({
  code: r.code, kind: r.kind, value: r.value, appliesTo: r.applies_to ?? 'all', description: r.description ?? '',
  validFrom: r.valid_from ?? null, validTo: r.valid_to ?? null, maxUses: r.max_uses ?? null, uses: r.uses ?? 0, active: r.active,
  customerId: r.customer_id ?? null, oncePerCustomer: Boolean(r.once_per_customer),
  zoneIds: r.zone_ids ?? null, locationIds: r.location_ids ?? null
});
/**
 * Ride columns customers and drivers may read. Contact columns (customer_phone, driver_phone, customer_email)
 * are withheld by the database for call masking; staff read them through staff_rides().
 */
const RIDE_COLS = [
  'id', 'customer_id', 'driver_id', 'ride_class_id', 'ride_class_name', 'pickup_address', 'dropoff_address', 'scheduled_at', 'ends_at',
  'is_asap', 'hours', 'passengers', 'notes', 'unit_price', 'tax_amount', 'total_amount', 'status', 'payment_status', 'customer_name',
  'driver_name', 'cancelled_by', 'cancel_reason', 'accepted_at', 'started_at', 'completed_at', 'cancelled_at', 'created_at', 'updated_at',
  'surge_multiplier', 'base_amount', 'promo_code', 'discount', 'payment_method', 'paid_at', 'driver_vehicle', 'share_token', 'zone_id',
  'zone_name', 'pickup_lat', 'pickup_lng', 'pickup_fee', 'toll_amount', 'tolls', 'created_by', 'booked_via', 'stops', 'service_id', 'service_name'
].join(',');
const mapZone = (r: Row): ServiceZone => ({
  id: r.id, name: r.name, city: r.city ?? '', centerLat: r.center_lat, centerLng: r.center_lng, radiusKm: Number(r.radius_km),
  fareMultiplier: Number(r.fare_multiplier), pickupFee: r.pickup_fee, active: r.active
});
const mapFare = (r: Row): ZoneFare => ({ zoneId: r.zone_id, rideClassId: r.ride_class_id, pricePerHour: r.price_per_hour });
const mapToll = (r: Row): TollGate => ({ id: r.id, name: r.name, amount: r.amount, zoneId: r.zone_id ?? null, active: r.active });
const mapDoc = (r: Row): DriverDocument => ({
  kind: r.kind, docRef: r.doc_ref, number: r.number ?? '', expiry: r.expiry ?? null, status: r.status, reason: r.reason ?? null,
  submittedAt: r.submitted_at, reviewedAt: r.reviewed_at ?? null
});
const mapLocation = (r: Row): DriverLocation => ({ driverId: r.driver_id, lat: r.lat, lng: r.lng, heading: r.heading ?? null, updatedAt: r.updated_at });
const mapBroadcast = (r: Row): Broadcast => ({
  id: String(r.id), audience: r.audience, userId: r.user_id ?? null, kind: r.kind, title: r.title, body: r.body, url: r.url,
  channels: r.channels, promoCode: r.promo_code ?? null, recipients: r.recipients, createdAt: r.created_at
});
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const mapSos = (r: Row): SosAlert => ({
  id: String(r.id), userId: r.user_id, userName: r.profiles?.full_name || r.profiles?.email || 'Unknown', userPhone: r.profiles?.phone ?? '',
  role: r.role, rideId: r.ride_id, bookingId: r.booking_id, lat: r.lat, lng: r.lng, message: r.message ?? '', status: r.status,
  createdAt: r.created_at, resolvedAt: r.resolved_at, resolutionNote: r.resolution_note
});

function mapProfile(r: Row, authEmail: string): Profile {
  const email = r.email || authEmail;
  const name = r.full_name || (email ? email.split('@')[0] : '') || r.phone || 'Guest';
  return {
    ...USER_PROFILE,
    id: r.id,
    fullName: name,
    email,
    phone: r.phone ?? '',
    licenseNumber: r.licence_number ?? '',
    licenseExpiry: r.licence_expiry ?? '',
    licenseVerified: Boolean(r.licence_verified_at),
    smsOptIn: r.sms_opt_in ?? true,
    notificationsEnabled: r.sms_opt_in ?? true,
    role: r.role as Role,
    driverOnline: Boolean(r.driver_online),
    vehicleModel: r.vehicle_model ?? '',
    vehicleColour: r.vehicle_colour ?? '',
    vehiclePlate: r.vehicle_plate ?? '',
    driverRatingAvg: r.driver_rating === null || r.driver_rating === undefined ? null : Number(r.driver_rating),
    driverRatingCount: r.driver_rating_count ?? 0,
    referralCode: r.referral_code ?? '',
    referred: Boolean(r.referred_by),
    marketingOptIn: Boolean(r.marketing_opt_in),
    deactivated: Boolean(r.deactivated_at),
    phoneVerified: Boolean(r.phone_verified_at),
    memberTier: 'Member',
    totalRentals: 0,
    totalSaved: 0,
    driverRating: 5,
    avatarUrl: r.avatar_url || `https://api.dicebear.com/9.x/initials/svg?seed=${encodeURIComponent(name)}`,
    joinedDate: `Member since ${new Date(r.created_at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}`
  };
}

function mapCustomer(r: Row): Customer {
  return {
    id: r.id,
    fullName: r.full_name ?? '',
    email: r.email ?? '',
    phone: r.phone ?? '',
    licenseNumber: r.licence_number ?? '',
    licenseExpiry: r.licence_expiry ?? '',
    licenseVerified: Boolean(r.licence_verified_at),
    smsOptIn: r.sms_opt_in ?? true,
    notes: r.notes ?? '',
    blocked: Boolean(r.blocked_at),
    role: r.role,
    createdAt: r.created_at,
    deactivated: Boolean(r.deactivated_at),
    deactivationReason: r.deactivation_reason ?? null
  };
}

/** Timestamps ↔ 'YYYY-MM-DDTHH:mm' in business time, the format CarBlock uses. */
const toWall = (iso: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
};
const fromWall = (wall: string) => `${wall}:00${BUSINESS_OFFSET}`;

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message.replace(/^.*?ERROR:\s*/, ''));
}

export function createSupabaseBackend(url: string, anonKey: string): Backend {
  const client = createClient(url, anonKey, { auth: { persistSession: true, detectSessionInUrl: true } });

  const currentUser = async () => (await client.auth.getUser()).data.user;
  const requireUser = async () => {
    const user = await currentUser();
    if (!user) throw new Error('Please sign in to continue.');
    return user;
  };
  const loadProfile = async (): Promise<Profile | null> => {
    const user = await currentUser();
    if (!user) return null;
    const { data, error } = await client.from('profiles').select('*').eq('id', user.id).single();
    fail(error);
    return mapProfile(data, user.email ?? '');
  };

  const channel = (name: string, tables: Array<{ table: string; filter?: string }>, cb: (payload: Row) => void) => {
    let ch = client.channel(`${name}-${Math.random().toString(36).slice(2)}`);
    for (const t of tables) {
      ch = ch.on('postgres_changes' as never, { event: '*', schema: 'public', table: t.table, filter: t.filter } as never, cb as never);
    }
    ch.subscribe();
    return () => void client.removeChannel(ch);
  };

  const rpcRide = async (fn: string, args: Row) => {
    const { data, error } = await client.rpc(fn, args);
    fail(error);
    return mapRide(Array.isArray(data) ? data[0] : data);
  };

  const rpcBooking = async (fn: string, args: Row) => {
    const { data, error } = await client.rpc(fn, args);
    fail(error);
    const id = (Array.isArray(data) ? data[0] : data)?.id;
    const { data: row, error: e2 } = await client.from('bookings').select(BOOKING_SELECT).eq('id', id).single();
    fail(e2);
    return mapBooking(client, row);
  };

  return {
    kind: 'supabase',
    isDemo: false,

    getProfile: loadProfile,
    onAuthChange(cb) {
      const { data } = client.auth.onAuthStateChange(() => {
        void loadProfile().then(cb).catch(() => cb(null));
      });
      return () => data.subscription.unsubscribe();
    },
    async sendSignInCode(email) {
      const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: window.location.origin } });
      fail(error);
    },
    async verifySignInCode(email, code) {
      const { error } = await client.auth.verifyOtp({ email, token: code, type: 'email' });
      fail(error);
      const profile = await loadProfile();
      if (!profile) throw new Error('Signed in, but the profile could not be loaded.');
      return profile;
    },
    async sendPhoneCode(phone, channel = 'sms') {
      // The send-sms-hook function reads this choice and delivers by WhatsApp or SMS.
      fail((await client.rpc('set_otp_channel', { p_phone: phone, p_channel: channel })).error);
      const { error } = await client.auth.signInWithOtp({ phone, options: { shouldCreateUser: true, channel: 'sms' } });
      if (error && /provider|disabled|not enabled/i.test(error.message)) throw new Error('Phone sign-in isn’t switched on yet. Please use email for now.');
      fail(error);
    },
    async verifyPhoneCode(phone, code) {
      const { error } = await client.auth.verifyOtp({ phone, token: code, type: 'sms' });
      fail(error);
      const profile = await loadProfile();
      if (!profile) throw new Error('Signed in, but the profile could not be loaded.');
      return profile;
    },
    async startPhoneVerification(phone, channel) {
      await requireUser();
      fail((await client.rpc('set_otp_channel', { p_phone: phone, p_channel: channel })).error);
      const { error } = await client.auth.updateUser({ phone });
      if (error && /already|registered|exists/i.test(error.message)) throw new Error('That number is already linked to another account.');
      fail(error);
    },
    async confirmPhoneVerification(phone, code) {
      const { error } = await client.auth.verifyOtp({ phone, token: code, type: 'phone_change' });
      fail(error);
      const profile = await loadProfile();
      if (!profile) throw new Error('Verified, but the profile could not be loaded.');
      return profile;
    },
    async signInWithProvider(provider, next) {
      const { error } = await client.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}/signin?next=${encodeURIComponent(next)}`,
          scopes: provider === 'facebook' ? 'email' : undefined
        }
      });
      if (error && /provider is not enabled|unsupported provider/i.test(error.message)) {
        throw new Error(`${provider === 'google' ? 'Google' : 'Facebook'} sign-in isn’t switched on yet. Please use email or phone.`);
      }
      fail(error);
      return null; // the browser is now on its way to the provider
    },
    async signOut() {
      fail((await client.auth.signOut()).error);
    },
    async updateProfile(patch) {
      const user = await requireUser();
      const row: Row = {};
      if (patch.fullName !== undefined) row.full_name = patch.fullName;
      if (patch.phone !== undefined) row.phone = patch.phone;
      if (patch.email !== undefined) row.email = patch.email.trim(); // phone accounts can add one; fixed once set
      if (patch.avatarUrl !== undefined) row.avatar_url = patch.avatarUrl;
      if (patch.vehicleModel !== undefined) row.vehicle_model = patch.vehicleModel;
      if (patch.vehicleColour !== undefined) row.vehicle_colour = patch.vehicleColour;
      if (patch.vehiclePlate !== undefined) row.vehicle_plate = patch.vehiclePlate;
      if (patch.marketingOptIn !== undefined) row.marketing_opt_in = patch.marketingOptIn;
      if (patch.licenseNumber !== undefined) row.licence_number = patch.licenseNumber;
      if (patch.licenseExpiry !== undefined) row.licence_expiry = patch.licenseExpiry || null;
      if (patch.smsOptIn !== undefined) row.sms_opt_in = patch.smsOptIn;
      if (patch.notificationsEnabled !== undefined) row.sms_opt_in = patch.notificationsEnabled;
      fail((await client.from('profiles').update(row).eq('id', user.id)).error);
      return (await loadProfile())!;
    },

    async listCars() {
      const { data, error } = await client.from('cars').select('*, rate_packages(*)').eq('is_available', true).eq('rate_packages.active', true).order('name');
      fail(error);
      return { cars: data.map((r) => mapCar(client, r)), live: true };
    },
    async unavailableCarIds(w) {
      const { data, error } = await client.rpc('unavailable_car_ids', {
        p_pickup_date: w.pickupDate, p_pickup_time: w.pickupTime, p_return_date: w.returnDate, p_return_time: w.returnTime
      });
      fail(error);
      return (data as string[] | null) ?? [];
    },
    async bookedDays(carId, from, to) {
      const { data, error } = await client.rpc('car_booked_days', { p_car_id: carId, p_from: from, p_to: to });
      fail(error);
      return ((data as string[] | null) ?? []).map((d) => d.slice(0, 10));
    },
    onFleetChange(cb) {
      // `fleet_changes` is a public one-row table bumped by triggers on bookings, blocks and cars,
      // so customers get live availability without being able to read other people's bookings.
      return channel('fleet', [{ table: 'fleet_changes' }, { table: 'cars' }], () => cb());
    },

    async listFavorites() {
      const user = await currentUser();
      if (!user) return [];
      const { data, error } = await client.from('favorites').select('car_id');
      fail(error);
      return data.map((r) => r.car_id);
    },
    async setFavorite(carId, saved) {
      const user = await currentUser();
      if (!user) return;
      const res = saved
        ? await client.from('favorites').upsert({ user_id: user.id, car_id: carId })
        : await client.from('favorites').delete().eq('user_id', user.id).eq('car_id', carId);
      fail(res.error);
    },

    async listMyBookings() {
      const user = await currentUser();
      if (!user) return [];
      const { data, error } = await client.from('bookings').select(BOOKING_SELECT).eq('customer_id', user.id).order('pickup_at', { ascending: false });
      fail(error);
      return data.map((r) => mapBooking(client, r));
    },
    async createBooking(input) {
      await requireUser();
      return rpcBooking('create_booking', {
        p_car_id: input.carId,
        p_pickup_date: input.pickupDate,
        p_pickup_time: input.pickupTime,
        p_return_date: input.returnDate,
        p_return_time: input.returnTime,
        p_pickup_location: locationId(input.pickupLocation),
        p_return_location: locationId(input.returnLocation),
        p_duration_unit: input.durationUnit,
        p_extra_ids: input.extraServiceIds,
        p_driver: input.driverInfo,
        p_payment_method: input.paymentMethod,
        p_promo_code: input.promoCode ?? null,
        p_package_id: input.packageId ?? null
      });
    },
    async startPayment(bookingId, returnUrl) {
      const { data, error } = await client.functions.invoke('payments-init', { body: { bookingId, callbackUrl: returnUrl } });
      if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? 'Could not start the payment.');
      return { redirectUrl: data.authorizationUrl as string, booking: null };
    },
    async verifyPayment(reference) {
      const { error } = await client.functions.invoke('payments-verify', { body: { reference } });
      if (error) throw new Error('We couldn’t confirm the payment yet. It will update automatically once Paystack confirms it.');
    },
    async refreshBooking(b) {
      const { data, error } = await client.from('bookings').select(BOOKING_SELECT).eq('id', b.id).maybeSingle();
      fail(error);
      return data ? mapBooking(client, data) : null;
    },
    cancelBooking: (id) => rpcBooking('cancel_booking', { p_id: id }),
    extendBooking: (id, amount) => rpcBooking('extend_booking', { p_id: id, p_amount: amount }),
    signAgreement: (bookingId, input) =>
      rpcBooking('sign_agreement', {
        p_booking_id: bookingId,
        p_version: input.version,
        p_terms_text: input.termsText,
        p_signed_name: input.signedName,
        p_signature_image: input.signatureImage,
        p_user_agent: navigator.userAgent
      }),
    onMyBookingsChange(cb) {
      return channel('my-bookings', [{ table: 'bookings' }, { table: 'rental_agreements' }, { table: 'customer_verifications' }], () => cb());
    },

    async listMessages() {
      const user = await currentUser();
      if (!user) return [];
      const { data, error } = await client.from('messages').select('*').eq('customer_id', user.id).order('created_at');
      fail(error);
      return data.map(mapMessage);
    },
    async sendMessage(body, bookingId = null) {
      const user = await requireUser();
      const { data, error } = await client
        .from('messages')
        .insert({ customer_id: user.id, booking_id: bookingId, sender_id: user.id, sender_role: 'customer', body: body.trim() })
        .select()
        .single();
      fail(error);
      return mapMessage(data);
    },
    onMessages(cb) {
      return channel('messages', [{ table: 'messages' }], () => cb());
    },

    async getMyVerification() {
      const user = await requireUser();
      const { data, error } = await client.from('customer_verifications').select('*').eq('customer_id', user.id).maybeSingle();
      fail(error);
      return mapVerification(data, user.id);
    },
    async uploadVerificationDoc(file, kind) {
      const user = await requireUser();
      const ext = file.type === 'application/pdf' ? 'pdf' : file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      // Private bucket; the first folder must be the user's id (storage policy + submit_verification check).
      const path = `${user.id}/${kind}-${crypto.randomUUID()}.${ext}`;
      fail((await client.storage.from('verification-docs').upload(path, file, { contentType: file.type || 'image/jpeg' })).error);
      return path;
    },
    async submitVerification(v) {
      const user = await requireUser();
      const payload = {
        dateOfBirth: v.dateOfBirth, licence: v.licence, identity: v.identity, selfieDoc: v.selfieDoc,
        employment: v.employment, record: v.record, consent: v.consent
      };
      const { data, error } = await client.rpc('submit_verification', { p: payload });
      fail(error);
      return mapVerification(Array.isArray(data) ? data[0] : data, user.id);
    },
    async verificationDocUrl(ref) {
      if (!ref || ref.startsWith('data:') || /^https?:/.test(ref)) return ref;
      const { data, error } = await client.storage.from('verification-docs').createSignedUrl(ref, 300);
      fail(error);
      return data.signedUrl;
    },
    async startDeposit(bookingId, returnUrl) {
      const { data, error } = await client.functions.invoke('payments-init', { body: { bookingId, callbackUrl: returnUrl, purpose: 'deposit' } });
      if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? 'Could not start the deposit payment.');
      return { redirectUrl: data.authorizationUrl as string, booking: null };
    },

    async listReviews(carId) {
      const { data, error } = await client.from('reviews').select('*').eq('car_id', carId).eq('hidden', false).order('created_at', { ascending: false }).limit(50);
      fail(error);
      return data.map(mapReview);
    },
    async submitReview(bookingId, rating, comment) {
      const { data, error } = await client.rpc('submit_review', { p_booking_id: bookingId, p_rating: rating, p_comment: comment });
      fail(error);
      return mapReview(Array.isArray(data) ? data[0] : data);
    },
    async uploadAvatar(file) {
      const user = await requireUser();
      const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `${user.id}/${crypto.randomUUID()}.${ext}`;
      fail((await client.storage.from('avatars').upload(path, file, { contentType: file.type || 'image/jpeg', cacheControl: '31536000' })).error);
      return client.storage.from('avatars').getPublicUrl(path).data.publicUrl;
    },

    async getWallet() {
      const user = await requireUser();
      const [w, t] = await Promise.all([
        client.from('wallets').select('balance').eq('user_id', user.id).maybeSingle(),
        client.from('wallet_transactions').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100)
      ]);
      fail(w.error);
      fail(t.error);
      return {
        balance: w.data?.balance ?? 0,
        transactions: t.data.map(
          (r): WalletTransaction => ({ id: String(r.id), amount: r.amount, kind: r.kind, rideId: r.ride_id, note: r.note, balanceAfter: r.balance_after, createdAt: r.created_at })
        )
      };
    },
    async topUpWallet(amount, returnUrl) {
      const { data, error } = await client.functions.invoke('payments-init', { body: { purpose: 'wallet', amount, callbackUrl: returnUrl } });
      if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? 'Could not start the top-up.');
      return { redirectUrl: data.authorizationUrl as string };
    },
    onWalletChange(cb) {
      return channel('wallet', [{ table: 'wallets' }], () => cb());
    },
    async getReferralSummary() {
      const { data, error } = await client.rpc('referral_summary');
      fail(error);
      const r = (Array.isArray(data) ? data[0] : data) ?? {};
      return { code: r.code ?? '', joined: r.joined ?? 0, rewarded: r.rewarded ?? 0, earned: r.earned ?? 0, rewardAmount: r.reward_amount ?? 0, referredByName: r.referred_by_name ?? null };
    },
    async applyReferralCode(code) {
      const { data, error } = await client.rpc('apply_referral_code', { p_code: code });
      fail(error);
      return data as string;
    },

    async listRideClasses() {
      const { data, error } = await client.from('ride_classes').select('*').eq('active', true).eq('listed', true).order('sort');
      fail(error);
      return data.map(
        (r): RideClass => ({
          id: r.id, name: r.name, category: r.category, description: r.description, seats: r.seats, pricePerHour: r.price_per_hour,
          minHours: r.min_hours, imageUrl: r.image_path ? imageUrl(client, r.image_path) : vehicleImage(r.id)
        })
      );
    },
    async listRideServices() {
      const [s, v] = await Promise.all([
        client.from('ride_services').select('*').eq('active', true).order('sort'),
        client.from('ride_service_vehicles').select('*').order('sort')
      ]);
      fail(s.error);
      fail(v.error);
      return s.data.map((r): RideService => ({
        id: r.id, name: r.name, description: r.description,
        vehicles: v.data.filter((x) => x.service_id === r.id).map((x) => ({ rideClassId: x.ride_class_id, minHours: x.min_hours }))
      }));
    },
    async listMyRides() {
      const user = await currentUser();
      if (!user) return [];
      const { data, error } = await client.from('rides').select(RIDE_COLS).eq('customer_id', user.id).order('scheduled_at', { ascending: false }).limit(200);
      fail(error);
      return data.map(mapRide);
    },
    async requestRide(input) {
      await requireUser();
      return rpcRide('request_ride', {
        p_class_id: input.rideClassId,
        p_pickup: input.pickupAddress,
        p_dropoff: input.dropoffAddress,
        p_scheduled_at: input.scheduledAt,
        p_hours: input.hours,
        p_passengers: input.passengers,
        p_notes: input.notes,
        p_contact: input.contact,
        p_promo_code: input.promoCode || null,
        p_expected_surge: input.expectedSurge ?? null,
        p_zone_id: input.zoneId ?? null,
        p_pickup_lat: input.pickupLat ?? null,
        p_pickup_lng: input.pickupLng ?? null,
        p_service_id: input.serviceId ?? null
      });
    },
    async currentSurge(scheduledAt) {
      const { data, error } = await client.rpc('ride_surge', { p_at: scheduledAt });
      fail(error);
      return Number(data ?? 1);
    },
    async previewRidePromo(code, subtotal, zoneId = null) {
      const { data, error } = await client.rpc('ride_promo_preview', { p_code: code, p_subtotal: subtotal, p_zone: zoneId });
      fail(error);
      return Number(data ?? 0);
    },
    payRideWithWallet: (id) => rpcRide('pay_ride_with_wallet', { p_id: id }),
    addRideStop: (rideId, address, lat = null, lng = null) => rpcRide('add_ride_stop', { p_ride: rideId, p_address: address, p_lat: lat, p_lng: lng }),
    removeRideStop: (rideId, index) => rpcRide('remove_ride_stop', { p_ride: rideId, p_index: index }),
    async callOtherParty(rideId) {
      const { data: masked, error } = await client.rpc('call_masking_enabled');
      fail(error);
      if (masked) {
        const res = await client.functions.invoke('masked-call', { body: { rideId } });
        if (res.error) throw new Error((await res.error.context?.json?.().catch(() => null))?.error ?? 'Could not start the call.');
        return { mode: 'masked' };
      }
      const { data, error: e2 } = await client.rpc('ride_contact_phone', { p_ride: rideId });
      fail(e2);
      if (!data) throw new Error('There’s no number to call yet.');
      return { mode: 'direct', phone: data as string };
    },
    async demandHeatmap(hours) {
      const { data, error } = await client.rpc('demand_heatmap', { p_hours: hours });
      fail(error);
      return ((data as Row[] | null) ?? []).map((r) => ({ lat: Number(r.lat), lng: Number(r.lng), requests: r.requests, waiting: r.waiting }));
    },
    async rateRide(id, rating, comment, tags) {
      const { data, error } = await client.rpc('rate_ride', { p_id: id, p_rating: rating, p_comment: comment, p_tags: tags });
      fail(error);
      return mapRating(Array.isArray(data) ? data[0] : data);
    },
    async getRideRating(id) {
      const { data, error } = await client.from('ride_ratings').select('*').eq('ride_id', id).maybeSingle();
      fail(error);
      return data ? mapRating(data) : null;
    },
    async latestRidePosition(id) {
      const { data, error } = await client.from('ride_positions').select('*').eq('ride_id', id).order('recorded_at', { ascending: false }).limit(1).maybeSingle();
      fail(error);
      return data ? mapPosition(data) : null;
    },
    onRidePosition(id, cb) {
      return channel(`pos-${id}`, [{ table: 'ride_positions', filter: `ride_id=eq.${id}` }], () => cb());
    },
    async shareRide(id) {
      const { data, error } = await client.rpc('share_ride', { p_id: id });
      fail(error);
      return data as string;
    },
    async getTrackedRide(token) {
      const { data, error } = await client.rpc('get_tracked_ride', { p_token: token });
      fail(error);
      const j = (data ?? { expired: true }) as Row;
      return { ...j, position: j.position ? mapPosition(j.position) : null } as TrackedRide;
    },
    async listRideMessages(rideId) {
      const { data, error } = await client.from('ride_messages').select('*').eq('ride_id', rideId).order('created_at');
      fail(error);
      return data.map(mapRideMessage);
    },
    async sendRideMessage(rideId, body) {
      const { data, error } = await client.rpc('send_ride_message', { p_ride: rideId, p_body: body });
      fail(error);
      return mapRideMessage(Array.isArray(data) ? data[0] : data);
    },
    onRideMessages(rideId, cb) {
      return channel(`chat-${rideId}`, [{ table: 'ride_messages', filter: `ride_id=eq.${rideId}` }], () => cb());
    },
    async listZones() {
      const [z, f] = await Promise.all([client.from('service_zones').select('*').eq('active', true).order('name'), client.from('zone_fares').select('*')]);
      fail(z.error);
      fail(f.error);
      return { zones: z.data.map(mapZone), fares: f.data.map(mapFare) };
    },
    async listTollGates() {
      const { data, error } = await client.from('toll_gates').select('*').eq('active', true).order('name');
      fail(error);
      return data.map(mapToll);
    },
    async raiseSos(input) {
      const { data, error } = await client.rpc('raise_sos', {
        p_ride: input.rideId ?? null, p_booking: input.bookingId ?? null, p_lat: input.lat ?? null, p_lng: input.lng ?? null,
        p_accuracy_m: input.accuracyM ?? null, p_message: input.message ?? ''
      });
      fail(error);
      return mapSos(Array.isArray(data) ? data[0] : data);
    },
    cancelRide: (id, reason = '') => rpcRide('cancel_ride', { p_id: id, p_reason: reason }),
    rescheduleRide: (id, scheduledAt) => rpcRide('reschedule_ride', { p_id: id, p_scheduled_at: scheduledAt }),
    onMyRidesChange(cb) {
      return channel('my-rides', [{ table: 'rides' }], () => cb());
    },

    driver: {
      async listOpenRequests() {
        const { data, error } = await client.rpc('open_ride_requests');
        fail(error);
        return ((data as Row[] | null) ?? []).map(mapRide);
      },
      async listMyRides() {
        const user = await requireUser();
        const { data, error } = await client.from('rides').select(RIDE_COLS).eq('driver_id', user.id).order('scheduled_at', { ascending: false }).limit(200);
        fail(error);
        return data.map(mapRide);
      },
      async setOnline(online) {
        const user = await requireUser();
        fail((await client.from('profiles').update({ driver_online: online }).eq('id', user.id)).error);
        return (await loadProfile())!;
      },
      acceptRide: (id) => rpcRide('accept_ride', { p_id: id }),
      async rejectRide(id, reason = '') {
        fail((await client.rpc('reject_ride', { p_id: id, p_reason: reason })).error);
      },
      startRide: (id) => rpcRide('start_ride', { p_id: id }),
      completeRide: (id) => rpcRide('complete_ride', { p_id: id }),
      async postPosition(rideId, pos) {
        fail((await client.rpc('post_ride_position', {
          p_ride: rideId, p_lat: pos.lat, p_lng: pos.lng,
          p_heading: pos.heading == null ? null : Math.round(pos.heading) % 361,
          p_speed_kmh: pos.speedKmh == null ? null : Math.min(300, Math.round(pos.speedKmh)),
          p_accuracy_m: pos.accuracyM == null ? null : Math.round(pos.accuracyM)
        })).error);
      },
      async listDocuments() {
        const user = await requireUser();
        const { data, error } = await client.from('driver_documents').select('*').eq('driver_id', user.id);
        fail(error);
        return data.map(mapDoc);
      },
      async submitDocument(kind, file, number, expiry) {
        const user = await requireUser();
        const ext = file.type === 'application/pdf' ? 'pdf' : file.type === 'image/png' ? 'png' : 'jpg';
        const path = `${user.id}/driver-${kind}-${crypto.randomUUID()}.${ext}`;
        fail((await client.storage.from('verification-docs').upload(path, file, { contentType: file.type || 'image/jpeg' })).error);
        const { data, error } = await client.rpc('submit_driver_document', { p_kind: kind, p_doc_ref: path, p_number: number, p_expiry: expiry });
        fail(error);
        return mapDoc(Array.isArray(data) ? data[0] : data);
      },
      addToll: (rideId, gateId) => rpcRide('add_ride_toll', { p_ride: rideId, p_gate: gateId }),
      setStopStatus: (rideId, index, status) => rpcRide('set_ride_stop_status', { p_ride: rideId, p_index: index, p_status: status }),
      async updateLocation(lat, lng, heading) {
        fail((await client.rpc('update_driver_location', { p_lat: lat, p_lng: lng, p_heading: heading == null ? null : Math.round(heading) % 361 })).error);
      },
      async listMyRatings() {
        const user = await requireUser();
        const { data, error } = await client.from('ride_ratings').select('*').eq('driver_id', user.id).order('created_at', { ascending: false }).limit(100);
        fail(error);
        return data.map(mapRating);
      },
      onChange(cb) {
        // ride_board is bumped on every ride change, so drivers hear about requests they can't read directly.
        return channel('driver', [{ table: 'rides' }, { table: 'ride_board' }], () => cb());
      }
    },

    async savePushSubscription(subscription) {
      const user = await currentUser();
      if (!user || !subscription.endpoint) return;
      fail((await client.from('push_subscriptions').upsert({ user_id: user.id, endpoint: subscription.endpoint, subscription }, { onConflict: 'endpoint' })).error);
    },

    admin: {
      async listBookings() {
        const { data, error } = await client.from('bookings').select(BOOKING_SELECT).order('pickup_at', { ascending: false }).limit(500);
        fail(error);
        return data.map((r) => mapBooking(client, r));
      },
      setBookingStatus: (id, status) => rpcBooking('set_booking_status', { p_id: id, p_status: status }),
      markPaid: (id) => rpcBooking('set_payment_status', { p_id: id, p_status: 'paid' }),
      async listCars() {
        const { data, error } = await client.from('cars').select('*, rate_packages(*)').order('name');
        fail(error);
        return data.map((r) => mapCar(client, r));
      },
      async setCarAvailability(carId, available) {
        fail((await client.from('cars').update({ is_available: available }).eq('id', carId)).error);
      },
      async listBlocks() {
        const { data, error } = await client.from('car_blocks').select('*').gte('ends_at', new Date(Date.now() - 30 * 86400000).toISOString()).order('starts_at');
        fail(error);
        return data.map((r) => ({ id: r.id, carId: r.car_id, startsAt: toWall(r.starts_at), endsAt: toWall(r.ends_at), reason: r.reason }));
      },
      async addBlock(block) {
        const { data, error } = await client
          .from('car_blocks')
          .insert({ car_id: block.carId, starts_at: fromWall(block.startsAt), ends_at: fromWall(block.endsAt), reason: block.reason })
          .select()
          .single();
        fail(error);
        return { id: data.id, carId: data.car_id, startsAt: toWall(data.starts_at), endsAt: toWall(data.ends_at), reason: data.reason } as CarBlock;
      },
      async removeBlock(id) {
        fail((await client.from('car_blocks').delete().eq('id', id)).error);
      },
      async listCustomers() {
        const { data, error } = await client.from('profiles').select('*').order('created_at', { ascending: false });
        fail(error);
        return data.map(mapCustomer);
      },
      async updateCustomer(id, patch) {
        const row: Row = {};
        if (patch.notes !== undefined) row.notes = patch.notes;
        if (patch.licenseVerified !== undefined) row.licence_verified_at = patch.licenseVerified ? new Date().toISOString() : null;
        if (patch.blocked !== undefined) row.blocked_at = patch.blocked ? new Date().toISOString() : null;
        if (patch.role !== undefined) row.role = patch.role; // the database lets only admins change roles
        const { data, error } = await client.from('profiles').update(row).eq('id', id).select().single();
        fail(error);
        return mapCustomer(data);
      },
      async listOutbox() {
        const { data, error } = await client.from('notifications_outbox').select('*').order('created_at', { ascending: false }).limit(200);
        fail(error);
        return data.map(
          (r): OutboxMessage => ({
            id: String(r.id), bookingId: r.booking_id ?? r.ride_id ?? null, event: r.event, channel: r.channel, recipient: r.recipient,
            subject: r.subject, status: r.status, createdAt: r.created_at, error: r.last_error
          })
        );
      },
      async listAllMessages() {
        const { data, error } = await client.from('messages').select('*').order('created_at', { ascending: false }).limit(500);
        fail(error);
        return data.map(mapMessage);
      },
      async saveCar(input) {
        const row = carRow(client, input);
        const res = input.id
          ? await client.from('cars').update(row).eq('id', input.id).select().single()
          : await client.from('cars').insert({ ...row, id: `car-${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}` }).select().single();
        fail(res.error);
        const carId = res.data.id as string;
        const keep = (input.packages ?? []).map((p) => p.id);
        const del = client.from('rate_packages').delete().eq('car_id', carId);
        fail((await (keep.length ? del.not('id', 'in', `(${keep.map((id) => `"${id}"`).join(',')})`) : del)).error);
        if (input.packages?.length) {
          fail(
            (
              await client.from('rate_packages').upsert(
                input.packages.map((p, i) => ({
                  id: p.id, car_id: carId, name: p.name, description: p.description, duration_unit: p.durationUnit,
                  duration: p.duration, price: p.price, includes: p.includes, pickup_days: p.pickupDays, active: p.active, sort: i
                }))
              )
            ).error
          );
        }
        const { data: full, error: e2 } = await client.from('cars').select('*, rate_packages(*)').eq('id', carId).single();
        fail(e2);
        return mapCar(client, full);
      },
      async uploadCarImage(file) {
        const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
        const path = `${crypto.randomUUID()}.${ext}`;
        fail((await client.storage.from('car-images').upload(path, file, { contentType: file.type || 'image/jpeg', cacheControl: '31536000' })).error);
        return client.storage.from('car-images').getPublicUrl(path).data.publicUrl;
      },
      async listReviews() {
        const { data, error } = await client.from('reviews').select('*').order('created_at', { ascending: false }).limit(300);
        fail(error);
        return data.map(mapReview);
      },
      async setReviewHidden(id, hidden) {
        fail((await client.from('reviews').update({ hidden }).eq('id', id)).error);
      },
      async listVerifications() {
        const { data, error } = await client.from('profiles').select('id, full_name, email, role, customer_verifications(*)').eq('role', 'customer');
        fail(error);
        return data.map((p: Row) => ({
          ...mapVerification(one(p.customer_verifications), p.id),
          customerName: p.full_name || p.email,
          customerEmail: p.email
        }));
      },
      async reviewVerification(customerId, checks, note) {
        // Opening documents is logged server-side; record the review too.
        await client.rpc('log_document_view', { p_customer: customerId });
        const { data, error } = await client.rpc('review_verification', { p_customer: customerId, p_checks: checks, p_note: note });
        fail(error);
        return mapVerification(Array.isArray(data) ? data[0] : data, customerId);
      },
      async settleDeposit(bookingId, captured, note) {
        const { error } = await client.functions.invoke('deposits-settle', { body: { bookingId, captured, note } });
        if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? 'Could not settle the deposit.');
        const { data, error: e2 } = await client.from('bookings').select(BOOKING_SELECT).eq('id', bookingId).single();
        fail(e2);
        return mapBooking(client, data);
      },
      async replyToReview(id, reply) {
        fail((await client.from('reviews').update({ staff_reply: reply.trim() || null }).eq('id', id)).error);
      },
      async setFollowUp(id, status, note) {
        const row: Row = { follow_up: status };
        if (note !== undefined) row.follow_up_note = note;
        fail((await client.from('reviews').update(row).eq('id', id)).error);
      },
      async listRides() {
        const { data, error } = await client.rpc('staff_rides', { p_limit: 500 });
        fail(error);
        return ((data as Row[] | null) ?? []).map(mapRide);
      },
      async listDrivers() {
        const { data, error } = await client.from('profiles').select('id, full_name, phone, email, driver_online').eq('role', 'driver').order('full_name');
        fail(error);
        return data.map((r): Driver => ({ id: r.id, fullName: r.full_name || r.email || r.phone, phone: r.phone, email: r.email, online: r.driver_online }));
      },
      assignRide: (id, driverId) => rpcRide('assign_ride', { p_id: id, p_driver: driverId }),
      markRidePaid: (id) => rpcRide('set_ride_payment', { p_id: id, p_status: 'paid' }),
      async listRideRatings() {
        const { data, error } = await client.from('ride_ratings').select('*').order('created_at', { ascending: false }).limit(500);
        fail(error);
        return data.map(mapRating);
      },
      async getSurgeSetting() {
        const { data, error } = await client.rpc('ride_surge_setting');
        fail(error);
        return (data as string) ?? 'auto';
      },
      async setSurgeSetting(value) {
        fail((await client.rpc('set_ride_surge', { p_value: value })).error);
      },
      async listPromoCodes() {
        const { data, error } = await client.from('promo_codes').select('*').order('created_at', { ascending: false });
        fail(error);
        return data.map(mapPromo);
      },
      async savePromoCode(p) {
        const { data, error } = await client
          .from('promo_codes')
          .upsert({
            code: p.code.trim().toUpperCase(), kind: p.kind, value: p.value, applies_to: p.appliesTo, description: p.description,
            valid_from: p.validFrom, valid_to: p.validTo, max_uses: p.maxUses, active: p.active,
            customer_id: p.customerId, once_per_customer: p.oncePerCustomer,
            zone_ids: p.zoneIds?.length ? p.zoneIds : null, location_ids: p.locationIds?.length ? p.locationIds : null
          })
          .select()
          .single();
        fail(error);
        return mapPromo(data);
      },
      async listSosAlerts() {
        const { data, error } = await client.from('sos_alerts').select('*, profiles!sos_alerts_user_id_fkey(full_name, email, phone)').order('created_at', { ascending: false }).limit(100);
        fail(error);
        return data.map(mapSos);
      },
      async resolveSos(id, note) {
        fail((await client.rpc('resolve_sos', { p_id: Number(id), p_note: note })).error);
      },
      async setUserActive(id, active, reason) {
        fail((await client.rpc('set_user_active', { p_user: id, p_active: active, p_reason: reason })).error);
        // Ban or unban the login itself (signs them out everywhere).
        const { error } = await client.functions.invoke('admin-users', { body: { userId: id } });
        if (error) throw new Error('Account updated, but the login couldn’t be ' + (active ? 'restored' : 'blocked') + ' yet — try again.');
      },
      async setUserRole(id, role) {
        fail((await client.rpc('set_user_role', { p_user: id, p_role: role })).error);
      },
      async listDriverDetails() {
        const [p, d, l] = await Promise.all([
          client.from('profiles').select('*').eq('role', 'driver').order('full_name'),
          client.from('driver_documents').select('*'),
          client.from('driver_locations').select('*')
        ]);
        fail(p.error);
        fail(d.error);
        fail(l.error);
        return p.data.map((r): DriverDetail => ({
          id: r.id, fullName: r.full_name || r.email || r.phone, phone: r.phone, email: r.email, online: r.driver_online,
          vehicle: [`${r.vehicle_colour} ${r.vehicle_model}`.trim(), r.vehicle_plate].filter(Boolean).join(' · '),
          ratingAvg: r.driver_rating === null ? null : Number(r.driver_rating), ratingCount: r.driver_rating_count ?? 0,
          deactivated: Boolean(r.deactivated_at),
          documents: d.data.filter((x) => x.driver_id === r.id).map(mapDoc),
          location: l.data.filter((x) => x.driver_id === r.id).map(mapLocation)[0] ?? null
        }));
      },
      async reviewDriverDocument(driverId, kind, status, reason) {
        fail((await client.rpc('review_driver_document', { p_driver: driverId, p_kind: kind, p_status: status, p_reason: reason })).error);
      },
      async listDriverLocations() {
        const { data, error } = await client.from('driver_locations').select('*');
        fail(error);
        return data.map(mapLocation);
      },
      async listActiveRidePositions() {
        const { data: active, error } = await client.from('rides').select('id').in('status', ['accepted', 'in_progress']);
        fail(error);
        const ids = active.map((r) => r.id as string);
        if (!ids.length) return {};
        const { data, error: e2 } = await client.from('ride_positions').select('*').in('ride_id', ids)
          .gte('recorded_at', new Date(Date.now() - 6 * 3600000).toISOString()).order('recorded_at', { ascending: false }).limit(1000);
        fail(e2);
        const out: Record<string, RidePosition> = {};
        for (const r of data) if (!out[r.ride_id]) out[r.ride_id] = mapPosition(r);
        return out;
      },
      createRide: (input) =>
        rpcRide('staff_create_ride', {
          p_contact: input.contact, p_class_id: input.rideClassId, p_zone_id: input.zoneId, p_pickup: input.pickupAddress,
          p_dropoff: input.dropoffAddress, p_scheduled_at: input.scheduledAt, p_hours: input.hours, p_passengers: input.passengers,
          p_notes: input.notes, p_customer: input.customerId, p_driver: input.driverId, p_service_id: input.serviceId
        }),
      rescheduleRide: (id, scheduledAt) => rpcRide('reschedule_ride', { p_id: id, p_scheduled_at: scheduledAt }),
      addToll: (rideId, gateId) => rpcRide('add_ride_toll', { p_ride: rideId, p_gate: gateId }),
      async listAllZones() {
        const [z, f] = await Promise.all([client.from('service_zones').select('*').order('city').order('name'), client.from('zone_fares').select('*')]);
        fail(z.error);
        fail(f.error);
        return { zones: z.data.map(mapZone), fares: f.data.map(mapFare) };
      },
      async saveZone(zone) {
        const { data, error } = await client.from('service_zones').upsert({
          id: zone.id || slug(zone.name), name: zone.name.trim(), city: zone.city.trim(), center_lat: zone.centerLat, center_lng: zone.centerLng,
          radius_km: zone.radiusKm, fare_multiplier: zone.fareMultiplier, pickup_fee: zone.pickupFee, active: zone.active
        }).select().single();
        fail(error);
        return mapZone(data);
      },
      async saveZoneFare(zoneId, rideClassId, pricePerHour) {
        const res = pricePerHour === null
          ? await client.from('zone_fares').delete().eq('zone_id', zoneId).eq('ride_class_id', rideClassId)
          : await client.from('zone_fares').upsert({ zone_id: zoneId, ride_class_id: rideClassId, price_per_hour: pricePerHour });
        fail(res.error);
      },
      async listAllTollGates() {
        const { data, error } = await client.from('toll_gates').select('*').order('name');
        fail(error);
        return data.map(mapToll);
      },
      async saveTollGate(gate) {
        const { data, error } = await client.from('toll_gates').upsert({
          id: gate.id || slug(gate.name), name: gate.name.trim(), amount: gate.amount, zone_id: gate.zoneId, active: gate.active
        }).select().single();
        fail(error);
        return mapToll(data);
      },
      async sendBroadcast(input) {
        const { data, error } = await client.rpc('send_broadcast', {
          p_audience: input.audience, p_kind: input.kind, p_title: input.title, p_body: input.body, p_channels: input.channels,
          p_url: input.url || '/', p_user: input.userId ?? null, p_promo_code: input.promoCode || null
        });
        fail(error);
        return mapBroadcast(Array.isArray(data) ? data[0] : data);
      },
      async listBroadcasts() {
        const { data, error } = await client.from('broadcasts').select('*').order('created_at', { ascending: false }).limit(50);
        fail(error);
        return data.map(mapBroadcast);
      },
      async getSettings() {
        const { data, error } = await client.rpc('get_app_settings');
        fail(error);
        return Object.fromEntries(((data as Row[]) ?? []).map((r) => [r.key, r.value]));
      },
      async setSetting(key, value) {
        fail((await client.rpc('set_app_setting', { p_key: key, p_value: value })).error);
      },
      async replyMessage(customerId, body, bookingId = null) {
        const user = await requireUser();
        const { data, error } = await client
          .from('messages')
          .insert({ customer_id: customerId, booking_id: bookingId, sender_id: user.id, sender_role: 'staff', body: body.trim() })
          .select()
          .single();
        fail(error);
        return mapMessage(data);
      },
      onChange(cb) {
        return channel('admin', [{ table: 'bookings' }, { table: 'cars' }, { table: 'car_blocks' }, { table: 'messages' }, { table: 'notifications_outbox' }, { table: 'rental_agreements' }, { table: 'reviews' }, { table: 'customer_verifications' }, { table: 'rides' }, { table: 'ride_board' }, { table: 'sos_alerts' }, { table: 'ride_ratings' }, { table: 'driver_documents' }], () => cb());
      }
    }
  };
}

function mapMessage(r: Row): BookingMessage {
  return {
    id: String(r.id),
    customerId: r.customer_id,
    bookingId: r.booking_id,
    sender: r.sender_role,
    senderName: r.sender_name ?? (r.sender_role === 'staff' ? 'Aurevon concierge' : 'Customer'),
    body: r.body,
    createdAt: r.created_at
  };
}
