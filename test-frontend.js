const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)]
  .filter(match => !/\\bsrc\\s*=/.test(match[1]))
  .map(match => match[2])
  .filter(source => source.trim());

if (!scripts.length) throw new Error('No inline frontend scripts found.');
scripts.forEach((source, index) => new vm.Script(source, { filename: 'index.html:inline-script-' + (index + 1) }));
console.log('Frontend inline JavaScript syntax OK (' + scripts.length + ' scripts).');
