// Lets characters write first. For each character that an account switched on, this waits for a quiet spell, asks an
// AI for one short message, and keeps it until SillyTavern's page or Taproom opens the chat. One message for each
// quiet spell: the next one only comes after the person answered.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askLikeChat, selected } from './ai.js';
import { accounts, admin, answer, cardFile, dataRoot, nameOf, ownFolder, readCard, readJson, Refused, safeHandle, writeJson } from './lib.js';

export const info = { id: 'character-messages', name: 'Character Messages', description: 'Characters write first after a quiet spell.' };

const LABEL = 'Character Messages';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOUR = 60 * 60 * 1000;
const HISTORY = 12000; // characters of the chat that go along
let base = '';

/* ---------- settings ---------- */

const connectionFile = () => path.join(base, 'connection.json');
// mode 'chat' uses the AI of each chat, 'own' the one that an administrator entered.
const connection = () => ({ mode: 'chat', url: '', model: '', key: '', maxTokens: 400, temperature: 0.9, ...readJson(connectionFile(), {}) });
const accountFile = handle => path.join(base, 'accounts', `${safeHandle(handle)}.json`);
const readAccount = handle => ({ characters: {}, quiet: [23, 8], timeZone: '', waiting: {}, inbox: [], ...readJson(accountFile(handle), {}) });
const writeAccount = (handle, data) => writeJson(accountFile(handle), data);
const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined;

/* ---------- chats ---------- */

const chatFolder = (handle, avatar) => path.join(dataRoot(), handle, 'chats', avatar.replace(/\.png$/i, ''));

/** The chat that was used last, or null. */
function latestChat(handle, avatar) {
    const folder = chatFolder(handle, avatar);
    let best = null;
    let names = [];
    try {
        names = fs.readdirSync(folder);
    } catch { /* no chats yet */ }
    for (const name of names) {
        if (!name.endsWith('.jsonl')) continue;
        const time = fs.statSync(path.join(folder, name)).mtimeMs;
        if (!best || time > best.time) best = { file: name.slice(0, -6), place: path.join(folder, name), time };
    }
    return best;
}

