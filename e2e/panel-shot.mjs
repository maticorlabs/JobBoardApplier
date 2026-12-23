// Screenshot of the job-board extension's panel on a LinkedIn-like page.
// The page is served locally under a linkedin.com address (Playwright
// routing): no request reaches LinkedIn.
//
//   node e2e/panel-shot.mjs   → e2e/screens/panel.png

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(ROOT, '..', 'extension');
const profile = path.join(ROOT, '.profile-shot');
await fs.rm(profile, { recursive: true, force: true });
await fs.mkdir(path.join(ROOT, 'screens'), { recursive: true });
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'msedge',
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: ['--disable-features=DisableLoadExtensionCommandLineSwitch', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
// nothing leaves this machine
await ctx.route(/linkedin\.com/, (route) =>
  route.fulfill({
    contentType: 'text/html',
    body: `<!DOCTYPE html><html><head><title>Jobs | LinkedIn</title></head><body style="font-family:system-ui;margin:0">
      <div style="background:#fff;border-bottom:1px solid #ddd;padding:12px 24px;font-weight:600">Top job picks for you</div>
      <ul style="list-style:none;padding:0 24px">${[4479795130, 4479212251, 4488007974, 4486579401, 4487544719, 4486300298]
        .map((id, i) => `<li data-occludable-job-id="${id}" style="padding:12px 0;border-bottom:1px solid #eee"><a href="https://www.linkedin.com/jobs/view/${id}/">Senior Engineer ${i + 1}</a><div>Company ${i + 1} · Remote · Easy Apply</div></li>`)
        .join('')}</ul></body></html>`,
  }),
);
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });
const p = await ctx.newPage();
await p.goto('https://www.linkedin.com/jobs/collections/recommended/');
await p.waitForTimeout(4500);
const out = path.join(ROOT, 'screens', 'panel.png');
await p.screenshot({ path: out });
console.log(out);
await ctx.close();
