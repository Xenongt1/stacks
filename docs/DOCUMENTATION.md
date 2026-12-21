# Stacks documentation

Stacks is a browser extension for asking a side question about one part of an AI answer. You highlight a sentence in an answer on claude.ai, ChatGPT, Gemini or any other site you turn it on for, press **Ask**, and a small thread opens right under that paragraph. You ask, read and follow up there, then close it. The main chat never changes.

This document explains everything inside the extension, how each part works and how to change it. Version 0.10.0.

![Stacks open under a highlighted sentence](screenshot.png)

The picture shows the extension's own thread code running on a mock chat page in Edge, with sample answers.

## Contents

1. What it does, step by step
2. How it keeps plan usage low
3. Install and update
4. The files, one by one
5. What gets saved
6. Things you can change
7. Adding another AI site
8. Testing
9. Known limits
10. Licences and credits

## 1. What it does, step by step

1. **You select text in an answer.** `src/content.js` listens for the selection, widens it to whole words, and shows the small Ask button just after the end of the selection.
2. **You press Ask.** The extension finds the paragraph, list or table that holds the selection and puts the thread right after it (`blockFor` in `src/content.js`). The selected words get a light mark through the browser's CSS Custom Highlight feature, so the site's own page is never edited.
3. **You type or speak a question.** The microphone presses the site's own voice input (see `src/core/voice.js`).
4. **The first question in a thread** reads the conversation, picks a small context pack on your computer and sends it, with your question last, to a new side chat (`src/core/pack.js`).
5. **The answer streams into the thread.** `src/ui/markdown.js` turns it into tables, code boxes, maths, diagrams and pictures, and removes anything that could run code.
6. **Follow-ups** in the same thread send only the new question to the same side chat.
7. **Close** (or Esc) folds the thread away. Clicking the marked words later opens it again with its history, and so does picking it in the side threads list.

The thread lines up with the paragraph above it by measuring where that paragraph is drawn on screen (`alignTo` in `src/ui/inline.js`), so a site that centres its paragraphs, like Gemini, gets a thread in the same column.

## 1b. Sources and engines

Stacks separates the page you read (the source) from the AI that answers (the engine).

| Source | How it reads the chat | Default engine |
|:--|:--|:--|
| claude.ai | claude.ai's own conversation request | Claude, through claude.ai's own requests in the same tab |
| ChatGPT | ChatGPT's conversation request, or the page | ChatGPT, temporary chat in a background tab |
| Gemini | The page (only turns Gemini has loaded) | Gemini, temporary chat in a background tab |
| Perplexity | The page, by common markers | Perplexity, incognito session in a background tab |
| Grok | The page, by common markers | Grok, Private Chat in a background tab |
| DeepSeek | The page, answer without the thinking panel | DeepSeek, a normal chat in a background tab, only after you allow it in the popup, because DeepSeek has no private chat |
| Any other site | The page, by common markers or paragraphs | The site's own AI by guessing (engine `site`), only after you tick Try this site's own AI in the popup there. Otherwise the thread asks you to set one |

The engine can be changed in the popup. "Each site's own AI" (stored as `auto`) means the site's own AI and nothing else. A thread remembers its engine, so its follow-ups go to the same side chat.

A background answer tab is opened by `background.js` with `#st-helper=<key>` in its address. In that tab, `src/helper/bootstrap.js` keeps the key, and `src/content.js` runs only the helper for that site, never the normal interface. Claude's helper uses claude.ai's own requests. ChatGPT's, Gemini's and Perplexity's helpers type into the page's message box and read the answer back. Perplexity's helper turns on incognito first and checks that the switch then reads "Exit incognito". Grok's helper turns on Private Chat and checks for "Exit Private Chat". Grok's and DeepSeek's helpers are built from `ST.makeTypingSender` in `src/helper/helper.js`, which is the quickest way to add another site. For any other site, `ST.autoSend` guesses: the message box is the largest visible textarea or editable box, Send is the nearest button labelled send, submit or ask (or Enter), and the answer is the newest block that appears after sending, preferring common answer markers. A helper tab only serves the key of the tab `background.js` opened for it, so a page can't pose as one.

