// Kopiert die gebaute Rust-Binary (crux-core) nach bin/.
// Danach liegt in bin/ NUR die Binary fuer das aktuelle Ziel — so kommt nur
// die passende Datei ins Paket.
//
// Aufruf:  node scripts/copy-rust.js [--target <rust-triple>]
//          npm run build-rust
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// --target <triple> (z. B. x86_64-unknown-linux-gnu) oder Plattform erkennen
const argv = process.argv.slice(2);
const ti = argv.indexOf('--target');
const target = ti >= 0 ? (argv[ti + 1] || '') : '';

function targetOs(triple) {
  if (triple.includes('windows')) return 'win32';
  if (triple.includes('darwin')) return 'darwin';
  if (triple.includes('linux')) return 'linux';
  return process.platform;
}

const os = target ? targetOs(target) : process.platform;
const exe = os === 'win32' ? 'crux-core.exe' : 'crux-core';

const releaseDir = target
  ? path.join(root, 'rust', 'crux-core', 'target', target, 'release')
  : path.join(root, 'rust', 'crux-core', 'target', 'release');
const src = path.join(releaseDir, exe);
const destDir = path.join(root, 'bin');
const dest = path.join(destDir, exe);

if (!fs.existsSync(src)) {
  console.error('Nicht gefunden: ' + src + ' — erst "cargo build --release" laufen lassen.');
  process.exit(1);
}
fs.mkdirSync(destDir, { recursive: true });

// Alte Binaries anderer Ziele entfernen, damit nur eine ins Paket kommt.
for (const other of ['crux-core', 'crux-core.exe']) {
  const p = path.join(destDir, other);
  if (p !== dest && fs.existsSync(p)) {
    fs.rmSync(p, { force: true });
    console.log('Entfernt (anderes Ziel): ' + p);
  }
}

fs.copyFileSync(src, dest);
if (os !== 'win32') fs.chmodSync(dest, 0o755);
console.log('Kopiert: ' + dest + (target ? ' (' + target + ')' : ''));
