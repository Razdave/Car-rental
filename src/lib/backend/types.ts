import type {
  Booking, BookingMessage, Car, CarBlock, CheckId, CheckStatus, Customer, CustomerVerification, Driver, DriverInfo, ManagementStatus,
  OutboxMessage, PromoCode, ReferralSummary, Review, Ride, RideChatMessage, RideClass, RideService, RidePosition, RideRating, RideRequestInput, Role,
  SosAlert, SurgeSetting, TrackedRide, Wallet, Broadcast, DriverDetail, DriverDocKind, DriverDocument, DriverLocation, ServiceZone,
  StaffRideInput, TollGate, ZoneFare, HeatCell, OtpChannel
} from '../../types/car';
import type { DurationUnit } from '../pricing';
import { USER_PROFILE } from '../../data/cars';

export type Profile = typeof USER_PROFILE & {
  id: string;
  role: Role;
  licenseVerified: boolean;
  smsOptIn: boolean;
  /** Drivers only: available for new ride requests. */
  driverOnline: boolean;
  /** Drivers: the vehicle customers look for. */
  vehicleModel: string;
  vehicleColour: string;
  vehiclePlate: string;
  /** Average of customer ratings (null until the first one). */
  driverRatingAvg: number | null;
  driverRatingCount: number;
  referralCode: string;
  referred: boolean;
  /** Offers and promotions by push/email/SMS (service messages are always sent). */
  marketingOptIn: boolean;
  deactivated: boolean;
  /** Phone confirmed with an SMS/WhatsApp code (required before booking). */
  phoneVerified: boolean;
};

export type CallResult = { mode: 'masked' } | { mode: 'direct'; phone: string };

export interface BroadcastInput {
  audience: Broadcast['audience'];
  userId?: string | null;
  kind: Broadcast['kind'];
  title: string;
  body: string;
  url: string;
  channels: Broadcast['channels'];
  promoCode?: string | null;
}

export interface SosInput {
  rideId?: string | null;
  bookingId?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  message?: string;
  /** Device demo only (see sendRideMessage). */
  as?: 'customer' | 'driver';
}

export type OAuthProvider = 'google' | 'facebook';

export interface CreateBookingInput {
  carId: string;
  pickupDate: string;
  returnDate: string;
  pickupTime: string;
  returnTime: string;
  pickupLocation: string;
  returnLocation: string;
  durationUnit: DurationUnit;
  extraServiceIds: string[];
  driverInfo: DriverInfo;
  paymentMethod: string;
  promoCode?: string;
  /** Book a fixed-price package (promo codes don't apply). */
  packageId?: string | null;
}

export interface TripWindow {
  pickupDate: string;
  pickupTime: string;
  returnDate: string;
  returnTime: string;
}

export interface SignAgreementInput {
  signedName: string;
  signatureImage: string;
  termsText: string;
  version: string;
}

export type Unsubscribe = () => void;

export type CarInput = Omit<Car, 'id' | 'rating' | 'reviewCount' | 'hostRating'> & { id?: string };

/** Everything the UI needs from a server. Implemented by `local` (device demo) and `supabase`. */
export interface Backend {
  kind: 'local' | 'supabase';
  /** Shown in the UI when data is device-only. */
  isDemo: boolean;

  // Auth & customer data
  getProfile(): Promise<Profile | null>;
  onAuthChange(cb: (profile: Profile | null) => void): Unsubscribe;
  sendSignInCode(email: string): Promise<void>;
  verifySignInCode(email: string, code: string): Promise<Profile>;
  /** SMS one-time code. `phone` is E.164 (+2348012345678). */
  sendPhoneCode(phone: string, channel?: OtpChannel): Promise<void>;
  /** Verify a phone on a signed-in account (email/Google/Facebook sign-ups): send a code… */
  startPhoneVerification(phone: string, channel: OtpChannel): Promise<void>;
  /** …and confirm it. */
  confirmPhoneVerification(phone: string, code: string): Promise<Profile>;
  verifyPhoneCode(phone: string, code: string): Promise<Profile>;
  /**
   * Google / Facebook sign-in (creates the account on first use). Supabase redirects to the provider
   * and back to `/signin?next=…`, so it resolves null; the device demo signs in straight away.
   */
  signInWithProvider(provider: OAuthProvider, next: string): Promise<Profile | null>;
  signOut(): Promise<void>;
  updateProfile(patch: Partial<Profile>): Promise<Profile>;
  /** Stores a profile photo and returns its public URL (save it with updateProfile({ avatarUrl })). */
  uploadAvatar(file: Blob): Promise<string>;

