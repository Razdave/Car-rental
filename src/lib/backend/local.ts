/**
 * Device-only backend used when Supabase isn't configured. Data lives in localStorage,
 * automated emails/SMS are written to a simulated outbox, and changes are broadcast
 * to other open tabs (so a staff tab and a customer tab stay in sync).
 * If the Express API from `server/` is running, cars and new bookings go through it.
 */
import type {
  Booking, BookingMessage, Car, CarBlock, Customer, CustomerVerification, DepositStatus, Driver, ManagementStatus, OutboxMessage,
  PaymentStatus, PromoCode, Review, Ride, RideChatMessage, RidePosition, RideRating, RideRequestInput, Role, SosAlert, SurgeSetting,
  Wallet, WalletTransaction, Broadcast, DriverDocKind, DriverDocument, DriverLocation, ServiceZone, TollGate, ZoneFare, HeatCell
} from '../../types/car';
import { AVAILABLE_LOCATIONS, CARS_DATA, INITIAL_BOOKINGS, INITIAL_EXTRA_SERVICES, USER_PROFILE } from '../../data/cars';
import * as express from '../api';
import { addDays, addHours, getDateTimeMinutes } from '../dates';
import { calculateQuote } from '../pricing';
import { readStored, writeStored } from '../storage';
import { eventsForChange, rideEventsForChange, type RideRecipient } from './notifications';
import { DEFAULT_RIDE_CLASSES, DEFAULT_RIDE_SERVICES, isoToLagosWall, lagosWallToIso, MAX_ADVANCE_DAYS, MAX_RIDE_HOURS, MIN_NOTICE_MINUTES, quoteRide, surgeFor,
  DEFAULT_ZONES, rideRateFor, zoneForPoint } from '../rides';
import { completedTrips, isFreePerk, loyaltyFor } from '../loyalty';
import { ageOn, depositFor, emptyVerification, MIN_DRIVER_AGE, verificationProblems } from '../verification';
import { isOpenStatus, managementStatusOf, type Backend, type Profile, type TripWindow } from './types';

const K = {
  bookings: 'aurevon.bookings',
  profile: 'aurevon.profile',
  favorites: 'aurevon.favorites',
  carAvailability: 'aurevon.carAvailability',
  blocks: 'aurevon.blocks',
  outbox: 'aurevon.outbox',
  messages: 'aurevon.messages',
  customers: 'aurevon.customerNotes',
  customCars: 'aurevon.customCars',
  reviews: 'aurevon.reviews',
  verifications: 'aurevon.verifications',
  rides: 'aurevon.rides',
  signedOut: 'aurevon.signedOut',
  driverOnline: 'aurevon.driverOnline',
  roles: 'aurevon.roles',
  wallet: 'aurevon.wallet',
  promos: 'aurevon.promos',
  surge: 'aurevon.surge',
  ratings: 'aurevon.rideRatings',
  positions: 'aurevon.ridePositions',
  rideMessages: 'aurevon.rideMessages',
  sos: 'aurevon.sos',
  referral: 'aurevon.referral',
  zones: 'aurevon.zones',
  zoneFares: 'aurevon.zoneFares',
  tolls: 'aurevon.tolls',
  driverDocs: 'aurevon.driverDocs',
  driverLocations: 'aurevon.driverLocations',
  broadcasts: 'aurevon.broadcasts',
  settings: 'aurevon.settings',
  deactivated: 'aurevon.deactivated'
} as const;

/** Sign-in codes in the device demo (nothing is emailed or texted). */
export const DEMO_SIGN_IN_CODE = '123456';

type Topic = 'bookings' | 'fleet' | 'messages' | 'rides' | 'wallet' | 'chat' | 'positions' | 'sos';
const TOPIC_FOR_KEY: Record<string, Topic[]> = {
  [K.bookings]: ['bookings', 'fleet'],
  [K.carAvailability]: ['fleet'],
  [K.blocks]: ['fleet'],
  [K.messages]: ['messages'],
  [K.outbox]: ['bookings'],
  [K.customers]: ['bookings'],
  [K.customCars]: ['fleet'],
  [K.reviews]: ['fleet'],
  [K.verifications]: ['bookings'],
  [K.rides]: ['rides'],
  [K.driverOnline]: ['rides'],
  [K.wallet]: ['wallet'],
  [K.ratings]: ['rides'],
  [K.positions]: ['positions'],
  [K.rideMessages]: ['chat'],
  [K.sos]: ['sos'],
  [K.surge]: ['rides'],
  [K.promos]: ['bookings'],
  [K.zones]: ['fleet'],
  [K.zoneFares]: ['fleet'],
  [K.tolls]: ['fleet'],
  [K.driverDocs]: ['rides'],
  [K.driverLocations]: ['positions'],
  [K.broadcasts]: ['bookings'],
  [K.deactivated]: ['bookings']
};

/**
 * Bump when the bundled demo data changes (fleet, demo customer, bookings…). Browsers that saved an
 * older copy start fresh with the new data instead of showing stale cars and names.
 * Keeps the visitor's own settings (push notifications).
 */
const DEMO_DATA_VERSION = 4;
const KEEP_ON_RESET = new Set(['aurevon.pushEnabled', 'aurevon.demoVersion']);
if (typeof window !== 'undefined') {
  try {
    if (localStorage.getItem('aurevon.demoVersion') !== String(DEMO_DATA_VERSION)) {
      Object.keys(localStorage)
        .filter((key) => key.startsWith('aurevon.') && !KEEP_ON_RESET.has(key))
        .forEach((key) => localStorage.removeItem(key));
      sessionStorage.removeItem('aurevon.draft');
      localStorage.setItem('aurevon.demoVersion', String(DEMO_DATA_VERSION));
    }
  } catch {
    /* storage unavailable — nothing cached to clear */
  }
}

const bus = new EventTarget();
const emit = (...topics: Topic[]) => topics.forEach((t) => bus.dispatchEvent(new Event(t)));
const on = (topic: Topic, cb: () => void) => {
  bus.addEventListener(topic, cb);
  return () => bus.removeEventListener(topic, cb);
};
if (typeof window !== 'undefined') {
  // Another tab changed localStorage → treat it as a live update here.
  window.addEventListener('storage', (e) => e.key && TOPIC_FOR_KEY[e.key]?.forEach((t) => emit(t)));
}

