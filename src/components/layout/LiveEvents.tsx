import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAppState } from '../../state/AppState';
import { backend, managementStatusOf } from '../../lib/backend';
import { notifyDevice } from '../../lib/push';
import { readStored, writeStored } from '../../lib/storage';

const STATUS_TEXT: Record<string, string> = {
  confirmed: 'is confirmed — see you at pick-up',
  active: 'has started — your digital key is live',
  completed: 'is complete — thanks for driving with us',
  cancelled: 'was cancelled'
};

const RIDE_TEXT: Record<string, (driver: string | null) => string> = {
  accepted: (d) => `${d ?? 'A driver'} accepted your ride`,
  in_progress: () => 'Your ride has started',
  completed: () => 'Ride complete — thanks for riding with us',
  cancelled: () => 'Your ride was cancelled'
};

export const markMessagesSeen = () => writeStored('aurevon.msgSeenAt', new Date().toISOString());

/** Turns live booking and message changes into toasts and device notifications. Renders nothing. */
export function LiveEvents() {
  const { bookings, rides, profile, isDriver, showToast } = useAppState();
  const { pathname } = useLocation();
  const prev = useRef<Map<string, string> | null>(null);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  // Booking status / payment changes pushed from staff or Paystack.
  useEffect(() => {
    const snapshot = new Map(bookings.map((b) => [b.id, `${managementStatusOf(b)}|${b.paymentStatus ?? ''}`]));
    if (prev.current) {
      for (const b of bookings) {
        const before = prev.current.get(b.id);
        if (!before) continue;
        const [status, payment] = before.split('|');
        const now = managementStatusOf(b);
        if (now !== status && STATUS_TEXT[now]) {
          const text = `Your ${b.car.name} booking ${STATUS_TEXT[now]}.`;
          showToast(text, now === 'cancelled' ? 'default' : 'success');
          void notifyDevice(`Booking ${b.id}`, text, `/bookings/${b.id}`, `booking-${b.id}`);
        } else if (b.paymentStatus === 'paid' && payment !== 'paid') {
          void notifyDevice('Payment received', `Thanks — ${b.id} is paid.`, `/bookings/${b.id}`, `pay-${b.id}`);
        }
      }
    }
    prev.current = snapshot;
  }, [bookings, showToast]);

  // Ride status changes (driver accepted, started, completed, cancelled, or released).
  const prevRides = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const snapshot = new Map(rides.map((r) => [r.id, `${r.status}|${r.driverId ?? ''}`]));
    if (prevRides.current) {
      for (const r of rides) {
        const before = prevRides.current.get(r.id);
        if (!before || before === snapshot.get(r.id)) continue;
        const [status, driver] = before.split('|');
        let text: string | null = null;
        if (r.status !== status && RIDE_TEXT[r.status]) text = RIDE_TEXT[r.status](r.driverName);
        else if (r.status === 'requested' && status === 'accepted') text = 'Your driver can’t make it — we’re finding you another';
        else if (r.status === 'accepted' && driver && driver !== (r.driverId ?? '')) text = `Your driver is now ${r.driverName}`;
        if (!text) continue;
        showToast(text, r.status === 'cancelled' || r.status === 'requested' ? 'default' : 'success');
        void notifyDevice(`Ride ${r.id}`, text, `/rides/${r.id}`, `ride-${r.id}`);
      }
    }
    prevRides.current = snapshot;
  }, [rides, showToast]);

  // Drivers: new requests while the app is open (server push covers it when it's closed).
  useEffect(() => {
    if (!isDriver || !profile?.driverOnline) return;
    let known: Set<string> | null = null;
    const check = async () => {
      const list = await backend.driver.listOpenRequests().catch(() => null);
      if (!list) return;
      const fresh = known ? list.filter((r) => !known!.has(r.id)) : [];
      known = new Set(list.map((r) => r.id));
      if (!fresh.length || pathRef.current === '/driver') return;
      const r = fresh[0];
      const text = `${r.rideClassName}: ${r.pickupAddress} → ${r.dropoffAddress}`;
      showToast(`New ride request — ${text}`);
      void notifyDevice('New ride request', text, '/driver', 'ride-offer');
    };
    void check();
    return backend.driver.onChange(() => void check());
  }, [isDriver, profile?.driverOnline, showToast]);

  // New replies from the rental team.
  useEffect(() => {
    if (!profile) return;
    const check = async () => {
      const list = await backend.listMessages().catch(() => []);
      const seenAt = readStored<string>('aurevon.msgSeenAt', '');
      const fresh = list.filter((m) => m.sender === 'staff' && m.createdAt > seenAt);
      if (!fresh.length) return;
      if (pathRef.current === '/messages') return markMessagesSeen();
      const last = fresh[fresh.length - 1];
      showToast(`New message from Aurevon: ${last.body.slice(0, 80)}`);
      void notifyDevice('Aurevon concierge', last.body.slice(0, 140), '/messages', 'messages');
      markMessagesSeen();
    };
    if (!readStored('aurevon.msgSeenAt', '')) markMessagesSeen();
    return backend.onMessages(() => void check());
  }, [profile?.id, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
