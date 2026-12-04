import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, UserPlus } from 'lucide-react';
import type { Customer, DriverDetail, RideClass, RideService, ServiceZone, ZoneFare } from '../../types/car';
import { backend } from '../../lib/backend';
import { DEFAULT_RIDE_CLASSES, lagosWallToIso, quoteRide, rideRateFor, scheduleBounds, vehiclesFor } from '../../lib/rides';
import { formatNaira } from '../../utils/currency';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { docState } from './DriversPanel';

/**
 * Manual dispatch: book a chauffeur ride for someone on the phone or at the desk — an existing customer
 * or just a name and number — and optionally hand it straight to a driver. Same pricing and areas as the app.
 */
export const DispatchSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  customers: Customer[];
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}> = ({ open, onClose, customers, run }) => {
  const [classes, setClasses] = useState<RideClass[]>(DEFAULT_RIDE_CLASSES);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [fares, setFares] = useState<ZoneFare[]>([]);
  const [drivers, setDrivers] = useState<DriverDetail[]>([]);
  const [search, setSearch] = useState('');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [contact, setContact] = useState({ fullName: '', phone: '', email: '' });
  const [services, setServices] = useState<RideService[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [classId, setClassId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [pickup, setPickup] = useState('');
  const [dropoff, setDropoff] = useState('');
  const [timing, setTiming] = useState<'now' | 'later'>('now');
  const [when, setWhen] = useState(scheduleBounds().min);
  const [hours, setHours] = useState(2);
  const [passengers, setPassengers] = useState(1);
  const [notes, setNotes] = useState('');
  const [driverId, setDriverId] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    void Promise.all([backend.listRideClasses(), backend.listZones(), backend.admin.listDriverDetails(), backend.listRideServices()]).then(([c, z, d, s]) => {
      setClasses(c);
      setServices(s);
      setServiceId((id) => id || s[0]?.id || '');
      setClassId((id) => id || s[0]?.vehicles[0]?.rideClassId || '');
      setZones(z.zones);
      setFares(z.fares);
      setDrivers(d);
      setZoneId((id) => id || z.zones[0]?.id || '');
    });
  }, [open]);

  const q = search.trim().toLowerCase();
  const matches = q.length >= 2 ? customers.filter((c) => c.role === 'customer' && !c.deactivated && [c.fullName, c.phone, c.email].some((v) => v.toLowerCase().includes(q))).slice(0, 5) : [];
  const chosen = customers.find((c) => c.id === customerId);
  const service = services.find((s) => s.id === serviceId);
  const offered = vehiclesFor(service, classes);
  const cls = offered.find((o) => o.cls.id === classId)?.cls ?? offered[0]?.cls;
  const zone = zones.find((z) => z.id === zoneId);
  const quote = useMemo(() => (cls ? quoteRide(cls, hours, 1, 0, rideRateFor(cls, zone, fares)) : null), [cls, hours, zone, fares]);
  const available = drivers.filter((d) => !d.deactivated && docState(d.documents).ok).sort((a, b) => Number(b.online) - Number(a.online));

  const submit = async () => {
    setBusy(true);
    const ok = await run(
      () => backend.admin.createRide({
        serviceId: serviceId || null, customerId, contact, rideClassId: cls?.id ?? classId, zoneId, pickupAddress: pickup, dropoffAddress: dropoff,
        scheduledAt: timing === 'now' ? null : lagosWallToIso(when), hours, passengers, notes, driverId: driverId || null
      }),
      driverId ? 'Ride booked and assigned — passenger and driver notified' : 'Ride booked — it’s now on the driver board'
    );
    setBusy(false);
    if (ok) {
      onClose();
      setCustomerId(null); setContact({ fullName: '', phone: '', email: '' }); setPickup(''); setDropoff(''); setNotes(''); setDriverId(''); setSearch('');
    }
  };

  return (
    <Sheet open={open} onClose={onClose} size="lg" title="New booking (manual dispatch)" description="For phone and walk-in customers. They get SMS updates even without the app."
      footer={
        <div className="flex items-center gap-4">
          {quote && <p className="flex-1 text-sm"><span className="block text-xs font-bold uppercase text-ink-soft">Fare incl. tax</span><span className="text-lg font-extrabold">{formatNaira(quote.total)}</span></p>}
          <Button size="lg" disabled={busy || !zoneId} onClick={() => void submit()}>{busy && <Loader2 className="size-5 animate-spin" />} Book ride</Button>
        </div>
      }>
      <div className="space-y-5">
        <section className="space-y-3">
          <p className="text-sm font-bold text-ink-muted">Passenger</p>
          {chosen ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm">
              <span><span className="block font-bold">{chosen.fullName}</span><span className="text-ink-muted">{chosen.phone} · {chosen.email}</span></span>
              <Button size="sm" variant="ghost" onClick={() => setCustomerId(null)}>Change</Button>
            </div>
          ) : (
            <>
              <label className="relative block">
                <span className="sr-only">Find an existing customer</span>
                <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
                <input className="field pl-10" placeholder="Find existing customer by name, phone or email" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
              {matches.length > 0 && (
                <ul className="divide-y divide-line rounded-2xl border border-line">
                  {matches.map((c) => (
                    <li key={c.id}><button type="button" onClick={() => setCustomerId(c.id)} className="w-full p-3 text-left text-sm hover:bg-surface"><span className="font-bold">{c.fullName}</span> · {c.phone || c.email}</button></li>
                  ))}
                </ul>
              )}
              <p className="flex items-center gap-2 text-sm text-ink-soft"><UserPlus className="size-4" /> Or a new caller:</p>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Name"><input className="field" value={contact.fullName} onChange={(e) => setContact({ ...contact, fullName: e.target.value })} /></Field>
                <Field label="Phone"><input className="field" type="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} /></Field>
                <Field label="Email (optional)"><input className="field" type="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></Field>
              </div>
            </>
          )}
        </section>

        <section className="grid gap-3 sm:grid-cols-2">
          <Field label="Service">
            <select className="field" value={serviceId} onChange={(e) => {
              const next = services.find((s) => s.id === e.target.value);
              setServiceId(e.target.value);
              if (next && !next.vehicles.some((v) => v.rideClassId === classId)) setClassId(next.vehicles[0]?.rideClassId ?? '');
            }}>
              {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Vehicle">
            <select className="field" value={cls?.id ?? ''} onChange={(e) => setClassId(e.target.value)}>
              {offered.map(({ cls: c }) => <option key={c.id} value={c.id}>{c.name} · {c.seats} passengers · {formatNaira(rideRateFor(c, zone, fares).hourly)}/h</option>)}
            </select>
          </Field>
          <Field label="Pick-up area">
            <select className="field" value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}{z.pickupFee ? ` (+${formatNaira(z.pickupFee)})` : ''}</option>)}
            </select>
          </Field>
          <Field label="Pick-up address"><input className="field" value={pickup} onChange={(e) => setPickup(e.target.value)} /></Field>
          <Field label="Drop-off address"><input className="field" value={dropoff} onChange={(e) => setDropoff(e.target.value)} /></Field>
        </section>

        <section className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <p className="mb-1.5 text-sm font-bold text-ink-muted">When</p>
            <div className="flex gap-2">
              {(['now', 'later'] as const).map((t) => (
                <button key={t} type="button" aria-pressed={timing === t} onClick={() => setTiming(t)}
                  className={cn('min-h-12 flex-1 rounded-2xl border text-sm font-bold', timing === t ? 'border-ink bg-ink text-white' : 'border-line bg-white')}>{t === 'now' ? 'Now' : 'Schedule'}</button>
              ))}
            </div>
            {timing === 'later' && <input className="field mt-2" type="datetime-local" step={300} value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Pick-up time (Lagos)" />}
          </div>
          <Field label="Hours"><input className="field" type="number" min={1} max={12} value={hours} onChange={(e) => setHours(Math.max(1, Math.min(12, Number(e.target.value) || 1)))} /></Field>
          <Field label="Passengers"><input className="field" type="number" min={1} max={cls?.seats ?? 7} value={passengers} onChange={(e) => setPassengers(Math.max(1, Number(e.target.value) || 1))} /></Field>
        </section>

        <Field label="Notes for the driver"><textarea className="field min-h-16" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>

        <Field label="Assign a driver now (optional)" hint="Only drivers with approved documents are listed. Leave empty to offer it to every online driver.">
          <select className="field" value={driverId} onChange={(e) => setDriverId(e.target.value)}>
            <option value="">Offer to online drivers</option>
            {available.map((d) => <option key={d.id} value={d.id}>{d.online ? '● ' : '○ '}{d.fullName} · {d.vehicle || 'no vehicle'}{d.online ? '' : ' (offline)'}</option>)}
          </select>
        </Field>
        {quote && (
          <p className="rounded-2xl bg-surface-2 p-3 text-sm text-ink-muted">
            {formatNaira(quote.unitPrice)}/h × {hours} h{quote.pickupFee ? ` + ${formatNaira(quote.pickupFee)} pickup fee` : ''} + tax {formatNaira(quote.tax)} = <span className="font-bold text-ink">{formatNaira(quote.total)}</span>. No surge on staff bookings. Tolls are added by the driver during the ride.
          </p>
        )}
      </div>
    </Sheet>
  );
};