const save = (key: string, value: unknown) => {
  writeStored(key, value);
  emit(...(TOPIC_FOR_KEY[key] ?? []));
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rid = (len = 6) => Math.random().toString(36).slice(2, 2 + len).toUpperCase();

const loadBookings = (): Booking[] => readStored<Booking[]>(K.bookings, INITIAL_BOOKINGS);
const depositOf = (b: Booking): DepositStatus => b.depositStatus ?? (b.depositAmount ? 'pending' : 'none');

/** The demo driver is an existing, already-screened customer; anyone else starts unverified. */
const loadVerifications = (): Record<string, CustomerVerification> => {
  const stored = readStored<Record<string, CustomerVerification>>(K.verifications, {});
  const me = loadProfile().email.toLowerCase();
  if (!stored[me]) {
    const seeded = emptyVerification(me);
    const approved = { status: 'approved' as const };
    stored[me] = {
      ...seeded,
      status: 'verified',
      checks: { licence: approved, identity: approved, selfie: approved, employment: approved, record: approved },
      submittedAt: '2024-03-01T09:00:00Z',
      reviewedAt: '2024-03-01T12:00:00Z',
      dateOfBirth: '1990-06-14',
      licence: { number: loadProfile().licenseNumber, country: 'Nigeria', licenceClass: 'B', expiry: '2029-11-30', frontDoc: '', backDoc: '' },
      identity: { type: 'passport', number: 'A01234567', expiry: '2031-02-01', doc: '' },
      employment: { ...seeded.employment, employer: 'Ibe & Co.', jobTitle: 'Director' },
      consent: true
    };
  }
  return stored;
};
const myVerification = () => loadVerifications()[loadProfile().email.toLowerCase()];
const verificationOf = (customerId: string) => loadVerifications()[customerId] ?? emptyVerification(customerId);

const paymentOf = (b: Booking): PaymentStatus => b.paymentStatus ?? (b.id.startsWith('BK-') && !b.managementStatus ? 'paid' : 'unpaid');

const loadProfile = (): Profile => ({
  ...USER_PROFILE,
  id: 'local-user',
  role: 'admin',
  licenseVerified: true,
  smsOptIn: true,
  driverOnline: readStored<boolean>(K.driverOnline, false),
  vehicleModel: '',
  vehicleColour: '',
  vehiclePlate: '',
  referralCode: 'RHAZ5K24',
  marketingOptIn: false,
  phoneVerified: true,
  ...readStored<Partial<Profile>>(K.profile, {}),
  ...demoDerivedProfile()
});
/** Values the server computes: rating average, whether a referral code was used. */
function demoDerivedProfile() {
  const mine = readStored<Array<RideRating & { driverId: string }>>(K.ratings, []).filter((r) => r.driverId === 'local-driver');
  return {
    deactivated: false,
    driverRatingAvg: mine.length ? Math.round((mine.reduce((a, r) => a + r.rating, 0) / mine.length) * 100) / 100 : null,
    driverRatingCount: mine.length,
    referred: Boolean(readStored<{ referrer: string } | null>(K.referral, null))
  };
}
const signedIn = () => !readStored<boolean>(K.signedOut, false);
let demoPendingPhone: string | null = null;
const signIn = () => {
  writeStored(K.signedOut, false);
  return loadProfile();
};
const checkDemoCode = (code: string) => {
  if (code.trim() !== DEMO_SIGN_IN_CODE) throw new Error(`That code didn’t work. In the demo the code is always ${DEMO_SIGN_IN_CODE}.`);
};

// ---------------------------------------------------------------- promo codes (demo; Supabase: public.promo_codes)
const SEED_PROMOS: PromoCode[] = [
  { code: 'DRIVE20', kind: 'percent', value: 20, appliesTo: 'all', description: '20% off', validFrom: null, validTo: null, maxUses: null, uses: 0, active: true, customerId: null, oncePerCustomer: false, zoneIds: null, locationIds: null },
  { code: 'VIP10', kind: 'fixed', value: 50000, appliesTo: 'rentals', description: '₦50,000 off a rental', validFrom: null, validTo: null, maxUses: null, uses: 0, active: true, customerId: null, oncePerCustomer: false, zoneIds: null, locationIds: null },
  { code: 'RIDE15', kind: 'percent', value: 15, appliesTo: 'rides', description: '15% off a chauffeur ride', validFrom: null, validTo: null, maxUses: 500, uses: 0, active: true, customerId: null, oncePerCustomer: false, zoneIds: null, locationIds: null }
];
const loadPromos = () => readStored<PromoCode[]>(K.promos, SEED_PROMOS);
/** Same checks as the database: active, in date, under its use limit, and for this kind of trip. */
function findPromo(code: string, use: 'rentals' | 'rides') {
  const now = new Date().toISOString();
  const p = loadPromos().find((x) => x.code === code.trim().toUpperCase());
  if (p && p.appliesTo === 'rides' && use === 'rentals') throw new Error('That promo code is for chauffeur rides only.');
  if (!p || !p.active || (p.appliesTo !== 'all' && p.appliesTo !== use) || (p.validFrom && p.validFrom > now) || (p.validTo && p.validTo < now) || (p.maxUses !== null && p.uses >= p.maxUses))
    throw new Error('The promo code is invalid or has expired.');
  return p;
}
const promoDiscount = (p: PromoCode, subtotal: number) => (p.kind === 'percent' ? Math.round((subtotal * p.value) / 100) : Math.min(p.value, subtotal));
const usePromo = (code: string) => save(K.promos, loadPromos().map((x) => (x.code === code ? { ...x, uses: x.uses + 1 } : x)));

// ---------------------------------------------------------------- operations console (demo)
const SEED_TOLLS: TollGate[] = [
  { id: 'lekki-toll-plaza', name: 'Lekki Toll Plaza', amount: 300, zoneId: 'lagos-island', active: true },
  { id: 'lekki-ikoyi-link', name: 'Lekki–Ikoyi Link Bridge', amount: 250, zoneId: 'lagos-island', active: true }
];
const loadZones = () => readStored<ServiceZone[]>(K.zones, DEFAULT_ZONES);
const loadZoneFares = () => readStored<ZoneFare[]>(K.zoneFares, []);
const loadTolls = () => readStored<TollGate[]>(K.tolls, SEED_TOLLS);
const DOC_KINDS: DriverDocKind[] = ['licence', 'vehicle_registration', 'insurance', 'roadworthiness'];
const inAYear = () => new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
/** The demo driver you play is approved; Kemi has documents waiting for review. */
const loadDriverDocs = () =>
  readStored<Record<string, DriverDocument[]>>(K.driverDocs, {
    'local-driver': DOC_KINDS.map((kind) => ({ kind, docRef: '', number: 'DEMO', expiry: inAYear(), status: 'approved', reason: null, submittedAt: '2026-11-01T09:00:00Z', reviewedAt: '2026-11-01T12:00:00Z' })),
    'local-driver-2': DOC_KINDS.map((kind) => ({ kind, docRef: '', number: 'KA-' + kind.slice(0, 3).toUpperCase(), expiry: inAYear(), status: 'pending', reason: null, submittedAt: new Date().toISOString(), reviewedAt: null }))
  });
const DEFAULT_SETTINGS: Record<string, string> = {
  ops_email: 'ops@aurevon.example', ops_phone: '+2348000000999', referral_reward: '5000', ride_surge: 'auto', ride_surge_cap: '2', driver_docs_required: 'on',
  require_phone_verification: 'on', call_masking: 'off'
};
const requireVerifiedPhone = () => {
  if (loadSettings().require_phone_verification === 'on' && !loadProfile().phoneVerified)
    throw new Error('Please verify your phone number first — Profile → Verify phone (SMS or WhatsApp).');
};
/** Demo-only sample of recent demand so the heat map has something to show (Supabase uses real requests). */
const DEMO_DEMAND: Array<[number, number, number]> = [
  [4.9757, 8.3417, 6], [4.9650, 8.3350, 3], [4.9580, 8.3270, 2], [4.9760, 8.3470, 5], [4.9900, 8.3300, 2],
  [6.4300, 3.4200, 7], [6.4480, 3.4700, 4], [6.4350, 3.4900, 3], [6.5770, 3.3210, 8], [6.6000, 3.3500, 4], [6.5240, 3.3790, 2]
];
const roundCell = (v: number) => Math.round(v / 0.01) * 0.01;
const loadSettings = () => ({ ...DEFAULT_SETTINGS, ...readStored<Record<string, string>>(K.settings, {}) });
const driverDocsOk = (driverId: string) => {
  if (loadSettings().driver_docs_required !== 'on') return true;
  const today = new Date().toISOString().slice(0, 10);
  const docs = loadDriverDocs()[driverId] ?? [];
  return DOC_KINDS.every((k) => docs.some((d) => d.kind === k && d.status === 'approved' && (!d.expiry || d.expiry >= today)));
};
const loadDeactivated = () => readStored<Record<string, string>>(K.deactivated, {});
/** As resolve_ride_zone(). */
function resolveZone(zoneId: string | null | undefined, lat?: number | null, lng?: number | null) {
  const zones = loadZones();
  if (lat != null && lng != null) {
    const z = zoneForPoint(zones, lat, lng);
    if (!z) throw new Error('Sorry — we don’t pick up at that location yet. Choose a point inside one of our service areas.');
    return z;
  }
  if (zoneId) {
    const z = zones.find((x) => x.id === zoneId && x.active);
    if (!z) throw new Error('We don’t operate in that area yet.');
    return z;
  }
  if (zones.some((z) => z.active)) throw new Error('Choose your pick-up area.');
  return null;
}

// ---------------------------------------------------------------- wallet (demo)
const loadWallet = () => readStored<Wallet>(K.wallet, { balance: 0, transactions: [] });
function walletPost(amount: number, kind: WalletTransaction['kind'], note: string, rideId: string | null = null, reference = rid(12)) {
  const w = loadWallet();
  if (w.transactions.some((t) => t.id === reference)) return;
  if (w.balance + amount < 0) throw new Error('Not enough money in your wallet.');
  const balance = w.balance + amount;
  save(K.wallet, { balance, transactions: [{ id: reference, amount, kind, rideId, note, balanceAfter: balance, createdAt: new Date().toISOString() }, ...w.transactions].slice(0, 200) });
}
const REFERRAL_REWARD = 5000;

// ---------------------------------------------------------------- chauffeur rides (demo)
/** The signed-in demo admin can also act as this driver on /driver. */
const DEMO_DRIVERS = [
  { id: 'local-driver', fullName: 'Tunde Bakare', phone: '+2348050000001', email: 'tunde@aurevon.example' },
  { id: 'local-driver-2', fullName: 'Kemi Ade', phone: '+2348050000002', email: 'kemi@aurevon.example' }
];
const ME_DRIVER = DEMO_DRIVERS[0];
type LocalRide = Ride & { rejectedBy?: string[]; shareToken?: string };

const tomorrowAt = (hhmm: string) => lagosWallToIso(`${isoToLagosWall(new Date(Date.now() + 86400000).toISOString()).slice(0, 10)}T${hhmm}`);
const SEED_RIDES: LocalRide[] = (() => {
  const at = tomorrowAt('09:00');
  const cls = DEFAULT_RIDE_CLASSES.find((c) => c.id === 'cadillac-escalade')!;
  const q = quoteRide(cls, 3);
  return [
    {
      id: 'RD-DEMO01', customerId: 'chidi@example.com', driverId: null, rideClassId: cls.id, rideClassName: cls.name,
      serviceId: 'events', serviceName: 'Events pickup & drop-off',
      pickupAddress: 'Transcorp Hotel, Calabar', dropoffAddress: 'Margaret Ekpo Airport (CBQ)', scheduledAt: at,
      endsAt: new Date(Date.parse(at) + 3 * 3600000).toISOString(), isAsap: false, hours: 3, passengers: 2, notes: 'Meet at reception',
      unitPrice: q.unitPrice, taxAmount: q.tax, totalAmount: q.total, status: 'requested', paymentStatus: 'unpaid',
      customerName: 'Chidi Okeke', customerPhone: '+2348090000003', customerEmail: 'chidi@example.com',
      driverName: null, driverPhone: null, cancelledBy: null, cancelReason: null, acceptedAt: null, startedAt: null, completedAt: null,
      createdAt: new Date().toISOString(), driverVehicle: null, surgeMultiplier: 1, baseAmount: q.base, promoCode: null, discount: 0,
      paymentMethod: null, paidAt: null, zoneId: 'calabar', zoneName: 'Calabar', pickupLat: 4.9580, pickupLng: 8.3270, pickupFee: 0,
      tollAmount: 0, tolls: [], bookedVia: 'app', stops: []
    }
  ];
})();

const myCustomerId = () => loadProfile().email.toLowerCase();
const driverOnline = () => readStored<boolean>(K.driverOnline, false);
const demoDrivers = (): Driver[] => DEMO_DRIVERS.map((d) => ({ ...d, online: d.id === ME_DRIVER.id ? driverOnline() : false }));

/** Same rule as run_ride_jobs(): requests nobody accepted are cancelled 20 minutes after their time. */
function loadRides(): LocalRide[] {
  const list = readStored<LocalRide[]>(K.rides, SEED_RIDES);
  const cutoff = Date.now() - 20 * 60000;
  const stale = list.filter((r) => r.status === 'requested' && Date.parse(r.scheduledAt) < cutoff);
  if (!stale.length) return list;
  const next = list.map((r) =>
    stale.includes(r) ? { ...r, status: 'cancelled' as const, cancelledBy: 'system' as const, cancelReason: 'No driver was available', } : r
  );
  writeStored(K.rides, next);
  stale.forEach((r) => notifyRide(r, next.find((x) => x.id === r.id)!, 'system'));
  return next;
}

/** Strip the private fields the Supabase backend never returns. */
const publicRide = ({ rejectedBy: _rejected, shareToken: _token, ...r }: LocalRide): Ride => r;
const demoVehicle = () => {
  const p = loadProfile();
  return [`${p.vehicleColour} ${p.vehicleModel}`.trim(), p.vehiclePlate].filter(Boolean).join(' · ') || 'Black Toyota Land Cruiser Prado · LAG-482KD';
};
/** As ride_surge(): staff override, otherwise open requests per online driver; nothing > 2 h ahead. */
function demoSurge(at: string | null) {
  if (at && Date.parse(at) > Date.now() + 2 * 3600000) return 1;
  const setting = readStored<SurgeSetting>(K.surge, 'auto');
  if (setting !== 'auto') return Number(setting);
  const recent = Date.now() - 30 * 60000;
  const soon = Date.now() + 2 * 3600000;
  const open = readStored<LocalRide[]>(K.rides, []).filter((r) => r.status === 'requested' && Date.parse(r.createdAt) > recent && Date.parse(r.scheduledAt) < soon).length;
  return surgeFor(open, driverOnline() ? 1 : 0);
}
function demoAddToll(rideId: string, gateId: string, actor: 'driver' | 'staff') {
  const gate = loadTolls().find((g) => g.id === gateId && g.active);
  if (!gate) throw new Error('Choose a toll from the list.');
  return updateRide(rideId, actor, (r) => {
    if (!(r.status === 'accepted' || r.status === 'in_progress' || (actor === 'staff' && r.status === 'completed'))) throw new Error('Tolls can be added during the ride.');
    if (r.paymentStatus === 'paid') {
      if (r.paymentMethod !== 'Wallet') throw new Error(`This ride is already paid — collect the ${gate.name} toll in cash.`);
      walletPost(-gate.amount, 'ride_payment', `${gate.name} toll, ride ${r.id}`, r.id, `toll:${r.id}:${r.tolls.length}`);
    }
    return { ...r, tolls: [...r.tolls, { gateId: gate.id, name: gate.name, amount: gate.amount, at: new Date().toISOString() }], tollAmount: r.tollAmount + gate.amount, totalAmount: r.totalAmount + gate.amount };
  });
}

function addRideOutbox(rideId: string, event: string, channel: OutboxMessage['channel'], recipient: string, subject: string) {
  const outbox = readStored<OutboxMessage[]>(K.outbox, []);
  outbox.unshift({ id: rid(10), bookingId: rideId, event, channel, recipient, subject, status: 'sent', createdAt: new Date().toISOString() });
  save(K.outbox, outbox.slice(0, 200));
}

function notifyRide(before: Ride | null, after: Ride, actor: 'customer' | 'driver' | 'staff' | 'system') {
  const events = rideEventsForChange(before, after, actor);
  if (!events.length) return;
  const outbox = readStored<OutboxMessage[]>(K.outbox, []);
  const smsOptIn = loadProfile().smsOptIn;
  const driverOf = (r: Ride | null) => DEMO_DRIVERS.find((d) => d.id === r?.driverId);
  for (const e of events) {
    const driver = driverOf(e.to === 'driver' && e.useBefore ? before : after);
    const contact: Record<RideRecipient, { email: string; phone: string } | null> = {
      customer: { email: after.customerEmail, phone: after.customerPhone },
      driver: driver ? { email: driver.email, phone: driver.phone } : null,
      staff: { email: 'ops@aurevon.example', phone: '' }
    };
    const to = contact[e.to];
    if (!to) continue;
    for (const channel of e.channels) {
      if (channel === 'sms' && (!to.phone || (e.to === 'customer' && !smsOptIn))) continue;
      outbox.unshift({
        id: rid(10), bookingId: after.id, event: e.to === 'staff' ? `staff.${e.event}` : e.event, channel,
        recipient: channel === 'email' ? to.email : channel === 'sms' ? to.phone : (e.to === 'driver' ? driver!.fullName : after.customerName),
        subject: e.subject, status: 'sent', createdAt: new Date().toISOString()
      });
    }
  }
  save(K.outbox, outbox.slice(0, 200));
}

function updateRide(id: string, actor: 'customer' | 'driver' | 'staff' | 'system', change: (r: LocalRide) => LocalRide): Ride {
  const list = loadRides();
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) throw new Error('Ride not found.');
  const before = list[i];
  const after = change(before);
  list[i] = after;
  save(K.rides, list);
  notifyRide(before, after, actor);
  return publicRide(after);
}

