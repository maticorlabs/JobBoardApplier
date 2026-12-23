import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockerFrom, claimPlatforms, isListingHost, offBoard } from '../extension/src/plan.js';
import { BOARDS, itemsFrom, keywordList, matches } from '../extension/src/boards.js';

test('each extension claims its own platforms', () => {
  const ext = claimPlatforms({ mode: 'external' });
  const boards = claimPlatforms({ mode: 'boards' });
  assert.ok(ext.includes('workday') && ext.includes('career_site'));
  assert.ok(!ext.includes('linkedin') && !ext.includes('job_board'));
  assert.ok(boards.includes('linkedin') && boards.includes('job_board'));
  assert.ok(!boards.includes('greenhouse'));
  assert.deepEqual(claimPlatforms({ mode: 'boards', platforms: ['linkedin', 'lever'] }), ['linkedin'], 'Settings narrow, never widen');
  assert.ok(!claimPlatforms({ mode: 'boards', paused: ['linkedin'] }).includes('linkedin'));
});

test('leaving the portal for the employer', () => {
  assert.equal(offBoard('https://www.linkedin.com/jobs/view/1/', 'https://jobs.lever.co/acme/1'), true);
  assert.equal(offBoard('https://www.linkedin.com/jobs/view/1/', 'https://www.linkedin.com/jobs/view/1/apply/'), false);
  assert.equal(offBoard('https://www.glassdoor.co.in/job-listing/x', 'https://smartapply.indeed.com/beta/indeedapply/form'), false, 'Glassdoor Easy Apply runs on Indeed');
  assert.equal(offBoard('https://jobicy.com/jobs/1', 'https://boards.greenhouse.io/x/jobs/1'), true);
  assert.equal(offBoard('https://www.linkedin.com/jobs/view/1/', 'https://accounts.google.com/o/oauth2'), false);
  assert.equal(offBoard('https://www.linkedin.com/jobs/view/1/', 'about:blank'), false);
  assert.ok(isListingHost('www.arbeitnow.co.uk') && isListingHost('remoteok.com') && !isListingHost('acme.com'));
});

test('sign-up pages are account walls', () => {
  assert.equal(blockerFrom({}, 'https://weworkremotely.com/job-seekers/account/register?alert=x', []).kind, 'account_required');
  assert.equal(blockerFrom({ gateText: true }, 'https://jobicy.com/jobs/1', []).kind, 'account_required');
  assert.equal(blockerFrom({}, 'https://acme.com/careers/joint-venture-engineer', []), null);
});

test('search results become queue items', () => {
  const li = itemsFrom(BOARDS.linkedin, 'linkedin', 'rust', [
    { href: 'https://www.linkedin.com/jobs/view/senior-rust-engineer-at-acme-4479795130/?refId=x', title: 'Senior Rust Engineer' },
    { href: 'https://www.linkedin.com/jobs/view/4479795130/', title: 'dup' },
    { href: 'https://www.linkedin.com/company/acme/', title: 'not a job' },
  ]);
  assert.deepEqual(li.map((x) => x.url), ['https://www.linkedin.com/jobs/view/4479795130/']);
  assert.equal(li[0].source_detail, 'search linkedin: rust');
  const ind = itemsFrom(BOARDS.indeed, 'indeed', 'rust', [{ href: 'https://www.indeed.com/rc/clk?jk=0123456789abcdef&from=serp', title: 'x' }]);
  assert.equal(ind[0].url, 'https://www.indeed.com/viewjob?jk=0123456789abcdef');
  const ats = itemsFrom(BOARDS.remotejobsglobal, 'remotejobsglobal', 'rust', [{ href: 'https://jobs.ashbyhq.com/acme/123', title: 'Rust' }, { href: 'https://acme.com/about', title: 'x' }]);
  assert.deepEqual(ats.map((x) => x.url), ['https://jobs.ashbyhq.com/acme/123']);
  const yc = itemsFrom(BOARDS.yc, 'yc', 'rust', [
    { href: 'https://www.ycombinator.com/companies/acme/jobs/AbC-rust-engineer', title: 'Rust Engineer', text: '' },
    { href: 'https://www.ycombinator.com/companies/acme/jobs/XyZ-designer', title: 'Designer', text: '' },
  ]);
  assert.equal(yc.length, 1, 'boards without keyword search are filtered by the keyword');
  assert.deepEqual(keywordList('Rust engineer, data engineer;\nml'), ['Rust engineer', 'data engineer', 'ml']);
  assert.ok(matches('rust engineer', 'Senior Rust Engineer (remote)') && !matches('rust engineer', 'Go engineer'));
});
