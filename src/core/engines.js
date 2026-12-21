// engines.js: which AI answers a side question, and how to reach it from any page.
//
// A page you read (the "source") and the AI that answers (the "engine") can differ. On claude.ai
// the answer comes straight from claude.ai's own requests. Everywhere else it comes from an engine
// running in a background tab that the extension opens and drives (background.js and
// src/helper/helper.js), always in that AI's temporary or incognito mode: Claude, ChatGPT, Gemini or
// Perplexity. The engine is picked in the popup. "Auto" means the site's own AI, and nothing else:
// on a site whose AI Stacks can't drive, the thread asks you to pick one in the popup.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	ST.ENGINES = {
		claude: { name: 'Claude', label: 'Answered by Claude in a temporary chat in a background tab. Nothing was added to this page\'s chat.' },
		chatgpt: { name: 'ChatGPT', label: 'Answered by ChatGPT in a temporary chat in a background tab. Nothing was added to this page\'s chat.' },
		gemini: { name: 'Gemini', label: 'Answered by Gemini in a temporary chat in a background tab. Nothing was added to this page\'s chat.' },
		perplexity: { name: 'Perplexity', label: 'Answered by Perplexity in an incognito session in a background tab. Nothing was added to this page or your Perplexity history.' },
		grok: { name: 'Grok', label: 'Answered by Grok in a private chat in a background tab. Nothing was added to this page or your Grok history.' },
		// DeepSeek has no private chat: its side chats are saved in your DeepSeek history, so it is
		// asked only after you allow that in the popup.
		deepseek: { name: 'DeepSeek', label: 'Answered by DeepSeek in a new chat in a background tab. That side chat is saved in your DeepSeek history, as you allowed in the popup.', keepsHistory: true },
		// This site's own AI, found by guessing where its message box and answers are. Allowed per
		// site in the popup, because Stacks can't know whether the site saves the side chat.
		site: { name: 'this site\'s AI', label: 'Answered by this site\'s own AI in a new chat in a background tab, which Stacks drove by guessing its layout. That side chat may be saved in this site\'s history, as you allowed in the popup.' },
	};

	// Asks an engine through its background tab. seed goes first only when the tab is new; prompt
	// (if any) follows. Resolves with { html?, text, markdown }.
	ST.remoteAsk = function (engine, key, seed, prompt, { onPartial, onPartialHtml } = {}) {
		return new Promise((resolve, reject) => {
			if (!ST.extensionAlive()) { const e = new Error('reload'); e.kind = 'reload'; reject(e); return; }
			const name = ST.ENGINES[engine]?.name || engine;
			const port = chrome.runtime.connect({ name: 'st-ask' });
			let settled = false;
			const finish = (fn, v) => { if (settled) return; settled = true; try { port.disconnect(); } catch {} fn(v); };
			port.onMessage.addListener((m) => {
				if (m.type === 'partial') { if (m.markdown) onPartial?.(m.text || ''); else onPartialHtml?.(m.html || ''); }
				else if (m.type === 'done') finish(resolve, m);
				else if (m.type === 'error') finish(reject, Object.assign(new Error(m.message || `${name} did not answer`), { kind: m.kind || 'helper' }));
			});
			port.onDisconnect.addListener(() => finish(reject, Object.assign(new Error('The background helper stopped. Try again'), { kind: 'helper' })));
			port.postMessage({ type: 'ask', engine, key, seed, prompt, origin: location.origin });
		});
	};

	// A key per thread. Its first part names the conversation, so background.js keeps only one
	// helper tab per conversation and engine.
	ST.helperKeyFor = function (engine, thread) {
		const clean = s => String(s || '').replace(/[^\w]/g, '');
		return `${engine.slice(0, 2)}-${clean(thread.convId).slice(-8) || 'page'}-${clean(thread.id).slice(0, 12)}`;
	};

	ST.remoteThreadSend = function (engine) {
		return async (thread, msg, cb = {}) => {
			if (ST.ENGINES[engine]?.keepsHistory && !cb.settings?.allowHistory?.[engine]) {
				throw Object.assign(new Error(`${ST.ENGINES[engine].name} has no private chat, so a side chat there would be saved in your ${ST.ENGINES[engine].name} history. Nothing was sent. To allow it, tick the box in the Stacks popup, or pick another AI there`), { kind: 'needs-consent' });
			}
			return sendVia(engine, thread, msg, cb);
		};
	};

	async function sendVia(engine, thread, msg, { onPartial, onPartialHtml } = {}) {
		thread.engine = engine;
		const key = ST.helperKeyFor(engine, thread);
		const r = msg.first
			? await ST.remoteAsk(engine, key, msg.first, null, { onPartial, onPartialHtml })
			: await ST.remoteAsk(engine, key, await msg.restartSeed(), msg.followUp, { onPartial, onPartialHtml });
		return r.markdown
			? { response: r.text || '', sent: msg.first || msg.followUp }
			: { response: r.text || '', html: r.html || '', sent: msg.first || msg.followUp };
	}

	// Which engine answers a thread on this site. A thread keeps the engine it started with.
	ST.engineFor = function (site, thread, settings = {}) {
		if (thread?.engine && ST.ENGINES[thread.engine]) return thread.engine;
		if (thread?.exchanges?.length && site.ownEngine) return site.ownEngine; // threads from 0.5
		const chosen = settings.engine;
		if (chosen && chosen !== 'auto' && chosen !== 'site' && ST.ENGINES[chosen]) return chosen;
		if (site.ownEngine) return site.ownEngine;
		if (settings.allowAuto?.[location.origin]) return 'site';
		return null;
	};

	ST.NO_ENGINE_TEXT = 'Stacks hasn\'t been set up for this site\'s own AI. In the Stacks popup (the Stacks icon in the toolbar), tick Try this site\'s own AI, or pick another AI there, then ask again';

	// { engine, threadSend, modeLabel, sideUrl } for a thread on this site.
	ST.answererFor = function (site, thread, settings) {
		const engine = ST.engineFor(site, thread, settings);
		if (!engine) {
			return {
				engine: null,
				threadSend: async () => { throw Object.assign(new Error(ST.NO_ENGINE_TEXT), { kind: 'no-engine' }); },
				modeLabel: () => '',
				sideUrl: () => '',
			};
		}
		if (site.directEngine === engine && site.threadSend) {
			return { engine, threadSend: site.threadSend.bind(site), modeLabel: site.modeLabel, sideUrl: site.sideUrl };
		}
		return {
			engine,
			threadSend: ST.remoteThreadSend(engine),
			modeLabel: (t) => {
				if (!t.exchanges.length) return '';
				const e = ST.ENGINES[t.engine] ? t.engine : engine;
				return ST.ENGINES[e].label;
			},
			sideUrl: () => '',
		};
	};
})();
