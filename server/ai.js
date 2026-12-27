// Asks the AI that an account chats with. Chat Completion requests go through SillyTavern's own code, so every
// provider it knows works, with the account's own key. Text Completion servers are asked for a chat as well, because
// they then use the model's own format.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataRoot, readJson, Refused } from './lib.js';

const LIMIT = 5 * 60 * 1000;

/** A part of SillyTavern itself. It changes into its own folder when it starts. */
const silly = file => import(pathToFileURL(path.join(process.cwd(), 'src', file)).href);

const CLOUD = {
    mancer: 'https://neuro.mancer.tech/oai/v1',
    togetherai: 'https://api.together.xyz/v1',
    infermaticai: 'https://api.totalgpt.ai/v1',
    dreamgen: 'https://dreamgen.com/api/openai/v1',
    openrouter: 'https://openrouter.ai/api/v1',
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
        return { kind: 'chat', source, model: model === 'OR_Website' ? '' : model ?? '', o, tokens: Number(o.openai_max_tokens) || 400 };
    }
    if (settings.main_api === 'textgenerationwebui') {
        const t = settings.textgenerationwebui_settings ?? {};
        const source = t.type || 'ooba';
        const model = source === 'huggingface' ? 'tgi' : t[source === 'ooba' ? 'custom_model' : `${source}_model`] ?? '';
        const url = CLOUD[source] ?? String(t.server_urls?.[source] ?? '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
        if (!/^https?:\/\//.test(url) || source === 'ollama' && !model) throw new Refused('Connect to an AI and choose a model in SillyTavern first.');
        return { kind: 'text', source, model, url, tokens: Number(settings.amount_gen) || 400, context: Number(settings.max_context) || 8192 };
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
            const request = Object.assign(new EventEmitter(), { method: 'POST', url, originalUrl: url, baseUrl: '', headers: {}, query: {}, params: {}, body, user, socket, get: () => undefined, header: () => undefined });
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
    return String(piece(data?.choices?.[0]?.message?.content) ?? data?.choices?.[0]?.text ?? piece(data?.message?.content) ?? piece(data?.content) ?? data?.text ?? '');
}

function problem(data) {
    const e = data?.error;
    const text = typeof e === 'string' ? e : e?.message ?? data?.message;
    return typeof text === 'string' ? ` ${text.slice(0, 300)}` : ' SillyTavern\'s log says why.';
}

async function askChat(choice, model, messages, names, user) {
    const { router } = await silly('endpoints/backends/chat-completions.js');
    const { status, data } = await run(router, '/generate', chatBody(choice, model, structuredClone(messages), names), user);
    if (status >= 400 || data?.error) throw new Refused(`The AI refused the request.${problem(data)}`);
    return textOf(data);
}

async function askText(choice, model, messages, user) {
    const { setAdditionalHeadersByType } = await silly('additional-headers.js');
    const headers = { 'Content-Type': 'application/json' };
    setAdditionalHeadersByType(headers, choice.source, choice.url, user.directories);
    const ollama = choice.source === 'ollama';
    const url = ollama ? `${choice.url}/api/chat` : `${CLOUD[choice.source] ?? `${choice.url}/v1`}/chat/completions`;
    // Ollama forgets the start of a longer chat unless it is told how much to keep.
    const body = ollama ? { model, messages, stream: false, options: { num_ctx: choice.context, num_predict: choice.tokens } }
        : { model: model || undefined, messages, max_tokens: choice.tokens, stream: false };
    let response;
    try {
        response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(LIMIT) });
    } catch (error) {
        throw new Refused(error.name === 'TimeoutError' ? 'The AI took longer than 5 minutes.' : 'The AI couldn\'t be reached.');
    }
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* an error page */ }
    if (!response.ok) throw new Refused(`The AI answered with error ${response.status}.${problem(data)}`);
    return textOf(data);
}

/** Returns { text, model, api }. chat is the account's chat, which shows the model that is used there. */
export async function askLikeChat(handle, messages, names, chat) {
    const choice = selected(handle);
    const { getUserDirectories } = await silly('users.js');
    const user = { profile: { handle }, directories: getUserDirectories(handle) };
    const ask = model => choice.kind === 'chat' ? askChat(choice, model, messages, names, user) : askText(choice, model, messages, user);
    const used = lastModel(choice, chat);
    if (used && used !== choice.model) {
        try {
            return { text: await ask(used), model: used, api: choice.source };
        } catch (error) {
            // The model of an older reply may be gone.
            if (!(error instanceof Refused)) throw error;
        }
    }
    return { text: await ask(choice.model), model: choice.model, api: choice.source };
}
