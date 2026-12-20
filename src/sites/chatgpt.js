// sites/chatgpt.js: how the extension reads and asks on chatgpt.com. EXPERIMENTAL.
//
// Reading uses ChatGPT's page. The selectors were checked on a real chatgpt.com chat on 20 Dec 2026
// (structure only, no text was read): every turn is [data-turn-key]; the user's message is
// [data-conversation-role="user"]; the answer's text is [data-markdown-text-style="assistant-message"];
// a finished turn carries data-talvt-turn-state="complete"; the composer is a ProseMirror
// [role="textbox"][data-composer-markdown] labelled "Ask ChatGPT".
//
// Asking: ChatGPT has no side-question feature we know of, and its private API needs tokens a page
// script can't make, so the extension opens one background tab with a ChatGPT
// temporary chat (not saved to your history), sends it a small context pack and then follow-ups, and
// reads the answers back. See src/core/pack.js, src/helper/chatgpt-helper.js and background.js.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	const ANSWER = '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"] .markdown';
	const USER = '[data-conversation-role="user"], [data-message-author-role="user"]';

	// Talks to the background tab through background.js. seed is sent first only when the tab is
	// new; prompt (if any) follows. Resolves with the answer to prompt (or to seed when no prompt).
	function helperAsk(key, seed, prompt, onPartialHtml) {
		return new Promise((resolve, reject) => {
			if (!ST.extensionAlive()) { const e = new Error('reload'); e.kind = 'reload'; reject(e); return; }
			const port = chrome.runtime.connect({ name: 'st-ask' });
			let settled = false;
			const finish = (fn, v) => { if (settled) return; settled = true; try { port.disconnect(); } catch {} fn(v); };
			port.onMessage.addListener((m) => {
				if (m.type === 'partial') onPartialHtml?.(m.html || '');
				else if (m.type === 'done') finish(resolve, m);
				else if (m.type === 'error') finish(reject, Object.assign(new Error(m.message || 'ChatGPT did not answer'), { kind: m.kind || 'helper' }));
			});
			port.onDisconnect.addListener(() => finish(reject, Object.assign(new Error('The background helper stopped. Try again'), { kind: 'helper' })));
			port.postMessage({ type: 'ask', key, seed, prompt });
		});
	}

	// The conversation from the page, turn by turn. ChatGPT may leave turns far off screen
	// without their text, so this is the fallback when the conversation request below fails.
	function readFromPage() {
		const messages = [];
		for (const turn of document.querySelectorAll('[data-turn-key]')) {
			const k = turn.getAttribute('data-turn-key');
			const u = turn.querySelector(USER), a = turn.querySelector(ANSWER);
			if (u && ST.textOf(u)) messages.push({ id: `${k}:u`, role: 'user', text: ST.textOf(u) });
			if (a && ST.textOf(a)) messages.push({ id: `${k}:a`, role: 'assistant', text: ST.textOf(a) });
		}
		return messages;
	}

	// ChatGPT's own conversation request, used by its web page. NOT tested here: the request and
	// its answer's shape come from how ChatGPT's site has long worked, and may have changed.
	async function readFromApi(conv) {
		const session = await fetch('/api/auth/session', { credentials: 'include' }).then(r => (r.ok ? r.json() : null));
		const token = session?.accessToken;
		if (!token) throw new Error('no session token');
		const res = await fetch(`/backend-api/conversation/${conv}`, { credentials: 'include', headers: { authorization: `Bearer ${token}` } });
		if (!res.ok) throw new Error(`conversation request failed (${res.status})`);
		const data = await res.json();
		const out = [];
		for (let id = data.current_node; id && data.mapping?.[id]; id = data.mapping[id].parent) {
			const msg = data.mapping[id].message;
			const role = msg?.author?.role;
			if (role !== 'user' && role !== 'assistant') continue;
			if (msg.metadata?.is_visually_hidden_from_conversation) continue;
			const parts = (msg.content?.parts || []).filter(p => typeof p === 'string');
			const text = parts.join('\n').trim();
			if (text) out.unshift({ id: msg.id || id, role, text });
		}
		if (!out.length) throw new Error('empty conversation');
		return out;
	}

	const site = {
		id: 'chatgpt',
		name: 'ChatGPT',
		matches: () => location.hostname === 'chatgpt.com' || location.hostname === 'chat.openai.com',
		ANSWER,
		conversationId: () => location.pathname.match(/\/c\/([0-9a-z-]{20,})/i)?.[1] ?? null,
		answerOf(node) {
			const el = node?.nodeType === 1 ? node : node?.parentElement;
			return el?.closest?.(ANSWER) ?? null;
		},
		turnKeyOf: el => el?.closest?.('[data-turn-key]')?.getAttribute('data-turn-key') ?? el?.closest?.('[data-message-id]')?.getAttribute('data-message-id') ?? null,
		answersForKey(key) {
			if (!key) return [];
			const rows = document.querySelectorAll(`[data-turn-key="${CSS.escape(key)}"], [data-message-id="${CSS.escape(key)}"]`);
			return Array.from(rows).flatMap(r => Array.from(r.querySelectorAll(ANSWER)));
		},
		allAnswers: () => Array.from(document.querySelectorAll(ANSWER)),
		promptFor(answerEl) {
			const turn = answerEl.closest('[data-turn-key]');
			const inTurn = turn?.querySelector(USER);
			if (inTurn) return ST.textOf(inTurn);
			let found = null;
			for (const u of document.querySelectorAll(USER)) {
				if (u.compareDocumentPosition(answerEl) & Node.DOCUMENT_POSITION_FOLLOWING) found = u; else break;
			}
			return ST.textOf(found);
		},
		modeLabel: t => (t.exchanges.length ? 'Answered in a ChatGPT temporary chat in a background tab. Nothing was added to this chat.' : ''),
		sideUrl: () => '',
		canDeleteSide: () => false,
		async deleteSide() {},

		pageSignature() {
			const rows = document.querySelectorAll('[data-turn-key]');
			const last = rows.length ? rows[rows.length - 1].getAttribute('data-turn-key') : '';
			return `${rows.length}:${last}`;
		},

		async readConversation(conv) {
			try {
				return { messages: await readFromApi(conv), source: 'api' };
			} catch (e) {
				console.debug('[SideThread] reading the conversation from the page instead:', e.message);
				return { messages: readFromPage(), source: 'page' };
			}
		},

		// Each thread uses a ChatGPT temporary chat in a background tab. Its first message is the
		// context pack; follow-ups send only the question (the pack is resent only if the tab was
		// closed). Only one such tab per conversation is kept open.
		async threadSend(thread, msg, { onPartialHtml }) {
			const key = `t-${String(thread.convId).replace(/[^\w]/g, '').slice(0, 8)}-${thread.id.replace(/[^\w]/g, '').slice(0, 12)}`;
			const r = msg.first
				? await helperAsk(key, msg.first, null, onPartialHtml)
				: await helperAsk(key, await msg.restartSeed(), msg.followUp, onPartialHtml);
			return { response: r.text || '', html: r.html || '', sent: msg.first || msg.followUp };
		},
	};

	(ST.sites = ST.sites || []).push(site);
})();
