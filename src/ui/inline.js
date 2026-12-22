// inline.js: the side thread itself, opened inside the chat right under the highlighted text, and
// the small "Ask" button that appears next to a selection.
// Both live in a Shadow DOM so the site's styles and ours never mix. Colours and fonts are taken
// from the page around them, so it reads like part of the site on claude.ai, ChatGPT or elsewhere.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	// The keyboard shortcut that opens a side thread on the selection (src/content.js).
	ST.SHORTCUT_TEXT = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? 'Option+S' : 'Alt+S';

	const ICONS = {
		up: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
		send: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
		mic: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="5.5" y="1.8" width="5" height="8" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.2 7.6a4.8 4.8 0 0 0 9.6 0M8 12.4v2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
		stop: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="2" fill="currentColor"/></svg>',
		branch: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M5 3v6a3 3 0 0 0 3 3h3M11 9.5L13.5 12 11 14.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
	};

	// The page's background behind an element (first non-transparent one up the tree).
	function backgroundOf(el) {
		for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
			const c = getComputedStyle(e).backgroundColor;
			if (c && !/rgba?\([^)]*,\s*0\)$/.test(c) && c !== 'transparent') return c;
		}
		return getComputedStyle(document.body).backgroundColor || 'rgb(255,255,255)';
	}
	const isDark = rgb => { const n = (rgb.match(/\d+(\.\d+)?/g) || [255, 255, 255]).map(Number); return (0.299 * n[0] + 0.587 * n[1] + 0.114 * n[2]) / 255 < 0.5; };
	const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

	const THREAD_CSS = `
:host { display: block; white-space: normal; line-height: inherit; }
* { box-sizing: border-box; }
.st { --line: color-mix(in srgb, currentColor 14%, transparent); --muted: color-mix(in srgb, currentColor 62%, transparent);
  --soft: color-mix(in srgb, currentColor 5%, transparent); color: inherit; font: inherit;
  /* Sites set these on their answer text (ChatGPT uses white-space: pre-line), and they would turn
     the line breaks in our markup into blank lines. */
  white-space: normal; text-indent: 0; text-align: start; word-break: normal; }
.clip { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows 240ms cubic-bezier(.2,.8,.2,1), opacity 200ms ease; }
.st.open .clip { grid-template-rows: 1fr; opacity: 1; }
.inner { min-height: 0; overflow: hidden; }
.pad { padding: 6px 0 14px; }
.body { border-left: 2px solid var(--line); padding: 2px 0 2px 14px; margin-left: 1px; }
.top { display: flex; align-items: center; gap: 8px; min-height: 26px; font-size: 0.82em; color: var(--muted); }
.top .label { display: inline-flex; align-items: center; gap: 5px; letter-spacing: .01em; }
.top .spacer { flex: 1; }
button { font: inherit; color: inherit; }
.ghost { background: none; border: 0; padding: 3px 6px; border-radius: 6px; color: var(--muted); cursor: pointer; display: inline-flex; align-items: center; gap: 4px; font-size: 0.82em; }
.ghost:hover { color: inherit; background: var(--soft); }
.log { max-height: min(56vh, 560px); overflow-y: auto; overscroll-behavior: contain; padding-right: 4px; scrollbar-width: thin; }
.turn + .turn { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.q { font-weight: 600; margin: 2px 0 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.a { overflow-wrap: anywhere; }
.a > :first-child { margin-top: 0; } .a > :last-child { margin-bottom: 0; }
.a p { margin: 0 0 .7em; }
.a ul, .a ol { margin: 0 0 .7em; padding-left: 1.4em; } .a li { margin: .2em 0; } .a li > p { margin: 0; }
.a h1, .a h2, .a h3, .a h4 { font-size: 1em; font-weight: 650; margin: 1em 0 .4em; }
.a blockquote { margin: 0 0 .7em; padding-left: .8em; border-left: 2px solid var(--line); color: var(--muted); }
.a hr { border: 0; border-top: 1px solid var(--line); margin: 1em 0; }
.a a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.a code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .88em; background: var(--soft); padding: .1em .35em; border-radius: 4px; }
.a .code { margin: 0 0 .8em; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.a .code-head { display: flex; justify-content: space-between; align-items: center; padding: 4px 10px; font-size: .78em; color: var(--muted); border-bottom: 1px solid var(--line); }
.a .copy { background: none; border: 0; color: var(--muted); cursor: pointer; font-size: inherit; padding: 0; }
.a .copy:hover { color: inherit; }
.a pre { margin: 0; padding: 10px 12px; overflow-x: auto; font-size: .86em; line-height: 1.5; background: var(--soft); }
.a .code pre { background: none; }
.a pre code { background: none; padding: 0; font-size: inherit; white-space: pre; }
.a .table-wrap { overflow-x: auto; margin: 0 0 .8em; }
.a table { border-collapse: collapse; font-size: .92em; min-width: 60%; }
.a th, .a td { padding: 6px 12px 6px 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.a th { font-weight: 600; white-space: nowrap; }
.a .math-block { overflow-x: auto; margin: .4em 0 .9em; }
.a img { max-width: 100%; height: auto; border-radius: 8px; margin: .2em 0 .8em; display: block; }
.a .drawing { margin: .2em 0 .3em; overflow-x: auto; text-align: center; }
.a .drawing svg { max-width: 100%; height: auto; }
.a details { margin: 0 0 .8em; } .a summary { cursor: pointer; color: var(--muted); font-size: .8em; }
.a summary:hover { color: inherit; } .a details .code { margin-top: 6px; }
.pending { color: var(--muted); display: inline-flex; align-items: center; gap: 6px; }
.dots { display: inline-flex; gap: 3px; } .dots i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; opacity: .35; animation: pulse 1.2s infinite ease-in-out; }
.dots i:nth-child(2) { animation-delay: .15s; } .dots i:nth-child(3) { animation-delay: .3s; }
@keyframes pulse { 0%, 80%, 100% { opacity: .25; } 40% { opacity: .8; } }
.err { color: #c2412b; font-size: .9em; margin: 8px 0 0; }
.empty { color: var(--muted); font-size: .92em; }
.composer { display: flex; align-items: flex-end; gap: 6px; margin-top: 10px; border: 1px solid var(--line); border-radius: 10px; padding: 4px 4px 4px 10px; background: var(--soft); transition: border-color 120ms; }
.composer:focus-within { border-color: color-mix(in srgb, currentColor 32%, transparent); }
textarea { flex: 1; border: 0; outline: 0; resize: none; background: transparent; color: inherit; font: inherit; line-height: 1.45; padding: 5px 0; max-height: 9em; min-height: 1.45em; }
textarea::placeholder { color: var(--muted); }
.send { flex: none; width: 28px; height: 28px; border-radius: 7px; border: 0; display: grid; place-items: center; cursor: pointer; background: currentColor; }
.send svg { color: var(--bg); }
.send:disabled { opacity: .3; cursor: default; }
.mic { flex: none; width: 28px; height: 28px; border-radius: 7px; border: 0; display: grid; place-items: center; cursor: pointer; background: none; color: var(--muted); }
.mic:hover { color: inherit; background: color-mix(in srgb, currentColor 8%, transparent); }
.mic[data-state="listening"] { color: #c2412b; animation: breathe 1.6s infinite ease-in-out; }
.mic[data-state="transcribing"] { opacity: .5; cursor: default; }
@keyframes breathe { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .mic[data-state="listening"] { animation: none; } }
.meta { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 6px; font-size: .78em; color: var(--muted); }
.meta button, .meta a { background: none; border: 0; padding: 0; color: var(--muted); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; font: inherit; }
.meta button:hover, .meta a:hover { color: inherit; }
.why { font-size: .78em; color: var(--muted); margin-top: 4px; }
@media (prefers-reduced-motion: reduce) { .clip { transition: none; } .dots i { animation: none; opacity: .5; } }
`;

	// One side thread, inline in the chat.
	ST.InlineThread = function ({ onAsk, onClose, onDelete, onVoice }) {
		const host = document.createElement('div');
		host.setAttribute('data-side-thread-host', '');
		host.style.cssText = 'display:block;margin:0;padding:0;';
		const root = host.attachShadow({ mode: 'open' });
		root.innerHTML = `<style>${THREAD_CSS}</style><section class="st" role="region" aria-label="Side thread">
  <div class="clip"><div class="inner"><div class="pad"><div class="body">
    <div class="top"><span class="label">${ICONS.branch}Side thread</span><span class="spacer"></span>
      <button class="ghost close" type="button" title="Close (Esc)">${ICONS.up}<span>Close</span></button></div>
    <div class="log" tabindex="-1"></div>
    <div class="err" hidden></div>
    <div class="composer"><textarea rows="1" placeholder="Ask about this…" aria-label="Side question"></textarea>
      <button class="mic" type="button" aria-label="Speak your question" title="Speak (uses the site's own voice input)" hidden>${ICONS.mic}</button>
      <button class="send" type="button" aria-label="Send">${ICONS.send}</button></div>
    <div class="meta"><span class="mode"></span><a class="open-side" target="_blank" rel="noopener" hidden>Open side chat</a><button class="del" type="button" hidden>Delete thread</button></div>
    <div class="why" hidden></div>
  </div></div></div></div>
</section>`;
		const $ = s => root.querySelector(s);
		const st = $('.st'), log = $('.log'), err = $('.err'), input = $('textarea'), send = $('.send');
		const modeEl = $('.mode'), openSide = $('.open-side'), del = $('.del'), why = $('.why');
		let busy = false;
		let closing = false;

		// Keep typing, scrolling and selection inside the thread from reaching the site's own shortcuts.
		for (const type of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'paste', 'copy', 'cut']) {
			host.addEventListener(type, e => e.stopPropagation());
		}
		host.addEventListener('mouseup', e => e.stopPropagation());

		const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 150)}px`; };
		const updateSend = () => { send.disabled = busy || !input.value.trim(); };
		input.addEventListener('input', () => { autosize(); updateSend(); });
		const submit = () => {
			const text = input.value.trim();
			if (!text || busy) return;
			input.value = ''; autosize(); updateSend();
			onAsk?.(text);
		};
		send.addEventListener('click', submit);

		// Voice: the mic asks the site's own recorder (see voice.js), and the words land in the box.
		const mic = $('.mic');
		let voice = null;
		const setMic = (state) => {
			mic.dataset.state = state || '';
			mic.innerHTML = state === 'listening' ? ICONS.stop : ICONS.mic;
			mic.setAttribute('aria-label', state === 'listening' ? 'Stop and use the words' : 'Speak your question');
			input.placeholder = state === 'listening' ? 'Listening…' : state === 'transcribing' ? 'Turning speech into text…' : input.dataset.ph || input.placeholder;
		};
		if (onVoice) {
			mic.hidden = false;
			mic.addEventListener('click', async () => {
				if (voice) { if (mic.dataset.state === 'listening') voice.stop(); return; }
				const before = input.value.trim();
				input.dataset.ph = input.placeholder;
				err.hidden = true;
				const join = t => (before ? `${before} ${t}` : t);
				voice = { stop() {}, cancel() {} };
				try {
					voice = await onVoice({
						onState: setMic,
						onText: (t) => { input.value = join(t); autosize(); updateSend(); },
						onEnd: (e) => {
							voice = null; setMic('');
							if (e) { err.textContent = e.message; err.hidden = false; }
							input.focus();
						},
					});
				} catch (e) { voice = null; setMic(''); err.textContent = e.message; err.hidden = false; }
			});
		}
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
		});
		root.addEventListener('keydown', (e) => {
			if (e.key !== 'Escape') return;
			e.preventDefault();
			if (voice) { voice.cancel?.(); return; }
			onClose?.();
		});
		$('.close').addEventListener('click', () => onClose?.());
		del.addEventListener('click', () => onDelete?.());
		log.addEventListener('click', (e) => {
			const btn = e.target.closest?.('.copy');
			if (!btn) return;
			const code = btn.closest('.code')?.querySelector('pre code, pre')?.textContent || '';
			navigator.clipboard?.writeText(code).then(() => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1200); }).catch(() => {});
		});

		// Lines the thread up with the paragraph above it. Some sites centre each paragraph with
		// auto margins and a max width (Gemini does: 708 px wide with equal side margins, seen live
		// on 21 Dec 2026), and a plain block would then span the whole answer area instead.
		let alignObs = null;
		function alignTo(ref) {
			alignObs?.disconnect(); alignObs = null;
			host.style.marginLeft = host.style.marginRight = host.style.maxWidth = host.style.width = '';
			if (!ref || !host.parentElement) return;
			// If the block sits in a row layout, take a whole row of it.
			host.style.flexBasis = '100%'; host.style.gridColumn = '1 / -1';
			// Line up with the block above by measuring where it actually is, whatever CSS put it
			// there (Gemini centres its paragraphs with margins and a max width).
			const apply = () => {
				if (!ref.isConnected || !host.isConnected) return;
				const r = ref.getBoundingClientRect();
				if (!r.width) return;
				host.style.marginLeft = host.style.marginRight = host.style.width = host.style.maxWidth = '';
				const h = host.getBoundingClientRect();
				const dx = Math.round(r.left - h.left);
				if (Math.abs(dx) < 1 && Math.abs(r.width - h.width) < 1) return;
				host.style.marginLeft = `${dx}px`;
				host.style.width = `${Math.round(r.width)}px`;
				host.style.maxWidth = '100%';
			};
			apply();
			if (typeof ResizeObserver !== 'undefined') { alignObs = new ResizeObserver(() => requestAnimationFrame(apply)); alignObs.observe(host.parentElement); alignObs.observe(ref); }
		}

		function theme() {
			const bg = backgroundOf(host.parentElement || document.body);
			host.style.setProperty('--bg', bg);
			st.style.setProperty('--bg', bg);
			st.dataset.dark = isDark(bg) ? '1' : '0';
		}

		const ctl = {
			host,
			// Puts the thread right after `el` (or at the end of it when where === 'append').
			mount(el, where = 'after') {
				if (where === 'append') el.appendChild(host); else el.after(host);
				theme();
				alignTo(where === 'after' ? el : null);
			},
			get connected() { return host.isConnected; },
			open() {
				closing = false;
				theme();
				if (reducedMotion()) { st.classList.add('open'); return; }
				requestAnimationFrame(() => requestAnimationFrame(() => st.classList.add('open')));
			},
			// Folds the thread away and takes it out of the page.
			close({ animate = true } = {}) {
				return new Promise((resolve) => {
					if (closing) return resolve();
					closing = true;
					const done = () => { alignObs?.disconnect(); host.remove(); resolve(); };
					if (!animate || reducedMotion() || !st.classList.contains('open')) { st.classList.remove('open'); done(); return; }
					st.classList.remove('open');
					const clip = $('.clip');
					let finished = false;
					const end = () => { if (!finished) { finished = true; done(); } };
					// Wait for the height, not the faster fade, so nothing jumps at the end.
					clip.addEventListener('transitionend', (e) => { if (e.propertyName === 'grid-template-rows') end(); });
					setTimeout(end, 360);
				});
			},
			focus() { setTimeout(() => input.focus({ preventScroll: true }), 0); },
			scrollIntoView() {
				try { host.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); } catch { /* old browsers */ }
			},
			setBusy(v) { busy = !!v; updateSend(); },
			render(thread, { pending = null, partial = '', partialHtml = '', error = '', sideUrl = '', modeLabel = '', whyText = '' } = {}) {
				const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
				log.innerHTML = '';
				if (!thread.exchanges.length && !pending) {
					const p = document.createElement('div');
					p.className = 'empty';
					p.textContent = `Ask anything about “${ST.normalizeSpace(thread.quote).slice(0, 80)}${thread.quote.length > 80 ? '…' : ''}”. The main chat stays as it is.`;
					log.appendChild(p);
				}
				const addTurn = (question, fill) => {
					const turn = document.createElement('div'); turn.className = 'turn';
					const q = document.createElement('div'); q.className = 'q'; q.textContent = question; turn.appendChild(q);
					const a = document.createElement('div'); a.className = 'a'; fill(a); turn.appendChild(a);
					log.appendChild(turn);
				};
				const fillAnswer = (a, ex) => {
					a.innerHTML = ex.html ? ST.sanitizeAnswerHtml(ex.html) : ST.renderMarkdown(ex.response);
					if (ST.enhanceAnswer && a.querySelector('[data-draw]')) ST.enhanceAnswer(a, { dark: st.dataset.dark === '1' }).catch(() => {});
				};
				for (const ex of thread.exchanges) addTurn(ex.question, a => fillAnswer(a, ex));
				if (pending) {
					addTurn(pending, (a) => {
						if (partialHtml) a.innerHTML = ST.sanitizeAnswerHtml(partialHtml);
						else if (partial) a.innerHTML = ST.renderMarkdown(partial);
						else a.innerHTML = '<span class="pending"><span class="dots"><i></i><i></i><i></i></span>Thinking</span>';
					});
				}
				err.hidden = !error; err.textContent = error || '';
				if (atBottom || pending) log.scrollTop = log.scrollHeight;
				modeEl.textContent = modeLabel;
				if (sideUrl) { openSide.href = sideUrl; openSide.hidden = false; } else openSide.hidden = true;
				del.hidden = !thread.exchanges.length;
				why.hidden = !whyText; why.textContent = whyText;
				if (!voice) input.placeholder = thread.exchanges.length ? 'Ask a follow-up…' : 'Ask about this…';
				updateSend();
			},
		};
		return ctl;
	};

	// The small button that appears at the end of a selection.
	ST.AskPill = function () {
		const host = document.createElement('div');
		host.setAttribute('data-side-thread-pill', '');
		host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;';
		const root = host.attachShadow({ mode: 'open' });
		root.innerHTML = `<style>
