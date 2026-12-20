# Stacks documentation

Stacks is a browser extension for asking a side question about one part of an AI answer. You highlight a sentence in an answer on claude.ai or ChatGPT, press **Ask**, and a small thread opens right under that paragraph. You ask, read and follow up there, then close it. The main chat never changes.

This document explains everything inside the extension, how each part works and how to change it. Version 0.5.0.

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
7. **Close** (or Esc) folds the thread away. Clicking the marked words later opens it again with its history.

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

1. Unzip `stacks-0.5.0.zip` into a folder you will keep.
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
| `src/core/voice.js` | Voice input through each site's own recorder, with Chrome speech recognition as a fallback. |
| `src/sites/claude.js` | Everything specific to claude.ai, such as where answers are on the page and how a side chat is started. |
| `src/sites/chatgpt.js` | The same for ChatGPT. |
| `src/adapter/claude-web.js` | The details of claude.ai's own web requests. |
| `src/helper/bootstrap.js` | Runs first in a ChatGPT background tab and remembers which thread the tab belongs to. |
| `src/helper/chatgpt-helper.js` | Types a message into the ChatGPT background tab, sends it and reads the answer back. |
| `src/ui/inline.js` | Draws the thread and the Ask button inside a Shadow DOM, so the site's styles can't break it. Takes its font and colours from the page. |
| `src/ui/markdown.js` | Shows answers. Tables, code, maths, Mermaid diagrams, SVG drawings and https pictures, all cleaned with DOMPurify. |
| `src/page.css` | The light mark on highlighted sentences. |
| `src/popup/popup.html` | The small window you see when you press the extension's icon. |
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
- `threadSend(thread, msg, callbacks)` sends either `{ first }` (a new thread's pack) or `{ followUp, restartWithQuestion, restartSeed }` and returns `{ response }` or `{ html }`.
- `modeLabel(thread)`, `sideUrl(thread)` and `canDeleteSide()` fill the small line under the thread.

## 5. What gets saved

Threads are kept in Chrome's local storage on your computer, under keys like `st:t3:<site>:<conversation id>`. Each thread holds the highlighted words, where they are, the side chat's id and the questions and answers. Nothing is sent anywhere except to the AI site you are using. The voice fallback is the one exception: Chrome's speech recognition sends the sound to Google to turn into text.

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

**Look of the thread.** `THREAD_CSS` at the top of `src/ui/inline.js`. Colours come from the page through `currentColor` and `--bg`. The highest a thread grows before it scrolls is `.log { max-height: min(56vh, 560px) }`. The open and close motion is the `grid-template-rows` transition on `.clip`, 240 ms.

**Look of diagrams.** `ST.enhanceAnswer` in `src/ui/markdown.js`. Mermaid uses the `neutral` theme on light pages and `dark` on dark pages.

**Where the thread goes.** The `BLOCK` selector in `src/content.js` lists which elements count as a paragraph.

**Where answers are found on each site.** The `ANSWER` and `USER` selectors at the top of `src/sites/claude.js` and `src/sites/chatgpt.js`. These are the first thing to fix if a site changes its page.

**Voice buttons.** `ST.voice.SITES` in `src/core/voice.js` says how to find each site's record button, stop button and message box.

**ChatGPT background tabs.** `HELPER_URL` in `background.js` is the address they open. A tab closes itself after 15 minutes with nothing to do (`chatgpt-helper.js`). An answer counts as finished when ChatGPT marks the turn complete, or after 4 seconds with no change (`stableMs`).

**claude.ai waiting.** In `src/adapter/claude-web.js` the reply is checked every 600 ms at first, slowing to every 1,500 ms.

**Debug messages.** Open the console on a chat tab and filter by `SideThread`.

## 7. Adding another AI site

1. Copy `src/sites/chatgpt.js` to a new file and change `id`, `name`, `matches()`, the selectors and `conversationId()`.
2. Write `threadSend` for that site. The ChatGPT one, which types into a background tab, is the easiest to adapt.
3. Add the site's address to `host_permissions` and to the content script `matches` in `manifest.json`, and add the new file to the script list before `src/content.js`.
4. Add an entry for the site in `ST.voice.SITES` if it has its own voice button.
5. Add a simulated page for it in `tests/simulated-page.test.mjs`.

## 8. Testing

You need Node 22. The page tests also need jsdom installed in some folder.

```
node --test tests/logic.test.js tests/background.test.mjs
NODE_PATH=<folder with jsdom>/node_modules node --test tests/simulated-page.test.mjs
```

There are 32 tests in all. They check the pack, the requests sent to fake copies of claude.ai and ChatGPT, rendering, voice, saving, updates and the service worker. TESTING.md is a checklist for trying it by hand in a real browser.

## 9. Known limits

- It uses the sites' own web requests and pages, which are not public APIs. A site change can break it until the selectors or requests are updated. Using a site this way may conflict with its terms, so read them first.
- Voice input and the ChatGPT background tab have only been tested on simulated pages.
- Mermaid diagrams have been drawn in a real browser (Edge, December 2026) on a demo page, but not yet inside a real claude.ai or ChatGPT tab.
- Word matching can miss an earlier passage that says the same thing in other words.
- claude.ai's built-in side question only works inside Cowork sessions, so it isn't used. Its code is still in `src/adapter/claude-web.js`.

## 10. Licences and credits

- marked 15.0.12 (MIT), KaTeX 0.19.1 (MIT), DOMPurify 3.5.1 (Apache-2.0 or MPL-2.0) and Mermaid 13.0.0 (MIT) are included unchanged in `src/vendor/`, each with its licence file.
- Facts about claude.ai's requests came from reading lugia19's Claude-QoL, claude-ext-common and Claude-Usage-Extension and the toast-api crate. No code was copied from them.
