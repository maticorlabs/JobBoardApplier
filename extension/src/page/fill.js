// In-page actions, serialised with chrome.scripting.executeScript(): each
// function must be self-contained. Fields are addressed by the
// data-eh-field / data-eh-opt marks that discoverFields() left.

/** Apply fill steps (see plan.js stepFor). Returns { filled: [ids], failed: [{id, reason}] }. */
export async function fillFields(steps) {
  const sel = (id) => '[data-eh-field="' + String(id).replace(/["\\]/g, '\\$&') + '"]';
  const all = (id) => [...document.querySelectorAll(sel(id))];
  const opt = (id, i) => document.querySelector(sel(id) + '[data-eh-opt="' + i + '"]');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const fire = (el, ...types) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));
  // React and similar keep their own copy of the value: go through the native setter.
  const setValue = (el, text) => {
    el.focus();
    if (el.isContentEditable) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      fire(el, 'change');
      return;
    }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    fire(el, 'change');
  };
  const pad = (n) => String(n).padStart(2, '0');
  // Values in the form an input type accepts.
  const shape = (el, text) => {
    const t = (el.getAttribute('type') || '').toLowerCase();
    const s = String(text);
    if (t === 'date') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const d = new Date(s);
      return isNaN(d) ? s : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    if (t === 'number') {
      const m = s.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
      let v = m ? m[0] : '';
      const min = el.getAttribute('min');
      const max = el.getAttribute('max');
      if (v !== '' && max !== null && Number(v) > Number(max)) v = max;
      if (v !== '' && min !== null && Number(v) < Number(min)) v = min;
      if (el.getAttribute('step') === '1' || /^\d+$/.test(el.getAttribute('step') || '')) v = v === '' ? v : String(Math.round(Number(v)));
      return v;
    }
    const max = Number(el.getAttribute('maxlength') || 0);
    return max > 0 ? s.slice(0, max) : s;
  };
  const setChecked = (el, want) => {
    if (el.checked !== want) el.click();
    if (el.checked !== want) {
      el.checked = want;
      fire(el, 'input', 'change');
    }
  };
  const setAriaChecked = (el, want) => {
    if ((el.getAttribute('aria-checked') === 'true') !== want) el.click();
    if ((el.getAttribute('aria-checked') === 'true') !== want) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    }
  };
  const words = (s) => String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  const optionsNear = (el) => {
    const lbId = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const lb = lbId ? document.getElementById(lbId) : null;
    return [...(lb || document).querySelectorAll('[role="option"]')].filter(visible);
  };
  const best = (opts, want) => {
    const text = (o) => norm(o.innerText || o.textContent).toLowerCase();
    const w = norm(want).toLowerCase();
    const ws = words(want);
    return (
      opts.find((o) => text(o) === w) ||
      opts.filter((o) => text(o).startsWith(w)).sort((a, b) => text(a).length - text(b).length)[0] ||
      opts.filter((o) => ws.length && ws.every((x) => text(o).includes(x))).sort((a, b) => text(a).length - text(b).length)[0]
    );
  };
  // Type-ahead combobox: type, wait for suggestions, pick the best (or the
  // first suggestion for a partial match); free-text comboboxes keep the text.
  const combo = async (el, want) => {
    for (const attempt of [want, want.split(',')[0], words(want)[0] || want]) {
      el.click();
      setValue(el, attempt.slice(0, 60));
      let opts = [];
      for (let i = 0; i < 15; i++) {
        await sleep(200);
        opts = optionsNear(el);
        const o = best(opts, want) || best(opts, attempt);
        if (o) {
          o.click();
          await sleep(100);
          return null;
        }
        if (opts.length && i >= 5) break;
      }
      if (opts.length && attempt !== want) {
        opts[0].click(); // closest suggestion for a partial match
        return null;
      }
    }
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return el.value && !el.getAttribute('aria-autocomplete') ? null : `no option matching "${want}"`;
  };
  // Listbox button: open, click the option at `index` of the options read at discovery.
  const listbox = async (btn, label) => {
    btn.click();
    for (let i = 0; i < 15; i++) {
      await sleep(150);
      const o = best(optionsNear(btn), label);
      if (o) {
        o.click();
        await sleep(100);
        return null;
      }
    }
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return `option "${label}" did not appear`;
  };

  const filled = [];
  const failed = [];
  for (const s of steps) {
    const els = all(s.id);
    const el = els[0];
    if (!el) {
      failed.push({ id: s.id, reason: 'field is gone' });
      continue;
    }
    try {
      let problem = null;
      el.scrollIntoView({ block: 'center' });
      if (s.type === 'select' && s.listbox) {
        problem = await listbox(el, s.label);
      } else if (s.type === 'select') {
        const want = new Set(s.indexes);
        if (el.multiple) [...el.options].forEach((o, i) => (o.selected = want.has(i)));
        else {
          const value = el.options[s.indexes[0]]?.value;
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
          el.selectedIndex = s.indexes[0];
        }
        fire(el, 'input', 'change');
      } else if (s.type === 'radio') {
        const target = opt(s.id, s.indexes[0]);
        if (!target) problem = 'option is gone';
        else if (s.buttons) {
          if (target.getAttribute('aria-pressed') !== 'true') target.click();
        } else if (target.getAttribute('role') === 'radio') setAriaChecked(target, true);
        else setChecked(target, true);
      } else if (s.type === 'checkbox') {
        if (s.indexes) {
          const want = new Set(s.indexes);
          for (const box of els) {
            const on = want.has(Number(box.getAttribute('data-eh-opt')));
            if (box.getAttribute('role') === 'checkbox') setAriaChecked(box, on);
            else setChecked(box, on);
          }
        } else if (el.getAttribute('role') === 'checkbox') setAriaChecked(el, s.checked);
        else setChecked(el, s.checked);
      } else if (s.type === 'combobox') {
        problem = await combo(el, s.text);
      } else {
        setValue(el, shape(el, s.text));
        fire(el, 'blur');
        el.blur();
      }
      if (problem) failed.push({ id: s.id, reason: problem });
      else filled.push(s.id);
    } catch (e) {
      failed.push({ id: s.id, reason: String(e && e.message ? e.message : e).slice(0, 200) });
    }
    await sleep(30);
  }
  return { filled, failed };
}

