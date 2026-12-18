import { MOTOR_SPEED_MAX } from "../config.ts";
import { consoleStyles } from "./ui-styles.ts";
import { consoleSetup } from "./ui-setup.ts";
import { consolePanels } from "./ui-panels.ts";
import { consoleRender } from "./ui-render.ts";

export function renderConsoleHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Neuro-Coaster Stream Console</title>
<style>${consoleStyles}</style>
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
      <label class="toggle"><span>Let Neuro open the park</span><input id="t-opening" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle"><span>Normal Speed During Maintenance</span><input id="t-slow-maintenance" type="checkbox" onchange="saveSettings()" /></label>
      <label class="toggle">
        <span>Cursor Speed</span>
        <span class="slider">
          <input id="t-motor" type="range" min="0" max="${MOTOR_SPEED_MAX}" step="0.25" oninput="showMotorSpeed(this.value)" onchange="saveSettings(true)" />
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
    <details class="hint" style="margin-bottom:8px">
      <summary style="cursor:pointer">Estimated SDK tokens</summary>
      <div id="token-usage"></div>
      <div class="muted">Approx. 4 UTF-8 bytes per token. Provider billing and prompt caching may differ.</div>
    </details>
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

<script>${consoleSetup}${consolePanels}${consoleRender}</script>
</body>
</html>`;
}
