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
  label.toggle > span:first-child { white-space: nowrap; }
  .slider { display: flex; align-items: center; gap: 8px; }
  .slider input[type="range"] { width: 130px; padding: 0; accent-color: var(--accent); }
  .slider output { min-width: 58px; text-align: right; font-variant-numeric: tabular-nums; }
  .hint { font-size: 12px; color: var(--muted); margin-top: 8px; }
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
  .agents-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .agent-card {
    background: #0d1117;
    border: 1px solid var(--border);
    border-top: 3px solid var(--accent);
    border-radius: 8px;
    padding: 10px;
  }
  .agent-hdr {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .agent-stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    margin: 8px 0;
    font-size: 12px;
  }
  .agent-stats > div {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 6px;
  }
  button.active {
    border-color: var(--accent);
    background: #3b1931;
  }
  button.ok {
    border-color: var(--ok);
    background: #14361d;
    color: #aff5b4;
  }
  button.warn {
    border-color: var(--warn);
    background: #38280d;
    color: #f8e3a1;
  }
  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .stream-deck {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 14px;
  }
  .stream-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }
  .btn-group {
    display: inline-flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
  }
  .setup-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }
  .setup-field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .err-banner {
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid #f85149;
    background: #2d1215;
    color: #ffa198;
    font-size: 12px;
  }
</style>
</head>
<body>
<header>
  <div>
    <span class="brand">Neuro-Coaster Console</span>
    <span class="muted"> · OpenRCT2 Operator Deck</span>
  </div>
  <div class="badges">
    <span id="b-pause" class="badge warn" style="display:none;">PAUSED</span>
    <span id="b-spotlight" class="badge" style="display:none;">Spotlight: Auto</span>
    <span id="b-neuro" class="badge warn">Neuro: disconnected</span>
    <span id="b-motor" class="badge">Cursor: --</span>
    <span id="b-mode" class="badge">Mode: STANDBY</span>
    <span id="b-date" class="badge">--</span>
  </div>
</header>

<section id="auth-bar" class="card" style="display:none; margin-bottom:14px; border-color: var(--warn);">
  <form class="row" style="margin-top:0;" onsubmit="unlockToken(event)">
    <strong style="color:var(--warn);">Console Token Required</strong>
    <input id="auth-token-input" type="password" placeholder="Enter console access token..." style="flex:1; min-width:200px;" />
    <button class="primary" type="submit">Unlock</button>
  </form>
</section>

<section class="card stream-deck">
  <div class="stream-top">
    <div id="lifecycle-box" class="btn-group" style="display:none;">
      <span id="b-stream" class="badge">Stream: stopped</span>
      <button id="btn-start" class="ok" onclick="gameAction('start')">Start Game</button>
      <button id="btn-restart" onclick="gameAction('restart')">Restart</button>
      <button id="btn-stop" class="warn" onclick="gameAction('stop')">Stop Game</button>
    </div>
    <div id="spotlight-box" class="btn-group" style="display:none;"></div>
    <div id="playback-box" class="btn-group">
      <button id="btn-pause" onclick="togglePauseRemote()" disabled>Pause Game</button>
      <span class="muted" style="margin-left:4px; font-size:12px;">Speed:</span>
      <button class="spd-btn" data-speed="1" onclick="setGameSpeed(1)" disabled>1x</button>
      <button class="spd-btn" data-speed="2" onclick="setGameSpeed(2)" disabled>2x</button>
      <button class="spd-btn" data-speed="3" onclick="setGameSpeed(3)" disabled>4x</button>
      <button class="spd-btn" data-speed="4" onclick="setGameSpeed(4)" disabled>8x</button>
    </div>
  </div>
  <div id="launch-setup" class="setup-grid" style="display:none;">
    <label class="setup-field">Scenario <select id="cfg-scenario" onchange="launchDirty = true"></select></label>
    <label class="setup-field">Display
      <select id="cfg-headless" onchange="launchDirty = true">
        <option value="false">GUI Window</option>
        <option value="true">Headless</option>
      </select>
    </label>
    <label class="setup-field">Agents
      <select id="cfg-versus" onchange="launchDirty = true; syncSetupSdkVisibility()">
        <option value="false">Single (Neuro)</option>
        <option value="true">Versus (Neuro vs Evil)</option>
      </select>
    </label>
    <label class="setup-field">Director
      <select id="cfg-mock" onchange="launchDirty = true; syncSetupSdkVisibility()">
        <option value="true">Built-in Mock</option>
        <option value="false">Neuro SDK</option>
      </select>
    </label>
    <label id="wrap-playbook" class="setup-field">Playbook
      <select id="cfg-playbook" onchange="launchDirty = true">
        <option value="balanced">Balanced Park</option>
        <option value="coaster_demo">Custom Coaster Demo</option>
      </select>
    </label>
    <label id="wrap-sdk" class="setup-field" style="display:none;">SDK URL
      <input id="cfg-sdk" type="text" style="min-width:170px;" oninput="launchDirty = true" />
    </label>
    <label id="wrap-evil-sdk" class="setup-field" style="display:none;">Evil URL
      <input id="cfg-evil-sdk" type="text" style="min-width:170px;" oninput="launchDirty = true" />
    </label>
  </div>
  <div id="stream-error" class="err-banner" style="display:none;"></div>
  <div id="stream-notice" class="hint" style="margin-top:0; display:none;"></div>
