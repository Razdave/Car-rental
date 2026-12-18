export type CarCategory = 'All' | 'Sports' | 'SUV' | 'Luxury' | 'Sedan';

export interface Car {
  id: string;
  name: string;
  brand: string;
  model: string;
  year: number;
  category: CarCategory;
  pricePerDay: number;
  pricePerHour: number;
  rating: number;
  reviewCount: number;
  powerHp: number;
  acceleration0to100: number; // in seconds
  topSpeedKmH: number;
  transmission: 'Automatic' | 'Manual';
  fuelType: 'Petrol' | 'Hybrid' | 'Diesel';
  seats: number;
  doors: number;
  color: string;
  imageUrl: string;
  galleryImages: string[];
  description: string;
  features: string[];
  location: string;
  isAvailable: boolean;
  isPopular?: boolean;
  isFeatured?: boolean;
  hostName: string;
  hostRating: number;
  mileageLimit: string;
  /** Rental rules shown on the listing, e.g. "No smoking", "Minimum age 25". */
  rules?: string[];
  /** Fixed-price packages offered on this car, in addition to the standard daily/hourly rates. */
  packages?: RatePackage[];
  /** Refundable security deposit held for every rental of this car (₦). */
  depositAmount?: number;
}

/**
 * A fixed-price rental package, e.g. "Weekend Escape" (Fri pick-up, 2 days) or
 * "Red Carpet & Wedding" (6-hour block). The price covers the whole duration; promo codes don't apply.
 */
export interface RatePackage {
  id: string;
  name: string;
  description: string;
  durationUnit: 'day' | 'hour';
  duration: number;
  price: number;
  includes: string[];
  /** Allowed pick-up weekdays (0 = Sunday … 6 = Saturday). Empty = any day. */
  pickupDays: number[];
  active: boolean;
}

export interface Review {
  id: string;
  carId: string;
  bookingId: string;
  authorName: string;
  rating: number; // 1–5
  comment: string;
  createdAt: string;
  hidden: boolean;
  /** Public reply from the rental team, shown under the review. */
  staffReply?: string | null;
  staffReplyAt?: string | null;
  /** Service recovery for low ratings: 'open' until a manager has followed up. */
  followUp?: 'none' | 'open' | 'resolved';
  followUpNote?: string | null;
}

export interface ExtraService {
  id: string;
  name: string;
  description: string;
  pricePerDay: number;
  selected: boolean;
  iconName: string;
}

export interface DriverInfo {
  fullName: string;
  email: string;
  phone: string;
  licenseNumber: string;
  ageConfirmed: boolean;
}

export interface Booking {
  id: string;
  /** Account that owns the booking (Supabase). */
  customerId?: string;
  carId: string;
  car: Car;
  pickupDate: string;
  returnDate: string;
  pickupTime: string;
  returnTime: string;
  pickupLocation: string;
  returnLocation: string;
  totalDays: number;
  durationUnit?: 'day' | 'hour';
  durationValue?: number;
  /** Set when booked as a fixed-price package. */
  packageId?: string | null;
  packageName?: string | null;
  /** Refundable security deposit (snapshot at booking time). */
  depositAmount?: number;
  depositStatus?: DepositStatus;
  /** Amount kept from the deposit (damage, fuel, late return…), with the reason. */
  depositCaptured?: number;
  depositNote?: string | null;
  basePrice: number;
  extraServices: ExtraService[];
  discount: number;
  taxAmount: number;
  totalAmount: number;
  status: 'active' | 'upcoming' | 'completed' | 'cancelled';
  managementStatus?: 'pending' | 'confirmed' | 'active' | 'completed' | 'cancelled';
  driverInfo: DriverInfo;
  paymentMethod: string;
  paymentStatus?: PaymentStatus;
  createdAt: string;
  digitalPassCode: string;
  agreement?: RentalAgreement | null;
}

export type PaymentStatus = 'unpaid' | 'authorized' | 'paid' | 'refunded' | 'failed';
export type DepositStatus = 'none' | 'pending' | 'held' | 'released' | 'captured';

// ---------------------------------------------------------------- customer screening (KYC)
export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected' | 'expired';
export type CheckStatus = 'missing' | 'pending' | 'approved' | 'rejected';
export type CheckId = 'licence' | 'identity' | 'selfie' | 'employment' | 'record';

export interface VerificationCheck {
  status: CheckStatus;
  reason?: string | null;
}

export interface CustomerVerification {
  customerId: string;
  status: VerificationStatus;
  checks: Record<CheckId, VerificationCheck>;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewerNote: string | null;

  dateOfBirth: string; // YYYY-MM-DD
  licence: { number: string; country: string; licenceClass: string; expiry: string; frontDoc: string; backDoc: string };
  identity: { type: 'passport' | 'national_id' | 'voters_card' | 'residence_permit'; number: string; expiry: string; doc: string };
  selfieDoc: string;
  employment: {
    type: 'employed' | 'self_employed' | 'corporate';
    employer: string;
    jobTitle: string;
    workEmail: string;
    /** Corporate accounts: the company paying for the rental. */
    corporateAccount: string;
    doc: string;
  };
  record: { convictions: boolean; accidents: boolean; suspensions: boolean; details: string; doc: string };
  consent: boolean;
}
export type ManagementStatus = 'pending' | 'confirmed' | 'active' | 'completed' | 'cancelled';
export type Role = 'customer' | 'driver' | 'staff' | 'manager' | 'admin';

