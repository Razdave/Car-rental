import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowDown, CalendarClock, ChevronRight, Clock, Users } from 'lucide-react';
import type { Ride } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatRideTime, isoToLagosWall, lagosWallToIso, RIDE_STATUS, rideWhen, scheduleBounds, vehicleImage } from '../../lib/rides';
import { formatNaira } from '../../utils/currency';
import { useAppState } from '../../state/AppState';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { VehicleImage } from '../cars/VehicleImage';

export const RideStatusPill: React.FC<{ ride: Ride; className?: string }> = ({ ride, className }) => (
  <span className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold', RIDE_STATUS[ride.status].tone, className)}>
    {(ride.status === 'requested' || ride.status === 'in_progress') && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
    {RIDE_STATUS[ride.status].label}
  </span>
);

/** Pick-up → drop-off with a connecting line. */
export const RideRoute: React.FC<{ ride: Pick<Ride, 'pickupAddress' | 'dropoffAddress'>; compact?: boolean }> = ({ ride, compact }) => (
  <div className={cn('grid grid-cols-[16px_1fr] gap-x-3', compact ? 'text-sm' : 'text-[15px]')}>
    <span className="mt-1.5 size-2.5 rounded-full bg-ink ring-4 ring-surface-2" aria-hidden="true" />
    <p className="min-w-0 font-semibold"><span className="sr-only">From </span>{ride.pickupAddress}</p>
    <span className="flex justify-center py-0.5 text-ink-faint" aria-hidden="true"><ArrowDown className="size-3.5" /></span>
    <span />
    <span className="mt-1.5 size-2.5 rounded-sm bg-brand ring-4 ring-brand-soft" aria-hidden="true" />
    <p className="min-w-0 font-semibold"><span className="sr-only">To </span>{ride.dropoffAddress}</p>
  </div>
);

export const RideMeta: React.FC<{ ride: Ride }> = ({ ride }) => (
  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-soft">
    <span className="inline-flex items-center gap-1"><CalendarClock className="size-4" /> {rideWhen(ride)}</span>
    <span className="inline-flex items-center gap-1"><Clock className="size-4" /> {ride.hours} h</span>
    <span className="inline-flex items-center gap-1"><Users className="size-4" /> {ride.passengers}</span>
  </p>
);

export const RideCard: React.FC<{ ride: Ride }> = ({ ride }) => (
  <Link to={`/rides/${ride.id}`} className="block rounded-3xl border border-line bg-white p-4 shadow-card transition-shadow hover:shadow-lift">
    <div className="flex items-start justify-between gap-3">
      {vehicleImage(ride.rideClassId) && <VehicleImage src={vehicleImage(ride.rideClassId)} alt="" className="h-16 w-24 shrink-0 rounded-xl object-cover" />}
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{ride.serviceName ? `${ride.serviceName} · ` : ''}{ride.id}</p>
        <p className="mt-0.5 font-extrabold">{ride.rideClassName}</p>
        <div className="mt-2"><RideRoute ride={ride} compact /></div>
      </div>
      <RideStatusPill ride={ride} />
    </div>
    <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
      <RideMeta ride={ride} />
      <span className="flex shrink-0 items-center gap-1 font-extrabold">
        {formatNaira(ride.totalAmount)} <ChevronRight className="size-4 text-ink-faint" />
      </span>
    </div>
    {ride.driverName && ride.status !== 'cancelled' && (
      <p className="mt-2 text-sm text-ink-muted">Driver: <span className="font-bold text-ink">{ride.driverName}</span></p>
    )}
  </Link>
);

export const CancelRideSheet: React.FC<{ ride: Ride | null; onClose: () => void }> = ({ ride, onClose }) => {
  const { upsertRide, showToast } = useAppState();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setReason(''), [ride?.id]);
  const cancel = async () => {
    if (!ride) return;
    setBusy(true);
    try {
      upsertRide(await backend.cancelRide(ride.id, reason));
      showToast('Ride cancelled — a confirmation has been sent');
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not cancel the ride', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={ride !== null}
      onClose={onClose}
      size="sm"
      title="Cancel this ride?"
      footer={
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={onClose}>Keep ride</Button>
          <Button disabled={busy} onClick={() => void cancel()}>Yes, cancel</Button>
        </div>
      }
    >
      {ride && (
        <div className="space-y-4">
          <div className="flex gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand"><AlertTriangle className="size-5" /></span>
            <p className="text-sm leading-relaxed text-ink-muted">
              Your {ride.rideClassName} {ride.isAsap ? 'requested just now' : `on ${formatRideTime(ride.scheduledAt)}`} will be cancelled
              {ride.driverName ? ` and ${ride.driverName} will be told` : ''}.
            </p>
          </div>
          <Field label="Reason (optional)">
            <input className="field" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Plans changed" />
          </Field>
        </div>
      )}
    </Sheet>
  );
};

export const RescheduleRideSheet: React.FC<{ ride: Ride | null; onClose: () => void }> = ({ ride, onClose }) => {
  const { upsertRide, showToast } = useAppState();
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false);
  const bounds = scheduleBounds();
  useEffect(() => {
    if (ride) setWhen(ride.isAsap ? bounds.min : isoToLagosWall(ride.scheduledAt));
  }, [ride?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!ride || !when) return;
    setBusy(true);
    try {
      upsertRide(await backend.rescheduleRide(ride.id, lagosWallToIso(when)));
      showToast('Ride rescheduled — we’re confirming a driver for the new time', 'success');
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not reschedule the ride', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={ride !== null}
      onClose={onClose}
      size="sm"
      title="Change pick-up time"
      description={ride?.driverName ? `${ride.driverName} will be released, and the ride offered to drivers free at the new time.` : 'We’ll offer the ride to drivers at the new time.'}
      footer={<Button block size="lg" disabled={busy || !when} onClick={() => void save()}>Save new time</Button>}
    >
      <Field label="New pick-up time" hint="Lagos time (WAT). At least 30 minutes from now.">
        <input className="field" type="datetime-local" min={bounds.min} max={bounds.max} step={300} value={when} onChange={(e) => setWhen(e.target.value)} />
      </Field>
    </Sheet>
  );
};
