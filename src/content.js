// content.js: wires the page, the inline thread and the site layer together.
// Works the same on every supported site; everything site-specific is in src/sites/.
(function () {
	'use strict';
	const ST = globalThis.SideThread;
	const VERSION = (() => { try { return chrome.runtime.getManifest().version; } catch { return '0'; } })();
	const log = (...a) => console.debug('[SideThread]', ...a);
	const site = (ST.sites || []).find(s => { try { return s.matches(); } catch { return false; } });
	if (!site) return;

	// A tab the extension opened as a helper (a background temporary chat) does nothing else.
	const helperKey = ST.helperKey?.();
	const helperFor = ST.helperSenders?.[site.ownEngine || site.id];
	if (helperKey && helperFor) { ST.runHelper(helperKey, helperFor); return; }

	// ======== one copy per page ========
	// After an update the new version is loaded into open tabs (background.js). Tell any older copy
	// in this page to stop, and remove what it drew.
	const instance = Math.random().toString(36).slice(2);
	document.dispatchEvent(new CustomEvent('side-thread:retire', { detail: { instance, version: VERSION } }));
	for (const el of document.querySelectorAll('#side-thread-root, [data-side-thread-host], [data-side-thread-pill], [data-side-thread-list]')) el.remove();
	document.documentElement.setAttribute('data-side-thread', VERSION);

	const cleanups = [];
	const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); cleanups.push(() => target.removeEventListener(type, fn, opts)); };

	let retired = false;
	function retire(why) {
		if (retired) return;
		retired = true;
		for (const c of cleanups.splice(0)) { try { c(); } catch {} }
		pill.remove();
		list.remove();
		log('stopped:', why);
	}
	on(document, 'side-thread:retire', (e) => { if (e.detail?.instance !== instance) { retire('a newer copy took over'); for (const t of state.open.values()) t.ctl.close({ animate: false }); } });

	const RELOAD_TEXT = 'The extension was updated or reloaded. Reload this page (F5) to keep using side threads here.';

	const state = {
		conv: null,
		settings: {},
		threads: [],
		open: new Map(),      // thread id -> { ctl, thread }
		pending: new Map(),   // thread id -> { question, partial, partialHtml }
		errors: new Map(),
		highlights: [],       // [{ thread, range }]
	};

	const pill = ST.AskPill();
	const list = ST.ThreadList({
		onPick: (id) => {
			const t = state.threads.find(x => x.id === id);
			if (!t) return 'gone';
			if (state.open.has(id)) { const o = state.open.get(id); o.ctl.scrollIntoView(); o.ctl.focus(); return 'ok'; }
			const found = locate(t);
			if (!found) return 'not-loaded';
			found.range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
			openThread(t);
			return 'ok';
		},
	});
	cleanups.push(() => list.remove());

	// ======== finding the block under a selection ========

	const BLOCK = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, table, dl';

	// The block to open the thread under: the paragraph (or list item, code block, table…) holding
	// the end of the selection, widened past wrapper elements that hold nothing else.
	function blockFor(node, answerEl) {
		let el = node?.nodeType === 1 ? node : node?.parentElement;
		el = el?.closest?.(BLOCK) || null;
		if (!el || !answerEl.contains(el)) return { el: answerEl, where: 'append' };
		if (el.closest('table')) el = el.closest('table');
		if (el.tagName === 'LI') return { el, where: 'append' };
		while (el.parentElement && el.parentElement !== answerEl && el.parentElement.children.length === 1 && answerEl.contains(el.parentElement)) el = el.parentElement;
		return { el, where: 'after' };
	}

	function rangeForQuote(el, quote) {
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		const nodes = [];
		for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
		const loc = ST.locateQuote(nodes.map(n => n.data), quote);
		if (!loc) return null;
		const r = document.createRange();
		r.setStart(nodes[loc.start[0]], loc.start[1]);
		r.setEnd(nodes[loc.end[0]], loc.end[1]);
		return r;
	}

	// Where a saved thread belongs on the page now: its answer and the range of its quote.
	function locate(thread) {
		let els = site.answersForKey(thread.turnKey);
		if (!els.length) els = site.allAnswers();
		for (const el of els) {
			const range = rangeForQuote(el, thread.quote);
			if (range) return { answerEl: el, range };
		}
		return null;
	}

	// ======== selecting text ========

	// Widens a range that starts or ends inside a word to the whole word, so "ation: your backend
	// is relatively lightweight. That m" becomes "observation: … That makes".
	function snapToWords(range) {
		const r = range.cloneRange();
		const word = /[\p{L}\p{N}_'’-]/u;
		if (r.startContainer.nodeType === 3) {
			const t = r.startContainer.data; let i = r.startOffset;
			while (i > 0 && word.test(t[i - 1]) && word.test(t[i] || ' ')) i--;
			r.setStart(r.startContainer, i);
		}
		if (r.endContainer.nodeType === 3) {
			const t = r.endContainer.data; let i = r.endOffset;
			while (i < t.length && word.test(t[i]) && i > 0 && word.test(t[i - 1])) i++;
			r.setEnd(r.endContainer, i);
		}
		return r;
	}

	function selectionInAnswer() {
		const sel = window.getSelection();
		if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
		if (sel.toString().trim().length < 2) return null;
		const range = snapToWords(sel.getRangeAt(0));
		const quote = range.toString().trim();
		const a = site.answerOf(range.startContainer);
		const b = site.answerOf(range.endContainer);
		if (!a || a !== b) return null;
		return { quote, range, answerEl: a };
	}

	const fromOurUi = e => e.composedPath().some(n => n?.nodeType === 1 && (n.hasAttribute?.('data-side-thread-host') || n.hasAttribute?.('data-side-thread-pill') || n.hasAttribute?.('data-side-thread-list')));

	function onSelectionMaybeChanged(e) {
		if (e && (pill.isEvent(e) || fromOurUi(e))) return;
		if (!ST.extensionAlive()) { retire('extension context gone'); return; }
		setTimeout(() => {
			const s = selectionInAnswer();
			if (!s || !site.conversationId()) { pill.hide(); return; }
			const rects = s.range.getClientRects();
			const rect = rects.length ? rects[rects.length - 1] : s.range.getBoundingClientRect();
			pill.show(rect, s.answerEl, () => startThread(s));
			getReady();
		}, 10);
	}

	// ======== getting the answering AI ready while you highlight ========
	// Asks background.js to load a tab for the AI that would answer, so it is ready by the time you
	// ask. Nothing is sent to that AI until you ask. Not needed on claude.ai, which is asked directly.
	let lastReady = 0;
	function getReady() {
		if (Date.now() - lastReady < 20000) return;
		const engine = ST.engineFor(site, null, state.settings);
		if (!engine || site.directEngine === engine) return;
		if (ST.ENGINES[engine]?.keepsHistory && !state.settings.allowHistory?.[engine]) return;
		lastReady = Date.now();
		try { chrome.runtime.sendMessage({ type: 'warm', engine, origin: location.origin }).catch(() => {}); } catch { /* extension reloaded */ }
	}

	// ======== the keyboard shortcut ========
	// Alt+S (Option+S on a Mac) opens a side thread on the selected text, like pressing Ask.
	on(document, 'keydown', (e) => {
		if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyS' || e.repeat) return;
		const s = selectionInAnswer();
		if (!s || !site.conversationId()) return;
		e.preventDefault();
		e.stopPropagation();
		pill.hide();
		startThread(s);
	}, true);
	on(document, 'mouseup', onSelectionMaybeChanged);
	on(document, 'keyup', (e) => { if (e.shiftKey || e.key === 'Shift') onSelectionMaybeChanged(e); });
	on(document, 'mousedown', (e) => { if (!pill.isEvent(e)) pill.hide(); });
	on(document, 'scroll', () => pill.hide(), true);

	function startThread(s) {
		const conv = site.conversationId();
		if (!conv) return;
		const turnKey = site.turnKeyOf(s.answerEl);
		const same = t => t.turnKey === turnKey && ST.normalizeSpace(t.quote) === ST.normalizeSpace(s.quote);
		let thread = state.threads.find(same) || [...state.open.values()].map(o => o.thread).find(same);
		if (!thread) {
			thread = ST.normalizeThread({ id: crypto.randomUUID(), site: site.id, convId: conv, turnKey, quote: s.quote, exchanges: [] }, site.id, conv);
		}
		const block = blockFor(s.range.endContainer, s.answerEl);
		window.getSelection()?.removeAllRanges();
		openThread(thread, block);
	}

	// ======== opening, closing, keeping threads in place ========

	function openThread(thread, block) {
		if (retired) return;
		const existing = state.open.get(thread.id);
		if (existing) { existing.ctl.focus(); existing.ctl.scrollIntoView(); return; }
		if (!block) {
			const found = locate(thread);
			if (!found) return;
			block = blockFor(found.range.endContainer, found.answerEl);
		}
		const ctl = ST.InlineThread({
			onAsk: q => ask(thread, q),
			onClose: () => closeThread(thread.id),
			onDelete: () => deleteThread(thread),
			onVoice: ST.voice ? handlers => ST.voice.start(site.id, handlers) : undefined,
		});
		ctl.mount(block.el, block.where);
		state.open.set(thread.id, { ctl, thread });
		render(thread);
		ctl.open();
		warm(thread);

		ctl.focus();
		setTimeout(() => ctl.scrollIntoView(), 260);
	}

	// Reads the conversation as soon as a thread opens (a download, no cost to your plan), so the
	// first question doesn't wait for it.
	function warm(thread) {
		if (!site.readConversation) return;
		ST.pack.messagesFor(site, thread.convId).catch(e => { if (ST.isContextGone(e)) retire('extension context gone'); });
	}

	async function closeThread(id) {
		const o = state.open.get(id);
		if (!o) return;
		state.open.delete(id);
		await o.ctl.close();
	}

	// The site may redraw the answer (while streaming, or when ChatGPT recycles turns while
	// scrolling) and drop our element. Put any open thread back under its sentence.
	function reattach() {
		for (const [id, o] of state.open) {
			if (o.ctl.connected) continue;
			const found = locate(o.thread);
			if (!found) continue; // not on screen right now; try again on the next change
			const block = blockFor(found.range.endContainer, found.answerEl);
			o.ctl.mount(block.el, block.where);
			render(o.thread);
			o.ctl.open();
			log('put thread back', id);
		}
	}

	function render(thread) {
		const o = state.open.get(thread.id);
		if (!o) return;
		const p = state.pending.get(thread.id);
		const answerer = ST.answererFor(site, thread, state.settings);
		o.ctl.render(thread, {
			pending: p?.question || null,
			partial: p?.partial || '',
			partialHtml: p?.partialHtml || '',
			error: state.errors.get(thread.id) || '',
			sideUrl: answerer.sideUrl(thread),
			modeLabel: answerer.modeLabel(thread),
			whyText: '',
		});
		o.ctl.setBusy(!!p);
	}

	// ======== asking ========

	async function ask(thread, question) {
		if (state.pending.has(thread.id)) return;
		if (!ST.extensionAlive()) { retire('extension context gone'); state.errors.set(thread.id, RELOAD_TEXT); render(thread); return; }
		state.errors.delete(thread.id);
		state.pending.set(thread.id, { question, partial: '', partialHtml: '' });
		render(thread);
		const update = (patch) => { const p = state.pending.get(thread.id); if (p) { Object.assign(p, patch); render(thread); } };
		try {
			const r = await ST.pack.ask(site, thread, question, {
				domAnswerText: locate(thread) ? ST.textOf(locate(thread).answerEl) : '',
				onPartial: text => update({ partial: text }),
				onPartialHtml: html => update({ partialHtml: html }),
				settings: (state.settings = await ST.store.getSettings().catch(() => state.settings)),
			});
			thread.exchanges.push({ question, sent: r.sent, response: r.response || '', html: r.html || '', at: Date.now() });
			try {
				await ST.store.saveThread(thread);
				await loadThreads();
			} catch (e) {
				if (!ST.isContextGone(e)) throw e;
				retire('extension context gone');
				state.errors.set(thread.id, 'This answer is shown but was not saved, because the extension was updated or reloaded. Reload this page (F5) before asking again.');
			}
		} catch (e) {
			console.warn('[SideThread]', e, e?.status, e?.body);
			if (ST.isContextGone(e)) retire('extension context gone');
			state.errors.set(thread.id, friendlyError(e));
		} finally {
			state.pending.delete(thread.id);
			render(thread);
		}
	}

	function friendlyError(e) {
		if (ST.isContextGone(e)) return RELOAD_TEXT;
		if (e?.kind === 'rpc' && (e.status === 403 || e.status === 404)) return `Claude refused this request (${e.status}). Its private requests may have changed. Details are in the browser console.`;
		if (e?.status === 429) return 'You have hit a usage limit. Try again later.';
		if (['no-engine', 'needs-consent', 'no-temp'].includes(e?.kind)) return `${String(e.message).replace(/\.$/, '')}.`;
		return String(e?.message || e).replace(/\.$/, '') + '. Details are in the browser console.';
	}

	async function deleteThread(thread) {
		if (!ST.extensionAlive()) { retire('extension context gone'); state.errors.set(thread.id, RELOAD_TEXT); render(thread); return; }
		if (!confirm('Delete this side thread?')) return;
		if (site.canDeleteSide(thread) && confirm(`Also delete its side chat from ${site.name}?`)) {
			try { await site.deleteSide(thread); } catch (e) { alert(friendlyError(e)); }
		}
		try { await ST.store.deleteThread(site.id, thread.convId, thread.id); } catch (e) { if (!ST.isContextGone(e)) throw e; }
		await closeThread(thread.id);
		await loadThreads();
	}

	// ======== pinned sentences: highlights and reopening ========

	function refreshHighlights() {
		if (!globalThis.CSS?.highlights || typeof Highlight === 'undefined') return;
		const found = [];
		for (const t of state.threads) {
			if (!t.exchanges.length) continue;
			const f = locate(t);
			if (f) found.push({ thread: t, range: f.range });
		}
		state.highlights = found;
		CSS.highlights.set('side-thread', new Highlight(...found.map(f => f.range)));
	}

	let timer = null;
	const onPageChange = () => { clearTimeout(timer); timer = setTimeout(() => { if (retired) return; reattach(); refreshHighlights(); }, 250); };
	const observer = new MutationObserver((records) => {
		// Ignore changes inside our own elements.
		if (records.every(r => r.target?.closest?.('[data-side-thread-host]') || [...r.addedNodes, ...r.removedNodes].every(n => n.nodeType === 1 && n.hasAttribute?.('data-side-thread-host')))) return;
		onPageChange();
	});
	observer.observe(document.body, { childList: true, subtree: true, characterData: true });
	cleanups.push(() => observer.disconnect());

	on(document, 'click', (e) => {
		if (pill.isEvent(e) || fromOurUi(e) || !state.highlights.length) return;
		const sel = window.getSelection();
		if (sel && !sel.isCollapsed) return;
		let node = null, offset = 0;
		if (document.caretPositionFromPoint) {
			const p = document.caretPositionFromPoint(e.clientX, e.clientY);
			if (p) { node = p.offsetNode; offset = p.offset; }
		} else if (document.caretRangeFromPoint) {
			const r = document.caretRangeFromPoint(e.clientX, e.clientY);
			if (r) { node = r.startContainer; offset = r.startOffset; }
		}
		if (!node) return;
		const hit = state.highlights.find(h => { try { return h.range.isPointInRange(node, offset); } catch { return false; } });
		if (hit) openThread(hit.thread);
	});

	// ======== following the open chat (these sites are single-page apps) ========

	async function loadThreads() {
		try { state.settings = await ST.store.getSettings(); } catch { state.settings = {}; }
		try {
			state.threads = state.conv ? await ST.store.listThreads(site.id, state.conv) : [];
		} catch (e) {
			if (ST.isContextGone(e)) { retire('extension context gone'); return; }
			console.warn('[SideThread] could not read saved threads', e);
			state.threads = [];
		}
		for (const o of state.open.values()) {
			const fresh = state.threads.find(t => t.id === o.thread.id);
			if (fresh) { fresh.orgId ||= o.thread.orgId; Object.assign(o.thread, fresh); }
		}
		updateList();
		onPageChange();
	}

	// ======== the list of side threads in this chat ========
	// A small button at the side of the page lists every side thread in the open chat; picking one
	// scrolls to its sentence and opens it. It can be hidden in the popup.
	function updateList() {
		const items = state.threads.filter(t => t.exchanges.length).sort((a, b) => (a.exchanges[0]?.at || 0) - (b.exchanges[0]?.at || 0));
		list.update(state.settings.showList === false ? [] : items.map(t => ({ id: t.id, quote: t.quote, count: t.exchanges.length })), document.querySelector(site.ANSWER || 'main') || document.body);
	}

	async function onLocation() {
		if (retired) return;
		const conv = site.conversationId();
		if (conv === state.conv) return;
		state.conv = conv;
		for (const id of [...state.open.keys()]) closeThread(id);
		await loadThreads();
	}
	try {
		const onStorage = (changes) => { if (changes['st:settings']) ST.store.getSettings().then(s => { state.settings = s; updateList(); for (const o of state.open.values()) render(o.thread); }).catch(() => {}); };
		chrome.storage.onChanged.addListener(onStorage);
		cleanups.push(() => { try { chrome.storage.onChanged.removeListener(onStorage); } catch {} });
	} catch { /* extension reloaded */ }
	const locTimer = setInterval(onLocation, 800);
	cleanups.push(() => clearInterval(locTimer));
	onLocation();
	log('ready', site.id, VERSION);
})();
