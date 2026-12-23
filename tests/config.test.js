import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decide, needsAgent } from '../extension/src/plan.js';
import { knowledgeAnswer, resolve } from '../extension/src/resolve.js';
import { llmAnswers, profileFrom } from '../extension/src/api.js';
import { configProblems, mergeSettings } from '../extension/src/config.js';

const opts = (...labels) => labels.map((label, index) => ({ label, value: label, index }));
const field = (id, label, type, extra = {}) => ({ id, label, type, required: true, options: (extra._opts || []).map((o) => o.label), _group: false, _multiple: false, _opts: [], ...extra });
const ctx = { settings: { acceptConsents: true, fallbackText: 'x' }, bank: {}, profile: {}, job: {} };

test('fields the site filled in are kept, and the agent is not asked about them', () => {
  const phone = field('phone', 'Mobile phone number', 'tel', { _value: '+91 98765 43210' });
  const email = field('email', 'Email address', 'select', { _opts: opts('a@example.com'), _value: 'a@example.com' });
  const plan = decide([phone, email], [], ctx);
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.pending, []);
  assert.equal(needsAgent(phone, ctx), false);
  // a re-fill after the site rejected it does redo it
  const again = decide([phone], [{ id: 'phone', kind: 'value', value: '9876543210' }], ctx, new Set(['phone']));
  assert.equal(again.steps[0].text, '9876543210');
});

test('knowledge.json answers text boxes and lists, before the bank and the agent', () => {
  const kb = { answers: [{ match: 'proficien.{0,40}english', answer: 'Professional working proficiency', options: ['Professional', 'Fluent'] }, { match: 'bachelor', answer: 'Yes' }] };
  const list = field('en', 'What is your level of proficiency in English?', 'select', { options: ['None', 'Conversational', 'Professional', 'Native or bilingual'] });
  assert.equal(knowledgeAnswer(list, kb), 'Professional');
  const yes = field('ba', "Have you completed the following level of education: Bachelor's Degree?", 'radio', { options: ['Yes', 'No'] });
  const r = resolve(yes, { ...ctx, knowledge: kb, bank: { [yes.label.toLowerCase()]: 'No' } });
  assert.equal(r.value, 'Yes');
  assert.equal(r.source, 'knowledge');
  assert.equal(needsAgent(yes, { ...ctx, knowledge: kb }), false);
  assert.equal(knowledgeAnswer(field('x', 'Unrelated question', 'text'), kb), null);
});

test('the shipped knowledge.json is valid and its patterns compile', () => {
  const kb = JSON.parse(fs.readFileSync(new URL('../extension/knowledge.json', import.meta.url), 'utf8'));
  for (const e of kb.answers) assert.doesNotThrow(() => new RegExp(e.match, 'i'), e.match);
  JSON.parse(fs.readFileSync(new URL('../extension/config.example.json', import.meta.url), 'utf8'));
});

test('settings: defaults < saved values < config.json (the file is the source of truth)', () => {
  const s = mergeSettings(
    { linksToken: 'cfg', apiToken: 'cfg-api', _readme: 'x', profile: { phone: '1', email: 'e' }, typeDefaults: { text: 'Manager' } },
    { linksToken: '', apiToken: 'saved', jobTimeoutSecs: 480, keywords: 'rust', profile: { phone: '' } },
  );
  assert.equal(s.linksToken, 'cfg');
  assert.equal(s.apiToken, 'cfg-api');
  assert.equal(s.keywords, 'rust'); // not in config.json: the saved value
  assert.deepEqual(s.typeDefaults, { text: 'Manager', integer: 1, decimal: 1 });
  assert.equal(s.useAgent, false);
  assert.equal(s.useLlm, false);
  assert.equal(s._readme, undefined);
  assert.equal(s.profile.phone, '1');
  assert.equal(s.llmBaseUrl, 'https://api.groq.com/openai/v1');
  assert.deepEqual(configProblems(s, true), []);
  assert.equal(configProblems(mergeSettings({}, {}), false).length, 3);
});

test('profile facts fall back to config.json when the agent does not answer', () => {
  const p = profileFrom([], { profile: { fullName: 'Asha Rao', phone: '+91 1', email: 'a@x', years: 8, location: 'Pune' } });
  assert.equal(p.first, 'Asha');
  assert.equal(p.last, 'Rao');
  assert.equal(p.phone, '+91 1');
  assert.equal(p.years, 8);
});

