// chatgpt-helper.js: the background-tab side of ChatGPT support. EXPERIMENTAL, not tested on the
// real site. In a tab the extension opened (a ChatGPT temporary chat), it types the prompt it is
// given, sends it, and passes the answer back as it is written. It never runs in your own tabs.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const log = (...a) => console.debug('[SideThread helper]', ...a);

	// Checked on chatgpt.com on 20 Dec 2026 (see src/sites/chatgpt.js).
	const COMPOSER = '.ProseMirror[contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"], #prompt-textarea';
	const ANSWER = '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]';
	// Not checked live: only seen with text typed in. Used only if Enter didn't send.
	const SEND = 'button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label*="Send"]';
	const STOP = 'button[data-testid="stop-button"], button[aria-label*="Stop"]';

	ST.helperKey = function () {
		try { return sessionStorage.getItem('st-helper-key'); } catch { return null; }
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
		for (const x of c.querySelectorAll('button, svg, style, script, .katex-html, [data-markdown-copy="exclude"], [aria-hidden="true"]')) x.remove();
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

	// Connects to the extension's background and serves requests until the tab is closed.
	ST.runHelper = function (key) {
		let port = null;
		let idle = null;
		const resetIdle = () => { clearTimeout(idle); idle = setTimeout(() => port?.postMessage({ type: 'idle', key }), 15 * 60000); };
		const connect = () => {
			if (!ST.extensionAlive()) return;
			port = chrome.runtime.connect({ name: 'st-helper' });
			port.onMessage.addListener(async (m) => {
				if (m.type !== 'send') return;
				resetIdle();
				try {
					const r = await ST.helperSend(m.prompt, html => port.postMessage({ type: 'partial', key, html }));
					port.postMessage({ type: 'done', key, html: r.html, text: r.text });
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