To save time, highlighting asks `background.js` for a ready tab (message `warm`) for the AI that would answer. It opens under a key starting `wm-`, and its helper runs `prepare`, which waits for the message box and turns on the temporary or private mode, sending nothing. When a thread needs a tab, `takeWarm` hands it the ready one and tells its helper its new key (`rekey`). There is at most one ready tab per AI (and per site for guessed sites), and it closes after 5 minutes unused. No ready tab is made for claude.ai, which is asked directly, or for DeepSeek before you allow its history. Chrome's built-in AI, added in 0.9, was removed in 0.10 because of its large download. Gemini's helper waits up to 20 seconds for Gemini's temporary chat switch, turns it on, and checks either that the switch now reads "Turn off temporary chat" or that Gemini shows its temporary chat card. If neither shows, nothing is sent, its tab is closed, and the thread shows the error. No other AI is asked unless you picked one. One background tab is kept per conversation and engine, and a tab closes itself after 15 minutes with nothing to do.

## 1c. Turning Stacks on for another site

The sites in `host_permissions` in `manifest.json` work from the start. For any other https site, the popup shows a Turn on button. Chrome then asks you to allow that one site, and `background.js` registers the content scripts for it with `chrome.scripting.registerContentScripts` and loads them into the open tab. Turn off removes both. Nothing runs on a site you haven't allowed.

## 2. How it keeps plan usage low

Every chat re-reads everything already in it each time it answers. So the extension keeps each side chat small.

- Each highlight gets its own side chat. On claude.ai it is a temporary (incognito) chat. On ChatGPT it is a temporary chat in a background tab.
- The first message is a pack of about 700 to 7,600 characters, roughly 200 to 1,900 tokens, plus your question. The pack holds these parts, in this order.
  1. The list of your own questions in the conversation, so the side chat knows what you are working through.
  2. Your message just before the highlighted answer.
  3. The part of that answer around your highlight.
  4. Up to three earlier passages that share the most words with your highlight and question, found with BM25, a standard word-matching score.
  5. The highlighted words and your question, last, because models use the end of a long input best.
- Picking the pack happens on your computer, so it costs nothing from your plan.
- Follow-ups send only the question.
- If a side chat has gone (deleted or expired), the next follow-up starts a new one with the pack and a short form of the thread's earlier questions and answers.

RESEARCH.md has the comparison with earlier versions and the sources.

## 3. Install and update

1. Unzip `stacks-0.10.0.zip` into a folder you will keep.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Press **Load unpacked** and pick the folder that holds `manifest.json`.
4. Reload any claude.ai or ChatGPT tab that was already open.

To update, replace the folder's contents and press the reload arrow on the extension's card. Open tabs get the new version by themselves, and an old copy still running in a page steps aside.

## 4. The files, one by one

| File | What it does |
|:--|:--|
| `manifest.json` | Name, version, permissions, icons, and which scripts run on which sites. |
| `background.js` | The service worker. Runs the ChatGPT background tabs, loads the diagram library on demand, and loads a new version into open tabs after an update. |
| `src/content.js` | The main script in each chat page. Selection, Ask button, placing threads, highlights, reopening, error messages. |
| `src/core/logic.js` | Plain functions with no page access. Text helpers, the context pack (`ST.contextFor`, `ST.buildPack`, `ST.pickRelated`, `ST.outline`), and the claude.ai stream parsers. |
| `src/core/pack.js` | Decides what each message to a side chat carries. |
| `src/core/store.js` | Saves and loads threads in Chrome's local storage, and moves data saved by older versions to the current format. |
| `src/core/engines.js` | Which AI answers a thread, and asking it through a background tab from any page. |
| `src/core/voice.js` | Voice input through each site's own recorder, with Chrome speech recognition as a fallback. |
| `src/sites/claude.js` | Everything specific to claude.ai, such as where answers are on the page and how a side chat is started. |
| `src/sites/chatgpt.js` | The same for ChatGPT. |
| `src/sites/gemini.js` | The same for Gemini. |
| `src/sites/deepseek.js` | The same for DeepSeek. |
| `src/sites/generic.js` | The general layer for every other site. It must stay last in the script list. |
| `src/adapter/claude-web.js` | The details of claude.ai's own web requests. |
| `src/helper/bootstrap.js` | Runs first in a ChatGPT background tab and remembers which thread the tab belongs to. |
| `src/helper/helper.js` | Runs in a background answer tab. Types into ChatGPT or Gemini, sends, reads the answer back, and talks to `background.js`. |
| `src/ui/inline.js` | Draws the thread and the Ask button inside a Shadow DOM, so the site's styles can't break it. Takes its font and colours from the page. |
| `src/ui/markdown.js` | Shows answers. Tables, code, maths, Mermaid diagrams, SVG drawings and https pictures, all cleaned with DOMPurify. |
| `src/page.css` | The light mark on highlighted sentences. |
| `src/popup/popup.html` and `popup.js` | The small window you see when you press the extension's icon. Picks the engine and turns Stacks on or off for the open site. |
| `src/vendor/` | Four unchanged libraries with their licence files. |
| `icons/` | The Stacks logo at 16, 32, 48 and 128 pixels. |
| `tests/` | Unit tests, simulated pages and a test of the service worker. |