</section>

<section id="versus-panel" class="card" style="display:none; margin-bottom: 14px;">
  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
    <h2 style="margin:0;">Versus Agent Deck &amp; Scoreboard</h2>
    <div id="focus-controls" class="row" style="margin-top:0;"></div>
  </div>
  <div id="agents-grid" class="agents-grid"></div>
  <div id="reservations-hint" class="hint"></div>
</section>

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
      <label class="toggle"><span>Coaster simulator</span><select id="t-coaster-mode" onchange="saveSettings()">
        <option value="engineering">Engineering</option><option value="assisted">Assisted</option>
      </select></label>
      <div class="hint">Engineering shows predicted speeds, forces and ratings. Assisted keeps warnings and fixes. Changes apply live.</div>
      <label class="toggle"><span>Normal Speed During Maintenance</span><input id="t-slow-maintenance" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle">
        <span>Cursor Speed</span>
        <span class="slider">
          <input id="t-motor" type="range" min="0" max="3" step="0.25" oninput="showMotorSpeed(this.value)" onchange="saveSettings(true)" />
          <output id="t-motor-val">--</output>
        </span>
      </label>
    </div>
    <div id="motor-hint" class="hint"></div>
  </section>

  <section class="card">
    <h2>Nudge & Active Menu</h2>
    <form class="row" onsubmit="sendNudge(event)">
      <select id="nudge-agent" style="display:none;"></select>
      <input id="nudge-input" type="text" placeholder="Send stream hint / nudge to Neuro..." />
      <button class="primary" type="submit">Send</button>
    </form>
    <div class="row">
      <button type="button" onclick="nudgeCustomCoaster()">Nudge: Build Custom Coaster</button>
    </div>
    <div id="active-menu" style="margin-top:12px"></div>
  </section>

  <section class="card">
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
      <h2 style="margin:0;">Prompt & Action Feed</h2>
      <select id="feed-filter" style="display:none;" onchange="if (currentState) render(currentState)"></select>
    </div>
    <ul id="feed" class="feed"></ul>
  </section>

  <section class="card" style="grid-column: 1 / -1;">
    <h2>Rides & Stalls</h2>
    <table>
      <thead><tr><th>ID</th><th>Name</th><th>Owner</th><th>Type</th><th>Status</th><th>Customers</th><th>Profit</th><th>Controls</th></tr></thead>
      <tbody id="rides-body"></tbody>
    </table>
  </section>
</div>

<script>
let currentState = null;
let launchDirty = false;
let scenarioKey = '';
let wsConn = null;

function getToken() {
  const fromUrl = new URLSearchParams(location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem('neuroConsoleToken', fromUrl);
    return fromUrl;
  }
  return sessionStorage.getItem('neuroConsoleToken') || '';
}

function showAuthBar(show) {
  document.getElementById('auth-bar').style.display = show ? '' : 'none';
}

function showNotice(msg, isError) {
  const el = document.getElementById('stream-notice');
  if (!msg) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.style.display = '';
  el.style.color = isError ? '#ffa198' : 'var(--muted)';
  el.textContent = msg;
}

async function apiFetch(url, options) {
  const token = getToken();
  const headers = Object.assign({}, (options && options.headers) || {});
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch(url, Object.assign({}, options || {}, { headers }));
  if (res.status === 401) {
    showAuthBar(true);
    throw new Error('Console authentication required.');
  }
  showAuthBar(false);
  return res;
}