  // Wallet & referrals
  getWallet(): Promise<Wallet>;
  /** Supabase: Paystack checkout URL. Demo: credited straight away (redirectUrl null). */
  topUpWallet(amount: number, returnUrl: string): Promise<{ redirectUrl: string | null }>;
  onWalletChange(cb: () => void): Unsubscribe;
  getReferralSummary(): Promise<ReferralSummary>;
  /** Returns the referrer's first name. */
  applyReferralCode(code: string): Promise<string>;

  // Fleet
  listCars(): Promise<{ cars: Car[]; live: boolean }>;
  unavailableCarIds(window: TripWindow): Promise<string[]>;
  /** Dates (YYYY-MM-DD) between `from` and `to` inclusive on which the car is booked or blocked at any point. */
  bookedDays(carId: string, from: string, to: string): Promise<string[]>;
  /** Fires when anything that affects availability changes (bookings, blocks, car status). */
  onFleetChange(cb: () => void): Unsubscribe;

  // Favourites
  listFavorites(): Promise<string[]>;
  setFavorite(carId: string, saved: boolean): Promise<void>;

  // Bookings
  listMyBookings(): Promise<Booking[]>;
  createBooking(input: CreateBookingInput): Promise<Booking>;
  /** Supabase: returns a Paystack checkout URL. Local: marks the booking paid. */
  startPayment(bookingId: string, returnUrl: string): Promise<{ redirectUrl: string | null; booking: Booking | null }>;
  verifyPayment(reference: string): Promise<void>;
  refreshBooking(booking: Booking): Promise<Booking | null>;
  cancelBooking(id: string): Promise<Booking>;
  extendBooking(id: string, amount: number): Promise<Booking>;
  signAgreement(bookingId: string, input: SignAgreementInput): Promise<Booking>;
  onMyBookingsChange(cb: () => void): Unsubscribe;

  // Messaging (customer ↔ staff)
  /** The signed-in customer's conversation with the rental team. */
  listMessages(): Promise<BookingMessage[]>;
  sendMessage(body: string, bookingId?: string | null): Promise<BookingMessage>;
  onMessages(cb: () => void): Unsubscribe;

  // Customer screening (KYC)
  getMyVerification(): Promise<CustomerVerification>;
  /** Stores a document privately and returns a reference to save on the verification. */
  uploadVerificationDoc(file: Blob, kind: string): Promise<string>;
  submitVerification(v: CustomerVerification): Promise<CustomerVerification>;
  /** Short-lived URL for viewing a private document (customer: own; staff: any). */
  verificationDocUrl(ref: string): Promise<string>;

  // Security deposit
  startDeposit(bookingId: string, returnUrl: string): Promise<{ redirectUrl: string | null; booking: Booking | null }>;

  // Reviews
  listReviews(carId: string): Promise<Review[]>;
  submitReview(bookingId: string, rating: number, comment: string): Promise<Review>;

