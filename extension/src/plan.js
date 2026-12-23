// Pure decisions, kept free of chrome.* so they run under `node --test`.

import { bankKey, kindOf, resolve, skillAsked } from './resolve.js';

/** Pick the option matching an answer: exact label, exact value, then label-contains (shortest wins). */
export function chooseOption(opts, answer) {
  if (answer === true) answer = 'Yes';
  if (answer === false) answer = 'No';
  const a = norm(answer).toLowerCase();
  if (!a) return null;
  const lab = (o) => norm(o.label).toLowerCase();
  return (
    opts.find((o) => lab(o) === a) ||
    opts.find((o) => String(o.value).toLowerCase() === a) ||
    opts.filter((o) => lab(o).startsWith(a)).sort((x, y) => x.label.length - y.label.length)[0] ||
    opts.filter((o) => lab(o).includes(a)).sort((x, y) => x.label.length - y.label.length)[0] ||
    null
  );
}

export function isTruthy(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  return /^(true|yes|y|on|1|checked|agree|i agree|accept)$/i.test(norm(v));
}

export function toText(v) {
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v ?? '');
}

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const list = (v) => (Array.isArray(v) ? v : [v]);

/** What the agent needs to know about a field (the `_` keys stay in the extension). */
export function publicField(f) {
  const out = { id: f.id, label: f.label, type: f.type === 'combobox' ? 'text' : f.type, required: !!f.required, options: f.options || [] };
  if (f.accept) out.accept = f.accept;
  return out;
}

/** The job a queued link describes, as the agent's `JobDetails`. */
export function jobFromLink(link) {
  if (!link) return {};
  return {
    title: link.title || '',
    company: link.company || null,
    url: link.url || null,
    location: link.location || null,
    remote: link.remote && link.remote !== 'unknown' ? link.remote : null,
    salary: link.salary || null,
    skills: link.skills || [],
    description: link.description || null,
  };
}

/**
 * The fill step for one field and value, or a string saying why the value
 * does not fit. A step is { id, type, text } for typed fields, { id, type,
 * indexes } for choices, { id, type, checked } for a single checkbox.
 */
export function stepFor(f, value) {
  switch (f.type) {
    case 'file':
      return null; // only the resume is uploaded
    case 'select':
    case 'radio': {
      const want = f.type === 'select' && f._multiple ? list(value) : [list(value)[0]];
      const indexes = [];
      for (const v of want) {
        const o = chooseOption(f._opts || [], v);
        if (!o) return `no option matching "${toText(v)}"`;
        indexes.push(o.index);
      }
      if (f._listbox) return { id: f.id, type: 'select', listbox: true, indexes, label: f._opts[indexes[0]]?.label ?? toText(value) };
      return { id: f.id, type: f.type, indexes, buttons: !!f._buttons, aria: !!f._aria };
    }
    case 'checkbox': {
      if (!f._group) return { id: f.id, type: 'checkbox', checked: isTruthy(Array.isArray(value) ? value.length > 0 : value), aria: !!f._aria };
      if (typeof value === 'boolean') {
        if (value && f._opts.length !== 1) return 'checkbox group needs option labels';
        return { id: f.id, type: 'checkbox', indexes: value ? [f._opts[0].index] : [], aria: !!f._aria };
      }
      const indexes = [];
      for (const v of list(value)) {
        const o = chooseOption(f._opts, v);
        if (!o) return `no option matching "${toText(v)}"`;
        indexes.push(o.index);
      }
      return { id: f.id, type: 'checkbox', indexes, aria: !!f._aria };
    }
    default:
      return { id: f.id, type: f.type, text: toText(value) };
  }
}

/**
 * Turn the agent's answers into fill steps, answering everything it left
 * open (or answered with a value that fits no option) with the resolver.
 *
 * `fields`: discovered fields. `answers`: the agent's, [{ id, kind, value?, reason? }].
 * `ctx`: resolver context (settings, bank, profile, job). `onlyIds`: limit to these fields.
 * Returns { steps, resume: [ids], guesses: [{ id, label, value, kind, source }], pending: [{ id, label, reason, required }] }.
 */
