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
