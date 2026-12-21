# What is known about the sites, and where it came from

Every point says where it came from. Nothing here was checked against the live site, because it could not be signed in from here. "Schema only" means the request is listed in claude.ai's own message definitions but nobody has written that they tried it.

Sources, all read on 17 Dec 2026
- [QoL] lugia19/Claude-QoL, commit 256cc91 (10 Dec 2026), docs/bard-rework.md and content/helpers/claude-api.js
- [Common] lugia19/claude-ext-common, commit bf01f98 (9 Dec 2026), scripts/bard/README.md, net/net.js and net/bard-schema.js (schema snapshot dated 5 Dec 2026)
- [Usage] lugia19/Claude-Usage-Extension (14 Dec 2026), background.js
- [Toast] toast-api 0.1.9 on docs.rs, src/api.rs
- [Liu] Nelson F. Liu and others, "Lost in the Middle. How Language Models Use Long Contexts", TACL 2024, arXiv 2307.03172 (read 20 Dec 2026)
- [Help] Anthropic Help Center, "Usage limit best practices", support.claude.com article 9797557 (read 20 Dec 2026)
- [Tenable] Tenable Research advisory TRA-2025-22, "OpenAI ChatGPT Prompt Injection via ?q= Parameter", published 15 Jul 2025 (read 20 Dec 2026)
- [Live] A real chatgpt.com chat, opened in your Chrome on 20 Dec 2026. Only the page's structure was read (element attributes and counts), no message text
- [Academy] Claude tutorial "How to choose between voice mode and dictation", academy.claude.com (read 20 Dec 2026)

## Two kinds of account

- Since about October 2026 many accounts use a newer system, called "bard" in the code. Its requests go to `/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/<Method>` with Connect-style JSON. [QoL, Common]
- Older accounts still use `/api/organizations/{org}/chat_conversations/{id}/completion` with a server-sent event stream. [QoL, Usage, Toast]
- Both kinds return the chat tree from `GET /api/organizations/{org}/chat_conversations/{id}?tree=True&rendering_mode=messages&render_all_tools=true&consistency=strong`. Newer chats carry a `platform` field. [QoL]
- The newer requests check the page's Origin, so they are sent from the page itself, which a content script does. [QoL]

## Why it doesn't branch inside your chat

- Sending with a parent message makes a real branch on the server and "the UI follows", so the main chat would jump to the new branch. [QoL]
- Upgraded chats reject branch sends with `ccrproxy_branch_send_unsupported`. [QoL]

## The built-in side question (tried live, not available for normal chats)

- `PerformAction` has an action `ask_side_question` with a question and an optional history of earlier question and answer pairs, and `cancel_side_question`. [Common, schema]
- The answer arrives on the `StreamTimeline` stream as `side_question_answer`, either answered (with the response text) or unanswered (with a reason such as NOT_YET, FAILED or NO_REPLY). [Common, schema]
- A 200 from PerformAction only means it was accepted. Success or failure comes later as an acknowledgement on the stream. [Common]
- The stream uses five-byte frame headers, may be gzip-compressed, and the server closes it about every 15 seconds. Since December it may also arrive as server-sent events carrying base64 frames. [Common]
- Tried on your account on 20 Dec 2026. claude.ai answered with error 501, "ask_side_question takes a Cowork session id, not a chat id". So it exists only inside Cowork sessions, and 0.4 doesn't use it.

## The side chat fallback (0.1 and 0.2 sent the whole chat as a file, 0.3 doesn't)

- Newer accounts. `sendMessage` with new message ids, an empty parent for the first message, and `inlineAttachments` holding a text file, followed by `renameConversation`. Tested by QoL on 10 Oct 2026. [QoL]
- Older accounts. `POST .../chat_conversations` with a uuid and name (answers 201), then `POST .../completion` with `prompt`, `parent_message_uuid`, `attachments` and `turn_message_uuids`. [Toast, Usage]
- The key `human_message_uuid` inside `turn_message_uuids` is a guess. Only `assistant_message_uuid` is confirmed. [Usage] If older accounts fail, this is the first thing to check.
- The reply is read by asking for the tree again until the answer has a stop reason, which is how QoL does it. [QoL]
- `DELETE /api/organizations/{org}/chat_conversations/{id}` deletes a chat. [QoL]

## The page

