import React, { useCallback, useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ArrowDownLeft, ArrowUpRight, Copy, Gift, Loader2, Plus, Share2, Wallet as WalletIcon } from 'lucide-react';
import type { ReferralSummary, Wallet } from '../../types/car';
import { backend } from '../../lib/backend';
import { shareLink } from '../../lib/share';
import { useAppState } from '../../state/AppState';
import { formatNaira } from '../../utils/currency';
import { Button, cn } from '../ui/Button';
import { Card, Container, PageTitle, SectionLabel } from '../ui/Layout';

const AMOUNTS = [5000, 10000, 20000, 50000];
const KIND_LABEL: Record<string, string> = {
  topup: 'Top-up', referral: 'Referral reward', ride_payment: 'Ride payment', refund: 'Refund', adjustment: 'Adjustment'
};

export const referralLink = (code: string) => `${window.location.origin}/signin?ref=${encodeURIComponent(code)}`;

/** In-app wallet (top up, pay rides, refunds and rewards land here) plus the invite-a-friend programme. */
export const WalletScreen: React.FC = () => {
  const { profile, authReady, showToast, setProfile } = useAppState();
  const [params, setParams] = useSearchParams();
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [referral, setReferral] = useState<ReferralSummary | null>(null);
  const [amount, setAmount] = useState(10000);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');

  const load = useCallback(async () => {
    const [w, r] = await Promise.all([backend.getWallet(), backend.getReferralSummary()]);
    setWallet(w);
    setReferral(r);
  }, []);

  useEffect(() => {
    if (!profile) return;
    void load().catch((e) => showToast(e instanceof Error ? e.message : 'Could not load your wallet', 'error'));
    return backend.onWalletChange(() => void load());
  }, [profile?.id, load, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back from Paystack: confirm the top-up server-side (the webhook does it too).
  useEffect(() => {
    const reference = params.get('reference') ?? params.get('trxref');
    if (!reference || !profile) return;
    setParams({}, { replace: true });
    void backend.verifyPayment(reference).then(() => {
      showToast('Top-up received', 'success');
      void load();
    }).catch((e) => showToast(e instanceof Error ? e.message : 'We couldn’t confirm the top-up yet', 'error'));
  }, [params, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (window.location.hash === '#invite') document.getElementById('invite')?.scrollIntoView({ behavior: 'smooth' });
  }, [referral]);

  if (authReady && !profile) return <Navigate to="/signin?next=/wallet" replace />;

  const topUpAmount = custom ? Math.round(Number(custom.replace(/[^\d]/g, ''))) : amount;
  const topUp = async () => {
    setBusy(true);
    try {
      const { redirectUrl } = await backend.topUpWallet(topUpAmount, `${window.location.origin}/wallet`);
      if (redirectUrl) {
        window.location.href = redirectUrl;
        return;
      }
      showToast(`${formatNaira(topUpAmount)} added to your wallet`, 'success');
      setCustom('');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Top-up failed', 'error');
    }
    setBusy(false);
  };

  const applyCode = async () => {
    try {
      const name = await backend.applyReferralCode(code);
      showToast(`Code applied — you and ${name} each get ${formatNaira(referral?.rewardAmount ?? 0)} after your first trip`, 'success');
      setCode('');
      await load();
      const p = await backend.getProfile();
      if (p) setProfile(p);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'That code didn’t work', 'error');
    }
  };

  const share = async () => {
    if (!referral) return;
    const result = await shareLink(referralLink(referral.code), 'Ride with Aurevon',
      `Join Aurevon with my code ${referral.code} and we both get ${formatNaira(referral.rewardAmount)} after your first trip.`);
    if (result === 'copied') showToast('Invite link copied', 'success');
  };

  return (
    <Container className="max-w-4xl pb-10">
      <PageTitle title="Wallet" subtitle="Pay for rides in one tap. Refunds and rewards land here." />
      <div className="lg:grid lg:grid-cols-[1fr_360px] lg:gap-8">
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <div className="bg-ink p-6 text-white">
              <p className="flex items-center gap-2 text-sm font-bold text-white/70"><WalletIcon className="size-4" /> Balance</p>
              <p className="mt-1 text-4xl font-extrabold tracking-tight">{wallet ? formatNaira(wallet.balance) : '…'}</p>
            </div>
            <div className="space-y-3 p-5">
              <SectionLabel className="mb-0">Top up</SectionLabel>
              <div className="grid grid-cols-4 gap-2">
                {AMOUNTS.map((a) => (
                  <button key={a} type="button" aria-pressed={!custom && amount === a} onClick={() => { setAmount(a); setCustom(''); }}
                    className={cn('min-h-11 rounded-xl border text-sm font-bold', !custom && amount === a ? 'border-ink bg-ink text-white' : 'border-line bg-white')}>
                    {formatNaira(a).replace(',000', 'k')}
                  </button>
                ))}
              </div>
              <label className="block">
                <span className="mb-1.5 block text-sm font-bold text-ink-muted">Other amount</span>
                <input className="field" inputMode="numeric" placeholder="₦1,000 – ₦1,000,000" value={custom} onChange={(e) => setCustom(e.target.value)} />
              </label>
              <Button block size="lg" disabled={busy || !(topUpAmount >= 1000 && topUpAmount <= 1000000)} onClick={() => void topUp()}>
                {busy ? <Loader2 className="size-5 animate-spin" /> : <Plus className="size-5" />} Top up {topUpAmount >= 1000 ? formatNaira(topUpAmount) : ''}
              </Button>
              <p className="text-center text-xs text-ink-soft">
                {backend.isDemo ? 'Demo: the amount is added instantly and no card is charged.' : 'Card, bank transfer or USSD through Paystack.'}
              </p>
            </div>
          </Card>

          <section>
            <SectionLabel>Transactions</SectionLabel>
            <Card className="divide-y divide-line overflow-hidden">
              {!wallet?.transactions.length && <p className="p-5 text-sm text-ink-soft">No transactions yet.</p>}
              {wallet?.transactions.map((t) => (
                <div key={t.id} className="flex items-center gap-3 p-4">
                  <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl', t.amount > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-surface-2')}>
                    {t.amount > 0 ? <ArrowDownLeft className="size-5" /> : <ArrowUpRight className="size-5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold">{KIND_LABEL[t.kind] ?? t.kind}</span>
                    <span className="block truncate text-sm text-ink-soft">{t.note} · {new Date(t.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={cn('block font-extrabold', t.amount > 0 && 'text-emerald-700')}>{t.amount > 0 ? '+' : '−'}{formatNaira(Math.abs(t.amount))}</span>
                    <span className="block text-xs text-ink-soft">{formatNaira(t.balanceAfter)}</span>
                  </span>
                </div>
              ))}
            </Card>
          </section>
        </div>

        <aside id="invite" className="mt-6 scroll-mt-24 space-y-4 lg:mt-0">
          <Card className="p-5">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-soft text-brand"><Gift className="size-6" /></span>
            <p className="mt-3 text-lg font-extrabold">Invite friends, get {referral ? formatNaira(referral.rewardAmount) : '…'}</p>
            <p className="mt-1 text-sm text-ink-soft">
              When a friend signs up with your code and completes their first ride or rental, you both get {referral ? formatNaira(referral.rewardAmount) : 'a reward'} in your wallet.
            </p>
            {referral && (
              <>
                <div className="mt-4 flex items-center gap-2 rounded-2xl border border-dashed border-ink-soft p-3">
                  <span className="flex-1 font-mono text-lg font-extrabold tracking-widest">{referral.code}</span>
                  <Button size="sm" variant="ghost" aria-label="Copy code" onClick={() => void navigator.clipboard?.writeText(referral.code).then(() => showToast('Code copied', 'success'))}>
                    <Copy className="size-4" />
                  </Button>
                </div>
                <Button block className="mt-3" onClick={() => void share()}><Share2 className="size-4" /> Share invite link</Button>
                <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                  {[['Joined', referral.joined], ['Rewarded', referral.rewarded], ['Earned', formatNaira(referral.earned)]].map(([k, v]) => (
                    <div key={k as string} className="rounded-2xl bg-surface-2 p-2">
                      <dd className="font-extrabold">{v}</dd>
                      <dt className="text-xs text-ink-soft">{k}</dt>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </Card>

          {referral && !profile?.referred && !referral.referredByName && (
            <Card className="p-5">
              <p className="font-bold">Got a friend’s code?</p>
              <p className="mt-1 text-sm text-ink-soft">Enter it before your first trip, within 30 days of joining.</p>
              <div className="mt-3 flex gap-2">
                <label className="flex-1"><span className="sr-only">Referral code</span>
                  <input className="field uppercase" value={code} onChange={(e) => setCode(e.target.value)} placeholder="CODE" />
                </label>
                <Button variant="secondary" disabled={!code.trim()} onClick={() => void applyCode()}>Apply</Button>
              </div>
            </Card>
          )}
          {referral?.referredByName && (
            <p className="rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-900">
              You joined with {referral.referredByName}’s code. Your reward arrives after your first completed trip.
            </p>
          )}
        </aside>
      </div>
    </Container>
  );
};
