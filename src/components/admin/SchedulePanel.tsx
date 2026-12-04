import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CalendarClock, Navigation } from 'lucide-react';
import type { Booking, Driver, Ride } from '../../types/car';
import { backend, managementStatusOf } from '../../lib/backend';
import { getDateTimeMinutes } from '../../lib/dates';
import { isoToLagosWall, lagosWallToIso, RIDE_STATUS } from '../../lib/rides';
import { Button, cn } from '../ui/Button';
import { Card } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Pill } from './AdminParts';

type Item =
  | { kind: 'ride'; at: number; ride: Ride }
  | { kind: 'pickup' | 'return'; at: number; booking: Booking };

const lagosDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' });
/** Booking dates are business-local wall times; convert to epoch for sorting with rides. */
const bookingMs = (date: string, time: string) => {
  const m = getDateTimeMinutes(date, time);
  return m === null ? NaN : m * 60000 - 3600000;
};

/** Next 14 days of rides and rental hand-overs, with unassigned rides flagged and quick assign/reschedule. */
export const SchedulePanel: React.FC<{
  rides: Ride[];
  bookings: Booking[];
  drivers: Driver[];
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}> = ({ rides, bookings, drivers, run }) => {
  const [days, setDays] = useState(7);
  const [moving, setMoving] = useState<Ride | null>(null);
  const [when, setWhen] = useState('');
  const start = Date.now() - 2 * 3600000;
  const end = Date.now() + days * 86400000;

  const items = useMemo(() => {
    const out: Item[] = [];
    for (const r of rides) {
      const at = Date.parse(r.scheduledAt);
      if (at >= start && at <= end && r.status !== 'cancelled' && r.status !== 'completed') out.push({ kind: 'ride', at, ride: r });
    }
    for (const b of bookings) {
      const s = managementStatusOf(b);
      const p = bookingMs(b.pickupDate, b.pickupTime);
      const ret = bookingMs(b.returnDate, b.returnTime);
      if ((s === 'pending' || s === 'confirmed') && p >= start && p <= end) out.push({ kind: 'pickup', at: p, booking: b });
      if (s === 'active' && ret >= start && ret <= end) out.push({ kind: 'return', at: ret, booking: b });
    }
    return out.sort((a, b) => a.at - b.at);
  }, [rides, bookings, start, end]);

  const groups = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of items) m.set(lagosDay(i.at), [...(m.get(lagosDay(i.at)) ?? []), i]);
    return [...m.entries()];
  }, [items]);
  const unassigned = items.filter((i) => i.kind === 'ride' && i.ride.status === 'requested');
  const online = drivers.filter((d) => d.online);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {[1, 7, 14].map((d) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}
            className={cn('min-h-11 rounded-xl px-4 text-sm font-bold', days === d ? 'bg-ink text-white' : 'bg-white text-ink-muted')}>
            {d === 1 ? 'Next 24 h' : `Next ${d} days`}
          </button>
        ))}
        {unassigned.length > 0 && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">
            <AlertTriangle className="size-4" /> {unassigned.length} ride{unassigned.length > 1 ? 's' : ''} without a driver
          </span>
        )}
      </div>

      {groups.length === 0 && <Card className="p-6 text-sm text-ink-soft">Nothing scheduled in this period.</Card>}
      {groups.map(([day, list]) => (
        <section key={day}>
          <p className="mb-2 text-sm font-extrabold">
            {new Date(`${day}T12:00:00+01:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
            <span className="ml-2 font-semibold text-ink-soft">{list.length} item{list.length > 1 ? 's' : ''}</span>
          </p>
          <Card className="divide-y divide-line overflow-hidden">
            {list.map((i) => (
              <div key={i.kind === 'ride' ? i.ride.id : `${i.kind}-${i.booking.id}`} className={cn('flex flex-wrap items-center gap-3 p-4', i.kind === 'ride' && i.ride.status === 'requested' && 'bg-amber-50/50')}>
                <span className="w-12 shrink-0 font-mono text-sm font-bold">{timeOf(i.at)}</span>
                <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-xl', i.kind === 'ride' ? 'bg-sky-50 text-sky-700' : 'bg-surface-2')}>
                  {i.kind === 'ride' ? <Navigation className="size-4" /> : i.kind === 'pickup' ? <ArrowUpRight className="size-4" /> : <ArrowDownLeft className="size-4" />}
                </span>
                {i.kind === 'ride' ? (
                  <>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-bold">
                        Ride · {i.ride.customerName} · {i.ride.rideClassName} · {i.ride.hours} h
                        <Pill className={RIDE_STATUS[i.ride.status].tone}>{RIDE_STATUS[i.ride.status].label}</Pill>
                      </span>
                      <span className="block truncate text-sm text-ink-muted">{i.ride.pickupAddress} → {i.ride.dropoffAddress} · {i.ride.driverName ?? 'no driver'}</span>
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-2">
                      {(i.ride.status === 'requested' || i.ride.status === 'accepted') && (
                        <select className="field h-11 w-auto min-w-36 py-0 text-sm" aria-label={`Assign driver to ${i.ride.id}`} value={i.ride.driverId ?? ''}
                          onChange={(e) => e.target.value && void run(() => backend.admin.assignRide(i.ride.id, e.target.value), 'Driver assigned')}>
                          <option value="">{i.ride.driverId ? 'Reassign…' : 'Assign…'}</option>
                          {[...online, ...drivers.filter((d) => !d.online)].map((d) => <option key={d.id} value={d.id}>{d.online ? '● ' : '○ '}{d.fullName}</option>)}
                        </select>
                      )}
                      {(i.ride.status === 'requested' || i.ride.status === 'accepted') && (
                        <Button size="sm" variant="ghost" onClick={() => { setWhen(isoToLagosWall(i.ride.scheduledAt)); setMoving(i.ride); }}><CalendarClock className="size-4" /> Move</Button>
                      )}
                    </span>
                  </>
                ) : (
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold">{i.kind === 'pickup' ? 'Rental pick-up' : 'Rental return'} · {i.booking.driverInfo.fullName} · {i.booking.car.name}</span>
                    <span className="block truncate text-sm text-ink-muted">{i.kind === 'pickup' ? i.booking.pickupLocation : i.booking.returnLocation} · {i.booking.id}
                      {i.kind === 'pickup' && !i.booking.agreement ? ' · agreement not signed' : ''}{i.kind === 'pickup' && i.booking.paymentStatus === 'unpaid' ? ' · unpaid' : ''}</span>
                  </span>
                )}
              </div>
            ))}
          </Card>
        </section>
      ))}

      <Sheet open={moving !== null} onClose={() => setMoving(null)} size="sm" title={`Move ${moving?.id ?? ''}`} description="The ride goes back to drivers for the new time and the customer is told."
        footer={<Button block onClick={async () => { if (moving && (await run(() => backend.admin.rescheduleRide(moving.id, lagosWallToIso(when)), 'Ride moved — customer notified'))) setMoving(null); }}>Save new time</Button>}>
        <input className="field" type="datetime-local" step={300} value={when} onChange={(e) => setWhen(e.target.value)} aria-label="New pick-up time (Lagos)" />
      </Sheet>
    </div>
  );
};
