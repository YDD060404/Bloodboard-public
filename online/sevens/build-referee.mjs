import { build } from 'esbuild';
import { link, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const matchDir = process.argv[2] === '--match-dir' && process.argv[3];
if (!matchDir || process.argv.length !== 4) {
  console.error('Usage: node online/sevens/build-referee.mjs --match-dir PATH');
  process.exit(1);
}
const folder = resolve(matchDir);
await mkdir(folder, { recursive: true, mode: 0o700 });
const dest = join(folder, 'referee.mjs');
if (await stat(dest).then(info => info.isFile(), error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
})) {
  console.log(dest);
  process.exit(0);
}
const temp = await mkdtemp(join(folder, '.referee-build-'));
try {
  const bundle = join(temp, 'referee.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('./referee.ts', import.meta.url))], outfile: bundle,
    bundle: true, platform: 'node', format: 'esm', target: 'node18' });
  // An existing per-match build remains pinned even if the checkout was updated.
  try { await link(bundle, dest); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  console.log(dest);
} finally {
  await rm(temp, { recursive: true, force: true });
}