async function unlockToken(e) {
  e.preventDefault();
  const val = document.getElementById('auth-token-input').value.trim();
  if (!val) return;
  sessionStorage.setItem('neuroConsoleToken', val);
  try {
    const res = await apiFetch('/api/state');
    const data = await res.json();
    render(data);
    connectWs();
  } catch (err) {
    showNotice(err.message || 'Invalid token.', true);
  }
}

function syncSetupSdkVisibility() {
  const useMock = document.getElementById('cfg-mock').value === 'true';
  const versus = document.getElementById('cfg-versus').value === 'true';
  document.getElementById('wrap-playbook').style.display = useMock ? '' : 'none';
  document.getElementById('wrap-sdk').style.display = useMock ? 'none' : '';
  document.getElementById('wrap-evil-sdk').style.display = !useMock && versus ? '' : 'none';
}

function readLaunchPatch() {
  const scenario = document.getElementById('cfg-scenario').value;
  const headless = document.getElementById('cfg-headless').value === 'true';
  const versus = document.getElementById('cfg-versus').value === 'true';
  const mock = document.getElementById('cfg-mock').value === 'true';
  const mockPlaybook = document.getElementById('cfg-playbook').value;
  const neuroWsUrl = document.getElementById('cfg-sdk').value.trim();
  const evilWsUrl = document.getElementById('cfg-evil-sdk').value.trim();
  return {
    ...(scenario ? { scenarioPath: scenario } : {}),
    headless,
    versus,
    mock,
    mockPlaybook,
    mockEvil: mock,
    ...(neuroWsUrl ? { neuroWsUrl } : {}),
    ...(evilWsUrl ? { evilWsUrl } : {}),
  };
}

async function nudgeCustomCoaster() {
  const sel = document.getElementById('nudge-agent');
  const agentId = currentState && currentState.multiAgent ? sel.value : undefined;
  await apiFetch('/api/nudge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: "Build a custom roller coaster! Start with start_build(category='custom_coaster'), add a lift hill, drops, hills or loops, close the circuit, and open it.",
      ...(agentId ? { agentId } : {}),
    }),
  });
  showNotice('Sent custom coaster nudge.', false);
}

async function gameAction(action) {
  showNotice('Executing ' + action + '...', false);
  try {
    const payload = action === 'stop' ? undefined : JSON.stringify(readLaunchPatch());
    const res = await apiFetch('/api/game/' + action, {
      method: 'POST',
      headers: payload ? { 'Content-Type': 'application/json' } : {},
      ...(payload ? { body: payload } : {}),
    });
    const out = await res.json();
    if (out.ok) {
      launchDirty = false;
      showNotice(out.message || 'Done.', false);
    } else {
      showNotice(out.message || out.error || 'Action failed.', true);
    }
    const st = await apiFetch('/api/state').then(r => r.json());
    render(st);
  } catch (err) {
    showNotice(err.message || 'Request failed.', true);
  }
}

async function togglePauseRemote() {
  const paused = !(currentState && currentState.park && currentState.park.paused);
  await override({ type: 'set_paused', paused });
}

async function setGameSpeed(speed) {
  await override({ type: 'set_speed', speed });
}

