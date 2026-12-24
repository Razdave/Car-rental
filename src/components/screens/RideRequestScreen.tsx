import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AddStopField, StopList } from '../rides/RideTools';
import { PHOTO_CREDITS } from '../../data/photoCredits';
import { CalendarClock, CalendarHeart, Check, MapPinned, PlaneLanding, LocateFixed, Loader2, MapPin, Minus, Plus, TicketPercent, TrendingUp, X, Zap } from 'lucide-react';
import type { RideClass, RideService, ServiceZone, ZoneFare } from '../../types/car';
import { backend } from '../../lib/backend';
import { formatSurge, lagosWallToIso, MAX_RIDE_HOURS, quoteRide, rideRateFor, scheduleBounds, vehicleImage, vehiclesFor, zoneForPoint } from '../../lib/rides';
import { currentPosition } from '../../lib/share';
import { TileMap } from '../map/TileMap';
import { VehicleImage } from '../cars/VehicleImage';
import { useAppState } from '../../state/AppState';
import { formatNaira } from '../../utils/currency';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, Container, DetailHeader, MobileActionBar, SectionLabel } from '../ui/Layout';

const Stepper: React.FC<{ label: string; value: number; min: number; max: number; onChange: (v: number) => void; unit: (v: number) => string }> = ({
  label, value, min, max, onChange, unit
}) => (
  <div>
    <p className="mb-1.5 text-sm font-bold text-ink-muted">{label}</p>
    <div className="flex items-center justify-between rounded-2xl border border-line bg-white p-1.5">
      <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)} className="flex size-11 items-center justify-center rounded-xl hover:bg-surface-2 disabled:opacity-40">
        <Minus className="size-4" />
      </button>
      <span className="font-extrabold" aria-live="polite">{unit(value)}</span>
      <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)} className="flex size-11 items-center justify-center rounded-xl hover:bg-surface-2 disabled:opacity-40">
        <Plus className="size-4" />
      </button>
    </div>
  </div>
);

