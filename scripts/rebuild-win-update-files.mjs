// Rebuilds the Windows update files after the installer is code signed.
//
// Signing adds a signature to the installer, so its bytes, sha512 and size change. electron-builder
// wrote latest.yml and the installer's .blockmap for the unsigned bytes. electron-updater checks the
// downloaded installer against latest.yml's sha512 and size, and uses the .blockmap to download only
// the changed blocks. This script rebuilds both for the signed installer with electron-builder's own
// block map code (the same call its NSIS target makes), keeps every other latest.yml field, and then
// checks the result without that code: sha512 and size with Node's crypto, and every block of the
// block map against the installer's bytes.
//
//   node scripts/rebuild-win-update-files.mjs [dist]
//
// Used by .github/actions/sign-windows. Fails if electron-builder's block map module moves, so an
// electron-builder update cannot silently ship stale update files.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const dist = path.resolve(process.argv[2] || 'dist');
const require = createRequire(import.meta.url);
// app-builder-lib's own dependencies, resolved from its folder so npm's hoisting cannot change them.
const fromBuilder = createRequire(require.resolve('app-builder-lib/package.json'));
const { buildBlockMap } = fromBuilder('./out/targets/blockmap/blockmap.js');
const { serializeToYaml } = fromBuilder('builder-util');
const { load } = fromBuilder('js-yaml');
const { blake2b } = fromBuilder('@noble/hashes/blake2.js');

const fail = (msg) => { console.error(`::error::${msg}`); process.exit(1); };

const ymlFile = path.join(dist, 'latest.yml');
if (!existsSync(ymlFile)) fail(`${ymlFile} is missing`);
const info = load(readFileSync(ymlFile, 'utf8'));
if (!Array.isArray(info.files) || info.files.length === 0) fail('latest.yml lists no files');

// 1. Rebuild: the block map, then sha512 and size from the same pass over the file.
for (const entry of info.files) {
  const exe = path.join(dist, entry.url);
  const blockmap = `${exe}.blockmap`;
  if (!existsSync(exe)) fail(`${entry.url} is listed in latest.yml but missing`);
  if (!existsSync(blockmap)) fail(`${path.basename(blockmap)} is missing`);
  const before = { sha512: entry.sha512, size: entry.size };
  // No block map regions: electron-builder adds them only for nsis.differentialPackage "store-asar".
  const { sha512, size } = await buildBlockMap(exe, 'gzip', blockmap);
  entry.sha512 = sha512;
  entry.size = size;
  if (info.path === entry.url) info.sha512 = sha512;
  console.log(`${entry.url}\n  before: size ${before.size}, sha512 ${before.sha512}\n  after:  size ${size}, sha512 ${sha512}`);
}
writeFileSync(ymlFile, serializeToYaml(info, false, true));

// 2. Check, without electron-builder's code.
const written = load(readFileSync(ymlFile, 'utf8'));
for (const entry of written.files) {
  const exe = path.join(dist, entry.url);
  const bytes = readFileSync(exe);
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  if (entry.sha512 !== sha512) fail(`${entry.url}: latest.yml sha512 ${entry.sha512}, file ${sha512}`);
  if (entry.size !== statSync(exe).size) fail(`${entry.url}: latest.yml size ${entry.size}, file ${statSync(exe).size}`);
  if (written.path === entry.url && written.sha512 !== sha512) fail(`latest.yml top-level sha512 does not match ${entry.url}`);

  const map = JSON.parse(gunzipSync(readFileSync(`${exe}.blockmap`)));
  const blocks = map.files?.[0];
  if (map.version !== '2' || map.files.length !== 1 || blocks.offset !== 0 || !Array.isArray(blocks.sizes)) fail(`${entry.url}.blockmap has an unexpected layout`);
  if (blocks.sizes.length !== blocks.checksums.length) fail(`${entry.url}.blockmap: ${blocks.sizes.length} sizes, ${blocks.checksums.length} checksums`);
  let offset = 0;
  blocks.sizes.forEach((n, i) => {
    const sum = Buffer.from(blake2b(bytes.subarray(offset, offset + n), { dkLen: 18 })).toString('base64');
    if (sum !== blocks.checksums[i]) fail(`${entry.url}.blockmap: block ${i} at byte ${offset} does not match the file`);
    offset += n;
  });
  if (offset !== bytes.length) fail(`${entry.url}.blockmap covers ${offset} bytes, file has ${bytes.length}`);
  console.log(`checked ${entry.url}: sha512 and size match latest.yml, ${blocks.sizes.length} blocks match the file`);
}
