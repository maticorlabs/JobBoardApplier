// Where the job-board extension searches for jobs. Pure (no chrome.*).
//
// kind 'page': the portal's search page is opened in the person's signed-in
// browser and the job links on it are collected (src/page/harvest.js).
// kind 'feed': a public JSON feed is fetched (no tab, no sign-in).
// `link`: RegExp source matching a job link; group 1 = the job id.
// `job(m, href)`: the canonical job URL put in the queue.

const q = (s) => encodeURIComponent(String(s || '').trim());

export const BOARDS = {
  linkedin: {
    label: 'LinkedIn',
    kind: 'page',
    // Easy Apply only, posted in the last 24 hours, newest first
    search: (k, loc) => `https://www.linkedin.com/jobs/search/?keywords=${q(k)}&location=${q(loc || 'Worldwide')}&f_AL=true&f_TPR=r86400&sortBy=DD`,
    page: (url, i) => `${url}&start=${i * 25}`,
    link: 'linkedin\\.com/jobs/view/(?:[^/?#]*-)?(\\d{6,})',
    job: (m) => `https://www.linkedin.com/jobs/view/${m[1]}/`,
    pages: 3,
  },
  indeed: {
    label: 'Indeed',
    kind: 'page',
    // "Easily apply" (Indeed Apply), last 24 hours
    search: (k, loc) => `https://www.indeed.com/jobs?q=${q(k)}&l=${q(loc || 'Remote')}&fromage=1&sc=0kf%3Aattr%28DSQF7%29%3B`,
    page: (url, i) => `${url}&start=${i * 10}`,
    link: '[?&](?:jk|vjk)=([0-9a-f]{16})',
    job: (m) => `https://www.indeed.com/viewjob?jk=${m[1]}`,
    pages: 3,
  },
  glassdoor: {
    label: 'Glassdoor',
    kind: 'page',
    // Easy Apply, last day
    search: (k, loc) => `https://www.glassdoor.com/Job/jobs.htm?sc.keyword=${q(k)}${loc ? `&locKeyword=${q(loc)}` : ''}&fromAge=1&applicationType=1`,
    page: null,
    link: 'glassdoor\\.[a-z.]+/(?:job-listing|partner/jobListing\\.htm)[^#]*?[?&](?:jl|jobListingId)=(\\d+)',
    job: (m, href) => href.split('#')[0],
    pages: 1,
  },
  wellfound: {
    label: 'Wellfound',
    kind: 'page',
    search: (k) => `https://wellfound.com/role/r/${q(String(k).toLowerCase().replace(/\s+/g, '-'))}`,
    page: null,
    link: 'wellfound\\.com/jobs/(\\d+)',
    job: (m) => `https://wellfound.com/jobs/${m[1]}`,
    pages: 1,
  },
  naukri: {
    label: 'Naukri',
    kind: 'page',
    search: (k, loc) => `https://www.naukri.com/${String(k).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-')}-jobs${loc ? `-in-${String(loc).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-')}` : ''}?jobAge=1`,
    page: null,
    link: 'naukri\\.com/job-listings-[^?#]*?-(\\d{8,})',
    job: (m, href) => href.split('?')[0],
    pages: 1,
  },
  jobgether: {
    label: 'Jobgether',
    kind: 'page',
    search: (k) => `https://jobgether.com/search-offers?keyword=${q(k)}`,
    page: null,
    link: 'jobgether\\.com/offer/([0-9a-f]{24})',
    job: (m, href) => href.split('?')[0],
    pages: 1,
  },
  remotelyjobs: {
    label: 'remotely.jobs',
    kind: 'page',
    search: (k) => `https://www.remotely.jobs/search?q=${q(k)}`,
    page: null,
    link: 'remotely\\.jobs/show/([A-Za-z0-9_-]+)',
    job: (m, href) => href.split('?')[0],
    pages: 1,
  },
  remotejobsglobal: {
    label: 'Remote Jobs Global',
    kind: 'page',
    // each card links straight to the employer's applicant tracking system
    search: (k) => `https://remotejobsglobal.com/?search=${q(k)}`,
    page: null,
    link: 'https?://[^/]*(?:greenhouse\\.io|lever\\.co|ashbyhq\\.com|workable\\.com|myworkdayjobs\\.com|myworkdaysite\\.com|smartrecruiters\\.com|bamboohr\\.com|recruitee\\.com|teamtailor\\.com|personio\\.[a-z]+|breezy\\.hr|jobvite\\.com|icims\\.com|rippling\\.com|dover\\.com|pinpointhq\\.com|jazzhr\\.com|applytojob\\.com)/[^\\s"\'#]+',
    job: (m, href) => href,
    pages: 1,
  },
  arc: {
    label: 'arc.dev',
    kind: 'page',
    search: (k) => `https://arc.dev/remote-jobs?search=${q(k)}`,
    page: null,
    link: 'arc\\.dev/remote-jobs/j/([a-z0-9-]+)',
    job: (m) => `https://arc.dev/remote-jobs/j/${m[1]}`,
    pages: 1,
  },
  yc: {
    label: 'Y Combinator',
    kind: 'page',
    // no keyword search: the engineering role pages, filtered by the keyword on the card
    search: () => 'https://www.ycombinator.com/jobs/role/software-engineer',
    page: null,
    link: 'ycombinator\\.com/companies/[^/]+/jobs/([A-Za-z0-9-]+)',
    job: (m, href) => href.split('?')[0],
    pages: 1,
    filter: true,
  },
  // feeds for searching; `link` / `job` for the panel on their own pages
  remoteok: { label: 'RemoteOK', kind: 'feed', fetch: (k, s, cache) => remoteok(k, cache), link: 'remoteok\\.(?:com|io)/remote-jobs/(?:[a-z0-9-]+-)?(\\d{5,})', job: (m, href) => href.split('?')[0] },
  remotive: { label: 'Remotive', kind: 'feed', fetch: (k, s, cache) => remotive(k, cache), link: 'remotive\\.(?:com|io)/remote-jobs/[a-z0-9-]+/[a-z0-9-]+-(\\d+)', job: (m, href) => href.split('?')[0] },
  himalayas: { label: 'Himalayas', kind: 'feed', fetch: (k) => himalayas(k), link: 'himalayas\\.app/companies/[^/]+/jobs/([^/?#]+)', job: (m, href) => href.split('?')[0] },
  weworkremotely: { label: 'We Work Remotely', kind: 'feed', fetch: (k, s, cache) => wwr(k, cache), link: 'weworkremotely\\.com/remote-jobs/(?!search|new)([a-z0-9-]+)', job: (m, href) => href.split('?')[0] },
  hn: { label: 'Hacker News: Who is hiring', kind: 'feed', fetch: (k) => hnHiring(k) },
};

// ---- feeds (public JSON / RSS; the job pages are opened later in the browser) ----

const words = (k) => String(k).toLowerCase().split(/\s+/).filter((w) => w.length > 1);
/** Every word of the keyword appears in the text. */
export const matches = (k, text) => words(k).every((w) => String(text || '').toLowerCase().includes(w));
const item = (url, k, board, extra = {}) => ({ url, source: 'research', source_detail: `search ${board}: ${k}`.slice(0, 200), skills: [], ...extra });
const getJson = async (url) => {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).hostname}`);
  return r.json();
};
const once = (cache, key, load) => (cache[key] ??= load());

async function remoteok(k, cache = {}) {
  // one fetch per search run (their API asks for few requests); the first entry is a legal notice
  const all = await once(cache, 'remoteok', () => getJson('https://remoteok.com/api'));
  return all
    .filter((j) => j && j.position && matches(k, `${j.position} ${(j.tags || []).join(' ')}`))
    .map((j) => item(j.url, k, 'remoteok', { title: j.position, company: j.company, location: j.location || undefined, remote: 'remote', skills: (j.tags || []).slice(0, 20), posted_at: j.date || undefined }));
}

async function remotive(k, cache = {}) {
  // their terms: at most a few fetches a day, so one fetch per run, filtered here
  const all = await once(cache, 'remotive', () => getJson('https://remotive.com/api/remote-jobs?limit=500'));
  return (all.jobs || [])
    .filter((j) => matches(k, `${j.title} ${(j.tags || []).join(' ')}`))
    .map((j) => item(j.url, k, 'remotive', { title: j.title, company: j.company_name, location: j.candidate_required_location || undefined, remote: 'remote', salary: j.salary || undefined, posted_at: j.publication_date ? new Date(j.publication_date).toISOString() : undefined }));
}

async function himalayas(k) {
  const r = await getJson(`https://himalayas.app/jobs/api/search?q=${q(k)}&sort=recent`);
  return (r.jobs || []).map((j) =>
    item(String(j.applicationLink || '').split('?')[0] || `https://himalayas.app/jobs/${j.guid}`, k, 'himalayas', {
      title: j.title,
      company: j.companyName,
      location: (j.locationRestrictions || []).join(', ') || undefined,
      remote: 'remote',
      posted_at: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : undefined,
    }),
  );
}

