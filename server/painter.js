// Makes a picture with the account's own Image Generation settings, the way SillyTavern's page does. The requests go
// through SillyTavern's own code, with the account's keys.
import fs from 'node:fs';
import path from 'node:path';
import { macros } from './format.js';
import { dataRoot, readJson, Refused } from './lib.js';

const NOTHING = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const WIDE = ['16:9', '1:1', '21:9', '2:3', '3:2', '4:5', '5:4', '9:16', '9:21'];
const SOURCES = ['auto', 'vlad', 'sdcpp', 'drawthings', 'comfy', 'novel', 'openai', 'google', 'zai', 'horde', 'stability', 'togetherai', 'pollinations', 'huggingface', 'chutes', 'electronhub', 'nanogpt', 'bfl', 'falai', 'minimax', 'xai', 'openrouter', 'workersai', 'custom', 'aimlapi'];

const settingsOf = handle => readJson(path.join(dataRoot(), handle, 'settings.json'), {});

/** Why this account can't get pictures, or ''. */
export function pictureTrouble(handle) {
    const ext = settingsOf(handle).extension_settings ?? {};
    if (ext.disabledExtensions?.includes('stable-diffusion')) return 'Image Generation is turned off in SillyTavern\'s extensions.';
    if (!ext.sd?.source) return 'Image Generation isn\'t set up in SillyTavern yet.';
    if (!SOURCES.includes(ext.sd.source)) return `The image source "${ext.sd.source}" can't be used here.`;
    if (/^(sora|veo|cogvideox|vidu)/.test(ext.sd.model ?? '')) return 'A video model is selected in Image Generation. Choose one for pictures.';
    return '';
}

/** What to ask the AI after it wrote the message. */
export const pictureQuestion = names => `[${names.char} sends a photo along with that message. Describe the photo so that an image generator can make it: one comma-separated list of short visual keywords in English and nothing else. Name what it shows, the place, the light and the mood, and if ${names.char} is in it, also their looks, clothes, pose and expression. Leave out names, feelings, sounds and speech. If ${names.char} is in the photo, begin the list with "PERSON,".]`;

