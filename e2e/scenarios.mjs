// One queued job per mock site, with what the run must end with.
//   expect: 'applied' | 'skipped' | 'pending:<kind>'
//   required / validate: the site's server-side rules (server.mjs)
//   check(sub): extra assertions on what was submitted; returns a problem or null

const BASE = 'http://127.0.0.1:18930/sites';
const digits10 = (v) => (/^\d{10}$/.test(String(v)) ? null : 'Enter a valid 10-digit mobile number');
const eq = (sub, name, want) => (String(sub.fields[name] ?? '') === want ? null : `${name} = "${sub.fields[name]}", want "${want}"`);
const file = (sub, name) => (sub.files[name]?.size > 0 ? null : `no file in ${name}`);
const all = (...checks) => checks.find(Boolean) || null;

const GREENHOUSE_REQ = ['first_name', 'last_name', 'email', 'phone', 'resume', 'q_heard', 'q_why', 'q_auth', 'q_visa', 'q_salary', 'veteran', 'privacy'];
const greenhouseCheck = (s) =>
  all(
    eq(s, 'first_name', 'Asha'),
    eq(s, 'email', 'asha.rao@example.com'),
    file(s, 'resume'),
    eq(s, 'q_auth', 'Yes'),
    eq(s, 'q_visa', 'No'),
    eq(s, 'veteran', "I don't wish to answer"),
    s.fields.gender && s.fields.gender !== 'Decline To Self Identify' ? `gender = ${s.fields.gender}` : null,
    eq(s, 'q_linkedin', 'https://www.linkedin.com/in/asha-rao-example'),
  );

export const SCENARIOS = [
  {
    id: 'linkedin-2026',
    note: 'LinkedIn Easy Apply as it is on 7 Nov 2026: 5 pages, pre-filled contact, saved resume kept (no upload), top-choice box left alone, radios labelled only by the text beside them, bare-text errors',
    url: `${BASE}/linkedin-2026.html`,
    title: 'Member of Technical Staff: Platforms Architect',
    company: 'ASTRM Intelligence Labs',
    location: 'Bengaluru, Karnataka, India',
    platform: 'linkedin',
    expect: 'applied',
    required: ['email', 'phone', 'q1', 'q2'],
    check: (s) => all(eq(s, 'q1', 'Yes'), eq(s, 'q2', 'Yes'), eq(s, 'top', 'false'), eq(s, 'resume', '0')),
  },
  {
    id: 'listing',
    note: 'Listing site (Jobgether style): the employer link from the page data is queued; its newsletter form is never filled',
    url: `${BASE}/listing.html`,
    title: 'Senior Backend Engineer',
    company: 'Hooli',
    platform: 'job_board',
    expect: 'skipped',
    queued: /localhost:18930\/sites\/classic\.html\?site=listing-target/,
    noSubmission: true,
  },
  {
    id: 'linkedin',
    note: 'LinkedIn-style Easy Apply modal: 4 steps, search box to ignore, select of e-mails, review page',
    url: `${BASE}/linkedin-job.html`,
    title: 'Lead AI Engineer',
    company: 'Netrolynx AI',
    platform: 'linkedin',
    expect: 'applied',
    check: (s) => all(eq(s, 'email', 'asha.rao@example.com'), eq(s, 'cc', 'India (+91)'), eq(s, 'pyyrs', '6'), eq(s, 'commute', 'Yes'), eq(s, 'english', 'Professional'), s.fields.resume ? null : 'no resume'),
  },
  {
    id: 'naukri',
    note: 'Naukri-style chatbot: one question at a time, contenteditable answers and radio chips',
    url: `${BASE}/naukri-job.html`,
    title: 'Principal Data Engineer',
    company: 'Atlassian',
    platform: 'naukri',
    expect: 'applied',
    check: (s) => all(eq(s, 'location_ok', 'Yes'), eq(s, 'notice', '15 Days or less'), eq(s, 'exp', '8')),
  },
  {
    id: 'indeed',
    note: 'Indeed-style apply: Continue pages, radio with long labels, number, date, review and submit',
    url: `${BASE}/indeed.html`,
    title: 'Data Analyst',
    company: 'Umbrella Analytics',
    platform: 'indeed',
    expect: 'applied',
    check: (s) => all(eq(s, 'fn', 'Asha'), s.fields.start?.match(/^\d{4}-\d{2}-\d{2}$/) ? null : `start = ${s.fields.start}`, s.fields.resume ? null : 'no resume'),
  },
  {
    id: 'glassdoor',
    note: 'Glassdoor job page whose Easy Apply opens the form in a new tab',
    url: `${BASE}/glassdoor-job.html`,
    title: 'Data Analyst',
    company: 'Umbrella Analytics',
    platform: 'glassdoor',
    expect: 'applied',
  },
  {
    id: 'gate',
    note: 'Live failure of 7 Nov (jobicy): "Apply Now" opens a sign-in / free-account wall; never fill its e-mail box or the newsletter form',
    url: `${BASE}/gate.html`,
    title: 'Backend Engineer III',
    company: 'Monzo',
    platform: 'job_board',
    expect: 'pending:account_required',
    noSubmission: true,
  },
  {
    id: 'naukri-oneclick',
    note: 'Naukri one-click apply: pressing Apply is the application, then the page says so',
    url: `${BASE}/naukri-oneclick.html`,
    title: 'Senior Backend Developer',
    company: 'Freshworks',
    platform: 'naukri',
    expect: 'applied',
  },
  {
    id: 'linkedin-external',
    note: 'LinkedIn external Apply: a "leaving LinkedIn" dialog, Continue, then the company form in a new tab',
    url: `${BASE}/linkedin-external.html`,
    title: 'Backend Engineer',
    company: 'Globex',
    platform: 'linkedin',
    expect: 'applied',
    // the job-board extension does not apply on the employer's site: it queues the link for the career-site extension
    boards: { expect: 'skipped', queued: /localhost:18930\/sites\//, noSubmission: true, required: [] },
    required: ['resume', 'name', 'email', 'phone', 'cards[commute]', 'cards[stack]'],
  },
  {
    id: 'glassdoor-signin',
    note: 'Sign-in modal (e-mail first) over a Glassdoor job: pending, the e-mail is never typed into it',
    url: `${BASE}/glassdoor-signin.html`,
    title: 'Platform Engineer',
    company: 'Initech',
    platform: 'glassdoor',
    expect: 'pending:login_required',
    noSubmission: true,
  },
  {
    id: 'already',
    note: 'LinkedIn page that says "Applied 2 days ago"',
    url: `${BASE}/already-applied.html`,
    title: 'AI Engineering Lead',
    company: 'Beni Health',
    platform: 'linkedin',
    expect: 'applied',
    noSubmission: true,
  },
  {
    id: 'login',
    note: 'Sign-in wall (never signs in): pending',
    url: `${BASE}/linkedin-auth.html`,
    title: 'Senior Engineer',
    company: 'Globex',
    platform: 'linkedin',
    expect: 'pending:login_required',
    noSubmission: true,
  },
];
