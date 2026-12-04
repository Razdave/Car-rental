import type { Booking, DepositStatus, ManagementStatus, PaymentStatus, Ride } from '../../types/car';
import { formatRideTime } from '../rides';

export interface NotificationEvent {
  event: string;
  subject: string;
  channels: Array<'email' | 'sms'>;
}

/**
 * Which automated messages a booking change triggers. Mirrors
 * `enqueue_booking_notifications()` in supabase/migrations/0003_functions.sql.
 */
export function eventsForChange(
  before: { status: ManagementStatus; paymentStatus: PaymentStatus; signed: boolean; deposit?: DepositStatus } | null,
  after: { status: ManagementStatus; paymentStatus: PaymentStatus; signed: boolean; deposit?: DepositStatus },
  b: Pick<Booking, 'id' | 'car'>
): NotificationEvent[] {
  const out: NotificationEvent[] = [];
  const car = b.car.name;
  if (!before) out.push({ event: 'booking.received', subject: `We’ve received your ${car} booking (${b.id})`, channels: ['email'] });
  if (after.paymentStatus === 'paid' && before?.paymentStatus !== 'paid')
    out.push({ event: 'payment.received', subject: `Payment receipt for booking ${b.id}`, channels: ['email'] });
  if (after.paymentStatus === 'failed' && before?.paymentStatus !== 'failed')
    out.push({ event: 'payment.failed', subject: `Payment for booking ${b.id} didn’t go through`, channels: ['email', 'sms'] });
  if (before && before.status !== after.status) {
    const map: Partial<Record<ManagementStatus, NotificationEvent>> = {
      confirmed: { event: 'booking.confirmed', subject: `Confirmed: your ${car} is booked`, channels: ['email', 'sms'] },
      active: { event: 'trip.started', subject: `Enjoy your ${car} — trip started`, channels: ['email'] },
      completed: { event: 'trip.completed', subject: `Thanks for driving with Aurevon — receipt ${b.id}`, channels: ['email'] },
      cancelled: { event: 'booking.cancelled', subject: `Booking ${b.id} cancelled`, channels: ['email', 'sms'] }
    };
    if (map[after.status]) out.push(map[after.status]!);
  }
  // Supabase sends the review request 2 hours after completion (run_cx_jobs); the demo sends it straight away.
  if (before && before.status !== 'completed' && after.status === 'completed')
    out.push({ event: 'review.request', subject: `How was the ${car}? Leave a quick review`, channels: ['email'] });
  if (before && after.deposit !== before.deposit) {
    if (after.deposit === 'held') out.push({ event: 'deposit.held', subject: `Security deposit received for ${b.id}`, channels: ['email'] });
    if (after.deposit === 'released') out.push({ event: 'deposit.released', subject: `Your deposit for ${b.id} has been released`, channels: ['email', 'sms'] });
    if (after.deposit === 'captured') out.push({ event: 'deposit.captured', subject: `Deposit update for ${b.id}`, channels: ['email', 'sms'] });
  }
  if (after.signed && !before?.signed)
    out.push({ event: 'agreement.signed', subject: `Your signed rental agreement for ${b.id}`, channels: ['email'] });
  return out;
}

// ---------------------------------------------------------------- rides
export type RideRecipient = 'customer' | 'driver' | 'staff';

export interface RideNotificationEvent {
  event: string;
  to: RideRecipient;
  subject: string;
  channels: Array<'email' | 'sms' | 'push'>;
  /** Send to the driver on the ride before the change (released, reassigned or cancelled). */
  useBefore?: boolean;
}

/**
 * Which messages a ride change triggers. Mirrors `on_ride_change()` and `reject_ride()` in
 * supabase/migrations/20261130000011_auth_rides.sql (the demo writes them to its simulated outbox).
 */
export function rideEventsForChange(before: Ride | null, after: Ride, actor: 'customer' | 'driver' | 'staff' | 'system'): RideNotificationEvent[] {
  const out: RideNotificationEvent[] = [];
  const when = after.isAsap ? 'now' : formatRideTime(after.scheduledAt);
  if (!before) {
    out.push({ event: 'ride.requested', to: 'customer', subject: `We’re finding you a driver (${after.id})`, channels: ['email', 'push'] });
    out.push({ event: 'ride.requested', to: 'staff', subject: `New ride request ${after.id}`, channels: ['email'] });
    return out;
  }
  if (before.scheduledAt !== after.scheduledAt) {
    out.push({ event: 'ride.rescheduled', to: 'customer', subject: `Ride ${after.id} moved to ${when}`, channels: ['email', 'push'] });
    if (before.driverId) out.push({ event: 'ride.unassigned', to: 'driver', subject: `Ride ${after.id} was rescheduled`, channels: ['push'], useBefore: true });
  }
  if (before.status === after.status) {
    if (after.status === 'accepted' && before.driverId !== after.driverId) {
      out.push({ event: 'ride.accepted', to: 'customer', subject: `Your driver is now ${after.driverName}`, channels: ['email', 'sms', 'push'] });
      out.push({ event: 'ride.assigned', to: 'driver', subject: `You’ve been assigned ride ${after.id}`, channels: ['push', 'sms'] });
      if (before.driverId) out.push({ event: 'ride.unassigned', to: 'driver', subject: `Ride ${after.id} was reassigned`, channels: ['push'], useBefore: true });
    }
    return out;
  }
  switch (after.status) {
    case 'accepted':
      out.push({ event: 'ride.accepted', to: 'customer', subject: `Your driver is confirmed: ${after.driverName}`, channels: ['email', 'sms', 'push'] });
      if (actor === 'staff') out.push({ event: 'ride.assigned', to: 'driver', subject: `You’ve been assigned ride ${after.id}`, channels: ['push', 'sms'] });
      break;
    case 'requested':
      if (before.status === 'accepted' && before.scheduledAt === after.scheduledAt)
        out.push({ event: 'ride.driver_released', to: 'customer', subject: 'We’re finding you another driver', channels: ['sms', 'push'] });
      break;
    case 'in_progress':
      out.push({ event: 'ride.started', to: 'customer', subject: 'Your ride has started', channels: ['push'] });
      break;
    case 'completed':
      out.push({ event: 'ride.completed', to: 'customer', subject: `Thanks for riding with Aurevon — receipt ${after.id}`, channels: ['email'] });
      break;
    case 'cancelled':
      out.push({
        event: 'ride.cancelled', to: 'customer', subject: `Ride ${after.id} cancelled`,
        channels: after.cancelledBy === 'customer' ? ['email', 'push'] : ['email', 'sms', 'push']
      });
      if (before.driverId && after.cancelledBy !== 'driver')
        out.push({ event: 'ride.cancelled', to: 'driver', subject: `Ride ${after.id} was cancelled`, channels: ['push', 'sms'], useBefore: true });
      if (after.cancelledBy === 'system') out.push({ event: 'ride.no_driver', to: 'staff', subject: `No driver took ride ${after.id}`, channels: ['email'] });
      break;
  }
  return out;
}
