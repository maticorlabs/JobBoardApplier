// Mock services for the end-to-end run: job-links, the agent's apply API and
// the knowledge service's resume API, plus the mock application sites in
// ./sites and their form endpoints.
//
//   node e2e/server.mjs [--port 18930]     # serve only (look at the sites)
//
// Every site posts to /submit/<site>; RULES says what it requires and how it
// validates. Submissions are kept and checked by run.mjs.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS } from './scenarios.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITES = path.join(ROOT, 'sites');
export const TOKEN = 'e2e-links-token-0123456789';
export const API_TOKEN = 'e2e-api-token-0123456789';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.pdf': 'application/pdf', '.json': 'application/json' };

// ---- the fake person (example data only) ----
export const PROFILE = {
  first: 'Asha',
  last: 'Rao',
  email: 'asha.rao@example.com',
  phone: '+91 98765 43210',
  linkedin: 'https://www.linkedin.com/in/asha-rao-example',
  location: 'Bengaluru, Karnataka, India',
  city: 'Bengaluru',
  company: 'Acme Analytics',
  title: 'Senior Software Engineer',
  years: 8,
};

// ---- mock agent: the same split as the real one (profile, then LLM-ish, legal/sensitive → ask) ----
const has = (l, words) => words.some((w) => l.includes(w));
const LEGAL = ['arbitrat', 'waive', 'waiver', 'class action', 'ai policy', 'use of ai', 'ai-generated', 'without ai', 'ai tools', 'i confirm', 'i certify', 'i attest', 'i have read', 'i hereby'];
const SENSITIVE = ['salary', 'ctc', 'compensation', 'criminal', 'convicted', 'felony', 'background check', 'drug', 'visa', 'sponsor', 'authorized to work', 'authorised to work', 'social security', 'ssn', 'aadhaar', 'pan number', 'passport', 'date of birth', 'bank', 'medical', 'disability', 'signature', 'password'];

function agentAnswer(f) {
  const l = String(f.label || '').toLowerCase();
  const ask = (reason) => (f.required ? { id: f.id, kind: 'ask', reason } : { id: f.id, kind: 'skip' });
  const val = (value) => ({ id: f.id, kind: 'value', value });
  const opt = (want) => (f.options || []).find((o) => o.toLowerCase().includes(want.toLowerCase()));
  if (has(l + ' ' + (f.options || []).join(' ').toLowerCase(), LEGAL)) return ask('legal agreement or employer AI-use policy: your own decision');
  if (f.type === 'file') return /cover/i.test(l) ? { id: f.id, kind: 'skip' } : { id: f.id, kind: 'resume' };
  if (/first ?name|given name/.test(l)) return val(PROFILE.first);
  if (/last ?name|surname|family name/.test(l)) return val(PROFILE.last);
  if (/^(full )?name$|^your name|full name|legal name$/.test(l)) return val(`${PROFILE.first} ${PROFILE.last}`);
  if (/e-?mail/.test(l)) return f.options?.length ? val(opt('asha') || f.options[0]) : val(PROFILE.email);
  if (/country code/.test(l)) return val(opt('india') || opt('+91') || 'India (+91)');
  if (/phone|mobile/.test(l)) return val(PROFILE.phone);
  if (/linkedin/.test(l)) return val(PROFILE.linkedin);
  if (/current (company|employer)/.test(l)) return val(PROFILE.company);
  if (/current (job )?title|current role|designation/.test(l)) return val(PROFILE.title);
  if (/^(city|location|current location)|where are you (based|located)|current location/.test(l)) return val(f.type === 'combobox' || f.options?.length ? PROFILE.city : PROFILE.location);
  if (/total years|years of professional experience|total experience/.test(l)) return val(String(PROFILE.years));
  if (/cover letter/.test(l)) return val(`Dear hiring team,\nI am excited to apply. I have ${PROFILE.years} years of experience building data platforms.\nBest regards,\n${PROFILE.first} ${PROFILE.last}`);
  if (has(l, SENSITIVE)) return ask('sensitive question');
  if (/python/.test(l) && /years/.test(l)) return val('6');
  if (/why|tell us|describe|motivat|interest(ed)? in|about yourself|summary/.test(l)) return val('I enjoy building reliable data products and this role matches my experience with Python, Rust and distributed systems.');
  if (/english/.test(l)) return val(opt('professional') || 'Fluent');
  if (/comfortable|commut/.test(l) && f.options?.length) return val('Yes, I am'); // does not fit "Yes"/"No": tests the fallback
  if (f.type === 'checkbox' && (f.options || []).length <= 1) return ask(`unknown checkbox "${f.label}"`);
  return ask('unknown_question');
}

