// In-page field discovery. `discoverFields` is serialised and executed inside
// the page with chrome.scripting.executeScript(), so it must be self-contained.
//
// It finds the application form (an open dialog first, then known ATS forms,
// then any form), enumerates its fields, resolves labels, and marks every
// control with data-eh-field="<id>" (and data-eh-opt="<index>" for options of
// a group) so the extension can address them later.
//
// Besides native inputs it understands ARIA widgets: role=radiogroup/radio,
// role=checkbox, listbox buttons (aria-haspopup=listbox, Workday style; their
// options are read by opening them once) and contenteditable text boxes.

export async function discoverFields(inFlow = false) {
  const MARK = 'data-eh-field';
  const OPT = 'data-eh-opt';
  for (const el of document.querySelectorAll('[data-eh-field],[data-eh-apply],[data-eh-submit]')) {
    el.removeAttribute(MARK);
    el.removeAttribute(OPT);
    el.removeAttribute('data-eh-apply');
    el.removeAttribute('data-eh-submit');
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').replace(/[\s\u00a0\u200b]+/g, ' ').trim();
  const REQ_RE = /[*\u2731\u2217\uff0a]|\(required\)/i;
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
    }
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  const textOf = (node) => {
    if (!node) return '';
    const c = node.cloneNode(true);
    c.querySelectorAll('input,select,textarea,button,script,style,noscript,svg,option,template,[role="listbox"]').forEach((x) => x.remove());
    return norm(c.textContent);
  };
  const cleanLabel = (s) =>
    norm(String(s || '').replace(/\(required\)/gi, '').replace(/[*\u2731\u2217\uff0a]/g, ''))
      .replace(/([^\s])Required$/, '$1') // "Current CTCRequired": a screen-reader "Required" glued on (Teamtailor)
      .replace(/\s*:\s*$/, '')
      .slice(0, 300);
  const SEARCH_RE = /\bsearch\b|keyword/i;
  const isSearch = (el) =>
    el.getAttribute('type') === 'search' ||
    el.getAttribute('role') === 'searchbox' ||
    SEARCH_RE.test([el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label')].join(' ')) ||
    !!el.closest('[role="search"], form[role="search"]');

  const kindOf = (el) => {
    if (el.tagName === 'SELECT') return 'select';
    if (el.tagName === 'INPUT' && el.getAttribute('role') === 'combobox') return 'combobox';
    // type-ahead boxes without the role (LinkedIn's "Location (city)": aria-autocomplete=list + a listbox of suggestions)
    if (el.tagName === 'INPUT' && (/^(list|both)$/i.test(el.getAttribute('aria-autocomplete') || '') || /typeahead/i.test(el.getAttribute('data-testid') || ''))) return 'combobox';
    if (el.tagName === 'TEXTAREA') return 'textarea';
    if (el.tagName !== 'INPUT') return null;
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (['text', 'email', 'tel', 'url', 'number', 'date', 'radio', 'checkbox', 'file'].includes(t)) return t;
    if (['month', 'week', 'time', 'datetime-local'].includes(t)) return 'text';
    return null; // hidden, submit, button, reset, image, password, search, color, range, ...
  };

  const usable = (el, kind) => {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    if (kind === 'file') return true; // ATS file inputs are usually visually hidden behind a button
    if (isSearch(el)) return false;
    if (['select', 'radio', 'checkbox'].includes(kind)) {
      // custom widgets hide the native control but keep its wrapper visible
      return visible(el) || visible(el.parentElement);
    }
    if (el.readOnly && kind !== 'combobox') return false;
    if (el.closest('[aria-hidden="true"]')) return false; // honeypots
    return visible(el);
  };

  // ---- label resolution -------------------------------------------------
  const LABELISH = 'label,legend,[class*="label" i],[class*="question" i],[class*="title" i],h1,h2,h3,h4,h5,h6';
  const CONTROL_SEL = 'input:not([type="hidden"]),select,textarea,[role="radio"],[role="checkbox"],[role="combobox"],button[aria-haspopup="listbox"],[contenteditable="true"]';
  const hasControl = (n) => n.matches(CONTROL_SEL) || !!n.querySelector(CONTROL_SEL);

  const fromLabels = (el) => {
    const labels = el.labels ? [...el.labels] : [];
    for (const lb of labels) {
      if (lb.contains(el)) {
        // wrapping label (Lever style): prefer an inner label-ish element that doesn't hold the control
        const inner = [...lb.querySelectorAll('[class*="label" i]')].find((x) => !x.contains(el) && textOf(x));
        if (inner) return textOf(inner);
      }
      const t = textOf(lb);
      if (t) return t;
    }
    return '';
  };
  const fromLabelledBy = (el) => {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    return norm(ids.map((id) => (id === el.id ? '' : textOf(document.getElementById(id)))).join(' '));
  };
  const precedingText = (start, stop) => {
    let node = start;
    for (let depth = 0; node && node !== stop && node !== document.body && depth < 7; depth++) {
      if (node.tagName === 'FIELDSET') {
        const lg = node.querySelector(':scope > legend');
        if (lg && textOf(lg)) return lg.textContent;
      }
      let sib = node.previousElementSibling;
      let hops = 0;
      let firstText = '';
      while (sib && hops < 4) {
        if (sib.matches('script,style,template,br,hr')) {
          sib = sib.previousElementSibling;
          continue;
        }
        if (hasControl(sib)) break; // belongs to another question
        if (sib.tagName === 'LABEL' && sib.htmlFor && sib.htmlFor !== start.id) break; // label of another control
        const t = textOf(sib);
        if (t && t.length <= 300) {
          if (sib.matches(LABELISH) || sib.querySelector(LABELISH)) return sib.textContent;
          if (!firstText) firstText = sib.textContent;
        }
        sib = sib.previousElementSibling;
        hops++;
      }
      if (firstText) return firstText;
      node = node.parentElement;
    }
    return '';
  };
  // Ashby marks required questions with a CSS class on the label, not a "*".
  const requiredByClass = (el) => {
    const labels = el.labels ? [...el.labels] : [];
    const entry = el.closest('[class*="field-entry" i], [data-field-path]');
    if (entry) labels.push(...entry.querySelectorAll('label, [class*="question-title" i]'));
    return labels.some((l) => /(^|[\s_-])required/i.test(l.className || ''));
  };
  // The question title of the field's own block (Ashby renders it apart from the input).
  const entryLabel = (el) => {
    const entry = el.closest('[class*="field-entry" i], [data-field-path]');
    const t = entry && entry.querySelector('label, [class*="question-title" i]');
    return t && !t.contains(el) ? textOf(t) : '';
  };
  const singleLabel = (el, container) =>
    fromLabels(el) ||
    el.getAttribute('aria-label') ||
    fromLabelledBy(el) ||
    entryLabel(el) ||
    precedingText(el, container) ||
    el.getAttribute('placeholder') ||
    el.getAttribute('name') ||
    '';
  // The question every member of a group repeats as its aria-label (LinkedIn Easy Apply
  // radios: aria-label = the question, an empty <label>, "Yes" in a <p> beside it).
  const sharedAria = (members) => {
    const a = norm(members?.[0]?.getAttribute('aria-label'));
    return a && members.length > 1 && members.every((m) => norm(m.getAttribute('aria-label')) === a) ? a : '';
  };
  const optionLabel = (el, members = null) => {
    const shared = sharedAria(members);
    const aria = norm(el.getAttribute('aria-label'));
    let t = norm(fromLabels(el)) || (aria !== shared ? aria : '') || fromLabelledBy(el);
    if (!t && el.getAttribute('role')) t = norm(el.innerText || el.textContent);
    if (!t) {
      let n = el.nextSibling;
      while (n && !t) {
        if (n.nodeType === 3) t = norm(n.textContent);
        else if (n.nodeType === 1) {
          if (hasControl(n)) break;
          t = textOf(n);
        }
        n = n.nextSibling;
      }
    }
    // the option's text in the next box after a wrapper that holds only this control
    for (let node = el, i = 0; !t && i < 3 && node.parentElement; i++) {
      node = node.parentElement;
      if (node.querySelectorAll('input, select, textarea, [role="radio"], [role="checkbox"]').length > 1) break;
      const sib = node.nextElementSibling;
      if (sib && !hasControl(sib)) t = textOf(sib);
    }
    return cleanLabel(t || (el.value && el.value !== 'on' ? el.value : ''));
  };
  const groupLabel = (members, container) => {
    const shared = sharedAria(members);
    if (shared) {
      // keep a "*" that marks the question required in the text above the group
      const above = precedingText(members[0].closest('fieldset, [role="radiogroup"], [role="group"]') || members[0], container);
      return above && norm(above).startsWith(shared) ? above : shared;
    }
    const fs = members[0].closest('fieldset');
    if (fs && members.every((m) => fs.contains(m))) {
      const lg = fs.querySelector(':scope > legend');
      if (lg && textOf(lg)) return lg.textContent;
    }
    const grp = members[0].closest('[role="radiogroup"],[role="group"]');
    if (grp && members.every((m) => grp.contains(m))) {
      const t = grp.getAttribute('aria-label') || fromLabelledBy(grp);
      if (t) return t;
      return precedingText(grp, container) || members[0].getAttribute('name') || '';
    }
    return precedingText(members[0], container) || members[0].getAttribute('name') || '';
  };
  const isRequired = (el, raw) =>
    el.required || el.getAttribute('aria-required') === 'true' || REQ_RE.test(raw || '') || requiredByClass(el);

  // Options of a listbox button: open it once, read, close; cached on the element.
  const listboxOptions = async (btn) => {
    const cached = btn.getAttribute('data-eh-opts');
    if (cached) return JSON.parse(cached);
    btn.click();
    let opts = [];
    for (let i = 0; i < 10 && !opts.length; i++) {
      await sleep(100);
      const id = btn.getAttribute('aria-controls') || btn.getAttribute('aria-owns');
      const lb = (id && document.getElementById(id)) || [...document.querySelectorAll('[role="listbox"]')].find(visible);
      if (lb) opts = [...lb.querySelectorAll('[role="option"]')].filter(visible).map((o) => norm(o.innerText || o.textContent));
    }
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.click();
    await sleep(50);
    btn.setAttribute('data-eh-opts', JSON.stringify(opts));
    return opts;
  };
  // Options of a react-select style combobox input: open its menu once
  // (mousedown / ArrowDown), read, close. Type-to-search ones show none: [].
  const comboOptions = async (input) => {
    const cached = input.getAttribute('data-eh-opts');
    if (cached) return JSON.parse(cached);
    const hadFocus = document.activeElement;
    input.focus();
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));
    let opts = [];
    for (let i = 0; i < 8 && !opts.length; i++) {
      await sleep(100);
      const id = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
      const lb = (id && document.getElementById(id)) || null;
      const pool = lb ? lb.querySelectorAll('[role="option"]') : [];
      opts = [...pool].filter(visible).map((o) => norm(o.innerText || o.textContent)).filter((t) => t && !/^(no options|loading|type to search)/i.test(t));
    }
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    input.blur();
    if (hadFocus && hadFocus.focus) hadFocus.focus();
    await sleep(30);
    input.setAttribute('data-eh-opts', JSON.stringify(opts));
    return opts;
  };

  // ---- form discovery ---------------------------------------------------
  const collect = async (container) => {
    // Yes/No questions drawn as two buttons (Ashby); a hidden checkbox next to
    // them is not the real control.
    const consumed = new Set();
    const yesno = [];
    const btnText = (b) => norm(b.innerText || b.textContent).toLowerCase();
    const byParent = new Map();
    for (const b of container.querySelectorAll('button, [role="button"]')) {
      const t = btnText(b);
      if (t !== 'yes' && t !== 'no') continue;
      if (!byParent.has(b.parentElement)) byParent.set(b.parentElement, []);
      byParent.get(b.parentElement).push(b);
    }
    for (const [p, list] of byParent) {
      const texts = list.map(btnText);
      if (list.length !== 2 || !texts.includes('yes') || !texts.includes('no') || !visible(list[0])) continue;
      let entry = p;
      for (let i = 0; i < 5 && entry.parentElement && entry !== container; i++) {
        entry = entry.parentElement;
        if (entry.querySelector('label, legend, [class*="question-title" i]')) break;
      }
      entry.querySelectorAll('input[type="checkbox"], input[type="radio"]').forEach((x) => consumed.add(x));
      const lab = entry.querySelector('label, legend, [class*="question-title" i]');
      yesno.push({
        list,
        entry,
        raw: lab ? lab.textContent : precedingText(p, container),
        required: !!(lab && (REQ_RE.test(lab.textContent) || /required/i.test(lab.className || ''))),
      });
    }
    const controls = [...container.querySelectorAll('input,select,textarea')]
      .filter((el) => !consumed.has(el))
      .map((el) => ({ el, kind: kindOf(el) }))
      .filter((c) => c.kind && usable(c.el, c.kind));
    const groups = new Map();
    for (const c of controls) {
      if ((c.kind === 'radio' || c.kind === 'checkbox') && c.el.name) {
        const key = c.kind + '\u0000' + c.el.name;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(c.el);
      }
    }
    const fields = [];
    const used = new Set();
    const seenGroups = new Set();
    const assignId = (base) => {
      let id = String(base || `field_${fields.length}`).replace(/["\\]/g, '_');
      if (used.has(id)) {
        let i = 2;
        while (used.has(`${id}_${i}`)) i++;
        id = `${id}_${i}`;
      }
      used.add(id);
      return id;
    };
    const mark = (el, id, i) => {
      el.setAttribute(MARK, id);
      if (i !== undefined) el.setAttribute(OPT, String(i));
    };
    for (const c of controls) {
      const el = c.el;
      const groupKey = c.el.name ? c.kind + '\u0000' + c.el.name : null;
      const members = groupKey ? groups.get(groupKey) : null;
      const isGroup = (c.kind === 'radio' && members) || (c.kind === 'checkbox' && members && members.length > 1);
      if (isGroup) {
        if (seenGroups.has(groupKey)) continue;
        seenGroups.add(groupKey);
        const raw = groupLabel(members, container);
        const id = assignId(el.name);
        const opts = members.map((m, i) => ({ label: optionLabel(m, members), value: m.value, index: i }));
        members.forEach((m, i) => mark(m, id, i));
        const grp = members[0].closest('[role="radiogroup"],[role="group"],fieldset');
        fields.push({
          id,
          label: cleanLabel(raw) || el.name,
          type: c.kind,
          required:
            members.some((m) => m.required || m.getAttribute('aria-required') === 'true') ||
            (grp && grp.getAttribute('aria-required') === 'true') ||
            REQ_RE.test(raw || ''),
          options: opts.map((o) => o.label),
          _group: true,
          _multiple: c.kind === 'checkbox',
          _opts: opts,
        });
        continue;
      }
      const raw = singleLabel(el, container);
      const id = assignId(el.id || el.name);
      mark(el, id);
      const field = {
        id,
        label: cleanLabel(raw) || id,
        type: c.kind,
        required: isRequired(el, raw),
        options: [],
        _group: false,
        _multiple: false,
        _opts: [],
      };
      // "DD/MM/YYYY" and the like tell a date box from a text box, and the format to type
      if (el.getAttribute('placeholder')) field._placeholder = el.getAttribute('placeholder').slice(0, 60);
      if (c.kind === 'select') {
        field._multiple = !!el.multiple;
        field._opts = [...el.options]
          .map((o, index) => ({ label: norm(o.label || o.textContent), value: o.value, index, disabled: o.disabled }))
          .filter((o) => o.value !== '' && !(o.disabled && o.index === 0) && !/^(select|choose|please select|--|-+ ?none ?-+$)/i.test(o.label));
        field.options = field._opts.map((o) => o.label);
      }
      if (c.kind === 'file') {
        const accept = el.getAttribute('accept');
        if (accept) field.accept = accept;
        field._multiple = !!el.multiple;
      }
      if (c.kind === 'combobox') {
        // A dropdown with a fixed list behaves like a select; type-to-search ones stay text.
        const options = (await comboOptions(el)).filter((o) => !/^(select|choose|select one|please select|--)/i.test(o));
        if (options.length) {
          field.type = 'select';
          field._listbox = true;
          field._opts = options.map((label, index) => ({ label, value: label, index }));
          field.options = options;
        }
      }
      fields.push(field);
    }

    // ARIA radio groups (no native inputs inside)
    for (const grp of container.querySelectorAll('[role="radiogroup"]')) {
      if (grp.querySelector('input[type="radio"]') || !visible(grp)) continue;
      const members = [...grp.querySelectorAll('[role="radio"]')].filter(visible);
      if (!members.length) continue;
      const raw = grp.getAttribute('aria-label') || fromLabelledBy(grp) || precedingText(grp, container);
      const id = assignId(grp.id || 'radiogroup');
      const opts = members.map((m, i) => ({ label: optionLabel(m, members), value: optionLabel(m, members), index: i }));
      members.forEach((m, i) => mark(m, id, i));
      fields.push({
        id,
        label: cleanLabel(raw) || id,
        type: 'radio',
        required: grp.getAttribute('aria-required') === 'true' || REQ_RE.test(raw || ''),
        options: opts.map((o) => o.label),
        _group: true,
        _multiple: false,
        _opts: opts,
        _aria: true,
      });
    }
    // ARIA checkboxes
    for (const box of container.querySelectorAll('[role="checkbox"]')) {
      if (box.tagName === 'INPUT' || !visible(box) || box.querySelector('input[type="checkbox"]')) continue;
      const raw = box.getAttribute('aria-label') || fromLabelledBy(box) || norm(box.innerText || box.textContent) || precedingText(box, container);
      const id = assignId(box.id || 'checkbox');
      mark(box, id);
      fields.push({
        id,
        label: cleanLabel(raw) || id,
        type: 'checkbox',
        required: box.getAttribute('aria-required') === 'true' || REQ_RE.test(raw || ''),
        options: [],
        _group: false,
        _multiple: false,
        _opts: [],
        _aria: true,
      });
    }
    // Listbox buttons (Workday "Select One", custom dropdowns)
    for (const btn of container.querySelectorAll('button[aria-haspopup="listbox"], [role="combobox"]:not(input)')) {
      if (!visible(btn) || btn.getAttribute('aria-disabled') === 'true') continue;
      const raw = fromLabelledBy(btn) || (btn.labels && fromLabels(btn)) || btn.getAttribute('aria-label') || precedingText(btn, container);
      const labelText = cleanLabel(raw).replace(new RegExp(`\\s*${norm(btn.innerText || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '');
      const options = (await listboxOptions(btn)).filter((o) => o && !/^(select|choose|select one|please select|--)/i.test(o));
      const id = assignId(btn.id || btn.getAttribute('name') || 'listbox');
      mark(btn, id);
      fields.push({
        id,
        label: labelText || id,
        type: 'select',
        required: btn.getAttribute('aria-required') === 'true' || REQ_RE.test(raw || ''),
        options,
        _group: false,
        _multiple: false,
        _opts: options.map((label, index) => ({ label, value: label, index })),
        _listbox: true,
      });
    }
    // Contenteditable text boxes
    for (const ed of container.querySelectorAll('[contenteditable="true"], [contenteditable=""]')) {
      if (!visible(ed) || ed.closest('[contenteditable="true"]') !== ed || isSearch(ed)) continue;
      const raw = ed.getAttribute('aria-label') || fromLabelledBy(ed) || precedingText(ed, container) || ed.getAttribute('data-placeholder');
      const id = assignId(ed.id || 'editable');
      mark(ed, id);
      fields.push({
        id,
        label: cleanLabel(raw) || id,
        type: 'textarea',
        required: ed.getAttribute('aria-required') === 'true' || REQ_RE.test(raw || ''),
        options: [],
        _group: false,
        _multiple: false,
        _opts: [],
        _editable: true,
      });
    }

    for (const y of yesno) {
      const base =
        (y.entry.getAttribute && y.entry.getAttribute('data-field-path')) ||
        (y.entry.querySelector('[data-field-path]') || {}).getAttribute?.('data-field-path') ||
        'yesno';
      const id = assignId(base);
      const opts = y.list.map((b, i) => ({ label: norm(b.innerText || b.textContent), value: norm(b.innerText || b.textContent), index: i }));
      y.list.forEach((b, i) => mark(b, id, i));
      fields.push({
        id,
        label: cleanLabel(y.raw) || id,
        type: 'radio',
        required: y.required,
        options: opts.map((o) => o.label),
        _group: true,
        _multiple: false,
        _opts: opts,
        _buttons: true,
      });
    }
    // What the page already holds (LinkedIn pre-fills e-mail, phone, name, city and
    // answers given on earlier applications): kept as it is unless the site rejects it.
    const PLACEHOLDER = /^(select|choose|please select|select an option|--|—)\b|^-+ ?none ?-+$|^none$/i;
    for (const f of fields) {
      const els = [...container.querySelectorAll(`[${MARK}="${f.id}"]`)];
      const el = els[0];
      if (!el) continue;
      let v = '';
      if (f._group || f._buttons) {
        const on = els.filter((m) => m.checked || m.getAttribute('aria-checked') === 'true' || m.getAttribute('aria-pressed') === 'true');
        if (on.length && f.type === 'radio') v = f._opts[Number(on[0].getAttribute(OPT))]?.label || '';
      } else if (f._listbox) {
        const t = norm(el.tagName === 'INPUT' ? el.value : el.innerText);
        if (t && !PLACEHOLDER.test(t) && f._opts.some((o) => o.label === t)) v = t;
      } else if (el.tagName === 'SELECT') {
        const o = el.selectedOptions[0];
        if (o && el.selectedIndex > 0 && o.value !== '' && !PLACEHOLDER.test(norm(o.textContent))) v = norm(o.label || o.textContent);
      } else if (['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'combobox'].includes(f.type) && !f._editable) {
        v = norm(el.value);
      } else if (f._editable) {
        v = norm(el.innerText);
      }
      if (v) f._value = v.slice(0, 300);
    }
    return fields;
  };

  const APP_HINT = /e-?mail|phone|mobile|first.?name|last.?name|full.?name|resume|cv\b|cover.?letter|linkedin|apply|application/i;
  // Newsletter / job-alert / talent-community sign-ups and sign-in boxes look like short forms; they are not applications.
  const NOT_APP_RE = /newsletter|job alerts?|talent (community|network|pool)|subscribe|sign up for|stay (in touch|connected)|get notified|sign ?in|log ?in|create (an |your )?account|continue with (google|apple|facebook|linkedin|email)|forgot (your )?password/i;
  const notApplication = (container, fields) =>
    fields.length <= 3 && !fields.some((f) => f.type === 'file' || f.type === 'textarea') && NOT_APP_RE.test((container.innerText || '').slice(0, 1500));
  const appLikeGeneric = (fields, container) => {
    if (inFlow && fields.length >= 1) return true;
    if (notApplication(container, fields)) return false;
    const hint = fields.some((f) => ['email', 'tel', 'file'].includes(f.type) || APP_HINT.test(f.label) || APP_HINT.test(f.id));
    // a short form without a resume field is more likely a sign-up box than the application
    return hint && (fields.some((f) => f.type === 'file') || fields.length >= 3);
  };

  const ATS_SELECTORS = [
    ['greenhouse', '#application_form, form#application-form, #main_fields'],
    ['lever', 'form.application-form, .application-form, form[action*="apply"]'],
    ['ashby', '[class*="ashby-application-form"] form, form[class*="ashby-application-form"], [class*="ashby-application-form"]'],
  ];

  let chosen = null;
  // 1. An open dialog with questions (LinkedIn Easy Apply, Indeed, custom modals)
  const dialogs = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]')].filter(visible);
  for (const d of dialogs.reverse()) {
    // cookie banners and preference centres are dialogs too
    if (/cookie|consent preferences|privacy preference|onetrust/i.test(`${d.id} ${d.className} ${d.getAttribute('aria-label') || ''} ${(d.innerText || '').slice(0, 300)}`)) continue;
    const fields = await collect(d);
    if (!inFlow && notApplication(d, fields)) continue; // sign-in / sign-up modals (not once inside an application)
    const appish = /apply|application|resume|question/i.test(d.innerText || '') || fields.some((f) => APP_HINT.test(f.label));
    if (fields.length && appish && (!chosen || fields.length > chosen.fields.length)) {
      chosen = { container: d, kind: 'dialog', fields, appLike: true };
    }
  }
  // 2. Known ATS forms
  if (!chosen) {
    for (const [kind, sel] of ATS_SELECTORS) {
      // Several nodes can match (Ashby's "autofill from resume" box comes
      // first); the real form is the one with the most fields.
      for (const node of document.querySelectorAll(sel)) {
        const container = node.closest('form') || node;
        const fields = await collect(container);
        if (fields.length > 0 && (!chosen || fields.length > chosen.fields.length)) {
          chosen = { container, kind, fields, appLike: true };
        }
      }
      if (chosen) break;
    }
  }
  // 3. Any form, else the page
  if (!chosen) {
    let best = null;
    for (const form of document.querySelectorAll('form')) {
      if (form.matches('[role="search"]')) continue;
      const fields = await collect(form);
      if (notApplication(form, fields)) continue;
      if (!best || fields.length > best.fields.length) best = { container: form, kind: 'generic', fields };
    }
    if (!best || best.fields.length < 3) {
      // no form, or only a small one (a "share by e-mail" box) while the application's
      // fields sit outside any <form> (Teamtailor): the page's fields win when there are clearly more
      const fields = await collect(document.body);
      if (fields.length >= 1 && (!best || best.fields.length === 0 || fields.length >= best.fields.length + 3)) best = { container: document.body, kind: 'body', fields };
    }
    if (best) {
      best.appLike = appLikeGeneric(best.fields, best.container);
      chosen = best;
    }
  }
  // collect() marks every visited container; re-mark only the chosen one
  for (const el of document.querySelectorAll('[data-eh-field]')) {
    if (!chosen || !chosen.container.contains(el)) {
      el.removeAttribute(MARK);
      el.removeAttribute(OPT);
    }
  }
  if (chosen && chosen.appLike) {
    // collect() on other containers may have overwritten marks in the chosen one; redo it
    chosen.fields = await collect(chosen.container);
    chosen.container.setAttribute('data-eh-form', '1');
  }

  // ---- "Apply" control ----------------------------------------------------
  let apply = null;
  if (!chosen || !chosen.appLike) {
    const APPLY_RE =
      /^\s*(easy apply|apply|apply now|quick apply|1-click apply|apply for this (job|position|role)|apply to this (job|position|role)|apply online|apply on (the )?company (website|site)|apply externally|continue to apply|start (your |my )?application|begin application|i'?m interested|interested|(apply|continue|proceed) as (a )?guest|guest (apply|application)|(apply|continue) without (an )?(account|signing in|registering)|apply manually)\s*(to [\w .,&-]{1,60})?\s*[\u203a\u00bb\u2192>]?\s*$/i;
    const GUEST_RE = /guest|without (an )?(account|signing in|registering)|apply manually/i;
    const cands = [...document.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]')];
    const score = (t) => (GUEST_RE.test(t) ? -1 : /easy apply|quick apply|1-click/i.test(t) ? 0 : /company/i.test(t) ? 2 : 1);
    const found = cands
      .map((el) => ({ el, t: norm(el.tagName === 'INPUT' ? el.value : el.innerText || el.textContent) || norm(el.getAttribute('aria-label')) }))
      .filter(({ el, t }) => t && APPLY_RE.test(t) && visible(el) && !el.disabled)
      .sort((a, b) => score(a.t) - score(b.t));
    // LinkedIn in any display language: the classic "jobs-apply-button", or (2026 layout) the
    // button with LinkedIn's own logo icon (Easy Apply). Its label is in the member's language.
    if (!found.length && /(^|\.)linkedin\.com$/.test(location.hostname)) {
      const li = [...document.querySelectorAll('button.jobs-apply-button, a.jobs-apply-button, button:has(svg[id^="inbug"])')].find(
        (el) => visible(el) && !el.disabled && !el.closest('header, nav, [role="dialog"], dialog'),
      );
      if (li) found.push({ el: li, t: norm(li.getAttribute('aria-label') || li.innerText) || 'Apply' });
    }
    // "You're leaving LinkedIn / continue to the company site" dialogs after an
    // external Apply: their Continue comes first (the page's Apply is still behind them).
    for (const d of [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]')].filter(visible)) {
      if (!/leav(e|ing)|external|company('s)? (site|website)|continue to (apply|the application)|share your profile/i.test(d.innerText || '')) continue;
      const b = [...d.querySelectorAll('a, button, [role="button"]')].find(
        (x) => visible(x) && /^(continue|continue to apply|continue to (the )?(company )?(site|website)|apply|yes|ok|proceed)$/i.test(norm(x.innerText || x.getAttribute('aria-label'))),
      );
      if (b) found.unshift({ el: b, t: norm(b.innerText || b.getAttribute('aria-label')) });
    }
    if (found.length) {
      const { el, t } = found[0];
      el.setAttribute('data-eh-apply', '1');
      const href = el.tagName === 'A' ? el.href : '';
      apply = {
        text: t,
        href: /^https?:/i.test(href) && !/#$/.test(el.getAttribute('href') || '') && el.target !== '_blank' ? href : '',
        newTab: el.tagName === 'A' && el.target === '_blank',
        guest: GUEST_RE.test(t),
      };
    }
  }

  const appLike = !!(chosen && chosen.appLike);
  return {
    appLike,
    containerKind: chosen ? chosen.kind : null,
    fields: appLike ? chosen.fields : [],
    apply,
    controlCount: document.querySelectorAll('input:not([type="hidden"]),select,textarea').length,
  };
}

/** In-page: read current values of marked fields to find required ones still empty. */
export function readFieldStates(ids) {
  const q = (id) => document.querySelectorAll('[data-eh-field="' + id.replace(/["\\]/g, '\\$&') + '"]');
  const out = {};
  for (const id of ids) {
    const els = [...q(id)];
    if (els.length === 0) {
      out[id] = { present: false, empty: true };
      continue;
    }
    const el = els[0];
    let empty;
    if (el.getAttribute('role') === 'radio' || el.getAttribute('role') === 'checkbox') {
      empty = !els.some((e) => e.getAttribute('aria-checked') === 'true');
    } else if (el.tagName === 'BUTTON' && el.getAttribute('aria-haspopup') === 'listbox') {
      empty = /^(select|choose|select one|please select|--)?$/i.test((el.innerText || '').trim());
    } else if (el.getAttribute('role') === 'combobox' && el.tagName !== 'INPUT') {
      empty = /^(select|choose|select one|please select|--)?$/i.test((el.innerText || '').trim());
    } else if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') {
      empty = !els.some((b) => b.getAttribute('aria-pressed') === 'true' || /(^|[\s_-])(active|selected)/i.test(b.className || ''));
    } else if (el.isContentEditable) {
      empty = !(el.innerText || '').trim();
    } else if (el.getAttribute('role') === 'combobox') {
      // the widget's own wrapper: grow while it still holds only this combobox
      let box = el;
      for (let i = 0; i < 6 && box.parentElement && box.parentElement.querySelectorAll('[role="combobox"]').length === 1; i++) {
        box = box.parentElement;
      }
      const sv = box.querySelector('[class*="single-value" i], [class*="multi-value" i]');
      empty = !String(el.value || '').trim() && !(sv && sv.textContent.trim());
    } else if (el.tagName === 'SELECT') {
      empty = ![...el.selectedOptions].some((o) => o.value !== '');
    } else if (el.type === 'radio' || el.type === 'checkbox') {
      empty = !els.some((e) => e.checked);
    } else if (el.type === 'file') {
      empty = !(el.files && el.files.length > 0) && !el.closest('[data-eh-form]')?.querySelector('[class*="file-name" i], [class*="filename" i], [class*="uploaded" i]');
    } else {
      empty = !String(el.value || '').trim();
    }
    out[id] = { present: true, empty };
  }
  return out;
}

/**
 * In-page: find and mark the button that moves the application on: the final
 * submit, or "Next"/"Continue"/"Review" of a multi-step form. Prefers the
 * marked form (or open dialog). Returns { kind: 'submit' | 'next', text } or null.
 */
export function markSubmitButton() {
  document.querySelectorAll('[data-eh-submit]').forEach((e) => e.removeAttribute('data-eh-submit'));
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : el.getClientRects().length > 0);
  const scopes = [];
  const form = document.querySelector('[data-eh-form]');
  if (form) scopes.push(form, form.closest('form'), form.closest('[role="dialog"], dialog'), form.parentElement?.parentElement);
  const dialog = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]')].filter(visible).pop();
  if (dialog) scopes.push(dialog);
  scopes.push(document);
  const SUBMIT_RE =
    /^(submit|submit application|submit your application|submit my application|send application|send|apply|apply now|finish|complete( application)?|done applying|submit & apply|confirm and submit|submit and apply)$/i;
  const NEXT_RE =
    /^(next|next step|next page|continue|continue to next step|save (and|&) continue|save (and|&) next|review|review application|review your application|proceed|continue application|save)$/i;
  const textOf = (b) => norm(b.tagName === 'INPUT' ? b.value : b.innerText || b.textContent) || norm(b.getAttribute('aria-label'));
  // Outside a form or dialog, page chrome is not a form button: LinkedIn's "Save" (bookmark the job),
  // "Apply" on the job card, notification toasts.
  const CHROME = 'header, nav, footer, [class*="toast" i], [class*="jobs-save" i], [class*="top-card" i], [class*="job-details-jobs-unified-top-card" i], [data-view-name*="job-save" i]';
  for (const scope of scopes.filter(Boolean)) {
    const buttons = [...scope.querySelectorAll('button, input[type="submit"], [role="button"], a[role="button"]')].filter(
      (b) =>
        visible(b) &&
        !b.disabled &&
        b.getAttribute('aria-disabled') !== 'true' &&
        // closing, cancelling or going back is never the form's Submit / Next
        !/^(close|cancel|dismiss|back|previous|go back|discard|no thanks|not now)\b|\bclose (modal|dialog|window)\b/i.test(textOf(b) + ' ' + (b.getAttribute('aria-label') || '')) &&
        !(scope === document && (b.closest(CHROME) || /^(save|saved|apply|easy apply)\b/i.test(textOf(b)) || /\bsave\b.*\bjob\b|\bunsave\b/i.test(b.getAttribute('aria-label') || ''))),
    );
    const label = (b) => [textOf(b), norm(b.getAttribute('aria-label'))].filter(Boolean);
    const submit =
      buttons.find((b) => label(b).some((t) => SUBMIT_RE.test(t))) ||
      buttons.find((b) => /submit/i.test(b.getAttribute('aria-label') || '') || b.getAttribute('data-qa') === 'btn-submit');
    const next = buttons.find((b) => label(b).some((t) => NEXT_RE.test(t) || /^continue to next step|^review your application/i.test(t)));
    const typed = buttons.find((b) => b.type === 'submit' && !/search|filter|sign ?in|log ?in/i.test(textOf(b)));
    const btn = submit || next || typed;
    if (btn) {
      btn.setAttribute('data-eh-submit', '1');
      const kind = submit || (!next && typed && !NEXT_RE.test(textOf(btn))) ? 'submit' : 'next';
      return { kind, text: textOf(btn) };
    }
  }
  return null;
}
