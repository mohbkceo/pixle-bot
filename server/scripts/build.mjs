// Production build for the Node processes (api, worker, telegram polling runner, admin bootstrap).
// Server source is bundled into dist/; third-party packages stay external and load from node_modules.
import { build } from 'esbuild';
import { rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: {
    'api/index': 'src/api/index.ts',
    'api/create-admin': 'src/api/scripts/create-admin.ts',
    'worker/index': 'src/worker/index.ts',
    'telegram/index': 'src/telegram/index.ts',
  },
  outdir: 'dist',
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
