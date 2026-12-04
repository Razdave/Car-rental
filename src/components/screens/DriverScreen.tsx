import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { BellRing, CarFront, Check, Coins, FileCheck2, LocateFixed, LocateOff, Loader2, MessageCircle, Phone, Play, Power, ShieldAlert, Star, Undo2, X } from 'lucide-react';
import type { DriverDocument, Ride, RideRating, TollGate } from '../../types/car';
import { backend } from '../../lib/backend';
import { enablePush, pushEnabled, pushSupported } from '../../lib/push';
import { formatRideTime } from '../../lib/rides';
import { useAppState } from '../../state/AppState';
import { formatNaira } from '../../utils/currency';
import { RideMeta, RideRoute, RideStatusPill } from '../rides/RideParts';
import { RideChatSheet, Stars } from '../rides/RideExtras';
import { CallButton, heatCircles, HeatLegend, StopList } from '../rides/RideTools';
import { TileMap } from '../map/TileMap';
import type { HeatCell } from '../../types/car';
import { SosButton } from '../safety/SosButton';
import { Button, cn, LinkButton } from '../ui/Button';
import { Card, Container, EmptyState, PageTitle, SectionLabel } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';

const DECLINE_REASONS = ['Too far away', 'Not free at that time', 'Vehicle unavailable', 'Other'];

/**
 * While the driver has an accepted or in-progress ride, stream the device's GPS position to it
 * (the server keeps at most one point every 4 s). The customer sees it live and on share links.
 */
/** While online (no ride), send the position about every 30 s so dispatch sees available drivers on the map. */
function useIdleLocation(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !('geolocation' in navigator)) return;
    const watch = navigator.geolocation.watchPosition(
      (p) => void backend.driver.updateLocation(p.coords.latitude, p.coords.longitude, p.coords.heading).catch(() => {}),
      () => {},
      { enableHighAccuracy: false, maximumAge: 30000, timeout: 30000 }
    );
    return () => navigator.geolocation.clearWatch(watch);
  }, [enabled]);
}

function useLocationSharing(rideIds: string[]) {
  const [state, setState] = useState<'off' | 'on' | 'denied' | 'unsupported'>('off');
  const ids = useRef(rideIds);
  ids.current = rideIds;
  const active = rideIds.length > 0;
  useEffect(() => {
    if (!active) {
      setState('off');
      return;
    }
    if (!('geolocation' in navigator)) {
      setState('unsupported');
      return;
    }
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        setState('on');
        for (const id of ids.current) {
          void backend.driver
            .postPosition(id, {
              lat: p.coords.latitude, lng: p.coords.longitude, heading: p.coords.heading,
              speedKmh: p.coords.speed == null ? null : p.coords.speed * 3.6, accuracyM: p.coords.accuracy
            })
            .catch(() => {});
        }
      },
      (e) => setState(e.code === e.PERMISSION_DENIED ? 'denied' : 'off'),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(watch);
  }, [active]);
  return state;
}

