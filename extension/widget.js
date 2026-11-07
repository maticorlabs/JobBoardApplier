// Job-board extension: the panel in the top-right corner of a job portal
// (LinkedIn, Naukri, Glassdoor, Indeed, Wellfound, Jobgether, remote boards).
// It appears as soon as the portal loads. On a page that lists jobs
// (recommendations, a search, a saved search) "Apply to N jobs" applies one by
// one to the jobs on that list, page after page. Elsewhere it stays as a small
// bar and comes back to life when you open a job list (portals are single-page
// apps: the URL changes without a reload).
// Drawn in a closed shadow root, so the applier's own form discovery never
// sees it. A plain content script (not a module).
(() => {
  if (window.top !== window || document.getElementById('jba-panel-host')) return;
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
  const store = {
    get: (k) => {
      try {
        return JSON.parse(localStorage.getItem(`jba:${k}`));
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(`jba:${k}`, JSON.stringify(v));
      } catch {
        /* storage blocked */
      }
    },
  };

  const host = document.createElement('div');
  host.id = 'jba-panel-host';
  const pos = store.get('pos');
  const place = (p) => {
    const x = Math.max(4, Math.min(window.innerWidth - 60, p.right));
    const y = Math.max(4, Math.min(window.innerHeight - 40, p.top));
    host.style.cssText = `all: initial; position: fixed; right: ${x}px; top: ${y}px; z-index: 2147483646;`;
  };
  place(pos || { right: 16, top: 72 });
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .card { font: 13px/1.4 system-ui, -apple-system, Segoe UI, sans-serif; width: 288px; background: #fff; color: #1d2226;
        border: 1px solid #d0d7de; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.20); overflow: hidden; }
      @media (prefers-color-scheme: dark) { .card { background: #1f2328; color: #e6edf3; border-color: #3d444d; } input { background: #0d1117; color: #e6edf3; border-color: #3d444d; } }
      header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: #0a66c2; color: #fff; cursor: grab; user-select: none; }
      header.idle { background: #57606a; }
      header.run { background: #1a7f37; }
      header b { flex: 1; font-size: 13px; }
      header span { font-size: 11px; opacity: .95; }
      header .icon { cursor: pointer; padding: 0 4px; font-size: 14px; opacity: .9; }
      .body { padding: 10px; display: grid; gap: 8px; }
      .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
      input[type=number] { width: 64px; padding: 4px 6px; border: 1px solid #d0d7de; border-radius: 6px; font: inherit; }
      button { font: inherit; padding: 6px 14px; border-radius: 16px; border: 1px solid #0a66c2; background: #0a66c2; color: #fff; cursor: pointer; font-weight: 600; }
      button.secondary { background: transparent; color: inherit; border-color: #8c959f; font-weight: 400; }
      button:disabled { opacity: .5; cursor: default; }
      .counts { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; font-size: 12px; }
      .pill { padding: 2px 8px; border-radius: 10px; background: rgba(127,127,127,.15); }
      .ok { background: rgba(26,127,55,.15); } .warn { background: rgba(191,135,0,.18); }
      .muted { opacity: .75; font-size: 12px; }
      .now { font-size: 12px; word-break: break-word; padding: 6px 8px; border-radius: 8px; background: rgba(10,102,194,.08); }
      .problem { font-size: 12px; padding: 6px 8px; border-radius: 8px; background: rgba(207,34,46,.10); color: inherit; }
      .bar { height: 4px; border-radius: 2px; background: rgba(127,127,127,.2); overflow: hidden; }
      .bar i { display: block; height: 100%; width: 0; background: #1a7f37; transition: width .4s; }
      a { color: #0a66c2; cursor: pointer; text-decoration: underline; font-size: 12px; }
      .hidden { display: none !important; }
    </style>
    <div class="card">
      <header id="hd" class="idle"><b>Job Board Applier</b><span id="badge"></span><span class="icon" id="min" title="Minimise">–</span></header>
      <div class="body" id="bd">
        <div id="found" class="muted">Looking at this page…</div>
        <div id="problems" class="problem hidden"></div>
        <div class="row" id="setup">
          <label for="n">Apply to</label><input id="n" type="number" min="1" value="25">
          <label class="row"><input id="all" type="checkbox"> all on the list</label>
        </div>
        <div class="row">
          <button id="start">Start applying</button>
          <button id="stop" class="secondary hidden">Stop</button>
        </div>
        <div class="bar hidden" id="barw"><i id="bar"></i></div>
        <div class="now hidden" id="now"></div>
        <div class="counts">
          <span class="pill ok" id="applied">applied 0</span>
          <span class="pill warn" id="pending">pending 0</span>
          <span class="pill" id="queued">to employer site 0</span>
          <span class="pill" id="skipped">skipped 0</span>
        </div>
        <div class="muted" id="msg"></div>
        <div class="row"><a id="settings">Settings, pending jobs and history</a></div>
      </div>
    </div>`;
  const $ = (id) => root.getElementById(id);
  let collapsed = !!store.get('collapsed');
  const setCollapsed = (c) => {
    collapsed = c;
    $('bd').classList.toggle('hidden', c);
    $('min').textContent = c ? '+' : '–';
    store.set('collapsed', c);
  };
  setCollapsed(collapsed);
  $('min').onclick = (e) => {
    e.stopPropagation();
    setCollapsed(!collapsed);
  };

  // drag by the header; a click without moving toggles the panel
  $('hd').addEventListener('mousedown', (e) => {
    if (e.target === $('min')) return;
    const start = { x: e.clientX, y: e.clientY, right: parseFloat(host.style.right), top: parseFloat(host.style.top) };
    let moved = false;
    const move = (ev) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      if (moved) place({ right: start.right - dx, top: start.top + dy });
    };
    const up = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      if (moved) store.set('pos', { right: parseFloat(host.style.right), top: parseFloat(host.style.top) });
      else setCollapsed(!collapsed);
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
  });

  $('n').value = store.get('limit') || 25;
  $('all').checked = !!store.get('all');
  $('n').disabled = $('all').checked;
  $('all').onchange = () => {
    $('n').disabled = $('all').checked;
    store.set('all', $('all').checked);
  };
  $('n').onchange = () => store.set('limit', Number($('n').value) || 25);
  $('settings').onclick = () => send({ type: 'openSettings' });
  $('start').onclick = async () => {
    const limit = $('all').checked ? 0 : Math.max(1, Number($('n').value) || 1);
    $('start').disabled = true;
    $('msg').textContent = 'Starting…';
    render(await send({ type: 'pageStart', limit }));
  };
  $('stop').onclick = async () => render(await send({ type: 'pageStop' }));

  let wasBoard = null;
  function render(r) {
    if (!r) return;
    const p = r.page || {};
    const running = !!p.running;
    const onList = !!r.board && r.count !== 0;
    if (running) $('found').textContent = `Applying on ${p.board || r.board || 'this portal'}`;
    else if (onList) $('found').textContent = `${r.board}${r.count != null ? ` · ${r.count} job${r.count === 1 ? '' : 's'} listed on this page` : ''}`;
    else $('found').textContent = `${r.board ? `${r.board}: n` : 'N'}o job list on this page. Open the jobs page (a search, your recommendations or a saved search) and press Start.`;
    // a portal page without a list: shrink to the bar; open again on a list
    if (wasBoard !== null && onList !== wasBoard && !running) setCollapsed(!onList);
    if (wasBoard === null && !onList && !running) setCollapsed(true);
    wasBoard = onList;
    const problems = r.problems || [];
    $('problems').classList.toggle('hidden', !problems.length);
    $('problems').textContent = problems.join(' · ');
    $('hd').className = running ? 'run' : onList ? '' : 'idle';
    $('setup').classList.toggle('hidden', running || !onList);
    $('start').classList.toggle('hidden', running || !onList);
    $('start').disabled = false;
    $('stop').classList.toggle('hidden', !running);
    $('badge').textContent = running ? `${p.applied}${p.limit ? ` / ${p.limit}` : ''} applied` : onList && r.count ? `${r.count} jobs` : '';
    $('barw').classList.toggle('hidden', !running || !p.limit);
    $('bar').style.width = p.limit ? `${Math.min(100, (100 * (p.applied || 0)) / p.limit)}%` : '0';
    $('applied').textContent = `applied ${p.applied || 0}`;
    $('queued').textContent = `to employer site ${p.queued || 0}`;
    $('pending').textContent = `pending ${p.pending || 0}`;
    $('skipped').textContent = `skipped ${p.skipped || 0}`;
    $('now').classList.toggle('hidden', !(running && p.current));
    $('now').textContent = running && p.current ? `${p.current}${p.status ? `\n${p.status}` : ''}` : '';
    $('now').style.whiteSpace = 'pre-line';
    $('msg').textContent = r.error || p.message || (p.last ? `Last: ${p.last}` : '');
  }

  document.documentElement.appendChild(host);
  const tick = async () => render(await send({ type: 'pageState' }));
  tick();
  setInterval(tick, 2000);
})();
