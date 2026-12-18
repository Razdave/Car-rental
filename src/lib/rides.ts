import type { Ride, RideClass, RideService, RideStatus, ServiceZone, ZoneFare } from '../types/car';
import { TAX_RATE } from './pricing';

/**
 * Chauffeur vehicles and services. The Supabase copy lives in public.ride_classes / ride_services /
 * ride_service_vehicles (migration 20261130000015); these lists are used by the device demo.
 * Hourly rates and minimum hours are placeholders.
 */
export const DEFAULT_RIDE_CLASSES: RideClass[] = [
  { id: 'mercedes-s-class', imageUrl: '/images/fleet/mercedes-s-class.jpg', name: 'Mercedes-Benz S-Class', category: 'Executive sedan', description: 'Executive sedan · up to 3 passengers', seats: 3, pricePerHour: 120000, minHours: 1 },
  { id: 'bmw-7-series', imageUrl: '/images/fleet/bmw-7-series.jpg', name: 'BMW 7 Series', category: 'Executive sedan', description: 'Executive sedan · up to 3 passengers', seats: 3, pricePerHour: 110000, minHours: 1 },
  { id: 'audi-a8', imageUrl: '/images/fleet/audi-a8.jpg', name: 'Audi A8', category: 'Executive sedan', description: 'Executive sedan · up to 3 passengers', seats: 3, pricePerHour: 100000, minHours: 1 },
  { id: 'genesis-g90', imageUrl: '/images/fleet/genesis-g90.jpg', name: 'Genesis G90', category: 'Executive sedan', description: 'Executive sedan · up to 3 passengers', seats: 3, pricePerHour: 90000, minHours: 1 },
  { id: 'mercedes-gls', imageUrl: '/images/fleet/mercedes-gls.jpg', name: 'Mercedes-Benz GLS', category: 'Luxury SUV', description: 'Luxury SUV · up to 6 passengers', seats: 6, pricePerHour: 100000, minHours: 1 },
  { id: 'range-rover-autobiography', imageUrl: '/images/fleet/range-rover-autobiography.jpg', name: 'Range Rover Autobiography', category: 'Luxury SUV', description: 'Luxury SUV · up to 4 passengers', seats: 4, pricePerHour: 130000, minHours: 1 },
  { id: 'lexus-lx-600', imageUrl: '/images/fleet/lexus-lx-600.jpg', name: 'Lexus LX 600', category: 'Luxury SUV', description: 'Luxury SUV · up to 6 passengers', seats: 6, pricePerHour: 110000, minHours: 1 },
  { id: 'toyota-land-cruiser-300', imageUrl: '/images/fleet/toyota-lc300.jpg', name: 'Toyota Land Cruiser 300', category: 'Full-size SUV', description: 'Full-size SUV · up to 6 passengers', seats: 6, pricePerHour: 80000, minHours: 1 },
  { id: 'toyota-alphard', imageUrl: '/images/fleet/toyota-alphard.jpg', name: 'Toyota Alphard', category: 'Luxury people carrier', description: 'Luxury people carrier · up to 6 passengers', seats: 6, pricePerHour: 85000, minHours: 1 },
  { id: 'cadillac-escalade', imageUrl: '/images/fleet/cadillac-escalade-2025.jpg', name: 'Cadillac Escalade', category: 'Luxury SUV', description: 'Luxury SUV · up to 6 passengers', seats: 6, pricePerHour: 110000, minHours: 1 },
  { id: 'toyota-prado', imageUrl: '/images/fleet/toyota-prado.jpg', name: 'Toyota Prado', category: 'SUV', description: 'SUV · up to 6 passengers', seats: 6, pricePerHour: 50000, minHours: 1 },
  { id: 'lexus-gx', imageUrl: '/images/fleet/lexus-gx460.jpg', name: 'Lexus GX', category: 'SUV', description: 'SUV · up to 6 passengers', seats: 6, pricePerHour: 60000, minHours: 1 },
  { id: 'bmw-x7', imageUrl: '/images/fleet/bmw-x7.jpg', name: 'BMW X7', category: 'Luxury SUV', description: 'Luxury SUV · up to 6 passengers', seats: 6, pricePerHour: 100000, minHours: 1 },
  { id: 'nissan-patrol', imageUrl: '/images/fleet/nissan-patrol.jpg', name: 'Nissan Patrol', category: 'Full-size SUV', description: 'Full-size SUV · up to 6 passengers', seats: 6, pricePerHour: 70000, minHours: 1 },
  { id: 'infiniti-qx80', imageUrl: '/images/fleet/infiniti-qx80.jpg', name: 'Infiniti QX80', category: 'Full-size SUV', description: 'Full-size SUV · up to 6 passengers', seats: 6, pricePerHour: 75000, minHours: 1 }
];