:host { all: initial; }
button { position: fixed; display: none; align-items: center; gap: 5px; padding: 5px 9px 5px 8px; border-radius: 8px;
  font: 500 12.5px/1 var(--font, ui-sans-serif, system-ui, sans-serif); cursor: pointer; color: var(--fg); background: var(--bg);
  border: 1px solid var(--line); box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 4px 12px rgba(0,0,0,.07);
  opacity: 0; transform: translateY(2px); transition: opacity 120ms ease, transform 120ms ease; }
button.show { opacity: 1; transform: none; }
button:hover { border-color: var(--line-strong); }
@media (prefers-reduced-motion: reduce) { button { transition: none; transform: none; } }
</style><button type="button" aria-label="Ask a side question about the selection">${ICONS.branch}<span>Stacks thread</span></button>`;
		const btn = root.querySelector('button');
		btn.title = `Ask a side question (${ST.SHORTCUT_TEXT || 'Alt+S'})`;
		let onClick = null;
		btn.addEventListener('mousedown', e => e.preventDefault()); // keep the page's selection
		btn.addEventListener('click', () => { const cb = onClick; pill.hide(); cb?.(); });
		(document.documentElement).appendChild(host);
		const pill = {
			host,
			isEvent: e => e.composedPath().includes(host),
			show(rect, refEl, cb) {
				onClick = cb;
				const cs = getComputedStyle(refEl || document.body);
				const bg = backgroundOf(refEl || document.body);
				btn.style.setProperty('--bg', bg);
				btn.style.setProperty('--fg', cs.color);
				btn.style.setProperty('--font', cs.fontFamily);
				btn.style.setProperty('--line', `color-mix(in srgb, ${cs.color} 18%, transparent)`);
				btn.style.setProperty('--line-strong', `color-mix(in srgb, ${cs.color} 40%, transparent)`);
				btn.style.display = 'inline-flex';
				const w = btn.offsetWidth || 64, h = btn.offsetHeight || 26;
				// Just after the end of the selection, on the same line: sites and other extensions
				// usually put their own selection buttons above or below it.
				let left = rect.right + 6;
				let top = rect.top + rect.height / 2 - h / 2;
				if (left + w > innerWidth - 8) { left = Math.max(8, rect.right - w); top = rect.bottom + 8; }
				if (top + h > innerHeight - 8) top = rect.top - h - 8;
				btn.style.left = `${left}px`;
				btn.style.top = `${Math.max(8, top)}px`;
				requestAnimationFrame(() => btn.classList.add('show'));
			},
			hide() { btn.classList.remove('show'); btn.style.display = 'none'; onClick = null; },
			get visible() { return btn.style.display !== 'none' && btn.style.display !== ''; },
			remove() { host.remove(); },
		};
		return pill;
	};
	// The list of side threads in the open chat: a small button at the side of the page, and the
	// list it opens. Picking a thread scrolls to its sentence and opens it.
	// onPick(id) returns 'ok', 'not-loaded' (its part of the chat isn't on the page) or 'gone'.
	ST.ThreadList = function ({ onPick }) {
		const host = document.createElement('div');
		host.setAttribute('data-side-thread-list', '');
		host.style.cssText = 'position:fixed;right:14px;bottom:132px;z-index:2147483645;';
		const root = host.attachShadow({ mode: 'open' });
		root.innerHTML = `<style>
