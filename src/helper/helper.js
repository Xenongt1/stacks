// helper.js: the background-tab side of asking an engine. In a tab the extension opened (a
// temporary chat on ChatGPT or Gemini), it types the prompt it is given, sends it, and passes the
// answer back as it is written. Claude's helper uses claude.ai's own requests instead of typing
// (src/sites/claude.js). Helpers never run in your own tabs, only in tabs opened with #st-helper=.
// EXPERIMENTAL. The selectors were checked on the live pages (ChatGPT 20 Dec, Gemini 21 Dec 2026,
// structure only), but sending through them has not been tried there.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const log = (...a) => console.debug('[SideThread helper]', ...a);

	ST.helperSenders = ST.helperSenders || {};

	// ======== ChatGPT ========
	// Checked on chatgpt.com on 20 Dec 2026 (see src/sites/chatgpt.js).
	const COMPOSER = '.ProseMirror[contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"], #prompt-textarea';
	const ANSWER = '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]';
	// Not checked live: only seen with text typed in. Used only if Enter didn't send.
	const SEND = 'button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label*="Send"]';
	const STOP = 'button[data-testid="stop-button"], button[aria-label*="Stop"]';

	// The key of a helper tab. bootstrap.js saves it early on the big sites; on other sites the
	// address still holds it when this runs. background.js only answers a key from the tab it opened.
	ST.helperKey = function () {
		try {
			const saved = sessionStorage.getItem('st-helper-key');
			if (saved) return saved;
			const m = location.hash.match(/^#st-helper=([\w-]{8,80})$/);
			if (m) { sessionStorage.setItem('st-helper-key', m[1]); return m[1]; }
		} catch { /* storage blocked */ }
		return null;
	};

	async function waitFor(fn, ms, every = 250) {
		const end = Date.now() + ms;
		for (;;) {
			const v = fn();
			if (v) return v;
			if (Date.now() > end) return null;
			await sleep(every);
		}
	}

	// The answer as HTML, without ChatGPT's own buttons, icons and the visual copy of maths
	// (the MathML copy is kept).
	ST.helperCleanHtml = function (el) {
		const c = el.cloneNode(true);
		for (const x of c.querySelectorAll('button, svg, style, script, .katex-html, [data-markdown-copy="exclude"], [aria-hidden="true"], mat-icon, source-footnote, sources-carousel-inline, source-inline-chip')) x.remove();
		return c.innerHTML;
	};

	function typeInto(box, text) {
		box.focus();
		try {
			document.execCommand('selectAll', false);
			if (document.execCommand('insertText', false, text)) return true;
		} catch { /* fall through */ }
		const dt = new DataTransfer();
		dt.setData('text/plain', text);
		box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		return true;
	}

	function pressEnter(box) {
		for (const type of ['keydown', 'keypress', 'keyup']) {
			box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
		}
	}

	ST.helperSend = async function (prompt, onPartial, { timeoutMs = 180000, stableMs = 4000 } = {}) {
		onPartial = onPartial || (() => {});
		const box = await waitFor(() => document.querySelector(COMPOSER), 25000);
		if (!box) throw Object.assign(new Error('Could not find ChatGPT\'s message box in the helper tab. Are you signed in to ChatGPT?'), { kind: 'helper' });
		const before = document.querySelectorAll(ANSWER).length;
		typeInto(box, prompt);
		await sleep(200);
		pressEnter(box);
		await sleep(900);
		if (ST.textOf(box).trim() && document.querySelectorAll(ANSWER).length === before) {
			const btn = document.querySelector(SEND);
			if (btn && !btn.disabled) btn.click();
		}
		const started = await waitFor(() => document.querySelectorAll(ANSWER).length > before, 30000, 300);
		if (!started) throw Object.assign(new Error('ChatGPT did not start answering in the helper tab'), { kind: 'helper' });
		const end = Date.now() + timeoutMs;
		let last = '', lastChange = Date.now();
		for (;;) {
			const all = document.querySelectorAll(ANSWER);
			const el = all[all.length - 1];
			const html = el ? ST.helperCleanHtml(el) : '';
			if (html !== last) { last = html; lastChange = Date.now(); onPartial?.(html); }
			const state = el?.closest('[data-turn-key]')?.querySelector('[data-talvt-turn-state]')?.getAttribute('data-talvt-turn-state');
			const stopping = !!document.querySelector(STOP);
			if (el && ST.textOf(el) && ((state === 'complete' && !stopping) || (!stopping && Date.now() - lastChange > stableMs))) {
				return { html: last, text: ST.textOf(el) };
			}
			if (Date.now() > end) throw Object.assign(new Error('ChatGPT took too long to answer'), { kind: 'timeout' });
			await sleep(400);
		}
	};

	ST.helperSenders.chatgpt = (prompt, onPartial) => ST.helperSend(prompt, html => onPartial({ html }));
	ST.helperSenders.chatgpt.prepare = async () => { await waitFor(() => document.querySelector(COMPOSER), 25000); };

	// ======== Gemini ========
	// Checked on gemini.google.com on 21 Dec 2026, structure only. The message box is a Quill editor
	// labelled "Enter a prompt for Gemini"; Send appears as "Send message" once there is text; the
	// answer is model-response .markdown, whose aria-busy is false when it is finished; the
	// temporary chat switch is labelled "Turn on temporary chat", then "Turn off temporary chat".
	const G = {
		composer: '.ql-editor[contenteditable="true"][role="textbox"], rich-textarea [contenteditable="true"]',
		send: 'button[aria-label="Send message"], button[aria-label^="Send"]',
		stop: 'button[aria-label^="Stop"]',
		temp: 'temp-chat-button button, button.temp-chat-button',
		tempCard: '.temporary-chat-card',
		answer: 'model-response .markdown, model-response message-content',
	};
	let geminiSent = false;
	const geminiTempBtn = () => document.querySelector(G.temp) || Array.from(document.querySelectorAll('button')).find(b => /temporary chat/i.test(b.getAttribute('aria-label') || ''));
	const geminiLabel = () => geminiTempBtn()?.getAttribute('aria-label') || '';
	const geminiTempOn = () => /turn off temporary/i.test(geminiLabel()) || !!document.querySelector(G.tempCard);
	// Turns the temporary chat on and confirms it. Runs while the tab is kept ready (prepare), so a
	// question doesn't wait for it; it runs again before sending if it hadn't finished.
	let geminiPrivOk = false;
	async function geminiPrivate() {
		if (geminiPrivOk && geminiTempOn()) return;
		await waitFor(() => geminiTempBtn() || geminiTempOn(), 20000, 300);
		if (!geminiTempOn() && geminiTempBtn()) {
			log('turning on Gemini temporary chat; switch label:', geminiLabel());
			geminiTempBtn().click();
			await waitFor(geminiTempOn, 12000, 250);
		}
		if (!geminiTempOn()) {
			log('Gemini temporary chat not confirmed; switch', geminiTempBtn() ? `label "${geminiLabel()}"` : 'not found');
			throw Object.assign(new Error('Could not switch Gemini to a temporary chat, so nothing was sent'), { kind: 'no-temp' });
		}
		geminiPrivOk = true;
	}
	ST.geminiSend = async function (prompt, onPartial, { timeoutMs = 180000, stableMs = 5000 } = {}) {
		onPartial = onPartial || (() => {});
		const box = await waitFor(() => document.querySelector(G.composer), 25000);
		if (!box) throw Object.assign(new Error('Could not find Gemini\'s message box in the helper tab. Are you signed in to Gemini?'), { kind: 'helper' });
		// Side chats must stay out of your Gemini history. If the temporary chat switch can't be
		// turned on and confirmed, nothing is sent (kind 'no-temp').
		// In a background tab Gemini can draw the switch later than the message box, so wait for it.
		// "On" is confirmed by the switch's label or by the temporary chat card Gemini shows
		// (both seen live on 21 Dec 2026).
		if (!geminiSent) await geminiPrivate();
		else if (/turn on temporary/i.test(geminiLabel())) {
			throw Object.assign(new Error('Gemini left the temporary chat, so nothing was sent'), { kind: 'side-gone' });
		}
		const before = document.querySelectorAll('model-response').length;
		typeInto(box, prompt);
		const btn = await waitFor(() => { const b = document.querySelector(G.send); return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' ? b : null; }, 5000, 150);
		if (btn) btn.click(); else pressEnter(box);
		geminiSent = true;
		const started = await waitFor(() => document.querySelectorAll('model-response').length > before, 30000, 300);
		if (!started) throw Object.assign(new Error('Gemini did not start answering in the helper tab'), { kind: 'helper' });
		const end = Date.now() + timeoutMs;
		let last = '', lastChange = Date.now();
		for (;;) {
			const responses = document.querySelectorAll('model-response');
			const el = responses[responses.length - 1]?.querySelector(G.answer);
			const html = el ? ST.helperCleanHtml(el) : '';
			if (html !== last) { last = html; lastChange = Date.now(); onPartial({ html }); }
			const busy = el?.getAttribute('aria-busy') === 'true';
			const stopping = !!document.querySelector(G.stop);
			if (el && ST.textOf(el) && !stopping && (el.getAttribute('aria-busy') === 'false' ? Date.now() - lastChange > 800 : !busy && Date.now() - lastChange > stableMs)) {
				return { html: last, text: ST.textOf(el) };
			}
			if (Date.now() > end) throw Object.assign(new Error('Gemini took too long to answer'), { kind: 'timeout' });
			await sleep(400);
		}
	};
	ST.helperSenders.gemini = (prompt, onPartial) => ST.geminiSend(prompt, onPartial);
	ST.helperSenders.gemini.prepare = async () => { if (await waitFor(() => document.querySelector(G.composer), 25000)) await geminiPrivate(); };

	// ======== Perplexity ========
	// Checked on www.perplexity.ai on 21 Dec 2026, structure only, home page only. The message box is
	// a Lexical editor labelled "Ask anything…"; the incognito switch is labelled "Use incognito: …",
	// then "Exit incognito". How an answer is marked up was NOT checked (no thread was opened), so
	// the answer is read with the general layer's markers (.prose and similar).
	const P = {
		composer: '[contenteditable="true"][data-lexical-editor="true"], [contenteditable="true"][role="textbox"]',
		send: 'button[aria-label="Submit"], button[aria-label^="Submit"], button[type="submit"]',
		stop: 'button[aria-label^="Stop"], button[aria-label*="Stop generating"]',
		answer: '.prose, [id^="markdown-content"], [class*="markdown"]',
	};
	let perplexitySent = false;
	const pIncog = () => Array.from(document.querySelectorAll('button')).find(b => /incognito/i.test(b.getAttribute('aria-label') || ''));
	const pIncogOn = () => /^exit incognito/i.test(pIncog()?.getAttribute('aria-label') || '');
	async function perplexityPrivate() {
		if (pIncogOn()) return;
		await waitFor(() => pIncog(), 15000, 300);
		if (!pIncogOn() && pIncog()) { pIncog().click(); await waitFor(pIncogOn, 10000, 250); }
		if (!pIncogOn()) throw Object.assign(new Error('Could not switch Perplexity to incognito, so nothing was sent'), { kind: 'no-temp' });
	}
	ST.perplexitySend = async function (prompt, onPartial, { timeoutMs = 180000, stableMs = 5000 } = {}) {
		onPartial = onPartial || (() => {});
		const box = await waitFor(() => document.querySelector(P.composer), 25000);
		if (!box) throw Object.assign(new Error('Could not find Perplexity\'s message box in the helper tab. Are you signed in to Perplexity?'), { kind: 'helper' });
		if (!perplexitySent) await perplexityPrivate();
		const count = () => document.querySelectorAll(P.answer).length;
		const before = count();
		typeInto(document.querySelector(P.composer) || box, prompt);
		await sleep(300);
		const btn = document.querySelector(P.send);
		if (btn && !btn.disabled) btn.click(); else pressEnter(box);
		perplexitySent = true;
		const started = await waitFor(() => count() > before, 40000, 400);
		if (!started) throw Object.assign(new Error('Perplexity did not start answering in the helper tab'), { kind: 'helper' });
		const end = Date.now() + timeoutMs;
		let last = '', lastChange = Date.now();
		for (;;) {
			const all = document.querySelectorAll(P.answer);
			const el = all[all.length - 1];
			const html = el ? ST.helperCleanHtml(el) : '';
			if (html !== last) { last = html; lastChange = Date.now(); onPartial({ html }); }
			if (el && ST.textOf(el) && !document.querySelector(P.stop) && Date.now() - lastChange > stableMs) return { html: last, text: ST.textOf(el) };
			if (Date.now() > end) throw Object.assign(new Error('Perplexity took too long to answer'), { kind: 'timeout' });
			await sleep(400);
		}
	};
	ST.helperSenders.perplexity = (prompt, onPartial) => ST.perplexitySend(prompt, onPartial);
	ST.helperSenders.perplexity.prepare = async () => { if (await waitFor(() => document.querySelector(P.composer), 25000)) await perplexityPrivate(); };

	// ======== a typing helper for other sites ========
	// cfg: { name, composer, send, stop, answer, priv: { find(), isOn() } | null }. When priv is
	// given, its private mode must be on before anything is sent.
	ST.makeTypingSender = function (cfg) {
		let sentOnce = false;
		const goPrivate = async () => {
			if (cfg.priv.isOn()) return;
			await waitFor(() => cfg.priv.find() || cfg.priv.isOn(), 15000, 300);
			if (!cfg.priv.isOn() && cfg.priv.find()) { cfg.priv.find().click(); await waitFor(cfg.priv.isOn, 10000, 250); }
			if (!cfg.priv.isOn()) throw Object.assign(new Error(`Could not switch ${cfg.name} to a private chat, so nothing was sent`), { kind: 'no-temp' });
		};
		const send = async function (prompt, onPartial, { timeoutMs = 180000, stableMs = 5000 } = {}) {
			onPartial = onPartial || (() => {});
			const box = await waitFor(() => document.querySelector(cfg.composer), 25000);
			if (!box) throw Object.assign(new Error(`Could not find ${cfg.name}'s message box in the helper tab. Are you signed in to ${cfg.name}?`), { kind: 'helper' });
			if (cfg.priv && !sentOnce) await goPrivate();
			const answers = () => Array.from(document.querySelectorAll(cfg.answer)).filter(el => !el.closest('[class*="think"], [class*="reasoning"]'));
			const before = answers().length;
			const field = document.querySelector(cfg.composer) || box;
			if (field.tagName === 'TEXTAREA') {
				const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
				field.focus(); set ? set.call(field, prompt) : (field.value = prompt);
				field.dispatchEvent(new Event('input', { bubbles: true }));
			} else typeInto(field, prompt);
			const btn = await waitFor(() => { const b = cfg.send(); return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' ? b : null; }, 4000, 150);
			if (btn) btn.click(); else pressEnter(field);
			sentOnce = true;
			const started = await waitFor(() => answers().length > before, 40000, 400);
			if (!started) throw Object.assign(new Error(`${cfg.name} did not start answering in the helper tab`), { kind: 'helper' });
			const end = Date.now() + timeoutMs;
			let last = '', lastChange = Date.now();
			for (;;) {
				const all = answers();
				const el = all[all.length - 1];
				const html = el ? ST.helperCleanHtml(el) : '';
				if (html !== last) { last = html; lastChange = Date.now(); onPartial({ html }); }
				if (el && ST.textOf(el) && !(cfg.stop && document.querySelector(cfg.stop)) && Date.now() - lastChange > stableMs) return { html: last, text: ST.textOf(el) };
				if (Date.now() > end) throw Object.assign(new Error(`${cfg.name} took too long to answer`), { kind: 'timeout' });
				await sleep(400);
			}
		};
		// Loads the page's message box and turns on private mode while the tab is kept ready.
		send.prepare = async () => { if (await waitFor(() => document.querySelector(cfg.composer), 25000) && cfg.priv) await goPrivate(); };
		return send;
	};

	// Grok, checked on grok.com on 21 Dec 2026 (signed in, structure only): the message box is a
	// textarea labelled "Ask Grok anything"; the private switch is labelled "Switch to Private
	// Chat", then "Exit Private Chat" with aria-pressed true. No Grok answer was on screen, so the
	// answer is read with common markers, which is a guess.
	const grokPriv = () => Array.from(document.querySelectorAll('button, a')).find(b => /private chat/i.test(b.getAttribute('aria-label') || ''));
	ST.grokSend = ST.makeTypingSender({
		name: 'Grok',
		composer: 'textarea[aria-label="Ask Grok anything"], textarea[aria-label*="Grok"]',
		send: () => document.querySelector('button[aria-label="Send"], button[aria-label^="Send"], button[type="submit"]'),
		stop: 'button[aria-label^="Stop"]',
		answer: '.response-content-markdown, [class*="message-bubble"] .markdown, .prose, [class*="markdown"]',
		priv: { find: grokPriv, isOn: () => /^exit private chat/i.test(grokPriv()?.getAttribute('aria-label') || '') || grokPriv()?.getAttribute('aria-pressed') === 'true' },
	});
	ST.helperSenders.grok = (prompt, onPartial) => ST.grokSend(prompt, onPartial);
	ST.helperSenders.grok.prepare = ST.grokSend.prepare;

	// DeepSeek, checked on chat.deepseek.com on 21 Dec 2026 (signed in, structure only): the message
	// box is a textarea with the placeholder "Message DeepSeek"; Send is the round filled button
	// beside it (no label); the answer is .ds-markdown.ds-assistant-message-main-content. DeepSeek
	// has no private chat, so this runs only after you allow history in the popup.
	ST.deepseekSend = ST.makeTypingSender({
		name: 'DeepSeek',
		composer: 'textarea[placeholder*="DeepSeek"], textarea[name="search"]',
		send: () => {
			const ta = document.querySelector('textarea[placeholder*="DeepSeek"], textarea[name="search"]');
			let scope = ta; for (let i = 0; i < 6 && scope?.parentElement; i++) scope = scope.parentElement;
			return scope?.querySelector('.ds-button--primary.ds-button--filled, [role="button"].ds-button--primary') || null;
		},
		stop: null,
		answer: '.ds-markdown.ds-assistant-message-main-content',
		priv: null,
	});
	ST.helperSenders.deepseek = (prompt, onPartial) => ST.deepseekSend(prompt, onPartial);
	ST.helperSenders.deepseek.prepare = ST.deepseekSend.prepare;

	// ======== any other chat site, by guessing ========
	// Used only for a site you allowed in the popup (Try this site's own AI). It never runs on a site
	// it wasn't asked to. The message box is the largest visible textarea or editable box; Send is
	// the nearby button whose label says send, submit or ask (or Enter); the answer is the newest
	// block that appears after sending, preferring common answer markers.
	const AUTO_ANSWER = '[data-message-author-role="assistant"], [data-role="assistant"], .markdown, .prose, [class*="markdown"], [class*="Markdown"], [class*="message-content"], [class*="answer"], [class*="response"]';
	const visibleArea = (el) => { const r = el.getBoundingClientRect?.(); return r ? r.width * r.height : 0; };
	function guessComposer() {
		const all = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]'))
			.filter(el => !el.closest('[aria-hidden="true"], [hidden], nav, header') && el.getAttribute('tabindex') !== '-1' && !el.disabled && !/search/i.test(el.getAttribute('type') || ''));
		if (!all.length) return null;
		// jsdom has no layout; then the last candidate wins, as chat boxes usually come last.
		const scored = all.map((el, i) => ({ el, s: visibleArea(el) + i }));
		return scored.sort((a, b) => b.s - a.s)[0].el;
	}
	function guessSend(box) {
		let scope = box;
		for (let i = 0; i < 6 && scope?.parentElement; i++) {
			scope = scope.parentElement;
			const btn = Array.from(scope.querySelectorAll('button, [role="button"]')).find(b => /send|submit|ask/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.getAttribute('data-testid') || ''} ${b.textContent || ''}`) && !/voice|dictat|microphone|stop/i.test(b.getAttribute('aria-label') || ''))
				|| scope.querySelector('button[type="submit"]');
			if (btn) return btn;
		}
		return null;
	}
	let autoState = null; // set once the first prompt went
	ST.autoSend = async function (prompt, onPartial, { timeoutMs = 180000, stableMs = 5000, startMs = 40000 } = {}) {
		onPartial = onPartial || (() => {});
		const box = await waitFor(guessComposer, 25000, 400);
		if (!box) throw Object.assign(new Error('Could not find a message box on this site. Are you signed in?'), { kind: 'helper' });
		const before = new Set(document.querySelectorAll(AUTO_ANSWER));
		const added = [];
		const obs = new MutationObserver((recs) => { for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1) added.push(n); });
		obs.observe(document.body, { childList: true, subtree: true });
		try {
			if (box.tagName === 'TEXTAREA') {
				const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
				box.focus(); set ? set.call(box, prompt) : (box.value = prompt);
				box.dispatchEvent(new Event('input', { bubbles: true }));
			} else typeInto(box, prompt);
			await sleep(300);
			const btn = guessSend(box);
			if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') btn.click(); else pressEnter(box);
			autoState = true;
			const head = ST.normalizeSpace(prompt).slice(0, 60);
			const pick = () => {
				const marked = Array.from(document.querySelectorAll(AUTO_ANSWER)).filter(el => !before.has(el) && !el.closest('[class*="think"], [class*="reasoning"]') && !el.contains(box) && !ST.normalizeSpace(el.textContent).includes(head));
				if (marked.length) return marked.filter(el => !marked.some(o => o !== el && o.contains(el))).pop();
				// No markers: the largest new block that isn't the prompt itself.
				const cands = added.filter(n => n.isConnected && !n.contains(box) && !ST.normalizeSpace(n.textContent).includes(head) && ST.normalizeSpace(n.textContent).length > 20);
				return cands.sort((a, b) => b.textContent.length - a.textContent.length)[0] || null;
			};
			const started = await waitFor(pick, startMs, 400);
			if (!started) throw Object.assign(new Error('This site did not show an answer in the helper tab. Stacks may have guessed its layout wrong'), { kind: 'helper' });
			const end = Date.now() + timeoutMs;
			let last = '', lastChange = Date.now();
			for (;;) {
				const el = pick();
				const html = el ? ST.helperCleanHtml(el) : '';
				if (html !== last) { last = html; lastChange = Date.now(); onPartial({ html }); }
				const stopping = Array.from(document.querySelectorAll('button')).some(b => /^stop/i.test(b.getAttribute('aria-label') || ''));
				if (el && ST.textOf(el) && !stopping && Date.now() - lastChange > stableMs) return { html: last, text: ST.textOf(el) };
				if (Date.now() > end) throw Object.assign(new Error('This site took too long to answer'), { kind: 'timeout' });
				await sleep(400);
			}
		} finally { obs.disconnect(); }
	};
	ST.helperSenders.web = (prompt, onPartial) => ST.autoSend(prompt, onPartial);
	ST.helperSenders.web.prepare = async () => { await waitFor(() => guessComposer(), 25000); };

	// ======== the connection to background.js ========
	// Connects to the extension's background and serves requests until the tab is closed.
	// send(prompt, onPartial) resolves with { html, text } or { text, markdown: true }.
	ST.runHelper = function (key, send = ST.helperSenders.chatgpt) {
		// key changes once if this tab was kept ready and then handed to a thread (rekey).
		let port = null;
		let idle = null;
		// A tab kept ready ("wm-" key) that nobody takes closes sooner.
		const resetIdle = () => { clearTimeout(idle); idle = setTimeout(() => port?.postMessage({ type: 'idle', key }), (key.startsWith('wm-') ? 6 : 15) * 60000); };
		const connect = () => {
			if (!ST.extensionAlive()) return;
			port = chrome.runtime.connect({ name: 'st-helper' });
			port.onMessage.addListener(async (m) => {
				if (m.type === 'rekey' && typeof m.key === 'string' && /^[\w-]{8,80}$/.test(m.key)) {
					// This ready tab now belongs to a side thread.
					key = m.key;
					try { sessionStorage.setItem('st-helper-key', key); } catch { /* storage blocked */ }
					resetIdle();
					return;
				}
				if (m.type === 'prepare') {
					try { await send.prepare?.(); } catch (e) { log('could not get ready', e?.message); }
					return;
				}
				if (m.type !== 'send') return;
				resetIdle();
				try {
					const r = await send(m.prompt, p => port.postMessage({ type: 'partial', key, ...p }));
					port.postMessage({ type: 'done', key, html: r.html || '', text: r.text || '', markdown: !!r.markdown });
				} catch (e) {
					log('failed', e);
					port.postMessage({ type: 'error', key, message: e.message, kind: e.kind || 'helper' });
				}
				resetIdle();
			});
			port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 1000); });
			port.postMessage({ type: 'hello', key });
		};
		connect();
		resetIdle();
		log('helper ready', key);
	};
})();
