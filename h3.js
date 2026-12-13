process.env.APPDATA = 'C:\\Temp\\opencode\\cruxappdata3';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const outDir = __dirname;
const log = (s) => { try { fs.appendFileSync(path.join(outDir, 'h3-console.log'), s + '\n'); } catch {} };

app.on('browser-window-created', (e, win) => {
  win.webContents.on('console-message', (...args) => {
    let details = args[1];
    if (details && typeof details === 'object') log(`[console:${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`);
    else log(`[console] ${args.slice(1).join(' | ')}`);
  });
  win.webContents.on('did-finish-load', async () => {
    try {
      await new Promise(r => setTimeout(r, 3000));
      const dump = await win.webContents.executeJavaScript(`(() => {
        try {
          const installed = window.installedMods || [];
          const names = [];
          for (let i=0;i<installed.length;i++) names.push(installed[i].name || '?');
          const list = document.getElementById('mod-list');
          const items = list ? list.querySelectorAll('.mod-item') : [];
          const empty = document.getElementById('mod-list-empty');
          const page = document.getElementById('mods-page');
          const el = document.getElementById('mod-list');
          const c = el ? getComputedStyle(el) : null;
          const s = JSON.stringify({
            installedModsLen: installed.length,
            installedNames: names.join(', '),
            modFilter: String(window.modFilter),
            itemsLen: items.length,
            listDisplay: c ? c.display : null,
            emptyDisplay: empty ? empty.style.display : null,
            emptyText: empty ? empty.textContent : null,
            pageDisplay: page ? page.style.display : null,
            pageClass: page ? page.className : null,
            activePage: [...document.querySelectorAll('.page')].filter(p=>p.classList.contains('active')).map(p=>p.id)
          });
          return s;
        } catch (e) { return 'ERR ' + String(e); }
      })`);
      fs.writeFileSync(path.join(outDir, 'h3-result.json'), dump);
      setTimeout(() => app.quit(), 800);
    } catch (err) {
      log('OUTER ERROR ' + (err && err.stack || err));
      app.quit();
    }
  });
});

require('./main.js');
setTimeout(() => { log('TIMEOUT quit'); app.quit(); }, 25000);
