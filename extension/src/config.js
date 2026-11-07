// Settings from files in the extension folder, so nothing has to be typed in
// after loading the extension:
//
//   config.json     tokens, service URLs, the LLM key, profile facts, defaults
//                   (yours; not in git: `npm run config` makes it from
//                   EmailHelper's .env, or copy config.example.json)
//   knowledge.json  answers to the questions job forms keep asking (in git;
//                   edit freely)
//
// Order: the defaults in api.js, then config.json, then anything saved on the
// Settings page (empty values there never hide config.json).

import { DEFAULTS } from './api.js';

let cache = null;

async function readJson(name) {
  try {
    const r = await fetch(chrome.runtime.getURL(name), { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/** config.json (or config.example.json) and knowledge.json, read once per service-worker life. */
export async function loadFiles() {
  if (cache) return cache;
  const config = (await readJson('config.json')) || null;
  const example = config ? null : await readJson('config.example.json');
  const knowledge = (await readJson('knowledge.json')) || { about: '', answers: [] };
  cache = { config: config || example || {}, hasConfig: !!config, knowledge };
  return cache;
}

const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/**
 * DEFAULTS < saved settings (non-empty only) < config.json. config.json is the
 * source of truth: values saved on the Settings page by older versions never
 * hide what the file says. Pure.
 */
export function mergeSettings(config = {}, stored = {}) {
  const out = { ...DEFAULTS };
  for (const [k, v] of Object.entries(stored || {})) if (k in DEFAULTS && !blank(v)) out[k] = v;
  for (const [k, v] of Object.entries(config || {})) if (!k.startsWith('_') && !blank(v)) out[k] = v;
  out.profile = { ...DEFAULTS.profile };
  for (const src of [stored?.profile, config?.profile]) for (const [k, v] of Object.entries(src || {})) if (!blank(v)) out.profile[k] = v;
  out.typeDefaults = { ...DEFAULTS.typeDefaults, ...(stored?.typeDefaults || {}), ...(config?.typeDefaults || {}) };
  return out;
}

/** The settings every part of the extension uses. */
export async function loadSettings() {
  const { config } = await loadFiles();
  const stored = await chrome.storage.local.get([...Object.keys(DEFAULTS), 'e2eIgnoreConfig']);
  // the end-to-end tests run against mock services: never the real queue from config.json
  if (stored.e2eIgnoreConfig) return mergeSettings({}, stored);
  return mergeSettings(config, stored);
}

/** What is missing for a full run, as short messages (empty = ready). */
export function configProblems(s, hasConfig) {
  const out = [];
  if (!hasConfig) out.push('extension/config.json is missing: run "npm run config" in JobBoardApplier, then reload the extension');
  if (!s.linksToken) out.push('linksToken is empty in config.json (the job-links queue will refuse requests)');
  if (s.useAgent && !s.apiToken) out.push('useAgent is on but apiToken is empty in config.json');
  if (s.useLlm && !s.llmApiKey) out.push('useLlm is on but llmApiKey is empty in config.json');
  if (!s.profile?.phone || !s.profile?.email) out.push('profile.phone / profile.email are empty in config.json (forms that do not pre-fill them stay pending)');
  return out;
}