### The site interface

Each file in `src/sites/` pushes one object onto `SideThread.sites`. `content.js` uses whichever one matches the page. The object has these members.

- `id`, `name` and `matches()` say which site it is.
- `conversationId()` reads the chat id from the address.
- `answerOf(node)`, `allAnswers()`, `turnKeyOf(el)` and `answersForKey(key)` find answers on the page.
- `promptFor(answerEl)` finds your message just before an answer.
- `readConversation(conv)` returns the whole conversation as `{ messages: [{ id, role, text }] }`.
- `pageSignature()` changes when the page shows new messages, so the conversation is read again only then.
- `ownEngine` names the site's own AI (`claude`, `chatgpt` or `gemini`), if Stacks can drive it.
- `directEngine` and `threadSend` are only on claude.ai, which answers in the same tab without a background tab. `threadSend(thread, msg, callbacks)` sends either `{ first }` (a new thread's pack) or `{ followUp, restartWithQuestion, restartSeed }`.
- `modeLabel` and `sideUrl` come from `ST.answererFor` in `src/core/engines.js`.

## 5. What gets saved

Threads last across days and browser restarts. A thread's mark comes back when its answer is on the page and the highlighted words are still there, so a regenerated or edited answer loses its mark. Threads are kept in Chrome's local storage on your computer, under keys like `st:t3:<site>:<conversation id>`. Each thread holds the highlighted words, where they are, the side chat's id and the questions and answers. Nothing is sent anywhere except to the AI site you are using. The voice fallback is the one exception: Chrome's speech recognition sends the sound to Google to turn into text.

To clear everything, remove the extension, or open the extension's service worker console from `chrome://extensions` and run `chrome.storage.local.clear()`.

## 6. Things you can change

After any change, press the reload arrow on the extension's card and reload the chat tab.

**How much context goes in the pack.** `ST.PACK_LIMITS` in `src/core/logic.js`.

| Key | Default | Meaning |
|:--|:--|:--|
| `outline` | 2000 | Characters for the list of your questions |
| `outlineItem` | 140 | Characters per question in that list |
| `prompt` | 600 | Characters of your message before the answer |
| `section` | 2400 | Characters of the answer around the highlight |
| `passage` | 600 | Characters per related earlier passage |
| `passages` | 3 | How many related passages at most |

Bigger numbers give the side chat more to work with and use more of your plan. Set `passages` to 0 to send no earlier passages.

**What the side chat is told about format.** `FORMAT_NOTE` in `src/core/logic.js`. This is where it is asked to use Markdown tables, maths and Mermaid diagrams, and not to make artifacts.

**The wording of the pack.** `ST.buildPack` in `src/core/logic.js`.

**Words ignored when matching passages.** The `STOP` list in `src/core/logic.js`.

**Lining up with the answer.** `alignTo` in `src/ui/inline.js` copies the side margins and max width of the paragraph above the thread, so it lines up on sites that centre paragraphs (Gemini does).

**Look of the thread.** `THREAD_CSS` at the top of `src/ui/inline.js`. Colours come from the page through `currentColor` and `--bg`. The highest a thread grows before it scrolls is `.log { max-height: min(56vh, 560px) }`. The open and close motion is the `grid-template-rows` transition on `.clip`, 240 ms.

**Look of diagrams.** `ST.enhanceAnswer` in `src/ui/markdown.js`. Mermaid uses the `neutral` theme on light pages and `dark` on dark pages.

**Where the thread goes.** The `BLOCK` selector in `src/content.js` lists which elements count as a paragraph.

**Where answers are found on each site.** The `ANSWER` and `USER` selectors at the top of `src/sites/claude.js` and `src/sites/chatgpt.js`. These are the first thing to fix if a site changes its page.

**Who answers by default.** `ST.engineFor` in `src/core/engines.js`. A site's own engine is `ownEngine` in its site file, and for the general layer the `OWN_ENGINE` list in `src/sites/generic.js`.

**Guessing on other sites.** `AUTO_ANSWER`, `guessComposer` and `guessSend` in `src/helper/helper.js`. Which sites may be guessed is `allowAuto` in the settings, one entry per site, set by the popup's checkbox.

**How long a ready tab waits.** `WARM_MS` in `background.js` (5 minutes).

**The shortcut.** The `keydown` handler in `src/content.js` (Alt+S, matched by the key's position so it also works as Option+S on a Mac).

**The side threads list.** `ST.ThreadList` in `src/ui/inline.js`, and `updateList` in `src/content.js`. The popup's checkbox sets `showList`.

**Sites that keep history.** An engine with `keepsHistory: true` in `ST.ENGINES` (DeepSeek) is asked only when `allowHistory.<engine>` is on in the settings, which is the popup's checkbox.

**Which sites are on from the start.** `host_permissions` and the content script `matches` in `manifest.json`.

**How the general layer finds answers.** The `ANSWER`, `USER`, `BLOCKS` and `SKIP` selectors at the top of `src/sites/generic.js`.

**Voice buttons.** `ST.voice.SITES` in `src/core/voice.js` says how to find each site's record button, stop button and message box.

**Background answer tabs.** `HELPER_URLS` in `background.js` lists the address each engine opens. Gemini's typing selectors are the `G` object in `src/helper/helper.js`, ChatGPT's are `COMPOSER`, `ANSWER`, `SEND` and `STOP` there. A tab closes itself after 15 minutes with nothing to do (`chatgpt-helper.js`). An answer counts as finished when ChatGPT marks the turn complete, or after 4 seconds with no change (`stableMs`).

**claude.ai waiting.** In `src/adapter/claude-web.js` the reply is checked every 600 ms at first, slowing to every 1,500 ms.

**Debug messages.** Open the console on a chat tab and filter by `SideThread`.

## 7. Adding another AI site

Every https site already works through the general layer once it is turned on. A site of its own makes reading more reliable, and lets that site's AI answer.

1. Copy `src/sites/gemini.js` to a new file and change `id`, `name`, `matches()`, the selectors and `conversationId()`. Add it to the script list in `manifest.json` before `src/sites/generic.js`, and add the site to `host_permissions` and the content script `matches`.
2. To let that site's AI answer, add a sender for it in `src/helper/helper.js` (Gemini's is the model), its address to `HELPER_URLS` in `background.js`, an entry to `ST.ENGINES` in `src/core/engines.js`, and set `ownEngine` in the site file. Add the host to `src/helper/bootstrap.js`'s content script `matches` in `manifest.json`. Make sure the sender uses the site's temporary or private mode, so side chats stay out of the history.
3. Add an entry for the site in `ST.voice.SITES` if it has its own voice button.
4. Add a simulated page for it in `tests/simulated-page.test.mjs`.

## 8. Testing

You need Node 22. The page tests also need jsdom installed in some folder.

```
node --test tests/logic.test.js tests/background.test.mjs
NODE_PATH=<folder with jsdom>/node_modules node --test tests/simulated-page.test.mjs
```

There are 60 tests in all. They check the pack, the requests sent to fake copies of claude.ai and ChatGPT, rendering, voice, saving, updates and the service worker. TESTING.md is a checklist for trying it by hand in a real browser.

## 9. Known limits

- It uses the sites' own web requests and pages, which are not public APIs. A site change can break it until the selectors or requests are updated. Using a site this way may conflict with its terms, so read them first.
- Voice input, the background answer tabs and the general layer have only been tested on simulated pages. The Gemini and ChatGPT page structure was checked on the live sites, structure only.
- On sites other than claude.ai, ChatGPT and Gemini, the general layer guesses where answers are. On an unusual page it can open the thread under the wrong block or read the wrong context.
- Mermaid diagrams have been drawn in a real browser (Edge, December 2026) on a demo page, but not yet inside a real claude.ai or ChatGPT tab.
- Word matching can miss an earlier passage that says the same thing in other words.
- claude.ai's built-in side question only works inside Cowork sessions, so it isn't used. Its code is still in `src/adapter/claude-web.js`.

## 10. Licences and credits

- marked 15.0.12 (MIT), KaTeX 0.19.1 (MIT), DOMPurify 3.5.1 (Apache-2.0 or MPL-2.0) and Mermaid 13.0.0 (MIT) are included unchanged in `src/vendor/`, each with its licence file.
- Facts about claude.ai's requests came from reading lugia19's Claude-QoL, claude-ext-common and Claude-Usage-Extension and the toast-api crate. No code was copied from them.
