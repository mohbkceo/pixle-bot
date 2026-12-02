/**
 * Secure administrator bootstrap.
 *
 *   npm run admin:create -- --email you@example.com --name "Your Name" [--role owner|admin|viewer]
 *
 * The password is read from stdin (hidden) or from ADMIN_PASSWORD for non-interactive setups.
 * When no administrator exists yet, the first account is always created as `owner`.
 * Creating additional accounts requires --allow-additional (prevents accidental takeover scripts).
 */
import { createInterface } from 'node:readline';
import { loadConfig } from '../../config';
import { AdminUser, connectMongo, disconnectMongo, hashPassword } from '../../database';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function readHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin });
    for await (const line of rl) return line;
    return '';
  }
  process.stdout.write(prompt);
  return new Promise((resolve) => {
    let value = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', function onData(buf) {
      const ch = buf.toString('utf8');
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.off('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') process.exit(1);
      else if (ch === '\u007f') value = value.slice(0, -1);
      else value += ch;
    });
  });
}

async function main() {
  const config = loadConfig();
  const email = arg('email')?.trim().toLowerCase();
  const name = arg('name') ?? email?.split('@')[0];
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Provide a valid --email');
  await connectMongo(config.MONGODB_URI);
  const count = await AdminUser.countDocuments();
  if (count > 0 && !process.argv.includes('--allow-additional')) {
    throw new Error('Administrators already exist. Re-run with --allow-additional to add another account.');
  }
  if (await AdminUser.exists({ email })) throw new Error(`An administrator with email ${email} already exists`);
  const password = process.env.ADMIN_PASSWORD ?? (await readHidden('Password (min 12 characters): '));
  if (password.length < 12) throw new Error('Password must be at least 12 characters');
  const role = count === 0 ? 'owner' : (arg('role') ?? 'admin');
  if (!['owner', 'admin', 'viewer'].includes(role)) throw new Error('Invalid --role');
  await AdminUser.create({ email, name, role, passwordHash: await hashPassword(password) });
  console.log(`Created ${role} account for ${email}`);
  await disconnectMongo();
}

main().catch(async (e) => {
  console.error(`Error: ${(e as Error).message}`);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
