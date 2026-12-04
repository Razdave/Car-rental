// POST { rideId } → { status: 'calling' }
// Call masking: rings the caller's own phone from the shared Aurevon number, then connects them to the other
// party — customer and driver only ever see the Aurevon number. Uses Twilio's Calls API with inline TwiML.
// Secrets: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PROXY_NUMBER (E.164). Then turn on call_masking in Settings.
import { adminClient, HttpError, json, requireUser, serve } from '../_shared/util.ts';

const e164 = (p: string) => {
  const d = p.replace(/\D/g, '');
  return d.startsWith('0') && d.length === 11 ? `+234${d.slice(1)}` : `+${d}`;
};
const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

serve(async (req) => {
  const user = await requireUser(req);
  const { rideId } = await req.json().catch(() => ({}));
  if (typeof rideId !== 'string') throw new HttpError(400, 'rideId is required.');
  const admin = adminClient();

  const { data: ride } = await admin
    .from('rides')
    .select('id, status, customer_id, driver_id, customer_phone, driver_phone, completed_at')
    .eq('id', rideId)
    .maybeSingle();
  if (!ride) throw new HttpError(404, 'Ride not found.');
  const role = ride.customer_id === user.id ? 'customer' : ride.driver_id === user.id ? 'driver' : null;
  if (!role) throw new HttpError(404, 'Ride not found.');
  const recentlyDone = ride.status === 'completed' && ride.completed_at && Date.now() - Date.parse(ride.completed_at) < 30 * 60000;
  if (!['accepted', 'in_progress'].includes(ride.status) && !recentlyDone) throw new HttpError(409, 'Calls are available during the ride.');

  const { data: me } = await admin.from('profiles').select('phone').eq('id', user.id).single();
  const from = role === 'customer' ? me?.phone || ride.customer_phone : me?.phone || ride.driver_phone;
  const to = role === 'customer' ? ride.driver_phone : ride.customer_phone;
  if (!from) throw new HttpError(409, 'Add your phone number to your profile first.');
  if (!to) throw new HttpError(409, 'There’s no number for the other person yet.');

  const { count } = await admin
    .from('masked_calls')
    .select('id', { count: 'exact', head: true })
    .eq('ride_id', rideId)
    .eq('caller_id', user.id)
    .gte('created_at', new Date(Date.now() - 10 * 60000).toISOString());
  if ((count ?? 0) >= 5) throw new HttpError(429, 'Too many calls — please wait a few minutes or use chat.');

  const sid = Deno.env.get('TWILIO_ACCOUNT_SID');
  const token = Deno.env.get('TWILIO_AUTH_TOKEN');
  const proxy = Deno.env.get('TWILIO_PROXY_NUMBER');
  if (!sid || !token || !proxy) throw new HttpError(503, 'Masked calling isn’t set up yet. Please use chat, or call our office.');

  const twiml =
    `<Response><Say>Connecting you to your ${role === 'customer' ? 'driver' : 'passenger'} through Aurevon.</Say>` +
    `<Dial callerId="${xml(proxy)}" timeLimit="1800" timeout="30">${xml(e164(to))}</Dial></Response>`;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${sid}:${token}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: e164(from), From: proxy, Twiml: twiml })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, out.message ?? `Twilio error (${res.status}).`);
  await admin.from('masked_calls').insert({ ride_id: rideId, caller_id: user.id, caller_role: role, provider_ref: out.sid ?? null });
  return json(req, { status: 'calling' });
});