// ---- mock job-links ----
let links = [];
const submissions = [];
const events = [];
/** Links the extension added to the queue (POST /v1/links): kept apart so the run does not wait on them. */
const upserts = [];

export function reset(only = null, person = 'asha') {
  const now = Date.now();
  links = SCENARIOS.filter((s) => !only || only.includes(s.id)).map((s, i) => ({
    id: `job-${s.id}`,
    url: s.url,
    title: s.title,
    company: s.company,
    location: s.location || 'Bengaluru, India',
    platform: s.platform,
    source: 'email',
    skills: ['python', 'rust'],
    remote: 'unknown',
    person_id: person || 'asha',
    status: 'new',
    status_reason: null,
    claimed_by: null,
    discovered_at: new Date(now + i).toISOString(),
    updated_at: new Date(now + i).toISOString(),
    attempts: 0,
  }));
  submissions.length = 0;
  events.length = 0;
  upserts.length = 0;
}
reset();

export const state = () => ({ links, submissions, events, upserts });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Minimal multipart/form-data parser: field values and uploaded files (name, size). */
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  const fields = {};
  const files = {};
  if (!m) return { fields, files };
  const boundary = '--' + (m[1] || m[2]).trim();
  for (const part of buf.toString('latin1').split(boundary)) {
    const idx = part.indexOf('\r\n\r\n');
    if (idx < 0) continue;
    const head = part.slice(0, idx);
    const body = part.slice(idx + 4).replace(/\r\n$/, '');
    const name = /name="([^"]*)"/i.exec(head)?.[1];
    if (!name) continue;
    const filename = /filename="([^"]*)"/i.exec(head)?.[1];
    if (filename !== undefined) {
      if (filename) files[name] = { name: filename, size: body.length };
      continue;
    }
    const v = Buffer.from(body, 'latin1').toString('utf8');
    fields[name] = name in fields ? [].concat(fields[name], v) : v;
  }
  return { fields, files };
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' });
  res.end(JSON.stringify(body));
};

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (req.method === 'OPTIONS') return json(res, 204, {});

  // ---- job-links ----
  if (p.startsWith('/v1/links') || p === '/v1/stats') {
    if (req.headers['x-joblinks-token'] !== TOKEN) return json(res, 401, { error: 'missing or wrong x-joblinks-token' });
    if (p === '/v1/stats') {
      const by_status = {};
      for (const l of links) by_status[l.status] = (by_status[l.status] || 0) + 1;
      return json(res, 200, { total: links.length, by_status });
    }
    if (p === '/v1/links/claim' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString() || '{}');
      const l = links.find((x) => x.status === 'new' && (!b.platforms || b.platforms.includes(x.platform)));
      if (!l) return json(res, 200, { links: [] });
      Object.assign(l, { status: 'claimed', claimed_by: b.client, attempts: l.attempts + 1, updated_at: new Date().toISOString() });
      return json(res, 200, { links: [l] });
    }
    let m = /^\/v1\/links\/([^/]+)\/result$/.exec(p);
    if (m && req.method === 'POST') {
      const l = links.find((x) => x.id === decodeURIComponent(m[1]));
      if (!l) return json(res, 404, { error: 'link not found' });
      const b = JSON.parse((await readBody(req)).toString());
      Object.assign(l, { status: b.status, status_reason: b.reason, updated_at: new Date().toISOString() });
      return json(res, 200, l);
    }
    m = /^\/v1\/links\/([^/]+)$/.exec(p);
    if (m && req.method === 'PATCH') {
      const l = links.find((x) => x.id === decodeURIComponent(m[1])) || upserts.find((x) => x.id === decodeURIComponent(m[1]));
      if (!l) return json(res, 404, { error: 'link not found' });
      const b = JSON.parse((await readBody(req)).toString());
      Object.assign(l, { status: b.status ?? l.status, status_reason: b.status_reason ?? l.status_reason });
      return json(res, 200, l);
    }
    if (p === '/v1/links' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString() || '{}');
      const items = Array.isArray(b) ? b : b.links || [b];
      let created = 0;
      const results = [];
      for (const [index, it] of items.entries()) {
        if (!it.url) continue;
        let rec = upserts.find((u) => u.url === it.url);
        if (!rec) {
          created++;
          rec = { id: `up-${upserts.length + 1}`, status: 'new', status_reason: null, platform: it.platform || 'linkedin', person_id: 'asha', ...it };
          upserts.push(rec);
        }
        results.push({ index, created: rec.id === `up-${upserts.length}` && created > 0, link: rec });
      }
      return json(res, 200, { created, updated: items.length - created, failed: 0, results });
    }
    if (p === '/v1/links' && req.method === 'GET') {
      const st = url.searchParams.get('status');
      const list = links.filter((l) => !st || l.status === st);
      return json(res, 200, { total: list.length, links: list });
    }
    return json(res, 404, { error: 'no route' });
  }

  // ---- agent ----
  if (p.startsWith('/api/v1/')) {
    if (req.headers['x-emailhelper-token'] !== API_TOKEN) return json(res, 401, { error: 'unauthorized' });
    const b = JSON.parse((await readBody(req)).toString() || '{}');
    if (p === '/api/v1/apply/answers') return json(res, 200, { person: b.person || 'asha', answers: (b.fields || []).map(agentAnswer) });
    if (p === '/api/v1/apply/events') {
      events.push(...(b.events || []));
      return json(res, 200, { stored: (b.events || []).length });
    }
    return json(res, 404, { error: 'no route' });
  }

  // ---- knowledge: resume ----
  if (p.startsWith('/v1/people/')) {
    if (req.method === 'POST' && p.endsWith('/resume')) return json(res, 200, { file: 'Asha_Rao_Resume.pdf', stack: 'python' });
    if (req.method === 'GET' && p.includes('/resumes/')) {
      const pdf = await fs.readFile(path.join(ROOT, 'resume.pdf'));
      res.writeHead(200, { 'content-type': 'application/pdf' });
      return res.end(pdf);
    }
  }

  // ---- mock sites ----
  let m = /^\/submit\/([\w-]+)$/.exec(p);
  if (m && req.method === 'POST') {
    const site = m[1];
    const raw = await readBody(req);
    const ct = req.headers['content-type'] || '';
    const { fields, files } = ct.includes('multipart') ? parseMultipart(raw, ct) : { fields: JSON.parse(raw.toString() || '{}'), files: {} };
    const sc = SCENARIOS.find((s) => s.id === site);
    const errors = {};
    for (const name of sc?.required || []) {
      const v = fields[name] ?? files[name];
      if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) errors[name] = 'This field is required.';
    }
    for (const [name, check] of Object.entries(sc?.validate || {})) {
      const msg = fields[name] !== undefined && check(fields[name]);
      if (msg) errors[name] = msg;
    }
    submissions.push({ site, fields, files, errors, at: Date.now() });
    return json(res, Object.keys(errors).length ? 422 : 200, { ok: !Object.keys(errors).length, errors });
  }
  // a classic HTML form post: 303 to a thank-you page, or back to the form
  m = /^\/post\/([\w-]+)$/.exec(p);
  if (m && req.method === 'POST') {
    const site = m[1];
    const raw = await readBody(req);
    const ct = req.headers['content-type'] || '';
    const { fields, files } = ct.includes('multipart') ? parseMultipart(raw, ct) : { fields: Object.fromEntries(new URLSearchParams(raw.toString())), files: {} };
    const sc = SCENARIOS.find((s) => s.id === site);
    const errors = {};
    for (const name of sc?.required || []) if (!(fields[name] || files[name])) errors[name] = 'required';
    submissions.push({ site, fields, files, errors, at: Date.now() });
    res.writeHead(303, { location: Object.keys(errors).length ? `/sites/${site}.html?error=1` : '/sites/thanks.html' });
    return res.end();
  }
  if (p === '/__state') return json(res, 200, state());
  if (p === '/login' || p.startsWith('/sites/')) {
    const file = p === '/login' ? path.join(SITES, 'login.html') : path.join(SITES, p.slice('/sites/'.length));
    if (!file.startsWith(SITES)) return json(res, 403, {});
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      return res.end(body);
    } catch {
      return json(res, 404, { error: 'no such page' });
    }
  }
  if (p === '/' || p === '/sites') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<h1>Mock application sites</h1><ul>${SCENARIOS.map((s) => `<li><a href="${s.url}">${s.id}</a>: ${s.note}</li>`).join('')}</ul>`);
  }
  return json(res, 404, { error: 'not found' });
}

/** Listen on 127.0.0.1 and on ::1, so both 127.0.0.1 and localhost (another origin) reach it. */
export async function start(port = 18930) {
  const make = () =>
    http.createServer((req, res) =>
      handle(req, res).catch((e) => {
        console.error(e);
        json(res, 500, { error: e.message });
      }),
    );
  const listen = (host) =>
    new Promise((resolve) => {
      const s = make();
      s.once('error', () => resolve(null));
      s.listen(port, host, () => resolve(s));
    });
  return (await Promise.all([listen('127.0.0.1'), listen('::1')])).filter(Boolean);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 18930;
  await start(port);
  console.log(`mock services and sites on http://127.0.0.1:${port}/`);
}
