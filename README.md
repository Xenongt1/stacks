# Stacks

**Ask about any part of an AI answer, right where it is.** Highlight a sentence in an answer on claude.ai, ChatGPT, Gemini or another AI site, press Ask, and a small side thread opens under that paragraph. Follow up there, then close it. Your main chat stays clean, and each side question uses only a small slice of the conversation, so it costs little of your plan.

![Stacks side thread under a highlighted sentence](docs/screenshot.png)

Full documentation, with every part and how to change it, is in [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md).

## Prototype 0.10.0

## Where it works

- **claude.ai** reads the chat with claude.ai's own requests, and Claude answers in a temporary side chat.
- **ChatGPT** reads the chat from its page, and ChatGPT answers in a temporary chat in a background tab.
- **Gemini** reads the chat from its page, and Gemini answers in a temporary chat in a background tab. Stacks turns on Gemini's temporary chat first. If that can't be confirmed, nothing is sent and the thread says so, so side chats never land in your Gemini history.
- **Perplexity** reads the page with the general layer, and Perplexity answers in an incognito session in a background tab, which Perplexity doesn't keep in your history.
- **Grok** reads the page with the general layer, and Grok answers in a Private Chat in a background tab.
- **DeepSeek** reads the chat from its page, leaving out the thinking panel. DeepSeek has no private chat, so its side chats would be saved in your DeepSeek history. Stacks asks DeepSeek only after you tick that in the popup, and otherwise sends nothing and says so.
- **Any other chat site** uses a general layer. It finds the answer by common page markers, or by the nearest block of paragraphs. To have that site's own AI answer, tick Try this site's own AI in the popup there. Stacks then opens the site in a background tab, guesses where its message box, Send button and new answer are, and asks there. It can't know whether the site keeps that chat in your history, which is why it asks you first, and an unusual layout can still trip it. Copilot, Mistral, Poe and Google AI Studio are on from the start, and any other site can be turned on from the popup.

For any other site, open the Stacks popup there and press Turn on, and Chrome asks you to allow that one site.

In the popup you can choose who answers side questions. "Each site's own AI" is the default, and Claude, ChatGPT, Gemini, Perplexity, Grok or DeepSeek answer elsewhere only when you pick one. A thread keeps the AI it started with.

The general layer guesses where answers are, so it can pick the wrong block on an unusual page. Sites with their own adapter (claude.ai, ChatGPT, Gemini) are more reliable.

Highlight part of an answer and press the small **Ask** button next to it. A side thread opens right under that paragraph, inside the chat. Read, scroll inside it and ask follow-ups there, by typing or by pressing the microphone. Press **Close** (or Esc) and it folds away, leaving the chat exactly as it was. The sentence stays lightly marked, and clicking it opens the thread again.

It uses your own signed-in session and your plan's usage. There is no API key.

- **Shortcut.** Select text and press Alt+S (Option+S on a Mac) to open a thread without the Ask button.
- **Side threads list.** A small button at the side of the page lists every side thread in the open chat. Pick one to jump to its sentence and open it. It can be hidden in the popup.
- **Speed.** When you highlight, Stacks starts loading a background tab for the AI that will answer and switches it to its temporary or private mode, sending nothing. When you ask, that ready tab is used, so the wait for a page to load is mostly gone. An unused ready tab closes after 5 minutes. claude.ai needs no tab, because it is asked directly.

## Please read this first

- It talks to claude.ai through the requests the website makes for itself, and drives ChatGPT's own page. Neither is a public, documented API. Either site can change at any time, and the extension would then stop working until it is updated.
- Using a website this way from an extension may conflict with its terms of service. Read Anthropic's and OpenAI's terms and decide for yourself before you use it.
- It was tested on simulated copies of the pages (see TESTING.md), its look was checked once inside a real ChatGPT chat, and diagram drawing was checked in a real browser on a demo page. Voice input has not been tried on the real sites.

## What gets sent, and why it uses little of your plan

Every chat re-reads everything already in it each time it answers. So the cheapest side chat is a small one that stays small.

