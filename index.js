// Settings for characters that write first, and the delivery of their messages. The server part (server/index.js)
// waits and writes.
import { getRequestHeaders, is_send_press } from '../../../../script.js';

const API = '/api/plugins/character-messages';
const ctx = () => SillyTavern.getContext();
const HTML = `
<div class="inline-drawer" id="cm_settings">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>Character Messages</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
        <a id="cm_manage" class="menu_button" href="${API}/manage" target="_blank" rel="noopener" style="display:none">Choose the AI</a>
        <div id="cm_text"></div>
        <div id="cm_form">
            <label class="checkbox_label"><input id="cm_on" type="checkbox"><span id="cm_who"></span></label>
            <label>After a quiet spell of <input id="cm_min" class="text_pole" type="number" min="0.25" step="0.25" style="width:5em;display:inline-block"> to <input id="cm_max" class="text_pole" type="number" min="0.25" step="0.25" style="width:5em;display:inline-block"> hours</label>
            <label>Never between <input id="cm_from" class="text_pole" type="number" min="0" max="23" style="width:4em;display:inline-block"> and <input id="cm_to" class="text_pole" type="number" min="0" max="23" style="width:4em;display:inline-block"> o'clock, for all characters</label>
            <label>Pictures with a message <select id="cm_pictures" class="text_pole" style="width:auto;display:inline-block"><option value="never">Never</option><option value="sometimes">Sometimes</option><option value="always">Always</option></select></label>
            <small id="cm_trouble"></small>
            <div class="flex-container"><div id="cm_save" class="menu_button">Save</div><div id="cm_now" class="menu_button">Write one now</div></div>
            <div id="cm_last" class="menu_button">What the AI got last time</div>
        </div>
    </div>
</div>`;

async function call(path, body) {
    const response = await fetch(API + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || `HTTP ${response.status}`);
    return answer;
}

function current() {
    const { characterId, groupId, characters } = ctx();
    return !groupId && characters[characterId] || null;
}

async function show() {
    const character = current();
    $('#cm_form').hide();
    let s;
    try {
        s = await call(`/settings?avatar=${encodeURIComponent(character?.avatar ?? '')}`);
    } catch (error) {
        console.error('[Character Messages]', error);
        return $('#cm_text').text('The server part of Character Messages isn\'t running.');
    }
    $('#cm_manage').toggle(s.admin);
    if (current()?.avatar !== character?.avatar) return;
    if (s.trouble) return $('#cm_text').text(s.trouble);
    if (!character) return $('#cm_text').text('Open a one-to-one chat to let that character write first.');
    $('#cm_text').text('');
    $('#cm_who').text(`${character.name} may write to me first`);
    $('#cm_on').prop('checked', s.wish.on);
    $('#cm_min').val(s.wish.hours[0]);
    $('#cm_max').val(s.wish.hours[1]);
    $('#cm_from').val(s.quiet[0]);
    $('#cm_to').val(s.quiet[1]);
    $('#cm_pictures').val(s.wish.pictures);
    $('#cm_trouble').text(s.pictureTrouble ? `No pictures now: ${s.pictureTrouble}` : 'Pictures use your Image Generation settings.');
    $('#cm_form').show();
}

async function save() {
    const character = current();
    if (!character) return false;
    try {
        await call('/settings', {
            avatar: character.avatar, on: $('#cm_on').prop('checked'), hours: [Number($('#cm_min').val()), Number($('#cm_max').val())],
            quiet: [Number($('#cm_from').val()), Number($('#cm_to').val())], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            pictures: $('#cm_pictures').val(),
        });
        toastr.success('Saved.', 'Character Messages');
        return true;
    } catch (error) {
        toastr.error(error.message, 'Character Messages', { escapeHtml: true });
        return false;
    }
}

async function writeNow() {
    const character = current();
    if (!character) return;
    toastr.info('This can take a while.', `${character.name} is writing…`, { escapeHtml: true });
    try {
        await call('/now', { avatar: character.avatar });
        await collect();
    } catch (error) {
        toastr.error(error.message, 'Character Messages', { escapeHtml: true });
    }
}

/** Helps to find out why a message doesn't fit its chat. */
async function showLast() {
    try {
        const l = await call('/last');
        const { Popup, POPUP_TYPE } = ctx();
        const text = document.createElement('textarea');
        text.readOnly = true;
        text.className = 'text_pole';
        text.rows = 22;
        text.value = `${l.name}, ${new Date(l.time).toLocaleString()}\nAI: ${l.api}${l.model ? `, ${l.model}` : ''}\n${l.how}${l.picture ? `\nPicture: ${l.picture}` : ''}\n\n===== The AI wrote =====\n${l.answer}\n\n===== The AI got =====\n${l.sent}`;
        await new Popup(text, POPUP_TYPE.TEXT, '', { wide: true, large: true, okButton: 'Close' }).show();
    } catch (error) {
        toastr.error(error.message, 'Character Messages', { escapeHtml: true });
    }
}

let collecting = false;
/** Brings waiting messages into their chats. */
async function collect() {
    // Without anybody at this page the message waits, so that a phone can tell about it.
    if (collecting || document.hidden || !document.hasFocus()) return;
    collecting = true;
    try {
        for (const m of (await call('/inbox')).messages) {
            const { chat, chatId, addOneMessage, saveChat } = ctx();
            const here = current()?.avatar === m.avatar && String(chatId) === m.file;
            if (here) {
                if (is_send_press) continue; // a reply is being written. The next look tries again.
                for (const message of (await call('/hand', { avatar: m.avatar })).messages) {
                    if (current()?.avatar !== m.avatar || String(ctx().chatId) !== m.file) break;
                    chat.push(message);
                    addOneMessage(message);
                    await saveChat();
                }
            } else if ((await call('/deliver', { avatar: m.avatar })).delivered) {
                const open = async () => {
                    const { characters, selectCharacterById } = ctx();
                    const id = characters.findIndex(c => c.avatar === m.avatar);
                    if (id >= 0) await selectCharacterById(id);
                };
                toastr.info(m.text.length > 200 ? `${m.text.slice(0, 200)}…` : m.text, `${m.name} wrote to you`, { escapeHtml: true, timeOut: 0, extendedTimeOut: 0, onclick: open });
            }
        }
    } catch (error) {
        console.error('[Character Messages]', error);
    } finally {
        collecting = false;
    }
}

jQuery(() => {
    $('#extensions_settings2').append(HTML);
    $('#cm_save').on('click', save);
    $('#cm_now').on('click', writeNow);
    $('#cm_last').on('click', showLast);
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.CHAT_CHANGED, show);
    if (eventTypes.MAIN_API_CHANGED) eventSource.on(eventTypes.MAIN_API_CHANGED, () => setTimeout(show, 3000)); // after the settings are saved
    eventSource.on(eventTypes.APP_READY, collect);
    window.addEventListener('focus', collect);
    setInterval(collect, 60 * 1000);
    show();
});
