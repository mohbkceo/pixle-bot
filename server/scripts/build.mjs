// Production build for the Node processes (api, worker, telegram polling runner, admin bootstrap).
// Server source is bundled into dist/; third-party packages stay external and load from node_modules.
import { build } from 'esbuild';
import { rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: {
    'api/index': 'src/api/index.ts',
    'api/create-admin': 'src/api/scripts/create-admin.ts',
    'api/seed-concepts': 'src/api/scripts/seed-concepts.ts',
    'api/migrate-settings': 'src/api/scripts/migrate-settings.ts',
    'api/migrate-concepts': 'src/api/scripts/migrate-concepts.ts',
    'api/evaluate-concepts': 'src/api/scripts/evaluate-concepts.ts',
    'api/generate-concept-previews': 'src/api/scripts/generate-concept-previews.ts',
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
