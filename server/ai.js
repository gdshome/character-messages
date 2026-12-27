// Asks the AI that an account chats with. The requests go through SillyTavern's own code, so every provider it knows
// works, with the account's own key.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Format, macros, squash } from './format.js';
import { dataRoot, readJson, Refused } from './lib.js';
import { requestsOf, startListening } from './requests.js';

const LIMIT = 5 * 60 * 1000;

/** A part of SillyTavern itself. It changes into its own folder when it starts. */
const silly = file => import(pathToFileURL(path.join(process.cwd(), 'src', file)).href);

const CLOUD = {
    mancer: 'https://neuro.mancer.tech',
    togetherai: 'https://api.together.xyz',
    infermaticai: 'https://api.totalgpt.ai',
    dreamgen: 'https://dreamgen.com',
    openrouter: 'https://openrouter.ai/api',
    featherless: 'https://api.featherless.ai/v1',
};
// Settings that say where a provider is. The rest of a preset is left out, so that no provider refuses a value.
const PLACE = ['azure_base_url', 'azure_deployment_name', 'azure_api_version', 'vertexai_auth_mode', 'vertexai_region', 'vertexai_express_project_id',
    'zai_endpoint', 'siliconflow_endpoint', 'minimax_endpoint', 'pollinations_endpoint', 'workers_ai_account_id', 'nanogpt_provider', 'nanogpt_payg_override',
    'use_sysprompt', 'custom_prompt_post_processing'];
const PROXIES = ['claude', 'openai', 'mistralai', 'makersuite', 'vertexai', 'deepseek', 'xai', 'zai', 'moonshot'];

