// pack.js: how a side question is sent (v0.5).
// Each inline thread has its own small side chat. Its first message is a context pack built on
// your computer (see ST.buildPack in logic.js); follow-ups send only the question. Reading the
// conversation to build the pack downloads it, but costs nothing from your plan.
// The site file supplies readConversation() and pageSignature(); who answers comes from
// ST.answererFor in src/core/engines.js.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});
	const log = (...a) => console.debug('[SideThread]', ...a);

	// The conversation, read again only when the page shows new messages.
	const cache = new Map(); // conv -> { sig, messages }
	async function messagesFor(site, conv) {
		const sig = site.pageSignature();
		const c = cache.get(conv);
		if (c && c.sig === sig) return c.messages;
		const { messages } = await site.readConversation(conv);
		cache.set(conv, { sig, messages });
		return messages;
	}

	ST.pack = {
		messagesFor,
		async ask(site, thread, question, { domAnswerText = '', onPartial, onPartialHtml, settings } = {}) {
			const conv = thread.convId;
			if (!settings) { try { settings = await ST.store.getSettings(); } catch { settings = {}; } }
			const answerer = ST.answererFor(site, thread, settings);
			if (answerer.engine) thread.engine = answerer.engine;
			let ctxCache = null;
			const ctx = async () => {
				if (ctxCache) return ctxCache;
				let messages = [];
				try { messages = await messagesFor(site, conv); } catch (e) { log('could not read the conversation; using the page only', e); }
				ctxCache = ST.contextFor(messages, { quote: thread.quote, question, domAnswerText });
				return ctxCache;
			};
			const earlier = thread.exchanges.map(e => ({ question: e.question, response: e.response || '', text: e.html ? e.html.replace(/<[^>]+>/g, ' ') : '' }));
			let r;
			if (!thread.exchanges.length) {
				const text = ST.buildPack({ ...(await ctx()), quote: thread.quote, question });
				log(`new side thread: sending ${text.length} characters of context and question`);
				r = await answerer.threadSend(thread, { first: text }, { onPartial, onPartialHtml, settings });
				r.sent = text;
			} else {
				r = await answerer.threadSend(thread, {
					followUp: question,
					// Used only if the thread's side chat is gone: start a new one with the same small
					// pack plus this thread's earlier questions and answers.
					restartWithQuestion: async () => ST.buildPack({ ...(await ctx()), quote: thread.quote, question, earlier }),
					restartSeed: async () => ST.buildPack({ ...(await ctx()), quote: thread.quote, earlier, restart: true }),
				}, { onPartial, onPartialHtml, settings });
				r.sent = r.sent || question;
			}
			thread.mode = 'pack';
			return r;
		},
	};
})();
