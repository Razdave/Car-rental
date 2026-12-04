// Supabase Auth "Send SMS" hook: delivers sign-in and phone-verification codes by WhatsApp or SMS.
// The app records the customer's choice (set_otp_channel) just before asking Supabase for a code; this hook
// reads it, sends by WhatsApp (Meta Cloud API) when chosen, and falls back to SMS (Termii) if WhatsApp fails.
// Supabase calls it with a Standard Webhooks signature instead of a user JWT, so deploy with --no-verify-jwt and set
// SEND_SMS_HOOK_SECRET to the secret shown when you enable the hook (Authentication → Hooks → Send SMS).
import { Webhook } from 'npm:standardwebhooks@1.0.0';
import { adminClient, sendTermiiSms, sendWhatsAppOtp } from '../_shared/util.ts';

type HookPayload = { user: { phone: string }; sms: { otp: string; channel?: string } };

const reply = (status: number, message?: string) =>
  new Response(JSON.stringify(message ? { error: { http_code: status, message } } : {}), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

Deno.serve(async (req) => {
  const secret = Deno.env.get('SEND_SMS_HOOK_SECRET');
  if (!secret) return reply(500, 'SEND_SMS_HOOK_SECRET is not configured.');

  const body = await req.text();
  let payload: HookPayload;
  try {
    payload = new Webhook(secret.replace(/^v1,whsec_/, '')).verify(body, Object.fromEntries(req.headers)) as HookPayload;
  } catch {
    return reply(401, 'Invalid signature.');
  }

  const { phone } = payload.user;
  const { otp } = payload.sms;
  if (!phone || !otp) return reply(400, 'Missing phone or code.');

  // Use the channel if Supabase ever includes it; otherwise the customer's recorded choice.
  let channel = payload.sms.channel === 'whatsapp' ? 'whatsapp' : 'sms';
  if (channel === 'sms') {
    const { data } = await adminClient().rpc('otp_channel_for', { p_phone: phone });
    if (data === 'whatsapp') channel = 'whatsapp';
  }

  if (channel === 'whatsapp') {
    try {
      await sendWhatsAppOtp(phone, otp);
      return reply(200);
    } catch (e) {
      console.error('send-sms-hook: WhatsApp failed, falling back to SMS', e);
    }
  }
  try {
    await sendTermiiSms(phone, `Your Aurevon code is ${otp}. It expires in 10 minutes. Never share it with anyone.`, 'dnd');
    return reply(200);
  } catch (e) {
    console.error('send-sms-hook', e);
    return reply(502, 'We couldn’t send the code. Please try again or sign in with email.');
  }
});
