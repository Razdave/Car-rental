import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, MapPin, Star } from 'lucide-react';
import type { BookingMessage, Ride, RideChatMessage, RidePosition, RideRating } from '../../types/car';
import { backend } from '../../lib/backend';
import { RATING_TAGS } from '../../lib/rides';
import { mapsUrl } from '../../lib/share';
import { useAppState } from '../../state/AppState';
import { ChatThread } from '../messaging/ChatThread';
import { Button, cn } from '../ui/Button';
import { Card } from '../ui/Layout';
import { Sheet } from '../ui/Sheet';

// ---------------------------------------------------------------- live map
const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : 'over an hour ago';
};

/** OpenStreetMap embed centred on the driver (no map SDK or API key needed). */
export const LiveMap: React.FC<{ position: RidePosition | null; waitingText: string; className?: string }> = ({ position, waitingText, className }) => {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 10000);
    return () => window.clearInterval(t);
  }, []);
  if (!position) {
    return (
      <div className={cn('flex h-48 flex-col items-center justify-center gap-2 rounded-2xl bg-surface-2 text-center text-sm text-ink-soft', className)}>
        <MapPin className="size-6" />
        <p className="max-w-xs px-4">{waitingText}</p>
      </div>
    );
  }
  const d = 0.008;
  const src = `https://www.openstreetmap.org/export/embed.html?bbox=${position.lng - d},${position.lat - d},${position.lng + d},${position.lat + d}&layer=mapnik&marker=${position.lat},${position.lng}`;
  const stale = Date.now() - Date.parse(position.recordedAt) > 2 * 60000;
  return (
    <div className={className}>
      <iframe title="Driver location map" src={src} className="h-56 w-full rounded-2xl border border-line" loading="lazy" />
      <div className="mt-2 flex items-center justify-between gap-3 text-sm">
        <span className={cn('inline-flex items-center gap-1.5 font-semibold', stale ? 'text-amber-700' : 'text-emerald-700')}>
          <span className={cn('size-2 rounded-full', stale ? 'bg-amber-500' : 'animate-pulse bg-emerald-500')} />
          {stale ? `Last seen ${ago(position.recordedAt)}` : `Live · updated ${ago(position.recordedAt)}`}
          {position.speedKmh ? ` · ${position.speedKmh} km/h` : ''}
        </span>
        <a href={mapsUrl(position.lat, position.lng)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-ink-muted hover:text-ink">
          Open in Maps <ExternalLink className="size-3.5" />
        </a>
      </div>
    </div>
  );
};

/** Latest driver position for a ride, kept live. */
export function useRidePosition(rideId: string | undefined, enabled: boolean) {
  const [position, setPosition] = useState<RidePosition | null>(null);
  const load = useCallback(async () => {
    if (!rideId) return;
    setPosition(await backend.latestRidePosition(rideId).catch(() => null));
  }, [rideId]);
  useEffect(() => {
    if (!rideId || !enabled) return;
    void load();
    const off = backend.onRidePosition(rideId, () => void load());
    const poll = window.setInterval(() => void load(), 15000);
    return () => {
      off();
      window.clearInterval(poll);
    };
  }, [rideId, enabled, load]);
  return position;
}

// ---------------------------------------------------------------- driver ↔ customer chat
export const RideChatSheet: React.FC<{ ride: Ride | null; viewer: 'customer' | 'driver'; onClose: () => void }> = ({ ride, viewer, onClose }) => {
  const { showToast } = useAppState();
  const [messages, setMessages] = useState<RideChatMessage[]>([]);
  const rideId = ride?.id;
  useEffect(() => {
    if (!rideId) return;
    const load = () => void backend.listRideMessages(rideId).then(setMessages).catch(() => {});
    load();
    return backend.onRideMessages(rideId, load);
  }, [rideId]);
  if (!ride) return null;
  const other = viewer === 'customer' ? ride.driverName ?? 'Driver' : ride.customerName.split(' ')[0] || 'Passenger';
  const open = ride.status === 'accepted' || ride.status === 'in_progress';
  // ChatThread speaks customer/staff: "mine" maps to its customer side.
  const thread: BookingMessage[] = messages.map((m) => ({
    id: m.id, customerId: '', bookingId: null, body: m.body, createdAt: m.createdAt,
    sender: m.sender === viewer ? 'customer' : 'staff', senderName: other
  }));
  return (
    <Sheet open onClose={onClose} title={`Chat with ${other}`} description={open ? `Ride ${ride.id} · messages are kept with the ride` : 'This chat closed when the ride ended.'} size="md">
      <div className="flex h-[60dvh] flex-col overflow-hidden rounded-2xl border border-line bg-surface">
        <ChatThread
          messages={thread}
          viewer="customer"
          emptyText={viewer === 'customer' ? 'Say where to find you, or ask your driver anything.' : 'Let the passenger know you’re on the way.'}
          className="flex-1"
          onSend={async (body) => {
            if (!open) throw new Error('closed');
            try {
              const m = await backend.sendRideMessage(ride.id, body, viewer);
              setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
            } catch (e) {
              showToast(e instanceof Error ? e.message : 'Message not sent', 'error');
              throw e;
            }
          }}
        />
      </div>
    </Sheet>
  );
};