:host { all: initial; }
* { box-sizing: border-box; }
.wrap { font: 13px/1.4 var(--font, ui-sans-serif, system-ui, sans-serif); color: var(--fg); }
.btn { display: none; align-items: center; gap: 5px; padding: 6px 9px; border-radius: 999px; cursor: pointer; color: var(--fg);
  background: var(--bg); border: 1px solid var(--line); box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 4px 12px rgba(0,0,0,.08); font: inherit; }
.btn:hover { border-color: var(--line-strong); }
.panel { position: absolute; right: 0; bottom: 40px; width: min(340px, 80vw); max-height: 55vh; overflow-y: auto; padding: 6px;
  background: var(--bg); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.16); }
.head { font-weight: 600; padding: 4px 8px 6px; }
.item { display: block; width: 100%; text-align: left; padding: 7px 8px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.item:hover, .item:focus-visible { background: var(--soft); outline: none; }
.q { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.n { font-size: .82em; color: var(--muted); }
.note { font-size: .82em; color: var(--muted); padding: 4px 8px 6px; }
</style><div class="wrap"><div class="panel" hidden role="dialog" aria-label="Side threads in this chat"><div class="head">Side threads</div><div class="items"></div><div class="note" hidden></div></div>
<button class="btn" type="button" aria-expanded="false">${ICONS.branch}<span class="count"></span></button></div>`;
		const $ = q => root.querySelector(q);
		const btn = $('.btn'), panel = $('.panel'), items = $('.items'), note = $('.note');
		(document.documentElement).appendChild(host);
		const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); note.hidden = true; };
		btn.addEventListener('click', () => { panel.hidden = !panel.hidden; btn.setAttribute('aria-expanded', String(!panel.hidden)); note.hidden = true; });
		document.addEventListener('mousedown', (e) => { if (!e.composedPath().includes(host)) close(); }, true);
		host.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
		const api = {
			host,
			update(list, refEl) {
				const cs = getComputedStyle(refEl || document.body);
				const w = root.querySelector('.wrap');
				w.style.setProperty('--bg', backgroundOf(refEl || document.body));
				w.style.setProperty('--fg', cs.color);
				w.style.setProperty('--font', cs.fontFamily);
				w.style.setProperty('--line', `color-mix(in srgb, ${cs.color} 18%, transparent)`);
				w.style.setProperty('--line-strong', `color-mix(in srgb, ${cs.color} 40%, transparent)`);
				w.style.setProperty('--soft', `color-mix(in srgb, ${cs.color} 7%, transparent)`);
				w.style.setProperty('--muted', `color-mix(in srgb, ${cs.color} 62%, transparent)`);
				btn.style.display = list.length ? 'inline-flex' : 'none';
				if (!list.length) close();
				$('.count').textContent = String(list.length);
				btn.title = `${list.length} side thread${list.length === 1 ? '' : 's'} in this chat`;
				btn.setAttribute('aria-label', btn.title);
				items.textContent = '';
				for (const t of list) {
					const b = document.createElement('button');
					b.className = 'item'; b.type = 'button';
					const q = document.createElement('span'); q.className = 'q'; q.textContent = t.quote.length > 160 ? `${t.quote.slice(0, 160)}…` : t.quote;
					const n = document.createElement('span'); n.className = 'n'; n.textContent = `${t.count} question${t.count === 1 ? '' : 's'}`;
					b.append(q, n);
					b.addEventListener('click', () => {
						const r = onPick(t.id);
						if (r === 'ok') { close(); return; }
						note.hidden = false;
						note.textContent = r === 'not-loaded' ? 'That part of the chat isn\'t on the page yet. Scroll up so it loads, then pick it again.' : 'That side thread was deleted.';
					});
					items.append(b);
				}
			},
			remove() { host.remove(); },
		};
		return api;
	};
})();
