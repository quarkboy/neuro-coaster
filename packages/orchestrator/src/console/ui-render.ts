// Inlined by ui.html.ts into the standalone stream console.
export const consoleRender = `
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
  document.getElementById('t-opening').checked = !!state.settings.allowParkOpening;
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
  document.getElementById('token-usage').innerHTML = agents
    .filter(a => a.tokenUsage && (filterVal === 'all' || a.id === filterVal))
    .map(a => {
      const { catalog, sent, sinceBrief, briefRefreshTokens } = a.tokenUsage;
      const n = value => value.toLocaleString();
      return '<p><strong>' + esc(a.name) + '</strong> · ' +
        (briefRefreshTokens ? n(sinceBrief) + ' / ' + n(briefRefreshTokens) + ' since brief' : 'Refresh disabled') +
        '<br>Active catalog · ' + catalog.actions + ' actions · ' + n(catalog.total) + ' tokens' +
        '<br>Schema ' + n(catalog.schemas) + ' · Descriptions ' + n(catalog.descriptions) + ' · Other ' + n(catalog.other) +
        '<br>Session sent · ' + n(sent.total) + ' tokens · ' + n(sent.registrations) + ' registrations' +
        '<br>Definitions ' + n(sent.schemas + sent.descriptions + sent.other) + ' · Context ' + n(sent.contexts) +
        ' · Results ' + n(sent.results) + ' · Forces ' + n(sent.forces) + '</p>';
    }).join('');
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
      allowParkOpening: document.getElementById('t-opening').checked,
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
    if (wsConn !== ws) return;
    if (ev.code === 1008) {
      showAuthBar(true);
      return;
    }
    setTimeout(connectWs, 1000);
  };
}

apiFetch('/api/state').then(r => r.json()).then(render).then(connectWs).catch(() => showAuthBar(true));
`;
