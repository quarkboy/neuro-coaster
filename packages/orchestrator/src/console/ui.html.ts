export function renderConsoleHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Neuro-Coaster Stream Console</title>
<style>
  :root {
    --bg: #0e1117;
    --panel: #161b22;
    --border: #30363d;
    --text: #e6edf3;
    --muted: #8b949e;
    --accent: #ff5ca8;
    --ok: #3fb950;
    --warn: #d29922;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    background: var(--bg);
    color: var(--text);
    font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    font-size: 14px;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 16px;
  }
  .brand { font-size: 18px; font-weight: 700; color: var(--accent); }
  .badges { display: flex; gap: 8px; flex-wrap: wrap; }
  .badge {
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--border);
    font-size: 12px;
  }
  .badge.ok { border-color: var(--ok); color: var(--ok); }
  .badge.warn { border-color: var(--warn); color: var(--warn); }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: 14px;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px;
  }
  h2 {
    margin: 0 0 10px 0;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .kpi { background: #0d1117; padding: 8px; border-radius: 6px; border: 1px solid var(--border); }
  .kpi .lbl { font-size: 11px; color: var(--muted); }
  .kpi .val { font-size: 16px; font-weight: 600; margin-top: 2px; }
  .toggles { display: grid; gap: 8px; }
  label.toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 8px;
    background: #0d1117;
    border: 1px solid var(--border);
    border-radius: 6px;
    cursor: pointer;
  }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
  button, select, input {
    background: #21262d;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 13px;
  }
  button { cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button.primary { background: #3b1931; border-color: var(--accent); }
  input[type="text"] { flex: 1; min-width: 180px; }
  ul.feed {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 300px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  ul.feed li {
    padding: 6px 8px;
    background: #0d1117;
    border: 1px solid var(--border);
    border-radius: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 6px 4px; border-bottom: 1px solid var(--border); }
  .muted { color: var(--muted); }
</style>
</head>
<body>
<header>
  <div>
    <span class="brand">Neuro-Coaster Console</span>
    <span class="muted"> · OpenRCT2 Operator Deck</span>
  </div>
  <div class="badges">
    <span id="b-neuro" class="badge warn">Neuro: disconnected</span>
    <span id="b-mode" class="badge">Mode: PARK_DIRECTOR</span>
    <span id="b-date" class="badge">--</span>
  </div>
</header>

<div class="grid">
  <section class="card">
    <h2>Park Telemetry</h2>
    <div class="kpis">
      <div class="kpi"><div class="lbl">Cash</div><div id="k-cash" class="val">--</div></div>
      <div class="kpi"><div class="lbl">Guests</div><div id="k-guests" class="val">--</div></div>
      <div class="kpi"><div class="lbl">Rating</div><div id="k-rating" class="val">--</div></div>
      <div class="kpi"><div class="lbl">Loan</div><div id="k-loan" class="val">--</div></div>
      <div class="kpi"><div class="lbl">Weather</div><div id="k-weather" class="val">--</div></div>
      <div class="kpi"><div class="lbl">Park</div><div id="k-open" class="val">--</div></div>
    </div>
    <div class="row">
      <button onclick="override({type:'open_park'})">Open Park</button>
      <button onclick="override({type:'toggle_pause'})">Toggle Pause</button>
      <button onclick="override({type:'hire_handyman'})">+ Handyman</button>
      <button onclick="override({type:'hire_mechanic'})">+ Mechanic</button>
    </div>
  </section>

  <section class="card">
    <h2>Stream Controls</h2>
    <div class="toggles">
      <label class="toggle"><span>Chaos Actions (guest_action)</span><input id="t-chaos" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle"><span>Auto-Director Camera</span><input id="t-cam" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle"><span>In-Window Retro HUD</span><input id="t-hud" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle"><span>Auto-Pause in Placement</span><input id="t-autopause" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle">
        <span>Simulation Speed</span>
        <select id="t-speed" onchange="saveSettings()">
          <option value="1">1x (Normal)</option>
          <option value="2">2x (Fast)</option>
          <option value="3">4x (Turbo)</option>
          <option value="4">8x (Hyper)</option>
        </select>
      </label>
    </div>
  </section>

  <section class="card">
    <h2>Nudge & Active Menu</h2>
    <form class="row" onsubmit="sendNudge(event)">
      <input id="nudge-input" type="text" placeholder="Send stream hint / nudge to Neuro..." />
      <button class="primary" type="submit">Send</button>
    </form>
    <div id="active-menu" style="margin-top:12px"></div>
  </section>

  <section class="card">
    <h2>Prompt & Action Feed</h2>
    <ul id="feed" class="feed"></ul>
  </section>

  <section class="card" style="grid-column: 1 / -1;">
    <h2>Rides & Stalls</h2>
    <table>
      <thead><tr><th>ID</th><th>Name</th><th>Type</th><th>Status</th><th>Customers</th><th>Profit</th><th>Controls</th></tr></thead>
      <tbody id="rides-body"></tbody>
    </table>
  </section>
</div>

<script>
let currentState = null;

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function render(state) {
  currentState = state;
  const bNeuro = document.getElementById('b-neuro');
  bNeuro.textContent = state.neuroConnected ? 'Neuro: connected' : 'Neuro: disconnected';
  bNeuro.className = 'badge ' + (state.neuroConnected ? 'ok' : 'warn');
  document.getElementById('b-mode').textContent = 'Mode: ' + state.mode;
  document.getElementById('b-date').textContent = state.park ? state.park.date : '--';

  if (state.park) {
    document.getElementById('k-cash').textContent = state.park.cashFormatted;
    document.getElementById('k-guests').textContent = String(state.park.guests);
    document.getElementById('k-rating').textContent = state.park.rating + '/999';
    document.getElementById('k-loan').textContent = state.park.loanFormatted;
    document.getElementById('k-weather').textContent = state.park.weather;
    document.getElementById('k-open').textContent = state.park.paused ? 'PAUSED' : (state.park.open ? 'OPEN' : 'CLOSED');
  }

  document.getElementById('t-chaos').checked = !!state.settings.chaosEnabled;
  document.getElementById('t-cam').checked = !!state.settings.autoCamera;
  document.getElementById('t-hud').checked = !!state.settings.hudVisible;
  document.getElementById('t-autopause').checked = !!state.settings.autoPauseOnModal;
  document.getElementById('t-speed').value = String(state.settings.gameSpeed);

  const menuEl = document.getElementById('active-menu');
  if (state.activeMenu) {
    menuEl.innerHTML = '<div><strong>Placing: ' + esc(state.activeMenu.itemName) + '</strong> (menu ' + state.activeMenu.menuId + ')</div>' +
      state.activeMenu.proposals.map(p =>
        '<div class="row"><span>#' + p.choice + ' ' + esc(p.summary) + '</span>' +
        '<button onclick="override({type:\\'choose_site\\',choice:' + p.choice + '})">Build #' + p.choice + '</button></div>'
      ).join('') +
      '<div class="row"><button onclick="override({type:\\'cancel_build\\'})">Cancel Placement</button></div>';
  } else {
    menuEl.innerHTML = '<span class="muted">No active placement menu.</span>';
  }

  document.getElementById('feed').innerHTML = (state.activity || []).slice(0, 25).map(a =>
    '<li><span class="muted">[' + esc(a.source) + ']</span> ' + esc(a.summary) + '</li>'
  ).join('');

  document.getElementById('rides-body').innerHTML = (state.rides || []).map(r =>
    '<tr><td>#' + r.id + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.classification) + '</td><td>' + esc(r.status) + '</td><td>' + r.customers + '</td><td>' + esc(r.profitFormatted) + '</td>' +
    '<td><button onclick="override({type:\\'focus_ride\\',rideId:' + r.id + '})">Cam</button> ' +
    '<button onclick="override({type:\\'toggle_ride_status\\',rideId:' + r.id + ',status:\\'' + (r.status === 'open' ? 'close' : 'open') + '\\'})">' + (r.status === 'open' ? 'Close' : 'Open') + '</button></td></tr>'
  ).join('');
}

async function saveSettings() {
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({
      chaosEnabled: document.getElementById('t-chaos').checked,
      autoCamera: document.getElementById('t-cam').checked,
      hudVisible: document.getElementById('t-hud').checked,
      autoPauseOnModal: document.getElementById('t-autopause').checked,
      gameSpeed: Number(document.getElementById('t-speed').value),
    }),
  });
  render(await res.json());
}

async function sendNudge(e) {
  e.preventDefault();
  const inp = document.getElementById('nudge-input');
  if (!inp.value.trim()) return;
  await fetch('/api/nudge', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ message: inp.value }),
  });
  inp.value = '';
}

