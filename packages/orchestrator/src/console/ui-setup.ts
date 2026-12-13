// Inlined by ui.html.ts into the standalone stream console.
export const consoleSetup = `
let currentState = null;
let launchDirty = false;
let scenarioKey = '';
let wsConn = null;

function getToken() {
  const fromUrl = new URLSearchParams(location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem('neuroConsoleToken', fromUrl);
    history.replaceState(null, '', location.pathname);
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
`;
