// Clients for the local services. `fetchImpl` is injectable for tests.

export const DEFAULTS = {
  agentUrl: 'http://127.0.0.1:7800',
  knowledgeUrl: 'http://127.0.0.1:7820',
  linksUrl: 'http://127.0.0.1:7810',
  apiToken: '', // EH_API_TOKEN: the agent (and the knowledge service unless knowledgeToken is set)
  knowledgeToken: '', // the knowledge service's token; empty = apiToken
  linksToken: '', // JOB_LINKS_TOKEN
  person: '', // claim only this person's jobs; empty = any
  platforms: [], // claim only these platforms; empty = any
  maxAgeHours: 0, // claim jobs of any age (0 = no limit)

  // An OpenAI-compatible LLM for questions the agent, the knowledge base and the
  // rules cannot answer (Groq by default; xAI Grok: https://api.x.ai/v1 + grok-* model)
  llmBaseUrl: 'https://api.groq.com/openai/v1',
  llmModel: 'openai/gpt-oss-20b',
  llmApiKey: '',
  llmReasoningEffort: 'low', // sent to reasoning models; '' = not sent
  // Off: answers come from config.json, knowledge.json and defaults by field type only (no AI)
  useAgent: false, // ask the EmailHelper agent (its LLM) open questions and the profile
  useLlm: false, // ask the LLM above what nothing else answers
  // Facts about you (config.json "profile")
  profile: {
    fullName: '', first: '', last: '', email: '', phone: '', location: '', years: 0, linkedin: '', website: '', summary: '',
    currentCompany: '', currentTitle: '', lastWorkingDay: '', university: '', education: '', skills: '', gender: '',
  },
  // Answers by data type when nothing else answers: short text, whole numbers, decimals; dates get today, yes/no "Yes"
  typeDefaults: { text: 'Python', integer: 1, decimal: 1 },

  // Autonomy
  jobBoards: true, // also apply on LinkedIn, Naukri, Glassdoor, Wellfound, Indeed
  acceptConsents: true, // tick privacy / terms / "I confirm the information is accurate" boxes
  acceptWaivers: false, // arbitration and class-action waivers stay pending unless on
  closeTabs: true, // close each job's tab when done
  jobTimeoutSecs: 120, // give a job up (pending) after this long and go on with the next one
  pauseBetweenJobsSecs: 5,

  // Facts the applier never guesses: empty = such questions stay pending
  authorizedCountries: 'India', // where the person may work; remote jobs count as India (they work from there)
  needsSponsorship: 'no', // 'yes' | 'no' | ''
  criminalRecord: 'no', // 'yes' | 'no' | ''

  // Answers it uses instead of guessing
  fullName: '', // fallback when the agent has no name
  expectedSalary: '', // a fixed answer, e.g. "35 LPA"; empty = the defaults by currency below
  salaryUsdYear: 100000, // expected pay when the form asks in dollars, per year
  salaryUsdHour: 55, // … per hour
  salaryInrLakh: 55, // … in rupees, lakh per annum (used when expectedSalaryInr is 0)
  currentSalary: '55 LPA', // current CTC as text (used when currentSalaryInr is 0)
  // Whole amounts per year; questions in lakhs, crores, thousands, per month or per hour get converted values
  currentSalaryInr: 0, // e.g. 5500000
  expectedSalaryInr: 0, // e.g. 6500000
  currentSalaryUsd: 0, // 0 = currentSalaryInr / usdInr
  usdInr: 88, // rupees per dollar
  noticePeriod: '0 days', // e.g. "30 days"
  willingToRelocate: 'yes',
  skillYears: 3, // years claimed for a skill when only the total is known
  fallbackText: "I'd be glad to discuss this in more detail during the interview process.",

  // Career-site extension: accounts on employer sites
  defaultPassword: '', // used to sign up / sign in on employer sites; empty = such jobs stay pending

  // Job-board extension: searching the portals
  keywords: '', // e.g. "Rust engineer, data engineer"
  searchLocation: '', // empty = each portal's default (Worldwide / Remote)
  boards: ['linkedin', 'indeed', 'glassdoor', 'wellfound', 'jobgether', 'remotelyjobs', 'remotejobsglobal', 'arc', 'hn', 'remoteok', 'remotive', 'himalayas', 'weworkremotely', 'yc'],
  harvestEveryHours: 6, // search again after this long
  harvestMaxPerSearch: 75, // jobs taken per board and keyword
  dailyCap: 40, // applications per portal per day (0 = no cap)
};

