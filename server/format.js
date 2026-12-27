// The way SillyTavern writes a chat for Text Completion, with the account's own templates.

const NAMES = { ALWAYS: 'always' };

/** Fills in the macros that templates and cards use most. */
export const macros = (text, names) => String(text ?? '')
    .replace(/\{\{char\}\}|<BOT>/gi, names.char).replace(/\{\{user\}\}|<USER>/gi, names.user)
    .replace(/\{\{newline\}\}/gi, '\n').replace(/\{\{\/\/[^}]*\}\}|\{\{noop\}\}/gi, '');

export const squash = text => String(text ?? '').replace(/\s+/g, '');

export class Format {
    constructor(settings, names) {
        this.names = names;
        this.power = settings.power_user ?? {};
        this.instruct = this.power.instruct ?? {};
        this.context = this.power.context ?? {};
        this.on = !!this.instruct.enabled;
        this.line = this.instruct.wrap ? '\n' : '';
    }

    fill(text, name = '') { return macros(text, this.names).replace(/\{\{name\}\}/gi, name || 'System'); }

    /** One message. who is 'user', 'char' or 'system'. */
    turn(who, name, text) {
        if (!this.on) return who === 'system' ? `${text}\n` : `${name}: ${text}\n`;
        const i = this.instruct, asUser = who === 'user' || who === 'system' && (i.system_same_as_user || !i.system_sequence);
        const start = this.fill(asUser ? i.input_sequence : who === 'system' ? i.system_sequence : i.output_sequence, name);
        const end = this.fill(asUser ? i.input_suffix : who === 'system' ? i.system_suffix : i.output_suffix, name) || (i.wrap ? '\n' : '');
        const said = who !== 'system' && i.names_behavior === NAMES.ALWAYS ? `${name}: ${text}` : text;
        return [start, said + end].filter(x => x).join(this.line);
    }

    /** What stands at the end of a prompt, so that the character goes on from there. */
    opening() {
        const char = this.names.char;
        if (!this.on) return `${char}:`;
        const start = this.fill(this.instruct.last_output_sequence || this.instruct.output_sequence, char);
        return this.instruct.names_behavior === NAMES.ALWAYS ? `${start}${this.line}${char}:` : start + this.line;
    }

    /** The reply that follows an opening, closed the way the template closes it. */
    reply(text) {
        const end = this.on ? this.fill(this.instruct.output_suffix, this.names.char) || (this.instruct.wrap ? '\n' : '') : '\n';
        const named = !this.on || this.instruct.names_behavior === NAMES.ALWAYS;
        return (named ? ' ' : '') + text + end;
    }

    /** The part before the chat: card, persona and system prompt. */
    story(parts) {
        const template = this.context.story_string || '{{#if system}}{{system}}\n{{/if}}{{#if description}}{{description}}\n{{/if}}{{#if personality}}{{personality}}\n{{/if}}{{#if scenario}}{{scenario}}\n{{/if}}{{#if persona}}{{persona}}\n{{/if}}';
        let text = template.replace(/\{\{#if (\w+)\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{\/if\}\}/g, (_, key, yes, no) => parts[key] ? yes : no ?? '');
        text = text.replace(/\{\{(\w+)\}\}/g, (all, key) => key in parts ? parts[key] : /^(char|user|newline)$/.test(key) ? all : '');
        text = this.fill(text).trim();
        if (this.on && text) {
            const i = this.instruct, start = this.fill(i.story_string_prefix || i.system_sequence_prefix), end = this.fill(i.story_string_suffix || i.system_sequence_suffix);
            text = (start ? start + this.line : '') + text + end;
        }
        const begin = this.fill(this.context.chat_start);
        return `${text}\n${begin ? `${begin}\n` : ''}`;
    }

    stops() {
        const i = this.instruct, out = [`\n${this.names.user}:`];
        if (this.on) for (const s of [i.stop_sequence, i.input_sequence, i.output_sequence]) if (s?.trim()) out.push(this.line + this.fill(s, s === i.input_sequence ? this.names.user : this.names.char));
        return [...new Set(out)];
    }
}
