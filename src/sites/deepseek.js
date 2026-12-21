// sites/deepseek.js: reading DeepSeek (chat.deepseek.com).
// Checked on a real DeepSeek chat on 21 Dec 2026, structure only, no message text read. Messages
// sit in a virtual list ([data-virtual-list-item-key] > .ds-message). The answer is
// .ds-markdown.ds-assistant-message-main-content; the model's thinking is another .ds-markdown
// inside .ds-think-content and is left out; a .ds-message without the answer part is your message.
// DeepSeek has no private or temporary chat, so asking DeepSeek saves side chats in your DeepSeek
// history, and Stacks does that only after you allow it in the popup (src/core/engines.js).
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	const ANSWER = '.ds-markdown.ds-assistant-message-main-content';
	const MSG = '.ds-message';
	const isUser = m => !m.querySelector(ANSWER) && !m.querySelector('.ds-think-content');
	const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };

	const site = {
		id: 'deepseek',
		name: 'DeepSeek',
		matches: () => location.hostname === 'chat.deepseek.com',
		ANSWER,
		ownEngine: 'deepseek',
		conversationId: () => location.pathname.match(/\/chat\/s\/([0-9a-z-]{8,})/i)?.[1] ?? (location.hostname === 'chat.deepseek.com' ? 'unsaved' : null),
		answerOf(node) {
			const el = node?.nodeType === 1 ? node : node?.parentElement;
			return el?.closest?.(ANSWER) ?? null;
		},
		// The list's own keys are positions, so the answer's opening words name it instead.
		turnKeyOf: el => (el ? `d${hash(ST.normalizeSpace(el.textContent).slice(0, 160))}` : null),
		answersForKey: key => Array.from(document.querySelectorAll(ANSWER)).filter(a => site.turnKeyOf(a) === key),
		allAnswers: () => Array.from(document.querySelectorAll(ANSWER)),
		promptFor(answerEl) {
			let found = null;
			for (const m of document.querySelectorAll(MSG)) {
				if (!isUser(m)) continue;
				if (m.compareDocumentPosition(answerEl) & Node.DOCUMENT_POSITION_FOLLOWING) found = m; else break;
			}
			return ST.textOf(found);
		},
		canDeleteSide: () => false,
		async deleteSide() {},
		pageSignature: () => `${document.querySelectorAll(MSG).length}:${document.querySelectorAll(ANSWER).length}`,
		async readConversation() {
			const messages = [];
			let i = 0;
			for (const m of document.querySelectorAll(MSG)) {
				const a = m.querySelector(ANSWER);
				const text = a ? ST.textOf(a) : (isUser(m) ? ST.textOf(m) : '');
				if (text) messages.push({ id: `d${i++}`, role: a ? 'assistant' : 'user', text });
			}
			return { messages, source: 'page' };
		},
	};

	(ST.sites = ST.sites || []).push(site);
})();