const overlaps = (a: Pick<Ride, 'scheduledAt' | 'endsAt'>, b: Pick<Ride, 'scheduledAt' | 'endsAt'>) =>
  Date.parse(a.scheduledAt) < Date.parse(b.endsAt) && Date.parse(b.scheduledAt) < Date.parse(a.endsAt);
const driverIsFree = (driverId: string, ride: Ride) =>
  !loadRides().some((r) => r.id !== ride.id && r.driverId === driverId && (r.status === 'accepted' || r.status === 'in_progress') && overlaps(r, ride));

/** Mirrors request_ride() validation. */
/** As request_ride(): the vehicle must be on the service's list; the service sets the minimum hours. */
function serviceVehicle(serviceId: string | null | undefined, classId: string) {
  const cls = DEFAULT_RIDE_CLASSES.find((c) => c.id === classId);
  if (!cls) throw new Error('That vehicle isn’t available.');
  const service = serviceId ? DEFAULT_RIDE_SERVICES.find((s) => s.id === serviceId) : undefined;
  if (serviceId && !service) throw new Error('That service isn’t available.');
  const entry = service?.vehicles.find((v) => v.rideClassId === classId);
  if (service && !entry) throw new Error(`The ${cls.name} isn’t offered for ${service.name}.`);
  return { cls, service, minHours: entry?.minHours ?? cls.minHours };
}

function validateRideRequest(input: RideRequestInput) {
  const { cls, minHours } = serviceVehicle(input.serviceId, input.rideClassId);
  if (!(input.hours >= minHours && input.hours <= MAX_RIDE_HOURS)) throw new Error(`Book the ${cls.name} for ${minHours} to ${MAX_RIDE_HOURS} hours.`);
  if (!(input.passengers >= 1 && input.passengers <= cls.seats)) throw new Error(`The ${cls.name} seats up to ${cls.seats} passengers.`);
  if (input.pickupAddress.trim().length < 3) throw new Error('Enter the pick-up address.');
  if (input.dropoffAddress.trim().length < 3) throw new Error('Enter the drop-off address.');
  if (input.contact.fullName.trim().length < 2) throw new Error('Enter the passenger’s name.');
  if (!/^\+?[0-9 ()-]{7,20}$/.test(input.contact.phone.trim())) throw new Error('Enter a phone number the driver can call.');
  if (input.scheduledAt) checkScheduleTime(input.scheduledAt);
  return cls;
}
function checkScheduleTime(iso: string) {
  const t = Date.parse(iso);
  if (!(t >= Date.now() + MIN_NOTICE_MINUTES * 60000)) throw new Error(`Schedule rides at least ${MIN_NOTICE_MINUTES} minutes ahead, or choose “Now”.`);
  if (t > Date.now() + MAX_ADVANCE_DAYS * 86400000) throw new Error(`Rides can be scheduled up to ${MAX_ADVANCE_DAYS} days ahead.`);
}

let expressLive = false;

/** Write automated messages for a booking change into the simulated outbox. */
function notify(before: Booking | null, after: Booking) {
  const snap = (b: Booking) => ({ status: managementStatusOf(b), paymentStatus: paymentOf(b), signed: Boolean(b.agreement), deposit: depositOf(b) });
  const events = eventsForChange(before ? snap(before) : null, snap(after), after);
  if (!events.length) return;
  const smsOptIn = loadProfile().smsOptIn;
  const outbox = readStored<OutboxMessage[]>(K.outbox, []);
  for (const e of events) {
    for (const channel of e.channels) {
      if (channel === 'sms' && !smsOptIn) continue;
      outbox.unshift({
        id: rid(10),
        bookingId: after.id,
        event: e.event,
        channel,
        recipient: channel === 'email' ? after.driverInfo.email : after.driverInfo.phone,
        subject: e.subject,
        status: 'sent',
        createdAt: new Date().toISOString()
      });
    }
  }
  save(K.outbox, outbox.slice(0, 200));
}

function updateBooking(id: string, change: (b: Booking) => Booking): Booking {
  const list = loadBookings();
  const i = list.findIndex((b) => b.id === id);
  if (i < 0) throw new Error('Booking not found.');
  const before = list[i];
  const after = change(before);
  list[i] = after;
  save(K.bookings, list);
  notify(before, after);
  return after;
}

const windowMinutes = (w: TripWindow) => [getDateTimeMinutes(w.pickupDate, w.pickupTime), getDateTimeMinutes(w.returnDate, w.returnTime)] as const;
const wallMinutes = (wall: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(wall);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 : NaN;
};

function busyCarIds(w: TripWindow, ignoreBookingId?: string): Set<string> {
  const [start, end] = windowMinutes(w);
  const busy = new Set<string>();
  if (start === null || end === null) return busy;
  for (const b of loadBookings()) {
    if (b.id === ignoreBookingId || !isOpenStatus(managementStatusOf(b))) continue;
    const [bs, be] = windowMinutes(b);
    if (bs !== null && be !== null && bs < end && be > start) busy.add(b.carId);
  }
  for (const block of readStored<CarBlock[]>(K.blocks, [])) {
    if (wallMinutes(block.startsAt) < end && wallMinutes(block.endsAt) > start) busy.add(block.carId);
  }
  const overrides = readStored<Record<string, boolean>>(K.carAvailability, {});
  for (const [id, available] of Object.entries(overrides)) if (!available) busy.add(id);
  return busy;
}

const TRANSITIONS: Record<ManagementStatus, ManagementStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['active', 'cancelled'],
  active: ['completed', 'cancelled'],
  completed: [],
  cancelled: []
};

/** Fleet from the API (or bundled), before staff edits; carCache = base + edits + review stats. */
let baseCars: Car[] = CARS_DATA;
let carCache: Car[] = CARS_DATA;

const SEED_REVIEWS: Review[] = [
  { id: 'rv-4', carId: 'car-toyota-prado', bookingId: 'BK-51920', authorName: 'Rhaz I.', rating: 4, comment: 'Comfortable on the long drive and spotless inside. Pick-up took a little longer than expected.', createdAt: '2026-10-17T10:00:00Z', hidden: false }
];
const loadReviews = () => readStored<Review[]>(K.reviews, SEED_REVIEWS);

/** Staff-created or edited listings override the base fleet. */
const withCustomCars = (base: Car[]) => {
  const custom = readStored<Record<string, Car>>(K.customCars, {});
  const reviews = loadReviews().filter((r) => !r.hidden);
  // Cars from the legacy API predate rules/packages, so fall back to the bundled definitions.
  const bundled = (id: string) => CARS_DATA.find((x) => x.id === id);
  const merged = [...base.filter((c) => !custom[c.id]), ...Object.values(custom)].map((c) => ({
    ...c,
    rules: c.rules ?? bundled(c.id)?.rules ?? [],
    packages: c.packages ?? bundled(c.id)?.packages ?? []
  }));
  return merged.map((c) => {
    // Fleet cars start with no reviews, so every published review counts towards the rating.
    const mine = reviews.filter((r) => r.carId === c.id);
    if (!mine.length) return c;
    const total = (c.reviewCount ? c.rating * c.reviewCount : 0) + mine.reduce((sum, r) => sum + r.rating, 0);
    return { ...c, reviewCount: c.reviewCount + mine.length, rating: Math.round((total / (c.reviewCount + mine.length)) * 100) / 100 };
  });
};

/** Downscale photos before storing them on the device (keeps localStorage small). */
const resizeImage = (file: Blob, max = 1280) =>
  new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error('That file isn’t an image we can read.'));
    img.src = URL.createObjectURL(file);
  });

function addMessage(m: Omit<BookingMessage, 'id' | 'createdAt'>): BookingMessage {
  const message: BookingMessage = { ...m, body: m.body.trim(), id: rid(10), createdAt: new Date().toISOString() };
  save(K.messages, [...readStored<BookingMessage[]>(K.messages, []), message]);
  return message;
}

