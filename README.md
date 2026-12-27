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

## Which AI writes

Each message comes from the AI of its chat: the connection and key that the account has selected in SillyTavern, and the model that wrote the last reply there. If that model is gone, the selected one is used. Nothing has to be set up. All Chat Completion and Text Completion sources work. NovelAI, AI Horde and KoboldAI Classic don't.

The server uses the account's own key, also when nobody has SillyTavern open, so messages can cost that account money.

To use one AI for everybody instead, an administrator opens **Extensions > Character Messages > Choose the AI**. The key for that is kept in `_character-messages/connection.json` in SillyTavern's data folder, readable by whoever can read that folder.

The plugin remembers the last requests that your chats sent to an AI, from SillyTavern's page or from an app. A message goes on from the request behind the last reply, so your preset, lorebooks, author's note and prompt format all count. When that request isn't known, as right after installing this, the plugin puts one together from the card, your persona and the chat, in your prompt format but without lorebooks and the author's note. For accounts that let a character write first, the remembered requests are kept in `_character-messages/requests`, so that they survive a restart. They contain parts of your chats.

**What the AI got last time** in the panel shows the whole request and the answer, in case a message doesn't fit.

## Use

Each account chooses for itself. In a chat, open **Extensions > Character Messages**, tick **may write to me first**, set the hours and save. **Write one now** tries it out.

- The message comes at a random time between the two numbers of hours after the last message, and never in the quiet hours.
- Only one message comes for each quiet spell. The character waits until you answer.
- If you write before the message is delivered, it is dropped.
- It goes into the chat that was used last. Group chats don't take part.

## Pictures

A message can bring a picture: never, sometimes (about one message in three) or always. Each account chooses that for each character in **Extensions > Character Messages**. The AI first writes the message, then describes a photo that fits it, and the account's own **Image Generation** settings make it. **Write one now** makes a picture unless you chose never. When a picture fails, the message comes without it, and **What the AI got last time** says why.

Pictures go into the character's gallery. They use the same key or graphics card as the ones you make yourself. Video models don't work here.

## Taproom

Taproom 2.9 or later looks about twice an hour and shows a notification. The message is in the chat when you open it. While SillyTavern's page is open and in front on a computer, the message goes there instead.

A chat that is open in two places at once can lose a message, because SillyTavern saves whole chats. Reload the page before you go on in the other place.

## Update

The plugin updates itself when SillyTavern restarts, unless `enableServerPluginsAutoUpdate` is `false`. Update the extension in **Extensions > Manage extensions**.

When you publish changes, raise the version in `manifest.json` (`version` and `js`) and in `package.json`, or caches may keep serving the old file.
