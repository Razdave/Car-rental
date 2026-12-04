import React, { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, Mail, Smartphone } from 'lucide-react';
import { useAppState } from '../../state/AppState';
import { backend, type OAuthProvider, type Profile } from '../../lib/backend';
import { DEMO_SIGN_IN_CODE } from '../../lib/backend/local';
import { formatPhone, toE164 } from '../../lib/phone';
import { readStored, writeStored } from '../../lib/storage';
import type { OtpChannel } from '../../types/car';
import { ChannelPicker } from './VerifyPhoneScreen';
import { Field } from '../booking/BookingParts';
import { Button, cn } from '../ui/Button';
import { Card, Container, DetailHeader } from '../ui/Layout';

type Method = 'email' | 'phone';
const RESEND_SECONDS = 30;

const GoogleIcon = () => (
  <svg viewBox="0 0 48 48" className="size-5" aria-hidden="true">
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>
);

const FacebookIcon = () => (
  <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
    <path fill="#1877F2" d="M24 12a12 12 0 1 0-13.9 11.9v-8.4H7.1V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z" />
    <path fill="#fff" d="m16.7 15.5.5-3.5h-3.4V9.8c0-1 .5-1.9 2-1.9h1.5v-3s-1.4-.2-2.7-.2c-2.7 0-4.5 1.6-4.5 4.7V12h-3v3.5h3v8.4a12.1 12.1 0 0 0 3.7 0v-8.4z" />
  </svg>
);

/**
 * Passwordless sign-in. Accounts are created on first sign-in, whichever way the customer chooses:
 * Google or Facebook, or a 6-digit code sent by email or SMS.
 */
