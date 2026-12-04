import React, { useEffect, useState } from 'react';
import { MapPin, Pencil, Plus } from 'lucide-react';
import type { RideClass, ServiceZone, TollGate, ZoneFare } from '../../types/car';
import { backend } from '../../lib/backend';
import { DEFAULT_RIDE_CLASSES, rideRateFor } from '../../lib/rides';
import { formatNaira } from '../../utils/currency';
import { Field } from '../booking/BookingParts';
import { TileMap } from '../map/TileMap';
import { Button, cn } from '../ui/Button';
import { Card, EmptyState, SectionLabel } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';
import { Pill } from './AdminParts';

type Run = (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
const NEW_ZONE: ServiceZone = { id: '', name: '', city: '', centerLat: 6.45, centerLng: 3.4, radiusKm: 5, fareMultiplier: 1, pickupFee: 0, active: true };

/** Service areas (geofences) and location-based fares: multiplier, fixed hourly rate per class, pickup fee. */
export const ZonesPanel: React.FC<{ canEdit: boolean; run: Run }> = ({ canEdit, run }) => {
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [fares, setFares] = useState<ZoneFare[]>([]);
  const [classes, setClasses] = useState<RideClass[]>(DEFAULT_RIDE_CLASSES);
  const [draft, setDraft] = useState<ServiceZone | null>(null);
  const [fareDraft, setFareDraft] = useState<Record<string, string>>({});

  const load = async () => {
    const [z, c] = await Promise.all([backend.admin.listAllZones(), backend.listRideClasses()]);
    setZones(z.zones);
    setFares(z.fares);
    setClasses(c);
  };
  useEffect(() => { void load(); }, []);

  const edit = (z: ServiceZone) => {
    setDraft({ ...z });
    setFareDraft(Object.fromEntries(classes.map((c) => [c.id, String(fares.find((f) => f.zoneId === z.id && f.rideClassId === c.id)?.pricePerHour ?? '')])));
  };
  const save = async () => {
    if (!draft) return;
    const ok = await run(async () => {
      const saved = await backend.admin.saveZone(draft);
      for (const c of classes) {
        const v = fareDraft[c.id]?.replace(/\D/g, '');
        const current = fares.find((f) => f.zoneId === saved.id && f.rideClassId === c.id)?.pricePerHour ?? null;
        const next = v ? Number(v) : null;
        if (next !== current) await backend.admin.saveZoneFare(saved.id, c.id, next);
      }
    }, `${draft.name} saved`);
    if (ok) {
      setDraft(null);
      await load();
    }
  };

  const shown = draft ? [...zones.filter((z) => z.id !== draft.id), draft] : zones;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink-muted">
          Rides can only be picked up inside an active area. Where areas overlap (an airport inside a city), the smaller one applies.
          Each area can raise or lower fares, set a fixed hourly rate per vehicle class, and add a pickup fee.
        </p>
        {canEdit && <Button size="sm" onClick={() => edit(NEW_ZONE)}><Plus className="size-4" /> New area</Button>}
      </div>
      <TileMap ariaLabel="Service areas map" className="h-80" fitKey={`${zones.length}-${draft ? 'edit' : 'view'}`}
        circles={shown.map((z) => ({ id: z.id || 'new', lat: z.centerLat, lng: z.centerLng, radiusKm: z.radiusKm, color: !z.active ? '#9ca3af' : draft && (z === draft) ? '#eb6834' : '#6250d6', label: z.name || 'New area' }))}
        onPick={draft ? (lat, lng) => setDraft({ ...draft, centerLat: lat, centerLng: lng }) : undefined} />
      {draft && <p className="text-sm font-semibold text-ink-muted"><MapPin className="mr-1 inline size-4" /> Click the map to move the centre of “{draft.name || 'the new area'}”.</p>}

      {zones.length === 0 ? (
        <EmptyState icon={<MapPin className="size-7" />} title="No service areas" description="Without areas, rides can be requested from anywhere at standard rates." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wider text-ink-soft">
              <th className="px-4 py-2.5">Area</th><th className="px-4 py-2.5 text-right">Radius</th><th className="px-4 py-2.5 text-right">Fares</th>
              <th className="px-4 py-2.5 text-right">Fixed rates</th><th className="px-4 py-2.5 text-right">Pickup fee</th><th />
            </tr></thead>
            <tbody>
              {zones.map((z) => (
                <tr key={z.id} className={cn('border-b border-line last:border-0', !z.active && 'text-ink-soft')}>
                  <td className="px-4 py-3"><span className="font-bold">{z.name}</span> {!z.active && <Pill className="bg-surface-2 text-ink-muted">Off</Pill>}<span className="block text-xs text-ink-soft">{z.city}</span></td>
                  <td className="px-4 py-3 text-right tabular-nums">{z.radiusKm} km</td>
                  <td className="px-4 py-3 text-right tabular-nums">×{z.fareMultiplier}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {(() => { const n = fares.filter((f) => f.zoneId === z.id && classes.some((c) => c.id === f.rideClassId)).length; return n ? `${n} vehicle${n > 1 ? 's' : ''}` : '—'; })()}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{z.pickupFee ? formatNaira(z.pickupFee) : '—'}</td>
                  <td className="px-4 py-3 text-right">{canEdit && <Button size="sm" variant="ghost" onClick={() => edit(z)}><Pencil className="size-4" /> Edit</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Sheet open={draft !== null} onClose={() => setDraft(null)} title={draft?.id ? `Edit ${draft.name}` : 'New service area'} footer={<Button block size="lg" onClick={() => void save()}>Save area</Button>}>
        {draft && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Name"><input className="field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Abuja Central" /></Field>
              <Field label="City"><input className="field" value={draft.city} onChange={(e) => setDraft({ ...draft, city: e.target.value })} /></Field>
              <Field label="Centre latitude" hint="Or click the map"><input className="field" inputMode="decimal" value={draft.centerLat} onChange={(e) => setDraft({ ...draft, centerLat: Number(e.target.value) || 0 })} /></Field>
              <Field label="Centre longitude"><input className="field" inputMode="decimal" value={draft.centerLng} onChange={(e) => setDraft({ ...draft, centerLng: Number(e.target.value) || 0 })} /></Field>
            </div>
            <Field label={`Radius: ${draft.radiusKm} km`}>
              <input type="range" min={0.5} max={60} step={0.5} value={draft.radiusKm} onChange={(e) => setDraft({ ...draft, radiusKm: Number(e.target.value) })} className="w-full accent-brand" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Fare multiplier" hint="1 = standard rates"><input className="field" inputMode="decimal" value={draft.fareMultiplier} onChange={(e) => setDraft({ ...draft, fareMultiplier: Number(e.target.value) || 1 })} /></Field>
              <Field label="Pickup fee (₦)" hint="Added to every ride starting here"><input className="field" inputMode="numeric" value={draft.pickupFee} onChange={(e) => setDraft({ ...draft, pickupFee: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></Field>
            </div>
            <div>
              <SectionLabel>Fixed hourly rate per vehicle (optional — leave empty to use the multiplier)</SectionLabel>
              <div className="grid max-h-72 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
                {classes.map((c) => (
                  <Field key={c.id} label={c.name} hint={`Otherwise ${formatNaira(rideRateFor(c, { ...draft, id: '__draft' }, []).hourly)}`}>
                    <input className="field" inputMode="numeric" placeholder="—" value={fareDraft[c.id] ?? ''} onChange={(e) => setFareDraft({ ...fareDraft, [c.id]: e.target.value })} />
                  </Field>
                ))}
              </div>
            </div>
            <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
              <input type="checkbox" className="size-5 accent-brand" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> Active (pick-ups allowed)
            </label>
          </div>
        )}
      </Sheet>
    </div>
  );
};

/** Tolls drivers can add to a ride; the amount is passed on to the customer’s fare. */
export const TollsPanel: React.FC<{ canEdit: boolean; run: Run }> = ({ canEdit, run }) => {
  const [tolls, setTolls] = useState<TollGate[]>([]);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [draft, setDraft] = useState<TollGate | null>(null);
  const load = async () => {
    const [t, z] = await Promise.all([backend.admin.listAllTollGates(), backend.admin.listAllZones()]);
    setTolls(t);
    setZones(z.zones);
  };
  useEffect(() => { void load(); }, []);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink-muted">Drivers pick the tolls they pass from this list during a ride. Each is added to the customer’s fare and shown on the invoice. Wallet-paid rides are charged automatically; for other paid rides the driver collects the toll in cash.</p>
        {canEdit && <Button size="sm" onClick={() => setDraft({ id: '', name: '', amount: 300, zoneId: null, active: true })}><Plus className="size-4" /> New toll</Button>}
      </div>
      <Card className="divide-y divide-line overflow-hidden">
        {tolls.length === 0 && <p className="p-5 text-sm text-ink-soft">No tolls yet.</p>}
        {tolls.map((t) => (
          <div key={t.id} className={cn('flex items-center gap-3 p-4', !t.active && 'text-ink-soft')}>
            <span className="min-w-0 flex-1"><span className="font-bold">{t.name}</span> {!t.active && <Pill className="bg-surface-2 text-ink-muted">Off</Pill>}
              <span className="block text-sm text-ink-soft">{zones.find((z) => z.id === t.zoneId)?.name ?? 'Any area'}</span></span>
            <span className="font-extrabold tabular-nums">{formatNaira(t.amount)}</span>
            {canEdit && <Button size="sm" variant="ghost" onClick={() => setDraft({ ...t })}><Pencil className="size-4" /> Edit</Button>}
          </div>
        ))}
      </Card>
      <Sheet open={draft !== null} onClose={() => setDraft(null)} size="sm" title={draft?.id ? `Edit ${draft.name}` : 'New toll'}
        footer={<Button block onClick={async () => { if (draft && (await run(() => backend.admin.saveTollGate(draft), `${draft.name} saved`))) { setDraft(null); await load(); } }}>Save toll</Button>}>
        {draft && (
          <div className="space-y-4">
            <Field label="Name"><input className="field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Lekki Toll Plaza" /></Field>
            <Field label="Amount (₦) for a car"><input className="field" inputMode="numeric" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></Field>
            <Field label="Area" hint="Drivers see tolls for their ride’s area first">
              <select className="field" value={draft.zoneId ?? ''} onChange={(e) => setDraft({ ...draft, zoneId: e.target.value || null })}>
                <option value="">Any area</option>
                {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
              </select>
            </Field>
            <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
              <input type="checkbox" className="size-5 accent-brand" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> Active
            </label>
          </div>
        )}
      </Sheet>
    </div>
  );
};
