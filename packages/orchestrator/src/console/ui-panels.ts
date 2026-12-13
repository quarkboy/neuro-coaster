// Inlined by ui.html.ts into the standalone stream console.
export const consolePanels = `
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
`;
