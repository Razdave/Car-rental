// POST { userId } → { banned }
// Syncs the Supabase Auth login with profiles.deactivated_at, after a manager calls set_user_active():
// deactivated accounts are banned (signed out everywhere, can't sign in), reactivated ones unbanned.
// The database already removes staff/driver powers the moment an account is deactivated.
import { adminClient, HttpError, json, requireUser, serve } from '../_shared/util.ts';

serve(async (req) => {
  const caller = await requireUser(req);
  const { userId } = await req.json().catch(() => ({}));
  if (typeof userId !== 'string') throw new HttpError(400, 'userId is required.');
  const admin = adminClient();

  const { data: me } = await admin.from('profiles').select('role, deactivated_at').eq('id', caller.id).single();
  if (!me || me.deactivated_at || !['manager', 'admin'].includes(me.role)) throw new HttpError(403, 'Managers only.');
  const { data: target } = await admin.from('profiles').select('id, role, deactivated_at').eq('id', userId).single();
  if (!target) throw new HttpError(404, 'User not found.');
  if (['staff', 'manager', 'admin'].includes(target.role) && me.role !== 'admin') throw new HttpError(403, 'Only admins manage team accounts.');

  const banned = Boolean(target.deactivated_at);
  const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: banned ? '876000h' : 'none' });
  if (error) throw new HttpError(502, error.message);
  return json(req, { banned });
});
