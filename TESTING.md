# First real test, about 20 minutes

Open Chrome's console on the tab you are testing (F12, then Console) and type `SideThread` in its filter box. Every step the extension takes is logged there. If anything goes wrong, those lines are what to send back.

## A. It loads

1. Install as the README says, then reload a claude.ai chat.
2. The console shows `[SideThread] ready claude 0.5.0`.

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
