import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsAgent, reusableAnswer } from '../extension/src/plan.js';
import { createApi } from '../extension/src/api.js';
import { bankKey } from '../extension/src/resolve.js';

const S = { acceptConsents: true, needsSponsorship: 'no', authorizedCountries: 'India', criminalRecord: 'no', noticePeriod: '0 days', currentSalary: '55 LPA', salaryInrLakh: 55, fallbackText: 'Happy to discuss.' };
const profile = { fullName: 'Asha Rao', first: 'Asha', last: 'Rao', email: 'a@example.com', phone: '+91 98765 43210', years: 8, location: 'Bengaluru, India', linkedin: 'https://linkedin.com/in/asha' };
const ctx = (over = {}) => ({ settings: S, bank: {}, profile, job: { location: 'Bengaluru, India', company: 'Acme', title: 'Backend Engineer' }, ...over });
const f = (label, type = 'text', options = [], required = true) => ({ id: label, label, type, options, required });

test('facts are answered locally, open questions go to the agent', () => {
  const local = [
    f('First name'), f('Email', 'email'), f('Phone', 'tel'), f('LinkedIn profile'),
    f('Current CTC', 'number'), f('Expected CTC'), f('Notice period', 'select', ['Immediate', '30 days']),
    f('Will you require visa sponsorship?', 'radio', ['Yes', 'No']), f('I agree to the privacy policy', 'checkbox'),
    f('How did you hear about us?', 'select', ['LinkedIn', 'Other']), f('Total years of experience', 'number'),
    f('Gender', 'select', ['Male', 'Female', 'Decline to answer']), f('Social Security Number'),
    f('Are you willing to work night shifts?', 'radio', ['Yes', 'No']), f('Resume', 'file'),
    f('Preferred team', 'select', ['A', 'B'], false),
  ];
  for (const x of local) assert.equal(needsAgent(x, ctx()), false, x.label);
  const agent = [
    f('Why do you want to join Acme?', 'textarea'), f('How many years of experience do you have with Kafka?', 'number'),
    f('Which office would you prefer?', 'select', ['Pune', 'Bengaluru']), f('Describe a project you led', 'textarea'),
  ];
  for (const x of agent) assert.equal(needsAgent(x, ctx()), true, x.label);
});

test('the profile answers contact details unless it does not know them', () => {
  assert.equal(needsAgent(f('Email', 'email'), ctx({ profile: {} })), true);
  assert.equal(needsAgent(f('Total years of experience', 'number'), ctx({ profile: {} })), true);
});

test('answers given before skip the agent, except the fallback text', () => {
  const office = f('Which office would you prefer?', 'select', ['Pune', 'Bengaluru']);
  assert.equal(needsAgent(office, ctx({ bank: { [bankKey(office.label)]: 'Pune' } })), false);
  assert.equal(needsAgent(office, ctx({ bank: { [bankKey(office.label)]: 'Delhi' } })), true, 'banked answer not among the options');
  const why = f('Anything to add?', 'text');
  assert.equal(needsAgent(why, ctx({ bank: { [bankKey(why.label)]: 'Happy to discuss.' } })), true);
});

test('only general answers are reused across jobs', () => {
  const v = (value) => ({ kind: 'value', value });
  const job = { company: 'Acme', title: 'Backend Engineer' };
  assert.equal(reusableAnswer(f('How many years of experience do you have with Kafka?', 'number'), v('4'), job), true);
  assert.equal(reusableAnswer(f('Which office would you prefer?', 'select', ['Pune']), v('Pune'), job), true);
  assert.equal(reusableAnswer(f('Why do you want this role?'), v('Because'), job), false);
  assert.equal(reusableAnswer(f('Cover letter', 'textarea'), v('Dear'), job), false);
  assert.equal(reusableAnswer(f('Have you worked with Acme products?', 'radio', ['Yes', 'No']), v('Yes'), job), false, 'names the company');
  assert.equal(reusableAnswer(f('Email', 'email'), v('a@b.c'), job), false);
  assert.equal(reusableAnswer(f('Which office?', 'select'), { kind: 'ask' }, job), false);
});

test('answers are asked in parallel and reported as they come', async () => {
  let inFlight = 0;
  let peak = 0;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 30));
    inFlight--;
    if (body.fields.some((x) => x.id === 'slow') && body.fields.length > 1) return new Response('{}', { status: 504 });
    if (body.fields[0].id === 'slow') return new Response('{}', { status: 504 });
    return new Response(JSON.stringify({ person: 'p', answers: body.fields.map((x) => ({ id: x.id, kind: 'value', value: x.id })) }), { status: 200 });
  };
  const api = createApi({ agentUrl: 'http://x', apiToken: 't' }, fetchImpl);
  const fields = Array.from({ length: 12 }, (_, i) => ({ id: i === 4 ? 'slow' : `f${i}` }));
  const seen = [];
  const r = await api.answers(null, {}, fields, { onProgress: (n, t) => seen.push([n, t]) });
  assert.equal(peak, 3);
  assert.equal(r.answers.length, 11);
  assert.deepEqual(r.failed, ['slow']);
  assert.deepEqual(seen.at(-1), [12, 12]);
  assert.equal(r.person, 'p');
});

test('a wrong token stops every request', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return new Response('{}', { status: 401 });
  };
  const api = createApi({ agentUrl: 'http://x', apiToken: 't' }, fetchImpl);
  await assert.rejects(api.answers(null, {}, Array.from({ length: 30 }, (_, i) => ({ id: `f${i}` }))), (e) => e.status === 401);
  assert.ok(calls <= 3, `${calls} calls`);
});
