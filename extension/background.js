// Autonomous job applier: takes jobs one by one from the job-links queue,
// opens each, finds the application form (following "Apply" buttons and new
// tabs), fills it with the agent's answers and the resume the knowledge
// service picks, answers what the agent leaves open itself (src/resolve.js),
// moves through multi-step forms, submits and checks for a confirmation.
//
// No person is involved while it runs. A job it cannot finish is recorded in
// job-links as failed with a "pending: <kind>: <detail>" reason (see the
// Pending list in Settings, which can put them back in the queue) and the
// next job starts.
//
// Never done, in any mode: typing passwords or creating accounts, solving
// CAPTCHAs or entering verification codes, anything to evade bot detection,
// and making up identity documents, criminal record, work authorization or
// visa answers (those come from Settings or stay pending).

import { ApiError, PROFILE_FIELDS, createApi, llmAnswers, profileFrom } from './src/api.js';
import { configProblems, loadFiles, loadSettings } from './src/config.js';
import {
  SITEWIDE_BLOCKERS,
  bestFrame,
  bestOptionIndex,
  blockerFrom,
  boardForHost,
  claimPlatforms,
  confirmedText,
  decide,
  eventFor,
  isListingHost,
  jobFromLink,
  needsAgent,
  offBoard,
  pausedPlatforms,
  pendingReason,
  publicField,
  realOptionTexts,
  recordOutcome,
  reusableAnswer,
  submitOutcome,
  toBase64,
} from './src/plan.js';
import { bankKey, remember } from './src/resolve.js';
import { discoverFields, markSubmitButton, readFieldStates } from './src/page/discover.js';
import { probeBlockers } from './src/page/probe.js';
import { attachFile, clickApply, clickSubmit, fillFields, readOutcome } from './src/page/fill.js';
import { answerChat, readChat } from './src/page/chat.js';
import { openOptions, pointOf, pointOfSubmit, selectText } from './src/page/point.js';
import { accountPoint, clickAccountButton, fillAccount, readAccountPage } from './src/page/account.js';
import { MODE } from './src/mode.js';
import { BOARDS, boardForUrl, itemsFrom, keywordList, nextListUrl } from './src/boards.js';
import { collectJobs, goNextPage, listingApplyLink } from './src/page/harvest.js';

const MAX_ROUNDS = 30; // page visits per job (hops + steps + fixes)
const MAX_HOPS = 3; // "Apply" buttons followed to reach the form
const MAX_STEPS = 15; // pages of a multi-step form
const MAX_FIXES = 2; // re-fills after the site rejected the form
const MAX_CHAT = 30; // questions in a chat questionnaire
const HISTORY_MAX = 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settings = loadSettings;
const knowledge = async () => (await loadFiles()).knowledge;
// Local services answer in milliseconds; one that hangs must not hold up applying (15 s, the agent's answers have their own limit).
const api = async () => createApi(await settings(), fetch, 15_000);

// ---- job-links offline ----
// The queue (EmailHelper job-links) records every job and lists the pending ones. When it is
// down, the panel keeps applying: jobs are not recorded there, and the local history decides
// what was done before. After a failure it is tried again only after a minute.
let linksDownUntil = 0;
const linksOffline = () => Date.now() < linksDownUntil;
const markLinksDown = (e) => {
  linksDownUntil = Date.now() + 60_000;
  console.warn('job-links unavailable, applying without recording', e?.message || e);
};
/** A job-links failure that means "not reachable" (down, timed out, 5xx), not "this request was wrong". */
const unreachable = (e) => !(e instanceof ApiError) || e.status === 0 || e.status >= 500;

/** URLs the local history says were applied to, sent to the employer, skipped or left pending before. */
async function doneLocally() {
  const { history: h = [] } = await chrome.storage.local.get('history');
  // exact URLs (without #): a query can be the job's id (Indeed ?jk=, Glassdoor ?jl=)
  return new Set(h.flatMap((x) => [x.url, x.listed]).map((u) => String(u || '').split('#')[0]).filter(Boolean));
}
const run = (target, func, args = []) => chrome.scripting.executeScript({ target, func, args });

async function clientId() {
  let { clientId: id } = await chrome.storage.local.get('clientId');
  if (!id) {
    id = `chrome-${crypto.randomUUID()}`;
    await chrome.storage.local.set({ clientId: id });
  }
  return id;
}

// ---- state (session storage: survives the service worker being stopped) ----

const EMPTY = { running: false, current: null, message: '', counts: { applied: 0, pending: 0, skipped: 0 } };
const getState = async () => ({ ...EMPTY, ...(await chrome.storage.session.get('state')).state });

async function setState(patch) {
  const s = { ...(await getState()), ...patch };
  await chrome.storage.session.set({ state: s });
  chrome.action.setBadgeText({ text: s.running ? String(s.counts.applied) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#1a9e3f' });
  chrome.runtime.sendMessage({ type: 'state', state: s }).catch(() => {});
  return s;
}

const status = async (text) => {
  const s = await getState();
  if (s.current) await setState({ current: { ...s.current, status: text } });
};

// ---- feedback ----

async function report(events) {
  if (!events.length) return;
  const s = await settings();
  if (!s.useAgent || !s.apiToken) return; // feedback is for the agent: off with it
  try {
    await (await api()).events(events);
  } catch (e) {
    console.warn('events not sent', e);
  }
}

async function breaker(platform, ok) {
  if (!platform) return;
  const { breaker: b = {} } = await chrome.storage.local.get('breaker');
  await chrome.storage.local.set({ breaker: recordOutcome(b, platform, ok, Date.now()) });
}

const paused = async () => pausedPlatforms((await chrome.storage.local.get('breaker')).breaker, Date.now());

async function history(entry) {
  const { history: h = [] } = await chrome.storage.local.get('history');
  h.push(entry);
  await chrome.storage.local.set({ history: h.slice(-HISTORY_MAX) });
}

async function learn(job, found) {
  // the resolver's guesses and the agent's reusable answers: the next job asks neither
  const guesses = [...found, ...(job.learned || [])];
  if (!guesses.length) return;
  const { bank = {}, guessLog = [] } = await chrome.storage.local.get(['bank', 'guessLog']);
  const at = new Date().toISOString();
  const tag = { id: job.link?.id ?? null, company: job.link?.company ?? null, title: job.link?.title ?? null, url: job.url ?? job.link?.url ?? null };
  const r = remember(bank, guessLog, guesses.map((g) => ({ ...g, at, job: tag })));
  await chrome.storage.local.set({ bank: r.bank, guessLog: r.log });
}

// ---- tabs ----

/** New tabs opened by the job's tab (an "Apply" that opens the form elsewhere). */
const children = new Map();
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId != null) children.set(tab.openerTabId, tab.id);
});

function waitComplete(tabId, ms = 30000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const onUpdated = (id, info) => id === tabId && info.status === 'complete' && finish();
    const timer = setTimeout(finish, ms);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => t.status === 'complete' && finish(), finish);
  });
}

