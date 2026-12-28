#!/usr/bin/env node
'use strict';
// Rebuild the embedded OpenPlayer payload of the xtream Shard from its readable source; no TV is used.
const fs = require('fs'), path = require('path'), cp = require('child_process'), zlib = require('zlib'), crypto = require('crypto');
const root = path.join(__dirname, '..');
const project = path.join(root, 'helpers/xtream');
const plugin = path.join(root, 'plugins/xtream');
const payload = 'OpenPlayer.dll.gz.b64';
const check = process.argv.includes('--check');
const sdk = JSON.parse(fs.readFileSync(path.join(project, 'global.json'), 'utf8')).sdk.version;
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
function verifyPayload(rebuilt, encoded) {
    const rebuiltSha256 = sha256(rebuilt);
    const embeddedSha256 = sha256(zlib.gunzipSync(Buffer.from(encoded.trim(), 'base64')));
    if (rebuiltSha256 !== embeddedSha256) throw Error('Helper DLL SHA-256 mismatch: rebuilt ' + rebuiltSha256 + ', embedded ' + embeddedSha256);
    return {rebuiltSha256, embeddedSha256};
}
function run(args) {
    const result = cp.spawnSync('dotnet', args, {cwd: project, stdio: 'inherit'});
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error('dotnet ' + args[0] + ' failed');
}
function main() { try {
    const version = cp.spawnSync('dotnet', ['--version'], {cwd: project, encoding: 'utf8'});
    if (version.error || version.status !== 0 || version.stdout.trim() !== sdk) throw Error('Build requires exact .NET SDK ' + sdk);
    console.log('Xtream helper .NET SDK: ' + sdk);
    run(['build', 'OpenPlayer.csproj', '-c', 'Release', '--nologo', '-p:UseSharedCompilation=false']);
    const dll = fs.readFileSync(path.join(project, 'bin/Release/netcoreapp3.1/OpenPlayer.dll'));
    const target = path.join(plugin, payload);
    if (check) {
        if (!fs.existsSync(target)) throw Error(payload + ' is missing; run node scripts/build-xtream-helper.cjs');
        const hashes = verifyPayload(dll, fs.readFileSync(target, 'utf8'));
        console.log('Rebuilt DLL SHA-256: ' + hashes.rebuiltSha256);
        console.log('Embedded DLL SHA-256: ' + hashes.embeddedSha256);
        const manifest = JSON.parse(fs.readFileSync(path.join(plugin, 'manifest.json'), 'utf8'));
        const bundle = JSON.parse(fs.readFileSync(path.join(root, 'dist', manifest.id + '-' + manifest.version + '.vplugin'), 'utf8'));
        console.log('Committed .vplugin DLL SHA-256: ' + verifyPayload(dll, bundle.files[payload]).embeddedSha256);
        const readme = fs.readFileSync(path.join(plugin, 'README.md'), 'utf8');
        if (readme.indexOf(hashes.rebuiltSha256) < 0) throw Error('README.md does not state the DLL SHA-256 ' + hashes.rebuiltSha256);
    } else fs.writeFileSync(target, zlib.gzipSync(dll, {level: 9}).toString('base64') + '\n');
    console.log(check ? 'Xtream helper payload matches its source' : 'Rebuilt Xtream helper payload (' + sha256(dll) + ')');
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
} }
module.exports = {verifyPayload};
if (require.main === module) main();
