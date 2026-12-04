/**
 * Phone numbers for SMS sign-in, in E.164 (+2348012345678).
 * Local Nigerian numbers (08012345678) get the +234 country code; other countries need their own '+' prefix.
 */
export function toE164(input: string): string | null {
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, '');
  let e164: string;
  if (trimmed.startsWith('+')) e164 = `+${digits}`;
  else if (digits.startsWith('234')) e164 = `+${digits}`;
  else if (digits.startsWith('0') && digits.length === 11) e164 = `+234${digits.slice(1)}`;
  else if (digits.length === 10 && /^[789]/.test(digits)) e164 = `+234${digits}`; // 8012345678
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

/** +2348012345678 → +234 801 234 5678 */
export function formatPhone(e164: string): string {
  const m = /^\+234(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+234 ${m[1]} ${m[2]} ${m[3]}` : e164;
}
