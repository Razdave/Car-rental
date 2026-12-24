import React, { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { CalendarClock, Car, Check, FileText, Loader2, MessageCircle, MessageSquare, Phone, Share2, UserRound, Wallet, X } from 'lucide-react';
import type { Ride } from '../../types/car';
import { backend } from '../../lib/backend';
import { useAppState } from '../../state/AppState';
import { canChangeRide, formatRideTime, formatSurge, RIDE_STATUS, rideWhen, vehicleImage } from '../../lib/rides';
import { formatNaira } from '../../utils/currency';
import { CancelRideSheet, RescheduleRideSheet, RideRoute, RideStatusPill } from '../rides/RideParts';
import { LiveMap, RateRideCard, RideChatSheet, useRidePosition } from '../rides/RideExtras';
import { shareRideTracking, SosButton } from '../safety/SosButton';
import { AddStopField, CallButton, StopList } from '../rides/RideTools';
import { VehicleImage } from '../cars/VehicleImage';
import { Button, cn, LinkButton } from '../ui/Button';
import { Card, Container, DetailHeader, EmptyState, SectionLabel } from '../ui/Layout';

const STEPS: Array<{ status: Ride['status']; label: string; at: (r: Ride) => string | null }> = [
  { status: 'requested', label: 'Requested', at: (r) => r.createdAt },
  { status: 'accepted', label: 'Driver confirmed', at: (r) => r.acceptedAt },
  { status: 'in_progress', label: 'Picked up', at: (r) => r.startedAt },
  { status: 'completed', label: 'Completed', at: (r) => r.completedAt }
];
const ORDER: Ride['status'][] = ['requested', 'accepted', 'in_progress', 'completed'];

const Timeline: React.FC<{ ride: Ride }> = ({ ride }) => {
  const reached = ORDER.indexOf(ride.status);
  return (
    <ol className="space-y-3">
      {STEPS.map((s, i) => {
        const done = ride.status !== 'cancelled' && i <= reached;
        const at = s.at(ride);
        return (
          <li key={s.status} className="flex items-center gap-3">
            <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full', done ? 'bg-ink text-white' : 'bg-surface-2 text-ink-faint')}>
              {done ? <Check className="size-4" /> : <span className="size-1.5 rounded-full bg-current" />}
            </span>
            <span className={cn('flex-1 text-sm font-bold', !done && 'text-ink-soft')}>{s.label}</span>
            {done && at && <span className="text-xs text-ink-soft">{formatRideTime(at)}</span>}
          </li>
        );
      })}
      {ride.status === 'cancelled' && (
        <li className="flex items-center gap-3">
          <span className="flex size-7 items-center justify-center rounded-full bg-brand text-white"><X className="size-4" /></span>
          <span className="text-sm font-bold text-brand">
            Cancelled{ride.cancelledBy === 'system' ? ' — no driver was available' : ride.cancelledBy === 'staff' ? ' by our team' : ''}
          </span>
        </li>
      )}
    </ol>
  );
};

export const FareBreakdown: React.FC<{ ride: Ride }> = ({ ride }) => (
  <dl className="space-y-1.5 text-sm">
    <div className="flex justify-between"><dt className="text-ink-soft">{formatNaira(ride.unitPrice)} × {ride.hours} h{ride.surgeMultiplier > 1 ? ` × ${formatSurge(ride.surgeMultiplier).slice(1)} surge` : ''}</dt><dd className="font-bold">{formatNaira(ride.baseAmount)}</dd></div>
    {ride.pickupFee > 0 && <div className="flex justify-between"><dt className="text-ink-soft">Pickup fee{ride.zoneName ? ` (${ride.zoneName})` : ''}</dt><dd className="font-bold">{formatNaira(ride.pickupFee)}</dd></div>}
    <div className="flex justify-between"><dt className="text-ink-soft">Tax (8%)</dt><dd className="font-bold">{formatNaira(ride.taxAmount)}</dd></div>
    {ride.tolls.map((t, i) => <div key={i} className="flex justify-between"><dt className="text-ink-soft">Toll: {t.name}</dt><dd className="font-bold">{formatNaira(t.amount)}</dd></div>)}
    {ride.discount > 0 && <div className="flex justify-between text-emerald-700"><dt>Promo {ride.promoCode}</dt><dd className="font-bold">−{formatNaira(ride.discount)}</dd></div>}
    <div className="flex justify-between border-t border-line pt-2 text-base"><dt className="font-bold">Total</dt><dd className="font-extrabold">{formatNaira(ride.totalAmount)}</dd></div>
  </dl>
);

export const RideDetailScreen: React.FC = () => {
  const { rideId } = useParams();
  const [params, setParams] = useSearchParams();
  const { rides, profile, upsertRide, showToast } = useAppState();
  const ride = rides.find((r) => r.id === rideId);
  const [cancelFor, setCancelFor] = useState<Ride | null>(null);
  const [rescheduleFor, setRescheduleFor] = useState<Ride | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [paying, setPaying] = useState(false);
  const live = ride?.status === 'accepted' || ride?.status === 'in_progress';
  const position = useRidePosition(ride?.id, Boolean(live));
  const chatOpen = params.get('chat') === '1' && Boolean(ride?.driverId);
  const setChat = (open: boolean) => setParams(open ? { chat: '1' } : {}, { replace: true });

  const payable = ride && ride.status !== 'cancelled' && ride.paymentStatus !== 'paid' && ride.paymentStatus !== 'refunded';
  useEffect(() => {
    if (!payable) return;
    void backend.getWallet().then((w) => setBalance(w.balance)).catch(() => setBalance(null));
  }, [payable, ride?.id]);

  if (!ride) {
    return (
      <>
        <DetailHeader fallback="/rides" title="Ride" />
        <Container className="max-w-md py-10">
          <EmptyState
            icon={<CalendarClock className="size-7" />}
            title={profile ? 'Ride not found' : 'Sign in to see this ride'}
            description={profile ? 'It may belong to another account.' : 'Rides are linked to your account.'}
            action={<LinkButton to={profile ? '/rides' : `/signin?next=/rides/${rideId}`}>{profile ? 'All rides' : 'Sign in'}</LinkButton>}
          />
        </Container>
      </>
    );
  }

  const payWithWallet = async () => {
    setPaying(true);
    try {
      upsertRide(await backend.payRideWithWallet(ride.id));
      showToast('Paid from your wallet — receipt sent', 'success');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Payment failed', 'error');
    } finally {
      setPaying(false);
    }
  };
  const shareable = ride.status === 'requested' || live;

  return (
    <>
      <DetailHeader
        fallback="/rides"
        eyebrow={ride.serviceName ? `${ride.serviceName} · ${ride.id}` : ride.id}
        title={ride.rideClassName}
        actions={live ? <SosButton rideId={ride.id} as="customer" onShareTrip={() => shareRideTracking(ride.id, showToast)} className="px-3" /> : undefined}
      />
      <Container className="max-w-4xl py-6">
        <div className="lg:grid lg:grid-cols-[1fr_320px] lg:gap-8">
          <div className="space-y-4">
            {vehicleImage(ride.rideClassId) && (
              <Card className="overflow-hidden">
                <VehicleImage src={vehicleImage(ride.rideClassId)} alt={ride.rideClassName} className="aspect-[16/8] w-full object-cover" />
                <p className="px-5 py-3 text-sm"><span className="font-extrabold">{ride.rideClassName}</span>{ride.serviceName ? <span className="text-ink-soft"> · {ride.serviceName}</span> : null}</p>
              </Card>
            )}
            <Card className="p-5">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm text-ink-muted">{ride.cancelReason && ride.status === 'cancelled' ? ride.cancelReason : RIDE_STATUS[ride.status].customer}</p>
                <RideStatusPill ride={ride} />
              </div>
              <div className="mt-5"><RideRoute ride={ride} /></div>
              <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-line pt-4 text-sm">
                <div className="col-span-3 sm:col-span-1"><dt className="text-xs font-bold uppercase text-ink-soft">Pick-up</dt><dd className="font-bold">{rideWhen(ride)}</dd></div>
                <div><dt className="text-xs font-bold uppercase text-ink-soft">Booked for</dt><dd className="font-bold">{ride.hours} h</dd></div>
                <div><dt className="text-xs font-bold uppercase text-ink-soft">Passengers</dt><dd className="font-bold">{ride.passengers}</dd></div>
              </dl>
              {ride.notes && <p className="mt-4 rounded-2xl bg-surface-2 p-3 text-sm"><span className="font-bold">Notes: </span>{ride.notes}</p>}
            </Card>

            {ride.driverName && ride.status !== 'cancelled' && (
              <Card className="p-4">
                <div className="flex items-center gap-3">
                  <span className="flex size-12 items-center justify-center rounded-full bg-surface-2"><UserRound className="size-6" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">Your driver</p>
                    <p className="truncate font-extrabold">{ride.driverName}</p>
                    {ride.driverVehicle && <p className="flex items-center gap-1.5 truncate text-sm text-ink-muted"><Car className="size-4 shrink-0" /> {ride.driverVehicle}</p>}
                  </div>
                </div>
                {live && (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <Button variant="secondary" onClick={() => setChat(true)}><MessageCircle className="size-4" /> Chat</Button>
                    <CallButton ride={ride} className="min-h-12 rounded-2xl" />
                  </div>
                )}
              </Card>
            )}

            {(ride.stops.length > 0 || ['requested', 'accepted', 'in_progress'].includes(ride.status)) && (
              <Card className="space-y-3 p-5">
                <SectionLabel className="mb-0">Stops{ride.stops.length ? ` (${ride.stops.length})` : ''}</SectionLabel>
                <StopList stops={ride.stops} onRemove={['requested', 'accepted', 'in_progress'].includes(ride.status) ? (i) => void backend.removeRideStop(ride.id, i).then(upsertRide).catch((e) => showToast(e.message, 'error')) : undefined} />
                {['requested', 'accepted', 'in_progress'].includes(ride.status) && (
                  <>
                    <AddStopField count={ride.stops.length} label={ride.status === 'in_progress' ? 'Add a stop now' : 'Add a stop'}
                      onAdd={(a) => backend.addRideStop(ride.id, a).then((r) => { upsertRide(r); showToast(ride.driverId ? 'Stop added — your driver has been told' : 'Stop added', 'success'); }).catch((e) => showToast(e.message, 'error'))} />
                    <p className="text-xs text-ink-soft">Stops are included in your booked hours ({ride.hours} h). Going over may need extra time — message us.</p>
                  </>
                )}
              </Card>
            )}

            {live && (
              <Card className="p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <SectionLabel className="mb-0">Live location</SectionLabel>
                  <Button size="sm" variant="ghost" onClick={() => void shareRideTracking(ride.id, showToast)}><Share2 className="size-4" /> Share trip</Button>
                </div>
                <LiveMap position={position} waitingText="Your driver’s location appears here once they start sharing it from the driver app." />
              </Card>
            )}

            {ride.status === 'completed' && <RateRideCard ride={ride} />}

            <Card className="p-5">
              <SectionLabel>Progress</SectionLabel>
              <Timeline ride={ride} />
            </Card>
          </div>

          <div className="mt-4 space-y-4 lg:mt-0">
            <Card className="p-5">
              <SectionLabel>Fare</SectionLabel>
              <FareBreakdown ride={ride} />
              <p className="mt-2 text-xs text-ink-soft">
                Payment: <span className="font-bold capitalize">{ride.paymentStatus}</span>
                {ride.paymentMethod ? ` · ${ride.paymentMethod}` : ''}
              </p>
              {payable && (
                <div className="mt-3 space-y-2 border-t border-line pt-3">
                  <Button block variant="dark" disabled={paying || balance === null || balance < ride.totalAmount} onClick={() => void payWithWallet()}>
                    {paying ? <Loader2 className="size-4 animate-spin" /> : <Wallet className="size-4" />} Pay from wallet
                  </Button>
                  <p className="text-center text-xs text-ink-soft">
                    {balance === null ? '…' : `Wallet balance ${formatNaira(balance)}`}
                    {balance !== null && balance < ride.totalAmount && <> · <Link to="/wallet" className="font-bold text-brand underline">Top up</Link></>}
                    {' · or pay the driver or our team after the ride'}
                  </p>
                </div>
              )}
              <LinkButton to={`/invoice/ride/${ride.id}`} variant="ghost" size="sm" block className="mt-2"><FileText className="size-4" /> Invoice</LinkButton>
            </Card>

            <div className="grid gap-2">
              {shareable && !live && (
                <Button variant="secondary" block onClick={() => void shareRideTracking(ride.id, showToast)}><Share2 className="size-4" /> Share trip link</Button>
              )}
              {canChangeRide(ride) && (
                <>
                  <Button variant="secondary" block onClick={() => setRescheduleFor(ride)}><CalendarClock className="size-4" /> Change time</Button>
                  <Button variant="danger" block onClick={() => setCancelFor(ride)}><X className="size-4" /> Cancel ride</Button>
                </>
              )}
              <LinkButton to="/messages" variant="ghost" block><MessageSquare className="size-4" /> Message the team</LinkButton>
              {!canChangeRide(ride) && ride.status !== 'in_progress' && <LinkButton to="/rides/new" variant="dark" block>Request another ride</LinkButton>}
            </div>
          </div>
        </div>
      </Container>
      <CancelRideSheet ride={cancelFor} onClose={() => setCancelFor(null)} />
      <RescheduleRideSheet ride={rescheduleFor} onClose={() => setRescheduleFor(null)} />
      <RideChatSheet ride={chatOpen ? ride : null} viewer="customer" onClose={() => setChat(false)} />
    </>
  );
};
