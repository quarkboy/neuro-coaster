import { setupClient } from "./ui-client.ts";

export const setupHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Neuro Coaster · Park setup</title>
<style>
:root{color-scheme:dark;--ink:#f8f7ff;--muted:#b4b7ce;--line:#393b55;--mint:#67edd3;--pink:#ff88b8;--gold:#ffdf61}
*{box-sizing:border-box}
body{margin:0;background:#101222 radial-gradient(#252841 1px,transparent 1px) 0 0/22px 22px;color:var(--ink);font:16px/1.45 system-ui,sans-serif}
main{width:min(840px,94%);margin:clamp(14px,5vh,60px) auto}
header,section,footer,dialog{background:#1b1d34;border:1px solid var(--line);padding:22px 30px}
header{position:relative;overflow:hidden;background:#252645;border-radius:20px 20px 0 0}
h1,h2,p{margin:0}h1{font-size:clamp(26px,5vw,46px);font-weight:950;letter-spacing:-.045em;color:var(--gold)}
h1 span{color:var(--pink)}header p,.number{font:bold 13px monospace;letter-spacing:1.6px;text-transform:uppercase;color:var(--mint)}
header svg{position:absolute;right:0;bottom:0;width:43%;height:auto}
h2{font-size:19px;display:flex;align-items:center;gap:12px;margin-bottom:12px}
section,footer{border-top:none}
.row,footer,nav{display:flex;align-items:center;gap:10px}
.row>*:first-child{flex:1;min-width:0}
small,.note{display:block;color:var(--muted);font-size:14px;margin-top:8px}
.good{color:var(--mint)}.bad{color:#ffadbc}
input,select,button{border-radius:9px;border:1px solid #525474;padding:11px 13px;font:inherit;color:inherit;background:#111329;max-width:100%}
input,select{width:100%}button{font-weight:650;cursor:pointer;background:#323554}
button:hover{border-color:var(--mint)}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:3px solid var(--mint);outline-offset:2px}
#found{margin-bottom:10px}
#players{display:grid;grid-template-columns:repeat(4,1fr);gap:9px}
#players button[aria-pressed=true]{background:#473047;border-color:var(--pink);color:#ffb7d6}
#endpoint{margin-top:12px}#endpoint label{font-size:14px}
footer{border-radius:0 0 20px 20px;justify-content:space-between;background:#22243c}
footer p{max-width:60%;font-size:14px;color:var(--muted);overflow-wrap:anywhere}
.primary{background:var(--mint);color:#101222;border:none;padding-inline:24px}
dialog{width:min(660px,95%);border-radius:14px}dialog::backdrop{background:#050513c9}
nav{margin-bottom:10px;flex-wrap:wrap}
#entries{height:42vh;overflow:auto;margin:12px 0;border-block:1px solid var(--line)}
#entries button{width:100%;display:block;text-align:left;border:0;background:none;overflow-wrap:anywhere}
#entries button:hover,#entries button:focus-visible{background:#393c61}
#entries .file{color:var(--mint)}
[hidden]{display:none!important}
@media(max-width:630px){header,section,footer,dialog{padding:16px}header svg{display:none}#players{grid-template-columns:1fr 1fr}footer{flex-direction:column;align-items:stretch}footer p{max-width:none}.row{flex-wrap:wrap}.row input{flex-basis:100%!important}}
</style></head>
<body><main>
<header><p>Park setup  /  OpenRCT2</p><h1><span>NEURO</span> COASTER</h1>
<svg viewBox="0 0 360 120" fill="none" aria-hidden="true">
<path stroke="#585b8f" stroke-width="4" d="M30 109v20m28-49v50M89 40v90M122 28v102M154 54v70m35-30v35m40-26v22m40-43v42m40-58v60m38-35v40"/>
<path id="rail" d="M-5 114C50 115 62 22 115 22S165 100 221 100S284 20 367 102" stroke="#baaaff" stroke-width="4"/>
<use href="#rail" y="8" stroke="#baaaff"/><g transform="rotate(-22 80 36)">
<path fill="#ffdf61" d="M63 18h21v14H63z"/><path fill="#ff88b8" d="M87 15h22v14H87z"/>
<g fill="#fff7e3"><circle cx="72" cy="13" r="5"/><circle cx="96" cy="10" r="5"/></g></g></svg></header>
<section><h2><span class="number">01</span> Find your RCT2 files</h2>
<select aria-label="Detected installations" id="found" hidden></select>
<div class="row"><input id="assets" aria-label="RCT2 installation folder" placeholder="Folder containing Data and ObjData" spellcheck="false">
<button id="folders">Browse</button><button id="check">Check</button></div>
<p id="report" class="note" role="status">Looking for installed games…</p></section>
<section><h2><span class="number">02</span> Who’s playing?</h2>
<div id="players" role="group" aria-label="Player">
<button data-mode="demo">Demo</button><button data-mode="gary">Gary</button>
<button data-mode="neuro">Neuro-sama</button><button data-mode="custom">Custom</button></div>
<div id="endpoint" hidden><label for="sdk">Neuro SDK WebSocket address</label><input id="sdk" spellcheck="false" autocomplete="off"></div>
<p class="note" id="hint"></p></section>
<section><h2><span class="number">03</span> Choose a park</h2>
<div class="row"><select id="park" aria-label="Scenario or saved park"></select><button id="files">Open file…</button></div>
<small id="detail"></small></section>
<footer><p id="message" role="status">Your choices are saved locally when you start.</p><button id="start" class="primary" disabled>Start game →</button></footer>
</main>
<dialog id="picker" aria-labelledby="pickTitle"><h2 id="pickTitle">Choose a folder</h2>
<nav><button id="home">Home</button><button id="up">Up</button><span id="roots"></span></nav>
<div class="row"><input id="location" aria-label="Path" spellcheck="false"><button id="go">Go</button></div>
<div id="entries"></div><div class="row"><small class="bad" id="problem" role="alert"></small><button id="cancel">Cancel</button><button id="use" class="primary">Use folder</button></div>
</dialog><script>${setupClient}</script></body></html>`;