function renderStreamDeck(state) {
  const stream = state.stream;
  const lifecycleBox = document.getElementById('lifecycle-box');
  const setupBox = document.getElementById('launch-setup');
  const errBox = document.getElementById('stream-error');
  if (stream && stream.canControlLifecycle) {
    lifecycleBox.style.display = '';
    setupBox.style.display = '';
    const phaseLabels = {
      stopped: 'Stopped',
      starting: 'Starting...',
      running: 'Running',
      stopping: 'Stopping...',
      error: 'Error',
    };
    const bStream = document.getElementById('b-stream');
    bStream.textContent = 'Stream: ' + (phaseLabels[stream.phase] || stream.phase);
    bStream.className = 'badge ' + (stream.phase === 'running' ? 'ok' : (stream.phase === 'error' ? 'warn' : ''));

    const busy = stream.phase === 'starting' || stream.phase === 'stopping';
    const running = stream.phase === 'running';
    document.getElementById('btn-start').disabled = busy || running;
    document.getElementById('btn-restart').disabled = busy || !running;
    document.getElementById('btn-stop').disabled = busy || !running;

    const editable = stream.phase === 'stopped' || stream.phase === 'error';
    const scSel = document.getElementById('cfg-scenario');
    const scenarios = stream.scenarios || [];
    const nextKey = scenarios.map(s => s.path).join('|');
    if (nextKey !== scenarioKey) {
      scenarioKey = nextKey;
      scSel.innerHTML = scenarios.map(s => '<option value="' + esc(s.path) + '">' + esc(s.name) + '</option>').join('');
      launchDirty = false;
    }
    if (!launchDirty || !editable) {
      if (stream.config.scenarioPath) scSel.value = stream.config.scenarioPath;
      document.getElementById('cfg-headless').value = String(!!stream.config.headless);
      document.getElementById('cfg-versus').value = String(!!stream.config.versus);
      document.getElementById('cfg-mock').value = String(!!stream.config.mock);
      document.getElementById('cfg-playbook').value = stream.config.mockPlaybook || 'balanced';
      document.getElementById('cfg-sdk').value = stream.config.neuroWsUrl || '';
      document.getElementById('cfg-evil-sdk').value = stream.config.evilWsUrl || '';
      syncSetupSdkVisibility();
    }
    for (const id of ['cfg-scenario', 'cfg-headless', 'cfg-versus', 'cfg-mock', 'cfg-playbook', 'cfg-sdk', 'cfg-evil-sdk']) {
      document.getElementById(id).disabled = !editable;
    }

    if (stream.lastError) {
      errBox.style.display = '';
      errBox.textContent = stream.lastError;
    } else {
      errBox.style.display = 'none';
      errBox.textContent = '';
    }
  } else {
    lifecycleBox.style.display = 'none';
    setupBox.style.display = 'none';
    errBox.style.display = 'none';
  }

  const hasPark = !!state.park;
  const paused = !!(state.park && state.park.paused);
  const pauseBtn = document.getElementById('btn-pause');
  pauseBtn.disabled = !hasPark;
  pauseBtn.textContent = paused ? 'Resume Game' : 'Pause Game';
  pauseBtn.className = paused ? 'warn' : '';

  const curSpeed = state.park ? state.park.gameSpeed : state.settings.gameSpeed;
  for (const btn of document.querySelectorAll('.spd-btn')) {
    btn.disabled = !hasPark;
    btn.classList.toggle('active', hasPark && Number(btn.getAttribute('data-speed')) === curSpeed);
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function motorSpeedLabel(v) {
  v = Number(v);
  return v === 0 ? 'Instant' : v.toFixed(2).replace(/0$/, '') + 'x';
}

function showMotorSpeed(v) {
  document.getElementById('t-motor-val').textContent = motorSpeedLabel(v);
}

const MOTOR_OFF_REASONS = {
  headless: 'The game is running without a window, so there is no cursor.',
  unpatched: 'This is a stock OpenRCT2 build: actions are applied directly, with no cursor. Run scripts/build-openrct2.sh for the patched build.',
};

function renderMotor(motor, speed) {
  const badge = document.getElementById('b-motor');
  const hint = document.getElementById('motor-hint');
  const slider = document.getElementById('t-motor');
  const labels = { off: 'off', instant: 'instant', working: 'working', ready: 'ready' };
  badge.textContent = 'Cursor: ' + (labels[motor.state] || motor.state);
  badge.className = 'badge ' + (motor.state === 'off' ? 'warn' : motor.state === 'instant' ? '' : 'ok');
  slider.disabled = motor.state === 'off';
  // Leave the slider alone while it is being dragged.
  if (document.activeElement !== slider) {
    slider.value = String(Math.min(3, speed));
    showMotorSpeed(speed);
  }
  if (motor.state === 'off') {
    hint.textContent = MOTOR_OFF_REASONS[motor.reason] ||
      'No cursor (' + (motor.reason || 'unknown') + '). The patched build is out of date: run scripts/build-openrct2.sh and npm run build:plugin.';
  } else if (motor.management === false) {
    hint.textContent = 'This patched build is older (cursor API ' + motor.version + '): rides are built with the cursor, but prices, staff and finances are applied directly. Run scripts/build-openrct2.sh to update it.';
  } else if (motor.state === 'instant') {
    hint.textContent = 'Instant: builds and changes appear at once, with no cursor motion.';
  } else {
    hint.textContent = '';
  }
}

function syncAgentSelects(agents) {
  const nudgeSel = document.getElementById('nudge-agent');
  const feedSel = document.getElementById('feed-filter');
  const multi = agents.length > 1;
  nudgeSel.style.display = multi ? '' : 'none';
  feedSel.style.display = multi ? '' : 'none';
  if (!multi) return;

  const prevNudge = nudgeSel.value;
  nudgeSel.innerHTML =
    agents.map(a => '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>').join('') +
    '<option value="all">Both Agents</option>';
  if ([...nudgeSel.options].some(o => o.value === prevNudge)) {
    nudgeSel.value = prevNudge;
  }

  const prevFeed = feedSel.value || 'all';
  feedSel.innerHTML =
    '<option value="all">All Agents</option>' +
    agents.map(a => '<option value="' + esc(a.id) + '">' + esc(a.name) + ' only</option>').join('');
  if ([...feedSel.options].some(o => o.value === prevFeed)) {
    feedSel.value = prevFeed;
  }
}

function renderSpotlightControls(state) {
  const agents = state.agents || [];
  const box = document.getElementById('spotlight-box');
  const badge = document.getElementById('b-spotlight');
  if (!state.multiAgent || agents.length < 2) {
    box.style.display = 'none';
    badge.style.display = 'none';
    return '';
  }
  const focus = state.cameraFocus || 'auto';
  const activeAgent = agents.find(a => a.id === state.spotlightAgentId) || null;
  badge.style.display = '';
  badge.textContent = focus === 'auto'
    ? 'Spotlight: Auto' + (activeAgent ? ' (' + activeAgent.name + ')' : '')
    : 'Spotlight: ' + (activeAgent ? activeAgent.name : focus);
  badge.style.borderColor = activeAgent ? activeAgent.accent : '';
  badge.style.color = activeAgent ? activeAgent.accent : '';

  const autoSuffix = focus === 'auto' && activeAgent ? ' (' + esc(activeAgent.name) + ')' : '';
  const buttonsHtml =
    '<span class="muted" style="font-size:12px;">Spotlight:</span>' +
    '<button class="' + (focus === 'auto' ? 'active' : '') + '" onclick="override({type:\\'focus_agent\\',agentId:\\'auto\\'})">Auto' + autoSuffix + '</button>' +
    agents.map(a => {
      const selected = focus === a.id;
      const star = a.hasSpotlight ? '★ ' : '';
      const style = a.hasSpotlight ? ' style="border-color:' + esc(a.accent) + '"' : '';
      return '<button class="' + (selected ? 'active' : '') + '"' + style + ' onclick="override({type:\\'focus_agent\\',agentId:\\'' + esc(a.id) + '\\'})">' + star + esc(a.name) + '</button>';
    }).join('') +
    '<button onclick="override({type:\\'cycle_spotlight\\'})">Swap</button>';

  box.style.display = '';
  box.innerHTML = buttonsHtml;
  return buttonsHtml;
}

function renderVersusPanel(state) {
  const panel = document.getElementById('versus-panel');
  const agents = state.agents || [];
  const focusHtml = renderSpotlightControls(state);
  if (!state.multiAgent) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = '';

  const focus = state.cameraFocus || 'auto';
  document.getElementById('focus-controls').innerHTML = focusHtml;

  document.getElementById('agents-grid').innerHTML = agents.map(a => {
    const actionBtn = a.activeRideDraft
      ? '<button onclick="override({type:\\'scrap_ride\\',agentId:\\'' + esc(a.id) + '\\'})">Scrap Draft</button>'
      : a.activeCoasterDraft
      ? '<button onclick="override({type:\\'scrap_coaster\\',agentId:\\'' + esc(a.id) + '\\'})">Scrap Draft</button>'
      : a.activeMenu
        ? '<button onclick="override({type:\\'cancel_build\\',agentId:\\'' + esc(a.id) + '\\'})">Cancel Menu</button>'
        : '';
    const locked = focus === a.id;
    const spotlightPill = a.hasSpotlight
      ? '<span class="badge ok" style="border-color:' + esc(a.accent) + '; color:' + esc(a.accent) + ';">★ Spotlight</span>'
      : '';
    const cardStyle = 'border-top-color:' + esc(a.accent) +
      (a.hasSpotlight ? '; border-color:' + esc(a.accent) + '; box-shadow: 0 0 0 1px ' + esc(a.accent) : '');
    return '<div class="agent-card" style="' + cardStyle + '">' +
      '<div class="agent-hdr">' +
        '<strong>' + esc(a.name) + ' ' + spotlightPill + '</strong>' +
        '<span class="badge ' + (a.connected ? 'ok' : 'warn') + '">' + (a.connected ? a.mode : 'offline') + '</span>' +
      '</div>' +
      '<div class="agent-stats">' +
        '<div><div class="muted">Rides</div><strong>' + a.ridesOwned + '</strong></div>' +
        '<div><div class="muted">Riders</div><strong>' + a.totalCustomers + '</strong></div>' +
        '<div><div class="muted">Profit</div><strong>' + esc(a.totalProfitFormatted) + '</strong></div>' +
      '</div>' +
      '<div class="row">' +
        '<label class="toggle" style="flex:1; padding:4px 8px;"><span>Chaos</span><input type="checkbox" ' + (a.chaosEnabled ? 'checked' : '') + ' onchange="saveAgentChaos(\\'' + esc(a.id) + '\\', this.checked)" /></label>' +
        '<button onclick="override({type:\\'focus_agent\\',agentId:\\'' + esc(a.id) + '\\'})"' + (locked ? ' disabled' : '') + '>' + (locked ? 'In Spotlight' : 'Spotlight') + '</button>' +
        actionBtn +
      '</div>' +
    '</div>';
  }).join('');

  const resList = state.reservations || [];
  const players = state.players || [];
  const resText = resList.length > 0
    ? 'Active soft site reservations: ' + resList.map(r => r.agentName + ' (' + (r.label || r.reservationId) + ', ' + r.tileCount + ' tiles)').join('; ')
    : 'No active soft site reservations.';
  const playersText = players.length > 0
    ? ' · Multiplayer players: ' + players.map(p => p.name).join(', ')
    : '';
  document.getElementById('reservations-hint').textContent = resText + playersText;
}

function render(state) {
  currentState = state;
  renderStreamDeck(state);
  const agents = state.agents || [];
  syncAgentSelects(agents);
  renderVersusPanel(state);
  renderMotor(state.motor || { state: 'off' }, state.settings.motorSpeed);
  const bPause = document.getElementById('b-pause');
  bPause.style.display = state.park && state.park.paused ? '' : 'none';
  const bNeuro = document.getElementById('b-neuro');
  if (state.multiAgent) {
    const up = agents.filter(a => a.connected).length;
    bNeuro.textContent = 'Agents: ' + up + '/' + agents.length + ' connected';
    bNeuro.className = 'badge ' + (up === agents.length ? 'ok' : 'warn');
  } else {
    bNeuro.textContent = state.neuroConnected ? 'Neuro: connected' : 'Neuro: disconnected';
    bNeuro.className = 'badge ' + (state.neuroConnected ? 'ok' : 'warn');
  }
  document.getElementById('b-mode').textContent = 'Mode: ' + state.mode;
  document.getElementById('b-date').textContent = state.park ? state.park.date : '--';

  if (state.park) {
    document.getElementById('k-cash').textContent = state.park.cashFormatted;
    document.getElementById('k-guests').textContent = String(state.park.guests);
    document.getElementById('k-rating').textContent = state.park.rating + '/999';
    document.getElementById('k-loan').textContent = state.park.loanFormatted;
    document.getElementById('k-weather').textContent = state.park.weather;
    document.getElementById('k-open').textContent = state.park.paused ? 'PAUSED' : (state.park.open ? 'OPEN' : 'CLOSED');
  } else {
    for (const id of ['k-cash', 'k-guests', 'k-rating', 'k-loan', 'k-weather', 'k-open']) {
      document.getElementById(id).textContent = '--';
    }
  }

  document.getElementById('t-chaos').checked = !!state.settings.chaosEnabled;
  document.getElementById('t-cam').checked = !!state.settings.autoCamera;
  document.getElementById('t-hud').checked = !!state.settings.hudVisible;
  document.getElementById('t-autopause').checked = !!state.settings.autoPauseOnModal;
  document.getElementById('t-coaster-mode').value = state.settings.coasterMode || 'engineering';
  document.getElementById('t-slow-maintenance').checked = !!state.settings.slowMaintenance;

  const menuEl = document.getElementById('active-menu');
  if (state.activeRideDraft) {
    const d = state.activeRideDraft;
    menuEl.innerHTML =
      '<div><strong>Ride Builder: ' + esc(d.name) + '</strong> (step ' + d.stepId + ')</div>' +
      '<div>' + esc(d.position) + '</div><div>Recent: ' + esc(d.history.slice(-10).join(' ')) + '</div>' +
      '<div>Choices: ' + esc(d.choices.join(' ')) + '</div>' +
      '<div class="row"><button onclick="override({type:\\'scrap_ride\\'})">Scrap Draft</button></div>';
  } else if (state.activeCoasterDraft) {
    const d = state.activeCoasterDraft;
    const ein = d.sim && d.sim.ratings
      ? ' | E=' + (d.sim.ratings.excitement / 100).toFixed(2) + ' I=' + (d.sim.ratings.intensity / 100).toFixed(2) + ' N=' + (d.sim.ratings.nausea / 100).toFixed(2)
      : '';
    const diags = (d.diagnostics || []).slice(0, 3).map(x => '<div>[' + esc(x.severity.toUpperCase()) + '] ' + esc(x.message) + '</div>').join('');
    menuEl.innerHTML =
      '<div><strong>Coaster Builder: ' + esc(d.rideName) + '</strong> (step ' + d.stepId + ', ' + (d.isClosed ? 'CLOSED' : 'OPEN') + ')</div>' +
      '<div class="hint">' + esc(d.rideTypeName) + ' | Sections: ' + d.sectionCount + (d.sim ? ' | Head: ' + d.headSpeedMph + ' mph (max ' + d.sim.maxSpeedMph + '), latG ' + d.sim.maxLateralG.toFixed(1) + ein : ' | Assisted') + '</div>' +
      diags +
      '<div class="row"><button onclick="override({type:\\'scrap_coaster\\'})">Scrap Draft</button></div>';
  } else if (state.activeMenu) {
    menuEl.innerHTML = '<div><strong>Placing: ' + esc(state.activeMenu.itemName) + '</strong> (menu ' + state.activeMenu.menuId + ')</div>' +
      state.activeMenu.proposals.map(p =>
        '<div class="row"><span>#' + p.choice + ' ' + esc(p.summary) + '</span>' +
        '<button onclick="override({type:\\'choose_site\\',choice:' + p.choice + '})">Build #' + p.choice + '</button></div>'
      ).join('') +
      '<div class="row"><button onclick="override({type:\\'cancel_build\\'})">Cancel Placement</button></div>';
  } else {
    menuEl.innerHTML = '<span class="muted">No active placement menu.</span>';
  }

  const filterVal = state.multiAgent ? (document.getElementById('feed-filter').value || 'all') : 'all';
  const filteredActivity = (state.activity || []).filter(a => filterVal === 'all' || a.agentId === filterVal);
  document.getElementById('feed').innerHTML = filteredActivity.slice(0, 30).map(a => {
    const agentTag = state.multiAgent && a.agentName ? '[' + esc(a.agentName) + '] ' : '';
    return '<li><span class="muted">' + agentTag + '[' + esc(a.source) + ']</span> ' + esc(a.summary) + '</li>';
  }).join('');

  document.getElementById('rides-body').innerHTML = (state.rides || []).map(r =>
    '<tr><td>#' + r.id + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.owner || '—') + '</td><td>' + esc(r.classification) + '</td><td>' + esc(r.status) + '</td><td>' + r.customers + '</td><td>' + esc(r.profitFormatted) + '</td>' +
    '<td><button onclick="override({type:\\'focus_ride\\',rideId:' + r.id + '})">Cam</button> ' +
    '<button onclick="override({type:\\'toggle_ride_status\\',rideId:' + r.id + ',status:\\'' + (r.status === 'open' ? 'close' : 'open') + '\\'})">' + (r.status === 'open' ? 'Close' : 'Open') + '</button></td></tr>'
  ).join('');
}

async function saveAgentChaos(agentId, checked) {
  const res = await apiFetch('/api/settings', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ agentId, chaosEnabled: checked }),
  });
  render(await res.json());
}