export const DEFAULT_RIDE_SERVICES: RideService[] = [
  { id: 'airport-transfer', name: 'Airport pickup & transfer', description: 'Meet-and-greet at arrivals or a timely drop-off for your flight. Flight-delay friendly.', vehicles: [{ rideClassId: 'mercedes-s-class', minHours: 2 }, { rideClassId: 'bmw-7-series', minHours: 2 }, { rideClassId: 'audi-a8', minHours: 2 }, { rideClassId: 'genesis-g90', minHours: 2 }, { rideClassId: 'mercedes-gls', minHours: 2 }, { rideClassId: 'range-rover-autobiography', minHours: 2 }, { rideClassId: 'lexus-lx-600', minHours: 2 }, { rideClassId: 'toyota-land-cruiser-300', minHours: 2 }, { rideClassId: 'toyota-alphard', minHours: 2 }] },
  { id: 'events', name: 'Events pickup & drop-off', description: 'Weddings, galas, red-carpet and corporate events — on time, dressed for the occasion.', vehicles: [{ rideClassId: 'mercedes-s-class', minHours: 3 }, { rideClassId: 'mercedes-gls', minHours: 3 }, { rideClassId: 'range-rover-autobiography', minHours: 3 }, { rideClassId: 'bmw-7-series', minHours: 3 }, { rideClassId: 'lexus-lx-600', minHours: 3 }, { rideClassId: 'cadillac-escalade', minHours: 3 }, { rideClassId: 'toyota-land-cruiser-300', minHours: 3 }, { rideClassId: 'toyota-alphard', minHours: 3 }] },
  { id: 'interstate', name: 'Inter-state trips', description: 'City-to-city travel in rugged, comfortable SUVs with experienced long-distance drivers.', vehicles: [{ rideClassId: 'toyota-land-cruiser-300', minHours: 4 }, { rideClassId: 'range-rover-autobiography', minHours: 4 }, { rideClassId: 'lexus-lx-600', minHours: 4 }, { rideClassId: 'mercedes-gls', minHours: 4 }, { rideClassId: 'toyota-prado', minHours: 4 }, { rideClassId: 'lexus-gx', minHours: 4 }, { rideClassId: 'bmw-x7', minHours: 4 }, { rideClassId: 'nissan-patrol', minHours: 4 }, { rideClassId: 'infiniti-qx80', minHours: 4 }] }
];

/** Photo for a vehicle model (also for rides booked before photos were stored with the vehicle). */
export const vehicleImage = (rideClassId: string) => DEFAULT_RIDE_CLASSES.find((c) => c.id === rideClassId)?.imageUrl ?? '';

/** Vehicles a service offers, in its order, with that service's minimum hours. */
export function vehiclesFor(service: RideService | undefined, classes: RideClass[]) {
  if (!service) return [];
  return service.vehicles
    .map((v) => ({ cls: classes.find((c) => c.id === v.rideClassId), minHours: v.minHours }))
    .filter((x): x is { cls: RideClass; minHours: number } => Boolean(x.cls));
}

export const MAX_RIDE_HOURS = 12;
/** Scheduled rides need this much notice; "Now" requests go straight to drivers. */
export const MIN_NOTICE_MINUTES = 30;
export const MAX_ADVANCE_DAYS = 90;

/**
 * Same rule as request_ride(): hourly rate × hours × surge (rounded to ₦100) + 8% tax, then any promo
 * discount off that subtotal.
 */
export function quoteRide(cls: RideClass, hours: number, surge = 1, discount = 0, rate?: { hourly: number; pickupFee: number }) {
  const hourly = rate?.hourly ?? cls.pricePerHour;
  const pickupFee = rate?.pickupFee ?? 0;
  const base = Math.round((hourly * hours * surge) / 100) * 100;
  const tax = Math.round((base + pickupFee) * TAX_RATE);
  const subtotal = base + pickupFee + tax;
  return { unitPrice: hourly, base, pickupFee, tax, subtotal, discount: Math.min(discount, subtotal), total: Math.max(0, subtotal - discount) };
}

/** As ride_rate(): a fixed area fare for the class, else class rate × area multiplier (to ₦100); plus the area's pickup fee. */
export function rideRateFor(cls: RideClass, zone: ServiceZone | null | undefined, fares: ZoneFare[]) {
  if (!zone) return { hourly: cls.pricePerHour, pickupFee: 0 };
  const fixed = fares.find((f) => f.zoneId === zone.id && f.rideClassId === cls.id);
  return { hourly: fixed?.pricePerHour ?? Math.round((cls.pricePerHour * zone.fareMultiplier) / 100) * 100, pickupFee: zone.pickupFee };
}

export const kmBetween = (lat1: number, lng1: number, lat2: number, lng2: number) => {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
};