/** Request a chauffeur: vehicle class, route, now or scheduled, hours, passengers, contact. */
export const RideRequestScreen: React.FC = () => {
  const { profile, authReady, upsertRide, showToast, pickupLocation } = useAppState();
  const navigate = useNavigate();
  const location = useLocation();
  const [classes, setClasses] = useState<RideClass[]>([]);
  const [classId, setClassId] = useState('');
  const [services, setServices] = useState<RideService[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [params] = useSearchParams();
  // Prefill from the account panel's quick-book form (/rides/new?pickup=…&dropoff=…&zone=…&class=…).
  const [pickup, setPickup] = useState(params.get('pickup') ?? '');
  const [dropoff, setDropoff] = useState(params.get('dropoff') ?? '');
  const pickupAddressRef = useRef<HTMLInputElement>(null);
  const dropoffAddressRef = useRef<HTMLInputElement>(null);
  const [stops, setStops] = useState<string[]>([]);
  const [timing, setTiming] = useState<'now' | 'later'>('now');
  const bounds = scheduleBounds();
  const [when, setWhen] = useState(bounds.min);
  const [hours, setHours] = useState(2);
  const [passengers, setPassengers] = useState(1);
  const [notes, setNotes] = useState('');
  const [contact, setContact] = useState({ fullName: '', phone: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [surge, setSurge] = useState(1);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [zoneFares, setZoneFares] = useState<ZoneFare[]>([]);
  const [zoneId, setZoneId] = useState('');
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [locating, setLocating] = useState(false);
  useEffect(() => {
    void backend.listZones().then(({ zones: z, fares }) => {
      setZones(z);
      setZoneFares(fares);
      // Default to the area of the customer's chosen hub city.
      const city = pickupLocation.split(' - ')[0];
      setZoneId((id) => id || (z.some((x) => x.id === params.get('zone')) ? params.get('zone')! : '') || z.find((x) => x.city === city && x.radiusKm > 5)?.id || z[0]?.id || '');
    }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A pin decides the area itself (and must be inside one).
  const pinZone = pin ? zoneForPoint(zones, pin.lat, pin.lng) : null;
  const zone = pin ? pinZone : zones.find((z) => z.id === zoneId) ?? null;
  const placePin = (lat: number, lng: number) => {
    setPin({ lat, lng });
    const z = zoneForPoint(zones, lat, lng);
    if (z) setZoneId(z.id);
  };
  const locateMe = async () => {
    setLocating(true);
    const p = await currentPosition();
    setLocating(false);
    if (!p) return showToast('Couldn’t get your location — allow location access or choose your area', 'error');
    placePin(p.coords.latitude, p.coords.longitude);
    setShowMap(true);
  };
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState<{ code: string; rate: number } | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const scheduledIso = timing === 'now' ? null : lagosWallToIso(when);

  // Demand pricing for the chosen time (refreshed every minute while the form is open).
  useEffect(() => {
    let live = true;
    const load = () => backend.currentSurge(scheduledIso).then((m) => live && setSurge(m)).catch(() => {});
    void load();
    const t = window.setInterval(load, 60000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [scheduledIso]);

  useEffect(() => {
    Promise.all([backend.listRideClasses(), backend.listRideServices()]).then(([list, svc]) => {
      setClasses(list);
      setServices(svc);
      const wanted = svc.find((s) => s.id === params.get('service')) ?? svc[0];
      setServiceId((id) => id || wanted?.id || '');
      const offered = wanted?.vehicles.map((v) => v.rideClassId) ?? [];
      setClassId((id) => id || (offered.includes(params.get('class') ?? '') ? params.get('class')! : '') || offered[0] || '');
    }).catch(() => showToast('Couldn’t load vehicle options', 'error'));
  }, [showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  const service = services.find((s) => s.id === serviceId);
  const offered = vehiclesFor(service, classes);
  const chooseService = (id: string) => {
    setServiceId(id);
    const next = services.find((s) => s.id === id);
    if (next && !next.vehicles.some((v) => v.rideClassId === classId)) setClassId(next.vehicles[0]?.rideClassId ?? '');
  };

  useEffect(() => {
    if (profile) setContact((c) => ({ fullName: c.fullName || profile.fullName, phone: c.phone || profile.phone, email: c.email || profile.email }));
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const cls = offered.find((o) => o.cls.id === classId)?.cls;
  const minHours = offered.find((o) => o.cls.id === classId)?.minHours ?? cls?.minHours ?? 1;
  // Keep hours and passengers inside the chosen service and vehicle's limits.
  useEffect(() => {
    if (!cls) return;
    setHours((h) => Math.max(minHours, h));
    setPassengers((p) => Math.min(cls.seats, p));
  }, [cls, minHours]);
  const rate = cls ? rideRateFor(cls, zone, zoneFares) : undefined;
  const pre = useMemo(() => (cls ? quoteRide(cls, hours, surge, 0, rate) : null), [cls, hours, surge, rate?.hourly, rate?.pickupFee]); // eslint-disable-line react-hooks/exhaustive-deps
  // A promo's discount is re-derived from its rate whenever the fare changes.
  const quote = useMemo(() => (cls && pre ? quoteRide(cls, hours, surge, promo ? Math.round(pre.subtotal * promo.rate) : 0, rate) : null), [cls, hours, surge, pre, promo]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyPromo = async () => {
    if (!pre || !promoInput.trim()) return;
    setPromoError(null);
    try {
      const discount = await backend.previewRidePromo(promoInput, pre.subtotal, zone?.id ?? (zoneId || null));
      setPromo({ code: promoInput.trim().toUpperCase(), rate: pre.subtotal ? discount / pre.subtotal : 0 });
    } catch (e) {
      setPromo(null);
      setPromoError(e instanceof Error ? e.message : 'That code didn’t work.');
    }
  };

  const returnTo = `${location.pathname}${location.search}${location.hash}`;
  if (authReady && !profile) return <Navigate to={`/signin?next=${encodeURIComponent(returnTo)}`} replace />;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!cls) return;
    setError(null);
    if (pickup.trim().length < 3) {
      setError('Enter the pick-up address.');
      pickupAddressRef.current?.focus();
      return;
    }
    if (dropoff.trim().length < 3) {
      setError('Enter the drop-off address.');
      dropoffAddressRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const ride = await backend.requestRide({
        serviceId: service?.id ?? null,
        rideClassId: cls.id,
        pickupAddress: pickup,
        dropoffAddress: dropoff,
        scheduledAt: scheduledIso,
        hours,
        passengers,
        notes,
        contact,
        promoCode: promo?.code,
        expectedSurge: surge,
        zoneId: zone?.id ?? (zoneId || null),
        pickupLat: pin?.lat ?? null,
        pickupLng: pin?.lng ?? null
      });
      let saved = ride;
      for (const stop of stops) saved = await backend.addRideStop(ride.id, stop).catch(() => saved);
      upsertRide(saved);
      showToast('Ride requested — we’ll notify you when a driver accepts', 'success');
      navigate(`/rides/${ride.id}`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not request the ride.');
      void backend.currentSurge(scheduledIso).then(setSurge).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const summary = quote && (
    <div className="min-w-0">
      <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{hours} h{surge > 1 ? ` · ${formatSurge(surge)} demand` : ''} · incl. tax</p>
      <p className="text-xl font-extrabold">{formatNaira(quote.total)}</p>
    </div>
  );

  return (
    <>
      <DetailHeader fallback="/rides" title="Request a ride" />
      <Container className="max-w-5xl py-6">
        <form id="ride-form" onSubmit={submit} className="lg:grid lg:grid-cols-[1fr_340px] lg:items-start lg:gap-8" noValidate>
          <div className="space-y-6">
            {profile && !profile.phoneVerified && (
              <p className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <span className="font-bold">Verify your phone first.</span> Your driver needs a confirmed number.{' '}
                <Link to={`/verify-phone?next=${encodeURIComponent(returnTo)}`} className="font-bold underline">Verify now</Link>
              </p>
            )}
            <section>
              <SectionLabel>Service</SectionLabel>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Service">
                {services.map((s) => {
                  const Icon = s.id === 'airport-transfer' ? PlaneLanding : s.id === 'events' ? CalendarHeart : MapPinned;
                  return (
                    <button key={s.id} type="button" role="radio" aria-checked={serviceId === s.id} onClick={() => chooseService(s.id)}
                      className={cn('relative rounded-2xl border bg-white p-4 text-left transition-colors', serviceId === s.id ? 'border-ink ring-1 ring-ink' : 'border-line hover:border-ink-soft')}>
                      {serviceId === s.id && <Check className="absolute right-3 top-3 size-4" />}
                      <Icon className="size-5 text-brand" />
                      <p className="mt-2 font-extrabold">{s.name}</p>
                      <p className="mt-0.5 text-xs text-ink-soft">{s.description}</p>
                    </button>
                  );
                })}
              </div>
            </section>

            <section>
              <SectionLabel>Vehicle{service ? ` — ${offered.length} for ${service.name.toLowerCase()}` : ''}</SectionLabel>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Vehicle">
                {offered.map(({ cls: c, minHours: m }) => (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={classId === c.id}
                    onClick={() => setClassId(c.id)}
                    className={cn(
                      'relative overflow-hidden rounded-2xl border bg-white text-left transition-colors',
                      classId === c.id ? 'border-ink ring-1 ring-ink' : 'border-line hover:border-ink-soft'
                    )}
                  >
                    <VehicleImage src={c.imageUrl} fallbackSrc={vehicleImage(c.id)} alt={c.name} loading="lazy" className="aspect-[16/10] w-full bg-surface-2 object-cover" />
                    {classId === c.id && <span className="absolute right-2.5 top-2.5 flex size-7 items-center justify-center rounded-full bg-ink text-white shadow"><Check className="size-4" /></span>}
                    <div className="p-4 pt-3">
                    <p className="font-extrabold">{c.name}</p>
                    <p className="mt-0.5 text-xs text-ink-soft">{c.category || c.description}</p>
                    <p className="mt-2 text-sm font-bold">{formatNaira(rideRateFor(c, zone, zoneFares).hourly)}<span className="font-semibold text-ink-soft">/h · {c.seats} passengers</span></p>
                    {m > 1 && <p className="text-xs text-ink-soft">Minimum {m} h</p>}
                    </div>
                  </button>
                ))}
              </div>
              {cls?.imageUrl && PHOTO_CREDITS[cls.imageUrl] && (
                <p className="mt-2 text-xs text-ink-soft">
                  Illustrative photo of the model — your car may differ in colour and trim. Photo:{' '}
                  <a href={PHOTO_CREDITS[cls.imageUrl].source} target="_blank" rel="noreferrer" className="underline">{PHOTO_CREDITS[cls.imageUrl].author}</a>, {PHOTO_CREDITS[cls.imageUrl].license}, via Wikimedia Commons.
                </p>
              )}
            </section>

            <section className="space-y-4">
              <SectionLabel className="mb-0">Route</SectionLabel>
              {zones.length > 0 && (
                <div className="space-y-2">
                  <Field label="Pick-up area" hint={zone?.pickupFee ? `Includes a ${formatNaira(zone.pickupFee)} pickup fee for this area.` : 'We only pick up inside our service areas.'}>
                    <select className="field" value={zoneId} disabled={Boolean(pin)} onChange={(e) => setZoneId(e.target.value)}>
                      {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                    </select>
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={locating} onClick={() => void locateMe()}>
                      {locating ? <Loader2 className="size-4 animate-spin" /> : <LocateFixed className="size-4" />} Use my location
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setShowMap((v) => !v)}><MapPin className="size-4" /> {showMap ? 'Hide map' : 'Drop a pin'}</Button>
                    {pin && <Button size="sm" variant="ghost" onClick={() => setPin(null)}><X className="size-4" /> Remove pin</Button>}
                  </div>
                  {showMap && (
                    <TileMap ariaLabel="Choose your pick-up point" className="h-64" fitKey={pin ? 'pin' : zoneId}
                      center={pin ?? (zones.find((z) => z.id === zoneId) ? { lat: zones.find((z) => z.id === zoneId)!.centerLat, lng: zones.find((z) => z.id === zoneId)!.centerLng } : undefined)}
                      zoom={pin ? 15 : 12}
                      circles={zones.map((z) => ({ id: z.id, lat: z.centerLat, lng: z.centerLng, radiusKm: z.radiusKm, color: '#6250d6' }))}
                      markers={pin ? [{ id: 'pin', lat: pin.lat, lng: pin.lng, color: pinZone ? 'bg-brand' : 'bg-ink-soft', glyph: '●', label: 'Pick-up point' }] : []}
                      onPick={placePin} />
                  )}
                  {pin && !pinZone && <p role="alert" className="text-sm font-semibold text-brand">That point is outside our service areas — move the pin inside a shaded circle.</p>}
                  {pin && pinZone && <p className="text-sm text-emerald-700">Pin is in {pinZone.name}.</p>}
                </div>
              )}
              <Field label="Pick-up address" hint="Required" error={error === 'Enter the pick-up address.' ? error : undefined}>
                <input ref={pickupAddressRef} className="field" required autoComplete="street-address" value={pickup} onChange={(e) => setPickup(e.target.value)} placeholder={`e.g. ${pickupLocation.split(' - ')[1] ?? 'Hotel, street or landmark'}`} />
              </Field>
              {stops.length > 0 && <StopList stops={stops.map((a) => ({ address: a, lat: null, lng: null, status: 'pending', addedAt: '', addedDuringRide: false }))} onRemove={(i) => setStops(stops.filter((_, j) => j !== i))} />}
              <AddStopField count={stops.length} label="Add a stop on the way" onAdd={(a) => setStops([...stops, a])} />
              <Field label={stops.length ? 'Final drop-off address' : 'Drop-off address'} hint="Required" error={error === 'Enter the drop-off address.' ? error : undefined}>
                <input ref={dropoffAddressRef} className="field" required value={dropoff} onChange={(e) => setDropoff(e.target.value)} placeholder="Where are you going?" />
              </Field>
            </section>

            <section>
              <SectionLabel>When</SectionLabel>
              {surge > 1 && (
                <p className="mb-3 flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 lg:hidden">
                  <TrendingUp className="size-4 shrink-0" />
                  <span><span className="font-bold">High demand: fares {formatSurge(surge)}.</span> Scheduling more than 2 hours ahead avoids surge.</span>
                </p>
              )}
              <div className="grid grid-cols-2 gap-2">
                {([
                  { id: 'now', label: 'Now', hint: 'First available driver', icon: Zap },
                  { id: 'later', label: 'Schedule', hint: 'Pick a date and time', icon: CalendarClock }
                ] as const).map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={timing === o.id}
                    onClick={() => setTiming(o.id)}
                    className={cn('flex min-h-16 items-center gap-3 rounded-2xl border bg-white px-4 text-left', timing === o.id ? 'border-ink ring-1 ring-ink' : 'border-line')}
                  >
                    <o.icon className="size-5 shrink-0 text-brand" />
                    <span><span className="block font-bold">{o.label}</span><span className="block text-xs text-ink-soft">{o.hint}</span></span>
                  </button>
                ))}
              </div>
              {timing === 'later' && (
                <Field label="Pick-up time" hint="Lagos time (WAT). At least 30 minutes from now, up to 90 days ahead." className="mt-4">
                  <input className="field" type="datetime-local" min={bounds.min} max={bounds.max} step={300} value={when} onChange={(e) => setWhen(e.target.value)} />
                </Field>
              )}
            </section>

            <section className="grid gap-4 sm:grid-cols-2">
              <Stepper label="Hours" value={hours} min={minHours} max={MAX_RIDE_HOURS} onChange={setHours} unit={(v) => `${v} ${v === 1 ? 'hour' : 'hours'}`} />
              <Stepper label="Passengers" value={passengers} min={1} max={cls?.seats ?? 6} onChange={setPassengers} unit={(v) => `${v} ${v === 1 ? 'passenger' : 'passengers'}`} />
            </section>

            <section className="space-y-4">
              <SectionLabel className="mb-0">Passenger</SectionLabel>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name">
                  <input className="field" required autoComplete="name" value={contact.fullName} onChange={(e) => setContact({ ...contact, fullName: e.target.value })} />
                </Field>
                <Field label="Phone" hint="Your driver will call this number.">
                  <input className="field" required type="tel" autoComplete="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} />
                </Field>
              </div>
              <Field label="Email for receipts" hint="Optional">
                <input className="field" type="email" autoComplete="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
              </Field>
              <Field label="Notes for the driver" hint="Flight number, luggage, child seat… (optional)">
                <textarea className="field min-h-20" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </section>

            <section>
              <SectionLabel>Promo code</SectionLabel>
              {promo ? (
                <div className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 text-sm">
                  <span className="flex items-center gap-2 font-bold text-emerald-800"><TicketPercent className="size-4" /> {promo.code} applied · −{formatNaira(quote?.discount ?? 0)}</span>
                  <button type="button" aria-label="Remove promo code" onClick={() => setPromo(null)} className="flex size-9 items-center justify-center rounded-lg hover:bg-emerald-100"><X className="size-4" /></button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <label className="flex-1">
                    <span className="sr-only">Promo code</span>
                    <input className="field uppercase" value={promoInput} onChange={(e) => setPromoInput(e.target.value)} placeholder="Enter code" aria-invalid={promoError ? true : undefined} />
                  </label>
                  <Button variant="secondary" disabled={!promoInput.trim()} onClick={() => void applyPromo()}>Apply</Button>
                </div>
              )}
              {promoError && <p className="mt-1.5 text-sm font-semibold text-brand">{promoError}</p>}
            </section>

            {error && error !== 'Enter the pick-up address.' && error !== 'Enter the drop-off address.' && <p role="alert" className="rounded-2xl bg-brand-soft px-4 py-3 text-sm font-semibold text-brand">{error}</p>}
          </div>

          <aside className="hidden lg:sticky lg:top-36 lg:block">
            <Card className="space-y-4 p-5">
              <p className="font-extrabold">{cls?.name ?? 'Vehicle'}</p>
              {service && <p className="-mt-3 text-sm text-ink-soft">{service.name}</p>}
              {surge > 1 && (
                <p className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                  <TrendingUp className="size-4 shrink-0" />
                  <span><span className="font-bold">High demand: fares {formatSurge(surge)}.</span> Scheduling more than 2 hours ahead avoids surge.</span>
                </p>
              )}
              {quote && (
                <dl className="space-y-1.5 text-sm">
                  <div className="flex justify-between"><dt className="text-ink-soft">{formatNaira(quote.unitPrice)} × {hours} h{surge > 1 ? ` × ${formatSurge(surge).slice(1)}` : ''}</dt><dd className="font-bold">{formatNaira(quote.base)}</dd></div>
                  {quote.pickupFee > 0 && <div className="flex justify-between"><dt className="text-ink-soft">Pickup fee ({zone?.name})</dt><dd className="font-bold">{formatNaira(quote.pickupFee)}</dd></div>}
                  <div className="flex justify-between"><dt className="text-ink-soft">Tax (8%)</dt><dd className="font-bold">{formatNaira(quote.tax)}</dd></div>
                  {quote.discount > 0 && <div className="flex justify-between text-emerald-700"><dt>Promo {promo?.code}</dt><dd className="font-bold">−{formatNaira(quote.discount)}</dd></div>}
                  <div className="flex justify-between border-t border-line pt-2 text-base"><dt className="font-bold">Total</dt><dd className="font-extrabold">{formatNaira(quote.total)}</dd></div>
                </dl>
              )}
              <p className="text-xs text-ink-soft">Tolls on the way are added at cost. You’re not charged now. Pay your driver or our team after the ride (card, transfer or cash).</p>
              <Button type="submit" block size="lg" disabled={busy || !cls}>
                {busy && <Loader2 className="size-5 animate-spin" />} Request ride
              </Button>
            </Card>
          </aside>
        </form>
      </Container>
      <MobileActionBar>
        <div className="flex-1">{summary}</div>
        <Button type="submit" form="ride-form" size="lg" disabled={busy || !cls}>
          {busy && <Loader2 className="size-5 animate-spin" />} Request ride
        </Button>
      </MobileActionBar>
    </>
  );
};