  // Chauffeur rides (customer)
  /** Vehicle models offered for chauffeur rides. */
  listRideClasses(): Promise<RideClass[]>;
  /** Airport transfer, events, inter-state — each with its vehicles in order. */
  listRideServices(): Promise<RideService[]>;
  listMyRides(): Promise<Ride[]>;
  requestRide(input: RideRequestInput): Promise<Ride>;
  cancelRide(id: string, reason?: string): Promise<Ride>;
  /** New time (ISO). The ride goes back to drivers, since the assigned driver may not be free. */
  rescheduleRide(id: string, scheduledAt: string): Promise<Ride>;
  onMyRidesChange(cb: () => void): Unsubscribe;
  /** Current demand multiplier for a ride at this time (null = now). */
  currentSurge(scheduledAt: string | null): Promise<number>;
  /** Discount a ride promo code would give on this subtotal (incl. tax); throws if invalid. */
  previewRidePromo(code: string, subtotal: number, zoneId?: string | null): Promise<number>;
  /** Stop-overs on a ride (when booking or during the ride). */
  addRideStop(rideId: string, address: string, lat?: number | null, lng?: number | null): Promise<Ride>;
  removeRideStop(rideId: string, index: number): Promise<Ride>;
  /**
   * Call the other person on a ride. With call masking on, the caller's phone rings from the Aurevon number
   * and connects them (no numbers shared); otherwise returns the number to dial.
   */
  callOtherParty(rideId: string): Promise<CallResult>;
  /** Demand heat map (drivers and staff): ride requests in the last `hours`, per ~1 km square. */
  demandHeatmap(hours: number): Promise<HeatCell[]>;
  payRideWithWallet(id: string): Promise<Ride>;
  rateRide(id: string, rating: number, comment: string, tags: string[]): Promise<RideRating>;
  getRideRating(id: string): Promise<RideRating | null>;
  /** Live tracking: the driver's latest position during the ride. */
  latestRidePosition(id: string): Promise<RidePosition | null>;
  onRidePosition(id: string, cb: () => void): Unsubscribe;
  /** Creates (or returns) the public tracking link token. */
  shareRide(id: string): Promise<string>;
  getTrackedRide(token: string): Promise<TrackedRide>;
  // Chat with the driver / customer on a ride
  listRideMessages(rideId: string): Promise<RideChatMessage[]>;
  /** `as`: which side is sending — used by the device demo, where one person plays both; Supabase decides from the account. */
  sendRideMessage(rideId: string, body: string, as?: 'customer' | 'driver'): Promise<RideChatMessage>;
  onRideMessages(rideId: string, cb: () => void): Unsubscribe;
  // Safety
  raiseSos(input: SosInput): Promise<SosAlert>;
  // Service areas, area fares and tolls (public)
  listZones(): Promise<{ zones: ServiceZone[]; fares: ZoneFare[] }>;
  listTollGates(): Promise<TollGate[]>;

  // Drivers
  driver: {
    /** Open requests this driver hasn't declined. Customer contact details are left out until accepted. */
    listOpenRequests(): Promise<Ride[]>;
    listMyRides(): Promise<Ride[]>;
    setOnline(online: boolean): Promise<Profile>;
    acceptRide(id: string): Promise<Ride>;
    /** Declines a request, or releases a ride this driver accepted so other drivers can take it. */
    rejectRide(id: string, reason?: string): Promise<void>;
    startRide(id: string): Promise<Ride>;
    completeRide(id: string): Promise<Ride>;
    postPosition(rideId: string, pos: { lat: number; lng: number; heading?: number | null; speedKmh?: number | null; accuracyM?: number | null }): Promise<void>;
    listMyRatings(): Promise<RideRating[]>;
    listDocuments(): Promise<DriverDocument[]>;
    submitDocument(kind: DriverDocKind, file: Blob, number: string, expiry: string | null): Promise<DriverDocument>;
    addToll(rideId: string, gateId: string): Promise<Ride>;
    setStopStatus(rideId: string, index: number, status: 'done' | 'skipped'): Promise<Ride>;
    /** Position while online and idle, for the staff live map. */
    updateLocation(lat: number, lng: number, heading: number | null): Promise<void>;
    onChange(cb: () => void): Unsubscribe;
  };

  // Push notifications (Web Push subscription for this device)
  savePushSubscription(subscription: PushSubscriptionJSON): Promise<void>;