// ---------------------------------------------------------------- ratings
export const Stars: React.FC<{ value: number; className?: string }> = ({ value, className }) => (
  <span className={cn('inline-flex', className)} aria-label={`${value} out of 5 stars`}>
    {[1, 2, 3, 4, 5].map((n) => (
      <Star key={n} className={cn('size-4', n <= Math.round(value) ? 'fill-amber-400 text-amber-400' : 'text-line')} aria-hidden="true" />
    ))}
  </span>
);

const LABELS = ['', 'Poor', 'Not great', 'OK', 'Good', 'Excellent'];

/** Rate a completed ride 1–5 stars with optional tags and a comment; shows the rating once given. */
export const RateRideCard: React.FC<{ ride: Ride }> = ({ ride }) => {
  const { showToast } = useAppState();
  const [existing, setExisting] = useState<RideRating | null | undefined>(undefined);
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void backend.getRideRating(ride.id).then(setExisting).catch(() => setExisting(null));
  }, [ride.id]);
  if (existing === undefined) return null;
  if (existing) {
    return (
      <Card className="p-5">
        <p className="text-sm font-bold text-ink-muted">Your rating</p>
        <div className="mt-1 flex items-center gap-2"><Stars value={existing.rating} /><span className="text-sm font-bold">{LABELS[existing.rating]}</span></div>
        {existing.tags.length > 0 && <p className="mt-2 text-sm text-ink-soft">{existing.tags.join(' · ')}</p>}
        {existing.comment && <p className="mt-1 text-sm">“{existing.comment}”</p>}
      </Card>
    );
  }
  const shown = hover || rating;
  const options = rating >= 4 ? RATING_TAGS.good : rating > 0 ? RATING_TAGS.bad : [];
  const submit = async () => {
    setBusy(true);
    try {
      setExisting(await backend.rateRide(ride.id, rating, comment, tags));
      showToast(rating <= 3 ? 'Thanks — a manager will look into this personally' : 'Thanks for rating your ride', 'success');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not save your rating', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-5">
      <p className="font-extrabold">How was your ride{ride.driverName ? ` with ${ride.driverName.split(' ')[0]}` : ''}?</p>
      <div className="mt-3 flex items-center gap-1" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? 's' : ''}`}
            onMouseEnter={() => setHover(n)} onClick={() => { setRating(n); setTags([]); }}
            className="flex size-11 items-center justify-center rounded-xl hover:bg-surface-2">
            <Star className={cn('size-7 transition-colors', n <= shown ? 'fill-amber-400 text-amber-400' : 'text-line')} />
          </button>
        ))}
        <span className="ml-2 text-sm font-bold text-ink-muted">{LABELS[shown]}</span>
      </div>
      {rating > 0 && (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            {options.map((t) => (
              <button key={t} type="button" aria-pressed={tags.includes(t)} onClick={() => setTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))}
                className={cn('min-h-10 rounded-xl border px-3 text-sm font-bold', tags.includes(t) ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
                {t}
              </button>
            ))}
          </div>
          <label className="mt-3 block">
            <span className="sr-only">Comment</span>
            <textarea className="field min-h-20" maxLength={1000} placeholder={rating <= 3 ? 'What went wrong? A manager reads every low rating.' : 'Anything to add? (optional)'} value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
          <Button className="mt-3" disabled={busy} onClick={() => void submit()}>
            {busy && <Loader2 className="size-4 animate-spin" />} Submit rating
          </Button>
        </>
      )}
    </Card>
  );
};
