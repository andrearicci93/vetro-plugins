'use strict';
// node helpers/notification-center/pack.cjs
// 1. compiles src/*.cs (the commented sources) with the dotnet SDK 3.1;
// 2. copies the sources WITHOUT comments to plugins/notification-center/overlay/ (the package is size limited; the dll is the same);
// 3. writes plugins/notification-center/overlay/ncoverlay.dll.b64 (gzip, then base64).
const fs = require('fs'), path = require('path'), zlib = require('zlib'), cp = require('child_process');
const here = __dirname;
const shipped = path.join(here, '..', '..', 'plugins', 'notification-center', 'overlay');

// Drops whole-line comments, trailing // comments (only where no quote comes before them on the line) and blank lines.
function strip(text) {
    const kept = [];
    text.split('\n').forEach(function (line) {
        let l = line.replace(/\r$/, '');
        if (/^\s*\/\//.test(l)) return;
        let i = l.indexOf('//');
        while (i > 0) {
            const before = l.slice(0, i);
            if (/\s$/.test(before) && (before.split('"').length - 1) % 2 === 0) { l = before.replace(/\s+$/, ''); break; }
            i = l.indexOf('//', i + 2);
        }
        if (!/^\s*$/.test(l)) kept.push(l);
    });
    return kept.join('\n') + '\n';
}

cp.execFileSync('dotnet', ['build', here, '-c', 'Release', '-nologo', '-v', 'q'], { stdio: 'inherit' });
fs.readdirSync(path.join(here, 'src')).filter(function (f) { return /\.cs$/.test(f); }).forEach(function (f) {
    fs.writeFileSync(path.join(shipped, f), strip(fs.readFileSync(path.join(here, 'src', f), 'utf8')));
});
const dll = fs.readFileSync(path.join(here, 'bin', 'Release', 'netcoreapp3.1', 'ncoverlay.dll'));
const out = path.join(shipped, 'ncoverlay.dll.b64');
fs.writeFileSync(out, zlib.gzipSync(dll, { level: 9 }).toString('base64'));
console.log(out + ' ' + fs.statSync(out).size + ' bytes (dll ' + dll.length + ')');