- Newer chats mark each turn with `data-turn-key` and Claude's answers with `data-testid="assistant-message"`. Older ones use the class `font-claude-response`. [QoL]
- An answer's turn key can be `<your message id>-hub-reply`, meaning the first answer under that message. [QoL]
- The organisation id is in the `lastActiveOrg` cookie and the chat id is in the address. [QoL]

## Not used, for later

- `continue_branch_as_new_chat` copies a chat up to a message into a new chat, which could replace the text file in the fallback. Upgraded chats reject it. [Common, schema]

## How little to send (new in 0.3)

- Anthropic lists "Current conversation length" among the things that affect usage limits. The article doesn't say by how much. [Help]
- Models do best when the relevant information is at the start or end of the input, and noticeably worse when it sits in the middle of a long input. [Liu]
- So the first message of a side chat holds only your message that led to the answer, the part of the answer around the highlight, and then the highlighted words and the question at the very end. Earlier turns of the main chat are left out.
- Follow-ups send only the new question, because the side chat already holds its earlier turns.
- The limits (600 characters for your message, 2,400 for the answer excerpt) are a judgement, not a measured optimum. They are in `ST.CONTEXT_LIMITS` in src/core/logic.js if you want to change them. Whether this always gives "the largest result" is untested.
- The built-in side question sends even less, only the question and the highlighted words, because claude.ai already holds the chat. [Common, schema only]

## Temporary side chats on claude.ai

- `send_message.is_temporary true` makes an incognito chat, opened at `/chat/<id>?incognito`. The tree request still works for it. Checked by claude-ext-common on 2026-10-07. [Common]
- Untested here. Whether such a chat is ever deleted by itself.

## ChatGPT page (checked live, structure only) [Live]

- Each turn is a `[data-turn-key]` element holding both the user's message and the answer.
- The user's message is `[data-conversation-role="user"]`. The answer is `[data-conversation-role="assistant"]`, and its text is `[data-markdown-text-style="assistant-message"]`.
- Finished turns carry `data-talvt-turn-state="complete"`. The value while an answer is still being written was not seen.
- The message box is a ProseMirror `[role="textbox"][data-composer-markdown]` labelled "Ask ChatGPT". With the box empty, the only buttons are add files, dictate and voice. The send button that appears with text was not seen.
- Turns are virtualized (`[data-virtualized-turn]`), so the page may remove a turn while you scroll. The extension puts an open thread back when its turn returns.
- ChatGPT has its own selection button (`data-selected-text-overlay-target`). The extension's Ask button sits at the end of the selection to stay clear of it, but the two were not seen together.
- The old selectors many extensions use (`[data-message-author-role]`, `#prompt-textarea`) were not on the page. They are kept only as fallbacks.

## ChatGPT asking (experimental, untested)

