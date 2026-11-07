import { MODE } from '../src/mode.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function render({ state, stats, paused, error, problems } = {}) {
  if (problems !== undefined) {
    $('problems').hidden = !problems.length;
    $('problems').textContent = problems.join(' · ');
  }
  if (stats !== undefined) {
    $('queue').textContent = stats ? `queue: ${stats.by_status?.new ?? 0} new` : 'queue: offline';
    $('queue').className = `pill ${stats ? 'ok' : 'err'}`;
  }
  if (paused !== undefined) {
    const list = Object.entries(paused || {}).map(([p, until]) => `${p} until ${time(until)}`);
    $('paused').hidden = !list.length;
    $('paused').textContent = list.length ? `Paused after repeated sign-in / rate-limit problems: ${list.join(', ')}` : '';
  }
  const msg = error || state?.message;
  $('message').hidden = !msg;
  $('message').textContent = msg || '';
  if (!state) return;
  $('start').hidden = state.running;
  $('pause').hidden = !state.running;
  for (const k of ['applied', 'pending', 'skipped']) $(k).textContent = `${k}: ${state.counts?.[k] ?? 0}`;
  const cur = state.current;
  $('job').hidden = !cur;
  if (!cur) return;
  const link = cur.link || {};
  $('title').textContent = link.title || link.url || 'This page';
  $('meta').textContent = [link.company, link.platform, link.source, link.score != null && `score ${link.score}`].filter(Boolean).join(' · ');
  $('status').textContent = cur.status || '';
}

const act = (msg) => send(msg).then(render);
$('start').onclick = () => act({ type: 'start' });
$('pause').onclick = () => act({ type: 'pause' });
$('retry').onclick = () => act({ type: 'retry' }).then(() => send({ type: 'get' }).then(render));
$('fill').onclick = () => act({ type: 'fill' });
$('heading').textContent = MODE === 'boards' ? 'Job board applier' : 'Career site applier';
// searching by keyword is optional (Settings → Overrides → Keywords); the panel on the portal is the main way in
$('search').hidden = true;
if (MODE === 'boards') {
  // the main way in is the panel on the portal itself
  $('start').textContent = 'Apply to queued jobs';
  $('hint').textContent = 'Open LinkedIn, Naukri, Glassdoor, Indeed, Jobgether… and press "Start applying" in the panel at the top right.';
}
$('search').onclick = () => act({ type: 'search' });
$('options').onclick = (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
};

chrome.runtime.onMessage.addListener((m) => m?.type === 'state' && render({ state: m.state }));
send({ type: 'get' }).then(render);
