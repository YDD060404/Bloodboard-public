import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = join(dirname(script), '..');
const art = join(root, 'src/ui/art');
export const GAME_ART_FILES = readdirSync(art).filter(name => name.endsWith('.webp')).sort();

function webpDimensions(bytes) {
  assert(bytes.length >= 25 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP', 'Invalid WebP header');
  const size = bytes.readUInt32LE(16);
  assert(bytes.readUInt32LE(4) + 8 === bytes.length && size + 20 <= bytes.length, 'Invalid WebP chunk size');
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && size === 10) {
    return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  }
  if (chunk === 'VP8L' && size >= 5 && bytes[20] === 0x2f) {
    const info = bytes.readUInt32LE(21);
    return [(info & 0x3fff) + 1, ((info >>> 14) & 0x3fff) + 1];
  }
  if (chunk === 'VP8 ' && size >= 10 && bytes.readUIntLE(23, 3) === 0x2a019d) {
    return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  }
  throw new Error('Invalid WebP image chunk');
}

export function checkPlayerArt({ ROSTERS, STARS, SKILLS, INDUCEMENTS }, web) {
  const { width, height, frames, presentations } = JSON.parse(readFileSync(join(art, 'catalog.json'), 'utf8'));
  assert(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0, 'Invalid atlas dimensions in player art catalog');
  assert.deepEqual(webpDimensions(readFileSync(join(web, 'sprites.webp'))), [width, height], 'Player art catalog dimensions differ from sprites.webp');
  assert(frames && typeof frames === 'object' && !Array.isArray(frames), 'Missing player art frames');

  const positions = ROSTERS.flatMap(roster => [...roster.positions, ...(roster.retiredPositions ?? [])].map(position => `${roster.id}/${position.id}`));
  const stars = STARS.map(star => `star/${star.id}`);
  const required = [...positions, ...stars, 'special/frog'];
  const missing = required.filter(key => !Object.hasOwn(frames, key));
  assert(missing.length === 0, `Missing player art frames: ${missing.join(', ')}`);
  const current = ROSTERS.flatMap(roster => roster.positions.map(position => `${roster.id}/${position.id}`));
  assert.deepEqual(Object.keys(presentations).sort(), current.sort(), 'Figure profiles must cover every current position');
  for (const [key, { scale, facing, anchorY, emptyFrame }] of Object.entries(presentations)) {
    assert(Number.isFinite(scale) && scale > 0 && (facing === -1 || facing === 1), `Invalid figure scale or facing: ${key}`);
    assert(anchorY === undefined || Number.isFinite(anchorY), `Invalid figure anchor: ${key}`);
    assert(emptyFrame === undefined || (emptyFrame !== key && Object.hasOwn(frames, emptyFrame)), `Unknown empty-handed frame: ${key}`);
  }

  const checked = [];
  for (const [key, frame] of Object.entries(frames)) {
    assert(Array.isArray(frame) && frame.length === 4 && frame.every(Number.isInteger), `Invalid player art frame: ${key}`);
    const [x, y, w, h] = frame;
    assert(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, `Player art frame outside atlas: ${key}`);
    const overlap = checked.find(other => x < other.right && x + w > other.x && y < other.bottom && y + h > other.y);
    assert(!overlap, `Overlapping player art frames: ${key} and ${overlap?.key}`);
    checked.push({ key, x, y, right: x + w, bottom: y + h });
  }
  const starAtlas = JSON.parse(readFileSync(join(art, 'star-frames.json'), 'utf8'));
  assert.deepEqual(Object.keys(starAtlas.frames).sort(), STARS.map(star => star.id).sort(), 'Missing star sprite');
  assert.deepEqual(Object.keys(starAtlas.presentations).sort(), Object.keys(starAtlas.frames).sort(), 'Missing star figure profile');
  for (const [id, profile] of Object.entries(starAtlas.presentations)) {
    assert(profile.scale > 0 && Number.isFinite(profile.scale) && [-1, 1].includes(profile.facing) && Number.isFinite(profile.anchorY), 'Invalid star profile: ' + id);
  }
  const skillAtlas = JSON.parse(readFileSync(join(art, 'skill-icons.json'), 'utf8'));
  assert.deepEqual(Object.keys(skillAtlas.frames).sort(), SKILLS.map(skill => skill.id).sort(), 'Missing skill icon');
  assert.deepEqual(Object.values(skillAtlas.frames).sort((a, b) => a - b), Array.from({ length: SKILLS.length }, (_, i) => i), 'Invalid skill icon index');
  const inducementAtlas = JSON.parse(readFileSync(join(art, 'inducement-frames.json'), 'utf8'));
  assert.deepEqual(Object.keys(inducementAtlas.frames).sort(), [...INDUCEMENTS.map(item => item.id), 'desperateMeasure', 'mercenary'].sort(), 'Missing inducement icon');
  for (const sheet of [starAtlas, inducementAtlas]) {
    const cells = new Set();
    for (const frame of Object.values(sheet.frames)) {
      const [x, y, w, h] = frame;
      assert(w === 48 && h === 48 && x >= 0 && y >= 0 && x % w === 0 && y % h === 0 && x + w <= sheet.width && y + h <= sheet.height && !cells.has(x + ',' + y), 'Invalid or repeated icon frame: ' + frame);
      cells.add(x + ',' + y);
    }
  }
  for (const [file, dimensions] of Object.entries({
    'stars.webp': [starAtlas.width, starAtlas.height], 'interface.webp': [192, 144], 'actions.webp': [192, 144],
    'stadium-entry.webp': [990, 330], 'skill-icons.webp': [352, 320],
    'inducements.webp': [288, 144], ...Object.fromEntries(['turf', 'basalt', 'clay', 'ice'].map(name => ['arena-' + name + '.webp', [272, 272]])),
  })) assert.deepEqual(webpDimensions(readFileSync(join(web, file))), dimensions, file);
  return { rosters: ROSTERS.length, positions: positions.length, stars: stars.length, frames: checked.length, width, height };
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === script) {
  const web = resolve(process.argv[2] ?? join(root, 'dist/web'));
  const engine = await import('../lan/engine.mjs');
  const summary = checkPlayerArt(engine, web);
  const { sha256 } = JSON.parse(readFileSync(join(web, 'build-info.json'), 'utf8'));
  for (const name of [...GAME_ART_FILES, 'app.js']) {
    const bytes = readFileSync(join(web, name));
    assert.equal(sha256?.[name], createHash('sha256').update(bytes).digest('hex'), `Build checksum mismatch: ${name}`);
  }
  console.log(JSON.stringify(summary));
}