async function wwr(k, cache = {}) {
  const xml = await once(cache, 'wwr', async () => {
    const r = await fetch('https://weworkremotely.com/remote-jobs.rss');
    if (!r.ok) throw new Error(`HTTP ${r.status} from weworkremotely.com`);
    return r.text();
  });
  const tag = (block, name) => (new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`).exec(block) || [])[1]?.trim();
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = tag(m[1], 'title') || '';
    if (!matches(k, title)) continue;
    const [company, ...rest] = title.split(':');
    out.push(item(tag(m[1], 'link'), k, 'weworkremotely', { title: rest.join(':').trim() || title, company: rest.length ? company.trim() : undefined, remote: 'remote', location: tag(m[1], 'region') || undefined, posted_at: tag(m[1], 'pubDate') ? new Date(tag(m[1], 'pubDate')).toISOString() : undefined }));
  }
  return out;
}

const ATS_RE = new RegExp('https?://[^/]*(?:greenhouse\\.io|lever\\.co|ashbyhq\\.com|workable\\.com|myworkdayjobs\\.com|myworkdaysite\\.com|smartrecruiters\\.com|bamboohr\\.com|recruitee\\.com|teamtailor\\.com|personio\\.[a-z]+|breezy\\.hr|jobvite\\.com|icims\\.com|rippling\\.com|dover\\.com|pinpointhq\\.com|jazzhr\\.com|applytojob\\.com)/');
const CAREERS_RE = /https?:\/\/[^\s"'<>]*(?:\/careers?\b|\/jobs?\/|\/positions?\/|\/openings?\/|\/apply\b)[^\s"'<>]*/i;

/** The latest "Ask HN: Who is hiring?" thread: posts matching the keyword with a link to the job. */
async function hnHiring(k) {
  const s = await getJson('https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&query=who%20is%20hiring');
  const story = (s.hits || []).find((h) => /^Ask HN: Who is hiring\?/i.test(h.title || ''));
  if (!story) return [];
  const id = story.objectID;
  const r = await getJson(`https://hn.algolia.com/api/v1/search?tags=comment,story_${id}&query=${q(k)}&hitsPerPage=100`);
  const out = [];
  for (const h of r.hits || []) {
    if (String(h.parent_id) !== String(id)) continue; // top-level posts only
    const html = String(h.comment_text || '').replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    const url = hrefs.find((u) => ATS_RE.test(u)) || hrefs.find((u) => CAREERS_RE.test(u));
    if (!url) continue; // e-mail-only posts are left out
    const first = html.split(/<p>/)[0].replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
    const parts = first.split('|').map((x) => x.trim());
    out.push(item(url, k, 'hn', { title: (parts[1] || first).slice(0, 200), company: parts[0]?.slice(0, 120) || undefined, description: first.slice(0, 1000), posted_at: h.created_at }));
  }
  return out;
}

const HOSTS = [
  [/(^|\.)linkedin\.com$/, 'linkedin'],
  [/(^|\.)naukri\.com$/, 'naukri'],
  [/(^|\.)glassdoor\.[a-z.]+$/, 'glassdoor'],
  [/(^|\.)indeed\.[a-z.]+$/, 'indeed'],
  [/(^|\.)wellfound\.com$/, 'wellfound'],
  [/(^|\.)jobgether\.com$/, 'jobgether'],
  [/(^|\.)remotely\.jobs$/, 'remotelyjobs'],
  [/(^|\.)remotejobsglobal\.com$/, 'remotejobsglobal'],
  [/(^|\.)arc\.dev$/, 'arc'],
  [/(^|\.)ycombinator\.com$/, 'yc'],
  [/(^|\.)himalayas\.app$/, 'himalayas'],
  [/(^|\.)remoteok\.(com|io)$/, 'remoteok'],
  [/(^|\.)remotive\.(com|io)$/, 'remotive'],
  [/(^|\.)weworkremotely\.com$/, 'weworkremotely'],
];

/** The board a page belongs to (its name in BOARDS), or null. */
export function boardForUrl(url) {
  let h = '';
  try {
    h = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return (HOSTS.find(([re]) => re.test(h)) || [])[1] || null;
}

/** The next page of a portal's result list by URL (LinkedIn, Indeed), or null: then the page's own "Next". */
export function nextListUrl(name, url) {
  const step = { linkedin: 25, indeed: 10 }[name];
  if (!step) return null;
  try {
    const u = new URL(url);
    if (name === 'linkedin' && !/^\/jobs\/(search|collections)/.test(u.pathname)) return null;
    if (name === 'indeed' && !/^\/(jobs|q-)/.test(u.pathname)) return null;
    u.searchParams.set('start', String(Number(u.searchParams.get('start') || 0) + step));
    return u.href;
  } catch {
    return null;
  }
}

/** Boards offered in Settings, in display order. */
export const BOARD_NAMES = Object.keys(BOARDS);

/** Queue items from collected links: { url, title, source, source_detail }. Duplicates by id dropped. */
export function itemsFrom(board, name, keyword, jobs) {
  const re = new RegExp(board.link);
  const out = new Map();
  for (const j of jobs) {
    const m = re.exec(j.href);
    if (!m) continue;
    if (board.filter && !matches(keyword, `${j.title} ${j.text}`)) continue; // boards without keyword search
    const url = board.job(m, j.href);
    if (!out.has(url)) out.set(url, { url, title: j.title || undefined, source: 'research', source_detail: `search ${name}: ${keyword}`.slice(0, 200), skills: [] });
  }
  return [...out.values()];
}

/** Keywords from Settings ("a, b; c" or one per line). */
export const keywordList = (s) =>
  String(s || '')
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