// The slider's value is sent only when the slider itself was moved: a speed set from the
// command line need not be one of its steps, and ticking a checkbox must not round it.
async function saveSettings(motorMoved) {
  const slider = document.getElementById('t-motor');
  if (motorMoved) slider.blur();
  const res = await apiFetch('/api/settings', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({
      chaosEnabled: document.getElementById('t-chaos').checked,
      autoCamera: document.getElementById('t-cam').checked,
      hudVisible: document.getElementById('t-hud').checked,
      autoPauseOnModal: document.getElementById('t-autopause').checked,
      coasterMode: document.getElementById('t-coaster-mode').value,
      slowMaintenance: document.getElementById('t-slow-maintenance').checked,
      ...(motorMoved ? { motorSpeed: Number(slider.value) } : {}),
    }),
  });
  render(await res.json());
}

async function sendNudge(e) {
  e.preventDefault();
  const inp = document.getElementById('nudge-input');
  if (!inp.value.trim()) return;
  const sel = document.getElementById('nudge-agent');
  const agentId = currentState && currentState.multiAgent ? sel.value : undefined;
  await apiFetch('/api/nudge', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ message: inp.value, ...(agentId ? { agentId } : {}) }),
  });
  inp.value = '';
}

async function override(cmd) {
  const res = await apiFetch('/api/override', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify(cmd),
  });
  const out = await res.json().catch(() => null);
  if (out && out.ok === false && out.message) {
    showNotice(out.message, true);
  }
}

