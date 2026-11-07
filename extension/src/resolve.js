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
  ['signature', /signature|sign (your|here|below)|e-?sign|electronic(ally)? sign|full legal name|type your (full )?name/i],
  ['salary', /salary|compensation|\bctc\b|\bpay\b|remuneration|hourly rate|desired rate|expected rate|\bwage/i],
  ['notice', /notice period|start date|when can you (start|join)|earliest (start|date|you can)|available to (start|join)|availability( to start)?|joining date|how soon/i],
  ['relocation', /relocat/i],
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
  ['experience_years', /years? of (\w+ ){0,3}experience|how many years|experience (in|with) .+ years|\byoe\b|total experience|years (have you|with|in|working)/i],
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
  const kUnit = !lakhUnit && opts.some((o) => /\d\s*k\b/i.test(o));
  const inOptionUnit = (n, inr) => (inr && lakhUnit ? n / 100000 : kUnit ? n / 1000 : n);
  if (/current|present|last|previous|existing|drawn/i.test(label)) {
    const n = firstNumber(s.currentSalary);
    if (!s.currentSalary) return field.type === 'number' || opts.length ? null : { text: 'I would prefer to discuss this during the process.', number: null, optionNumber: null, source: 'guess' };
    if (n !== null && /lpa|lakh|lac/i.test(s.currentSalary)) {
      // "55 LPA": lakh boxes get 55, rupee boxes 5500000, range lists the matching range
      const full = Number(n) * 100000;
      return { text: lakhUnit ? n : s.currentSalary, number: lakhUnit ? Number(n) : full, optionNumber: inOptionUnit(full, true), source: 'rule' };
    }
    return { text: s.currentSalary, number: n === null ? null : Number(n), optionNumber: n === null ? null : Number(n), source: 'rule' };
  }
  if (s.expectedSalary) {
    const n = firstNumber(s.expectedSalary);
    return { text: s.expectedSalary, number: n === null ? null : Number(n), optionNumber: n === null ? null : Number(n), source: 'rule' };
  }
  const dollars = /\$|usd|dollar/i.test(hay);
  const inr = !dollars && (/₹|inr|rupee|lakh|lac|lpa|\bctc\b/i.test(`${hay} ${job.salary || ''}`) || (countriesIn(job.location).includes('india') && !isRemoteJob(job, label)));
  if (inr) {
    const lakh = Number(s.salaryInrLakh ?? 55);
    const full = lakh * 100000;
    return {
      text: lakhUnit ? `${lakh}` : `INR ${lakh} lakh per annum`,
      number: lakhUnit ? lakh : full,
      optionNumber: inOptionUnit(full, true),
      source: 'rule',
    };
  }
  if (/hour|hourly|\/\s*hr|per hr|rate/i.test(label)) {
    const h = Number(s.salaryUsdHour ?? 55);
    return { text: `$${h} per hour`, number: h, optionNumber: h, source: 'rule' };
  }
  const y = Number(s.salaryUsdYear ?? 100000);
  return { text: `$${y.toLocaleString('en-US')} per year`, number: y, optionNumber: inOptionUnit(y, false), source: 'rule' };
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
      if (field.type === 'number') return m.number !== null ? done(String(m.number)) : pending('numeric current-salary question: set "Current salary" in Settings');
      return done(m.text, m.source);
    }
    case 'notice': {
      const notice = s.noticePeriod || 'Immediately';
      if (field.type === 'date') return done(startDate(notice));
      if (choice) return done(pickOption(opts, notice)) || done(optionForDays(opts, daysOf(notice)), 'guess') || done(opts[0], 'guess');
      if (field.type === 'number') return done(firstNumber(notice) || '0', 'guess');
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
      return pending(`${kind.replace('_', ' ')} unknown: the agent did not answer`);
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
    default:
      break;
  }

  // 3. Best guess by field type.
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
  if (field.type === 'number') return done(firstNumber(label) ? '0' : String(profile.years || s.skillYears || 3), 'guess');
  if (field.type === 'date') return done(startDate(s.noticePeriod));
  if (field.type === 'email' || field.type === 'tel') return pending(`${field.type} field the profile could not fill`);
  if (field.type === 'combobox') {
    if (/city|location|where .* (live|based|located)/i.test(label) && profile.location) return done(profile.location);
    return pending('type-ahead list with an unknown answer');
  }
  if (['text', 'textarea'].includes(field.type) || !field.type) {
    if (!field.required && field.type !== 'textarea') return { skip: true, kind };
    return done(s.fallbackText || "I'd be glad to discuss this in more detail during the interview process.", 'guess');
  }
  return pending(`cannot answer a ${field.type} field`);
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
