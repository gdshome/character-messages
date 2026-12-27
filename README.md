# Character Messages

A SillyTavern extension with a server plugin. Characters write to you first after a quiet spell.

## Install

You need access to the server and a SillyTavern administrator account.

1. Put this repository in SillyTavern's `plugins` folder:

   ```
   git clone https://github.com/gdshome/character-messages plugins/character-messages
   ```

   Run it in SillyTavern's main folder. In the Docker container that is `/home/node/app`.
2. Server plugins must be on: `enableServerPlugins: true` in `config.yaml`, or `SILLYTAVERN_ENABLESERVERPLUGINS=true` as an environment variable.
3. Restart SillyTavern.
4. In SillyTavern, open **Extensions > Install extension**, paste this repository's address and choose **Install for all users**.

A plugin can do anything that SillyTavern can do on the server, so only install plugins you trust.

## Set up the AI

The server writes these messages by itself, also when nobody has SillyTavern open. So it needs its own way to an AI, separate from the one in your chats. As an administrator, open **Extensions > Character Messages > Set up the AI**. Any service with an OpenAI-style address works, Ollama included. An API key is kept in `_character-messages/connection.json` in SillyTavern's data folder, readable by whoever can read that folder. If the AI service charges, every account's messages count towards your bill.

## Use

Each account chooses for itself. In a chat, open **Extensions > Character Messages**, tick **may write to me first**, set the hours and save. **Write one now** tries it out.

- The message comes at a random time between the two numbers of hours after the last message, and never in the quiet hours.
- Only one message comes for each quiet spell. The character waits until you answer.
- If you write before the message is delivered, it is dropped.
- The AI gets the character's card, your persona and the latest part of the chat. Lorebooks, the author's note and other extensions' additions don't go along.
- It goes into the chat that was used last. Group chats don't take part.

## Taproom

Taproom 2.9 or later looks about twice an hour and shows a notification. The message is in the chat when you open it. While SillyTavern's page is open and in front on a computer, the message goes there instead.

A chat that is open in two places at once can lose a message, because SillyTavern saves whole chats. Reload the page before you go on in the other place.

## Update

The plugin updates itself when SillyTavern restarts, unless `enableServerPluginsAutoUpdate` is `false`. Update the extension in **Extensions > Manage extensions**.

When you publish changes, raise the version in `manifest.json` (`version` and `js`) and in `package.json`, or caches may keep serving the old file.