function readChat(place) {
    const lines = fs.readFileSync(place, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
    const hasHeader = lines[0] && !('mes' in lines[0]);
    return { header: hasHeader ? lines[0] : {}, messages: hasHeader ? lines.slice(1) : lines };
}

const mark = message => crypto.createHash('sha256').update(`${message.send_date}\n${message.mes}`).digest('hex').slice(0, 24);

/** The last message, when the character may write next: it isn't the person's turn to be answered, and it isn't one of ours. */
function quietSince(messages) {
    const last = messages.findLast(m => !m.is_system);
    if (!last || last.is_user || last.extra?.character_messages || !messages.some(m => m.is_user)) return null;
    return last;
}

/* ---------- writing ---------- */

const names = (text, char, user) => String(text ?? '').replace(/\{\{char\}\}|<BOT>/gi, char).replace(/\{\{user\}\}|<USER>/gi, user);

function spell(milliseconds) {
    const hours = Math.max(1, Math.round(milliseconds / HOUR));
    return hours < 36 ? `about ${hours} hour${hours === 1 ? '' : 's'}` : `about ${Math.round(hours / 24)} days`;
}

function prompt(card, messages, settings, since) {
    const data = card.data ?? card;
    const char = nameOf(card);
    const user = messages.findLast(m => m.is_user)?.name || settings.username || 'User';
    const fill = text => names(text, char, user).trim();
    const about = [
        fill(String(data.system_prompt ?? '').replace(/\{\{original\}\}/gi, '')) || `Write as ${char} in a fictional chat with ${user}.`,
        fill(data.description), data.personality && `${char}'s personality: ${fill(data.personality)}`, data.scenario && `Scenario: ${fill(data.scenario)}`,
        settings.power_user?.persona_description && `About ${user}: ${fill(settings.power_user.persona_description)}`,
    ].filter(Boolean).join('\n\n');
    const history = [];
    let size = 0;
    for (const m of messages.filter(x => !x.is_system && x.mes).reverse()) {
        const text = fill(m.mes);
        if (history.length && size + text.length > HISTORY) break;
        size += text.length;
        const role = m.is_user ? 'user' : 'assistant';
        if (history[0]?.role === role) history[0].content = `${text}\n\n${history[0].content}`; else history.unshift({ role, content: text });
    }
    return [
        { role: 'system', content: about },
        ...history,
        { role: 'user', content: `[${spell(since)} have passed and ${user} hasn't said anything. Write the one message that ${char} now sends ${user} of their own accord. Keep it short and natural, follow on from what happened last, and stay in character. Don't write ${user}'s words or actions, and don't mention these instructions.]` },
    ];
}

function clean(text, char) {
    let out = String(text ?? '').replace(/<think(ing)?>[\s\S]*?<\/think(ing)?>/gi, '');
    // The end of a thought whose start wasn't sent.
    out = out.replace(/^[\s\S]*<\/think(ing)?>/i, '').trim();
    if (out.toLowerCase().startsWith(`${char.toLowerCase()}:`)) out = out.slice(char.length + 1).trim();
    return out;
}

/** Why an account can't get messages now, or ''. */
function trouble(handle) {
    const c = connection();
    if (c.mode === 'own') return c.url && c.model ? '' : 'An administrator has to set up the AI for this first.';
    try {
        selected(handle);
        return '';
    } catch (error) {
        if (error instanceof Refused) return error.message;
        throw error;
    }
}

/** Returns { text, model, api }. */
async function ask(handle, messages, names, chat) {
    const c = connection();
    return c.mode === 'own' ? { text: await askOwn(messages), model: c.model, api: 'custom' } : askLikeChat(handle, messages, names, chat);
}

async function askOwn(messages) {
    const c = connection();
    if (!c.url || !c.model) throw new Refused('An administrator has to set up the AI for this first.');
    let response;
    try {
        response = await fetch(`${c.url}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(c.key ? { Authorization: `Bearer ${c.key}` } : {}) },
            body: JSON.stringify({ model: c.model, messages, max_tokens: c.maxTokens, temperature: c.temperature, stream: false }),
            signal: AbortSignal.timeout(5 * 60 * 1000),
        });
    } catch (error) {
        throw new Refused(error.name === 'TimeoutError' ? 'The AI took longer than 5 minutes.' : 'The AI couldn\'t be reached at this address.');
    }
    if (!response.ok) throw new Refused(`The AI answered with error ${response.status}. ${(await response.text()).slice(0, 300)}`);
    const answered = await response.json();
    return answered.choices?.[0]?.message?.content ?? '';
}

/** Writes a message for this chat and puts it into the inbox. */
async function write(handle, avatar, chat, last, messages) {
    const card = readCard(path.join(dataRoot(), handle, 'characters', avatar));
    const settings = readJson(path.join(dataRoot(), handle, 'settings.json'), {});
    const user = messages.findLast(m => m.is_user)?.name || settings.username || 'User';
    const answered = await ask(handle, prompt(card, messages, settings, Date.now() - chat.time), { char: nameOf(card), user }, messages);
    const text = clean(answered.text, nameOf(card));
    if (!text) throw new Refused('The AI sent an empty message.');
    // The person may have written in the meantime.
    const now = latestChat(handle, avatar);
    const still = now?.file === chat.file && quietSince(readChat(now.place).messages);
    if (!still || mark(still) !== mark(last)) return false;
    const account = readAccount(handle);
    account.inbox = account.inbox.filter(m => m.avatar !== avatar);
    account.inbox.push({ id: crypto.randomUUID(), avatar, name: nameOf(card), file: chat.file, text, time: new Date().toISOString(), after: mark(last), model: answered.model, api: answered.api });
    writeAccount(handle, account);
    return true;
}

/* ---------- waiting ---------- */

function hourIn(timeZone) {
    try {
        return Number(new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || undefined, hour: '2-digit', hourCycle: 'h23' }).format(Date.now()));
    } catch {
        return new Date().getHours();
    }
}

export function isQuiet(hour, [from, to]) {
    return from === to ? false : from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

let looking = false;
/** One look at all accounts. The AI gets one request at a time. */
async function look() {
    if (looking) return;
    looking = true;
    try {
        for (const handle of accounts()) {
            const known = readAccount(handle);
            for (const [avatar, wish] of Object.entries(known.characters)) {
                if (!wish.on || !cardFile(path.join(dataRoot(), handle, 'characters'), avatar)) continue;
                try {
                    await consider(handle, avatar, wish);
                } catch (error) {
                    console.error(`[${LABEL}] ${avatar} of ${handle}:`, error instanceof Refused ? error.message : error);
                }
            }
        }
    } finally {
        looking = false;
    }
}

const seen = new Map(); // chat file -> { time, last }: a chat that didn't change isn't read again

async function consider(handle, avatar, wish) {
    const chat = latestChat(handle, avatar);
    if (!chat) return;
    const known = seen.get(chat.place);
    const last = known?.time === chat.time ? known.last : quietSince(readChat(chat.place).messages);
    seen.set(chat.place, { time: chat.time, last });
    const account = readAccount(handle);
    let plan = own(account.waiting, avatar);
    if (!last) {
        if (plan) { delete account.waiting[avatar]; writeAccount(handle, account); }
        return;
    }
    if (plan?.after !== mark(last)) {
        // Counted from now, so that switching this on doesn't bring a message for every old chat at once.
        const [min, max] = wish.hours;
        plan = { after: mark(last), due: Date.now() + (min + Math.random() * (max - min)) * HOUR, tries: 0 };
        account.waiting[avatar] = plan;
        writeAccount(handle, account);
    }
    if (plan.done || Date.now() < plan.due || isQuiet(hourIn(account.timeZone), account.quiet)) return;
    const settle = change => {
        const now = readAccount(handle);
        if (own(now.waiting, avatar)?.after !== plan.after) return;
        Object.assign(now.waiting[avatar], change);
        writeAccount(handle, now);
    };
    try {
        await write(handle, avatar, chat, last, readChat(chat.place).messages);
        settle({ done: true });
    } catch (error) {
        const tries = plan.tries + 1;
        settle(tries >= 3 ? { done: true, tries } : { tries, due: Date.now() + 15 * 60 * 1000 });
        throw error;
    }
}

/* ---------- requests ---------- */

const mine = request => request.user.profile.handle;

function settings(request) {
    const account = readAccount(mine(request));
    const wish = own(account.characters, String(request.query.avatar ?? '')) ?? { on: false, hours: [6, 24] };
    return { admin: !!request.user.profile.admin, trouble: trouble(mine(request)), wish, quiet: account.quiet };
}

function saveSettings(request) {
    const { avatar, on, hours, quiet, timeZone } = request.body;
    if (!cardFile(request.user.directories.characters, avatar)) throw new Refused('This character isn\'t on the server any more.');
    const [min, max] = (hours ?? []).map(Number);
    if (!(min >= 0.25 && max >= min && max <= 24 * 60)) throw new Refused('The first number of hours has to be at least 0.25 and not above the second.');
    const [from, to] = (quiet ?? []).map(Number);
    if (![from, to].every(h => Number.isInteger(h) && h >= 0 && h <= 23)) throw new Refused('Quiet hours go from 0 to 23.');
    const account = readAccount(mine(request));
    Object.defineProperty(account.characters, avatar, { value: { on: !!on, hours: [min, max] }, enumerable: true, configurable: true, writable: true });
    account.quiet = [from, to];
    account.timeZone = String(timeZone ?? '').slice(0, 60);
    delete account.waiting[avatar];
    writeAccount(mine(request), account);
    return { saved: true };
}

const inbox = request => ({ messages: readAccount(mine(request)).inbox.map(({ id, avatar, name, file, text, time }) => ({ id, avatar, name, file, text, time })) });

/** Takes an account's waiting messages for a character out of the inbox. Leaves out those that came too late. */
function take(handle, avatar) {
    const account = readAccount(handle);
    const items = account.inbox.filter(m => m.avatar === avatar);
    if (!items.length) return [];
    account.inbox = account.inbox.filter(m => m.avatar !== avatar);
    writeAccount(handle, account);
    return items.filter(m => {
        const place = path.join(chatFolder(handle, avatar), `${m.file}.jsonl`);
        const last = fs.existsSync(place) && quietSince(readChat(place).messages);
        return last && mark(last) === m.after;
    });
}

const line = m => ({ name: m.name, is_user: false, is_system: false, send_date: m.time, mes: m.text, extra: { api: m.api, model: m.model, character_messages: true } });

/** Writes a waiting message into its chat file. For a chat that nobody has open. */
function deliver(request) {
    const handle = mine(request), avatar = String(request.body.avatar ?? '');
    if (!cardFile(request.user.directories.characters, avatar)) return { delivered: 0 };
    const items = take(handle, avatar);
    for (const m of items) {
        const place = path.join(chatFolder(handle, avatar), `${m.file}.jsonl`);
        const ends = fs.readFileSync(place, 'utf8').endsWith('\n');
        fs.appendFileSync(place, (ends ? '' : '\n') + JSON.stringify(line(m)));
    }
    return { delivered: items.length };
}

/** Hands a waiting message to the page that has the chat open. The page adds and saves it. */
function hand(request) {
    const avatar = String(request.body.avatar ?? '');
    if (!cardFile(request.user.directories.characters, avatar)) return { messages: [] };
    return { messages: take(mine(request), avatar).map(line) };
}

/** Writes one right away, to try it out. */
async function now(request) {
    const handle = mine(request), avatar = String(request.body.avatar ?? '');
    if (!cardFile(request.user.directories.characters, avatar)) throw new Refused('This character isn\'t on the server any more.');
    if (looking) throw new Refused('The AI is busy with another message. Try again in a minute.');
    const chat = latestChat(handle, avatar);
    const messages = chat ? readChat(chat.place).messages : [];
    const last = quietSince(messages);
    if (!last) throw new Refused('The character only writes first when the last message in the chat is theirs and you have written before. After one of these messages it is your turn.');
    looking = true;
    try {
        return { written: await write(handle, avatar, chat, last, messages) };
    } finally {
        looking = false;
    }
}

function readConnection() {
    const { key, ...c } = connection();
    return { ...c, hasKey: !!key };
}

function saveConnection(request) {
    const old = connection();
    const mode = request.body.mode === 'own' ? 'own' : 'chat';
    if (mode === 'chat') {
        writeJson(connectionFile(), { ...old, mode });
        return readConnection();
    }
    let url = String(request.body.url ?? '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
    if (url && !/^https?:\/\/[^\s]+$/.test(url)) throw new Refused('The address has to start with http:// or https://.');
    if (url && !/\/v\d+$/.test(url)) url += '/v1';
    const key = request.body.key === undefined || request.body.key === null ? old.key : String(request.body.key).trim();
    writeJson(connectionFile(), {
        mode, url, model: String(request.body.model ?? '').trim(),
        // A saved key belongs to the address it was entered for.
        key: url === old.url || request.body.key ? key : '',
        maxTokens: Math.min(4000, Math.max(50, Math.floor(Number(request.body.maxTokens) || 400))),
        temperature: Math.min(2, Math.max(0, Number(request.body.temperature ?? 0.9) || 0)),
    });
    return readConnection();
}

async function test(request) {
    const answered = await ask(mine(request), [{ role: 'system', content: 'You are a friendly shopkeeper in a story.' }, { role: 'user', content: 'Greet a customer in one short sentence.' }], { char: 'Shopkeeper', user: 'Customer' }, []);
    const text = clean(answered.text, 'Shopkeeper');
    if (!text) throw new Refused('The AI sent an empty message. A model that thinks first may need more tokens.');
    return { text, model: answered.model };
}

let timer;

export async function init(router) {
    base = ownFolder('character-messages');
    fs.mkdirSync(path.join(base, 'accounts'), { recursive: true });
    router.get('/settings', answer(LABEL, settings));
    router.post('/settings', answer(LABEL, saveSettings));
    router.get('/inbox', answer(LABEL, inbox));
    router.post('/deliver', answer(LABEL, deliver));
    router.post('/hand', answer(LABEL, hand));
    router.post('/now', answer(LABEL, now));
    router.get('/manage', admin, (_, response) => response.set('Cache-Control', 'no-cache').sendFile('manage.html', { root: HERE, cacheControl: false }));
    router.get('/admin/connection', admin, answer(LABEL, readConnection));
    router.post('/admin/connection', admin, answer(LABEL, saveConnection));
    router.post('/admin/test', admin, answer(LABEL, test));
    timer = setInterval(() => look().catch(error => console.error(`[${LABEL}]`, error)), Number(process.env.CHARACTER_MESSAGES_EVERY) || 60 * 1000);
    timer.unref();
}

export async function exit() { clearInterval(timer); }