function connectWs() {
  if (wsConn) {
    try { wsConn.close(); } catch {}
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getToken();
  const qs = token ? '?token=' + encodeURIComponent(token) : '';
  const ws = new WebSocket(proto + '//' + location.host + '/ws' + qs);
  wsConn = ws;
  ws.onmessage = (ev) => {
    try { render(JSON.parse(ev.data)); } catch {}
  };
  ws.onclose = (ev) => {
    if (ev.code === 1008) {
      showAuthBar(true);
      return;
    }
    setTimeout(connectWs, 1000);
  };
}

apiFetch('/api/state').then(r => r.json()).then(render).catch(() => {});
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
function getToken() {
  return new URLSearchParams(location.search).get('token') || '';
}
function render(s) {
  if (!s.park && s.stream && s.stream.canControlLifecycle) {
    document.getElementById('ov-title').textContent = 'Neuro-Coaster · ' + (s.stream.phase || 'standby').toUpperCase();
    document.getElementById('ov-kpis').textContent = 'Standby — waiting for stream start';
  } else if (s.multiAgent && Array.isArray(s.agents) && s.agents.length > 0) {
    const spotAgent = s.agents.find(a => a.id === s.spotlightAgentId);
    const spotTag = spotAgent ? ' · ★ ' + spotAgent.name : '';
    document.getElementById('ov-title').textContent = s.agents.map(a => a.name + ' (' + a.mode + ')').join(' vs ') + spotTag;
    const score = s.agents.map(a => a.name + ': ' + a.ridesOwned + ' rides · ' + a.totalProfitFormatted).join(' | ');
    document.getElementById('ov-kpis').textContent = (s.park ? s.park.cashFormatted + ' | G:' + s.park.guests + ' · ' : '') + score;
  } else {
    document.getElementById('ov-title').textContent = 'Neuro-Coaster · ' + s.mode;
    if (s.park) {
      document.getElementById('ov-kpis').textContent =
        s.park.name + ' | ' + s.park.cashFormatted + ' | Guests: ' + s.park.guests + ' | Rating: ' + s.park.rating + (s.park.paused ? ' | PAUSED' : '');
    }
  }
  const lines = s.activeRideDraft
    ? [s.activeRideDraft.name + ' (step ' + s.activeRideDraft.stepId + ')', s.activeRideDraft.position, s.activeRideDraft.history.slice(-8).join(' ')]
    : s.activeCoasterDraft
    ? [
        'Draft: ' + s.activeCoasterDraft.rideName + ' (step ' + s.activeCoasterDraft.stepId + ', ' + (s.activeCoasterDraft.isClosed ? 'CLOSED' : 'OPEN') + ')',
        s.activeCoasterDraft.sim ? 'Spd ' + s.activeCoasterDraft.headSpeedMph + 'mph | LatG ' + s.activeCoasterDraft.sim.maxLateralG.toFixed(1) : 'Assisted',
        ...(s.activeCoasterDraft.diagnostics || []).slice(0, 2).map(d => '! ' + d.message),
      ]
    : s.activeMenu
      ? s.activeMenu.proposals.map(p => '#' + p.choice + ' ' + p.summary)
      : (s.activity || []).slice(0, 4).map(a => '[' + a.source + '] ' + a.summary);
  document.getElementById('ov-lines').innerHTML = lines.map(l => '<div class="line"></div>').join('');
  const nodes = document.getElementById('ov-lines').children;
  for (let i = 0; i < lines.length; i++) nodes[i].textContent = lines[i];
}
function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getToken();
  const qs = token ? '?token=' + encodeURIComponent(token) : '';
  const ws = new WebSocket(proto + '//' + location.host + '/ws' + qs);
  ws.onmessage = (e) => { try { render(JSON.parse(e.data)); } catch {} };
  ws.onclose = () => setTimeout(connect, 1000);
}
const tok = getToken();
fetch('/api/state', tok ? { headers: { 'Authorization': 'Bearer ' + tok } } : {})
  .then(r => r.json())
  .then(render)
  .catch(() => {});
connect();
</script>
</body>
</html>`;
}
