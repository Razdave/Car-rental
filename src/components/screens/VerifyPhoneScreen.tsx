import React, { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, MessageCircle, Smartphone } from 'lucide-react';
import type { OtpChannel } from '../../types/car';
import { backend } from '../../lib/backend';
import { DEMO_SIGN_IN_CODE } from '../../lib/backend/local';
import { formatPhone, toE164 } from '../../lib/phone';
import { useAppState } from '../../state/AppState';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, Container, DetailHeader } from '../ui/Layout';

/** Choose SMS or WhatsApp for one-time codes. */
export const ChannelPicker: React.FC<{ value: OtpChannel; onChange: (c: OtpChannel) => void }> = ({ value, onChange }) => (
  <div role="radiogroup" aria-label="Send the code by" className="grid grid-cols-2 gap-2">
    {([['sms', 'Text message', Smartphone], ['whatsapp', 'WhatsApp', MessageCircle]] as const).map(([id, label, Icon]) => (
      <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)}
        className={cn('inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border text-sm font-bold', value === id ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink-muted')}>
        <Icon className="size-4" /> {label}
      </button>
    ))}
  </div>
);

/**
 * Phone verification for accounts made with email, Google or Facebook (phone sign-ups are already verified).
 * Required before the first booking; reached right after sign-up or from Profile.
 */
export const VerifyPhoneScreen: React.FC = () => {
  const [params] = useSearchParams();
  const next = params.get('next') || '/profile';
  const navigate = useNavigate();
  const { profile, authReady, setProfile, showToast } = useAppState();
  const [phone, setPhone] = useState('');
  const [channel, setChannel] = useState<OtpChannel>('whatsapp');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (profile?.phone) setPhone((p) => p || profile.phone);
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (authReady && !profile) return <Navigate to={`/signin?next=${encodeURIComponent(`/verify-phone?next=${next}`)}`} replace />;
  const e164 = toE164(phone);

  const send = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!e164) return setError('Enter a mobile number, e.g. 0803 123 4567 or +44 7700 900123.');
    setBusy(true);
    setError(null);
    try {
      await backend.startPhoneVerification(e164, channel);
      setStep('code');
      setCode('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the code.');
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setProfile(await backend.confirmPhoneVerification(e164!, code.trim()));
      showToast('Phone number verified', 'success');
      navigate(next, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That code didn’t work.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DetailHeader fallback={next} title="Verify your phone" />
      <Container className="max-w-md py-8">
        <Card className="p-6">
          {profile?.phoneVerified && step === 'phone' && (
            <p className="mb-4 flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">
              <CheckCircle2 className="size-4" /> {formatPhone(profile.phone)} is verified. You can change it below.
            </p>
          )}
          <h1 className="text-2xl font-extrabold">{step === 'phone' ? 'Add your mobile number' : 'Enter the code'}</h1>
          <p className="mt-1 text-sm text-ink-soft">
            {step === 'phone'
              ? 'Drivers and our team use it to reach you about your trips. We’ll send a 6-digit code to confirm it.'
              : `We sent a code by ${channel === 'whatsapp' ? 'WhatsApp' : 'text message'} to ${e164 ? formatPhone(e164) : phone}.`}
          </p>
          {backend.isDemo && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">Demo mode: nothing is sent. Use code <span className="font-mono">{DEMO_SIGN_IN_CODE}</span>.</p>}
          {step === 'phone' ? (
            <form onSubmit={send} className="mt-6 space-y-4" noValidate>
              <Field label="Mobile number" hint="Nigerian numbers can start with 0. Other countries: include the + code." error={error ?? undefined}>
                <input className="field" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0803 123 4567" />
              </Field>
              <div>
                <p className="mb-1.5 text-sm font-bold text-ink-muted">Send the code by</p>
                <ChannelPicker value={channel} onChange={setChannel} />
              </div>
              <Button type="submit" block size="lg" disabled={busy}>{busy && <Loader2 className="size-5 animate-spin" />} Send code</Button>
              <Button variant="ghost" block onClick={() => navigate(next, { replace: true })}>Later</Button>
            </form>
          ) : (
            <form onSubmit={confirm} className="mt-6 space-y-4">
              <Field label="6-digit code" error={error ?? undefined}>
                <input className="field text-center font-mono text-2xl tracking-[0.5em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              </Field>
              <Button type="submit" block size="lg" disabled={busy || code.length < 6}>{busy && <Loader2 className="size-5 animate-spin" />} Verify</Button>
              <Button variant="ghost" block onClick={() => setStep('phone')}>Change number or channel</Button>
            </form>
          )}
        </Card>
      </Container>
    </>
  );
};