/** Like SillyTavern, takes everything out of the list that confuses image generators. */
function tidy(text, minimal) {
    if (minimal) return text.normalize('NFD').replace(/\s+/g, ' ').trim();
    return text.replace(/["“]/g, '').replace(/\n/g, ', ').normalize('NFD').replace(/[^a-zA-Z0-9.,:_(){}<>[\]/\-'|#]+/g, ' ').replace(/\s+/g, ' ').split(',').map(p => p.trim()).filter(Boolean).join(', ');
}

const bare = text => String(text ?? '').trim().replace(/^,/, '').replace(/,$/, '').trim();
function combine(a, b, macro = '') {
    if (!b) return a ?? '';
    a = bare(a);
    b = bare(b);
    return macro && a.includes(macro) ? bare(a.replace(macro, () => b)) : bare(`${a}, ${b},`);
}

const clamp = (v, low, high) => Math.min(Math.max(v, low), high);
function ratio(w, h, options) {
    const off = o => { const [a, b] = o.split(':').map(Number); return Math.abs(w / h - a / b); };
    return options.reduce((best, o) => off(o) < off(best) ? o : best);
}
function nearest(w, h, sizes) {
    const off = s => { const [a, b] = s.split('x').map(Number); return Math.abs(a / b - w / h) / (w / h) + Math.abs(a * b - w * h) / (w * h); };
    return sizes.filter(s => /^\d+x\d+$/.test(s)).reduce((best, s) => best === null || off(s) < off(best) ? s : best, null);
}

/**
 * Makes the picture for the AI's answer to pictureQuestion. ask(file, url, body) runs one of SillyTavern's requests.
 * Returns { data, format, prompt }.
 */
export async function paint(handle, avatar, names, answer, ask) {
    const trouble = pictureTrouble(handle);
    if (trouble) throw new Refused(trouble);
    const settings = settingsOf(handle), sd = settings.extension_settings.sd, oai = settings.oai_settings ?? {};
    const person = /^\W*person\b/i.test(answer), subject = tidy(answer.replace(/^\W*person\b\W*/i, ''), sd.minimal_prompt_processing);
    if (!subject) throw new Refused('The AI didn\'t describe a picture.');
    const key = avatar.replace(/\.[^/.]+$/, '');
    const look = person ? sd.character_prompts?.[key] : '', avoid = person ? sd.character_negative_prompts?.[key] : '';
    const prompt = macros(combine(combine(sd.prompt_prefix, look), subject, '{prompt}'), names), negative = macros(combine(sd.negative_prompt, avoid), names);

    const n = (k, def) => { const v = Number(sd[k]); return sd[k] === undefined || sd[k] === null || sd[k] === '' || Number.isNaN(v) ? def : v; };
    const w = Math.trunc(n('width', 512)), h = Math.trunc(n('height', 512)), steps = n('steps', 20), scale = n('scale', 7), model = sd.model ?? '', source = sd.source;
    const seed = n('seed', -1) >= 0 ? n('seed', -1) : undefined;
    const S = 'stable-diffusion';
    const image = data => ({ format: 'png', data });
    const simple = async (file, url, body, format) => { const r = await ask(file, url, body); return { format: r?.format || format, data: r?.image ?? r?.data }; };

    const makers = {
        async auto() {
            const vae = sd.vae && !['N/A', 'Automatic'].includes(sd.vae);
            const body = {
                url: sd[`${source}_url`], auth: sd[`${source}_auth`], prompt, negative_prompt: negative, sampler_name: sd.sampler, scheduler: sd.scheduler, steps, cfg_scale: scale, width: w, height: h,
                restore_faces: !!sd.restore_faces, enable_hr: !!sd.enable_hr, hr_upscaler: sd.hr_upscaler, hr_scale: n('hr_scale', 1), hr_additional_modules: [], denoising_strength: n('denoising_strength', 0.7), hr_second_pass_steps: n('hr_second_pass_steps', 0), seed,
                override_settings: { CLIP_stop_at_last_layers: n('clip_skip', 1), sd_vae: vae ? sd.vae : undefined, forge_additional_modules: vae ? [sd.vae] : undefined },
                override_settings_restore_afterwards: true, clip_skip: n('clip_skip', 1), save_images: true, send_images: true, do_not_save_grid: false, do_not_save_samples: false,
            };
            if (sd.adetailer_face) body.alwayson_scripts = { ADetailer: { args: [true, true, { ad_model: 'face_yolov8n.pt' }] } };
            return image((await ask(S, '/generate', body))?.images?.[0]);
        },
        vlad: () => makers.auto(),
        async sdcpp() {
            const body = { url: sd.sdcpp_url, model: model || undefined, prompt, negative_prompt: negative, steps, cfg_scale: scale, width: w, height: h, batch_size: 1, seed, clip_skip: n('clip_skip', 1) };
            if (sd.sampler && sd.sampler !== 'N/A') body.sampler_name = sd.sampler;
            if (sd.scheduler && sd.scheduler !== 'N/A') body.scheduler = sd.scheduler;
            return image((await ask(S, '/sdcpp/generate', body))?.images?.[0]);
        },
        drawthings: async () => image((await ask(S, '/drawthings/generate', {
            url: sd.drawthings_url, auth: sd.drawthings_auth, prompt, negative_prompt: negative, sampler_name: sd.sampler, steps, cfg_scale: scale, width: w, height: h, restore_faces: !!sd.restore_faces, enable_hr: !!sd.enable_hr,
            denoising_strength: n('denoising_strength', 0.7), clip_skip: n('clip_skip', 1), upscaler_scale: n('hr_scale', 1), seed,
        }))?.images?.[0]),
        async comfy() {
            const pod = sd.comfy_type === 'runpod_serverless';
            let flow = await ask(S, '/comfy/workflow', { file_name: sd.comfy_workflow });
            // It arrives as JSON in a string, once or twice.
            for (let i = 0; i < 2 && typeof flow === 'string' && /^\s*"/.test(flow); i++) flow = JSON.parse(flow);
            if (typeof flow !== 'string') flow = JSON.stringify(flow);
            const put = (name, value) => { flow = flow.replaceAll(`"%${name}%"`, () => JSON.stringify(value ?? '')); };
            put('prompt', prompt);
            put('negative_prompt', negative);
            put('seed', seed ?? Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));
            put('denoise', n('denoising_strength', 1));
            put('clip_skip', -n('clip_skip', 1));
            for (const k of pod ? ['steps', 'scale', 'width', 'height'] : ['model', 'vae', 'sampler', 'scheduler', 'steps', 'scale', 'width', 'height']) put(k, sd[k]);
            for (const p of sd.comfy_placeholders ?? []) put(p.find, macros(p.replace, names));
            const face = (folder, file) => { try { return fs.readFileSync(path.join(dataRoot(), handle, folder, path.basename(String(file)))).toString('base64'); } catch { return NOTHING; } };
            if (flow.includes('"%char_avatar%"')) put('char_avatar', face('characters', avatar));
            if (flow.includes('"%user_avatar%"')) put('user_avatar', face('User Avatars', settings.user_avatar));
            return simple(S, pod ? '/comfyrunpod/generate' : '/comfy/generate', { url: pod ? sd.comfy_runpod_url : sd.comfy_url, prompt: `{"prompt": ${flow}}` }, 'png');
        },
        async novel() {
            let a = w, b = h, few = Math.min(steps, 50);
            const still = sd.sampler === 'ddim' || ['nai-diffusion-4-curated-preview', 'nai-diffusion-4-full'].includes(model);
            if (sd.novel_anlas_guard) {
                const most = 1024 * 1024;
                if (a * b > most) {
                    const r = Math.sqrt(most / (a * b));
                    a = Math.round(a * r); b = Math.round(b * r);
                    a -= a % 64; b -= b % 64;
                    while (a * b > most) if (a > b) a -= 64; else b -= 64;
                }
                few = Math.min(few, 28);
            }
            return image(await ask('novelai', '/generate-image', {
                prompt, model, sampler: sd.sampler, scheduler: ['karras', 'native', 'exponential', 'polyexponential'].includes(sd.scheduler) ? sd.scheduler : 'karras', steps: few, scale, width: a, height: b, negative_prompt: negative,
                upscale_ratio: n('hr_scale', 1), decrisper: !!sd.novel_decrisper, variety_boost: !!sd.novel_variety_boost, sm: !still && !!sd.novel_sm, sm_dyn: !still && !!sd.novel_sm_dyn, seed,
            }));
        },
        async openai() {
            const two = model.includes('dall-e-2'), three = model.includes('dall-e-3'), gpt = /gpt-image-(1|2|latest)/.test(model), long = three ? 1792 : gpt ? 1536 : 1024;
            let a = w > h ? long : 1024, b = w < h ? long : 1024;
            if (two && w <= 512 && h <= 512) a = b = 512;
            const r = await ask('openai', '/generate-image', {
                prompt: prompt.slice(0, two ? 1000 : three ? 4000 : 32000), model, size: `${a}x${b}`, n: 1, quality: three ? sd.openai_quality : gpt ? sd.openai_quality_gpt : undefined, style: three ? sd.openai_style : undefined,
                response_format: two || three ? 'b64_json' : undefined, moderation: gpt ? 'low' : undefined,
            });
            return image(r?.data?.[0]?.b64_json);
        },
        google: () => simple('google', '/generate-image', {
            prompt, aspect_ratio: ratio(w, h, ['1:1', '16:9', '9:16', '4:3', '3:4']), negative_prompt: negative, model, api: sd.google_api || 'makersuite', seed, enhance: sd.google_enhance ?? true,
            vertexai_auth_mode: oai.vertexai_auth_mode, vertexai_region: oai.vertexai_region, vertexai_express_project_id: oai.vertexai_express_project_id,
        }, 'jpg'),
        zai() {
            const glm = model.includes('glm-image'), step = glm ? 32 : 16, fit = v => clamp(Math.round(v / step) * step, 512, 2048);
            let a = fit(w), b = fit(h);
            while (!glm && a * b > 1 << 21) if (a >= b) a -= step; else b -= step;
            return simple(S, '/zai/generate', { prompt, model, quality: sd.openai_quality, size: `${a}x${b}` }, 'png');
        },
        horde: async () => ({
            format: 'webp',
            data: await ask('horde', '/generate-image', {
                prompt, sampler: sd.sampler, steps, scale, width: w, height: h, negative_prompt: negative, model, nsfw: !!sd.horde_nsfw, restore_faces: !!sd.restore_faces, enable_hr: !!sd.enable_hr,
                sanitize: sd.horde_sanitize ?? true, clip_skip: n('clip_skip', 1), seed,
            }),
        }),
        stability: async () => image(await ask(S, '/stability/generate', { model, payload: { prompt: prompt.slice(0, 10000), negative_prompt: negative.slice(0, 10000), aspect_ratio: ratio(w, h, WIDE), seed, style_preset: sd.stability_style_preset, output_format: 'png' } })),
        togetherai: () => simple(S, '/together/generate', { prompt, negative_prompt: negative, model, steps, width: w, height: h, seed }, 'jpg'),
        pollinations: () => simple(S, '/pollinations/generate', { prompt, negative_prompt: negative, model, width: w, height: h, enhance: !!sd.pollinations_enhance, seed }, 'jpg'),
        huggingface: () => simple(S, '/huggingface/generate', { model: sd.huggingface_model_id, prompt }, 'jpg'),
        chutes: () => simple(S, '/chutes/generate', { model, prompt, negative_prompt: negative, width: w, height: h, steps, guidance_scale: scale }, 'jpg'),
        async electronhub() {
            const sizes = (await ask(S, '/electronhub/sizes', { model }))?.sizes ?? [];
            return simple(S, '/electronhub/generate', { model, prompt, size: nearest(w, h, sizes), quality: sd.electronhub_quality?.trim() || undefined }, 'jpg');
        },
        // SillyTavern sends showExplicitContent for this service too.
        nanogpt: () => simple(S, '/nanogpt/generate', { model, prompt, negative_prompt: negative, num_steps: Math.trunc(steps), scale, width: w, height: h, resolution: `${w}x${h}`, showExplicitContent: true, nImages: 1 }, 'jpg'),
        bfl: () => simple(S, `/${source}/generate`, {
            prompt, negative_prompt: source === 'bfl' ? undefined : negative, model, steps: clamp(steps, 1, 50), guidance: clamp(scale, 1.5, 5), width: clamp(w, 256, 1440), height: clamp(h, 256, 1440),
            prompt_upsampling: source === 'bfl' ? !!sd.bfl_upsampling : undefined, seed,
        }, 'jpg'),
        falai: () => makers.bfl(),
        minimax: () => simple(S, '/minimax/generate', {
            prompt, model, aspect_ratio: ratio(w, h, ['1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9']), prompt_optimizer: !!sd.minimax_optimizer, minimax_endpoint: sd.minimax_endpoint, seed,
            style_type: model === 'image-01-live' ? sd.minimax_style_type : undefined,
        }, 'jpeg'),
        xai() {
            const imagine = model.includes('grok-imagine');
            return simple(S, '/xai/generate', {
                prompt, model, aspect_ratio: imagine ? ratio(w, h, ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1']) : undefined,
                resolution: imagine ? w * h > 1296 * 864 ? '2k' : '1k' : undefined,
            }, 'jpg');
        },
        openrouter: () => simple('openrouter', '/image/generate', { model, prompt, aspect_ratio: ratio(w, h, WIDE) }, 'jpg'),
        workersai: () => simple(S, '/workersai/generate', { prompt, negative_prompt: negative, model, width: w, height: h, steps, scale, seed, account_id: oai.workers_ai_account_id }, 'png'),
        custom: () => simple(S, '/custom-openai/generate', { url: sd.custom_url, prompt, model, n: 1, size: `${w}x${h}`, response_format: 'b64_json', custom_params: sd.custom_params }, 'png'),
        aimlapi() {
            const m = model.toLowerCase(), body = { prompt, model: m };
            if (/^(flux\/|stable)/.test(m) || ['recraft-v3', 'triposr'].includes(m)) Object.assign(body, { steps: clamp(steps, 1, 50), guidance: clamp(scale, 1.5, 5), width: clamp(w, 256, 1440), height: clamp(h, 256, 1440), seed });
            else Object.assign(body, { n: 1, size: `${w}x${h}`, quality: sd.openai_quality, style: sd.openai_style });
            return simple(S, '/aimlapi/generate-image', body, 'png');
        },
    };
    const made = await makers[source]();
    let data = String(made?.data ?? '');
    if (data.startsWith('data:')) data = data.slice(data.indexOf(',') + 1);
    if (data.length < 20) throw new Refused('The image service answered without a picture. SillyTavern\'s log says why.');
    return { data, format: String(made.format || 'png').toLowerCase(), prompt: subject };
}
