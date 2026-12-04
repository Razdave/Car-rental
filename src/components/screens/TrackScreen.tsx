import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Car, Loader2, MapPinOff } from 'lucide-react';
import type { TrackedRide } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatRideTime, RIDE_STATUS } from '../../lib/rides';
import { Logo } from '../layout/AppShell';
import { RideRoute } from '../rides/RideParts';
import { LiveMap } from '../rides/RideExtras';
import { cn } from '../ui/Button';
import { Card, Container } from '../ui/Layout';

/** Public page behind a share link: live position and status only — no phone numbers or prices. */
export const TrackScreen: React.FC = () => {
  const { token = '' } = useParams();
  const [ride, setRide] = useState<TrackedRide | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => backend.getTrackedRide(token).then((r) => live && setRide(r)).catch(() => live && setRide({ expired: true }));
    void load();
    const t = window.setInterval(load, 10000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [token]);

  return (
    <div className="min-h-dvh bg-surface">
      <header className="pt-safe border-b border-line bg-white">
        <Container className="flex h-16 items-center"><Logo /></Container>
      </header>
      <Container className="max-w-xl py-6">
        {!ride ? (
          <div className="flex justify-center py-20"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>
        ) : ride.expired ? (
          <Card className="p-8 text-center">
            <MapPinOff className="mx-auto size-10 text-ink-soft" />
            <h1 className="mt-3 text-xl font-extrabold">This tracking link has ended</h1>
            <p className="mt-1 text-sm text-ink-soft">Links stop working when the ride is cancelled or an hour after it finishes.</p>
          </Card>
        ) : (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-semibold text-ink-soft">Live trip</p>
              <h1 className="text-2xl font-extrabold">{ride.passengerFirstName}’s ride</h1>
            </div>
            <Card className="p-5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-bold">{ride.rideClassName}</p>
                <span className={cn('rounded-full px-2.5 py-1 text-xs font-bold', RIDE_STATUS[ride.status!].tone)}>{RIDE_STATUS[ride.status!].label}</span>
              </div>
              <div className="mt-4"><RideRoute ride={{ pickupAddress: ride.pickupAddress!, dropoffAddress: ride.dropoffAddress! }} /></div>
              <p className="mt-4 text-sm text-ink-muted">
                {ride.status === 'completed' && ride.completedAt ? `Arrived ${formatRideTime(ride.completedAt)}`
                  : ride.startedAt ? `Picked up ${formatRideTime(ride.startedAt)}`
                  : ride.isAsap ? 'Pick-up as soon as possible' : `Pick-up ${formatRideTime(ride.scheduledAt!)}`}
              </p>
              {ride.driverFirstName && (
                <p className="mt-2 flex items-center gap-2 text-sm">
                  <Car className="size-4 text-ink-soft" /> Driver <span className="font-bold">{ride.driverFirstName}</span>{ride.driverVehicle ? ` · ${ride.driverVehicle}` : ''}
                </p>
              )}
            </Card>
            {(ride.status === 'accepted' || ride.status === 'in_progress') && (
              <Card className="p-4">
                <LiveMap position={ride.position ?? null} waitingText="The driver’s location appears here once they start sharing it." />
              </Card>
            )}
            <p className="text-center text-xs text-ink-soft">Updates every 10 seconds. Shared by the passenger through Aurevon.</p>
          </div>
        )}
      </Container>
    </div>
  );
};