- ChatGPT's `?q=` address prefills and sends a prompt, but OpenAI added protections around automatic sending in July 2025. [Tenable] The extension doesn't rely on it.
- Instead, a background tab opens `chatgpt.com/?temporary-chat=true`, and the extension types into the message box and presses Enter (or clicks the send button if Enter didn't send). Whether ChatGPT accepts typed text and Enter this way in a background tab is not known until you try it.

## Look test on a real ChatGPT chat (20 Dec 2026)

The extension's interface code was run inside a real chatgpt.com chat in your Chrome, in dark mode, with a placeholder answer in place of the background tab, so nothing was sent to ChatGPT. Loading the real extension wasn't possible from there, because the browser tools can't open chrome://extensions or pick a folder on your computer, and claude.ai can't be opened by them at all.

- The thread opened right after the selected paragraph, took ChatGPT's font and colours, and the table, list and code block looked right.
- Found and fixed in 0.3.1. ChatGPT's answers use white-space pre-line, which turned the line breaks in the thread's markup into blank lines (the thread was 401 pixels tall instead of 167).
- Found and fixed in 0.3.1. Closing jumped by about 50 pixels at the end, because the thread was removed when the fade ended, before the fold did.
- Found and fixed in 0.3.1. The Ask button sat under the selection, where another extension in your Chrome shows its own toolbar and ChatGPT shows "Ask ChatGPT" above. It now sits just after the end of the selection, on the same line.
- Found and fixed in 0.3.1. A selection that cut a word in half kept the half word. It is now widened to whole words.
- Measured after the fixes. Opening grows from 0 to full height in about 200 ms and closing folds to 0 and then removes it, with no jump.

## Context in 0.4

- You asked whether the side chat knew the conversation. In 0.3 it didn't. It got only your message just before the answer (up to 600 characters) and the part of the answer around the highlight (up to 2,400 characters).
- 0.4 sends the whole conversation once per side chat in compact form, then only the new parts, as the README describes. The compacting rules and the 100,000 character cap are a judgement, not a measured optimum. They are in `ST.SEED_LIMITS` in src/core/logic.js.
- claude.ai's conversation is read with the same conversation request as before, once per side chat and again only when new messages have appeared on the page. [QoL]
- ChatGPT's conversation is read with ChatGPT's own conversation request (`/backend-api/conversation/<id>`, with the access token from `/api/auth/session`). That request was not tested here. If it fails, the extension reads the conversation from the page instead, and ChatGPT may not have the text of turns far off screen.
- Every answer in a chat is worked out from everything in that chat, so a side chat that holds the whole conversation uses more of your plan per question than 0.3 did. Anthropic lists "Current conversation length" among the things that affect usage limits. [Help] Sending it once, compactly, is the trade made for better answers.

## Another way, not built yet

- claude.ai has a `continue_branch_as_new_chat` action that copies a chat up to a message into a new chat on the server, so nothing would be uploaded, and files and images would come along. It is schema only and untested, upgraded chats reject it, and the copy may show in your chat list. It could replace the compact text on claude.ai later. [Common, schema only]

## Context in 0.5, and how it compares

Sources for the reasoning. Anthropic lists "Current conversation length" among the factors that affect usage limits, and says "Content in projects is cached and counts less against your limits when reused" and "Caches expire after a period of inactivity". [Help] Models use information best when it is at the start or end of the input. [Liu]

Sizes below are characters counted by the extension, turned into tokens at roughly 4 characters per token. That ratio is a common rule of thumb, not a measurement on these models.

| Version | First side question | Each follow-up | Knows earlier parts of the chat |
|:--|:--|:--|:--|
| 0.3.1 | about 3,000 characters (about 800 tokens) | the question, in a chat that holds only this thread | No, only the message before the answer and the answer around the highlight |
| 0.4.0 | the whole chat, compacted, up to 100,000 characters (up to about 25,000 tokens) | the question, but the side chat holding the whole chat is re-read every time | Yes, all of it |
| 0.5.0 | a pack of about 700 to 7,600 characters (about 200 to 1,900 tokens) plus the question | the question, in a chat that holds only this thread | The parts that matter, picked on your computer |

How the 0.5 pack is picked, all on your computer.

- The list of your own questions in the conversation, so the side chat knows what you are learning. Up to 2,000 characters, keeping the first two and the latest when it is long.
- Your message just before the highlighted answer (up to 600 characters) and the part of that answer around the highlight (up to 2,400 characters).
- Up to three earlier passages of up to 600 characters each, ranked by BM25, a standard word-matching score, against your highlight and question. The highlighted answer itself is left out of this ranking so it is not sent twice.
- The highlighted words and your question at the very end, where models use them best. [Liu]

These limits are a judgement, not a measured optimum. They are in `ST.PACK_LIMITS` in src/core/logic.js. Word matching can miss a passage that means the same thing in other words. That is the main way the pack could leave out something useful.

Not built, for later. Putting the conversation in a claude.ai project, whose content is cached and counts less when reused [Help], might lower usage further for long study sessions. How the cache would apply to a side chat is not documented, so it was not used.

## Voice input

- claude.ai has dictation on the web. On a computer you press the mic, speak, and "your speech becomes text in the message box, where you can edit it before sending". [Academy] The tutorial doesn't give the button's label, so the extension looks for a button labelled with dictation, microphone or record, and skips voice mode. Not checked on the live page.
- ChatGPT's message box has a Dictate button, `[data-dictation-button]` with the value "idle" and the label "Dictate". [Live] What the button looks like while recording was not seen, so stopping presses the same button, or a stop button if one appears. Not tried live.
- The site may only show its microphone when its message box is empty. So the extension empties the main box first and puts your text back after. This is a precaution and was not confirmed.

## Diagrams and drawings

- Mermaid 13.0.0 (MIT) draws diagrams. It is loaded into the tab only when an answer has a diagram, runs with its strict security level, and its picture is cleaned by DOMPurify before it is shown. The library file contains no `eval` or `new Function`, which Chrome extensions don't allow. On 20 Dec 2026 the thread code drew a Mermaid flowchart correctly in a real browser (Edge), on a demo page with a mock chat. It has not yet been tried inside a real claude.ai or ChatGPT tab, where it runs in the extension's own script world.
- If Claude makes an artifact despite being asked not to, its content is kept as a code block so diagrams and drawings still show. The shape of artifact data in the conversation (`tool_use` with `input.type` and `input.content`) is assumed and not checked.

## Gemini page (checked live, structure only, 21 Dec 2026)

- A saved chat's address is `/app/<id>`. A new chat is `/app`.
- Each turn is a `div.conversation-container` with an id, holding `user-query` (your message, text in `.query-text`) and `model-response` (the answer, text in `.markdown`).
- The answer's `.markdown` has `aria-busy`, which read "false" on finished answers. Its value while Gemini is still writing was not seen.
- The message box is a Quill editor, `.ql-editor[contenteditable="true"][role="textbox"]`, labelled "Enter a prompt for Gemini". A "Send message" button appears once there is text.
- The dictation button is inside `speech-dictation-mic-button`, labelled "Dictate (⌘⇧D)".
- The temporary chat switch is inside `temp-chat-button`, labelled "Turn on temporary chat", and "Turn off temporary chat" after a click. The address stayed `/app`.
- Older turns load as you scroll up, so only loaded turns are on the page.
- Typing into the box and turning the temporary switch on and off were tried, then undone. Nothing was sent.
- 21 Dec 2026, second look. With the switch on, Gemini also shows a `.temporary-chat-card` element, which Stacks now uses as a second sign. In an active tab the switch and the message box appeared at the same moment. How Gemini behaves in a background tab that was never shown could not be checked here. Your first try on 0.6.0 failed at this step, so 0.6.1 waits longer for the switch and lets Claude answer when it can't be confirmed.

## Gemini layout and Perplexity (checked live, structure only, 21 Dec 2026)

- On Gemini the answer's `.markdown` box is the full width of the chat (1,154 px in your window). Each paragraph, heading and list inside it has a max width of 708 px and equal side margins (223 px each there), which centres the text. A plain block put between them spans the whole box, which is what your screenshot showed. 0.7.0 copies the neighbouring paragraph's side margins and max width onto the thread.
- On Perplexity the message box is a Lexical editor labelled "Ask anything…". The incognito switch is labelled "Use incognito: create anonymous sessions that aren't saved to your history and expire after 24 hours", and "Exit incognito" after a click. It was turned on and back off. No Perplexity thread was opened, so how an answer is marked up was not seen, and the helper reads it with the general layer's markers.

## DeepSeek and Grok (checked live, signed in, structure only, 21 Dec 2026)

- DeepSeek. The message box is a textarea with the placeholder "Message DeepSeek". Send is a round filled button next to it with no label. A chat's address is `/a/chat/s/<id>`. Messages sit in a virtual list (`[data-virtual-list-item-key]` > `.ds-message`). The answer is `.ds-markdown.ds-assistant-message-main-content`, and the model's thinking is another `.ds-markdown` inside `.ds-think-content`. No private or temporary chat option was found on the page.
- Grok. The message box is a textarea labelled "Ask Grok anything". The private switch is labelled "Switch to Private Chat", and "Exit Private Chat" with aria-pressed true after a click. It was turned on and back off. Send is labelled "Send" (seen signed out). No Grok answer was on screen, so how Grok marks up an answer was not seen, and Stacks reads it with common markers.

## Chrome's built-in AI (read 21 Dec 2026, used in 0.9 only, removed in 0.10 because of the download size)

- Google's Prompt API page lists Chrome 138 for extensions (Chrome 148 for web pages). It gives the calls `LanguageModel.availability()`, `LanguageModel.create()` with a download `monitor`, and `session.prompt()` / `promptStreaming()`, and asks extension developers to remove the expired `aiLanguageModelOriginTrial` permission, so no permission is listed as needed. Source developer.chrome.com/docs/ai/prompt-api.
- Hardware it lists. Windows 10 or 11, macOS 13 or later, Linux, or ChromeOS on Chromebook Plus. At least 22 GB free on the drive with the Chrome profile. A GPU with more than 4 GB of memory, or 16 GB of RAM and 4 or more CPU cores. Android and iOS aren't supported.
- Which extension contexts expose it isn't spelled out on that page. Chromium's notes say developers can check for `LanguageModel` "from extension window and worker scripts", so Stacks calls it from the background worker and the popup. Whether it works on your computer wasn't tested here, because it can't run in this test setup.
- Answers from this small model are weaker than the big chat models. That's a judgement from Google's own description of it as an on-device model, not a measurement.