export function decide(fields, answers, ctx = {}, onlyIds = null) {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const out = { steps: [], resume: [], guesses: [], pending: [] };
  for (const f of fields) {
    if (onlyIds && !onlyIds.has(f.id)) continue;
    // already filled in by the site (LinkedIn's contact details, earlier answers): keep it,
    // unless this is a re-fill of fields the site rejected or left empty (onlyIds)
    if (f._value && !onlyIds && f.type !== 'file') continue;
    const a = byId.get(f.id);
    if (f.type === 'file') {
      if (a?.kind === 'resume' || /resume|\bcv\b|curriculum/i.test(f.label) || (f.required && !/cover|transcript|portfolio|photo|picture/i.test(f.label))) out.resume.push(f.id);
      continue;
    }
    if (a?.kind === 'value' && a.value !== null && a.value !== undefined && a.value !== '') {
      const step = stepFor(f, a.value);
      if (step && typeof step !== 'string') {
        out.steps.push(step);
        continue;
      }
      if (!step) continue;
      // the agent's answer fits no option: fall through to the resolver
    } else if (a?.kind === 'skip' && !f.required) {
      continue;
    } else if (!a && !f.required) {
      continue; // nothing to say about an optional field
    }
    const r = resolve(f, ctx);
    if (r.skip) continue;
    if (r.pending) {
      if (f.required) out.pending.push({ id: f.id, label: f.label, reason: r.pending, required: true });
      continue;
    }
    const step = stepFor(f, r.value);
    if (!step) continue;
    if (typeof step === 'string') {
      if (f.required) out.pending.push({ id: f.id, label: f.label, reason: step, required: true });
      continue;
    }
    out.steps.push(step);
    out.guesses.push({ id: f.id, label: f.label, value: r.value, kind: r.kind, source: r.source });
  }
  return out;
}

const LOGIN_URL_RE = /login|signin|sign-in|sign_in|authwall|checkpoint|\/uas\/|accounts\.google/i;
/** Sign-up pages ("Create an account to view full job details"). */
const SIGNUP_URL_RE = /\/(register|signup|sign-up|sign_up|join|create-account|registration)\b/i;

/** Probe signals → { kind, detail } for things the applier must never do, or null. */
export function blockerFrom(probe, url, fields) {
  if (!probe) return null;
  if (probe.cloudflare) return { kind: 'captcha', detail: 'browser check page' };
  if (probe.captcha) return { kind: 'captcha', detail: probe.captcha };
  if (probe.mfa) return { kind: 'mfa', detail: probe.mfa };
  if (probe.otp) return { kind: 'otp', detail: probe.otp };
  if (probe.accessDeniedText) return { kind: 'access_denied', detail: 'page says access denied' };
  if (probe.tooManyText) return { kind: 'rate_limited', detail: 'page says too many requests' };
  if (probe.expiredText) return { kind: 'closed', detail: 'the job is no longer accepting applications' };
  let path = String(url || '');
  try {
    const u = new URL(url);
    path = u.hostname + u.pathname;
  } catch {
    /* keep the raw text */
  }
  if (SIGNUP_URL_RE.test(path) && !(fields || []).some((f) => f.type === 'file')) return { kind: 'account_required', detail: 'the site sends you to create an account' };
  if (LOGIN_URL_RE.test(path)) return { kind: 'login_required', detail: 'sign-in page' };
  if (probe.gateText && !(fields || []).length) return { kind: 'account_required', detail: 'the site wants an account before showing the application' };
  if (probe.authPrompt && !(fields || []).length) return { kind: 'login_required', detail: 'sign-in prompt over the page' };
  if (probe.passwordVisible && !(fields || []).some((f) => f.type === 'file' || f.type === 'textarea')) {
    return { kind: probe.createAccount ? 'account_required' : 'login_required', detail: 'password field and no application fields' };
  }
  return null;
}

/** The frame holding the application form: an app-like one with the most fields. */
export function bestFrame(results) {
  return (
    results
      .filter((r) => r && r.result)
      .sort((a, b) => Number(b.result.appLike) - Number(a.result.appLike) || b.result.fields.length - a.result.fields.length)[0] ||
    null
  );
}