export const localBackend: Backend = {
  kind: 'local',
  isDemo: true,

  async getProfile() {
    return signedIn() ? loadProfile() : null;
  },
  onAuthChange() {
    return () => {};
  },
  async sendSignInCode() {
    await wait(400); // demo: nothing is emailed — the code is DEMO_SIGN_IN_CODE
  },
  async verifySignInCode(_email, code) {
    checkDemoCode(code);
    return signIn();
  },
  async sendPhoneCode() {
    await wait(400); // demo: nothing is texted
  },
  async verifyPhoneCode(_phone, code) {
    checkDemoCode(code);
    return signIn();
  },
  async startPhoneVerification(phone) {
    await wait(400); // demo: nothing is sent — the code is DEMO_SIGN_IN_CODE
    demoPendingPhone = phone;
  },
  async confirmPhoneVerification(phone, code) {
    checkDemoCode(code);
    if (demoPendingPhone !== phone) throw new Error('Request a new code for this number.');
    writeStored(K.profile, { ...readStored<Partial<Profile>>(K.profile, {}), phone, phoneVerified: true });
    return loadProfile();
  },
  async signInWithProvider() {
    await wait(600); // demo: no redirect to Google/Facebook
    return signIn();
  },
  async signOut() {
    writeStored(K.signedOut, true);
  },
  async uploadAvatar(file) {
    return resizeImage(file, 400);
  },
  async getWallet() {
    return loadWallet();
  },
  async topUpWallet(amount) {
    if (!Number.isInteger(amount) || amount < 1000 || amount > 1000000) throw new Error('Top up between ₦1,000 and ₦1,000,000.');
    await wait(700);
    walletPost(amount, 'topup', 'Wallet top-up (demo — no card charged)');
    return { redirectUrl: null };
  },
  onWalletChange(cb) {
    return on('wallet', cb);
  },
  async getReferralSummary() {
    const ref = readStored<{ referrer: string } | null>(K.referral, null);
    return { code: loadProfile().referralCode, joined: 0, rewarded: 0, earned: 0, rewardAmount: REFERRAL_REWARD, referredByName: ref?.referrer ?? null };
  },
  async applyReferralCode(code) {
    const c = code.trim().toUpperCase();
    if (readStored(K.referral, null)) throw new Error('You’ve already used a referral code.');
    if (c === loadProfile().referralCode) throw new Error('You can’t use your own code.');
    // Demo: a couple of known friends' codes.
    const friends: Record<string, string> = { CHI4F2A91: 'Chidi', KEM7Q1B3X: 'Kemi' };
    if (!friends[c]) throw new Error(`That referral code doesn’t exist. In the demo, try CHI4F2A91.`);
    if (loadRides().some((r) => r.customerId === myCustomerId() && r.status === 'completed'))
      throw new Error('Referral codes are for new customers, before their first trip.');
    save(K.referral, { referrer: friends[c] });
    return friends[c];
  },
  async updateProfile(patch) {
    const { phoneVerified: _ignored, ...safe } = patch;
    const current = loadProfile();
    const next: Partial<Profile> = { ...readStored<Partial<Profile>>(K.profile, {}), ...safe };
    if (safe.phone !== undefined && safe.phone !== current.phone) next.phoneVerified = false;
    writeStored(K.profile, next);
    return loadProfile();
  },

  async listCars() {
    try {
      baseCars = await express.fetchCars();
      expressLive = true;
    } catch {
      baseCars = CARS_DATA;
      expressLive = false;
    }
    carCache = withCustomCars(baseCars);
    const overrides = readStored<Record<string, boolean>>(K.carAvailability, {});
    return { cars: carCache.filter((c) => overrides[c.id] !== false), live: expressLive };
  },
  async unavailableCarIds(w) {
    return [...busyCarIds(w)];
  },
  async bookedDays(carId, from, to) {
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (busyCarIds({ pickupDate: d, pickupTime: '12:00 AM', returnDate: addDays(d, 1), returnTime: '12:00 AM' }).has(carId)) days.push(d);
    }
    return days;
  },
  onFleetChange(cb) {
    return on('fleet', cb);
  },

  async listFavorites() {
    return readStored<string[]>(K.favorites, ['car-cadillac-escalade-2025', 'car-toyota-lc300']);
  },
  async setFavorite(carId, saved) {
    const list = readStored<string[]>(K.favorites, ['car-cadillac-escalade-2025', 'car-toyota-lc300']).filter((id) => id !== carId);
    writeStored(K.favorites, saved ? [...list, carId] : list);
  },

  async listMyBookings() {
    return signedIn() ? loadBookings() : [];
  },

  async createBooking(input) {
    const car = carCache.find((c) => c.id === input.carId) ?? CARS_DATA.find((c) => c.id === input.carId);
    if (!car) throw new Error('This vehicle is not currently available.');
    const v = myVerification();
    if (v.status !== 'pending' && v.status !== 'verified') throw new Error('Please verify your identity before booking.');
    if (v.licence.expiry && v.licence.expiry < input.returnDate) throw new Error('Your driving licence expires before the end of this trip.');
    if (busyCarIds(input).has(car.id)) throw new Error('Sorry — this car was just booked for those dates. Please pick other dates or another car.');

    const pkg = input.packageId ? (car.packages ?? []).find((p) => p.id === input.packageId && p.active) : null;
    if (input.packageId && !pkg) throw new Error('This package is no longer available.');
    if (pkg && input.promoCode) throw new Error('Promo codes can’t be used with package prices.');

    let booking: Booking;
    // The legacy Express API doesn't know about packages, so package bookings stay on the device.
    if (expressLive && !pkg) {
      booking = await express.createBooking({ ...input, extraServices: input.extraServiceIds.map((id) => ({ id })) });
      booking = { ...booking, paymentStatus: 'unpaid', depositAmount: depositFor(car), depositStatus: 'pending', depositCaptured: 0 };
    } else {
      await wait(500);
      // Loyalty perks: some add-ons are included free for repeat customers (rates themselves never drop).
      const { tier } = loyaltyFor(completedTrips(loadBookings()));
      const extras = INITIAL_EXTRA_SERVICES.filter((s) => input.extraServiceIds.includes(s.id)).map((s) => ({
        ...s,
        selected: true,
        pricePerDay: isFreePerk(tier, s.id) ? 0 : s.pricePerDay
      }));
      const quote = calculateQuote({ ...input, car, extras, pkg });
      if (quote.error) throw new Error(quote.error);
      requireVerifiedPhone();
      const promo = input.promoCode ? findPromo(input.promoCode, 'rentals') : null;
      const hubId = AVAILABLE_LOCATIONS.find((l) => l.name === input.pickupLocation)?.id ?? '';
      if (promo?.locationIds && !promo.locationIds.includes(hubId)) throw new Error('That promo code isn’t valid at this pick-up location.');
      const discount = promo ? promoDiscount(promo, quote.totalAmount) : 0;
      if (promo) usePromo(promo.code);
      booking = {
        id: `DEMO-${rid(5)}`,
        carId: car.id,
        car,
        pickupDate: input.pickupDate,
        returnDate: input.returnDate,
        pickupTime: input.pickupTime,
        returnTime: input.returnTime,
        pickupLocation: input.pickupLocation,
        returnLocation: input.returnLocation,
        durationUnit: input.durationUnit,
        durationValue: quote.durationValue,
        totalDays: quote.totalDays,
        basePrice: quote.basePrice,
        extraServices: extras,
        discount,
        taxAmount: quote.taxAmount,
        totalAmount: Math.max(0, quote.totalAmount - discount),
        status: 'upcoming',
        managementStatus: 'pending',
        paymentStatus: 'unpaid',
        driverInfo: input.driverInfo,
        paymentMethod: input.paymentMethod,
        createdAt: new Date().toISOString(),
        digitalPassCode: `PASS-${rid()}`,
        agreement: null,
        packageId: pkg?.id ?? null,
        packageName: pkg?.name ?? null,
        depositAmount: depositFor(car),
        depositStatus: 'pending',
        depositCaptured: 0,
        depositNote: null
      };
    }
    save(K.bookings, [booking, ...loadBookings().filter((b) => b.id !== booking.id)]);
    notify(null, booking);
    return booking;
  },

  async startPayment(bookingId) {
    await wait(900);
    const booking = updateBooking(bookingId, (b) => ({ ...b, paymentStatus: 'paid' }));
    return { redirectUrl: null, booking };
  },
  async verifyPayment() {
    /* payments are settled immediately on the device demo */
  },

  async refreshBooking(b) {
    if (!expressLive || b.id.startsWith('DEMO-') || !b.managementStatus || b.managementStatus === 'cancelled') return null;
    const status = await express.fetchBookingStatus(b.id, b.driverInfo.email);
    if (status === b.managementStatus) return null;
    return updateBooking(b.id, (x) => ({ ...x, managementStatus: status, status: express.clientStatusFor(status) }));
  },

  async cancelBooking(id) {
    return updateBooking(id, (b) => {
      if (!isOpenStatus(managementStatusOf(b)) || managementStatusOf(b) === 'active') throw new Error('This booking can no longer be cancelled.');
      return { ...b, status: 'cancelled', managementStatus: 'cancelled', paymentStatus: paymentOf(b) === 'paid' ? 'refunded' : paymentOf(b) };
    });
  },

  async extendBooking(id, amount) {
    const current = loadBookings().find((b) => b.id === id);
    if (!current) throw new Error('Booking not found.');
    if (current.packageId) throw new Error('Package bookings can’t be extended online — message us and we’ll arrange extra time.');
    const unit = current.durationUnit ?? 'day';
    const next = unit === 'day' ? { date: addDays(current.returnDate, amount), time: current.returnTime } : addHours(current.returnDate, current.returnTime, amount);
    const extension = { pickupDate: current.returnDate, pickupTime: current.returnTime, returnDate: next.date, returnTime: next.time };
    if (busyCarIds(extension, id).has(current.carId)) throw new Error('The car is booked straight after your trip, so it can’t be extended. Contact us for an alternative.');
    return updateBooking(id, (b) => {
      const quote = calculateQuote({ car: b.car, durationUnit: unit, pickupDate: b.pickupDate, pickupTime: b.pickupTime, returnDate: next.date, returnTime: next.time, extras: b.extraServices });
      return {
        ...b,
        returnDate: next.date,
        returnTime: next.time,
        durationValue: quote.durationValue,
        totalDays: quote.totalDays,
        basePrice: quote.basePrice,
        taxAmount: quote.taxAmount,
        totalAmount: Math.max(0, quote.totalAmount - b.discount)
      };
    });
  },

  async signAgreement(bookingId, input) {
    return updateBooking(bookingId, (b) => ({
      ...b,
      agreement: { version: input.version, signedName: input.signedName, signatureImage: input.signatureImage, signedAt: new Date().toISOString() }
    }));
  },
  onMyBookingsChange(cb) {
    return on('bookings', cb);
  },

  async listMessages() {
    const me = loadProfile().email.toLowerCase();
    return readStored<BookingMessage[]>(K.messages, []).filter((m) => m.customerId === me);
  },
  async sendMessage(body, bookingId = null) {
    const profile = loadProfile();
    return addMessage({ customerId: profile.email.toLowerCase(), bookingId, sender: 'customer', senderName: profile.fullName, body });
  },
  onMessages(cb) {
    return on('messages', cb);
  },

  async listReviews(carId) {
    return loadReviews().filter((r) => r.carId === carId && !r.hidden).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  async submitReview(bookingId, rating, comment) {
    const booking = loadBookings().find((b) => b.id === bookingId);
    if (!booking || managementStatusOf(booking) !== 'completed') throw new Error('You can review a car after your trip is completed.');
    if (loadReviews().some((r) => r.bookingId === bookingId)) throw new Error('You’ve already reviewed this trip.');
    const review: Review = {
      id: rid(8), carId: booking.carId, bookingId, rating: Math.min(5, Math.max(1, Math.round(rating))),
      comment: comment.trim(), authorName: `${booking.driverInfo.fullName.split(' ')[0]} ${booking.driverInfo.fullName.split(' ')[1]?.[0] ?? ''}.`.trim(),
      createdAt: new Date().toISOString(), hidden: false,
      followUp: rating <= 3 ? 'open' : 'none', staffReply: null, followUpNote: null
    };
    save(K.reviews, [review, ...loadReviews()]);
    // Service recovery: a low rating opens a follow-up for staff and a personal message to the customer.
    // The review is still published — low ratings are never hidden from other customers.
    if (rating <= 3) {
      addMessage({
        customerId: loadProfile().email.toLowerCase(),
        bookingId,
        sender: 'staff',
        senderName: 'Aurevon concierge',
        body: `We’re sorry your trip in the ${booking.car.name} wasn’t what you expected. A manager will contact you within one working day to put it right — feel free to reply here with any details.`
      });
      const outbox = readStored<OutboxMessage[]>(K.outbox, []);
      outbox.unshift({
        id: rid(10), bookingId, event: 'staff.review.low', channel: 'email', recipient: 'ops@aurevon.example',
        subject: `[Staff] ${rating}★ review on ${booking.car.name} — follow up`, status: 'sent', createdAt: new Date().toISOString()
      });
      save(K.outbox, outbox);
    }
    carCache = withCustomCars(baseCars);
    return review;
  },
  async getMyVerification() {
    return myVerification();
  },
  async uploadVerificationDoc(file) {
    return resizeImage(file, 1400);
  },
  async submitVerification(v) {
    const problems = verificationProblems(v);
    if (Object.keys(problems).length) throw new Error(Object.values(problems)[0]!);
    const me = loadProfile().email.toLowerCase();
    const all = loadVerifications();
    const prev = all[me];
    // Re-submitting resets only checks that weren't already approved.
    const checks = Object.fromEntries(
      (Object.keys(v.checks) as Array<keyof typeof v.checks>).map((k) => [
        k,
        prev?.checks[k]?.status === 'approved' && prev.status !== 'expired' ? prev.checks[k] : { status: 'pending' }
      ])
    ) as CustomerVerification['checks'];
    const next: CustomerVerification = { ...v, customerId: me, status: 'pending', checks, submittedAt: new Date().toISOString(), reviewedAt: null };
    save(K.verifications, { ...all, [me]: next });
    return next;
  },
  async verificationDocUrl(ref) {
    return ref;
  },
  async startDeposit(bookingId) {
    await wait(800);
    const booking = updateBooking(bookingId, (b) => ({ ...b, depositStatus: 'held' }));
    return { redirectUrl: null, booking };
  },

  async savePushSubscription() {
    /* device demo shows notifications locally; nothing to store */
  },

  async listRideClasses() {
    return DEFAULT_RIDE_CLASSES;
  },
  async listRideServices() {
    return DEFAULT_RIDE_SERVICES;
  },
  async listMyRides() {
    if (!signedIn()) return [];
    const me = myCustomerId();
    return loadRides().filter((r) => r.customerId === me).map((r) => ({ ...publicRide(r), driverPhone: null })).sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  },
  async requestRide(input) {
    if (!signedIn()) throw new Error('Please sign in to request a ride.');
    const cls = validateRideRequest(input);
    const me = myCustomerId();
    if (loadRides().filter((r) => r.customerId === me && r.status === 'requested').length >= 3)
      throw new Error('You already have 3 rides waiting for a driver. Cancel one or wait for a driver to accept.');
    const surge = demoSurge(input.scheduledAt);
    if (input.expectedSurge !== undefined && surge > input.expectedSurge)
      throw new Error(`Demand just went up: fares are now ×${surge}. Check the new price and request again.`);
    const promo = input.promoCode?.trim() ? findPromo(input.promoCode, 'rides') : null;
    if (promo?.customerId && promo.customerId !== me) throw new Error('That promo code belongs to another account.');
    if (promo?.oncePerCustomer && loadRides().some((r) => r.customerId === me && r.promoCode === promo.code && r.status !== 'cancelled'))
      throw new Error('You’ve already used this code.');
    const zone = resolveZone(input.zoneId, input.pickupLat, input.pickupLng);
    if (promo?.zoneIds && !promo.zoneIds.includes(zone?.id ?? '')) throw new Error('That promo code isn’t valid in this area.');
    requireVerifiedPhone();
    const rate = rideRateFor(cls, zone, loadZoneFares());
    await wait(500);
    const at = input.scheduledAt ?? new Date().toISOString();
    const pre = quoteRide(cls, input.hours, surge, 0, rate);
    const q = quoteRide(cls, input.hours, surge, promo ? promoDiscount(promo, pre.subtotal) : 0, rate);
    if (promo) usePromo(promo.code);
    const ride: LocalRide = {
      id: `RD-${rid(8)}`, customerId: me, driverId: null, rideClassId: cls.id, rideClassName: cls.name,
      serviceId: input.serviceId ?? null, serviceName: DEFAULT_RIDE_SERVICES.find((s) => s.id === input.serviceId)?.name ?? null,
      pickupAddress: input.pickupAddress.trim(), dropoffAddress: input.dropoffAddress.trim(), scheduledAt: at,
      endsAt: new Date(Date.parse(at) + input.hours * 3600000).toISOString(), isAsap: !input.scheduledAt, hours: input.hours,
      passengers: input.passengers, notes: input.notes.trim(), unitPrice: q.unitPrice, taxAmount: q.tax, totalAmount: q.total,
      status: 'requested', paymentStatus: 'unpaid', customerName: input.contact.fullName.trim(), customerPhone: input.contact.phone.trim(),
      customerEmail: input.contact.email.trim() || loadProfile().email, driverName: null, driverPhone: null, cancelledBy: null,
      cancelReason: null, acceptedAt: null, startedAt: null, completedAt: null, createdAt: new Date().toISOString(), rejectedBy: [],
      driverVehicle: null, surgeMultiplier: surge, baseAmount: q.base, promoCode: promo?.code ?? null, discount: q.discount,
      paymentMethod: null, paidAt: null, zoneId: zone?.id ?? null, zoneName: zone?.name ?? null, pickupLat: input.pickupLat ?? null,
      pickupLng: input.pickupLng ?? null, pickupFee: q.pickupFee, tollAmount: 0, tolls: [], bookedVia: 'app', stops: []
    };
    save(K.rides, [ride, ...loadRides()]);
    notifyRide(null, ride, 'customer');
    return publicRide(ride);
  },
  async cancelRide(id, reason = '') {
    const by = loadRides().find((r) => r.id === id)?.customerId === myCustomerId() ? 'customer' : 'staff';
    return updateRide(id, by, (r) => {
      if (!(r.status === 'requested' || r.status === 'accepted' || (by === 'staff' && r.status === 'in_progress'))) throw new Error('This ride can no longer be cancelled.');
      if (r.paymentStatus === 'paid' && r.paymentMethod === 'Wallet') walletPost(r.totalAmount, 'refund', `Refund for ride ${r.id}`, r.id, `refund:${r.id}`);
      return { ...r, status: 'cancelled', cancelledBy: by, cancelReason: reason.trim() || null, paymentStatus: r.paymentStatus === 'paid' ? 'refunded' : r.paymentStatus };
    });
  },
  async rescheduleRide(id, scheduledAt) {
    checkScheduleTime(scheduledAt);
    return updateRide(id, 'customer', (r) => {
      if (r.status !== 'requested' && r.status !== 'accepted') throw new Error('Only rides that haven’t started can be rescheduled.');
      return {
        ...r, scheduledAt, endsAt: new Date(Date.parse(scheduledAt) + r.hours * 3600000).toISOString(), isAsap: false,
        status: 'requested', driverId: null, driverName: null, driverPhone: null, acceptedAt: null, rejectedBy: []
      };
    });
  },
  onMyRidesChange(cb) {
    return on('rides', cb);
  },
  async currentSurge(at) {
    return demoSurge(at);
  },
  async previewRidePromo(code, subtotal, zoneId = null) {
    const promo = findPromo(code, 'rides');
    if (promo.zoneIds && !promo.zoneIds.includes(zoneId ?? '')) throw new Error('That promo code isn’t valid in this area.');
    return promoDiscount(promo, subtotal);
  },
  async addRideStop(rideId, address, lat = null, lng = null) {
    const r = loadRides().find((x) => x.id === rideId);
    if (!r || r.customerId !== myCustomerId()) throw new Error('Ride not found.');
    if (!['requested', 'accepted', 'in_progress'].includes(r.status)) throw new Error('Stops can be added until the ride ends.');
    if (address.trim().length < 3) throw new Error('Enter the stop’s address.');
    if (r.stops.length >= 5) throw new Error('A ride can have up to 5 stops.');
    const ride = updateRide(rideId, 'customer', (x) => ({
      ...x, stops: [...x.stops, { address: address.trim(), lat, lng, status: 'pending', addedAt: new Date().toISOString(), addedDuringRide: x.status !== 'requested' }]
    }));
    if (r.status !== 'requested') addRideOutbox(rideId, 'ride.stop_added', 'push', ME_DRIVER.fullName, `New stop on ride ${rideId}`);
    return { ...ride, driverPhone: null };
  },
  async removeRideStop(rideId, index) {
    return { ...updateRide(rideId, 'customer', (x) => {
      if (!['requested', 'accepted', 'in_progress'].includes(x.status)) throw new Error('This ride has ended.');
      if (!x.stops[index]) throw new Error('Stop not found.');
      if (x.stops[index].status !== 'pending') throw new Error('That stop has already been made.');
      return { ...x, stops: x.stops.filter((_, i) => i !== index) };
    }), driverPhone: null };
  },
  async callOtherParty(rideId) {
    const r = loadRides().find((x) => x.id === rideId);
    if (!r) throw new Error('Ride not found.');
    if (!['accepted', 'in_progress'].includes(r.status)) throw new Error('Calls are available during the ride.');
    if (loadSettings().call_masking === 'on') {
      await wait(600);
      return { mode: 'masked' };
    }
    const asDriver = r.driverId === ME_DRIVER.id && r.customerId !== myCustomerId();
    const phone = asDriver ? r.customerPhone : r.driverPhone;
    if (!phone) throw new Error('There’s no number to call yet.');
    return { mode: 'direct', phone };
  },
  async demandHeatmap(hours) {
    if (!(hours >= 1 && hours <= 168)) throw new Error('Choose 1 to 168 hours.');
    const since = Date.now() - hours * 3600000;
    const zones = loadZones();
    const cells = new Map<string, HeatCell>();
    const add = (lat: number, lng: number, n: number, waiting: number) => {
      const k = `${roundCell(lat).toFixed(2)},${roundCell(lng).toFixed(2)}`;
      const c = cells.get(k) ?? { lat: roundCell(lat), lng: roundCell(lng), requests: 0, waiting: 0 };
      c.requests += n;
      c.waiting += waiting;
      cells.set(k, c);
    };
    for (const r of loadRides()) {
      if (Date.parse(r.createdAt) < since) continue;
      const z = zones.find((x) => x.id === r.zoneId);
      const lat = r.pickupLat ?? z?.centerLat;
      const lng = r.pickupLng ?? z?.centerLng;
      if (lat != null && lng != null) add(lat, lng, 1, r.status === 'requested' ? 1 : 0);
    }
    for (const [lat, lng, n] of DEMO_DEMAND) add(lat, lng, Math.max(1, Math.round((n * hours) / 4)), 0);
    return [...cells.values()];
  },
  async payRideWithWallet(id) {
    const r = loadRides().find((x) => x.id === id);
    if (!r || r.customerId !== myCustomerId()) throw new Error('Ride not found.');
    if (r.status === 'cancelled') throw new Error('This ride was cancelled.');
    if (r.paymentStatus === 'paid') throw new Error('This ride is already paid.');
    walletPost(-r.totalAmount, 'ride_payment', `Ride ${r.id}`, r.id, `ride:${r.id}`);
    const paid = updateRide(id, 'customer', (x) => ({ ...x, paymentStatus: 'paid', paymentMethod: 'Wallet', paidAt: new Date().toISOString() }));
    addRideOutbox(id, 'ride.paid', 'email', r.customerEmail, `Payment received for ride ${id}`);
    return paid;
  },
  async rateRide(id, rating, comment, tags) {
    const r = loadRides().find((x) => x.id === id);
    if (!r || r.customerId !== myCustomerId()) throw new Error('Ride not found.');
    if (r.status !== 'completed') throw new Error('You can rate a ride once it’s completed.');
    if (!(rating >= 1 && rating <= 5)) throw new Error('Choose 1 to 5 stars.');
    const all = readStored<Array<RideRating & { driverId: string }>>(K.ratings, []);
    if (all.some((x) => x.rideId === id)) throw new Error('You’ve already rated this ride.');
    const v = { rideId: id, driverId: r.driverId ?? '', rating: Math.round(rating), comment: comment.trim(), tags: tags.slice(0, 6), createdAt: new Date().toISOString() };
    save(K.ratings, [v, ...all]);
    if (rating <= 3) addRideOutbox(id, 'staff.ride.low_rating', 'email', 'ops@aurevon.example', `[Staff] ${rating}★ rating for ride ${id}`);
    const { driverId: _d, ...out } = v;
    return out;
  },
  async getRideRating(id) {
    const v = readStored<Array<RideRating & { driverId: string }>>(K.ratings, []).find((x) => x.rideId === id);
    if (!v) return null;
    const { driverId: _d, ...out } = v;
    return out;
  },
  async latestRidePosition(id) {
    return readStored<Record<string, RidePosition[]>>(K.positions, {})[id]?.[0] ?? null;
  },
  onRidePosition(_id, cb) {
    return on('positions', cb);
  },
  async shareRide(id) {
    let token = '';
    updateRide(id, 'customer', (r) => {
      if (!['requested', 'accepted', 'in_progress'].includes(r.status)) throw new Error('Only an upcoming or ongoing ride can be shared.');
      token = r.shareToken ?? crypto.randomUUID();
      return { ...r, shareToken: token };
    });
    return token;
  },
  async getTrackedRide(token) {
    const r = loadRides().find((x) => x.shareToken === token);
    if (!r || r.status === 'cancelled' || (r.status === 'completed' && Date.parse(r.completedAt ?? '') < Date.now() - 3600000)) return { expired: true };
    return {
      expired: false, id: r.id, status: r.status, rideClassName: r.rideClassName, pickupAddress: r.pickupAddress, dropoffAddress: r.dropoffAddress,
      scheduledAt: r.scheduledAt, isAsap: r.isAsap, passengerFirstName: r.customerName.split(' ')[0], driverFirstName: r.driverName?.split(' ')[0] ?? null,
      driverVehicle: r.driverVehicle, startedAt: r.startedAt, completedAt: r.completedAt,
      position: r.status === 'accepted' || r.status === 'in_progress' ? readStored<Record<string, RidePosition[]>>(K.positions, {})[r.id]?.[0] ?? null : null
    };
  },
  async listRideMessages(rideId) {
    return readStored<RideChatMessage[]>(K.rideMessages, []).filter((m) => m.rideId === rideId);
  },
  /** In the demo one person plays both sides: the sender is whoever owns the screen it came from. */
  async sendRideMessage(rideId, body, as?: 'customer' | 'driver') {
    const r = loadRides().find((x) => x.id === rideId);
    if (!r) throw new Error('Ride not found.');
    if (!(r.status === 'accepted' || r.status === 'in_progress') || !r.driverId) throw new Error('Chat opens when a driver accepts the ride and closes when it ends.');
    if (!body.trim()) throw new Error('Type a message.');
    const m: RideChatMessage = { id: rid(10), rideId, sender: as ?? (r.customerId === myCustomerId() ? 'customer' : 'driver'), body: body.trim().slice(0, 1000), createdAt: new Date().toISOString() };
    save(K.rideMessages, [...readStored<RideChatMessage[]>(K.rideMessages, []), m].slice(-500));
    return m;
  },
  onRideMessages(_rideId, cb) {
    return on('chat', cb);
  },
  async listZones() {
    return { zones: loadZones().filter((z) => z.active), fares: loadZoneFares() };
  },
  async listTollGates() {
    return loadTolls().filter((t) => t.active);
  },
  async raiseSos(input) {
    const me = loadProfile();
    const ride = input.rideId ? loadRides().find((r) => r.id === input.rideId) : undefined;
    if (input.rideId && !ride) throw new Error('Ride not found.');
    const all = readStored<SosAlert[]>(K.sos, []);
    const recent = all.find((a) => a.status === 'open' && Date.now() - Date.parse(a.createdAt) < 120000);
    if (recent) {
      const updated = { ...recent, lat: input.lat ?? recent.lat, lng: input.lng ?? recent.lng, message: input.message?.trim() || recent.message };
      save(K.sos, all.map((a) => (a.id === recent.id ? updated : a)));
      return updated;
    }
    const a: SosAlert = {
      id: rid(8), userId: me.id, userName: me.fullName, userPhone: me.phone, role: input.as ?? (ride && ride.customerId !== myCustomerId() ? 'driver' : 'customer'),
      rideId: input.rideId ?? null, bookingId: input.bookingId ?? null, lat: input.lat ?? null, lng: input.lng ?? null,
      message: input.message?.trim() ?? '', status: 'open', createdAt: new Date().toISOString(), resolvedAt: null, resolutionNote: null
    };
    save(K.sos, [a, ...all]);
    addRideOutbox(a.rideId ?? a.bookingId ?? '', 'staff.sos', 'email', 'ops@aurevon.example', `[SOS] ${a.role} emergency — ${a.userName}`);
    addRideOutbox(a.rideId ?? a.bookingId ?? '', 'staff.sos', 'sms', '+234 800 000 0999', `[SOS] ${a.role} emergency — ${a.userName}`);
    return a;
  },

  driver: {
    async listOpenRequests() {
      return loadRides()
        .filter((r) => r.status === 'requested' && Date.parse(r.endsAt) > Date.now() && !r.rejectedBy?.includes(ME_DRIVER.id))
        .map((r) => ({ ...publicRide(r), customerName: r.customerName.split(' ')[0], customerPhone: '', customerEmail: '' }))
        .sort((a, b) => Number(b.isAsap) - Number(a.isAsap) || a.scheduledAt.localeCompare(b.scheduledAt));
    },
    async listMyRides() {
      return loadRides().filter((r) => r.driverId === ME_DRIVER.id)
        .map((r) => ({ ...publicRide(r), ...(r.customerId === myCustomerId() ? {} : { customerPhone: '', customerEmail: '' }) }))
        .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
    },
    async setOnline(online) {
      if (online && !driverDocsOk(ME_DRIVER.id)) throw new Error('Your documents must be approved before you can go online. Upload them under Driver → Documents.');
      if (online && loadDeactivated()[ME_DRIVER.id]) throw new Error('This driver account is deactivated.');
      save(K.driverOnline, online);
      return { ...loadProfile(), driverOnline: online };
    },
    async acceptRide(id) {
      if (!driverOnline()) throw new Error('Go online to accept rides.');
      return updateRide(id, 'driver', (r) => {
        if (r.status !== 'requested') throw new Error('This ride was just taken by another driver or cancelled.');
        if (r.rejectedBy?.includes(ME_DRIVER.id)) throw new Error('You declined this ride.');
        if (!driverIsFree(ME_DRIVER.id, r)) throw new Error('You already have a ride at that time.');
        return { ...r, status: 'accepted', driverId: ME_DRIVER.id, driverName: ME_DRIVER.fullName, driverPhone: ME_DRIVER.phone, driverVehicle: demoVehicle(), acceptedAt: new Date().toISOString() };
      });
    },
    async rejectRide(id) {
      updateRide(id, 'driver', (r) => {
        const rejectedBy = [...new Set([...(r.rejectedBy ?? []), ME_DRIVER.id])];
        if (r.status === 'accepted' && r.driverId === ME_DRIVER.id) {
          return { ...r, status: 'requested', driverId: null, driverName: null, driverPhone: null, acceptedAt: null, rejectedBy };
        }
        if (r.status !== 'requested') throw new Error('This ride can’t be declined now.');
        return { ...r, rejectedBy };
      });
    },
    async startRide(id) {
      return updateRide(id, 'driver', (r) => {
        if (r.status !== 'accepted') throw new Error('Only an accepted ride can be started.');
        if (Date.now() < Date.parse(r.scheduledAt) - 2 * 3600000) throw new Error('You can start this ride from 2 hours before pick-up.');
        return { ...r, status: 'in_progress', startedAt: new Date().toISOString() };
      });
    },
    async completeRide(id) {
      const ride = updateRide(id, 'driver', (r) => {
        if (r.status !== 'in_progress') throw new Error('Start the ride before completing it.');
        return { ...r, status: 'completed', completedAt: new Date().toISOString() };
      });
      // First completed trip of a referred customer: both sides get the reward (the friend is simulated).
      const ref = readStored<{ referrer: string; rewarded?: boolean } | null>(K.referral, null);
      if (ride.customerId === myCustomerId() && ref && !ref.rewarded) {
        walletPost(REFERRAL_REWARD, 'referral', 'Welcome reward for joining with a referral code', null, 'referral:referred');
        save(K.referral, { ...ref, rewarded: true });
      }
      return ride;
    },
    async postPosition(rideId, pos) {
      const r = loadRides().find((x) => x.id === rideId);
      if (!r || r.driverId !== ME_DRIVER.id) throw new Error('Ride not found.');
      if (r.status !== 'accepted' && r.status !== 'in_progress') throw new Error('Location is only shared during a ride.');
      const all = readStored<Record<string, RidePosition[]>>(K.positions, {});
      const list = all[rideId] ?? [];
      if (list[0] && Date.now() - Date.parse(list[0].recordedAt) < 4000) return;
      all[rideId] = [{ lat: pos.lat, lng: pos.lng, heading: pos.heading ?? null, speedKmh: pos.speedKmh ?? null, recordedAt: new Date().toISOString() }, ...list].slice(0, 50);
      save(K.positions, all);
    },
    async listDocuments() {
      return loadDriverDocs()[ME_DRIVER.id] ?? [];
    },
    async submitDocument(kind, file, number, expiry) {
      if (expiry && expiry < new Date().toISOString().slice(0, 10)) throw new Error('This document has expired.');
      const docRef = file.type === 'application/pdf' ? `data:application/pdf;name=${kind}` : await resizeImage(file, 1400);
      const doc: DriverDocument = { kind, docRef, number: number.trim().slice(0, 40), expiry, status: 'pending', reason: null, submittedAt: new Date().toISOString(), reviewedAt: null };
      const all = loadDriverDocs();
      save(K.driverDocs, { ...all, [ME_DRIVER.id]: [...(all[ME_DRIVER.id] ?? []).filter((d) => d.kind !== kind), doc] });
      return doc;
    },
    async addToll(rideId, gateId) {
      return demoAddToll(rideId, gateId, 'driver');
    },
    async setStopStatus(rideId, index, status) {
      return updateRide(rideId, 'driver', (r) => {
        if (r.status !== 'in_progress') throw new Error('Start the ride first.');
        if (!r.stops[index]) throw new Error('Stop not found.');
        return { ...r, stops: r.stops.map((st, i) => (i === index ? { ...st, status, at: new Date().toISOString() } : st)) };
      });
    },
    async updateLocation(lat, lng, heading) {
      if (!driverOnline()) return;
      const all = readStored<Record<string, DriverLocation>>(K.driverLocations, {});
      const prev = all[ME_DRIVER.id];
      if (prev && Date.now() - Date.parse(prev.updatedAt) < 8000) return;
      save(K.driverLocations, { ...all, [ME_DRIVER.id]: { driverId: ME_DRIVER.id, lat, lng, heading, updatedAt: new Date().toISOString() } });
    },
    async listMyRatings() {
      return readStored<Array<RideRating & { driverId: string }>>(K.ratings, []).filter((r) => r.driverId === ME_DRIVER.id);
    },
    onChange(cb) {
      return on('rides', cb);
    }
  },

  admin: {
    async listBookings() {
      return loadBookings();
    },
    async setBookingStatus(id, status) {
      return updateBooking(id, (b) => {
        const from = managementStatusOf(b);
        if (!TRANSITIONS[from].includes(status)) throw new Error(`Can’t change a ${from} booking to ${status}.`);
        if (status === 'confirmed' && busyCarIds(b, b.id).has(b.carId)) throw new Error('The car isn’t available for this booking’s dates.');
        if (status === 'confirmed' && verificationOf(b.driverInfo.email.toLowerCase()).status !== 'verified')
          throw new Error('The customer must be verified before this booking can be confirmed (Verification tab).');
        if (status === 'active' && !['held', 'none'].includes(depositOf(b))) throw new Error('The security deposit must be held before the trip can start.');
        if (status === 'active' && !b.agreement) throw new Error('The customer must sign the rental agreement before the trip can start.');
        if (status === 'active' && paymentOf(b) !== 'paid') throw new Error('Payment must be received before the trip can start.');
        return {
          ...b,
          managementStatus: status,
          status: express.clientStatusFor(status),
          paymentStatus: status === 'cancelled' && paymentOf(b) === 'paid' ? 'refunded' : paymentOf(b)
        };
      });
    },
    async markPaid(id) {
      return updateBooking(id, (b) => ({ ...b, paymentStatus: 'paid' }));
    },
    async listCars() {
      const overrides = readStored<Record<string, boolean>>(K.carAvailability, {});
      return carCache.map((c) => ({ ...c, isAvailable: overrides[c.id] ?? c.isAvailable }));
    },
    async setCarAvailability(carId, available) {
      save(K.carAvailability, { ...readStored<Record<string, boolean>>(K.carAvailability, {}), [carId]: available });
    },
    async listBlocks() {
      return readStored<CarBlock[]>(K.blocks, []);
    },
    async addBlock(block) {
      if (!(wallMinutes(block.endsAt) > wallMinutes(block.startsAt))) throw new Error('The block must end after it starts.');
      const created = { ...block, id: rid(8) };
      save(K.blocks, [...readStored<CarBlock[]>(K.blocks, []), created]);
      return created;
    },
    async removeBlock(id) {
      save(K.blocks, readStored<CarBlock[]>(K.blocks, []).filter((b) => b.id !== id));
    },
    async listCustomers() {
      const notes = readStored<Record<string, Partial<Customer>>>(K.customers, {});
      const roles = readStored<Record<string, Role>>(K.roles, {});
      const profile = loadProfile();
      const byEmail = new Map<string, Customer>();
      const deactivated = loadDeactivated();
      const add = (c: Customer) =>
        byEmail.set(c.email.toLowerCase(), {
          ...c, ...notes[c.email.toLowerCase()], role: roles[c.email.toLowerCase()] ?? c.role,
          deactivated: Boolean(deactivated[c.id]), deactivationReason: deactivated[c.id] ?? null
        });
      add({
        id: profile.email.toLowerCase(), fullName: profile.fullName, email: profile.email, phone: profile.phone,
        licenseNumber: profile.licenseNumber, licenseExpiry: profile.licenseExpiry, licenseVerified: profile.licenseVerified,
        smsOptIn: profile.smsOptIn, notes: '', blocked: false, role: 'customer', createdAt: '2024-03-01T00:00:00Z', deactivated: false, deactivationReason: null
      });
      // Demo team and drivers (the signed-in demo user is the admin).
      add({ id: 'bisi@aurevon.example', fullName: 'Bisi Ops', email: 'bisi@aurevon.example', phone: '+2348030000101', licenseNumber: '', licenseExpiry: '', licenseVerified: false, smsOptIn: true, notes: '', blocked: false, role: 'staff', createdAt: '2025-01-10T00:00:00Z', deactivated: false, deactivationReason: null });
      for (const d of DEMO_DRIVERS) {
        add({ id: d.id, fullName: d.fullName, email: d.email, phone: d.phone, licenseNumber: '', licenseExpiry: '', licenseVerified: true, smsOptIn: true, notes: '', blocked: false, role: 'driver', createdAt: '2025-06-01T00:00:00Z', deactivated: false, deactivationReason: null });
      }
      for (const b of loadBookings()) {
        const email = b.driverInfo.email.toLowerCase();
        if (byEmail.has(email)) continue;
        add({
          id: email, fullName: b.driverInfo.fullName, email: b.driverInfo.email, phone: b.driverInfo.phone,
          licenseNumber: b.driverInfo.licenseNumber, licenseExpiry: '', licenseVerified: false, smsOptIn: true,
          notes: '', blocked: false, role: 'customer', createdAt: b.createdAt, deactivated: false, deactivationReason: null
        });
      }
      return [...byEmail.values()];
    },
    async updateCustomer(id, patch) {
      const { role, ...rest } = patch;
      if (role) save(K.roles, { ...readStored<Record<string, Role>>(K.roles, {}), [id]: role });
      const notes = readStored<Record<string, Partial<Customer>>>(K.customers, {});
      notes[id] = { ...notes[id], ...rest };
      save(K.customers, notes);
      const updated = (await localBackend.admin.listCustomers()).find((c) => c.id === id);
      if (!updated) throw new Error('Customer not found.');
      return updated;
    },
    async listOutbox() {
      return readStored<OutboxMessage[]>(K.outbox, []);
    },
    async listAllMessages() {
      return readStored<BookingMessage[]>(K.messages, []);
    },
    async replyMessage(customerId, body, bookingId = null) {
      return addMessage({ customerId, bookingId, sender: 'staff', senderName: 'Aurevon concierge', body });
    },
    async saveCar(input) {
      const existing = input.id ? carCache.find((c) => c.id === input.id) : undefined;
      const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const id = input.id ?? `car-${slug || rid(6).toLowerCase()}`;
      if (!input.id && carCache.some((c) => c.id === id)) throw new Error('A car with that name already exists.');
      const car: Car = { rating: 5, reviewCount: 0, hostRating: 5, ...existing, ...input, id };
      save(K.customCars, { ...readStored<Record<string, Car>>(K.customCars, {}), [id]: car });
      carCache = withCustomCars(baseCars);
      return car;
    },
    async uploadCarImage(file) {
      return resizeImage(file);
    },
    async listReviews() {
      return loadReviews();
    },
    async setReviewHidden(id, hidden) {
      save(K.reviews, loadReviews().map((r) => (r.id === id ? { ...r, hidden } : r)));
    },
    async listVerifications() {
      const customers = await localBackend.admin.listCustomers();
      const all = loadVerifications();
      return customers.map((c) => ({ ...(all[c.id] ?? emptyVerification(c.id)), customerName: c.fullName, customerEmail: c.email }));
    },
    async reviewVerification(customerId, checks, note) {
      const all = loadVerifications();
      const v = all[customerId];
      if (!v || !v.submittedAt) throw new Error('This customer hasn’t submitted verification yet.');
      const allApproved = Object.values(checks).every((c) => c.status === 'approved');
      if (allApproved && ageOn(v.dateOfBirth) < MIN_DRIVER_AGE) throw new Error(`The driver is under ${MIN_DRIVER_AGE} — verification can’t be approved.`);
      if (allApproved && v.licence.expiry <= new Date().toISOString().slice(0, 10)) throw new Error('The driving licence has expired.');
      const next: CustomerVerification = {
        ...v,
        checks: Object.fromEntries(Object.entries(checks).map(([k, c]) => [k, { status: c.status, reason: c.reason ?? null }])) as CustomerVerification['checks'],
        status: allApproved ? 'verified' : Object.values(checks).some((c) => c.status === 'rejected') ? 'rejected' : 'pending',
        reviewedAt: new Date().toISOString(),
        reviewerNote: note || null
      };
      save(K.verifications, { ...all, [customerId]: next });
      if (next.status === 'verified' || next.status === 'rejected') {
        const outbox = readStored<OutboxMessage[]>(K.outbox, []);
        outbox.unshift({
          id: rid(10), bookingId: null, event: `verification.${next.status === 'verified' ? 'approved' : 'rejected'}`, channel: 'email',
          recipient: customerId, subject: next.status === 'verified' ? 'You’re verified — ready to drive' : 'We need a little more information to verify you',
          status: 'sent', createdAt: new Date().toISOString()
        });
        save(K.outbox, outbox);
      }
      if (allApproved) {
        const notes = readStored<Record<string, Partial<Customer>>>(K.customers, {});
        save(K.customers, { ...notes, [customerId]: { ...notes[customerId], licenseVerified: true } });
      }
      return next;
    },
    async settleDeposit(bookingId, captured, note) {
      return updateBooking(bookingId, (b) => {
        const amount = b.depositAmount ?? 0;
        if (depositOf(b) !== 'held') throw new Error('Only a held deposit can be released.');
        if (managementStatusOf(b) === 'active') throw new Error('Complete the trip before releasing the deposit.');
        if (captured < 0 || captured > amount) throw new Error('The amount kept must be between ₦0 and the deposit.');
        if (captured > 0 && note.trim().length < 5) throw new Error('Give the reason for keeping part of the deposit.');
        return { ...b, depositStatus: captured > 0 ? 'captured' : 'released', depositCaptured: captured, depositNote: note.trim() || null };
      });
    },
    async listRides() {
      return loadRides().map(publicRide).sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
    },
    async listDrivers() {
      return demoDrivers();
    },
    async assignRide(id, driverId) {
      const driver = DEMO_DRIVERS.find((d) => d.id === driverId);
      if (!driver) throw new Error('Choose a driver account.');
      return updateRide(id, 'staff', (r) => {
        if (r.status !== 'requested' && r.status !== 'accepted') throw new Error('Only rides that haven’t started can be assigned.');
        if (!driverIsFree(driver.id, r)) throw new Error('That driver already has a ride at that time.');
        return {
          ...r, status: 'accepted', driverId: driver.id, driverName: driver.fullName, driverPhone: driver.phone,
          driverVehicle: driver.id === ME_DRIVER.id ? demoVehicle() : 'Silver Mercedes-Benz V-Class · LAG-913PE', acceptedAt: new Date().toISOString()
        };
      });
    },
    async markRidePaid(id) {
      return updateRide(id, 'staff', (r) => ({ ...r, paymentStatus: 'paid', paymentMethod: r.paymentMethod ?? 'Cash / transfer', paidAt: new Date().toISOString() }));
    },
    async listRideRatings() {
      return readStored<Array<RideRating & { driverId: string }>>(K.ratings, []).map(({ driverId: _d, ...r }) => r);
    },
    async getSurgeSetting() {
      return readStored<SurgeSetting>(K.surge, 'auto');
    },
    async setSurgeSetting(value) {
      if (value !== 'auto' && !(Number(value) >= 1 && Number(value) <= 3)) throw new Error('Surge must be auto, or a multiplier from 1 to 3.');
      save(K.surge, value);
    },
    async listPromoCodes() {
      return loadPromos();
    },
    async savePromoCode(p) {
      const code = p.code.trim().toUpperCase();
      if (!/^[A-Z0-9]{3,20}$/.test(code)) throw new Error('Codes are 3–20 letters or numbers.');
      if (!(p.value > 0) || (p.kind === 'percent' && p.value > 100)) throw new Error(p.kind === 'percent' ? 'Enter a percentage from 1 to 100.' : 'Enter an amount above ₦0.');
      const list = loadPromos();
      const existing = list.find((x) => x.code === code);
      const saved: PromoCode = {
        ...p, code, uses: existing?.uses ?? 0, customerId: p.customerId ?? null, oncePerCustomer: Boolean(p.oncePerCustomer),
        zoneIds: p.zoneIds?.length ? p.zoneIds : null, locationIds: p.locationIds?.length ? p.locationIds : null
      };
      save(K.promos, existing ? list.map((x) => (x.code === code ? saved : x)) : [saved, ...list]);
      return saved;
    },
    async listSosAlerts() {
      return readStored<SosAlert[]>(K.sos, []);
    },
    async setUserActive(id, active, reason) {
      if (id === myCustomerId() || id === 'local-user') throw new Error('You can’t deactivate your own account.');
      if (!active && reason.trim().length < 5) throw new Error('Give a reason for deactivating the account.');
      const all = loadDeactivated();
      if (active) delete all[id];
      else all[id] = reason.trim();
      save(K.deactivated, { ...all });
      if (!active && id === ME_DRIVER.id) save(K.driverOnline, false);
    },
    async setUserRole(id, role) {
      if (id === myCustomerId() || id === 'local-user') throw new Error('You can’t change your own role.');
      save(K.roles, { ...readStored<Record<string, Role>>(K.roles, {}), [id]: role });
    },
    async listDriverDetails() {
      const docs = loadDriverDocs();
      const locs = readStored<Record<string, DriverLocation>>(K.driverLocations, {});
      const deactivated = loadDeactivated();
      const ratings = readStored<Array<RideRating & { driverId: string }>>(K.ratings, []);
      return demoDrivers().map((d) => {
        const mine = ratings.filter((r) => r.driverId === d.id);
        return {
          ...d, vehicle: d.id === ME_DRIVER.id ? demoVehicle() : 'Silver Mercedes-Benz V-Class · LAG-913PE',
          ratingAvg: mine.length ? Math.round((mine.reduce((a, r) => a + r.rating, 0) / mine.length) * 100) / 100 : null, ratingCount: mine.length,
          deactivated: Boolean(deactivated[d.id]), documents: docs[d.id] ?? [],
          location: locs[d.id] ?? (d.id === 'local-driver-2' ? { driverId: d.id, lat: 6.4335, lng: 3.4245, heading: null, updatedAt: new Date(Date.now() - 3 * 3600000).toISOString() } : null)
        };
      });
    },
    async reviewDriverDocument(driverId, kind, status, reason) {
      if (status === 'rejected' && reason.trim().length < 5) throw new Error('Give the driver a reason.');
      const all = loadDriverDocs();
      const list = all[driverId] ?? [];
      if (!list.some((d) => d.kind === kind)) throw new Error('Document not found.');
      save(K.driverDocs, { ...all, [driverId]: list.map((d) => (d.kind === kind ? { ...d, status, reason: status === 'rejected' ? reason.trim() : null, reviewedAt: new Date().toISOString() } : d)) });
      const driver = DEMO_DRIVERS.find((d) => d.id === driverId);
      if (driver) addRideOutbox('', `driver.document.${status}`, 'email', driver.email, `${status === 'approved' ? 'Document approved' : 'Document needs attention'}: ${kind.replace('_', ' ')}`);
    },
    async listDriverLocations() {
      return Object.values(readStored<Record<string, DriverLocation>>(K.driverLocations, {}));
    },
    async listActiveRidePositions() {
      const all = readStored<Record<string, RidePosition[]>>(K.positions, {});
      const out: Record<string, RidePosition> = {};
      for (const r of loadRides()) if ((r.status === 'accepted' || r.status === 'in_progress') && all[r.id]?.[0]) out[r.id] = all[r.id][0];
      return out;
    },
    async createRide(input) {
      const { cls, service } = serviceVehicle(input.serviceId, input.rideClassId);
      if (!(input.hours >= 1 && input.hours <= MAX_RIDE_HOURS)) throw new Error('Book 1 to 12 hours.');
      if (!(input.passengers >= 1 && input.passengers <= cls.seats)) throw new Error(`The ${cls.name} seats up to ${cls.seats} passengers.`);
      if (input.pickupAddress.trim().length < 3 || input.dropoffAddress.trim().length < 3) throw new Error('Enter the pick-up and drop-off.');
      const customer = input.customerId ? (await localBackend.admin.listCustomers()).find((c) => c.id === input.customerId) : undefined;
      const name = input.contact.fullName.trim() || customer?.fullName || '';
      const phone = input.contact.phone.trim() || customer?.phone || '';
      if (name.length < 2) throw new Error('Enter the passenger’s name.');
      if (!/^\+?[0-9 ()-]{7,20}$/.test(phone)) throw new Error('Enter the passenger’s phone number.');
      if (input.scheduledAt && Date.parse(input.scheduledAt) < Date.now() - 600000) throw new Error('Choose a pick-up time from now on.');
      const zone = resolveZone(input.zoneId);
      const rate = rideRateFor(cls, zone, loadZoneFares());
      const q = quoteRide(cls, input.hours, 1, 0, rate);
      const at = input.scheduledAt ?? new Date().toISOString();
      const ride: LocalRide = {
        id: `RD-${rid(8)}`, customerId: input.customerId ?? '', driverId: null, rideClassId: cls.id, rideClassName: cls.name,
        serviceId: service?.id ?? null, serviceName: service?.name ?? null,
        pickupAddress: input.pickupAddress.trim(), dropoffAddress: input.dropoffAddress.trim(), scheduledAt: at,
        endsAt: new Date(Date.parse(at) + input.hours * 3600000).toISOString(), isAsap: !input.scheduledAt, hours: input.hours,
        passengers: input.passengers, notes: input.notes.trim(), unitPrice: q.unitPrice, taxAmount: q.tax, totalAmount: q.total,
        status: 'requested', paymentStatus: 'unpaid', customerName: name, customerPhone: phone,
        customerEmail: input.contact.email.trim() || customer?.email || '', driverName: null, driverPhone: null, cancelledBy: null,
        cancelReason: null, acceptedAt: null, startedAt: null, completedAt: null, createdAt: new Date().toISOString(), rejectedBy: [],
        driverVehicle: null, surgeMultiplier: 1, baseAmount: q.base, promoCode: null, discount: 0, paymentMethod: null, paidAt: null,
        zoneId: zone?.id ?? null, zoneName: zone?.name ?? null, pickupLat: null, pickupLng: null, pickupFee: q.pickupFee,
        tollAmount: 0, tolls: [], bookedVia: 'staff', stops: []
      };
      save(K.rides, [ride, ...loadRides()]);
      notifyRide(null, ride, 'staff');
      return input.driverId ? localBackend.admin.assignRide(ride.id, input.driverId) : publicRide(ride);
    },
    async rescheduleRide(id, scheduledAt) {
      return localBackend.rescheduleRide(id, scheduledAt);
    },
    async addToll(rideId, gateId) {
      return demoAddToll(rideId, gateId, 'staff');
    },
    async listAllZones() {
      return { zones: loadZones(), fares: loadZoneFares() };
    },
    async saveZone(zone) {
      const id = zone.id || zone.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      if (!zone.name.trim()) throw new Error('Name the area.');
      if (!(zone.radiusKm >= 0.2 && zone.radiusKm <= 200)) throw new Error('Radius must be 0.2–200 km.');
      if (!(zone.fareMultiplier >= 0.5 && zone.fareMultiplier <= 3)) throw new Error('Fare multiplier must be 0.5–3.');
      const saved = { ...zone, id };
      const list = loadZones();
      save(K.zones, list.some((z) => z.id === id) ? list.map((z) => (z.id === id ? saved : z)) : [...list, saved]);
      return saved;
    },
    async saveZoneFare(zoneId, rideClassId, pricePerHour) {
      const rest = loadZoneFares().filter((f) => !(f.zoneId === zoneId && f.rideClassId === rideClassId));
      save(K.zoneFares, pricePerHour === null ? rest : [...rest, { zoneId, rideClassId, pricePerHour }]);
    },
    async listAllTollGates() {
      return loadTolls();
    },
    async saveTollGate(gate) {
      const id = gate.id || gate.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      if (!gate.name.trim()) throw new Error('Name the toll.');
      if (!(gate.amount >= 1 && gate.amount <= 100000)) throw new Error('Enter an amount from ₦1 to ₦100,000.');
      const saved = { ...gate, id };
      const list = loadTolls();
      save(K.tolls, list.some((g) => g.id === id) ? list.map((g) => (g.id === id ? saved : g)) : [...list, saved]);
      return saved;
    },
    async sendBroadcast(input) {
      if (input.title.trim().length < 3) throw new Error('Add a title.');
      if (!input.body.trim()) throw new Error('Write the message.');
      if (!input.channels.length) throw new Error('Choose push, email and/or SMS.');
      if (!input.url.startsWith('/')) throw new Error('Links must be to a page in the app, e.g. /rides/new.');
      const everyone = await localBackend.admin.listCustomers();
      const me = loadProfile();
      const targets = everyone.filter((c) => !c.deactivated).filter((c) =>
        input.audience === 'everyone' ? true : input.audience === 'customers' ? c.role === 'customer' : input.audience === 'drivers' ? c.role === 'driver'
          : input.audience === 'staff' ? ['staff', 'manager', 'admin'].includes(c.role) : c.id === input.userId)
        .filter((c) => input.kind === 'service' || (c.id === me.email.toLowerCase() ? me.marketingOptIn : false));
      const outbox = readStored<OutboxMessage[]>(K.outbox, []);
      for (const t of targets) for (const channel of input.channels) {
        outbox.unshift({ id: rid(10), bookingId: null, event: `broadcast.${input.kind}`, channel, recipient: channel === 'email' ? t.email : channel === 'sms' ? t.phone : t.fullName, subject: input.title, status: 'sent', createdAt: new Date().toISOString() });
      }
      save(K.outbox, outbox.slice(0, 300));
      const b: Broadcast = { ...input, userId: input.userId ?? null, promoCode: input.promoCode || null, id: rid(8), recipients: targets.length, createdAt: new Date().toISOString() };
      save(K.broadcasts, [b, ...readStored<Broadcast[]>(K.broadcasts, [])].slice(0, 50));
      return b;
    },
    async listBroadcasts() {
      return readStored<Broadcast[]>(K.broadcasts, []);
    },
    async getSettings() {
      return loadSettings();
    },
    async setSetting(key, value) {
      const v = value.trim();
      const checks: Record<string, (x: string) => string | null> = {
        ops_email: (x) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) ? null : 'Enter a valid email.'),
        ops_phone: (x) => (/^\+[1-9]\d{7,14}$/.test(x) ? null : 'Enter the phone in +234… format.'),
        referral_reward: (x) => (/^\d{1,6}$/.test(x) ? null : 'Enter an amount in naira.'),
        ride_surge_cap: (x) => (Number(x) >= 1 && Number(x) <= 3 ? null : 'The cap must be from 1 to 3.'),
        driver_docs_required: (x) => (x === 'on' || x === 'off' ? null : 'Use on or off.'),
        require_phone_verification: (x) => (x === 'on' || x === 'off' ? null : 'Use on or off.'),
        call_masking: (x) => (x === 'on' || x === 'off' ? null : 'Use on or off.')
      };
      if (!checks[key]) throw new Error('Unknown setting.');
      const err = checks[key](v);
      if (err) throw new Error(err);
      save(K.settings, { ...readStored<Record<string, string>>(K.settings, {}), [key]: v });
    },
    async resolveSos(id, note) {
      const all = readStored<SosAlert[]>(K.sos, []);
      if (!all.some((a) => a.id === id && a.status === 'open')) throw new Error('This alert is already resolved.');
      save(K.sos, all.map((a) => (a.id === id ? { ...a, status: 'resolved', resolvedAt: new Date().toISOString(), resolutionNote: note.trim() || null } : a)));
    },
    async replyToReview(id, reply) {
      const text = reply.trim();
      save(K.reviews, loadReviews().map((r) => (r.id === id ? { ...r, staffReply: text || null, staffReplyAt: text ? new Date().toISOString() : null } : r)));
    },
    async setFollowUp(id, status, note) {
      save(K.reviews, loadReviews().map((r) => (r.id === id ? { ...r, followUp: status, followUpNote: note ?? r.followUpNote ?? null } : r)));
    },
    onChange(cb) {
      const offs = (['bookings', 'fleet', 'messages', 'rides', 'sos'] as Topic[]).map((t) => on(t, cb));
      return () => offs.forEach((off) => off());
    }
  }
};
