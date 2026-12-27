// Remembers the last requests that each account's chats sent to an AI. A message that a character writes first then
// starts from the very request that made the last reply: the same preset, lorebooks, author's note, format and model.
// SillyTavern's page and other apps all send their requests through these two routes.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, safeHandle, writeJson } from './lib.js';

const KEEP = 12;
const known = new Map(); // handle -> [{ time, kind, body }], the newest first
let folder = '';
let wanted = () => false;

const file = handle => path.join(folder, `${safeHandle(handle)}.json`);

export function requestsOf(handle) {
    if (!known.has(handle)) {
        let saved = [];
        try {
            saved = readJson(file(handle), []);
        } catch { /* only a memory, so a damaged file doesn't matter */ }
        known.set(handle, saved);
    }
    return known.get(handle);
}

/** Pictures and sounds are left out. They are large, and the text says what matters. */
function plain(body) {
    const copy = structuredClone(body);
    if (Array.isArray(copy.messages)) {
        for (const m of copy.messages) if (Array.isArray(m.content)) m.content = m.content.filter(p => p.type === 'text').map(p => p.text).join('\n');
    }
    return copy;
}

function remember(kind, request) {
    const body = request.body;
    if (request.method !== 'POST' || request.path !== '/generate' || !body || !request.user?.profile || request.user.byCharacterMessages) return;
    if (kind === 'chat' ? !Array.isArray(body.messages) || !['normal', 'swipe', 'regenerate', undefined].includes(body.type) : typeof body.prompt !== 'string') return;
    const handle = request.user.profile.handle;
    const list = [{ time: Date.now(), kind, body: plain(body) }, ...requestsOf(handle)].slice(0, KEEP);
    known.set(handle, list);
    if (!wanted(handle)) return;
    // The settings have the password of a proxy, so it isn't written down a second time.
    writeJson(file(handle), list.map(r => ({ ...r, body: { ...r.body, proxy_password: undefined } })));
}

/** Puts a listener in front of one of SillyTavern's routers. It only looks and passes every request on. */
function listen(router, kind) {
    router.use((request, _, next) => {
        try {
            remember(kind, request);
        } catch (error) {
            console.error('[Character Messages] A request could not be remembered', error);
        }
        next();
    });
    router.stack.unshift(router.stack.pop());
}

export function startListening(chatRouter, textRouter, where, isWanted) {
    folder = where;
    wanted = isWanted;
    fs.mkdirSync(folder, { recursive: true });
    listen(chatRouter, 'chat');
    listen(textRouter, 'text');
}
