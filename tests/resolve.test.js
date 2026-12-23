import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankKey, daysOf, kindOf, optionForDays, optionForYears, remember, resolve, startDate } from '../extension/src/resolve.js';

const S = {
  acceptConsents: true,
  acceptWaivers: false,
  authorizedCountries: 'India',
  needsSponsorship: 'no',
  criminalRecord: 'no',
  expectedSalary: '3500000',
  noticePeriod: '30 days',
  willingToRelocate: 'yes',
  skillYears: 3,
  fallbackText: 'Happy to discuss.',
};
const ctx = (over = {}) => ({ settings: { ...S, ...over }, bank: {}, profile: { fullName: 'Asha Rao', years: 8, location: 'Bengaluru' }, job: { location: 'Bengaluru, India' } });
const f = (label, type = 'text', options = [], required = true) => ({ id: 'x', label, type, options, required });

test('kinds', () => {
  assert.equal(kindOf('Social Security Number'), 'identity_doc');
  assert.equal(kindOf('Date of Birth'), 'identity_doc');
  assert.equal(kindOf('I confirm that I did not use AI tools to write this application'), 'ai_attestation');
  assert.equal(kindOf('Agreement to Arbitrate'), 'waiver');
  assert.equal(kindOf('Veteran Status'), 'self_id');
  assert.equal(kindOf('Have you ever been convicted of a felony?'), 'criminal');
  assert.equal(kindOf('Will you require visa sponsorship?'), 'sponsorship');
  assert.equal(kindOf('Are you legally authorized to work in India?'), 'work_auth');
  assert.equal(kindOf('What are your salary expectations?'), 'salary');
  assert.equal(kindOf('What is your notice period?'), 'notice');
  assert.equal(kindOf('I have read and agree to the Privacy Policy'), 'consent');
  assert.equal(kindOf('How did you hear about this job?'), 'how_heard');
  assert.equal(kindOf('How many years of experience do you have with Kubernetes?'), 'experience_years');
  assert.equal(kindOf('Are you willing to work night shifts?'), 'preference');
  assert.equal(kindOf('Which office would you prefer?'), 'unknown');
});

test('facts are never invented', () => {
  assert.ok(resolve(f('Social Security Number'), ctx()).pending);
  assert.ok(resolve(f('I confirm I did not use AI to write this', 'checkbox'), ctx()).pending);
  assert.ok(resolve(f('Agreement to Arbitrate', 'checkbox'), ctx()).pending, 'waivers need the setting');
  assert.equal(resolve(f('Agreement to Arbitrate', 'checkbox'), ctx({ acceptWaivers: true })).value, true);
  // unset facts stay pending
  assert.ok(resolve(f('Will you require visa sponsorship?', 'select', ['Yes', 'No']), ctx({ needsSponsorship: '' })).pending);
  assert.ok(resolve(f('Are you authorized to work in India?', 'select', ['Yes', 'No']), ctx({ authorizedCountries: '' })).pending);
  assert.ok(resolve(f('Have you been convicted of a crime?', 'radio', ['Yes', 'No']), ctx({ criminalRecord: '' })).pending);
});

test('facts from settings', () => {
  assert.equal(resolve(f('Will you require visa sponsorship?', 'select', ['Yes', 'No']), ctx()).value, 'No');
  assert.equal(resolve(f('Are you legally authorized to work in India?', 'select', ['Yes', 'No']), ctx()).value, 'Yes');
  assert.equal(resolve(f('Are you legally authorized to work in the United States?', 'select', ['Yes', 'No']), ctx()).value, 'No');
  assert.equal(resolve(f('Are you authorized to work in the country where this job is located?', 'radio', ['Yes', 'No']), ctx()).value, 'Yes');
  assert.equal(resolve(f('Have you been convicted of a felony?', 'radio', ['Yes', 'No']), ctx()).value, 'No');
});

test('self-identification declines', () => {
  assert.equal(resolve(f('Gender', 'select', ['Male', 'Female', 'Decline To Self Identify']), ctx()).value, 'Decline To Self Identify');
  assert.equal(resolve(f('Veteran status', 'select', ['I am a veteran', "I don't wish to answer"]), ctx()).value, "I don't wish to answer");
  assert.ok(resolve(f('Gender', 'select', ['Male', 'Female']), ctx()).pending, 'no decline option');
  assert.ok(resolve(f('Race', 'select', ['A', 'B'], false), ctx()).skip);
});

