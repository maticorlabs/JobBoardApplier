# Job Board Applier

A Chrome extension that works the **job portals where you are signed in**
(LinkedIn, Indeed, Glassdoor, Naukri, Wellfound) and the **remote job boards**
(Jobgether, remotely.jobs, Remote Jobs Global, arc.dev, Hacker News "Who is
hiring", RemoteOK, Remotive, Himalayas, We Work Remotely, Y Combinator), on
its own:

1. **Searches.** For each keyword in Settings it opens the portal's search
   page in your browser (LinkedIn with the Easy Apply and last-24-hours
   filters, Indeed "Easily apply", Glassdoor Easy Apply, …) or reads the
   board's public feed, and adds the jobs it finds to your EmailHelper
   **job-links** queue. Again every few hours (Settings).
2. **Applies inside the portal.** LinkedIn Easy Apply, Indeed / Glassdoor
   apply, Naukri apply and its chat questionnaire: your profile and answers
   from `config.json` and `knowledge.json`, defaults by field type, real
   clicks for widgets that ignore scripted events.
3. **Hands off employer links.** A job whose Apply button leads to the
   employer's own site (and every job on a listing site) is not applied on
   here: the employer link goes into the EmailHelper job-links queue (for a
   career-site applier to pick up), and this job is recorded as
   `skipped: external`.

This project stands alone: its only outside dependency is the EmailHelper
API (job-links, and optionally the agent and knowledge service), and it keeps
applying when that API is down.

## Use it on the portal

Open LinkedIn, Naukri, Glassdoor, Indeed, Wellfound, Jobgether or one of the
remote boards, signed in. A panel appears in the **top-right corner** as soon
as the portal loads (drag it by its header; click the header to fold it). On a
page that lists jobs (your recommended jobs, a search, a saved search):

**Apply to [25] jobs** (or *all on the list*) → **Start applying**. It applies
to the jobs on that list one by one (each in a new tab, closed when done),
moves to the next page of the list, and stops at your number or at the end of
the list. The panel shows the job it is on and what it is doing, a progress
bar, applied / pending / sent to employer site / skipped, and the result of
the last job; **Stop** finishes the current job and stops. Jobs already
applied to, or left pending before, are skipped. Each job is recorded in
job-links.

On a page without a job list the panel folds into a small bar and opens again
when you go to a job list (no reload needed).

It never signs in or creates accounts: sign in to the portals yourself, in
the same Chrome.

## How it answers the questions

For each field of an Easy Apply form, in this order:

1. **What the site filled in already** is kept (LinkedIn pre-fills e-mail,
   phone, name, city and answers you gave on earlier applications).
2. **Facts from config.json**: work authorization, sponsorship, notice period,
   salary by currency, relocation, consents.
3. **`extension/knowledge.json`**: your answers to the questions forms keep
   asking (education, English level, immediate joiner…), as regular
   expressions over the question. Edit it freely.
4. **The answer bank**: answers used on earlier jobs (Settings → Answer bank).
5. **A default by the field's data type** (`typeDefaults` in config.json), so
   the form keeps moving: short text gets `text` ("Python"), whole numbers
   `integer` (1), grades and scores `decimal`, ratings 80% of their scale
   ("out of 10" → 8), dates today (in the box's DD/MM/YYYY or MM/DD/YYYY
   format), yes/no questions Yes, lists their first option, open questions
   ("why…", "describe…") `fallbackText`. Identity documents and "written
   without AI" attestations are never made up.

Salaries are kept as whole amounts per year (`currentSalaryInr`,
`expectedSalaryInr`, `salaryUsdYear`, `salaryUsdHour`) and converted to what
the question asks: lakhs (55), crores, thousands, per month, per hour, or
rupees (5500000).

AI answers are **off** (`useAgent: false`, `useLlm: false`). Set either to
`true` to also ask the EmailHelper agent or the LLM (`llmApiKey`) before the
type defaults.

A job that does not finish within `jobTimeoutSecs` (120 s), or whose Submit
keeps showing the same page or a "couldn't submit" notice, is left pending
and the next job starts.

**When EmailHelper is down** (job-links not reachable, slow, or refusing the
token), the panel keeps applying: jobs are not recorded in job-links and
employer links are not queued; the panel says so, the local history
(Settings → History) records every job and decides what was done before, and
job-links is tried again a minute later. A missing resume service only
matters for forms that require a file upload (LinkedIn keeps your saved
resume). Pending jobs and Retry need job-links.

## Install

1. EmailHelper running (`run.cmd`) with `JOB_LINKS_ENABLED=true`.
2. Make the config once (reads the tokens from `../EmailHelper/.env`, never
   prints them):

   ```bash
   npm run config
   ```

   Add an LLM key for open questions with
   `npm run config -- --llm-key <key>` (Groq by default; for xAI Grok also set
   `llmBaseUrl` to `https://api.x.ai/v1` and `llmModel` in
   `extension/config.json`). Fill `profile` in `extension/config.json`
   (phone, e-mail, city, years): it is used when the agent is not reachable.
   `config.json` is not committed.
3. Chrome → `chrome://extensions` → **Developer mode** → **Load unpacked** →
   choose this project's **`extension`** folder. After editing
   `config.json` or `knowledge.json`, press the extension's reload icon.
4. Sign in to LinkedIn (in English) in this Chrome, open a
   **Jobs** search with the Easy Apply filter, or your recommendations, and
   press **Start applying** in the panel.

Settings (the extension's options page) shows whether config.json, the
queue, the agent and the LLM are reachable, the pending jobs (with **Retry
all pending**), what goes wrong most, the answer bank and the history. Its
**Overrides** section is optional; values there win over config.json.
Keyword search across portals (popup) is optional and off until `keywords`
is set.

## Portals and boards

| Name in Settings | How it searches | Where it applies |
|---|---|---|
| `linkedin` | search page, Easy Apply + last 24 h, 3 pages | Easy Apply in LinkedIn; "Apply" on the company site → queued |
| `indeed` | search page, "Easily apply" + last day | Indeed Apply |
| `glassdoor` | search page, Easy Apply + last day | Easy Apply (on indeed.com) |
| `naukri` | search page, last day | Naukri apply / chatbot; "Apply on company site" → queued |
| `wellfound` | role page (`/role/r/<keyword>`) | Wellfound apply |
| `jobgether`, `remotelyjobs`, `arc` | search page | listing: the employer link on the job page → queued |
| `remotejobsglobal` | search page | the cards link straight to the employer's ATS → queued |
| `hn` | Algolia API over the latest "Ask HN: Who is hiring?" | posts with a job link → queued (e-mail-only posts are left out) |
| `remoteok`, `remotive`, `himalayas`, `weworkremotely` | public JSON / RSS feed | listing: opens the job and presses its Apply; the employer page it lands on → queued. Himalayas and We Work Remotely show the link only to signed-in users: sign in there, or those jobs end pending |
| `yc` | the software-engineer role page, filtered by keyword | YC jobs apply through a YC account: pending unless you are signed in |

LinkedIn, Indeed, Glassdoor, Naukri and Wellfound forbid automated applying in
their terms; accounts that apply in bulk can be restricted. The daily cap per
portal (40 by default), the pause between jobs and the "limit reached"
detection reduce, but do not remove, that risk. Remotive asks for few feed
requests a day: it is read once per search run.

## Test

```bash
npm install           # once: Playwright for the end-to-end runs (uses Microsoft Edge)
npm test              # unit tests (tests/)
npm run e2e           # this extension against the mock portals in e2e/
npm run e2e:page      # the panel: "Apply to 2 jobs" on a mock job list
npm run e2e:offline   # the same with job-links down: still applies, records nothing
```

The end-to-end runs use mock services and never read `extension/config.json`,
so they never touch your real queue.

Scenarios: LinkedIn Easy Apply, Naukri form / one-click / chatbot, Indeed,
Glassdoor, LinkedIn job that applies on the company site (the link must be
queued, nothing submitted), a listing site (employer link queued, its
newsletter form untouched), a listing site's sign-in wall, sign-in pages,
"already applied".
