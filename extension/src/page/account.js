// In-page: account pages on employer sites (sign in, create account, verify
// e-mail). Used by the career-site extension only, with the person's e-mail
// and the default password from Settings. Self-contained (chrome.scripting).

/**
 * What kind of account page this is, with the inputs to fill marked
 * (data-eh-acct = email | password | password2 | first | last | phone | terms)
 * and the buttons marked (data-eh-acct-btn = submit | create | signin | email).
 * Returns { kind: 'signup' | 'signin' | 'email_first' | 'verify' | 'none', exists,
 * wrongPassword, captcha, sso, hasCreate, hasSignIn, fields: [names] }.
 */
export function readAccountPage() {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  document.querySelectorAll('[data-eh-acct], [data-eh-acct-btn]').forEach((e) => {
    e.removeAttribute('data-eh-acct');
    e.removeAttribute('data-eh-acct-btn');
  });
  const labelOf = (el) => {
    const parts = [el.getAttribute('aria-label'), el.placeholder, el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('data-automation-id')];
    if (el.labels) for (const l of el.labels) parts.push(l.innerText);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) for (const id of lb.split(/\s+/)) parts.push(document.getElementById(id)?.innerText);
    return norm(parts.filter(Boolean).join(' ')).toLowerCase();
  };
  const text = norm(document.body ? document.body.innerText : '').slice(0, 6000);
  const out = {
    kind: 'none',
    exists: /(is|was|has been|already) (already )?(registered|in use|taken)|already exists|account (already )?exists|e-?mail (address )?(is )?already (taken|registered|in use|exists)/i.test(text),
    wrongPassword: /incorrect (password|e-?mail or password|username or password)|invalid (password|credentials|e-?mail or password|login)|wrong password|password (is )?incorrect|(e-?mail|username) or password (is|was) (incorrect|wrong|invalid)/i.test(text),
    verify: /verify your (e-?mail|account)|check your (e-?mail|inbox)|we('ve| have)? sent (you )?(an? )?(e-?mail|verification|confirmation|activation|link|code)|confirm your e-?mail|activation (link|e-?mail)|verification (link|code|e-?mail) (has been |was )?sent/i.test(text),
    captcha: !!document.querySelector('iframe[src*="recaptcha"]:not([src*="size=invisible"]), iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha:not([data-size="invisible"]), .h-captcha, .cf-turnstile'),
    sso: false,
    hasCreate: false,
    hasSignIn: false,
    fields: [],
  };
  const inputs = [...document.querySelectorAll('input')].filter((el) => vis(el) && !el.disabled && !el.readOnly);
  const pw = inputs.filter((el) => el.type === 'password');
  const isEmail = (el) => el.type === 'email' || /e-?mail|user ?name|login id|user id/.test(labelOf(el));
  const email = inputs.find((el) => el.type !== 'password' && isEmail(el));
  const mark = (el, name) => {
    el.setAttribute('data-eh-acct', name);
    out.fields.push(name);
  };
  if (email) mark(email, 'email');
  pw.forEach((el, i) => mark(el, i === 0 ? 'password' : 'password2'));
  for (const el of inputs) {
    if (el.hasAttribute('data-eh-acct') || ['password', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'file'].includes(el.type)) continue;
    const l = labelOf(el);
    if (/first|given/.test(l)) mark(el, 'first');
    else if (/last|family|surname/.test(l)) mark(el, 'last');
    else if (/phone|mobile/.test(l)) mark(el, 'phone');
    else if (/confirm.*e-?mail|e-?mail.*(again|confirm|verify)/.test(l)) mark(el, 'email2');
  }
  // required "I agree to the terms / privacy policy" boxes on the sign-up form
  for (const el of inputs.filter((x) => x.type === 'checkbox')) {
    const l = labelOf(el) + ' ' + norm(el.closest('label, div')?.innerText).toLowerCase();
    if (/agree|accept|terms|privacy|consent|acknowledge/.test(l) && !/newsletter|marketing|promotional|text messages|sms/.test(l)) mark(el, 'terms');
  }

  const btnText = (el) => norm(el.innerText || el.value || el.getAttribute('aria-label'));
  const buttons = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"]')].filter(vis);
  const find = (re) => buttons.find((b) => re.test(btnText(b)) && btnText(b).length < 60);
  const CREATE_RE = /^(create (an |your |new )?account|sign ?up|register( now)?|new (user|candidate)|join( now)?|don'?t have an account\??( sign ?up| create( one)?| register)?|create one)\b/i;
  const SIGNIN_RE = /^(sign ?in|log ?in|already have an account\??( sign ?in| log ?in)?)\b/i;
  const create = find(CREATE_RE);
  const signin = find(SIGNIN_RE);
  out.sso = !!find(/^(continue|sign ?in|log ?in|sign ?up) with (google|apple|facebook|microsoft|linkedin)/i);

  const signupHints = pw.length >= 2 || out.fields.includes('first') || /create (an |your )?account|sign ?up|register|confirm password|verify (new )?password|re-?enter password/i.test(norm(pw[0]?.closest('form, [role="dialog"], main, section')?.innerText || ''));
  if (pw.length && signupHints) out.kind = 'signup';
  else if (pw.length) out.kind = 'signin';
  else if (email && !out.fields.includes('first')) {
    // "enter your e-mail to continue" (password on the next screen): only on a small sign-in form,
    // never on an application form that happens to ask for an e-mail
    const scope = email.closest('form, [role="dialog"], main, section') || document.body;
    const typed = [...scope.querySelectorAll('input, select, textarea')].filter((x) => vis(x) && !['hidden', 'checkbox', 'radio', 'submit', 'button'].includes(x.type));
    if (typed.length <= 2 && /sign ?in|log ?in|create (an |your )?account|sign ?up|register|continue with e-?mail/i.test(norm(scope.innerText))) out.kind = 'email_first';
  }
  if (out.verify && !pw.length) out.kind = 'verify';

  // the button that sends the form: the one in the form that holds the password (or e-mail)
  const anchor = pw[0] || email;
  if (anchor) {
    const scope = anchor.closest('form') || anchor.closest('[role="dialog"]') || anchor.closest('main, section') || document.body;
    const cands = [...scope.querySelectorAll('button, input[type="submit"], [role="button"]')].filter(vis);
    const SUBMIT_RE = out.kind === 'signup' ? /^(create( an| my)? account|sign ?up|register|continue|submit|next|join|agree)/i : /^(sign ?in|log ?in|continue|next|submit)/i;
    const b = cands.find((x) => SUBMIT_RE.test(btnText(x)) && !/with (google|apple|facebook|microsoft|linkedin)/i.test(btnText(x))) || cands.find((x) => x.type === 'submit');
    if (b) b.setAttribute('data-eh-acct-btn', 'submit');
  }
  if (create && create.getAttribute('data-eh-acct-btn') !== 'submit') {
    create.setAttribute('data-eh-acct-btn', 'create');
    out.hasCreate = true;
  }
  if (signin && signin.getAttribute('data-eh-acct-btn') !== 'submit') {
    signin.setAttribute('data-eh-acct-btn', 'signin');
    out.hasSignIn = true;
  }
  return out;
}

/** Viewport point of a marked account input or button (`btn`: a data-eh-acct-btn value). */
export function accountPoint(name, btn) {
  const el = document.querySelector(btn ? `[data-eh-acct-btn="${btn}"]` : `[data-eh-acct="${name}"]`);
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  if (!btn && el.type !== 'checkbox') {
    el.focus();
    if (typeof el.select === 'function') el.select();
  }
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + Math.min(r.width / 2, 30)), y: Math.round(r.top + r.height / 2), checked: !!el.checked };
}

/**
 * Fill the marked account inputs with synthetic events (native setter + input
 * event) and tick the terms boxes. Returns the names still empty afterwards.
 */
export function fillAccount(values) {
  const fire = (el, t) => el.dispatchEvent(new Event(t, { bubbles: true }));
  const empty = [];
  for (const el of document.querySelectorAll('[data-eh-acct]')) {
    const name = el.getAttribute('data-eh-acct');
    if (name === 'terms') {
      if (!el.checked) el.click();
      if (!el.checked) empty.push(name);
      continue;
    }
    const v = values[name === 'password2' ? 'password' : name === 'email2' ? 'email' : name];
    if (v === undefined || v === null || v === '') continue;
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: String(v) }));
    fire(el, 'change');
    fire(el, 'blur');
    if (el.value !== String(v)) empty.push(name);
  }
  return empty;
}

/** Click a marked account button (synthetic). */
export function clickAccountButton(btn) {
  const el = document.querySelector(`[data-eh-acct-btn="${btn}"]`);
  if (!el) return false;
  el.click();
  return true;
}
