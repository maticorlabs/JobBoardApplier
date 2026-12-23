// Shared behaviour for the mock application sites: custom widgets like the
// ones real ATSs use, posting to /submit/<site>, validation errors from the
// server, and a confirmation screen.

const Kit = (() => {
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const text = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();

  /** Workday-style dropdown: a button that opens a listbox of options. */
  function listbox(btn, options) {
    const id = `${btn.id || btn.dataset.name}-listbox`;
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-controls', id);
    btn.type = 'button';
    if (!btn.textContent.trim()) btn.textContent = 'Select One';
    let ul = null;
    const close = () => {
      ul?.remove();
      ul = null;
      btn.setAttribute('aria-expanded', 'false');
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (ul) return close();
      ul = document.createElement('ul');
      ul.id = id;
      ul.setAttribute('role', 'listbox');
      ul.className = 'kit-listbox';
      for (const o of options) {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.textContent = o;
        li.addEventListener('click', (ev) => {
          ev.stopPropagation();
          btn.textContent = o;
          btn.dataset.value = o;
          btn.removeAttribute('aria-invalid');
          close();
        });
        ul.append(li);
      }
      btn.after(ul);
      btn.setAttribute('aria-expanded', 'true');
    });
    btn.addEventListener('keydown', (e) => e.key === 'Escape' && close());
    document.addEventListener('click', close);
  }

  /** Type-ahead combobox: suggestions appear after typing (react-select style). */
  function combo(input, options) {
    const id = `${input.id}-options`;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', id);
    let ul = null;
    const close = () => {
      ul?.remove();
      ul = null;
    };
    input.addEventListener('input', () => {
      close();
      const q = input.value.trim().toLowerCase();
      if (!q) return;
      const hits = options.filter((o) => o.toLowerCase().includes(q.split(',')[0].trim()));
      if (!hits.length) return;
      ul = document.createElement('ul');
      ul.id = id;
      ul.setAttribute('role', 'listbox');
      ul.className = 'kit-listbox';
      for (const o of hits) {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.textContent = o;
        li.addEventListener('click', () => {
          input.value = o;
          input.dataset.value = o;
          close();
        });
        ul.append(li);
      }
      setTimeout(() => input.after(ul), 300); // suggestions arrive a little later, like a network lookup
    });
    input.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  }

  /**
   * react-select clone (new Greenhouse boards): the input opens a menu on
   * mousedown / ArrowDown, filters while typing, and after a pick shows the
   * value in a "single-value" div and clears the input.
   */
  function select(input, options, { trusted = false } = {}) {
    // trusted: like the real Greenhouse 2026 board, synthetic events are ignored and the
    // options are plain divs ("select__option", no role) without aria-controls
    const real = (fn) => (e) => (!trusted || e.isTrusted ? fn(e) : undefined);
    const id = `${input.id}-listbox`;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-autocomplete', 'list');
    input.autocomplete = 'off';
    const wrap = input.parentElement;
    const sv = document.createElement('div');
    sv.className = 'select__single-value';
    wrap.prepend(sv);
    let menu = null;
    const close = () => {
      menu?.remove();
      menu = null;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-controls');
    };
    const open = () => {
      close();
      const q = input.value.trim().toLowerCase();
      menu = document.createElement('div');
      menu.id = id;
      if (!trusted) menu.setAttribute('role', 'listbox');
      menu.className = 'kit-listbox select__menu';
      for (const o of options.filter((x) => !q || x.toLowerCase().includes(q))) {
        const d = document.createElement('div');
        if (!trusted) d.setAttribute('role', 'option');
        d.className = 'select__option';
        d.id = `${id}-${options.indexOf(o)}`;
        d.textContent = o;
        d.addEventListener('mousedown', (e) => e.preventDefault());
        d.addEventListener('click', () => {
          input.dataset.value = o;
          sv.textContent = o;
          input.value = '';
          input.removeAttribute('aria-invalid');
          close();
        });
        menu.append(d);
      }
      if (!menu.children.length) menu.innerHTML = '<div class="select__menu-notice">No options</div>';
      wrap.append(menu);
      input.setAttribute('aria-expanded', 'true');
      if (!trusted) input.setAttribute('aria-controls', id);
    };
    input.addEventListener('mousedown', real(open));
    input.addEventListener('click', real(() => !menu && open()));
    input.addEventListener('input', real(open));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && !menu) open();
      if (e.key === 'Escape') close();
    });
    input.addEventListener('blur', () => setTimeout(close, 150));
  }

  /**
   * Native radios that take only real clicks (LinkedIn-like): a synthetic
   * click is undone, as React re-renders from its own state.
   */
  function trustedRadios(name) {
    for (const r of $$(`input[type="radio"][name="${name}"]`)) {
      r.addEventListener('click', (e) => {
        if (!e.isTrusted) e.preventDefault();
      });
    }
  }

  /** role=radiogroup of role=radio items. */
  function ariaRadios(group) {
    group.setAttribute('role', 'radiogroup');
    for (const r of $$('[role="radio"]', group)) {
      r.setAttribute('aria-checked', 'false');
      r.tabIndex = 0;
      r.addEventListener('click', () => {
        for (const x of $$('[role="radio"]', group)) x.setAttribute('aria-checked', String(x === r));
        group.removeAttribute('aria-invalid');
      });
    }
  }

  function ariaCheckbox(el) {
    el.setAttribute('role', 'checkbox');
    el.setAttribute('aria-checked', 'false');
    el.tabIndex = 0;
    const toggle = () => el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true'));
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => (e.key === ' ' ? (e.preventDefault(), toggle()) : 0));
  }

  /**
   * React-style controlled inputs: the value only "sticks" when an input
   * event arrives (a plain `el.value = x` is reverted on the next render).
   */
  function controlled(root) {
    for (const el of $$('input[data-controlled], textarea[data-controlled]', root)) {
      let state = el.value;
      el.addEventListener('input', () => (state = el.value));
      el.addEventListener('blur', () => {
        if (el.value !== state) el.value = state;
      });
    }
  }

  /** The values of the custom widgets, by data-name. */
  function customValues(root) {
    const out = {};
    for (const el of $$('[data-name]', root)) {
      const name = el.dataset.name;
      if (el.getAttribute('role') === 'radiogroup') {
        const on = $$('[role="radio"]', el).find((r) => r.getAttribute('aria-checked') === 'true');
        out[name] = on ? text(on) : '';
      } else if (el.getAttribute('role') === 'checkbox') {
        out[name] = el.getAttribute('aria-checked') === 'true' ? 'true' : '';
      } else if (el.getAttribute('aria-haspopup') === 'listbox') {
        out[name] = el.dataset.value || '';
      } else if (el.isContentEditable) {
        out[name] = text(el);
      } else if (el.dataset.value !== undefined) {
        out[name] = el.dataset.value;
      } else if ('value' in el) {
        out[name] = el.value;
      }
    }
    return out;
  }

  function showErrors(root, errors) {
    $$('.error', root).forEach((e) => e.remove());
    $$('[aria-invalid="true"]', root).forEach((e) => e.removeAttribute('aria-invalid'));
    for (const [name, msg] of Object.entries(errors)) {
      const el = root.querySelector(`[name="${name}"], [data-name="${name}"]`);
      const div = document.createElement('div');
      div.className = 'error';
      div.textContent = msg;
      if (el) {
        el.setAttribute('aria-invalid', 'true');
        (el.closest('.field') || el.parentElement).append(div);
      } else root.prepend(div);
    }
  }

  /** Collect the form (native fields, files and custom widgets) and post it. Returns the server's answer. */
  async function post(site, root) {
    const fd = root.tagName === 'FORM' ? new FormData(root) : new FormData();
    if (root.tagName !== 'FORM') {
      for (const el of $$('input, select, textarea', root)) {
        if (!el.name || ((el.type === 'radio' || el.type === 'checkbox') && !el.checked)) continue;
        if (el.type === 'file') for (const f of el.files) fd.append(el.name, f);
        else fd.append(el.name, el.value);
      }
    }
    for (const [k, v] of Object.entries(customValues(root))) fd.set(k, v);
    const r = await fetch(`/submit/${site}`, { method: 'POST', body: fd });
    return r.json();
  }

  /** Bind a single-page form: submit → errors or the confirmation. */
  function bind(form, site, confirmation) {
    controlled(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await post(site, form);
      if (!r.ok) return showErrors(form, r.errors);
      const box = form.closest('[data-page]') || form;
      box.innerHTML = confirmation;
    });
  }

  return { listbox, combo, select, trustedRadios, ariaRadios, ariaCheckbox, controlled, customValues, showErrors, post, bind, $$ };
})();
window.Kit = Kit;
