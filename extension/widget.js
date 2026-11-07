// Job-board extension: the panel in the bottom-right corner of a job portal
// (LinkedIn, Naukri, Glassdoor, Indeed, Wellfound, Jobgether, remote boards).
// "Apply to N jobs" applies one by one to the jobs listed on the page you are
// looking at (recommendations, your search, a saved search), page after page.
// Drawn in a closed shadow root, so the applier's own form discovery never
// sees it. A plain content script (not a module).
(() => {
  if (window.top !== window || document.getElementById('jba-panel-host')) return;
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  const host = document.createElement('div');
  host.id = 'jba-panel-host';
  host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483646;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .card { font: 13px/1.4 system-ui, -apple-system, Segoe UI, sans-serif; width: 268px; background: #fff; color: #1d2226;
        border: 1px solid #d0d7de; border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,.18); overflow: hidden; }
      @media (prefers-color-scheme: dark) { .card { background: #1f2328; color: #e6edf3; border-color: #3d444d; } input { background: #0d1117; color: #e6edf3; border-color: #3d444d; } }
      header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: #0a66c2; color: #fff; cursor: pointer; }
      header b { flex: 1; font-size: 13px; }
      header span { font-size: 11px; opacity: .9; }
      .body { padding: 10px; display: grid; gap: 8px; }
      .row { display: flex; gap: 6px; align-items: center; }
      input[type=number] { width: 64px; padding: 4px 6px; border: 1px solid #d0d7de; border-radius: 6px; font: inherit; }
      button { font: inherit; padding: 6px 12px; border-radius: 16px; border: 1px solid #0a66c2; background: #0a66c2; color: #fff; cursor: pointer; }
      button.secondary { background: transparent; color: inherit; border-color: #8c959f; }
      button:disabled { opacity: .5; cursor: default; }
      .counts { display: flex; gap: 6px; flex-wrap: wrap; font-size: 12px; }
      .pill { padding: 1px 8px; border-radius: 10px; background: rgba(127,127,127,.15); }
      .ok { background: rgba(26,127,55,.15); } .warn { background: rgba(191,135,0,.18); }
      .muted { opacity: .75; font-size: 12px; }
      .now { font-size: 12px; word-break: break-word; }
      .hidden { display: none !important; }
    </style>
    <div class="card">
      <header id="hd"><b>Job Board Applier</b><span id="badge"></span></header>
      <div class="body" id="bd">
        <div id="found" class="muted">Looking at this page…</div>
        <div class="row" id="setup">
          <label for="n">Apply to</label><input id="n" type="number" min="1" value="25">
          <label class="row"><input id="all" type="checkbox"> no limit</label>
        </div>
        <div class="row">
          <button id="start">Start applying</button>
          <button id="stop" class="secondary hidden">Stop</button>
        </div>
        <div class="counts">
          <span class="pill ok" id="applied">applied 0</span>
          <span class="pill" id="queued">to employer site 0</span>
          <span class="pill warn" id="pending">pending 0</span>
          <span class="pill" id="skipped">skipped 0</span>
        </div>
        <div class="now" id="now"></div>
        <div class="muted" id="msg"></div>
      </div>
    </div>`;
  const $ = (id) => root.getElementById(id);
  let collapsed = false;
  $('hd').onclick = () => {
    collapsed = !collapsed;
    $('bd').classList.toggle('hidden', collapsed);
  };
  $('all').onchange = () => ($('n').disabled = $('all').checked);
  $('start').onclick = async () => {
    const limit = $('all').checked ? 0 : Math.max(1, Number($('n').value) || 1);
    $('start').disabled = true;
    render(await send({ type: 'pageStart', limit }));
  };
  $('stop').onclick = async () => render(await send({ type: 'pageStop' }));

  function render(r) {
    if (!r) return;
    if (r.error) $('msg').textContent = r.error;
    const p = r.page || {};
    if (r.board === null && !p.running) {
      host.remove(); // not a page it can work with
      return;
    }
    if (r.board) $('found').textContent = `${r.board}${r.count != null ? `: ${r.count} jobs listed on this page` : ''}`;
    const running = !!p.running;
    $('setup').classList.toggle('hidden', running);
    $('start').classList.toggle('hidden', running);
    $('start').disabled = false;
    $('stop').classList.toggle('hidden', !running);
    $('badge').textContent = running ? `${p.applied}${p.limit ? ` / ${p.limit}` : ''} applied` : '';
    $('applied').textContent = `applied ${p.applied || 0}`;
    $('queued').textContent = `to employer site ${p.queued || 0}`;
    $('pending').textContent = `pending ${p.pending || 0}`;
    $('skipped').textContent = `skipped ${p.skipped || 0}`;
    $('now').textContent = running && p.current ? `Now: ${p.current}${p.status ? ` · ${p.status}` : ''}` : '';
    $('msg').textContent = r.error || p.message || '';
  }

  document.documentElement.appendChild(host);
  const tick = async () => render(await send({ type: 'pageState' }));
  tick();
  setInterval(tick, 2000);
})();
