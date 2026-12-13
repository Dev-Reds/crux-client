
const { ipcRenderer, shell } = require('electron');
const path = require('path');
function rlog(msg){ try{ ipcRenderer.send('renderer-log', msg); }catch{} }
window.onerror = (msg, src, line, col, err) => { rlog(`ERROR: ${msg} at ${src}:${line}:${col} ${err?.stack||''}`); };
window.addEventListener('unhandledrejection', (e) => { rlog(`UNHANDLED PROMISE: ${e.reason?.stack||e.reason}`); });

// â”€â”€ Service-down toasts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// A toast stays on screen until it is clicked away OR the service answers again.
// The main process owns the polling; this side only reacts to its broadcasts.
(() => {
  const box = document.getElementById('svc-toasts');
  if(!box) return;
  const live = new Map(); // id -> element (the dismissed flag lives in main)

  function flashOut(el){
    if(!el) return;
    el.classList.remove('svc-in');
    el.classList.add('svc-out');
    setTimeout(()=>el.remove(), 300);
  }

  function upsert(s){
    const el = live.get(s.id);
    if(s.up){ if(el){ flashOut(el); live.delete(s.id); } return; }
    if(s.dismissed){ if(el){ flashOut(el); live.delete(s.id); } return; }
    if(live.has(s.id)) return;
    const d = document.createElement('div');
    d.className = 'svc-toast';
    d.innerHTML = '<span class="svc-dot"></span>';
    const t = document.createElement('span');
    t.textContent = s.name + ' is down';
    d.appendChild(t);
    d.addEventListener('click', ()=>{
      flashOut(d);
      live.delete(s.id);
      ipcRenderer.invoke('service-dismiss', s.id).catch(()=>{});
    });
    live.set(s.id, d);
    box.appendChild(d);
    // Force a layout flush so the transition actually runs: without this the
    // element is inserted and classed in the same frame and it would just pop in.
    void d.offsetWidth;
    d.classList.add('svc-in');
  }

  ipcRenderer.on('service-status', (_e, list)=>{
    if(!Array.isArray(list)) return;
    for(const s of list) upsert(s);
  });
  // kick off one poll shortly after boot so a service that is already down
  // is caught on the very first minute instead of after the first interval
  setTimeout(()=>ipcRenderer.invoke('service-check-now').catch(()=>{}), 8000);
})();

// ────────────────────────────────────────
// STATE
// ────────────────────────────────────────
let settings={}, accounts=[], profiles=[], installedMods=[], launchedVersions=[], mcVersionList=[], recentHistory=[];
let currentSource='modrinth', profileModMode=false, profilePackMode=null;
let editingProfileId=null, editingPackData={};
let currentAccentIdx=0;   // 0 = Website-Lila (#a06cff)
let searchDebounce=null, modSearchOffset=0, modSearchQuery='', isLoadingMods=false;
let modSearchSeq=0;
let instances={}, selectedInstanceId=null, autoScrollLogs=true;
let pendingLaunchServer=null;
let pendingLaunchWorld=null;
const PAGE_SIZE=15;

// Dev builds ("-dev" in package.json version) have update detection turned off.
const DEV_BUILD = (()=>{ try { return /-dev\b/i.test(require('./package.json').version); } catch { return false; } })();
// Zweites Fenster (?updatewin=1): zeigt nur das Update-Overlay im Launcher-Theme.
const UPDATE_WINDOW_MODE = (()=>{ try { return new URLSearchParams(location.search).has('updatewin'); } catch { return false; } })();

// â”€â”€ Online / offline indicator â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
let appOnline=true;
function updateOfflineUI(){
  const banner=document.getElementById('offline-banner');
  if(!banner) return;
  banner.style.display=(!appOnline||!navigator.onLine)?'flex':'none';
}
function checkConnectivity(){
  ipcRenderer.invoke('check-online')
    .then(online=>{ appOnline = online !== false; })
    .catch(()=>{ appOnline=false; })
    .finally(updateOfflineUI);
}
// â”€â”€ Foreground-only background checks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function appInForeground(){ return document.visibilityState === 'visible'; }
window.addEventListener('online',()=>{appOnline=true;updateOfflineUI();});
window.addEventListener('offline',()=>{appOnline=false;updateOfflineUI();});
setInterval(()=>{ if(appInForeground()) checkConnectivity(); },30000);
checkConnectivity();
// Re-run key checks when the window becomes visible again
window.addEventListener('visibilitychange',()=>{
  if(!appInForeground()) return;
  checkConnectivity();
  updateSkinDisplay();
  refreshFriendStatuses(); renderChatFriends(); refreshFriendRequests();
});

// ────────────────────────────────────────
// ACCENTS
// ────────────────────────────────────────
const ACCENTS=['#a06cff','#e74c3c','#e67e22','#f39c12','#f1c40f','#2ecc71','#1abc9c','#00bcd4','#3498db','#2980b9','#5c6bc0','#9b59b6','#e91e63','#ff5722','#607d8b','#795548','#ffffff'];
const ACCENT_CSS=ACCENTS;
// Indizes der hellen Akzente — darauf kommt dunkler Text statt weiss
const ACCENT_LIGHT=[0,4,5,6,7,16];

function applyAccent(idx){
  const col=ACCENTS[idx];
  document.documentElement.style.setProperty('--acc', col);
  document.documentElement.style.setProperty('--acc2', col+'bb');
  const lightText=ACCENT_LIGHT.includes(idx);
  // Textfarbe auf Akzent-Flaechen (Buttons, Chips) — wie auf der Website
  document.documentElement.style.setProperty('--acc-on', lightText ? '#150a2a' : '#ffffff');
  document.querySelectorAll('.tb-btn[data-page]').forEach(b=>{
    // Der aktive Tab wird komplett per CSS gestylt (siehe styles.css)
    b.style.background=''; b.style.borderColor=''; b.style.color='';
  });
  // Akzentfarbe gewechselt -> Default-Hintergrundbild sofort neu faerben
  try { if (typeof applyGlassBg === 'function' && !settings.glassBgImage && settings.glassBgTint !== false) applyGlassBg(); } catch (e) {}
}
function buildColorGrid(){
  const g=document.getElementById('color-grid'); g.innerHTML='';
  ACCENTS.forEach((c,i)=>{
    const b=document.createElement('button'); b.className='color-btn'+(i===currentAccentIdx?' sel':'');
    b.style.background=c;
    if(i===16) b.style.border='2px solid #444'; // white needs a border
    b.addEventListener('click',()=>{ currentAccentIdx=i; applyAccent(i); buildColorGrid(); settings.accentIdx=i; saveSettings(); });
    g.appendChild(b);
  });
}

// ── Hintergrundfarbe (Appearance) ──────────────────────────────────────
// Setzt --bg am Body. Der Ambient-Glow folgt dann der Akzentfarbe, damit
// die gewaehlte Farbe nicht von den lila Wolken ueberdeckt wird.
const BG_PRESETS = ['#0a0910','#12101c','#0d1420','#101a16','#1a1210','#181018','#0f0f0f','#f4f2fa'];
let currentBgColor = '';
function applyBgColor(color){
  currentBgColor = color || '';
  const st = document.body.style;
  if (currentBgColor){
    st.setProperty('--bg', currentBgColor);
    st.setProperty('--bg-grad',
      'radial-gradient(1100px 620px at 76% -12%, color-mix(in srgb, var(--acc) 20%, transparent) 0%, transparent 62%),'+
      'radial-gradient(900px 520px at 6% 110%, color-mix(in srgb, var(--acc) 22%, transparent) 0%, transparent 64%)');
    st.setProperty('--cloud-a','color-mix(in srgb, var(--acc) 30%, transparent)');
    st.setProperty('--cloud-b','color-mix(in srgb, var(--acc) 24%, transparent)');
    st.setProperty('--cloud-c','color-mix(in srgb, var(--acc) 18%, transparent)');
    st.setProperty('--cloud-d','color-mix(in srgb, var(--acc) 10%, transparent)');
  } else {
    st.removeProperty('--bg');
    st.removeProperty('--bg-grad');
    st.removeProperty('--cloud-a'); st.removeProperty('--cloud-b');
    st.removeProperty('--cloud-c'); st.removeProperty('--cloud-d');
  }
  const inp = document.getElementById('bg-color-input');
  if (inp) inp.value = currentBgColor || defaultBgColor();
  const hint = document.getElementById('bg-color-value');
  if (hint) hint.textContent = currentBgColor ? currentBgColor.toUpperCase() : t('bg_color_theme_default');
  // Kontrast: Text direkt auf dem Seiten-Hintergrund an den Hintergrund anpassen
  const dark = currentBgColor ? bgLuminance(currentBgColor) < 0.2 : false;
  document.body.classList.toggle('bg-dark', dark);
  document.body.classList.toggle('bg-light', !!currentBgColor && !dark);
  buildBgColorGrid();
}
// Relative Helligkeit einer Hex-Farbe (0 = schwarz, 1 = weiss)
function bgLuminance(hex){
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex||''));
  if (!m) return 0;
  const c = [1,2,3].map(i=>{
    const v = parseInt(m[i], 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function defaultBgColor(){
  return (settings && settings.theme==='light') ? '#f4f2fa' : '#0a0910';
}
function buildBgColorGrid(){
  const g = document.getElementById('bg-color-grid');
  if (!g) return;
  g.innerHTML = '';
  BG_PRESETS.forEach(c=>{
    const b = document.createElement('button');
    b.className = 'color-btn bg-color-btn' + (currentBgColor.toLowerCase()===c ? ' sel' : '');
    b.style.background = c;
    b.title = c;
    b.addEventListener('click', ()=>{ setBgColor(c); });
    g.appendChild(b);
  });
  const reset = document.getElementById('bg-color-reset-btn');
  if (reset) reset.disabled = !currentBgColor;
}
function setBgColor(color){
  settings.bgColor = color || '';
  applyBgColor(color);
  saveSettings();
}
// Im Glass-Theme zeigt das Hintergrundbild die Farbe — die Farbwahl gilt
// nur fuer Dark und Light.
function updateBgColorSection(){
  const sec = document.getElementById('bg-color-section');
  if (sec) sec.style.display = (settings && settings.theme==='glass') ? 'none' : '';
}

// ────────────────────────────────────────
// INIT
// ────────────────────────────────────────
// Zweites Fenster (?updatewin=1): laden nur das Theme, damit das Update-Panel
// exakt wie der eingerichtete Launcher aussieht, und starten den Download.
async function bootUpdateWindow(){
  try {
    let s = {};
    try { s = (await ipcRenderer.invoke('load-settings')) || {}; } catch {}
    settings = s;
    recentHistory = settings.recentHistory || [];
    if(settings.theme==='light') applyTheme(true);
    else if(settings.theme==='glass' || !settings.theme) applyTheme('glass');
    else applyTheme(false);
    if(typeof settings.accentIdx==='number'){ currentAccentIdx=settings.accentIdx; }
    try { applyLanguage(settings.lang || 'en'); } catch {}
    try { applyCornerRadius(); } catch {}
    try { applyBgColor(settings.bgColor || ''); } catch {}
    try { glassDefaultBgs = (await ipcRenderer.invoke('get-default-glass-bgs')) || []; } catch {}
    try { applyGlassBg(); } catch {}
    try { applyAccent(currentAccentIdx); } catch {}
  } catch(e){ console.error('[Crux] Update-window theme error:', e); }  try { document.getElementById('launcher-screen').style.display='none'; } catch {}
  try { document.getElementById('update-overlay').classList.add('update-themed'); } catch {}
  prepareUpdateWindow();
}

function prepareUpdateWindow(){
  // Bug-Report/GitHub ergeben hier keinen Sinn — "Later" schliesst nur das Fenster,
  // der Launcher erscheint darunter.
  try { document.getElementById('update-github-btn').style.display='none'; } catch {}
  try { document.getElementById('update-bugreport-btn').style.display='none'; } catch {}
  ipcRenderer.on('update-info', (_, info) => {
    if (!info) return;
    pendingUpdate = info;
    showUpdateOverlay(info);
    // In diesem Modus gibt es keinen "Installieren"-Klick: sofort starten.
    try { document.getElementById('update-github-btn').style.display='none'; } catch {}
    try { document.getElementById('update-bugreport-btn').style.display='none'; } catch {}
    if (info.downloadUrl || info.installerUrl) {
      setTimeout(() => { startUpdateInstall(); }, 400);
    }
  });
}

async function bootLauncher(){
  try {
    // Update-Fenster: nur Theme laden und das Update-Panel zeigen, keine Launcher-UI.
    if (UPDATE_WINDOW_MODE) { await bootUpdateWindow(); return; }

    // Always bind toolbar first so UI is immediately interactive
    bindToolbar();

    // Show the launcher instantly — data loads in the background below
    document.getElementById('launcher-screen').style.display='flex';
    showPage('launch-page');

    const results = await Promise.allSettled([
      ipcRenderer.invoke('load-settings').then(r=>r||{}),
      ipcRenderer.invoke('load-accounts').then(r=>r||[]),
      ipcRenderer.invoke('load-profiles').then(r=>r||[]),
      ipcRenderer.invoke('load-mods').then(r=>r||[]),
      ipcRenderer.invoke('load-client-mods').then(r=>r||[]),
      ipcRenderer.invoke('load-launched-versions').then(r=>r||[]),
    ]);
    settings      = results[0].status==='fulfilled' ? results[0].value : {};
    accounts      = results[1].status==='fulfilled' ? results[1].value : [];
    profiles      = results[2].status==='fulfilled' ? results[2].value : [];
    installedMods = (results[3].status==='fulfilled' ? results[3].value : []).concat(results[4].status==='fulfilled' ? results[4].value : []);
    launchedVersions = results[5].status==='fulfilled' ? results[5].value : [];
    recentHistory = settings.recentHistory || [];
    // Profile ohne lastUsed: absteigende Werte setzen (alte Reihenfolge bleibt)
    try { migrateProfileOrder(); } catch (e) { console.warn('[Crux] profile order migration failed', e); }
    // Alte Schein-"Worlds"-Einträge migrieren: es waren nur Spielstarts ohne Welt
    try {
      let recFix=0;
      recentHistory=recentHistory.filter(r=>{
        if(r && r.type==='world' && !r.worldName && !r.worldId){ r.type='instance'; recFix++; }
        return true;
      });
      if(recFix){ settings.recentHistory=recentHistory; saveSettings(); }
    } catch {}
    renderRecentList();

    if (settings.ram === undefined || settings.ram === null) {
      try {
        const totalGB = await ipcRenderer.invoke('get-total-ram');
        settings.ram = Math.max(1, Math.min(Math.max(totalGB - 2, 2), Math.round(totalGB / 2)));
      } catch { settings.ram = 2; }
    }
    // Dynamically set slider max based on total RAM
    try {
      const totalGB = await ipcRenderer.invoke('get-total-ram');
      const slider = document.getElementById('ramSlider');
      const maxRam = Math.max(4, Math.min(totalGB, 32));
      slider.max = maxRam;
      slider.value = Math.min(settings.ram, maxRam);
      document.getElementById('ramValue').textContent = slider.value + (settings.ramUnit === 'mb' ? ' MB' : ' GB');
    } catch {}

    if(settings.theme==='light') applyTheme(true);
    else if(settings.theme==='glass' || !settings.theme) applyTheme('glass');
    else applyTheme(false);
    if(typeof settings.accentIdx==='number'){
      // Migration: das Website-Lila (#a06cff) wurde an Index 0 eingefuegt,
      // die alten Indizes verschieben sich dadurch um 1.
      currentAccentIdx = settings.accentIdx > 0 ? settings.accentIdx + 1 : settings.accentIdx;
      if (currentAccentIdx >= ACCENTS.length) currentAccentIdx = 0;
    }
    applyLanguage(settings.lang || 'en');
    applyCornerRadius();
    updateGlassBgSection();
    updateBgColorSection();
    applyBgColor(settings.bgColor || '');
    try { glassDefaultBgs = (await ipcRenderer.invoke('get-default-glass-bgs')) || []; } catch {}
    applyGlassBg();
    renderGlassBgPresets();

    buildColorGrid();
    applyAccent(currentAccentIdx);
    bindSettings();
    ensureDefaultMods();
    // Apply saved toggle states
    try {
      document.getElementById('open-logs-toggle').checked = !!settings.openLogsAfterLaunch;
      document.getElementById('close-launcher-toggle').checked = !!settings.closeLauncherWhilePlaying;
      document.getElementById('use-original-launcher-toggle').checked = !!settings.useOriginalLauncher;
      document.getElementById('minimize-to-tray-toggle').checked = !!settings.minimizeToTray;
    } catch {}
    applyTabBarPosition();
    applyFabPosition();
    renderModList();
    fetchMissingModIcons();
    renderAccountList();
    if(typeof syncLoginHistory==='function') syncLoginHistory();
    if(typeof syncOwnerTab==='function') syncOwnerTab();
    if(typeof applyBanState==='function') applyBanState();
    if(typeof refreshRemote==='function'){
      if(typeof republishAll==='function') republishAll().then(()=>refreshRemote());
      else refreshRemote();
      setInterval(refreshRemote, 60000);
    }
    renderProfileList();
    updateLaunchProfileSelect();
    // Sync account skins with Mojang on every launch. If the server-side active
    // skin changed, update it, equip it and add it to the skin list.
    let skinModelChanged=false;
    await loadSkinList();
    for(const acc of accounts){
      if(!acc.skinModel){acc.skinModel='classic';skinModelChanged=true;}
      if(!acc.accessToken) continue;
      let token=acc.accessToken;
      try{ const fresh=await refreshAccountToken(acc); if(fresh && fresh.accessToken) token=fresh.accessToken; }catch{}
      if(acc.type==='Microsoft'){
        try{
          const r=await ipcRenderer.invoke('get-skin-variant',token);
          if(r && r.url){
            const newUrl=r.url;
            const newModel=(r.variant||'classic').toLowerCase();
            if(acc.skinUrl!==newUrl || acc.skinModel!==newModel){
              acc.skinUrl=newUrl; acc.skinModel=newModel;
              skinModelChanged=true;
              addSkinToList(newUrl, acc.name||'Player', true, newModel);
            }
          }
        }catch{}
      }
    }
    if(skinModelChanged) ipcRenderer.send('save-accounts',accounts);
    updateSkinDisplay();
    init3DSkin();
    setInterval(()=>{ if(appInForeground()) updateSkinDisplay(); },10000);
    loadClientRPSettings();
    if(typeof reportPresence==='function') reportPresence();
    if(typeof refreshFriendStatuses==='function') refreshFriendStatuses();

    // Set version label
    try { document.getElementById('current-version-label').textContent = require('./package.json').version; } catch {}

    // Show the launcher immediately
    document.getElementById('launcher-screen').style.display='flex';
    if(!accounts.length) showPage('account-page');

    document.getElementById('status').textContent='Loading versions...';
    loadVersions();

    // Update-Prüfung läuft jetzt in main.js VOR dem Launcher-Start (eigenes
    // Update-Fenster). Hier bewusst kein Auto-Check mehr, sonst würde der Launcher
    // parallel einen zweiten Download starten.
  } catch(err) {
    console.error('[Crux] Boot error:', err);
    // Fallback: at least show the UI and make toolbar clickable
    try {
      bindToolbar();
      document.getElementById('launcher-screen').style.display='flex';
      document.getElementById('status').textContent='Startup error: '+(err.message||err);
    } catch {}
  }
}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',bootLauncher);}else{bootLauncher();}

// ────────────────────────────────────────
// SCREEN / NAV
// ────────────────────────────────────────
function updateStopButtons(){
  const running = Object.values(instances).filter(i=>i.status==='running');
  const hasRunning = running.length > 0;
  const sel = document.getElementById('stop-instance-select');
  const stopBtn = document.getElementById('stop-btn');
  const stopAllBtn = document.getElementById('stop-all-btn');
  sel.innerHTML = '<option value="">— Select instance —</option>';
  running.forEach((inst, idx)=>{
    const o = document.createElement('option');
    o.value = inst.id;
    const profileName = inst.profileName ? ` · ${inst.profileName}` : '';
    const displayName = inst.version + profileName + ' (' + new Date(inst.startTime).toLocaleTimeString() + ')';
    o.textContent = '#' + (idx+1) + ' ' + displayName;
    sel.appendChild(o);
  });
  if (running.length === 1) { sel.value = running[0].id; }
  sel.style.display = hasRunning ? '' : 'none';
  stopBtn.style.display = hasRunning ? '' : 'none';
  stopAllBtn.style.display = running.length >= 2 ? '' : 'none';
  if(!hasRunning) enableLaunchBtn();
  if (typeof renderLaunchRail === 'function') renderLaunchRail();
}
function showLauncher(){
  document.getElementById('launcher-screen').style.display='flex';
}

function showPage(id){
  // Ban: durch den Bann gesperrte Tabs blockieren
  try{ if(typeof banPageBlocked==='function' && banPageBlocked(id)) return; }catch(err){}
  document.querySelectorAll('.page').forEach(p=>{p.classList.remove('active');p.style.display='none';});
  const pg=document.getElementById(id); pg.classList.add('active'); pg.style.display='';
  document.querySelectorAll('.tb-btn[data-page]').forEach(b=>{
    const on=b.dataset.page===id; b.classList.toggle('active',on);
    if(on){ const col=ACCENTS[currentAccentIdx]; const lightText=[3,4,5,6,15].includes(currentAccentIdx);
      b.style.background=col; b.style.borderColor=col;
      b.style.color=lightText?'#111':'#fff';
    } else { b.style.background=''; b.style.borderColor=''; b.style.color=''; }
  });
  if(id==='mods-page'){ syncModFilterToProfile(); renderModList(); }
  if(id==='owner-page' && typeof renderOwnerAccountList==='function') renderOwnerAccountList();
  if(id==='logs-page'){ renderInstanceList(); refreshLogSelect(); updateStopButtons(); }
  if(id==='logs-page') renderRecentList();  if(id==='cape-page'){loadMCCapes();renderCustomCapeList();}
  if(id==='friends-page'){ refreshFriendStatuses(); refreshFriendRequests(); refreshChat(); }
  if(id==='launch-page'){ const wrap=document.getElementById('skin3d-wrap'); setTimeout(()=>{ if(wrap.clientWidth>0 && typeof threeRenderer !== 'undefined' && typeof threeCamera !== 'undefined'){ threeRenderer.setSize(wrap.clientWidth, wrap.clientHeight); threeCamera.aspect = wrap.clientWidth / wrap.clientHeight; threeCamera.updateProjectionMatrix(); } },50); updateStopButtons(); }
}

function bindToolbar(){  document.querySelectorAll('.tb-btn[data-page]').forEach(b=>b.addEventListener('click',()=>showPage(b.dataset.page)));
}

function applyTheme(l){
const isLight = (l === true || l === 'light' || l === 'glass');
  document.body.classList.toggle('light', isLight);
  document.body.classList.toggle('glass', l === 'glass');
  document.body.classList.remove('win7','xp');
  const moon=document.getElementById('icon-moon'), sun=document.getElementById('icon-sun');
  if(moon) moon.style.display=isLight?'none':'';
  if(sun) sun.style.display=isLight?'':'none';
}

// ────────────────────────────────────────
// SETTINGS BINDINGS
// ────────────────────────────────────────
function bindSettings(){
  // RAM slider + unit toggle
  let ramUnit = settings.ramUnit || 'gb';
  const slider = document.getElementById('ramSlider');
  const unitBtn = document.getElementById('ram-unit-btn');
  const unitLabel = document.getElementById('ramUnitLabel');
  let maxRamGB = 8;

  // Get max RAM from system
  (async () => {
    try {
      maxRamGB = Math.max(4, Math.min(await ipcRenderer.invoke('get-total-ram'), 32));
      updateRamSlider();
    } catch {}
  })();

  const clamp = (value, min, max) => Math.max(min, Math.max(max, value));
  const toMb = gb => clamp(Math.round(gb * 1024), 128, maxRamGB * 1024);
  const toGb = mb => clamp(Math.round(mb / 1024), 0.125, maxRamGB);
  const getSavedRam = () => {
    const raw = parseInt(settings.ram, 10);
    if (Number.isNaN(raw)) return ramUnit === 'mb' ? 1024 : 1;
    if (ramUnit === 'mb') {
      return raw > 0 && raw <= maxRamGB ? toMb(raw) : clamp(raw, 128, maxRamGB * 1024);
    }
    return raw > maxRamGB ? toGb(raw) : clamp(raw, 0.125, maxRamGB);
  };

  function updateRamSlider(){
    const savedRam = getSavedRam();
    if(ramUnit === 'mb'){
      slider.min = 128; slider.max = maxRamGB * 1024; slider.step = 128;
      slider.value = savedRam;
      unitLabel.textContent='MB'; unitBtn.textContent='Switch to GB';
    } else {
      slider.min = 0.125; slider.max = maxRamGB; slider.step = 0.125;
      slider.value = savedRam;
      unitLabel.textContent='GB'; unitBtn.textContent='Switch to MB';
    }
    document.getElementById('ramValue').textContent = slider.value;
    settings.ram = parseInt(slider.value, 10);
    settings.ramUnit = ramUnit;
    saveSettings();
  }

  updateRamSlider();
  slider.addEventListener('input', e => {
    const value = parseInt(e.target.value, 10) || 0;
    document.getElementById('ramValue').textContent = value;
    settings.ram = value;
    settings.ramUnit = ramUnit;
    saveSettings();
  });
  unitBtn.addEventListener('click', () => {
    const oldUnit = ramUnit;
    const oldValue = parseInt(slider.value, 10) || (oldUnit === 'mb' ? 1024 : 1);
    ramUnit = oldUnit === 'gb' ? 'mb' : 'gb';
    const newValue = oldUnit === 'gb' ? toMb(oldValue) : toGb(oldValue);
    settings.ram = newValue;
    settings.ramUnit = ramUnit;
    saveSettings();
    updateRamSlider();
  });

  // Launcher RAM slider
  const launcherSlider = document.getElementById('launcherRamSlider');
  const launcherValEl = document.getElementById('launcherRamValue');
  if(launcherSlider) {
    const savedLauncherRam = parseInt(settings.launcherRam, 10) || 2;
    launcherSlider.min = 1; launcherSlider.max = 8; launcherSlider.step = 1;
    launcherSlider.value = Math.max(1, Math.min(8, savedLauncherRam));
    launcherValEl.textContent = launcherSlider.value;
    launcherSlider.addEventListener('input', () => {
      const v = parseInt(launcherSlider.value, 10);
      launcherValEl.textContent = v;
      settings.launcherRam = v;
      saveSettings();
    });
  }

  // Java rescan (hidden - auto-detected)
  const rescanBtn = document.getElementById('rescan-java-btn');
  if(rescanBtn) rescanBtn.addEventListener('click',async()=>{
    document.getElementById('rescan-java-btn').textContent='Scanning...';
    await loadJava();
    document.getElementById('rescan-java-btn').textContent='↻ Rescan Java';
  });

  // Language
  if(settings.lang){ document.getElementById('lang-select').value=settings.lang; applyLanguage(settings.lang); }
  document.getElementById('lang-select').addEventListener('change',e=>{
    settings.lang=e.target.value; saveSettings();
    applyLanguage(e.target.value);
  });

  // Presence server URL
  const psInput=document.getElementById('presence-server-input');
  if(psInput){
    psInput.value=settings.presenceServer || 'https://crux-presence.onrender.com';
    psInput.addEventListener('change',()=>{ settings.presenceServer=psInput.value.trim(); saveSettings(); });
  }
  // Chat server URL
  const csInput=document.getElementById('chat-server-input');
  if(csInput){
    csInput.value=settings.chatServer||'';
    csInput.addEventListener('change',()=>{ settings.chatServer=csInput.value.trim(); saveSettings(); });
  }
  // Bug report webhook URL
  const brInput=document.getElementById('bugreport-webhook-input');
  if(brInput){
    brInput.value=settings.bugreportWebhook||'';
    brInput.addEventListener('change',()=>{ settings.bugreportWebhook=brInput.value.trim(); saveSettings(); });
  }

}

function renderCapePreview(url){
  if(!url)return;
  const canvas=document.getElementById('cape-preview');
  if(!canvas)return;
  const ctx=canvas.getContext('2d');
  const img=new Image(); img.crossOrigin='anonymous';
  img.onload=()=>{ctx.clearRect(0,0,128,64);ctx.imageSmoothingEnabled=false;ctx.drawImage(img,0,0,128,64);};
  img.src=url;
}

const LANGS={
  en:{
    tab_launch:'Launch', tab_mods:'Client Options', tab_profiles:'Profiles', tab_cape:'Capes', btn_manage:'Manage', btn_all:'All', rail_running:'Running',
    tab_settings:'Settings', tab_logs:'Logs', tab_account:'Account', tab_recent:'Recent', tab_servers:'Servers', tab_features:'Features', tab_bugreport:'Bug Report', tab_friends:'Friends', tab_chat:'Chat',
    h_launch:'Launch', h_mods:'Client Options', h_profiles:'Profiles', h_settings:'Settings',
  sub_mods:'Mods that run with every Minecraft version', grp_performance:'Performance', grp_appearance:'Appearance', sub_settings:'RAM, appearance, language and updates', grp_language:'Language', grp_behaviour:'Behaviour', grp_social:'Social', grp_updates:'Updates', grp_maintenance:'Maintenance', sub_profiles:'Your versions, mod loaders and mod lists',
  sub_cape:'Minecraft capes and your own designs', sub_servers:'Run your own server and share it with friends',
  sub_features:'Everything Crux Client can do', sub_logs:'Live output of your running instances',
  sub_account:'Your Microsoft and offline accounts', sub_bugreport:'Send a report with your logs',
    h_logs:'Logs', h_account:'Account', h_cape:'Capes', h_recent:'Recent Played', h_servers:'Servers', h_bugreport:'Bug Report', h_friends:'Friends',
    acct_required_title:'Account required', acct_required_msg:'Please link your Microsoft account first before opening Bug Reports.', acct_required_cancel:'Cancel', acct_required_goto:'Link account',
    lbl_profile:'Profile:', lbl_version:'Version:', lbl_change_skin:'Change Skin', lbl_actions:'Actions:', lbl_ram:'RAM:', lbl_instance:'Instance:',
    lbl_launcher_ram:'Launcher RAM:', lbl_mod_loader:'Mod Loader', lbl_render_api:'Rendering API:', lbl_added:'Added:',
    btn_launch:'▶ Launch Minecraft', btn_stop:'■ Stop', btn_stop_all:'■ Stop All',
    btn_add:'Add', btn_add_png:'📁 Add PNG to List', btn_pixel_editor:'🎨 Pixel Editor', btn_skin_list:'📋 Skin List',
    btn_apply_skin:'Apply to Skin', btn_export_png:'Export PNG', btn_import_png:'Import PNG', btn_close:'Close',
    btn_save_cape:'Save Cape', btn_open_cape_editor:'Open Cape Editor', btn_disable_cape:'Disable Cape',
    btn_enable_cape:'Enable Cape', btn_remove_custom_cape:'Remove Custom Cape',
    btn_refresh:'Refresh', btn_remove_cape:'Remove Cape',
    btn_cancel:'Cancel', btn_next:'Next →', btn_back:'← Back', btn_skip:'Skip',
    btn_save:'Save', btn_delete:'Delete', btn_login:'Login', btn_search:'Search',
    btn_copy:'📋 Copy', btn_clear:'Clear', btn_clear_history:'Clear History',
    btn_copy_code:'📋 Copy Code', btn_import_profile:'Import Profile',
    status_ready:'Ready.', status_loading:'Loading versions...',
    sec_java:'Java Installation', sec_ram:'RAM for Minecraft', sec_lang:'Language', sec_color:'Active Tab Color (17 colors)',
    sec_bg_color:'Background Color', desc_bg_color:'Colour of the launcher background. The ambient glow follows your accent colour.', btn_bg_default:'Default', bg_color_theme_default:'Theme default',
    btn_rescan:'↻ Rescan Java', btn_dl21:'Download Java 21', btn_dl17:'Download Java 17',
    new_profile:'+ New Profile', edit:'Edit', save:'Save', delete:'Delete',
    no_mods:'No mods installed yet.', no_profiles:'No profiles yet.', no_accounts:'No accounts added yet.', no_instances:'No instances launched yet.',
    no_custom_capes:'No custom capes saved yet.', no_servers:'No servers created yet. Click "+ New Server" to start.', skin_list_empty:'No skins saved yet.',
    add_ms:'+ Microsoft', add_offline:'+ Offline',
    ver_latest:'— Latest Release —', ver_latest_snap:'— Latest Snapshot —', ver_latest_prerelease:'— Latest Pre-release —', ver_releases:'Releases', ver_snapshots:'Snapshots', ver_other:'Other',
    profile_name:'Name:', profile_version:'Minecraft Version:', profile_section:'Section:', profile_mods:'Mods', profile_datapacks:'Datapacks',
    profile_resourcepacks:'Resource Packs', profile_shaderpacks:'Shader Packs',
    profile_active:'Active', profile_group:'Group', profile_latest:'Latest', profile_mod_one:'Mod',
    lbl_group:'Settings Group (keybinds & settings):', desc_group:'Profiles in the same group share the same Minecraft settings (keybinds, video settings, ...).',
    btn_import_settings:'Import MC Settings…', btn_done:'Done', btn_import:'Import',
    modal_import_settings:'Import Minecraft Settings', modal_import_settings_desc:'Import keybinds and settings from another launcher (Feather, vanilla, ...). They are saved into this profile\'s settings group and apply to every profile in that group.',
    clear_logs:'Clear',
    sec_mc_capes:'Minecraft Capes', desc_mc_capes:'Load your capes from your Minecraft account. Select a cape to switch.',
    sec_custom_cape:'Custom Cape', desc_custom_cape:'Design your own cape. It will be loaded as a resource pack every time you launch.',
    h_custom_cape_list:'Custom Capes', desc_custom_cape_list:'Your saved custom capes. Click a cape to equip it.',
    capes_loading:'Loading capes...', capes_empty:'No capes found.',
    sec_ram_launcher:'RAM for Crux Client', desc_ram_launcher:'Controls how much memory the launcher itself uses. Requires restart.',
    sec_launch_mode:'Launch Mode', desc_launch_mode:'Launch via original Minecraft Launcher',
    desc_launch_mode_detail:'Opens the official Minecraft Launcher (Java Edition) instead of launching directly.',
    sec_after_launch:'After Launch', desc_open_logs:'Open logs after launch', desc_close_launcher:'Close launcher while playing',
    sec_tab_bar:'Tab Bar', lbl_tab_bar_pos:'Position', tab_bar_top:'Top', tab_bar_bottom:'Bottom', tab_bar_left:'Left', tab_bar_right:'Right',
    sec_theme:'Theme', lbl_theme:'Appearance', theme_dark:'Dark', theme_light:'Light', theme_glass:'Glass', theme_win7:'Windows 7', theme_xp:'Windows XP',
    sec_glass_bg:'Glass Background', desc_glass_bg:'Custom background behind the frosted glass. Only shown in the Glass theme.', btn_choose_bg:'Choose Imageâ€¦', btn_remove_bg:'Remove', lbl_bg_tint:'Tint image with accent colour',
    sec_corner_radius:'Corner Radius', lbl_corner_radius:'Roundness', corner_small:'Small', corner_medium:'Medium', corner_large:'Large', corner_round:'Round',
    sec_fab_position:'Settings Button Position', lbl_fab_position:'Position:', fab_pos_toolbar:'In Tab Bar', fab_pos_corner:'Bottom Right (Circle)',
    sec_reset:'Reset', desc_reset:'Deletes all accounts, profiles, settings, and mods. Launcher will restart as if first opened.',
    btn_reset:'Reset Launcher', sec_updates:'Updates', btn_check_update:'Check for Updates',
    desc_current_version:'Current version:',
    sec_uninstall:'Uninstall', btn_uninstall:'Uninstall Crux Client', desc_uninstall:'Removes the launcher and all its data from your system.',
    btn_use_crux_mod:'Use Crux Client Features',
    btn_use_client_mods:'Use Client Mods (from Client Options tab)',
    btn_use_client_rps:'Use Client Resource Packs (from Client Options tab)',
    btn_import_modpack_modrinth:'+ Modpack Modrinth', btn_import_modpack_curseforge:'+ Modpack CurseForge',
    btn_import_share:'📋 Import Crux Share Code', btn_import_norisk:'⬛ NoRisk Client', btn_share:'Share',
    btn_stop_server:'■ Stop Server', btn_op_player:'OP Player', btn_whitelist:'Whitelist', btn_backup_world:'Backup World',
    btn_new_server:'+ New Server', server_count:'servers',
    btn_microsoft:'Microsoft',
    skin_editor_title:'Skin Pixel Editor', skin_editor_size:'64×64',
    cape_editor_title:'Cape Pixel Editor', cape_editor_size:'22×17',
    skin_list_title:'ðŸ“‹ Skin List', skin_list_desc:'Click a skin to apply it. Skins are saved locally.',
    skin_template_toggle:'Show Template',
    mc_capes:'Minecraft Capes', custom_cape:'Custom Cape',
    auto_use:'Auto-use',
    desc_rp_auto:'When enabled, adds Open Loader to your client mods — it automatically loads all resource packs listed below without touching in-game settings.',
    rp_input_placeholder:'Resource pack name or URL...',
    btn_add_rp:'+ Add', client_rp_title:'Client Resource Packs',
    desc_client_rp:'Client resource packs are applied to all profiles.',
    btn_modrinth:'Modrinth', btn_curseforge:'CurseForge',
    filter_all:'All', filter_disabled:'Disabled',
    btn_new_profile:'+ New Profile', no_mods_installed:'No mods installed yet.',
    launch_via_launcher:'Launch via original Minecraft Launcher',
    after_launch_logs:'Open logs after launch',
    after_launch_close:'Close launcher while playing',
    sec_minimize_tray:'Minimize to Tray',
    minimize_to_tray:'Minimize to system tray instead of closing',
    desc_minimize_tray:'When enabled, closing the window minimizes to the system tray. Right-click the tray icon to show or quit.',
    bugreport_desc:'Found a bug? Report it. Attach launcher files and game logs.',
    bugreport_category:'Category', bugreport_cat_launcher:'Launcher', bugreport_cat_crash:'Game Crash',
    bugreport_cat_mods:'Mods', bugreport_cat_skincape:'Skin / Cape', bugreport_cat_installer:'Installer',
    bugreport_cat_servers:'Servers', bugreport_cat_other:'Other',
    bugreport_title:'Title', bugreport_desc_label:'Description', bugreport_include_logs:'Attach launcher & game logs (recommended)',
    btn_report_send:'📧 Send Report',
    br_sending:'Sending report...', br_sent:'Report sent. Thank you!', br_no_webhook:'No webhook configured. Set it under Settings → Bug Reports.',
    br_failed:'Sending failed (HTTP {code}). Check the webhook URL in Settings.',
    sec_social:'Bug Reports',
    lbl_presence_server:'Presence server URL (Friends online status)',
    desc_presence_server:'Leave empty to disable. A ready-to-deploy server is in server/presence-server.js.',
    lbl_chat_server:'Chat server URL (friend messaging)', desc_chat_server:'Leave empty to disable. Deploy server/chat-server.ts on Deno Deploy (free, always-on).',
    chat_no_server:'No chat server configured. Set the URL in Settings → Friends & Bug Reports.', chat_select:'Select a friend to start chatting.', chat_send:'Send', ph_chat:'Type a message...',
    lbl_bugreport_webhook:'Bug report webhook URL (Discord or compatible)',
    desc_bugreport_webhook:'Bug reports are sent here directly — no GitHub account needed.',
    ph_friend_add:'Send friend request by Minecraft username',
    add_friend:'+ Send Request',
    friends_empty:'No friends yet. Send a friend request by username above.',
    fr_adding:'Looking up player...', fr_added:'{name} added as friend.', fr_not_found:'Player "{name}" not found.',
    fr_exists:'{name} is already in your friends list.', fr_removed:'{name} removed.',
    fr_sending:'Sending friend request...', fr_send_failed:'Could not send request. Is the presence server reachable?',
    fr_req_login:'Log in to an MC account first.', fr_req_self:'You can\'t send a request to yourself.',
    fr_req_noserver:'No presence server configured. Set the URL in Settings → Friends & Bug Reports.',
    fr_req_sent:'Friend request sent to {name}.', fr_req_exists:'A friend request with {name} already exists.',
    fr_req_incoming:'Incoming friend requests', fr_req_wants:'wants to be your friend',
    fr_req_accept:'Accept', fr_req_decline:'Decline',
    fr_req_added:'{name} is now your friend.', fr_req_declined:'Declined request from {name}.',
    fr_req_accepted_you:'{name} accepted your friend request.',
    fr_req_outgoing:'Sent friend requests', fr_req_to:'Friend request to {name}', fr_req_withdraw:'Withdraw', fr_req_withdrawn:'Friend request to {name} withdrawn.',
    fr_status_online:'Online', fr_status_ingame:'In game', fr_status_offline:'Offline',
    fr_last_seen:'last seen {time}', fr_playing_on:'Playing on {server}', fr_copy_uuid:'Copy UUID',
    fr_copied:'UUID copied to clipboard.',
    loading_popular_mods:'Loading popular mods...',
    modal_share:'Share Profile', modal_share_desc:'Copy this code and send it to someone. They can import it in their Crux Launcher.',
    modal_import:'Import Profile', modal_import_desc:'Paste a share code from another Crux Launcher user.',
    modal_import_norisk:'Import NoRisk Client Profiles', modal_import_norisk_desc:'Import your NoRisk Client profiles — from the installed client or from an exported .noriskpack file (any name, any location).',
    nrc_scanning:'Reading NoRisk Client profiles...', nrc_none:'No profiles found.', nrc_imported:'⍓ {n} profile(s) imported.', nrc_toggle_all:'Toggle all', nrc_drop_hint:'Drag a .noriskpack export here — or click to choose a file.',
    btn_import_curseforgeapp:'🟧 CurseForge App', btn_import_modrinthapp:'🟩 Modrinth App',
    modal_import_curseforge_app:'Import CurseForge App Modpacks', modal_import_modrinth_app:'Import Modrinth App Profiles',
    app_desc_curseforge:'Import modpacks from your installed CurseForge App (Instances folder).', app_desc_modrinth:'Import profiles from your installed Modrinth App.',
    app_scanning:'Reading installed modpacks...', app_none:'No installed modpacks found.',
    btn_choose_export:'Choose export fileâ€¦',
    nrc_overrides_hint:'This export contains full game files (configs, worlds, packs). They are stored in this profile\'s own game folder.',
    nrc_overrides_done:'⍓ Game files imported.',
    modal_edit_profile:'Edit Profile',
    ws_step1:'① Type', ws_step2:'② Version', ws_step3:'③ Mods', ws_step4:'④ Settings',
    sv_choose_type:'Choose Server Type', sv_choose_version:'Choose MC Version',
    sv_add_mods:'Add Mods', sv_add_mods_desc:'Search and add mods for your server.',
    sv_settings:'Server Settings', sv_create:'Create Server', sv_console:'Console', sv_send:'Send',
    sv_name:'Server Name', sv_address:'Address', sv_port:'Port', sv_ram:'RAM (GB)',
    sv_max_players:'Max Players', sv_gamemode:'Gamemode', sv_difficulty:'Difficulty', sv_motd:'MOTD',
    sv_online_mode:'Online Mode', sv_pvp:'PvP', sv_command_blocks:'Command Blocks', sv_whitelist:'Whitelist',
    sv_rp_url:'Resource Pack URL', sv_rp_upload:'Resource Pack Upload (.zip)',
    sv_advanced:'⚙ Advanced Settings',
    sv_allow_flight:'Allow Flight', sv_spawn_animals:'Spawn Animals', sv_spawn_monsters:'Spawn Monsters',
    sv_spawn_npcs:'Spawn NPCs', sv_allow_nether:'Allow Nether', sv_force_gamemode:'Force Gamemode',
    sv_prevent_proxy:'Prevent Proxy', sv_sync_chunks:'Sync Chunk Writes', sv_hide_players:'Hide Online Players',
    sv_spawn_protection:'Spawn Protection', sv_view_distance:'View Distance', sv_sim_distance:'Simulation Distance',
    sv_seed:'Level Seed', sv_level_name:'Level Name', sv_level_type:'Level Type',
    sv_idle_timeout:'Player Idle Timeout', sv_max_tick_time:'Max Tick Time', sv_op_level:'Op Permission Level',
    sv_compression:'Network Compression', sv_broadcast_range:'Entity Broadcast Range', sv_rate_limit:'Rate Limit',
    sv_type_vanilla:'Standard Minecraft', sv_type_paper:'Optimized + Plugins',
    sv_type_spigot:'Plugins + Performance', sv_type_purpur:'Paper fork + Extra options',
    sv_type_fabric:'Mod loader server', sv_type_quilt:'Fabric fork mod loader',
    sv_type_forge:'Classic mod loader', sv_type_neoforge:'Forge fork for modern MC',
    sv_type_modpack:'Modpack server + Loader',
    update_wait_text:'Please wait a few minutes for the download and restart button to appear.',
    update_install:'Update & Restart', update_github:'Download from GitHub', update_bugreport:'🐛 Bug Report', update_later:'Later',
  },
  de:{
    tab_launch:'Launch', tab_mods:'Client Options', tab_profiles:'Profile', tab_cape:'Capes', btn_manage:'Verwalten', btn_all:'Alle', rail_running:'Läuft',
    tab_settings:'Einstellungen', tab_logs:'Protokolle', tab_account:'Account', tab_recent:'Zuletzt gespielt', tab_servers:'Server', tab_features:'Features', tab_bugreport:'Fehler melden', tab_friends:'Freunde', tab_chat:'Chat',
    h_launch:'Launch', h_mods:'Client Options', h_profiles:'Profile', h_settings:'Einstellungen',
  sub_mods:'Mods, die mit jeder Minecraft-Version laufen', grp_performance:'Leistung', grp_appearance:'Darstellung', sub_settings:'RAM, Darstellung, Sprache und Updates', grp_language:'Sprache', grp_behaviour:'Verhalten', grp_social:'Soziales', grp_updates:'Updates', grp_maintenance:'Wartung', sub_profiles:'Deine Versionen, Mod-Loader und Mod-Listen',
  sub_cape:'Minecraft-Capes und eigene Designs', sub_servers:'Eigenen Server starten und mit Freunden teilen',
  sub_features:'Alles, was Crux Client kann', sub_logs:'Live-Ausgabe deiner laufenden Instanzen',
  sub_account:'Deine Microsoft- und Offline-Konten', sub_bugreport:'Fehlerbericht mit deinen Logs senden',
    h_logs:'Protokolle', h_account:'Account', h_cape:'Capes', h_recent:'Zuletzt gespielt', h_servers:'Server', h_bugreport:'Fehler melden', h_friends:'Freunde',
    acct_required_title:'Account erforderlich', acct_required_msg:'Bitte verknüpfe zuerst deinen Microsoft-Account, bevor du Fehler melden kannst.', acct_required_cancel:'Abbrechen', acct_required_goto:'Account verknüpfen',
    lbl_profile:'Profil:', lbl_version:'Version:', lbl_change_skin:'Skin wechseln', lbl_actions:'Aktionen:', lbl_ram:'RAM:', lbl_instance:'Instanz:',
    lbl_launcher_ram:'Launcher RAM:', lbl_mod_loader:'Mod-Loader', lbl_render_api:'Rendering-API:', lbl_added:'Hinzugefügt:',
    btn_launch:'▶ Minecraft starten', btn_stop:'■ Stoppen', btn_stop_all:'■ Alle stoppen',
    btn_add:'Hinzufügen', btn_add_png:'📁 PNG zur Liste hinzufügen', btn_pixel_editor:'🎨 Pixel Editor', btn_skin_list:'📋 Skin Liste',
    btn_apply_skin:'Auf Skin anwenden', btn_export_png:'PNG exportieren', btn_import_png:'PNG importieren', btn_close:'SchlieÎen',
    btn_save_cape:'Cape speichern', btn_open_cape_editor:'Cape Editor öffnen', btn_disable_cape:'Cape deaktivieren',
    btn_enable_cape:'Cape aktivieren', btn_remove_custom_cape:'Custom Cape entfernen',
    btn_refresh:'Aktualisieren', btn_remove_cape:'Cape entfernen',
    btn_cancel:'Abbrechen', btn_next:'Weiter →', btn_back:'← Zurück', btn_skip:'Überspringen',
    btn_save:'Speichern', btn_delete:'Löschen', btn_login:'Anmelden', btn_search:'Suchen',
    btn_copy:'📋 Kopieren', btn_clear:'Leeren', btn_clear_history:'Verlauf löschen',
    btn_copy_code:'📋 Code kopieren', btn_import_profile:'Profil importieren',
    status_ready:'Bereit.', status_loading:'Versionen laden...',
    sec_java:'Java-Installation', sec_ram:'RAM für Minecraft', sec_lang:'Sprache', sec_color:'Tab-Farbe (17 Farben)',
    sec_bg_color:'Hintergrundfarbe', desc_bg_color:'Farbe des Launcher-Hintergrunds. Der ambient Glow folgt der Akzentfarbe.', btn_bg_default:'Standard', bg_color_theme_default:'Theme-Standard',
    btn_rescan:'↻ Java scannen', btn_dl21:'Java 21 herunterladen', btn_dl17:'Java 17 herunterladen',
    new_profile:'+ Neues Profil', edit:'Bearbeiten', save:'Speichern', delete:'Löschen',
    no_mods:'Keine Mods installiert.', no_profiles:'Keine Profile vorhanden.', no_accounts:'Keine Konten vorhanden.', no_instances:'Keine Instanzen gestartet.',
    no_custom_capes:'Noch keine Custom Capes gespeichert.', no_servers:'Noch keine Server erstellt. Klicke auf "+ Neuer Server" zum Starten.', skin_list_empty:'Noch keine Skins gespeichert.',
    add_ms:'+ Microsoft', add_offline:'+ Offline',
    ver_latest:'— Neueste Version —', ver_latest_snap:'— Neuester Snapshot —', ver_latest_prerelease:'— Neueste Vorabversion —', ver_releases:'Vollversionen', ver_snapshots:'Snapshots', ver_other:'Sonstige',
    profile_name:'Name:', profile_version:'Minecraft-Version:', profile_section:'Bereich:', profile_mods:'Mods', profile_datapacks:'Datenpakete',
    profile_resourcepacks:'Ressourcenpakete', profile_shaderpacks:'Shaderpakete',
    profile_active:'Aktiv', profile_group:'Gruppe', profile_latest:'Neueste', profile_mod_one:'Mod',
    lbl_group:'Einstellungs-Gruppe (Keybinds & Einstellungen):', desc_group:'Profile mit derselben Gruppe teilen sich dieselben Minecraft-Einstellungen (Keybinds, Video-Einstellungen, ...).',
    btn_import_settings:'MC-Einstellungen importieren…', btn_done:'Fertig', btn_import:'Importieren',
    modal_import_settings:'Minecraft-Einstellungen importieren', modal_import_settings_desc:'Importiere Keybinds und Einstellungen von einem anderen Launcher (Feather, Vanilla, ...). Sie werden in die Einstellungs-Gruppe dieses Profils gespeichert und gelten für alle Profile dieser Gruppe.',
    clear_logs:'Leeren',
    sec_mc_capes:'Minecraft Capes', desc_mc_capes:'Lade deine Capes von deinem Minecraft-Konto. Wähle ein Cape zum Wechseln.',
    sec_custom_cape:'Custom Cape', desc_custom_cape:'Gestalte dein eigenes Cape. Es wird als Ressourcenpaket bei jedem Start geladen.',
    h_custom_cape_list:'Eigene Capes', desc_custom_cape_list:'Deine gespeicherten Custom Capes. Klicke auf ein Cape, um es anzulegen.',
    capes_loading:'Capes werden geladen...', capes_empty:'Keine Capes gefunden.',
    sec_ram_launcher:'RAM für Crux Client', desc_ram_launcher:'Steuert, wie viel Speicher der Launcher selbst nutzt. Start erfordert Neustart.',
    sec_launch_mode:'Startmodus', desc_launch_mode:'Íber den offiziellen Minecraft Launcher starten',
    desc_launch_mode_detail:'Öffnet den offiziellen Minecraft Launcher (Java Edition) anstatt direkt zu starten.',
    sec_after_launch:'Nach dem Start', desc_open_logs:'Protokolle nach dem Start öffnen', desc_close_launcher:'Launcher beim Spielen schlieÎen',
    sec_tab_bar:'Tab-Leiste', lbl_tab_bar_pos:'Position', tab_bar_top:'Oben', tab_bar_bottom:'Unten', tab_bar_left:'Links', tab_bar_right:'Rechts',
    sec_theme:'Design', lbl_theme:'Darstellung', theme_dark:'Dunkel', theme_light:'Hell', theme_glass:'Glas', theme_win7:'Windows 7', theme_xp:'Windows XP',
    sec_glass_bg:'Glas-Hintergrund', desc_glass_bg:'Eigener Hintergrund hinter dem mattierten Glas. Wird nur im Glas-Theme angezeigt.', btn_choose_bg:'Bild wählenâ€¦', btn_remove_bg:'Entfernen', lbl_bg_tint:'Bild mit Akzentfarbe einfärben',
    sec_corner_radius:'Eckenradius', lbl_corner_radius:'Abrundung', corner_small:'Klein', corner_medium:'Mittel', corner_large:'GroÎ', corner_round:'Rund',
    sec_fab_position:'Position des Settings-Buttons', lbl_fab_position:'Position:', fab_pos_toolbar:'In der Tab-Leiste', fab_pos_corner:'Unten rechts (Kreis)',
    sec_reset:'Zurücksetzen', desc_reset:'Löscht alle Konten, Profile, Einstellungen und Mods. Der Launcher startet wie beim ersten Mal.',
    btn_reset:'Launcher zurücksetzen', sec_updates:'Updates', btn_check_update:'Nach Updates suchen',
    desc_current_version:'Aktuelle Version:',
    sec_uninstall:'Deinstallieren', btn_uninstall:'Crux Client deinstallieren', desc_uninstall:'Entfernt den Launcher und alle seine Daten von deinem System.',
    btn_use_crux_mod:'Crux Client Features verwenden',
    btn_use_client_mods:'Client Mods verwenden (aus Client Options Tab)',
    btn_use_client_rps:'Client Ressourcenpakete verwenden (aus Client Options Tab)',
    btn_import_modpack_modrinth:'+ Modpack Modrinth', btn_import_modpack_curseforge:'+ Modpack CurseForge',
    btn_import_share:'📋 Crux Share Code importieren', btn_import_norisk:'⬛ NoRisk Client', btn_share:'Teilen',
    btn_stop_server:'■ Server stoppen', btn_op_player:'OP Spieler', btn_whitelist:'Whitelist', btn_backup_world:'Welt sichern',
    btn_new_server:'+ Neuer Server', server_count:'Server',
    btn_microsoft:'Microsoft',
    skin_editor_title:'Skin Pixel Editor', skin_editor_size:'64×64',
    cape_editor_title:'Cape Pixel Editor', cape_editor_size:'22×17',
    skin_list_title:'ðŸ“‹ Skin Liste', skin_list_desc:'Klicke auf einen Skin, um ihn anzuwenden. Skins werden lokal gespeichert.',
    skin_template_toggle:'Vorlage anzeigen',
    mc_capes:'Minecraft Capes', custom_cape:'Custom Cape',
    auto_use:'Automatisch',
    desc_rp_auto:'Wenn aktiviert, fügt Open Loader zu deinen Client Mods hinzu — lädt automatisch alle unten aufgelisteten Ressourcenpakete ohne Änderung der Spieleinstellungen.',
    rp_input_placeholder:'Ressourcenpaket Name oder URL...',
    btn_add_rp:'+ Hinzufügen', client_rp_title:'Client Ressourcenpakete',
    desc_client_rp:'Client Ressourcenpakete werden auf alle Profile angewendet.',
    btn_modrinth:'Modrinth', btn_curseforge:'CurseForge',
    filter_all:'Alle', filter_disabled:'Deaktiviert',
    btn_new_profile:'+ Neues Profil', no_mods_installed:'Noch keine Mods installiert.',
    launch_via_launcher:'Íber den offiziellen Minecraft Launcher starten',
    after_launch_logs:'Protokolle nach dem Start öffnen',
    after_launch_close:'Launcher beim Spielen schlieÎen',
    sec_minimize_tray:'In Taskleiste minimieren',
    minimize_to_tray:'In die Taskleiste minimieren statt zu schließen',
    desc_minimize_tray:'Wenn aktiviert, wird das Fenster in die Taskleiste (System Tray) minimiert. Rechtsklick auf das Tray-Symbol zum Öffnen oder Beenden.',
    bugreport_desc:'Fehler gefunden? Melde ihn uns. Füge Launcher-Dateien und Spiellogs bei.',
    bugreport_category:'Kategorie', bugreport_cat_launcher:'Launcher', bugreport_cat_crash:'Spielabsturz',
    bugreport_cat_mods:'Mods', bugreport_cat_skincape:'Skin / Cape', bugreport_cat_installer:'Installer',
    bugreport_cat_servers:'Server', bugreport_cat_other:'Sonstiges',
    bugreport_title:'Titel', bugreport_desc_label:'Beschreibung', bugreport_include_logs:'Launcher- & Spiellogs anhängen (empfohlen)',
    btn_report_send:'📧 Report senden',
    br_sending:'Report wird gesendet...', br_sent:'Report gesendet. Danke!', br_no_webhook:'Kein Webhook konfiguriert. Lege ihn unter Einstellungen → Bug-Reports fest.',
    br_failed:'Senden fehlgeschlagen (HTTP {code}). Íberprüfe die Webhook-URL in den Einstellungen.',
    sec_social:'Bug-Reports',
    lbl_presence_server:'Presence-Server-URL (Freunde Online-Status)',
    desc_presence_server:'Leer lassen zum Deaktivieren. Einen einsatzbereiten Server gibt es in server/presence-server.js.',
    lbl_chat_server:'Chat-Server-URL (Freunde-Nachrichten)', desc_chat_server:'Leer lassen zum Deaktivieren. Deploye server/chat-server.ts auf Deno Deploy (kostenlos, always-on).',
    chat_no_server:'Kein Chat-Server konfiguriert. Setze die URL unter Einstellungen → Freunde & Bug-Reports.', chat_select:'Wähle einen Freund, um zu chatten.', chat_send:'Senden', ph_chat:'Nachricht eingeben...',
    lbl_bugreport_webhook:'Bug-Report-Webhook-URL (Discord oder kompatibel)',
    desc_bugreport_webhook:'Bug-Reports werden hierhin gesendet — ganz ohne GitHub-Account.',
    ph_friend_add:'Freundschaftsanfrage per Minecraft-Benutzername senden',
    add_friend:'+ Anfrage senden',
    friends_empty:'Noch keine Freunde. Sende oben eine Anfrage per Benutzername.',
    fr_adding:'Spieler wird gesucht...', fr_added:'{name} als Freund hinzugefügt.', fr_not_found:'Spieler "{name}" nicht gefunden.',
    fr_exists:'{name} ist bereits in deiner Freundesliste.', fr_removed:'{name} entfernt.',
    fr_sending:'Freundschaftsanfrage wird gesendet...', fr_send_failed:'Anfrage konnte nicht gesendet werden. Ist der Presence-Server erreichbar?',
    fr_req_login:'Melde dich zuerst mit einem MC-Konto an.', fr_req_self:'Du kannst dir keine Anfrage an dich selbst senden.',
    fr_req_noserver:'Kein Presence-Server konfiguriert. Setze die URL unter Einstellungen → Freunde & Bug-Reports.',
    fr_req_sent:'Freundschaftsanfrage an {name} gesendet.', fr_req_exists:'Eine Anfrage mit {name} existiert bereits.',
    fr_req_incoming:'Eingehende Freundschaftsanfragen', fr_req_wants:'möchte dein Freund sein',
    fr_req_accept:'Annehmen', fr_req_decline:'Ablehnen',
    fr_req_added:'{name} ist jetzt dein Freund.', fr_req_declined:'Anfrage von {name} abgelehnt.',
    fr_req_accepted_you:'{name} hat deine Freundschaftsanfrage angenommen.',
    fr_req_outgoing:'Gesendete Freundschaftsanfragen', fr_req_to:'Freundschaftsanfrage an {name}', fr_req_withdraw:'Zurückziehen', fr_req_withdrawn:'Freundschaftsanfrage an {name} zurückgezogen.',
    fr_status_online:'Online', fr_status_ingame:'Im Spiel', fr_status_offline:'Offline',
    fr_last_seen:'zuletzt gesehen {time}', fr_playing_on:'Spielt auf {server}', fr_copy_uuid:'UUID kopieren',
    fr_copied:'UUID in die Zwischenablage kopiert.',
    loading_popular_mods:'Beliebte Mods werden geladen...',
    modal_share:'Profil teilen', modal_share_desc:'Kopiere diesen Code und sende ihn jemandem. Er kann ihn in seinem Crux Launcher importieren.',
    modal_import:'Profil importieren', modal_import_desc:'Füge einen Share-Code von einem anderen Crux Launcher Benutzer ein.',
    modal_import_norisk:'NoRisk Client-Profile importieren', modal_import_norisk_desc:'Importiere deine NoRisk Client-Profile — aus dem installierten Client oder aus einer exportierten .noriskpack-Datei (beliebiger Name, beliebiger Ort).',
    nrc_scanning:'Lese NoRisk Client-Profile...', nrc_none:'Keine Profile gefunden.', nrc_imported:'✓ {n} Profil(e) importiert.', nrc_toggle_all:'Alle umschalten', nrc_drop_hint:'.noriskpack-Export hierher ziehen — oder zum Auswählen klicken.',
    btn_import_curseforgeapp:'🟧 CurseForge App', btn_import_modrinthapp:'🟩 Modrinth App',
    modal_import_curseforge_app:'Modpacks aus der CurseForge App importieren', modal_import_modrinth_app:'Profile aus der Modrinth App importieren',
    app_desc_curseforge:'Modpacks aus deiner installierten CurseForge App (Instances-Ordner) importieren.', app_desc_modrinth:'Profile aus deiner installierten Modrinth App importieren.',
    app_scanning:'Lese installierte Modpacks...', app_none:'Keine installierten Modpacks gefunden.',
    btn_choose_export:'Exportdatei wählen…',
    nrc_overrides_hint:'Dieser Export enthält komplette Spieldateien (Configs, Welten, Packs). Sie werden im eigenen Spielordner dieses Profils gespeichert.',
    nrc_overrides_done:'✓ Spieldateien importiert.',
    modal_edit_profile:'Profil bearbeiten',
    ws_step1:'① Typ', ws_step2:'② Version', ws_step3:'③ Mods', ws_step4:'④ Einstellungen',
    sv_choose_type:'Servertyp wählen', sv_choose_version:'MC-Version wählen',
    sv_add_mods:'Mods hinzufügen', sv_add_mods_desc:'Suche und füge Mods für deinen Server hinzu.',
    sv_settings:'Server-Einstellungen', sv_create:'Server erstellen', sv_console:'Konsole', sv_send:'Senden',
    sv_name:'Servername', sv_address:'Adresse', sv_port:'Port', sv_ram:'RAM (GB)',
    sv_max_players:'Max. Spieler', sv_gamemode:'Spielmodus', sv_difficulty:'Schwierigkeit', sv_motd:'MOTD',
    sv_online_mode:'Online-Modus', sv_pvp:'PvP', sv_command_blocks:'Kommandoblöcke', sv_whitelist:'Whitelist',
    sv_rp_url:'Ressourcenpaket URL', sv_rp_upload:'Ressourcenpaket hochladen (.zip)',
    sv_advanced:'▶ Erweiterte Einstellungen',
    sv_allow_flight:'Flug erlauben', sv_spawn_animals:'Tiere spawnen', sv_spawn_monsters:'Monster spawnen',
    sv_spawn_npcs:'NPCs spawnen', sv_allow_nether:'Nether erlauben', sv_force_gamemode:'Spielmodus erzwingen',
    sv_prevent_proxy:'Proxy verhindern', sv_sync_chunks:'Chunk-Sync', sv_hide_players:'Online-Spieler verstecken',
    sv_spawn_protection:'Spawn-Schutz', sv_view_distance:'Sichtweite', sv_sim_distance:'Simulationsweite',
    sv_seed:'Level-Saat', sv_level_name:'Level-Name', sv_level_type:'Level-Typ',
    sv_idle_timeout:'Spieler-Timeout', sv_max_tick_time:'Max. Tick-Zeit', sv_op_level:'OP-Berechtigungsstufe',
    sv_compression:'Netzwerkkomprimierung', sv_broadcast_range:'Entity-Bereich', sv_rate_limit:'Ratenlimit',
    sv_type_vanilla:'Standard Minecraft', sv_type_paper:'Optimiert + Plugins',
    sv_type_spigot:'Plugins + Performance', sv_type_purpur:'Paper Fork + Extra-Optionen',
    sv_type_fabric:'Mod-Loader Server', sv_type_quilt:'Fabric Fork Mod-Loader',
    sv_type_forge:'Klassischer Mod-Loader', sv_type_neoforge:'Forge Fork für modernes MC',
    sv_type_modpack:'Modpack-Server + Loader',
    update_wait_text:'Bitte warte ein paar Minuten, bis der Download- und Neustart-Button erscheint.',
    update_install:'Aktualisieren & Neustart', update_github:'Von GitHub herunterladen', update_bugreport:'🐛 Fehler melden', update_later:'Später',
  },
  fr:{
    tab_launch:'Lancer', tab_mods:'Options Client', tab_profiles:'Profils', tab_cape:'Capes', btn_manage:'Gerer', btn_all:'Tous', rail_running:'En cours',
    tab_settings:'Paramètres', tab_logs:'Journaux', tab_account:'Account', tab_recent:'Récents', tab_servers:'Serveurs', tab_features:'Fonctionnalités', tab_bugreport:'Signaler un bug', tab_friends:'Amis', tab_chat:'Discussion',
    h_launch:'Lancer', h_mods:'Options Client', h_profiles:'Profils', h_settings:'Paramètres',
  sub_mods:'Des mods qui fonctionnent avec chaque version de Minecraft', grp_performance:'Performance', grp_appearance:'Apparence', sub_settings:'RAM, apparence, langue et mises à jour', grp_language:'Langue', grp_behaviour:'Comportement', grp_social:'Social', grp_updates:'Mises à jour', grp_maintenance:'Maintenance', sub_profiles:'Tes versions, chargeurs de mods et listes',
  sub_cape:'Capes Minecraft et tes créations', sub_servers:'Lance ton propre serveur et partage-le',
  sub_features:'Tout ce que Crux Client sait faire', sub_logs:'Sortie en direct de tes instances',
  sub_account:'Tes comptes Microsoft et hors ligne', sub_bugreport:'Envoyer un rapport avec tes logs',
    h_logs:'Journaux', h_account:'Account', h_cape:'Capes', h_recent:'Joués récemment', h_servers:'Serveurs', h_bugreport:'Signaler un bug', h_friends:'Amis',
    acct_required_title:'Compte requis', acct_required_msg:'Veuillez d\'abord lier votre compte Microsoft avant d\'ouvrir les rapports de bug.', acct_required_cancel:'Annuler', acct_required_goto:'Lier le compte',
    lbl_profile:'Profil :', lbl_version:'Version :', lbl_change_skin:'Changer de skin', lbl_actions:'Actions :', lbl_ram:'RAM :', lbl_instance:'Instance :',
    lbl_launcher_ram:'RAM du Lanceur :', lbl_mod_loader:'Mod Loader', lbl_render_api:'API de rendu :', lbl_added:'Ajouté :',
    btn_launch:'▶ Lancer Minecraft', btn_stop:'■ Arrêter', btn_stop_all:'■ Tout arrêter',
    btn_add:'Ajouter', btn_add_png:'ðŸ“ Ajouter PNG à la liste', btn_pixel_editor:'ðŸŽ¨ Éditeur Pixel', btn_skin_list:'ðŸ“‹ Liste de Skins',
    btn_apply_skin:'Appliquer au Skin', btn_export_png:'Exporter PNG', btn_import_png:'Importer PNG', btn_close:'Fermer',
    btn_save_cape:'Sauvegarder Cape', btn_open_cape_editor:'Ouvrir l\'éditeur de Cape', btn_disable_cape:'Désactiver la Cape',
    btn_enable_cape:'Activer la Cape', btn_remove_custom_cape:'Supprimer la Cape custom',
    btn_refresh:'Actualiser', btn_remove_cape:'Supprimer la Cape',
    btn_cancel:'Annuler', btn_next:'Suivant →', btn_back:'â† Retour', btn_skip:'Passer',
    btn_save:'Enregistrer', btn_delete:'Supprimer', btn_login:'Connexion', btn_search:'Rechercher',
    btn_copy:'ðŸ“‹ Copier', btn_clear:'Effacer', btn_clear_history:'Effacer l\'historique',
    btn_copy_code:'ðŸ“‹ Copier le code', btn_import_profile:'Importer le profil',
    status_ready:'Prêt.', status_loading:'Chargement des versions...',
    sec_java:'Installation Java', sec_ram:'RAM pour Minecraft', sec_lang:'Langue', sec_color:'Couleur de l\'onglet actif',
    sec_bg_color:'Couleur de fond', desc_bg_color:'Couleur du fond du launcher. Le halo ambiant suit la couleur d\'accent.', btn_bg_default:'Par défaut', bg_color_theme_default:'Couleur du thème',
    btn_rescan:'↻ Analyser Java', btn_dl21:'Télécharger Java 21', btn_dl17:'Télécharger Java 17',
    new_profile:'+ Nouveau profil', edit:'Modifier', save:'Enregistrer', delete:'Supprimer',
    no_mods:'Aucun mod installé.', no_profiles:'Aucun profil.', no_accounts:'Aucun compte.', no_instances:'Aucune instance.',
    no_custom_capes:'Aucune cape custom sauvegardée.', no_servers:'Aucun serveur créé. Cliquez sur "+ Nouveau Serveur" pour commencer.', skin_list_empty:'Aucun skin sauvegardé.',
    add_ms:'+ Microsoft', add_offline:'+ Hors ligne',
    ver_latest:'— Dernière version —', ver_latest_snap:'— Dernier instantané —', ver_latest_prerelease:'— Dernière préversion —', ver_releases:'Versions', ver_snapshots:'Instantanés', ver_other:'Autres',
    profile_name:'Nom :', profile_version:'Version Minecraft :', profile_section:'Section :', profile_mods:'Mods', profile_datapacks:'Datapacks',
    profile_resourcepacks:'Packs de ressources', profile_shaderpacks:'Packs de shaders',
    profile_active:'Actif', profile_group:'Groupe', profile_latest:'Recente', profile_mod_one:'Mod',
    lbl_group:'Groupe de réglages (touches & paramètres) :', desc_group:'Les profils du même groupe partagent les mêmes réglages Minecraft (touches, vidéo, ...).',
    btn_import_settings:'Importer les réglages MC…', btn_done:'Terminé', btn_import:'Importer',
    modal_import_settings:'Importer les réglages Minecraft', modal_import_settings_desc:'Importez les touches et réglages d\'un autre launcher (Feather, vanilla, ...). Ils sont enregistrés dans le groupe de réglages de ce profil et s\'appliquent à tous les profils du groupe.',
    clear_logs:'Effacer',
    sec_mc_capes:'Capes Minecraft', desc_mc_capes:'Chargez vos capes depuis votre compte Minecraft. Sélectionnez une cape pour la changer.',
    sec_custom_cape:'Cape Custom', desc_custom_cape:'Créez votre propre cape. Elle sera chargée comme pack de ressources à chaque lancement.',
    h_custom_cape_list:'Capes personnalisées', desc_custom_cape_list:'Vos capes custom sauvegardées. Cliquez sur une cape pour l\'équiper.',
    capes_loading:'Chargement des capes...', capes_empty:'Aucune cape trouvée.',
    sec_ram_launcher:'RAM pour Crux Client', desc_ram_launcher:'Contrôle la mémoire utilisée par le launcher. Nécessite un redémarrage.',
    sec_launch_mode:'Mode de lancement', desc_launch_mode:'Lancer via le lanceur Minecraft original',
    desc_launch_mode_detail:'Ouvre le lanceur Minecraft officiel (Java Edition) au lieu de lancer directement.',
    sec_after_launch:'Après le lancement', desc_open_logs:'Ouvrir les journaux après le lancement', desc_close_launcher:'Fermer le lanceur pendant le jeu',
    sec_tab_bar:'Barre d\'onglets', lbl_tab_bar_pos:'Position', tab_bar_top:'Haut', tab_bar_bottom:'Bas', tab_bar_left:'Gauche', tab_bar_right:'Droite',
    sec_theme:'Thème', lbl_theme:'Apparence', theme_dark:'Sombre', theme_light:'Clair', theme_glass:'Verre', theme_win7:'Windows 7', theme_xp:'Windows XP',
    sec_glass_bg:'Fond du verre', desc_glass_bg:'Fond personnalisé derrière le verre dépoli. Affiché uniquement dans le thème Verre.', btn_choose_bg:'Choisir une imageâ€¦', btn_remove_bg:'Retirer', lbl_bg_tint:'Teinter lâ€™image avec la couleur dâ€™accentuation',
    sec_corner_radius:'Rayon des coins', lbl_corner_radius:'Arrondi', corner_small:'Petit', corner_medium:'Moyen', corner_large:'Grand', corner_round:'Rond',
    sec_reset:'Réinitialiser', desc_reset:'Supprime tous les comptes, profils, paramètres et mods. Le lanceur redémarrera comme au premier lancement.',
    btn_reset:'Réinitialiser le Lanceur', sec_updates:'Mises à jour', btn_check_update:'Vérifier les mises à jour',
    desc_current_version:'Version actuelle :',
    sec_uninstall:'Désinstaller', btn_uninstall:'Désinstaller Crux Client', desc_uninstall:'Supprime le lanceur et toutes ses données de votre système.',
    btn_use_crux_mod:'Utiliser les Fonctionnalités Crux Client',
    btn_use_client_mods:'Utiliser les Mods Client (onglet Options Client)',
    btn_use_client_rps:'Utiliser les Packs de Ressources Client (onglet Options Client)',
    btn_import_modpack_modrinth:'+ Modpack Modrinth', btn_import_modpack_curseforge:'+ Modpack CurseForge',
    btn_import_share:'📋 Importer un code Crux', btn_import_norisk:'⬛ NoRisk Client', btn_share:'Partager',
    btn_stop_server:'■ Arrêter le Serveur', btn_op_player:'OP Joueur', btn_whitelist:'Whitelist', btn_backup_world:'Sauvegarder le monde',
    btn_new_server:'+ Nouveau Serveur', server_count:'serveurs',
    btn_microsoft:'Microsoft',
    skin_editor_title:'Éditeur Pixel de Skin', skin_editor_size:'64×64',
    cape_editor_title:'Éditeur Pixel de Cape', cape_editor_size:'22×17',
    skin_list_title:'ðŸ“‹ Liste de Skins', skin_list_desc:'Cliquez sur un skin pour l\'appliquer. Les skins sont sauvegardés localement.',
    skin_template_toggle:'Afficher le modèle',
    mc_capes:'Capes Minecraft', custom_cape:'Cape Custom',
    auto_use:'Automatique',
    rp_input_placeholder:'Nom ou URL du pack de ressources...',
    btn_add_rp:'+ Ajouter', client_rp_title:'Packs de Ressources Client',
    btn_modrinth:'Modrinth', btn_curseforge:'CurseForge',
    filter_all:'Tous', filter_disabled:'Désactivés',
    btn_new_profile:'+ Nouveau profil', no_mods_installed:'Aucun mod installé.',
    launch_via_launcher:'Lancer via le lanceur Minecraft original',
    after_launch_logs:'Ouvrir les journaux après le lancement',
    after_launch_close:'Fermer le lanceur pendant le jeu',
    sec_minimize_tray:'Minimiser dans la barre des tâches',
    minimize_to_tray:'Minimiser dans la zone de notification au lieu de fermer',
    desc_minimize_tray:'Quand activé, fermer la fenêtre la minimise dans la zone de notification. Clic droit sur l\'icône pour afficher ou quitter.',
    bugreport_desc:'Un bug ? Signalez-le. Joignez les fichiers du launcher et les journaux du jeu.',
    bugreport_category:'Catégorie', bugreport_cat_launcher:'Launcher', bugreport_cat_crash:'Crash du jeu',
    bugreport_cat_mods:'Mods', bugreport_cat_skincape:'Skin / Cape', bugreport_cat_installer:'Installer',
    bugreport_cat_servers:'Serveurs', bugreport_cat_other:'Autre',
    bugreport_title:'Titre', bugreport_desc_label:'Description', bugreport_include_logs:'Joindre les journaux du launcher et du jeu (recommandé)',
    btn_report_send:'📧 Envoyer le rapport',
    br_sending:'Envoi du rapport...', br_sent:'Rapport envoyé. Merci !', br_no_webhook:'Aucun webhook configuré. Définissez-le dans Paramètres → Rapports de bugs.',
    br_failed:'Échec de l\'envoi (HTTP {code}). Vérifiez l\'URL du webhook dans les Paramètres.',
    sec_social:'Rapports de bugs',
    lbl_presence_server:'URL du serveur de présence (statut en ligne des amis)',
    desc_presence_server:'Laisser vide pour désactiver. Un serveur prêt à déployer se trouve dans server/presence-server.js.',
    lbl_chat_server:'URL du serveur de discussion (messages entre amis)', desc_chat_server:'Laisser vide pour désactiver. Déployez server/chat-server.ts sur Deno Deploy (gratuit, toujours actif).',
    chat_no_server:'Aucun serveur de discussion configuré. Définissez l\'URL dans Paramètres → Amis & Bug Reports.', chat_select:'Sélectionnez un ami pour discuter.', chat_send:'Envoyer', ph_chat:'Écrivez un message...',
    lbl_bugreport_webhook:'URL du webhook de bug report (Discord ou compatible)',
    desc_bugreport_webhook:'Les rapports de bug sont envoyés ici directement — aucun compte GitHub requis.',
    ph_friend_add:'Envoyer une demande d\'ami par nom d\'utilisateur Minecraft',
    add_friend:'+ Envoyer la demande',
    friends_empty:'Aucun ami pour l\'instant. Envoyez une demande d\'ami avec le nom d\'utilisateur ci-dessus.',
    fr_adding:'Recherche du joueur...', fr_added:'{name} ajouté comme ami.', fr_not_found:'Joueur "{name}" introuvable.',
    fr_exists:'{name} est déjà dans votre liste d\'amis.', fr_removed:'{name} supprimé.',
    fr_sending:'Envoi de la demande d\'ami...', fr_send_failed:'Impossible d\'envoyer la demande. Le serveur de présence est-il joignable ?',
    fr_req_login:'Connectez-vous d\'abord à un compte MC.', fr_req_self:'Vous ne pouvez pas envoyer une demande à vous-même.',
    fr_req_noserver:'Aucun serveur de présence configuré. Définissez l\'URL dans Paramètres → Amis & Bug Reports.',
    fr_req_sent:'Demande d\'ami envoyée à {name}.', fr_req_exists:'Une demande avec {name} existe déjà.',
    fr_req_incoming:'Demandes d\'ami entrantes', fr_req_wants:'veut être votre ami',
    fr_req_accept:'Accepter', fr_req_decline:'Refuser',
    fr_req_added:'{name} est maintenant votre ami.', fr_req_declined:'Demande de {name} refusée.',
    fr_req_accepted_you:'{name} a accepté votre demande d\'ami.',
    fr_req_outgoing:'Demandes d\'ami envoyées', fr_req_to:'Demande d\'ami à {name}', fr_req_withdraw:'Retirer', fr_req_withdrawn:'Demande d\'ami à {name} retirée.',
    fr_status_online:'En ligne', fr_status_ingame:'En jeu', fr_status_offline:'Hors ligne',
    fr_last_seen:'vu {time}', fr_playing_on:'Joue sur {server}', fr_copy_uuid:'Copier l\'UUID',
    fr_copied:'UUID copié dans le presse-papiers.',
    loading_popular_mods:'Chargement des mods populaires...',
    modal_share:'Partager le Profil', modal_share_desc:'Copiez ce code et envoyez-le à quelqu\'un. Il peut l\'importer dans son Crux Launcher.',
    modal_import:'Importer le Profil', modal_import_desc:'Collez un code de partage d\'un autre utilisateur Crux Launcher.',
    modal_import_norisk:'Importer les profils NoRisk Client', modal_import_norisk_desc:'Importez vos profils NoRisk Client — depuis le client installé ou depuis un fichier .noriskpack exporté (nom et emplacement libres).',
    nrc_scanning:'Lecture des profils NoRisk Client...', nrc_none:'Aucun profil trouvé.', nrc_imported:'⍓ {n} profil(s) importé(s).', nrc_toggle_all:'Tout basculer', nrc_drop_hint:'Glissez un export .noriskpack ici — ou cliquez pour choisir un fichier.',
    btn_import_curseforgeapp:'🟧 App CurseForge', btn_import_modrinthapp:'🟩 App Modrinth',
    modal_import_curseforge_app:'Importer les modpacks de l\'app CurseForge', modal_import_modrinth_app:'Importer les profils de l\'app Modrinth',
    app_desc_curseforge:'Importe les modpacks de ton app CurseForge installée (dossier Instances).', app_desc_modrinth:'Importe les profils de ton app Modrinth installée.',
    app_scanning:'Lecture des modpacks installés...', app_none:'Aucun modpack installé trouvé.',
    btn_choose_export:'Choisir un fichier d\'exportâ€¦',
    nrc_overrides_hint:'Cet export contient les fichiers de jeu complets (configs, mondes, packs). Ils sont stockés dans le dossier de jeu propre Ã  ce profil.',
    nrc_overrides_done:'⍓ Fichiers de jeu importés.',
    modal_edit_profile:'Modifier le Profil',
    ws_step1:'① Type', ws_step2:'② Version', ws_step3:'③ Mods', ws_step4:'④ Paramètres',
    sv_choose_type:'Choisir le type de serveur', sv_choose_version:'Choisir la version MC',
    sv_add_mods:'Ajouter des Mods', sv_add_mods_desc:'Recherchez et ajoutez des mods pour votre serveur.',
    sv_settings:'Paramètres du Serveur', sv_create:'Créer le Serveur', sv_console:'Console', sv_send:'Envoyer',
    sv_name:'Nom du Serveur', sv_address:'Adresse', sv_port:'Port', sv_ram:'RAM (GB)',
    sv_max_players:'Max Joueurs', sv_gamemode:'Mode de jeu', sv_difficulty:'Difficulté', sv_motd:'MOTD',
    sv_online_mode:'Mode En ligne', sv_pvp:'PvP', sv_command_blocks:'Blocs de commande', sv_whitelist:'Whitelist',
    sv_rp_url:'URL du Pack de Ressources', sv_rp_upload:'Télécharger un Pack de Ressources (.zip)',
    sv_advanced:'⚙ Paramètres avancés',
    sv_allow_flight:'Autoriser le vol', sv_spawn_animals:'Apparaître animaux', sv_spawn_monsters:'Apparaître monstres',
    sv_spawn_npcs:'Apparaître PNJ', sv_allow_nether:'Autoriser le Nether', sv_force_gamemode:'Forcer le mode de jeu',
    sv_prevent_proxy:'Empêcher le proxy', sv_sync_chunks:'Synchronisation des chunks', sv_hide_players:'Masquer les joueurs en ligne',
    sv_spawn_protection:'Protection d\'apparition', sv_view_distance:'Distance de vision', sv_sim_distance:'Distance de simulation',
    sv_seed:'Graine du monde', sv_level_name:'Nom du monde', sv_level_type:'Type de monde',
    sv_idle_timeout:'Timeout joueur', sv_max_tick_time:'Temps max tick', sv_op_level:'Niveau OP',
    sv_compression:'Compression réseau', sv_broadcast_range:'Portée diffusion entité', sv_rate_limit:'Limite de débit',
    sv_type_vanilla:'Minecraft standard', sv_type_paper:'Optimisé + Plugins',
    sv_type_spigot:'Plugins + Performance', sv_type_purpur:'Fork Paper + Options supplémentaires',
    sv_type_fabric:'Serveur Mod Loader', sv_type_quilt:'Fork Fabric Mod Loader',
    sv_type_forge:'Mod Loader classique', sv_type_neoforge:'Fork Forge pour MC moderne',
    sv_type_modpack:'Serveur Modpack + Loader',
    update_wait_text:'Veuillez patienter quelques minutes pour que le bouton de téléchargement et de redémarrage apparaisse.',
    update_install:'Mettre à jour & Redémarrer', update_github:'Télécharger depuis GitHub', update_bugreport:'ðŸ› Signaler un bug', update_later:'Plus tard',
  },
  es:{
    tab_launch:'Iniciar', tab_mods:'Opciones Cliente', tab_profiles:'Perfiles', tab_cape:'Capas', btn_manage:'Gestionar', btn_all:'Todos', rail_running:'En ejecución',
    tab_settings:'Ajustes', tab_logs:'Registros', tab_account:'Account', tab_recent:'Recientes', tab_servers:'Servidores', tab_features:'Funciones', tab_bugreport:'Reportar bug', tab_friends:'Amigos', tab_chat:'Chat',
    h_launch:'Iniciar', h_mods:'Opciones Cliente', h_profiles:'Perfiles', h_settings:'Ajustes',
  sub_mods:'Mods que funcionan con cada versión de Minecraft', grp_performance:'Rendimiento', grp_appearance:'Apariencia', sub_settings:'RAM, apariencia, idioma y actualizaciones', grp_language:'Idioma', grp_behaviour:'Comportamiento', grp_social:'Social', grp_updates:'Actualizaciones', grp_maintenance:'Mantenimiento', sub_profiles:'Tus versiones, cargadores de mods y listas',
  sub_cape:'Capas de Minecraft y tus diseños', sub_servers:'Ejecuta tu propio servidor y compártelo',
  sub_features:'Todo lo que Crux Client puede hacer', sub_logs:'Salida en vivo de tus instancias',
  sub_account:'Tus cuentas de Microsoft y sin conexión', sub_bugreport:'Envía un informe con tus registros',
    h_logs:'Registros', h_account:'Account', h_cape:'Capas', h_recent:'Jugados recientemente', h_servers:'Servidores', h_bugreport:'Reportar bug', h_friends:'Amigos',
    acct_required_title:'Cuenta requerida', acct_required_msg:'Vincula primero tu cuenta de Microsoft antes de abrir los informes de error.', acct_required_cancel:'Cancelar', acct_required_goto:'Vincular cuenta',
    lbl_profile:'Perfil:', lbl_version:'Versión:', lbl_change_skin:'Cambiar Skin', lbl_actions:'Acciones:', lbl_ram:'RAM:', lbl_instance:'Instancia:',
    lbl_launcher_ram:'RAM del Launcher:', lbl_mod_loader:'Mod Loader', lbl_render_api:'API de Renderizado:', lbl_added:'Añadido:',
    btn_launch:'▶ Iniciar Minecraft', btn_stop:'■ Detener', btn_stop_all:'■ Detener Todo',
    btn_add:'Agregar', btn_add_png:'ðŸ“ Agregar PNG a la lista', btn_pixel_editor:'ðŸŽ¨ Editor de Píxeles', btn_skin_list:'ðŸ“‹ Lista de Skins',
    btn_apply_skin:'Aplicar al Skin', btn_export_png:'Exportar PNG', btn_import_png:'Importar PNG', btn_close:'Cerrar',
    btn_save_cape:'Guardar Capa', btn_open_cape_editor:'Abrir Editor de Capa', btn_disable_cape:'Desactivar Capa',
    btn_enable_cape:'Activar Capa', btn_remove_custom_cape:'Eliminar Capa personalizada',
    btn_refresh:'Actualizar', btn_remove_cape:'Eliminar Capa',
    btn_cancel:'Cancelar', btn_next:'Siguiente →', btn_back:'â† Atrás', btn_skip:'Omitir',
    btn_save:'Guardar', btn_delete:'Eliminar', btn_login:'Iniciar sesión', btn_search:'Buscar',
    btn_copy:'ðŸ“‹ Copiar', btn_clear:'Limpiar', btn_clear_history:'Limpiar historial',
    btn_copy_code:'ðŸ“‹ Copiar código', btn_import_profile:'Importar perfil',
    status_ready:'Listo.', status_loading:'Cargando versiones...',
    sec_java:'Instalación de Java', sec_ram:'RAM para Minecraft', sec_lang:'Idioma', sec_color:'Color de pestaña activa',
    sec_bg_color:'Color de fondo', desc_bg_color:'Color del fondo del launcher. El halo ambiental sigue el color de acento.', btn_bg_default:'Predeterminado', bg_color_theme_default:'Color del tema',
    btn_rescan:'↻ Buscar Java', btn_dl21:'Descargar Java 21', btn_dl17:'Descargar Java 17',
    new_profile:'+ Nuevo perfil', edit:'Editar', save:'Guardar', delete:'Eliminar',
    no_mods:'Sin mods instalados.', no_profiles:'Sin perfiles.', no_accounts:'Sin cuentas.', no_instances:'Sin instancias.',
    no_custom_capes:'No hay capas personalizadas guardadas.', no_servers:'No hay servidores creados. Haz clic en "+ Nuevo Servidor" para empezar.', skin_list_empty:'No hay skins guardados.',
    add_ms:'+ Microsoft', add_offline:'+ Sin conexión',
    ver_latest:'— Última versión —', ver_latest_snap:'— Último instantáneo —', ver_latest_prerelease:'— Última versión preliminar —', ver_releases:'Versiones', ver_snapshots:'Instantáneas', ver_other:'Otras',
    profile_name:'Nombre:', profile_version:'Versión de Minecraft:', profile_section:'Sección:', profile_mods:'Mods', profile_datapacks:'Datapacks',
    profile_resourcepacks:'Paquetes de recursos', profile_shaderpacks:'Paquetes de shaders',
    profile_active:'Activo', profile_group:'Grupo', profile_latest:'Reciente', profile_mod_one:'Mod',
    lbl_group:'Grupo de ajustes (teclas y ajustes):', desc_group:'Los perfiles del mismo grupo comparten los mismos ajustes de Minecraft (teclas, vídeo, ...).',
    btn_import_settings:'Importar ajustes de MC…', btn_done:'Listo', btn_import:'Importar',
    modal_import_settings:'Importar ajustes de Minecraft', modal_import_settings_desc:'Importa teclas y ajustes de otro launcher (Feather, vanilla, ...). Se guardan en el grupo de ajustes de este perfil y se aplican a todos los perfiles de ese grupo.',
    clear_logs:'Limpiar',
    sec_mc_capes:'Capas de Minecraft', desc_mc_capes:'Carga tus capas desde tu cuenta de Minecraft. Selecciona una capa para cambiar.',
    sec_custom_cape:'Capa personalizada', desc_custom_cape:'Diseña tu propia capa. Se cargará como paquete de recursos cada vez que inicies.',
    h_custom_cape_list:'Capas personalizadas', desc_custom_cape_list:'Tus capas personalizadas guardadas. Haz clic en una capa para equiparla.',
    capes_loading:'Cargando capas...', capes_empty:'No se encontraron capas.',
    sec_ram_launcher:'RAM para Crux Client', desc_ram_launcher:'Controla cuánta memoria usa el launcher. Requiere reinicio.',
    sec_launch_mode:'Modo de lanzamiento', desc_launch_mode:'Iniciar a través del Minecraft Launcher original',
    desc_launch_mode_detail:'Abre el Minecraft Launcher oficial (Java Edition) en lugar de iniciar directamente.',
    sec_after_launch:'Después de iniciar', desc_open_logs:'Abrir registros después de iniciar', desc_close_launcher:'Cerrar launcher mientras juegas',
    sec_tab_bar:'Barra de pestañas', lbl_tab_bar_pos:'Posición', tab_bar_top:'Arriba', tab_bar_bottom:'Abajo', tab_bar_left:'Izquierda', tab_bar_right:'Derecha',
    sec_theme:'Tema', lbl_theme:'Apariencia', theme_dark:'Oscuro', theme_light:'Claro', theme_glass:'Vidrio', theme_win7:'Windows 7', theme_xp:'Windows XP',
    sec_glass_bg:'Fondo de vidrio', desc_glass_bg:'Fondo personalizado detrás del vidrio esmerilado. Solo se muestra en el tema Vidrio.', btn_choose_bg:'Elegir imagenâ€¦', btn_remove_bg:'Quitar', lbl_bg_tint:'Teñir la imagen con el color de acento',
    sec_corner_radius:'Radio de esquinas', lbl_corner_radius:'Redondeo', corner_small:'Pequeño', corner_medium:'Medio', corner_large:'Grande', corner_round:'Redondo',
    sec_reset:'Restablecer', desc_reset:'Elimina todas las cuentas, perfiles, ajustes y mods. El launcher se reiniciará como si se abriera por primera vez.',
    btn_reset:'Restablecer Launcher', sec_updates:'Actualizaciones', btn_check_update:'Buscar actualizaciones',
    desc_current_version:'Versión actual:',
    sec_uninstall:'Desinstalar', btn_uninstall:'Desinstalar Crux Client', desc_uninstall:'Elimina el launcher y todos sus datos del sistema.',
    btn_use_crux_mod:'Usar Funciones Crux Client',
    btn_import_modpack_modrinth:'+ Modpack Modrinth', btn_import_modpack_curseforge:'+ Modpack CurseForge',
    btn_import_share:'📋 Importar código Crux', btn_import_norisk:'⬛ NoRisk Client', btn_share:'Compartir',
    btn_stop_server:'■ Detener Servidor', btn_op_player:'OP Jugador', btn_whitelist:'Whitelist', btn_backup_world:'Copiar mundo',
    btn_new_server:'+ Nuevo Servidor', server_count:'servidores',
    btn_microsoft:'Microsoft',
    skin_editor_title:'Editor de Pixel de Skin', skin_editor_size:'64×64',
    cape_editor_title:'Editor de Pixel de Capa', cape_editor_size:'22×17',
    skin_list_title:'ðŸ“‹ Lista de Skins', skin_list_desc:'Haz clic en un skin para aplicarlo. Los skins se guardan localmente.',
    skin_template_toggle:'Mostrar plantilla',
    mc_capes:'Capas de Minecraft', custom_cape:'Capa Personalizada',
    btn_modrinth:'Modrinth', btn_curseforge:'CurseForge',
    filter_all:'Todos', filter_disabled:'Desactivados',
    btn_new_profile:'+ Nuevo perfil', no_mods_installed:'Sin mods instalados.',
    launch_via_launcher:'Iniciar a través del Minecraft Launcher original',
    after_launch_logs:'Abrir registros después de iniciar',
    after_launch_close:'Cerrar launcher mientras juegas',
    sec_minimize_tray:'Minimizar en la bandeja',
    minimize_to_tray:'Minimizar en la bandeja del sistema en lugar de cerrar',
    desc_minimize_tray:'Cuando está activado, cerrar la ventana la minimiza en la bandeja del sistema. Clic derecho en el icono para mostrar o salir.',
    bugreport_desc:'¿Encontraste un bug? Repórtalo. Adjunta los archivos del launcher y los registros del juego.',
    bugreport_category:'Categoría', bugreport_cat_launcher:'Launcher', bugreport_cat_crash:'Crash del juego',
    bugreport_cat_mods:'Mods', bugreport_cat_skincape:'Skin / Cape', bugreport_cat_installer:'Instalador',
    bugreport_cat_servers:'Servidores', bugreport_cat_other:'Otro',
    bugreport_title:'Título', bugreport_desc_label:'Descripción', bugreport_include_logs:'Adjuntar registros del launcher y del juego (recomendado)',
    btn_report_send:'📧 Enviar informe',
    br_sending:'Enviando informe...', br_sent:'Informe enviado. ¡Gracias!', br_no_webhook:'No hay webhook configurado. Defínelo en Ajustes → Informes de errores.',
    br_failed:'Error al enviar (HTTP {code}). Comprueba la URL del webhook en Ajustes.',
    sec_social:'Informes de errores',
    lbl_presence_server:'URL del servidor de presencia (estado en línea de amigos)',
    desc_presence_server:'Déjalo vacío para desactivar. Hay un servidor listo para desplegar en server/presence-server.js.',
    lbl_chat_server:'URL del servidor de chat (mensajes entre amigos)', desc_chat_server:'Déjalo vacío para desactivar. Despliega server/chat-server.ts en Deno Deploy (gratis, siempre activo).',
    chat_no_server:'No hay servidor de chat configurado. Define la URL en Ajustes → Amigos y Bug Reports.', chat_select:'Selecciona un amigo para chatear.', chat_send:'Enviar', ph_chat:'Escribe un mensaje...',
    lbl_bugreport_webhook:'URL del webhook de bug report (Discord o compatible)',
    desc_bugreport_webhook:'Los informes de bug se envían aquí directamente, sin cuenta de GitHub.',
    ph_friend_add:'Añadir amigo por nombre de usuario de Minecraft',
    add_friend:'+ Añadir',
    friends_empty:'Aún no hay amigos. Envía una solicitud de amistad con el nombre de usuario de arriba.',
    fr_adding:'Buscando jugador...', fr_added:'{name} añadido como amigo.', fr_not_found:'Jugador "{name}" no encontrado.',
    fr_exists:'{name} ya está en tu lista de amigos.', fr_removed:'{name} eliminado.',
    fr_sending:'Enviando solicitud de amistad...', fr_send_failed:'No se pudo enviar la solicitud. ¿El servidor de presencia está disponible?',
    fr_req_login:'Inicia sesión con una cuenta de MC primero.', fr_req_self:'No puedes enviarte una solicitud a ti mismo.',
    fr_req_noserver:'No hay servidor de presencia configurado. Define la URL en Ajustes → Amigos y Bug Reports.',
    fr_req_sent:'Solicitud de amistad enviada a {name}.', fr_req_exists:'Ya existe una solicitud con {name}.',
    fr_req_incoming:'Solicitudes de amistad entrantes', fr_req_wants:'quiere ser tu amigo',
    fr_req_accept:'Aceptar', fr_req_decline:'Rechazar',
    fr_req_added:'{name} ahora es tu amigo.', fr_req_declined:'Solicitud de {name} rechazada.',
    fr_req_accepted_you:'{name} aceptó tu solicitud de amistad.',
    fr_req_outgoing:'Solicitudes de amistad enviadas', fr_req_to:'Solicitud de amistad a {name}', fr_req_withdraw:'Retirar', fr_req_withdrawn:'Solicitud de amistad a {name} retirada.',
    fr_status_online:'En línea', fr_status_ingame:'En juego', fr_status_offline:'Desconectado',
    fr_last_seen:'visto {time}', fr_playing_on:'Jugando en {server}', fr_copy_uuid:'Copiar UUID',
    fr_copied:'UUID copiado al portapapeles.',
    loading_popular_mods:'Cargando mods populares...',
    modal_share:'Compartir Perfil', modal_share_desc:'Copia este código y envíalo a alguien. Puede importarlo en su Crux Launcher.',
    modal_import:'Importar Perfil', modal_import_desc:'Pega un código de otro usuario de Crux Launcher.',
    modal_import_norisk:'Importar perfiles de NoRisk Client', modal_import_norisk_desc:'Importa tus perfiles de NoRisk Client — desde el cliente instalado o desde un archivo .noriskpack exportado (cualquier nombre y ubicación).',
    nrc_scanning:'Leyendo perfiles de NoRisk Client...', nrc_none:'No se encontraron perfiles.', nrc_imported:'⍓ {n} perfil(es) importado(s).', nrc_toggle_all:'Alternar todo', nrc_drop_hint:'Arrastra un export .noriskpack aquí — o haz clic para elegir un archivo.',
    btn_import_curseforgeapp:'🟧 App CurseForge', btn_import_modrinthapp:'🟩 App Modrinth',
    modal_import_curseforge_app:'Importar modpacks de la app CurseForge', modal_import_modrinth_app:'Importar perfiles de la app Modrinth',
    app_desc_curseforge:'Importa modpacks de tu app CurseForge instalada (carpeta Instances).', app_desc_modrinth:'Importa perfiles de tu app Modrinth instalada.',
    app_scanning:'Leyendo modpacks instalados...', app_none:'No se encontraron modpacks instalados.',
    btn_choose_export:'Elegir archivo de exportaciónâ€¦',
    nrc_overrides_hint:'Este export contiene los archivos de juego completos (configs, mundos, packs). Se guardan en la carpeta de juego propia de este perfil.',
    nrc_overrides_done:'⍓ Archivos de juego importados.',
    modal_edit_profile:'Editar Perfil',
    ws_step1:'① Tipo', ws_step2:'② Versión', ws_step3:'③ Mods', ws_step4:'④ Ajustes',
    sv_choose_type:'Elegir tipo de servidor', sv_choose_version:'Elegir versión MC',
    sv_add_mods:'Agregar Mods', sv_add_mods_desc:'Busca y agrega mods para tu servidor.',
    sv_settings:'Ajustes del Servidor', sv_create:'Crear Servidor', sv_console:'Consola', sv_send:'Enviar',
    sv_name:'Nombre del Servidor', sv_address:'Dirección', sv_port:'Puerto', sv_ram:'RAM (GB)',
    sv_max_players:'Max Jugadores', sv_gamemode:'Modo de juego', sv_difficulty:'Dificultad', sv_motd:'MOTD',
    sv_online_mode:'Modo en línea', sv_pvp:'PvP', sv_command_blocks:'Bloques de comandos', sv_whitelist:'Whitelist',
    sv_rp_url:'URL del Pack de Recursos', sv_rp_upload:'Subir Pack de Recursos (.zip)',
    sv_advanced:'⚙ Ajustes Avanzados',
    sv_allow_flight:'Permitir vuelo', sv_spawn_animals:'Generar animales', sv_spawn_monsters:'Generar monstruos',
    sv_spawn_npcs:'Generar NPCs', sv_allow_nether:'Permitir Nether', sv_force_gamemode:'Forzar modo de juego',
    sv_prevent_proxy:'Prevenir proxy', sv_sync_chunks:'Sincronizar chunks', sv_hide_players:'Ocultar jugadores en línea',
    sv_spawn_protection:'Protección de aparición', sv_view_distance:'Distancia de visión', sv_sim_distance:'Distancia de simulación',
    sv_seed:'Semilla del mundo', sv_level_name:'Nombre del mundo', sv_level_type:'Tipo de mundo',
    sv_idle_timeout:'Timeout de jugador', sv_max_tick_time:'Tiempo max tick', sv_op_level:'Nivel OP',
    sv_compression:'Compresión de red', sv_broadcast_range:'Rango de difusión', sv_rate_limit:'Límite de velocidad',
    sv_type_vanilla:'Minecraft estándar', sv_type_paper:'Optimizado + Plugins',
    sv_type_spigot:'Plugins + Rendimiento', sv_type_purpur:'Fork Paper + Opciones extra',
    sv_type_fabric:'Servidor Mod Loader', sv_type_quilt:'Fork Fabric Mod Loader',
    sv_type_forge:'Mod Loader clásico', sv_type_neoforge:'Fork Forge para MC moderno',
    sv_type_modpack:'Servidor Modpack + Loader', update_later:'Más tarde',
  },
};

let currentLang='en';
function t(key){ return (LANGS[currentLang]||LANGS.en)[key] || LANGS.en[key] || key; }

function applyLanguage(lang){
  currentLang=lang;
  // Update all elements with data-i18n attribute
  document.querySelectorAll('[data-i18n]').forEach(el=>{
    const key=el.dataset.i18n;
    let val=t(key);
    if(!val)return;
    // Tab buttons: show at most 2 words (the full name stays in the title tooltip)
    if(el.classList.contains('tb-btn') && el.id!=='settings-fab'){
      const full=t(key);
      const words=full.trim().split(/\s+/).filter(Boolean);
      val=words.length>2?words.slice(0,2).join(' ')+'â€¦':full;
      el.title=full;
    }
    // Preserve child elements (like canvas inside tb-btn)
    if(el.children.length>0){
      const children=[...el.children];
      el.innerHTML=val;
      children.forEach(c=>el.prepend(c));
    } else {
      el.innerHTML=val;
    }
  });
  // Update placeholder attributes
  document.querySelectorAll('[data-i18n-ph]').forEach(el=>{
    const key=el.dataset.i18nPh;
    const val=t(key);
    if(val) el.placeholder=val;
  });
  // Update title attributes
  document.querySelectorAll('[data-i18n-title]').forEach(el=>{
    const key=el.dataset.i18nTitle;
    const val=t(key);
    if(val) el.title=val;
  });
  // Update aria-label attributes
  document.querySelectorAll('[data-i18n-aria]').forEach(el=>{
    const key=el.dataset.i18nAria;
    const val=t(key);
    if(val) el.setAttribute('aria-label', val);
  });
  // Re-apply active button styling after text change
  applyAccent(currentAccentIdx);
  // Re-render dynamic content (friends list statuses/labels)
  if(typeof renderFriendList==='function') renderFriendList();
  // Rebuild settings side-nav labels after translation
  buildSettingsNav();
  if(typeof syncOwnerTab==='function') syncOwnerTab();
}

// â”€â”€ Settings left-side tab navigation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Builds the tab list from the settings sections; clicking scrolls the
// matching section into view on the right. Scroll-spy keeps the active tab.
function buildSettingsNav(){
  const nav=document.getElementById('settings-nav');
  const body=document.querySelector('#settings-page .settings-body');
  if(!nav||!body) return;
  const current=nav.querySelector('button.active')?.dataset.group||'';
  nav.innerHTML='';

  // Jede Gruppe ist ein eigener Tab - es wird nicht durch alle gescrollt
  body.querySelectorAll('.settings-group').forEach(grp=>{
    const h2=grp.querySelector('.settings-group__title');
    if(!h2) return;
    const btn=document.createElement('button');
    btn.type='button';
    btn.dataset.group=grp.id;
    const label=h2.textContent.trim();
    btn.textContent=label;
    btn.title=label;
    btn.addEventListener('click',()=>showSettingsGroup(grp.id));
    nav.appendChild(btn);
  });
  showSettingsGroup(current||(body.querySelector('.settings-group')||{}).id);
}

// Zeigt genau eine Gruppe, blendet die anderen aus
function showSettingsGroup(id){
  const groups=[...document.querySelectorAll('#settings-page .settings-group')];
  if(!groups.length) return;
  let target=groups.find(g=>g.id===id)||groups[0];
  groups.forEach(g=>{ g.hidden=(g!==target); });
  const nav=document.getElementById('settings-nav');
  if(nav) [...nav.children].forEach(b=>b.classList.toggle('active',b.dataset.group===target.id));
  const body=document.querySelector('#settings-page .settings-body');
  if(body) body.scrollTop=0;
}
// (kein Scroll-Spy mehr: die Einstellungen sind Tabs, kein durchscrollendes Fenster)

function saveSettings(){ ipcRenderer.send('save-settings',settings); }

// ────────────────────────────────────────
// SCAN
// ────────────────────────────────────────
// Auto-update tokens when refreshed during launch
ipcRenderer.on('token-refreshed',(_,{uuid, accessToken, refreshToken, clientToken})=>{
  const acc = accounts.find(a=>a.uuid===uuid||a.uuid===uuid.replace(/-/g,''));
  if(acc){
    acc.accessToken=accessToken;
    if(refreshToken) acc.refreshToken=refreshToken;
    if(clientToken) acc.clientToken=clientToken;
    ipcRenderer.send('save-accounts', accounts);
  }
});

// Main process auto-scans Java after window loads and sends result here
ipcRenderer.on('java-scan-result',(_,javas)=>{
  populateJava(javas);
  document.getElementById('status').textContent = javas.length ? 'Ready.' : 'No Java found — go to Settings → Rescan Java.';
});

function populateJava(javas){
  const sel=document.getElementById('javaSelect'); sel.innerHTML='';
  if(!javas||!javas.length){
    sel.innerHTML='<option value="">No Java found</option>';
    document.getElementById('status').textContent='No Java found. Install Java and restart the launcher.';
    return;
  }
  const sorted=[...javas].sort((a,b)=>{ const va=parseInt(a.version)||0,vb=parseInt(b.version)||0; return Math.abs(vb-21)-Math.abs(va-21); });
  sorted.forEach(j=>{ const o=document.createElement('option'); o.value=j.path; o.textContent=`Java ${j.version}`; sel.appendChild(o); });
  settings.javaPath=sorted[0].path; saveSettings();
}
async function loadJava(){ try{ populateJava(await ipcRenderer.invoke('get-java-versions')); }catch{} }
async function loadVersions(){
  try {
    mcVersionList=await ipcRenderer.invoke('get-versions');
    const ps=document.getElementById('profile-version-select');
    ps.innerHTML='<option value="">— Latest Release —</option>';

    const releases  = mcVersionList.filter(v=>v.type==='release');
    const snapshots = mcVersionList.filter(v=>v.type==='snapshot');
    const others    = mcVersionList.filter(v=>v.type!=='release'&&v.type!=='snapshot');

    if(releases.length){
      const grp=document.createElement('optgroup'); grp.label='Releases';
      releases.forEach(v=>{ const o=document.createElement('option'); o.value=v.id; o.textContent=v.id; grp.appendChild(o); });
      ps.appendChild(grp);
    }
    if(snapshots.length){
      const grp=document.createElement('optgroup'); grp.label='Snapshots';
      snapshots.forEach(v=>{ const o=document.createElement('option'); o.value=v.id; o.textContent=v.id; grp.appendChild(o); });
      ps.appendChild(grp);
    }
    if(others.length){
      const grp=document.createElement('optgroup'); grp.label='Other';
      others.forEach(v=>{ const o=document.createElement('option'); o.value=v.id; o.textContent=`${v.id} (${v.type})`; grp.appendChild(o); });
      ps.appendChild(grp);
    }
    // jar version select removed
  } catch(e){ document.getElementById('status').textContent='Version load failed: '+e.message; }
}

// ────────────────────────────────────────
// LAUNCH
// ────────────────────────────────────────
let currentInstanceId=null;

// Shader → recommended mod mapping
const SHADER_MODS = {
  'iris': { name:'Iris Shaders', modrinthId:'YL57xq9U', source:'Modrinth' },
  'optifine': { name:'OptiFine', modrinthId:null, source:'External' },
  'sodium': { name:'Sodium', modrinthId:'AANobbMI', source:'Modrinth' },
};
const SHADER_PACK_SUGGESTIONS = {
  // shader pack name keywords → mod to install
  'complementary': 'iris', 'bsl': 'iris', 'sildurs': 'iris', 'seus': 'iris',
  'rethinking': 'iris', 'photon': 'iris', 'bliss': 'iris', 'chocapic': 'iris',
  'optifine': 'optifine',
};

document.getElementById('launch-btn').addEventListener('click',async()=>{
  try{
    const _acc=getSelectedAccount();
    if(_acc && typeof launchBlockedByBan==='function' && launchBlockedByBan()){ applyBanState(); return; }
  }catch(err){}
  const pid=document.getElementById('profileSelect').value;
  const profile=profiles.find(p=>p.id===pid)||profiles[0];
  let version = profile?.mcVersion || '';
  const modLoader=profile?.modLoader||'fabric';
  const isBedrock=modLoader==='bedrock';
  if (!isBedrock) {
    if (!version || version === '') version = mcVersionList.find(v=>v.type==='release')?.id || '';
    else if (version === '__latest_snapshot__') version = mcVersionList.find(v=>v.type==='snapshot')?.id || mcVersionList[0]?.id || '';
  }
  const javaPath=document.getElementById('javaSelect').value;
  const ram=document.getElementById('ramSlider').value;
  const ramUnit=settings.ramUnit||'gb';

  if(!isBedrock){ if(!version){ document.getElementById('status').textContent='No version selected.'; return; } }
  const acc=getSelectedAccount();
  if(!isBedrock){ if(!acc||(!acc.accessToken&&acc.type!=='Microsoft')){ document.getElementById('status').textContent='Please log in with a Microsoft account first.'; return; } }

  // Auto-add shader mod to PROFILE mods (not client mods)
  if(profile?.shaderPacks?.length && modLoader!=='vanilla' && !isBedrock){
    const profileIdx = profiles.findIndex(p=>p.id===pid);
    if (profileIdx >= 0) {
      let profileModsChanged = false;
      for(const shader of profile.shaderPacks){
        const key=Object.keys(SHADER_PACK_SUGGESTIONS).find(k=>shader.toLowerCase().includes(k));
        if(key){
          const modDef=SHADER_MODS[SHADER_PACK_SUGGESTIONS[key]];
          if(modDef&&modDef.modrinthId&&!profiles[profileIdx].mods?.some(m=>m.modrinthId===modDef.modrinthId)){
            if (!profiles[profileIdx].mods) profiles[profileIdx].mods = [];
            profiles[profileIdx].mods.push({name:modDef.name,version:'latest',mcVersion:version,source:modDef.source,iconUrl:'',modrinthId:modDef.modrinthId,downloadAllVersions:false,disabled:false,autoInstalled:true});
            profileModsChanged = true;
          }
        }
      }
      if (profileModsChanged) ipcRenderer.send('save-profiles', profiles);
    }
  }

  const lpWrap=document.getElementById('lp-wrap'), lpFill=document.getElementById('lp-fill'), lpLabel=document.getElementById('lp-label');
  lpWrap.classList.add('vis'); lpFill.style.width='1%'; lpLabel.textContent='Starting...';
  updateStopButtons();
  if(!isBedrock && !launchedVersions.includes(version)){
    launchedVersions.push(version); ipcRenderer.send('save-launched-versions',launchedVersions);
    autoDownloadForVersion(version);
  }

  // Profil wurde benutzt -> wandert in der Liste nach oben
  touchProfile(pid);
  ipcRenderer.send('launch-minecraft',{
    version, javaPath, ram, ramUnit, modLoader,
    profileId: pid,
    profileName: profile?.name||'',
    clientMods: installedMods,
    clientResourcePacks: clientResourcePacks,
    profileResourcePacks: profile?.resourcePacks||[],
    useClientMods: profile?.useClientMods !== false,
    useClientRPs:  profile?.useClientRPs  !== false,
    useCruxClientMod: profile?.useCruxMod === true,
    profileMods: profile?.mods||[],
    mrpackMods: profile?.mrpackMods||[],
    mrpackRPs: profile?.mrpackRPs||[],
    accessToken: acc?.accessToken||null,
    accountType: acc?.type||null,
    uuid: acc?.uuid||null,
    playerName: acc?.name||'Player',
    refreshToken: acc?.refreshToken||null,
    clientToken: acc?.clientToken||null,
    useOriginalLauncher: settings.useOriginalLauncher||false,
    renderApi: profile?.renderApi||'opengl',
    profileLoaderVersion: profile?.loaderVersion||null,
    profileRamMB: profile?.ramMB||null,
    serverAddress: pendingLaunchServer?.address||null,
    serverPort: pendingLaunchServer?.port||null,
    serverName: pendingLaunchServer?.name||null,
    worldFolder: pendingLaunchWorld||null
  });
  pendingLaunchServer=null;
  pendingLaunchWorld=null;
});

// No Java found — auto-scan
ipcRenderer.on('no-java-found',(_,neededVersion)=>{
  document.getElementById('status').textContent=`Java ${neededVersion} required. Scanning for Java...`;
  updateStopButtons();
  enableLaunchBtn();
  setTimeout(async()=>{
    await loadJava();
    if(!document.getElementById('javaSelect').value){
      document.getElementById('status').textContent=`No Java found. Download Java ${neededVersion} from adoptium.net`;
    }
  }, 300);
});

// No account found
ipcRenderer.on('no-account-found',()=>{
  document.getElementById('status').textContent='No valid account. Please log in.';
  updateStopButtons();
  enableLaunchBtn();
});

const _stoppedInstances = new Set();
document.getElementById('stop-btn').addEventListener('click',()=>{
  const sel = document.getElementById('stop-instance-select');
  const toStop = sel.value || selectedInstanceId || currentInstanceId;
  if(toStop && toStop !== ''){
    _stoppedInstances.add(toStop);
    if(instances[toStop]) instances[toStop].status='closed';
    if(currentInstanceId===toStop) currentInstanceId=null;
    const lpWrap=document.getElementById('lp-wrap'); if(lpWrap)lpWrap.classList.remove('vis');
    const lpWrapL=document.getElementById('lp-wrap-logs'); if(lpWrapL)lpWrapL.classList.remove('vis');
    updateStopButtons(); updateRunningBadge(); renderInstanceList();
    ipcRenderer.send('stop-minecraft', toStop);
  }
});
document.getElementById('stop-all-btn').addEventListener('click',()=>{
  const running = Object.values(instances).filter(i=>i.status==='running');
  running.forEach(inst => {
    _stoppedInstances.add(inst.id);
    inst.status='closed';
    ipcRenderer.send('stop-minecraft', inst.id);
  });
  currentInstanceId=null;
  const lpWrap=document.getElementById('lp-wrap'); if(lpWrap)lpWrap.classList.remove('vis');
  const lpWrapL=document.getElementById('lp-wrap-logs'); if(lpWrapL)lpWrapL.classList.remove('vis');
  updateStopButtons(); updateRunningBadge(); renderInstanceList();
});

ipcRenderer.on('launch-status',(_,s)=>{ document.getElementById('status').textContent=s; });
ipcRenderer.on('launch-error',(_,msg)=>{
  enableLaunchBtn();
  document.getElementById('status').textContent='Error: '+msg;
});
let _lpLastUpdate=0,_lpPending=null;
function _applyLaunchProgress(d){
  if(d && d.instanceId && _stoppedInstances.has(d.instanceId)) return;
  const lpWrap=document.getElementById('lp-wrap'),lpFill=document.getElementById('lp-fill'),lpLabel=document.getElementById('lp-label');
  const lpWrapL=document.getElementById('lp-wrap-logs'),lpFillL=document.getElementById('lp-fill-logs'),lpLabelL=document.getElementById('lp-label-logs');
  lpWrap.classList.add('vis'); lpFill.style.width=(d.percent||0)+'%'; lpLabel.textContent=d.message||'';
  if(lpWrapL){ lpWrapL.classList.add('vis'); lpFillL.style.width=(d.percent||0)+'%'; lpLabelL.textContent=d.message||''; }
}
ipcRenderer.on('launch-progress',(_,d)=>{
  const lpWrap=document.getElementById('lp-wrap'),lpWrapL=document.getElementById('lp-wrap-logs');
  if(d.done){
    _lpPending=null;
    setTimeout(()=>{lpWrap.classList.remove('vis'); if(lpWrapL)lpWrapL.classList.remove('vis');},2000);
    return;
  }
  _lpPending=d;
  const now=Date.now();
  if(now-_lpLastUpdate>=500){ _lpLastUpdate=now; _applyLaunchProgress(d); }
  else{ setTimeout(()=>{if(_lpPending){_lpLastUpdate=Date.now();_applyLaunchProgress(_lpPending);_lpPending=null;}},500-(now-_lpLastUpdate)); }
});
// Switch to logs tab when MC actually starts
ipcRenderer.on('mc-launched',(_,instanceId)=>{
  if(_stoppedInstances.has(instanceId)) return;
  if(settings.openLogsAfterLaunch) showPage('logs-page');
});

// ── RECENT HISTORY HELPERS ──
function recentEntryKey(r){
  if(r.type==='server') return 'server|'+(r.serverAddress||r.serverName||'')+'|'+(r.serverPort||25565);
  // Welten werden ueber ihren Namen entprecht, nicht ueber das Profil
  if(r.type==='world') return 'world|'+(r.worldName||r.worldId||r.profileId||r.profileName||'');
  return 'instance|'+(r.profileId||r.profileName||'');
}
// Add to recent history without duplicates; keeps max 6 entries per category
// (when the 7th of a category is added, the oldest one of that category is removed).
function addRecentEntry(entry){
  const key=recentEntryKey(entry);
  recentHistory=recentHistory.filter(r=>recentEntryKey(r)!==key);
  recentHistory.unshift(entry);
  const typeCount={};
  recentHistory=recentHistory.filter(r=>{ typeCount[r.type]=(typeCount[r.type]||0)+1; return typeCount[r.type]<=6; });
  if(recentHistory.length>18) recentHistory=recentHistory.slice(0,18);
  settings.recentHistory=recentHistory; saveSettings();
}

ipcRenderer.on('instance-started',(_,inst)=>{
  instances[inst.id]={...inst, logs:[], status:'running'};
  currentInstanceId=inst.id;
  selectedInstanceId=inst.id;
  updateStopButtons();
  renderInstanceList();
  refreshLogSelect();
  updateRunningBadge();
  const sel=document.getElementById('log-instance-select');
  if(sel) sel.value=inst.id;
  document.getElementById('logs-container').innerHTML='';
  if(settings.openLogsAfterLaunch) showPage('logs-page');
  if(settings.closeLauncherWhilePlaying) ipcRenderer.send('close-launcher');
  const p=profiles.find(x=>x.id===inst.profileId);
  const entry={ profileId:inst.profileId, profileName:inst.profileName||p?.name||'World', version:inst.version, modLoader:p?.modLoader||'', time:Date.now() };
  // Beim Start wird NIEMALS ein Server-Eintrag angelegt - auch nicht wenn ein Server
  // im Profil hinterlegt ist. Ein Server landet erst in Recent, wenn in-game wirklich
  // einem Server beigetreten wird (Log-Erkennung unten in 'instance-log').
  // Ohne echte Welt ist ein Start auch keine "World", sondern ein Profil-Start.
  entry.type='instance';
  if(!entry.profileName) entry.profileName=p?.name||'Minecraft';
  addRecentEntry(entry);
  reportPresence();
});
ipcRenderer.on('instance-log',(_,{instanceId,line})=>{
  if(instanceId === '_mesa'){ appendLogLine('[MESA] ' + line); return; }
  if(!instances[instanceId])return;
  if(!instances[instanceId].logs)instances[instanceId].logs=[];
  instances[instanceId].logs.push(line);
  if(selectedInstanceId===instanceId){ appendLogLine(line); }
  // Detect server connection from MC logs
  if(!instances[instanceId]._serverDetected){
    const low=line.toLowerCase();
    // Patterns: "Connecting to server, host:port" / "Connecting to host,port" / "Server IP: host"
    let match=null;
    if((match=line.match(/Connecting to\s+(?:server,?\s*)?([^\s:,]+)[,:](\d+)/i))){
      match={host:match[1],port:parseInt(match[2])};
    } else if((match=line.match(/Server IP:\s*([^\s]+)/i))){
      match={host:match[1],port:25565};
    }
    if(match && match.host){
      instances[instanceId]._serverDetected=true;
      const inst=instances[instanceId];
      const srvName=match.host;
      // Add to recent history as server entry
      addRecentEntry({
        type:'server',
        serverName:srvName,
        serverAddress:match.host,
        serverPort:match.port,
        profileId:inst.profileId||null,
        profileName:inst.profileName||'',
        version:inst.version||'',
        modLoader:inst.modLoader||'',
        instanceId:instanceId,
        time:Date.now()
      });
    }
  }
});
ipcRenderer.on('instance-closed',(_,{instanceId,code})=>{
  if(instances[instanceId]){instances[instanceId].status=code===0?'closed':'crashed';}
  if(currentInstanceId===instanceId){ currentInstanceId=null; }
  updateStopButtons();
  enableLaunchBtn();
  updateRunningBadge();
  renderInstanceList();
  refreshLogSelect();
  if(settings.closeLauncherWhilePlaying) ipcRenderer.send('show-launcher');
  reportPresence();
});
ipcRenderer.on('instance-crashed',(_,{instanceId})=>{
  if(instances[instanceId])instances[instanceId].status='crashed';
  updateStopButtons();
  updateRunningBadge();
  renderInstanceList();
  refreshLogSelect();
});
ipcRenderer.on('mods-updated',(_, modsUpdated)=>{
  for(const u of modsUpdated){
    for(const mod of installedMods){
      if(mod.modrinthId===u.modrinthId){ mod.version=u.version; mod.downloadUrl=u.downloadUrl; }
    }
  }
  saveMods(); renderModList();
});
async function autoDownloadForVersion(mcVersion){
  for(const mod of installedMods){
    if(!mod.downloadAllVersions||mod.disabled||!mod.modrinthId)continue;
    if(installedMods.some(m=>m.modrinthId===mod.modrinthId&&m.mcVersion===mcVersion))continue;
    try{
      const vd=await(await fetch(`https://api.modrinth.com/v2/project/${mod.modrinthId}/version`)).json();
      if(vd.some(v=>v.game_versions.includes(mcVersion))){
        installedMods.push({...mod,mcVersion,autoInstalled:true}); saveMods(); renderModList();
      }
    }catch{}
  }
}

// ────────────────────────────────────────
// INSTANCES & LOGS
// ────────────────────────────────────────
function updateRunningBadge(){
  const running = Object.values(instances).filter(i=>i.status==='running').length;
  const badge = document.getElementById('running-badge');
  if(badge){ if(running>0){badge.textContent=running;badge.style.display='inline';}else{badge.style.display='none';} }
  updateStopButtons();
}

function renderInstanceList(){
  // Nur noch die Auswahlliste im Logs-Tab — die Instanz-Karten wurden entfernt.
  refreshLogSelect();
}

function refreshLogSelect(){
  const sel=document.getElementById('log-instance-select');
  sel.innerHTML = '<option value="">— Select instance —</option>';
  const list = Object.values(instances);
  list.forEach((inst, idx)=>{
    const o=document.createElement('option');
    o.value=inst.id;
    const profileName = inst.profileName ? ` · ${inst.profileName}` : '';
    const status = inst.status==='running' ? ' ▶' : inst.status==='crashed' ? ' ⍗' : ' ■';
    o.textContent=`#${idx+1} ${inst.version}${profileName} (${new Date(inst.startTime).toLocaleTimeString()})${status}`;
    if(inst.id===selectedInstanceId) o.selected=true;
    sel.appendChild(o);
  });
}

document.getElementById('log-instance-select').addEventListener('change',e=>{
  selectedInstanceId=e.target.value||null;
  if(selectedInstanceId) renderLogsForInstance(selectedInstanceId);
  else document.getElementById('logs-container').innerHTML='';
  updateStopButtons();
});

function renderLogsForInstance(instanceId){
  const c=document.getElementById('logs-container'); c.innerHTML='';
  const inst=instances[instanceId]; if(!inst)return;
  (inst.logs||[]).forEach(l=>appendLogLine(l));
  if(autoScrollLogs) c.scrollTop=c.scrollHeight;
}

function appendLogLine(line){
  const c=document.getElementById('logs-container');
  const d=document.createElement('div');
  const l=line.toLowerCase();
  d.className='log-line'+(l.includes('error')||l.includes('exception')||l.includes('crash')?' err':l.includes('warn')?' warn':l.includes('info')||l.includes('[main/')?' info':'');
  d.textContent=line;
  c.appendChild(d);
  if(autoScrollLogs)c.scrollTop=c.scrollHeight;
  else if(c.scrollTop+c.clientHeight>c.scrollHeight-80)c.scrollTop=c.scrollHeight;
}

document.getElementById('clear-logs-btn').addEventListener('click',()=>{ document.getElementById('logs-container').innerHTML=''; });

document.getElementById('autoscroll-btn').addEventListener('click',()=>{
  autoScrollLogs = !autoScrollLogs;
  const btn = document.getElementById('autoscroll-btn');
  if(autoScrollLogs){
    btn.style.borderColor = '#7ec8e344';
    btn.style.color = '#7ec8e3';
    btn.textContent = '📒 Auto-scroll';
    // Scroll to bottom immediately
    const c = document.getElementById('logs-container');
    c.scrollTop = c.scrollHeight;
  } else {
    btn.style.borderColor = '#55555544';
    btn.style.color = '#555';
    btn.textContent = '📒 Auto-scroll OFF';
  }
});

// ────────────────────────────────────────
// PROFILES
// ────────────────────────────────────────
// ── Profil-Tab: Karten-Grid ────────────────────────────────────────────
// Jedes Profil ist eine eigene Karte: Avatar-Kachel, Badges, Meta-Chips
// und Aktionen. Optik komplett in styles.css (.profile-card).
const PROFILE_LOADERS = ['vanilla','fabric','quilt','forge','neoforge','bedrock'];
function profileLoaderKey(loader){
  const l = String(loader||'').toLowerCase();
  return PROFILE_LOADERS.includes(l) ? l : 'vanilla';
}
function profileLoaderGlyph(loader){
  return { vanilla:'V', fabric:'F', quilt:'Q', forge:'Fo', neoforge:'N', bedrock:'B' }[profileLoaderKey(loader)] || 'V';
}
function profileLoaderIcon(loader){
  const l=profileLoaderKey(loader);
  const colors={ vanilla:'#9e9e9e', fabric:'#6666ff', quilt:'#ff66cc', forge:'#f16422', neoforge:'#ff8800', bedrock:'#4fc3f7' };
  const sym={ vanilla:'V', fabric:'F', quilt:'Q', forge:'Fo', neoforge:'N', bedrock:'B' }[l]||'V';
  const svg=`<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 64 64'>
    <rect width='64' height='64' rx='16' fill='${colors[l]||colors.vanilla}'/>
    <text x='32' y='40' font-size='34' text-anchor='middle' alignment-baseline='middle' fill='#fff' font-family='Arial, sans-serif' font-weight='bold'>${sym}</text>
  </svg>`;
  return 'data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(svg)));
}
// ── Reihenfolge: neu angelegte und zuletzt benutzte Profile oben ────────
function sortedProfiles(){
  // Sort ist stabil: Profile ohne Zeitstempel behalten ihre Reihenfolge.
  return profiles.slice().sort((a,b)=>(b.lastUsed||0)-(a.lastUsed||0));
}
function touchProfile(id){
  const p = profiles.find(x=>x.id===id);
  if(!p) return;
  p.lastUsed = Date.now();
  ipcRenderer.send('save-profiles', profiles);
  renderProfileList();
  renderLaunchRail();
}
// Migration: Profile ohne lastUsed bekommen absteigende Werte, damit die
// bisherige Reihenfolge erhalten bleibt und neue Profile nach oben kommen.
function migrateProfileOrder(){
  const n = profiles.length;
  let changed = false;
  profiles.forEach((p,i)=>{ if(typeof p.lastUsed!=='number'){ p.lastUsed = n-i; changed = true; } });
  if(changed) ipcRenderer.send('save-profiles', profiles);
}
function renderProfileList(){
  const el=document.getElementById('profile-list'); el.innerHTML='';
  if(!profiles.length){ el.innerHTML='<div class="mod-list-empty">'+escHtml(t('no_profiles'))+'</div>'; return; }
  sortedProfiles().forEach(p=>{
    const loader=profileLoaderKey(p.modLoader);
    const isActive=p.id===settings.selectedProfile;
    const modCount=(p.mods||[]).length;
    const group=(p.group||'default').trim()||'default';
    const card=document.createElement('article');
    card.className='profile-card'+(isActive?' is-active':'');
    card.tabIndex=0;
    const hasCustomIcon = p.customIcon && String(p.customIcon).startsWith('data:');
    card.innerHTML=`
      <div class="profile-card__head">
        ${hasCustomIcon ? `<img class="profile-card__avatar profile-card__avatar--custom" src="${escHtml(p.customIcon)}" alt="icon">` : `<img class="profile-card__avatar profile-card__avatar--loader" src="${profileLoaderIcon(loader)}" alt="icon">`}
        <div class="profile-card__top">
          <h3 class="profile-card__name">${escHtml(p.name||'Profile')}</h3>
          ${isActive?'<span class="profile-badge profile-badge--active">'+escHtml(t('profile_active'))+'</span>':''}
          ${p.isModpack?'<span class="profile-badge profile-badge--modpack">Modpack</span>':''}
          ${p.isNrcImported?'<span class="profile-badge profile-badge--nrc">NRC</span>':''}
        </div>
        <div class="profile-card__actions">
          <button type="button" class="btn btn-sm profile-card__icon-btn profile-folder-btn" title="Profil-Ordner öffnen" aria-label="Profil-Ordner öffnen">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
          </button>
          <button type="button" class="btn btn-sm profile-card__icon-btn profile-share-btn" title="${escHtml(t('btn_share'))}" aria-label="${escHtml(t('btn_share'))}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>
          </button>
          <button type="button" class="btn btn-sm profile-card__icon-btn profile-edit-btn" title="${escHtml(t('edit'))}" aria-label="${escHtml(t('edit'))}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
        </div>
      </div>
      <div class="profile-card__meta">
        <span class="profile-chip profile-chip--ver">${escHtml(p.mcVersion||t('profile_latest'))}</span>
        <span class="profile-chip profile-chip--${loader}">${escHtml(loader)}</span>
        <span class="profile-chip">${modCount} ${escHtml(modCount===1?t('profile_mod_one'):t('profile_mods'))}</span>
        ${group!=='default'?'<span class="profile-chip profile-chip--group profile-chip--group-custom">'+escHtml(t('profile_group'))+': '+escHtml(group)+'</span>':''}
      </div>`;
    const openProfile=()=>{ settings.selectedProfile=p.id; saveSettings(); openProfileModal(p.id); renderProfileList(); updateLaunchProfileSelect(); syncModFilterToProfile(); };
    card.addEventListener('click',e=>{ if(e.target.closest('button'))return; settings.selectedProfile=p.id; saveSettings(); renderProfileList(); updateLaunchProfileSelect(); syncModFilterToProfile(); });
    card.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); settings.selectedProfile=p.id; saveSettings(); renderProfileList(); updateLaunchProfileSelect(); syncModFilterToProfile(); } });
    card.querySelector('.profile-edit-btn').addEventListener('click',openProfile);
    card.querySelector('.profile-share-btn').addEventListener('click',()=>{shareProfile(p.id);});
    card.querySelector('.profile-folder-btn').addEventListener('click',async()=>{
      const res = await ipcRenderer.invoke('open-profile-folder', p.id);
      if(!res.ok) alert('Ordner konnte nicht geöffnet werden: '+(res.error||'Unbekannter Fehler'));
    });
    el.appendChild(card);
  });
  renderLaunchRail();
}

function updateLaunchProfileSelect(){
  const sel=document.getElementById('profileSelect'); sel.innerHTML='';
  sortedProfiles().forEach(p=>{ const o=document.createElement('option'); o.value=p.id; o.textContent=p.name; if(p.id===settings.selectedProfile)o.selected=true; sel.appendChild(o); });
  updateVersionDisplay();
}

document.getElementById('profileSelect').addEventListener('change',()=>{ updateVersionDisplay(); const p=profiles.find(x=>x.id===document.getElementById('profileSelect').value); if(p){ settings.selectedProfile=p.id; saveSettings(); renderProfileList(); syncModFilterToProfile(); }});
function updateVersionDisplay(){
  const p=profiles.find(x=>x.id===document.getElementById('profileSelect').value);
  document.getElementById('profile-version-display').textContent=p?(p.mcVersion||'Latest'):'';
  document.getElementById('skin-version-display').textContent=p?(p.mcVersion||'Latest'):'-';
}

// ── Rail: Profile-Schnellstart ─────────────────────────────────────
// Moderne Zeilen: Loader-Avatar, Name, Version/Mods rechts.
function renderRailProfiles(){
  const profBox = document.getElementById('rail-profile-list');
  if (!profBox) return;
  profBox.innerHTML = '';
  if (!profiles.length){
    const empty = document.createElement('div');
    empty.className = 'rail-empty';
    empty.textContent = t('no_profiles');
    profBox.appendChild(empty);
    return;
  }
  sortedProfiles().slice(0, 6).forEach(p => {
    const loader = profileLoaderKey(p.modLoader);
    const isActive = p.id === settings.selectedProfile;
    const modCount = (p.mods || []).length;
    const hasCustomIcon = p.customIcon && String(p.customIcon).startsWith('data:');
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'rail-profile' + (isActive ? ' is-active' : '');
    item.title = p.name || '';
    item.innerHTML = `
      ${hasCustomIcon ? `<img class="rail-profile__avatar rail-profile__avatar--custom" src="${escHtml(p.customIcon)}" alt="icon">` : `<img class="rail-profile__avatar rail-profile__avatar--loader" src="${profileLoaderIcon(loader)}" alt="icon">`}
      <span class="rail-profile__name">${escHtml(p.name||'Profile')}</span>
      <span class="rail-profile__meta">${escHtml(p.mcVersion||t('profile_latest'))}${modCount?' · '+modCount:''}</span>`;
    item.addEventListener('click', () => {
      settings.selectedProfile = p.id;
      saveSettings();
      const sel = document.getElementById('profileSelect');
      if (sel) sel.value = p.id;
      updateVersionDisplay();
      renderLaunchRail();
    });
    profBox.appendChild(item);
  });
}

// ── Launch-Rail: Konto, Profile und laufende Instanzen ─────────────────
// Fuellt die rechte Spalte der Startseite, damit dort kein leerer Raum bleibt.
function renderLaunchRail(){
  // --- Konto: alle Accounts zum Wechseln + Hinzufuegen ---
  const accBox = document.getElementById('rail-account-body');
  if (accBox){
    accBox.innerHTML = '';
    if (!accounts.length){
      const empty = document.createElement('div');
      empty.className = 'rail-empty';
      empty.textContent = t('no_accounts');
      accBox.appendChild(empty);
    }
    accounts.forEach(acc => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'rail-account' + (acc.id === settings.selectedAccount ? ' is-active' : '');
      const cv = document.createElement('canvas');
      cv.className = 'account-head-sm';
      cv.width = 32; cv.height = 32;
      const meta = document.createElement('div');
      meta.className = 'rail-account__meta';
      const nm = document.createElement('div');
      nm.className = 'rail-account__name';
      nm.textContent = acc.name || 'Microsoft';
      const ty = document.createElement('div');
      ty.className = 'rail-account__type';
      ty.textContent = acc.type || 'Account';
      meta.appendChild(nm); meta.appendChild(ty);
      row.appendChild(cv); row.appendChild(meta);
      row.addEventListener('click', () => {
        if (acc.id === settings.selectedAccount) return;
        settings.selectedAccount = acc.id;
        saveSettings();
        updateAccountTabHead();
        loadSkinCape();
        updateSkinDisplay();
        renderLaunchRail();
        renderAccountList();
      });
      accBox.appendChild(row);
      if (acc.skinUrl){ try { drawHead2D(cv, acc.skinUrl, acc.uuid); } catch(e){} }
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'btn btn-sm btn-ms rail-add';
    add.textContent = t('add_ms');
    add.addEventListener('click', () => loginMicrosoft(add));
    accBox.appendChild(add);
  }

  // --- Profile (Schnellstart) ---
  renderRailProfiles();

  // --- Laufende Instanzen ---
  const instCard = document.getElementById('rail-instances');
  const instBox = document.getElementById('rail-instance-list');
  if (instCard && instBox){
    const running = Object.values(instances).filter(i => i.status === 'running');
    instCard.hidden = running.length === 0;
    instBox.innerHTML = '';
    running.forEach(inst => {
      const row = document.createElement('div');
      row.className = 'rail-item rail-item--running';
      const nm = document.createElement('span');
      nm.className = 'rail-item__name';
      nm.textContent = inst.version + (inst.profileName ? ' · ' + inst.profileName : '');
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'btn btn-sm rail-item__stop';
      stop.textContent = '■';
      stop.title = 'Stop';
      stop.addEventListener('click', () => ipcRenderer.send('stop-minecraft', inst.id));
      row.appendChild(nm); row.appendChild(stop);
      instBox.appendChild(row);
    });
  }
}

document.getElementById('rail-account-btn')?.addEventListener('click', () => showPage('account-page'));

// Skin-Card aus-/einklappen
document.getElementById('rail-skin-toggle')?.addEventListener('click', () => {
  const body = document.getElementById('rail-skin-body');
  const btn = document.getElementById('rail-skin-toggle');
  if (!body) return;
  const open = body.hasAttribute('hidden');
  if (open) body.removeAttribute('hidden'); else body.setAttribute('hidden','');
  btn.setAttribute('aria-expanded', String(open));
  btn.classList.toggle('is-open', open);
});
document.getElementById('rail-profiles-btn')?.addEventListener('click', () => showPage('profiles-page'));


document.getElementById('new-profile-btn').addEventListener('click',()=>{
  const latestRelease=mcVersionList.find(v=>v.type==='release')?.id||'';
  const np={id:'p_'+Date.now(),name:'New Profile',group:'default',mcVersion:latestRelease,modLoader:'fabric',mods:[],datapacks:[],resourcePacks:[],shaderPacks:[],lastUsed:Date.now()};
  profiles.push(np); ipcRenderer.send('save-profiles',profiles); renderProfileList(); updateLaunchProfileSelect(); openProfileModal(np.id);
});

function updateModLoaderVisibility(){
  const loader=document.querySelector('input[name="modLoader"]:checked')?.value||'fabric';
  const modsSection=document.getElementById('profile-mods-section');
  if(modsSection) modsSection.style.opacity=loader==='vanilla'?'0.4':'1';
  if(modsSection) modsSection.style.pointerEvents=loader==='vanilla'?'none':'';
  // Bedrock mode: hide everything except Name, Version, Save, Share, Delete
  const profileModal=document.getElementById('profile-modal');
  if(!profileModal) return;
  const isBedrock=loader==='bedrock';
  const secBar=document.getElementById('profile-sec-bar');
  const secSections=document.querySelectorAll('.profile-section');
  const secRenderApi=document.getElementById('profile-render-api')?.closest('.form-row');
  const secGroupInput=document.getElementById('profile-group-input')?.closest('.form-row');
  const secImportSettings=document.getElementById('profile-import-settings-btn')?.closest('.form-row');
  const secClientMods=document.getElementById('profile-use-client-mods')?.closest('div');
  const secClientRPs=document.getElementById('profile-use-client-rps')?.closest('div');
  [secBar,...secSections].forEach(el=>{ if(el) el.style.display=isBedrock?'none':''; });
  [secRenderApi,secGroupInput,secImportSettings].forEach(el=>{ if(el) el.style.display=isBedrock?'none':''; });
  if(secClientMods) secClientMods.style.display=isBedrock?'none':'';
  if(secClientRPs) secClientRPs.style.display=isBedrock?'none':'';
  const offlineBtn=document.getElementById('download-offline-btn');
  if(offlineBtn) offlineBtn.style.display=isBedrock?'none':'';
  const saveBtn=document.getElementById('save-profile-btn');
  if(saveBtn) saveBtn.style.display=isBedrock?'':'none';

  // Vanilla hat keinen Mod-Loader: alles ausblenden, was ohne Loader nicht laeuft.
  // Mods + Shader Packs werden beim Start ohnehin uebersprungen (siehe Launch-Pfad),
  // Client-Mods/Crux-Client-Mod sind JARs und Render-API (Vulkan) braucht ebenfalls einen Loader.
  const isVanilla=loader==='vanilla';
  const rowOf=id=>document.getElementById(id)?.closest('label')?.parentElement||null;
  const hide=(el,off)=>{ if(el) el.style.display=off?'none':''; };
  document.querySelectorAll('#profile-sec-bar .profile-sec-btn').forEach(b=>{
    b.style.display=(isBedrock||(isVanilla&&(b.dataset.section==='mods'||b.dataset.section==='shaderPacks'))) ? 'none' : '';
  });
  hide(document.querySelector('#profile-split-right .pack-section[data-sub="shaderPacks"]'), isBedrock||isVanilla);
  // #profile-mods-section NICHT verstecken: Datapacks/Resource Packs liegen darin.
  // Die Mods-Liste blendet setProfileSection() ueber #profile-split-left ohnehin aus.
  hide(document.getElementById('profile-render-api')?.closest('.form-row'), isBedrock||isVanilla);
  hide(rowOf('profile-use-client-mods'), isBedrock||isVanilla);
  hide(rowOf('profile-use-crux-mod'), isBedrock||isVanilla);
  const active=document.querySelector('#profile-sec-bar .profile-sec-btn.active')?.dataset.section;
  if(!isBedrock&&isVanilla&&(active==='mods'||active==='shaderPacks')) setProfileSection('datapacks');
  refreshCruxModAvailability();
}

// Prüft, ob es für die im Profil gewählte MC-Version eine Crux-Mod gibt.
// Falls nicht: Schalter deaktivieren + ausschalten und das Profil speichern.
// Das passiert schon beim Öffnen/Bearbeiten des Profils — kein Start nötig.
async function refreshCruxModAvailability(){
  const cb=document.getElementById('profile-use-crux-mod');
  if(!cb) return;
  const hint=document.getElementById('profile-crux-mod-hint');
  const label=cb.closest('label');
  const loader=document.querySelector('input[name="modLoader"]:checked')?.value||'fabric';
  if(loader!=='fabric'&&loader!=='quilt'){
    if(cb.checked) cb.checked=false;
    cb.disabled=true;
    if(hint) hint.textContent='Nur für Fabric/Quilt verfügbar';
    if(label) label.setAttribute('title','Crux Client Mod funktioniert nur mit Fabric oder Quilt.');
    try{ saveProfileEdits(); }catch(err){}
    return;
  }

  // Konkrete MC-Version des Profils bestimmen (wie beim Start)
  const currentVersion=()=>{
    const sel=document.getElementById('profile-version-select');
    let v=sel?sel.value:'';
    if(!v) v=mcVersionList.find(x=>x.type==='release')?.id||'';
    else if(v==='__latest_snapshot__') v=mcVersionList.find(x=>x.type==='snapshot')?.id||'';
    return v;
  };
  const v=currentVersion();
  if(!v){ cb.disabled=false; if(hint) hint.textContent=''; return; }

  const profileId=editingProfileId;
  let res=null;
  try{ res=await ipcRenderer.invoke('crux-mod-available', v); }catch(err){}
  // Inzwischen anderes Profil/Fassung? Dann diesen (evtl. veralteten) Lauf verwerfen.
  if(profileId!==editingProfileId || currentVersion()!==v) return;
  if(!res||res.unknown){                               // Abfrage fehlgeschlagen → nicht anfassen
    cb.disabled=false;
    if(hint) hint.textContent='';
    if(label) label.removeAttribute('title');
    return;
  }

  if(res.available){
    cb.disabled=false;
    if(hint) hint.textContent='';
    if(label) label.removeAttribute('title');
  }else{
    if(cb.checked) cb.checked=false;
    cb.disabled=true;
    if(hint) hint.textContent='Keine Mod für '+v+' — deaktiviert';
    if(label) label.setAttribute('title','Für Minecraft '+v+' gibt es in der neuesten Crux-Client-Mod-Release keine passende JAR-Datei.');
    try{ saveProfileEdits(); }catch(err){}
  }
}

async function checkLoaderAvailability(mcVersion){
  const fabricBtn=document.getElementById('ml-fabric');
  const quiltBtn=document.getElementById('ml-quilt');
  const forgeBtn =document.getElementById('ml-forge');
  const neoBtn=document.getElementById('ml-neoforge');
  if(!mcVersion){ fabricBtn.disabled=false; quiltBtn.disabled=false; forgeBtn.disabled=false; neoBtn.disabled=false; return; }

  // Check Fabric
  try {
    const res=await fetch(`https://meta.fabricmc.net/v2/versions/loader/${mcVersion}`);
    if(!res.ok) throw new Error('Not found');
    const data=await res.json();
    fabricBtn.disabled=!(Array.isArray(data)&&data.length>0);
    fabricBtn.title=fabricBtn.disabled?`Fabric not available for MC ${mcVersion}`:'';
  } catch { fabricBtn.disabled=false; fabricBtn.title=''; }

  // Check Quilt
  try {
    const res=await fetch(`https://meta.quiltmc.net/v3/versions/loader/${mcVersion}`);
    if(!res.ok) throw new Error('Not found');
    const data=await res.json();
    quiltBtn.disabled=!(Array.isArray(data)&&data.length>0);
    quiltBtn.title=quiltBtn.disabled?`Quilt not available for MC ${mcVersion}`:'';
  } catch { quiltBtn.disabled=false; quiltBtn.title=''; }

  // Check Forge
  try {
    const res=await fetch('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
    if(!res.ok) throw new Error('Not found');
    const data=await res.json();
    forgeBtn.disabled=!(data.promos&&(data.promos[`${mcVersion}-recommended`]||data.promos[`${mcVersion}-latest`]));
    forgeBtn.title=forgeBtn.disabled?`Forge not available for MC ${mcVersion}`:'';
  } catch { forgeBtn.disabled=false; forgeBtn.title=''; }

  // Check NeoForge
  try {
    const res=await fetch('https://api.neoforged.net/api/v1/versions/minecraft');
    if(!res.ok) throw new Error('Not found');
    const data=await res.json();
    neoBtn.disabled=!data?.versions?.some?.(v=>v.id===mcVersion);
    neoBtn.title=neoBtn.disabled?`NeoForge not available for MC ${mcVersion}`:'';
  } catch { neoBtn.disabled=false; neoBtn.title=''; }

  // If current selection no longer available, switch to a valid option
  const checked=document.querySelector('input[name="modLoader"]:checked');
  if(checked&&checked.disabled){
    const vanilla=document.getElementById('ml-vanilla');
    if(vanilla&&!vanilla.disabled) vanilla.checked=true;
    updateModLoaderVisibility();
  }
}

// ── RECENT PLAYED ──
function renderRecentList(){
  const el=document.getElementById('recent-sections'); el.innerHTML='';
  const clearBtn=document.getElementById('recent-clear-btn');
  const total=recentHistory.length;
  document.getElementById('recent-count').textContent=`${total} entries`;
  if(clearBtn) clearBtn.style.display=total?'':'none';
  if(!total){ el.innerHTML='<div class="mod-list-empty">No recent activity yet.</div>'; return; }

  const categories=[
    { type:'server', title:'Servers', icon:'🌐', emptyMsg:'No servers joined yet.' },
    { type:'instance', title:'Instances', icon:'📦', emptyMsg:'No instances launched yet.' },
    { type:'world', title:'Worlds', icon:'🌍', emptyMsg:'No worlds played yet.' },
  ];
  const MAX_PER_CAT=6;

  for(const cat of categories){
    const items=recentHistory.filter(r=>r.type===cat.type).slice(0,MAX_PER_CAT);
    const section=document.createElement('div');
    section.style.cssText='margin-bottom:1em';
    section.innerHTML=`<h2 style="font-size:1em;color:#aaa;margin-bottom:.5em">${cat.icon} ${cat.title} <span style="color:#555;font-weight:normal">(${items.length}${recentHistory.filter(r=>r.type===cat.type).length>MAX_PER_CAT?' of '+recentHistory.filter(r=>r.type===cat.type).length:''})</span></h2>`;

    if(!items.length){
      section.innerHTML+=`<div class="mod-list-empty" style="font-size:.8em">${cat.emptyMsg}</div>`;
      el.appendChild(section);
      continue;
    }

    const list=document.createElement('div');
    list.className='profile-list';
    items.forEach((r,i)=>{
      const globalIdx=recentHistory.indexOf(r);
      const item=document.createElement('div');
      item.className='profile-item';
      const date=new Date(r.time).toLocaleString();

      if(cat.type==='server'){
        const addr=r.serverAddress?`${r.serverAddress}:${r.serverPort||25565}`:'';
        const metaParts=[addr];
        if(r.version) metaParts.push(r.version);
        if(r.profileName) metaParts.push(r.profileName);
        metaParts.push(date);
        item.innerHTML=`
          <span class="profile-name">${escHtml(r.serverName||r.profileName||'Server')}</span>
          <span class="profile-meta">${metaParts.join(' · ')}</span>
          <button class="btn btn-sm recent-join-btn" style="width:auto">▶ Join</button>
          <button class="btn btn-sm recent-remove-btn" style="width:auto;padding:.2em .5em;color:#f44">✕</button>`;
        item.querySelector('.recent-join-btn').addEventListener('click',async()=>{
          // Check if local server is running, start if not
          if(r.localServerId){
            const st=await ipcRenderer.invoke('get-server-status',r.localServerId);
            if(st.status!=='running'){
              ipcRenderer.send('start-server',r.localServerData||{id:r.localServerId,address:r.serverAddress||'localhost',port:r.serverPort||25565});
            }
          }
          // Select the same profile used when the server was joined
          const p=r.profileId?profiles.find(x=>x.id===r.profileId):profiles[0];
          if(p){
            document.getElementById('profileSelect').value=p.id;
            settings.selectedProfile=p.id;
            saveSettings();
          }
          pendingLaunchServer={address:r.serverAddress,port:r.serverPort||25565,name:r.serverName||r.serverAddress};
          showPage('launch-page');
          setTimeout(()=>document.getElementById('launch-btn').click(),200);
        });
      } else if(cat.type==='instance'){
        item.innerHTML=`
          <span class="profile-name">${escHtml(r.profileName||'Instance')}</span>
          <span class="profile-meta">${r.version||'?'} · ${r.modLoader||''} · ${date}</span>
          <button class="btn btn-sm recent-launch-btn" style="width:auto">▶ Launch</button>
          <button class="btn btn-sm recent-remove-btn" style="width:auto;padding:.2em .5em;color:#f44">✕</button>`;
        item.querySelector('.recent-launch-btn').addEventListener('click',()=>{
          const p=profiles.find(x=>x.id===r.profileId);
          if(p){
            document.getElementById('profileSelect').value=p.id;
            settings.selectedProfile=p.id;
            saveSettings();
            showPage('launch-page');
            setTimeout(()=>document.getElementById('launch-btn').click(),200);
          }
        });
      } else { // world
        item.innerHTML=`
          <span class="profile-name">${escHtml(r.worldName||r.profileName||r.version||'Minecraft')}</span>
          <span class="profile-meta">${[r.version,r.modLoader,r.profileName,date].filter(Boolean).join(' · ')}</span>
          <button class="btn btn-sm recent-launch-btn" style="width:auto">▶ Play</button>
          <button class="btn btn-sm recent-remove-btn" style="width:auto;padding:.2em .5em;color:#f44">✕</button>`;
        item.querySelector('.recent-launch-btn').addEventListener('click',async()=>{
          const p=profiles.find(x=>x.id===r.profileId);
          if(!p) return;
          // Save-Ordner der Welt ermitteln, damit direkt in die Welt gestartet wird
          let folder=r.worldFolder||r.worldName;
          try{
            const f=await ipcRenderer.invoke('resolve-save-folder',folder, p.id);
            if(f) folder=f;
          }catch{}
          pendingLaunchWorld=folder;
          document.getElementById('profileSelect').value=p.id;
          settings.selectedProfile=p.id;
          saveSettings();
          showPage('launch-page');
          setTimeout(()=>document.getElementById('launch-btn').click(),200);
        });
      }

      item.querySelector('.recent-remove-btn')?.addEventListener('click',(e)=>{ e.stopPropagation(); recentHistory.splice(globalIdx,1); settings.recentHistory=recentHistory; saveSettings(); renderRecentList(); });
      list.appendChild(item);
    });
    section.appendChild(list);
    el.appendChild(section);
  }
}
document.getElementById('recent-clear-btn').addEventListener('click',()=>{ recentHistory=[]; settings.recentHistory=[]; saveSettings(); renderRecentList(); });

// ── CAPES ──
async function refreshAccountToken(acc){
  if(!acc || !acc.accessToken) return acc;
  try {
    const r = await ipcRenderer.invoke('refresh-mc-token', acc);
    if (r && r.accessToken) {
      let changed = false;
      if (r.accessToken !== acc.accessToken) { acc.accessToken = r.accessToken; changed = true; }
      if (r.refreshToken && r.refreshToken !== acc.refreshToken) { acc.refreshToken = r.refreshToken; changed = true; }
      if (r.clientToken && r.clientToken !== acc.clientToken) { acc.clientToken = r.clientToken; changed = true; }
      if (changed) ipcRenderer.send('save-accounts', accounts);
      return acc;
    }
    return null;
  } catch { return null; }
}
async function getEquippedCapeUrl(){
  try{
    let acc=getSelectedAccount();
    if(!acc||!acc.accessToken)return null;
    acc=await refreshAccountToken(acc);
    if(!acc)return null;
    const res=await fetch('https://api.minecraftservices.com/minecraft/profile',{headers:{'Authorization':`Bearer ${acc.accessToken}`}});
    if(!res.ok)return null;
    const profile=await res.json();
    const capes=profile?.capes||[];
    const active=capes.find(c=>(c.state==='ACTIVE'||c.active)&&(c.url||c.texture));
    if(!active)return null;
    return active.url||active.texture;
  }catch{return null;}
}
async function loadMCCapes(){
  const container=document.getElementById('capes-container'); container.innerHTML='';
  document.getElementById('capes-loading').style.display='';
  document.getElementById('capes-empty').style.display='none';
  document.getElementById('capes-status').textContent='';
  let acc=getSelectedAccount();
  if(!acc||!acc.accessToken){ document.getElementById('capes-loading').style.display='none'; document.getElementById('capes-status').textContent='No account selected.'; return; }
  acc = await refreshAccountToken(acc);
  if(!acc){ document.getElementById('capes-loading').style.display='none'; document.getElementById('capes-status').textContent='Session expired. Please log in again.'; return; }
  try {
    const res=await fetch('https://api.minecraftservices.com/minecraft/profile',{ headers:{'Authorization':`Bearer ${acc.accessToken}`}});
    if(!res.ok){ const body=await res.text().catch(()=>''); throw new Error(`HTTP ${res.status}: ${body.slice(0,120)}`); }
    const profile=await res.json();
    const capesList=profile?.capes||[];
    document.getElementById('capes-loading').style.display='none';
    if(!capesList.length){ document.getElementById('capes-empty').style.display=''; return; }
    capesList.forEach(cape=>{
      const card=document.createElement('div');
      card.style.cssText='padding:.6em;background:var(--bg2);border-radius:var(--r);border:1px solid #2a2a2a;text-align:center';
      const isActive=cape.state==='ACTIVE'||cape.active;
      card.style.borderColor=isActive?'var(--acc)':'#2a2a2a';
      const capeUrl=cape.url||cape.texture||null;
      if(capeUrl){
        const cvs=document.createElement('canvas');
        cvs.width=200; cvs.height=280;
        cvs.style.cssText='width:100%;image-rendering:pixelated;margin:0 auto .3em;display:block;border-radius:4px;background:transparent';
        card.appendChild(cvs);
        renderCape3D(cvs,capeUrl);
      }
      if(isActive){
        const badge=document.createElement('div');
        badge.style.cssText='font-size:.7em;color:var(--acc);margin-top:.2em';
        badge.textContent='⍓ Active';
        card.appendChild(badge);
      }
      if(!isActive){
        const btn=document.createElement('button');
        btn.className='btn btn-sm';
        btn.style.cssText='width:auto;margin-top:.3em';
        btn.textContent='Equip';
        btn.addEventListener('click',async()=>{
          try {
            const fresh=await refreshAccountToken(acc);
            if(!fresh){ document.getElementById('capes-status').textContent='Session expired. Please log in again.'; return; }
            const res2=await fetch('https://api.minecraftservices.com/minecraft/profile/capes/active',{ method:'PUT', headers:{'Authorization':`Bearer ${fresh.accessToken}`,'Content-Type':'application/json'}, body:JSON.stringify({capeId:cape.id})});
            if(res2.ok){ document.getElementById('capes-status').textContent=`Equipped: ${cape.name||cape.id}`; loadMCCapes(); loadSkinCape(); }
            else{ const errBody=await res2.text().catch(()=>''); document.getElementById('capes-status').textContent=`Failed (${res2.status}): ${errBody.slice(0,80)}`; }
          } catch(e){ document.getElementById('capes-status').textContent='Error: '+e.message; }
        });
        card.appendChild(btn);
      }
      container.appendChild(card);
    });
  } catch(e){ document.getElementById('capes-loading').style.display='none'; document.getElementById('capes-status').textContent='Error loading capes: '+e.message; }
}
document.getElementById('capes-refresh-btn').addEventListener('click',loadMCCapes);
document.getElementById('capes-remove-btn').addEventListener('click',async()=>{
  let acc=getSelectedAccount(); if(!acc||!acc.accessToken)return;
  acc = await refreshAccountToken(acc);
  if(!acc){ document.getElementById('capes-status').textContent='Session expired. Please log in again.'; return; }
  try {
    const res=await fetch('https://api.minecraftservices.com/minecraft/profile/capes/active',{ method:'DELETE', headers:{'Authorization':`Bearer ${acc.accessToken}`,'Content-Type':'application/json'}});
    if(res.ok){ document.getElementById('capes-status').textContent='Cape removed.'; loadMCCapes(); loadSkinCape(); }
    else document.getElementById('capes-status').textContent='Failed to remove cape';
  } catch(e){ document.getElementById('capes-status').textContent='Error: '+e.message; }
});

// ─── CUSTOM CAPE LIST (selbst erstellte Capes) ───
let customCapeList = [];
async function loadCustomCapeList() {
  try { customCapeList = await ipcRenderer.invoke('load-custom-cape-list'); if (!Array.isArray(customCapeList)) customCapeList = []; } catch (e) { customCapeList = []; }
}
function saveCustomCapeList() { ipcRenderer.send('save-custom-cape-list', customCapeList); }
loadCustomCapeList();

function renderCustomCapeList() {
  const container = document.getElementById('custom-cape-list-container');
  const emptyEl = document.getElementById('custom-cape-list-empty');
  if (!container) return;
  container.innerHTML = '';
  if (!customCapeList.length) { if (emptyEl) emptyEl.style.display = ''; return; }
  if (emptyEl) emptyEl.style.display = 'none';
  customCapeList.forEach((cape, idx) => {
    const card = document.createElement('div');
    card.className = 'cape-tile';
    const thumb = document.createElement('canvas');
    thumb.width = 88; thumb.height = 68;
    thumb.className = 'cape-tile__thumb';
    if (cape.dataUrl) { try { renderCape3D(thumb, cape.dataUrl); } catch (e) {} }
    const label = document.createElement('div');
    label.className = 'cape-tile__label';
    label.textContent = cape.name || 'Cape ' + (idx + 1);
    const btns = document.createElement('div');
    btns.className = 'cape-tile__actions';
    const equipBtn = document.createElement('button');
    equipBtn.className = 'btn btn-sm btn-primary';
    equipBtn.textContent = 'Use';
    equipBtn.addEventListener('click', (e) => { e.stopPropagation(); useCustomCape(cape); });
    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-sm btn-danger';
    delBtn.textContent = '\u2715';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      customCapeList.splice(idx, 1);
      saveCustomCapeList();
      renderCustomCapeList();
    });
    btns.appendChild(equipBtn); btns.appendChild(delBtn);
    card.appendChild(thumb); card.appendChild(label); card.appendChild(btns);
    card.addEventListener('click', () => useCustomCape(cape));
    container.appendChild(card);
  });
}

async function useCustomCape(cape) {
  if (!cape || !cape.dataUrl) return;
  const result = await ipcRenderer.invoke('save-custom-cape', cape.dataUrl);
  if (result && result.success) {
    const st = document.getElementById('cape-custom-status');
    if (st) { st.textContent = 'Equipped: ' + (cape.name || 'Custom Cape'); st.style.color = 'var(--ok)'; }
    const tg = document.getElementById('cape-custom-toggle');
    if (tg) tg.style.display = '';
    loadSkinCape();
  }
}

function openProfileModal(profileId){
  editingProfileId=profileId;  const p=profiles.find(x=>x.id===profileId); if(!p)return;
  editingPackData={ mods:[...(p.mods||[])], datapacks:[...(p.datapacks||[])], resourcePacks:[...(p.resourcePacks||[])], shaderPacks:[...(p.shaderPacks||[])] };
  // Bulk-Auswahl des letzten Modals verwerfen (Mods + Packs)
  profileBulkReset();
  document.getElementById('profile-name-input').value=p.name;
  document.getElementById('profile-group-input').value=p.group||'default';

  // Custom icon
  _pendingProfileIcon=p.customIcon||'';
  const iconPreview=document.getElementById('profile-icon-preview');
  const iconInput=document.getElementById('profile-icon-input');
  if(iconPreview){ iconPreview.src=_pendingProfileIcon; iconPreview.style.display=_pendingProfileIcon?'':'none'; }
  if(iconInput) iconInput.value='';

  // Set modLoader
  const ml=p.modLoader||'fabric';
  const mlEl=document.querySelector(`input[name="modLoader"][value="${ml}"]`);
  if(mlEl) mlEl.checked=true;
  updateModLoaderVisibility();
  document.querySelectorAll('input[name="modLoader"]').forEach(r=>r.addEventListener('change',updateModLoaderVisibility));

  document.getElementById('profile-use-crux-mod').checked = p.useCruxMod === true;
  document.getElementById('profile-use-client-mods').checked = p.useClientMods !== false;
  document.getElementById('profile-use-client-rps').checked  = p.useClientRPs  !== false;
  document.getElementById('profile-render-api').value = p.renderApi || 'opengl';
  refreshOfflineCapability();

  // Always rebuild version select fresh
  const sel=document.getElementById('profile-version-select');
  const isBedrockProfile=ml==='bedrock';
  if(isBedrockProfile){
    // Bedrock is version-less: only "Latest" and "Latest Pre-release" are selectable.
    // NOTE: no return here — the rest of the function (pack lists, modal display) must still run.
    sel.innerHTML=`<option value="">${t('ver_latest')}</option><option value="__latest_prerelease__">${t('ver_latest_prerelease')}</option>`;
    sel.value = (p.mcVersion==='__latest_prerelease__') ? '__latest_prerelease__' : '';
  } else {
    sel.innerHTML=`<option value="">${t('ver_latest')}</option><option value="__latest_snapshot__">${t('ver_latest_snap')}</option>`;
    if(mcVersionList.length>0){
      const releases  = mcVersionList.filter(v=>v.type==='release');
      const snapshots = mcVersionList.filter(v=>v.type==='snapshot');
      const others    = mcVersionList.filter(v=>v.type!=='release'&&v.type!=='snapshot');
      if(releases.length){ const g=document.createElement('optgroup'); g.label=t('ver_releases'); releases.forEach(v=>{const o=document.createElement('option');o.value=v.id;o.textContent=v.id;g.appendChild(o);}); sel.appendChild(g); }
      if(snapshots.length){ const g=document.createElement('optgroup'); g.label=t('ver_snapshots'); snapshots.forEach(v=>{const o=document.createElement('option');o.value=v.id;o.textContent=v.id;g.appendChild(o);}); sel.appendChild(g); }
      if(others.length){ const g=document.createElement('optgroup'); g.label=t('ver_other'); others.forEach(v=>{const o=document.createElement('option');o.value=v.id;o.textContent=`${v.id} (${v.type})`;g.appendChild(o);}); sel.appendChild(g); }
    } else {
      loadVersions().then(()=>openProfileModal(profileId));
      return;
    }
    sel.value=p.mcVersion||'';

    // Check loader availability for selected version
    let checkVer = sel.value;
    if (!checkVer) checkVer = mcVersionList.find(v=>v.type==='release')?.id || '';
    else if (checkVer === '__latest_snapshot__') checkVer = mcVersionList.find(v=>v.type==='snapshot')?.id || '';
    if (checkVer) checkLoaderAvailability(checkVer);

    sel.addEventListener('change', () => {
      let v = sel.value;
      if (!v) v = mcVersionList.find(x=>x.type==='release')?.id || '';
      else if (v === '__latest_snapshot__') v = mcVersionList.find(x=>x.type==='snapshot')?.id || '';
      checkLoaderAvailability(v || '');
      refreshCruxModAvailability();
    });
  }

  refreshCruxModAvailability();
  renderProfilePackList('profile-mods-list','mods',true);
  renderPackTags('profile-datapacks','datapacks');
  renderPackTags('profile-resourcepacks','resourcePacks');
  renderPackTags('profile-shaderpacks','shaderPacks');
  // Vanilla kann keine Mods — dann mit Datapacks oeffnen statt mit dem (unsichtbaren) Mods-Tab
  const modsBtn=document.querySelector('#profile-sec-bar .profile-sec-btn[data-section="mods"]');
  const defaultSection=(modsBtn&&modsBtn.style.display!=='none')?'mods':'datapacks';
  document.querySelectorAll('.profile-sec-btn').forEach(b=>b.classList.toggle('active', b.dataset.section===defaultSection));
  setProfileSection(defaultSection);
  document.getElementById('profile-modal').style.display='flex';
}

document.getElementById('profile-modal-close').addEventListener('click',()=>{ saveProfileEdits(); document.getElementById('profile-modal').style.display='none'; profileModMode=false; profilePackMode=null; });
document.getElementById('profile-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('profile-modal')){ saveProfileEdits(); document.getElementById('profile-modal').style.display='none'; profileModMode=false; profilePackMode=null; } });

function setProfileSection(section){
  const split=document.getElementById('profile-split');
  const left=document.getElementById('profile-split-left');
  const divider=document.getElementById('profile-split-divider');
  const right=document.getElementById('profile-split-right');
  const modsHeader=document.querySelector('#profile-mods-section .pack-section-header');
  const isBedrock=(document.querySelector('input[name="modLoader"]:checked')?.value)==='bedrock';
  if(!isBedrock) document.querySelectorAll('.profile-section').forEach(s=>{ s.style.display=''; });
  if(split&&left&&divider&&right){
    if(section==='mods'){
      // Mods full width — right side (Datapacks) hidden
      left.style.display='';
      left.style.flex='1 1 100%';
      divider.style.display='none';
      right.style.display='none';
    } else {
      left.style.display='none';
      left.style.flex='0 0 48%';
      divider.style.display='none';
      right.style.display='';
    }
  }
  if(modsHeader) modsHeader.style.display = section==='mods' ? '' : 'none';
  document.querySelectorAll('#profile-split-right .pack-section').forEach(p=>{
    p.style.display = p.dataset.sub===section ? '' : 'none';
  });
  document.querySelectorAll('.profile-sec-btn').forEach(b=>{
    b.classList.toggle('active', b.dataset.section===section);
  });
  if(section==='mods') renderProfilePackList('profile-mods-list','mods',true);
  else if(section==='datapacks') renderPackTags('profile-datapacks','datapacks');
  else if(section==='resourcePacks') renderPackTags('profile-resourcepacks','resourcePacks');
  else if(section==='shaderPacks') renderPackTags('profile-shaderpacks','shaderPacks');
}
document.querySelectorAll('.profile-sec-btn').forEach(b=>b.addEventListener('click',()=>setProfileSection(b.dataset.section)));

// Profiles auto-save on every change — no Save button needed.
function saveProfileEdits(){
  const idx=profiles.findIndex(p=>p.id===editingProfileId); if(idx<0)return;
  const curP=profiles[idx];
  profiles[idx].name=document.getElementById('profile-name-input').value||'Profile';
  profiles[idx].group=(document.getElementById('profile-group-input').value||'default').trim()||'default';
  profiles[idx].customIcon=_pendingProfileIcon||undefined;
  const newMcVersion=document.getElementById('profile-version-select').value;
  const oldMcVersion=curP.mcVersion;
  profiles[idx].mcVersion=newMcVersion;
  profiles[idx].modLoader=document.querySelector('input[name="modLoader"]:checked')?.value||'fabric';
  profiles[idx].useCruxMod  = document.getElementById('profile-use-crux-mod').checked;
  profiles[idx].useClientMods = document.getElementById('profile-use-client-mods').checked;
  profiles[idx].useClientRPs  = document.getElementById('profile-use-client-rps').checked;
  profiles[idx].renderApi = document.getElementById('profile-render-api').value;
  refreshOfflineCapability();
  // Update profile mods' mcVersion when profile version changes
  if(newMcVersion && newMcVersion !== oldMcVersion && editingPackData.mods) {
    for(const mod of editingPackData.mods) {
      if(mod.mcVersion && mod.mcVersion !== 'all' && mod.mcVersion !== 'latest') {
        mod.mcVersion = newMcVersion;
      }
    }
  }
  profiles[idx].mods=editingPackData.mods; profiles[idx].datapacks=editingPackData.datapacks;
  profiles[idx].resourcePacks=editingPackData.resourcePacks; profiles[idx].shaderPacks=editingPackData.shaderPacks;
  ipcRenderer.send('save-profiles',profiles); renderProfileList(); updateLaunchProfileSelect();
}

// Every change in the profile editor saves immediately
let _pendingProfileIcon = '';

document.getElementById('profile-name-input').addEventListener('input',saveProfileEdits);
document.getElementById('profile-group-input').addEventListener('input',saveProfileEdits);
document.getElementById('profile-version-select').addEventListener('change',saveProfileEdits);
document.getElementById('profile-render-api').addEventListener('change',saveProfileEdits);
document.getElementById('profile-use-crux-mod').addEventListener('change',saveProfileEdits);
document.getElementById('profile-use-client-mods').addEventListener('change',saveProfileEdits);
document.getElementById('profile-use-client-rps').addEventListener('change',saveProfileEdits);
document.querySelectorAll('input[name="modLoader"]').forEach(r=>r.addEventListener('change',saveProfileEdits));

// Custom icon upload
const iconInput=document.getElementById('profile-icon-input');
const iconBtn=document.getElementById('profile-icon-btn');
const iconClear=document.getElementById('profile-icon-clear');
const iconPreview=document.getElementById('profile-icon-preview');
if(iconBtn){
  iconBtn.addEventListener('click',()=>{ iconInput.click(); });
}
if(iconInput){
  iconInput.addEventListener('change',(e)=>{
    const file=e.target.files[0]; if(!file) return;
    const r=new FileReader(); r.onload=()=>{ _pendingProfileIcon=r.result; iconPreview.src=r.result; iconPreview.style.display=''; saveProfileEdits(); };
    r.readAsDataURL(file);
  });
}
if(iconClear){
  iconClear.addEventListener('click',()=>{ _pendingProfileIcon=''; iconPreview.src=''; iconPreview.style.display='none'; iconInput.value=''; saveProfileEdits(); });
}

// ── Minecraft Items/Blöcke als Profil-Icon ─────────────────────────
const MC_ITEM_BLOCKS = [
  { name:'Grasblock', symbol:'🌱', color:'#7cb342' },
  { name:'Erde', symbol:'🟤', color:'#8d6e63' },
  { name:'Stein', symbol:'🪨', color:'#9e9e9e' },
  { name:'Holz', symbol:'🪵', color:'#8d6e63' },
  { name:'Laub', symbol:'🍃', color:'#689f38' },
  { name:'Sand', symbol:'🏜️', color:'#fdd835' },
  { name:'Kies', symbol:'🔘', color:'#9e9e9e' },
  { name:'Diamant', symbol:'💎', color:'#4fc3f7' },
  { name:'Smaragd', symbol:'🟢', color:'#66bb6a' },
  { name:'Redstone', symbol:'🔴', color:'#f44336' },
  { name:'Lapis', symbol:'🔵', color:'#3f51b5' },
  { name:'Amethyst', symbol:'🔮', color:'#ab47bc' },
  { name:'Netherit', symbol:'⚫', color:'#424242' },
  { name:'Gold', symbol:'🟡', color:'#ffd54f' },
  { name:'Eisen', symbol:'🔘', color:'#bdbdbd' },
  { name:'Kohle', symbol:'⚫', color:'#616161' },
  { name:'Obsidian', symbol:'🔘', color:'#1a237e' },
  { name:'Wasser', symbol:'💧', color:'#0288d1' },
  { name:'Lava', symbol:'🌋', color:'#ff5722' },
  { name:'TNT', symbol:'💣', color:'#e53935' },
  { name:'Apfel', symbol:'🍎', color:'#d32f2f' },
  { name:'Brot', symbol:'🍞', color:'#8d6e63' },
  { name:'Schwert', symbol:'⚔️', color:'#78909c' },
  { name:'Axt', symbol:'🪓', color:'#795548' },
  { name:'Spitzhacke', symbol:'⛏️', color:'#78909c' },
];

function itemIconToDataUrl(symbol, color){
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 64 64'>
    <rect width='64' height='64' rx='12' fill='${color}'/>
    <text x='32' y='42' font-size='40' text-anchor='middle' alignment-baseline='middle' font-family='Segoe UI Emoji, Apple Color Emoji, Noto Color Emoji, sans-serif'>${symbol}</text>
  </svg>`;
  return 'data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(svg)));
}

function openItemBlockIconPicker(){
  const existing = document.getElementById('item-block-picker-modal');
  if(existing){ existing.remove(); return; }
  const modal=document.createElement('div');
  modal.id='item-block-picker-modal';
  modal.className='modal-overlay';
  modal.style.display='flex';
  modal.innerHTML=`
    <div class="modal modal--narrow">
      <div class="modal-header">
        <h2>Minecraft Item/Block als Icon</h2>
        <button class="btn modal-close">✕</button>
      </div>
      <div class="modal-body">
        <p class="hint">Wähle ein Minecraft Item oder Block als Profil-Icon.</p>
        <div id="item-block-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(80px,1fr));gap:.8rem;padding:.5rem"></div>
      </div>
    </div>
  `;
  const list=modal.querySelector('#item-block-list');
  MC_ITEM_BLOCKS.forEach(it=>{
    const btn=document.createElement('button');
    btn.className='btn btn-sm';
    btn.style.cssText='display:flex;flex-direction:column;align-items:center;gap:.3rem;padding:.8rem .4rem;background:var(--surface-1);border:1px solid var(--glass-border);border-radius:var(--r);color:var(--text);cursor:pointer';
    btn.innerHTML=`<span style="font-size:1.6rem">${it.symbol}</span><span style="font-size:.7rem">${it.name}</span>`;
    btn.onclick=()=>{
      _pendingProfileIcon=itemIconToDataUrl(it.symbol, it.color);
      iconPreview.src=_pendingProfileIcon;
      iconPreview.style.display='';
      saveProfileEdits();
      modal.remove();
    };
    list.appendChild(btn);
  });
  modal.querySelector('.modal-close').onclick=()=>modal.remove();
  modal.onclick=(e)=>{ if(e.target===modal) modal.remove(); };
  document.body.appendChild(modal);
}

const iconItemBtn=document.getElementById('profile-icon-item-btn');
if(iconItemBtn){
  iconItemBtn.addEventListener('click',openItemBlockIconPicker);
}

// â”€â”€ Save button (Bedrock profiles) â”€â”€
document.getElementById('save-profile-btn').addEventListener('click',()=>{
  saveProfileEdits();
  document.getElementById('profile-modal').style.display='none';
  profileModMode=false; profilePackMode=null;
});

// â”€â”€ Download profile for offline â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
let offlineDlBusy = false;

// Asks the main process whether every mod this profile deploys is already cached.
async function refreshOfflineCapability(){
  const dot=document.getElementById('offline-cap-dot');
  const txt=document.getElementById('offline-cap-text');
  if(!dot||!txt)return;
  const p=profiles.find(x=>x.id===editingProfileId);
  if(!p){ dot.style.background='#888'; txt.textContent='—'; return; }
  dot.style.background='#888'; txt.textContent='checkingâ€¦';
  try{
    const res=await ipcRenderer.invoke('profile-offline-check', { ...p, clientMods: installedMods });
    if(res.missing<=0){
      dot.style.background='#1bd96a'; txt.textContent='Alle Mods gecached';
    } else {
      dot.style.background='#ffb000'; txt.textContent=res.total>0 ? `${res.missing} Mod${res.missing>1?'s':''} fehlen` : 'Mods fehlen';
    }
  }catch(e){
    dot.style.background='#888'; txt.textContent='check fehlgeschlagen';
  }
}

document.getElementById('download-offline-btn').addEventListener('click', async ()=>{
  if(offlineDlBusy)return;
  const btn=document.getElementById('download-offline-btn');
  const dot=document.getElementById('offline-cap-dot');
  const txt=document.getElementById('offline-cap-text');
  const p=profiles.find(x=>x.id===editingProfileId); if(!p)return;
  offlineDlBusy=true;
  btn.disabled=true;
  btn.textContent='⬇ Downloadingâ€¦';
  if(dot) dot.style.background='#1bd96a';
  if(txt){ txt.textContent='Lade herunterâ€¦'; }
  try{
    const res=await ipcRenderer.invoke('profile-download-offline', { profile:p, clientMods: installedMods });
    if(res && res.ok){
      const gameStr = res.gameFiles && res.gameFiles.jsonOk ? ' + Spieldateien' : (res.gameFiles && (res.gameFiles.jsonOk||res.gameFiles.jarOk||res.gameFiles.assetsOk) ? ' (Spieldateien teilweise)' : '');
      if(txt) txt.textContent=`Fertig: ${res.modsDownloaded} Mods${gameStr}`;
      if(dot) dot.style.background='#1bd96a';
      refreshOfflineCapability();
    } else {
      if(txt) txt.textContent='Fehlgeschlagen: '+(res&&res.error||'unbekannt');
      if(dot) dot.style.background='#f44';
    }
  }catch(e){
    if(txt) txt.textContent='Fehler: '+e.message;
    if(dot) dot.style.background='#f44';
  }finally{
    offlineDlBusy=false;
    btn.disabled=false;
    btn.textContent='⬇ Download for offline';
  }
});

// Live progress from the main process
ipcRenderer.on('download-offline-progress',(_,msg)=>{
  const txt=document.getElementById('offline-cap-text');
  if(txt) txt.textContent=msg;
});

// â”€â”€ Import MC settings from other launchers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
document.getElementById('profile-import-settings-btn').addEventListener('click', async ()=>{
  const listEl=document.getElementById('import-settings-list');
  const statusEl=document.getElementById('import-settings-status');
  const group=(document.getElementById('profile-group-input').value||'default').trim()||'default';
  statusEl.textContent='Scanning for options.txt files...'; statusEl.style.color='#888';
  listEl.innerHTML='';
  document.getElementById('import-settings-modal').style.display='flex';
  let sources;
  try{ sources=await ipcRenderer.invoke('scan-mc-settings'); }
  catch(e){ statusEl.textContent='Scan failed: '+e.message; statusEl.style.color='#f44'; return; }
  if(!sources||!sources.length){ listEl.innerHTML='<div class="mod-list-empty">No options.txt files found in other launchers.</div>'; statusEl.textContent=''; return; }
  statusEl.textContent='';
  for(const src of sources){
    const row=document.createElement('div');
    row.style.cssText='padding:.55rem .2rem;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:.6rem';
    row.innerHTML=`<div style="flex:1;min-width:0"><div style="font-size:.85em;font-weight:600;word-break:break-word">${escHtml(src.label)}</div><div style="font-size:.7em;color:var(--text-muted);word-break:break-all">${escHtml(src.path)}</div></div><button class="btn btn-sm" style="width:auto;flex-shrink:0">${t('btn_import')}</button>`;
    row.querySelector('button').addEventListener('click', async ()=>{
      const btn=row.querySelector('button');
      btn.disabled=true; btn.textContent='Importing...';
      try{
        const res=await ipcRenderer.invoke('import-mc-settings',{ group, sourcePath: src.path });
        statusEl.style.color='#1bd96a';
        statusEl.textContent=`⍓ Imported settings into group "${res.group}". They apply to every profile in this group.`;
      }catch(err){
        btn.disabled=false; btn.textContent='Import';
        statusEl.style.color='#f44';
        statusEl.textContent='Import failed: '+err.message;
      }
    });
    listEl.appendChild(row);
  }
});
document.getElementById('delete-profile-btn').addEventListener('click',()=>{
  if(profiles.length<=1)return;
  profiles=profiles.filter(p=>p.id!==editingProfileId); ipcRenderer.send('save-profiles',profiles); renderProfileList(); updateLaunchProfileSelect();
  document.getElementById('profile-modal').style.display='none';
});

// â”€â”€ Share Profile â”€â”€
function shareProfile(profileId){
  const p=profiles.find(x=>x.id===profileId); if(!p)return;
  const shareData={
    v:1,
    name:p.name,
    mcVersion:p.mcVersion,
    modLoader:p.modLoader,
    renderApi:p.renderApi||'opengl',
    useCruxMod:p.useCruxMod===true,
    useClientMods:p.useClientMods!==false,
    useClientRPs:p.useClientRPs!==false,
    mods:(p.mods||[]).map(m=>({name:m.name,modrinthId:m.modrinthId,curseforgeId:m.curseforgeId,version:m.version,mcVersion:m.mcVersion,source:m.source,iconUrl:m.iconUrl,downloadAllVersions:!!m.downloadAllVersions,disabled:!!m.disabled,loader:m.loader})),
    datapacks:p.datapacks||[],
    resourcePacks:p.resourcePacks||[],
    shaderPacks:p.shaderPacks||[],
    isModpack:!!p.isModpack,
    modrinthId:p.modrinthId||null
  };
  const json=JSON.stringify(shareData);
  const code='CRUX:'+btoa(unescape(encodeURIComponent(json)));
  document.getElementById('share-code-output').value=code;
  document.getElementById('share-modal').style.display='flex';
}
document.getElementById('share-profile-btn').addEventListener('click',()=>{ if(editingProfileId) shareProfile(editingProfileId); });
document.getElementById('share-copy-btn').addEventListener('click',()=>{
  const ta=document.getElementById('share-code-output');
  ta.select();navigator.clipboard.writeText(ta.value);
  document.getElementById('share-copy-btn').textContent='⍓ Copied!';
  setTimeout(()=>{document.getElementById('share-copy-btn').textContent='ðŸ“‹ Copy Code';},2000);
});

// â”€â”€ Import dropdown â”€â”€
(function(){
  const btn=document.getElementById('import-btn');
  const dd=document.getElementById('import-dropdown');
  if(!btn||!dd) return;
  btn.addEventListener('click',(e)=>{ e.stopPropagation(); dd.style.display=dd.style.display==='block'?'none':'block'; });
  dd.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{ dd.style.display='none'; }));
  document.addEventListener('click',()=>{ dd.style.display='none'; });
})();

// â”€â”€ Import Share Code â”€â”€
document.getElementById('import-share-btn').addEventListener('click',()=>{
  document.getElementById('share-code-input').value='';
  document.getElementById('import-share-status').textContent='';
  document.getElementById('import-share-modal').style.display='flex';
});
document.getElementById('import-share-confirm-btn').addEventListener('click',async()=>{
  const code=document.getElementById('share-code-input').value.trim();
  const statusEl=document.getElementById('import-share-status');
  if(!code){statusEl.textContent='Please paste a share code.';statusEl.style.color='#f44';return;}
  try{
    let json;
    if(code.startsWith('CRUX:')){
      json=decodeURIComponent(escape(atob(code.slice(5))));
    } else {
      json=decodeURIComponent(escape(atob(code)));
    }
    const data=JSON.parse(json);
    if(!data.name||!data.mcVersion) throw new Error('Invalid profile data');
    statusEl.textContent='Creating profile...';statusEl.style.color='#888';
    const np={
      id:'p_'+Date.now(),
      name:data.name+' (imported)',
      mcVersion:data.mcVersion,
      modLoader:data.modLoader||'fabric',
      renderApi:data.renderApi||'opengl',
      mods:(data.mods||[]).map(m=>({name:m.name,modrinthId:m.modrinthId,curseforgeId:m.curseforgeId,version:m.version||'latest',mcVersion:m.mcVersion||data.mcVersion,source:m.source||'Modrinth',iconUrl:m.iconUrl||'',downloadAllVersions:!!m.downloadAllVersions,disabled:!!m.disabled,loader:m.loader||data.modLoader||'fabric'})),
      datapacks:data.datapacks||[],
      resourcePacks:data.resourcePacks||[],
      shaderPacks:data.shaderPacks||[],
      useCruxMod:data.useCruxMod===true,
      useClientMods:data.useClientMods!==false,
      useClientRPs:data.useClientRPs!==false,
      isModpack:!!data.isModpack,
      modrinthId:data.modrinthId||null,
      mrpackMods:[],mrpackRPs:[],
      lastUsed:Date.now()
    };
    profiles.push(np);
    ipcRenderer.send('save-profiles',profiles);
    renderProfileList();updateLaunchProfileSelect();
    statusEl.textContent='⍓ Profile imported: '+np.name+' ('+(np.mods||[]).length+' mods)';
    statusEl.style.color='#1bd96a';
    setTimeout(()=>{document.getElementById('import-share-modal').style.display='none';},1500);
  }catch(e){
    statusEl.textContent='Invalid code: '+e.message;statusEl.style.color='#f44';
  }
});

// ── Import NoRisk Client profiles ──
// Modal öffnet mit Auto-Scan des installierten NoRisk Client; ein .noriskpack-Export
// kann jederzeit oben in die Drop-Zone gezogen (oder per Klick ausgewählt) werden.
// Import schließt den Modal SOFORT; Game-Files (overrides) laufen im Hintergrund und
// melden sich per Toast.
let nrcImportData=null;

function nrcToast(id,text,kind){
  const box=document.getElementById('svc-toasts'); if(!box) return;
  let el=document.getElementById(id);
  if(!el){
    el=document.createElement('div'); el.id=id; el.className='nrc-toast';
    el.innerHTML='<span class="nrc-toast__dot"></span><span class="nrc-toast__txt"></span>';
    el.addEventListener('click',()=>el.remove());
    box.appendChild(el); void el.offsetWidth; el.classList.add('nrc-in');
  }
  el.classList.toggle('is-error',kind==='error');
  el.querySelector('.nrc-toast__txt').textContent=text;
}
function nrcToastFade(id,delay){
  setTimeout(()=>{
    const el=document.getElementById(id); if(!el) return;
    el.classList.remove('nrc-in'); el.classList.add('nrc-out');
    setTimeout(()=>el.remove(),300);
  },delay);
}
// Fortschritt von extract-norisk-overrides → Toast aktualisieren (Modal ist längst zu)
ipcRenderer.on('norisk-import-progress',(_e,p)=>{
  if(!p) return;
  const txt=p.phase==='done'?t('nrc_overrides_done'):((p.message||'')+(typeof p.percent==='number'?(' '+p.percent+'%'):''));
  nrcToast('nrc-overrides-toast',txt);
  if(p.phase==='done') nrcToastFade('nrc-overrides-toast',3000);
});

function renderNrcList(data){
  const statusEl=document.getElementById('import-norisk-status');
  const listEl=document.getElementById('import-norisk-list');
  const fileEl=document.getElementById('import-norisk-file');
  const hintEl=document.getElementById('import-norisk-hint');
  const toolbarEl=document.getElementById('import-norisk-toolbar');
  const dropEl=document.getElementById('import-norisk-drop');
  listEl.innerHTML=''; statusEl.textContent=''; statusEl.style.color='#888';
  // Datei-Anzeige nur für echte Export-Dateien — der Auto-Scan des installierten
  // Clients liefert zwar einen Pfad, aber die Drop-Zone soll nur bei gewähltem
  // Export markiert sein.
  const isExport=data.source==='export';
  if(fileEl){ fileEl.textContent=(isExport&&data.file)?('📄 '+data.file):''; fileEl.hidden=!(isExport&&data.file); }
  if(dropEl) dropEl.classList.toggle('has-file',isExport&&!!data.file);
  if(data.source==='export'&&data.hasOverrides){
    hintEl.style.display='block'; hintEl.textContent=t('nrc_overrides_hint');
  } else { hintEl.style.display='none'; hintEl.textContent=''; }
  if(!data.profiles.length){ if(toolbarEl) toolbarEl.hidden=true; listEl.innerHTML='<div class="mod-list-empty">'+escHtml(t('nrc_none'))+'</div>'; return; }
  if(toolbarEl) toolbarEl.hidden=false;
  data.profiles.forEach((p,idx)=>{
    const row=document.createElement('label');
    row.className='nrc-row';
    row.innerHTML=`<input type="checkbox" class="nrc-import-check" checked><div class="nrc-row__main"><div class="nrc-row__name">${escHtml(p.name)}</div><div class="nrc-row__meta">${escHtml(p.mcVersion||'Latest')} · ${escHtml(p.modLoader||'fabric')} · ${p.mods.length} mods</div></div>`;
    row.dataset.idx=idx;
    const nrcCb=row.querySelector('.nrc-import-check'); if(nrcCb) nrcCb.dataset.idx=idx;
    listEl.appendChild(row);
  });
}

// Toggle all / none profile checkboxes in the NoRisk import list — one button
// flips the whole list: alles angewählt → alle abwählen, sonst alle anwählen.
function nrcToggleAll(){
  const checks=[...document.querySelectorAll('.nrc-import-check')];
  if(!checks.length) return;
  const allChecked=checks.every(c=>c.checked);
  checks.forEach(c=>{ c.checked=!allChecked; });
}
document.getElementById('import-norisk-toggle-btn').addEventListener('click', nrcToggleAll);

// Installierten NoRisk Client scannen — läuft automatisch beim Öffnen des Modals.
async function nrcScanInstalled(){
  const statusEl=document.getElementById('import-norisk-status');
  const listEl=document.getElementById('import-norisk-list');
  statusEl.textContent=t('nrc_scanning'); statusEl.style.color='#888';
  listEl.innerHTML='';
  let scan;
  try{ scan=await ipcRenderer.invoke('import-norisk-profiles'); }
  catch(e){ statusEl.textContent='Import failed: '+e.message; statusEl.style.color='#f44'; return; }
  if(!scan.ok){ listEl.innerHTML=''; statusEl.textContent=scan.error; statusEl.style.color='#f44'; return; }
  nrcImportData={ source:'scan', file:scan.file, profiles:scan.profiles };
  renderNrcList(nrcImportData);
}

// Export-Datei nach Pfad laden (Drop-Zone) — main prüft ZIP-Magic/JSON selbst.
async function nrcLoadExportPath(file){
  const statusEl=document.getElementById('import-norisk-status');
  const listEl=document.getElementById('import-norisk-list');
  statusEl.textContent=t('nrc_scanning'); statusEl.style.color='#888';
  listEl.innerHTML='';
  let res;
  try{ res=await ipcRenderer.invoke('choose-norisk-export',{ file }); }
  catch(e){ statusEl.textContent='Import failed: '+e.message; statusEl.style.color='#f44'; return; }
  if(res&&res.ok){
    nrcImportData={ source:'export', file:res.file, isZip:res.isZip, hasOverrides:res.hasOverrides, profiles:res.profiles };
    renderNrcList(nrcImportData);
    return;
  }
  listEl.innerHTML='';
  statusEl.textContent=(res&&res.error)||'Import failed.'; statusEl.style.color='#f44';
}

const nrcDrop=document.getElementById('import-norisk-drop');
if(nrcDrop){
  nrcDrop.addEventListener('dragover',e=>{ e.preventDefault(); e.stopPropagation(); nrcDrop.classList.add('is-dragover'); });
  nrcDrop.addEventListener('dragleave',e=>{ e.preventDefault(); e.stopPropagation(); nrcDrop.classList.remove('is-dragover'); });
  nrcDrop.addEventListener('drop',e=>{
    e.preventDefault(); e.stopPropagation(); nrcDrop.classList.remove('is-dragover');
    const f=(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]); if(!f||!f.path) return;
    nrcLoadExportPath(f.path);
  });
  // Klick = Dateiauswahl. Abbruch lässt die aktuell angezeigte Liste unverändert.
  nrcDrop.addEventListener('click',async ()=>{
    let res;
    try{ res=await ipcRenderer.invoke('choose-norisk-export'); }catch(e){ return; }
    if(res&&res.ok&&!res.canceled){
      nrcImportData={ source:'export', file:res.file, isZip:res.isZip, hasOverrides:res.hasOverrides, profiles:res.profiles };
      renderNrcList(nrcImportData);
    } else if(res&&!res.ok){
      const statusEl=document.getElementById('import-norisk-status');
      statusEl.textContent=res.error; statusEl.style.color='#f44';
    }
  });
}

document.getElementById('import-norisk-btn').addEventListener('click', ()=>{
  document.getElementById('import-norisk-modal').style.display='flex';
  nrcScanInstalled();
});

document.getElementById('import-norisk-confirm-btn').addEventListener('click', async ()=>{
  const modal=document.getElementById('import-norisk-modal');
  const statusEl=document.getElementById('import-norisk-status');
  const barWrap=document.getElementById('import-norisk-bar-wrap');
  const bar=document.getElementById('import-norisk-bar');
  if(!nrcImportData){ statusEl.textContent='Nothing to import.'; statusEl.style.color='#f44'; return; }
  const checks=[...document.querySelectorAll('.nrc-import-check')];
  const selIdx=checks.filter(c=>c.checked).map(c=>parseInt(c.dataset.idx,10));
  if(!selIdx.length){ statusEl.textContent='Select at least one profile.'; statusEl.style.color='#f44'; return; }

  // Profile zuerst einhängen — der Modal schließt SOFORT. Game-Files (overrides)
  // eines .noriskpack-Exports laufen danach im Hintergrund und melden sich per Toast.
  const exportFile=nrcImportData.source==='export'?nrcImportData.file:null;
  const hasOverrides=nrcImportData.source==='export'&&!!nrcImportData.hasOverrides;
  let added=0, firstId=null, firstName=null;
  for(const idx of selIdx){
    const np=nrcImportData.profiles[idx];
    if(!np) continue;
    let nm=np.name;
    if(profiles.some(p=>p.name===nm)){ let n=2; while(profiles.some(p=>p.name===nm+' ('+n+')')) n++; nm=nm+' ('+n+')'; np.name=nm; }
    np.lastUsed=Date.now();
    if(!firstId){ firstId=np.id; firstName=nm; }
    profiles.push(np); added++;
  }
  if(!added){ statusEl.textContent='Select at least one profile.'; statusEl.style.color='#f44'; return; }
  ipcRenderer.send('save-profiles',profiles);
  renderProfileList();updateLaunchProfileSelect();
  // Modal INSTANT schließen + Bar zurücksetzen; Feedback kommt als Toast
  modal.style.display='none';
  if(barWrap) barWrap.style.display='none';
  if(bar) bar.style.width='0%';
  nrcToast('nrc-import-toast',t('nrc_imported').replace('{n}',added));
  nrcToastFade('nrc-import-toast',3800);

  if(hasOverrides&&exportFile&&firstId){
    let r;
    try{ r=await ipcRenderer.invoke('extract-norisk-overrides',{ file:exportFile, profileId:firstId, profileName:firstName }); }
    catch(e){ r={ ok:false, error:e.message }; }
    if(!r.ok){ nrcToast('nrc-overrides-toast','Game files import failed: '+r.error,'error'); nrcToastFade('nrc-overrides-toast',6000); }
  }
});

// ── Import from Modrinth App / CurseForge App ──
// Gleiche Mechanik wie der NoRisk-Import: Modal-Öffnen scannt automatisch die
// installierte App, Liste mit Toggle-all, Import hängt die Profile ein und
// schließt SOFORT. Die Mods der Instanz werden in Crux-eigenen Speicher
// kopiert (profileId → base/modpacks/<id>/), die Quelle bleibt unangetastet.
let appImportKind=null; let appImportData=null;
const APP_IMPORT_CFG={
  curseforge:{ title:'modal_import_curseforge_app', desc:'app_desc_curseforge', scan:'scan-curseforge-app', imp:'import-curseforge-instance' },
  modrinth:{ title:'modal_import_modrinth_app', desc:'app_desc_modrinth', scan:'scan-modrinth-app', imp:'import-modrinth-instance' }
};

function renderAppImportList(){
  const statusEl=document.getElementById('import-app-status');
  const listEl=document.getElementById('import-app-list');
  const toolbarEl=document.getElementById('import-app-toolbar');
  listEl.innerHTML=''; statusEl.textContent=''; statusEl.style.color='#888';
  const profiles=(appImportData&&appImportData.profiles)||[];
  if(!profiles.length){ if(toolbarEl) toolbarEl.hidden=true; listEl.innerHTML='<div class="mod-list-empty">'+escHtml(t('app_none'))+'</div>'; return; }
  if(toolbarEl) toolbarEl.hidden=false;
  profiles.forEach((p,idx)=>{
    const row=document.createElement('label');
    row.className='nrc-row';
    row.innerHTML=`<input type="checkbox" class="app-import-check" checked><div class="nrc-row__main"><div class="nrc-row__name">${escHtml(p.name)}</div><div class="nrc-row__meta">${escHtml(p.gameVersion||'Latest')} · ${escHtml(p.loader||'')} </div></div>`;
    const cb=row.querySelector('.app-import-check'); if(cb) cb.dataset.idx=idx;
    listEl.appendChild(row);
  });
}

function appImportToggleAll(){
  const checks=[...document.querySelectorAll('.app-import-check')];
  if(!checks.length) return;
  const allChecked=checks.every(c=>c.checked);
  checks.forEach(c=>{ c.checked=!allChecked; });
}
document.getElementById('import-app-toggle-btn').addEventListener('click', appImportToggleAll);

async function appImportScan(){
  const cfg=APP_IMPORT_CFG[appImportKind]; if(!cfg) return;
  const statusEl=document.getElementById('import-app-status');
  const listEl=document.getElementById('import-app-list');
  statusEl.textContent=t('app_scanning'); statusEl.style.color='#888';
  listEl.innerHTML='';
  let res;
  try{ res=await ipcRenderer.invoke(cfg.scan); }
  catch(e){ statusEl.textContent='Import failed: '+e.message; statusEl.style.color='#f44'; return; }
  if(!res||!res.ok){ listEl.innerHTML=''; statusEl.textContent=(res&&res.error)||'Import failed.'; statusEl.style.color='#f44'; return; }
  appImportData={ profiles:res.profiles||[] };
  renderAppImportList();
}

document.getElementById('import-curseforgeapp-btn').addEventListener('click',()=>{
  appImportKind='curseforge';
  document.getElementById('import-app-title').textContent=t('modal_import_curseforge_app');
  document.getElementById('import-app-desc').textContent=t('app_desc_curseforge');
  document.getElementById('import-app-modal').style.display='flex';
  appImportScan();
});
document.getElementById('import-modrinthapp-btn').addEventListener('click',()=>{
  appImportKind='modrinth';
  document.getElementById('import-app-title').textContent=t('modal_import_modrinth_app');
  document.getElementById('import-app-desc').textContent=t('app_desc_modrinth');
  document.getElementById('import-app-modal').style.display='flex';
  appImportScan();
});

document.getElementById('import-app-confirm-btn').addEventListener('click', async ()=>{
  const modal=document.getElementById('import-app-modal');
  const statusEl=document.getElementById('import-app-status');
  if(!appImportKind||!appImportData){ statusEl.textContent='Nothing to import.'; statusEl.style.color='#f44'; return; }
  const cfg=APP_IMPORT_CFG[appImportKind];
  const checks=[...document.querySelectorAll('.app-import-check')];
  const selIdx=checks.filter(c=>c.checked).map(c=>parseInt(c.dataset.idx,10));
  if(!selIdx.length){ statusEl.textContent='Select at least one profile.'; statusEl.style.color='#f44'; return; }

  // Profile SYNCHRON einhängen (Mods folgen im Hintergrund) — der Modal schließt
  // SOFORT wie beim NoRisk-Import. Die Instanz-Mods werden danach pro Profil in
  // Crux-eigenen Speicher kopiert (profileId → base/modpacks/<id>/).
  const jobs=[];
  let added=0;
  for(const idx of selIdx){
    const prof=(appImportData.profiles||[])[idx];
    if(!prof) continue;
    let nm=prof.name;
    if(profiles.some(p=>p.name===nm)){ let n=2; while(profiles.some(p=>p.name===nm+' ('+n+')')) n++; nm=nm+' ('+n+')'; }
    const profileId='p_'+Date.now()+'_'+(idx+1);
    profiles.push({
      id:profileId,
      name:nm,
      mcVersion:prof.gameVersion||'',
      modLoader:prof.loader||'fabric',
      mods:[],
      datapacks:[],resourcePacks:[],shaderPacks:[],
      useClientMods:false,
      useClientRPs:false,
      isModpack:true,
      lastUsed:Date.now()
    });
    jobs.push({ profileId, profPath:prof.path });
    added++;
  }
  if(!added){ statusEl.textContent='Select at least one profile.'; statusEl.style.color='#f44'; return; }
  ipcRenderer.send('save-profiles',profiles);
  renderProfileList();updateLaunchProfileSelect();
  // Modal INSTANT schließen; Feedback kommt als Toast
  modal.style.display='none';
  nrcToast('app-import-toast',t('nrc_imported').replace('{n}',added));
  nrcToastFade('app-import-toast',3800);

  // Hintergrund: Instanz-Mods kopieren + ins Profil mergen + speichern.
  // Quell-JARs bleiben unangetastet (kein unlink).
  const scannable=jobs;
  const failTexts=[];
  for(const job of scannable){
    let modsRes;
    try{ modsRes=await ipcRenderer.invoke(cfg.imp, job.profPath, job.profileId); }
    catch(e){ modsRes={ ok:false, error:e.message }; }
    const p=profiles.find(x=>x.id===job.profileId);
    if(p){
      p.mods=(modsRes&&modsRes.ok&&Array.isArray(modsRes.mods))?modsRes.mods:[];
      if(modsRes&&!modsRes.ok) failTexts.push(p.name+': '+(modsRes.error||'failed'));
      ipcRenderer.send('save-profiles',profiles);
      renderProfileList();updateLaunchProfileSelect();
    }
  }
  if(failTexts.length){
    nrcToast('app-import-toast','Mods import failed: '+failTexts[0],'error');
    nrcToastFade('app-import-toast',6000);
  }
});

// Profile pack buttons
document.getElementById('profile-btn-modrinth').addEventListener('click',()=>{ profileModMode=true; profilePackMode='mods'; openModModal('modrinth'); });
document.getElementById('profile-btn-dp-modrinth').addEventListener('click',()=>{ profileModMode=true; profilePackMode='datapacks'; openModModal('modrinth'); });
document.getElementById('profile-btn-dp-curseforge').addEventListener('click',()=>{ profileModMode=true; profilePackMode='datapacks'; openModModal('curseforge'); });
document.getElementById('profile-btn-rp-modrinth').addEventListener('click',()=>{ profileModMode=true; profilePackMode='resourcePacks'; openModModal('modrinth'); });
document.getElementById('profile-btn-rp-curseforge').addEventListener('click',()=>{ profileModMode=true; profilePackMode='resourcePacks'; openModModal('curseforge'); });
document.getElementById('profile-btn-sp-modrinth').addEventListener('click',()=>{ profileModMode=true; profilePackMode='shaderPacks'; openModModal('modrinth'); });
document.getElementById('profile-btn-sp-curseforge').addEventListener('click',()=>{ profileModMode=true; profilePackMode='shaderPacks'; openModModal('curseforge'); });

function renderProfilePackList(containerId, key, isMods=false){
  const el=document.getElementById(containerId); el.innerHTML='';
  // Selektionsmodus: Bulk-Checkboxen aktiv, Einzel-Entfernen ausgeblendet (CSS .sel-mode)
  el.classList.toggle('sel-mode', !!(profileBulkSelMode&&profileBulkSelMode[key]));
  const items=editingPackData[key]||[];
  if(!items.length){
    el.innerHTML='<div class="mod-list-empty">'+(isMods?'No mods added yet.':'None added yet.')+'</div>';
    updateProfileBulk(key);
    return;
  }
  if(isMods){
    // Suche und Sortierung für Profile-Mods
    const q = String(profileModSearch||'').toLowerCase();
    let filtered = items.filter((m,i) => {
      if (!q) return true;
      const name = String(m.name||'').toLowerCase();
      const ver  = String(m.version||'').toLowerCase();
      const src  = String(m.source||'').toLowerCase();
      const load = String(m.loader||'').toLowerCase();
      return name.includes(q) || ver.includes(q) || src.includes(q) || load.includes(q);
    });
    filtered.sort((a,b) => {
      let va, vb;
      if (profileModSort === 'name')   { va = String(a.name||'').toLowerCase(); vb = String(b.name||'').toLowerCase(); }
      else if (profileModSort === 'version') { va = String(a.version||'').toLowerCase(); vb = String(b.version||'').toLowerCase(); }
      else if (profileModSort === 'source')  { va = String(a.source||'').toLowerCase(); vb = String(b.source||'').toLowerCase(); }
      else if (profileModSort === 'loader')  { va = String(a.loader||'').toLowerCase(); vb = String(b.loader||'').toLowerCase(); }
      if (va < vb) return -1 * profileModSortDir;
      if (va > vb) return 1 * profileModSortDir;
      return 0;
    });
    if (!filtered.length) {
      el.innerHTML='<div class="mod-list-empty">No mods found.</div>';
      updateProfileBulk(key);
      return;
    }
    // Active mods go left, disabled mods go right.
    const activeItems=[], disabledItems=[];
    filtered.forEach((m,i)=>(m.disabled?disabledItems:activeItems).push({...m,_idx:i}));
    appendItemsChunked(el, [...activeItems, ...disabledItems], (mod,i)=>{
      const isDisabled=mod.disabled;
      const item=document.createElement('div'); item.className='mod-item';
      if(i===activeItems.length && disabledItems.length) item.classList.add('mod-list-sep');
      const op=mod.disabled?'opacity:0.45':'';
      const versionDisplay=mod.mcVersion==='all'?'All versions':`MC ${mod.mcVersion||'?'}`;
      const modVer=mod.version&&mod.version!=='latest'?` · ${mod.version}`:'';
      const lbc={forge:['#f16422','#f1642255'],neoforge:['#ff8800','#ff880055'],quilt:['#cc5599','#cc559955']};
      const cc=lbc[mod.loader]||['#1bd96a','#1bd96a44'];
      const loaderBadge=mod.loader?`<span style="font-size:.7em;padding:.1em .35em;border-radius:999px;border:1px solid ${cc[1]};color:${cc[0]};margin-left:.3em">${mod.loader==='any'?'Any':mod.loader}</span>`:'';
      item.innerHTML=`
        ${profileBulkSelMode.mods?`<label class="mod-selwrap"><input type="checkbox" class="mod-selcheck" data-i="${mod._idx}" ${profileBulkSelection.mods.has(mod._idx)?'checked':''}></label>`:''}
        ${mod.iconUrl?`<img class="mod-icon" src="${mod.iconUrl}" style="${op}">`:'<div class="mod-icon" style="'+op+'"></div>'}
        <div class="mod-info" style="${op}">
          <div class="mod-name">${mod.name||mod}${loaderBadge}${mod.disabled?'<span style="color:#555;font-weight:normal;font-size:.76em"> (disabled)</span>':''}</div>
          <div class="mod-meta">${versionDisplay}${modVer} · ${mod.source||'Modrinth'}</div>
        </div>
        <div class="mod-btns">
          <select class="btn mod-ver-select" data-i="${mod._idx}" style="width:auto;max-width:11em;padding:.22em .4em;font-size:.68em;color:#aaa" title="Mod version"><option value="">${mod.version&&mod.version!=='latest'?mod.version:'Versionâ€¦'}</option></select>
          <label class="mod-switch" title="${mod.disabled?'Enable':'Disable'}"><input type="checkbox" class="mod-toggle" data-i="${mod._idx}" ${mod.disabled?'':'checked'}><span class="slider"></span></span>
          <button class="btn mod-btn mod-remove" data-i="${mod._idx}">Remove</button>
        </div>`;
      return item;
    }).then(()=>{
      el.querySelectorAll('.mod-ver-select').forEach(sel=>{
        const idx=parseInt(sel.dataset.i,10);
        const mod=items[idx];
        if(mod && mod.modrinthId) loadProfileModVersions(sel, mod);
      });
      el.querySelectorAll('.mod-toggle').forEach(btn=>btn.addEventListener('change',()=>{
        const idx=parseInt(btn.dataset.i,10);
        editingPackData[key][idx].disabled=!btn.checked;
        renderProfilePackList(containerId,key,true);
        saveProfileEdits();
      }));
      el.querySelectorAll('.mod-remove').forEach(btn=>btn.addEventListener('click',()=>{
        editingPackData[key].splice(parseInt(btn.dataset.i,10),1);
        renderProfilePackList(containerId,key,true);
        saveProfileEdits();
      }));
      el.querySelectorAll('.mod-ver-select').forEach(sel=>sel.addEventListener('change',()=>{
        const idx=parseInt(sel.dataset.i,10);
        editingPackData[key][idx].version=sel.value||'latest';
        renderProfilePackList(containerId,key,true);
        saveProfileEdits();
      }));
      el.querySelectorAll('.mod-selcheck').forEach(cb=>cb.addEventListener('change',()=>{
        const idx=parseInt(cb.dataset.i,10);
        if(cb.checked) profileBulkSelection.mods.add(idx); else profileBulkSelection.mods.delete(idx);
        updateProfileBulk('mods');
      }));
      updateProfileBulk('mods');
    });
  } else {
    // Datapacks / Resource Packs / Shader Packs: chips like the Client Options RP list
    // Active packs go left, disabled packs go right.
    const profileMC = (editingProfileId ? profiles.find(p=>p.id===editingProfileId)?.mcVersion : null) || 'all';
    const activeItems=[], disabledItems=[];
    items.forEach((item,i)=>{
      const isObj = typeof item==='object' && item!==null;
      const raw = isObj ? (item.name||'') : item;
      let name = isObj ? (item.name||item) : item;
      if(typeof raw==='string' && raw.startsWith('file://')) name = raw.slice(7).split(/[\\/]/).pop()||name;
      (isObj&&item.disabled?disabledItems:activeItems).push({item,name,isObj,i});
    });
    [...activeItems, ...disabledItems].forEach(({item,name,isObj,i})=>{
      const isDisabled=isObj&&item.disabled;
      const tag=document.createElement('span'); tag.className='pack-tag'
        +(activeItems.length&&disabledItems.length&&i===activeItems[0].i?' pack-tag-sep':'');
      if(isDisabled) tag.style.opacity='0.45';
      let verSel='';
      if(key==='resourcePacks'){
        verSel=`<select class="pack-ver-select" data-i="${i}" title="Minecraft version"><option value="all">All</option><option value="${(profileMC||'').replace(/"/g,'&quot;')}">${profileMC||'All'}</option></select>`;
      }
      const selBox=profileBulkSelMode[key]?`<label class="mod-selwrap"><input type="checkbox" class="mod-selcheck" data-i="${i}" ${profileBulkSelection[key].has(i)?'checked':''}></label>`:'';
      tag.innerHTML=`${selBox}<label class="mod-switch" style="align-self:center" title="${isDisabled?'Enable':'Disable'}"><input type="checkbox" class="pack-toggle" data-i="${i}" ${isDisabled?'':'checked'}><span class="slider"></span></span> ${name} ${verSel} <span class="rt" data-i="${i}">✕</span>`;
      const vs=tag.querySelector('.pack-ver-select');
      if(vs) vs.value = isObj ? (item.mcVersion||'all') : 'all';
      if(vs) vs.addEventListener('change',()=>{
        const idx=parseInt(vs.dataset.i,10);
        const cur=editingPackData[key][idx];
        const curIsObj=typeof cur==='object';
        const nm=curIsObj?cur.name:cur;
        if(vs.value==='all'){
          editingPackData[key][idx] = (curIsObj && cur.modrinthId) ? {name:nm,modrinthId:cur.modrinthId} : nm;
        } else {
          editingPackData[key][idx] = Object.assign({name:nm,mcVersion:vs.value}, curIsObj&&cur.modrinthId?{modrinthId:cur.modrinthId}:{});
        }
        renderProfilePackList(containerId,key,false);
        saveProfileEdits();
      });
      tag.querySelector('.pack-toggle')?.addEventListener('change',e=>{
        const idx=parseInt(e.target.dataset.i,10);
        const cur=editingPackData[key][idx];
        if(typeof cur==='object'&&cur!==null){
          cur.disabled=!e.target.checked;
        } else {
          editingPackData[key][idx]={name:cur,disabled:!e.target.checked};
        }
        renderProfilePackList(containerId,key,false);
        saveProfileEdits();
      });
      tag.querySelector('.mod-selcheck')?.addEventListener('change',cb=>{
        const idx=parseInt(cb.target.dataset.i,10);
        const set=profileBulkSelection[key];
        if(cb.target.checked) set.add(idx); else set.delete(idx);
        updateProfileBulk(key);
      });
      tag.querySelector('.rt').addEventListener('click',()=>{ editingPackData[key].splice(i,1); renderProfilePackList(containerId,key,false); saveProfileEdits(); });
      el.appendChild(tag);
    });
    updateProfileBulk(key);
  }
}
function renderPackTags(containerId,key){ renderProfilePackList(containerId,key,false); }

// ── Profil-Mods + Packs: Bulk-Aktionen (alle an/aus + Mehrfachauswahl) ────────
// Auswahl per Checkbox im Selektionsmodus; Aktivieren/Deaktivieren/Entfernen
// greift mit EINEM Klick auf alle gewählten Einträge — für Mods UND
// Datapacks/Resource Packs/Shader Packs. Die Indizes sind Original-Indizes in
// editingPackData[key] (data-i) — nicht die Anzeige (Aktive → Deaktive, bei Mods
// zusätzlich gefiltert/sortiert) —, damit Aktionen das richtige Entry treffen.
const PROFILE_BULK_CFG={
  mods:{bar:'profile-mods-bulkbar',sel:'profile-mods-sel-btn',enAll:'profile-mods-enable-all-btn',disAll:'profile-mods-disable-all-btn',selAll:'profile-mods-selall-btn',enSel:'profile-mods-enable-sel',disSel:'profile-mods-disable-sel',rmSel:'profile-mods-remove-sel',list:'profile-mods-list'},
  datapacks:{bar:'profile-dp-bulkbar',sel:'profile-dp-sel-btn',enAll:'profile-dp-enable-all-btn',disAll:'profile-dp-disable-all-btn',selAll:'profile-dp-selall-btn',enSel:'profile-dp-enable-sel',disSel:'profile-dp-disable-sel',rmSel:'profile-dp-remove-sel',list:'profile-datapacks'},
  resourcePacks:{bar:'profile-rp-bulkbar',sel:'profile-rp-sel-btn',enAll:'profile-rp-enable-all-btn',disAll:'profile-rp-disable-all-btn',selAll:'profile-rp-selall-btn',enSel:'profile-rp-enable-sel',disSel:'profile-rp-disable-sel',rmSel:'profile-rp-remove-sel',list:'profile-resourcepacks'},
  shaderPacks:{bar:'profile-sp-bulkbar',sel:'profile-sp-sel-btn',enAll:'profile-sp-enable-all-btn',disAll:'profile-sp-disable-all-btn',selAll:'profile-sp-selall-btn',enSel:'profile-sp-enable-sel',disSel:'profile-sp-disable-sel',rmSel:'profile-sp-remove-sel',list:'profile-shaderpacks'}
};
let profileBulkSelMode={mods:false,datapacks:false,resourcePacks:false,shaderPacks:false};
let profileBulkSelection={mods:new Set(),datapacks:new Set(),resourcePacks:new Set(),shaderPacks:new Set()};

function profileBulkReset(){
  for(const k of Object.keys(PROFILE_BULK_CFG)){ profileBulkSelMode[k]=false; profileBulkSelection[k].clear(); }
}
function updateProfileBulk(key){
  const cfg=PROFILE_BULK_CFG[key]; if(!cfg) return;
  const bar=document.getElementById(cfg.bar); if(!bar) return;
  const items=(editingPackData&&editingPackData[key])||[];
  if(!items.length){ profileBulkSelMode[key]=false; profileBulkSelection[key].clear(); }
  bar.hidden=!items.length;
  const inSel=profileBulkSelMode[key]&&items.length>0;
  const selBtn=document.getElementById(cfg.sel);
  if(selBtn){
    selBtn.textContent=inSel?t('mods_select_cancel'):t('mods_select');
    selBtn.classList.toggle('active',inSel);
  }
  const enAll=document.getElementById(cfg.enAll);
  const disAll=document.getElementById(cfg.disAll);
  const selAllBtn=document.getElementById(cfg.selAll);
  const enSel=document.getElementById(cfg.enSel);
  const disSel=document.getElementById(cfg.disSel);
  const rmSel=document.getElementById(cfg.rmSel);
  if(enAll) enAll.hidden=inSel;
  if(disAll) disAll.hidden=inSel;
  if(selAllBtn) selAllBtn.hidden=!inSel;
  if(enSel) enSel.hidden=!inSel;
  if(disSel) disSel.hidden=!inSel;
  if(rmSel) rmSel.hidden=!inSel;
  if(inSel&&enSel&&disSel&&rmSel){
    const n=profileBulkSelection[key].size;
    enSel.textContent=t('mods_enable_selected').replace('{n}',n);
    disSel.textContent=t('mods_disable_selected').replace('{n}',n);
    rmSel.textContent=t('mods_remove_selected').replace('{n}',n);
    enSel.disabled=n===0; disSel.disabled=n===0; rmSel.disabled=n===0;
  }
}
function profileBulkFinish(key){
  profileBulkSelection[key].clear(); profileBulkSelMode[key]=false;
  const cfg=PROFILE_BULK_CFG[key]; if(!cfg) return;
  renderProfilePackList(cfg.list,key,key==='mods');
  saveProfileEdits();
}
function profileBulkSetDisabled(key,disabled){
  const arr=editingPackData&&editingPackData[key]; if(!arr) return;
  for(const i of profileBulkSelection[key]){
    const m=arr[i]; if(m===undefined||m===null) continue;
    // Legacy-Strings werden beim Deaktivieren zum Objekt (wie beim Einzel-Toggle).
    if(typeof m==='object') m.disabled=disabled; else arr[i]={name:m,disabled};
  }
  profileBulkFinish(key);
}
function profileBulkRemove(key){
  const arr=editingPackData&&editingPackData[key]; if(!arr) return;
  // Absteigend spliken, damit die Indizes der Vorauswahl stabil bleiben.
  [...profileBulkSelection[key]].sort((a,b)=>b-a).forEach(i=>{ if(arr[i]!==undefined) arr.splice(i,1); });
  profileBulkFinish(key);
}
function profileBulkSetAllDisabled(key,disabled){
  const arr=editingPackData&&editingPackData[key]; if(!arr) return;
  arr.forEach((m,i)=>{ if(typeof m==='object') m.disabled=disabled; else arr[i]={name:m,disabled}; });
  profileBulkFinish(key);
}
Object.keys(PROFILE_BULK_CFG).forEach(key=>{
  const cfg=PROFILE_BULK_CFG[key];
  const q=(id)=>document.getElementById(id);
  q(cfg.sel)?.addEventListener('click',()=>{
    profileBulkSelMode[key]=!profileBulkSelMode[key]; profileBulkSelection[key].clear();
    renderProfilePackList(cfg.list,key,key==='mods');
  });
  q(cfg.selAll)?.addEventListener('click',()=>{
    // Alle aktuell angezeigten Einträge auswählen.
    document.querySelectorAll('#'+cfg.list+' .mod-selcheck').forEach(cb=>{
      cb.checked=true; profileBulkSelection[key].add(parseInt(cb.dataset.i,10));
    });
    updateProfileBulk(key);
  });
  q(cfg.enSel)?.addEventListener('click',()=>profileBulkSetDisabled(key,false));
  q(cfg.disSel)?.addEventListener('click',()=>profileBulkSetDisabled(key,true));
  q(cfg.rmSel)?.addEventListener('click',()=>profileBulkRemove(key));
  q(cfg.enAll)?.addEventListener('click',()=>profileBulkSetAllDisabled(key,false));
  q(cfg.disAll)?.addEventListener('click',()=>profileBulkSetAllDisabled(key,true));
});
window.addPackTag=(inputId,containerId,key)=>{
  const input=document.getElementById(inputId),val=input.value.trim(); if(!val)return;
  if(key==='resourcePacks'){
    const edProfile=profiles.find(p=>p.id===editingProfileId);
    editingPackData[key].push({name:val,mcVersion:edProfile?.mcVersion||'all'});
  } else {
    editingPackData[key].push(val);
  }
  input.value=''; renderPackTags(containerId,key); saveProfileEdits();
};
window.addProfileMod=()=>{
  const input=document.getElementById('profile-mod-input'),val=input.value.trim(); if(!val)return;
  const edProfile=profiles.find(p=>p.id===editingProfileId);
  editingPackData.mods.push({name:val,version:'latest',mcVersion:edProfile?.mcVersion||'latest',source:'Local',iconUrl:'',modrinthId:null,curseforgeId:null,downloadAllVersions:false,disabled:false,loader:edProfile?.modLoader||'fabric'});
  input.value=''; renderProfilePackList('profile-mods-list','mods',true); saveProfileEdits();
};

// â”€â”€ Drag & drop into the profile editor (mods / datapacks / resource / shader) â”€â”€
function wireProfileDropZones(){
  const zones=[
    { id:'profile-split-left',     key:'mods' },
    { id:'profile-datapacks',      key:'datapacks' },
    { id:'profile-resourcepacks',  key:'resourcePacks' },
    { id:'profile-shaderpacks',    key:'shaderPacks' }
  ];
  // Allow file drops from OS into the app (required for Electron)
document.addEventListener('dragover',e=>e.preventDefault());
document.addEventListener('drop',e=>e.preventDefault());

zones.forEach(({id,key})=>{
    const el=document.getElementById(id);
    if(!el) return;
    el.addEventListener('dragover',e=>{ e.preventDefault(); e.stopPropagation(); el.classList.add('drop-active'); console.log("DRAGOVER", id); });
    el.addEventListener('dragleave',e=>{ e.preventDefault(); e.stopPropagation(); el.classList.remove('drop-active'); console.log("DRAGLEAVE", id); });
    el.addEventListener('drop',async e=>{ console.log("DROP", id, key, "editingProfileId:", editingProfileId, "files:", e.dataTransfer?.files);
      e.preventDefault(); e.stopPropagation(); el.classList.remove('drop-active');
      const files=[...(e.dataTransfer?.files||[])];
      if(!files.length) return;
      if(key==='mods'){
        const edProfile=profiles.find(p=>p.id===editingProfileId);
        for (const f of files.filter(f=>/\.jar$/i.test(f.name))) {
          const base=f.path.split(/[\\/]/).pop()||f.path;
          const destName = base.replace(/\s+/g,'_');
          const res = await ipcRenderer.invoke('copy-mod-to-profile', { profileId: editingProfileId, sourcePath: f.path, fileName: destName });
          if (!res.ok) continue;
          editingPackData.mods.push({
            name:base.replace(/\.jar$/i,'').replace(/_/g,' '),
            fileName:destName,
            version:'latest', mcVersion:edProfile?.mcVersion||'latest',
            source:'Local', iconUrl:'', modrinthId:null, curseforgeId:null,
            downloadAllVersions:false, disabled:false,
            loader:edProfile?.modLoader||'fabric', diskPath:res.destPath
          });
        }
        renderProfilePackList('profile-mods-list','mods',true);
      } else {
        files.filter(f=>/\.(zip|mcpack)$/i.test(f.name)).forEach(f=>{
          if(!Array.isArray(editingPackData[key])) editingPackData[key]=[];
          const v='file://'+f.path;
          if(key==='resourcePacks'){
            if(!editingPackData[key].some(e=>(typeof e==='object'?e.name:e)===v)) editingPackData[key].push({name:v,mcVersion:edProfile?.mcVersion||'all'});
          } else if(!editingPackData[key].includes(v)){
            editingPackData[key].push(v);
          }
        });
        renderProfilePackList(id,key,false);
      }
      saveProfileEdits();
    });
  });
}
wireProfileDropZones();

// â”€â”€ Draggable split divider in the profile editor â”€â”€
(function(){
  const divider=document.getElementById('profile-split-divider');
  if(!divider) return;
  const left=document.getElementById('profile-split-left');
  let dragging=false;
  function move(e){
    if(!dragging||!left) return;
    const clientX=e.touches?e.touches[0].clientX:e.clientX;
    const parent=divider.parentElement;
    const rect=parent.getBoundingClientRect();
    let w=((clientX-rect.left)/rect.width)*100;
    w=Math.max(22,Math.min(78,w));
    left.style.width=w+'%';
  }
  divider.addEventListener('mousedown',e=>{ dragging=true; e.preventDefault(); });
  divider.addEventListener('touchstart',e=>{ dragging=true; e.preventDefault(); },{passive:false});
  document.addEventListener('mousemove',move);
  document.addEventListener('touchmove',move,{passive:false});
  document.addEventListener('mouseup',()=>dragging=false);
  document.addEventListener('touchend',()=>dragging=false);
})();

// â”€â”€ Load Modrinth versions into a mod version dropdown â”€â”€
async function loadProfileModVersions(sel, mod){
  if(!sel) return;
  try{
    const edProfile=editingProfileId?profiles.find(p=>p.id===editingProfileId):null;
    const profileLoader=(edProfile?.modLoader||'fabric');
    const profileMC=edProfile?.mcVersion||'';
    const vd=await ipcRenderer.invoke('fetch-json-no-cors', `https://api.modrinth.com/v2/project/${mod.modrinthId}/version`);
    const versions=Array.isArray(vd)?vd:[];
    sel.innerHTML='<option value="">Versionâ€¦</option>';
    const filtered=versions.filter(v=>{
      if(v.version_number===undefined) return false;
      if(profileLoader && profileLoader!=='any' && Array.isArray(v.loaders) && v.loaders.length && !mod.loader){
        if(!v.loaders.includes(profileLoader)) return false;
      }
      if(mod.loader && Array.isArray(v.loaders) && v.loaders.length && mod.loader!=='any'){
        if(!v.loaders.includes(mod.loader)) return false;
      }
      return true;
    });
    const list=filtered.length?filtered:versions;
    for(const v of list){
      const o=document.createElement('option');
      o.value=v.version_number;
      o.textContent=v.version_number+(v.game_versions&&v.game_versions.length?` (${v.game_versions[v.game_versions.length-1]})`:'');
      sel.appendChild(o);
    }
    if(mod.version && mod.version!=='latest' && list.some(v=>v.version_number===mod.version)) sel.value=mod.version;
    else if(mod.version && mod.version!=='latest') sel.value='';
  }catch{ sel.innerHTML='<option value="">Versionâ€¦</option>'; }
}

// ────────────────────────────────────────
// ACCOUNTS
// ────────────────────────────────────────
function renderAccountList(){
  const el=document.getElementById('account-list'); el.innerHTML='';
  if(!accounts.length){el.innerHTML='<div class="mod-list-empty">No accounts.</div>';return;}
  const sorted=[...accounts].sort((a,b)=>(b.id===settings.selectedAccount?1:0)-(a.id===settings.selectedAccount?1:0));
  sorted.forEach(acc=>{
    const item=document.createElement('div');
    item.className='account-item'+(acc.id===settings.selectedAccount?' sel':'');
    item.innerHTML=`<canvas class="account-head-sm" width="32" height="32"></canvas><span class="account-name">${acc.name}</span><span class="account-type">${acc.type}</span><button class="btn account-del" data-id="${acc.id}">✕</button>`;
    item.addEventListener('click',e=>{ if(e.target.classList.contains('account-del'))return; settings.selectedAccount=acc.id; saveSettings(); renderAccountList(); updateSkinDisplay(); updateAccountTabHead(); });
    item.querySelector('.account-del').addEventListener('click',()=>{ accounts=accounts.filter(a=>a.id!==acc.id); if(settings.selectedAccount===acc.id)settings.selectedAccount=accounts[0]?.id||null; ipcRenderer.send('save-accounts',accounts); saveSettings(); renderAccountList(); updateSkinDisplay(); updateAccountTabHead(); });
    drawHead2D(item.querySelector('canvas'),acc.skinUrl,acc.uuid);
    el.appendChild(item);
  });
  updateAccountTabHead();
  renderLaunchRail();
}

function updateAccountTabHead(){
  const acc=getSelectedAccount();
  const canvas=document.getElementById('tb-account-head');
  if(acc&&acc.skinUrl){ canvas.style.display='inline-block'; drawHead2D(canvas,acc.skinUrl,acc.uuid); }
  else{ canvas.style.display='none'; }
  if(typeof syncLoginHistory==='function') syncLoginHistory();
  if(typeof syncOwnerTab==='function') syncOwnerTab();
  if(typeof applyBanState==='function') applyBanState();
}

// Owner-Tab in der Toolbar — nur wenn _OnlySams / CookieMurder31 ausgewählt ist
function syncOwnerTab(){
  const btn=document.getElementById('tb-owner-btn');
  let owner=false;
  try{
    const acc=getSelectedAccount();
    const name=acc&&(acc.name||acc.username||'');
    if(name){ const n=String(name).trim().toLowerCase(); owner=(n==='_onlysams'||n==='cookiemurder31'); }
  }catch(e){ owner=false; }
  if(btn) btn.style.display=owner?'':'none';
  const opg=document.getElementById('owner-page');
  if(!owner){
    if(opg&&opg.classList.contains('active')) showPage('launch-page');
    return;
  }
  if(typeof syncLoginHistory==='function') syncLoginHistory();
  // Offener Owner-Tab live aktualisieren
  if(opg && opg.classList.contains('active') && typeof renderOwnerAccountList==='function'){
    renderOwnerAccountList();
  }
}

// â”€â”€ Owner: Historie aller jemals eingeloggten Minecraft-Accounts â”€â”€
function loginHistKey(u){ return String(u||'').replace(/-/g,'').toLowerCase(); }

function histKey(uuid,name){
  if(uuid) return 'u:'+loginHistKey(uuid);
  return 'n:'+String(name||'').trim().toLowerCase();
}
function entryKey(e){ return histKey(e&&e.uuid, e&&e.name); }

// â”€â”€ Geräteübergreifende Synchronisation (Presence-Server) â”€â”€
function localDevice(){ return { id:String(settings.deviceId||''), name:String(settings.deviceName||'') }; }

function stampLocalDevice(e, ts){
  if(!e) return false;
  const d=localDevice();
  if(!d.id) return false;
  if(!e.devices||typeof e.devices!=='object') e.devices={};
  const cur=e.devices[d.id]||(e.devices[d.id]={});
  let changed=false;
  if(d.name&&cur.name!==d.name){ cur.name=d.name; changed=true; }
  const t=ts||Date.now();
  if(!cur.first){ cur.first=t; changed=true; }
  if(t>(cur.last||0)){ cur.last=t; changed=true; }
  return changed;
}

function mergeDeviceMap(e, devs){
  if(!e||!devs||typeof devs!=='object') return false;
  if(!e.devices||typeof e.devices!=='object') e.devices={};
  let changed=false;
  Object.keys(devs).forEach(id=>{
    const r=devs[id]; if(!r||typeof r!=='object') return;
    const d=e.devices[id]||(e.devices[id]={});
    if(r.name&&r.name!==d.name){ d.name=r.name; changed=true; }
    if((r.last||0)>(d.last||0)){ d.last=r.last; changed=true; }
    if(r.first&&(!d.first||r.first<d.first)){ d.first=r.first; changed=true; }
  });
  return changed;
}

function accountDeviceList(e){
  const out=[];
  if(!e||!e.devices||typeof e.devices!=='object') return out;
  const me=String(settings.deviceId||'');
  Object.keys(e.devices).forEach(id=>{
    const d=e.devices[id]||{};
    out.push({ id, name:String(d.name||id.slice(0,8)), last:Number(d.last)||0, isLocal:id===me });
  });
  out.sort((a,b)=>(b.last||0)-(a.last||0));
  return out;
}

function accountOnOtherDevice(e){
  const me=String(settings.deviceId||'');
  return accountDeviceList(e).some(d=>!d.isLocal);
}

function postRemoteLogin(e, local){
  if(!e||(!e.uuid&&!e.name)) return Promise.resolve();
  try{
    const payload={ uuid:e.uuid||'', username:e.name||'', first:e.first||0, last:e.last||0, logins:e.logins||0 };
    // Ohne explizites Flag selbst entscheiden: Account liegt auf diesem Gerät,
    // wenn er in der lokalen accounts-Liste vorkommt (z.B. republishAll).
    const isLocal=(typeof local==='boolean')?local:(accounts||[]).some(a=>entryKey(a)===entryKey(e));
    if(isLocal && settings.deviceId){
      if(stampLocalDevice(e)) { try{ saveSettings(); }catch(err){} }
      payload.deviceId=settings.deviceId; payload.deviceName=settings.deviceName||'';
    }
    return ipcRenderer.invoke('logins-post',payload).then(r=>{
      if(r&&r.ok && !e.remote){ e.remote=true; try{ saveSettings(); }catch(err){} }
    }).catch(()=>{});
  }catch(err){ return Promise.resolve(); }
}

function mergeRemoteLogins(list){
  if(!Array.isArray(list)||!list.length) return false;
  if(!Array.isArray(settings.loginHistory)) settings.loginHistory=[];
  let changed=false;
  list.forEach(r=>{
    if(!r||(!r.uuid&&!r.username)) return;
    const key=histKey(r.uuid,r.username);
    let e=settings.loginHistory.find(x=>entryKey(x)===key);
    if(!e){
      settings.loginHistory.push({uuid:r.uuid||'',name:r.username||'',type:'Microsoft',skinUrl:'',first:r.first||null,last:r.last||null,logins:r.logins||0,remote:true,devices:{}});
      e=settings.loginHistory[settings.loginHistory.length-1];
      changed=true;
    }else{
      if(r.uuid&&!e.uuid){ e.uuid=r.uuid; changed=true; }
      if(r.username&&!e.name){ e.name=r.username; changed=true; }
      if(r.first&&(!e.first||r.first<e.first)){ e.first=r.first; changed=true; }
      if(r.last&&r.last>(e.last||0)){ e.last=r.last; changed=true; }
      if((r.logins||0)>(e.logins||0)){ e.logins=r.logins; changed=true; }
      if(!e.remote){ e.remote=true; changed=true; }
    }
    if(mergeDeviceMap(e, r.devices)) changed=true;
  });
  return changed;
}

async function fetchRemoteLogins(){
  try{
    const r=await ipcRenderer.invoke('logins-fetch');
    if(!r||!Array.isArray(r.logins)) return;
    const list=r.logins;
    if(mergeRemoteLogins(list)){
      saveSettings();
      const opg=document.getElementById('owner-page');
      if(opg&&opg.classList.contains('active')&&typeof renderOwnerAccountList==='function') renderOwnerAccountList();
    }
  }catch(err){}
}

function postRemoteBan(b){
  if(!b) return Promise.resolve();
  const key=banEntryKey(b);
  if(!key||key==='n:') return Promise.resolve();
  try{
    return ipcRenderer.invoke('bans-post',{
      key, uuid:b.uuid||'', name:b.name||'', reason:b.reason||'',
      by:b.by||'', start:b.start||0, end:b.end||null,
      disabled: Array.isArray(b.disabled)?b.disabled:undefined
    }).then(r=>{
      if(r&&r.ok && !b.remote){ b.remote=true; try{ saveSettings(); }catch(err){} }
    }).catch(()=>{});
  }catch(err){ return Promise.resolve(); }
}

function removeRemoteBan(key){
  if(!key) return;
  try{ ipcRenderer.invoke('bans-remove',{key}).catch(()=>{}); }catch(err){}
}

function mergeRemoteBans(list){
  if(!Array.isArray(list)) return false;
  if(!Array.isArray(settings.bans)) settings.bans=[];
  let changed=false;
  const remoteKeys=new Set();
  list.forEach(b=>{ if(b){ const k=banEntryKey(b); if(k) remoteKeys.add(k); } });
  // Vom Server entfernte (unbannte) Remote-Bans lokal aufräumen
  const before=settings.bans.length;
  settings.bans=settings.bans.filter(x=>!(x&&x.remote&&!remoteKeys.has(banEntryKey(x))));
  if(settings.bans.length!==before) changed=true;
  list.forEach(b=>{
    if(!b) return;
    const key=banEntryKey(b);
    if(!key) return;
    const e=settings.bans.find(x=>banEntryKey(x)===key);
    if(!e){
      settings.bans.push({key,uuid:b.uuid||'',name:b.name||'',reason:b.reason||'',by:b.by||'',start:b.start||0,end:b.end||null,disabled:Array.isArray(b.disabled)?b.disabled:undefined,remote:true});
      changed=true;
    }else{
      if(!e.remote){ e.remote=true; changed=true; }
      // Deaktivierungsliste vom Server übernehmen (Owner kann sie geändert haben)
      if(Array.isArray(b.disabled)){
        const cur=Array.isArray(e.disabled)?e.disabled.join(','):'';
        if(cur!==b.disabled.join(',')){ e.disabled=b.disabled.slice(); changed=true; }
      }
    }
  });
  return changed;
}

async function fetchRemoteBans(){
  try{
    const r=await ipcRenderer.invoke('bans-fetch');
    if(!r||!Array.isArray(r.bans)) return;
    const list=r.bans;
    if(mergeRemoteBans(list)){
      saveSettings();
      if(typeof applyBanState==='function') applyBanState();
      const opg=document.getElementById('owner-page');
      if(opg&&opg.classList.contains('active')&&typeof renderOwnerAccountList==='function') renderOwnerAccountList();
    }
  }catch(err){}
}

async function refreshRemote(){
  // Lokal erstellte, noch nicht bestätigte Daten erneut senden (z.B. Server war offline)
  try{
    const pendingBans=(settings.bans||[]).filter(b=>b&&!b.remote);
    if(pendingBans.length) await Promise.all(pendingBans.map(b=>postRemoteBan(b)));
  }catch(err){}
  try{
    const pendingLogins=(settings.loginHistory||[]).filter(e=>e&&!e.remote&&(e.uuid||e.name));
    if(pendingLogins.length) await Promise.all(pendingLogins.map(e=>postRemoteLogin(e)));
  }catch(err){}
  await fetchRemoteLogins();
  await fetchRemoteBans();
}

// Beim Start ALLE lokalen Daten erneut senden. Heilt einen gewischten
// Server-Speicher (Render Free Tier hat keine persistente Platte) selbst.
async function republishAll(){
  try{
    const logins=(settings.loginHistory||[]).filter(e=>e&&(e.uuid||e.name));
    if(logins.length) await Promise.all(logins.map(e=>postRemoteLogin(e)));
  }catch(err){}
  try{
    const bans=(settings.bans||[]);
    if(bans.length) await Promise.all(bans.map(b=>postRemoteBan(b)));
  }catch(err){}
}

function syncLoginHistory(){
  try{
    if(!Array.isArray(settings.loginHistory)) settings.loginHistory=[];
    const now=Date.now();
    let changed=false;
    let postTarget=null;
    let postLocal=false;
    const upsert=a=>{
      if(!a||(!a.uuid&&!a.name)) return;
      let e=settings.loginHistory.find(x=>entryKey(x)===entryKey(a));
      if(!e){
        e={uuid:a.uuid||'',name:a.name||'',type:a.type||'Microsoft',skinUrl:a.skinUrl||'',first:now,last:now,logins:1,devices:{}};
        settings.loginHistory.push(e); changed=true; postTarget=e; postLocal=true;
        if(stampLocalDevice(e, now)) changed=true;
      }else{
        if(a.uuid&&!e.uuid){ e.uuid=a.uuid; changed=true; }
        if(a.name&&a.name!==e.name){ e.name=a.name; changed=true; }
        if(a.type&&a.type!==e.type){ e.type=a.type; changed=true; }
        if(a.skinUrl&&!e.skinUrl){ e.skinUrl=a.skinUrl; changed=true; }
        if(!e.first){ e.first=now; changed=true; }
        if(!e.logins){ e.logins=1; changed=true; }
      }
    };
    (accounts||[]).forEach(upsert);
    let sel=null;
    try{ sel=(typeof getSelectedAccount==='function')?getSelectedAccount():null; }catch(err){}
    if(sel){
      upsert(sel);
      const e=settings.loginHistory.find(x=>entryKey(x)===entryKey(sel));
      if(e && now-(e.last||0)>5*60*1000){
        e.last=now; e.logins=(e.logins||1)+1; changed=true; postTarget=e; postLocal=true;
        if(stampLocalDevice(e, now)) changed=true;
      }
      else if(e && !e.remote){ postTarget=e; }
    }
    if(changed) saveSettings();
    // Neu eingeloggten Account an den Server melden (geräteübergreifend)
    if(postTarget) postRemoteLogin(postTarget, postLocal);
  }catch(err){}
}

function fmtLoginTime(ts){
  if(!ts) return '—';
  try{ return new Date(ts).toLocaleString(); }catch(err){ return ''; }
}

// â”€â”€ Owner: Bans â”€â”€
let _banTarget=null;

function banEntryKey(b){ return b?(b.key||histKey(b.uuid,b.name)):null; }

function getActiveBan(acc){
  try{
    if(!acc||!Array.isArray(settings.bans)) return null;
    const k=entryKey(acc);
    if(!k) return null;
    const now=Date.now();
    for(const b of settings.bans){
      if(!b) continue;
      if(banEntryKey(b)!==k) continue;
      if(b.end&&b.end<=now) continue;
      return b;
    }
  }catch(err){}
  return null;
}

// â”€â”€ Was ein Bann deaktivieren kann â”€â”€
// Standard (wenn nichts gewählt wurde): Launch + Bug-Reports.
const BAN_DEFAULT_DISABLED=['launch','bugreport'];
const BAN_FEATURES=[
  { key:'launch',    label:'Minecraft starten (Launch & Instanzen)' },
  { key:'bugreport', label:'Bug-Reports' },
  { key:'servers',   label:'Server-Tab' },
  { key:'logs',      label:'Logs-Tab' },
  { key:'capes',     label:'Capes-Tab' },
  { key:'features',  label:'Features-Tab' },
  { key:'mods',      label:'Client Options (Mods)' },
  { key:'profiles',  label:'Profile-Tab' },
  { key:'account',   label:'Account-Tab (Wechsel/Login)' },
  { key:'settings',  label:'Einstellungen' },
];
const BAN_FEATURE_PAGE={
  bugreport:'bugreport-page', servers:'servers-page', logs:'logs-page', capes:'cape-page',
  features:'features-page', mods:'mods-page', profiles:'profiles-page',
  account:'account-page', settings:'settings-page'
};

function banDisabledList(ban){
  if(!ban) return [];
  if(Array.isArray(ban.disabled) && ban.disabled.length) return ban.disabled.slice();
  return BAN_DEFAULT_DISABLED.slice();
}

function banFeatureTargets(key){
  const out=[];
  if(key==='launch'){ const lb=document.getElementById('launch-btn'); if(lb) out.push(lb); return out; }
  const page=BAN_FEATURE_PAGE[key];
  if(!page) return out;
  document.querySelectorAll('.tb-btn[data-page="'+page+'"]').forEach(el=>out.push(el));
  const fab=document.querySelector('#settings-fab');
  if(key==='settings' && fab) out.push(fab);
  return out;
}

// Ist die Aktion "Minecraft starten" durch den aktiven Bann gesperrt?
function launchBlockedByBan(){
  const ban=selectedBan();
  if(!ban) return false;
  return banDisabledList(ban).includes('launch');
}

function banPageBlocked(pageId){
  const ban=selectedBan();
  if(!ban) return false;
  const disabled=banDisabledList(ban);
  for(const f of BAN_FEATURES){
    if(BAN_FEATURE_PAGE[f.key]===pageId) return disabled.includes(f.key);
  }
  return false;
}

function banDurationHours(){
  const amtEl=document.getElementById('ban-custom-amount');
  const unitEl=document.getElementById('ban-custom-unit');
  const raw=amtEl?String(amtEl.value||'').trim():'';
  if(raw!==''){
    const amt=parseFloat(raw);
    if(isNaN(amt)||amt<=0) return null;
    const u=(unitEl&&unitEl.value)||'h';
    const mult=u==='min'?(1/60):u==='d'?24:u==='w'?168:1;
    return amt*mult;
  }
  const h=parseInt((document.getElementById('ban-duration')||{}).value,10);
  return isNaN(h)?24:h;
}

function updateBanDurationPreview(){
  const el=document.getElementById('ban-duration-preview');
  if(!el) return;
  const h=banDurationHours();
  if(h===null){
    el.textContent='Bitte eine Zahl gröÎer 0 eingeben (oder das Preset oben lassen).';
    el.style.color='#f88';
    return;
  }
  el.style.color='#999';
  if(!(h>0)){ el.textContent='Bannt permanent.'; return; }
  el.textContent='Bannt bis '+fmtLoginTime(Date.now()+h*3600*1000);
}

function renderBanFeatureChoices(){
  const box=document.getElementById('ban-features');
  if(!box||box.dataset.built) return;
  box.innerHTML='';
  BAN_FEATURES.forEach(f=>{
    const id='ban-feat-'+f.key;
    const lab=document.createElement('label');
    lab.style.cssText='display:flex;align-items:center;gap:.45em;cursor:pointer;user-select:none';
    const cb=document.createElement('input');
    cb.type='checkbox'; cb.id=id; cb.value=f.key;
    cb.style.cssText='accent-color:#f44;width:1em;height:1em';
    const sp=document.createElement('span');
    sp.textContent=f.label;
    lab.appendChild(cb); lab.appendChild(sp);
    box.appendChild(lab);
  });
  box.dataset.built='1';
}

function setBanFeatureChoices(list){
  const keys=(Array.isArray(list)&&list.length)?list:BAN_DEFAULT_DISABLED;
  BAN_FEATURES.forEach(f=>{
    const cb=document.getElementById('ban-feat-'+f.key);
    if(cb) cb.checked=keys.includes(f.key);
  });
}

function selectedBanFeatureKeys(){
  const keys=[];
  BAN_FEATURES.forEach(f=>{
    const cb=document.getElementById('ban-feat-'+f.key);
    if(cb&&cb.checked) keys.push(f.key);
  });
  return keys;
}

function openBanModal(e){
  _banTarget=e;
  const ov=document.getElementById('ban-modal');
  if(!ov) return;
  const nm=document.getElementById('ban-account-name');
  if(nm) nm.textContent=e&&e.name||'?';
  const r=document.getElementById('ban-reason'); if(r) r.value='';
  const d=document.getElementById('ban-duration'); if(d) d.value='24';
  const ca=document.getElementById('ban-custom-amount'); if(ca) ca.value='';
  const cu=document.getElementById('ban-custom-unit'); if(cu) cu.value='h';
  const err=document.getElementById('ban-error'); if(err) err.textContent='';
  // Vorhandenen Bann vorbelegen (falls Account schon gebannt ist)
  let existing=null;
  try{ existing=e?getActiveBan(e):null; }catch(err2){}
  renderBanFeatureChoices();
  setBanFeatureChoices(existing?banDisabledList(existing):BAN_DEFAULT_DISABLED);
  updateBanDurationPreview();
  ov.style.display='flex';
  if(r) setTimeout(()=>r.focus(),50);
}

function closeBanModal(){
  const ov=document.getElementById('ban-modal');
  if(ov) ov.style.display='none';
  _banTarget=null;
}

function confirmBan(){
  if(!_banTarget) return;
  const reasonEl=document.getElementById('ban-reason');
  const err=document.getElementById('ban-error');
  const reason=(reasonEl&&reasonEl.value||'').trim();
  if(!reason){ if(err) err.textContent='Grund ist erforderlich.'; if(reasonEl) reasonEl.focus(); return; }
  const dur=banDurationHours();
  if(dur===null){ if(err) err.textContent='Ungültige eigene Dauer — Zahl gröÎer 0 eingeben.'; const ca=document.getElementById('ban-custom-amount'); if(ca) ca.focus(); return; }
  const now=Date.now();
  let by='';
  try{ const a=getSelectedAccount(); by=(a&&(a.name||a.username))||''; }catch(e){}
  const disabled=selectedBanFeatureKeys();
  if(!disabled.length){ if(err) err.textContent='Mindestens eine Funktion zum Deaktivieren wählen.'; return; }
  const entry={ key:entryKey(_banTarget), uuid:_banTarget.uuid||'', name:_banTarget.name||'', reason, by, start:now, end: dur>0 ? now+dur*3600*1000 : null, disabled, remote:false };
  if(!Array.isArray(settings.bans)) settings.bans=[];
  settings.bans=settings.bans.filter(b=>banEntryKey(b)!==entry.key);
  settings.bans.push(entry);
  saveSettings();
  if(typeof postRemoteBan==='function') postRemoteBan(entry);
  closeBanModal();
  renderOwnerAccountList();
  applyBanState();
}

function unbanAccount(acc){
  if(!Array.isArray(settings.bans)) return;
  const k=entryKey(typeof acc==='string'?{uuid:acc}:acc);
  settings.bans=settings.bans.filter(b=>banEntryKey(b)!==k);
  saveSettings();
  if(typeof removeRemoteBan==='function') removeRemoteBan(k);
  renderOwnerAccountList();
  applyBanState();
}

async function deleteOwnerAccount(acc){
  const k=entryKey(typeof acc==='string'?{uuid:acc}:acc);
  if(!confirm('Account wirklich aus der Owner-Liste entfernen?\n\n'+(acc.name||acc.uuid||'Unbekannt'))) return;
  if(Array.isArray(settings.loginHistory)){
    settings.loginHistory=settings.loginHistory.filter(x=>entryKey(x)!==k);
  }
  saveSettings();
  try{ await ipcRenderer.invoke('delete-account', acc); }catch(e){ console.error('[DELETE-ACCOUNT]', e.message); }
  renderOwnerAccountList();
}

// Discord-Einladung für Bann-Appeals
const BAN_APPEAL_DISCORD='https://discord.gg/dd5R3nDQc';
var _banNoticeAcceptedKey=null;

function selectedBan(){
  try{ const acc=getSelectedAccount(); return acc?getActiveBan(acc):null; }catch(err){ return null; }
}

function launchAllowed(){
  return !launchBlockedByBan();
}

function enableLaunchBtn(){
  const lb=document.getElementById('launch-btn');
  if(lb && launchAllowed()) lb.disabled=false;
  if(lb && !launchAllowed()) lb.disabled=true;
}

function banNoticeKey(ban){
  return ban?((banEntryKey(ban)||'')+'|'+(ban.start||0)):null;
}

function showBanNotice(ban){
  const ov=document.getElementById('ban-notice-modal');
  if(!ov||!ban) return;
  const r=document.getElementById('ban-notice-reason');
  if(r){ r.textContent=ban.reason||'—'; r.title=ban.reason||''; }
  const e=document.getElementById('ban-notice-end');
  if(e) e.textContent=ban.end?fmtLoginTime(ban.end):'Permanent';
  // Liste der gesperrten Funktionen
  const fl=document.getElementById('ban-notice-features');
  if(fl){
    const names=banDisabledList(ban).map(k=>{ const f=BAN_FEATURES.find(x=>x.key===k); return f?f.label:k; });
    fl.textContent=names.length?names.join(', '):'—';
    fl.title=fl.textContent;
  }
  ov.style.display='flex';
}

function applyBanState(){
  const ban=selectedBan();
  const disabled=ban?new Set(banDisabledList(ban)):new Set();
  const txt=ban?('Gebannt: '+ban.reason+(ban.end?' · bis '+fmtLoginTime(ban.end):' · permanent')):'';

  // Alle Funktionen zurücksetzen und die gewählten sperren
  BAN_FEATURES.forEach(f=>{
    const off=disabled.has(f.key);
    banFeatureTargets(f.key).forEach(el=>el.classList.toggle('tb-disabled',off));
  });
  // Launch-Knopf: echtes disabled-Attribut (blockt auch programmatische Klicks)
  const lb=document.getElementById('launch-btn');
  if(lb){ lb.disabled=disabled.has('launch'); lb.title=disabled.has('launch')?txt:''; }
  if(ban){ const st=document.getElementById('status'); if(st) st.textContent=txt; }

  // Wenn aktuell eine gesperrte Seite offen ist -> weg navigieren
  const active=document.querySelector('.page.active');
  if(active && banPageBlocked(active.id)){
    let target='launch-page';
    for(const p of ['launch-page','mods-page','profiles-page','cape-page','logs-page','servers-page','features-page','account-page']){
      if(!banPageBlocked(p)){ target=p; break; }
    }
    showPage(target);
  }

  // Ban-Overlay: erscheint für jeden (neuen) Bann, bis akzeptiert
  const key=banNoticeKey(ban);
  if(ban && _banNoticeAcceptedKey!==key){
    const ov=document.getElementById('ban-notice-modal');
    if(ov && ov.style.display!=='flex') showBanNotice(ban);
  }
  if(!ban && _banNoticeAcceptedKey){
    _banNoticeAcceptedKey=null;
    const ov=document.getElementById('ban-notice-modal');
    if(ov && ov.style.display==='flex') ov.style.display='none';
  }
}

(function bindBanNoticeUI(){
  const acc=document.getElementById('ban-notice-accept');
  const d=document.getElementById('ban-notice-discord');
  if(acc) acc.addEventListener('click',()=>{
    _banNoticeAcceptedKey=banNoticeKey(selectedBan());
    const ov=document.getElementById('ban-notice-modal');
    if(ov) ov.style.display='none';
  });
  if(d) d.addEventListener('click',()=>{
    try{ shell.openExternal(BAN_APPEAL_DISCORD); }catch(err){}
  });
})();

(function bindBanUI(){
  const c=document.getElementById('ban-confirm');
  const x=document.getElementById('ban-modal-close');
  const y=document.getElementById('ban-cancel');
  const r=document.getElementById('ban-reason');
  const d=document.getElementById('ban-duration');
  const ca=document.getElementById('ban-custom-amount');
  const cu=document.getElementById('ban-custom-unit');
  if(c) c.addEventListener('click',confirmBan);
  if(x) x.addEventListener('click',closeBanModal);
  if(y) y.addEventListener('click',closeBanModal);
  if(r) r.addEventListener('keydown',ev=>{ if(ev.key==='Enter'){ ev.preventDefault(); confirmBan(); } });
  if(d) d.addEventListener('change',updateBanDurationPreview);
  if(ca) ca.addEventListener('input',updateBanDurationPreview);
  if(cu) cu.addEventListener('change',updateBanDurationPreview);
  renderBanFeatureChoices();
})();

// Hauptprozess hat einen Launch trotz Bann verhindert -> Overlay zeigen
try{
  ipcRenderer.on('launch-blocked', ()=>{
    try{ applyBanState(); }catch(err){}
    try{
      const ban=selectedBan();
      if(ban){ const ov=document.getElementById('ban-notice-modal'); if(ov) showBanNotice(ban); }
    }catch(err){}
  });
}catch(err){}

// ─── Owner: Liste filtern (Alle / Andere Geräte / Gebannt) ───
let _ownerFilter='all';
let _ownerSearch='';
let _ownerDeleteMode=false;
let _ownerSelected=new Set();

function updateOwnerFilterBtns(){
  const active=document.getElementById('owner-filter-active');
  const ban=document.getElementById('owner-filter-banned');
  let acc='#7c6cf0';
  try{ acc=getComputedStyle(document.documentElement).getPropertyValue('--acc').trim()||acc; }catch(err){}
  if(active){
    const on=_ownerFilter==='active';
    active.style.background=on?acc:'';
    active.style.borderColor=on?acc:'';
    active.style.color=on?'#fff':'';
  }
  if(ban){
    const on=_ownerFilter==='banned';
    let n=0;
    try{ n=(settings.loginHistory||[]).filter(x=>getActiveBan(x)).length; }catch(err){}
    ban.textContent='Gebannt ('+n+')';
    ban.style.background=on?'#f44':'';
    ban.style.borderColor=on?'#f44':'#f4444455';
    ban.style.color=on?'#fff':'#f44';
  }
}

function setOwnerFilter(f){
  _ownerFilter=(f==='banned')?'banned':'active';
  updateOwnerFilterBtns();
  renderOwnerAccountList();
}

(function bindOwnerFilterUI(){
  const active=document.getElementById('owner-filter-active');
  const ban=document.getElementById('owner-filter-banned');
  if(active) active.addEventListener('click',()=>setOwnerFilter('active'));
  if(ban) ban.addEventListener('click',()=>setOwnerFilter('banned'));
  const search=document.getElementById('owner-search');
  if(search) search.addEventListener('input',()=>{ _ownerSearch=search.value||''; renderOwnerAccountList(); });
  const delMode=document.getElementById('owner-delete-mode');
  const delBar=document.getElementById('owner-delete-bar');
  const selAll=document.getElementById('owner-select-all');
  const selCount=document.getElementById('owner-sel-count');
  const delSelBtn=document.getElementById('owner-delete-selected');
  if(delMode){
    delMode.addEventListener('click',()=>{
      _ownerDeleteMode=!_ownerDeleteMode;
      if(delBar) delBar.style.display=_ownerDeleteMode?'flex':'none';
      if(delMode) delMode.style.background='#f44';
      else delMode.style.background='';
      _ownerSelected.clear();
      renderOwnerAccountList();
    });
  }
  if(selAll){
    selAll.addEventListener('change',()=>{
      const list=document.getElementById('owner-account-list');
      const boxes=list?list.querySelectorAll('.owner-cb'):[];
      if(selAll.checked){ boxes.forEach(b=>{ _ownerSelected.add(b.value); b.checked=true; }); }
      else { _ownerSelected.clear(); boxes.forEach(b=>b.checked=false); }
      updateSelCount();
    });
  }
  if(delSelBtn){
    delSelBtn.addEventListener('click',async()=>{
      if(_ownerSelected.size===0) return;
      if(!confirm(_ownerSelected.size+' Account(s) wirklich löschen?')) return;
      const toDelete=(settings.loginHistory||[]).filter(x=>_ownerSelected.has(entryKey(x)));
      for(const acc of toDelete){ try{ await ipcRenderer.invoke('delete-account', acc); }catch(e){ console.error('[DELETE-ACCOUNT]', e.message); } }
      let n=0;
      settings.loginHistory=(settings.loginHistory||[]).filter(x=>{
        const k=entryKey(x);
        if(_ownerSelected.has(k)){ n++; return false; }
        return true;
      });
      saveSettings();
      _ownerSelected.clear();
      if(selAll) selAll.checked=false;
      renderOwnerAccountList();
      if(n>0) alert(n+' Account(s) gelöscht.');
    });
  }
  const of=document.getElementById('owner-open-folder');
  if(of) of.addEventListener('click',()=>{ ipcRenderer.invoke('open-app-data-folder'); });
})();

function renderOwnerAccountList(){
  const el=document.getElementById('owner-account-list');
  const empty=document.getElementById('owner-account-empty');
  if(!el) return;
  syncLoginHistory();
  updateOwnerFilterBtns();
  let list=(settings.loginHistory||[]).slice().sort((a,b)=>(b.last||0)-(a.last||0));
  if(_ownerFilter==='banned') list=list.filter(x=>getActiveBan(x));
  const q=String(_ownerSearch||'').trim().toLowerCase();
  if(q){
    const qn=q.replace(/[^a-z0-9]/g,'');
    list=list.filter(x=>{
      const name=String(x.name||'').toLowerCase();
      const uuid=loginHistKey(x.uuid||'');
      return name.includes(q) || (qn && uuid.includes(qn));
    });
  }
  el.innerHTML='';
  if(empty) empty.textContent=q?'Kein Account gefunden.'
    :((_ownerFilter==='banned')?'Keine gebannten Accounts.':'Noch keine Logins aufgezeichnet.');
  if(!list.length){
    el.style.display='none';
    if(empty) empty.style.display='block';
    return;
  }
  el.style.display='';
  if(empty) empty.style.display='none';
  list.forEach(e=>{
    const ban=getActiveBan(e);
    const k=entryKey(e);
    const item=document.createElement('div');
    item.className='account-item';
    item.style.cursor='default';
    if(ban){ item.style.borderColor='#f4444466'; }
    const info=document.createElement('span');
    info.style.cssText='display:flex;flex-direction:column;min-width:0';
    const nm=document.createElement('span');
    nm.className='account-name';
    nm.textContent=e.name||'?';
    if(ban) nm.style.color='#f66';
    const meta=document.createElement('span');
    meta.style.cssText='font-size:.68em;color:#666;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    const other=accountOnOtherDevice(e);
    meta.textContent=(e.last||e.first)
      ? ('zuletzt: '+fmtLoginTime(e.last)+' · erstmals: '+fmtLoginTime(e.first)+(other?' · anderes Gerät':''))
      : 'noch nie auf diesem Gerät eingeloggt';
    if(other && !ban) meta.style.color='#c98a3a';
    if(ban){
      meta.style.color='#f88';
      const dis=banDisabledList(ban).map(k=>{ const f=BAN_FEATURES.find(x=>x.key===k); return f?f.label.split(' (')[0]:k; }).join(', ');
      meta.textContent='GEBANNT '+(ban.end?('bis '+fmtLoginTime(ban.end)):'(permanent)')+' · Grund: '+ban.reason+(dis?' · Gesperrt: '+dis:'');
      meta.title=meta.textContent;
    }
    info.appendChild(nm); info.appendChild(meta);
    const type=document.createElement('span');
    type.className='account-type';
    type.style.marginLeft='auto';
    type.textContent=e.type||'Microsoft';
    const uuid=document.createElement('span');
    uuid.style.cssText='font-size:.65em;color:#555;max-width:9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    uuid.textContent=e.uuid?loginHistKey(e.uuid).slice(0,8):'—';
    uuid.title=e.uuid||'';
    const banBtn=document.createElement('button');
    banBtn.className='btn btn-sm';
    banBtn.style.cssText='margin-left:.5em;flex:0 0 auto;border-color:#f4444444;color:#f44';
    banBtn.textContent='Ban';
    banBtn.title='Account bannen';
    banBtn.addEventListener('click',ev=>{ ev.stopPropagation(); openBanModal(e); });
    item.appendChild(info); item.appendChild(type); item.appendChild(uuid); item.appendChild(banBtn);
    if(ban){
      const unbanBtn=document.createElement('button');
      unbanBtn.className='btn btn-sm';
      unbanBtn.style.cssText='margin-left:.35em;flex:0 0 auto;border-color:#1bd96a66;color:#1bd96a';
      unbanBtn.textContent='Unban';
      unbanBtn.title='Ban aufheben';
      unbanBtn.addEventListener('click',ev=>{ ev.stopPropagation(); unbanAccount(e); });
      item.appendChild(unbanBtn);
    }
    const delBtn=document.createElement('button');
    delBtn.className='btn btn-sm';
    delBtn.style.cssText='margin-left:.35em;flex:0 0 auto;border-color:#f4444466;color:#f44'+(_ownerDeleteMode?'display:none;':'');
    delBtn.textContent='Löschen';
    delBtn.title='Account aus der Liste entfernen';
    delBtn.addEventListener('click',ev=>{ ev.stopPropagation(); deleteOwnerAccount(e); });
    item.appendChild(delBtn);
    if(_ownerDeleteMode){
      const cb=document.createElement('input');
      cb.type='checkbox';
      cb.className='owner-cb';
      cb.value=k;
      cb.checked=_ownerSelected.has(k);
      cb.style.cssText='margin-right:.5em;flex:0 0 auto';
      cb.addEventListener('change',ev=>{
        ev.stopPropagation();
        if(cb.checked) _ownerSelected.add(k);
        else _ownerSelected.delete(k);
        const selAll=document.getElementById('owner-select-all');
        const boxes=document.querySelectorAll('.owner-cb');
        if(selAll) selAll.checked=boxes.length>0 && Array.from(boxes).every(b=>b.checked);
        updateSelCount();
      });
      item.insertBefore(cb, item.firstChild);
    }
    // Kopf
    const cv=document.createElement('canvas');
    cv.className='account-head-sm'; cv.width=32; cv.height=32;
    item.insertBefore(cv,info);
    if(typeof drawHead2D==='function'){
      drawHead2D(cv,e.skinUrl,e.uuid);
    }else if(e.uuid){
      cv.style.display='none';
      const im=new Image();
      im.crossOrigin='anonymous';
      im.src='https://crafatar.com/avatars/'+loginHistKey(e.uuid)+'?size=32&overlay';
      im.style.cssText='width:32px;height:32px;image-rendering:pixelated;border-radius:.15em';
      im.onload=()=>{ if(cv.parentNode) cv.parentNode.insertBefore(im,cv); };
      im.onerror=()=>{};
    }else{
      cv.style.display='none';
    }
    el.appendChild(item);
  });
  if(_ownerDeleteMode){
    const delBar=document.getElementById('owner-delete-bar');
    if(delBar) delBar.style.display='flex';
    const selCount=document.getElementById('owner-sel-count');
    if(selCount) selCount.textContent=_ownerSelected.size+' gewählt';
  }
}

function updateSelCount(){
  const selCount=document.getElementById('owner-sel-count');
  if(selCount) selCount.textContent=_ownerSelected.size+' gewählt';
}

function updateSkinDisplay(){
  const acc = getSelectedAccount();
  const label = document.getElementById('skin-name-display');
  if(acc){
    label.textContent = acc.name || 'No account';
    skinModel = acc.skinModel || 'classic';
    if(acc.skinUrl){
      loadSkinTexture(acc.skinUrl);
      addSkinToList(acc.skinUrl, acc.name || 'Player', true);
    } else {
      buildSkinMesh(null);
    }
    loadSkinCape();
  } else {
    label.textContent = 'No account';
    skinModel = 'classic';
    buildSkinMesh(null);
    loadSkinCape();
  }
}

function drawHead2D(canvas,skinUrl,fallbackUuid){
  const ctx=canvas.getContext('2d'); ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='#555'; ctx.fillRect(0,0,canvas.width,canvas.height);
  if(!skinUrl){
    if(fallbackUuid) loadCrafatarHead(canvas,fallbackUuid);
    return;
  }
  const img=new Image(); img.crossOrigin='anonymous';
  img.onload=()=>{ ctx.imageSmoothingEnabled=false; ctx.drawImage(img,8,8,8,8,0,0,canvas.width,canvas.height); ctx.drawImage(img,40,8,8,8,0,0,canvas.width,canvas.height); };
  img.onerror=()=>{ if(fallbackUuid) loadCrafatarHead(canvas,fallbackUuid); };
  img.src=skinUrl;
}

function loadCrafatarHead(canvas,uuid){
  const ctx=canvas.getContext('2d');
  const im=new Image(); im.crossOrigin='anonymous';
  im.onload=()=>{ ctx.imageSmoothingEnabled=false; ctx.drawImage(im,0,0,canvas.width,canvas.height); };
  im.src='https://crafatar.com/avatars/'+loginHistKey(uuid)+'?size='+canvas.width+'&overlay';
}

// Microsoft login
async function loginMicrosoft(btn){
  btn=btn||document.getElementById('btn-add-ms');
  btn.textContent='Opening login...'; btn.disabled=true;
  document.getElementById('status').textContent='Opening Microsoft login...';
  try {
    const result=await ipcRenderer.invoke('login-microsoft');
    if(result.error){
      const msg='Login failed: '+result.error;
      document.getElementById('status').textContent=msg;
      alert(msg);
      btn.textContent='+ Microsoft'; btn.disabled=false;
      return;
    }
    const id='acc_'+Date.now();
    accounts.push({id,name:result.name,uuid:result.uuid,type:'Microsoft',accessToken:result.accessToken,refreshToken:result.refreshToken,skinUrl:result.skinUrl,skinModel:result.skinModel||'classic'});
    if(!settings.selectedAccount)settings.selectedAccount=id;
    ipcRenderer.send('save-accounts',accounts); saveSettings(); renderAccountList(); updateSkinDisplay();
    document.getElementById('status').textContent='⍓ Logged in as '+result.name;
  } catch(e) {
    document.getElementById('status').textContent='Login error: '+e.message;
  }
  btn.textContent='+ Microsoft'; btn.disabled=false;
}
document.getElementById('btn-add-ms').addEventListener('click',()=>loginMicrosoft(document.getElementById('btn-add-ms')));

function getSelectedAccount(){ return accounts.find(a=>a.id===settings.selectedAccount)||accounts[0]||null; }

// ────────────────────────────────────────
// SKIN 3D
// ────────────────────────────────────────
let skinTexture=null, skinModel='classic', threeScene=null, threeRenderer=null, threeCamera=null, skinMeshGroup=null;
let skinCapeTexture=null, skinCapeToken=0, skinCapeSolid=false, skinCapeW=64, skinCapeH=32;
let skin3DDrag={active:false,startX:0,startY:0,rotY:0,rotX:0};
let currentRotY=30, currentRotX=10;

function init3DSkin(){
  const wrap=document.getElementById('skin3d-wrap');
  if(!wrap||!window.THREE){setTimeout(init3DSkin,200);return;}
  const W=wrap.clientWidth||200, H=wrap.clientHeight||300;
  threeScene=new THREE.Scene();
  threeCamera=new THREE.PerspectiveCamera(35,W/H,0.1,100);
  threeCamera.position.set(0,0.6,13.5);
  threeCamera.lookAt(0,-0.35,0);
  threeRenderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
  threeRenderer.setSize(W,H);
  threeRenderer.setClearColor(0x000000,0);
  threeRenderer.setPixelRatio(window.devicePixelRatio||1);
  wrap.innerHTML='';
  wrap.appendChild(threeRenderer.domElement);
  threeRenderer.domElement.style.width='100%';
  threeRenderer.domElement.style.height='100%';
  threeScene.add(new THREE.AmbientLight(0xffffff,0.7));
  const d1=new THREE.DirectionalLight(0xffffff,0.8); d1.position.set(2,4,3); threeScene.add(d1);
  const d2=new THREE.DirectionalLight(0xaabbff,0.3); d2.position.set(-2,-1,-2); threeScene.add(d2);
  skinMeshGroup=new THREE.Group(); threeScene.add(skinMeshGroup); buildSkinMesh(null);
  skinMeshGroup.scale.set(0.8,0.8,0.8);
  wrap.addEventListener('mousedown',e=>{skin3DDrag.active=true;skin3DDrag.startX=e.clientX;skin3DDrag.startY=e.clientY;skin3DDrag.rotY=currentRotY;skin3DDrag.rotX=currentRotX;wrap.style.cursor='grabbing';});
  document.addEventListener('mousemove',e=>{if(!skin3DDrag.active)return;currentRotY=skin3DDrag.rotY+(e.clientX-skin3DDrag.startX)*0.6;currentRotX=Math.max(-35,Math.min(35,skin3DDrag.rotX+(e.clientY-skin3DDrag.startY)*0.3));});
  document.addEventListener('mouseup',()=>{skin3DDrag.active=false;wrap.style.cursor='grab';});
  wrap.addEventListener('wheel',e=>{e.preventDefault();threeCamera.position.z=Math.max(5,Math.min(25,threeCamera.position.z+e.deltaY*0.01));},{passive:false});
  wrap.addEventListener('touchstart',e=>{const t=e.touches[0];skin3DDrag.active=true;skin3DDrag.startX=t.clientX;skin3DDrag.startY=t.clientY;skin3DDrag.rotY=currentRotY;skin3DDrag.rotX=currentRotX;});
  wrap.addEventListener('touchmove',e=>{const t=e.touches[0];if(!skin3DDrag.active)return;currentRotY=skin3DDrag.rotY+(t.clientX-skin3DDrag.startX)*0.6;currentRotX=Math.max(-35,Math.min(35,skin3DDrag.rotX+(t.clientY-skin3DDrag.startY)*0.3));e.preventDefault();},{passive:false});
  wrap.addEventListener('touchend',()=>{skin3DDrag.active=false;});
  const ro=new ResizeObserver(()=>{const w=wrap.clientWidth,h=wrap.clientHeight;if(w>0&&h>0){threeRenderer.setSize(w,h);threeCamera.aspect=w/h;threeCamera.updateProjectionMatrix();}});
  ro.observe(wrap);
  let skinFocused = true;
  document.addEventListener('visibilitychange',()=>{ skinFocused = !document.hidden; });
  let lastSkinRender = 0;
  (function loop(t){
    requestAnimationFrame(loop);
    const interval = skinFocused ? 33 : 100;
    if(t - lastSkinRender < interval) return;
    lastSkinRender = t;
    if(skinMeshGroup){skinMeshGroup.rotation.y=currentRotY*Math.PI/180;skinMeshGroup.rotation.x=currentRotX*Math.PI/180;threeRenderer.render(threeScene,threeCamera);}
  })(0);
}

function makeUV(sx,sy,sw,sh){const u0=sx/64,u1=(sx+sw)/64,v0=1-sy/64,v1=1-(sy+sh)/64;return{u0,u1,v0,v1};}

function applyFaceUV(geo,faces){
  const uv=geo.attributes.uv;
  for(let fi=0;fi<6;fi++){const f=faces[fi],i=fi*4;uv.setXY(i,f.u0,f.v0);uv.setXY(i+1,f.u1,f.v0);uv.setXY(i+2,f.u0,f.v1);uv.setXY(i+3,f.u1,f.v1);}
  uv.needsUpdate=true;
}

function skinBox(gw,gh,gd,px,py,pz,tex,fFront,fBack,fTop,fBottom,fLeft,fRight){
  const geo=new THREE.BoxGeometry(gw,gh,gd);
  if(tex){
    const mat=new THREE.MeshLambertMaterial({map:tex,transparent:true,alphaTest:0.05});
    applyFaceUV(geo,[fRight,fLeft,fTop,fBottom,fFront,fBack]);
    const m=new THREE.Mesh(geo,mat); m.position.set(px,py,pz); return m;
  }
  const m=new THREE.Mesh(geo,new THREE.MeshLambertMaterial({color:0x888888})); m.position.set(px,py,pz); return m;
}

function uv(sx,sy,sw,sh){return makeUV(sx,sy,sw,sh);}

// Cape strip inside a 64x32 cape texture (same rect renderCape3D uses)
function capeCropRect(img){
  return (img.width===64&&img.height===32)?{sx:1,sy:1,sw:10,sh:16}:{sx:0,sy:0,sw:11,sh:17};
}

// Solid 3D cape for the standard 64x32 cape layout: all six faces with real thickness.
// Regions match the cape editor: BACK 1,1 / FRONT 12,1 / TOP 1,0 / BOTTOM 12,0 /
// LEFT 0,1 / RIGHT 11,1. CapeTexture has flipY=true, so v=1 is the image TOP.
function makeSkinCapeSolid(tex,W,H){
  const U=0.25, CW=U*10, CH=U*16, CT=U*0.8;
  const R=(sx,sy,sw,sh)=>({u0:sx/W,u1:(sx+sw)/W,vT:1-sy/H,vB:1-(sy+sh)/H});
  const grp=new THREE.Group();
  // drape: edges curl toward the body (+z), middle bows away from it
  const bend=(x,y,z)=>{
    const fv=Math.min(1,Math.max(0,(CH/2-y)/CH));
    const edge=Math.pow(Math.min(1,Math.abs(2*x/CW)),2);
    // keep the forward edge curl small enough that the cape never reaches the jacket
    return z+edge*CT*0.5*fv-Math.sin(fv*Math.PI)*U*0.35;
  };
  function face(segW,segH,rect,place){
    const pos=[],uvs=[],idx=[];
    for(let j=0;j<=segH;j++)for(let i=0;i<=segW;i++){
      const fu=i/segW, fv=j/segH, p=place(fu,fv);
      // bend() only offsets z — push all THREE components, not one scalar
      pos.push(p[0],p[1],bend(p[0],p[1],p[2]));
      uvs.push(rect.u0+(rect.u1-rect.u0)*(p[3]?1-fu:fu), rect.vT+(rect.vB-rect.vT)*fv);
    }
    for(let j=0;j<segH;j++)for(let i=0;i<segW;i++){const a=j*(segW+1)+i,b=a+1,c=a+segW+1,d=c+1;idx.push(a,b,c,b,d,c);}
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
    g.setIndex(idx); g.computeVertexNormals();
    grp.add(new THREE.Mesh(g,new THREE.MeshLambertMaterial({map:tex,transparent:true,alphaTest:0.05,side:THREE.DoubleSide})));
  }
  const X=fu=>(fu-0.5)*CW, Y=fv=>CH/2-fv*CH, ZF=CT/2, ZB=-CT/2;
  // The outer face is authored as seen from BEHIND, and the inner face as seen from
  // the front, so the two halves need opposite u direction -> mirror flags are swapped.
  face(6,8,R(1,1,10,16), (fu,fv)=>[X(fu),Y(fv),ZB,1]);              // BACK (outer)  mirror
  face(6,8,R(12,1,10,16),(fu,fv)=>[X(fu),Y(fv),ZF,0]);              // FRONT (inner) no mirror
  // side strips: the cape is worn on the back, so seen from behind the character's
  // left lands on the viewer's RIGHT (+X) -> texture column 0 belongs to +X
  face(2,8,R(11,1,1,16), (fu,fv)=>[-CW/2,Y(fv),ZB+(ZF-ZB)*fu,0]);   // RIGHT (-X)
  face(2,8,R(0,1,1,16),  (fu,fv)=>[ CW/2,Y(fv),ZF-(ZF-ZB)*fu,0]);   // LEFT  (+X)
  face(6,2,R(1,0,10,1),  (fu,fv)=>[X(fu), CH/2,ZF-(ZF-ZB)*fv,0]);   // TOP
  face(6,2,R(12,0,10,1), (fu,fv)=>[X(fu),-CH/2,ZB+(ZF-ZB)*fv,0]);   // BOTTOM
  grp.position.set(0,U*18-CH/2,-U*3.45);
  grp.userData.skinCape=true;
  return grp;
}

// Fallback for non-64x32 cape textures (no known face layout -> single draped sheet).
function makeSkinCapeDrape(tex){
  const U=0.25, CW=U*10, CH=U*16, TOP=U*18;
  const segsW=6, segsH=8, v2=[],u2=[],ix=[];
  for(let j=0;j<=segsH;j++)for(let i=0;i<=segsW;i++){
    const fu=i/segsW, fv=j/segsH;
    const edge=Math.pow(Math.abs(fu-0.5)*2,2);
    v2.push((fu-0.5)*CW, TOP-fv*CH, -U*2.7-Math.sin(fv*Math.PI)*U*0.5+edge*U*0.4*fv);
    u2.push(1-fu, 1-fv);
  }
  for(let j=0;j<segsH;j++)for(let i=0;i<segsW;i++){const a=j*(segsW+1)+i,b=a+1,c=a+segsW+1,d=c+1;ix.push(a,b,c,b,d,c);}
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(v2,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(u2,2));
  g.setIndex(ix); g.computeVertexNormals();
  return new THREE.Mesh(g,new THREE.MeshLambertMaterial({map:tex,transparent:true,alphaTest:0.05,side:THREE.DoubleSide}));
}

function makeSkinCape(tex,solid,W,H){
  const m=solid?makeSkinCapeSolid(tex,W,H):makeSkinCapeDrape(tex);
  m.userData.skinCape=true;
  return m;
}

// Equipped cape = saved custom cape UNLESS it is disabled (main.js:1047 drops the
// custom resource pack from the launch options then), otherwise the ACTIVE Mojang cape.
function loadSkinCape(){
  const token=++skinCapeToken;
  const apply=img=>{
    if(token!==skinCapeToken)return;
    if(skinCapeTexture){skinCapeTexture.dispose();skinCapeTexture=null;}
    skinCapeSolid=false;
    if(img){
      const official=img.width===64&&img.height===32;
      let src=img;
      if(!official){
        const c=capeCropRect(img);
        const cv=document.createElement('canvas'); cv.width=c.sw; cv.height=c.sh;
        const g=cv.getContext('2d'); g.imageSmoothingEnabled=false;
        g.drawImage(img,c.sx,c.sy,c.sw,c.sh,0,0,c.sw,c.sh);
        src=cv;
      }
      const t=new THREE.CanvasTexture(src);
      t.magFilter=THREE.NearestFilter; t.minFilter=THREE.NearestFilter; t.generateMipmaps=false;
      skinCapeTexture=t; skinCapeSolid=official; skinCapeW=src.width; skinCapeH=src.height;
    }
    buildSkinMesh(skinTexture);
  };
  (async()=>{
    try{
      const st=await ipcRenderer.invoke('get-custom-cape-state').catch(()=>null);
      const customOff=!!st?.disabled;
      if(!customOff){
        const saved=await ipcRenderer.invoke('load-custom-cape');
        if(saved){ const i=new Image(); i.onload=()=>apply(i); i.onerror=()=>apply(null); i.src=saved; return; }
      }
      const url=await getEquippedCapeUrl();
      if(!url){apply(null);return;}
      const src=String(url).replace(/^http:\/\//,'https://');
      const dataUrl=await ipcRenderer.invoke('fetch-image-dataurl',src).catch(()=>null);
      const i=new Image(); i.onload=()=>apply(i); i.onerror=()=>apply(null); i.src=dataUrl||src;
    }catch{ apply(null); }
  })();
}

function buildSkinMesh(tex){
  if(!skinMeshGroup)return;
  // dispose geometry+materials, but NEVER material.map (shared skin/cape textures)
  while(skinMeshGroup.children.length){
    const c=skinMeshGroup.children[0];
    c.traverse(o=>{
      if(o.geometry)o.geometry.dispose();
      if(o.material){const ms=Array.isArray(o.material)?o.material:[o.material];for(const m of ms)if(m)m.dispose();}
    });
    skinMeshGroup.remove(c);
  }
  const U=0.25;
  const isSlim=skinModel==='slim';
  const armW=isSlim?3:4;
  const armX=isSlim?5.5:6;
  // HEAD — centered at Y=22px (5.5 units), flush against body top
  const hg=new THREE.Group(); hg.position.set(0,U*22,0);
  hg.add(skinBox(U*8,U*8,U*8,0,0,0,tex,uv(8,8,8,8),uv(24,8,8,8),uv(8,0,8,8),uv(16,0,8,8),uv(16,8,8,8),uv(0,8,8,8)));
  if(tex){{const ov=skinBox(U*9,U*9,U*9,0,0,0,tex,uv(40,8,8,8),uv(56,8,8,8),uv(40,0,8,8),uv(48,0,8,8),uv(48,8,8,8),uv(32,8,8,8));ov.renderOrder=1;hg.add(ov);}}
  skinMeshGroup.add(hg);
  // BODY — centered at Y=12px (3 units)
  skinMeshGroup.add(skinBox(U*8,U*12,U*4,0,U*12,0,tex,uv(20,20,8,12),uv(32,20,8,12),uv(20,16,8,4),uv(28,16,8,4),uv(28,20,4,12),uv(16,20,4,12)));
  // JACKET (body outer layer)
  if(tex){{const j=skinBox(U*8.5,U*12.5,U*4.5,0,U*12,0,tex,uv(20,36,8,12),uv(32,36,8,12),uv(20,32,8,4),uv(28,32,8,4),uv(28,36,4,12),uv(16,36,4,12));j.renderOrder=1;skinMeshGroup.add(j);}}
  // RIGHT ARM — centered at Y=12px (3 units), X=-armX (character's right is -X)
  skinMeshGroup.add(skinBox(U*armW,U*12,U*4,-U*armX,U*12,0,tex,uv(44,20,armW,12),uv(44+armW+4,20,armW,12),uv(44,16,armW,4),uv(44+armW,16,armW,4),uv(44-4,20,armW,12),uv(44+armW,20,armW,12)));
  // RIGHT SLEEVE (right arm outer layer)
  if(tex){{const s=skinBox(U*(armW+.5),U*12.5,U*4.5,-U*armX,U*12,0,tex,uv(44,36,armW,12),uv(44+armW+4,36,armW,12),uv(44,32,armW,4),uv(44+armW,32,armW,4),uv(44-4,36,armW,12),uv(44+armW,36,armW,12));s.renderOrder=1;skinMeshGroup.add(s);}}
  // LEFT ARM — centered at Y=12px (3 units), X=+armX
  skinMeshGroup.add(skinBox(U*armW,U*12,U*4,U*armX,U*12,0,tex,uv(36,52,armW,12),uv(36+armW+4,52,armW,12),uv(36,48,armW,4),uv(36+armW,48,armW,4),uv(36+armW,52,armW,12),uv(36-4,52,armW,12)));
  // LEFT SLEEVE (left arm outer layer)
  if(tex){{const s=skinBox(U*(armW+.5),U*12.5,U*4.5,U*armX,U*12,0,tex,uv(52,52,armW,12),uv(52+armW+4,52,armW,12),uv(52,48,armW,4),uv(52+armW,48,armW,4),uv(52+armW,52,armW,12),uv(52-4,52,armW,12));s.renderOrder=1;skinMeshGroup.add(s);}}
  // RIGHT LEG — centered at Y=0px (0 units), X=-2px (-0.5 units)
  skinMeshGroup.add(skinBox(U*4,U*12,U*4,-U*2,0,0,tex,uv(4,20,4,12),uv(12,20,4,12),uv(4,16,4,4),uv(8,16,4,4),uv(0,20,4,12),uv(8,20,4,12)));
  // RIGHT PANTS (right leg outer layer)
  if(tex){{const p=skinBox(U*4.5,U*12.5,U*4.5,-U*2,0,0,tex,uv(4,36,4,12),uv(12,36,4,12),uv(4,32,4,4),uv(8,32,4,4),uv(0,36,4,12),uv(8,36,4,12));p.renderOrder=1;skinMeshGroup.add(p);}}
  // LEFT LEG — centered at Y=0px (0 units), X=+2px (0.5 units)
  skinMeshGroup.add(skinBox(U*4,U*12,U*4,U*2,0,0,tex,uv(20,52,4,12),uv(28,52,4,12),uv(20,48,4,4),uv(24,48,4,4),uv(24,52,4,12),uv(16,52,4,12)));
  // LEFT PANTS (left leg outer layer)
  if(tex){{const p=skinBox(U*4.5,U*12.5,U*4.5,U*2,0,0,tex,uv(4,52,4,12),uv(12,52,4,12),uv(4,48,4,4),uv(8,48,4,4),uv(8,52,4,12),uv(0,52,4,12));p.renderOrder=1;skinMeshGroup.add(p);}}
  // CAPE — hanging off the back, only if an equipped cape texture loaded
  if(skinCapeTexture) skinMeshGroup.add(makeSkinCape(skinCapeTexture,skinCapeSolid,skinCapeW,skinCapeH));
  // Center the whole model vertically (body center at origin)
  skinMeshGroup.position.set(0,-U*12,0);
}

function detectSlimFromTexture(img){
  try{
    const c=document.createElement('canvas');c.width=64;c.height=64;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    const d=ctx.getImageData(0,0,64,64).data;
    const px=(x,y)=>d[(y*64+x)*4+3];
    // Slim arm bottom is at (47,16); classic has nothing at (47,16) since classic arm bottom starts at x=48
    if(px(47,16)>0) return 'slim';
    return 'classic';
  }catch{return 'classic';}
}

function loadSkinTexture(url){
  if(!window.THREE)return;
  function detectAndSave(img){
    const detected=detectSlimFromTexture(img);
    skinModel=detected;
    const acc=getSelectedAccount();
    if(acc&&acc.skinModel!==detected){acc.skinModel=detected;ipcRenderer.send('save-accounts',accounts);}
  }
  if(url.startsWith('data:')){
    const img=new Image();
    img.onload=()=>{const c=document.createElement('canvas');c.width=img.width;c.height=img.height;c.getContext('2d').drawImage(img,0,0);const t=new THREE.CanvasTexture(c);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;skinTexture=t;detectAndSave(img);buildSkinMesh(t);};
    img.src=url;
  } else {
    new THREE.TextureLoader().load(url,t=>{
      t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;skinTexture=t;
      const img=new Image();img.crossOrigin='anonymous';
      img.onload=()=>{detectAndSave(img);buildSkinMesh(t);};
      img.onerror=()=>buildSkinMesh(t);
      img.src=url;
    },undefined,()=>{});
  }
}

function drawDefaultAvatar(){}
function drawSkin3D(){}

function renderCape3D(targetCanvas,capeUrl){
  const W=targetCanvas.width||200,H=targetCanvas.height||280;
  const capeSrc=String(capeUrl||'').replace(/^http:\/\//,'https://');
  const ctx2=targetCanvas.getContext('2d');
  let loadedImg=null;
  function capeCrop(img){
    const official=img.width===64&&img.height===32;
    return official?{sx:1,sy:1,sw:10,sh:16}:{sx:0,sy:0,sw:11,sh:17};
  }
  function drawFlatCape(img){
    try{
      ctx2.clearRect(0,0,W,H);
      ctx2.imageSmoothingEnabled=false;
      const c=img?capeCrop(img):{sx:0,sy:0,sw:11,sh:17};
      const sw=c.sw,sh=c.sh;
      // fit the strip inside the canvas WITHOUT distorting it
      const scale=Math.min((W*0.6)/sw,(H*0.55)/sh);
      const dw=sw*scale,dh=sh*scale;
      const dx=(W-dw)/2,dy=(H-dh)/2;
      if(img){
        ctx2.drawImage(img,c.sx,c.sy,sw,sh,dx,dy,dw,dh);
        return;
      }
      ctx2.fillStyle='#3a3a3a';
      ctx2.beginPath();
      ctx2.moveTo(dx,dy+dh);
      ctx2.quadraticCurveTo(dx+dw/2,dy-dh*0.15,dx+dw,dy+dh);
      ctx2.closePath();
      ctx2.fill();
      ctx2.strokeStyle='#555';ctx2.lineWidth=2;ctx2.stroke();
    }catch(e){}
  }
  function isBlank(){
    try{
      const cx=W/2,cy=H/2,r=Math.max(2,Math.round(Math.min(W,H)*0.14));
      for(const f of [[0,0],[-0.4,0],[0.4,0],[0,0.4],[-0.3,-0.3],[0.3,0.3]]){
        const d=ctx2.getImageData(Math.round(cx+f[0]*r),Math.round(cy+f[1]*r),1,1).data;
        if(d[3]>0)return false;
      }
      return true;
    }catch(e){ return true; }
  }
  function try3D(){
    if(!window.THREE){ drawFlatCape(loadedImg); return; }
    let renderer;
    try{
      renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
    }catch(e){ drawFlatCape(loadedImg); return; }
    renderer.setSize(W,H);renderer.setClearColor(0x000000,0);renderer.setPixelRatio(1);
    try{
      const scene=new THREE.Scene();
      const camera=new THREE.PerspectiveCamera(30,W/H,0.1,100);
      // A cape strip is 10x16px — keep that ratio or the pixels get stretched
      const CW=2.0,CH=CW*16/10;
      // frame the cape so it fits both axes without distorting it
      const tanV=Math.tan(THREE.MathUtils.degToRad(15));
      const distV=(CH*0.72)/tanV;
      const distH=(CW*0.72)/(tanV*(W/H));
      camera.position.set(0,0,Math.max(distV,distH));
      camera.lookAt(0,0,0);
      scene.add(new THREE.AmbientLight(0xffffff,0.8));
      const dl=new THREE.DirectionalLight(0xffffff,0.6);dl.position.set(3,5,4);scene.add(dl);
      const dl2=new THREE.DirectionalLight(0x8888ff,0.3);dl2.position.set(-3,-1,-2);scene.add(dl2);
      function makeDrapeBack(){
        const segsW=8,segsH=12;
        const v2=[],u2=[],ix=[];
        // v is flipped: CanvasTexture has flipY=true, so v=1 is the image TOP.
        // The j=0 row sits at y=+CH/2 (model top) and must therefore get v=1.
        for(let j=0;j<=segsH;j++){const fv=j/segsH;for(let i=0;i<=segsW;i++){const ft=i/segsW;v2.push((ft-0.5)*CW,CH*0.5-fv*CH,-0.2+Math.sin(fv*Math.PI)*0.2+Math.sin(ft*Math.PI)*0.08*fv);u2.push(1-ft,1-fv);}}
        for(let j=0;j<segsH;j++)for(let i=0;i<segsW;i++){const a=j*(segsW+1)+i,b=a+1,c=a+segsW+1,d=c+1;ix.push(a,b,c,b,d,c);}
        const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(v2,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(u2,2));g.setIndex(ix);g.computeVertexNormals();return g;
      }
      function cropCape(sx,sy,sw,sh){
        const c=document.createElement('canvas');c.width=sw;c.height=sh;
        const ctx=c.getContext('2d');ctx.imageSmoothingEnabled=false;
        ctx.drawImage(loadedImg,sx,sy,sw,sh,0,0,sw,sh);
        const t=new THREE.CanvasTexture(c);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.generateMipmaps=false;return t;
      }
      const cc=capeCrop(loadedImg);
      const backTex=cropCape(cc.sx,cc.sy,cc.sw,cc.sh);
      const back=new THREE.Mesh(makeDrapeBack(),new THREE.MeshLambertMaterial({map:backTex,side:THREE.DoubleSide}));
      const grp=new THREE.Group();scene.add(grp);grp.add(back);grp.position.set(0,0,0);
      renderer.render(scene,camera);
      ctx2.imageSmoothingEnabled=false;
      ctx2.clearRect(0,0,W,H);
      ctx2.drawImage(renderer.domElement,0,0);
      if(isBlank()) drawFlatCape(loadedImg);
    }catch(e){
      drawFlatCape(loadedImg);
    }
    try{ renderer.dispose(); }catch(e){}
  }
  ipcRenderer.invoke('fetch-image-dataurl',capeSrc).then(dataUrl=>{
    const img=new Image();
    img.onload=()=>{ loadedImg=img; try3D(); };
    img.onerror=()=>{ drawFlatCape(null); };
    img.src=dataUrl;
  }).catch(()=>{
    const img=new Image();
    img.onload=()=>{ loadedImg=img; try3D(); };
    img.onerror=()=>{ drawFlatCape(null); };
    img.src=capeSrc;
  });
}

function initCape3D(wrap, capeUrl){
  if(!window.THREE){wrap.innerHTML='<div style="padding:2rem;color:#888">Loading 3D...</div>';setTimeout(()=>initCape3D(wrap,capeUrl),300);return;}
  const W=140,H=160;
  const scene=new THREE.Scene();
  const camera=new THREE.PerspectiveCamera(30,W/H,0.1,100);
  camera.position.set(0,0,6);
  camera.lookAt(0,0,0);
  const renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
  renderer.setSize(W,H);
  renderer.setClearColor(0x000000,0);
  renderer.setPixelRatio(1);
  wrap.innerHTML='';
  wrap.appendChild(renderer.domElement);
  renderer.domElement.style.width='100%';
  renderer.domElement.style.height='100%';
  renderer.domElement.style.imageRendering='pixelated';
  scene.add(new THREE.AmbientLight(0xffffff,0.8));
  const dl=new THREE.DirectionalLight(0xffffff,0.6);dl.position.set(3,5,4);scene.add(dl);
  const dl2=new THREE.DirectionalLight(0x8888ff,0.3);dl2.position.set(-3,-1,-2);scene.add(dl2);
  const capeGroup=new THREE.Group();scene.add(capeGroup);
  const capeMat=new THREE.MeshLambertMaterial({color:0xcccccc,side:THREE.DoubleSide});
  const capeFront=new THREE.Mesh(new THREE.PlaneGeometry(2.0,4.0),capeMat);
  capeGroup.add(capeFront);

  new THREE.TextureLoader().load(capeUrl,(fullTex)=>{
    const img=fullTex.image;
    function cropCape(sx,sy,sw,sh){
      const c=document.createElement('canvas');c.width=sw;c.height=sh;
      const ctx=c.getContext('2d');ctx.imageSmoothingEnabled=false;
      ctx.drawImage(img,sx,sy,sw,sh,0,0,sw,sh);
      const t=new THREE.CanvasTexture(c);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.generateMipmaps=false;return t;
    }
    function makeDrape(){
      const segsW=8,segsH=12,CW=2.0,CH=4.0;
      const v2=[],u2=[],ix=[];
      for(let j=0;j<=segsH;j++){const fv=j/segsH;for(let i=0;i<=segsW;i++){const ft=i/segsW;v2.push((ft-0.5)*CW,CH*0.5-fv*CH,Math.sin(fv*Math.PI)*0.2+Math.sin(ft*Math.PI)*0.08*fv);u2.push(ft,fv);}}
      for(let j=0;j<segsH;j++)for(let i=0;i<segsW;i++){const a=j*(segsW+1)+i,b=a+1,c=a+segsW+1,d=c+1;ix.push(a,c,b,b,c,d);}
      const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(v2,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(u2,2));g.setIndex(ix);g.computeVertexNormals();return g;
    }
    function makeDrapeBack(){
      const segsW=8,segsH=12,CW=2.0,CH=4.0;
      const v2=[],u2=[],ix=[];
      for(let j=0;j<=segsH;j++){const fv=j/segsH;for(let i=0;i<=segsW;i++){const ft=i/segsW;v2.push((ft-0.5)*CW,CH*0.5-fv*CH,-0.2+Math.sin(fv*Math.PI)*0.2+Math.sin(ft*Math.PI)*0.08*fv);u2.push(ft,fv);}}
      for(let j=0;j<segsH;j++)for(let i=0;i<segsW;i++){const a=j*(segsW+1)+i,b=a+1,c=a+segsW+1,d=c+1;ix.push(a,b,c,b,d,c);}
      const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(v2,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(u2,2));g.setIndex(ix);g.computeVertexNormals();return g;
    }
    const official=img.width===64&&img.height===32;
    const frontTex=official?cropCape(12,1,10,16):cropCape(11,0,11,17);
    capeFront.geometry.dispose();capeFront.geometry=makeDrape();
    capeFront.material=new THREE.MeshLambertMaterial({map:frontTex,side:THREE.DoubleSide});
    const backTex=official?cropCape(1,1,10,16):cropCape(0,0,11,17);
    const capeBack=new THREE.Mesh(makeDrapeBack(),new THREE.MeshLambertMaterial({map:backTex,side:THREE.DoubleSide}));
    capeGroup.add(capeBack);
  },undefined,()=>{});
  capeGroup.rotation.y=Math.PI;

  let drag={active:false,sx:0,sy:0,ry:30,rx:10};
  let rY=30,rX=10;
  wrap.addEventListener('mousedown',e=>{drag.active=true;drag.sx=e.clientX;drag.sy=e.clientY;drag.ry=rY;drag.rx=rX;wrap.style.cursor='grabbing';});
  document.addEventListener('mousemove',e=>{if(!drag.active)return;rY=drag.ry+(e.clientX-drag.sx)*0.7;rX=Math.max(-40,Math.min(40,drag.rx+(e.clientY-drag.sy)*0.4));});
  document.addEventListener('mouseup',()=>{drag.active=false;if(wrap.isConnected)wrap.style.cursor='grab';});
  wrap.addEventListener('wheel',e=>{e.preventDefault();camera.position.z=Math.max(3,Math.min(12,camera.position.z+e.deltaY*0.005));},{passive:false});
  wrap.addEventListener('touchstart',e=>{const t=e.touches[0];drag.active=true;drag.sx=t.clientX;drag.sy=t.clientY;drag.ry=rY;drag.rx=rX;});
  wrap.addEventListener('touchmove',e=>{const t=e.touches[0];if(!drag.active)return;rY=drag.ry+(t.clientX-drag.sx)*0.7;rX=Math.max(-40,Math.min(40,drag.rx+(t.clientY-drag.sy)*0.4));e.preventDefault();},{passive:false});
  wrap.addEventListener('touchend',()=>{drag.active=false;});
  let capeFocused=true;
  document.addEventListener('visibilitychange',()=>{capeFocused=!document.hidden;});
  let lastRender=0;
  (function loop(t){
    requestAnimationFrame(loop);
    if(t-lastRender<(capeFocused?33:100))return;lastRender=t;
    if(wrap.isConnected){
      capeGroup.rotation.y=rY*Math.PI/180;capeGroup.rotation.x=rX*Math.PI/180;
      renderer.render(scene,camera);
    }
  })(0);
}


function saveMods(){ ipcRenderer.send('save-mods',installedMods); }

// Copy logs
document.getElementById('copy-logs-btn').addEventListener('click',()=>{
  const lines=[...document.getElementById('logs-container').querySelectorAll('.log-line')].map(l=>l.textContent).join('\n');
  navigator.clipboard.writeText(lines).then(()=>{
    const btn=document.getElementById('copy-logs-btn'); btn.textContent='⍓ Copied!';
    setTimeout(()=>btn.textContent='ðŸ“‹ Copy',2000);
  });
});

// Client RP search buttons
document.getElementById('btn-modrinth-global').addEventListener('click',()=>{ profileModMode=false; profilePackMode=null; openModModal('modrinth'); });
document.getElementById('btn-rp-modrinth-global').addEventListener('click',()=>{ profileModMode=false; profilePackMode='clientRP'; openModModal('modrinth'); });
// Client JAR upload handlers removed

// â”€â”€ Mod Modal â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function openModModal(source){
  currentSource=source;
  document.getElementById('tab-modrinth').classList.toggle('active',source==='modrinth');
  document.getElementById('tab-curseforge').classList.toggle('active',source==='curseforge');
  const srcName = source==='modrinth'?'Modrinth':'CurseForge';
  const what = profilePackMode==='modpack'?'Modpacks'
    : profilePackMode==='datapacks'?'Datapacks'
    : profilePackMode==='resourcePacks'||profilePackMode==='clientRP'?'Resource Packs'
    : profilePackMode==='shaderPacks'?'Shader Packs'
    : 'Mods';
  const title = what==='Mods' && !profileModMode ? 'Search '+srcName : srcName+' '+what+' +';
  document.getElementById('modal-title').textContent=title;
  document.getElementById('mod-search-input').value='';
  document.getElementById('mod-modal').style.display='flex';
  modSearchOffset=0; modSearchQuery='';
  loadPopularMods();
  setTimeout(()=>document.getElementById('mod-search-input').focus(),40);
}
function closeModModal(){
  document.getElementById('mod-modal').style.display='none';
  modpackMode=false;
}

document.getElementById('modal-close').addEventListener('click',closeModModal);
document.getElementById('mod-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('mod-modal'))closeModModal(); });
document.getElementById('tab-modrinth').addEventListener('click',()=>openModModal('modrinth'));
document.getElementById('tab-curseforge').addEventListener('click',()=>openModModal('curseforge'));

document.getElementById('mod-search-input').addEventListener('input',e=>{
  clearTimeout(searchDebounce);
  const q=e.target.value.trim();
  searchDebounce=setTimeout(()=>{ q?searchMods(q):loadPopularMods(); },350);
});
document.getElementById('mod-search-btn').addEventListener('click',()=>{
  const q=document.getElementById('mod-search-input').value.trim(); q?searchMods(q):loadPopularMods();
});
document.getElementById('mod-search-input').addEventListener('keydown',e=>{
  if(e.key==='Enter'){ clearTimeout(searchDebounce); const q=e.target.value.trim(); q?searchMods(q):loadPopularMods(); }
});
// Infinite scroll
document.querySelector('.modal-body').addEventListener('scroll',function(){
  if(this.scrollTop+this.clientHeight>=this.scrollHeight-100)loadMoreMods();
});

async function loadPopularMods(){
  const seq=++modSearchSeq;
  modSearchQuery=''; modSearchOffset=0; isLoadingMods=false;
  document.getElementById('mod-results').innerHTML='<div class="modal-loading">Loading popular mods...</div>';
  const results=await fetchModrinthPage('',0);
  if(seq!==modSearchSeq) return; // superseded by a newer search
  document.getElementById('mod-results').innerHTML='';
  await appendModResults(results,seq); modSearchOffset=results.length;
}
async function searchMods(q){
  const seq=++modSearchSeq;
  modSearchQuery=q; modSearchOffset=0; isLoadingMods=false;
  document.getElementById('mod-results').innerHTML='<div class="modal-loading">Searching...</div>';
  const results=await fetchModrinthPage(q,0);
  if(seq!==modSearchSeq) return;
  if(!results.length){document.getElementById('mod-results').innerHTML='<div class="modal-loading">No results found.</div>';return;}
  document.getElementById('mod-results').innerHTML=''; await appendModResults(results,seq); modSearchOffset=results.length;
}
async function loadMoreMods(){
  if(isLoadingMods)return; isLoadingMods=true;
  const seq=modSearchSeq;
  const s=document.createElement('div'); s.className='modal-loading'; s.textContent='Loading more...';
  document.getElementById('mod-results').appendChild(s);
  const r=await fetchModrinthPage(modSearchQuery,modSearchOffset);
  s.remove(); if(seq!==modSearchSeq){isLoadingMods=false;return;}
  if(r.length){await appendModResults(r,seq); modSearchOffset+=r.length;}
  isLoadingMods=false;
}
async function fetchModrinthPage(q,offset){
  try{
    const facetType = profilePackMode==='modpack' ? 'modpack'
      : profilePackMode==='datapacks'?'datapack'
      : profilePackMode==='resourcePacks'||profilePackMode==='clientRP'?'resourcepack'
      : profilePackMode==='shaderPacks'?'shader':'mod';
    const facets=[['project_type:'+facetType]];
    if (profileModMode && editingProfileId && profilePackMode !== 'modpack') {
      const selectedLoader = document.querySelector('input[name="modLoader"]:checked');
      const loaderVal = selectedLoader ? selectedLoader.value : null;
      if (loaderVal && loaderVal !== 'vanilla') {
        facets.push(['categories:' + loaderVal]);
      }
    } else if (!profilePackMode && modFilter !== 'all' && modFilter !== 'disabled') {
      facets.push(['categories:' + modFilter]);
    }
    const facet=JSON.stringify(facets);
    const url=q
      ?`https://api.modrinth.com/v2/search?query=${encodeURIComponent(q)}&facets=${encodeURIComponent(facet)}&limit=${PAGE_SIZE}&offset=${offset}`
      :`https://api.modrinth.com/v2/search?facets=${encodeURIComponent(facet)}&limit=${PAGE_SIZE}&offset=${offset}&index=downloads`;
    const d=await ipcRenderer.invoke('fetch-json-no-cors', url);
    return(d.hits||[]).map(h=>({id:h.project_id,name:h.title,description:h.description,iconUrl:h.icon_url||'',latestVersion:h.latest_version||'latest',downloads:h.downloads}));
  }catch{return[];}
}
async function appendModResults(results,seq){
  if(seq!==undefined && seq!==modSearchSeq) return; // ignore stale results
  const el=document.getElementById('mod-results');
  const curProfile=profiles.find(p=>p.id===settings.selectedProfile)||profiles[0];
  const curLoader = modFilter !== 'all' && modFilter !== 'disabled' ? modFilter : (curProfile?.modLoader||'fabric');
  for(const mod of results){
    let mcVersions=['latest'];
    try{
      const vd=await ipcRenderer.invoke('fetch-json-no-cors', `https://api.modrinth.com/v2/project/${mod.id}/version`);
      const seen=new Set(); mcVersions=vd.flatMap(v=>v.game_versions).filter(v=>{if(seen.has(v))return false;seen.add(v);return true;}).slice(0,25);
      if(!mcVersions.length)mcVersions=['latest'];
    }catch{}
    const item=document.createElement('div'); item.className='mod-result-item';
    const dl=mod.downloads?` · ${(mod.downloads/1000).toFixed(0)}k ↓`:'';
    const profileMC=profileModMode&&editingProfileId?profiles.find(p=>p.id===editingProfileId)?.mcVersion:null;
    const defaultV=profileMC||mcVersions[0]||'latest';
    item.innerHTML=`
      ${mod.iconUrl?`<img class="mod-result-icon" src="${mod.iconUrl}">`:'<div class="mod-result-icon"></div>'}
      <div class="mod-result-info">
        <div class="mod-result-name">${mod.name} ${mod.latestVersion!==mod.name?`<span style="color:#888;font-weight:normal;font-size:.78em">${mod.latestVersion}</span>`:''}<span style="color:#555;font-weight:normal;font-size:.8em">${dl}</span></div>
        <div class="mod-result-desc">${mod.description||''}</div>
      </div>
      <div class="mod-result-actions">
        <button class="btn mod-install-btn">${profilePackMode==='modpack'?'Import':'Install'}</button>
      </div>`;
    // Disable button if already installed (checking loader too)
    const alreadyInstalled=profileModMode&&profilePackMode
      ? (profilePackMode==='mods'
          ? editingPackData.mods?.some(m=>m.modrinthId===mod.id)
          : (profilePackMode==='resourcePacks'
              ? editingPackData.resourcePacks?.some(r=>(typeof r==='object'&&r!==null)&&r.modrinthId===mod.id)
              : editingPackData[profilePackMode]?.some(e=>(typeof e==='object'?e.name:e)===mod.name)))
      : installedMods.some(m=>m.modrinthId===mod.id && m.loader === curLoader);
    if(alreadyInstalled){const ib=item.querySelector('.mod-install-btn');ib.textContent='Installed ⍓';ib.disabled=true;ib.style.opacity='.55';}
    item.querySelector('.mod-install-btn').addEventListener('click',async e=>{
      const btn=e.currentTarget; btn.disabled=true;
      if(profilePackMode==='modpack'){
        closeModModal();
        modpackMode=false; profilePackMode=null;
        showModpackVersionPicker(mod.id, mod.name);
        return;
      }
      if(profileModMode&&profilePackMode){
        const key=profilePackMode;
        if(key==='mods'&&!editingPackData.mods.some(m=>m.modrinthId===mod.id)){
          const edProfile=profiles.find(p=>p.id===editingProfileId);
          editingPackData.mods.push({name:mod.name,version:mod.latestVersion,mcVersion:profileMC||'latest',source:currentSource==='modrinth'?'Modrinth':'CurseForge',iconUrl:mod.iconUrl,modrinthId:mod.id,downloadAllVersions:false,disabled:false,loader:edProfile?.modLoader||'fabric'});
          renderProfilePackList('profile-mods-list','mods',true);
          saveProfileEdits();
        }else if(key!=='mods'){
          if(key==='resourcePacks'){
            // Like the Client Options tab: download for all launched versions.
            // Each entry is stored with its MC version so the launcher picks the
            // right one and switches it to the profile version at launch.
            const rpVers = launchedVersions.length ? launchedVersions : [profileMC || 'all'];
            let added=0;
            for(const v of rpVers){
              if(!editingPackData[key].some(r=>(typeof r==='object'&&r!==null)&&r.modrinthId===mod.id&&(r.mcVersion||'all')===v)){
                editingPackData[key].push({name:mod.name,modrinthId:mod.id,mcVersion:v,downloadAllVersions:true});
                added++;
              }
            }
            if(!added && !editingPackData[key].some(r=>(typeof r==='object'&&r!==null)&&r.modrinthId===mod.id)){
              editingPackData[key].push({name:mod.name,modrinthId:mod.id,mcVersion:'all',downloadAllVersions:true});
              added++;
            }
            renderPackTags('profile-resourcepacks','resourcePacks');
            saveProfileEdits();
            btn.textContent=`Added ⍓ (${added})`;btn.style.opacity='.55';return;
          }
          if(!editingPackData[key].some(e=>(typeof e==='object'?e.name:e)===mod.name)){
            editingPackData[key].push(mod.name);renderPackTags('profile-'+key.toLowerCase(),key);saveProfileEdits();
          }
        }
        return;
      }
      if(profilePackMode==='clientRP'){
        if(!clientResourcePacks.some(r=>(typeof r==='object'?r.modrinthId===mod.id:r===mod.name))){
          clientResourcePacks.push({name:mod.name,modrinthId:mod.id,latestVersion:mod.latestVersion});
          settings.clientResourcePacks=clientResourcePacks;saveSettings();renderClientRPList();
        }
        btn.textContent='Added ⍓';btn.style.opacity='.55';return;
      }
      // Client mod: install for all launched versions
      btn.textContent='Installing...';
      const vers=launchedVersions.length?launchedVersions:[defaultV];
      let n=0; const src=currentSource==='modrinth'?'Modrinth':'CurseForge';
      for(const v of vers){
        if(!mcVersions.includes(v))continue;
        if(!installedMods.some(m=>m.modrinthId===mod.id&&m.mcVersion===v)){
          installedMods.push({name:mod.name,version:mod.latestVersion,mcVersion:v,source:src,iconUrl:mod.iconUrl,modrinthId:mod.id,downloadAllVersions:true,disabled:false,autoInstalled:n>0,loader:curLoader});n++;
        }
      }
      if(!n){if(!installedMods.some(m=>m.modrinthId===mod.id&&m.mcVersion===defaultV)){installedMods.push({name:mod.name,version:mod.latestVersion,mcVersion:defaultV,source:src,iconUrl:mod.iconUrl,modrinthId:mod.id,downloadAllVersions:true,disabled:false,loader:curLoader});n++;}}
      saveMods();renderModList();fetchMissingModIcons();
      btn.textContent=`Added ⍓ (${n})`;btn.style.opacity='.55';
    });
    el.appendChild(item);
  }
}
// ────────────────────────────────────────
// CLIENT RESOURCE PACKS + AUTO-USE TOGGLE
// ────────────────────────────────────────
// ────────────────────────────────────────
// MODPACK IMPORT
// ────────────────────────────────────────
let modpackMode = false;

document.getElementById('import-modpack-modrinth-btn').addEventListener('click',()=>{
  modpackMode=true; profileModMode=false; profilePackMode='modpack';
  openModModal('modrinth');
});
document.getElementById('import-modpack-curseforge-btn').addEventListener('click',()=>{
  modpackMode=true; profileModMode=false; profilePackMode='modpack';
  openModModal('curseforge');
});

async function importModpackFromModrinth(projectId, projectName, selectedVersion) {
  const pp=document.getElementById('modpack-progress'), pf=document.getElementById('modpack-progress-fill'), pl=document.getElementById('modpack-progress-label');
  try {
    pp.style.display='block'; pf.style.width='1%'; pl.textContent=`Importing: ${projectName}...`;
    document.getElementById('status').textContent=`Importing modpack: ${projectName}...`;
    rlog('importModpackFromModrinth start: '+projectId+' '+projectName+' v='+!!selectedVersion);

    let latest;
    if (selectedVersion) {
      latest = selectedVersion;
    } else {
      rlog('Fetching versions for '+projectId);
      const versions = await ipcRenderer.invoke('fetch-json-no-cors', `https://api.modrinth.com/v2/project/${projectId}/version`);
      rlog('Got versions: '+(versions?.length||0));
      if(!versions||!versions.length) throw new Error('No versions found');
      latest = versions[0];
    }

    const mcVersion = latest.game_versions?.[0] || '';
    const loader = latest.loaders?.find(l=>['fabric','forge','quilt','neoforge'].includes(l)) || 'fabric';

    const mrpackFile = latest.files?.find(f=>f.filename?.endsWith('.mrpack')) || latest.files?.[0];
    rlog('mrpack file: '+(mrpackFile?.url||'NONE')+' '+(mrpackFile?.filename||''));
    let mods = [];
    let resourcePacks = [];
    let downloadedFiles = [];
    let downloadedRpFiles = [];
    if(mrpackFile) {
      pl.textContent='Downloading mrpack...'; pf.style.width='5%';
      rlog('Downloading mrpack from: '+mrpackFile.url);
      const mrpackPath = await ipcRenderer.invoke('fetch-buffer', mrpackFile.url);
      rlog('mrpack downloaded: '+mrpackPath);
      pl.textContent='Extracting modpack...'; pf.style.width='10%';
      const JSZip = window.JSZip || require('jszip');
      if(!JSZip) throw new Error('JSZip not loaded');
      const fs = require('fs');
      const zipBuf = new Uint8Array(fs.readFileSync(mrpackPath));
      const zip = await JSZip.loadAsync(zipBuf.buffer);
      await ipcRenderer.invoke('delete-temp', mrpackPath);
      rlog('mrpack extracted OK');

      const indexFile = zip.file('modrinth.index.json');
      if(!indexFile) throw new Error('Invalid mrpack: no modrinth.index.json found');
      const indexData = JSON.parse(await indexFile.async('string'));
      const fileOverrides = indexData.files || [];
      rlog('fileOverrides count: '+fileOverrides.length);

      const toDownload = fileOverrides.filter(f => {
        const env = f.env || {};
        return (env.clientSide || 'required') !== 'unsupported' && f.downloads && f.downloads.length;
      });
      const BATCH = toDownload.length;
      let downloaded = 0;
      for(let i = 0; i < toDownload.length; i += BATCH) {
        const batch = toDownload.slice(i, i + BATCH);
        const results = await Promise.allSettled(batch.map(file =>
          ipcRenderer.invoke('fetch-buffer', file.downloads[0]).then(modPath => {
            const fileName = file.filename || file.path?.split('/')?.pop() || 'mod.jar';
            return { tempPath: modPath, fileName, mcPath: file.path || 'mods/' + fileName };
          })
        ));
        for(const r of results) {
          if(r.status === 'fulfilled') {
            downloaded++;
            downloadedFiles.push(r.value);
            mods.push({
              name: r.value.fileName.replace(/\.jar$/i,''),
              fileName: r.value.fileName,
              diskPath: '',
              path: r.value.mcPath,
              source: 'Modrinth', modrinthId: null, version: 'latest',
              mcVersion, iconUrl: '', downloadAllVersions: false, disabled: false, loader
            });
          } else { downloaded++; rlog('Mod download failed: '+r.reason); }
        }
        const pct = 10 + Math.round((downloaded / toDownload.length) * 80);
        pf.style.width = pct+'%';
        pl.textContent = `Downloading mods... ${downloaded}/${toDownload.length}`;
        document.getElementById('status').textContent = `Downloading mods... ${downloaded}/${toDownload.length}`;
      }
      rlog('All mods downloaded: '+mods.length);

      for(const file of fileOverrides) {
        if(file.path && (file.path.endsWith('.zip') || file.path.includes('resourcepacks/'))) {
          if(file.downloads && file.downloads.length) {
            try {
              const rpPath = await ipcRenderer.invoke('fetch-buffer', file.downloads[0]);
              const rpName = file.filename || file.path.split('/').pop();
              downloadedRpFiles.push({ tempPath: rpPath, fileName: rpName, mcPath: file.path });
              resourcePacks.push({
                name: rpName.replace(/\.zip$/i,''),
                fileName: rpName,
                diskPath: '',
                path: file.path,
                source: 'Modrinth'
              });
            } catch {}
          }
        }
      }
    }

    const profileId = 'p_'+Date.now();
    pl.textContent='Saving files to disk...'; pf.style.width='92%';
    rlog('Saving '+downloadedFiles.length+' mod files to disk...');
    const savedMods = await ipcRenderer.invoke('save-mrpack-mods', { profileId, files: downloadedFiles });
    const savedRPs = await ipcRenderer.invoke('save-mrpack-mods', { profileId, files: downloadedRpFiles });
    rlog('Saved '+savedMods.length+' mods to disk');
    for(let i = 0; i < mods.length; i++) {
      if(savedMods[i]) mods[i].diskPath = savedMods[i].diskPath;
    }
    for(let i = 0; i < resourcePacks.length; i++) {
      if(savedRPs[i]) resourcePacks[i].diskPath = savedRPs[i].diskPath;
    }

    pl.textContent='Saving profile...'; pf.style.width='95%';
    const np = {
      id: profileId,
      name: projectName,
      mcVersion,
      modLoader: loader,
      mods: mods.map(m=>({ name:m.name, modrinthId:m.modrinthId, version:m.version, mcVersion:m.mcVersion, source:m.source, iconUrl:m.iconUrl, downloadAllVersions:m.downloadAllVersions, disabled:m.disabled, loader:m.loader, diskPath:m.diskPath })),
      datapacks:[], resourcePacks:[], shaderPacks:[],
      useClientMods: false,
      useClientRPs: false,
      isModpack: true,
      modrinthId: projectId,
      mrpackMods: mods,
      mrpackRPs: resourcePacks,
      lastUsed: Date.now()
    };
    profiles.push(np);
    rlog('Profile created: '+np.name+' '+mods.length+' mods '+mcVersion+' '+loader);
    ipcRenderer.send('save-profiles', profiles);
    renderProfileList();
    updateLaunchProfileSelect();
    pf.style.width='100%'; pl.textContent=`⍓ Imported: ${projectName} (${mods.length} mods)`;
    document.getElementById('status').textContent=`⍓ Imported: ${projectName} (${mods.length} mods, MC ${mcVersion})`;
    setTimeout(()=>{ pp.style.display='none'; }, 3000);
    showPage('profiles-page');
  } catch(e) {
    pl.textContent=`Import failed: ${e.message}`;
    document.getElementById('status').textContent=`Modpack import failed: ${e.message}`;
    rlog('IMPORT ERROR: '+e.message+' | '+e.stack);
    setTimeout(()=>{ pp.style.display='none'; }, 5000);
  }
}
async function showModpackVersionPicker(projectId, projectName) {
  const listEl = document.getElementById('modpack-version-list');
  const titleEl = document.getElementById('modpack-version-title');
  const modal = document.getElementById('modpack-version-modal');
  titleEl.textContent = `Choose Version — ${projectName}`;
  listEl.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--text-muted)">Loading versions...</div>';
  modal.style.display = 'flex';

  try {
    const versions = await ipcRenderer.invoke('fetch-json-no-cors', `https://api.modrinth.com/v2/project/${projectId}/version`);
    if (!versions || !versions.length) { listEl.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--text-muted)">No versions found.</div>'; return; }

    listEl.innerHTML = '';
    for (const v of versions) {
      const mcVersions = (v.game_versions || []).join(', ');
      const loaders = (v.loaders || []).join(', ');
      const date = v.date_published ? new Date(v.date_published).toLocaleDateString() : '';
      const div = document.createElement('div');
      div.style.cssText = 'padding:.6rem .8rem;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:.5rem';
      div.innerHTML = `<div style="flex:1;min-width:0"><div style="font-weight:600;font-size:.95rem;word-break:break-word">${escHtml(v.version_number || v.name)}</div><div style="font-size:.78rem;color:var(--text-muted);word-break:break-word">${escHtml(mcVersions)} · ${escHtml(loaders)}</div></div><div style="font-size:.75rem;color:var(--text-muted);white-space:nowrap;flex-shrink:0">${date}</div><button class="btn" style="padding:.3rem .8rem;font-size:.8rem;white-space:nowrap;width:auto;min-width:0;flex-shrink:0">Install</button>`;
      const btn = div.querySelector('button');
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        btn.disabled = true;
        btn.textContent = 'Installing...';
        btn.style.opacity = '.6';
        try {
          modal.style.display = 'none';
          await importModpackFromModrinth(projectId, projectName, v);
        } catch(err) {
          document.getElementById('status').textContent = `Import failed: ${err.message}`;
          rlog('Version install error: '+err.message+' | '+err.stack);
}
  // Detect a joined singleplayer world from MC logs ("Preparing level "Name"" /
  // aeltere "Loading level", sonst "Loaded n advancements from <saves/Welt>")
  if(!instances[instanceId]._worldDetected){
    let world=null;
    if((world=line.match(/Preparing level "([^"]+)"/i)) || (world=line.match(/Loading level "([^"]+)"/i))){
      world={name:world[1]};
    } else if((world=line.match(/Loaded \d+ advancements? from .*?[\\\/]saves[\\\/]([^\\\/"\r\n]+)/i))){
      world={name:world[1].trim(), folder:world[1].trim()};
    }
    if(world && world.name){
      const inst=instances[instanceId];
      inst._worldDetected=true;
      inst._worldFolder=world.folder||null;
      addRecentEntry({
        type:'world',
        worldName:world.name,
        worldFolder:world.folder||null,
        profileId:inst.profileId||null,
        profileName:inst.profileName||'',
        version:inst.version||'',
        modLoader:inst.modLoader||'',
        instanceId:instanceId,
        time:Date.now()
      });
    }
  } else if(!instances[instanceId]._worldFolder){
    // "Preparing level" nennt nur den Anzeigenamen -> Save-Ordner nachziehen
    const mf=line.match(/Loaded \d+ advancements? from .*?[\\\/]saves[\\\/]([^\\\/"\r\n]+)/i);
    if(mf){
      instances[instanceId]._worldFolder=mf[1].trim();
      const e=recentHistory.find(r=>r.type==='world'&&r.instanceId===instanceId);
      if(e){ e.worldFolder=instances[instanceId]._worldFolder; settings.recentHistory=recentHistory; saveSettings(); renderRecentList(); }
    }
  }
});
      listEl.appendChild(div);
    }
  } catch(e) {
    listEl.innerHTML = `<div style="text-align:center;padding:2rem;color:var(--text-muted)">Failed to load versions: ${escHtml(e.message)}</div>`;
  }
}
async function fetchMissingModIcons(){
  const missing = installedMods.filter(m => m.modrinthId && !m.iconUrl);
  if(!missing.length) return;
  const ids = [...new Set(missing.map(m=>m.modrinthId))];
  // Batch in chunks of 100 to stay within API limits
  for(let i=0; i<ids.length; i+=100){
    const chunk = ids.slice(i, i+100);
    try {
      const url = `https://api.modrinth.com/v2/projects?ids=${encodeURIComponent(JSON.stringify(chunk))}`;
      const projects = await ipcRenderer.invoke('fetch-json-no-cors', url);
      if(!Array.isArray(projects)) continue;
      let changed = false;
      projects.forEach(p => {
        installedMods.forEach(m => {
          if(m.modrinthId === p.id && p.icon_url && m.iconUrl !== p.icon_url){
            m.iconUrl = p.icon_url; changed = true;
          }
        });
      });
      if(changed){ saveMods(); renderModList(); }
    } catch {}
  }
}

const OPEN_LOADER_MOD = { name:'Open Loader', modrinthId:'bVRpDYoZ', loader:'fabric', source:'Modrinth' };

let clientResourcePacks = [];
let autoUseResourcePacks = false;

function loadClientRPSettings(){
  clientResourcePacks = settings.clientResourcePacks || [];
  autoUseResourcePacks = settings.autoUseResourcePacks || false;
  renderClientRPToggle();
  renderClientRPList();
  applyOpenLoaderMod();
}

function renderClientRPToggle(){
  const toggle = document.getElementById('auto-rp-toggle');
  const knob   = document.getElementById('auto-rp-knob');
  if(!toggle||!knob) return;
  if(autoUseResourcePacks){
    toggle.classList.add('is-on');
    knob.style.left = 'calc(100% - 1.1em)';
  } else {
    toggle.classList.remove('is-on');
    knob.style.left = '.15em';
  }
}

function renderClientRPList(){
  const el = document.getElementById('client-rp-list');
  if(!el) return;
  el.innerHTML = '';
  clientResourcePacks.forEach((rp, i) => {
    const tag = document.createElement('span');
    tag.className = 'pack-tag';
    let label = typeof rp === 'object' ? rp.name : rp;
    if (typeof rp === 'string' && rp.startsWith('file://')) label = rp.slice(7).split(/[\\/]/).pop() || label;
    tag.innerHTML = `${label} <span class="rt" style="cursor:pointer;color:#555;margin-left:.3em" data-i="${i}">✕</span>`;
    tag.querySelector('.rt').addEventListener('click', () => {
      clientResourcePacks.splice(i, 1);
      settings.clientResourcePacks = clientResourcePacks;
      saveSettings();
      renderClientRPList();
    });
    el.appendChild(tag);
  });
}

function applyOpenLoaderMod(){
  // Add Open Loader to client mods (enabled) if auto-use is on, or disable/remove if off
  const exists = installedMods.findIndex(m => m.modrinthId === OPEN_LOADER_MOD.modrinthId);
  if(autoUseResourcePacks){
    if(exists === -1){
      installedMods.push({ name:OPEN_LOADER_MOD.name, version:'latest', mcVersion:'all',
        source:'Modrinth', iconUrl:'', modrinthId:OPEN_LOADER_MOD.modrinthId,
        downloadAllVersions:true, disabled:false, loader:OPEN_LOADER_MOD.loader, autoInstalled:true });
      saveMods(); renderModList();
    } else {
      installedMods[exists].disabled = false;
      saveMods(); renderModList();
    }
  } else {
    if(exists !== -1 && installedMods[exists].autoInstalled){
      installedMods[exists].disabled = true;
      saveMods(); renderModList();
    }
  }
}

// Wire up toggle click
document.getElementById('auto-rp-toggle').addEventListener('click', () => {
  autoUseResourcePacks = !autoUseResourcePacks;
  settings.autoUseResourcePacks = autoUseResourcePacks;
  saveSettings();
  renderClientRPToggle();
  applyOpenLoaderMod();
});

// â”€â”€ Drag & drop: add local mod / resource pack jars by dropping them â”€â”€â”€â”€â”€â”€
function addLocalModFromFile(path){
  if(!path) return;
  const name = path.split(/[\\/]/).pop() || path;
  const fileName = name.replace(/\s+/g,'_');
  installedMods.push({
    name: name.replace(/\.jar$/i,'').replace(/_/g,' '),
    fileName,
    version:'latest',
    mcVersion:'all',
    source:'Local',
    iconUrl:'',
    modrinthId:null,
    downloadAllVersions:false,
    disabled:false,
    loader:'any',
    diskPath:path,
    autoInstalled:false
  });
  saveMods();
  renderModList();
}
function handleDropFiles(e, type){
  e.preventDefault();
  e.stopPropagation();
  const pat = type==='mod' ? /\.jar$/i : /\.(zip|mcpack)$/i;
  const files=[...(e.dataTransfer?.files||[])].filter(f=>pat.test(f.name));
  if(!files.length) return;
  if(type==='mod'){
    files.forEach(f=>addLocalModFromFile(f.path));
  } else if(type==='rp'){
    files.forEach(f=>{
      const val='file://'+f.path;
      if(!clientResourcePacks.includes(val)){ clientResourcePacks.push(val); }
    });
    settings.clientResourcePacks = clientResourcePacks;
    saveSettings();
    renderClientRPList();
  }
}
function wireDropZone(id, type){
  const el=document.getElementById(id);
  if(!el) return;
  el.addEventListener('dragover', e=>{ e.preventDefault(); e.stopPropagation(); el.classList.add('drop-active'); });
  el.addEventListener('dragleave', e=>{ e.preventDefault(); e.stopPropagation(); el.classList.remove('drop-active'); });
  el.addEventListener('drop', e=>{ el.classList.remove('drop-active'); handleDropFiles(e,type); });
}
wireDropZone('mod-list','mod');
wireDropZone('client-rp-list','rp');

// "ðŸ“ From file" — add a local mod / pack via a file picker (works offline)
document.getElementById('mod-offline-btn')?.addEventListener('click', () => {
  const isPackContext = profileModMode && profilePackMode && profilePackMode!=='mods' && profilePackMode!=='modpack';
  const isRP = profilePackMode==='clientRP' || isPackContext;
  const input=document.createElement('input');
  input.type='file';
  input.accept=isRP?'.zip,.mcpack':'.jar';
  input.multiple=true;
  input.style.display='none';
  document.body.appendChild(input);
  input.addEventListener('change',()=>{
    [...(input.files||[])].forEach(f=>{
      const base=f.path.split(/[\\/]/).pop()||f.path;
      if(profileModMode && profilePackMode){
        if(profilePackMode==='mods'){
          const edProfile=profiles.find(p=>p.id===editingProfileId);
          editingPackData.mods.push({name:base.replace(/\.jar$/i,'').replace(/_/g,' '),fileName:base.replace(/\s+/g,'_'),version:'latest',mcVersion:edProfile?.mcVersion||'latest',source:'Local',iconUrl:'',modrinthId:null,curseforgeId:null,downloadAllVersions:false,disabled:false,loader:edProfile?.modLoader||'fabric',diskPath:f.path});
          renderProfilePackList('profile-mods-list','mods',true);
          saveProfileEdits();
        } else if(profilePackMode!=='modpack'){
          if(!Array.isArray(editingPackData[profilePackMode])) editingPackData[profilePackMode]=[];
          const v='file://'+f.path;
          if(profilePackMode==='resourcePacks'){
            const edProfile=profiles.find(p=>p.id===editingProfileId);
            const entry={name:v,mcVersion:edProfile?.mcVersion||'all'};
            if(!editingPackData[profilePackMode].some(e=>(typeof e==='object'?e.name:e)===v)) editingPackData[profilePackMode].push(entry);
          } else {
            if(!editingPackData[profilePackMode].includes(v)) editingPackData[profilePackMode].push(v);
          }
          renderProfilePackList('profile-'+profilePackMode.toLowerCase(), profilePackMode, false);
          saveProfileEdits();
        }
      } else if(profilePackMode==='clientRP'){
        const v='file://'+f.path;
        if(!clientResourcePacks.includes(v)) clientResourcePacks.push(v);
        settings.clientResourcePacks=clientResourcePacks; saveSettings(); renderClientRPList();
      } else {
        addLocalModFromFile(f.path);
      }
    });
    input.remove();
    closeModModal();
  });
  input.click();
});

const DEFAULT_CLIENT_MODS = [
  // Fabric defaults
  { name:'ModMenu',                  modrinthId:'mOgUt4GM', loader:'fabric' },
  { name:'Sodium',                   modrinthId:'AANobbMI', loader:'fabric' },
  { name:'Entity Culling',           modrinthId:'NNAgCjsB', loader:'fabric' },
  { name:'Lithium',                  modrinthId:'gvQqBUqZ', loader:'fabric' },
  { name:'Sodium Extra',             modrinthId:'PtjYWJkn', loader:'fabric' },
  { name:'3D Skin Layers',           modrinthId:'zV5r3pPn', loader:'fabric' },
  { name:'Zoomify',                  modrinthId:'w7ThoJFB', loader:'fabric' },
  { name:'Simple Voice Chat',        modrinthId:'9eGKb6K1', loader:'fabric' },
  { name:'Mouse Tweaks',             modrinthId:'u58R1TMW', loader:'fabric' },
  { name:'Chat Heads',               modrinthId:'Wb5oqrBJ', loader:'fabric' },
  { name:'Shulker Box Tooltip',      modrinthId:'2M01OLQq', loader:'fabric' },
  { name:'Capes',                    modrinthId:'89Wsn8GD', loader:'fabric' },
  { name:'Resourcify',               modrinthId:'RLzHAoZe', loader:'fabric' },
  { name:'More Chat History',        modrinthId:'8qkXwOnk', loader:'fabric' },
  { name:'Cubes Without Borders',    modrinthId:'ETlFGEpQ', loader:'fabric' },
  { name:'Remove Reloading Screen',  modrinthId:'t89TPBM0', loader:'fabric' },
  { name:'Bobby',                    modrinthId:'M08ruV16', loader:'fabric' },
  { name:'Fast IP Ping',             modrinthId:'g9Ic0TTW', loader:'fabric' },
  { name:'Better Statistics Screen', modrinthId:'n6PXGAoM', loader:'fabric' },
  { name:'Chunky',                   modrinthId:'fALzjamp', loader:'fabric' },
  { name:'Better Ping Display',      modrinthId:'MS1ZFoKX', loader:'fabric' },
  { name:'ViaFabricPlus',            modrinthId:'rIC2XJV4', loader:'fabric' },
  { name:'Better Block Entities',    modrinthId:'ONZm0H7Y', loader:'fabric' },
  // Optimisation mods (Fabric)
  { name:'FerriteCore',              modrinthId:'uXXizFIs', loader:'fabric' },
  { name:'ModernFix',                modrinthId:'nmDcB62a', loader:'fabric' },
  { name:'ImmediatelyFast',          modrinthId:'5ZwdcRci', loader:'fabric' },
  { name:'MemoryLeakFix',            modrinthId:'NRjRiSSD', loader:'fabric' },
  { name:'Clumps',                   modrinthId:'Wnxd13zP', loader:'fabric' },
  { name:'LazyDFU',                  modrinthId:'hvFnDODi', loader:'fabric' },
  { name:'C2ME',                     modrinthId:'VSNURh3q', loader:'fabric' },
  // Forge defaults
  { name:'JEI',                      modrinthId:'u6dRKJwZ', loader:'forge' },
  { name:'Jade',                     modrinthId:'nvQzSEkH', loader:'forge' },
  { name:'Embeddium',                modrinthId:'sk9rgfiA', loader:'forge' },
  { name:'Oculus',                   modrinthId:'GchcoXML', loader:'forge' },
  { name:'Curios API',               modrinthId:'vvuO3ImH', loader:'forge' },
  { name:'Resourcify',               modrinthId:'RLzHAoZe', loader:'forge' },
  // Optimisation mods (Forge)
  { name:'FerriteCore',              modrinthId:'uXXizFIs', loader:'forge' },
  { name:'ModernFix',                modrinthId:'nmDcB62a', loader:'forge' },
  { name:'ImmediatelyFast',          modrinthId:'5ZwdcRci', loader:'forge' },
  { name:'MemoryLeakFix',            modrinthId:'NRjRiSSD', loader:'forge' },
  { name:'Clumps',                   modrinthId:'Wnxd13zP', loader:'forge' },
  { name:'Better Block Entities',    modrinthId:'ONZm0H7Y', loader:'forge' },
  // Quilt defaults (same mods as Fabric)
  { name:'ModMenu',                  modrinthId:'mOgUt4GM', loader:'quilt' },
  { name:'Sodium',                   modrinthId:'AANobbMI', loader:'quilt' },
  { name:'Entity Culling',           modrinthId:'NNAgCjsB', loader:'quilt' },
  { name:'Lithium',                  modrinthId:'gvQqBUqZ', loader:'quilt' },
  { name:'Sodium Extra',             modrinthId:'PtjYWJkn', loader:'quilt' },
  { name:'3D Skin Layers',           modrinthId:'zV5r3pPn', loader:'quilt' },
  { name:'Zoomify',                  modrinthId:'w7ThoJFB', loader:'quilt' },
  { name:'Resourcify',               modrinthId:'RLzHAoZe', loader:'quilt' },
  { name:'Simple Voice Chat',        modrinthId:'9eGKb6K1', loader:'quilt' },
  { name:'Chat Heads',               modrinthId:'Wb5oqrBJ', loader:'quilt' },
  { name:'FerriteCore',              modrinthId:'uXXizFIs', loader:'quilt' },
  { name:'ModernFix',                modrinthId:'nmDcB62a', loader:'quilt' },
  { name:'ImmediatelyFast',          modrinthId:'5ZwdcRci', loader:'quilt' },
  { name:'MemoryLeakFix',            modrinthId:'NRjRiSSD', loader:'quilt' },
  { name:'Clumps',                   modrinthId:'Wnxd13zP', loader:'quilt' },
  { name:'Better Block Entities',    modrinthId:'ONZm0H7Y', loader:'quilt' },
  { name:'C2ME',                     modrinthId:'VSNURh3q', loader:'quilt' },
  // NeoForge defaults (similar to Forge)
  { name:'JEI',                      modrinthId:'u6dRKJwZ', loader:'neoforge' },
  { name:'Jade',                     modrinthId:'nvQzSEkH', loader:'neoforge' },
  { name:'Embeddium',                modrinthId:'sk9rgfiA', loader:'neoforge' },
  { name:'FerriteCore',              modrinthId:'uXXizFIs', loader:'neoforge' },
  { name:'ModernFix',                modrinthId:'nmDcB62a', loader:'neoforge' },
  { name:'ImmediatelyFast',          modrinthId:'5ZwdcRci', loader:'neoforge' },
  { name:'MemoryLeakFix',            modrinthId:'NRjRiSSD', loader:'neoforge' },
  { name:'Clumps',                   modrinthId:'Wnxd13zP', loader:'neoforge' },
  { name:'Better Block Entities',    modrinthId:'ONZm0H7Y', loader:'neoforge' },
  { name:'Curios API',               modrinthId:'vvuO3ImH', loader:'neoforge' },
  { name:'Resourcify',               modrinthId:'RLzHAoZe', loader:'neoforge' },
];

function ensureDefaultMods() {
  let changed = false;
  // Verwaiste Default-Mods entfernen (z.B. Reese's Sodium Options, das jetzt
  // in Sodium Extra eingebaut ist). Greift NUR auf isDefault-Einträge —
  // selbst installierte Mods bleiben unberührt.
  for (let i = installedMods.length - 1; i >= 0; i--) {
    const m = installedMods[i];
    if (!m || !m.isDefault) continue;
    if (!DEFAULT_CLIENT_MODS.some(d => d.modrinthId === m.modrinthId && d.loader === m.loader)) {
      installedMods.splice(i, 1);
      changed = true;
    }
  }
  for (const def of DEFAULT_CLIENT_MODS) {
    if (!installedMods.some(m => m.modrinthId === def.modrinthId && m.loader === def.loader)) {
      installedMods.push({
        name: def.name, version: 'latest', mcVersion: 'all',
        source: 'Modrinth', iconUrl: '', modrinthId: def.modrinthId,
        downloadAllVersions: true, disabled: false, // pre-installed and ENABLED
        loader: def.loader, isDefault: true
      });
      changed = true;
    }
  }
  if (changed) saveMods();
}

// ────────────────────────────────────────
// MOD FILTER
// ────────────────────────────────────────
let modFilter = 'all';
let modSearch = '';
let modSort = 'name';
let modSortDir = 1;
let profileModSearch = '';
let profileModSort = 'name';
let profileModSortDir = 1;
document.querySelectorAll('.mod-filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    modFilter = btn.dataset.filter;
    document.querySelectorAll('.mod-filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    renderModList();
  });
});

const modSearchEl = document.getElementById('mod-search');
const modSortEl = document.getElementById('mod-sort');
const modSortDirEl = document.getElementById('mod-sort-dir');
if (modSearchEl) modSearchEl.addEventListener('input', () => { modSearch = modSearchEl.value; renderModList(); });
if (modSortEl) modSortEl.addEventListener('change', () => { modSort = modSortEl.value; renderModList(); });
if (modSortDirEl) modSortDirEl.addEventListener('click', () => { modSortDir *= -1; renderModList(); });

const pModSearchEl = document.getElementById('profile-mod-search');
const pModSortEl = document.getElementById('profile-mod-sort');
const pModSortDirEl = document.getElementById('profile-mod-sort-dir');
if (pModSearchEl) pModSearchEl.addEventListener('input', () => { profileModSearch = pModSearchEl.value; if(editingProfileId) renderProfilePackList('profile-mods-list','mods',true); });
if (pModSortEl) pModSortEl.addEventListener('change', () => { profileModSort = pModSortEl.value; if(editingProfileId) renderProfilePackList('profile-mods-list','mods',true); });
if (pModSortDirEl) pModSortDirEl.addEventListener('click', () => { profileModSortDir *= -1; if(editingProfileId) renderProfilePackList('profile-mods-list','mods',true); });

function syncModFilterToProfile(){
  modFilter = 'all';
  document.querySelectorAll('.mod-filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === 'all'));
  renderModList();
}

function yieldToUI(){ return new Promise(r=>setTimeout(r,0)); }
async function appendItemsChunked(container, items, buildFn, chunkSize){
  chunkSize = chunkSize || 60;
  for(let i=0;i<items.length;i++){
    container.appendChild(buildFn(items[i], i));
    if((i+1)%chunkSize===0) await yieldToUI();
  }
}

function renderModList() {
  const list  = document.getElementById('mod-list');
  const empty = document.getElementById('mod-list-empty');
  const pageEl = document.getElementById('mods-page');
  if (!list || !empty) return;
  list.querySelectorAll('.mod-item').forEach(e=>e.remove());

  let filtered = installedMods;
  if (modFilter === 'fabric')   filtered = installedMods.filter(m => m.loader === 'fabric');
  if (modFilter === 'forge')    filtered = installedMods.filter(m => m.loader === 'forge');
  if (modFilter === 'quilt')    filtered = installedMods.filter(m => m.loader === 'quilt');
  if (modFilter === 'neoforge') filtered = installedMods.filter(m => m.loader === 'neoforge');
  if (modFilter === 'disabled') filtered = installedMods.filter(m => m.disabled);

  // Suche
  const q = String(modSearch||'').toLowerCase();
  if (q) filtered = filtered.filter(m => {
    const name = String(m.name||'').toLowerCase();
    const ver  = String(m.version||'').toLowerCase();
    const src  = String(m.source||'').toLowerCase();
    const load = String(m.loader||'').toLowerCase();
    return name.includes(q) || ver.includes(q) || src.includes(q) || load.includes(q);
  });

  // Sortierung
  filtered.sort((a,b) => {
    let va, vb;
    if (modSort === 'name')   { va = String(a.name||'').toLowerCase(); vb = String(b.name||'').toLowerCase(); }
    else if (modSort === 'version') { va = String(a.version||'').toLowerCase(); vb = String(b.version||'').toLowerCase(); }
    else if (modSort === 'source')  { va = String(a.source||'').toLowerCase(); vb = String(b.source||'').toLowerCase(); }
    else if (modSort === 'loader')  { va = String(a.loader||'').toLowerCase(); vb = String(b.loader||'').toLowerCase(); }
    if (va < vb) return -1 * modSortDir;
    if (va > vb) return 1 * modSortDir;
    return 0;
  });

  if (!filtered.length) {
    empty.textContent = modFilter === 'disabled' ? 'No disabled mods.' : 'No mods installed yet.';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';

  // Deduplicate by modrinthId for display (show "all versions" mods once)
  const seen = new Set();
  const displayMods = [];
  filtered.forEach((mod) => {
    if (mod.downloadAllVersions && mod.modrinthId) {
      if (seen.has(mod.modrinthId)) return;
      seen.add(mod.modrinthId);
    }
    displayMods.push({ mod, realIdx: installedMods.indexOf(mod) });
  });

  appendItemsChunked(list, displayMods, ({ mod, realIdx }) => {
    const item = document.createElement('div');
    item.className = 'mod-item';
    const op = mod.disabled ? 'opacity:0.45' : '';
    const versionDisplay = mod.mcVersion === 'all' ? 'All versions' : `MC ${mod.mcVersion}`;
    const modVer = mod.version && mod.version !== 'latest' ? ` · ${mod.version}` : '';
    const typeLabel = '';
    const loaderBadgeColors = { forge:['#f16422','#f1642255'], neoforge:['#ff8800','#ff880055'], quilt:['#cc5599','#cc559955'] };
    const lbc = loaderBadgeColors[mod.loader] || ['#1bd96a','#1bd96a44'];
    const loaderBadge = mod.loader ? `<span style="font-size:.7em;padding:.1em .35em;border-radius:999px;border:1px solid ${lbc[1]};color:${lbc[0]};margin-left:.3em">${mod.loader==='any'?'Any':mod.loader||'Fabric'}</span>` : '';
    item.innerHTML = `
      ${mod.iconUrl ? `<img class="mod-icon" src="${mod.iconUrl}" style="${op}">` : `<div class="mod-icon" style="${op}"></div>`}
      <div class="mod-info" style="${op}">
        <div class="mod-name">${mod.name}${typeLabel}${loaderBadge}${mod.disabled?'<span style="color:#555;font-weight:normal;font-size:.76em"> (disabled)</span>':''}${mod.autoInstalled?'<span style="color:var(--acc);font-weight:normal;font-size:.76em"> (auto)</span>':''}</div>
        <div class="mod-meta">${versionDisplay}${modVer} · ${mod.source || 'Client Mod'}</div>
      </div>
      <div class="mod-btns">
        <label class="mod-switch" title="${mod.disabled?'Enable':'Disable'}"><input type="checkbox" class="mod-toggle" data-idx="${realIdx}" ${mod.disabled?'':'checked'}><span class="slider"></span></span>
        <button class="btn mod-btn mod-remove" data-idx="${realIdx}">Remove</button>
      </div>`;
    return item;
  }).then(() => {
    list.querySelectorAll('.mod-toggle').forEach(btn => {
      const idx = Number(btn.getAttribute('data-idx'));
      btn.addEventListener('change', () => {
        try {
          if (idx >= 0 && idx < installedMods.length) {
            installedMods[idx].disabled = !btn.checked;
            saveMods();
            renderModList();
          }
        } catch (err) {
          console.error('Mod toggle failed:', err);
          alert('Fehler: ' + (err && err.message || err));
        }
      });
    });
    list.querySelectorAll('.mod-remove').forEach(btn => {
      const idx = Number(btn.getAttribute('data-idx'));
      btn.addEventListener('click', () => {
        try {
          if (idx >= 0 && idx < installedMods.length) {
            installedMods.splice(idx, 1);
            saveMods();
            renderModList();
          }
        } catch (err) {
          console.error('Mod remove failed:', err);
          alert('Fehler: ' + (err && err.message || err));
        }
      });
    });
    if(pageEl) pageEl.scrollTop = 0;
  });
}

// ────────────────────────────────────────
// SKIN LIST + UPLOAD
// ────────────────────────────────────────
let skinList = [];

async function loadSkinList() {
  try { skinList = await ipcRenderer.invoke('load-skin-list'); if (!Array.isArray(skinList)) skinList = []; } catch { skinList = []; }
}
function saveSkinList() { ipcRenderer.send('save-skin-list', skinList); }

function setSkinUploadStatus(msg, color='#1bd96a') {
  const el = document.getElementById('skin-upload-status');
  if (el) { el.textContent = msg; el.style.color = color; }
}

async function applySkinFromDataUrl(dataUrl, model) {
  let acc = getSelectedAccount();
  if (!acc) { setSkinUploadStatus('No account selected', '#f44'); return; }
  if (!model && typeof dataUrl === 'string') {
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
      model = detectSlimFromTexture(img);
    } catch {}
  }
  acc = await refreshAccountToken(acc);
  if (!acc) { setSkinUploadStatus('Session expired. Please log in again.', '#f44'); return; }
  if (model) acc.skinModel = model;
  acc.skinUrl = dataUrl;
  ipcRenderer.send('save-accounts', accounts);
  loadSkinTexture(dataUrl);
  updateSkinDisplay();
  renderAccountList();
  if (acc.accessToken) {
    setSkinUploadStatus('Uploading skin...');
    const result = await ipcRenderer.invoke('upload-skin', { accessToken: acc.accessToken, skinDataUrl: dataUrl, variant: acc.skinModel || 'classic' });
    if (result.success) setSkinUploadStatus('⍓ Skin updated!');
    else setSkinUploadStatus('Upload failed: ' + result.error, '#f5a623');
  } else {
    setSkinUploadStatus('Please log in first to upload.', '#f5a623');
  }
}

function addSkinToList(dataUrl, name, silent, model) {
  const existing = skinList.find(s => s.dataUrl === dataUrl);
  if (existing) { if (model && existing.model !== model) { existing.model = model; saveSkinList(); } if(!silent) setSkinUploadStatus('Skin already in list', '#f5a623'); return; }
  // If it's an HTTP URL, download and convert to data URL for persistent storage
  if (dataUrl.startsWith('http')) {
    ipcRenderer.invoke('fetch-image-dataurl', dataUrl).then(base64 => {
      if (!base64) return;
      if (skinList.some(s => s.dataUrl === base64)) return;
      skinList.push({ name: name || 'Skin ' + (skinList.length+1), dataUrl: base64, model: model || null, addedAt: Date.now() });
      saveSkinList();
      if(!silent) setSkinUploadStatus('⍓ Added to skin list!');
    }).catch(()=>{});
    return;
  }
  skinList.push({ name: name || 'Skin ' + (skinList.length+1), dataUrl, model: model || null, addedAt: Date.now() });
  saveSkinList();
  if(!silent) setSkinUploadStatus('⍓ Added to skin list!');
}

// File picker → add to list
document.getElementById('skin-file-input').addEventListener('change', e => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => { addSkinToList(ev.target.result, file.name.replace(/\.png$/i,'')); };
  reader.readAsDataURL(file);
  e.target.value = '';
});

// URL → add to list
document.getElementById('skin-url-apply-btn').addEventListener('click', async () => {
  const url = document.getElementById('skin-url-input').value.trim();
  if (!url) return;
  setSkinUploadStatus('Loading skin...');
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    const reader = new FileReader();
    reader.onload = ev => {
      addSkinToList(ev.target.result, url.split('/').pop().replace(/\.png$/i,'') || 'URL Skin');
      document.getElementById('skin-url-input').value = '';
    };
    reader.readAsDataURL(blob);
  } catch(e) { setSkinUploadStatus('Failed: ' + e.message, '#f44'); }
});

// Skin List overlay
let skinListViewMode = '2d';
function renderSkinList() {
  const container = document.getElementById('skin-list-container');
  const emptyEl = document.getElementById('skin-list-empty');
  container.innerHTML = '';
  if (!skinList.length) { emptyEl.style.display = ''; return; }
  emptyEl.style.display = 'none';
  const is3d = skinListViewMode === '3d';
  container.style.gridTemplateColumns = 'repeat(auto-fill,minmax(8em,1fr))';
  skinList.forEach((skin, idx) => {
    const card = document.createElement('div');
    card.style.cssText = 'background:#1a1a1a;border:1px solid #2a2a2a;border-radius:8px;padding:.4em;cursor:pointer;text-align:center;transition:all .15s';
    card.onmouseenter = () => card.style.borderColor = 'var(--acc,#0088ff)';
    card.onmouseleave = () => card.style.borderColor = '#2a2a2a';
    if (is3d) {
      const wrap3d = document.createElement('div');
      wrap3d.style.cssText = 'width:4em;height:4em;background:#0a0a0a;border-radius:4px;overflow:hidden;margin:0 auto .3em;position:relative';
      const cvs3d = document.createElement('canvas');
      cvs3d.width = 200; cvs3d.height = 280;
      cvs3d.style.cssText = 'width:100%;height:100%;display:block;image-rendering:auto';
      wrap3d.appendChild(cvs3d);
      card.appendChild(wrap3d);
      setTimeout(() => renderSkin3DMini(cvs3d, skin.dataUrl), 50 + idx * 30);
    } else {
      const thumb = document.createElement('img');
      thumb.src = skin.dataUrl;
      thumb.style.cssText = 'width:4em;height:4em;image-rendering:pixelated;border-radius:4px;margin-bottom:.3em;display:block;margin-left:auto;margin-right:auto';
      card.appendChild(thumb);
    }
    const label = document.createElement('div');
    label.textContent = skin.name || 'Skin '+(idx+1);
    label.style.cssText = 'font-size:.72em;color:#aaa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:.25em;margin-top:.3em;justify-content:center';
    const applyBtn = document.createElement('button');
    applyBtn.className = 'btn btn-sm btn-primary';
    applyBtn.style.cssText = 'width:auto;font-size:.68em;padding:.2em .5em';
    applyBtn.textContent = 'Apply';
    applyBtn.onclick = (e) => { e.stopPropagation(); applySkinFromDataUrl(skin.dataUrl, skin.model || undefined); setSkinUploadStatus('Applied: ' + skin.name); };
    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-sm';
    delBtn.style.cssText = 'width:auto;font-size:.68em;padding:.2em .5em;color:#f44;border-color:#f4455';
    delBtn.textContent = '\u2715';
    delBtn.onclick = (e) => { e.stopPropagation(); skinList.splice(idx,1); saveSkinList(); renderSkinList(); };
    btns.appendChild(applyBtn); btns.appendChild(delBtn);
    card.appendChild(label); card.appendChild(btns);
    card.onclick = () => { applySkinFromDataUrl(skin.dataUrl, skin.model || undefined); setSkinUploadStatus('Applied: ' + skin.name); document.getElementById('skin-list-overlay').classList.remove('open'); };
    container.appendChild(card);
  });
}

function renderSkin3DMini(targetCanvas, skinUrl) {
  if (!window.THREE || !skinUrl) return;
  try {
    const W = 200, H = 280;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, W/H, 0.1, 100);
    camera.position.set(0, 0.8, 11); camera.lookAt(0, -0.6, 0);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(W, H); renderer.setClearColor(0x000000, 0); renderer.setPixelRatio(1);
    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const d1 = new THREE.DirectionalLight(0xffffff, 0.8); d1.position.set(2,4,3); scene.add(d1);
    const d2 = new THREE.DirectionalLight(0xaabbff, 0.3); d2.position.set(-2,-1,-2); scene.add(d2);
    const grp = new THREE.Group(); scene.add(grp);
    grp.scale.set(0.8,0.8,0.8);
    const loader = new THREE.TextureLoader();
    const isDataUrl = skinUrl.startsWith('data:');
    function buildWithTex(tex) {
      // Detect slim model from texture (same as launcher)
      const savedModel = skinModel;
      const img = tex.image;
      if (img) { skinModel = detectSlimFromTexture(img); }
      // Temporarily set skinMeshGroup so buildSkinMesh writes to our group
      const savedGroup = skinMeshGroup;
      skinMeshGroup = grp;
      buildSkinMesh(tex);
      skinMeshGroup = savedGroup;
      skinModel = savedModel;
      grp.rotation.y = 30 * Math.PI / 180;
      grp.rotation.x = 10 * Math.PI / 180;
      renderer.render(scene, camera);
      const ctx2 = targetCanvas.getContext('2d');
      ctx2.clearRect(0, 0, W, H);
      ctx2.drawImage(renderer.domElement, 0, 0);
      renderer.dispose();
    }
    if (isDataUrl) {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        const t = new THREE.CanvasTexture(c); t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter;
        buildWithTex(t);
      };
      img.src = skinUrl;
    } else {
      loader.load(skinUrl, t => { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; buildWithTex(t); });
    }
  } catch {}
}

// Skin list 2D/3D toggle
(function(){
  const toggle = document.getElementById('skin-list-view-toggle');
  const knob = document.getElementById('skin-list-view-knob');
  if(!toggle) return;
  function updateViewToggle(){
    if(skinListViewMode==='3d'){
      toggle.style.background='var(--acc,#0088ff)';
      knob.style.left='calc(100% - 1.1em)';
      knob.style.background='#fff';
    } else {
      toggle.style.background='#333';
      knob.style.left='.15em';
      knob.style.background='#888';
    }
  }
  toggle.addEventListener('click',()=>{
    skinListViewMode = skinListViewMode==='2d' ? '3d' : '2d';
    updateViewToggle();
    renderSkinList();
  });
  updateViewToggle();
})();

document.getElementById('skin-list-btn').addEventListener('click', () => { renderSkinList(); document.getElementById('skin-list-overlay').classList.add('open'); });
document.getElementById('skin-list-close').addEventListener('click', () => document.getElementById('skin-list-overlay').classList.remove('open'));
document.getElementById('skin-list-overlay').addEventListener('click', e => { if (e.target.id === 'skin-list-overlay') e.target.classList.remove('open'); });

loadSkinList();

// ────────────────────────────────────────
// SKIN PIXEL EDITOR
// ────────────────────────────────────────
function drawSteveSkin(c){
  const s='#C69C6D',h='#4A2300',t='#00AADD',p='#3B3B98',sh='#434343',w='#FFFFFF',e='#3B3B3B',m='#8B6848';
  function r(x,y,w2,h2,col){c.fillStyle=col;c.fillRect(x,y,w2,h2);}
  // â”€â”€ Head â”€â”€
  r(8,0,8,8,h);           // top: hair
  r(16,0,8,8,s);          // bottom: skin
  r(8,8,8,8,s);           // front: skin
  r(10,10,2,2,w);         // left eye white
  r(14,10,2,2,w);         // right eye white
  r(11,10,1,2,e);         // left pupil
  r(15,10,1,2,e);         // right pupil
  r(12,13,2,1,m);         // mouth
  r(24,8,8,8,h);          // back: hair
  r(16,8,8,8,s);          // right side
  r(16,8,8,2,h);          // right side hair
  r(0,8,8,8,s);           // left side
  r(0,8,8,2,h);           // left side hair
  // â”€â”€ Head overlay (hat layer) â”€â”€
  r(40,0,8,8,h); r(48,0,8,8,s);
  r(40,8,8,8,h);          // front overlay: hair
  r(56,8,8,8,h);          // back overlay: hair
  r(48,8,8,8,h); r(32,8,8,8,h);
  // â”€â”€ Body â”€â”€
  r(20,20,8,12,t);        // front: shirt
  r(22,20,4,12,'#0099CC'); // shirt shade
  r(32,20,8,12,t);        // back: shirt
  r(20,16,8,4,t);         // top: shirt
  r(28,16,8,4,t);         // bottom: shirt
  r(28,20,4,12,t);        // right: shirt
  r(16,20,4,12,t);        // left: shirt
  // â”€â”€ Right arm â”€â”€
  r(44,16,4,4,t);         // top
  r(48,16,4,4,t);         // bottom
  r(44,20,4,6,t);         // front upper: shirt
  r(44,26,4,6,s);         // front lower: skin
  r(52,20,4,6,t);         // back upper
  r(52,26,4,6,s);         // back lower
  r(48,20,4,6,t);         // right upper
  r(48,26,4,6,s);         // right lower
  r(40,20,4,6,t);         // left upper
  r(40,26,4,6,s);         // left lower
  // â”€â”€ Left arm â”€â”€
  r(36,48,4,4,t); r(40,48,4,4,t);
  r(36,52,4,6,t); r(36,58,4,6,s);
  r(44,52,4,6,t); r(44,58,4,6,s);
  r(40,52,4,6,t); r(40,58,4,6,s);
  r(32,52,4,6,t); r(32,58,4,6,s);
  // â”€â”€ Right leg â”€â”€
  r(4,16,4,4,p); r(8,16,4,4,p);
  r(4,20,4,8,p);          // front upper: pants
  r(4,28,4,4,sh);         // front lower: shoes
  r(12,20,4,8,p);         // back upper
  r(12,28,4,4,sh);        // back lower
  r(8,20,4,8,p);          // right upper
  r(8,28,4,4,sh);         // right lower
  r(0,20,4,8,p);          // left upper
  r(0,28,4,4,sh);         // left lower
  // â”€â”€ Left leg â”€â”€
  r(20,48,4,4,p); r(24,48,4,4,p);
  r(20,52,4,8,p); r(20,60,4,4,sh);
  r(28,52,4,8,p); r(28,60,4,4,sh);
  r(24,52,4,8,p); r(24,60,4,4,sh);
  r(16,52,4,8,p); r(16,60,4,4,sh);
  // â”€â”€ Leg overlay (pants layer) â”€â”€
  r(4,36,4,12,p); r(8,36,4,12,p);
  r(12,36,4,12,p); r(0,36,4,12,p);
  r(20,36,4,12,p); r(24,36,4,12,p);
  r(28,36,4,12,p); r(16,36,4,12,p);
  // â”€â”€ Body overlay â”€â”€
  r(20,36,8,12,t); r(32,36,8,12,t);
  r(20,32,8,4,t); r(28,32,8,4,t);
  r(28,36,4,12,t); r(16,36,4,12,t);
  // â”€â”€ Arm overlay â”€â”€
  r(44,36,4,12,t); r(52,36,4,12,t);
  r(44,32,4,4,t); r(48,32,4,4,t);
  r(48,36,4,12,t); r(40,36,4,12,t);
  r(36,36,4,12,t); r(44,36,4,12,t);
  r(36,32,4,4,t); r(40,32,4,4,t);
  r(40,36,4,12,t); r(32,36,4,12,t);
}
// ────────────────────────────────────────
(function(){
  const overlay = document.getElementById('skin-editor-overlay');
  const canvas = document.getElementById('skin-ed-canvas');
  const ctx = canvas.getContext('2d');
  const colorInput = document.getElementById('skin-ed-color');
  const coordsEl = document.getElementById('skin-ed-coords');
  let currentTool = 'pencil';
  let isDrawing = false;
  let showTemplate = false;
  let ed3dTex = null;
  let skinEdLayer = 'inner';

  // Skin UV template overlay (body part outlines)
  const templateOverlay = document.createElement('canvas');
  templateOverlay.width = 64; templateOverlay.height = 64;
  const tctx = templateOverlay.getContext('2d');
  function drawTemplate(){
    tctx.clearRect(0,0,64,64);
    const isOuter = skinEdLayer === 'outer';
    tctx.strokeStyle='rgba(255,255,255,0.35)'; tctx.lineWidth=0.4;
    tctx.fillStyle='rgba(255,255,255,0.12)'; tctx.font='2.2px sans-serif';
    if(!isOuter){
      // Inner layer regions
      // Head
      tctx.strokeRect(8,8,8,8);
      tctx.fillText('Head',9.5,14);
      // Body
      tctx.strokeRect(20,20,8,12);
      tctx.fillText('Body',21,27);
      // Right Arm
      tctx.strokeRect(44,20,4,12);
      tctx.fillText('RArm',44,27);
      // Left Arm
      tctx.strokeRect(36,52,4,12);
      tctx.fillText('LArm',36.5,59);
      // Right Leg
      tctx.strokeRect(4,20,4,12);
      tctx.fillText('RLeg',4,27);
      // Left Leg
      tctx.strokeRect(20,52,4,12);
      tctx.fillText('LLeg',20.5,59);
      // Mark outer layer areas as dimmed
      tctx.fillStyle='rgba(0,0,0,0.25)';
      tctx.fillRect(40,0,24,16);
      tctx.fillRect(16,32,32,16);
      tctx.fillRect(32,48,32,16);
      tctx.fillRect(0,32,16,16);
      tctx.fillStyle='rgba(255,255,255,0.12)';
      tctx.font='1.8px sans-serif';
      tctx.fillText('Outer layer (in 3D)',36,8);
    } else {
      // Outer layer regions
      // Head overlay
      tctx.strokeRect(40,0,8,8);
      tctx.fillText('Hat',41,5);
      tctx.strokeRect(48,0,8,8);
      tctx.strokeRect(40,8,8,8);
      tctx.strokeRect(48,8,8,8);
      tctx.strokeRect(32,8,8,8);
      tctx.strokeRect(56,8,8,8);
      // Body overlay
      tctx.strokeRect(20,36,8,12);
      tctx.fillText('Jacket',20.5,43);
      tctx.strokeRect(32,36,8,12);
      tctx.strokeRect(20,32,8,4);
      tctx.strokeRect(28,32,8,4);
      tctx.strokeRect(28,36,4,12);
      tctx.strokeRect(16,36,4,12);
      // Right Arm overlay
      tctx.strokeRect(44,36,4,12);
      tctx.fillText('RSleeve',44,43);
      tctx.strokeRect(52,36,4,12);
      tctx.strokeRect(44,32,4,4);
      tctx.strokeRect(48,32,4,4);
      tctx.strokeRect(48,36,4,12);
      tctx.strokeRect(40,36,4,12);
      // Left Arm overlay
      tctx.strokeRect(36,36,4,12);
      tctx.fillText('LSleeve',36.5,43);
      tctx.strokeRect(44,36,4,12);
      tctx.strokeRect(36,32,4,4);
      tctx.strokeRect(40,32,4,4);
      tctx.strokeRect(40,36,4,12);
      tctx.strokeRect(32,36,4,12);
      // Right Leg overlay
      tctx.strokeRect(4,36,4,12);
      tctx.fillText('RPants',4,43);
      tctx.strokeRect(8,36,4,12);
      tctx.strokeRect(12,36,4,12);
      tctx.strokeRect(0,36,4,12);
      // Left Leg overlay
      tctx.strokeRect(20,36,4,12);
      tctx.fillRect(20,48,16,16);
      tctx.fillText('LPants',20.5,55);
      tctx.strokeRect(24,36,4,12);
      tctx.strokeRect(28,36,4,12);
      tctx.strokeRect(16,36,4,12);
      // Mark inner layer areas as dimmed
      tctx.fillStyle='rgba(0,0,0,0.25)';
      tctx.fillRect(8,8,8,8);
      tctx.fillRect(20,20,8,12);
      tctx.fillRect(44,20,4,12);
      tctx.fillRect(36,52,4,12);
      tctx.fillRect(4,20,4,12);
      tctx.fillRect(20,52,4,12);
      tctx.fillStyle='rgba(255,255,255,0.12)';
      tctx.font='1.8px sans-serif';
      tctx.fillText('Inner layer (hidden)',8,62);
    }
  }
  drawTemplate();
  function updateTemplateOverlay(){ drawTemplate(); }

  // Scale canvas display
  const displaySize = Math.min(512, window.innerWidth * 0.7);
  canvas.style.width = displaySize + 'px';
  canvas.style.height = displaySize + 'px';

  // Initialize with Steve skin
  ctx.clearRect(0,0,64,64);
  drawSteveSkin(ctx);

  function getPixelCoords(e){
    const rect = canvas.getBoundingClientRect();
    const scaleX = 64 / rect.width, scaleY = 64 / rect.height;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: Math.floor((clientX - rect.left) * scaleX),
      y: Math.floor((clientY - rect.top) * scaleY)
    };
  }

  function setPixel(x,y,color){
    if(x<0||x>=64||y<0||y>=64)return;
    ctx.fillStyle = color;
    ctx.fillRect(x,y,1,1);
  }

  function getPixel(x,y){
    if(x<0||x>=64||y<0||y>=64)return null;
    const d = ctx.getImageData(x,y,1,1).data;
    return `rgba(${d[0]},${d[1]},${d[2]},${d[3]/255})`;
  }

  function hexToRgba(hex){
    const r=parseInt(hex.slice(1,3),16), g=parseInt(hex.slice(3,5),16), b=parseInt(hex.slice(5,7),16);
    return `rgba(${r},${g},${b},1)`;
  }

  function floodFill(sx,sy,fillColor){
    const imageData = ctx.getImageData(0,0,64,64);
    const data = imageData.data;
    const targetIdx = (sy*64+sx)*4;
    const tr=data[targetIdx],tg=data[targetIdx+1],tb=data[targetIdx+2],ta=data[targetIdx+3];
    const fc = fillColor.match(/\d+/g).map(Number);
    if(tr===fc[0]&&tg===fc[1]&&tb===fc[2]&&ta===fc[3])return;
    const stack=[[sx,sy]];
    const visited=new Set();
    while(stack.length){
      const [x,y]=stack.pop();
      if(x<0||x>=64||y<0||y>=64)continue;
      const key=y*64+x;
      if(visited.has(key))continue;
      visited.add(key);
      const idx=key*4;
      if(Math.abs(data[idx]-tr)>2||Math.abs(data[idx+1]-tg)>2||Math.abs(data[idx+2]-tb)>2||Math.abs(data[idx+3]-ta)>2)continue;
      data[idx]=fc[0];data[idx+1]=fc[1];data[idx+2]=fc[2];data[idx+3]=fc[3];
      stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);
    }
    ctx.putImageData(imageData,0,0);
  }

  function handleDraw(e){
    const {x,y}=getPixelCoords(e);
    coordsEl.textContent=`${x},${y}`;
    if(!isDrawing)return;
    const color=hexToRgba(colorInput.value);
    if(currentTool==='pencil')setPixel(x,y,color);
    else if(currentTool==='eraser')setPixel(x,y,'rgba(0,0,0,0)');
    else if(currentTool==='eyedropper'){
      const c=getPixel(x,y);
      if(c&&c!=='rgba(0,0,0,0)'){
        const m=c.match(/[\d.]+/g);
        if(m)colorInput.value='#'+[m[0],m[1],m[2]].map(v=>(+v).toString(16).padStart(2,'0')).join('');
      }
    }
    if(ed3dTex)ed3dTex.needsUpdate=true;
  }

  canvas.addEventListener('mousedown',e=>{
    isDrawing=true;
    const {x,y}=getPixelCoords(e);
    if(currentTool==='fill'){floodFill(x,y,hexToRgba(colorInput.value));isDrawing=false;if(ed3dTex)ed3dTex.needsUpdate=true;return;}
    if(currentTool==='eyedropper'){
      const c=getPixel(x,y);
      if(c&&c!=='rgba(0,0,0,0)'){
        const m=c.match(/[\d.]+/g);
        if(m)colorInput.value='#'+[m[0],m[1],m[2]].map(v=>(+v).toString(16).padStart(2,'0')).join('');
      }
      isDrawing=false;return;
    }
    handleDraw(e);
  });
  canvas.addEventListener('mousemove',handleDraw);
  canvas.addEventListener('mouseup',()=>isDrawing=false);
  canvas.addEventListener('mouseleave',()=>isDrawing=false);
  canvas.addEventListener('touchstart',e=>{e.preventDefault();isDrawing=true;handleDraw(e);},{passive:false});
  canvas.addEventListener('touchmove',e=>{e.preventDefault();handleDraw(e);},{passive:false});
  canvas.addEventListener('touchend',()=>isDrawing=false);

  // Tool buttons
  document.querySelectorAll('.skin-editor-toolbar .tool-btn[data-tool]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('.skin-editor-toolbar .tool-btn[data-tool]').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      currentTool=btn.dataset.tool;
    });
  });

  // Layer toggle
  const layerToggle = document.getElementById('skin-ed-layer-toggle');
  const layerKnob = document.getElementById('skin-ed-layer-knob');
  function updateLayerToggle(){
    if(skinEdLayer==='outer'){
      layerToggle.style.background='var(--acc,#0088ff)';
      layerKnob.style.left='calc(100% - 1.1em)';
      layerKnob.style.background='#fff';
    } else {
      layerToggle.style.background='#333';
      layerKnob.style.left='.15em';
      layerKnob.style.background='#888';
    }
    const labelsEl = document.getElementById('skin-ed-body-labels');
    if(labelsEl){
      if(skinEdLayer==='outer'){
        labelsEl.textContent='Outer Layer — Hat(40,0) · Jacket(20,36) · R.Sleeve(44,36) · L.Sleeve(36,36) · R.Pants(4,36) · L.Pants(20,36) — drag to rotate 3D preview';
      } else {
        labelsEl.textContent='Inner Layer — Head(8,8) · Body(20,20) · Right Arm(44,20) · Left Arm(36,52) · Right Leg(4,20) · Left Leg(20,52) — drag to rotate 3D preview';
      }
    }
  }
  if(layerToggle) layerToggle.addEventListener('click',()=>{
    skinEdLayer = skinEdLayer==='inner' ? 'outer' : 'inner';
    updateLayerToggle();
    updateTemplateOverlay();
  });
  updateLayerToggle();

  // Skin model (Classic/Slim) toggle — persists per skin/account
  const modelToggle = document.getElementById('skin-ed-model-toggle');
  function updateModelToggle(){
    if(!modelToggle)return;
    modelToggle.textContent = skinModel==='slim' ? 'ðŸ§ Slim' : 'ðŸ§ Classic';
    modelToggle.title = skinModel==='slim' ? 'Current: Slim (schmale Arme) — klicken für Classic' : 'Current: Classic (breite Arme) — klicken für Slim';
  }
  if(modelToggle) modelToggle.addEventListener('click',()=>{
    skinModel = skinModel==='slim' ? 'classic' : 'slim';
    const acc=getSelectedAccount();
    if(acc){acc.skinModel=skinModel;ipcRenderer.send('save-accounts',accounts);}
    updateModelToggle();
    if(ed3dGroup&&ed3dTex)buildEditorSkinMesh(ed3dGroup,ed3dTex);
  });
  updateModelToggle();

  // Clear
  document.getElementById('skin-ed-clear').addEventListener('click',()=>{
    if(!confirm('Clear entire skin?'))return;
    ctx.clearRect(0,0,64,64);
    if(ed3dTex)ed3dTex.needsUpdate=true;
  });

  // Template toggle - draws grid overlay on display canvas only
  document.getElementById('skin-ed-template').addEventListener('click',()=>{
    showTemplate=!showTemplate;
    document.getElementById('skin-ed-template').classList.toggle('active',showTemplate);
    redrawCanvas();
  });

  function redrawCanvas(){
    // Re-render the skin data + optional template overlay
    // The actual pixel data is always in ctx, template is cosmetic
  }

  // Open editor — load currently selected skin into the canvas
  function drawEditorImage(src){
    ctx.clearRect(0,0,64,64);
    if(!src){ drawSteveSkin(ctx); if(ed3dTex)ed3dTex.needsUpdate=true; return; }
    if(typeof src==='object' && src.width!==undefined){
      ctx.drawImage(src,0,0,64,64);
      if(ed3dTex)ed3dTex.needsUpdate=true;
      return;
    }
    const img=new Image(); img.crossOrigin='anonymous';
    img.onload=()=>{ ctx.clearRect(0,0,64,64); ctx.drawImage(img,0,0,64,64); if(ed3dTex)ed3dTex.needsUpdate=true; };
    img.src=src;
  }
  function loadSelectedSkinIntoEditor(){
    const acc=getSelectedAccount();
    if(acc && acc.skinModel) skinModel=acc.skinModel;
    let src=null;
    if(acc && acc.skinUrl) src=acc.skinUrl;
    else if(skinTexture && skinTexture.image) src=skinTexture.image;
    drawEditorImage(src);
    updateModelToggle();
  }
  document.getElementById('skin-editor-btn').addEventListener('click',()=>{
    overlay.classList.add('open');
    loadSelectedSkinIntoEditor();
    setTimeout(initSkinEditor3D, 100);
  });

  // Close editor
  document.getElementById('skin-ed-close').addEventListener('click',()=>{
    overlay.classList.remove('open');
  });
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.classList.remove('open');});

  // Add to skin list from editor
  document.getElementById('skin-ed-apply').addEventListener('click',()=>{
    const dataUrl = canvas.toDataURL('image/png');
    addSkinToList(dataUrl, 'Pixel Editor Skin', false, skinModel);
    setSkinUploadStatus('Added to skin list!');
    overlay.classList.remove('open');
  });

  // Export PNG
  document.getElementById('skin-ed-export').addEventListener('click',()=>{
    const link=document.createElement('a');
    link.download='skin.png';
    link.href=canvas.toDataURL('image/png');
    link.click();
  });

  // Import PNG
  document.getElementById('skin-ed-import').addEventListener('click',()=>{
    const inp=document.createElement('input');
    inp.type='file'; inp.accept='image/png';
    inp.onchange=e=>{
      const file=e.target.files[0];if(!file)return;
      const img=new Image();
      img.onload=()=>{
        ctx.clearRect(0,0,64,64);
        ctx.drawImage(img,0,0,64,64);
      };
      img.src=URL.createObjectURL(file);
    };
    inp.click();
  });

  // Template overlay rendering
  function renderTemplateOnCanvas(){
    if(!showTemplate)return;
    ctx.drawImage(templateOverlay,0,0);
  }

  // â”€â”€ Skin 3D Editor â”€â”€
  let ed3dRenderer=null, ed3dScene=null, ed3dCamera=null, ed3dGroup=null, ed3dRaycaster=null;
  let ed3dRotY=30, ed3dRotX=10, ed3dDragActive=false, ed3dDragSX=0, ed3dDragSY=0, ed3dDragRY=0, ed3dDragRX=0;

  function initSkinEditor3D(){
    if(!window.THREE)return;
    const wrap=document.getElementById('skin-ed-3d-wrap');
    if(!wrap)return;
    const W=wrap.clientWidth||300, H=wrap.clientHeight||400;
    ed3dScene=new THREE.Scene();
    ed3dCamera=new THREE.PerspectiveCamera(35,W/H,0.1,100);
    ed3dCamera.position.set(0,0.8,11);ed3dCamera.lookAt(0,-0.6,0);
    ed3dRenderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
    ed3dRenderer.setSize(W,H);ed3dRenderer.setClearColor(0x000000,0);
    ed3dRenderer.setPixelRatio(window.devicePixelRatio||1);
    wrap.innerHTML='';wrap.appendChild(ed3dRenderer.domElement);
    ed3dRenderer.domElement.style.width='100%';ed3dRenderer.domElement.style.height='100%';
    ed3dScene.add(new THREE.AmbientLight(0xffffff,0.7));
    const dl1=new THREE.DirectionalLight(0xffffff,0.8);dl1.position.set(2,4,3);ed3dScene.add(dl1);
    const dl2=new THREE.DirectionalLight(0xaabbff,0.3);dl2.position.set(-2,-1,-2);ed3dScene.add(dl2);
    ed3dGroup=new THREE.Group();ed3dScene.add(ed3dGroup);
    ed3dTex=new THREE.CanvasTexture(canvas);
    ed3dTex.magFilter=THREE.NearestFilter;ed3dTex.minFilter=THREE.NearestFilter;
    buildEditorSkinMesh(ed3dGroup,ed3dTex);
    ed3dGroup.scale.set(0.8,0.8,0.8);
    ed3dRaycaster=new THREE.Raycaster();
    wrap.addEventListener('contextmenu',e=>e.preventDefault());
    wrap.addEventListener('mousedown',e=>{
      if(e.button===0){
        paintSkin3D(e,wrap);
        const onMove=ev=>paintSkin3D(ev,wrap);
        const onUp=()=>{document.removeEventListener('mousemove',onMove);document.removeEventListener('mouseup',onUp);};
        document.addEventListener('mousemove',onMove);document.addEventListener('mouseup',onUp);
      }else{
        ed3dDragActive=true;ed3dDragSX=e.clientX;ed3dDragSY=e.clientY;
        ed3dDragRY=ed3dRotY;ed3dDragRX=ed3dRotX;
        const onMove=ev=>{
          if(!ed3dDragActive)return;
          ed3dRotY=ed3dDragRY+(ev.clientX-ed3dDragSX)*0.6;
          ed3dRotX=Math.max(-35,Math.min(35,ed3dDragRX+(ev.clientY-ed3dDragSY)*0.3));
        };
        const onUp=()=>{ed3dDragActive=false;document.removeEventListener('mousemove',onMove);document.removeEventListener('mouseup',onUp);};
        document.addEventListener('mousemove',onMove);document.addEventListener('mouseup',onUp);
      }
    });
    wrap.addEventListener('wheel',e=>{e.preventDefault();ed3dCamera.position.z=Math.max(5,Math.min(25,ed3dCamera.position.z+e.deltaY*0.01));},{passive:false});
    let tStart=null;
    wrap.addEventListener('touchstart',e=>{const t=e.touches[0];tStart={x:t.clientX,y:t.clientY};ed3dDragRY=ed3dRotY;ed3dDragRX=ed3dRotX;});
    wrap.addEventListener('touchmove',e=>{if(!tStart)return;const t=e.touches[0];ed3dRotY=ed3dDragRY+(t.clientX-tStart.x)*0.6;ed3dRotX=Math.max(-35,Math.min(35,ed3dDragRX+(t.clientY-tStart.y)*0.3));e.preventDefault();},{passive:false});
    wrap.addEventListener('touchend',()=>tStart=null);
    const ro=new ResizeObserver(()=>{const w=wrap.clientWidth,h=wrap.clientHeight;if(w>0&&h>0){ed3dRenderer.setSize(w,h);ed3dCamera.aspect=w/h;ed3dCamera.updateProjectionMatrix();}});
    ro.observe(wrap);
    (function loop(){
      if(!wrap.isConnected){ed3dRenderer.dispose();return;}
      requestAnimationFrame(loop);
      ed3dGroup.rotation.y=ed3dRotY*Math.PI/180;ed3dGroup.rotation.x=ed3dRotX*Math.PI/180;
      ed3dRenderer.render(ed3dScene,ed3dCamera);
    })();
  }

  function paintSkin3D(e,wrap){
    if(!ed3dRaycaster||!ed3dGroup||!ed3dCamera)return;
    const rect=wrap.getBoundingClientRect();
    const mx=((e.clientX-rect.left)/rect.width)*2-1;
    const my=-((e.clientY-rect.top)/rect.height)*2+1;
    ed3dRaycaster.setFromCamera(new THREE.Vector2(mx,my),ed3dCamera);
    const hits=ed3dRaycaster.intersectObjects(ed3dGroup.children,true);
    if(hits.length>0&&hits[0].uv){
      const uv=hits[0].uv;
      const px=Math.min(63,Math.max(0,Math.floor(uv.x*64)));
      const py=Math.min(63,Math.max(0,Math.floor((1-uv.y)*64)));
      const color=hexToRgba(colorInput.value);
      if(currentTool==='pencil')setPixel(px,py,color);
      else if(currentTool==='eraser')setPixel(px,py,'rgba(0,0,0,0)');
      else if(currentTool==='fill')floodFill(px,py,color);
      else if(currentTool==='eyedropper'){
        const c=getPixel(px,py);
        if(c&&c!=='rgba(0,0,0,0)'){
          const m=c.match(/[\d.]+/g);
          if(m)colorInput.value='#'+[m[0],m[1],m[2]].map(v=>(+v).toString(16).padStart(2,'0')).join('');
        }
      }
      if(ed3dTex)ed3dTex.needsUpdate=true;
    }
  }

  function buildEditorSkinMesh(group,tex){
    while(group.children.length)group.remove(group.children[0]);
    const U=0.25,isSlim=skinModel==='slim',armW=isSlim?3:4,armX=isSlim?5.5:6;
    const hg=new THREE.Group();hg.position.set(0,U*22,0);
    hg.add(skinBox(U*8,U*8,U*8,0,0,0,tex,uv(8,8,8,8),uv(24,8,8,8),uv(8,0,8,8),uv(16,0,8,8),uv(16,8,8,8),uv(0,8,8,8)));
    if(tex){const ov=skinBox(U*9,U*9,U*9,0,0,0,tex,uv(40,8,8,8),uv(56,8,8,8),uv(40,0,8,8),uv(48,0,8,8),uv(48,8,8,8),uv(32,8,8,8));ov.renderOrder=1;hg.add(ov);}
    group.add(hg);
    group.add(skinBox(U*8,U*12,U*4,0,U*12,0,tex,uv(20,20,8,12),uv(32,20,8,12),uv(20,16,8,4),uv(28,16,8,4),uv(28,20,4,12),uv(16,20,4,12)));
    if(tex){const j=skinBox(U*8.5,U*12.5,U*4.5,0,U*12,0,tex,uv(20,36,8,12),uv(32,36,8,12),uv(20,32,8,4),uv(28,32,8,4),uv(28,36,4,12),uv(16,36,4,12));j.renderOrder=1;group.add(j);}
    group.add(skinBox(U*armW,U*12,U*4,-U*armX,U*12,0,tex,uv(44,20,armW,12),uv(44+armW+4,20,armW,12),uv(44,16,armW,4),uv(44+armW,16,armW,4),uv(44-4,20,armW,12),uv(44+armW,20,armW,12)));
    if(tex){const s=skinBox(U*(armW+.5),U*12.5,U*4.5,-U*armX,U*12,0,tex,uv(44,36,armW,12),uv(44+armW+4,36,armW,12),uv(44,32,armW,4),uv(44+armW,32,armW,4),uv(44-4,36,armW,12),uv(44+armW,36,armW,12));s.renderOrder=1;group.add(s);}
    group.add(skinBox(U*armW,U*12,U*4,U*armX,U*12,0,tex,uv(36,52,armW,12),uv(36+armW+4,52,armW,12),uv(36,48,armW,4),uv(36+armW,48,armW,4),uv(36+armW,52,armW,12),uv(36-4,52,armW,12)));
    if(tex){const s=skinBox(U*(armW+.5),U*12.5,U*4.5,U*armX,U*12,0,tex,uv(52,52,armW,12),uv(52+armW+4,52,armW,12),uv(52,48,armW,4),uv(52+armW,48,armW,4),uv(52+armW,52,armW,12),uv(52-4,52,armW,12));s.renderOrder=1;group.add(s);}
    group.add(skinBox(U*4,U*12,U*4,-U*2,0,0,tex,uv(4,20,4,12),uv(12,20,4,12),uv(4,16,4,4),uv(8,16,4,4),uv(0,20,4,12),uv(8,20,4,12)));
    if(tex){const p=skinBox(U*4.5,U*12.5,U*4.5,-U*2,0,0,tex,uv(4,36,4,12),uv(12,36,4,12),uv(4,32,4,4),uv(8,32,4,4),uv(0,36,4,12),uv(8,36,4,12));p.renderOrder=1;group.add(p);}
    group.add(skinBox(U*4,U*12,U*4,U*2,0,0,tex,uv(20,52,4,12),uv(28,52,4,12),uv(20,48,4,4),uv(24,48,4,4),uv(24,52,4,12),uv(16,52,4,12)));
    if(tex){const p=skinBox(U*4.5,U*12.5,U*4.5,U*2,0,0,tex,uv(4,52,4,12),uv(12,52,4,12),uv(4,48,4,4),uv(8,48,4,4),uv(8,52,4,12),uv(0,52,4,12));p.renderOrder=1;group.add(p);}
    group.position.set(0,-U*12,0);
  }
})();

// ────────────────────────────────────────
// CAPE PIXEL EDITOR
// ────────────────────────────────────────
(function(){
  const overlay = document.getElementById('cape-editor-overlay');
  const canvas = document.getElementById('cape-ed-canvas');
  const ctx = canvas.getContext('2d');
  const colorInput = document.getElementById('cape-ed-color');
  const coordsEl = document.getElementById('cape-ed-coords');
  const CANVAS_W=64, CANVAS_H=32;
  const ART_W=22, ART_H=17;
  let currentTool='pencil', isDrawing=false;

  function setCapeCanvasSize(){
    const panel=document.getElementById('cape-editor-overlay').querySelector('.skin-editor-panel');
    const avail=((panel&&panel.clientWidth?panel.clientWidth:900)-360);
    const size=Math.max(320,Math.min(760,avail));
    canvas.style.width=size+'px';
    canvas.style.height=(size*CANVAS_H/CANVAS_W)+'px';
  }
  setCapeCanvasSize();

  // Cape template overlay — loaded from cape_template.png (512x256), drawn over
  // the grid, toggleable via the toolbar button, purely visual, never saved.
  // Baked-in text is overpainted with the region color; labels are drawn as a
  // separate crisp overlay on top (not part of the template, not in the 3D).
  const templateCanvas=document.getElementById('cape-ed-template');
  const templateCtx=templateCanvas.getContext('2d');
  templateCanvas.width=CANVAS_W;templateCanvas.height=CANVAS_H;
  const TR=(r,g,b,a)=>`rgba(${r},${g},${b},${a})`;
  function drawCapeTemplateFallback(){
    templateCtx.clearRect(0,0,CANVAS_W,CANVAS_H);
    templateCtx.fillStyle=TR(120,255,160,.32);templateCtx.fillRect(1,0,10,1);      // TOP strip (row 0, left half)
    templateCtx.fillStyle=TR(120,255,160,.32);templateCtx.fillRect(12,0,10,1);     // BOTTOM strip (row 0, right half)
    templateCtx.fillStyle=TR(255,180,80,.32);templateCtx.fillRect(0,1,1,16);       // LEFT side strip
    templateCtx.fillStyle=TR(150,180,255,.32);templateCtx.fillRect(1,1,10,16);     // BACK
    templateCtx.fillStyle=TR(255,110,190,.32);templateCtx.fillRect(11,1,1,16);     // RIGHT side strip
    templateCtx.fillStyle=TR(120,255,180,.32);templateCtx.fillRect(12,1,10,16);    // FRONT
    templateCtx.strokeStyle='rgba(0,0,0,.35)';templateCtx.lineWidth=.5;
    templateCtx.strokeRect(.25,.25,ART_W-.5,ART_H-.5);
  }
  function makeCleanTemplate(){
    const src=document.createElement('canvas');src.width=512;src.height=256;
    const sg=src.getContext('2d');
    sg.drawImage(tplImg,0,0);
    const sd=sg.getImageData(0,0,512,256).data;
    const out=document.createElement('canvas');out.width=CANVAS_W;out.height=CANVAS_H;
    const og=out.getContext('2d');
    const img=og.createImageData(CANVAS_W,CANVAS_H);
    for(let y=0;y<CANVAS_H;y++){
      for(let x=0;x<CANVAS_W;x++){
        if(x>=ART_W||y>=ART_H){const o=(y*CANVAS_W+x)*4;img.data[o]=0;img.data[o+1]=0;img.data[o+2]=0;img.data[o+3]=0;continue;}
        const hist=new Map();
        for(let dy=0;dy<8;dy++)for(let dx=0;dx<8;dx++){
          const i=((y*8+dy)*512+(x*8+dx))*4;
          if(sd[i+3]<80)continue;
          const q=(sd[i]>>5)+','+(sd[i+1]>>5)+','+(sd[i+2]>>5);
          if(!hist.has(q))hist.set(q,[0,0,0,0]);
          const v=hist.get(q);v[0]++;v[1]+=sd[i];v[2]+=sd[i+1];v[3]+=sd[i+2];
        }
        let best=null,bestN=0;
        hist.forEach((v)=>{if(v[0]>bestN){best=v;bestN=v[0];}});
        const o=(y*CANVAS_W+x)*4;
        if(best){img.data[o]=best[1]/best[0];img.data[o+1]=best[2]/best[0];img.data[o+2]=best[3]/best[0];img.data[o+3]=255;}
        else{img.data[o]=0;img.data[o+1]=0;img.data[o+2]=0;img.data[o+3]=0;}
      }
    }
    og.putImageData(img,0,0);
    return out;
  }
  function buildCapeLabels(){
    const g=document.getElementById('cape-ed-labels');
    if(!g)return;
    g.innerHTML='';
    const pct=v=>(v*100)+'%';
    function tag(txt,x,y,color){
      const l=document.createElement('div');
      l.textContent=txt;
      l.style.cssText=`position:absolute;left:${pct(x/CANVAS_W)};top:${pct(y/CANVAS_H)};transform:translate(-50%,-50%);font-size:10px;letter-spacing:.4px;color:${color};opacity:.9;user-select:none;pointer-events:none;font-weight:600;text-shadow:0 1px 2px rgba(0,0,0,.9);white-space:nowrap`;
      g.appendChild(l);
    }
tag('TOP', 5.5, 0.4, '#7fe8a8');
    tag('LEFT', 0.5, 8, '#ffb04e');
tag('BACK', 6, 8, '#9fb6ff');
    tag('RIGHT', 11.5, 8, '#ff86c8');
    tag('FRONT', 16.5, 8, '#8fffb0');
    tag('BOTTOM', 16.5, 0.4, '#7fe8a8');
  }
  let tplImg=null, tplClean=null;
  function drawCapeTemplate(){
    if(tplClean){
      templateCtx.clearRect(0,0,CANVAS_W,CANVAS_H);
      templateCtx.globalAlpha=0.55;
      templateCtx.drawImage(tplClean,0,0);
      templateCtx.globalAlpha=1;
    }else if(tplImg&&tplImg.complete&&tplImg.naturalWidth>0){
      templateCtx.clearRect(0,0,CANVAS_W,CANVAS_H);
      templateCtx.globalAlpha=0.55;
      templateCtx.drawImage(tplImg,0,0,CANVAS_W,CANVAS_H);
      templateCtx.globalAlpha=1;
    }else{
      drawCapeTemplateFallback();
    }
  }
  drawCapeTemplate();
  buildCapeLabels();
  tplImg=new Image();
  tplImg.onload=()=>{tplClean=makeCleanTemplate();drawCapeTemplate();if(window._capeEdRebuild)window._capeEdRebuild();};
  tplImg.src='./cape_template.png';
  let capeEdShowTemplate=true;
  const templateBtn=document.getElementById('cape-ed-template-toggle');
  templateBtn.addEventListener('click',()=>{
    capeEdShowTemplate=!capeEdShowTemplate;
    templateCanvas.style.display=capeEdShowTemplate?'':'none';
    document.getElementById('cape-ed-labels').style.display=capeEdShowTemplate?'':'none';
    templateBtn.classList.toggle('active',capeEdShowTemplate);
    if(window._capeEdRebuild)window._capeEdRebuild();
  });

  ctx.fillStyle='#FFFFFF';
  ctx.fillRect(0,0,ART_W,ART_H);

  // Load saved cape, or the equipped Minecraft cape as the starting base
  (async()=>{
    try{
      const saved=await ipcRenderer.invoke('load-custom-cape');
      if(saved){
        const img=new Image();
        img.onload=()=>{ctx.clearRect(0,0,CANVAS_W,CANVAS_H);if(img.width===ART_W&&img.height===ART_H){ctx.drawImage(img,0,0);}else{ctx.drawImage(img,0,0,CANVAS_W,CANVAS_H);}if(window._capeEdRebuild)window._capeEdRebuild();};
        img.src=saved;
        document.getElementById('cape-custom-status').textContent='Custom cape active';
        document.getElementById('cape-custom-status').style.color='#1bd96a';
        document.getElementById('cape-custom-toggle').style.display='';
        const st=await ipcRenderer.invoke('get-custom-cape-state');
        updateToggleBtn(st?.disabled);
        return;
      }
      const capeUrl=await getEquippedCapeUrl();
      if(capeUrl){
        try{
          const dataUrl=await ipcRenderer.invoke('fetch-image-dataurl',String(capeUrl).replace(/^http:\/\//,'https://'));
          if(dataUrl){
            const img=new Image();
            img.onload=()=>{ctx.clearRect(0,0,CANVAS_W,CANVAS_H);ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,ART_W,ART_H);ctx.drawImage(img,0,0,CANVAS_W,CANVAS_H);if(window._capeEdRebuild)window._capeEdRebuild();};
            img.src=dataUrl;
          }
        }catch{}
      }
    }catch{}
  })();

  function updateToggleBtn(disabled){
    const btn=document.getElementById('cape-custom-toggle');
    const st=document.getElementById('cape-custom-status');
    if(disabled){
      btn.textContent='Enable Cape';
      btn.style.borderColor='#1bd96a'; btn.style.color='#1bd96a';
      st.textContent='Custom cape disabled'; st.style.color='#888';
    }else{
      btn.textContent='Disable Cape';
      btn.style.borderColor=''; btn.style.color='';
      st.textContent='Custom cape active'; st.style.color='#1bd96a';
    }
  }

  function getPixelCoords(e){
    const rect=canvas.getBoundingClientRect();
    const scaleX=CANVAS_W/rect.width, scaleY=CANVAS_H/rect.height;
    const clientX=e.touches?e.touches[0].clientX:e.clientX;
    const clientY=e.touches?e.touches[0].clientY:e.clientY;
    return {x:Math.floor((clientX-rect.left)*scaleX), y:Math.floor((clientY-rect.top)*scaleY)};
  }

  function setPixel(x,y,color){
    if(x<0||x>=CANVAS_W||y<0||y>=CANVAS_H)return;
    ctx.fillStyle=color; ctx.fillRect(x,y,1,1);
  }

  function getPixel(x,y){
    if(x<0||x>=CANVAS_W||y<0||y>=CANVAS_H)return null;
    const d=ctx.getImageData(x,y,1,1).data;
    return `rgba(${d[0]},${d[1]},${d[2]},${d[3]/255})`;
  }

  function hexToRgba(hex){
    const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    return `rgba(${r},${g},${b},1)`;
  }

  function floodFill(sx,sy,fillColor){
    const imageData=ctx.getImageData(0,0,CANVAS_W,CANVAS_H);
    const data=imageData.data;
    const targetIdx=(sy*CANVAS_W+sx)*4;
    const tr=data[targetIdx],tg=data[targetIdx+1],tb=data[targetIdx+2],ta=data[targetIdx+3];
    const fc=fillColor.match(/\d+/g).map(Number);
    if(tr===fc[0]&&tg===fc[1]&&tb===fc[2]&&ta===fc[3])return;
    const stack=[[sx,sy]],visited=new Set();
    while(stack.length){
      const [x,y]=stack.pop();
      if(x<0||x>=CANVAS_W||y<0||y>=CANVAS_H)continue;
      const key=y*CANVAS_W+x;
      if(visited.has(key))continue;visited.add(key);
      const idx=key*4;
      if(Math.abs(data[idx]-tr)>2||Math.abs(data[idx+1]-tg)>2||Math.abs(data[idx+2]-tb)>2||Math.abs(data[idx+3]-ta)>2)continue;
      data[idx]=fc[0];data[idx+1]=fc[1];data[idx+2]=fc[2];data[idx+3]=fc[3];
      stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);
    }
    ctx.putImageData(imageData,0,0);
  }

  function handleDraw(e){
    const {x,y}=getPixelCoords(e);
    coordsEl.textContent=`${x},${y}`;
    if(!isDrawing)return;
    const color=hexToRgba(colorInput.value);
    if(currentTool==='pencil')setPixel(x,y,color);
    else if(currentTool==='eraser')setPixel(x,y,'rgba(0,0,0,0)');
    else if(currentTool==='eyedropper'){
      const c=getPixel(x,y);
      if(c&&c!=='rgba(0,0,0,0)'){
        const m=c.match(/[\d.]+/g);
        if(m)colorInput.value='#'+[m[0],m[1],m[2]].map(v=>(+v).toString(16).padStart(2,'0')).join('');
      }
    }
    refreshCape3DTextures();
  }

  canvas.addEventListener('mousedown',e=>{
    isDrawing=true;
    const {x,y}=getPixelCoords(e);
    if(currentTool==='fill'){floodFill(x,y,hexToRgba(colorInput.value));isDrawing=false;refreshCape3DTextures();return;}
    if(currentTool==='eyedropper'){
      const c=getPixel(x,y);
      if(c&&c!=='rgba(0,0,0,0)'){
        const m=c.match(/[\d.]+/g);
        if(m)colorInput.value='#'+[m[0],m[1],m[2]].map(v=>(+v).toString(16).padStart(2,'0')).join('');
      }
      isDrawing=false;return;
    }
    handleDraw(e);
  });
  canvas.addEventListener('mousemove',handleDraw);
  canvas.addEventListener('mouseup',()=>isDrawing=false);
  canvas.addEventListener('mouseleave',()=>isDrawing=false);
  canvas.addEventListener('touchstart',e=>{e.preventDefault();isDrawing=true;handleDraw(e);},{passive:false});
  canvas.addEventListener('touchmove',e=>{e.preventDefault();handleDraw(e);},{passive:false});
  canvas.addEventListener('touchend',()=>isDrawing=false);

  document.querySelectorAll('#cape-editor-toolbar .tool-btn[data-tool]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('#cape-editor-toolbar .tool-btn[data-tool]').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      currentTool=btn.dataset.tool;
    });
  });

  document.getElementById('cape-ed-clear').addEventListener('click',()=>{
    if(!confirm('Clear entire cape?'))return;
    ctx.clearRect(0,0,CANVAS_W,CANVAS_H);
    ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,ART_W,ART_H);
  });

  document.getElementById('cape-editor-btn').addEventListener('click',()=>{overlay.classList.add('open');setTimeout(()=>{setCapeCanvasSize();initCapeEditor3D();},100);});
  document.getElementById('cape-ed-close').addEventListener('click',()=>overlay.classList.remove('open'));
  overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.classList.remove('open');});

document.getElementById('cape-ed-save').addEventListener('click',async()=>{
  const dataUrl=canvas.toDataURL('image/png');
  const result=await ipcRenderer.invoke('save-custom-cape',dataUrl);
  if(result?.success){
    // Selbst erstelltes Cape zusaetzlich in der Liste ablegen
    try {
      customCapeList.push({ name: 'Cape ' + (customCapeList.length + 1), dataUrl, addedAt: Date.now() });
      saveCustomCapeList();
      renderCustomCapeList();
    } catch (e) {}
    document.getElementById('cape-custom-status').textContent='Custom cape saved!';
      document.getElementById('cape-custom-status').style.color='#1bd96a';
      document.getElementById('cape-custom-toggle').style.display='';
      updateToggleBtn(false);
    } else {
      document.getElementById('cape-custom-status').textContent='Error: '+(result?.error||'unknown');
      document.getElementById('cape-custom-status').style.color='#f44';
    }
    overlay.classList.remove('open');
  });

  document.getElementById('cape-ed-export').addEventListener('click',()=>{
    const link=document.createElement('a');
    link.download='cape.png';
    link.href=canvas.toDataURL('image/png');
    link.click();
  });

  document.getElementById('cape-ed-import').addEventListener('click',()=>{
    const inp=document.createElement('input');
    inp.type='file'; inp.accept='image/png';
    inp.onchange=e=>{
      const file=e.target.files[0];if(!file)return;
      const img=new Image();
      img.onload=()=>{ctx.clearRect(0,0,CANVAS_W,CANVAS_H);if(img.width===ART_W&&img.height===ART_H){ctx.drawImage(img,0,0);}else{ctx.drawImage(img,0,0,CANVAS_W,CANVAS_H);}};
      img.src=URL.createObjectURL(file);
    };
    inp.click();
  });

  document.getElementById('cape-custom-remove').addEventListener('click',async()=>{
    await ipcRenderer.invoke('remove-custom-cape');
    ctx.clearRect(0,0,CANVAS_W,CANVAS_H);
    document.getElementById('cape-custom-status').textContent='Custom cape removed';
    document.getElementById('cape-custom-status').style.color='#888';
    document.getElementById('cape-custom-toggle').style.display='none';
    loadSkinCape();
  });

  document.getElementById('cape-custom-toggle').addEventListener('click',async()=>{
    const result=await ipcRenderer.invoke('toggle-custom-cape');
    if(result?.success){ updateToggleBtn(result.disabled); loadSkinCape(); }
  });

  // â”€â”€ Cape 3D Editor â”€â”€
  let capeEd3dRenderer=null, capeEd3dScene=null, capeEd3dCamera=null, capeEd3dGroup=null, capeEd3dRaycaster=null;
  let capeEd3dRotY=30, capeEd3dRotX=10;
  let capeEdFrontTex=null, capeEdBackTex=null, capeEdTopTex=null, capeEdBottomTex=null, capeEdLeftTex=null, capeEdRightTex=null;
  const ED_W=2.2, ED_H=ED_W*16/10, ED_DEPTH=0.2;
  const ED_HALF=ED_W/2, ED_DEPH=ED_DEPTH/2;
  function drawTemplateOn(g,sx,sy,sw,sh,dx,dy,dw,dh){
    if(!capeEdShowTemplate||!templateCanvas)return;
    g.drawImage(templateCanvas,sx,sy,sw,sh,dx,dy,dw,dh);
  }
  function refreshCape3DTextures(){
    if(capeEdFrontTex){const c=document.createElement('canvas');c.width=10;c.height=16;const g=c.getContext('2d');g.drawImage(canvas,12,1,10,16,0,0,10,16);drawTemplateOn(g,12,1,10,16,0,0,10,16);capeEdFrontTex.image=c;capeEdFrontTex.needsUpdate=true;}
    if(capeEdBackTex){const c=document.createElement('canvas');c.width=10;c.height=16;const g=c.getContext('2d');g.drawImage(canvas,1,1,10,16,0,0,10,16);drawTemplateOn(g,1,1,10,16,0,0,10,16);capeEdBackTex.image=c;capeEdBackTex.needsUpdate=true;}
    if(capeEdTopTex){const c=document.createElement('canvas');c.width=10;c.height=1;const g=c.getContext('2d');g.drawImage(canvas,1,0,10,1,0,0,10,1);drawTemplateOn(g,1,0,10,1,0,0,10,1);capeEdTopTex.image=c;capeEdTopTex.needsUpdate=true;}
    if(capeEdBottomTex){const c=document.createElement('canvas');c.width=10;c.height=1;const g=c.getContext('2d');g.drawImage(canvas,12,0,10,1,0,0,10,1);drawTemplateOn(g,12,0,10,1,0,0,10,1);capeEdBottomTex.image=c;capeEdBottomTex.needsUpdate=true;}
    if(capeEdLeftTex){const c=document.createElement('canvas');c.width=1;c.height=16;const g=c.getContext('2d');g.drawImage(canvas,0,1,1,16,0,0,1,16);drawTemplateOn(g,0,1,1,16,0,0,1,16);capeEdLeftTex.image=c;capeEdLeftTex.needsUpdate=true;}
    if(capeEdRightTex){const c=document.createElement('canvas');c.width=1;c.height=16;const g=c.getContext('2d');g.drawImage(canvas,11,1,1,16,0,0,1,16);drawTemplateOn(g,11,1,1,16,0,0,1,16);capeEdRightTex.image=c;capeEdRightTex.needsUpdate=true;}
  }
function initCapeEditor3D(){
    if(!window.THREE)return;
    const wrap=document.getElementById('cape-ed-3d-wrap');
    if(!wrap)return;
    const W2=wrap.clientWidth||300, H2=wrap.clientHeight||400;
    capeEd3dScene=new THREE.Scene();
    capeEd3dCamera=new THREE.PerspectiveCamera(30,W2/H2,0.1,100);
    capeEd3dCamera.position.set(0,0,6);capeEd3dCamera.lookAt(0,0,0);
    capeEd3dRenderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
    capeEd3dRenderer.setSize(W2,H2);capeEd3dRenderer.setClearColor(0x000000,0);
    capeEd3dRenderer.setPixelRatio(1);
    wrap.innerHTML='';wrap.appendChild(capeEd3dRenderer.domElement);
    capeEd3dRenderer.domElement.style.width='100%';capeEd3dRenderer.domElement.style.height='100%';
    capeEd3dRenderer.domElement.style.imageRendering='pixelated';
    capeEd3dScene.add(new THREE.AmbientLight(0xffffff,0.8));
    const dl=new THREE.DirectionalLight(0xffffff,0.6);dl.position.set(3,5,4);capeEd3dScene.add(dl);
    const dl2=new THREE.DirectionalLight(0x8888ff,0.3);dl2.position.set(-3,-1,-2);capeEd3dScene.add(dl2);
    capeEd3dGroup=new THREE.Group();capeEd3dScene.add(capeEd3dGroup);
    capeEd3dGroup.scale.set(0.8,0.8,0.8);

    function cropEditorHalf(side){
      const c=document.createElement('canvas');c.width=10;c.height=16;
      const g=c.getContext('2d');
      g.drawImage(canvas,side===0?1:12,1,10,16,0,0,10,16);
      drawTemplateOn(g,side===0?1:12,1,10,16,0,0,10,16);
      const t=new THREE.CanvasTexture(c);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.generateMipmaps=false;return t;
    }
    function cropEditorEdge(col){
      const c=document.createElement('canvas');c.width=1;c.height=16;
      const g=c.getContext('2d');
      g.drawImage(canvas,col,1,1,16,0,0,1,16);
      drawTemplateOn(g,col,1,1,16,0,0,1,16);
      const t=new THREE.CanvasTexture(c);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.generateMipmaps=false;return t;
    }
    function cropEditorRow(row, x0, w){
      x0=x0||0; w=w||ART_W;
      const c=document.createElement('canvas');c.width=w;c.height=1;
      const g=c.getContext('2d');
      g.drawImage(canvas,x0,row,w,1,0,0,w,1);
      drawTemplateOn(g,x0,row,w,1,0,0,w,1);
      const t=new THREE.CanvasTexture(c);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.generateMipmaps=false;return t;
    }

    function rebuildCapeMesh(){
      while(capeEd3dGroup.children.length){const c=capeEd3dGroup.children[0];capeEd3dGroup.remove(c);c.traverse(o=>{if(o.geometry)o.geometry.dispose();if(o.material){const ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(m=>{if(m&&m.map)m.map.dispose();if(m)m.dispose();});}});}
      capeEdFrontTex=cropEditorHalf(1);capeEdBackTex=cropEditorHalf(0);
      {
        capeEd3dGroup.scale.set(0.8,0.8,0.8);
        capeEd3dCamera.position.z=6;
        const front=new THREE.Mesh(new THREE.PlaneGeometry(ED_W,ED_H),new THREE.MeshLambertMaterial({map:capeEdFrontTex,side:THREE.DoubleSide}));
        front.position.z=ED_DEPH;front.userData={face:'front'};
        capeEd3dGroup.add(front);
        const back=new THREE.Mesh(new THREE.PlaneGeometry(ED_W,ED_H),new THREE.MeshLambertMaterial({map:capeEdBackTex,side:THREE.DoubleSide}));
        back.position.z=-ED_DEPH;back.userData={face:'back'};
        capeEd3dGroup.add(back);
        capeEdLeftTex=cropEditorEdge(0);
        const leftSide=new THREE.Mesh(new THREE.PlaneGeometry(ED_DEPTH,ED_H),new THREE.MeshLambertMaterial({map:capeEdLeftTex,side:THREE.DoubleSide}));
        leftSide.rotation.y=Math.PI/2;leftSide.position.x=-ED_HALF;leftSide.userData={face:'leftSide'};
        capeEd3dGroup.add(leftSide);
        capeEdRightTex=cropEditorEdge(11);
        const rightSide=new THREE.Mesh(new THREE.PlaneGeometry(ED_DEPTH,ED_H),new THREE.MeshLambertMaterial({map:capeEdRightTex,side:THREE.DoubleSide}));
        rightSide.rotation.y=-Math.PI/2;rightSide.position.x=ED_HALF;rightSide.userData={face:'rightSide'};
        capeEd3dGroup.add(rightSide);
        // Top face — paints the TOP strip (row 0, x=1-10)
        capeEdTopTex=cropEditorRow(0,1,10);
        const top=new THREE.Mesh(new THREE.PlaneGeometry(ED_W,ED_DEPTH),new THREE.MeshLambertMaterial({map:capeEdTopTex,side:THREE.DoubleSide}));
        top.rotation.x=-Math.PI/2;top.position.y=ED_H/2;top.userData={uvRow:0,uvX0:1};
        capeEd3dGroup.add(top);
        // Bottom face — paints the BOTTOM strip (row 0, x=12-21)
        capeEdBottomTex=cropEditorRow(0,12,10);
        const bottom=new THREE.Mesh(new THREE.PlaneGeometry(ED_W,ED_DEPTH),new THREE.MeshLambertMaterial({map:capeEdBottomTex,side:THREE.DoubleSide}));
        bottom.rotation.x=Math.PI/2;bottom.position.y=-ED_H/2;bottom.userData={uvRow:0,uvX0:12};
        capeEd3dGroup.add(bottom);
        capeEd3dGroup.position.set(0,0,0);
      }
    }
    rebuildCapeMesh();
    capeEd3dRaycaster=new THREE.Raycaster();
    let drag={active:false,sx:0,sy:0,ry:capeEd3dRotY,rx:capeEd3dRotX};
    wrap.addEventListener('contextmenu',e=>e.preventDefault());
    wrap.addEventListener('mousedown',e=>{
      if(e.button===0){
        paintCape3D(e,wrap);
        const onMove=ev=>paintCape3D(ev,wrap);
        const onUp=()=>{document.removeEventListener('mousemove',onMove);document.removeEventListener('mouseup',onUp);};
        document.addEventListener('mousemove',onMove);document.addEventListener('mouseup',onUp);
      }else{
        drag.active=true;drag.sx=e.clientX;drag.sy=e.clientY;drag.ry=capeEd3dRotY;drag.rx=capeEd3dRotX;
        const onMove=ev=>{
          if(!drag.active)return;
          capeEd3dRotY=drag.ry+(ev.clientX-drag.sx)*0.7;
          capeEd3dRotX=Math.max(-40,Math.min(40,drag.rx+(ev.clientY-drag.sy)*0.4));
        };
        const onUp=()=>{drag.active=false;document.removeEventListener('mousemove',onMove);document.removeEventListener('mouseup',onUp);};
        document.addEventListener('mousemove',onMove);document.addEventListener('mouseup',onUp);
      }
    });
    wrap.addEventListener('wheel',e=>{e.preventDefault();capeEd3dCamera.position.z=Math.max(3,Math.min(20,capeEd3dCamera.position.z+e.deltaY*0.005));},{passive:false});
    let tStart=null;
    wrap.addEventListener('touchstart',e=>{const t=e.touches[0];tStart={x:t.clientX,y:t.clientY};drag.ry=capeEd3dRotY;drag.rx=capeEd3dRotX;});
    wrap.addEventListener('touchmove',e=>{if(!tStart)return;const t=e.touches[0];capeEd3dRotY=drag.ry+(t.clientX-tStart.x)*0.7;capeEd3dRotX=Math.max(-40,Math.min(40,drag.rx+(t.clientY-tStart.y)*0.4));e.preventDefault();},{passive:false});
    wrap.addEventListener('touchend',()=>tStart=null);
    const ro=new ResizeObserver(()=>{const w=wrap.clientWidth,h=wrap.clientHeight;if(w>0&&h>0){capeEd3dRenderer.setSize(w,h);capeEd3dCamera.aspect=w/h;capeEd3dCamera.updateProjectionMatrix();}});
    ro.observe(wrap);
    (function loop(){
      if(!wrap.isConnected){capeEd3dRenderer.dispose();return;}
      requestAnimationFrame(loop);
      capeEd3dGroup.rotation.y=capeEd3dRotY*Math.PI/180;capeEd3dGroup.rotation.x=capeEd3dRotX*Math.PI/180;
      capeEd3dRenderer.render(capeEd3dScene,capeEd3dCamera);
    })();
    window._capeEdRebuild=rebuildCapeMesh;
  }

  function paintCape3D(e,wrap){
    if(!capeEd3dRaycaster||!capeEd3dGroup||!capeEd3dCamera)return;
    const rect=wrap.getBoundingClientRect();
    const mx=((e.clientX-rect.left)/rect.width)*2-1;
    const my=-((e.clientY-rect.top)/rect.height)*2+1;
    capeEd3dRaycaster.setFromCamera(new THREE.Vector2(mx,my),capeEd3dCamera);
    const hits=capeEd3dRaycaster.intersectObjects(capeEd3dGroup.children,true);
    if(hits.length>0&&hits[0].uv){
      const uv=hits[0].uv;
      const face=hits[0].object.userData?.face;
      const row=hits[0].object.userData?.uvRow;
      let px,py;
      if(row!==undefined){
        px=(hits[0].object.userData?.uvX0||0)+Math.floor(uv.x*10);
        py=row;
      }else if(face==='front'){
        px=12+Math.floor(uv.x*10);
        py=Math.floor((1-uv.y)*16)+1;
      }else if(face==='back'){
        px=1+Math.floor(uv.x*10);
        py=Math.floor((1-uv.y)*16)+1;
      }else if(face==='rightSide'){
        px=11;
        py=Math.floor((1-uv.y)*16)+1;
      }else if(face==='leftSide'){
        px=0;
        py=Math.floor((1-uv.y)*16)+1;
      }else{
        return;
      }
      const maxPx=ART_W-1, maxPy=ART_H-1;
      px=Math.max(0,Math.min(maxPx,px));
      py=Math.max(0,Math.min(maxPy,py));
      const color=hexToRgba(colorInput.value);
      if(currentTool==='pencil')setPixel(px,py,color);
      else if(currentTool==='eraser')setPixel(px,py,'rgba(0,0,0,0)');
      else if(currentTool==='fill')floodFill(px,py,color);
      else if(currentTool==='eyedropper'){
        const c=getPixel(px,py);
        if(c&&c!=='rgba(0,0,0,0)'){
          const m=c.match(/[\d.]+/g);
          if(m)colorInput.value='#'+[m[0],m[1],m[2]].map(v=>(+v).toString(16).padStart(2,'0')).join('');
        }
      }
      refreshCape3DTextures();
    }
  }
})();

// ────────────────────────────────────────
// UNINSTALL
// ────────────────────────────────────────
document.getElementById('uninstall-btn').addEventListener('click', async () => {
  if (!confirm('Uninstall Crux Client?\n\nThis will remove the launcher and all its data from your system.')) return;
  try {
    await ipcRenderer.invoke('uninstall-app');
  } catch (e) {
    console.error('Uninstall failed:', e);
  }
});

// ────────────────────────────────────────
// RESET ALL DATA
// ────────────────────────────────────────
document.getElementById('reset-all-btn').addEventListener('click', () => {
  if (!confirm('Reset ALL launcher data?\n\nThis will delete all accounts, profiles, settings, and mods.\nThe launcher will restart as if first opened.')) return;
  settings = {};
  accounts = [];
  profiles = [
    { id:'latest-java', name:'Latest Version Java', mcVersion:'', modLoader:'fabric', mods:[], datapacks:[], resourcePacks:[], shaderPacks:[] },
    { id:'latest-snapshot', name:'Latest Snapshot Java', mcVersion:'__latest_snapshot__', modLoader:'fabric', mods:[], datapacks:[], resourcePacks:[], shaderPacks:[] },
    { id:'latest-bedrock', name:'Latest Bedrock', mcVersion:'', modLoader:'bedrock', mods:[], datapacks:[], resourcePacks:[], shaderPacks:[] },
    { id:'latest-bedrock-pre', name:'Latest Pre-release Bedrock', mcVersion:'__latest_prerelease__', modLoader:'bedrock', mods:[], datapacks:[], resourcePacks:[], shaderPacks:[] }
  ];
  installedMods = [];
  launchedVersions = [];
  clientResourcePacks = [];
  autoUseResourcePacks = false;
  currentAccentIdx = 5;
  ipcRenderer.send('save-settings', settings);
  ipcRenderer.send('save-accounts', accounts);
  ipcRenderer.send('save-profiles', profiles);
  ipcRenderer.send('save-mods', installedMods);
  ipcRenderer.send('save-launched-versions', launchedVersions);
  location.reload();
});

// ────────────────────────────────────────
// SETTINGS TOGGLES
// ────────────────────────────────────────
document.getElementById('open-logs-toggle').addEventListener('change', e => {
  settings.openLogsAfterLaunch = e.target.checked;
  saveSettings();
});
document.getElementById('close-launcher-toggle').addEventListener('change', e => {
  settings.closeLauncherWhilePlaying = e.target.checked;
  saveSettings();
});
document.getElementById('minimize-to-tray-toggle').addEventListener('change', e => {
  settings.minimizeToTray = e.target.checked;
  saveSettings();
  // Notify main process to update tray behavior
  ipcRenderer.send('minimize-to-tray-changed', e.target.checked);
});
document.getElementById('use-original-launcher-toggle').addEventListener('change', e => {
  settings.useOriginalLauncher = e.target.checked;
  saveSettings();
});

// â”€â”€ Tab bar position (top / bottom / left / right) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function applyTabBarPosition(){
  const pos = settings.tabBarPosition || 'top';
  document.body.classList.toggle('tabs-bottom', pos === 'bottom');
  document.body.classList.toggle('tabs-left', pos === 'left');
  document.body.classList.toggle('tabs-right', pos === 'right');
  const sel = document.getElementById('tab-bar-position-select');
  if(sel) sel.value = pos;
}
(function(){
  const sel = document.getElementById('tab-bar-position-select');
  if(sel){
    sel.addEventListener('change', () => {
      settings.tabBarPosition = sel.value;
      saveSettings();
      applyTabBarPosition();
    });
  }
})();

function applyFabPosition(){
  const pos = settings.fabPosition || 'toolbar';
  const fab = document.getElementById('settings-fab');
  if(!fab) return;
  fab.className = 'tb-btn';
  fab.classList.add('fab-position-'+pos);
  fab.style.top = '';
  fab.style.left = '';
  fab.style.right = '';
  fab.style.bottom = '';
}
(function bindFabPositionUI(){
  const sel = document.getElementById('fab-position-select');
  if(!sel) return;
  sel.addEventListener('change', () => {
    settings.fabPosition = sel.value;
    saveSettings();
    applyFabPosition();
  });
})();

// â”€â”€ Theme selector (settings) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function updateGlassBgSection(){
  const sec = document.getElementById('glass-bg-section');
  if (sec) sec.style.display = settings.theme === 'glass' ? '' : 'none';
  if (typeof renderGlassBgPresets === 'function') renderGlassBgPresets();
}
let glassDefaultBgs = [];
function setGlassTone(dark){
  const st = document.body.style;
  if (dark){
    st.setProperty('--gs-tx', '#f2f6fb');
    st.setProperty('--gs-strong', '#ffffff');
    st.setProperty('--gs-mut', '#c6d2e0');
    st.setProperty('--gs-wh', 'rgba(255,255,255,.07)');
    st.setProperty('--gs-wh2', 'rgba(255,255,255,.14)');
    st.setProperty('--gs-list', 'rgba(6,9,16,.84)');
    st.setProperty('--gs-panel', 'rgba(8,11,18,.9)');
    st.setProperty('--gs-bd', 'rgba(255,255,255,.14)');
    st.setProperty('--gs-bd2', 'rgba(255,255,255,.26)');
    st.setProperty('--gs-scrim', 'rgba(4,6,10,.6)');
  } else {
    st.setProperty('--gs-tx', '#14171c');
    st.setProperty('--gs-strong', '#000000');
    st.setProperty('--gs-mut', '#5a6470');
    st.setProperty('--gs-wh', 'rgba(255,255,255,.34)');
    st.setProperty('--gs-wh2', 'rgba(255,255,255,.5)');
    st.setProperty('--gs-list', 'rgba(255,255,255,.28)');
    st.setProperty('--gs-panel', 'rgba(255,255,255,.42)');
    st.setProperty('--gs-bd', 'rgba(255,255,255,.55)');
    st.setProperty('--gs-bd2', 'rgba(255,255,255,.75)');
    st.setProperty('--gs-scrim', 'rgba(255,255,255,.42)');
  }
}
function setGlassToneFromImage(dataUrl){
  if (!dataUrl){ setGlassTone(false); return; }
  const im = new Image();
  im.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = 32; c.height = 32;
      const x = c.getContext('2d');
      x.drawImage(im, 0, 0, 32, 32);
      const d = x.getImageData(0, 0, 32, 32).data;
      let sum = 0, n = 0;
      for (let i = 0; i < d.length; i += 4){
        sum += d[i]*0.299 + d[i+1]*0.587 + d[i+2]*0.114;
        n++;
      }
      setGlassTone(sum/n < 128);
    } catch { setGlassTone(false); }
  };
  im.onerror = () => setGlassTone(false);
  im.src = dataUrl;
}
// Bilder fuer CSS aufbereiten. Chromium verwirft Custom Properties mit sehr
// grossen Werten (ca. 3 MB data-URL -> var(--gs-frame) ist ungueltig, das Bild
// erscheint gar nicht). Deshalb werden Bilder > ~900 KB vorher auf JPEG
// verkleinert (max. 1600 px breit).
var CSS_IMG_LIMIT = 900000;
var _cssImgCache = {};
function toCssImage(dataUrl){
  return new Promise(function(resolve){
    if (!dataUrl) return resolve('');
    if (dataUrl.length <= CSS_IMG_LIMIT) return resolve(dataUrl);
    var key = dataUrl.length + '|' + dataUrl.slice(0, 64);
    if (_cssImgCache[key]) return resolve(_cssImgCache[key]);
    var im = new Image();
    im.onload = function(){
      try{
        var w0 = im.naturalWidth || 1600, h0 = im.naturalHeight || 900;
        var sc = Math.min(1, 1600 / w0);
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w0 * sc));
        c.height = Math.max(1, Math.round(h0 * sc));
        var x = c.getContext('2d');
        x.drawImage(im, 0, 0, c.width, c.height);
        var out = c.toDataURL('image/jpeg', 0.85);
        _cssImgCache[key] = out.length <= CSS_IMG_LIMIT ? out : dataUrl;
        resolve(_cssImgCache[key]);
      } catch (e) { resolve(dataUrl); }
    };
    im.onerror = function(){ resolve(dataUrl); };
    im.src = dataUrl;
  });
}
var _tintCache = {};
var _tintSrcUrl = '';
var _tintSrcIm = null;
function tintDefaultBg(dataUrl, accent, key){
  return new Promise(function(resolve){
    if (!dataUrl || !accent) return resolve(dataUrl || '');
    var ck = (key || dataUrl.slice(-24)) + '|' + accent;
    if (_tintCache[ck]) return resolve(_tintCache[ck]);
    var work = function(im){
      try{
        var w0 = im.naturalWidth || 1920;
        var h0 = im.naturalHeight || 1080;
        var sc = Math.min(1, 1920 / w0);
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w0 * sc));
        c.height = Math.max(1, Math.round(h0 * sc));
        var x = c.getContext('2d');
        x.drawImage(im, 0, 0, c.width, c.height);
        x.globalCompositeOperation = 'color';
        x.globalAlpha = 0.7;
        x.fillStyle = accent;
        x.fillRect(0, 0, c.width, c.height);
        x.globalCompositeOperation = 'overlay';
        x.globalAlpha = 0.25;
        x.fillStyle = accent;
        x.fillRect(0, 0, c.width, c.height);
        x.globalAlpha = 1;
        x.globalCompositeOperation = 'source-over';
        var out = c.toDataURL('image/jpeg', 0.85);
        _tintCache[ck] = out;
        resolve(out);
      } catch (e) { resolve(dataUrl); }
    };
    if (_tintSrcIm && _tintSrcUrl === dataUrl){
      if (_tintSrcIm.complete && _tintSrcIm.naturalWidth) return work(_tintSrcIm);
      _tintSrcIm.onload = function(){ work(_tintSrcIm); };
      _tintSrcIm.onerror = function(){ resolve(dataUrl); };
      return;
    }
    var im = new Image();
    im.onload = function(){ _tintSrcUrl = dataUrl; _tintSrcIm = im; work(im); };
    im.onerror = function(){ resolve(dataUrl); };
    im.src = dataUrl;
  });
}
var _glassBgToken = 0;
function currentDefaultBg(){
  var i = Number(settings.glassBgPreset);
  if (!isFinite(i) || i < 0) i = 0;
  var e = glassDefaultBgs[i] || glassDefaultBgs[0];
  return e ? e.dataUrl : '';
}
function currentDefaultBgId(){
  var i = Number(settings.glassBgPreset);
  if (!isFinite(i) || i < 0) i = 0;
  var e = glassDefaultBgs[i] || glassDefaultBgs[0];
  return e ? e.id : '';
}
function applyGlassBg(){
  var custom = settings.glassBgImage || '';
  var base = custom || currentDefaultBg() || '';
  var token = ++_glassBgToken;
  function paint(url){
    if (token !== _glassBgToken) return;
    if (url) document.documentElement.style.setProperty('--gs-frame', 'url("' + url + '")');
    else document.documentElement.style.removeProperty('--gs-frame');
    setGlassToneFromImage(url);
    var prev = document.getElementById('glass-bg-preview');
    var rm = document.getElementById('glass-bg-remove-btn');
    if (prev){ prev.src = url || ''; prev.style.display = url ? '' : 'none'; }
    if (rm) rm.style.display = custom ? '' : 'none';
  }
  toCssImage(base).then(function(prep){
    if (token !== _glassBgToken) return;
    paint(prep);
    if (!custom && prep && settings.glassBgTint !== false){
      var acc = (typeof ACCENTS !== 'undefined' && ACCENTS[currentAccentIdx]) || '';
      if (acc) tintDefaultBg(prep, acc, currentDefaultBgId()).then(function(t){ paint(t || prep); });
    }
  });
}
function renderGlassBgPresets(){
  var box = document.getElementById('glass-bg-presets');
  if (!box) return;
  box.innerHTML = '';
  if (!glassDefaultBgs.length){
    box.style.display = 'none';
    return;
  }
  box.style.display = 'flex';
  var cur = Number(settings.glassBgPreset);
  if (!isFinite(cur) || cur < 0) cur = 0;
  glassDefaultBgs.forEach(function(bg, i){
    var b = document.createElement('button');
    b.className = 'gbg-preset' + (i === cur && !settings.glassBgImage ? ' sel' : '');
    b.title = bg.name || bg.id;
    b.dataset.i = i;
    var im = document.createElement('img');
    im.src = bg.dataUrl;
    im.alt = '';
    b.appendChild(im);
    box.appendChild(b);
  });
}
(function(){
  const sel = document.getElementById('theme-select');
  if(sel){
    if (settings.theme === 'light') sel.value = 'light';
    else if (settings.theme === 'glass' || !settings.theme) sel.value = 'glass';
    else sel.value = 'dark';
    sel.addEventListener('change', () => {
      settings.theme = sel.value;
      saveSettings();
      applyTheme(sel.value);
      updateGlassBgSection();
      updateBgColorSection();
    });
  }
  updateGlassBgSection();
  updateBgColorSection();
  applyGlassBg();
  renderGlassBgPresets();
})();

// ── Hintergrundfarbe (Appearance) ──────────────────────────────────────
(function(){
  const inp = document.getElementById('bg-color-input');
  const reset = document.getElementById('bg-color-reset-btn');
  if (inp){
    inp.addEventListener('input', ()=>{ applyBgColor(inp.value); });   // Live-Vorschau
    inp.addEventListener('change', ()=>{ setBgColor(inp.value); });   // erst beim Schliessen speichern
  }
  if (reset){
    reset.addEventListener('click', ()=>{ setBgColor(''); });
  }
  applyBgColor(settings.bgColor || '');
  updateBgColorSection();
})();

// â”€â”€ Glass background (custom image behind frosted glass) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
(function(){
  const file = document.getElementById('glass-bg-file-input');
  const rm = document.getElementById('glass-bg-remove-btn');
  const presets = document.getElementById('glass-bg-presets');
  const tintBox = document.getElementById('glass-bg-tint-input');
  if (tintBox){
    tintBox.checked = settings.glassBgTint !== false;
    tintBox.addEventListener('change', () => {
      settings.glassBgTint = tintBox.checked;
      saveSettings();
      applyGlassBg();
    });
  }
  if (presets){
    presets.addEventListener('click', e => {
      const b = e.target.closest('.gbg-preset');
      if (!b) return;
      settings.glassBgPreset = Number(b.dataset.i) || 0;
      settings.glassBgImage = '';
      saveSettings();
      renderGlassBgPresets();
      applyGlassBg();
    });
  }
  if (file){
    file.addEventListener('change', () => {
      const f = file.files[0];
      if(!f) return;
      const reader = new FileReader();
      reader.onload = ev => {
        settings.glassBgImage = ev.target.result;
        saveSettings();
        renderGlassBgPresets();
        applyGlassBg();
      };
      reader.readAsDataURL(f);
      file.value = '';
    });
  }
  if (rm) rm.addEventListener('click', () => {
    settings.glassBgImage = '';
    saveSettings();
    renderGlassBgPresets();
    applyGlassBg();
  });
})();

// â”€â”€ Corner radius (settings) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function applyCornerRadius(){
  let v = settings.cornerRadius == null ? 8 : settings.cornerRadius;
  let px;
  if (typeof v === 'number') px = Math.max(0, Math.min(24, Math.round(v)));
  else if (String(v).endsWith('em')) px = Math.max(0, Math.min(24, Math.round(parseFloat(v) * 16)));
  else px = Math.max(0, Math.min(24, parseInt(String(v), 10) || 0));
  document.documentElement.style.setProperty('--r', px + 'px');
  const slider = document.getElementById('corner-radius-slider');
  if (slider) slider.value = px;
  const lbl = document.getElementById('corner-radius-val');
  if (lbl) lbl.textContent = px + 'px';
}
(function(){
  const slider = document.getElementById('corner-radius-slider');
  if(slider){
    slider.addEventListener('input', () => {
      settings.cornerRadius = parseInt(slider.value, 10) || 0;
      saveSettings();
      applyCornerRadius();
    });
  }
})();


// ────────────────────────────────────────
// GLOBAL ERROR HANDLER (prevent white screen)
// ────────────────────────────────────────
window.addEventListener('error', (e) => {
  console.error('[Crux] Uncaught error:', e.message, e.filename, e.lineno);
  try {
    const s = document.getElementById('status');
    if(s) s.textContent = 'Error: ' + e.message;
  } catch {}
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('[Crux] Unhandled promise rejection:', e.reason);
  try {
    const s = document.getElementById('status');
    if(s) s.textContent = 'Error: ' + (e.reason?.message || String(e.reason));
  } catch {}
});

// ────────────────────────────────────────
// BINDsettings extra bindings
// ────────────────────────────────────────
// (RAM display is initialized in bindSettings)

// ────────────────────────────────────────
// SERVERS
// ────────────────────────────────────────
function escHtml(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
(async function(){
  let servers = await ipcRenderer.invoke('load-servers');
  let editingServerId = null;
  let selectedServerId = null;
  const MAX_SERVERS = 5;

  async function renderServerList(){
    const el = document.getElementById('server-list');
    const countEl = document.getElementById('server-count-label');
    countEl.textContent = `${servers.length} / ${MAX_SERVERS} servers`;
    document.getElementById('server-create-btn').disabled = servers.length >= MAX_SERVERS;
    await getPlayitTunnels();
    if(!servers.length){
      el.innerHTML = '<div class="mod-list-empty">No servers created yet. Click "+ New Server" to start.</div>';
      return;
    }
    el.innerHTML = '';
    for(const s of servers){
      const running = ipcRenderer.invoke('get-server-status', s.id).then(st => {
        const item = el.querySelector(`[data-id="${s.id}"] .server-status`);
        if(item) item.className = 'server-status ' + (st.status === 'running' ? 'running' : 'stopped');
      });
      const item = document.createElement('div');
      item.className = 'server-item' + (s.id === selectedServerId ? ' sel' : '');
      item.dataset.id = s.id;
      const typeIcons = { vanilla:'🏛️', paper:'📄', spigot:'⚡', purpur:'💜', fabric:'🧶', quilt:'🧵', forge:'⚙️', neoforge:'🔧', modpack:'📦' };
      const localAddr = `${s.address || 'localhost'}:${s.port || 25565}`;
      const playitAddr = s.playitAddress || playitAddrForServer(s);
      let lanAddr = '';
      try {
        const nets = require('os').networkInterfaces();
        for (const name of Object.keys(nets)) {
          for (const net of nets[name]) {
            if (net.family === 'IPv4' && !net.internal) { lanAddr = `${net.address}:${s.port || 25565}`; break; }
          }
          if (lanAddr) break;
        }
      } catch {}
      item.innerHTML = `
        <div class="server-status stopped"></div>
        <div class="server-item__icon">${typeIcons[s.type] || '🏛️'}</div>
        <div class="server-info">
          <div class="server-name">${escHtml(s.name)}</div>
          <div class="server-item__addrs">
            ${playitAddr ? `<code class="server-addr server-addr--playit" data-addr="${escHtml(playitAddr)}" title="Click to copy - playit.gg public address">☁️ ${escHtml(playitAddr)}</code>` : ''}
            <code class="server-addr server-addr--local" title="Click to copy - Local address">${escHtml(localAddr)}</code>
            ${lanAddr ? `<code class="server-addr server-addr--lan" title="Click to copy - LAN address for friends on same network">${escHtml(lanAddr)}</code>` : ''}
            <span class="server-item__version">MC ${s.mcVersion || '?'} · ${(s.type || 'vanilla').charAt(0).toUpperCase() + (s.type || 'vanilla').slice(1)}${s.type==='modpack' && s.modpackLoader ? ' (' + s.modpackLoader + ')' : ''} · ${s.gamemode || 'survival'} · ${s.maxPlayers || 20}p</span>
          </div>
        </div>
        <div class="server-actions">
          <button class="btn btn-sm server-playit-btn server-addr--playit-btn" title="playit.gg - create a free public tunnel and show its address next to localhost">playit.gg</button>
          <button class="btn btn-sm server-start-btn">▶ Start</button>
          <button class="btn btn-sm server-edit-btn">✏️</button>
          <button class="btn btn-sm server-delete-btn btn-danger">✕</button>
        </div>`;
      item.addEventListener('click', (e) => {
        if(e.target.closest('.server-actions')) return;
        selectedServerId = s.id;
        renderServerList();
        showServerConsole(s.id);
      });
      el.appendChild(item);
    }
    // Bind action buttons
    el.querySelectorAll('.server-start-btn').forEach(btn => {
      const id = btn.closest('[data-id]').dataset.id;
      btn.addEventListener('click', () => startServer(id));
    });
    el.querySelectorAll('.server-edit-btn').forEach(btn => {
      const id = btn.closest('[data-id]').dataset.id;
      btn.addEventListener('click', () => openServerEditor(id));
    });
    el.querySelectorAll('.server-delete-btn').forEach(btn => {
      const id = btn.closest('[data-id]').dataset.id;
      btn.addEventListener('click', () => deleteServer(id));
    });
    el.querySelectorAll('.server-playit-btn').forEach(btn => {
      const id = btn.closest('[data-id]').dataset.id;
      btn.addEventListener('click', () => playitCreateTunnel(id, btn));
    });
    // Copy address on click
    el.querySelectorAll('.server-addr').forEach(addrEl => {
      addrEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const text = addrEl.dataset.addr || addrEl.textContent;
        navigator.clipboard.writeText(text).then(() => {
          const orig = addrEl.textContent;
          addrEl.textContent = 'Copied!';
          addrEl.style.color = '#1bd96a';
          setTimeout(() => { addrEl.textContent = orig; addrEl.style.color = ''; }, 1200);
        }).catch(() => {});
      });
    });
    // Check running status
    for(const s of servers){
      ipcRenderer.invoke('get-server-status', s.id).then(st => {
        const item = el.querySelector(`[data-id="${s.id}"] .server-status`);
        if(item) item.className = 'server-status ' + (st.status === 'running' ? 'running' : 'stopped');
        const startBtn = el.querySelector(`[data-id="${s.id}"] .server-start-btn`);
        if(startBtn) startBtn.textContent = st.status === 'running' ? '■ Stop' : '▶ Start';
      });
    }
  }

  // â”€â”€ playit.gg (free public address for servers) â”€â”€
  let playitModalServerId = null;
  let playitClaimTimer = null;
  let playitRefreshTimer = null;
  let playitAddrCache = { ts: 0, tunnels: [] };

  async function getPlayitTunnels(){
    const now = Date.now();
    if(now - playitAddrCache.ts < 10000 && playitAddrCache.tunnels) return playitAddrCache.tunnels;
    try {
      const st = await ipcRenderer.invoke('playit-status');
      playitAddrCache = { ts: now, tunnels: st.tunnels || [] };
    } catch { playitAddrCache = { ts: now, tunnels: [] }; }
    return playitAddrCache.tunnels;
  }

  function playitAddrForServer(s){
    const list = playitAddrCache.tunnels || [];
    const port = s.port || 25565;
    const match = list.find(t => t.targetPort && Number(t.targetPort) === Number(port));
    if(match) return match.address;
    if(list.length === 1) return list[0].address;
    return null;
  }

  ipcRenderer.on('playit-download-progress', (e, p) => {
    const bar = document.getElementById('playit-dl-fill');
    const lbl = document.getElementById('playit-dl-label');
    if(bar) bar.style.width = (p || 0) + '%';
    if(lbl) lbl.textContent = 'Downloading playit agentâ€¦ ' + (p || 0) + '%';
  });

  function playitRender(html){ document.getElementById('playit-modal-body').innerHTML = html; }
  function playitErrorBox(msg){
    return `<div style="padding:.7em .9em;background:#2a0a0a;border:1px solid #f4444444;border-radius:var(--r);font-size:.8em;color:#f88;margin-bottom:.8em">${escHtml(msg)}</div>`;
  }
  function playitAddrChip(addr){
    return `<code style="display:inline-flex;align-items:center;gap:.4em;font-family:monospace;font-size:.82em;color:var(--acc);background:#1bd96a12;border:1px solid #1bd96a33;padding:.25em .6em;border-radius:.35em;user-select:all">${escHtml(addr)}</code>`;
  }
  function playitOpenExt(url){
    try { shell.openExternal(url); } catch {}
  }

  function playitModalOpen(serverId){
    const s = servers.find(x => x.id === serverId);
    if(!s) return;
    playitModalServerId = serverId;
    document.getElementById('playit-server-name').textContent = s.name || '';
    document.getElementById('playit-modal').style.display = 'flex';
    playitRender('<div class="modal-loading">Loading playit.ggâ€¦</div>');
    playitLoadStatus();
  }
  function playitModalClose(){
    document.getElementById('playit-modal').style.display = 'none';
    clearInterval(playitClaimTimer); playitClaimTimer = null;
    clearInterval(playitRefreshTimer); playitRefreshTimer = null;
  }
  document.getElementById('playit-modal-close').addEventListener('click', playitModalClose);
  document.getElementById('playit-modal').addEventListener('click', e => { if(e.target === document.getElementById('playit-modal')) playitModalClose(); });

  async function playitLoadStatus(){
    const st = await ipcRenderer.invoke('playit-status');
    if(!st.claimed && !st.secretExists){
      return playitRenderClaim();
    }
    if(!st.claimed){
      playitRender(playitErrorBox('playit.gg link lost (invalid secret). Re-link your agent:')
        + `<button id="playit-reclaim-btn" class="btn btn-sm" style="width:auto;padding:.35em .9em;font-size:.8em">Claim playit.gg</button>`);
      document.getElementById('playit-reclaim-btn').addEventListener('click', () => playitRenderClaim());
      return;
    }
    const start = await ipcRenderer.invoke('playit-start');
    if(!start.ok){
      playitRender(playitErrorBox('Failed to start the playit agent: ' + (start.error || 'unknown error')));
      return;
    }
    await playitRenderStatus();
    clearInterval(playitRefreshTimer);
    playitRefreshTimer = setInterval(() => {
      if(document.getElementById('playit-modal').style.display !== 'flex'){
        clearInterval(playitRefreshTimer); playitRefreshTimer = null; return;
      }
      if(!appInForeground()) return;
      playitRenderStatus(true);
    }, 5000);
  }

  async function playitRenderStatus(silent){
    const st = await ipcRenderer.invoke('playit-status');
    const server = servers.find(x => x.id === playitModalServerId);
    const port = (server && server.port) || 25565;
    let html = '';
    html += `<div style="display:flex;align-items:center;gap:.5em;margin-bottom:.6em">
      <span style="font-size:.8em;color:#888">Status:</span>
      <span style="font-size:.8em;color:${st.running ? '#1bd96a' : '#f5a623'}">${st.running ? 'â— Agent running' : '○ Agent not running'}</span>
      ${st.error ? `<span style="font-size:.7em;color:#f88">(${escHtml(st.error)})</span>` : ''}
    </div>`;
    if(!st.running){
      html += `<div style="margin-bottom:.8em"><button id="playit-retry-btn" class="btn btn-sm" style="width:auto;padding:.3em .8em;font-size:.78em">Start agent</button></div>`;
    }
    html += `<div style="font-size:.8em;color:#aaa;margin-bottom:.8em">Friends can join <b>${escHtml(server ? server.name : '')}</b> (port ${port}) using one of these public addresses:</div>`;
    if(st.addresses && st.addresses.length){
      html += `<div style="display:flex;flex-direction:column;gap:.4em;margin-bottom:.8em">`;
      for(const a of st.addresses){
        html += `<div style="display:flex;align-items:center;gap:.5em">${playitAddrChip(a)} <button class="btn btn-sm playit-copy-btn" data-addr="${escHtml(a)}" style="width:auto;padding:.2em .6em;font-size:.72em">Copy</button></div>`;
      }
      html += `</div>`;
    } else {
      html += `<div style="padding:.7em .9em;background:#111;border:1px solid #2a2a2a;border-radius:var(--r);font-size:.78em;color:#888;margin-bottom:.8em">
        No tunnel configured yet. Add a <b>Minecraft Java</b> tunnel on playit.gg to get a free <b>*.playit.gg</b> address for this server.
        <div style="margin-top:.5em"><a href="#" id="playit-open-agent" style="color:#7c6cf0;font-size:.85em">${escHtml(st.accountUrl || 'Open playit.gg dashboard')}</a></div>
      </div>`;
    }
    html += `<div style="display:flex;gap:.5em;flex-wrap:wrap;margin-top:.4em;align-items:center">
      <button id="playit-stop-btn" class="btn btn-sm" style="width:auto;padding:.3em .8em;font-size:.78em;color:#f44;border-color:#f4444444">■ Stop agent</button>
      ${st.accountUrl ? `<a href="#" id="playit-open-agent2" style="font-size:.78em;color:#7c6cf0">Open playit.gg dashboard</a>` : ''}
    </div>`;
    html += `<div style="margin-top:.9em;font-size:.72em;color:#555">The agent keeps the tunnel alive while the launcher is open. The Minecraft server itself must be running for friends to connect.</div>`;
    playitRender(html);
    document.querySelectorAll('.playit-copy-btn').forEach(b => b.addEventListener('click', () => {
      try { require('electron').clipboard.writeText(b.dataset.addr); } catch {}
      b.textContent = 'Copied!';
      setTimeout(() => b.textContent = 'Copy', 1200);
    }));
    const open1 = document.getElementById('playit-open-agent');
    if(open1) open1.addEventListener('click', e => { e.preventDefault(); playitOpenExt(st.accountUrl); });
    const open2 = document.getElementById('playit-open-agent2');
    if(open2) open2.addEventListener('click', e => { e.preventDefault(); playitOpenExt(st.accountUrl); });
    const retry = document.getElementById('playit-retry-btn');
    if(retry) retry.addEventListener('click', async () => {
      await ipcRenderer.invoke('playit-start');
      playitRenderStatus(true);
    });
    const stop = document.getElementById('playit-stop-btn');
    if(stop) stop.addEventListener('click', async () => {
      await ipcRenderer.invoke('playit-stop');
      playitModalClose();
      document.getElementById('playit-server-name').textContent = '';
    });
  }

  async function playitRenderClaim(){
    playitRender(`
      <div style="font-size:.85em;color:#aaa;margin-bottom:.8em">This server has no playit.gg link yet. Downloading the free playit agent (first time only)â€¦</div>
      <div class="lp-bg" style="height:.7em"><div class="lp-fill" id="playit-dl-fill" style="width:0%"></div></div>
      <div id="playit-dl-label" style="font-size:.72em;color:#888;margin-top:.35em">Starting downloadâ€¦</div>
    `);
    const dl = await ipcRenderer.invoke('playit-download');
    if(!dl.ok){
      playitRender(playitErrorBox('Failed to download the playit agent: ' + (dl.error || 'unknown error')));
      return;
    }
    const claim = await ipcRenderer.invoke('playit-claim-begin');
    playitRender(`
      <div style="font-size:.85em;color:#aaa;margin-bottom:.8em">Agent downloaded. Now link it to your playit.gg account so you get a free public address for your server.</div>
      <div style="padding:.7em .9em;background:#111;border:1px solid #2a2a2a;border-radius:var(--r);margin-bottom:.7em">
        <div style="font-size:.72em;color:#888;margin-bottom:.35em">Step 1 — Open the claim link</div>
        <a href="#" id="playit-claim-link" style="color:#7c6cf0;font-size:.82em;word-break:break-all">${escHtml(claim.url)}</a>
        <div style="margin-top:.5em"><button id="playit-claim-open" class="btn btn-sm btn-primary" style="width:auto;padding:.3em .8em;font-size:.78em">Open claim page</button></div>
      </div>
      <div style="padding:.7em .9em;background:#111;border:1px solid #2a2a2a;border-radius:var(--r)">
        <div style="font-size:.72em;color:#888;margin-bottom:.35em">Step 2 — Approve the program on the page</div>
        <div id="playit-claim-state" style="font-size:.8em;color:#f5a623">Waiting for you to approveâ€¦</div>
      </div>
    `);
    document.getElementById('playit-claim-open').addEventListener('click', () => playitOpenExt(claim.url));
    document.getElementById('playit-claim-link').addEventListener('click', e => { e.preventDefault(); playitOpenExt(claim.url); });
    clearInterval(playitClaimTimer);
    playitClaimTimer = setInterval(async () => {
      if(!appInForeground()) return;
      const res = await ipcRenderer.invoke('playit-claim-poll', claim.code);
      const el = document.getElementById('playit-claim-state');
      if(res.state === 'accepted'){
        clearInterval(playitClaimTimer); playitClaimTimer = null;
        if(el){ el.textContent = '⍓ Approved! Starting agentâ€¦'; el.style.color = '#1bd96a'; }
        await ipcRenderer.invoke('playit-start');
        const srv = servers.find(x => x.id === playitModalServerId);
        if(srv){
          const t = await ipcRenderer.invoke('playit-create-tunnel', { port: srv.port || 25565, name: srv.name || 'Crux Server' });
          if(t.ok && t.address){
            playitAddrCache = { ts: 0, tunnels: [] };
            srv.playitAddress = t.address;
            ipcRenderer.send('save-servers', servers);
            renderServerList();
          } else if(t.error === 'auth' || t.error === 'needs-setup'){
            const setupUrl = 'https://playit.gg/account/agents/' + (t.agentId || '');
            playitRender(playitErrorBox('⍓ Agent linked! One last step: create a <b>Minecraft Java</b> tunnel on playit.gg (one click). Opening it nowâ€¦')
              + `<div style="margin-bottom:.8em"><button id="playit-open-setup" class="btn btn-sm btn-primary" style="width:auto;padding:.3em .8em;font-size:.78em">Open playit.gg agent page</button></div>
                 <div style="font-size:.78em;color:#888">Your <b>*.playit.gg</b> address appears here and on the server card automatically once created.</div>`);
            document.getElementById('playit-open-setup').addEventListener('click', () => playitOpenExt(setupUrl));
            playitOpenExt(setupUrl);
            return;
          }
        }
        await playitLoadStatus();
      } else if(res.state === 'waiting'){
        // still waiting
      } else if(res.state === 'rejected'){
        clearInterval(playitClaimTimer); playitClaimTimer = null;
        if(el){ el.textContent = '⍗ The program was rejected.'; el.style.color = '#f88'; }
      } else {
        clearInterval(playitClaimTimer); playitClaimTimer = null;
        if(el){ el.textContent = '⍗ ' + (res.message || 'Error'); el.style.color = '#f88'; }
      }
    }, 2000);
  }

  function playitOpenSetup(agentId){
    playitOpenExt('https://playit.gg/account/agents/' + (agentId || ''));
  }

  async function playitAutoStart(serverId){
    const st = await ipcRenderer.invoke('playit-status');
    if(!st.claimed){
      playitModalOpen(serverId);
      return;
    }
    const server = servers.find(x => x.id === serverId);
    if(!server) return;
    if(!st.running){
      await ipcRenderer.invoke('playit-start');
    }
    const existing = playitAddrForServer(server);
    if(existing){
      server.playitAddress = existing;
      ipcRenderer.send('save-servers', servers);
      renderServerList();
      return;
    }
    const res = await ipcRenderer.invoke('playit-create-tunnel', { port: server.port || 25565, name: server.name || 'Crux Server' });
    if(res.ok && res.address){
      playitAddrCache = { ts: 0, tunnels: [] };
      server.playitAddress = res.address;
      ipcRenderer.send('save-servers', servers);
      renderServerList();
    } else if(res.error === 'auth' || res.error === 'needs-setup'){
      playitOpenSetup(res.agentId);
      showServerConsole(serverId);
      serverConsoleLine(serverId, '[PLAYIT] Agent connected. Create a "Minecraft Java" tunnel on the playit.gg page we opened - your *.playit.gg address appears here automatically.');
    } else if(res.error && res.error !== 'not-claimed'){
      showServerConsole(serverId);
    }
  }

  function serverConsoleLine(id, text){
    const con = document.getElementById('server-console');
    if(con){ con.innerHTML += escHtml(text) + '\n'; con.scrollTop = con.scrollHeight; }
  }

  async function playitCreateTunnel(id, btn){
    const st = await ipcRenderer.invoke('playit-status');
    if(!st.claimed){ playitModalOpen(id); return; }
    const server = servers.find(x => x.id === id);
    if(!server) return;
    const oldTxt = btn.textContent;
    btn.textContent = 'Setting upâ€¦';
    btn.disabled = true;
    if(!st.running){
      const start = await ipcRenderer.invoke('playit-start');
      if(!start.ok){ btn.disabled = false; btn.textContent = oldTxt; playitModalOpen(id); return; }
    }
    const res = await ipcRenderer.invoke('playit-create-tunnel', { port: server.port || 25565, name: server.name || 'Crux Server' });
    btn.disabled = false;
    if(res.ok && res.address){
      playitAddrCache = { ts: 0, tunnels: [] };
      server.playitAddress = res.address;
      ipcRenderer.send('save-servers', servers);
      await renderServerList();
      const newBtn = document.querySelector(`[data-id="${id}"] .server-playit-btn`);
      if(newBtn){
        newBtn.textContent = '⍓ set';
        newBtn.style.color = '#1bd96a';
        setTimeout(() => { newBtn.textContent = 'playit.gg'; newBtn.style.color = ''; }, 1800);
      }
      return;
    }
    if(res.error === 'auth' || res.error === 'needs-setup'){
      const setupUrl = 'https://playit.gg/account/agents/' + (res.agentId || '');
      playitModalOpen(id);
      playitRender(playitErrorBox('playit.gg is connected, but the tunnel must be created on the playit.gg website (one click). Opening it nowâ€¦')
        + `<div style="margin-bottom:.8em"><button id="playit-open-setup" class="btn btn-sm btn-primary" style="width:auto;padding:.3em .8em;font-size:.78em">Open playit.gg agent page</button></div>
           <div style="font-size:.78em;color:#888">Create a <b>Minecraft Java</b> tunnel on that page. Your <b>*.playit.gg</b> address appears here and on the server card automatically.</div>`);
      document.getElementById('playit-open-setup').addEventListener('click', () => playitOpenExt(setupUrl));
      playitOpenExt(setupUrl);
      return;
    }
    btn.textContent = oldTxt;
    playitModalOpen(id);
    if(document.getElementById('playit-modal-body')){
      document.getElementById('playit-modal-body').innerHTML = playitErrorBox('playit.gg tunnel creation failed: ' + (res.error || res.message || 'unknown error'));
    }
  }

  function openServerEditor(id){
    editingServerId = id || null;
    const s = servers.find(x => x.id === id) || {};
    document.getElementById('server-name-input').value = s.name || '';
    document.getElementById('server-address-input').value = s.address || 'localhost';
    document.getElementById('server-port-input').value = s.port || 25565;
    document.getElementById('server-maxplayers-input').value = s.maxPlayers || 20;
    document.getElementById('server-ram-input').value = s.ram || 2;
    document.getElementById('server-gamemode-select').value = s.gamemode || 'survival';
    document.getElementById('server-difficulty-select').value = s.difficulty || 'normal';
    document.getElementById('server-motd-input').value = s.motd || 'Crux Server';
    document.getElementById('server-online-mode').checked = s.onlineMode !== false;
    document.getElementById('server-pvp').checked = s.pvp !== false;
    document.getElementById('server-cmdblocks').checked = s.cmdblocks !== false;
    document.getElementById('server-whitelist').checked = s.whitelist === true;
    document.getElementById('server-rp-url').value = s.rpUrl || '';
    document.getElementById('server-rp-file').value = '';

    // Advanced settings
    document.getElementById('server-allow-flight').checked = s.allowFlight === true;
    document.getElementById('server-spawn-animals').checked = s.spawnAnimals !== false;
    document.getElementById('server-spawn-monsters').checked = s.spawnMonsters !== false;
    document.getElementById('server-spawn-npcs').checked = s.spawnNpcs !== false;
    document.getElementById('server-allow-nether').checked = s.allowNether !== false;
    document.getElementById('server-force-gamemode').checked = s.forceGamemode === true;
    document.getElementById('server-prevent-proxy').checked = s.preventProxy === true;
    document.getElementById('server-sync-chunks').checked = s.syncChunks !== false;
    document.getElementById('server-hide-players').checked = s.hidePlayers === true;
    document.getElementById('server-spawn-protection').value = s.spawnProtection != null ? s.spawnProtection : 0;
    document.getElementById('server-view-distance').value = s.viewDistance || 10;
    document.getElementById('server-sim-distance').value = s.simDistance || 10;
    document.getElementById('server-seed').value = s.seed || '';
    document.getElementById('server-level-name').value = s.levelName || 'world';
    document.getElementById('server-level-type').value = s.levelType || 'minecraft:normal';
    document.getElementById('server-idle-timeout').value = s.idleTimeout || 0;
    document.getElementById('server-max-tick-time').value = s.maxTickTime || 60000;
    document.getElementById('server-op-level').value = s.opLevel || 4;
    document.getElementById('server-compression').value = s.compression != null ? s.compression : 256;
    document.getElementById('server-broadcast-range').value = s.broadcastRange || 100;
    document.getElementById('server-rate-limit').value = s.rateLimit || 0;
    document.getElementById('server-advanced-settings').style.display = 'none';
    document.getElementById('server-advanced-toggle').textContent = '⚙ Advanced Settings';
    // Populate version select
    const sel = document.getElementById('server-version-select');
    sel.innerHTML = '';
    const releases = mcVersionList.filter(v => v.type === 'release');
    const snapshots = mcVersionList.filter(v => v.type === 'snapshot');
    if(releases.length){
      const og = document.createElement('optgroup'); og.label = 'Releases';
      releases.forEach(v => { const o = document.createElement('option'); o.value = v.id; o.textContent = v.id; og.appendChild(o); });
      sel.appendChild(og);
    }
    if(snapshots.length){
      const og = document.createElement('optgroup'); og.label = 'Snapshots';
      snapshots.forEach(v => { const o = document.createElement('option'); o.value = v.id; o.textContent = v.id; og.appendChild(o); });
      sel.appendChild(og);
    }
    sel.value = s.mcVersion || mcVersionList.find(v => v.type === 'release')?.id || '';

    // Reset wizard state
    wizardSelectedType = s.type || null;
    wizardSelectedMods = [];
    wizardModpackLoader = s.modpackLoader || 'fabric';
    document.querySelectorAll('.server-type-card').forEach(c => c.classList.remove('sel'));
    if(wizardSelectedType){
      const card = document.querySelector(`.server-type-card[data-type="${wizardSelectedType}"]`);
      if(card) card.classList.add('sel');
    }
    updateModsUI();

    document.getElementById('server-editor').style.display = 'block';
    document.getElementById('server-console-wrap').style.display = 'none';

    // If editing, go to settings step directly
    if(id){
      showWizardStep('settings');
    } else {
      showWizardStep('type');
    }
  }

  let wizardSelectedType = null;
  let wizardSelectedMods = [];
  let wizardModpackLoader = 'fabric';

  function showWizardStep(step){
    document.querySelectorAll('.server-wizard-step').forEach(el => el.style.display = 'none');
    document.getElementById('server-step-type').style.display = step === 'type' ? '' : 'none';
    document.getElementById('server-step-version').style.display = step === 'version' ? '' : 'none';
    document.getElementById('server-step-mods').style.display = step === 'mods' ? '' : 'none';
    document.getElementById('server-step-settings').style.display = step === 'settings' ? '' : 'none';

    const typeLabels = { vanilla: 'vanilla', paper: 'Paper', spigot: 'Spigot', purpur: 'Purpur', fabric: 'Fabric', forge: 'Forge', quilt: 'Quilt', neoforge: 'NeoForge', modpack: 'Modpack' };
    const modLabels = { vanilla: '', paper: 'Plugins', spigot: 'Plugins', purpur: 'Plugins', fabric: 'Mods', forge: 'Mods', quilt: 'Mods', neoforge: 'Mods', modpack: 'Mods' };

    // Update step indicator
    const steps = ['type','version','mods','settings'];
    const idx = steps.indexOf(step);
for(let i = 0; i < 4; i++){
  const el = document.getElementById('ws-step'+(i+1));
  if(!el) continue;
  el.classList.toggle('is-active', i === idx);
  el.classList.toggle('is-done', i < idx);
}

    // Update mods step title
    if(step === 'mods'){
      document.getElementById('server-mods-title').textContent = 'Add ' + (modLabels[wizardSelectedType] || 'Mods');
      document.getElementById('server-mods-desc').textContent = `Search and add ${modLabels[wizardSelectedType] || 'mods'} for your ${typeLabels[wizardSelectedType] || ''} server.`;
    }
    // Show modloader selector for modpack type
    const modloaderRow = document.getElementById('server-modloader-row');
    if(modloaderRow) modloaderRow.style.display = wizardSelectedType === 'modpack' ? '' : 'none';
  }

  function updateModsUI(){
    const results = document.getElementById('server-mod-results');
    const added = document.getElementById('server-mod-added');
    // Render added tags
    added.innerHTML = '';
    wizardSelectedMods.forEach((m, i) => {
      const tag = document.createElement('span');
      tag.className = 'server-mod-added-tag';
      tag.innerHTML = `${escHtml(m.name)} <span class="mod-tag-remove" data-idx="${i}">×</span>`;
      added.appendChild(tag);
    });
    added.querySelectorAll('.mod-tag-remove').forEach(btn => {
      btn.addEventListener('click', () => {
        wizardSelectedMods.splice(parseInt(btn.dataset.idx), 1);
        updateModsUI();
      });
    });
  }

  // Type card click
  document.querySelectorAll('.server-type-card').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.server-type-card').forEach(c => c.classList.remove('sel'));
      card.classList.add('sel');
      wizardSelectedType = card.dataset.type;
      showWizardStep('version');
    });
  });

  // Wizard navigation
  document.getElementById('server-next-btn')?.addEventListener('click', () => {
    if(!wizardSelectedType) return;
    wizardModpackLoader = document.getElementById('server-modloader-select')?.value || 'fabric';
    if(['paper','spigot','purpur','fabric','forge','quilt','neoforge','modpack'].includes(wizardSelectedType)){
      showWizardStep('mods');
    } else {
      showWizardStep('settings');
    }
  });
  document.getElementById('server-next-btn2')?.addEventListener('click', () => showWizardStep('settings'));
  document.getElementById('server-back-btn')?.addEventListener('click', () => showWizardStep('type'));
  document.getElementById('server-back-btn2')?.addEventListener('click', () => showWizardStep('version'));
  document.getElementById('server-back-btn3')?.addEventListener('click', () => {
    if(!editingServerId && ['paper','spigot','purpur','fabric','forge','quilt','neoforge','modpack'].includes(wizardSelectedType)){
      showWizardStep('mods');
    } else {
      showWizardStep('version');
    }
  });
  document.getElementById('server-skip-mods')?.addEventListener('click', () => showWizardStep('settings'));

  // Mod search for servers
  async function doServerModSearch(){
    const query = document.getElementById('server-mod-search').value.trim();
    const results = document.getElementById('server-mod-results');
    const mcVer = document.getElementById('server-version-select')?.value || '1.21';
    const isPlugin = ['paper','spigot','purpur'].includes(wizardSelectedType);
    const isModpack = wizardSelectedType === 'modpack';
    const loaderFacet = isModpack ? (wizardModpackLoader || 'fabric') : (wizardSelectedType === 'fabric' ? 'fabric' : wizardSelectedType === 'quilt' ? 'quilt' : wizardSelectedType === 'forge' ? 'forge' : wizardSelectedType === 'neoforge' ? 'neoforge' : '');
    let facets;
    if(isModpack){
      facets = [['project_type:modpack']];
      if(loaderFacet) facets.push(['categories:' + loaderFacet]);
    } else {
      const facetType = isPlugin ? 'plugin' : 'mod';
      facets = [['project_type:' + facetType]];
      if(loaderFacet && !isPlugin) facets.push(['categories:' + loaderFacet]);
      if(!isPlugin) facets.push(['categories:server-side']);
    }
    const facet = JSON.stringify(facets);
    try {
      let url;
      if(!query){
        url = `https://api.modrinth.com/v2/search?facets=${encodeURIComponent(facet)}&limit=20&index=downloads`;
      } else {
        url = `https://api.modrinth.com/v2/search?query=${encodeURIComponent(query)}&facets=${encodeURIComponent(facet)}&limit=20`;
      }
      results.innerHTML = '<div style="padding:.5em;color:#555;font-size:.78em">Searching Modrinth...</div>';
      const d = await (await fetch(url)).json();
      const hits = d.hits || [];
      if(!hits.length){
        results.innerHTML = '<div style="padding:.5em;color:#555;font-size:.78em">No results found.</div>';
        return;
      }
      results.innerHTML = '';
      hits.forEach(h => {
        const item = document.createElement('div');
        item.className = 'server-mod-result';
        const iconUrl = h.icon_url || '';
        const dlCount = h.downloads ? (h.downloads >= 1000000 ? (h.downloads/1000000).toFixed(1)+'M' : h.downloads >= 1000 ? (h.downloads/1000).toFixed(1)+'K' : h.downloads) : '';
        item.innerHTML = `
          ${iconUrl ? `<img class="mod-icon" src="${iconUrl}" style="width:1.8em;height:1.8em" onerror="this.style.display='none'">` : '<div class="mod-icon" style="width:1.8em;height:1.8em"></div>'}
          <div style="flex:1;min-width:0">
            <div style="font-weight:bold;color:#ccc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(h.title)}</div>
            <div style="font-size:.72em;color:#555">${escHtml(h.description || '').slice(0,60)}${(h.description||'').length > 60 ? 'â€¦' : ''}</div>
          </div>
          ${dlCount ? `<span style="font-size:.65em;color:#666;white-space:nowrap">↓${dlCount}</span>` : ''}
          <button class="btn btn-sm btn-modrinth" style="width:auto;padding:.2em .6em;font-size:.7em" data-id="${h.project_id}">Add</button>`;
        item.querySelector('button').addEventListener('click', () => {
          if(wizardSelectedMods.find(m => m.id === h.project_id)) return;
          wizardSelectedMods.push({ id: h.project_id, name: h.title, slug: h.slug });
    updateModsUI();

    // Set modloader select for modpack type
    const mlSel = document.getElementById('server-modloader-select');
    if(mlSel) mlSel.value = s.modpackLoader || 'fabric';
    const mlRow = document.getElementById('server-modloader-row');
    if(mlRow) mlRow.style.display = wizardSelectedType === 'modpack' ? '' : 'none';
          item.querySelector('button').textContent = 'Added';
          item.querySelector('button').disabled = true;
        });
        results.appendChild(item);
      });
    } catch(e){
      results.innerHTML = '<div style="padding:.5em;color:#f44;font-size:.78em">Search failed: ' + escHtml(e.message) + '</div>';
    }
  }
  document.getElementById('server-mod-search')?.addEventListener('keydown', (e) => {
    if(e.key === 'Enter') doServerModSearch();
  });
  let serverSearchDebounce = null;
  document.getElementById('server-mod-search')?.addEventListener('input', (e) => {
    clearTimeout(serverSearchDebounce);
    const q = e.target.value.trim();
    if(q.length < 2) { doServerModSearch(); return; }
    serverSearchDebounce = setTimeout(() => {
      doServerModSearch();
    }, 400);
  });

  function closeServerEditor(){
    document.getElementById('server-editor').style.display = 'none';
    editingServerId = null;
    wizardSelectedType = null;
    wizardSelectedMods = [];
    wizardModpackLoader = 'fabric';
    const mlRow = document.getElementById('server-modloader-row');
    if(mlRow) mlRow.style.display = 'none';
  }

  document.getElementById('server-cancel-btn').addEventListener('click', closeServerEditor);

  document.getElementById('server-save-btn').addEventListener('click', async () => {
    const name = document.getElementById('server-name-input').value.trim() || 'My Server';
    const address = document.getElementById('server-address-input').value.trim() || 'localhost';
    const port = parseInt(document.getElementById('server-port-input').value) || 25565;
    const mcVersion = document.getElementById('server-version-select').value;
    const maxPlayers = parseInt(document.getElementById('server-maxplayers-input').value) || 20;
    const ram = parseInt(document.getElementById('server-ram-input').value) || 2;
    const gamemode = document.getElementById('server-gamemode-select').value;
    const difficulty = document.getElementById('server-difficulty-select').value;
    const motd = document.getElementById('server-motd-input').value.trim() || 'Crux Server';
    const onlineMode = document.getElementById('server-online-mode').checked;
    const pvp = document.getElementById('server-pvp').checked;
    const cmdblocks = document.getElementById('server-cmdblocks').checked;
    const whitelist = document.getElementById('server-whitelist').checked;
    const rpUrl = document.getElementById('server-rp-url').value.trim();
    const type = wizardSelectedType || 'vanilla';
    const modpackLoader = type === 'modpack' ? (document.getElementById('server-modloader-select')?.value || 'fabric') : undefined;

    const allowFlight = document.getElementById('server-allow-flight').checked;
    const spawnAnimals = document.getElementById('server-spawn-animals').checked;
    const spawnMonsters = document.getElementById('server-spawn-monsters').checked;
    const spawnNpcs = document.getElementById('server-spawn-npcs').checked;
    const allowNether = document.getElementById('server-allow-nether').checked;
    const forceGamemode = document.getElementById('server-force-gamemode').checked;
    const preventProxy = document.getElementById('server-prevent-proxy').checked;
    const syncChunks = document.getElementById('server-sync-chunks').checked;
    const hidePlayers = document.getElementById('server-hide-players').checked;
    const spawnProtection = parseInt(document.getElementById('server-spawn-protection').value) || 0;
    const viewDistance = parseInt(document.getElementById('server-view-distance').value) || 10;
    const simDistance = parseInt(document.getElementById('server-sim-distance').value) || 10;
    const seed = document.getElementById('server-seed').value.trim();
    const levelName = document.getElementById('server-level-name').value.trim() || 'world';
    const levelType = document.getElementById('server-level-type').value;
    const idleTimeout = parseInt(document.getElementById('server-idle-timeout').value) || 0;
    const maxTickTime = parseInt(document.getElementById('server-max-tick-time').value) || 60000;
    const opLevel = parseInt(document.getElementById('server-op-level').value) || 4;
    const compression = parseInt(document.getElementById('server-compression').value) || 256;
    const broadcastRange = parseInt(document.getElementById('server-broadcast-range').value) || 100;
    const rateLimit = parseInt(document.getElementById('server-rate-limit').value) || 0;

    const serverObj = { name, address, port, mcVersion, maxPlayers, ram, gamemode, difficulty, motd, onlineMode, pvp, cmdblocks, whitelist, rpUrl, type, modpackLoader, plugins: wizardSelectedMods, allowFlight, spawnAnimals, spawnMonsters, spawnNpcs, allowNether, forceGamemode, preventProxy, syncChunks, hidePlayers, spawnProtection, viewDistance, simDistance, seed, levelName, levelType, idleTimeout, maxTickTime, opLevel, compression, broadcastRange, rateLimit };

    if(editingServerId){
      const idx = servers.findIndex(s => s.id === editingServerId);
      if(idx >= 0) Object.assign(servers[idx], serverObj);
    } else {
      if(servers.length >= MAX_SERVERS) return;
      serverObj.id = 'srv_' + Date.now();
      servers.push(serverObj);
      playitAutoStart(serverObj.id);
    }
    ipcRenderer.send('save-servers', servers);
    closeServerEditor();
    renderServerList();
  });

  document.getElementById('server-create-btn').addEventListener('click', () => {
    if(servers.length >= MAX_SERVERS) return;
    openServerEditor(null);
  });

  async function deleteServer(id){
    const s = servers.find(x => x.id === id);
    if(!s) return;
    if(!confirm(`Delete server "${s.name}"?`)) return;
    // Stop if running
    ipcRenderer.send('stop-server', id);
    servers = servers.filter(x => x.id !== id);
    ipcRenderer.send('save-servers', servers);
    if(selectedServerId === id) selectedServerId = null;
    document.getElementById('server-console-wrap').style.display = 'none';
    renderServerList();
  }

  async function startServer(id){
    const s = servers.find(x => x.id === id);
    if(!s) return;
    const status = await ipcRenderer.invoke('get-server-status', id);
    if(status.status === 'running'){
      ipcRenderer.send('stop-server', id);
      return;
    }
    ipcRenderer.send('start-server', s);
    showServerConsole(id);
  }

  function showServerConsole(id){
    const s = servers.find(x => x.id === id);
    if(!s) return;
    selectedServerId = id;
    document.getElementById('server-console-title').textContent = s.name;
    document.getElementById('server-console-wrap').style.display = 'block';
    document.getElementById('server-editor').style.display = 'none';
    // Load existing logs
    ipcRenderer.invoke('get-server-status', id).then(st => {
      const con = document.getElementById('server-console');
      con.innerHTML = '';
      (st.logs || []).forEach(line => { con.innerHTML += escHtml(line) + '\n'; });
      con.scrollTop = con.scrollHeight;
      document.getElementById('server-console-status').textContent = st.status === 'running' ? 'â— Running' : '○ Stopped';
    });
  }

  // Server console input
  document.getElementById('server-command-send').addEventListener('click', () => {
    const input = document.getElementById('server-command-input');
    const cmd = input.value.trim();
    if(!cmd || !selectedServerId) return;
    ipcRenderer.send('server-command', { serverId: selectedServerId, command: cmd });
    input.value = '';
  });
  document.getElementById('server-command-input').addEventListener('keydown', (e) => {
    if(e.key === 'Enter') document.getElementById('server-command-send').click();
  });

  // Server stop button
  document.getElementById('server-stop-btn').addEventListener('click', () => {
    if(selectedServerId) ipcRenderer.send('stop-server', selectedServerId);
  });

  // Server OP button
  document.getElementById('server-op-btn').addEventListener('click', () => {
    const input = document.getElementById('server-command-input');
    input.value = 'op ';
    input.focus();
    input.setSelectionRange(3, 3);
  });

  // Advanced Settings toggle
  document.getElementById('server-advanced-toggle').addEventListener('click', () => {
    const panel = document.getElementById('server-advanced-settings');
    const btn = document.getElementById('server-advanced-toggle');
    if (panel.style.display === 'none') {
      panel.style.display = 'block';
      btn.textContent = '▼ Advanced Settings';
    } else {
      panel.style.display = 'none';
      btn.textContent = '▶ Advanced Settings';
    }
  });

  // Whitelist toggle
  document.getElementById('server-whitelist-btn').addEventListener('click', () => {
    const panel = document.getElementById('server-whitelist-panel');
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    if (panel.style.display === 'block' && selectedServerId) {
      loadWhitelist();
    }
  });

  // Whitelist add
  document.getElementById('server-whitelist-add-btn').addEventListener('click', () => {
    const input = document.getElementById('server-whitelist-input');
    const name = input.value.trim();
    if (!name || !selectedServerId) return;
    ipcRenderer.invoke('add-server-whitelist', { serverId: selectedServerId, player: name }).then(() => {
      input.value = '';
      loadWhitelist();
    });
  });

  async function loadWhitelist() {
    if (!selectedServerId) return;
    const list = await ipcRenderer.invoke('get-server-whitelist', selectedServerId);
    const container = document.getElementById('server-whitelist-list');
    container.innerHTML = '';
    list.forEach(p => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:.2em .4em';
      row.innerHTML = `<span>${escHtml(p)}</span><button class="btn btn-sm" style="width:auto;padding:.1em .5em;color:#f44">✕</button>`;
      row.querySelector('button').addEventListener('click', () => {
        ipcRenderer.invoke('remove-server-whitelist', { serverId: selectedServerId, player: p }).then(loadWhitelist);
      });
      container.appendChild(row);
    });
  }

  // Resource Pack upload
  document.getElementById('server-rp-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file || !editingServerId) return;
    const buf = await file.arrayBuffer();
    const data = new Uint8Array(buf);
    const result = await ipcRenderer.invoke('upload-server-rp', { serverId: editingServerId, filename: file.name, data: Array.from(data) });
    if (result) {
      document.getElementById('server-rp-url').value = file.name;
    }
  });

  // IPC listeners for server events
  ipcRenderer.on('server-log', (_, { id, line }) => {
    if(id !== selectedServerId) return;
    const con = document.getElementById('server-console');
    if(con){
      con.innerHTML += escHtml(line) + '\n';
      con.scrollTop = con.scrollHeight;
    }
  });
  ipcRenderer.on('server-started', (_, { id }) => {
    renderServerList();
    if(id === selectedServerId) document.getElementById('server-console-status').textContent = 'â— Running';
    // Track server start in recent history
    const srv=servers.find(x=>x.id===id);
    if(srv){
      addRecentEntry({
        type:'server',
        serverName:srv.name,
        serverAddress:srv.address||'localhost',
        serverPort:srv.port||25565,
        localServerId:srv.id,
        localServerData:srv,
        profileId:srv.profileId||null,
        version:srv.mcVersion||'',
        time:Date.now()
      });
    }
  });
  ipcRenderer.on('server-stopped', (_, { id }) => {
    renderServerList();
    if(id === selectedServerId) document.getElementById('server-console-status').textContent = '○ Stopped';
  });
  ipcRenderer.on('server-error', (_, { id, error }) => {
    if(id === selectedServerId){
      const con = document.getElementById('server-console');
      if(con){ con.innerHTML += escHtml('[ERROR] ' + error) + '\n'; con.scrollTop = con.scrollHeight; }
      document.getElementById('server-console-status').textContent = '○ Error';
    }
    renderServerList();
  });

  setInterval(async () => {
    if(document.getElementById('playit-modal').style.display === 'flex') return;
    if(!appInForeground()) return;
    const prev = JSON.stringify(playitAddrCache.tunnels || []);
    playitAddrCache = { ts: 0, tunnels: [] };
    await getPlayitTunnels();
    const cur = JSON.stringify(playitAddrCache.tunnels || []);
    if(prev !== cur && servers.length) renderServerList();
  }, 15000);

  (async () => {
    try {
      const st = await ipcRenderer.invoke('playit-status');
      if(st.claimed && !st.running){
        await ipcRenderer.invoke('playit-start');
      }
    } catch {}
  })();

  renderServerList();
})();

// ────────────────────────────────────────
// UPDATES
// ────────────────────────────────────────
let pendingUpdate = null;
// Ob der Update-Check manuell (Button) ausgelöst wurde. Steuert das 30-s-Polling
// im Overlay, wenn noch kein herunterladbares Asset vorliegt.
let _updateIsManual = false;
// Verhindert einen doppelten Download/Install-Lauf.
let _updateInstalling = false;
let updateInstalling = false;

function updateLog(msg){
  const el=document.getElementById('update-debug');
  if(!el) return;
  el.style.display='block';
  const t=new Date().toLocaleTimeString();
  el.innerHTML+=`<div style="margin-bottom:2px"><span style="color:#555">[${t}]</span> ${escHtml(msg)}</div>`;
  el.scrollTop=el.scrollHeight;
}

async function checkForUpdates(silent) {
  const btn = document.getElementById('check-update-btn');
  console.log('[Crux] checkForUpdates called, silent:', silent);
  _updateIsManual = !silent;
  if (DEV_BUILD) {
    updateLog('Dev build — update detection disabled.');
    if (!silent && btn) { btn.textContent = 'Updates disabled (dev build)'; btn.disabled = true; }
    return;
  }
  if (!silent && btn) { btn.textContent = 'Checking...'; btn.disabled = true; }
  updateLog('Starting update check...');
  try {
    updateLog('Fetching releases from GitHub API...');
    const result = await ipcRenderer.invoke('check-for-update');
    console.log('[Crux] Update result:', JSON.stringify(result));
    updateLog(`Result: ${JSON.stringify(result).slice(0, 200)}`);
    if (result.updateAvailable) {
      pendingUpdate = result;
      updateLog(`UPDATE FOUND: v${result.newVersion} (current: v${result.currentVersion})`);
      showUpdateOverlay(result);
      // Beim Start automatisch updaten: sobald ein herunterladbares Update vorliegt,
      // wird der Download/Install-Lauf ohne Klick gestartet (small delay, damit das
      // Overlay zuerst gerendert wird). Nur installierte Builds (main.js meldet
      // installed:true) — im Quellbaum würde das über unsere Quelldateien schreiben.
      if (silent && result.installed && (result.downloadUrl || result.installerUrl)) {
        updateLog('Auto-update on launch — starting download/install without confirmation.');
        setTimeout(() => { startUpdateInstall(); }, 600);
      }
    } else {
      if (result.error) {
        updateLog(`ERROR: ${result.error}`);
      } else {
        updateLog(`Up to date (v${result.currentVersion || '?'})`);
      }
    }
  } catch (e) {
    console.error('[Crux] Update check error:', e);
    updateLog(`EXCEPTION: ${e.message}`);
  }
  if (!silent && btn) { btn.textContent = 'Check for Updates'; btn.disabled = false; }
}

function showUpdateOverlay(info) {
  const overlay = document.getElementById('update-overlay');
  overlay.style.display = 'flex';
  document.getElementById('update-title').textContent = 'Update Available';
  document.getElementById('update-version-text').textContent = `v${info.currentVersion} → v${info.newVersion}`;
  const notesBox = document.getElementById('update-notes-box');
  if (notesBox) {
    if (info.releaseNotes && info.releaseNotes.trim()) {
      notesBox.textContent = info.releaseNotes;
      notesBox.style.display = 'block';
    } else {
      notesBox.style.display = 'none';
    }
  }
  document.getElementById('update-progress-wrap').style.display = 'none';
  document.getElementById('update-error-text').style.display = 'none';
  document.getElementById('update-done-text').style.display = 'none';
  document.getElementById('update-install-btn').style.display = (info.downloadUrl || info.installerUrl) ? 'inline-block' : 'none';
  document.getElementById('update-github-btn').style.display = 'inline-block';
  document.getElementById('update-done-text').style.display = 'none';

  if (!info.downloadUrl && !info.installerUrl) {
    document.getElementById('update-wait-text').style.display = 'block';
    if (window._updatePollInterval) clearInterval(window._updatePollInterval);
    window._updatePollInterval = setInterval(async () => {
      if(!appInForeground()) return;
      try {
        const result = await ipcRenderer.invoke('check-for-update', { manual: _updateIsManual });
        if (result.updateAvailable && (result.downloadUrl || result.installerUrl)) {
          pendingUpdate = result;
          document.getElementById('update-wait-text').style.display = 'none';
          document.getElementById('update-install-btn').style.display = 'inline-block';
          clearInterval(window._updatePollInterval);
          window._updatePollInterval = null;
          // Automatischer Start-Check → genauso direkt installieren wie oben.
          if (!_updateIsManual && result.installed) setTimeout(() => { startUpdateInstall(); }, 600);
        }
      } catch {}
    }, 30000);
  } else {
    document.getElementById('update-wait-text').style.display = 'none';
  }
}

// Startet Download + Installation. Läuft automatisch nach dem stummen Start-Check
// oder per Klick auf â€žAktualisieren & Neustart".
async function startUpdateInstall(){
  if (!pendingUpdate || (!pendingUpdate.downloadUrl && !pendingUpdate.installerUrl)) return;
  if (_updateInstalling) return;   // kein zweiter Lauf (Auto-Start + Klick parallel)
  _updateInstalling = true;
  const installBtn = document.getElementById('update-install-btn');
  const laterBtn = document.getElementById('update-later-btn');
  if (installBtn) installBtn.style.display = 'none';
  if (laterBtn) laterBtn.style.display = 'none';   // â€žLater" stoppt den Download nicht → nicht anbieten
  document.getElementById('update-progress-wrap').style.display = 'block';
  document.getElementById('update-error-text').style.display = 'none';
  document.getElementById('update-done-text').style.display = 'none';
  try {
    await ipcRenderer.invoke('download-and-install-update', pendingUpdate.downloadUrl, pendingUpdate.installerUrl, pendingUpdate.newVersion);
    document.getElementById('update-progress-wrap').style.display = 'none';
    document.getElementById('update-done-text').textContent = 'Update installed! Restarting...';
    document.getElementById('update-done-text').style.display = 'block';
  } catch (e) {
    _updateInstalling = false;
    document.getElementById('update-progress-wrap').style.display = 'none';
    document.getElementById('update-error-text').textContent = 'Update failed: ' + e.message;
    document.getElementById('update-error-text').style.display = 'block';
    if (installBtn) installBtn.style.display = 'inline-block';
    if (laterBtn) laterBtn.style.display = '';
  }
}

document.getElementById('update-install-btn').addEventListener('click', () => { startUpdateInstall(); });

// ────────────────────────────────────────
// FRIENDS & PRESENCE
// ────────────────────────────────────────
let friends = [];
let friendStatuses = {};
let friendRequests = [];
let sentRequests = [];

function hasPresenceServer(){
  return !!(settings && settings.presenceServer && String(settings.presenceServer).trim());
}

function fmtPlaceholder(str, map){
  return String(str).replace(/\{(\w+)\}/g, (_,k)=> map[k]!==undefined ? map[k] : ('{'+k+'}'));
}

function getMyPresence(){
  const acc = getSelectedAccount();
  const running = Object.values(instances).filter(i=>i.status==='running');
  const first = running[0];
  let server = null;
  if(first && first.serverAddress){
    server = (first.serverName || first.serverAddress);
    if(first.serverPort && first.serverPort!==25565) server += ':' + first.serverPort;
  }
  return {
    uuid: acc ? acc.uuid : '',
    username: acc ? acc.name : '',
    online: !!acc,
    inGame: !!(acc && running.length > 0),
    server,
    instanceName: first ? (first.serverName || first.profileName || first.version || '') : null
  };
}

function reportPresence(){
  ipcRenderer.send('presence-update', getMyPresence());
}

async function loadFriends(){
  try{ friends = await ipcRenderer.invoke('load-friends') || []; }catch{ friends = []; }
  if(!Array.isArray(friends)) friends=[];
}
function saveFriends(){ ipcRenderer.send('save-friends', friends); }

async function refreshFriendStatuses(){
  if(!friends.length){ friendStatuses={}; renderFriendList(); return; }
  const uuids = friends.map(f=>f.uuid);
  try{
    const res = await ipcRenderer.invoke('presence-fetch', uuids);
    friendStatuses = (res && res.friends) || {};
  }catch{ friendStatuses = {}; }
  renderFriendList();
}

function timeAgo(ts){
  if(!ts) return '';
  const s = Math.floor((Date.now()-ts)/1000);
  if(s<60) return s+'s';
  if(s<3600) return Math.floor(s/60)+'m';
  if(s<86400) return Math.floor(s/3600)+'h';
  return Math.floor(s/86400)+'d';
}

function renderFriendList(){
  const el=document.getElementById('friend-list');
  const empty=document.getElementById('friend-empty');
  if(!el) return;
  el.innerHTML='';
  if(!friends.length){
    if(empty) empty.style.display='block';
    return;
  }
  if(empty) empty.style.display='none';
  for(const f of friends){
    const st = friendStatuses[f.uuid] || { online:false, inGame:false };
    const item=document.createElement('div');
    item.className='friend-item';
    const head=document.createElement('div');
    head.className='friend-head';
    const im=new Image();
    im.crossOrigin='anonymous';
    im.src='https://crafatar.com/avatars/'+f.uuid+'?size=32&overlay';
    im.style.cssText='width:100%;height:100%;border-radius:.2em;image-rendering:pixelated';
    im.onload=()=>{ head.innerHTML=''; head.appendChild(im); };
    im.onerror=()=>{ head.textContent=(f.name||'?')[0].toUpperCase(); };
    head.appendChild(im);
    item.appendChild(head);
    const info=document.createElement('div');
    info.className='friend-info';
    const name=document.createElement('div');
    name.className='friend-name';
    name.textContent=f.name;
    info.appendChild(name);
    const meta=document.createElement('div');
    meta.className='friend-meta';
    if(st.online){
      if(st.inGame) meta.textContent = st.server ? fmtPlaceholder(t('fr_playing_on'),{server:st.server}) : t('fr_status_ingame');
      else meta.textContent = t('fr_status_online');
    } else {
      meta.textContent = st.lastSeen ? fmtPlaceholder(t('fr_last_seen'),{time:timeAgo(st.lastSeen)}) : t('fr_status_offline');
    }
    info.appendChild(meta);
    item.appendChild(info);
    const dot=document.createElement('div');
    dot.className='friend-status '+(st.online ? (st.inGame?'ingame':'online') : 'offline');
    item.appendChild(dot);
    const actions=document.createElement('div');
    actions.className='friend-actions';
    const copyBtn=document.createElement('button');
    copyBtn.className='btn';
    copyBtn.textContent=t('fr_copy_uuid');
    copyBtn.addEventListener('click',()=>{
      try{ require('electron').clipboard.writeText(f.uuid); }catch{}
      const msg=document.getElementById('friend-status-msg');
      if(msg){ msg.textContent=t('fr_copied'); setTimeout(()=>{msg.textContent='';},2500); }
    });
    actions.appendChild(copyBtn);
    const delBtn=document.createElement('button');
    delBtn.className='btn';
    delBtn.style.cssText='border-color:#f4444444;color:#f44';
    delBtn.textContent='✕';
    delBtn.title=t('btn_delete');
    delBtn.addEventListener('click',()=>{
      friends=friends.filter(x=>x.uuid!==f.uuid);
      saveFriends();
      renderFriendList();
      const msg=document.getElementById('friend-status-msg');
      if(msg){ msg.textContent=fmtPlaceholder(t('fr_removed'),{name:f.name}); setTimeout(()=>{msg.textContent='';},2500); }
    });
    actions.appendChild(delBtn);
    item.appendChild(actions);
    el.appendChild(item);
  }
}

function flashMsg(text){
  const msg=document.getElementById('friend-status-msg');
  if(!msg) return;
  msg.textContent=text;
  clearTimeout(msg._t);
  msg._t=setTimeout(()=>{ msg.textContent=''; },3000);
}

function getMyUuid(){
  const acc=getSelectedAccount();
  return acc ? String(acc.uuid||'').replace(/-/g,'').toLowerCase() : '';
}

async function sendFriendRequest(){
  const input=document.getElementById('friend-name-input');
  const name=(input.value||'').trim();
  if(!name) return;
  input.value='';
  const myUuid=getMyUuid();
  const myName=(getSelectedAccount()&&getSelectedAccount().name)||'';
  if(!myUuid){ flashMsg(t('fr_req_login')); return; }
  flashMsg(t('fr_sending'));
  try{
    const res=await fetch('https://api.mojang.com/users/profiles/minecraft/'+encodeURIComponent(name));
    if(!res.ok) throw new Error('not found');
    const data=await res.json();
    const uuid=data.id;
    const display=data.name || name;
    if(uuid===myUuid){ flashMsg(t('fr_req_self')); return; }
    const r=await ipcRenderer.invoke('presence-requests-send',{ fromUuid:myUuid, fromName:myName, toUuid:uuid, toName:display });
    if(!r || !r.ok){
      flashMsg(r && r.error==='no-server' ? t('fr_req_noserver') : t('fr_send_failed'));
      return;
    }
    if(r.status==='exists') flashMsg(fmtPlaceholder(t('fr_req_exists'),{name:display}));
    else {
      sentRequests.push({ fromUuid:myUuid, toUuid:uuid, fromName:myName, toName:display });
      renderFriendRequests();
      flashMsg(fmtPlaceholder(t('fr_req_sent'),{name:display}));
    }
  }catch{
    flashMsg(fmtPlaceholder(t('fr_not_found'),{name}));
  }
}

async function respondToRequest(req, accept){
  const myUuid=getMyUuid();
  if(!myUuid) return;
  try{ await ipcRenderer.invoke('presence-requests-respond',{ fromUuid:req.fromUuid, toUuid:myUuid, accept, acceptorName:(getSelectedAccount()&&getSelectedAccount().name)||'' }); }catch{}
  friendRequests=friendRequests.filter(x=>!(x.fromUuid===req.fromUuid && x.toUuid===req.toUuid));
  renderFriendRequests();
  if(accept){
    if(!friends.some(f=>f.uuid===req.fromUuid)){
      friends.push({ uuid:req.fromUuid, name:req.fromName||'?', added:Date.now() });
      saveFriends();
      refreshFriendStatuses();
    }
    flashMsg(fmtPlaceholder(t('fr_req_added'),{name:req.fromName||'?'}));
  } else {
    flashMsg(fmtPlaceholder(t('fr_req_declined'),{name:req.fromName||'?'}));
  }
}

function renderFriendRequests(){
  const box=document.getElementById('friend-requests');
  if(!box) return;
  box.innerHTML='';
  const head=document.createElement('div');
  head.style.cssText='font-weight:bold;font-size:.85em;color:#aaa;margin-bottom:.4em';
  if(sentRequests.length){
    head.textContent=t('fr_req_outgoing');
    box.appendChild(head);
    for(const r of sentRequests){
      const item=document.createElement('div');
      item.className='friend-item';
      const info=document.createElement('div');
      info.className='friend-info';
      const name=document.createElement('div');
      name.className='friend-name';
      name.textContent=r.toName||'?';
      info.appendChild(name);
      const meta=document.createElement('div');
      meta.className='friend-meta';
      meta.textContent=fmtPlaceholder(t('fr_req_to'),{name:r.toName||'?'});
      info.appendChild(meta);
      item.appendChild(info);
      const actions=document.createElement('div');
      actions.className='friend-actions';
      const wdBtn=document.createElement('button');
      wdBtn.className='btn';
      wdBtn.style.cssText='border-color:#f4444444;color:#f44';
      wdBtn.textContent=t('fr_req_withdraw');
      wdBtn.addEventListener('click',()=>withdrawRequest(r));
      actions.appendChild(wdBtn);
      item.appendChild(actions);
      box.appendChild(item);
    }
  }
  if(friendRequests.length){
    const head2=document.createElement('div');
    head2.style.cssText='font-weight:bold;font-size:.85em;color:#aaa;margin-bottom:.4em'+(sentRequests.length?';margin-top:1em':'');
    head2.textContent=t('fr_req_incoming');
    box.appendChild(head2);
    for(const r of friendRequests){
      const item=document.createElement('div');
      item.className='friend-item';
      const info=document.createElement('div');
      info.className='friend-info';
      const name=document.createElement('div');
      name.className='friend-name';
      name.textContent=r.fromName||'?';
      info.appendChild(name);
      const meta=document.createElement('div');
      meta.className='friend-meta';
      meta.textContent=r.message ? t('fr_req_wants')+': '+r.message : t('fr_req_wants');
      info.appendChild(meta);
      item.appendChild(info);
      const actions=document.createElement('div');
      actions.className='friend-actions';
      const accBtn=document.createElement('button');
      accBtn.className='btn';
      accBtn.textContent=t('fr_req_accept');
      accBtn.addEventListener('click',()=>respondToRequest(r,true));
      const decBtn=document.createElement('button');
      decBtn.className='btn';
      decBtn.style.cssText='border-color:#f4444444;color:#f44';
      decBtn.textContent=t('fr_req_decline');
      decBtn.addEventListener('click',()=>respondToRequest(r,false));
      actions.appendChild(accBtn);
      actions.appendChild(decBtn);
      item.appendChild(actions);
      box.appendChild(item);
    }
  }
}

async function withdrawRequest(req){
  const myUuid=getMyUuid();
  if(!myUuid) return;
  const r=await ipcRenderer.invoke('presence-requests-withdraw',{ fromUuid:myUuid, toUuid:req.toUuid });
  if(!r || !r.ok){ flashMsg(r && r.error==='no-server' ? t('fr_req_noserver') : t('fr_send_failed')); return; }
  sentRequests=sentRequests.filter(x=>!(x.fromUuid===req.fromUuid && x.toUuid===req.toUuid));
  renderFriendRequests();
  flashMsg(fmtPlaceholder(t('fr_req_withdrawn'),{name:req.toName||'?'}));
}

async function refreshFriendRequests(){
  const box=document.getElementById('friend-requests');
  const myUuid=getMyUuid();
  if(!myUuid){ friendRequests=[]; if(box) box.innerHTML=''; return; }
  let res={ requests:[], sent:[], accepted:[] };
  try{ res=await ipcRenderer.invoke('presence-requests-fetch', myUuid)||{requests:[],sent:[],accepted:[]}; }catch{ res={requests:[],sent:[],accepted:[]}; }
  const accepted=res.accepted||[];
  for(const a of accepted){
    if(!friends.some(f=>f.uuid===a.acceptor)){
      friends.push({ uuid:a.acceptor, name:a.acceptorName||'Friend', added:Date.now() });
      saveFriends();
      flashMsg(fmtPlaceholder(t('fr_req_accepted_you'),{name:a.acceptorName||'Friend'}));
      refreshFriendStatuses();
    }
    try{ await ipcRenderer.invoke('presence-requests-consume',{ uuid:myUuid, fromUuid:a.acceptor }); }catch{}
  }
  friendRequests=res.requests||[];
  sentRequests=res.sent||[];
  renderFriendRequests();
}

(async function initFriends(){
  await loadFriends();
  renderFriendList();
  refreshFriendRequests();
  const addBtn=document.getElementById('friend-add-btn');
  if(addBtn) addBtn.addEventListener('click', sendFriendRequest);
  const input=document.getElementById('friend-name-input');
  if(input) input.addEventListener('keydown',e=>{ if(e.key==='Enter') sendFriendRequest(); });
  reportPresence();
  setInterval(()=>{ if(!appInForeground()) return; refreshFriendStatuses(); renderChatFriends(); }, 15000);
  setInterval(()=>{ if(!appInForeground()) return; refreshFriendRequests(); }, 15000);
  setInterval(()=>{ if(!appInForeground()) return; reportPresence(); }, 30000);
})();

// ────────────────────────────────────────
// CHAT (friend messaging, long-poll)
// ────────────────────────────────────────
let chatActive = null;
let chatMsgs = {};
let chatLastTs = {};
let chatLooping = false;

function chatConvKey(a,b){ return [a,b].sort().join(':'); }

function hasChatServer(){ return !!(settings && settings.chatServer && String(settings.chatServer).trim()); }

function refreshChat(){
  const noServer=document.getElementById('chat-no-server');
  const wrap=document.getElementById('chat-wrap');
  const on=hasChatServer() && !!getMyUuid();
  if(noServer) noServer.style.display = on ? 'none' : 'block';
  if(wrap) wrap.style.display = on ? 'flex' : 'none';
  if(!on){ chatActive=null; return; }
  renderChatFriends();
  chatLoop();
}

function renderChatFriends(){
  const el=document.getElementById('chat-friends');
  if(!el) return;
  el.innerHTML='';
  if(!friends.length){
    const e=document.createElement('div');
    e.style.cssText='color:#555;font-size:.85em;padding:.4em';
    e.textContent=t('friends_empty');
    el.appendChild(e);
    return;
  }
  for(const f of friends){
    const st=friendStatuses[f.uuid]||{ online:false };
    const item=document.createElement('div');
    item.className='chat-friend';
    item.style.cssText='display:flex;align-items:center;gap:.5em;padding:.4em .5em;border-radius:.4em;cursor:pointer;border:1px solid #2a2a2a'+(chatActive===f.uuid?';background:#1a1a1a':'');
    const dot=document.createElement('span');
    dot.style.cssText='width:.6em;height:.6em;border-radius:50%;background:'+(st.online?'#1bd96a':'#555')+';flex:0 0 auto';
    const nm=document.createElement('span');
    nm.style.cssText='flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.85em;color:#ddd';
    nm.textContent=f.name;
    item.appendChild(dot);
    item.appendChild(nm);
    item.addEventListener('click',()=>openChat(f.uuid, f.name));
    el.appendChild(item);
  }
}

function openChat(uuid, name){
  chatActive=uuid;
  renderChatFriends();
  const head=document.getElementById('chat-thread-header');
  if(head) head.textContent=name||'?';
  loadChatHistory();
}

async function loadChatHistory(){
  const my=getMyUuid();
  if(!my||!chatActive) return;
  const conv=chatConvKey(my, chatActive);
  let msgs=[];
  try{
    const res=await ipcRenderer.invoke('chat-history',{ from:my, to:chatActive, limit:50 });
    msgs=(res&&res.messages)||[];
  }catch{}
  chatMsgs[conv]=[];
  appendChatMsgs(msgs, true);
}

function appendChatMsgs(msgs, replace){
  const my=getMyUuid();
  if(!my||!chatActive) return;
  const conv=chatConvKey(my, chatActive);
  if(!chatMsgs[conv]) chatMsgs[conv]=[];
  let changed=false;
  for(const m of msgs){
    if(!m || chatConvKey(m.from,m.to)!==conv) continue;
    if(chatMsgs[conv].some(x=>x.id===m.id)) continue;
    chatMsgs[conv].push(m);
    chatLastTs[conv]=Math.max(chatLastTs[conv]||0, m.ts);
    changed=true;
  }
  if(changed||replace) renderChatThread();
}

function renderChatThread(){
  const thread=document.getElementById('chat-thread');
  const empty=document.getElementById('chat-empty');
  const my=getMyUuid();
  if(!thread) return;
  const conv=chatActive&&my?chatConvKey(my,chatActive):'';
  const msgs=(chatMsgs[conv]||[]).slice().sort((a,b)=>a.ts-b.ts);
  if(empty) empty.style.display = conv&&msgs.length ? 'none' : 'flex';
  thread.innerHTML='';
  for(const m of msgs){
    const mine=m.from===my;
    const wrap=document.createElement('div');
    wrap.style.cssText='display:flex;justify-content:'+(mine?'flex-end':'flex-start');
    const bubble=document.createElement('div');
    bubble.style.cssText='max-width:70%;padding:.45em .7em;border-radius:.6em;font-size:.85em;white-space:pre-wrap;word-break:break-word;'+(mine?'background:#1bd96a;color:#062':'background:#1e1e1e;color:#ddd');
    const txt=document.createElement('div');
    txt.textContent=m.text;
    bubble.appendChild(txt);
    const time=document.createElement('div');
    time.style.cssText='font-size:.65em;opacity:.6;margin-top:.2em;text-align:'+(mine?'right':'left');
    time.textContent=new Date(m.ts).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
    bubble.appendChild(time);
    wrap.appendChild(bubble);
    thread.appendChild(wrap);
  }
  if(thread.scrollHeight>thread.clientHeight) thread.scrollTop=thread.scrollHeight;
}

async function chatSend(){
  const input=document.getElementById('chat-input');
  if(!input) return;
  const text=(input.value||'').trim();
  if(!text||!chatActive) return;
  input.value='';
  const my=getMyUuid();
  const res=await ipcRenderer.invoke('chat-send',{ from:my, to:chatActive, text });
  if(!res||!res.ok){
    input.value=text;
    flashMsg(res&&res.error==='no-server'?t('fr_req_noserver'):t('fr_send_failed'));
    return;
  }
  const conv=chatConvKey(my,chatActive);
  if(!chatMsgs[conv]) chatMsgs[conv]=[];
  const m=res.msg;
  if(m&&!chatMsgs[conv].some(x=>x.id===m.id)){
    chatMsgs[conv].push(m);
    chatLastTs[conv]=m.ts;
    renderChatThread();
  }
}

async function chatLoop(){
  if(chatLooping) return;
  chatLooping=true;
  try{
    while(chatActive){
      const pg=document.getElementById('friends-page');
      if(!pg || pg.style.display==='none' || pg.offsetParent===null) break;
      const my=getMyUuid();
      const to=chatActive;
      if(!my||!hasChatServer()) break;
      const conv=chatConvKey(my,to);
      const after=chatLastTs[conv]||0;
      let msgs=[];
      try{
        const res=await ipcRenderer.invoke('chat-poll',{ from:my, to, after });
        msgs=(res&&res.messages)||[];
      }catch{ msgs=[]; }
      if(chatActive!==to) continue;
      appendChatMsgs(msgs);
    }
  }finally{
    chatLooping=false;
  }
}

(function initChat(){
  const sendBtn=document.getElementById('chat-send-btn');
  if(sendBtn) sendBtn.addEventListener('click', chatSend);
  const input=document.getElementById('chat-input');
  if(input) input.addEventListener('keydown',e=>{ if(e.key==='Enter') chatSend(); });
})();

// ────────────────────────────────────────
// BUG REPORT (no GitHub account required)
// ────────────────────────────────────────
document.getElementById('bugreport-send-btn').addEventListener('click', async () => {
  const titleEl=document.getElementById('bugreport-title');
  const descEl=document.getElementById('bugreport-desc');
  const statusEl=document.getElementById('bugreport-status');
  const title=(titleEl.value||'').trim();
  const desc=(descEl.value||'').trim();
  if(!title && !desc){
    statusEl.textContent=t('bugreport_title')+' / '+t('bugreport_desc_label');
    statusEl.style.color='#f88';
    return;
  }
  statusEl.style.color='#888';
  statusEl.textContent=t('br_sending');
  const btn=document.getElementById('bugreport-send-btn');
  btn.disabled=true;
  const category=document.getElementById('bugreport-category').value;
  const includeLogs=document.getElementById('bugreport-include-logs').checked;
  const res=await ipcRenderer.invoke('send-bugreport',{ title, category, description:desc, includeLogs });
  btn.disabled=false;
  if(res && res.success){
    statusEl.textContent=t('br_sent');
    statusEl.style.color='#1bd96a';
    titleEl.value=''; descEl.value='';
  } else if(res && res.error==='NO_WEBHOOK'){
    statusEl.textContent=t('br_no_webhook');
    statusEl.style.color='#f8a';
  } else {
    statusEl.textContent=fmtPlaceholder(t('br_failed'),{code:(res&&res.error)||'?'});
    statusEl.style.color='#f88';
  }
});

document.getElementById('update-github-btn').addEventListener('click', () => {
  shell.openExternal('https://github.com/Dev-Reds/crux-client/releases');
});

document.getElementById('update-bugreport-btn').addEventListener('click', () => {
  if (_updateInstalling) return;   // Download läuft — Overlay nicht verstecken
  if (window.showPage) window.showPage('bugreport-page');
  const ov = document.getElementById('update-overlay');
  if (ov) ov.style.display = 'none';
});

document.getElementById('update-later-btn').addEventListener('click', () => {
  if (_updateInstalling) return;   // Download/Install läuft — Abbruch hier wäre nur scheinbar
  // Update-Fenster: schliessen und den Launcher darunter zeigen.
  if (UPDATE_WINDOW_MODE) { try { ipcRenderer.invoke('update-window-skip'); } catch {} return; }
  pendingUpdate = null;
  if (window._updatePollInterval) { clearInterval(window._updatePollInterval); window._updatePollInterval = null; }
  const overlay = document.getElementById('update-overlay');
  if (overlay) overlay.style.display = 'none';
});

// Bug Reports require a linked Microsoft account
function hasMicrosoftAccount(){
  return Array.isArray(accounts) && accounts.some(a => a && a.type === 'Microsoft');
}
function showAccountRequiredOverlay(){
  const ov = document.getElementById('account-required-overlay');
  if (ov) ov.style.display = 'flex';
}
function hideAccountRequiredOverlay(){
  const ov = document.getElementById('account-required-overlay');
  if (ov) ov.style.display = 'none';
}

// Block tab switching when update overlay is shown
const origShowPage = window.showPage;
window.showPage = function(pageId) {
  if (pendingUpdate && document.getElementById('update-overlay').style.display === 'flex') {
    return;
  }
  if (pageId === 'bugreport-page' && !hasMicrosoftAccount()) {
    showAccountRequiredOverlay();
    return;
  }
  if (origShowPage) origShowPage(pageId);
};

(function bindAccountRequiredOverlay(){
  const closeBtn = document.getElementById('account-required-close');
  const cancelBtn = document.getElementById('account-required-cancel');
  const gotoBtn = document.getElementById('account-required-goto');
  const ov = document.getElementById('account-required-overlay');
  if (closeBtn) closeBtn.addEventListener('click', hideAccountRequiredOverlay);
  if (cancelBtn) cancelBtn.addEventListener('click', hideAccountRequiredOverlay);
  if (ov) ov.addEventListener('click', (e) => { if (e.target === ov) hideAccountRequiredOverlay(); });
  if (gotoBtn) gotoBtn.addEventListener('click', () => { hideAccountRequiredOverlay(); if (origShowPage) origShowPage('account-page'); });
})();

let _updLastUpdate=0,_updPending=null;
function _applyUpdateProgress(downloaded,total){
  const pct = total ? Math.round((downloaded / total) * 100) : 0;
  const mb = (downloaded / 1048576).toFixed(1);
  const totalMb = total ? (total / 1048576).toFixed(0) : '?';
  document.getElementById('update-progress-bar').style.width = pct + '%';
  document.getElementById('update-progress-text').textContent = `${mb} MB / ${totalMb} MB (${pct}%)`;
}
ipcRenderer.on('update-download-progress', (_, { downloaded, total }) => {
  _updPending={downloaded,total};
  const now=Date.now();
  if(now-_updLastUpdate>=500){ _updLastUpdate=now; _applyUpdateProgress(downloaded,total); }
  else{ setTimeout(()=>{if(_updPending){_updLastUpdate=Date.now();_applyUpdateProgress(_updPending.downloaded,_updPending.total);_updPending=null;}},500-(now-_updLastUpdate)); }
});
ipcRenderer.on('update-install-start', () => {
  _applyUpdateProgress(1, 1);
  const txt = document.getElementById('update-progress-text');
  if (txt) { if (typeof UPDATE_WINDOW_MODE !== 'undefined' && UPDATE_WINDOW_MODE) txt.textContent = 'Crux Client wird aktualisiert...'; else txt.textContent = 'Download abgeschlossen (100%) — Crux Client wird aktualisiert. Der Fortschritt ist jetzt im Update-Fenster zu sehen.'; }
  const wait = document.getElementById('update-wait-text');
  if (wait) wait.style.display = 'block';
});

document.getElementById('check-update-btn').addEventListener('click', () => checkForUpdates(false));
if(DEV_BUILD){
  const cub=document.getElementById('check-update-btn');
  if(cub){ cub.disabled=true; cub.textContent='Updates disabled (dev build)'; cub.style.opacity=.5; cub.style.cursor='not-allowed'; }
}
ipcRenderer.on('update-log', (_, msg) => updateLog('[main] ' + msg));
</script>
<script>
/* â”€â”€ CUSTOM DROPDOWN: replaces every native <select> so it matches the theme â”€â”€ */
(function(){
  if(window.__cdropInit) return; window.__cdropInit=true;
  let openWrap=null;
  function closeAll(){ if(openWrap){ openWrap.classList.remove('open'); if(openWrap.__cdropMenu){ const m=openWrap.__cdropMenu; if(m.parentNode) m.parentNode.removeChild(m); } openWrap.__cdropMenu=null; openWrap=null; } }
  document.addEventListener('click',()=>closeAll());
  document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeAll(); });
  document.addEventListener('scroll',e=>{ const t=e.target; if(openWrap&&t&&t.classList&&t.classList.contains('cdrop-menu')) return; closeAll(); },true);

  function label(sel){
    const o=sel.selectedOptions&&sel.selectedOptions[0];
    return o?(o.textContent||o.value||' '):' ';
  }
  function syncTrigger(sel,trig){
    const t=label(sel).replace(/\s+/g,' ').trim()||'';
    const span=trig.querySelector('span');
    if(span) span.textContent=t;
  }
  function buildMenu(sel){
    const menu=document.createElement('div');
    menu.className='cdrop-menu';
    [...sel.options].forEach(o=>{
      const it=document.createElement('div');
      it.className='cdrop-opt'+(o.selected?' sel':'');
      if(o.disabled) it.classList.add('disabled');
      it.textContent=o.textContent||'\u00a0';
      it.addEventListener('mousedown',e=>{
        e.preventDefault();
        if(o.disabled) return;
        sel.value=o.value;
        sel.selectedIndex=o.index;
        sel.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
        closeAll();
      });
      menu.appendChild(it);
    });
    return menu;
  }
  function openMenu(sel,trig,wrap){
    closeAll();
    const menu=buildMenu(sel);
    document.body.appendChild(menu);
    wrap.__cdropMenu=menu;
    wrap.classList.add('open');
    openWrap=wrap;
    syncTrigger(sel,trig);
    positionMenu(wrap,menu);
  }
  function positionMenu(wrap,menu){
    const r=wrap.getBoundingClientRect();
    const vh=window.innerHeight, vw=window.innerWidth;
    menu.style.visibility='hidden';
    menu.style.display='block';
    menu.style.minWidth=Math.round(r.width)+'px';
    menu.style.top=''; menu.style.left=''; menu.style.right='auto';
    if(r.bottom + 282 > vh - 8 && r.top - 282 > 8){
      menu.style.top=Math.round(r.top - 6)+'px';
      menu.style.transform='translateY(-100%)';
    } else {
      menu.style.top=Math.round(r.bottom + 4)+'px';
      menu.style.transform='';
    }
    const ml=Math.min(r.left, vw - 8 - menu.offsetWidth);
    menu.style.left=Math.max(8,ml)+'px';
    menu.style.visibility='visible';
  }
function convert(sel){
  if(sel.__cdrop) return; sel.__cdrop=true;
  // state-select: reiner Zustandsspeicher (z. B. Profil auf der Startseite).
  // Wird NICHT in ein sichtbares Dropdown umgewandelt.
  if(sel.classList.contains('state-select')) return;
  sel.classList.add('cdrop-sel');
    const wrap=document.createElement('div');
    wrap.className='cdrop';
    const trig=document.createElement('button');
    trig.type='button';
    trig.className='cdrop-trigger';
    trig.innerHTML='<span></span>';
    wrap.appendChild(trig);

    const st=sel.getAttribute('style')||'';
    const pick=(p)=>{ const m=new RegExp('(?:^|[;\\s])'+p+'\\s*:\\s*([^;]+)').exec(st); return m?m[1].trim():null; };
    ['width','min-width','max-width','margin','margin-left','margin-right'].forEach(p=>{ const v=pick(p); if(v){ if(p.includes('-')) wrap.style[p]=v; else wrap.style[p]=v; } });
    const fs=pick('font-size'); if(fs) trig.style.fontSize=fs;
    const pad=pick('padding'); if(pad) trig.style.padding=pad;
    const tiny = sel.classList.contains('pack-ver-select')||sel.classList.contains('mod-ver-select')||sel.id==='log-instance-select'||sel.id==='stop-instance-select';
    if(tiny) wrap.classList.add('cdrop-tiny');
    if(pick('width')==='auto') wrap.style.width='auto';
    else if(tiny) wrap.style.width='auto';
    else if(!pick('width')) wrap.style.width='100%';

    const isHidden = sel.style.display==='none';
    sel.style.setProperty('position','absolute','important');
    sel.style.setProperty('inset','0','important');
    sel.style.setProperty('width','100%','important');
    sel.style.setProperty('height','100%','important');
    sel.style.setProperty('opacity','0','important');
    sel.style.setProperty('pointer-events','none','important');
    sel.style.setProperty('appearance','none','important');
    sel.style.setProperty('-webkit-appearance','none','important');
    sel.style.setProperty('border','0','important');
    sel.style.setProperty('background','transparent','important');
    sel.style.setProperty('color','transparent','important');
    sel.style.setProperty('margin','0','important');
    sel.style.setProperty('padding','0','important');
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    sel.__cdropWrap=wrap;

    if(isHidden) wrap.style.display='none';

    trig.addEventListener('click',e=>{
      e.stopPropagation();
      e.preventDefault();
      if(openWrap===wrap){ closeAll(); return; }
      openMenu(sel,trig,wrap);
    });
    trig.addEventListener('mousedown',e=>e.stopPropagation());

    sel.addEventListener('change',()=>syncTrigger(sel,trig));

    const rebuild=()=>{
      if(openWrap===wrap && wrap.__cdropMenu){
        positionMenu(wrap,wrap.__cdropMenu);
      }
      syncTrigger(sel,trig);
    };
    const mo=new MutationObserver(rebuild);
    mo.observe(sel,{childList:true,subtree:true,attributes:true,attributeFilter:['value']});

    const dispWatch=new MutationObserver(()=>{ wrap.style.display = sel.style.display==='none' ? 'none' : ''; });
    dispWatch.observe(sel,{attributes:true,attributeFilter:['style','class']});

    syncTrigger(sel,trig);
  }
  function scan(root){
    (root||document).querySelectorAll('select').forEach(convert);
  }
  const bodyMo=new MutationObserver(muts=>{
    for(const m of muts){
      for(const n of m.addedNodes){
        if(n.nodeType!==1) continue;
        if(n.matches&&n.matches('select')) convert(n);
        if(n.querySelectorAll) n.querySelectorAll('select').forEach(convert);
      }
    }
  });
  if(document.body) bodyMo.observe(document.body,{childList:true,subtree:true});
  scan(document);

  setInterval(()=>{
    document.querySelectorAll('select.cdrop-sel').forEach(sel=>{
      const wrap=sel.__cdropWrap;
      if(!wrap) return;
      const trig=wrap.querySelector('.cdrop-trigger');
      if(!trig) return;
      const s=trig.querySelector('span');
      if(!s) return;
      const want=label(sel).replace(/\s+/g,' ').trim();
      if(s.textContent!==want) s.textContent=want;
    });
  },400);
})();
