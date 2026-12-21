# First real test, about 20 minutes

Open Chrome's console on the tab you are testing (F12, then Console) and type `SideThread` in its filter box. Every step the extension takes is logged there. If anything goes wrong, those lines are what to send back.

## A. It loads

1. Install as the README says, then reload a claude.ai chat.
2. The console shows `[SideThread] ready claude 0.10.0`.

## B. Inline thread on claude.ai

1. Use a chat with several of Claude's answers. Note the last message.
2. Select a sentence in an answer. A small **Ask** button appears at the end of the selection. Press it and the thread slides open right under that paragraph.
3. Ask a question that needs something said earlier in the chat. The console line starting "new side thread" says how many characters were sent. It should be a few thousand, not tens of thousands. The answer should still know the earlier part.
4. Ask a follow-up. It should answer faster than the first one.
5. Press **Close** (or Esc). The chat should look as before, with no new message and no "1 / 2" arrows, also after a reload. No new chat should appear in your chat list.
6. Highlight another sentence and ask. This starts its own small side chat.

## C. Tables, diagrams and drawings

1. Ask for "a table with three columns", "a short code example" and "the formula". Tables should be ruled, code should sit in a box with a Copy button, and maths should show as formulas.
2. Ask "draw this as a diagram". A picture should appear, with "Show diagram code" under it. If the code shows instead of a picture, send the console lines.
3. Ask "draw a simple SVG of this". The drawing should appear as a picture.

## D. Voice

1. In a thread, press the microphone. On claude.ai and ChatGPT the site's own voice input should start, and the browser may ask to use the microphone.
2. Say a short question, then press the square to stop. Your words should appear in the thread's box, not be sent. Whatever you had typed in the main message box should be back as it was.
3. If the site's button wasn't used, the console says so, and Chrome's speech recognition is used instead.

## E. Reopening and saved data

1. After closing, the sentence keeps a light mark. Click it and the thread opens again with its history.
2. Reload the page and click it again. It should still open.

## F. ChatGPT (experimental)

1. Open a ChatGPT chat with a few answers and reload it.
2. Select a sentence, press **Ask**, and ask something. A background tab with a ChatGPT temporary chat appears. Leave it alone. The answer should appear in the thread.
3. Ask a follow-up, then highlight another sentence and ask. The second thread replaces the first background tab with a new one.
4. If nothing comes back within a minute, look at the background tab and send the console lines from both tabs.

## G. Gemini (new in 0.6)

1. Open a Gemini chat with a few answers and reload it. The console shows `[SideThread] ready gemini 0.10.0`.
2. Select a sentence in an answer and press **Ask**. The thread should line up with the answer's text, not stretch to the left. Ask something. A background tab opens Gemini, turns on its temporary chat and asks there. Leave it alone.
3. Check that no new chat appears in your Gemini history. If Gemini's temporary chat switch can't be turned on, the thread says so and nothing is sent.

## H. Any other site (new in 0.6)

1. On Perplexity, select part of an answer and press **Ask**. Perplexity answers in an incognito session in a background tab. On DeepSeek, Grok, Copilot, Mistral, Poe or Google AI Studio, the thread asks you to pick who answers in the popup.
2. On any other site, open the Stacks popup, press **Turn on**, allow the site in Chrome's prompt, then try the same.
3. In the popup, set **Who answers** to ChatGPT or Gemini and start a new thread. It should be answered there instead.
4. If the thread opens under the wrong part of the page, send the console lines and the site's address.

## I. Grok and DeepSeek (new in 0.8)

1. On grok.com, select part of an answer and press **Ask**. A background tab opens Grok, turns on Private Chat and asks there. Check that nothing new appears in your Grok history.
2. On chat.deepseek.com, select part of an answer and press **Ask**. The thread should say that DeepSeek has no private chat and that nothing was sent.
3. If you're happy for DeepSeek side chats to appear in your DeepSeek history, tick the box in the popup and ask again. A background tab opens DeepSeek and asks there.
4. If an answer never comes back, open the background tab, look at what happened, and send the console lines from both tabs.

## J. Any chat site (new in 0.9)

1. Open a chat site Stacks doesn't know (for example chat.mistral.ai or poe.com, or another site turned on from the popup). In the popup, tick Try this site's own AI. Select part of an answer and ask. A background tab opens that site and asks there. Check the site's history afterwards, because Stacks can't know whether it keeps that chat.
2. If the answer never comes or the wrong text comes back, Stacks guessed the layout wrong. Send the console lines from the background tab and the site's address.

## K. Speed, the list and the shortcut (new in 0.10)

1. On Gemini or ChatGPT, highlight a sentence and wait a few seconds before pressing Ask. A background tab should already be open for that AI. Ask. The answer should start sooner than in 0.9, with no new tab opening.
2. On Gemini, the thread should sit in the same column as the paragraph above it, not off to one side. If it doesn't, send a screenshot and the window width.
3. Select text and press Alt+S (Option+S on a Mac). The thread opens.
4. After asking in two threads, a small button with the number 2 shows at the right side of the page. Close both threads, open the list and pick one. The page scrolls to it and opens it.
5. In the popup, untick Show the list of side threads. The button goes away.
