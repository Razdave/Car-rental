import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Car, Clock, Loader2, Siren, UserRound } from 'lucide-react';
import type { DriverDetail, HeatCell, Ride, RidePosition, ServiceZone } from '../../types/car';
import { heatCircles, HeatLegend } from '../rides/RideTools';
import { backend } from '../../lib/backend';
import { formatRideTime } from '../../lib/rides';
import { MapMarker, TileMap } from '../map/TileMap';
import { cn } from '../ui/Button';
import { Card } from '../ui/Layout';
import { Pill } from './AdminParts';
import type { AdminData } from './useAdminData';

type Layer = 'heat' | 'online' | 'offline' | 'onRide' | 'waiting' | 'sos' | 'areas';
const LAYERS: Array<{ id: Layer; label: string; dot: string }> = [
  { id: 'heat', label: 'Demand heat map', dot: 'bg-[#1c5cab]' },
  { id: 'online', label: 'Drivers online', dot: 'bg-emerald-500' },
  { id: 'offline', label: 'Offline (last seen)', dot: 'bg-ink-soft' },
  { id: 'onRide', label: 'Rides under way', dot: 'bg-sky-600' },
  { id: 'waiting', label: 'Waiting for a driver', dot: 'bg-amber-500' },
  { id: 'sos', label: 'SOS', dot: 'bg-brand' },
  { id: 'areas', label: 'Service areas', dot: 'bg-violet-500' }
];
const STALE_MS = 15 * 60000;
const initials = (name: string) => name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/** Bird's-eye view: every driver, ride and SOS on one map, refreshed every 10 seconds. */
export const LiveMapPanel: React.FC<{ data: AdminData; onOpenRide: (id: string) => void }> = ({ data, onOpenRide }) => {
  const [drivers, setDrivers] = useState<DriverDetail[] | null>(null);
  const [positions, setPositions] = useState<Record<string, RidePosition>>({});
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [layers, setLayers] = useState<Set<Layer>>(new Set(['online', 'onRide', 'waiting', 'sos', 'areas']));
  const [selected, setSelected] = useState<string | null>(null);
  const [heatHours, setHeatHours] = useState(2);
  const [heat, setHeat] = useState<HeatCell[]>([]);
  useEffect(() => {
    if (!layers.has('heat')) return;
    const loadHeat = () => void backend.demandHeatmap(heatHours).then(setHeat).catch(() => setHeat([]));
    loadHeat();
    const t = window.setInterval(loadHeat, 60000);
    return () => window.clearInterval(t);
  }, [layers, heatHours]);

  const load = useCallback(async () => {
    const [d, p, z] = await Promise.all([backend.admin.listDriverDetails(), backend.admin.listActiveRidePositions(), backend.admin.listAllZones()]);
    setDrivers(d);
    setPositions(p);
    setZones(z.zones);
  }, []);
  useEffect(() => {
    void load().catch(() => setDrivers([]));
    const t = window.setInterval(() => void load().catch(() => {}), 10000);
    return () => window.clearInterval(t);
  }, [load]);

  const active = data.rides.filter((r) => r.status === 'accepted' || r.status === 'in_progress');
  const waiting = data.rides.filter((r) => r.status === 'requested');
  const sos = data.sos.filter((a) => a.status === 'open' && a.lat !== null);
  const toggle = (l: Layer) => setLayers((prev) => {
    const next = new Set(prev);
    if (next.has(l)) next.delete(l);
    else next.add(l);
    return next;
  });

  const markers = useMemo<MapMarker[]>(() => {
    const out: MapMarker[] = [];
    for (const d of drivers ?? []) {
      if (!d.location || d.deactivated) continue;
      const fresh = Date.now() - Date.parse(d.location.updatedAt) < STALE_MS;
      const on = d.online && fresh;
      if ((on && !layers.has('online')) || (!on && !layers.has('offline'))) continue;
      if (active.some((r) => r.driverId === d.id && positions[r.id])) continue; // shown as the ride instead
      out.push({ id: `d-${d.id}`, lat: d.location.lat, lng: d.location.lng, color: on ? 'bg-emerald-500' : 'bg-ink-soft', glyph: initials(d.fullName),
        label: `${d.fullName} · ${on ? 'online' : `offline, seen ${ago(d.location.updatedAt)}`}`, onClick: () => setSelected(`d-${d.id}`) });
    }
    if (layers.has('onRide')) for (const r of active) {
      const p = positions[r.id];
      if (p) out.push({ id: `r-${r.id}`, lat: p.lat, lng: p.lng, color: 'bg-sky-600', glyph: '▲', label: `${r.id} · ${r.driverName} → ${r.dropoffAddress}`, onClick: () => setSelected(`r-${r.id}`) });
    }
    if (layers.has('waiting')) for (const r of waiting) {
      const lat = r.pickupLat ?? zones.find((z) => z.id === r.zoneId)?.centerLat;
      const lng = r.pickupLng ?? zones.find((z) => z.id === r.zoneId)?.centerLng;
      if (lat != null && lng != null) out.push({ id: `w-${r.id}`, lat, lng, color: 'bg-amber-500', glyph: '!', pulse: r.isAsap, label: `${r.id} waiting · ${r.pickupAddress}`, onClick: () => setSelected(`w-${r.id}`) });
    }
    if (layers.has('sos')) for (const a of sos) out.push({ id: `s-${a.id}`, lat: a.lat!, lng: a.lng!, color: 'bg-brand', glyph: 'SOS', pulse: true, label: `SOS · ${a.userName}`, onClick: () => setSelected(`s-${a.id}`) });
    return out;
  }, [drivers, positions, zones, layers, active, waiting, sos]);

  const circles = [
    ...(layers.has('heat') ? heatCircles(heat) : []),
    ...(layers.has('areas') ? zones.filter((z) => z.active).map((z) => ({ id: z.id, lat: z.centerLat, lng: z.centerLng, radiusKm: z.radiusKm, color: '#6250d6', label: z.name })) : [])
  ];
  const busiest = [...heat].sort((a, b) => b.requests - a.requests).slice(0, 5);
  const nearestZone = (c: HeatCell) => zones.filter((z) => z.active).map((z) => ({ z, d: Math.hypot(z.centerLat - c.lat, (z.centerLng - c.lng) * Math.cos((c.lat * Math.PI) / 180)) })).sort((a, b) => a.d - b.d)[0]?.z;
  const online = (drivers ?? []).filter((d) => d.online && !d.deactivated).length;
  const sel = selected;
  const selRide: Ride | undefined = sel && (sel.startsWith('r-') || sel.startsWith('w-')) ? data.rides.find((r) => r.id === sel.slice(2)) : undefined;
  const selDriver = sel?.startsWith('d-') ? drivers?.find((d) => d.id === sel.slice(2)) : undefined;
  const selSos = sel?.startsWith('s-') ? data.sos.find((a) => a.id === sel.slice(2)) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Map layers">
        {LAYERS.map((l) => (
          <button key={l.id} type="button" aria-pressed={layers.has(l.id)} onClick={() => toggle(l.id)}
            className={cn('inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-sm font-bold', layers.has(l.id) ? 'border-ink bg-white text-ink' : 'border-line bg-surface-2 text-ink-soft')}>
            <span className={cn('size-2.5 rounded-full', l.dot, !layers.has(l.id) && 'opacity-40')} />
            {l.label}
            <span className="text-ink-soft">
              {l.id === 'heat' ? heat.reduce((n, c) => n + c.requests, 0) : l.id === 'online' ? online : l.id === 'onRide' ? active.length : l.id === 'waiting' ? waiting.length : l.id === 'sos' ? sos.length : l.id === 'areas' ? zones.filter((z) => z.active).length : ''}
            </span>
          </button>
        ))}
      </div>

      {layers.has('heat') && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Heat map period">
            {[1, 2, 6, 24, 168].map((h) => (
              <button key={h} type="button" role="radio" aria-checked={heatHours === h} onClick={() => setHeatHours(h)}
                className={cn('min-h-9 rounded-lg px-3 text-sm font-bold', heatHours === h ? 'bg-white text-ink shadow-sm' : 'text-ink-muted')}>
                {h === 168 ? '7 days' : `${h} h`}
              </button>
            ))}
          </div>
          <HeatLegend />
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="relative">
          {drivers === null && <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/60"><Loader2 className="size-8 animate-spin text-ink-soft" /></div>}
          <TileMap ariaLabel="Live operations map" markers={markers} circles={circles} className="h-[60vh] min-h-96" fitKey={drivers ? 'loaded' : 'loading'} />
          <p className="mt-2 text-xs text-ink-soft">Drivers share location while the driver app is open. Positions older than 15 minutes show as offline. Waiting rides without a pin are placed at their area’s centre.</p>
        </div>

        <aside className="space-y-3">
          {selRide ? (
            <Card className="p-4">
              <div className="flex items-center justify-between gap-2"><p className="font-mono text-xs font-bold text-ink-soft">{selRide.id}</p><Pill className="bg-surface-2 text-ink-muted">{selRide.status.replace('_', ' ')}</Pill></div>
              <p className="mt-1 font-bold">{selRide.customerName} · {selRide.rideClassName}</p>
              <p className="text-sm text-ink-muted">{selRide.pickupAddress} → {selRide.dropoffAddress}</p>
              <p className="mt-1 text-sm text-ink-soft">{formatRideTime(selRide.scheduledAt)}{selRide.driverName ? ` · ${selRide.driverName}` : ' · no driver yet'}</p>
              <button type="button" onClick={() => onOpenRide(selRide.id)} className="mt-3 text-sm font-bold text-brand underline">Open in Rides</button>
            </Card>
          ) : selDriver ? (
            <Card className="p-4">
              <p className="font-bold">{selDriver.fullName}</p>
              <p className="text-sm text-ink-muted">{selDriver.vehicle || 'No vehicle on file'}</p>
              <p className="mt-1 text-sm">{selDriver.online ? 'Online' : 'Offline'} · {selDriver.phone}</p>
              {selDriver.location && <p className="text-xs text-ink-soft">Location {ago(selDriver.location.updatedAt)}</p>}
              {selDriver.phone && <a href={`tel:${selDriver.phone}`} className="mt-3 inline-block text-sm font-bold text-brand underline">Call</a>}
            </Card>
          ) : selSos ? (
            <Card className="border-brand p-4">
              <p className="flex items-center gap-2 font-extrabold text-brand"><Siren className="size-4" /> SOS · {selSos.userName}</p>
              <p className="text-sm text-ink-muted">{selSos.message || 'No message'} · {ago(selSos.createdAt)}</p>
              {selSos.userPhone && <a href={`tel:${selSos.userPhone}`} className="mt-2 inline-block text-sm font-bold text-brand underline">Call {selSos.userPhone}</a>}
            </Card>
          ) : (
            <Card className="p-4 text-sm text-ink-soft">Select a pin to see details.</Card>
          )}

          {layers.has('heat') && busiest.length > 0 && (
            <Card className="divide-y divide-line overflow-hidden">
              <p className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-ink-soft">Busiest spots ({heatHours === 168 ? '7 days' : `${heatHours} h`})</p>
              {busiest.map((c, i) => (
                <div key={i} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                  <span className="min-w-0 truncate">{nearestZone(c)?.name ?? 'Outside areas'} <span className="text-ink-soft">({c.lat.toFixed(2)}, {c.lng.toFixed(2)})</span></span>
                  <span className="shrink-0 font-bold tabular-nums">{c.requests}{c.waiting ? ` · ${c.waiting} waiting` : ''}</span>
                </div>
              ))}
            </Card>
          )}
          <Card className="divide-y divide-line overflow-hidden">
            <p className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-ink-soft">Waiting for a driver</p>
            {waiting.length === 0 && <p className="px-4 py-3 text-sm text-ink-soft">None — all caught up.</p>}
            {waiting.slice(0, 8).map((r) => (
              <button key={r.id} type="button" onClick={() => setSelected(`w-${r.id}`)} className="flex w-full items-start gap-2 px-4 py-3 text-left text-sm hover:bg-surface">
                <Clock className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <span className="min-w-0"><span className="block truncate font-bold">{r.pickupAddress}</span><span className="block text-ink-soft">{r.isAsap ? 'Now' : formatRideTime(r.scheduledAt)} · {r.zoneName ?? 'no area'}</span></span>
              </button>
            ))}
          </Card>
          <Card className="divide-y divide-line overflow-hidden">
            <p className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-ink-soft">Drivers</p>
            {(drivers ?? []).filter((d) => !d.deactivated).map((d) => (
              <button key={d.id} type="button" disabled={!d.location} onClick={() => setSelected(`d-${d.id}`)} className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm hover:bg-surface disabled:opacity-60">
                <span className={cn('size-2.5 shrink-0 rounded-full', d.online ? 'bg-emerald-500' : 'bg-line')} />
                {active.some((r) => r.driverId === d.id) ? <Car className="size-4 shrink-0 text-sky-700" /> : <UserRound className="size-4 shrink-0 text-ink-soft" />}
                <span className="min-w-0 flex-1 truncate font-semibold">{d.fullName}</span>
                <span className="shrink-0 text-xs text-ink-soft">{d.location ? ago(d.location.updatedAt) : 'no location'}</span>
              </button>
            ))}
          </Card>
        </aside>
      </div>
    </div>
  );
};