test('llmAnswers asks an OpenAI-compatible API and keeps answers for known fields only', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: JSON.parse(init.body), auth: init.headers.authorization };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"answers":[{"id":"a","value":"Yes"},{"id":"zz","value":"1"},{"id":"b","value":""}]}' } }] }) };
  };
  const s = { llmApiKey: 'k', llmBaseUrl: 'https://api.example/v1/', llmModel: 'm', llmReasoningEffort: 'low' };
  const out = await llmAnswers(s, { profile: { fullName: 'A' }, job: { title: 'Dev' } }, [{ id: 'a', label: 'Remote?', type: 'radio', options: ['Yes', 'No'] }, { id: 'b', label: 'Why?', type: 'text' }], fetchImpl);
  assert.deepEqual(out, [{ id: 'a', kind: 'value', value: 'Yes', source: 'llm' }]);
  assert.equal(sent.url, 'https://api.example/v1/chat/completions');
  assert.equal(sent.auth, 'Bearer k');
  assert.equal(sent.body.model, 'm');
  assert.match(sent.body.messages[0].content, /Remote\?/);
  assert.deepEqual(await llmAnswers({ llmApiKey: '' }, {}, [{ id: 'a', label: 'x' }], fetchImpl), []);
});

test('LinkedIn number questions drawn as text boxes get a bare number', async () => {
  const { resolve: r, wantsNumber } = await import('../extension/src/resolve.js');
  const s = { currentSalary: '55 LPA', salaryInrLakh: 55, noticePeriod: '0 days', fallbackText: 'x' };
  const ask = (label) => r({ label, type: 'text', required: true, options: [] }, { settings: s, profile: { years: 15 }, job: { location: 'Bengaluru, India' } }).value;
  assert.equal(ask('What is your Current CTC per annum?'), '5500000');
  assert.equal(ask('What is your Expected  CTC per annum?'), '5500000');
  assert.equal(ask('Expected CTC (in lakhs)'), '55');
  assert.equal(ask('What is your Notice period in days?'), '0');
  assert.equal(wantsNumber({ label: 'Why do you want this job?', type: 'text' }), false);
  assert.equal(wantsNumber({ label: 'Notice period in days', type: 'select', options: ['15 days'] }), false);
});

test('answers by data type and config facts when nothing else answers', async () => {
  const { resolve: r } = await import('../extension/src/resolve.js');
  const settings = { currentSalaryInr: 5500000, expectedSalaryInr: 6500000, noticePeriod: '0 days', acceptConsents: true, fallbackText: 'sentence', typeDefaults: { text: 'Python', integer: 1, decimal: 1 } };
  const profile = { years: 12, email: 'a@x', phone: '98', currentCompany: 'Acme', currentTitle: 'Lead Engineer', lastWorkingDay: '2026-06-19', skills: 'Python, AWS' };
  const job = { location: 'Bengaluru, India' };
  const ask = (label, type = 'text', options = [], extra = {}) => r({ label, type, required: true, options, ...extra }, { settings, profile, job }).value;
  assert.equal(ask('Expected CTC (in lakhs)'), '65');
  assert.equal(ask('Expected monthly salary (INR)', 'number'), '541667');
  assert.equal(ask('Expected CTC', 'select', ['10-20 Lacs', '40-60 Lacs', '60-80 Lacs']), '60-80 Lacs');
  assert.equal(ask('What is your last working day?'), '19/06/2026');
  assert.equal(ask('Last working day', 'text', [], { _placeholder: 'MM/DD/YYYY' }), '06/19/2026');
  assert.equal(ask('Last working day', 'date'), '2026-06-19');
  assert.equal(ask('Current company name'), 'Acme');
  assert.equal(ask('Current designation'), 'Lead Engineer');
  assert.equal(ask('Which tools do you use?'), 'Python');
  assert.equal(ask('Why do you want to join us?', 'textarea'), 'sentence');
  assert.equal(ask('How many projects have you led?'), '1');
  assert.equal(ask('Rate your SQL skills on a scale of 1-5', 'number'), '4');
  assert.equal(ask('Rate yourself out of 10', 'number'), '8');
  assert.equal(ask('CGPA', 'number'), '1');
  assert.match(ask('Some date field', 'date'), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(ask('Pick one', 'select', ['Alpha', 'Beta']), 'Alpha');
  assert.equal(ask('Are you comfortable with X?', 'radio', ['Yes', 'No']), 'Yes');
  assert.equal(ask('Alternate phone', 'tel'), '98');
  assert.equal(ask('Skills', 'combobox'), 'Python');
});
