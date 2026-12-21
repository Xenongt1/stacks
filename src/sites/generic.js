// sites/generic.js: the general layer, for any page with text. It must load after every other
// site file, because it matches any page that none of them matched.
//
// It doesn't know the page, so it guesses. An "answer" is the nearest element that looks like a
// chat message (common markers such as .markdown, .prose or data-message-author-role), and failing
// that the nearest block with a few paragraphs. The conversation is whatever messages it can find
// on the page, or the page's paragraphs. The side question is answered by the site's own AI where
// Stacks can drive it (Perplexity), otherwise by the AI picked in the popup.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	const ANSWER = [
		'[data-message-author-role="assistant"]', '[data-role="assistant"]', '[data-author="assistant"]',
		'.markdown', '.prose', '[class*="markdown"]', '[class*="Markdown"]',
		'[class*="message-content"]', '[class*="answer"]', '[class*="response-content"]',
	].join(', ');
	// Thinking or reasoning panels some AIs show above the answer.
	const NOT_ANSWER = '[class*="think"], [class*="reasoning"]';
	const USER = [
		'[data-message-author-role="user"]', '[data-role="user"]', '[data-author="user"]',
		'[class*="user-message"]', '[class*="UserMessage"]', '[class*="query-text"]', '[class*="human-message"]',
	].join(', ');
	const BLOCKS = 'p, li, pre, h1, h2, h3, h4, table, blockquote';
	const SKIP = 'input, textarea, [contenteditable=""], [contenteditable="true"], nav, header, footer, [role="navigation"], [data-side-thread-host]';

	const outermost = els => els.filter(el => !els.some(o => o !== el && o.contains(el)));
	const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };

	function markedAnswers() {
		return outermost(Array.from(document.querySelectorAll(ANSWER)).filter(el => !el.closest(SKIP) && !el.closest(NOT_ANSWER) && ST.normalizeSpace(el.textContent).length > 20));
	}

	// The nearest ancestor with a few blocks of text, as a stand-in for a message.
	function blockGroup(el) {
		for (let cur = el; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
			if (cur.matches?.('main, [role="main"]')) return cur;
			const blocks = cur.querySelectorAll(BLOCKS).length;
			const len = ST.normalizeSpace(cur.textContent).length;
			if (blocks >= 2 && len >= 200) return len > 60000 ? el.closest(BLOCKS) || cur : cur;
		}
		return document.querySelector('main, [role="main"], article') || document.body;
	}

	// Sites whose own AI Stacks can ask (src/helper/helper.js). Perplexity's page was checked live
	// on 21 Dec 2026, structure only.
	// Grok's page was checked live too (signed in), but no Grok answer was on screen to see.
	const OWN_ENGINE = { 'www.perplexity.ai': 'perplexity', 'perplexity.ai': 'perplexity', 'grok.com': 'grok' };

	const site = {
		id: 'web',
		name: 'this page',
		matches: () => true,
		get ownEngine() { return OWN_ENGINE[location.hostname] || null; },
		conversationId: () => `${location.host}${location.pathname}`.replace(/[^\w.-]+/g, '_').slice(0, 120),
		answerOf(node) {
			const el = node?.nodeType === 1 ? node : node?.parentElement;
			if (!el || el.closest(SKIP)) return null;
			const marked = el.closest(ANSWER);
			if (marked) return outermost(markedAnswers()).find(a => a.contains(marked)) || marked;
			return blockGroup(el);
		},
		turnKeyOf(el) {
			if (!el) return null;
			if (el.id) return el.id;
			return `h${hash(ST.normalizeSpace(el.textContent).slice(0, 160))}`;
		},
		answersForKey(key) {
			if (!key) return [];
			const byId = document.getElementById(key);
			if (byId) return [byId];
			return markedAnswers().filter(a => site.turnKeyOf(a) === key);
		},
		allAnswers() {
			const marked = markedAnswers();
			return marked.length ? marked : [document.querySelector('main, [role="main"], article') || document.body];
		},
		promptFor(answerEl) {
			let found = null;
			for (const u of document.querySelectorAll(USER)) {
				if (u.compareDocumentPosition(answerEl) & Node.DOCUMENT_POSITION_FOLLOWING) found = u; else break;
			}
			return ST.textOf(found);
		},
		canDeleteSide: () => false,
		async deleteSide() {},
		pageSignature() {
			return `${document.querySelectorAll(ANSWER).length}:${Math.round((document.body?.textContent.length || 0) / 500)}`;
		},
		async readConversation() {
			const users = outermost(Array.from(document.querySelectorAll(USER)));
			const answers = markedAnswers();
			let items = [...users.map(el => ({ el, role: 'user' })), ...answers.map(el => ({ el, role: 'assistant' }))];
			if (answers.length) {
				items.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
			} else {
				// No messages found: use the page's paragraphs, in chunks.
				const root = document.querySelector('main, [role="main"], article') || document.body;
				items = [];
				let buf = '';
				for (const b of root.querySelectorAll('p, li, pre, h1, h2, h3, h4, blockquote')) {
					if (b.closest(SKIP)) continue;
					buf += ST.textOf(b) + '\n\n';
					if (buf.length > 1200) { items.push({ text: buf, role: 'assistant' }); buf = ''; }
				}
				if (buf.trim()) items.push({ text: buf, role: 'assistant' });
			}
			return { messages: items.map((m, i) => ({ id: `w${i}`, role: m.role, text: m.text ?? ST.textOf(m.el) })).filter(m => m.text), source: 'page' };
		},
	};

	(ST.sites = ST.sites || []).push(site);
})();
