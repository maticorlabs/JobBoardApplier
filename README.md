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
   apply, Naukri apply and its chat questionnaire, with the same engine as
   the Career Site Applier: your profile, your answers, the agent for open
   questions, the resume the knowledge service picks, real clicks for widgets
   that ignore scripted events.
3. **Hands off employer links.** A job whose Apply button leads to the
   employer's own site (and every job on a listing site) is not applied on
   here: the employer link goes into the queue, where the **Career Site
   Applier** (`../JobApplier`) picks it up, and this job is recorded as
   `skipped: external`.

## Use it on the portal

Open LinkedIn, Naukri, Glassdoor, Indeed, Wellfound, Jobgether or one of the
remote boards, signed in, on any page that lists jobs: your recommended
jobs, a search, a saved search. A panel appears in the bottom-right corner:

**Apply to [25] jobs** (or *no limit*) → **Start applying**. It applies to
the jobs on that list one by one (each in a new tab, closed when done),
moves to the next page of the list, and stops at your number or at the end
of the list. The panel shows applied / sent to employer site / pending /
skipped and the job it is on; **Stop** finishes the current job and stops.
Jobs already applied to, or left pending before, are skipped. Each job is
recorded in job-links like every other.

The popup's **Apply to queued jobs** and **Search now** work the queue and the
keyword search below, without the panel.

It never signs in or creates accounts: sign in to the portals yourself, in
the same Chrome. A portal you are not signed in to is reported ("sign in to
it in this Chrome") and its jobs end `pending: login_required`; sign in and
press **Retry pending**.

## Install

1. EmailHelper running (`run.cmd`) with `JOB_LINKS_ENABLED=true`.
2. Chrome → `chrome://extensions` → **Developer mode** → **Load unpacked** →
   choose this project's **`extension`** folder (the one with
   `manifest.json`). Load `../JobApplier/extension` too.
3. Settings: the **API token** (`EH_API_TOKEN`) and **Job-links token**
   (`JOB_LINKS_TOKEN`), your **keywords** (e.g. `Rust engineer, data
   engineer`), the location (empty = Worldwide / Remote), the portals, and
   the facts and pay answers (the same as the Career Site Applier's).
4. Sign in to LinkedIn, Indeed, Glassdoor, Naukri, Wellfound in this Chrome.
5. **Start** (searches if due, then applies) or **Search now**.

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

## The engine is shared

`extension/` holds a copy of `../JobApplier/extension` except
`manifest.json` and `src/mode.js` (`MODE = 'boards'`). After changing the
engine there:

```bash
npm run sync          # copy it here
npm run sync:check    # exit 1 when this copy is out of date
```

then reload both extensions in `chrome://extensions`.

## Test

```bash
npm run e2e           # this extension against the mock portals (JobApplier's e2e harness)
```

Scenarios: LinkedIn Easy Apply, Naukri form / one-click / chatbot, Indeed,
Glassdoor, LinkedIn job that applies on the company site (the link must be
queued, nothing submitted), a listing site (employer link queued, its
newsletter form untouched), a listing site's sign-in wall, sign-in pages,
"already applied".