/** What the account has selected in SillyTavern: { kind, source, model, ... }. Throws when it can't be used here. */
export function selected(handle) {
    const settings = readJson(path.join(dataRoot(), handle, 'settings.json'), {});
    if (settings.main_api === 'openai') {
        const o = settings.oai_settings ?? {};
        const source = o.chat_completion_source || 'openai';
        const model = o[source === 'makersuite' ? 'google_model' : `${source}_model`];
        // OpenRouter then uses the one that is chosen on its website.
        if (!model && source !== 'custom' || source === 'custom' && !o.custom_url) throw new Refused('Choose an AI and a model in SillyTavern first.');
        return { kind: 'chat', source, model: model === 'OR_Website' ? '' : model ?? '', o, settings, tokens: Number(o.openai_max_tokens) || 400, context: Number(o.openai_max_context) || 8192 };
    }
    if (settings.main_api === 'textgenerationwebui') {
        const t = settings.textgenerationwebui_settings ?? {};
        const source = t.type || 'ooba';
        const model = source === 'huggingface' ? 'tgi' : t[source === 'ooba' ? 'custom_model' : `${source}_model`] ?? '';
        const url = CLOUD[source] ?? String(t.server_urls?.[source] ?? '').trim();
        if (!/^https?:\/\//.test(url) || source === 'ollama' && !model) throw new Refused('Connect to an AI and choose a model in SillyTavern first.');
        return { kind: 'text', source, model, url, t, settings, tokens: Number(settings.amount_gen) || 400, context: Number(settings.max_context) || 8192 };
    }
    throw new Refused('Your current API can\'t be used for this. It works with every Chat Completion and Text Completion source.');
}

/** The model that wrote the last reply, if it came from the same place as the selected one. An app can have its own choice. */
function lastModel(choice, messages) {
    const last = messages.findLast(m => !m.is_user && !m.is_system && m.extra?.model && !m.extra.character_messages);
    return last?.extra.api === choice.source ? String(last.extra.model) : '';
}

/** SillyTavern keeps the key of a custom address apart from the address. */
function customAuth(o) {
    const active = o.custom_provider_state?.active;
    if (!active) return undefined;
    if (!active.credential || active.credential.mode === 'unbound') throw new Refused('Choose a key for your custom endpoint in SillyTavern first.');
    return { version: 1, auth: active.auth, credential: active.credential };
}

function chatBody(choice, model, messages, names) {
    const { source, o } = choice;
    const body = { type: 'quiet', messages, model: model || undefined, max_tokens: choice.tokens, stream: false, chat_completion_source: source, user_name: names.user, char_name: names.char, group_names: [], include_reasoning: false };
    for (const key of PLACE) if (o[key] !== undefined) body[key] = o[key];
    if (o.reverse_proxy && PROXIES.includes(source)) Object.assign(body, { reverse_proxy: o.reverse_proxy, proxy_password: o.proxy_password });
    if (source === 'openrouter') Object.assign(body, { provider: o.openrouter_providers, quantizations: o.openrouter_quantizations, allow_fallbacks: o.openrouter_allow_fallbacks, middleout: o.openrouter_middleout, use_fallback: o.openrouter_use_fallback });
    if (source === 'custom') Object.assign(body, { custom_url: o.custom_url, custom_include_body: o.custom_include_body, custom_exclude_body: o.custom_exclude_body, custom_include_headers: o.custom_include_headers, custom_auth: customAuth(o) });
    else if (o.additional_parameters?.[source]) body.additional_parameters = o.additional_parameters[source];
    // Newer OpenAI models only know the longer name.
    if (['openai', 'azure_openai'].includes(source) && /^(o\d|gpt-([5-9]|\d\d))/.test(model)) {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
    }
    return body;
}

/** Runs one of SillyTavern's request handlers without a browser. */
async function run(router, url, body, user) {
    const socket = new EventEmitter();
    let timer;
    try {
        return await new Promise((resolve, reject) => {
            timer = setTimeout(() => { reject(new Refused('The AI took longer than 5 minutes.')); socket.emit('close'); }, LIMIT);
            const request = Object.assign(new EventEmitter(), { method: 'POST', url, originalUrl: url, baseUrl: '', headers: {}, query: {}, params: {}, path: url, body, user, socket, get: () => undefined, header: () => undefined });
            const response = Object.assign(new EventEmitter(), { statusCode: 200, headersSent: false, writableEnded: false, locals: {} });
            const finish = data => {
                if (response.writableEnded) return response;
                response.headersSent = response.writableEnded = true;
                resolve({ status: response.statusCode, data });
                return response;
            };
            Object.assign(response, {
                status(code) { this.statusCode = code; return this; },
                sendStatus(code) { this.statusCode = code; return finish(null); },
                set() { return this; }, setHeader() { return this; }, header() { return this; }, getHeader: () => undefined,
                send: finish, json: finish, end: finish,
            });
            router(request, response, error => reject(error ?? new Error('SillyTavern has no such request any more')));
        });
    } finally {
        clearTimeout(timer);
    }
}

const piece = content => Array.isArray(content) ? content.filter(p => p.type === undefined || p.type === 'text').map(p => p.text ?? '').join('') : content;

/** The text of an answer, whichever way a provider sends it. */
export function textOf(data) {
    if (typeof data === 'string') {
        try { return textOf(JSON.parse(data)); } catch { return data; }
    }
    return String(piece(data?.choices?.[0]?.message?.content) ?? data?.choices?.[0]?.text ?? piece(data?.message?.content) ?? piece(data?.content) ?? data?.response ?? data?.text ?? '');
}

function problem(data) {
    const e = data?.error;
    const text = typeof e === 'string' ? e : e?.message ?? data?.message ?? data?.response;
    return typeof text === 'string' ? ` ${text.slice(0, 300)}` : ' SillyTavern\'s log says why.';
}

/* ---------- what the AI gets ---------- */

/** Asks for the message. It comes after everything else, because models follow the last thing they read. */
const wish = (names, since) => `[${since} passed since the last message, and ${names.user} hasn't answered. Now ${names.char} writes to ${names.user} first. Write only that message, in the same style, language and format as ${names.char}'s earlier messages. It follows on from the chat above and what happened there last. Don't write what ${names.user} says or does.]`;

const lastOf = (messages, test) => messages.findLast(m => !m.is_system && m.mes && test(m));

/** The request behind the last reply, when it is still known. */
function remembered(handle, messages, names, format) {
    const said = squash(macros(lastOf(messages, m => m.is_user)?.mes, names)).slice(-300);
    if (!said) return null;
    for (const r of requestsOf(handle)) {
        if (r.kind === 'chat') {
            if (r.body.char_name && r.body.char_name !== names.char) continue;
            if (r.body.messages.some(m => m.role === 'user' && squash(m.content).includes(said))) return r;
        } else {
            // Only a plain reply ends like this. Summaries and other jobs have an instruction in between.
            const all = squash(r.body.prompt), at = all.lastIndexOf(said);
            if (at >= 0 && all.slice(at + said.length) === squash((format.on ? format.fill(format.instruct.input_suffix, names.user) : '') + format.opening())) return r;
        }
    }
    return null;
}

/** Goes on from that request. */
function goOn(r, choice, reply, names, since, format) {
    const body = structuredClone(r.body);
    for (const key of ['tools', 'tool_choice', 'json_schema', 'n', 'logprobs', 'request_images', 'logit_bias']) delete body[key];
    body.stream = false;
    if (r.kind === 'chat') {
        body.type = 'quiet';
        if (body.reverse_proxy && !body.proxy_password) body.proxy_password = choice?.o?.reverse_proxy === body.reverse_proxy ? choice.o.proxy_password : '';
        body.messages.push({ role: 'assistant', content: reply }, { role: 'user', content: wish(names, since) });
    } else {
        body.prompt = body.prompt + format.reply(reply) + format.turn('system', '', wish(names, since)) + format.opening();
    }
    return body;
}

/** The newest messages that fit, in their order. */
function fitting(messages, names, room) {
    const out = [];
    for (const m of messages.filter(x => !x.is_system && x.mes).reverse()) {
        const text = macros(m.mes, names).trim();
        room -= text.length + 20;
        if (out.length && room < 0) break;
        out.unshift({ user: !!m.is_user, name: m.is_user ? names.user : names.char, text });
    }
    return out;
}

/** Without a remembered request the prompt is put together from the card, the persona and the chat. */
function fresh(choice, card, messages, names, since, format, model) {
    const data = card.data ?? card, power = choice.settings.power_user ?? {};
    const fill = text => macros(text, names).trim();
    const original = choice.kind === 'chat' ? choice.o.prompts?.find(p => p.identifier === 'main')?.content : power.sysprompt?.enabled !== false ? power.sysprompt?.content : '';
    const parts = {
        system: fill(String(data.system_prompt || original || 'Write {{char}}\'s next reply in a fictional chat between {{char}} and {{user}}.').replace(/\{\{original\}\}/gi, original ?? '')),
        description: fill(data.description), personality: fill(data.personality), scenario: fill(data.scenario), persona: fill(power.persona_description),
    };
    // About three characters for a token, which is on the safe side for most languages.
    const room = Math.max(3000, (choice.context - choice.tokens - 300) * 3 - Object.values(parts).join('').length);
    const chat = fitting(messages, names, room);
    if (choice.kind === 'chat') {
        const about = [parts.system, parts.description, parts.personality && `${names.char}'s personality: ${parts.personality}`, parts.scenario && `Scenario: ${parts.scenario}`, parts.persona && `About ${names.user}: ${parts.persona}`].filter(Boolean).join('\n\n');
        const list = [{ role: 'system', content: about }];
        for (const m of chat) {
            const role = m.user ? 'user' : 'assistant';
            if (list.at(-1).role === role) list.at(-1).content += `\n\n${m.text}`; else list.push({ role, content: m.text });
        }
        return chatBody(choice, model, [...list, { role: 'user', content: wish(names, since) }], names);
    }
    const t = choice.t, prompt = format.story(parts) + chat.map(m => format.turn(m.user ? 'user' : 'char', m.name, m.text)).join('') + format.turn('system', '', wish(names, since)) + format.opening();
    const n = choice.tokens, stop = format.stops();
    return {
        prompt, model: model || undefined, api_type: choice.source, api_server: choice.url, stream: false, max_new_tokens: n, max_tokens: n, n_predict: n, num_predict: n, num_ctx: choice.context, truncation_length: choice.context,
        temperature: t.temp, top_p: t.top_p, top_k: t.top_k, min_p: t.min_p, repetition_penalty: t.rep_pen, rep_pen: t.rep_pen, repeat_penalty: t.rep_pen, frequency_penalty: t.freq_pen, presence_penalty: t.presence_pen,
        add_bos_token: t.add_bos_token, stop, stopping_strings: stop,
    };
}

/* ---------- asking ---------- */

async function send(kind, body, user) {
    const { router } = await silly(`endpoints/backends/${kind}-completions.js`);
    const { status, data } = await run(router, '/generate', structuredClone(body), { ...user, byCharacterMessages: true });
    if (status >= 400 || data?.error) throw new Refused(`The AI refused the request.${problem(data)}`);
    return textOf(data);
}

async function userOf(handle) {
    const { getUserDirectories } = await silly('users.js');
    return { profile: { handle }, directories: getUserDirectories(handle) };
}

/** Returns { text, model, api, how, sent }. */
export async function writeLikeChat(handle, card, messages, names, since) {
    let choice = null, trouble = null;
    try {
        choice = selected(handle);
    } catch (error) {
        trouble = error; // the remembered request may do without it
    }
    const settings = choice?.settings ?? readJson(path.join(dataRoot(), handle, 'settings.json'), {});
    const user = await userOf(handle), format = new Format(settings, names);
    const reply = macros(lastOf(messages, m => !m.is_user)?.mes, names).trim();
    const old = remembered(handle, messages, names, format);
    if (old) {
        const body = goOn(old, choice, reply, names, since, format);
        try {
            return { text: await send(old.kind, body, user), kind: old.kind, body, format, model: body.model ?? '', api: old.kind === 'chat' ? body.chat_completion_source : body.api_type, how: 'It went on from the request behind the last reply.', sent: body.messages ?? body.prompt };
        } catch (error) {
            // The AI of that reply may be gone since.
            if (!(error instanceof Refused) || !choice) throw error;
        }
    }
    if (!choice) throw trouble;
    const attempt = async model => {
        const body = fresh(choice, card, messages, names, since, format, model);
        return { text: await send(choice.kind, body, user), kind: choice.kind, body, format, model, api: choice.source, how: 'The request behind the last reply wasn\'t known, so this one was put together from the card, your persona and the chat.', sent: body.messages ?? body.prompt };
    };
    const used = lastModel(choice, messages);
    if (used && used !== choice.model) {
        try {
            return await attempt(used);
        } catch (error) {
            if (!(error instanceof Refused)) throw error;
        }
    }
    return attempt(choice.model);
}

/** Asks one more thing after a message was written, with everything before it still there. */
export async function askNext(handle, written, text, question) {
    const body = structuredClone(written.body);
    if (written.kind === 'chat') body.messages.push({ role: 'assistant', content: text }, { role: 'user', content: question });
    else body.prompt = body.prompt + written.format.reply(text) + written.format.turn('system', '', question) + written.format.opening();
    return send(written.kind, body, await userOf(handle));
}

/** Runs one of SillyTavern's other requests for an account. */
export async function runFor(handle, file, url, body) {
    const { router } = await silly(`endpoints/${file}.js`);
    const { status, data } = await run(router, url, body, await userOf(handle));
    if (status >= 400 || data?.error) throw new Refused(`SillyTavern refused the request.${problem(data)}`);
    if (typeof data !== 'string') return data;
    try { return JSON.parse(data); } catch { return data; }
}

/** A prompt for an AI that knows nothing of the account's settings. */
export function plainPrompt(handle, card, messages, names, since) {
    const settings = readJson(path.join(dataRoot(), handle, 'settings.json'), {});
    return fresh({ kind: 'chat', source: 'custom', o: {}, settings, tokens: 400, context: 8192 }, card, messages, names, since).messages;
}

/** Asks one simple question, to see whether the account's AI answers. */
export async function tryOut(handle) {
    const choice = selected(handle), names = { char: 'Shopkeeper', user: 'Customer' };
    const card = { name: 'Shopkeeper', description: 'A friendly shopkeeper in a story.' };
    const messages = [{ is_user: true, name: 'Customer', mes: 'Good morning! Do you have any lamps?' }, { is_user: false, name: 'Shopkeeper', mes: 'Of course, plenty of them.' }];
    const body = fresh(choice, card, messages, names, 'About 2 hours have', new Format(choice.settings, names), choice.model);
    return { text: await send(choice.kind, body, await userOf(handle)), model: choice.model };
}

export async function start(folder, isWanted) {
    const [chat, text] = await Promise.all([silly('endpoints/backends/chat-completions.js'), silly('endpoints/backends/text-completions.js')]);
    startListening(chat.router, text.router, folder, isWanted);
}