  // Staff
  admin: {
    listBookings(): Promise<Booking[]>;
    setBookingStatus(id: string, status: ManagementStatus): Promise<Booking>;
    markPaid(id: string): Promise<Booking>;
    listCars(): Promise<Car[]>;
    setCarAvailability(carId: string, available: boolean): Promise<void>;
    listBlocks(): Promise<CarBlock[]>;
    addBlock(block: Omit<CarBlock, 'id'>): Promise<CarBlock>;
    removeBlock(id: string): Promise<void>;
    listCustomers(): Promise<Customer[]>;
    /** `role` is admin-only (customer ↔ driver). */
    updateCustomer(id: string, patch: Partial<Pick<Customer, 'notes' | 'licenseVerified' | 'blocked' | 'role'>>): Promise<Customer>;
    listOutbox(): Promise<OutboxMessage[]>;
    listAllMessages(): Promise<BookingMessage[]>;
    replyMessage(customerId: string, body: string, bookingId?: string | null): Promise<BookingMessage>;
    /** Create (no id) or update a vehicle listing. */
    saveCar(car: CarInput): Promise<Car>;
    /** Uploads a photo and returns the URL/path to store on the car. */
    uploadCarImage(file: Blob): Promise<string>;
    listReviews(): Promise<Review[]>;
    setReviewHidden(id: string, hidden: boolean): Promise<void>;
    replyToReview(id: string, reply: string): Promise<void>;
    setFollowUp(id: string, status: 'open' | 'resolved', note?: string): Promise<void>;
    listVerifications(): Promise<Array<CustomerVerification & { customerName: string; customerEmail: string }>>;
    reviewVerification(customerId: string, checks: Record<CheckId, { status: Exclude<CheckStatus, 'missing'>; reason?: string }>, note: string): Promise<CustomerVerification>;
    /** Release the deposit, keeping `captured` naira (0 = full refund) for the stated reason. */
    settleDeposit(bookingId: string, captured: number, note: string): Promise<Booking>;
    // Ride dispatch
    listRides(): Promise<Ride[]>;
    listDrivers(): Promise<Driver[]>;
    assignRide(id: string, driverId: string): Promise<Ride>;
    markRidePaid(id: string): Promise<Ride>;
    listRideRatings(): Promise<RideRating[]>;
    getSurgeSetting(): Promise<SurgeSetting>;
    setSurgeSetting(value: SurgeSetting): Promise<void>;
    listPromoCodes(): Promise<PromoCode[]>;
    savePromoCode(promo: Omit<PromoCode, 'uses'>): Promise<PromoCode>;
    listSosAlerts(): Promise<SosAlert[]>;
    resolveSos(id: string, note: string): Promise<void>;
    // Users, drivers, team
    setUserActive(id: string, active: boolean, reason: string): Promise<void>;
    setUserRole(id: string, role: Role): Promise<void>;
    listDriverDetails(): Promise<DriverDetail[]>;
    reviewDriverDocument(driverId: string, kind: DriverDocKind, status: 'approved' | 'rejected', reason: string): Promise<void>;
    // Live map
    listDriverLocations(): Promise<DriverLocation[]>;
    /** Latest position for each ride under way. */
    listActiveRidePositions(): Promise<Record<string, RidePosition>>;
    // Dispatch & schedule
    createRide(input: StaffRideInput): Promise<Ride>;
    rescheduleRide(id: string, scheduledAt: string): Promise<Ride>;
    addToll(rideId: string, gateId: string): Promise<Ride>;
    // Areas, fares, tolls
    listAllZones(): Promise<{ zones: ServiceZone[]; fares: ZoneFare[] }>;
    saveZone(zone: ServiceZone): Promise<ServiceZone>;
    /** null removes the fixed fare (falls back to class rate × multiplier). */
    saveZoneFare(zoneId: string, rideClassId: string, pricePerHour: number | null): Promise<void>;
    listAllTollGates(): Promise<TollGate[]>;
    saveTollGate(gate: TollGate): Promise<TollGate>;
    // Broadcasts & settings
    sendBroadcast(input: BroadcastInput): Promise<Broadcast>;
    listBroadcasts(): Promise<Broadcast[]>;
    getSettings(): Promise<Record<string, string>>;
    setSetting(key: string, value: string): Promise<void>;
    onChange(cb: () => void): Unsubscribe;
  };
}

export const isOpenStatus = (s: ManagementStatus) => s === 'pending' || s === 'confirmed' || s === 'active';

export const managementStatusOf = (b: Booking): ManagementStatus =>
  b.managementStatus ?? (b.status === 'upcoming' ? 'confirmed' : b.status);

export const STAFF_ROLES: Role[] = ['staff', 'manager', 'admin'];
export const isStaffRole = (role: Role | undefined) => Boolean(role && STAFF_ROLES.includes(role));