/** As zone_for_point(): the smallest active area containing the point. */
export const zoneForPoint = (zones: ServiceZone[], lat: number, lng: number) =>
  zones.filter((z) => z.active && kmBetween(z.centerLat, z.centerLng, lat, lng) <= z.radiusKm).sort((a, b) => a.radiusKm - b.radiusKm)[0] ?? null;

/** Seed areas (Supabase: migration 20261130000013) — placeholders to edit in the dashboard. */
export const DEFAULT_ZONES: ServiceZone[] = [
  { id: 'calabar', name: 'Calabar', city: 'Calabar', centerLat: 4.9757, centerLng: 8.3417, radiusKm: 15, fareMultiplier: 1, pickupFee: 0, active: true },
  { id: 'calabar-airport', name: 'Margaret Ekpo Airport (CBQ)', city: 'Calabar', centerLat: 4.976, centerLng: 8.347, radiusKm: 1, fareMultiplier: 1, pickupFee: 5000, active: true },
  { id: 'lagos-island', name: 'Lagos Island, VI & Lekki', city: 'Lagos', centerLat: 6.44, centerLng: 3.47, radiusKm: 14, fareMultiplier: 1.2, pickupFee: 0, active: true },
  { id: 'lagos-mainland', name: 'Lagos Mainland & Ikeja', city: 'Lagos', centerLat: 6.59, centerLng: 3.35, radiusKm: 16, fareMultiplier: 1.1, pickupFee: 0, active: true },
  { id: 'lagos-airport', name: 'Murtala Muhammed Airport (LOS)', city: 'Lagos', centerLat: 6.5774, centerLng: 3.3212, radiusKm: 2, fareMultiplier: 1.2, pickupFee: 10000, active: true }
];

/** Demand rules, as ride_surge(): open requests (last 30 min) per online driver; no surge > 2 h ahead. */
export function surgeFor(openRequests: number, onlineDrivers: number, cap = 2) {
  const ratio = openRequests / Math.max(onlineDrivers, 1);
  return Math.min(cap, ratio < 1 ? 1 : ratio < 2 ? 1.25 : ratio < 3 ? 1.5 : 2);
}

export const formatSurge = (m: number) => `×${Number(m.toFixed(2))}`;

/** Quick tags for ride feedback. */
export const RATING_TAGS = {
  good: ['On time', 'Friendly', 'Safe driving', 'Clean car', 'Knew the route'],
  bad: ['Late', 'Unsafe driving', 'Rude', 'Dirty car', 'Wrong route']
};

// ---------------------------------------------------------------- business time (Lagos, UTC+1, no DST)
const TZ = 'Africa/Lagos';

/** 'YYYY-MM-DDTHH:mm' (a datetime-local value, read as Lagos time) → ISO timestamp. */
export const lagosWallToIso = (wall: string) => new Date(`${wall}:00+01:00`).toISOString();

/** ISO timestamp → 'YYYY-MM-DDTHH:mm' in Lagos time, for datetime-local inputs. */
export function isoToLagosWall(iso: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Earliest and latest values for the schedule picker. */
export function scheduleBounds(now = Date.now()) {
  const min = new Date(Math.ceil((now + MIN_NOTICE_MINUTES * 60000) / 300000) * 300000).toISOString();
  return { min: isoToLagosWall(min), max: isoToLagosWall(new Date(now + MAX_ADVANCE_DAYS * 86400000).toISOString()) };
}

/** "Sat 6 Dec, 2:30 pm" in Lagos time. */
export const formatRideTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const rideWhen = (r: Pick<Ride, 'isAsap' | 'scheduledAt'>) => (r.isAsap ? `Now · requested ${formatRideTime(r.scheduledAt)}` : formatRideTime(r.scheduledAt));

// ---------------------------------------------------------------- status copy
export const RIDE_STATUS: Record<RideStatus, { label: string; customer: string; tone: string }> = {
  requested: { label: 'Finding a driver', customer: 'We’ve sent your request to our drivers. You’ll be notified as soon as one accepts.', tone: 'bg-amber-50 text-amber-800' },
  accepted: { label: 'Driver confirmed', customer: 'Your driver is confirmed and will meet you at the pick-up point.', tone: 'bg-sky-50 text-sky-700' },
  in_progress: { label: 'On the way', customer: 'Your ride is under way. Enjoy the trip.', tone: 'bg-emerald-50 text-emerald-700' },
  completed: { label: 'Completed', customer: 'Thanks for riding with Aurevon. Your receipt has been emailed.', tone: 'bg-surface-2 text-ink-muted' },
  cancelled: { label: 'Cancelled', customer: 'This ride was cancelled.', tone: 'bg-brand-soft text-brand' }
};

export const isOpenRide = (r: Ride) => r.status === 'requested' || r.status === 'accepted' || r.status === 'in_progress';
export const canChangeRide = (r: Ride) => r.status === 'requested' || r.status === 'accepted';