/** Base64 of bytes, chunked so large files do not overflow the call stack. */
export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Job boards (job-links `Platform::is_assisted`). */
export const JOB_BOARDS = ['linkedin', 'naukri', 'glassdoor', 'wellfound', 'indeed'];
export const EMPLOYER_PLATFORMS = ['greenhouse', 'lever', 'ashby', 'workday', 'career_site', 'other'];
/** Listing sites that link out to the employer (job-links `job_board`). */
export const LISTING_PLATFORMS = ['job_board'];
export const isJobBoard = (platform) => JOB_BOARDS.includes(String(platform || '').toLowerCase());

/** The job board a page is on, from its host (an employer link may redirect to one), else null. */
export function boardForHost(host) {
  const h = String(host || '').toLowerCase();
  const on = (domain) => h === domain || h.endsWith(`.${domain}`);
  if (on('linkedin.com')) return 'linkedin';
  if (on('naukri.com')) return 'naukri';
  if (on('wellfound.com') || on('angel.co')) return 'wellfound';
  if (/(^|\.)glassdoor\.[a-z.]+$/.test(h)) return 'glassdoor';
  if (/(^|\.)indeed\.[a-z.]+$/.test(h)) return 'indeed';
  return null;
}

/**
 * Platforms to claim. `mode` 'external': employer sites only; 'boards': job
 * portals and listing sites only; none: everything (job boards when allowed).
 * Settings' platform list narrows it; paused platforms are left out.
 */
export function claimPlatforms({ platforms, jobBoards = true, paused = [], mode = null }) {
  const own = mode === 'external' ? EMPLOYER_PLATFORMS : mode === 'boards' ? [...JOB_BOARDS, ...LISTING_PLATFORMS] : null;
  let allow = platforms?.length ? (own ? platforms.filter((p) => own.includes(p)) : platforms) : own || (jobBoards ? null : EMPLOYER_PLATFORMS);
  if (!allow && !paused.length) return null;
  allow ||= [...EMPLOYER_PLATFORMS, ...JOB_BOARDS];
  return allow.filter((p) => !paused.includes(p));
}

/** Hosts that belong to one portal (Glassdoor's Easy Apply runs on indeed.com). */
const PORTAL_FAMILIES = [['linkedin.com'], ['naukri.com'], ['wellfound.com', 'angel.co'], ['glassdoor.', 'indeed.'], ['indeed.']];
const LISTING_HOSTS = /(^|\.)(jobicy\.com|weworkremotely\.com|himalayas\.app|remoteok\.(com|io)|remotive\.(com|io)|arc\.dev|workatastartup\.com|ycombinator\.com|jobgether\.com|globalremote\.co|remotelyjobs\.com|themuse\.com|jooble\.org|careerjet\.[a-z.]+|adzuna\.[a-z.]+)$|(^|\.)arbeitnow\.[a-z.]+$/;

/** A listing site (links out to employers). */
export const isListingHost = (host) => LISTING_HOSTS.test(String(host || '').toLowerCase());

/**
 * Whether `url` has left the portal the job started on (`startUrl`): the
 * employer's own site. Hosts of the same portal family, and the start host
 * itself, are not off-board.
 */
export function offBoard(startUrl, url) {
  let a;
  let b;
  try {
    a = new URL(startUrl).hostname.toLowerCase();
    b = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!/^https?:/.test(url) || a === b) return false;
  const base = (h) => h.split('.').slice(-2).join('.');
  if (base(a) === base(b)) return false;
  const fam = (h) => PORTAL_FAMILIES.findIndex((f) => f.some((d) => (d.endsWith('.') ? h.includes(d) : h === d || h.endsWith(`.${d}`))));
  const fa = fam(a);
  if (fa >= 0 && fa === fam(b)) return false;
  if (fa >= 0 && PORTAL_FAMILIES[fa].some((d) => d.endsWith('.') && b.includes(d))) return false;
  // sign-in providers and the portal's own redirectors are not the employer
  if (/accounts\.google\.|login\.microsoftonline\.|appleid\.apple\.|lnkd\.in$/.test(b)) return false;
  return true;
}

