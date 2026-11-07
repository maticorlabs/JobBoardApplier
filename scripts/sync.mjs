// Copy the shared engine from the career-site extension (../JobApplier) into
// this one. Everything under JobApplier/extension is shared except the two
// files that make each extension what it is: manifest.json and src/mode.js.
//
//   node scripts/sync.mjs            # copy
//   node scripts/sync.mjs --check    # exit 1 when this copy is out of date
//
// Run it after changing the engine in JobApplier, then reload both
// extensions in chrome://extensions.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FROM = path.resolve(ROOT, '..', 'JobApplier', 'extension');
const TO = path.join(ROOT, 'extension');
const OWN = new Set(['manifest.json', path.join('src', 'mode.js'), 'config.json']);
const check = process.argv.includes('--check');

async function* files(dir, rel = '') {
  for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) yield* files(dir, r);
    else yield r;
  }
}

let changed = 0;
const shared = new Set();
for await (const rel of files(FROM)) {
  if (OWN.has(rel)) continue;
  shared.add(rel);
  const src = await fs.readFile(path.join(FROM, rel));
  const dst = await fs.readFile(path.join(TO, rel)).catch(() => null);
  if (dst && Buffer.compare(src, dst) === 0) continue;
  changed++;
  if (check) {
    console.log(`out of date: ${rel}`);
    continue;
  }
  await fs.mkdir(path.dirname(path.join(TO, rel)), { recursive: true });
  await fs.writeFile(path.join(TO, rel), src);
  console.log(`copied ${rel}`);
}
// files that no longer exist in the engine
for await (const rel of files(TO)) {
  if (OWN.has(rel) || shared.has(rel)) continue;
  changed++;
  if (check) console.log(`stale: ${rel}`);
  else {
    await fs.unlink(path.join(TO, rel));
    console.log(`removed ${rel}`);
  }
}
console.log(changed ? `${changed} file(s) ${check ? 'differ' : 'synced'}` : 'up to date');
process.exitCode = check && changed ? 1 : 0;
