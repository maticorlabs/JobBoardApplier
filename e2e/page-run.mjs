// End-to-end check of the job-board extension's panel run: open a portal's
// job list (mock), "Apply to 2 jobs", and check it applied to two jobs across
// two pages, queued the one that applies on the company site, and left the
// rest alone.
//
//   node e2e/page-run.mjs [--headed] [--links-down]
//
// --links-down: job-links is not reachable; the panel must still apply (nothing recorded).

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_TOKEN, TOKEN, reset, start, state } from './server.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(ROOT, '..', 'extension');
const PORT = 18930;
const BASE = `http://127.0.0.1:${PORT}`;

const linksDown = process.argv.includes('--links-down');
const servers = await start(PORT);
reset([]); // no queued jobs: the panel finds them on the page
const profile = path.join(ROOT, '.profile-page');
await fs.rm(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'msedge',
  headless: !process.argv.includes('--headed'),
  viewport: { width: 1280, height: 900 },
  args: ['--disable-features=DisableLoadExtensionCommandLineSwitch', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });
await sw.evaluate(async (s) => {
  await chrome.storage.local.clear();
  await chrome.storage.local.set(s);
}, { e2eIgnoreConfig: true, useAgent: true, agentUrl: BASE, knowledgeUrl: BASE, linksUrl: linksDown ? 'http://127.0.0.1:9' : BASE, apiToken: API_TOKEN, linksToken: TOKEN, acceptConsents: true, pauseBetweenJobsSecs: 0, jobTimeoutSecs: 150, keywords: '', dailyCap: 0 });

const list = await ctx.newPage();
await list.goto(`${BASE}/sites/board-list.html`);
const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0]?.id, `${BASE}/sites/board-list.html`);
const pattern = '/sites/linkedin-(?:job|external)\\.html\\?(?:site|job)=(pl-[\\w-]+)';
const startRes = await sw.evaluate(([id, p]) => globalThis.__applier.handle({ type: 'pageStart', tabId: id, limit: 2, pattern: p }), [tabId, pattern]);
if (startRes?.error) throw new Error(startRes.error);

const t0 = Date.now();
let st;
for (;;) {
  st = await sw.evaluate((id) => globalThis.__applier.handle({ type: 'pageState', tabId: id }), tabId).catch(() => null);
  if (st && !st.page.running) break;
  if (Date.now() - t0 > 8 * 60 * 1000) break;
  await new Promise((r) => setTimeout(r, 1000));
}
const { upserts, submissions } = state();
const by = (s) => upserts.find((u) => u.url.includes(s));
const problems = [];
const ok = (site) => submissions.some((x) => x.site === site && !Object.keys(x.errors).length);
if (st.page.applied !== 2) problems.push(`applied ${st.page.applied}, want 2`);
if (!ok('pl-1') || !ok('pl-2')) problems.push(`pl-1 / pl-2 not both submitted (${submissions.map((x) => x.site).join(', ')})`);
if (submissions.some((x) => x.site === 'pl-4')) problems.push('applied past the limit (pl-4)');
if (by('pl-4')) problems.push('pl-4 was put in the queue past the limit');
if (linksDown) {
  if (upserts.length) problems.push('recorded jobs although job-links is down');
  if (!st.page.offline) problems.push('the panel did not say job-links is offline');
} else {
  if (by('pl-1')?.status !== 'applied' || by('pl-2')?.status !== 'applied') problems.push(`statuses: ${upserts.map((u) => `${u.url.split('/').pop()}=${u.status}`).join(', ')}`);
  if (!upserts.some((u) => /localhost:18930\/sites\/lever\.html/.test(u.url))) problems.push('the company-site job was not queued');
}
if (st.page.queued !== 1) problems.push(`queued ${st.page.queued}, want 1`);
console.log(JSON.stringify({ page: st.page, upserts: upserts.map((u) => [u.url.replace(BASE, ''), u.status]) }, null, 1));
console.log(problems.length ? `FAIL ${problems.join('; ')}` : `PASS page run (${Math.round((Date.now() - t0) / 1000)}s)`);
await ctx.close();
servers.forEach((s) => s.close());
process.exitCode = problems.length ? 1 : 0;
