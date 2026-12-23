// Autonomous answers for the questions the agent leaves open ("ask").
// Pure: no chrome.* here, so it runs under `node --test`.
//
// Order: the answer bank (answers used before, editable in Settings), then a
// rule per kind of question, then a best guess. Every answer that did not
// come from the agent is returned with `guessed: true` so it is logged and
// reused next time. Facts only the person knows and that must never be made
// up (identity documents, criminal record, work authorization and
// sponsorship unless set in Settings, attestations that the application was
// written without AI) return `pending` with the reason instead.

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Bank key: the question text without punctuation, case or "required" marks. */
export function bankKey(label) {
  return norm(String(label ?? '').toLowerCase().replace(/\(required\)|\*/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' '));
}

const DECLINE_RE = /decline|prefer not|don'?t wish|do not wish|not wish to|rather not|choose not|not to (say|answer|disclose|self|identify)|i don'?t want|do not want to|no answer|not specified|undisclosed/i;
const YES_RE = /^(yes|y|true|i do|i am|i agree|agree|i accept|accept|i understand|i acknowledge|acknowledged?|ok|okay|confirm(ed)?|i confirm)\b/i;
const NO_RE = /^(no|n|false|i do not|i don'?t|i am not|not)\b/i;
const PLACEHOLDER_RE = /^(select|choose|please select|--|—|pick|select an option|select one|please choose)\b/i;

/** Question kinds, checked in this order. */
export const KINDS = [
  ['identity_doc', /\b(ssn|social security|aadhaa?r|pan (card|number|no)|passport|national (id|insurance)|date of birth|birth ?date|\bdob\b|bank|iban|routing number|account number|tax (id|number)|driver'?s licen[cs]e number)\b/i],
  ['ai_attestation', /\b(ai|artificial intelligence|chatgpt|llm|generative)\b.{0,60}\b(policy|use|used|assist|assistance|generated|tools?|without|written|write|wrote)\b|\b(use|used|using|help of|assistance of)\b.{0,20}\b(ai|chatgpt|llms?|generative)\b|\bwithout (the )?(use of )?ai\b/i],
  ['waiver', /arbitrat|class[- ]action|\bwaive|waiver/i],
  ['self_id', /\bgender\b|\bsex\b|\brace\b|ethnic|hispanic|latin[oax]|veteran|disab|sexual orientation|transgender|pronoun|lgbt|marital|religio/i],
  // "Are you authorised to work in the UK without (requiring) sponsorship?" is about authorization, not about needing a sponsor
  ['work_auth', /(authori[sz]ed|eligible|legally|right) .{0,80}without .{0,30}sponsor/i],
  ['former_employee', /(previously|ever|in the past|before) .{0,20}(worked|been employed|employed) (for|at|by)|(worked|been employed) (for|at|by) .{0,60}(before|previously|in the past)|former employee|currently or (have you )?previously (work|worked|been employed)/i],
  ['criminal', /criminal|convicted|conviction|felony|misdemeanou?r|offen[cs]es?\b|pleaded guilty/i],
  ['sponsorship', /sponsor|\bvisa\b|h-?1b/i],
  ['work_auth', /authori[sz]ed to work|eligible to work|eligibility to work|right to work|work permit|legally (able|permitted|allowed|entitled|eligible)|permitted to work|\bcitizen(ship)?\b|work authori[sz]ation/i],
  ['signature', /signature|sign (your|here|below)|\be-?sign\b|electronic(ally)? sign|full legal name|type your (full )?name/i],
  ['salary', /salary|compensation|\bctc\b|\bpay\b|remuneration|hourly rate|desired rate|expected rate|\bwage/i],
  ['notice', /notice period|start date|when can you (start|join)|earliest (start|date|you can)|available to (start|join)|availability( to start)?|joining date|how soon/i],
  ['relocation', /relocat/i],
  ['last_day', /last working (day|date)|last day (of|at) (work|employment|your)|\blwd\b|relieving date|date of relieving/i],
  ['employer', /(current|present|latest|most recent|last) (company|employer|organi[sz]ation)|\b(company|employer|organi[sz]ation) name\b|name of (your )?(current |present )?(company|employer|organi[sz]ation)/i],
  ['job_title', /(current|present|latest|most recent) (designation|job title|title|role|position)|^(your )?(designation|job title)\b/i],
  ['university', /\buniversit|\bcollege\b|institut(e|ion) (name|attended)|school name|alma mater/i],
  ['education', /highest (level of )?(education|qualification|degree)|^(degree|qualification|education)\b/i],
  ['skills', /^(your |key |primary |technical |top )?skills?\b|skill ?set/i],
  ['consent', /privacy|consent|acknowledg|\bagree\b|terms|\bi (confirm|certify|attest|understand|have read|hereby|declare)\b|accurate|true and (correct|complete)|data (processing|protection)|gdpr|retain my|future (opportunit|roles|positions|openings)|contact me|text messages?|\bsms\b|whatsapp|marketing|recruiting communications/i],
  ['how_heard', /how did you (hear|find|learn|come across)|where did you (hear|find|see)|\bsource\b|referral source|how .{0,20}(hear|find) (about )?(us|this)/i],
  ['referrer', /refer(red)? by|referrer|employee referral|who referred|name of (the )?(employee|person)/i],
  ['phone_code', /(phone|dial(ing)?|calling|country) code|country (prefix|calling)/i],
  ['country', /^(country|country of residence|country\/region|current country|which country|in which country do you (live|reside))\b/i],
  ['city', /^(city|current city|town|location|current location|city of residence|where are you (currently )?(located|based))\b/i],
  ['email', /e-?mail/i],
  ['phone', /phone|mobile|cell( number)?|contact number|whatsapp number/i],
  ['first_name', /first name|given name|forename/i],
  ['last_name', /last name|surname|family name/i],
  ['full_name', /^(your |full |legal |candidate )?name\b|full name|legal name/i],
  ['experience_years', /^(relevant |total |overall |professional |work |it )?experience\b(?! (letter|certificate))|years? of (\w+ ){0,3}experience|how many years|experience (in|with) .+ years|\byoe\b|total experience|years (have you|with|in|working)/i],
  ['preference', /\b(willing|able to|comfortable|open to|okay with|ok with|available (to|for|on)|can you|do you have (reliable|a reliable|access)|commut|travel|shift|weekends?|overtime|on-?site|in[- ]office|hybrid|remote|background (check|screen)|drug (test|screen)|reference check|\bcomply\b)/i],
  ['url', /\burl\b|linkedin|website|portfolio|github|gitlab|personal (site|page)|blog|link to/i],
];

export function kindOf(label) {
  const l = norm(label);
  for (const [kind, re] of KINDS) if (re.test(l)) return kind;
  return 'unknown';
}

/** Option labels without placeholders ("Select…"). */
const realOptions = (field) => (field.options || []).filter((o) => norm(o) && !PLACEHOLDER_RE.test(norm(o)));

/** The option matching `want` (same rule as the planner: exact, then contains). */
export function pickOption(options, want) {
  const w = norm(want).toLowerCase();
  if (!w) return null;
  const opts = options.map((o) => norm(o));
  // whole words only: "0 days" must not match "30 days"
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u');
  return (
    opts.find((o) => o.toLowerCase() === w) ||
    opts.filter((o) => o.toLowerCase().startsWith(w) && word.test(o.toLowerCase())).sort((a, b) => a.length - b.length)[0] ||
    opts.filter((o) => word.test(o.toLowerCase())).sort((a, b) => a.length - b.length)[0] ||
    null
  );
}

const yesOption = (opts) => opts.find((o) => YES_RE.test(norm(o)));
const noOption = (opts) => opts.find((o) => NO_RE.test(norm(o)));
const declineOption = (opts) => opts.find((o) => DECLINE_RE.test(o));
const isChoice = (f) => ['select', 'radio'].includes(f.type) || (f.type === 'checkbox' && realOptions(f).length > 1);

/** Answer a yes/no style question: the option, or the word for text fields; booleans for single checkboxes. */
function yesNo(f, yes) {
  if (f.type === 'checkbox' && realOptions(f).length <= 1) return yes;
  const opts = realOptions(f);
  if (opts.length) {
    const o = yes ? yesOption(opts) : noOption(opts);
    return o ?? null;
  }
  return yes ? 'Yes' : 'No';
}

const COUNTRIES = [
  ['united states', /\b(united states|u\.?s\.?a?\.?|america|usa)\b/i],
  ['united kingdom', /\b(united kingdom|u\.?k\.?|britain|england|scotland|wales)\b/i],
  ['india', /\bindia\b|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|delhi|gurugram|gurgaon|noida|kolkata/i],
  ['canada', /\bcanada\b|toronto|vancouver|montreal/i],
  ['germany', /\bgermany\b|berlin|munich/i],
  ['australia', /\baustralia\b|sydney|melbourne/i],
  ['singapore', /\bsingapore\b/i],
  ['ireland', /\bireland\b|dublin/i],
  ['netherlands', /\bnetherlands\b|amsterdam/i],
  ['uae', /\b(uae|united arab emirates|dubai|abu dhabi)\b/i],
];

export function countriesIn(text) {
  return COUNTRIES.filter(([, re]) => re.test(String(text || ''))).map(([c]) => c);
}

const listSetting = (v) =>
  String(v || '')
    .split(/[,;\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((c) => countriesIn(c)[0] || c);

const CODES = { india: '+91', 'united states': '+1', 'united kingdom': '+44', canada: '+1', germany: '+49', australia: '+61', singapore: '+65', ireland: '+353', netherlands: '+31', uae: '+971' };
const homeCountry = (profile, s) => countriesIn(profile.location)[0] || listSetting(s.authorizedCountries)[0] || null;
/** The option for the person's country in a phone-code list ("India (+91)", "+91", "IN +91"). */
function phoneCodeOption(opts, profile, s) {
  const country = homeCountry(profile, s);
  if (!country) return null;
  const code = CODES[country];
  return opts.find((o) => countriesIn(o).includes(country)) || (code && opts.find((o) => o.includes(code) && !/\d/.test(o.charAt(o.indexOf(code) + code.length)))) || null;
}

const isoDate = (d) => d.toISOString().slice(0, 10);

/** "30 days" / "2 weeks" / "1 Month" / "immediately" → days; null when it says nothing. */
export function daysOf(text) {
  const t = String(text || '').toLowerCase();
  const n = Number((t.match(/\d+/) || [NaN])[0]);
  if (/immediate|asap|serving|right away|^now$/.test(t)) return 0;
  if (/week/.test(t) && n) return n * 7;
  if (/month/.test(t)) return (n || 1) * 30;
  if (Number.isFinite(n)) return n;
  return null;
}

/** The option whose notice period is closest to `days` ("15 Days or less", "1 Month", "Immediate"). */
export function optionForDays(options, days) {
  const want = days ?? 0;
  let best = null;
  let bestDist = Infinity;
  for (const o of options) {
    const d = daysOf(o);
    if (d === null) continue;
    const dist = Math.abs(d - want);
    if (dist < bestDist) [best, bestDist] = [o, dist];
  }
  return best;
}

/** "30 days" / "2 weeks" / "immediately" → a date, `now` plus that (a week at least). */
export function startDate(notice, now = new Date()) {
  const days = Math.max(7, daysOf(notice || 'immediately') ?? 14);
  return isoDate(new Date(now.getTime() + days * 86400000));
}

const firstNumber = (s) => {
  const m = String(s || '').replace(/,/g, '').match(/\d+(\.\d+)?/);
  return m ? m[0] : null;
};

/** An option covering `years` ("3-5 years", "5+", "Less than 1 year"), else the closest. */
export function optionForYears(options, years) {
  const y = Number(years);
  let best = null;
  let bestDist = Infinity;
  for (const o of options) {
    const t = o.toLowerCase();
    const nums = (t.match(/\d+(\.\d+)?/g) || []).map(Number);
    if (!nums.length) continue;
    let lo = nums[0];
    let hi = nums.length > 1 ? nums[1] : nums[0];
    if (/\+|more than|over|above|or more/.test(t)) hi = Infinity;
    if (/less than|under|below|fewer/.test(t)) [lo, hi] = [0, nums[0] - 0.01];
    if (y >= lo && y <= hi) return o;
    const dist = Math.min(Math.abs(y - lo), Math.abs(y - hi));
    if (dist < bestDist) [best, bestDist] = [o, dist];
  }
  return best;
}

/** A remote / work-from-anywhere job (job-links `remote`, its location, or the question). */
export function isRemoteJob(job = {}, label = '') {
  return job.remote === 'remote' || /\bremote\b|anywhere|worldwide|work from home|wfh|distributed/i.test(`${job.location || ''} ${label}`);
}

/**
 * The pay answer for a salary question, in the form's currency and unit.
 * Expected pay: Settings' fixed answer, else $ per year / $ per hour / ₹ lakh
 * per annum by what the question, its options and the job say. Current pay:
 * Settings only (text boxes get "prefer to discuss" without it).
 * Returns { text, number, optionNumber, source } or null.
 */
export function salaryAnswer(field, opts, job, s) {
  const label = norm(field.label);
  const hay = `${label} ${opts.join(' ')}`;
  const lakhUnit = /lakh|lac|lpa/i.test(hay);
  const croreUnit = !lakhUnit && /crore|\bcr\b/i.test(hay);
  const kUnit = !lakhUnit && !croreUnit && (/\bthousands?\b|\(k\)|\bin k\b/i.test(label) || opts.some((o) => /\d\s*k\b/i.test(o)));
  const monthly = /per month|monthly|\/\s*month|\bp\.?m\.?$|a month\b|\bin month\b/i.test(label);
  const hourly = /\bhour|hourly|\/\s*hr\b|per hr\b|hourly rate|\brate\b/i.test(label);
  const current = /current|present|last|previous|existing|drawn/i.test(label);
  const dollars = /\$|usd|dollar/i.test(hay);
  const inr = !dollars && (/₹|inr|rupee|lakh|lac|lpa|crore|\bctc\b/i.test(`${hay} ${job.salary || ''}`) || (countriesIn(job.location).includes('india') && !isRemoteJob(job, label)));
  const round = (v) => Math.round(v * 100) / 100;
  // A fixed expected-pay answer from config.json, used as is where no unit conversion is asked for.
  if (!current && s.expectedSalary && !lakhUnit && !croreUnit && !kUnit && !monthly) {
    const n = firstNumber(s.expectedSalary);
    return { text: s.expectedSalary, number: n === null ? null : Number(n), optionNumber: n === null ? null : Number(n), source: 'rule' };
  }
  const currentInr = Number(s.currentSalaryInr) || inrFromText(s.currentSalary);
  if (current && !currentInr && !Number(s.currentSalaryUsd)) {
    return field.type === 'number' || opts.length ? null : { text: 'I would prefer to discuss this during the process.', number: null, optionNumber: null, source: 'guess' };
  }
  if (inr) {
    const year = current ? currentInr : Number(s.expectedSalaryInr) || Number(s.salaryInrLakh) * 1e5 || inrFromText(s.expectedSalary) || currentInr;
    if (!year) return null;
    let v = monthly ? year / 12 : hourly && !current ? year / 2080 : year;
    v = lakhUnit ? round(v / 1e5) : croreUnit ? round(v / 1e7) : kUnit ? Math.round(v / 1e3) : Math.round(v);
    // text boxes: "55 LPA" (number boxes and numeric questions get `number`)
    const text = lakhUnit || croreUnit || kUnit || monthly || (hourly && !current) ? String(Math.round(v)) : `${round(year / 1e5)} LPA`;
    return { text, number: v, optionNumber: v, source: 'rule' };
  }
  if (hourly && !current) {
    const h = Number(s.salaryUsdHour) || 55;
    return { text: `$${h} per hour`, number: h, optionNumber: h, source: 'rule' };
  }
  const usdInr = Number(s.usdInr) || 88;
  const year = current ? Number(s.currentSalaryUsd) || Math.round(currentInr / usdInr) : Number(s.salaryUsdYear) || 100000;
  let v = monthly ? year / 12 : year;
  v = round(kUnit ? v / 1e3 : v);
  return { text: monthly || kUnit ? String(v) : `$${year.toLocaleString('en-US')} per year`, number: v, optionNumber: v, source: 'rule' };
}

/** Rupees per year from text such as "55 LPA", "55 lakh", "1.2 crore", "5500000" (0 when there is no number). */
export function inrFromText(t) {
  const n = Number(firstNumber(t));
  if (!n) return 0;
  if (/crore|\bcr\b/i.test(String(t))) return n * 1e7;
  if (/lpa|lakh|lac/i.test(String(t)) || n < 1000) return n * 1e5;
  return n;
}

const TECH_GENERIC_RE =/^(total|overall|professional|relevant|work|working|industry|related|full[- ]time|this|the|a|an|similar|it|software|years?)\b/i;

/** The skill a years-of-experience question is about ("with Kubernetes", "of SQL experience"), or null for total experience. */
export function skillAsked(label) {
  const m =
    /experience (?:do you have |have you )?(?:with|in|using|on|of)\s+([\w.#+/ -]{2,40})/i.exec(label) ||
    /years of ([\w.#+/-]+(?: [\w.#+/-]+)?) experience/i.exec(label) ||
    /years (?:have you )?(?:worked|working|used|using) (?:with |on |in )?([\w.#+/-]+)/i.exec(label);
  const skill = m && m[1].trim().replace(/[?.]+$/, '');
  return skill && !TECH_GENERIC_RE.test(skill) ? skill : null;
}

/**
 * Answer an open question without the person.
 *
 * `field`: { id, label, type, required, options }.
 * `ctx`: { settings, bank: { key: value }, profile: { fullName, years, location }, job: { location, title } }.
 * Returns { value, kind, source: 'bank' | 'rule' | 'guess', guessed } or { pending, kind }.
 */
export function resolve(field, ctx = {}) {
  const s = ctx.settings || {};
  const profile = ctx.profile || {};
  const job = ctx.job || {};
  const label = norm(field.label);
  const opts = realOptions(field);
  const kind = kindOf(label);
  const done = (value, source = 'rule') =>
    value === null || value === undefined || value === '' ? null : { value, kind, source, guessed: true };
  const pending = (why) => ({ pending: why, kind });

  // 0. knowledge.json: answers you wrote for questions forms keep asking.
  if (kind !== 'identity_doc' && kind !== 'ai_attestation') {
    const k = knowledgeAnswer(field, ctx.knowledge, opts);
    if (k !== null) return { value: k, kind, source: 'knowledge', guessed: true };
  }

  // 1. The answer bank: the same question answered before.
  const banked = ctx.bank?.[bankKey(label)];
  if (banked !== undefined && banked !== null && banked !== '') {
    if (!opts.length || pickOption(opts, banked) || typeof banked === 'boolean') {
      const v = opts.length && typeof banked !== 'boolean' ? pickOption(opts, banked) : banked;
      return { value: v, kind, source: 'bank', guessed: true };
    }
  }

  const choice = isChoice(field);
  switch (kind) {
    case 'identity_doc':
      return pending(`asks for ${label.slice(0, 80)}: never guessed`);
    case 'ai_attestation':
      return pending('asks to attest about AI use: the applier itself uses AI, so it never confirms this');
    case 'waiver':
      return s.acceptWaivers ? done(yesNo(field, true) ?? (opts[0] || true)) || pending('waiver: no option to accept') : pending('legal waiver (arbitration / class action): turn on "Accept legal waivers" to allow');
    case 'self_id': {
      const d = declineOption(opts);
      if (d) return done(d);
      if (!opts.length && ['text', 'textarea'].includes(field.type)) return done('Prefer not to say');
      if (!field.required) return { skip: true, kind };
      return pending('self-identification question without a "decline" option');
    }
    case 'former_employee':
      // the person's history with this employer is not in the profile: the usual case is "no"
      return done(yesNo(field, false) ?? noOption(opts) ?? (opts.length ? null : 'No'), 'guess') || pending('former employee question: no "no" option');
    case 'criminal': {
      const v = String(s.criminalRecord || '').toLowerCase();
      if (v === 'no' || v === 'yes') return done(yesNo(field, v === 'yes')) || pending('criminal record: no matching option');
      return pending('criminal record question: set "Criminal record" in Settings');
    }
    case 'sponsorship': {
      const v = String(s.needsSponsorship || '').toLowerCase();
      if (v === 'no' || v === 'yes') return done(yesNo(field, v === 'yes')) || pending('sponsorship: no matching option');
      return pending('visa sponsorship question: set "Needs sponsorship" in Settings');
    }
    case 'work_auth': {
      const authorized = listSetting(s.authorizedCountries);
      if (!authorized.length) return pending('work authorization question: set "Authorized to work in" in Settings');
      const asked = countriesIn(label);
      let where = asked.length ? asked : countriesIn(job.location);
      // A remote job is done from where the person lives: the first country in Settings.
      if (!asked.length && isRemoteJob(job, label)) where = [authorized[0]];
      if (!where.length) {
        // No country named: if every country the person may work in is fine, "yes" is the truthful answer
        // only when the question is about the job's country, which is unknown here.
        return pending('work authorization question names no country and the job location is unknown');
      }
      const yes = where.every((c) => authorized.includes(c));
      if (choice && opts.length > 2) {
        // "Which countries are you authorized in?" style lists: pick the ones set in Settings.
        const o = opts.find((x) => authorized.some((c) => x.toLowerCase().includes(c)));
        if (o) return done(o);
      }
      return done(yesNo(field, yes)) || pending('work authorization: no matching option');
    }
    case 'signature':
      return profile.fullName ? done(profile.fullName) : pending('signature: full name unknown');
    case 'salary': {
      const m = salaryAnswer(field, opts, job, s);
      if (!m) return pending('current salary question: set "Current salary" in Settings');
      if (choice) {
        if (m.text && pickOption(opts, m.text)) return done(pickOption(opts, m.text));
        const o = m.number !== null ? optionForYears(opts, m.optionNumber) : null; // ranges work the same way for money
        const neg = opts.find((x) => /negotiable|flexible|open/i.test(x));
        return done(o || neg || opts[Math.floor(opts.length / 2)], 'guess') || pending('salary: no options');
      }
      if (wantsNumber(field, label) && m.number !== null) return done(String(m.number));
      if (field.type === 'number') return pending('numeric current-salary question: set "Current salary" in Settings');
      return done(m.text, m.source);
    }
    case 'notice': {
      const notice = s.noticePeriod || 'Immediately';
      if (field.type === 'date') return done(startDate(notice));
      if (choice) return done(pickOption(opts, notice)) || done(optionForDays(opts, daysOf(notice)), 'guess') || done(opts[0], 'guess');
      if (wantsNumber(field, label)) {
        const days = daysOf(notice) ?? Number(firstNumber(notice) || 0);
        const per = /month/i.test(label) ? 30 : /week/i.test(label) ? 7 : 1;
        return done(String(Math.round(days / per)), 'guess');
      }
      return done(notice);
    }
    case 'relocation':
      return done(yesNo(field, String(s.willingToRelocate || 'yes').toLowerCase() !== 'no')) || done(opts[0], 'guess');
    case 'consent':
      if (!s.acceptConsents) return pending('consent / acknowledgement: turn on "Accept consents" to allow');
      if (field.type === 'checkbox' && opts.length <= 1) return done(true);
      return done(yesNo(field, true) ?? opts.find((o) => /agree|accept|acknowledge|understand|confirm|consent/i.test(o)) ?? opts[0]);
    case 'how_heard': {
      if (choice) {
        const o =
          opts.find((x) => /linkedin/i.test(x)) ||
          opts.find((x) => /job ?board|job site|online|internet|website|career site|careers page/i.test(x)) ||
          opts.find((x) => /other/i.test(x)) ||
          opts[0];
        return done(o, 'guess');
      }
      return done('Online job board', 'guess');
    }
    case 'referrer':
      if (choice) return done(noOption(opts) || opts.find((o) => /none|not applicable|n\/a|no one/i.test(o)) || opts[0], 'guess');
      return done('Not applicable', 'guess');
    case 'phone_code':
    case 'country': {
      const country = homeCountry(profile, s);
      if (!country) return field.required ? pending('country unknown: the profile has no location') : { skip: true, kind };
      const name = country.replace(/\b\w/g, (c) => c.toUpperCase());
      if (choice || opts.length) {
        const o =
          opts.find((x) => countriesIn(x).includes(country)) ||
          (kind === 'phone_code' && opts.find((x) => x.includes(CODES[country]))) ||
          pickOption(opts, name);
        return o ? done(o) : pending(`no option for ${name}`);
      }
      return done(kind === 'phone_code' ? CODES[country] || name : name);
    }
    case 'email':
    case 'phone':
    case 'first_name':
    case 'last_name':
    case 'full_name': {
      // the agent did not answer (slow or down): the profile facts fetched at the start of the run
      const v = { email: profile.email, phone: profile.phone, first_name: profile.first, last_name: profile.last, full_name: profile.fullName }[kind];
      if (kind === 'phone' && opts.length && !opts.some((o) => o.replace(/\D/g, '').length >= 6)) {
        // a list next to the number: device type (Mobile / Home / Work) or country code (India (+91))
        const mobile = opts.find((o) => /mobile|cell/i.test(o));
        if (mobile) return done(mobile);
        const code = phoneCodeOption(opts, profile, s);
        if (code) return done(code);
      }
      // A list of e-mail addresses (LinkedIn Easy Apply) holds the signed-in account's own: take the first if the profile's is not there.
      const ownEmail = kind === 'email' ? opts.find((o) => /@/.test(o)) : null;
      if (v) return opts.length ? done(pickOption(opts, v)) || done(ownEmail, 'guess') || pending(`no option matching your ${kind.replace('_', ' ')}`) : done(v, 'rule');
      if (ownEmail) return done(ownEmail, 'guess');
      if (!field.required) return { skip: true, kind };
      return pending(`${kind.replace('_', ' ')} unknown: the agent did not answer and config.json "profile" has none`);
    }
    case 'city': {
      const loc = profile.location || '';
      if (!loc) return field.required ? pending('location unknown') : { skip: true, kind };
      const city = loc.split(',')[0].trim();
      if (opts.length) return done(pickOption(opts, loc) || pickOption(opts, city) || null) || pending(`no option for ${city}`);
      return done(field.type === 'combobox' ? city : loc);
    }
    case 'experience_years': {
      const total = Number(profile.years);
      const specific = !!skillAsked(label);
      const years = Number.isFinite(total) && total > 0 ? (specific ? Math.min(total, Number(s.skillYears ?? 3)) : total) : Number(s.skillYears ?? 3);
      if (choice) return done(optionForYears(opts, years) || opts[0], 'guess');
      if (/yes|no/i.test(opts.join(' '))) return done(yesNo(field, true), 'guess');
      return done(String(years), 'guess');
    }
    case 'preference':
      return done(yesNo(field, true), 'guess') || done(opts[0], 'guess');
    case 'url':
      if (profile.linkedin && /linkedin/i.test(label)) return done(profile.linkedin);
      if (profile.website) return done(profile.website);
      if (!field.required) return { skip: true, kind };
      return pending('asks for a URL the profile does not have');
    case 'last_day': {
      // config.json profile.lastWorkingDay ("2026-06-19"); without it, today
      const d = profile.lastWorkingDay ? new Date(profile.lastWorkingDay) : new Date();
      if (choice) break;
      return done(dateFor(field, isNaN(d) ? new Date() : d));
    }
    case 'employer':
      if (choice) break;
      return profile.currentCompany ? done(profile.currentCompany) : field.required ? done(typeDefaults(s).text, 'guess') : { skip: true, kind };
    case 'job_title':
      if (choice) break;
      return profile.currentTitle ? done(profile.currentTitle) : field.required ? done(typeDefaults(s).text, 'guess') : { skip: true, kind };
    case 'university':
      if (profile.university) return opts.length ? done(pickOption(opts, profile.university)) || done(opts[0], 'guess') : done(profile.university);
      break;
    case 'education':
      if (profile.education) return opts.length ? done(pickOption(opts, profile.education)) || done(optionLike(opts, /bachelor|b\.?tech|b\.?e\b|graduate/i), 'guess') || done(opts[0], 'guess') : done(profile.education);
      break;
    case 'skills':
      if (profile.skills && !choice) return done(field.type === 'combobox' ? String(profile.skills).split(/[,;]/)[0].trim() : profile.skills);
      break;
    default:
      break;
  }

  // 3. A default by the field's data type (config.json "typeDefaults"): yes for yes/no,
  // the first option of a list, a number for numbers, a date for dates, a word for short text.
  const td = typeDefaults(s);
  if (field.type === 'checkbox' && opts.length <= 1) {
    if (!field.required) return { skip: true, kind };
    return s.acceptConsents ? done(true, 'guess') : pending('required checkbox: turn on "Accept consents" to allow');
  }
  if (choice) {
    if (!opts.length) return pending('choice without options');
    const pick =
      (opts.length <= 3 && yesOption(opts)) ||
      opts.find((o) => /^(other|not applicable|n\/a|none( of the above)?)$/i.test(norm(o))) ||
      opts[0];
    return done(pick, 'guess');
  }
  if (field.type === 'email') return profile.email ? done(profile.email) : pending('email field the profile could not fill');
  if (field.type === 'tel') return profile.phone ? done(profile.phone) : pending('phone field the profile could not fill');
  if (field.type === 'date' || isDateQuestion(field, label)) return done(dateFor(field, new Date()), 'guess');
  if (field.type === 'number' || wantsNumber(field, label)) return done(numberDefault(label, td), 'guess');
  if (field.type === 'combobox') {
    if (/city|location|where .* (live|based|located)/i.test(label) && profile.location) return done(profile.location.split(',')[0].trim());
    return done(td.text, 'guess'); // the first suggestion for the default word
  }
  if (['text', 'textarea'].includes(field.type) || !field.type) {
    if (!field.required && field.type !== 'textarea') return { skip: true, kind };
    // open questions get a sentence; short text boxes the default word
    if (field.type === 'textarea' || OPEN_QUESTION_RE.test(label)) return done(s.fallbackText || "I'd be glad to discuss this in more detail during the interview process.", 'guess');
    return done(td.text, 'guess');
  }
  return pending(`cannot answer a ${field.type} field`);
}

/** Defaults by data type, from config.json "typeDefaults". */
export function typeDefaults(s = {}) {
  return { text: 'Python', integer: 1, decimal: 1, ...(s.typeDefaults || {}) };
}

const OPEN_QUESTION_RE = /\b(why|describe|explain|tell (us|me)|summar|cover letter|about (yourself|you)|motivat|elaborate|share (an|a|your)|what (makes|excites|interests)|how would you)\b/i;
const DATE_LABEL_RE = /\bdate\b|\bdd[\/.-]mm|\bmm[\/.-]dd|\byyyy\b|\bwhen (did|will|can)\b/i;

/** A text box that asks for a date (its wording or a dd/mm/yyyy placeholder). */
export function isDateQuestion(field, label = field.label) {
  if (field.type === 'date') return true;
  if (field.type && field.type !== 'text') return false;
  return DATE_LABEL_RE.test(norm(label)) || /\b(dd|mm|yyyy)\b/i.test(field._placeholder || '');
}

/** A date as the field wants it: ISO for date inputs, else the placeholder's format (DD/MM/YYYY by default). */
export function dateFor(field, d) {
  const p2 = (n) => String(n).padStart(2, '0');
  const y = d.getFullYear();
  const m = p2(d.getMonth() + 1);
  const day = p2(d.getDate());
  if (field.type === 'date') return `${y}-${m}-${day}`;
  const ph = String(field._placeholder || '').toLowerCase();
  if (/yyyy[-/.]mm[-/.]dd/.test(ph)) return `${y}-${m}-${day}`;
  if (/mm[-/.]dd[-/.]yyyy/.test(ph)) return `${m}/${day}/${y}`;
  const sep = /dd(.)mm/.exec(ph)?.[1] || '/';
  return `${day}${sep}${m}${sep}${y}`;
}

/**
 * A number for a question nothing else answers: a rating gets 80% of its scale ("out of 10" → 8,
 * "1-5" → 4), grades and scores the decimal default, anything else the integer default.
 */
export function numberDefault(label, td = typeDefaults()) {
  const l = norm(label);
  const scale = /out of (\d+)|scale of \d+\s*(?:-|to)\s*(\d+)|\(?\b1\s*(?:-|to)\s*(\d+)\)?/i.exec(l);
  if (scale && /rate|rating|scale|proficien|level|score|comfortable|confiden/i.test(l)) {
    const max = Number(scale[1] || scale[2] || scale[3]);
    if (max > 1 && max <= 100) return String(Math.round(max * 0.8));
  }
  if (/\b(c?gpa|cgpa|percentage|percent|%|score|marks|grade)\b/i.test(l)) return String(td.decimal);
  return String(td.integer);
}

const optionLike = (opts, re) => opts.find((o) => re.test(o)) || null;

/**
 * The knowledge.json answer for a field, or null. `knowledge`: { answers: [{ match, answer, options? }] }
 * where `match` is a regular expression (case-insensitive) tested on the question. For a list,
 * `answer` (or one of `options`, tried in order) must match one of its options.
 */
export function knowledgeAnswer(field, knowledge, opts = realOptions(field)) {
  for (const e of knowledge?.answers || []) {
    if (!e || !e.match) continue;
    let re;
    try {
      re = new RegExp(e.match, 'i');
    } catch {
      continue;
    }
    if (!re.test(norm(field.label))) continue;
    const wants = [e.answer, ...(e.options || [])].filter((x) => x !== undefined && x !== null && x !== '');
    if (!opts.length) {
      if (field.type === 'checkbox') return isYes(wants[0]);
      // a yes/no answer never goes into a box that takes a number
      if (wantsNumber(field) && /^(yes|no)$/i.test(String(wants[0]))) continue;
      if (field.type === 'number') {
        const n = String(wants[0]).match(/\d+(\.\d+)?/);
        if (n) return n[0];
        continue;
      }
      return wants[0] ?? null;
    }
    for (const w of wants) {
      if (typeof w === 'boolean') {
        const yn = yesNo(field, w);
        if (yn !== null && yn !== undefined) return yn;
        continue;
      }
      const o = pickOption(opts, w);
      if (o) return o;
    }
  }
  return null;
}

const isYes = (v) => v === true || /^(yes|true|y|1|checked|agree)$/i.test(norm(v));

/**
 * A text box that takes only a number. LinkedIn draws its number questions ("Current CTC per
 * annum?", "Notice period in days?", "How many years…") as plain text boxes and rejects "55 LPA"
 * or "0 days" with "Invalid input"; their wording is all that tells them apart.
 */
const NUMERIC_TEXT_RE =
  /\bin (days|weeks|months|years|lakhs?|lacs?|lpa|inr|rupees|usd|dollars|numbers?)\b|\((in )?(days|weeks|months|years|lakhs?|lacs?|lpa|inr|usd)\)|\bper (annum|year|month|hour)\b|\bctc\b|\bhow many\b|\bnumber of\b/i;
export function wantsNumber(field, label = field.label) {
  if (field.type === 'number') return true;
  if (field.type && field.type !== 'text') return false;
  return !(field.options || []).length && NUMERIC_TEXT_RE.test(norm(label));
}

/** Record answers in the bank (newest wins) and in the guess log. */
export function remember(bank, log, entries, max = 2000) {
  const nextBank = { ...bank };
  const nextLog = [...log];
  for (const e of entries) {
    const key = bankKey(e.label);
    if (!key || e.value === undefined || e.value === null || e.value === '') continue;
    if (e.source !== 'bank') nextBank[key] = e.value;
    nextLog.push({ at: e.at, label: e.label, value: e.value, kind: e.kind, source: e.source, job: e.job || null });
  }
  return { bank: nextBank, log: nextLog.slice(-max) };
}
