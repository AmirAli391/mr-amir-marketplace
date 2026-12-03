const fs = require('node:fs');
const path = require('node:path');

const apiBase = String(process.env.API_BASE_URL || '').trim().replace(/\\/+$/, '');
if (!apiBase || !/^https:\\/\\//i.test(apiBase)) {
  throw new Error('Set API_BASE_URL to the public HTTPS address of the deployed Mr.Amir API before building the Android app.');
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
  'window.MRAMIR_API_BASE = ' + JSON.stringify(apiBase) + ';\\n',
  { mode: 0o644 }
);
console.log('Web assets prepared in www for API:', apiBase);
