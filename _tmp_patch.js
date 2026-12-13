const fs=require('fs');
let t=fs.readFileSync('index.html','utf8');
const old=`async function refreshAccountToken(acc){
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
    if (r && r.invalid) await handleInvalidAccount(acc, r.error);
    return null;
  } catch { return null; }
}`;
if(!t.includes(old)){ console.log('NOT FOUND'); process.exit(2); }
const neu=`async function refreshAccountToken(acc){
  if(!acc || !acc.accessToken) return acc;
  try {
    const r = await ipcRenderer.invoke('refresh-mc-token', acc);
    if (r && r.accessToken) {
      let changed = false;
      if (r.accessToken !== acc.accessToken) { acc.accessToken = r.accessToken; changed = true; }
      if (r.refreshToken && r.refreshToken !== acc.refreshToken) { acc.refreshToken = r.refreshToken; changed = true; }
      if (r.clientToken && r.clientToken !== acc.clientToken) { acc.clientToken = r.clientToken; changed = true; }
      if (typeof r.ownsJava === 'boolean' && r.ownsJava !== acc.ownsJava) { acc.ownsJava = r.ownsJava; changed = true; }
      if ((typeof r.ownsBedrock === 'boolean' || r.ownsBedrock === null) && r.ownsBedrock !== acc.ownsBedrock && r.ownsBedrock !== undefined) { acc.ownsBedrock = r.ownsBedrock; changed = true; }
      if (typeof r.javaProfile === 'boolean' && r.javaProfile !== acc.javaProfile) { acc.javaProfile = r.javaProfile; changed = true; }
      if (changed) ipcRenderer.send('save-accounts', accounts);
      return acc;
    }
    if (r && r.invalid) await handleInvalidAccount(acc, r.error);
    return null;
  } catch { return null; }
}`;
fs.writeFileSync('index.html', t.replace(old,neu));
console.log('ok');
