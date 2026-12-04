import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { cn } from '../ui/Button';

/**
 * Lightweight slippy map on OpenStreetMap tiles: markers, circles (geofences), drag, zoom, click-to-pick.
 * No SDK or API key. For heavy production traffic, point TILE_URL at your own or a paid tile provider
 * (OSM's public tiles have a fair-use policy).
 */
const TILE_URL = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const TILE = 256;

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  /** Tailwind background class, e.g. bg-emerald-500. */
  color: string;
  label: string;
  /** Short text inside the pin (initials, an icon character). */
  glyph?: string;
  pulse?: boolean;
  onClick?: () => void;
}
export interface MapCircle {
  id: string;
  lat: number;
  lng: number;
  radiusKm: number;
  /** CSS color for stroke/fill. */
  color: string;
  label?: string;
  /** Default 0.12 (outlines like geofences); heat squares use more. */
  fillOpacity?: number;
  /** Keep small circles visible when zoomed out (heat squares). */
  minRadiusPx?: number;
}

const project = (lat: number, lng: number, z: number) => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  const scale = TILE * 2 ** z;
  return { x: ((lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
};
const unproject = (x: number, y: number, z: number) => {
  const scale = TILE * 2 ** z;
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng };
};
const metersPerPx = (lat: number, z: number) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/** Zoom level and centre that fit every point (and circle) in the given box. */
export function fitView(points: Array<{ lat: number; lng: number; radiusKm?: number }>, width: number, height: number) {
  if (!points.length) return { center: { lat: 6.0, lng: 5.8 }, zoom: 6 };
  for (let z = 15; z >= 3; z--) {
    const ps = points.flatMap((p) => {
      const c = project(p.lat, p.lng, z);
      const r = p.radiusKm ? (p.radiusKm * 1000) / metersPerPx(p.lat, z) : 0;
      return [{ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y + r }];
    });
    const minX = Math.min(...ps.map((p) => p.x)), maxX = Math.max(...ps.map((p) => p.x));
    const minY = Math.min(...ps.map((p) => p.y)), maxY = Math.max(...ps.map((p) => p.y));
    if (maxX - minX <= width - 60 && maxY - minY <= height - 60) {
      return { center: unproject((minX + maxX) / 2, (minY + maxY) / 2, z), zoom: z };
    }
  }
  return { center: { lat: points[0].lat, lng: points[0].lng }, zoom: 3 };
}

interface Props {
  markers?: MapMarker[];
  circles?: MapCircle[];
  /** Initial view; defaults to fitting markers and circles. */
  center?: { lat: number; lng: number };
  zoom?: number;
  onPick?: (lat: number, lng: number) => void;
  className?: string;
  /** Re-fit when this key changes (e.g. a filter). */
  fitKey?: string;
  ariaLabel: string;
}

export const TileMap: React.FC<Props> = ({ markers = [], circles = [], center, zoom, onPick, className, fitKey, ariaLabel }) => {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  const [view, setView] = useState<{ center: { lat: number; lng: number }; zoom: number } | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit to content on first render and when fitKey changes.
  const fitPoints = useMemo(() => [...markers.map((m) => ({ lat: m.lat, lng: m.lng })), ...circles.map((c) => ({ lat: c.lat, lng: c.lng, radiusKm: c.radiusKm }))], [markers, circles]);
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    const key = fitKey ?? 'once';
    if (fitted.current === key && view) return;
    if (size.w < 50) return;
    fitted.current = key;
    setView(center && zoom ? { center, zoom } : fitView(fitPoints, size.w, size.h));
  }, [fitKey, size.w, size.h, fitPoints.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const v = view ?? { center: center ?? { lat: 6, lng: 5.8 }, zoom: zoom ?? 6 };
  const c = project(v.center.lat, v.center.lng, v.zoom);
  const left = c.x - size.w / 2;
  const top = c.y - size.h / 2;
  const toScreen = (lat: number, lng: number) => {
    const p = project(lat, lng, v.zoom);
    return { x: p.x - left, y: p.y - top };
  };

  const tiles: Array<{ key: string; src: string; x: number; y: number }> = [];
  const n = 2 ** v.zoom;
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + size.w) / TILE); tx++) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + size.h) / TILE); ty++) {
      if (ty < 0 || ty >= n) continue;
      tiles.push({ key: `${v.zoom}/${tx}/${ty}`, src: TILE_URL(v.zoom, ((tx % n) + n) % n, ty), x: tx * TILE - left, y: ty * TILE - top });
    }
  }

  const setZoom = useCallback((z: number) => setView((cur) => ({ center: (cur ?? v).center, zoom: Math.max(3, Math.min(18, z)) })), [v]);

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, cx: c.x, cy: c.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (d.moved) setView({ center: unproject(d.cx - dx, d.cy - dy, v.zoom), zoom: v.zoom });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved && onPick && box.current) {
      const r = box.current.getBoundingClientRect();
      const p = unproject(left + (e.clientX - r.left), top + (e.clientY - r.top), v.zoom);
      onPick(Math.round(p.lat * 1e5) / 1e5, Math.round(p.lng * 1e5) / 1e5);
    }
  };

  return (
    <div
      ref={box}
      role="application"
      aria-label={ariaLabel}
      className={cn('relative touch-none select-none overflow-hidden rounded-2xl border border-line bg-[#e8e6df]', onPick ? 'cursor-crosshair' : 'cursor-grab', className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onWheel={(e) => setZoom(v.zoom + (e.deltaY < 0 ? 1 : -1))}
    >
      {tiles.map((t) => (
        <img key={t.key} src={t.src} alt="" draggable={false} className="pointer-events-none absolute size-64 max-w-none" style={{ left: t.x, top: t.y }} />
      ))}
      <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
        {circles.map((ci) => {
          const p = toScreen(ci.lat, ci.lng);
          const r = Math.max(ci.minRadiusPx ?? 0, (ci.radiusKm * 1000) / metersPerPx(ci.lat, v.zoom));
          return (
            <g key={ci.id}>
              <circle cx={p.x} cy={p.y} r={r} fill={ci.color} fillOpacity={ci.fillOpacity ?? 0.12} stroke={ci.color} strokeWidth={ci.fillOpacity ? 1 : 2} />
              {ci.label && r > 30 && (
                <text x={p.x} y={p.y - r + 16} textAnchor="middle" className="fill-ink text-[11px] font-bold" style={{ paintOrder: 'stroke', stroke: 'white', strokeWidth: 3 }}>{ci.label}</text>
              )}
            </g>
          );
        })}
      </svg>
      {markers.map((m) => {
        const p = toScreen(m.lat, m.lng);
        if (p.x < -20 || p.y < -20 || p.x > size.w + 20 || p.y > size.h + 20) return null;
        return (
          <button
            key={m.id}
            type="button"
            title={m.label}
            aria-label={m.label}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={m.onClick}
            className={cn('group absolute flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-[11px] font-extrabold text-white shadow-lg ring-2 ring-white', m.color, !m.onClick && 'cursor-default')}
            style={{ left: p.x, top: p.y }}
          >
            {m.pulse && <span className={cn('absolute inset-0 animate-ping rounded-full opacity-50', m.color)} />}
            <span className="relative">{m.glyph ?? ''}</span>
            <span className="pointer-events-none absolute bottom-full left-1/2 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2 py-1 text-xs font-semibold text-white group-hover:block group-focus:block">
              {m.label}
            </span>
          </button>
        );
      })}
      <div className="absolute right-3 top-3 flex flex-col overflow-hidden rounded-xl border border-line bg-white shadow-card">
        <button type="button" aria-label="Zoom in" onPointerDown={(e) => e.stopPropagation()} onClick={() => setZoom(v.zoom + 1)} className="flex size-10 items-center justify-center hover:bg-surface-2"><Plus className="size-4" /></button>
        <button type="button" aria-label="Zoom out" onPointerDown={(e) => e.stopPropagation()} onClick={() => setZoom(v.zoom - 1)} className="flex size-10 items-center justify-center border-t border-line hover:bg-surface-2"><Minus className="size-4" /></button>
      </div>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()} className="absolute bottom-0 right-0 bg-white/80 px-1.5 text-[10px] text-ink-muted">© OpenStreetMap contributors</a>
    </div>
  );
};