export const SignInScreen: React.FC = () => {
  const [params] = useSearchParams();
  const next = params.get('next') || '/profile';
  const navigate = useNavigate();
  const { profile, setProfile, showToast } = useAppState();
  const [method, setMethod] = useState<Method>('email');
  const [channel, setChannel] = useState<OtpChannel>('sms');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'start' | 'code'>('start');
  const [busy, setBusy] = useState<null | 'code' | 'verify' | OAuthProvider>(null);
  // Google/Facebook send errors back in the redirect URL.
  const [error, setError] = useState<string | null>(() => params.get('error_description')?.replace(/\+/g, ' ') ?? null);
  const [resendIn, setResendIn] = useState(0);
  // Invite links (/signin?ref=CODE): remember the code; AppState applies it once signed in.
  const [invite] = useState(() => {
    const ref = params.get('ref')?.trim().toUpperCase();
    if (ref) writeStored('aurevon.pendingReferral', ref);
    return ref || readStored<string | null>('aurevon.pendingReferral', null);
  });

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  if (profile) return <Navigate to={next} replace />;

  const e164 = toE164(phone);
  const target = method === 'email' ? email.trim() : e164 ? formatPhone(e164) : phone;

  const welcome = (p: Profile) => {
    setProfile(p);
    showToast(`Welcome, ${p.fullName.split(' ')[0]}`, 'success');
    // New email / Google / Facebook accounts confirm a phone number before their first booking.
    navigate(p.phoneVerified ? next : `/verify-phone?next=${encodeURIComponent(next)}`, { replace: true });
  };

  const sendCode = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (method === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter a valid email address.');
    if (method === 'phone' && !e164) return setError('Enter a mobile number, e.g. 0803 123 4567 or +44 7700 900123.');
    setBusy('code');
    setError(null);
    try {
      if (method === 'email') await backend.sendSignInCode(email.trim());
      else await backend.sendPhoneCode(e164!, channel);
      setStep('code');
      setCode('');
      setResendIn(RESEND_SECONDS);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the code.');
    } finally {
      setBusy(null);
    }
  };

  const verify = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('verify');
    setError(null);
    try {
      welcome(method === 'email' ? await backend.verifySignInCode(email.trim(), code.trim()) : await backend.verifyPhoneCode(e164!, code.trim()));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That code didn’t work.');
    } finally {
      setBusy(null);
    }
  };

  const social = async (provider: OAuthProvider) => {
    setBusy(provider);
    setError(null);
    try {
      const p = await backend.signInWithProvider(provider, next);
      if (p) welcome(p); // Supabase leaves the page for the provider instead
      else return; // keep the spinner while the browser redirects
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start sign-in.');
    }
    setBusy(null);
  };

  const switchMethod = (m: Method) => {
    setMethod(m);
    setError(null);
  };

  return (
    <>
      <DetailHeader fallback="/" title="Sign in" />
      <Container className="max-w-md py-8">
        <Card className="p-6">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
            {method === 'email' ? <Mail className="size-6" /> : <Smartphone className="size-6" />}
          </span>
          <h1 className="mt-4 text-2xl font-extrabold">
            {step === 'start' ? 'Sign in or create an account' : method === 'email' ? 'Check your email' : channel === 'whatsapp' ? 'Check WhatsApp' : 'Check your messages'}
          </h1>
          <p className="mt-1 text-sm text-ink-soft">
            {step === 'start'
              ? 'No password needed. New here? Your account is created the first time you sign in.'
              : `We sent a 6-digit code to ${target}. It expires in 10 minutes.`}
          </p>
          {invite && step === 'start' && (
            <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900">
              You’ve been invited. Code <span className="font-mono">{invite}</span> is applied when you sign in — you both get a reward after your first trip.
            </p>
          )}
          {backend.isDemo && (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
              Demo mode: nothing is sent. Use code <span className="font-mono">{DEMO_SIGN_IN_CODE}</span>.
            </p>
          )}

          {step === 'start' ? (
            <>
              <div className="mt-6 space-y-2.5">
                <Button variant="secondary" size="lg" block disabled={busy !== null} onClick={() => void social('google')}>
                  {busy === 'google' ? <Loader2 className="size-5 animate-spin" /> : <GoogleIcon />} Continue with Google
                </Button>
                <Button variant="secondary" size="lg" block disabled={busy !== null} onClick={() => void social('facebook')}>
                  {busy === 'facebook' ? <Loader2 className="size-5 animate-spin" /> : <FacebookIcon />} Continue with Facebook
                </Button>
              </div>

              <div className="my-6 flex items-center gap-3 text-xs font-bold uppercase tracking-wider text-ink-soft" aria-hidden="true">
                <span className="h-px flex-1 bg-line" /> or use a code <span className="h-px flex-1 bg-line" />
              </div>

              <div role="tablist" aria-label="Get a code by" className="grid grid-cols-2 gap-1 rounded-2xl bg-surface-2 p-1">
                {(['email', 'phone'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={method === m}
                    onClick={() => switchMethod(m)}
                    className={cn(
                      'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl text-sm font-bold transition-colors',
                      method === m ? 'bg-white text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                    )}
                  >
                    {m === 'email' ? <Mail className="size-4" /> : <Smartphone className="size-4" />}
                    {m === 'email' ? 'Email' : 'Phone'}
                  </button>
                ))}
              </div>

              <form onSubmit={sendCode} className="mt-4 space-y-4" noValidate>
                {method === 'email' ? (
                  <Field label="Email" error={error ?? undefined}>
                    <input className="field" type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                  </Field>
                ) : (
                  <>
                    <Field label="Mobile number" hint="Nigerian numbers can start with 0. Other countries: include the + code." error={error ?? undefined}>
                      <input className="field" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} />
                    </Field>
                    <ChannelPicker value={channel} onChange={setChannel} />
                  </>
                )}
                <Button type="submit" block size="lg" disabled={busy !== null}>
                  {busy === 'code' && <Loader2 className="size-5 animate-spin" />} {method === 'email' ? 'Email me a code' : channel === 'whatsapp' ? 'Send code on WhatsApp' : 'Text me a code'}
                </Button>
              </form>
            </>
          ) : (
            <form onSubmit={verify} className="mt-6 space-y-4">
              <Field label="6-digit code" error={error ?? undefined}>
                <input
                  className="field text-center font-mono text-2xl tracking-[0.5em]"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                />
              </Field>
              <Button type="submit" block size="lg" disabled={busy !== null || code.length < 6}>
                {busy === 'verify' && <Loader2 className="size-5 animate-spin" />} Sign in
              </Button>
              <div className="flex gap-2">
                <Button variant="ghost" block disabled={resendIn > 0 || busy !== null} onClick={() => void sendCode()}>
                  {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
                </Button>
                <Button variant="ghost" block onClick={() => { setStep('start'); setError(null); }}>
                  {method === 'email' ? 'Change email' : 'Change number'}
                </Button>
              </div>
            </form>
          )}
        </Card>
        <p className="mt-4 text-center text-xs text-ink-soft">
          By continuing you agree to our rental terms and privacy policy.
        </p>
      </Container>
    </>
  );
};
