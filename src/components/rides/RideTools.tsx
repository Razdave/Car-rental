import React, { useState } from 'react';
import { Check, Loader2, MapPin, Phone, Plus, SkipForward, X } from 'lucide-react';
import type { HeatCell, Ride, RideStop } from '../../types/car';
import { backend } from '../../lib/backend';
import type { MapCircle } from '../map/TileMap';
import { useAppState } from '../../state/AppState';
import { Button, cn } from '../ui/Button';

export const MAX_STOPS = 5;

// ---------------------------------------------------------------- calling (masked or direct)
/** Call the other person on a ride: masked (your phone rings from the Aurevon number) or a direct dial. */
export const CallButton: React.FC<{ ride: Ride; label?: string; className?: string; variant?: 'dark' | 'secondary' }> = ({ ride, label = 'Call', className, variant = 'dark' }) => {
  const { showToast } = useAppState();
  const [busy, setBusy] = useState(false);
  const call = async () => {
    setBusy(true);
    try {
      const res = await backend.callOtherParty(ride.id);
      if (res.mode === 'masked') showToast('Calling you now from the Aurevon line — answer to be connected. Neither of you sees the other’s number.', 'success');
      else window.location.href = `tel:${res.phone.replace(/\s/g, '')}`;
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not start the call', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant={variant} className={className} disabled={busy} onClick={() => void call()}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Phone className="size-4" />} {label}
    </Button>
  );
};

// ---------------------------------------------------------------- heat map
/**
 * Sequential single-hue ramp (light → dark blue, steps 250/400/550/700 of the reference palette) for demand:
 * more requests = darker. Bucketed by share of the busiest square so the scale reads the same at any volume.
 */
export const HEAT_STEPS = ['#86b6ef', '#3987e5', '#1c5cab', '#0d366b'];
export const HEAT_LABELS = ['Some', 'Busy', 'Very busy', 'Highest'];
export function heatCircles(cells: HeatCell[]): MapCircle[] {
  const max = Math.max(1, ...cells.map((c) => c.requests));
  return cells.map((c, i) => {
    const step = Math.min(3, Math.floor((c.requests / max) * 4 - 1e-9));
    return { id: `heat-${i}`, lat: c.lat, lng: c.lng, radiusKm: 0.55 + 0.25 * step, color: HEAT_STEPS[step], fillOpacity: 0.45, minRadiusPx: 7 + 3 * step, label: undefined };
  });
}
export const HeatLegend: React.FC<{ className?: string }> = ({ className }) => (
  <div className={cn('flex flex-wrap items-center gap-3 text-xs text-ink-muted', className)} aria-label="Demand legend">
    <span className="font-bold">Demand</span>
    {HEAT_STEPS.map((c, i) => (
      <span key={c} className="inline-flex items-center gap-1"><span className="size-3 rounded-full" style={{ background: c }} />{HEAT_LABELS[i]}</span>
    ))}
  </div>
);

// ---------------------------------------------------------------- stops
export const StopList: React.FC<{
  stops: RideStop[];
  onRemove?: (index: number) => void;
  onMark?: (index: number, status: 'done' | 'skipped') => void;
  busy?: boolean;
}> = ({ stops, onRemove, onMark, busy }) => {
  if (!stops.length) return null;
  return (
    <ol className="space-y-2" aria-label="Stops">
      {stops.map((s, i) => (
        <li key={`${s.address}-${i}`} className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-white p-3 text-sm">
          <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-extrabold',
            s.status === 'done' ? 'bg-emerald-600 text-white' : s.status === 'skipped' ? 'bg-surface-2 text-ink-soft line-through' : 'bg-ink text-white')}>
            {s.status === 'done' ? <Check className="size-4" /> : i + 1}
          </span>
          <span className={cn('min-w-0 flex-1', s.status === 'skipped' && 'text-ink-soft line-through')}>
            <span className="block font-semibold">{s.address}</span>
            <span className="text-xs text-ink-soft">
              {s.status === 'pending' ? (s.addedDuringRide ? 'Added during the ride' : 'Planned stop') : s.status === 'done' ? 'Done' : 'Skipped'}
            </span>
          </span>
          {onMark && s.status === 'pending' && (
            <>
              <Button size="sm" variant="dark" disabled={busy} onClick={() => onMark(i, 'done')}><Check className="size-4" /> Done</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onMark(i, 'skipped')}><SkipForward className="size-4" /> Skip</Button>
            </>
          )}
          {onRemove && s.status === 'pending' && (
            <button type="button" aria-label={`Remove stop ${i + 1}`} disabled={busy} onClick={() => onRemove(i)} className="flex size-10 items-center justify-center rounded-xl text-ink-soft hover:bg-surface-2 hover:text-brand">
              <X className="size-4" />
            </button>
          )}
        </li>
      ))}
    </ol>
  );
};

/** Inline "add a stop" field (customer, while booking or during the ride). */
export const AddStopField: React.FC<{ count: number; onAdd: (address: string) => Promise<unknown> | void; label?: string }> = ({ count, onAdd, label = 'Add a stop' }) => {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  if (count >= MAX_STOPS) return <p className="text-sm text-ink-soft">Up to {MAX_STOPS} stops per ride.</p>;
  const add = async () => {
    if (value.trim().length < 3) return;
    setBusy(true);
    try {
      await onAdd(value.trim());
      setValue('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex gap-2">
      <label className="relative flex-1">
        <span className="sr-only">{label}</span>
        <MapPin className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft" />
        <input className="field pl-10" value={value} placeholder={`${label} (${count}/${MAX_STOPS})`} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} />
      </label>
      <Button variant="secondary" disabled={busy || value.trim().length < 3} onClick={() => void add()}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add
      </Button>
    </div>
  );
};
