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

  // Autonomy
  jobBoards: true, // also apply on LinkedIn, Naukri, Glassdoor, Wellfound, Indeed
  acceptConsents: true, // tick privacy / terms / "I confirm the information is accurate" boxes
  acceptWaivers: false, // arbitration and class-action waivers stay pending unless on
  closeTabs: true, // close each job's tab when done
  jobTimeoutSecs: 480, // give a job up (pending) after this long (the agent's LLM can take minutes on long forms)
  pauseBetweenJobsSecs: 10,

  // Facts the applier never guesses: empty = such questions stay pending
  authorizedCountries: 'India', // where the person may work; remote jobs count as India (they work from there)
  needsSponsorship: 'no', // 'yes' | 'no' | ''
  criminalRecord: 'no', // 'yes' | 'no' | ''

  // Answers it uses instead of guessing
  fullName: '', // fallback when the agent has no name
  expectedSalary: '', // a fixed answer, e.g. "35 LPA"; empty = the defaults by currency below
  salaryUsdYear: 100000, // expected pay when the form asks in dollars, per year
  salaryUsdHour: 55, // … per hour
  salaryInrLakh: 55, // … in rupees, lakh per annum
  currentSalary: '55 LPA', // current CTC; "55 LPA" is shaped like expected pay (55 / 5500000 / a lakh range)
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
  const fullName = v('p_name') || settings.fullName || [v('p_first'), v('p_last')].filter(Boolean).join(' ');
  return {
    fullName,
    first: v('p_first') || fullName.split(' ')[0] || '',
    last: v('p_last') || fullName.split(' ').slice(1).join(' '),
    email: v('p_email'),
    phone: v('p_phone'),
    years: Number.isFinite(years) && years > 0 ? years : null,
    location: v('p_location'),
    linkedin: v('p_linkedin'),
    website: v('p_website'),
  };
}
