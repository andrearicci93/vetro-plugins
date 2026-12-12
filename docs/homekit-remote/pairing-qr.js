'use strict';

const {timingSafeEqual} = require('crypto');
const {encode} = require('uqr');

function makeQr(info) {
    const pin = Number(info.pincode.replace(/-/g, ''));
    const payload = pin + 2 ** 28 + info.category * 2 ** 31;
    const uri = 'X-HM://' + payload.toString(36).toUpperCase().padStart(9, '0') + info.setupID;
    const {data, size} = encode(uri, {ecc: 'M', border: 4});
    let modules = '';
    for (const [row, columns] of data.entries()) {
        for (const [column, dark] of columns.entries()) {
            if (dark) modules += '<rect x="' + column + '" y="' + row + '" width="1" height="1"/>';
        }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size +
        '" width="300" height="300" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/>' +
        '<g fill="black">' + modules + '</g></svg>';
}

function serveQr(req, res, secret, getUnpairedInfo) {
    const expected = Buffer.from(secret);
    const provided = Buffer.alloc(expected.length);
    let length = 0;
    function reply(code, contentType, body) {
        res.writeHead(code, {'Content-Type': contentType, 'Cache-Control': 'no-store'});
        res.end(body);
    }
    req.on('data', chunk => {
        if (length + chunk.length <= provided.length) Buffer.from(chunk).copy(provided, length);
        length = Math.min(provided.length + 1, length + chunk.length);
    });
    req.on('end', () => {
        if (length !== expected.length || !timingSafeEqual(provided, expected)) {
            return reply(403, 'text/plain', 'Enter the QR unlock key from the private setup file.');
        }
        const info = getUnpairedInfo();
        if (!info) return reply(409, 'text/plain', 'QR setup is only available while the Shard is ready and unpaired.');
        return reply(200, 'image/svg+xml', makeQr(info));
    });
}

const page = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<style>body{font:16px system-ui,sans-serif;margin:16px;max-width:40rem}
input,button{font:inherit;padding:.5em}img{display:block;max-width:100%;height:auto}img[hidden]{display:none}</style>
<h2>HomeKit Remote</h2><p id="state" role="status">Checking accessory state…</p>
<section id="setup" hidden>
<p>Paste the QR unlock key from the private setup file. On your iPhone, open Apple Home → Add Accessory and scan the code on this screen.</p>
<label for="unlock">QR unlock key</label><br>
<input id="unlock" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
<button type="button" id="show">Show pairing QR</button>
<p id="message" role="status"></p><img id="qr" alt="HomeKit pairing QR code" hidden>
</section>
<script>
const setup = document.getElementById('setup');
const state = document.getElementById('state');
const image = document.getElementById('qr');
const input = document.getElementById('unlock');
const message = document.getElementById('message');
const show = document.getElementById('show');
let imageUrl;
function hideQr() {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
    image.removeAttribute('src');
    image.hidden = true;
}
async function refresh() {
    try {
        const response = await fetch('status', {cache:'no-store'});
        if (!response.ok) throw new Error();
        const status = await response.json();
        const ready = status.state === 'advertising' && !status.paired;
        setup.hidden = !ready;
        if (!ready) hideQr();
        state.textContent = status.paired ? 'Paired with Apple Home.' : ready ?
            status.name + ' is ready to pair.' : status.error || 'Waiting for discovery to start…';
    } catch {
        setup.hidden = true;
        hideQr();
        state.textContent = 'Status unavailable. Reopen the Shard tab to try again.';
    }
}
show.onclick = async function () {
    hideQr();
    show.disabled = true;
    const key = input.value.trim();
    input.value = '';
    try {
        const response = await fetch('qr', {method:'POST', body:key, cache:'no-store'});
        if (!response.ok) throw new Error(await response.text());
        const graphic = await response.blob();
        if (setup.hidden) return;
        imageUrl = URL.createObjectURL(graphic);
        image.src = imageUrl;
        image.hidden = false;
        message.textContent = 'Ready to scan.';
    } catch (error) {
        message.textContent = error.message;
    } finally {
        show.disabled = false;
    }
};
input.onkeydown = event => { if (event.key === 'Enter') show.click(); };
refresh();
setInterval(refresh, 4000);
</script></html>`;

module.exports = {page, serveQr};
