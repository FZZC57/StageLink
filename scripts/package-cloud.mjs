import { copyFile, mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const parent = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dist');
await mkdir(parent, { recursive: true });
const destination = await mkdtemp(join(parent, 'cloud-'));

async function include(source, target = source) {
  const path = join(destination, target);
  await mkdir(dirname(path), { recursive: true });
  await copyFile(join(root, source), path);
}

for (const path of [
  'package.json',
  'package-lock.json',
  'apps/server/package.json',
  'apps/web/package.json',
  'packages/contracts/package.json',
  'apps/server/dist/index.js',
  'apps/server/dist/backup.js',
  'apps/web/dist/index.html',
]) {
  await include(path);
}

const assets = 'apps/web/dist/assets';
for (const entry of await readdir(join(root, assets), { withFileTypes: true })) {
  if (!entry.isFile() || !/^[\w.-]+\.(js|css)$/.test(entry.name)) {
    throw new Error('请先确认新增网页资源是否可以公开分发：' + entry.name);
  }
  await include(assets + '/' + entry.name);
}
await include('deploy/cloud/Dockerfile', 'Dockerfile');
await include('deploy/cloud/start.sh', 'start.sh');
console.log('可独立上传的云部署目录：' + destination);
