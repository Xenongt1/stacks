// voice.js: speak a side question instead of typing it.
// It uses the site's own recorder. On ChatGPT that is the Dictate button next to the message box,
// on claude.ai the microphone button in the message box. We press the site's button, the site turns
// your speech into text in its own message box, we move that text into the side thread, and we put
// back whatever you had typed in the main box. Nothing is sent to the main chat.
// If no such button can be found, Chrome's built in speech recognition is used instead.
'use strict';
(() => {
	const ST = globalThis.SideThread || (globalThis.SideThread = {});
	ST.voice = {};

	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const visible = el => !!el && el.isConnected && el.getClientRects().length > 0 && !el.disabled;
	const first = (sels, root = document) => {
		for (const s of sels) {
			for (const el of root.querySelectorAll(s)) if (visible(el)) return el;
		}
		return null;
	};
	const byLabel = (re, not, root = document) => {
		for (const el of root.querySelectorAll('button,[role="button"]')) {
			const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('data-testid') || ''}`;
			if (re.test(label) && !(not && not.test(label)) && visible(el)) return el;
		}
		return null;
	};
	const textOf = el => (el ? (el.value ?? el.innerText ?? el.textContent ?? '') : '').replace(/\u00a0/g, ' ').trim();

	// Replaces what is in the site's message box (a ProseMirror editor or a textarea) with `text`.
	function setComposer(el, text) {
		if (!el) return;
		if ('value' in el && el.tagName === 'TEXTAREA') {
			const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
			set ? set.call(el, text) : (el.value = text);
			el.dispatchEvent(new Event('input', { bubbles: true }));
			return;
		}
		el.focus();
		const sel = getSelection();
		const range = document.createRange();
		range.selectNodeContents(el);
		sel.removeAllRanges(); sel.addRange(range);
		if (text) document.execCommand('insertText', false, text);
		else document.execCommand('delete', false);
	}

	// Site specific parts. `button` finds the record button, `composer` the main message box.
	ST.voice.SITES = {
		chatgpt: {
			composer: () => first(['[role="textbox"][data-composer-markdown]', '#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'form textarea']),
			button: () => first(['button[data-dictation-button]', '[data-dictation-button]']) || byLabel(/dictat/i, /voice mode/i),
			// While it records, ChatGPT swaps the button. Stopping is the same button or a stop/submit one.
			stop: () => first(['button[data-dictation-button]']) || byLabel(/(stop|submit|done|finish).*(dictat|record)|(dictat|record).*(stop|submit|done)/i),
		},
		claude: {
			composer: () => first(['div.ProseMirror[contenteditable="true"]', '[contenteditable="true"][role="textbox"]', 'fieldset textarea', 'form textarea']),
			// claude.ai's dictation button. Its exact label is not documented, so we look for a
			// microphone or dictation label and skip voice mode, which starts a spoken conversation.
			button: () => byLabel(/dictat|microphone|\bmic\b|speech to text|record/i, /voice mode|start voice|conversation|stop/i),
			stop: () => byLabel(/stop.*(dictat|record)|(dictat|record).*(stop|done|finish)|^\s*(stop|done)\b/i) || byLabel(/dictat|microphone|\bmic\b/i, /voice mode/i),
		},
		// Checked on gemini.google.com on 21 Dec 2026: the mic is labelled "Dictate (⌘⇧D)".
		gemini: {
			composer: () => first(['.ql-editor[contenteditable="true"][role="textbox"]', 'rich-textarea [contenteditable="true"]']),
			button: () => first(['speech-dictation-mic-button button']) || byLabel(/dictat|microphone/i, /voice mode|live/i),
			stop: () => first(['speech-dictation-mic-button button']) || byLabel(/stop.*(dictat|record)|dictat/i),
		},
	};

	// Starts listening. Returns { mode, stop() }. onText(text, final) gets the words; onEnd(error?) runs once.
	ST.voice.start = async function (siteName, { onText, onEnd, onState } = {}) {
		const site = ST.voice.SITES[siteName];
		const btn = site?.button();
		const composer = site?.composer();
		if (btn && composer) {
			console.debug('[SideThread] voice: using the site\'s own voice input', btn.getAttribute('aria-label') || '');
			return nativeStart(site, btn, composer, { onText, onEnd, onState });
		}
		console.debug('[SideThread] voice: no site voice button found' + (btn ? '' : ' (button missing)') + (composer ? '' : ' (message box missing)') + ', using Chrome speech recognition');
		return speechStart({ onText, onEnd, onState });
	};

	function nativeStart(site, btn, composer, { onText, onEnd, onState }) {
		const draft = textOf(composer);
		let ended = false;
		let stopping = false;
		let lastSeen = '';
		let giveUp = null;
		const finish = (err) => {
			if (ended) return;
			ended = true;
			clearInterval(poll);
			clearTimeout(giveUp);
			obs.disconnect();
			// Put the main draft back exactly as it was.
			const box = site.composer() || composer;
			if (textOf(box) !== draft) setComposer(box, draft);
			onEnd?.(err);
		};
		// The site may only show its microphone when the box is empty, so the draft is cleared first.
		if (draft) setComposer(composer, '');
		const grab = () => {
			const box = site.composer() || composer;
			const t = textOf(box);
			if (t && t !== lastSeen) { lastSeen = t; onText?.(t, false); }
			return t;
		};
		const obs = new MutationObserver(grab);
		obs.observe(document.body, { subtree: true, childList: true, characterData: true });
		const poll = setInterval(grab, 250);
		btn.click();
		onState?.('listening');
		// The site asks for the microphone itself. If it never starts recording, give up after a while.
		giveUp = setTimeout(() => { if (!lastSeen && !stopping) { finish(new Error('The site did not start recording')); } }, 120000);
		return {
			mode: 'site',
			async stop() {
				if (ended || stopping) return;
				stopping = true;
				clearTimeout(giveUp);
				onState?.('transcribing');
				const s = site.stop();
				if (s) s.click();
				// Wait for the site to put the words in its box and for them to settle.
				const until = Date.now() + 25000;
				let stableSince = 0, prev = '';
				while (Date.now() < until) {
					await sleep(250);
					const t = grab();
					if (t && t === prev) { if (!stableSince) stableSince = Date.now(); if (Date.now() - stableSince > 900) break; }
					else { stableSince = 0; prev = t; }
				}
				if (lastSeen) onText?.(lastSeen, true);
				finish(lastSeen ? undefined : new Error('No words came through'));
			},
			cancel() { finish(); },
		};
	}

	// Fallback: Chrome's speech recognition (it sends the audio to Google to turn into text).
	function speechStart({ onText, onEnd, onState }) {
		const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
		if (!SR) { const e = new Error('Voice input is not available here'); onEnd?.(e); return { mode: 'none', stop() {}, cancel() {} }; }
		const rec = new SR();
		rec.continuous = true;
		rec.interimResults = true;
		rec.lang = document.documentElement.lang || navigator.language || 'en-US';
		let finalText = '';
		let ended = false;
		rec.onresult = (e) => {
			let interim = '';
			for (let i = e.resultIndex; i < e.results.length; i++) {
				const r = e.results[i];
				if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
			}
			onText?.((finalText + interim).trim(), false);
		};
		rec.onerror = (e) => { if (!ended) { ended = true; onEnd?.(new Error(e.error === 'not-allowed' ? 'Microphone access was blocked' : `Voice input stopped (${e.error})`)); } };
		rec.onend = () => { if (!ended) { ended = true; if (finalText.trim()) onText?.(finalText.trim(), true); onEnd?.(); } };
		rec.start();
		onState?.('listening');
		return { mode: 'speech', stop() { onState?.('transcribing'); rec.stop(); }, cancel() { ended = true; rec.abort(); onEnd?.(); } };
	}
})();