export interface RentalAgreement {
  version: string;
  signedName: string;
  /** PNG data URL of the drawn signature. */
  signatureImage: string;
  signedAt: string;
}

export interface BookingMessage {
  id: string;
  /** Conversations are one thread per customer; a message can reference a booking. */
  customerId: string;
  bookingId: string | null;
  sender: 'customer' | 'staff';
  senderName: string;
  body: string;
  createdAt: string;
}

/** A row in the automated email/SMS queue. */
export interface OutboxMessage {
  id: string;
  /** The booking or ride the message is about. */
  bookingId: string | null;
  event: string;
  channel: 'email' | 'sms' | 'push';
  recipient: string;
  subject: string;
  status: 'queued' | 'sent' | 'failed';
  createdAt: string;
  error?: string | null;
}

export interface CarBlock {
  id: string;
  carId: string;
  startsAt: string; // ISO
  endsAt: string; // ISO
  reason: string;
}

export interface Customer {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  licenseNumber: string;
  licenseExpiry: string;
  licenseVerified: boolean;
  smsOptIn: boolean;
  notes: string;
  blocked: boolean;
  role: Role;
  createdAt: string;
  deactivated: boolean;
  deactivationReason: string | null;
}

export interface FilterOptions {
  search: string;
  category: CarCategory;
  minPrice: number;
  maxPrice: number;
  transmission: 'all' | 'Automatic' | 'Manual';
  seats: number | 'all';
  sortBy: 'recommended' | 'price-asc' | 'price-desc' | 'rating' | 'power';
}

// ---------------------------------------------------------------- chauffeur rides

export type RideStatus = 'requested' | 'accepted' | 'in_progress' | 'completed' | 'cancelled';

/** A chauffeur service level; the driver brings a vehicle of this class. */
export interface RideClass {
  id: string;
  /** The vehicle model, e.g. "Mercedes-Benz S-Class". */
  name: string;
  /** e.g. "Executive sedan". */
  category?: string;
  /** Photo shown when choosing the vehicle. */
  imageUrl?: string;
  description: string;
  seats: number;
  pricePerHour: number;
  minHours: number;
}

