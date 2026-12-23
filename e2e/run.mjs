// End-to-end run: the real extension in Microsoft Edge (or Chromium) against
// the mock services and sites in this folder. It sets the extension's
// settings, presses Start, waits until every queued job has an outcome, then
// checks each outcome and what each site received.
//
//   node e2e/run.mjs                  # all scenarios, headless
//   node e2e/run.mjs --headed         # watch it
//   node e2e/run.mjs --only lever,ashby
//   node e2e/run.mjs --browser chromium
//
// Each scenario belongs to one extension (`mode`: 'external' for employer
// sites, 'boards' for job portals and listing sites); a run takes the
// scenarios of the extension it loads.
//
// Exit code 0 when every scenario ends as expected.

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_TOKEN, PROFILE, TOKEN, reset, start, state } from './server.mjs';
import { SCENARIOS } from './scenarios.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
};
const EXT = path.resolve(arg('ext') || path.join(ROOT, '..', 'extension'));
const MODE = /MODE\s*=\s*'(\w+)'/.exec(await fs.readFile(path.join(EXT, 'src', 'mode.js'), 'utf8'))[1];
const BOARD_PLATFORMS = ['linkedin', 'naukri', 'glassdoor', 'wellfound', 'indeed', 'job_board'];
export const modeOf = (sc) => sc.mode || (BOARD_PLATFORMS.includes(sc.platform) ? 'boards' : 'external');
// a scenario's expectations for this extension (`boards: {...}` overrides for the job-board one)
const RUN = SCENARIOS.filter((s) => (s.modes || [modeOf(s)]).includes(MODE)).map((s) => ({ ...s, ...(MODE === 'boards' ? s.boards || {} : {}) }));
const only = (arg('only')?.split(',') || RUN.map((s) => s.id)).filter((id) => RUN.some((s) => s.id === id));
console.log(`${MODE} extension (${EXT}): ${only.length} scenarios`);
const headed = process.argv.includes('--headed');
const channel = arg('browser') === 'chromium' ? 'chromium' : 'msedge';
const PORT = 18930;
const BASE = `http://127.0.0.1:${PORT}`;
const TIMEOUT_MS = Number(arg('timeout') || 15 * 60 * 1000);

const SETTINGS = {
  agentUrl: BASE,
  knowledgeUrl: BASE,
  linksUrl: BASE,
  apiToken: API_TOKEN,
  linksToken: TOKEN,
  jobBoards: true,
  acceptConsents: true,
  closeTabs: true,
  jobTimeoutSecs: 150,
  e2eIgnoreConfig: true, // mock services only: never the real queue in extension/config.json
  useAgent: true, // the mock agent answers open questions
  pauseBetweenJobsSecs: 0,
  // a test value for the mock employer sites on this machine only
  defaultPassword: 'E2e-Mock-Only-7x!',
  keywords: '', // no portal searches in the e2e run (no real sites)
  dailyCap: 0,
  // everything else: the extension's defaults (India, no sponsorship, pay by currency, 0 days' notice)
};

// --no-agent: the agent refuses every request (a wrong or missing token, as in a
// real run without config.json): answers must come from the page's pre-filled
// values, knowledge.json, the LLM and the resolver.
if (process.argv.includes('--no-agent')) {
  SETTINGS.apiToken = 'agent-down';
  // config.json's profile fallback
  SETTINGS.profile = { fullName: `${PROFILE.first} ${PROFILE.last}`, first: PROFILE.first, last: PROFILE.last, email: PROFILE.email, phone: PROFILE.phone, location: PROFILE.location, years: PROFILE.years, linkedin: PROFILE.linkedin };
}

// --real: answers and resumes from the running EmailHelper agent and knowledge
// service (the person's real profile and LLM); the queue and sites stay mocked,
// so nothing leaves this machine and the real job-links queue is not touched.
const real = process.argv.includes('--real');
if (real) {
  const envFile = arg('env') || path.resolve(ROOT, '..', '..', 'EmailHelper', '.env');
  const env = Object.fromEntries(
    (await fs.readFile(envFile, 'utf8'))
      .split(/\r?\n/)
      .filter((l) => /^\s*[A-Z_]+=/.test(l))
      .map((l) => [l.split('=')[0].trim(), l.slice(l.indexOf('=') + 1).trim()]),
  );
  Object.assign(SETTINGS, {
    agentUrl: 'http://127.0.0.1:7800',
    knowledgeUrl: 'http://127.0.0.1:7820',
    apiToken: env.EH_API_TOKEN,
    jobTimeoutSecs: 300,
  });
  if (!SETTINGS.apiToken) throw new Error(`no EH_API_TOKEN in ${envFile}`);
}

const servers = await start(PORT);
reset(only, arg('person'));
const profile = path.join(ROOT, '.profile');
await fs.rm(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  channel,
  headless: !headed,
  viewport: { width: 1280, height: 900 },
  args: ['--disable-features=DisableLoadExtensionCommandLineSwitch', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });
const consoleLines = [];
sw.on('console', (m) => consoleLines.push(`[sw ${m.type()}] ${m.text()}`));

await sw.evaluate(async (s) => {
  await chrome.storage.local.clear();
  await chrome.storage.local.set(s);
}, SETTINGS);
await sw.evaluate(() => globalThis.__applier.handle({ type: 'start' }));

const started = Date.now();
let last = '';
for (;;) {
  const { links } = state();
  const open = links.filter((l) => l.status === 'new' || l.status === 'claimed');
  const line = `${links.length - open.length}/${links.length} done`;
  if (line !== last) {
    console.log(`${Math.round((Date.now() - started) / 1000)}s ${line}`);
    last = line;
  }
  if (!open.length) break;
  if (Date.now() - started > TIMEOUT_MS) {
    console.log('timed out waiting for the queue');
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}
const appState = await sw.evaluate(() => globalThis.__applier.getState()).catch(() => null);
const history = await sw.evaluate(async () => (await chrome.storage.local.get('history')).history || []).catch(() => []);
const bank = await sw.evaluate(async () => (await chrome.storage.local.get('bank')).bank || {}).catch(() => ({}));

// ---- verdicts ----
const { links, submissions, events, upserts } = state();
const rows = [];
for (const sc of RUN.filter((s) => only.includes(s.id))) {
  const l = links.find((x) => x.id === `job-${sc.id}`);
  const got = l.status === 'failed' && /^pending:/.test(l.status_reason || '') ? `pending:${l.status_reason.split(':')[1].trim()}` : l.status;
  const subs = submissions.filter((s) => s.site === sc.id);
  const ok = subs.filter((s) => !Object.keys(s.errors).length);
  const problems = [];
  if (got !== sc.expect) problems.push(`ended ${got}${l.status_reason ? ` (${l.status_reason})` : ''}, want ${sc.expect}`);
  if (sc.expect === 'applied' && !sc.noSubmission && !ok.length) problems.push(`no accepted submission (${subs.length} rejected: ${subs.map((s) => JSON.stringify(s.errors)).join(' ')})`);
  if (sc.noSubmission && subs.length) problems.push(`submitted ${subs.length} times; it must not submit`);
  if (sc.noRejection && subs.length > ok.length) problems.push(`the site rejected ${subs.length - ok.length} attempt(s); it should have used what it learned`);
  for (const site of sc.forbid || []) {
    if (submissions.some((s) => s.site === site)) problems.push(`submitted the ${site} form`);
  }
  if (ok.length > 1) problems.push(`submitted ${ok.length} times`);
  if (sc.queued && !upserts.some((u) => sc.queued.test(u.url))) problems.push(`no employer link matching ${sc.queued} was queued (queued: ${upserts.map((u) => u.url).join(', ') || 'none'})`);
  if (sc.signup) {
    const su = submissions.filter((s) => s.site === `${sc.id}-signup`);
    if (!su.length) problems.push('no sign-up was sent');
    else if (su[0].fields.password !== SETTINGS.defaultPassword || su[0].fields.password2 !== SETTINGS.defaultPassword) problems.push('the sign-up did not use the default password twice');
    else if (!/@/.test(su[0].fields.email || '')) problems.push('the sign-up had no e-mail');
  }
  if (sc.signin && !submissions.some((s) => s.site === `${sc.id}-signin`)) problems.push('it never signed in');
  if (ok.length && sc.check && !real) {
    const p = sc.check(ok[ok.length - 1]);
    if (p) problems.push(`submitted values: ${p}`);
  }
  rows.push({ id: sc.id, expect: sc.expect, got, pass: !problems.length, problems });
}
const passed = rows.filter((r) => r.pass).length;
for (const r of rows) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(10)} ${r.got.padEnd(24)} ${r.problems.join('; ')}`);
console.log(`\n${passed}/${rows.length} scenarios as expected (${Math.round((Date.now() - started) / 1000)}s)`);
await fs.writeFile(path.join(ROOT, 'report.json'), JSON.stringify({ rows, links, submissions, events: events.slice(-200), history, bank, appState, console: consoleLines.slice(-300) }, null, 2));

// --screens: screenshots of the popup and the Settings page with this run's data
if (process.argv.includes('--screens')) {
  const id = new URL(sw.url()).host;
  await fs.mkdir(path.join(ROOT, 'screens'), { recursive: true });
  for (const [name, page, size] of [
    ['popup', 'popup/popup.html', { width: 380, height: 320 }],
    ['options', 'options/options.html', { width: 1000, height: 2600 }],
  ]) {
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.setViewportSize(size);
    await p.goto(`chrome-extension://${id}/${page}`);
    await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(ROOT, 'screens', `${name}.png`), fullPage: true });
    console.log(`screens/${name}.png${errors.length ? ` page errors: ${errors.join('; ')}` : ''}`);
  }
}

await ctx.close();
for (const s of servers) s.close();
process.exit(passed === rows.length ? 0 : 1);
