'use strict';

const {setTimeout: delay} = require('timers/promises');
const readCommand = '/usr/bin/buxton2ctl get memory memory/org.tizen.tv-viewer/mute_status 2>/dev/null; ' +
    '/usr/bin/buxton2ctl get system file/private/sound/volume/MasterMuteOn 2>/dev/null; true';

function decodeMute(text) {
    const physical = /^\[memory\] memory\/org\.tizen\.tv-viewer\/mute_status = Boolean: (True|False)\s*$/m.exec(text);
    const audio = /^\[system\] file\/private\/sound\/volume\/MasterMuteOn = Int32: ([01])\s*$/m.exec(text);
    if (physical?.[1] === 'True' || audio?.[1] === '1') return true;
    if (physical?.[1] === 'False' || audio?.[1] === '0') return false;
    return null;
}

function createMuteControl(execute, sendKey, onChange) {
    let pending, value = null;

    function read() {
        if (!pending) {
            pending = execute(readCommand, 3000).then(result => {
                const state = result && result.exit_code === 0 && !result.timed_out
                    ? decodeMute(String(result.stdout || '')) : null;
                if (state === null) throw new Error('TV mute state unavailable');
                if (value !== state) {
                    const previous = value;
                    value = state;
                    if (previous !== null) onChange(state);
                }
                return state;
            }).catch(error => {
                value = null;
                throw error;
            }).finally(() => { pending = null; });
        }
        return pending;
    }

    async function set(target, authorized) {
        if (await read() === target) return;
        if (!authorized()) throw new Error('Remote authorization ended');
        await sendKey('XF86AudioMute');
        for (let attempt = 0; attempt < 4 && authorized(); attempt++) {
            await delay(160);
            if (await read().catch(() => null) === target) return;
        }
        throw new Error('TV did not confirm the requested mute state');
    }

    return {read, set, value: () => value};
}

module.exports = {createMuteControl};