export interface Ride {
  id: string;
  customerId: string;
  driverId: string | null;
  rideClassId: string;
  rideClassName: string;
  /** Airport transfer, events or inter-state (null on older rides). */
  serviceId: string | null;
  serviceName: string | null;
  pickupAddress: string;
  dropoffAddress: string;
  /** ISO timestamp. For "now" requests, the time it was requested. */
  scheduledAt: string;
  endsAt: string;
  isAsap: boolean;
  hours: number;
  passengers: number;
  notes: string;
  unitPrice: number;
  taxAmount: number;
  totalAmount: number;
  status: RideStatus;
  paymentStatus: PaymentStatus;
  /** Contact details; on the driver request board only the first name is shared. */
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  driverName: string | null;
  driverPhone: string | null;
  /** "Black Toyota Prado · LAG-123AB", copied from the driver's profile on accept. */
  driverVehicle: string | null;
  /** Demand multiplier applied to the hourly fare (1 = none). */
  surgeMultiplier: number;
  /** Hourly fare × hours × surge, before tax and discount. */
  baseAmount: number;
  promoCode: string | null;
  discount: number;
  paymentMethod: string | null;
  paidAt: string | null;
  /** Service area the ride starts in, and the flat pickup fee charged there. */
  zoneId: string | null;
  zoneName: string | null;
  pickupLat: number | null;
  pickupLng: number | null;
  pickupFee: number;
  tollAmount: number;
  tolls: RideToll[];
  bookedVia: 'app' | 'staff';
  /** Stop-overs between pick-up and the final drop-off (up to 5). */
  stops: RideStop[];
  cancelledBy: 'customer' | 'driver' | 'staff' | 'system' | null;
  cancelReason: string | null;
  acceptedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

/** A chauffeur service and the vehicles it offers, in display order. */
export interface RideService {
  id: string;
  name: string;
  description: string;
  vehicles: Array<{ rideClassId: string; minHours: number }>;
}

export interface RideRequestInput {
  serviceId?: string | null;
  rideClassId: string;
  pickupAddress: string;
  dropoffAddress: string;
  /** ISO timestamp, or null for "as soon as possible". */
  scheduledAt: string | null;
  hours: number;
  passengers: number;
  notes: string;
  contact: { fullName: string; phone: string; email: string };
  promoCode?: string;
  /** The surge multiplier the customer was shown; the server refuses the request if it has gone up. */
  expectedSurge?: number;
  /** Pick-up area (geofence); a map pin, if given, must fall inside an active area. */
  zoneId?: string | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
}

export interface Driver {
  id: string;
  fullName: string;
  phone: string;
  email: string;
  online: boolean;
}

// ---------------------------------------------------------------- wallet, referrals, ratings, tracking, chat, SOS, promos

export interface WalletTransaction {
  id: string;
  /** Naira; positive = credit, negative = debit. */
  amount: number;
  kind: 'topup' | 'referral' | 'ride_payment' | 'refund' | 'adjustment';
  rideId: string | null;
  note: string;
  balanceAfter: number;
  createdAt: string;
}

export interface Wallet {
  balance: number;
  transactions: WalletTransaction[];
}

export interface ReferralSummary {
  code: string;
  /** Friends who signed up with the code. */
  joined: number;
  /** Friends who completed a first trip (both sides paid). */
  rewarded: number;
  earned: number;
  rewardAmount: number;
  /** Who referred the signed-in user, if anyone. */
  referredByName: string | null;
}

export interface RideRating {
  rideId: string;
  rating: number;
  comment: string;
  tags: string[];
  createdAt: string;
}

export interface RidePosition {
  lat: number;
  lng: number;
  heading: number | null;
  speedKmh: number | null;
  recordedAt: string;
}

export interface RideChatMessage {
  id: string;
  rideId: string;
  sender: 'customer' | 'driver';
  body: string;
  createdAt: string;
}

/** What a share link shows: no phone numbers or prices. */
export interface TrackedRide {
  expired: boolean;
  id?: string;
  status?: RideStatus;
  rideClassName?: string;
  pickupAddress?: string;
  dropoffAddress?: string;
  scheduledAt?: string;
  isAsap?: boolean;
  passengerFirstName?: string;
  driverFirstName?: string | null;
  driverVehicle?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  position?: RidePosition | null;
}

export interface SosAlert {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  role: 'customer' | 'driver';
  rideId: string | null;
  bookingId: string | null;
  lat: number | null;
  lng: number | null;
  message: string;
  status: 'open' | 'resolved';
  createdAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface PromoCode {
  code: string;
  kind: 'percent' | 'fixed';
  value: number;
  appliesTo: 'all' | 'rentals' | 'rides';
  description: string;
  validFrom: string | null;
  validTo: string | null;
  maxUses: number | null;
  uses: number;
  active: boolean;
  /** Personal coupon: only this customer can use it. */
  customerId: string | null;
  oncePerCustomer: boolean;
  /** Region limits: rides only in these service areas / rentals only from these hubs (null = everywhere). */
  zoneIds: string[] | null;
  locationIds: string[] | null;
}

/** 'auto' follows demand; a number fixes the multiplier (1 = off). */
export type SurgeSetting = 'auto' | string;

// ---------------------------------------------------------------- operations console

/** A circular service area (geofence). Rides can only start inside an active area. */
export interface ServiceZone {
  id: string;
  name: string;
  city: string;
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  /** Applied to each class's hourly rate unless the area has a fixed fare for that class. */
  fareMultiplier: number;
  /** Flat fee added to rides picked up here (e.g. airports). */
  pickupFee: number;
  active: boolean;
}

export interface ZoneFare {
  zoneId: string;
  rideClassId: string;
  pricePerHour: number;
}

export interface TollGate {
  id: string;
  name: string;
  amount: number;
  zoneId: string | null;
  active: boolean;
}

export interface RideToll {
  gateId: string;
  name: string;
  amount: number;
  at: string;
}

export type DriverDocKind = 'licence' | 'vehicle_registration' | 'insurance' | 'roadworthiness';

export interface DriverDocument {
  kind: DriverDocKind;
  docRef: string;
  number: string;
  expiry: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
}

/** Everything the Drivers page shows about one driver. */
export interface DriverDetail extends Driver {
  vehicle: string;
  ratingAvg: number | null;
  ratingCount: number;
  deactivated: boolean;
  documents: DriverDocument[];
  location: DriverLocation | null;
}

export interface DriverLocation {
  driverId: string;
  lat: number;
  lng: number;
  heading: number | null;
  updatedAt: string;
}

export interface Broadcast {
  id: string;
  audience: 'customers' | 'drivers' | 'staff' | 'everyone' | 'user';
  userId: string | null;
  kind: 'service' | 'promotion';
  title: string;
  body: string;
  url: string;
  channels: Array<'push' | 'email' | 'sms'>;
  promoCode: string | null;
  recipients: number;
  createdAt: string;
}

export interface StaffRideInput {
  serviceId: string | null;
  customerId: string | null;
  contact: { fullName: string; phone: string; email: string };
  rideClassId: string;
  zoneId: string;
  pickupAddress: string;
  dropoffAddress: string;
  /** null = now */
  scheduledAt: string | null;
  hours: number;
  passengers: number;
  notes: string;
  driverId: string | null;
}

export interface RideStop {
  address: string;
  lat: number | null;
  lng: number | null;
  status: 'pending' | 'done' | 'skipped';
  addedAt: string;
  addedDuringRide: boolean;
  at?: string;
}

/** One ~1 km square of the demand heat map. */
export interface HeatCell {
  lat: number;
  lng: number;
  requests: number;
  /** Still waiting for a driver. */
  waiting: number;
}

export type OtpChannel = 'sms' | 'whatsapp';
