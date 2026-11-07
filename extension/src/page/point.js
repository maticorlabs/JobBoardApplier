// In-page helpers for real (trusted) input: they only find where to click.
// The clicks and key presses themselves go through the Chrome DevTools
// Protocol (background.js), because widgets built on React and similar
// (react-select, LinkedIn's radios, Workday) ignore synthetic DOM events.
// Each function is self-contained (serialised by chrome.scripting).

/**
 * Viewport point of a marked field, or of its option `index`. A control that
 * is hidden or zero-sized (styled radios, checkboxes) is clicked on its label.
 */
export function pointOf(id, index) {
  const esc = (v) => String(v).replace(/["\\]/g, '\\$&');
  let el = document.querySelector('[data-eh-field="' + esc(id) + '"]' + (index === undefined || index === null ? '' : '[data-eh-opt="' + index + '"]'));
  if (!el) return null;
  const usable = (n) => {
    if (!n) return false;
    const r = n.getBoundingClientRect();
    const cs = getComputedStyle(n);
    return r.width >= 4 && r.height >= 4 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  if (!usable(el)) {
    const alt = (el.labels && el.labels[0]) || el.closest('label') || (el.id && document.querySelector('label[for="' + esc(el.id) + '"]')) || el.parentElement;
    if (usable(alt)) el = alt;
  }
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  // the left part of a wide control (the text, not a clear button on the right)
  const x = r.left + Math.min(r.width / 2, 24);
  return { x: Math.round(x), y: Math.round(r.top + r.height / 2) };
}

/** Select the text of a marked input so typing replaces it. */
export function selectText(id) {
  const el = document.querySelector('[data-eh-field="' + String(id).replace(/["\\]/g, '\\$&') + '"]');
  if (!el) return false;
  el.focus();
  if (typeof el.select === 'function') el.select();
  return true;
}

/**
 * The options of the dropdown that is open now: [{ text, x, y }], nearest to
 * the field first. Covers role=option lists and class-named menus
 * (react-select "select__option", Workday, custom ones).
 */
export function openOptions(id) {
  const vis = (n) => {
    const r = n.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(n);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05 && r.bottom > 0 && r.top < innerHeight;
  };
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const field = id ? document.querySelector('[data-eh-field="' + String(id).replace(/["\\]/g, '\\$&') + '"]') : null;
  const own = field && (field.getAttribute('aria-controls') || field.getAttribute('aria-owns'));
  let nodes = [];
  if (own) {
    const lb = document.getElementById(own);
    if (lb) nodes = [...lb.querySelectorAll('[role="option"]')];
  }
  if (!nodes.length) nodes = [...document.querySelectorAll('[role="option"]')];
  if (!nodes.filter(vis).length) {
    nodes = [...document.querySelectorAll('[class*="option" i]')].filter(
      (n) => !/options|optional|option-?group|options?-?list|option-?container/i.test(n.className) && n.closest('[class*="menu" i], [class*="dropdown" i], [class*="popover" i], [class*="listbox" i], [role="listbox"]'),
    );
  }
  const fr = field ? field.getBoundingClientRect() : null;
  const out = [];
  for (const n of nodes) {
    if (!vis(n) || n.getAttribute('aria-disabled') === 'true') continue;
    const text = norm(n.innerText || n.textContent);
    if (!text) continue;
    const r = n.getBoundingClientRect();
    out.push({ text, x: Math.round(r.left + Math.min(r.width / 2, 40)), y: Math.round(r.top + r.height / 2), d: fr ? Math.abs(r.top - fr.bottom) : 0 });
  }
  // several open lists (a phone-code picker and this one): the one nearest the field
  out.sort((a, b) => a.d - b.d);
  const seen = new Set();
  return out.filter((o) => (seen.has(o.text) ? false : seen.add(o.text))).slice(0, 300);
}

/** Viewport point of the button markSubmitButton() marked. */
export function pointOfSubmit() {
  const el = document.querySelector('[data-eh-submit]');
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}