/** Put a file (base64) into a marked file input. Returns null or a reason. */
export function attachFile(id, name, type, base64) {
  const el = document.querySelector('[data-eh-field="' + String(id).replace(/["\\]/g, '\\$&') + '"]');
  if (!el) return 'file field is gone';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], name, { type }));
  el.files = dt.files;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.files.length ? null : 'the page did not accept the file';
}

/** Click the job page's "Apply" control that discoverFields() marked. */
export function clickApply() {
  const el = document.querySelector('[data-eh-apply]');
  if (!el) return false;
  el.click();
  return true;
}

/** Click the button that markSubmitButton() marked. Returns false when it is gone. */
export function clickSubmit() {
  const el = document.querySelector('[data-eh-submit]');
  if (!el || el.disabled) return false;
  el.scrollIntoView({ block: 'center' });
  el.click();
  return true;
}

/**
 * What the page shows after a submit: its text (checked for a confirmation by
 * src/plan.js), whether the marked form is gone, visible validation errors
 * (with the fields they belong to), how many inputs are visible and a
 * signature of the visible questions (a change = the next step).
 */
export function readOutcome() {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const errors = [];
  const invalid = [];
  const ERR_SEL =
    '[aria-invalid="true"], [role="alert"], .error, .field-error, .error-message, .invalid-feedback, [class*="error-text" i], [class*="errorMessage" i], [class*="error_message" i], [data-automation-id="errorMessage"], [class*="inline-feedback--error" i]';
  // A form in a dialog (LinkedIn Easy Apply): only messages inside it count, not the page's toasts
  // ("You've saved this job", "Job alert created") or banners behind it.
  const DIALOG = '[role="dialog"], [aria-modal="true"], dialog';
  const anchor = document.querySelector('[data-eh-field], [data-eh-submit]') || document.querySelector('[data-eh-form]');
  const scope = anchor ? anchor.closest(DIALOG) : null;
  const outside = (el) => !!scope && !scope.contains(el);
  for (const el of document.querySelectorAll(ERR_SEL)) {
    if (!visible(el) || outside(el) || el.closest('[class*="toast" i]')) continue;
    // notices with a link or a button ("You've saved this job. See saved jobs  ✕") are not field errors
    if (el.getAttribute('role') === 'alert' && el.querySelector('a, button') && !el.querySelector('[data-eh-field]')) continue;
    if (el.getAttribute('aria-invalid') === 'true' && el.hasAttribute('data-eh-field')) invalid.push(el.getAttribute('data-eh-field'));
    let t = ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) ? '' : norm(el.innerText || el.textContent);
    if (!t && el.getAttribute('aria-invalid') === 'true') {
      const label = el.labels && el.labels[0];
      t = 'invalid: ' + norm(label ? label.textContent : el.getAttribute('aria-label') || el.name || el.id);
    }
    t = t.slice(0, 200);
    if (t && t.length > 1 && !errors.includes(t)) errors.push(t);
    if (errors.length >= 10) break;
  }
  // The site refused the whole application ("We couldn't submit your application. Please try again."),
  // often in a notice at the corner of the page: a failure, so Submit is not pressed again and again.
  const REFUSED_RE = /\b(we )?(couldn'?t|could not|can'?t|cannot|unable to) submit\b|submission failed|something went wrong|please try again( later)?\b/i;
  for (const el of document.querySelectorAll('[role="alert"], [role="status"], [aria-live], [class*="toast" i]')) {
    if (!visible(el)) continue;
    const t = norm(el.innerText || el.textContent).slice(0, 200);
    if (t && REFUSED_RE.test(t) && !errors.includes(t)) errors.push(t);
  }
  // Errors drawn as plain text under the field (LinkedIn Easy Apply: a bare <p>
  // "This field is required"): found by their words, tied to the field next to them.
  const ERR_TEXT_RE = /^(invalid input|invalid value|invalid entry|this field is required|this is required|please (enter|select|choose|make|provide|answer|fill)\b|enter a (valid|whole|decimal|number)|(a )?valid .{1,40} is required|must be (a|an|at least|between|less|more)\b)/i;
  for (const el of document.querySelectorAll('p, span, small, li, div')) {
    if (errors.length >= 10) break;
    if (outside(el)) continue;
    if (el.childElementCount > 1 || !visible(el)) continue;
    const t = norm(el.textContent);
    if (!t || t.length > 120 || !ERR_TEXT_RE.test(t)) continue;
    if (!errors.includes(t)) errors.push(t);
    // the field it belongs to: the nearest box above it that holds a marked field
    for (let box = el.parentElement, i = 0; box && i < 4; box = box.parentElement, i++) {
      const f = box.querySelector('[data-eh-field]');
      if (f) {
        invalid.push(f.getAttribute('data-eh-field'));
        break;
      }
    }
  }
  const inputs = [
    ...document.querySelectorAll(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="search"]), select, textarea, [role="radio"], [role="checkbox"], button[aria-haspopup="listbox"], [contenteditable="true"]',
    ),
  ].filter(visible);
  const signature = inputs
    .slice(0, 60)
    .map((el) => el.name || el.id || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.tagName)
    .join(',');
  return {
    text: norm(document.body ? document.body.innerText : '').slice(0, 20000),
    formGone: !document.querySelector('[data-eh-field]'),
    errors,
    invalid: [...new Set(invalid)],
    inputs: inputs.length,
    signature,
    url: location.href,
  };
}
