'use strict';
// node helpers/channel-brightness/pack.cjs [--check]
// Builds the bar with the SDK pinned in global.json, runs its self-test and writes the packed program into the Shard, with its SHA-256 in
// bar.js and README.md. With --check nothing is written: it fails unless the Shard and its bundle in dist/ carry what the source builds to.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), cp = require('child_process'), crypto = require('crypto');
const root = path.join(__dirname, '../..'), plugin = path.join(root, 'plugins/channel-brightness'), check = process.argv.includes('--check');
const read = name => fs.readFileSync(path.join(plugin, name), 'utf8');
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const unpack = text => sha256(zlib.gunzipSync(Buffer.from(text.trim(), 'base64')));

for (const d of ['bin', 'obj']) fs.rmSync(path.join(__dirname, d), { recursive: true, force: true });
cp.execFileSync('dotnet', ['build', 'brightness-bar.csproj', '-c', 'Release', '-nologo', '-v', 'q', '-p:UseSharedCompilation=false'], { cwd: __dirname, stdio: 'inherit' });
const file = path.join(__dirname, 'bin/Release/netcoreapp3.1/brightness-bar.dll'), dll = fs.readFileSync(file), sha = sha256(dll);
cp.execFileSync('dotnet', [file, '--self-test'], { cwd: __dirname, stdio: 'inherit', env: { ...process.env, DOTNET_ROLL_FORWARD: 'Major' } });
console.log('rebuilt ' + sha);
if (check) {
    const manifest = JSON.parse(read('manifest.json'));
    const bundle = JSON.parse(fs.readFileSync(path.join(root, 'dist', manifest.id + '-' + manifest.version + '.vplugin'), 'utf8'));
    const found = { 'the Shard': unpack(read('brightness-bar.dll.gz.b64')), 'the bundle': unpack(bundle.files['brightness-bar.dll.gz.b64']),
        'bar.js': (/var SHA256 = '([0-9a-f]{64})'/.exec(read('bar.js')) || [])[1], 'README.md': (/SHA-256: `([0-9a-f]{64})`/.exec(read('README.md')) || [])[1] };
    for (const [where, value] of Object.entries(found)) if (value !== sha) { console.error(where + ' has ' + value + ', not what the source builds to'); process.exitCode = 1; }
    if (!process.exitCode) console.log('PASS the Shard, its bundle, bar.js and README.md match the source');
} else {
    fs.writeFileSync(path.join(plugin, 'brightness-bar.dll.gz.b64'), zlib.gzipSync(dll, { level: 9 }).toString('base64') + '\n');
    fs.writeFileSync(path.join(plugin, 'bar.js'), read('bar.js').replace(/(var SHA256 = ')[0-9a-f]*(')/, '$1' + sha + '$2'));
    fs.writeFileSync(path.join(plugin, 'README.md'), read('README.md').replace(/(SHA-256: `)[0-9a-f]*(`)/, '$1' + sha + '$2'));
}
