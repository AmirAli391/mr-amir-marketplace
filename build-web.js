const fs = require('node:fs');
const path = require('node:path');

const apiBase = String(process.env.API_BASE_URL || '').trim().replace(/\/+$/, '');
let parsed;
try { parsed = new URL(apiBase); } catch { throw new Error('Set API_BASE_URL to the public HTTPS address of the deployed Mr.Amir API.'); }
if (parsed.protocol !== 'https:') {
  throw new Error('API_BASE_URL must use HTTPS.');
}
const root = __dirname;
const out = path.join(root, 'www');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const file of ['index.html', 'manifest.webmanifest', 'sw.js']) {
  fs.copyFileSync(path.join(root, file), path.join(out, file));
}
fs.cpSync(path.join(root, 'icons'), path.join(out, 'icons'), { recursive: true });
fs.writeFileSync(path.join(out, 'config.js'),
  'window.MRAMIR_API_BASE = ' + JSON.stringify(apiBase) + ';\n',
  { mode: 0o644 }
);
console.log('Web assets prepared in www for API:', apiBase);
