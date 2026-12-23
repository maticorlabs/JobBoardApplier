import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockerFrom, chooseOption, claimPlatforms, decide, pendingReason, recordOutcome, pausedPlatforms, submitOutcome } from '../extension/src/plan.js';
import { createApi, profileFrom } from '../extension/src/api.js';

const opts = (...labels) => labels.map((label, index) => ({ label, value: label, index }));
const field = (id, label, type, extra = {}) => ({ id, label, type, required: true, options: (extra._opts || []).map((o) => o.label), _group: false, _multiple: false, _opts: [], ...extra });
const ctx = { settings: { acceptConsents: true, needsSponsorship: 'no', authorizedCountries: 'India', fallbackText: 'x' }, bank: {}, profile: { years: 8 }, job: {} };

test('chooseOption prefers exact, then prefix, then contains', () => {
  const o = opts('Yes', 'No', 'Yes, relocating');
  assert.equal(chooseOption(o, 'yes').label, 'Yes');
  assert.equal(chooseOption(o, true).label, 'Yes');
  assert.equal(chooseOption(o, 'relocat').label, 'Yes, relocating');
  assert.equal(chooseOption(o, 'maybe'), null);
});

test('decide: agent values, asks answered by the resolver, pending for facts', () => {
  const fields = [
    field('fn', 'First name', 'text'),
    field('visa', 'Do you need visa sponsorship?', 'select', { _opts: opts('Yes', 'No') }),
    field('commute', 'Are you comfortable commuting?', 'radio', { _group: true, _opts: opts('Yes', 'No') }),
    field('ssn', 'Social Security Number', 'text'),
    field('cv', 'Resume', 'file'),
    field('opt', 'Nickname', 'text', { required: false }),
  ];
  const answers = [
    { id: 'fn', kind: 'value', value: 'Asha' },
    { id: 'visa', kind: 'ask', reason: 'sensitive' },
    { id: 'commute', kind: 'value', value: 'Yes, I am' }, // fits no option
    { id: 'ssn', kind: 'ask', reason: 'sensitive' },
    { id: 'cv', kind: 'resume' },
  ];
  const d = decide(fields, answers, ctx);
  assert.deepEqual(d.steps.find((s) => s.id === 'fn'), { id: 'fn', type: 'text', text: 'Asha' });
  assert.deepEqual(d.steps.find((s) => s.id === 'visa').indexes, [1]);
  assert.deepEqual(d.steps.find((s) => s.id === 'commute').indexes, [0]);
  assert.deepEqual(d.resume, ['cv']);
  assert.equal(d.pending.length, 1);
  assert.equal(d.pending[0].id, 'ssn');
  assert.ok(!d.steps.some((s) => s.id === 'opt'));
  assert.deepEqual(d.guesses.map((g) => g.id).sort(), ['commute', 'visa']);
});

test('decide: listbox buttons carry the option label', () => {
  const f = field('how', 'How did you hear about us?', 'select', { _listbox: true, _opts: opts('Job Board', 'LinkedIn') });
  const d = decide([f], [{ id: 'how', kind: 'ask' }], ctx);
  assert.deepEqual(d.steps[0], { id: 'how', type: 'select', listbox: true, indexes: [1], label: 'LinkedIn' });
});

test('submitOutcome', () => {
  const page = (o) => ({ text: '', formGone: false, errors: [], inputs: 3, signature: 'a,b', url: 'u', ...o });
  assert.equal(submitOutcome([page()], [page({ text: 'Thank you for applying!' })]).result, 'confirmed');
  assert.equal(submitOutcome([page()], [page({ errors: ['Required'] })]).result, 'failed');
  assert.equal(submitOutcome([page()], [page({ signature: 'c' })]).result, 'next_step');
  assert.equal(submitOutcome([page()], [page()]).result, 'unchanged');
  // a review page after "Next" has no inputs: not a confirmation
  assert.equal(submitOutcome([page()], [page({ formGone: true, inputs: 0 })], 'next').result, 'next_step');
  const weak = submitOutcome([page()], [page({ formGone: true, inputs: 0 })], 'submit');
  assert.equal(weak.result, 'confirmed');
  assert.ok(weak.weak);
  // "thank you" already on the page before submitting is no proof
  assert.equal(submitOutcome([page({ text: 'Thank you for applying' })], [page({ text: 'Thank you for applying' })]).result, 'unchanged');
});

test('blockers', () => {
  assert.equal(blockerFrom({ captcha: 'x' }, 'https://a.com/apply', []).kind, 'captcha');
  assert.equal(blockerFrom({}, 'https://www.linkedin.com/authwall?x', []).kind, 'login_required');
  assert.equal(blockerFrom({ passwordVisible: true, createAccount: true }, 'https://a.wd5.myworkdayjobs.com/x', []).kind, 'account_required');
  assert.equal(blockerFrom({ expiredText: true }, 'https://a.com/x', []).kind, 'closed');
  assert.equal(blockerFrom({}, 'https://a.com/x', []), null);
});

test('claim platforms and the breaker', () => {
  assert.equal(claimPlatforms({ platforms: [], jobBoards: true }), null);
  assert.ok(!claimPlatforms({ platforms: [], jobBoards: false }).includes('linkedin'));
  assert.ok(!claimPlatforms({ platforms: [], jobBoards: true, paused: ['linkedin'] }).includes('linkedin'));
  let b = {};
  for (let i = 0; i < 3; i++) b = recordOutcome(b, 'linkedin', false, 1000);
  assert.ok(pausedPlatforms(b, 2000).linkedin);
  assert.deepEqual(pausedPlatforms(recordOutcome(b, 'linkedin', true, 3000), 3000), {});
  assert.equal(pendingReason('captcha', 'widget'), 'pending: captcha: widget');
});

test('api: claim asks for jobs of any age; requeue patches status', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ links: [{ id: 'a' }] }) };
  };
  const api = createApi({ linksUrl: 'http://l', linksToken: 't', agentUrl: 'http://a', apiToken: 'k', maxAgeHours: 0, platforms: [] }, fetchImpl);
  assert.equal((await api.claim('c', null)).id, 'a');
  assert.equal(JSON.parse(calls[0].init.body).max_age_hours, 0);
  await api.requeue('a', 'retry');
  assert.equal(calls[1].init.method, 'PATCH');
  assert.equal(JSON.parse(calls[1].init.body).status, 'new');
});

test('profileFrom', () => {
  const p = profileFrom([{ id: 'p_name', kind: 'value', value: 'Asha Rao' }, { id: 'p_years', kind: 'value', value: '8 years' }], {});
  assert.equal(p.fullName, 'Asha Rao');
  assert.equal(p.years, 8);
  assert.equal(profileFrom([], { fullName: 'X' }).fullName, 'X');
});