/** Driver app: go online, accept or decline requests, then start and complete accepted rides. */
export const DriverScreen: React.FC = () => {
  const { profile, authReady, isDriver, isStaff, setProfile, showToast } = useAppState();
  // In the device demo the signed-in admin plays the demo driver; with Supabase this is drivers only.
  const allowed = isDriver || (backend.isDemo && isStaff);
  const [open, setOpen] = useState<Ride[]>([]);
  const [mine, setMine] = useState<Ride[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [declining, setDeclining] = useState<Ride | null>(null);
  const [reason, setReason] = useState(DECLINE_REASONS[0]);
  const [push, setPush] = useState(pushEnabled());
  const [ratings, setRatings] = useState<RideRating[]>([]);
  const [params, setParams] = useSearchParams();
  const online = Boolean(profile?.driverOnline);
  const activeIds = mine.filter((r) => r.status === 'accepted' || r.status === 'in_progress').map((r) => r.id);
  const location = useLocationSharing(allowed ? activeIds : []);
  const chatRide = mine.find((r) => r.id === params.get('chat')) ?? null;
  const [docs, setDocs] = useState<DriverDocument[] | null>(null);
  const [tolls, setTolls] = useState<TollGate[]>([]);
  const [heat, setHeat] = useState<HeatCell[] | null>(null);
  useEffect(() => {
    if (!allowed || !online) return;
    const load = () => void backend.demandHeatmap(2).then(setHeat).catch(() => setHeat([]));
    load();
    const t = window.setInterval(load, 120000);
    return () => window.clearInterval(t);
  }, [allowed, online]);
  useIdleLocation(allowed && online);
  useEffect(() => {
    if (!allowed) return;
    void backend.driver.listDocuments().then(setDocs).catch(() => setDocs([]));
    void backend.listTollGates().then(setTolls).catch(() => {});
  }, [allowed]);
  const today = new Date().toISOString().slice(0, 10);
  const docsOk = docs !== null && (['licence', 'vehicle_registration', 'insurance', 'roadworthiness'] as const)
    .every((k) => docs.some((d) => d.kind === k && d.status === 'approved' && (!d.expiry || d.expiry >= today)));

  const reload = useCallback(async () => {
    try {
      const [o, m, rt] = await Promise.all([backend.driver.listOpenRequests(), backend.driver.listMyRides(), backend.driver.listMyRatings()]);
      setOpen(o);
      setMine(m);
      setRatings(rt);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not load rides', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!allowed) return;
    void reload();
    const off = backend.driver.onChange(() => void reload());
    const poll = window.setInterval(() => void reload(), 60000); // also drops requests whose time has passed
    return () => {
      off();
      window.clearInterval(poll);
    };
  }, [allowed, reload]);

  if (!authReady) return <div className="flex justify-center py-20"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>;
  if (!profile) return <Navigate to="/signin?next=/driver" replace />;
  if (!allowed) {
    return (
      <Container className="max-w-md py-16">
        <EmptyState
          icon={<ShieldAlert className="size-7" />}
          title="Driver accounts only"
          description={isStaff ? 'Staff assign rides from the dashboard’s Rides tab.' : 'Ask an admin to set up your driver account.'}
          action={<LinkButton to={isStaff ? '/admin?tab=rides' : '/'} variant="dark">{isStaff ? 'Open dispatch' : 'Back to the site'}</LinkButton>}
        />
      </Container>
    );
  }

  const act = async (id: string, action: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await action();
      showToast(done, 'success');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'That didn’t work', 'error');
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const toggleOnline = async () => {
    setBusy('online');
    try {
      setProfile(await backend.driver.setOnline(!online));
      showToast(online ? 'You’re offline — no new requests' : 'You’re online — new requests will appear here', online ? 'default' : 'success');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Couldn’t change your status', 'error');
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const turnOnPush = async () => {
    const ok = await enablePush();
    setPush(ok);
    showToast(ok ? 'You’ll get a notification for each new request' : 'Notifications are blocked or not supported on this browser', ok ? 'success' : 'error');
  };

  const current = mine.filter((r) => r.status === 'accepted' || r.status === 'in_progress').sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const history = mine.filter((r) => r.status === 'completed');
  const earned = history.reduce((s, r) => s + r.totalAmount, 0);

  return (
    <Container className="max-w-4xl pb-10">
      <PageTitle
        title="Driver"
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2">
            {backend.isDemo ? 'Demo: you’re acting as driver Tunde Bakare' : profile.fullName}
            {profile.driverRatingAvg !== null && (
              <span className="inline-flex items-center gap-1 font-bold text-ink">
                <Star className="size-4 fill-amber-400 text-amber-400" /> {profile.driverRatingAvg.toFixed(2)} ({profile.driverRatingCount})
              </span>
            )}
          </span>
        }
        action={
          <Button variant={online ? 'primary' : 'dark'} disabled={busy === 'online'} onClick={() => void toggleOnline()} aria-pressed={online}>
            {busy === 'online' ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />} {online ? 'Online' : 'Go online'}
          </Button>
        }
      />

      {docs !== null && !docsOk && (
        <Card className="mb-3 flex flex-wrap items-center gap-3 border-amber-200 bg-amber-50 p-4">
          <FileCheck2 className="size-5 text-amber-800" />
          <p className="min-w-0 flex-1 text-sm text-amber-900">
            <span className="font-bold">Documents needed.</span> Upload your licence, vehicle registration, insurance and roadworthiness certificate. You can go online once they’re approved.
          </p>
          <Link to="/driver/documents" className="inline-flex min-h-11 items-center rounded-xl bg-ink px-4 text-sm font-bold text-white">Upload documents</Link>
        </Card>
      )}

      {!profile.vehiclePlate && (
        <Card className="mb-3 flex flex-wrap items-center gap-3 p-4">
          <CarFront className="size-5 text-brand" />
          <p className="min-w-0 flex-1 text-sm">Add your vehicle’s model, colour and plate so passengers can spot you.</p>
          <Link to="/profile?edit=1" className="inline-flex min-h-11 items-center rounded-xl border border-line bg-white px-4 text-sm font-bold hover:bg-surface-2">Add vehicle</Link>
        </Card>
      )}

      {activeIds.length > 0 && (
        <p className={cn('mb-3 flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold', location === 'on' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900')} role="status">
          {location === 'on' ? <LocateFixed className="size-4 shrink-0" /> : <LocateOff className="size-4 shrink-0" />}
          {location === 'on'
            ? 'Sharing your location with your passenger while this page is open.'
            : location === 'denied'
              ? 'Location is blocked. Allow location for this site so passengers can track their ride.'
              : location === 'unsupported'
                ? 'This browser can’t share location.'
                : 'Waiting for your location…'}
        </p>
      )}

      {pushSupported() && !push && (
        <Card className="mb-5 flex flex-wrap items-center gap-3 p-4">
          <BellRing className="size-5 text-brand" />
          <p className="min-w-0 flex-1 text-sm">Turn on notifications so you hear about new requests even when this page is closed.</p>
          <Button size="sm" variant="secondary" onClick={() => void turnOnPush()}>Turn on</Button>
        </Card>
      )}

      <div className="mb-6 grid grid-cols-3 gap-3">
        {[
          { label: 'Requests', value: online ? open.length : '—' },
          { label: 'Upcoming', value: current.length },
          { label: 'Completed', value: history.length, hint: formatNaira(earned) }
        ].map((s) => (
          <Card key={s.label} className="p-3 text-center">
            <p className="text-lg font-extrabold">{s.value}</p>
            <p className="text-xs text-ink-soft">{s.label}{s.hint ? ` · ${s.hint}` : ''}</p>
          </Card>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>
      ) : (
        <div className="space-y-8">
          <section>
            <SectionLabel>Your rides</SectionLabel>
            {current.length === 0 ? (
              <p className="rounded-3xl border border-dashed border-line p-5 text-sm text-ink-soft">No accepted rides. Accept a request below and it appears here.</p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {current.map((r) => (
                  <Card key={r.id} className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{r.rideClassName} · {r.id}</p>
                      <RideStatusPill ride={r} />
                    </div>
                    <div className="mt-2"><RideRoute ride={r} compact /></div>
                    <div className="mt-2"><RideMeta ride={r} /></div>
                    <p className="mt-2 text-sm"><span className="font-bold">{r.customerName}</span>{r.customerPhone ? ` · ${r.customerPhone}` : ''}</p>
                    {r.stops.length > 0 && (
                      <div className="mt-3">
                        <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-ink-soft">Stops before the drop-off</p>
                        <StopList stops={r.stops} busy={busy === r.id}
                          onMark={r.status === 'in_progress' ? (i, st) => void act(r.id, () => backend.driver.setStopStatus(r.id, i, st), st === 'done' ? 'Stop done' : 'Stop skipped') : undefined} />
                      </div>
                    )}
                    {r.notes && <p className="mt-1 text-sm text-ink-muted">“{r.notes}”</p>}
                    <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
                      {r.status === 'accepted' && (
                        <Button size="sm" disabled={busy === r.id} onClick={() => void act(r.id, () => backend.driver.startRide(r.id), 'Ride started — have a good trip')}>
                          <Play className="size-4" /> Start ride
                        </Button>
                      )}
                      {r.status === 'in_progress' && (
                        <Button size="sm" disabled={busy === r.id} onClick={() => void act(r.id, () => backend.driver.completeRide(r.id), 'Ride completed — receipt sent to the customer')}>
                          <Check className="size-4" /> Complete
                        </Button>
                      )}
                      <CallButton ride={r} variant="secondary" />
                      <Button size="sm" variant="secondary" onClick={() => setParams({ chat: r.id }, { replace: true })}>
                        <MessageCircle className="size-4" /> Chat
                      </Button>
                      <SosButton rideId={r.id} as="driver" />
                      {tolls.length > 0 && (
                        <label className="inline-flex items-center">
                          <span className="sr-only">Add a toll to ride {r.id}</span>
                          <select className="field h-11 w-auto py-0 text-sm" value="" onChange={(e) => {
                            const gate = e.target.value;
                            if (gate) void act(r.id, () => backend.driver.addToll(r.id, gate), 'Toll added to the fare');
                          }}>
                            <option value="">+ Toll</option>
                            {[...tolls].sort((a, b) => Number(b.zoneId === r.zoneId) - Number(a.zoneId === r.zoneId)).map((t) => <option key={t.id} value={t.id}>{t.name} · {formatNaira(t.amount)}</option>)}
                          </select>
                        </label>
                      )}
                      {r.tollAmount > 0 && (
                        <p className="flex w-full items-center gap-1.5 text-sm text-ink-muted"><Coins className="size-4" /> Tolls {formatNaira(r.tollAmount)}: {r.tolls.map((t) => t.name).join(', ')}</p>
                      )}
                      {r.status === 'accepted' && (
                        <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => void act(r.id, () => backend.driver.rejectRide(r.id, 'Released by driver'), 'Ride released — it’s been offered to other drivers')}>
                          <Undo2 className="size-4" /> Can’t make it
                        </Button>
                      )}
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>

          {online && heat && heat.length > 0 && (
            <section>
              <SectionLabel>Where riders are booking (last 2 hours)</SectionLabel>
              <Card className="space-y-2 p-3">
                <TileMap ariaLabel="Demand heat map" className="h-64" fitKey={`heat-${heat.length}`} circles={heatCircles(heat)} />
                <HeatLegend />
                <p className="text-xs text-ink-soft">Darker = more requests. Only areas with two or more requests are shown, so no single pick-up is revealed.</p>
              </Card>
            </section>
          )}

          <section>
            <SectionLabel>New requests</SectionLabel>
            {!online ? (
              <EmptyState icon={<Power className="size-7" />} title="You’re offline" description="Go online to see ride requests and get notified about new ones." action={<Button onClick={() => void toggleOnline()}>Go online</Button>} />
            ) : open.length === 0 ? (
              <EmptyState icon={<CarFront className="size-7" />} title="No requests right now" description="New requests appear here instantly. Keep this page open or turn on notifications." />
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {open.map((r) => (
                  <Card key={r.id} className={cn('p-4', r.isAsap && 'ring-2 ring-brand')}>
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{r.serviceName ? `${r.serviceName} · ` : ''}{r.rideClassName} · {r.customerName || 'Customer'}</p>
                      <p className="shrink-0 font-extrabold">{formatNaira(r.totalAmount)}</p>
                    </div>
                    {r.isAsap && <p className="mt-1 text-xs font-extrabold uppercase tracking-wider text-brand">Pick-up now</p>}
                    <div className="mt-2"><RideRoute ride={r} compact /></div>
                    {r.stops.length > 0 && <p className="mt-1 text-sm text-ink-muted">+ {r.stops.length} stop{r.stops.length > 1 ? 's' : ''}: {r.stops.map((st) => st.address).join(' · ')}</p>}
                    <div className="mt-2"><RideMeta ride={r} /></div>
                    {r.notes && <p className="mt-1 text-sm text-ink-muted">“{r.notes}”</p>}
                    <div className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3">
                      <Button size="sm" variant="secondary" disabled={busy === r.id} onClick={() => { setReason(DECLINE_REASONS[0]); setDeclining(r); }}>
                        <X className="size-4" /> Decline
                      </Button>
                      <Button size="sm" disabled={busy === r.id} onClick={() => void act(r.id, () => backend.driver.acceptRide(r.id), 'Ride accepted — the customer has been notified')}>
                        {busy === r.id ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Accept
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>

          {history.length > 0 && (
            <section>
              <SectionLabel>Completed</SectionLabel>
              <Card className="divide-y divide-line overflow-hidden">
                {history.slice(0, 30).map((r) => {
                  const rating = ratings.find((x) => x.rideId === r.id);
                  return (
                    <div key={r.id} className="flex items-center justify-between gap-3 p-4 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-bold">{r.pickupAddress} → {r.dropoffAddress}</span>
                        <span className="block text-ink-soft">{r.id} · {formatRideTime(r.scheduledAt)} · {r.hours} h</span>
                        {rating && (
                          <span className="mt-0.5 flex items-center gap-2">
                            <Stars value={rating.rating} />
                            {rating.comment && <span className="truncate text-ink-muted">“{rating.comment}”</span>}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 font-bold">{formatNaira(r.totalAmount)}</span>
                    </div>
                  );
                })}
              </Card>
            </section>
          )}
        </div>
      )}

      <RideChatSheet ride={chatRide} viewer="driver" onClose={() => setParams({}, { replace: true })} />
      <Sheet
        open={declining !== null}
        onClose={() => setDeclining(null)}
        size="sm"
        title="Decline this request?"
        description="It will be hidden from your list and stay open for other drivers."
        footer={
          <Button
            block
            onClick={() => {
              const r = declining!;
              setDeclining(null);
              void act(r.id, () => backend.driver.rejectRide(r.id, reason), 'Request declined');
            }}
          >
            Decline request
          </Button>
        }
      >
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Reason">
          {DECLINE_REASONS.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={reason === r} onClick={() => setReason(r)}
              className={cn('min-h-11 rounded-xl border px-4 text-sm font-bold', reason === r ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
              {r}
            </button>
          ))}
        </div>
      </Sheet>
    </Container>
  );
};
