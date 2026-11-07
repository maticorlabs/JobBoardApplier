// Chat-style questionnaires (Naukri's apply chatbot and similar): one question
// at a time in a drawer, answered by typing into a contenteditable box or by
// picking a chip, then pressing Save/Send. Serialised into the page, so each
// function is self-contained.

/** The open chat questionnaire's current question, or null. */
export function readChat() {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const CHAT_SEL = '[class*="chatbot" i], [class*="chat-bot" i], [class*="questionnaire" i], [class*="chatDrawer" i], [class*="chat_drawer" i], [data-chat], [aria-label*="chat" i]';
  const box = [...document.querySelectorAll(CHAT_SEL)].filter(visible).sort((a, b) => b.querySelectorAll('*').length - a.querySelectorAll('*').length)[0];
  if (!box) return null;
  document.querySelectorAll('[data-eh-chat]').forEach((e) => e.removeAttribute('data-eh-chat'));
  // the latest bot message
  const msgs = [...box.querySelectorAll('[class*="botMsg" i], [class*="bot-msg" i], [class*="bot_message" i], [class*="botItem" i], [class*="question" i], [data-role="bot"]')]
    .filter((m) => visible(m) && norm(m.innerText))
    .filter((m) => !m.querySelector('[class*="botMsg" i], [class*="bot-msg" i], [data-role="bot"]'));
  const question = norm(msgs.length ? msgs[msgs.length - 1].innerText : '');
  if (!question) return null;
  const radios = [...box.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [class*="chip" i]:not(:has(*[class*="chip" i]))')].filter(
    (e) => visible(e) || visible(e.parentElement),
  );
  const editable = [...box.querySelectorAll('[contenteditable="true"], textarea, input[type="text"], input:not([type])')].filter(visible).pop();
  const labelOf = (e) => norm(e.labels?.[0]?.innerText || e.getAttribute('aria-label') || e.innerText || e.value || e.parentElement?.innerText);
  const options = [];
  radios.forEach((r, i) => {
    r.setAttribute('data-eh-chat', `opt-${i}`);
    options.push(labelOf(r));
  });
  if (editable) editable.setAttribute('data-eh-chat', 'input');
  const send = [...box.querySelectorAll('button, [role="button"], [class*="send" i]')]
    .filter(visible)
    .find((b) => /^(save|send|submit|next|continue|done|ok)$/i.test(norm(b.innerText || b.getAttribute('aria-label'))) || /send/i.test(b.className || ''));
  if (send) send.setAttribute('data-eh-chat', 'send');
  const multi = radios.some((r) => r.type === 'checkbox' || r.getAttribute('role') === 'checkbox');
  return {
    question,
    type: radios.length ? (multi ? 'checkbox' : 'radio') : 'text',
    options: options.filter(Boolean),
    hasInput: !!editable,
    hasSend: !!send,
    count: msgs.length,
  };
}

/** Answer the current chat question (option indexes or text) and send it. */
export async function answerChat(answer) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (k) => document.querySelector(`[data-eh-chat="${k}"]`);
  if (answer.indexes?.length) {
    for (const i of answer.indexes) q(`opt-${i}`)?.click();
  } else {
    const el = q('input');
    if (!el) return 'no input box';
    el.focus();
    if (el.isContentEditable) {
      el.textContent = answer.text;
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, answer.text);
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: answer.text }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  await sleep(200);
  const send = q('send');
  if (send && !send.disabled) send.click();
  else if (!answer.indexes?.length) {
    q('input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  }
  return null;
}