1. **Each highlight gets its own small side chat.** Its first message is a context pack that the extension picks on your computer, which costs nothing from your plan. The pack holds the list of questions you have asked in the conversation, your message just before the highlighted answer, the part of that answer around your highlight, and up to three earlier passages that share the most words with your highlight and question. Your question goes last. A pack is about 700 to 7,600 characters, roughly 200 to 1,900 tokens, plus your question.
2. **A follow-up in the same thread sends only the follow-up.** The side chat already holds the pack and the earlier answers.
3. **A new highlight starts a new small side chat**, rather than adding to an old one, so one long side chat never builds up and gets re-read on every question.
4. **If a side chat has gone**, the next follow-up starts a new one with the pack and a short form of the thread's earlier questions and answers.

On claude.ai each side chat is a temporary (incognito) chat, kept out of your chat list. On ChatGPT it is a ChatGPT temporary chat in a background tab, not saved to your history, with one such tab kept per conversation. claude.ai's built-in "side question" isn't used, because claude.ai only offers it inside Cowork sessions.

RESEARCH.md compares this with 0.3 and 0.4 and gives the sources.

## Tables, diagrams and drawings

- Tables show with rules and scroll sideways when wide. Code sits in a box with a Copy button. Maths shows as formulas.
- The side chat is asked to draw diagrams as Mermaid code. The thread turns that code into a picture, with the code one click away under it. The diagram library is large, so it loads only the first time a diagram appears.
- SVG drawings are shown as pictures after scripts and links are removed from them.
- Pictures are shown when they come from an https address.

## Voice

Press the microphone in a thread to speak your question. It presses the site's own voice input, the Dictate button on ChatGPT and the microphone in claude.ai's message box. Your words land in the thread's box for you to check and send, and whatever you had typed in the main message box is put back. If the page has no such button, Chrome's own speech recognition is used, which sends the sound to Google to turn into text.

## Install (Chrome, Edge, Brave or Arc on a computer)

1. Unzip `stacks-0.10.0.zip` into a folder you will keep.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. If an older Side Thread is listed, press **Remove** on it first.
4. Press **Load unpacked** and pick the folder that holds `manifest.json`.
5. Reload any claude.ai or ChatGPT tab that was already open.

It asks for local storage, access to the AI sites listed above, "scripting" (to load a new version into open tabs, add the diagram library, and run on sites you turn on), and "activeTab" (so the popup can see which site you are on). Access to any other site is asked for only when you press Turn on for it.

## Where things are kept

Side threads are saved in Chrome's local storage on this computer only, so they last across days and browser restarts. When you come back to a chat, the marked sentences return once that answer is on the page again. ChatGPT and Gemini load older answers only as you scroll up, so a mark far up appears when you reach it. Temporary chats aren't kept by the sites, so their threads have nothing to come back to. Removing the extension deletes the threads. Data saved by earlier versions is moved to the new format the first time it runs, and anything damaged is dropped instead of breaking the page.

## Files

- `src/core/logic.js` builds the context pack (`ST.contextFor`, `ST.buildPack`, limits in `ST.PACK_LIMITS`).
- `src/core/pack.js` decides what each message carries.
- `src/core/engines.js` decides which AI answers and reaches it from any page.
- `src/core/voice.js` drives each site's own voice input.
- `src/sites/claude.js`, `chatgpt.js` and `gemini.js` hold everything specific to each site. `src/sites/generic.js` is the general layer for every other site.
- `src/adapter/claude-web.js` holds claude.ai's request details.
- `src/helper/` and `background.js` run the background answer tabs, load the diagram library and turn Stacks on for other sites.
- `src/ui/inline.js` draws the inline thread and the Ask button, taking its font and colours from the page.
- `src/ui/markdown.js` shows answers and cleans them so a reply can never run code.
- `src/vendor/` holds four unchanged libraries, marked 15.0.12 (MIT), KaTeX 0.19.1 (MIT), DOMPurify 3.5.1 (Apache-2.0 or MPL-2.0) and Mermaid 13.0.0 (MIT), with their licence files.
- `tests/` has the unit tests, the simulated pages and a test of the background worker.

To run the tests you need Node 22 and jsdom installed somewhere. Run `node --test tests/logic.test.js tests/background.test.mjs`, then `NODE_PATH=<that folder>/node_modules node --test tests/simulated-page.test.mjs`.

## Credit and licence notes

Facts about claude.ai's requests and page came from reading lugia19's Claude-QoL, claude-ext-common and Claude-Usage-Extension and the toast-api crate. Those projects are GPL-3 licensed and no code was copied from them. ChatGPT's page structure was read from a real chatgpt.com chat on 20 Dec 2026, structure only.
