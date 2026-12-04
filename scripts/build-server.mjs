import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('apps/server/package.json', 'utf8'));
await build({
  entryPoints: [
    'apps/server/src/index.ts',
    'apps/server/src/lan.ts',
    'apps/server/src/lan-https.ts',
    'apps/server/src/cli.ts',
    'apps/server/src/backup.ts',
  ],
  outdir: 'apps/server/dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: Object.keys(manifest.dependencies).filter((name) => name !== '@stagelink/contracts'),
  logLevel: 'info',
});
