// All installation names, paths and server messages are inserted as text.
export const setupClient = String.raw`
const $ = id => document.getElementById(id);
const hints = {
  demo: 'Offline demo with MockDirector. No account or API key needed.',
  gary: 'Start Gary separately on this computer. Your chosen provider may charge for play.',
  neuro: 'Connect to an existing Neuro SDK server. A Neuro-sama connection is required.',
  custom: 'Connect another Neuro SDK-compatible server. Use an address without credentials.'
};
const addresses = { gary:'ws://127.0.0.1:8000', neuro:'ws://127.0.0.1:8000', custom:'' };
let mode, valid = false, checking = 0, busy = false, folder, files, parentDir;
const basename = value => value.split(/[\\/]/).pop();
async function api(action, params = {}) {
  const response = await fetch(location.pathname, {method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,...params})});
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}
function error(e) {
  $('message').className='bad';
  $('message').textContent=e.message;
}
function refresh() {
  $('start').disabled = busy || !valid || !$('park').value || !mode || (mode !== 'demo' && !$('sdk').value.trim());
  $('detail').textContent=$('park').value || 'Choose a .SC6 scenario or open a .park or .SV6 save.';
  $('detail').style.overflowWrap='anywhere';
}
function player(next) {
  if (mode && mode !== 'demo') addresses[mode]=$('sdk').value;
  mode=next;
  document.querySelectorAll('[data-mode]').forEach(el => el.setAttribute('aria-pressed',el.dataset.mode===mode));
  $('hint').textContent=hints[mode];
  $('endpoint').hidden=mode==='demo';
  $('sdk').value=addresses[mode] || '';
  refresh();
}
function choosePark(file) {
  if (file && !Array.from($('park').options).some(opt=>opt.value===file)) $('park').add(new Option(basename(file),file));
  if (file) $('park').value=file;
  refresh();
}
function reset() {
  checking++;
  valid=false;
  $('park').replaceChildren();
  $('report').className='note';
  $('report').textContent='Choose the installation folder containing Data and ObjData, then check it.';
  refresh();
}
async function check(preferred) {
  reset();
  const id=checking;
  $('report').textContent='Checking files…';
  try {
    const r=await api('check',{assets:$('assets').value});
    if(id!==checking)return;
    $('assets').value=r.root;
    if(r.errors.length)throw Error(r.errors.join(' '));
    valid=true;
    $('report').className='note good';
    $('report').textContent=['RCT2 found',...r.packs,r.designs+' track designs',r.parks.length+' parks'].join('  ·  ');
    for(const park of r.parks)$('park').add(new Option(park.name,park.path));
    choosePark(preferred || r.parks.find(p=>p.name.toLowerCase()==='crazy castle')?.path);
  }catch(e){
    if(id!==checking)return;
    $('report').className='note bad';
    $('report').textContent=e.message+' Browse to your RCT2 installation.';
  }
}
function button(text,click,cls='') {
  const b=document.createElement('button'); b.textContent=text;b.onclick=click;b.className=cls;return b;
}
async function visit(dir) {
  $('problem').textContent='';
  try {
    const data=await api('browse',{folder:dir,parks:files});
    folder=data.folder;parentDir=data.parent;
    $('location').value=folder;
    $('roots').replaceChildren(...data.roots.map(root=>button(root,()=>visit(root))));
    $('entries').replaceChildren(
      ...data.files.map(file=>button(basename(file),()=>{choosePark(file);$('picker').close();},'file')),
      ...data.folders.map(f=>button('▸  '+basename(f),()=>visit(f))));
    $('entries').scrollTop=0;
    $('use').disabled=false;
    if(!$('entries').children.length)$('entries').textContent=files?'No parks in this folder.':'No subfolders.';
  }catch(e){
    $('problem').textContent=e.message;
    $('use').disabled=true;
  }
}
async function pick(isFile) {
  files=isFile;
  $('pickTitle').textContent=files?'Open a scenario or save':'Choose the RCT2 installation folder';
  $('use').hidden=files;
  $('use').disabled=true;
  $('entries').replaceChildren();
  $('picker').showModal();
  await visit('');
}
$('folders').onclick=()=>pick(false);
$('files').onclick=()=>pick(true);
$('up').onclick=()=>visit(parentDir);
$('home').onclick=()=>visit('');
$('go').onclick=()=>{
  const path=$('location').value;
  if(files && /\.(sc6|park|sv6)$/i.test(path)){choosePark(path);$('picker').close();return;}
  visit(path);
};
$('location').onkeydown=e=>{if(e.key==='Enter')$('go').click();};
$('location').oninput=()=>{$('use').disabled=true;};
$('cancel').onclick=()=>$('picker').close();
$('use').onclick=()=>{$('assets').value=folder;$('picker').close();check();};
$('assets').oninput=reset;
$('assets').onkeydown=e=>{if(e.key==='Enter')check();};
$('check').onclick=()=>check($('park').value);
$('found').onchange=()=>{$('assets').value=$('found').value;check();};
$('park').onchange=refresh;
$('sdk').oninput=refresh;
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>player(b.dataset.mode));
$('start').onclick=async()=>{
  busy=true;refresh();
  $('message').textContent='Starting OpenRCT2 and the Stream Console…';
  $('message').className='';
  try {
    const r=await api('start',{assets:$('assets').value,park:$('park').value,player:mode,sdk:$('sdk').value});
    location.replace(r.url);
  }catch(e){busy=false;refresh();error(e);}
};
api('defaults').then(d=>{
  for(const i of d.installs)$('found').add(new Option(i.name+' — '+i.folder,i.folder));
  $('found').hidden=d.installs.length<2;
  $('found').value=d.assets;
  $('assets').value=d.assets;
  if(d.sdk)addresses[d.player==='demo'?'neuro':d.player]=d.sdk;
  player(d.player);
  check(d.park);
}).catch(error);
`;
