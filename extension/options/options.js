import { DEFAULTS, createApi } from '../src/api.js';
import { MODE } from '../src/mode.js';

const $ = (k) => document.getElementById(k);
const form = $('form');

// sections for the other extension are hidden
for (const el of document.querySelectorAll('[data-mode]')) el.hidden = el.dataset.mode !== MODE;
$('heading').textContent = MODE === 'boards' ? 'Job board applier' : 'Career site applier';
document.title = `${$('heading').textContent} settings`;

const stored = { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
for (const k of Object.keys(DEFAULTS)) {
  if (!$(k)) continue;
  if (typeof DEFAULTS[k] === 'boolean') $(k).checked = !!stored[k];
  else $(k).value = Array.isArray(stored[k]) ? stored[k].join(', ') : stored[k];
}

form.onsubmit = async (e) => {
  e.preventDefault();
  const values = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (!$(k)) continue;
    if (typeof DEFAULTS[k] === 'boolean') {
      values[k] = $(k).checked;
      continue;
    }
    const v = $(k).value.trim();
    if (Array.isArray(DEFAULTS[k])) values[k] = v.split(/[,\s]+/).filter(Boolean).map((s) => s.toLowerCase());
    else if (typeof DEFAULTS[k] === 'number') values[k] = v === '' ? DEFAULTS[k] : Number(v);
    else values[k] = v;
  }
  await chrome.storage.local.set(values);
  $('saved').hidden = false;
  setTimeout(() => ($('saved').hidden = true), 1500);
};

const cell = (text, cls) => {
  const td = document.createElement('td');
  td.textContent = text ?? '';
  if (cls) td.className = cls;
  return td;
};
const row = (...cells) => {
  const tr = document.createElement('tr');
  tr.append(...cells);
  return tr;
};
const jobCell = (j) => {
  const td = document.createElement('td');
  td.className = 'wrap';
  const a = document.createElement('a');
  a.href = j.url;
  a.target = '_blank';
  a.textContent = [j.title, j.company].filter(Boolean).join(' · ') || j.url;
  td.append(a);
  return td;
};

async function loadPending() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
  try {
    const r = await createApi(s).list('failed', 1000);
    const pending = (r.links || []).filter((l) => /^pending:/.test(l.status_reason || ''));
    $('pendingCount').textContent = `${pending.length} pending`;
    $('pendingRows').replaceChildren(...pending.map((l) => row(jobCell(l), cell(l.status_reason.replace(/^pending:\s*/, ''), 'wrap'))));
  } catch (e) {
    $('pendingCount').textContent = e.message;
  }
}

/** Pending reasons by kind (questions split by the question), with the sites they happened on. */
function insights(history) {
  const groups = new Map();
  for (const h of history.filter((x) => x.status === 'pending')) {
    let key = h.kind || 'unknown';
    if (key === 'questions') key = `questions: ${(h.detail || '').split(':')[0].slice(0, 80)}`;
    const g = groups.get(key) || { n: 0, sites: new Set() };
    g.n++;
    try {
      g.sites.add(new URL(h.url).hostname);
    } catch {
      /* no URL */
    }
    groups.set(key, g);
  }
  return [...groups.entries()].sort((a, b) => b[1].n - a[1].n);
}

async function loadBank() {
  const { bank = {}, history = [] } = await chrome.storage.local.get(['bank', 'history']);
  $('bank').value = JSON.stringify(bank, null, 2);
  const by = (s) => history.filter((h) => h.status === s).length;
  const tried = history.length - by('skipped');
  $('rate').textContent = history.length
    ? `${by('applied')} applied, ${by('pending')} pending, ${by('skipped')} skipped of ${history.length} jobs` +
      (tried ? ` (${Math.round((100 * by('applied')) / tried)}% of the open postings applied to)` : '')
    : 'No jobs yet.';
  $('insightRows').replaceChildren(...insights(history).map(([k, g]) => row(cell(k, 'wrap'), cell(String(g.n)), cell([...g.sites].slice(0, 6).join(', '), 'wrap'))));
  $('historyRows').replaceChildren(
    ...history
      .slice(-200)
      .reverse()
      .map((h) => row(cell(new Date(h.at).toLocaleString()), jobCell(h), cell(h.status === 'pending' ? `pending: ${h.kind}: ${h.detail || ''}` : `${h.status}${h.detail ? `: ${h.detail}` : ''}`, 'wrap'))),
  );
}

const download = (name, data) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name;
  a.click();
};

$('refresh').onclick = loadPending;
$('retryAll').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: 'retry' });
  $('pendingCount').textContent = r?.state?.message || r?.error || '';
  setTimeout(loadPending, 500);
};
$('saveBank').onclick = async () => {
  try {
    await chrome.storage.local.set({ bank: JSON.parse($('bank').value || '{}') });
    $('bankSaved').hidden = false;
    setTimeout(() => ($('bankSaved').hidden = true), 1500);
  } catch (e) {
    alert(`Not valid JSON: ${e.message}`);
  }
};
$('exportLog').onclick = async () => download('guess-log.json', (await chrome.storage.local.get('guessLog')).guessLog || []);
$('exportHistory').onclick = async () => download('history.json', (await chrome.storage.local.get('history')).history || []);

loadPending();
loadBank();

async function loadAccounts() {
  const { accounts = {} } = await chrome.storage.local.get('accounts');
  const rows = Object.entries(accounts).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)));
  $('accountRows').replaceChildren(...rows.map(([host, a]) => row(cell(host), cell(a.email), cell(String(a.state || '').replace(/_/g, ' ')), cell(String(a.at || '').slice(0, 16).replace('T', ' ')))));
}
if (MODE === 'external') loadAccounts();