export const CONFIRM_RE =
  /thank(s| you)( so much)? for (applying|your (application|interest|submission))|application (has been |was )?(received|submitted|sent|complete)|we('ve| have) received your application|successfully (applied|submitted)|your application (was|has been) (sent|submitted|received)|you('ve| have) (successfully )?applied|applied successfully|submission (received|successful)/i;

/** "Applied 3 days ago", "You've already applied": the job needs nothing more. */
export const ALREADY_APPLIED_RE = /\b(applied (on )?\d+ (seconds?|minutes?|hours?|days?|weeks?|months?) ago|you('ve| have)? already applied|already applied( for| to)? this|application (already )?submitted on)\b/i;

/** Confirmation text in any frame's readOutcome(). */
export const confirmedText = (outcomes) => outcomes.some((o) => CONFIRM_RE.test(o?.text || ''));

/**
 * After clicking submit (or next): 'confirmed', 'next_step' (another page of
 * the form), 'unchanged' (same form, nothing new) or 'failed' (validation
 * errors). `before`/`after` are readOutcome() results from all frames;
 * `kind` is the button pressed: after "Next", only a confirmation message
 * counts as done (a review page has no inputs either).
 */
export function submitOutcome(before, after, kind = 'submit') {
  const errors = [...new Set(after.flatMap((o) => o?.errors || []))];
  if (confirmedText(after) && !confirmedText(before)) return { result: 'confirmed', errors };
  if (errors.length) return { result: 'failed', errors };
  const gone = after.every((o) => o?.formGone);
  const sig = (os) => os.map((o) => `${o?.url || ''}#${o?.signature || ''}`).join('|');
  const changed = sig(after) !== sig(before);
  if (kind === 'submit' && gone && !after.some((o) => (o?.inputs || 0) >= 1)) return { result: 'confirmed', errors, weak: true };
  if (gone || changed) return { result: 'next_step', errors };
  return { result: 'unchanged', errors };
}

export const BREAKER_FAILS = 3;
export const BREAKER_PAUSE_MS = 30 * 60 * 1000;
/** Blockers that repeat for every job of a platform until the person acts (sign in, wait). */
export const SITEWIDE_BLOCKERS = ['login_required', 'account_required', 'rate_limited', 'access_denied', 'captcha', 'language'];

/** Circuit breaker: 3 site-wide blockers in a row pause a platform for 30 minutes; a success resets it. */
export function recordOutcome(state, platform, ok, now) {
  if (!platform) return state;
  const prev = state[platform] || { fails: 0, pausedUntil: 0 };
  if (ok) return { ...state, [platform]: { fails: 0, pausedUntil: 0 } };
  const fails = prev.fails + 1;
  const next = fails >= BREAKER_FAILS ? { fails: 0, pausedUntil: now + BREAKER_PAUSE_MS } : { fails, pausedUntil: prev.pausedUntil };
  return { ...state, [platform]: next };
}

/** Paused platforms as { platform: until }. */
export function pausedPlatforms(state, now) {
  return Object.fromEntries(Object.entries(state || {}).filter(([, v]) => v.pausedUntil > now).map(([p, v]) => [p, v.pausedUntil]));
}

/** The status reason stored in job-links for a job left for later: "pending: <kind>: <detail>". */
export const pendingReason = (kind, detail) => `pending: ${kind}${detail ? `: ${String(detail).slice(0, 400)}` : ''}`;
export const isPendingReason = (r) => /^pending:/.test(String(r || ''));

/** A feedback event for the agent (POST /api/v1/apply/events). */
export function eventFor(cur, kind, extra = {}) {
  const link = cur?.link || {};
  return {
    kind,
    link_id: link.id ?? null,
    url: link.url ?? cur?.url ?? null,
    platform: link.platform ?? null,
    person: cur?.person ?? null,
    field: null,
    detail: null,
    ...extra,
    // the agent requires a URL and a reason text
    url: extra.url ?? link.url ?? cur?.url ?? '',
    reason: extra.reason ?? kind,
  };
}

// ---- which questions go to the agent ----

/** Kinds answered from Settings and rules only: the agent is never asked (and never overrides them). */
export const LOCAL_KINDS = new Set([
  'identity_doc', 'ai_attestation', 'waiver', 'self_id', 'criminal', 'sponsorship', 'work_auth',
  'salary', 'notice', 'relocation', 'consent', 'how_heard', 'referrer', 'preference',
]);
/** Kinds the profile answers; the agent only when the profile does not know. */
const PROFILE_KINDS = new Set(['email', 'phone', 'first_name', 'last_name', 'full_name', 'city', 'country', 'phone_code', 'signature', 'url']);
const CHOICE_TYPES = new Set(['select', 'radio', 'checkbox']);

/**
 * Whether the agent (and its LLM) is needed for this field. Facts come from
 * Settings and the profile in milliseconds; answers given before come from the
 * bank; only open questions are left for the agent.
 */
export function needsAgent(field, ctx = {}) {
  if (field.type === 'file') return false; // the planner picks resume fields itself
  if (field._value) return false; // the site filled it in already
  const kind = kindOf(field.label);
  if (LOCAL_KINDS.has(kind)) return false;
  const r = resolve(field, ctx);
  const fallback = ctx.settings?.fallbackText;
  if (r.source === 'knowledge') return false; // knowledge.json answers it
  if (r.source === 'bank' && r.value !== fallback) return false; // answered before
  if (PROFILE_KINDS.has(kind)) return !!r.pending;
  if (kind === 'experience_years') return !!skillAsked(field.label) || !Number(ctx.profile?.years);
  // an optional list or checkbox nobody needs an opinion on: the resolver's guess, or left alone
  if (!field.required && CHOICE_TYPES.has(field.type)) return false;
  return true;
}

const JOB_SPECIFIC_RE =
  /\bwhy\b|cover letter|motivat|interest(ed|s)? in|this (role|position|job|company|team|opportunity|opening)|about (us|our|the company)|tell us|describe|introduce yourself|summary|anything else|additional (information|info|comments|details)|\bfit\b|excite/i;

/**
 * Whether an agent answer may be reused for the same question on other jobs:
 * short, general questions ("Years with Python?") yes; anything written for
 * this job (why us, cover letters, long text) no.
 */
export function reusableAnswer(field, answer, job = {}) {
  if (answer?.kind !== 'value' || answer.value === null || answer.value === undefined || answer.value === '') return false;
  if (field.type === 'textarea' || field.type === 'file') return false;
  if (PROFILE_KINDS.has(kindOf(field.label))) return false; // the profile has these
  if (JOB_SPECIFIC_RE.test(field.label)) return false;
  const label = field.label.toLowerCase();
  for (const name of [job.company, job.title]) if (name && name.length > 2 && label.includes(String(name).toLowerCase())) return false;
  if (String(answer.value).length > 200) return false;
  if (!bankKey(field.label)) return false;
  return true;
}


const PLACEHOLDER_OPT_RE = /^(-+ ?none ?-+$|select|choose|please select|--|—|pick|no options?|no results?( found)?|loading|searching|type to search|start typing|begin typing)\b/i;

/** Option texts worth choosing from (no "Select…", "No options", "Loading…"). */
export function realOptionTexts(texts) {
  return [...new Set((texts || []).map((t) => norm(t)).filter((t) => t && t.length <= 200 && !PLACEHOLDER_OPT_RE.test(t)))];
}

/** Index of the option text best matching `want`: exact, starts with, whole word, contains, contained; -1 if none. */
export function bestOptionIndex(texts, want) {
  const w = norm(want === true ? 'Yes' : want === false ? 'No' : want).toLowerCase();
  if (!w) return -1;
  const t = texts.map((x) => norm(x).toLowerCase());
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u');
  const shortest = (pred) => {
    let best = -1;
    t.forEach((x, i) => {
      if (pred(x) && (best < 0 || x.length < t[best].length)) best = i;
    });
    return best;
  };
  for (const pred of [(x) => x === w, (x) => x.startsWith(w) && word.test(x), (x) => word.test(x), (x) => x.includes(w), (x) => x.length > 2 && w.includes(x)]) {
    const i = shortest(pred);
    if (i >= 0) return i;
  }
  return -1;
}