/** After a click: a navigation that finishes, or a quiet page after ~`ms`. */
async function settle(tabId, ms = 3500) {
  let navigated = false;
  const onUpdated = (id, info) => {
    if (id === tabId && info.status === 'loading') navigated = true;
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  await sleep(ms);
  chrome.tabs.onUpdated.removeListener(onUpdated);
  if (navigated) await waitComplete(tabId, 30000);
  await sleep(500);
}

async function frames(tabId, func, args = []) {
  try {
    return await run({ tabId, allFrames: true }, func, args);
  } catch {
    try {
      return await run({ tabId }, func, args);
    } catch {
      return [];
    }
  }
}

// ---- real input ----
// Clicks and typing through the Chrome DevTools Protocol: the page sees them
// as the user's own (isTrusted), which React widgets such as react-select,
// LinkedIn's radios and Workday's lists require. Chrome shows a "started
// debugging this browser" bar while a job tab is attached. Main frame only:
// the points come from the top document's viewport.

const debugged = new Set();
chrome.debugger.onDetach.addListener((src) => debugged.delete(src.tabId));

async function cdp(tabId, method, params = {}) {
  if (!debugged.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3');
    debugged.add(tabId);
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function undebug(tabId) {
  if (!debugged.delete(tabId)) return;
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

async function realClick(tabId, pt) {
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}

const KEY_CODES = { Escape: 27, Enter: 13, ArrowDown: 40, Tab: 9 };
async function realKey(tabId, key) {
  for (const type of ['keyDown', 'keyUp']) await cdp(tabId, 'Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: KEY_CODES[key] });
}

const top = (job) => ({ tabId: job.tabId, frameIds: [0] });
const pointIn = async (job, func, args = []) => (await run(top(job), func, args).catch(() => []))[0]?.result ?? null;

/** The open dropdown's real options [{ text, x, y }], waiting up to `ms` for them (and for a change from `before`). */
async function waitOptions(job, id, ms, before = null) {
  const until = Date.now() + ms;
  let opts = [];
  do {
    await sleep(200);
    opts = ((await pointIn(job, openOptions, [id])) || []).filter((o) => realOptionTexts([o.text]).length);
    const changed = !before || opts.map((o) => o.text).join('\n') !== before;
    if (opts.length && changed) break;
  } while (Date.now() < until);
  return opts;
}

/** Open a dropdown with a real click and pick the option for `want` (typing to search when needed). */
async function realChoose(job, field, want) {
  const at = await pointIn(job, pointOf, [field.id]);
  if (!at) return 'field not on screen';
  await realClick(job.tabId, at);
  let opts = await waitOptions(job, field.id, 1500);
  let i = bestOptionIndex(opts.map((o) => o.text), want);
  // a search box: type the answer and take the matching suggestion; then the first part
  // alone ("Bengaluru, India" → "Bengaluru" finds "Bengaluru, Karnataka, India")
  const tries = field.type === 'combobox' ? [...new Set([String(want), String(want).split(/[,(]/)[0].trim()])].filter(Boolean) : [];
  for (const text of tries) {
    if (i >= 0) break;
    await pointIn(job, selectText, [field.id]);
    await cdp(job.tabId, 'Input.insertText', { text: text.slice(0, 60) });
    opts = await waitOptions(job, field.id, 4000, opts.map((o) => o.text).join('\n'));
    i = bestOptionIndex(opts.map((o) => o.text), want);
    if (i < 0) i = bestOptionIndex(opts.map((o) => o.text), text);
    if (i < 0 && opts.length === 1) i = 0; // the only suggestion for what was typed
  }
  if (i < 0) {
    await realKey(job.tabId, 'Escape').catch(() => {});
    const seen = opts.slice(0, 6).map((o) => o.text).join(' / ');
    return `no option matching "${want}"${seen ? ` (options: ${seen})` : ''}`;
  }
  await realClick(job.tabId, opts[i]);
  await sleep(300);
  return null;
}

/**
 * Lists that show their options only when opened (react-select and similar
 * comboboxes): open each once with a real click and read them, so the
 * resolver and the agent choose from the real options.
 */
async function revealOptions(job, page) {
  if (page.best?.frameId !== 0) return;
  for (const f of page.fields) {
    if (f.type !== 'combobox' || (f.options || []).length) continue;
    const key = `${page.url}\u0000${f.label}`;
    if (key in job.revealed) {
      f.options = job.revealed[key];
      continue;
    }
    let texts = [];
    try {
      const at = await pointIn(job, pointOf, [f.id]);
      if (at) {
        await realClick(job.tabId, at);
        texts = realOptionTexts((await waitOptions(job, f.id, 900)).map((o) => o.text));
        await realKey(job.tabId, 'Escape');
        await sleep(150);
      }
    } catch (e) {
      console.warn('reading options failed', e);
      return; // no debugger (DevTools open on the tab, or the bar was cancelled): keep the synthetic path
    }
    // a long list is a search box over a big catalogue (cities, schools): leave it to typing
    job.revealed[key] = texts.length && texts.length <= 150 ? texts : [];
    f.options = job.revealed[key];
  }
}

/**
 * Re-do with real input the steps the page did not take: fields still empty
 * after the synthetic fill, and failed lists. Returns the ids now filled.
 */
async function realFill(job, page, steps, ids) {
  if (page.best?.frameId !== 0 || !ids.size) return [];
  const done = [];
  for (const st of steps) {
    if (!ids.has(st.id)) continue;
    const f = page.fields.find((x) => x.id === st.id);
    if (!f) continue;
    let problem = null;
    try {
      if (st.type === 'combobox') problem = await realChoose(job, f, st.text);
      else if (st.type === 'select' && st.listbox) problem = await realChoose(job, f, st.label);
      else if (st.type === 'radio') {
        const at = await pointIn(job, pointOf, [f.id, st.indexes[0]]);
        if (at) await realClick(job.tabId, at);
        else problem = 'option not on screen';
      } else if (st.type === 'checkbox' && !st.indexes && st.checked) {
        const at = await pointIn(job, pointOf, [f.id]);
        if (at) await realClick(job.tabId, at);
        else problem = 'checkbox not on screen';
      } else if ('text' in st && st.type !== 'select') {
        if (await pointIn(job, selectText, [f.id])) await cdp(job.tabId, 'Input.insertText', { text: String(st.text) });
        else problem = 'field is gone';
      } else continue;
    } catch (e) {
      problem = `real input: ${e.message}`;
    }
    await sleep(150);
    if (problem) report([eventFor(job, 'fill_failed', { field: f.label, reason: problem })]);
    else done.push(st.id);
  }
  return done;
}

// ---- one job ----

/** Discover until the form stops changing: many job sites draw it after the page loads. */
async function discoverSettled(tabId, inFlow) {
  let found = [];
  let last = -1;
  for (let i = 0; i < 8; i++) {
    found = await frames(tabId, discoverFields, [inFlow]);
    const n = bestFrame(found)?.result.fields.length ?? 0;
    if (n > 0 && n === last) break;
    if (n === 0 && i >= 3 && found.some((r) => r.result?.apply)) break;
    last = n;
    await sleep(700);
  }
  return found;
}

async function inspect(job) {
  const found = await discoverSettled(job.tabId, job.inFlow);
  const best = bestFrame(found);
  const fields = best?.result.appLike ? best.result.fields : [];
  const frameIds = [...new Set([0, best?.frameId ?? 0])];
  const probes = (await run({ tabId: job.tabId, frameIds }, probeBlockers).catch(() => [])).map((r) => r.result).filter(Boolean);
  const probe = Object.assign({}, ...probes.map((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => v))));
  const url = (await chrome.tabs.get(job.tabId)).url;
  return {
    found,
    best,
    fields,
    url,
    blocker: blockerFrom(probe, url, fields),
    alreadyApplied: !!probe.alreadyApplied,
    apply: found.find((r) => r.result?.apply) || null,
  };
}

const readOutcomes = async (tabId) => (await frames(tabId, readOutcome)).map((r) => r.result).filter(Boolean);

async function profileFor(job) {
  if (job.run.profile) return job.run.profile;
  const s = await settings();
  let answers = [];
  if (s.useAgent && s.apiToken) {
    try {
      const r = await (await api()).answers(job.person, {}, PROFILE_FIELDS);
      answers = r.answers;
      job.person = r.person ?? job.person;
    } catch (e) {
      console.warn('profile answers failed', e);
      job.notes.push(`agent profile: ${e.message}`);
    }
  }
  job.run.profile = profileFrom(answers, s);
  return job.run.profile;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** Remember value shapes a site accepted after rejecting the first one. */
async function learnFixes(variants) {
  if (!variants.length) return;
  const { siteFixes = {} } = await chrome.storage.local.get('siteFixes');
  for (const v of variants) siteFixes[v.host] = { ...siteFixes[v.host], [v.key]: v.attempt };
  await chrome.storage.local.set({ siteFixes });
}

/** Alternative values to try after the site rejected a field. */
function variant(f, text, attempt) {
  const s = String(text ?? '');
  if (f.type === 'tel') {
    const digits = s.replace(/\D/g, '');
    return attempt === 1 ? digits.slice(-10) : digits;
  }
  if (f.type === 'number') return s.replace(/[^\d.]/g, '').split('.')[0];
  // a text box that rejected "55 LPA" / "0 days": the number alone
  if (/\d/.test(s) && s.length <= 40 && !/@/.test(s)) return s.replace(/,/g, '').match(/\d+(\.\d+)?/)[0];
  if (f.type === 'date') {
    const d = new Date(s);
    return isNaN(d) ? s : `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  }
  return s;
}

/** An answer worth using (a value). */
const usable = (a) => a?.kind === 'value' && a.value !== null && a.value !== undefined && a.value !== '';

/** What the resolver works from: settings, the answer bank, knowledge.json, the profile, the job. */
async function answerContext(job, s) {
  return {
    settings: s,
    bank: (await chrome.storage.local.get('bank')).bank || {},
    knowledge: await knowledge(),
    profile: await profileFor(job),
    job: jobFromLink(job.link),
  };
}

/** The LLM's answers for `fields` (agent-shaped), or [] when it is not set up or fails. */
async function askLlm(job, ctx, fields) {
  const kb = ctx.knowledge || {};
  const known = [
    ...Object.entries(ctx.bank || {}).slice(-40).map(([q, a]) => ({ q, a: typeof a === 'object' ? JSON.stringify(a) : String(a) })),
    ...(kb.answers || []).filter((e) => e.answer !== undefined && e.answer !== '' && e.note).map((e) => ({ q: e.note, a: String(e.answer) })),
  ];
  try {
    return await llmAnswers(ctx.settings, { profile: ctx.profile, about: [ctx.settings.profile?.summary, kb.about].filter(Boolean).join('\n'), known, settings: ctx.settings, job: ctx.job }, fields.map(publicField));
  } catch (e) {
    console.warn('LLM answers failed', e);
    job.notes.push(`llm: ${e.message}`);
    return [];
  }
}

/**
 * Fill the form in the page. `fix`: the site rejected the previous attempt;
 * only required fields still empty and fields marked invalid are redone.
 * Returns { pending: [{ label, reason }] }.
 */
async function fillForm(job, page, fix = null) {
  const s = await settings();
  const frame = { tabId: job.tabId, frameIds: [page.best.frameId] };
  const fields = page.fields;
  const ctx = await answerContext(job, s);
  const services = await api();

  await revealOptions(job, page);

  // Agent answers for the open questions only (facts come from Settings, the
  // profile and the bank), cached by question so later steps and re-fills reuse them.
  const ask = fields.filter((f) => !(f.label in job.answerCache) && needsAgent(f, ctx));
  if (ask.length && s.useAgent && s.apiToken) {
    const local = fields.length - ask.length;
    const t0 = Date.now();
    await status(`Asking the agent about ${ask.length} open questions (${local} answered locally)…`);
    try {
      const r = await services.answers(job.person, jobFromLink(job.link), ask.map(publicField), {
        onProgress: (n, total) => status(`Agent: ${n} of ${total} answered…`),
      });
      job.person = r.person ?? job.person;
      for (const a of r.answers) {
        const f = ask.find((x) => x.id === a.id);
        if (!f) continue;
        job.answerCache[f.label] = a;
        if (reusableAnswer(f, a, ctx.job)) job.learned.push({ label: f.label, value: a.value, kind: 'agent', source: 'agent' });
      }
      job.timings.push({ asked: ask.length, local, ms: Date.now() - t0 });
    } catch (e) {
      console.warn('agent answers failed', e);
      job.notes.push(`agent: ${e.message}`);
    }
  }
  // What the agent left open (or no agent): the LLM in config.json.
  const open = ask.filter((f) => !usable(job.answerCache[f.label]));
  if (open.length && s.useLlm && s.llmApiKey) {
    await status(`Asking the LLM about ${open.length} question${open.length > 1 ? 's' : ''}…`);
    for (const a of await askLlm(job, ctx, open)) {
      const f = open.find((x) => x.id === a.id);
      if (!f) continue;
      job.answerCache[f.label] = a;
      if (reusableAnswer(f, a, ctx.job)) job.learned.push({ label: f.label, value: a.value, kind: 'llm', source: 'llm' });
    }
  }
  const answers = fields.map((f) => ({ ...(job.answerCache[f.label] || { kind: 'none' }), id: f.id }));

  let only = null;
  if (fix) {
    const req = fields.filter((f) => f.required).map((f) => f.id);
    const [{ result: states } = {}] = await run(frame, readFieldStates, [req]).catch(() => []);
    only = new Set([...req.filter((id) => states?.[id]?.empty), ...fix.invalid]);
  }
  await status('Filling the form…');
  const plan = decide(fields, answers, ctx, only);
  const host = hostOf(page.url);
  const learned = ((await chrome.storage.local.get('siteFixes')).siteFixes || {})[host] || {};
  for (const st of plan.steps) {
    if (!('text' in st)) continue;
    const f = fields.find((x) => x.id === st.id);
    if (fix?.invalid.includes(st.id)) {
      // the site rejected this value: try another shape of the same answer
      st.text = variant(f, st.text, fix.attempt);
      job.variants.push({ host, key: bankKey(f.label), attempt: fix.attempt });
    } else if (learned[bankKey(f.label)]) {
      st.text = variant(f, st.text, learned[bankKey(f.label)]); // the shape this site accepted before
    }
  }
  const [{ result: done } = { result: { filled: [], failed: [] } }] = await run(frame, fillFields, [plan.steps]);
  job.guesses.push(...plan.guesses.filter((g) => done.filled.includes(g.id)));

  // A value the page refused: answer it the resolver's way instead.
  if (done.failed.length) {
    const ids = new Set(done.failed.map((x) => x.id));
    const retry = decide(fields, answers.map((a) => (ids.has(a.id) ? { id: a.id, kind: 'none' } : a)), ctx, ids);
    const [{ result: again } = { result: { filled: [], failed: [] } }] = await run(frame, fillFields, [retry.steps]);
    job.guesses.push(...retry.guesses.filter((g) => again.filled.includes(g.id)));
    plan.pending.push(...retry.pending);
    report(again.failed.map((p) => eventFor(job, 'fill_failed', { field: fields.find((f) => f.id === p.id)?.label, reason: p.reason })));
  }

  // What the page did not take from synthetic events: again with real clicks and typing.
  const wanted = plan.steps.filter((st) => !(st.type === 'checkbox' && !st.indexes && !st.checked)).map((st) => st.id);
  if (wanted.length && page.best.frameId === 0) {
    const [{ result: st0 } = {}] = await run(frame, readFieldStates, [wanted]).catch(() => []);
    const redo = new Set(wanted.filter((id) => st0?.[id]?.present && st0[id].empty));
    for (const x of done.failed) if (st0?.[x.id]?.present !== false) redo.add(x.id);
    if (redo.size) {
      await status(`Filling ${redo.size} field${redo.size > 1 ? 's' : ''} with real clicks…`);
      const real = await realFill(job, page, plan.steps, redo);
      job.guesses.push(...plan.guesses.filter((g) => real.includes(g.id) && !done.filled.includes(g.id)));
    }
  }

  // The resume, unless the field already holds one (a previous step or a profile resume).
  if (plan.resume.length) {
    const [{ result: states } = {}] = await run(frame, readFieldStates, [plan.resume]).catch(() => []);
    const empty = plan.resume.filter((id) => states?.[id]?.empty !== false);
    if (empty.length) {
      try {
        job.resumeFile ??= await services.resume(job.person, job.link?.skills);
        const b64 = toBase64(job.resumeFile.bytes);
        for (const id of empty) {
          const [{ result: err } = {}] = await run(frame, attachFile, [id, job.resumeFile.file, job.resumeFile.type, b64]);
          if (err) plan.pending.push({ id, label: 'Resume', reason: err });
        }
      } catch (e) {
        // the knowledge service is down: a form that requires a file stays pending; others go on without one
        const required = empty.filter((id) => fields.find((f) => f.id === id)?.required);
        if (required.length) plan.pending.push({ id: required[0], label: 'Resume', reason: `resume: ${e.message}` });
        else job.notes.push(`resume not attached: ${e.message}`);
      }
    }
  }

  // Required fields still empty: one more pass with the resolver.
  const req = fields.filter((f) => f.required && f.type !== 'file').map((f) => f.id);
  if (req.length) {
    const [{ result: states } = {}] = await run(frame, readFieldStates, [req]).catch(() => []);
    const empty = new Set(req.filter((id) => states?.[id]?.empty && !plan.pending.some((p) => p.id === id)));
    if (empty.size) {
      const more = decide(fields, answers.map((a) => (empty.has(a.id) ? { id: a.id, kind: 'none' } : a)), ctx, empty);
      const [{ result: last } = { result: { filled: [], failed: [] } }] = await run(frame, fillFields, [more.steps]);
      job.guesses.push(...more.guesses.filter((g) => last.filled.includes(g.id)));
      const [{ result: after } = {}] = await run(frame, readFieldStates, [[...empty]]).catch(() => []);
      const stuck = new Set([...empty].filter((id) => after?.[id]?.present && after[id].empty));
      if (stuck.size) {
        const real = await realFill(job, page, more.steps, stuck);
        job.guesses.push(...more.guesses.filter((g) => real.includes(g.id) && !last.filled.includes(g.id)));
      }
      const [{ result: final } = {}] = await run(frame, readFieldStates, [[...empty]]).catch(() => []);
      // Still empty by our reading: the widget may keep its value where we cannot see it (or
      // re-rendered). Submit anyway; the site's own validation decides, and a rejected form is
      // re-filled (and ends pending with these names if it keeps failing).
      job.unsure = [...empty].filter((id) => final?.[id]?.empty && !more.pending.some((p) => p.id === id)).map((id) => fields.find((f) => f.id === id)?.label || id);
      plan.pending.push(...more.pending);
    }
  }
  return { pending: plan.pending, filled: done.filled.length };
}

/** A chat questionnaire, question by question. Returns an outcome, or null when a regular form took over. */
async function chat(job) {
  const s = await settings();
  const ctx = await answerContext(job, s);
  let lastQ = '';
  let repeats = 0;
  for (let i = 0; i < MAX_CHAT; i++) {
    const res = (await frames(job.tabId, readChat)).find((r) => r.result);
    if (!res) {
      const out = await readOutcomes(job.tabId);
      if (confirmedText(out)) return { status: 'applied' };
      return null; // the chat closed: back to the page
    }
    const c = res.result;
    if (c.question === lastQ) {
      if (++repeats >= 2) return { status: 'pending', kind: 'chat', detail: `the questionnaire kept asking "${c.question.slice(0, 120)}"` };
    } else repeats = 0;
    lastQ = c.question;
    await status(`Questionnaire: ${c.question.slice(0, 80)}`);
    const field = {
      id: 'chat',
      label: c.question,
      type: c.type,
      required: true,
      options: c.options,
      _group: c.type !== 'text',
      _multiple: c.type === 'checkbox',
      _opts: c.options.map((label, index) => ({ label, value: label, index })),
    };
    let answers = [];
    if (needsAgent(field, ctx)) {
      if (s.useAgent && s.apiToken) {
        try {
          answers = (await (await api()).answers(job.person, jobFromLink(job.link), [publicField(field)])).answers;
          const a = answers.find((x) => x.id === field.id);
          if (reusableAnswer(field, a, ctx.job)) job.learned.push({ label: field.label, value: a.value, kind: 'agent', source: 'agent' });
        } catch (e) {
          console.warn('agent answers failed', e);
        }
      }
      if (!usable(answers.find((x) => x.id === field.id)) && s.useLlm && s.llmApiKey) {
        answers = await askLlm(job, ctx, [field]);
        const a = answers[0];
        if (reusableAnswer(field, a, ctx.job)) job.learned.push({ label: field.label, value: a.value, kind: 'llm', source: 'llm' });
      }
    }
    const plan = decide([field], answers, ctx);
    if (plan.pending.length) return { status: 'pending', kind: 'questions', detail: `${c.question.slice(0, 120)}: ${plan.pending[0].reason}` };
    const step = plan.steps[0];
    if (!step) return { status: 'pending', kind: 'questions', detail: `no answer for "${c.question.slice(0, 120)}"` };
    job.guesses.push(...plan.guesses);
    await run({ tabId: job.tabId, frameIds: [res.frameId] }, answerChat, [step.indexes ? { indexes: step.indexes } : { text: step.text }]);
    await sleep(1500);
  }
  return { status: 'pending', kind: 'chat', detail: 'more than 30 questions' };
}

/** Open the job in the run's own window (made on first use), so the person's windows stay theirs. */
async function openJobTab(job) {
  const run = job.run;
  // a new tab in the window the person is using (the one used last, if it is still open)
  let win = null;
  if (run.windowId != null) win = await chrome.windows.get(run.windowId).catch(() => null);
  if (!win) win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (win) {
    try {
      run.windowId = win.id;
      return await chrome.tabs.create({ url: job.link.url, active: true, windowId: win.id });
    } catch {
      /* the window just closed */
    }
  }
  const created = await chrome.windows.create({ url: job.link.url, focused: true, type: 'normal' });
  run.windowId = created.id;
  return created.tabs[0];
}

// ---- employer links (job-board extension) ----

/**
 * The job applies on the employer's own site: put that link in the queue for
 * the career-site extension and close this job as skipped.
 */
async function queueExternal(job, url) {
  const l = job.link;
  const item = { url, source: 'research', source_detail: `from ${l.platform || 'board'}: ${l.url}`.slice(0, 300), skills: l.skills || [] };
  for (const k of ['title', 'company', 'location', 'remote', 'employment_type', 'salary', 'description', 'person_id', 'posted_at']) if (l[k]) item[k] = l[k];
  const notQueued = { status: 'skipped', kind: 'external', detail: `applies on the employer's site (job-links offline, not queued): ${url}`.slice(0, 300) };
  if (linksOffline()) return notQueued; // the link stays in the local history
  try {
    await (await api()).upsert([item]);
  } catch (e) {
    if (unreachable(e)) {
      markLinksDown(e);
      return notQueued;
    }
    return { status: 'pending', kind: 'queue_failed', detail: `could not queue the employer link ${url}: ${e.message}`.slice(0, 300) };
  }
  return { status: 'skipped', kind: 'external', detail: `applies on the employer's site: queued ${url}`.slice(0, 300) };
}

// ---- accounts (career-site extension) ----

async function noteAccount(host, patch) {
  const { accounts = {} } = await chrome.storage.local.get('accounts');
  accounts[host] = { ...(accounts[host] || {}), ...patch, at: new Date().toISOString() };
  await chrome.storage.local.set({ accounts });
}

/** Fill the marked account inputs: synthetic first, then real typing / clicks for what did not take. */
async function fillAccountForm(job, values) {
  const t = top(job);
  const [{ result: left = [] } = {}] = await run(t, fillAccount, [values]).catch(() => []);
  for (const name of left) {
    try {
      const at = await pointIn(job, accountPoint, [name]);
      if (!at) continue;
      if (name === 'terms') {
        if (!at.checked) await realClick(job.tabId, at);
      } else {
        await cdp(job.tabId, 'Input.insertText', { text: String(values[name === 'password2' ? 'password' : name === 'email2' ? 'email' : name] ?? '') });
      }
    } catch (e) {
      console.warn('account typing failed', e);
    }
  }
}

async function pressAccountButton(job, btn) {
  const at = await pointIn(job, accountPoint, [null, btn]);
  let ok = false;
  if (at) ok = await realClick(job.tabId, at).then(() => true, () => false);
  if (!ok) [{ result: ok } = {}] = await run(top(job), clickAccountButton, [btn]).catch(() => []);
  await settle(job.tabId, 3000);
  return ok;
}

/**
 * Get past a sign-in / sign-up wall on an employer site with the person's
 * e-mail and the default password from Settings: create the account when the
 * site has none for them, sign in when it has. Returns null when the
 * application is reachable again, else an outcome (pending with the reason).
 */
async function signInOrUp(job, page) {
  const s = await settings();
  const host = hostOf(page.url);
  const wall = page.blocker;
  if (!s.defaultPassword) return { status: 'pending', kind: wall.kind, detail: `${wall.detail}; set a default password in Settings to let it sign up and sign in` };
  const profile = await profileFor(job);
  if (!profile.email) return { status: 'pending', kind: wall.kind, detail: `${wall.detail}; the agent profile has no e-mail to sign up with` };
  const { accounts = {} } = await chrome.storage.local.get('accounts');
  const values = { email: profile.email, password: s.defaultPassword, first: profile.first, last: profile.last, phone: profile.phone };
  let signInSent = 0;
  let signUpSent = 0;
  for (let step = 0; step < 8 && !job.aborted; step++) {
    const r = await pointIn(job, readAccountPage);
    if (!r) break;
    if (r.captcha) return { status: 'pending', kind: 'captcha', detail: `the account page on ${host} has a CAPTCHA` };
    if (r.kind === 'verify' || (r.verify && signUpSent)) {
      await noteAccount(host, { email: profile.email, state: 'verify_email' });
      return { status: 'pending', kind: 'email_verification', detail: `account created on ${host}: open the e-mail sent to ${profile.email}, confirm it, then Retry` };
    }
    if (r.kind === 'none') {
      if (signInSent || signUpSent) await noteAccount(host, { email: profile.email, state: signUpSent ? 'created' : 'signed_in' });
      return null; // past the account pages
    }
    await status(`Account on ${host}: ${r.kind === 'signup' ? 'creating it' : 'signing in'}…`);
    if (r.kind === 'signup') {
      if (r.exists) {
        if (r.hasSignIn) {
          await pressAccountButton(job, 'signin');
          continue;
        }
        return { status: 'pending', kind: 'login_required', detail: `${host} says an account for ${profile.email} exists, and no sign-in link was found` };
      }
      if (signUpSent >= 2) return { status: 'pending', kind: 'account_required', detail: `the sign-up form on ${host} was not accepted` };
      await fillAccountForm(job, values);
      if (!(await pressAccountButton(job, 'submit'))) return { status: 'pending', kind: 'account_required', detail: `no button to send the sign-up form on ${host}` };
      signUpSent++;
      continue;
    }
    // sign in, or "e-mail first"
    if (r.wrongPassword && signInSent) {
      if (r.hasCreate && !job.signupTried) {
        // no account with this e-mail after all (or an old note): create it
        job.signupTried = true;
        await pressAccountButton(job, 'create');
        continue;
      }
      await noteAccount(host, { email: profile.email, state: 'wrong_password' });
      return { status: 'pending', kind: 'login_failed', detail: `the default password did not work on ${host} (an older account?): sign in there yourself, then Retry` };
    }
    const create = r.hasCreate && !accounts[host] && !r.exists && !job.signupTried;
    if (create) {
      job.signupTried = true;
      await pressAccountButton(job, 'create');
      continue;
    }
    if (signInSent >= 3) break;
    await fillAccountForm(job, values);
    if (!(await pressAccountButton(job, 'submit'))) return { status: 'pending', kind: wall.kind, detail: `no sign-in button found on ${host}` };
    signInSent++;
  }
  return { status: 'pending', kind: wall.kind, detail: `could not get past the account pages on ${host}` };
}

/** Apply to one job. Returns { status: 'applied' | 'pending' | 'skipped', kind?, detail? }. */
async function applyTo(job) {
  const tab = await openJobTab(job);
  job.tabId = tab.id;
  job.firstTab = tab.id;
  await waitComplete(job.tabId);
  let fix = null;
  for (let round = 0; round < MAX_ROUNDS && !job.aborted; round++) {
    // The job's tab closed itself (a redirecting "Apply"): carry on in the run window's active tab.
    if (!(await chrome.tabs.get(job.tabId).catch(() => null))) {
      const [next] = await chrome.tabs.query({ windowId: job.run.windowId ?? undefined, active: true }).catch(() => []);
      if (!next || next.id === job.tabId || job.tabs.includes(next.id)) return { status: 'pending', kind: 'tab_closed', detail: 'the job page closed itself' };
      job.tabId = next.id;
      await waitComplete(job.tabId);
    }
    // An "Apply" that opened the form in a new tab: follow it.
    const child = children.get(job.tabId);
    if (child != null) {
      children.delete(job.tabId);
      job.tabs.push(job.tabId);
      job.tabId = child;
      await waitComplete(job.tabId);
    }
    // Job-board extension: the job left the portal for the employer's site.
    if (MODE === 'boards') {
      const now = (await chrome.tabs.get(job.tabId).catch(() => null))?.url || '';
      if (offBoard(job.link.url, now)) return queueExternal(job, now);
    }
    await status(round ? 'Reading the page…' : 'Opening the job…');
    const page = await inspect(job);
    job.url = page.url;
    // Listing sites are never applied on: only their link to the employer counts.
    if (job.listing) {
      page.fields = [];
      const direct = await pointIn(job, listingApplyLink);
      if (direct && offBoard(job.link.url, direct)) return queueExternal(job, direct);
    }
    if (page.alreadyApplied && !job.hops && !job.submitted) return { status: 'applied', detail: 'already applied (the site says so)' };
    if (MODE === 'boards' && round === 0) {
      const lang = await pageLanguage(job.tabId);
      if (lang) return { status: 'pending', kind: 'language', detail: lang };
    }
    // The form lives in an embedded frame (Greenhouse, Lever, iCIMS on a company page):
    // open it as the page itself, where real clicks can reach its lists.
    if (page.fields.length && page.best.frameId !== 0 && !job.frameHop) {
      const [{ result: src } = {}] = await run({ tabId: job.tabId, frameIds: [page.best.frameId] }, () => location.href).catch(() => []);
      if (src && /^https?:/.test(src)) {
        job.frameHop = true;
        await status('Opening the form on its own page…');
        await chrome.tabs.update(job.tabId, { url: src });
        await waitComplete(job.tabId);
        continue;
      }
    }
    // One-click apply (Naukri and others): the "Apply" press itself was the application.
    const thanks = confirmedText(await readOutcomes(job.tabId));
    if (round === 0) job.thanksBefore = thanks;
    else if (thanks && !job.thanksBefore && !page.fields.length) return { status: 'applied', detail: job.submitted ? null : 'applied with one click' };
    // A sign-in wall that also offers "Apply as guest": take that.
    const guest = page.apply?.result.apply.guest && ['login_required', 'account_required'].includes(page.blocker?.kind);
    if (page.blocker && !guest) {
      if (page.blocker.kind === 'closed') return { status: 'skipped', detail: page.blocker.detail };
      // Career-site extension: sign up / sign in with the default password, then go on.
      if (MODE === 'external' && ['login_required', 'account_required'].includes(page.blocker.kind) && (job.accountRounds || 0) < 3) {
        job.accountRounds = (job.accountRounds || 0) + 1;
        const out = await signInOrUp(job, page);
        if (out) return out;
        continue;
      }
      return { status: 'pending', kind: page.blocker.kind, detail: page.blocker.detail };
    }
    if (!page.fields.length) {
      const c = await chat(job);
      if (c) return c;
      if (job.submitted && confirmedText(await readOutcomes(job.tabId))) return { status: 'applied' };
      if (job.inFlow) {
        // A review page (no questions): press its Submit / Next.
        const marked = (await frames(job.tabId, markSubmitButton)).find((r) => r.result);
        if (marked) {
          const out = await press(job, marked.frameId, marked.result);
          if (out.done) return out.done;
          fix = out.fix;
          continue;
        }
      }
      if (page.apply && job.hops < MAX_HOPS) {
        job.hops++;
        await status(`Opening the application (${page.apply.result.apply.text})…`);
        if (page.apply.result.apply.href) {
          if (MODE === 'boards' && offBoard(job.link.url, page.apply.result.apply.href)) return queueExternal(job, page.apply.result.apply.href);
          await chrome.tabs.update(job.tabId, { url: page.apply.result.apply.href });
          await waitComplete(job.tabId);
        } else {
          await run({ tabId: job.tabId, frameIds: [page.apply.frameId] }, clickApply);
          await settle(job.tabId, 2500);
        }
        continue;
      }
      if (job.listing) return { status: 'pending', kind: 'no_external_link', detail: `no link to the employer's application found at ${page.url}`.slice(0, 300) };
      return { status: 'pending', kind: 'no_form', detail: `no application form found at ${page.url}`.slice(0, 300) };
    }

    const filled = await fillForm(job, page, fix);
    if (filled.pending.length) {
      return { status: 'pending', kind: 'questions', detail: filled.pending.map((p) => `${p.label}: ${p.reason}`).join('; ') };
    }
    const [{ result: btn } = {}] = await run({ tabId: job.tabId, frameIds: [page.best.frameId] }, markSubmitButton).catch(() => []);
    if (!btn) return { status: 'pending', kind: 'no_submit', detail: 'could not find the submit / next button' };
    const out = await press(job, page.best.frameId, btn);
    if (out.done) return out.done;
    fix = out.fix;
  }
  return { status: 'pending', kind: job.aborted ? 'timeout' : 'too_many_rounds', detail: job.aborted ? 'took too long' : 'gave up after many page visits' };
}

/**
 * Press the marked Submit / Next button and read what happened.
 * Returns { done: outcome } when the job is finished, else { fix } for the
 * next round (null: a new page; an object: re-fill what the site rejected).
 */
async function press(job, frameId, btn) {
  await status(btn.kind === 'submit' ? 'Submitting…' : `Next page (${btn.text})…`);
  const before = await readOutcomes(job.tabId);
  let clicked = false;
  if (job.fixes > 0 && frameId === 0) {
    // the last synthetic click changed nothing: press it for real this time
    const at = await pointIn(job, pointOfSubmit);
    if (at) clicked = await realClick(job.tabId, at).then(() => true, () => false);
  }
  if (!clicked) [{ result: clicked } = {}] = await run({ tabId: job.tabId, frameIds: [frameId] }, clickSubmit).catch(() => []);
  if (!clicked) return { done: { status: 'pending', kind: 'no_submit', detail: 'the submit button disappeared' } };
  if (btn.kind === 'submit') job.submitted = true;
  await settle(job.tabId);
  const after = await readOutcomes(job.tabId);
  const out = submitOutcome(before, after, btn.kind);
  if (out.result === 'confirmed') return { done: { status: 'applied', detail: out.weak ? 'the form closed after submit (no thank-you text seen)' : null } };
  if (out.result === 'next_step') {
    if (++job.steps > MAX_STEPS) return { done: { status: 'pending', kind: 'too_many_steps', detail: `more than ${MAX_STEPS} pages` } };
    // The same page again and again (a Submit that silently does nothing): give up now, next job.
    const sig = after.map((o) => `${o?.url || ''}#${o?.signature || ''}`).join('|');
    job.pageSeen = job.pageSeen || {};
    job.pageSeen[sig] = (job.pageSeen[sig] || 0) + 1;
    if (job.pageSeen[sig] >= 3) return { done: { status: 'pending', kind: 'stuck', detail: `"${btn.text}" kept showing the same page` } };
    job.inFlow = true;
    return { fix: null };
  }
  if (job.fixes < MAX_FIXES) {
    job.fixes++;
    report([eventFor(job, 'submit_failed', { reason: out.result, detail: out.errors.join('; ').slice(0, 500) || null })]);
    return { fix: { attempt: job.fixes, invalid: after.flatMap((o) => o.invalid || []), errors: out.errors } };
  }
  return {
    done: {
      status: 'pending',
      kind: out.result === 'failed' ? 'rejected' : 'no_confirmation',
      detail:
        (out.errors.join('; ') || 'the site showed no confirmation after submitting') +
        (job.unsure?.length ? `; fields that looked empty: ${job.unsure.join(', ')}` : ''),
    },
  };
}

/** Run one job end to end and record the outcome. */
async function runJob(link, runCtx, { direct = false } = {}) {
  const s = await settings();
  const job = {
    link,
    run: runCtx,
    person: link.person_id || s.person || null,
    tabId: null,
    tabs: [],
    hops: 0,
    steps: 0,
    fixes: 0,
    inFlow: false,
    submitted: false,
    aborted: false,
    answerCache: {},
    guesses: [],
    learned: [],
    timings: [],
    revealed: {},
    unsure: [],
    variants: [],
    notes: [],
    url: link.url,
    listing: link.platform === 'job_board' || isListingHost(hostOf(link.url)),
  };
  const started = Date.now();
  await setState({ current: { link, status: 'Opening the job…' } });
  let res;
  const timeout = new Promise((r) => setTimeout(() => r({ status: 'pending', kind: 'timeout', detail: `no result within ${s.jobTimeoutSecs}s` }), s.jobTimeoutSecs * 1000));
  try {
    res = await Promise.race([applyTo(job), timeout]);
  } catch (e) {
    console.warn('job failed', e);
    res = { status: 'pending', kind: 'error', detail: e.message };
  }
  job.aborted = true;

  const reason = res.status === 'pending' ? pendingReason(res.kind, res.detail) : res.detail || null;
  const apiStatus = res.status === 'pending' ? 'failed' : res.status;
  // Recorded in job-links when it is up; a job found while it was down (link.offline) is only in the local history.
  if (!link.offline && !linksOffline()) {
    try {
      if (direct) await (await api()).setStatus(link.id, apiStatus, reason);
      else await (await api()).result(link.id, await clientId(), apiStatus, reason);
    } catch (e) {
      // 404: the link is gone; 409: the lease expired or the job is already closed; down: go on applying.
      if (unreachable(e)) markLinksDown(e);
      else if (!(e instanceof ApiError && (e.status === 404 || e.status === 409))) console.warn('result not recorded', e);
    }
  }
  if (res.status === 'applied') {
    await learn(job, job.guesses);
    await learnFixes(job.variants);
  }
  const platform = boardForHost(new URL(job.url || link.url).hostname) || link.platform;
  if (res.status === 'applied') {
    await breaker(platform, true);
    await countApplied(platform);
  }
  else if (res.status === 'pending' && SITEWIDE_BLOCKERS.includes(res.kind)) await breaker(platform, false);
  await report([eventFor(job, { applied: 'applied', skipped: 'skipped' }[res.status] || 'error', { reason: res.kind || null, detail: res.detail || null })]);
  await history({
    at: new Date().toISOString(),
    id: link.id,
    title: link.title || null,
    company: link.company || null,
    platform,
    url: job.url || link.url,
    listed: link.url, // the job's own URL on the list (job.url can be the employer's page)
    offline: link.offline || undefined, // not recorded in job-links
    status: res.status,
    kind: res.kind || null,
    detail: res.detail || null,
    guesses: job.guesses.map((g) => ({ label: g.label, value: g.value, kind: g.kind, source: g.source })),
    agent: job.timings, // per form page: questions asked, answered locally, ms
    secs: Math.round((Date.now() - started) / 1000),
  });

  const st = await getState();
  const counts = { ...st.counts, [res.status]: (st.counts[res.status] || 0) + 1 };
  await setState({ current: null, counts });
  for (const id of new Set([...job.tabs, job.tabId, job.firstTab])) await undebug(id);
  if (s.closeTabs) {
    for (const id of new Set([...job.tabs, job.tabId, job.firstTab])) {
      try {
        await chrome.tabs.remove(id);
      } catch {
        /* already closed */
      }
    }
  }
  return res;
}

// ---- search (job-board extension) ----

/** One board and keyword: open its search pages in the person's browser and collect the job links. */
async function harvestBoard(name, board, keyword, s, runCtx, cache) {
  if (board.kind === 'feed') return { items: await board.fetch(keyword, s, cache) };
  const first = board.search(keyword, s.searchLocation);
  const urls = [first];
  for (let i = 1; i < (board.pages || 1) && board.page; i++) urls.push(board.page(first, i));
  const all = [];
  let tabId = null;
  try {
    for (const url of urls) {
      if (tabId == null) tabId = (await openJobTab({ run: runCtx, link: { url } })).id;
      else await chrome.tabs.update(tabId, { url });
      await waitComplete(tabId);
      await sleep(2000);
      const [{ result } = {}] = await run({ tabId, frameIds: [0] }, collectJobs, [board.link]).catch(() => []);
      if (!result) break;
      if (result.signedOut) return { items: all, signedOut: !all.length };
      const items = itemsFrom(board, name, keyword, result.jobs);
      const before = all.length;
      for (const it of items) if (!all.some((x) => x.url === it.url)) all.push(it);
      if (all.length === before) break; // the next page showed nothing new
    }
  } finally {
    if (tabId != null) await chrome.tabs.remove(tabId).catch(() => {});
  }
  return { items: all };
}

/**
 * Search every enabled board for every keyword and add new jobs to the queue
 * (when the last search is older than Settings' interval, or `force`).
 * Returns the number of new jobs.
 */
async function harvest(runCtx, force = false) {
  const s = await settings();
  const keywords = keywordList(s.keywords);
  if (!keywords.length) {
    await setState({ message: 'No search: add keywords in Settings to find new jobs. Working through the queue.' });
    return 0;
  }
  const { lastHarvest = 0 } = await chrome.storage.local.get('lastHarvest');
  if (!force && Date.now() - lastHarvest < Number(s.harvestEveryHours || 6) * 3600_000) return 0;
  await chrome.storage.local.set({ lastHarvest: Date.now() });
  const services = await api();
  let added = 0;
  const notes = [];
  const cache = {}; // feeds fetched once per search run
  for (const name of s.boards || []) {
    const board = BOARDS[name];
    if (!board) continue;
    for (const k of keywords) {
      if (!(await getState()).running) return added;
      await status(`Searching ${board.label} for "${k}"…`);
      let r;
      try {
        r = await harvestBoard(name, board, k, s, runCtx, cache);
      } catch (e) {
        notes.push(`${board.label}: ${e.message}`);
        break;
      }
      if (r.signedOut) {
        notes.push(`${board.label}: sign in to it in this Chrome`);
        break;
      }
      const items = r.items.slice(0, Number(s.harvestMaxPerSearch) || 75).map((x) => (s.person ? { ...x, person_id: s.person } : x));
      for (let i = 0; i < items.length; i += 100) {
        try {
          added += (await services.upsert(items.slice(i, i + 100))).created || 0;
        } catch (e) {
          notes.push(`queue: ${e.message}`);
        }
      }
    }
  }
  await chrome.storage.local.set({ lastHarvestReport: { at: new Date().toISOString(), added, notes } });
  await setState({ message: `Search done: ${added} new jobs in the queue${notes.length ? ` (${notes.join('; ')})` : ''}.` });
  return added;
}

/** Applications today per platform (job-board extension's daily cap). */
async function appliedToday() {
  const day = new Date().toISOString().slice(0, 10);
  const { daily = {} } = await chrome.storage.local.get('daily');
  return daily.day === day ? daily.counts || {} : {};
}

async function countApplied(platform) {
  const day = new Date().toISOString().slice(0, 10);
  const counts = await appliedToday();
  counts[platform] = (counts[platform] || 0) + 1;
  await chrome.storage.local.set({ daily: { day, counts } });
}

// ---- the panel on a portal page (job-board extension) ----
// "Apply to N jobs": the jobs listed on the page the person is looking at
// (recommendations, a search, a saved search), one by one, page after page.
// Each job goes through job-links (added if new) so it is tracked like any other.

let page = { running: false };
const listCounts = new Map(); // tabId → { at, count }

async function setPage(patch) {
  page = { ...page, ...patch };
}

async function listedJobs(tabId, board, rounds = 0) {
  const [{ result } = {}] = await run({ tabId, frameIds: [0] }, collectJobs, [board.link, rounds]).catch(() => []);
  return result || null;
}

/** For the panel: the board of this tab, how many jobs it lists, and the run's progress. */
async function pageState(tab) {
  const name = tab?.url ? boardForUrl(tab.url) : null;
  const board = name ? BOARDS[name] : null;
  let count = null;
  if (board?.link && !page.running) {
    const c = listCounts.get(tab.id);
    if (c && Date.now() - c.at < 8000) count = c.count;
    else {
      const r = await listedJobs(tab.id, board);
      count = r ? r.jobs.length : null;
      listCounts.set(tab.id, { at: Date.now(), count });
    }
  }
  const st = await getState();
  const { hasConfig } = await loadFiles();
  const problems = configProblems(await settings(), hasConfig);
  return { board: board ? board.label : page.running ? page.board : null, count, problems, page: { ...page, status: st.current?.status || '' } };
}

async function pageStart(tab, limit, pattern = null) {
  if (page.running) throw new Error('Already applying.');
  if (looping) throw new Error('The queue run is going: pause it in the popup first.');
  const name = boardForUrl(tab.url);
  const board = name ? BOARDS[name] : pattern ? { label: 'This site', link: pattern, job: (m, href) => href.split('#')[0] } : null;
  if (!board?.link) throw new Error('No job list this extension knows on this page.');
  const lang = await pageLanguage(tab.id);
  if (lang) throw new Error(lang);
  page = { running: true, tabId: tab.id, name: name || 'page', board: board.label, limit: Number(limit) || 0, applied: 0, queued: 0, pending: 0, skipped: 0, current: null, message: '' };
  runPage(board).catch(async (e) => {
    console.warn('page run failed', e);
    await setPage({ message: `Stopped: ${e.message}` });
  }).finally(() => setPage({ running: false, current: null }));
}

async function runPage(board) {
  const keep = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    const listTab = await chrome.tabs.get(page.tabId);
    const runCtx = { profile: null, windowId: listTab.windowId };
    const seen = new Set();
    const services = await api();
    let stale = 0;
    while (page.running && (!page.limit || page.applied < page.limit)) {
      // the list must be on screen for lazy lists to draw their cards
      await chrome.tabs.update(page.tabId, { active: true }).catch(() => {});
      await sleep(800);
      const listed = await listedJobs(page.tabId, board, 4);
      if (!listed) {
        await setPage({ message: 'The job list tab was closed.' });
        break;
      }
      if (listed.signedOut) {
        await setPage({ message: `Sign in to ${page.board} in this browser, then start again.` });
        break;
      }
      const items = itemsFrom(board, page.name, 'panel', listed.jobs).filter((i) => !seen.has(i.url));
      items.forEach((i) => seen.add(i.url));
      if (!items.length) {
        if (++stale > 1 || !(await nextPage(board))) {
          if (!page.message) await setPage({ message: `No more jobs on this list. Applied to ${page.applied}.` });
          break;
        }
        continue;
      }
      stale = 0;
      const s = await settings();
      for (const item of items) {
        if (!page.running || (page.limit && page.applied >= page.limit)) break;
        // into job-links only when it is this job's turn: jobs past the limit stay out of the queue
        let link = null;
        if (!linksOffline()) {
          try {
            link = (await services.upsert([{ ...item, source_detail: `panel on ${page.board}`, ...(s.person ? { person_id: s.person } : {}) }])).results?.[0]?.link;
            if (page.offline) await setPage({ offline: false, message: 'job-links is back: recording jobs again.' });
          } catch (e) {
            // down, slow, or refusing the token: keep applying, without recording
            markLinksDown(e);
          }
        }
        if (!link && linksOffline()) {
          if (!page.offline) await setPage({ offline: true, message: 'job-links is not reachable: applying anyway, without recording jobs there (local history only).' });
          if ((await doneLocally()).has(String(item.url).split('#')[0])) {
            await setPage({ skipped: page.skipped + 1 });
            continue;
          }
          link = { ...item, id: `local-${item.external_id || item.url}`, status: 'new', offline: true };
        }
        if (!link) continue;
        // done before (or left pending: Retry pending in the popup puts those back)
        if (link.status !== 'new') {
          await setPage({ skipped: page.skipped + 1 });
          continue;
        }
        await setPage({ current: link.title || link.url });
        const res = await runJob(link, runCtx, { direct: true });
        const why = res.status === 'pending' ? `pending (${res.kind}${res.detail ? `: ${String(res.detail).slice(0, 140)}` : ''})` : res.status;
        await setPage({ last: `${(link.title || link.url).slice(0, 60)}: ${why}` });
        if (res.status === 'applied') await setPage({ applied: page.applied + 1 });
        else if (res.kind === 'external') await setPage({ queued: page.queued + 1 });
        else if (res.status === 'pending') await setPage({ pending: page.pending + 1 });
        else await setPage({ skipped: page.skipped + 1 });
        if (res.status === 'pending' && SITEWIDE_BLOCKERS.includes(res.kind)) {
          await setPage({ message: `${page.board}: ${res.kind.replace(/_/g, ' ')}. Stopped.` });
          page.running = false;
          break;
        }
        await sleep(s.pauseBetweenJobsSecs * 1000);
      }
    }
    if (page.limit && page.applied >= page.limit) await setPage({ message: `Done: applied to ${page.applied} jobs.` });
  } finally {
    clearInterval(keep);
  }
}

const LANGUAGE_HELP = {
  linkedin: 'LinkedIn: Me → Settings & Privacy → Account preferences → Display → Language → English',
  glassdoor: 'Glassdoor: the country / language menu at the bottom of the page',
  indeed: 'Indeed: the language link at the bottom of the page',
  naukri: 'Naukri: shown in English by default',
};

/**
 * A job portal shown in another language: the applier finds Next / Submit and
 * the "application sent" message by their English words, so it would stop
 * halfway or not see that it applied. Returns why it will not run, or null.
 */
async function pageLanguage(tabId) {
  const [{ result: lang } = {}] = await run({ tabId, frameIds: [0] }, () => document.documentElement.lang || '').catch(() => []);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const name = tab?.url ? boardForUrl(tab.url) : null;
  if (!name || !lang || /^en\b/i.test(lang) || !LANGUAGE_HELP[name]) return null;
  return `${BOARDS[name].label} is shown in "${lang}". The applier reads its buttons and confirmations in English: switch it to English (${LANGUAGE_HELP[name]}), reload this page, then start again.`;
}

/** Move the list tab to its next page. */
async function nextPage(board) {
  const tab = await chrome.tabs.get(page.tabId).catch(() => null);
  if (!tab) return false;
  const url = nextListUrl(page.name, tab.url);
  if (url) {
    await chrome.tabs.update(page.tabId, { url });
    await waitComplete(page.tabId);
    await sleep(1500);
    return true;
  }
  const [{ result: pressed } = {}] = await run({ tabId: page.tabId, frameIds: [0] }, goNextPage).catch(() => []);
  if (pressed) await settle(page.tabId, 3000);
  return !!pressed;
}

// ---- the queue ----

let looping = false;
let keepAlive = null;

async function loop() {
  if (looping) return;
  looping = true;
  // Extension API calls keep the service worker alive while a run is going.
  keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  const runCtx = { profile: null, windowId: null };
  try {
    if (MODE === 'boards') await harvest(runCtx);
    while ((await getState()).running) {
      const s = await settings();
      const pausedNow = await paused();
      // the daily cap per portal counts as a pause until tomorrow
      const today = MODE === 'boards' && Number(s.dailyCap) > 0 ? await appliedToday() : {};
      const capped = Object.keys(today).filter((p) => today[p] >= Number(s.dailyCap));
      const platforms = claimPlatforms({ platforms: s.platforms, jobBoards: s.jobBoards, paused: [...Object.keys(pausedNow), ...capped], mode: MODE });
      if (platforms && !platforms.length) {
        const until = Math.min(...Object.values(pausedNow));
        await setState({ message: `Every platform is paused after repeated sign-in or rate-limit problems; trying again at ${new Date(until).toLocaleTimeString()}.` });
        await sleep(Math.min(until - Date.now(), 60000));
        continue;
      }
      let link;
      try {
        link = await (await api()).claim(await clientId(), platforms, Math.max(600, s.jobTimeoutSecs * 2));
      } catch (e) {
        await setState({ running: false, message: e.message });
        break;
      }
      if (!link && MODE === 'boards' && (await harvest(runCtx)) > 0) continue; // searched again: new jobs
      if (!link) {
        const c = (await getState()).counts;
        await setState({ running: false, message: `Queue empty. This run: ${c.applied || 0} applied, ${c.pending || 0} pending, ${c.skipped || 0} skipped.` });
        break;
      }
      try {
        await runJob(link, runCtx);
      } catch (e) {
        console.warn('recording the result failed', e);
        await setState({ running: false, current: null, message: `Stopped: ${e.message}` });
        break;
      }
      await sleep(s.pauseBetweenJobsSecs * 1000);
    }
  } finally {
    clearInterval(keepAlive);
    looping = false;
  }
}

/** Put pending jobs back in the queue (after signing in, or changing Settings). */
async function retryPending(kinds = null) {
  const services = await api();
  const r = await services.list('failed', 1000);
  let n = 0;
  for (const l of r.links || []) {
    if (!/^pending:/.test(l.status_reason || '')) continue;
    if (kinds && !kinds.some((k) => l.status_reason.startsWith(`pending: ${k}`))) continue;
    await services.requeue(l.id, 'retry after pending');
    n++;
  }
  return n;
}

// ---- manual: fill the open page once (no submit) ----

async function fillOnly(tabId) {
  const s = await settings();
  const job = {
    link: null,
    run: { profile: null },
    person: s.person || null,
    tabId,
    tabs: [],
    inFlow: true,
    answerCache: {},
    guesses: [],
    learned: [],
    timings: [],
    revealed: {},
    unsure: [],
    variants: [],
    notes: [],
  };
  const page = await inspect(job);
  if (!page.fields.length) return { message: 'No form found on this page.' };
  const r = await fillForm(job, page);
  await learn(job, job.guesses);
  return { message: r.pending.length ? `Filled; left: ${r.pending.map((p) => p.label).join(', ')}` : 'Filled every field. Check it, then submit.' };
}

// ---- messages ----

async function handle(msg, sender = {}) {
  switch (msg.type) {
    case 'pageState':
      return pageState(sender.tab || (msg.tabId != null ? await chrome.tabs.get(msg.tabId) : null));
    case 'pageStart': {
      const tab = sender.tab || (await chrome.tabs.get(msg.tabId));
      try {
        await pageStart(tab, msg.limit, msg.pattern || null);
      } catch (e) {
        return { ...(await pageState(tab)), error: e.message };
      }
      return pageState(tab);
    }
    case 'openSettings':
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'pageStop':
      page.running = false;
      await setPage({ message: 'Stopping after the current job.' });
      return pageState(sender.tab);
    case 'get': {
      let stats = null;
      try {
        stats = await (await api()).stats();
      } catch {
        /* shown as unreachable */
      }
      return { state: await getState(), stats, paused: await paused(), problems: configProblems(await settings(), (await loadFiles()).hasConfig) };
    }
    case 'start':
      await setState({ running: true, message: '', counts: { applied: 0, pending: 0, skipped: 0 } });
      loop();
      break;
    case 'search': {
      await setState({ running: true, message: '' });
      const n = await harvest({ profile: null, windowId: null }, true);
      await setState({ running: false, message: `Search done: ${n} new jobs in the queue.` });
      break;
    }
    case 'pause':
      await setState({ running: false, message: 'Pausing after the current job.' });
      break;
    case 'retry': {
      const n = await retryPending(msg.kinds || null);
      await setState({ message: `${n} pending jobs are back in the queue.` });
      break;
    }
    case 'fill': {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab) await setState({ message: (await fillOnly(tab.id)).message });
      break;
    }
    default:
      throw new Error(`unknown message ${msg.type}`);
  }
  return { state: await getState() };
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'state') return false;
  handle(msg, _sender).then(reply, (e) => reply({ error: e?.message }));
  return true;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'fill-page') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) await setState({ message: (await fillOnly(tab.id)).message });
});

// A fresh service worker: a run that was going on continues; the job that was
// in progress goes back to the queue (its tab is left as it was).
(async () => {
  const s = await getState();
  if (s.current?.link) {
    try {
      await (await api()).requeue(s.current.link.id, 'interrupted');
    } catch (e) {
      console.warn('requeue failed', e);
    }
    await setState({ current: null });
  }
  if (s.running) loop();
})();

// For the end-to-end tests (e2e/run.mjs).
globalThis.__applier = { handle, getState, retryPending };
