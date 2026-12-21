// sites/gemini.js: reading Gemini (gemini.google.com).
// Selectors checked on a real Gemini chat on 21 Dec 2026, structure only, no message text read.
// Each turn is a div.conversation-container with an id, holding user-query (your message, text in
// .query-text) and model-response (the answer, text in .markdown). Gemini loads older turns only
// as you scroll up, so the context pack sees the turns the page has loaded.
// Asking: by default a Gemini temporary chat in a background tab answers (src/helper/helper.js).
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	const ANSWER = 'model-response .markdown';
	const USER = 'user-query .query-text';
	const TURN = '.conversation-container';

	const site = {
		id: 'gemini',
		name: 'Gemini',
		matches: () => location.hostname === 'gemini.google.com',
		ANSWER,
		ownEngine: 'gemini',
		// /app/<id> for a saved chat. A new or temporary chat has no id, so its threads share one slot.
		conversationId: () => (location.pathname.match(/\/app\/([0-9a-z_-]{8,})/i)?.[1] ?? (location.pathname.startsWith('/app') || location.pathname.startsWith('/gem') ? 'unsaved' : null)),
		answerOf(node) {
			const el = node?.nodeType === 1 ? node : node?.parentElement;
			return el?.closest?.(ANSWER) ?? null;
		},
		turnKeyOf: el => el?.closest?.(TURN)?.id || null,
		answersForKey(key) {
			if (!key) return [];
			const turn = document.getElementById(key);
			return turn ? Array.from(turn.querySelectorAll(ANSWER)) : [];
		},
		allAnswers: () => Array.from(document.querySelectorAll(ANSWER)),
		promptFor(answerEl) {
			const inTurn = answerEl.closest(TURN)?.querySelector(USER);
			return ST.textOf(inTurn);
		},
		canDeleteSide: () => false,
		async deleteSide() {},
		pageSignature() {
			const turns = document.querySelectorAll(TURN);
			return `${turns.length}:${turns[turns.length - 1]?.id || ''}:${document.querySelectorAll(ANSWER).length}`;
		},
		async readConversation() {
			const messages = [];
			for (const turn of document.querySelectorAll(TURN)) {
				const u = turn.querySelector(USER), a = turn.querySelector(ANSWER);
				if (u && ST.textOf(u)) messages.push({ id: `${turn.id}:u`, role: 'user', text: ST.textOf(u) });
				if (a && ST.textOf(a)) messages.push({ id: `${turn.id}:a`, role: 'assistant', text: ST.textOf(a) });
			}
			return { messages, source: 'page' };
		},
	};

	(ST.sites = ST.sites || []).push(site);
})();