/** Fields per answers request: each may need an LLM call, so keep requests short. */
export const ANSWER_BATCH = 3;
/** Answers requests in flight at once. */
export const ANSWER_PARALLEL = 3;
/** Time allowed for one answers request. */
export const ANSWER_TIMEOUT_MS = 75_000;

export class ApiError extends Error {
  constructor(service, status, message) {
    super(`${service}: ${message}`);
    this.service = service;
    this.status = status;
  }
}

export function createApi(settings, fetchImpl = fetch, timeoutMs = 90_000) {
  const call = async (service, base, header, token, path, { method = 'GET', body, raw = false, timeout = timeoutMs } = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetchImpl(base.replace(/\/+$/, '') + path, {
        method,
        headers: { [header]: token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ApiError(service, 0, e.name === 'AbortError' ? 'timed out' : `not reachable at ${base}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        msg = j?.error?.message || j?.message || j?.error || msg;
      } catch {
        /* not JSON */
      }
      throw new ApiError(service, res.status, typeof msg === 'string' ? msg : JSON.stringify(msg));
    }
    if (raw) return res;
    return res.status === 204 ? null : res.json();
  };
  const links = (path, opts) => call('job-links', settings.linksUrl, 'x-joblinks-token', settings.linksToken, path, opts);
  const knowledge = (path, opts) =>
    call('knowledge', settings.knowledgeUrl, 'x-knowledge-token', settings.knowledgeToken || settings.apiToken, path, opts);
  const agent = (path, opts) => call('agent', settings.agentUrl, 'x-emailhelper-token', settings.apiToken, path, opts);

  return {
    /** Next queued job for this browser, or null when the queue is empty. `platforms` null = any. */
    async claim(client, platforms = settings.platforms, leaseSecs = 1800) {
      const body = { client, limit: 1, lease_secs: leaseSecs, max_age_hours: Number(settings.maxAgeHours) || 0 };
      if (settings.person) body.person = settings.person;
      if (platforms?.length) body.platforms = platforms;
      const r = await links('/v1/links/claim', { method: 'POST', body });
      return r.links?.[0] ?? null;
    },
    result: (id, client, status, reason) =>
      links(`/v1/links/${encodeURIComponent(id)}/result`, { method: 'POST', body: { status, reason: reason || null, client } }),
    stats: () => links('/v1/stats'),
    /** Add links to the queue (duplicates are merged by the service). */
    upsert: (items) => links('/v1/links', { method: 'POST', body: { links: items } }),
    /** Links by status (newest first). */
    list: (status, limit = 500) => links(`/v1/links?status=${encodeURIComponent(status)}&limit=${limit}`),
    /** Record an outcome without a claim (the page run). */
    setStatus: (id, status, reason) => links(`/v1/links/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status, status_reason: reason || null } }),
    /** Put a job back in the queue. */
    requeue: (id, reason) => links(`/v1/links/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status: 'new', status_reason: reason || 'retry' } }),
    /**
     * Answers for a form's fields, from the agent (profile, memory, RAG + LLM),
     * a few fields per request and `parallel` requests at a time, so no request
     * outlives the service worker and one slow question does not hold up the rest.
     * `onProgress(answered, total)` after each request.
     */
    async answers(person, job, fields, { batch = ANSWER_BATCH, parallel = ANSWER_PARALLEL, onProgress } = {}) {
      let who = person || null;
      const answers = [];
      const failed = [];
      let doneFields = 0;
      let fatal = null;
      const ask = async (part) => {
        const r = await agent('/api/v1/apply/answers', { method: 'POST', body: { person: who, job, fields: part }, timeout: ANSWER_TIMEOUT_MS });
        who = r.person ?? who;
        answers.push(...(r.answers || []));
      };
      const parts = [];
      for (let i = 0; i < fields.length; i += batch) parts.push(fields.slice(i, i + batch));
      const one = async (part) => {
        try {
          await ask(part);
        } catch (e) {
          if (e.status === 401 || e.status === 404) {
            fatal = e; // wrong token or unknown person: every request fails
            return;
          }
          // one slow or failing question must not cost the others: ask them one by one
          if (part.length === 1) failed.push(part[0].id);
          else
            for (const f of part) {
              if (fatal) return;
              try {
                await ask([f]);
              } catch (e2) {
                if (e2.status === 401 || e2.status === 404) fatal = e2;
                failed.push(f.id);
              }
            }
        }
        doneFields += part.length;
        onProgress?.(doneFields, fields.length);
      };
      // A small pool: `parallel` requests in flight until every part is asked.
      let next = 0;
      const worker = async () => {
        while (next < parts.length && !fatal) await one(parts[next++]);
      };
      await Promise.all(Array.from({ length: Math.min(parallel, parts.length) }, worker));
      if (fatal) throw fatal;
      return { person: who, answers, failed };
    },
    /** Feedback events (fill_failed, blocked, submit_failed, error, applied, skipped). */
    events: (events) => agent('/api/v1/apply/events', { method: 'POST', body: { events } }),
    /** The resume the knowledge service picks for these skills, with its bytes. */
    async resume(person, skills) {
      const pick = await knowledge(`/v1/people/${encodeURIComponent(person)}/resume`, {
        method: 'POST',
        body: { skills: skills || [], purpose: 'job_seeking' },
      });
      const path = `/v1/people/${encodeURIComponent(person)}/resumes/${encodeURIComponent(pick.file)}`;
      const res = await knowledge(path, { raw: true });
      return {
        file: pick.file,
        stack: pick.stack,
        type: res.headers.get('content-type') || 'application/octet-stream',
        bytes: new Uint8Array(await res.arrayBuffer()),
      };
    },
  };
}

/** Questions asked once per run to learn the facts the resolver needs (name, years, location, links). */
export const PROFILE_FIELDS = [
  { id: 'p_name', label: 'Full name', type: 'text', required: true, options: [] },
  { id: 'p_first', label: 'First name', type: 'text', required: true, options: [] },
  { id: 'p_last', label: 'Last name', type: 'text', required: true, options: [] },
  { id: 'p_email', label: 'Email', type: 'email', required: true, options: [] },
  { id: 'p_phone', label: 'Phone', type: 'tel', required: true, options: [] },
  { id: 'p_years', label: 'Total years of professional experience', type: 'number', required: true, options: [] },
  { id: 'p_location', label: 'Current location (city)', type: 'text', required: true, options: [] },
  { id: 'p_linkedin', label: 'LinkedIn profile URL', type: 'url', required: false, options: [] },
  { id: 'p_website', label: 'Portfolio or personal website URL', type: 'url', required: false, options: [] },
];

/** The facts from the agent's answers to PROFILE_FIELDS. */
export function profileFrom(answers, settings = {}) {
  const v = (id) => {
    const a = answers.find((x) => x.id === id && x.kind === 'value');
    return a && a.value !== null && a.value !== undefined ? String(a.value).trim() : '';
  };
  const years = Number((v('p_years').match(/\d+(\.\d+)?/) || [])[0]);
  const p = settings.profile || {};
  const fullName = v('p_name') || settings.fullName || p.fullName || [v('p_first') || p.first, v('p_last') || p.last].filter(Boolean).join(' ');
  const pYears = Number(p.years);
  return {
    fullName,
    first: v('p_first') || p.first || fullName.split(' ')[0] || '',
    last: v('p_last') || p.last || fullName.split(' ').slice(1).join(' '),
    email: v('p_email') || p.email || '',
    phone: v('p_phone') || p.phone || '',
    years: Number.isFinite(years) && years > 0 ? years : pYears > 0 ? pYears : null,
    location: v('p_location') || p.location || '',
    linkedin: v('p_linkedin') || p.linkedin || '',
    website: v('p_website') || p.website || '',
  };
}

/**
 * Answers from an OpenAI-compatible LLM (Groq, xAI Grok, OpenAI) for the
 * questions nothing else could answer. Returns agent-shaped answers
 * [{ id, kind: 'value', value }] (empty when no key is set or the call fails).
 * `facts`: { profile, about, known: [{ q, a }], settings, job }.
 */
export async function llmAnswers(settings, facts, fields, fetchImpl = fetch, timeoutMs = 45_000) {
  if (!settings.llmApiKey || !fields.length) return [];
  const s = facts.settings || settings;
  const p = facts.profile || {};
  const lines = [
    `Name: ${p.fullName || ''}`,
    p.location && `Location: ${p.location}`,
    p.years && `Total years of experience: ${p.years}`,
    p.email && `Email: ${p.email}`,
    p.phone && `Phone: ${p.phone}`,
    p.linkedin && `LinkedIn: ${p.linkedin}`,
    s.authorizedCountries && `Authorized to work in: ${s.authorizedCountries} (no other country)`,
    s.needsSponsorship && `Needs visa sponsorship: ${s.needsSponsorship}`,
    s.noticePeriod && `Notice period: ${s.noticePeriod}`,
    s.currentSalary && `Current salary: ${s.currentSalary}`,
    s.expectedSalary && `Expected salary: ${s.expectedSalary}`,
    s.willingToRelocate && `Willing to relocate: ${s.willingToRelocate}`,
  ].filter(Boolean);
  const known = (facts.known || []).slice(0, 60).map((k) => `- ${k.q}: ${k.a}`);
  const job = facts.job || {};
  const prompt = [
    'You fill in a job application for the candidate below. Answer every question as the candidate, truthfully from the facts given;',
    'where the facts do not say, give the most plausible answer for this candidate that keeps the application moving (never "N/A" for a required question).',
    'For a question with options, the value must be exactly one of the options (several, as an array, only when the type is checkbox).',
    'Numbers: digits only. Yes/no questions without options: "Yes" or "No". Text: short, first person, specific; at most 3 sentences unless the type is textarea.',
    '',
    'CANDIDATE',
    ...lines,
    facts.about ? `About: ${String(facts.about).slice(0, 3000)}` : '',
    known.length ? 'Answers given before:' : '',
    ...known,
    '',
    'JOB',
    `Title: ${job.title || ''}`,
    job.company ? `Company: ${job.company}` : '',
    job.location ? `Location: ${job.location}` : '',
    job.description ? `Description: ${String(job.description).slice(0, 2500)}` : '',
    '',
    'QUESTIONS (JSON)',
    JSON.stringify(fields.map((f) => ({ id: f.id, question: f.label, type: f.type, required: !!f.required, options: f.options?.length ? f.options : undefined }))),
    '',
    'Reply with JSON only: {"answers":[{"id":"<id>","value":<answer>}]} with one entry per question.',
  ]
    .filter((x) => x !== '')
    .join('\n');
  const body = {
    model: settings.llmModel,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.2,
    response_format: { type: 'json_object' },
  };
  if (settings.llmReasoningEffort) body.reasoning_effort = settings.llmReasoningEffort;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res = await fetchImpl(`${String(settings.llmBaseUrl).replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${settings.llmApiKey}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (res.status === 400 && (body.reasoning_effort || body.response_format)) {
      // a model that takes neither option: plain request
      delete body.reasoning_effort;
      delete body.response_format;
      res = await fetchImpl(`${String(settings.llmBaseUrl).replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${settings.llmApiKey}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    }
    if (!res.ok) throw new ApiError('llm', res.status, `HTTP ${res.status}`);
    const j = await res.json();
    const text = j?.choices?.[0]?.message?.content || '';
    const json = JSON.parse((text.match(/\{[\s\S]*\}/) || ['{}'])[0]);
    const ids = new Set(fields.map((f) => f.id));
    return (json.answers || [])
      .filter((a) => a && ids.has(a.id) && a.value !== null && a.value !== undefined && a.value !== '')
      .map((a) => ({ id: a.id, kind: 'value', value: a.value, source: 'llm' }));
  } finally {
    clearTimeout(timer);
  }
}