test('consents, salary, notice, preferences', () => {
  assert.equal(resolve(f('I agree to the terms', 'checkbox'), ctx()).value, true);
  assert.ok(resolve(f('I agree to the terms', 'checkbox'), ctx({ acceptConsents: false })).pending);
  assert.equal(resolve(f('Expected salary', 'number'), ctx()).value, '3500000');
  assert.equal(resolve(f('What is your notice period?', 'radio', ['15 Days or less', '1 Month', '2 Months', '3 Months']), ctx()).value, '1 Month');
  assert.equal(resolve(f('Notice period', 'select', ['Immediate', '15 days', '30 days', '60 days']), ctx()).value, '30 days');
  assert.equal(resolve(f('Notice period', 'select', ['Immediate', '15 days', '30 days', '60 days']), ctx({ noticePeriod: '0 days' })).value, 'Immediate');
  assert.match(resolve(f('Earliest start date', 'date'), ctx()).value, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(resolve(f('Are you willing to work night shifts?', 'radio', ['Yes', 'No']), ctx()).value, 'Yes');
  assert.equal(resolve(f('Will you be able to reliably commute or relocate?', 'radio', ['Yes, I can make the commute', 'No']), ctx()).value, 'Yes, I can make the commute');
});

test('salary by currency when no fixed answer is set', () => {
  const pay = { expectedSalary: '', salaryUsdYear: 100000, salaryUsdHour: 55, salaryInrLakh: 55 };
  const us = (field) => resolve(field, { ...ctx(pay), job: { location: 'New York, United States' } }).value;
  const india = (field) => resolve(field, { ...ctx(pay), job: { location: 'Bengaluru, India' } }).value;
  assert.equal(us(f('Desired salary (USD)', 'number')), '100000');
  assert.equal(us(f('What are your salary expectations?', 'text')), '$100,000 per year');
  assert.equal(us(f('Expected hourly rate ($)', 'number')), '55');
  assert.equal(india(f('Expected CTC', 'number')), '5500000');
  assert.equal(india(f('Expected CTC (in lakhs)', 'number')), '55');
  assert.equal(india(f('Expected CTC', 'select', ['10-20 Lacs', '20-40 Lacs', '40-60 Lacs', '60+ Lacs'])), '40-60 Lacs');
  assert.equal(us(f('Salary expectation', 'select', ['$60k-$80k', '$80k-$120k', '$120k+'])), '$80k-$120k');
  // current pay is a fact: Settings only
  const noCtc = { ...pay, currentSalary: '' };
  assert.equal(resolve(f('Current CTC', 'text'), ctx(noCtc)).value, 'I would prefer to discuss this during the process.');
  assert.ok(resolve(f('Current CTC', 'number'), ctx(noCtc)).pending);
  const ctc = { ...pay, currentSalary: '55 LPA' };
  assert.equal(resolve(f('Current CTC', 'number'), ctx(ctc)).value, '5500000');
  assert.equal(resolve(f('Current CTC (in lacs)', 'text'), ctx(ctc)).value, '55');
  assert.equal(resolve(f('Current CTC', 'select', ['30-40 Lacs', '40-60 Lacs', '60+ Lacs']), ctx(ctc)).value, '40-60 Lacs');
});

test('contact details from the profile when the agent did not answer', () => {
  const c = { ...ctx(), profile: { fullName: 'Asha Rao', first: 'Asha', last: 'Rao', email: 'a@example.com', phone: '+91 98765 43210' } };
  assert.equal(resolve(f('E-mail', 'email'), c).value, 'a@example.com');
  assert.equal(resolve(f('Mobile number (10 digits)', 'tel'), c).value, '+91 98765 43210');
  assert.equal(resolve(f('Your name', 'text'), c).value, 'Asha Rao');
  assert.equal(resolve(f('Last name', 'text'), c).value, 'Rao');
  assert.equal(resolve(f('I agree to receive e-mails about jobs', 'checkbox'), c).value, true, 'consent wins over e-mail');
  assert.ok(resolve(f('E-mail', 'email'), ctx()).pending);
});

test('remote jobs: authorized where the person lives', () => {
  const remote = { ...ctx(), job: { location: 'Remote', remote: 'remote' } };
  assert.equal(resolve(f('Are you authorized to work in the country where this job is located?', 'radio', ['Yes', 'No']), remote).value, 'Yes');
  assert.equal(resolve(f('Are you legally authorized to work in the United States?', 'radio', ['Yes', 'No']), remote).value, 'No', 'a named country is answered as it is');
  assert.equal(resolve(f('Will you require sponsorship?', 'radio', ['Yes', 'No']), remote).value, 'No');
});

test('experience years', () => {
  assert.equal(resolve(f('How many years of experience do you have with Kubernetes?', 'number'), ctx()).value, '3');
  assert.equal(resolve(f('Total years of professional experience', 'number'), ctx()).value, '8');
  assert.equal(resolve(f('Years of experience', 'select', ['0-2 years', '3-5 years', '6-10 years', '10+ years']), ctx()).value, '6-10 years');
  assert.equal(optionForYears(['Less than 1 year', '1-3', '3-5', '5+'], 8), '5+');
  assert.equal(optionForYears(['Less than 1 year', '1-3', '3-5', '5+'], 0.5), 'Less than 1 year');
});

test('best guesses and the bank', () => {
  const office = f('Which office would you prefer?', 'select', ['Bengaluru', 'Hyderabad']);
  const g = resolve(office, ctx());
  assert.equal(g.value, 'Bengaluru');
  assert.equal(g.source, 'guess');
  const banked = resolve(office, { ...ctx(), bank: { [bankKey(office.label)]: 'Hyderabad' } });
  assert.equal(banked.value, 'Hyderabad');
  assert.equal(banked.source, 'bank');
  assert.equal(resolve(f('Describe your last certification', 'textarea'), ctx()).value, 'Happy to discuss.');
  assert.ok(resolve(f('Nickname', 'text', [], false), ctx()).skip);
  const r = remember({}, [], [{ label: 'Which office?', value: 'Pune', kind: 'unknown', source: 'guess', at: 't' }]);
  assert.equal(r.bank[bankKey('Which office?')], 'Pune');
  assert.equal(r.log.length, 1);
});

test('days and dates', () => {
  assert.equal(daysOf('Immediately'), 0);
  assert.equal(daysOf('2 weeks'), 14);
  assert.equal(daysOf('1 Month'), 30);
  assert.equal(optionForDays(['Immediate', '1 Month', '3 Months'], 60), '1 Month');
  assert.equal(startDate('30 days', new Date('2026-01-01T00:00:00Z')), '2026-01-31');
  assert.equal(bankKey('  Are you OK?* (required) '), 'are you ok');
});
