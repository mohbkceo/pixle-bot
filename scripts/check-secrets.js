// Fails (exit 1) when a credential appears in a file that could be committed or shipped:
// source, configs, docs, .env.example and the client build. .env itself is never scanned or printed.
//   npm run check:secrets
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', '.git', 'coverage']);
const SKIP_FILES = new Set(['.env', 'package-lock.json']);
const TEXT = /\.(c?m?[jt]sx?|json|ya?ml|md|html|css|conf|txt|example|env\..+)$|^(Dockerfile|\.env\.example|\.npmrc)$/;

const PATTERNS = [
  ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/],
  ['Cloudinary URL with credentials', /cloudinary:\/\/\d+:[A-Za-z0-9_-]+@/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];
// In .env.example every secret must stay empty.
const EXAMPLE_SECRETS = /^(TELEGRAM_BOT_TOKEN|TELEGRAM_WEBHOOK_SECRET|CLOUDINARY_API_KEY|CLOUDINARY_API_SECRET|CREDENTIALS_ENCRYPTION_KEY)=(\S+)/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!SKIP_DIRS.has(name)) yield* files(p);
    } else if (!SKIP_FILES.has(name) && TEXT.test(name)) yield p;
  }
}

const findings = [];
for (const file of files(root)) {
  const rel = relative(root, file).split('\\').join('/');
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const [label, re] of PATTERNS) if (re.test(line)) findings.push(`${rel}:${i + 1}  ${label}`);
    if (rel === '.env.example') {
      const m = EXAMPLE_SECRETS.exec(line);
      if (m && !m[2].startsWith('#')) findings.push(`${rel}:${i + 1}  ${m[1]} must be empty in the example file`);
    }
  });
}

if (findings.length) {
  console.error(`Possible secrets found (values not shown):\n${findings.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('check:secrets: no secrets found');
