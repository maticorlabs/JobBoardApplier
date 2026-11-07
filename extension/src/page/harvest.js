// In-page: collect job links from a portal's search results (job-board
// extension). Scrolls the page and any scrolling results list (LinkedIn's left
// pane) so lazily drawn cards appear. Self-contained (chrome.scripting).

/**
 * A listing site's link to the employer's own application, when the page
 * carries it: Jobgether's data-offer JSON, arc.dev's __NEXT_DATA__, an
 * "Apply on employer site" anchor (remotely.jobs). Null when none.
 */
export function listingApplyLink() {
  const ext = (u) => {
    try {
      const x = new URL(u, location.href);
      return /^https?:$/.test(x.protocol) && x.hostname !== location.hostname && !/register|sign-?up|log-?in|sign-?in|authenticate/i.test(x.pathname) ? x.href : null;
    } catch {
      return null;
    }
  };
  try {
    const d = document.body && document.body.getAttribute('data-offer');
    if (d) {
      const j = JSON.parse(d);
      if (j && j.applyUrl && !j.isEasyApply && ext(j.applyUrl)) return ext(j.applyUrl);
    }
  } catch {
    /* not JSON */
  }
  try {
    const n = document.getElementById('__NEXT_DATA__');
    const u = n && JSON.parse(n.textContent)?.props?.pageProps?.job?.url;
    if (u && ext(u)) return ext(u);
  } catch {
    /* not JSON */
  }
  const a = [...document.querySelectorAll('a[href]')].find((x) => /apply-btn|apply_btn|apply-button/i.test(x.className) && /employer|apply/i.test(x.innerText || '') && ext(x.href));
  return a ? ext(a.href) : null;
}

/** Press the result list's "Next" page control. Returns true when one was pressed. */
export function goNextPage() {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => el.getClientRects().length > 0 && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  const cands = [
    ...document.querySelectorAll('a[rel="next"], [aria-label*="next page" i], [aria-label="Next" i], [data-test*="pagination-next" i], [data-testid*="pagination-next" i], [class*="pagination" i] a, [class*="pagination" i] button, nav a, nav button'),
  ].filter(vis);
  const next =
    cands.find((el) => el.getAttribute('rel') === 'next') ||
    cands.find((el) => /next page|^next$/i.test(norm(el.getAttribute('aria-label')))) ||
    cands.find((el) => /^(next|next page|›|»|>)$/i.test(norm(el.innerText)));
  if (!next) return false;
  next.scrollIntoView({ block: 'center' });
  next.click();
  return true;
}

/**
 * Links whose URL matches `pattern` (a RegExp source; group 1, when present,
 * is the job id used to drop duplicates), with the card's title and text.
 * Returns { jobs: [{ href, id, title, text }], signedOut }.
 */
export async function collectJobs(pattern, rounds = 6) {
  const re = new RegExp(pattern);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const seen = new Map();
  const grab = () => {
    for (const a of document.querySelectorAll('a[href]')) {
      const m = re.exec(a.href);
      if (!m) continue;
      const id = m[1] || m[0];
      if (seen.has(id)) continue;
      const card = a.closest('li, article, [data-job-id], [data-occludable-job-id], [data-jk], [class*="card" i], [class*="job" i], tr') || a;
      const title = norm((a.innerText || a.getAttribute('aria-label') || a.title || '').split('\n')[0]).slice(0, 200);
      seen.set(id, { href: a.href, id, title, text: norm(card.innerText).slice(0, 500) });
    }
    // LinkedIn draws only the cards in view; the others carry just the job id
    // (data-occludable-job-id; the 2026 layout: componentkey="job-card-component-ref-<id>")
    if (/(^|\.)linkedin\.com$/.test(location.hostname)) {
      for (const el of document.querySelectorAll('[data-occludable-job-id], [data-job-id], [componentkey^="job-card-component-ref-"]')) {
        const id = el.getAttribute('data-occludable-job-id') || el.getAttribute('data-job-id') || (/job-card-component-ref-(\d+)/.exec(el.getAttribute('componentkey') || '') || [])[1];
        if (!id || !/^\d{6,}$/.test(id) || seen.has(id)) continue;
        const href = `https://www.linkedin.com/jobs/view/${id}/`;
        if (!re.test(href)) continue;
        const title = norm((el.querySelector('a[href*="/jobs/view/"], strong, h3') || {}).innerText || '').split('\n')[0];
        seen.set(id, { href, id, title: title.slice(0, 200), text: norm(el.innerText).slice(0, 500) });
      }
    }
  };
  for (let i = 0; i < rounds; i++) {
    grab();
    // every scrolling box that holds results, and the window
    for (const el of document.querySelectorAll('main, section, div, ul')) {
      if (el.scrollHeight > el.clientHeight + 80 && /auto|scroll/.test(getComputedStyle(el).overflowY) && [...el.querySelectorAll('a[href]')].some((a) => re.test(a.href))) {
        el.scrollTop += 1600;
      }
    }
    window.scrollBy(0, 2400);
    await sleep(900);
  }
  grab();
  const text = norm(document.body ? document.body.innerText : '').slice(0, 3000);
  const signedOut = !seen.size && (/sign ?in|log ?in|join now|create (an |your )?account/i.test(text) || !!document.querySelector('input[type="password"]'));
  return { jobs: [...seen.values()], signedOut };
}
