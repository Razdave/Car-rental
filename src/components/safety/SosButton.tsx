import React, { useState } from 'react';
import { CheckCircle2, Loader2, PhoneCall, Share2, ShieldAlert, Siren } from 'lucide-react';
import { backend } from '../../lib/backend';
import { currentPosition, shareLink } from '../../lib/share';
import { useAppState } from '../../state/AppState';
import { Button, cn } from '../ui/Button';
import { Sheet } from '../ui/Sheet';

/** Nigeria's national emergency number (police, fire, ambulance). */
export const EMERGENCY_NUMBER = '112';

interface Props {
  rideId?: string;
  bookingId?: string;
  /** Who is pressing it (decides the alert's role in the device demo). */
  as: 'customer' | 'driver';
  /** Customers can also share a live tracking link from here. */
  onShareTrip?: () => Promise<void>;
  className?: string;
}

/**
 * Emergency button: call 112 directly, and/or alert the Aurevon safety team with your location.
 * Pressing again within 2 minutes updates the location on the same alert.
 */
export const SosButton: React.FC<Props> = ({ rideId, bookingId, as, onShareTrip, className }) => {
  const { showToast } = useAppState();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [located, setLocated] = useState(false);

  const alertTeam = async () => {
    setState('sending');
    const pos = await currentPosition();
    try {
      await backend.raiseSos({
        rideId, bookingId, as, message,
        lat: pos?.coords.latitude ?? null, lng: pos?.coords.longitude ?? null, accuracyM: pos ? Math.round(pos.coords.accuracy) : null
      });
      setLocated(Boolean(pos));
      setState('sent');
    } catch (e) {
      setState('idle');
      showToast(e instanceof Error ? e.message : 'Could not send the alert — call 112', 'error');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); setState('idle'); }}
        className={cn('inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-extrabold uppercase tracking-wide text-white shadow-[0_6px_20px_rgb(214_27_4/0.28)] hover:bg-brand-dark', className)}
      >
        <Siren className="size-4" /> SOS
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} size="sm" title="Emergency help" description="If anyone is in danger, call emergency services first.">
        <div className="space-y-3">
          <a href={`tel:${EMERGENCY_NUMBER}`} className="flex min-h-16 items-center justify-center gap-3 rounded-2xl bg-brand text-lg font-extrabold text-white hover:bg-brand-dark">
            <PhoneCall className="size-5" /> Call {EMERGENCY_NUMBER}
          </a>
          {state === 'sent' ? (
            <div className="flex gap-3 rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-900" role="status">
              <CheckCircle2 className="size-5 shrink-0" />
              <p>
                <span className="font-bold">Our safety team has been alerted</span>{located ? ' with your location' : ' (location wasn’t available)'}.
                They’ll call you straight away. Press again to send an updated location.
              </p>
            </div>
          ) : (
            <>
              <label className="block">
                <span className="mb-1.5 block text-sm font-bold text-ink-muted">What’s happening? (optional)</span>
                <input className="field" maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Accident, feeling unsafe, medical" />
              </label>
            </>
          )}
          <Button block size="lg" variant="dark" disabled={state === 'sending'} onClick={() => void alertTeam()}>
            {state === 'sending' ? <Loader2 className="size-5 animate-spin" /> : <ShieldAlert className="size-5" />}
            {state === 'sent' ? 'Send location again' : 'Alert Aurevon safety team'}
          </Button>
          {onShareTrip && (
            <Button block variant="secondary" onClick={() => void onShareTrip()}>
              <Share2 className="size-4" /> Share live trip with a friend
            </Button>
          )}
          <p className="text-center text-xs text-ink-soft">Your location is sent only when you press the alert button.</p>
        </div>
      </Sheet>
    </>
  );
};

/** Creates the share link for a ride and opens the share sheet. */
export async function shareRideTracking(rideId: string, showToast: (m: string, t?: 'default' | 'success' | 'error') => void) {
  try {
    const token = await backend.shareRide(rideId);
    const result = await shareLink(`${window.location.origin}/track/${token}`, 'Follow my Aurevon ride', 'Track my ride live:');
    if (result === 'copied') showToast('Tracking link copied — send it to anyone you trust', 'success');
  } catch (e) {
    showToast(e instanceof Error ? e.message : 'Could not create the link', 'error');
  }
}