async function override(cmd) {
  await fetch('/api/override', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify(cmd),
  });
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(proto + '//' + location.host + '/ws');
  ws.onmessage = (ev) => {
    try { render(JSON.parse(ev.data)); } catch {}
  };
  ws.onclose = () => setTimeout(connectWs, 1000);
}

fetch('/api/state').then(r => r.json()).then(render);
connectWs();
</script>
</body>
</html>`;
}

export function renderOverlayHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Neuro-Coaster Overlay</title>
<style>
  html, body { margin: 0; padding: 0; background: transparent; font-family: ui-sans-serif, system-ui, sans-serif; color: #fff; }
  .hud {
    position: fixed;
    top: 16px;
    right: 16px;
    width: 340px;
    background: rgba(14, 17, 23, 0.82);
    border: 1px solid rgba(255, 92, 168, 0.55);
    border-radius: 10px;
    padding: 12px;
  }
  .title { font-weight: 700; color: #ff5ca8; font-size: 14px; margin-bottom: 6px; }
  .kpis { font-size: 12px; color: #e6edf3; margin-bottom: 8px; }
  .line { font-size: 12px; color: #c9d1d9; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
</head>
<body>
<div class="hud">
  <div id="ov-title" class="title">Neuro-Coaster</div>
  <div id="ov-kpis" class="kpis">Connecting...</div>
  <div id="ov-lines"></div>
</div>
<script>
function render(s) {
  document.getElementById('ov-title').textContent = 'Neuro-Coaster · ' + s.mode;
  if (s.park) {
    document.getElementById('ov-kpis').textContent =
      s.park.name + ' | ' + s.park.cashFormatted + ' | Guests: ' + s.park.guests + ' | Rating: ' + s.park.rating;
  }
  const lines = s.activeMenu
    ? s.activeMenu.proposals.map(p => '#' + p.choice + ' ' + p.summary)
    : (s.activity || []).slice(0, 4).map(a => '[' + a.source + '] ' + a.summary);
  document.getElementById('ov-lines').innerHTML = lines.map(l => '<div class="line"></div>').join('');
  const nodes = document.getElementById('ov-lines').children;
  for (let i = 0; i < lines.length; i++) nodes[i].textContent = lines[i];
}
function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(proto + '//' + location.host + '/ws');
  ws.onmessage = (e) => { try { render(JSON.parse(e.data)); } catch {} };
  ws.onclose = () => setTimeout(connect, 1000);
}
fetch('/api/state').then(r => r.json()).then(render);
connect();
</script>
</body>
</html>`;
}
