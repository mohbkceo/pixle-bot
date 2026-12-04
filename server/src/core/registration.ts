import { createHash, randomBytes } from 'node:crypto';

export const registrationLifetime = 7 * 24 * 60 * 60 * 1000;
export const registrationHash = (value: string) => createHash('sha256').update(value).digest('hex');

export function issueRegistration() {
  const token = randomBytes(24).toString('base64url');
  const key = randomBytes(16).toString('hex').toUpperCase();
  return { token, key, tokenHash: registrationHash(token), keyHash: registrationHash(key) };
}

export function registrationLink(username: string, token: string) {
  if (!/^[A-Za-z0-9_]+$/.test(username)) throw new Error('Telegram bot username is unavailable');
  return `https://t.me/${username}?start=reg_${token}`;
}
