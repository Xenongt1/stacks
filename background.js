// background.js: the extension's service worker. It does four things.
// 1. Engines (experimental): for a side thread answered by Claude, ChatGPT or Gemini from another
//    page, it opens a background tab with that AI's temporary chat, sends it the thread's context
//    pack, then passes follow-ups and answers between that tab and the page you are reading. One
//    such tab per conversation and engine is kept.
// 2. After an install or update, it loads the new version into open tabs it runs in, so they don't
//    keep running a disconnected old copy. Old copies are told to stop.
// 3. It loads the diagram library into a tab when an answer has a diagram.
// 4. It turns Stacks on for other sites you allow from the popup.
// 5. It keeps one background tab ready per AI, loaded as soon as you highlight, and hands it to the
//    next side thread, so asking doesn't wait for a page to load.
'use strict';

const HELPER_URLS = {
	chatgpt: 'https://chatgpt.com/?temporary-chat=true',
	claude: 'https://claude.ai/new',
	gemini: 'https://gemini.google.com/app',
	perplexity: 'https://www.perplexity.ai/',
	grok: 'https://grok.com/',
	deepseek: 'https://chat.deepseek.com/',
	// 'site': the page's own site, driven by guesswork (src/helper/helper.js, autoSend). Its address is
	// the origin sent with the request.
};
const ENGINE_NAMES = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', perplexity: 'Perplexity', grok: 'Grok', deepseek: 'DeepSeek', site: 'this site' };

const helpers = new Map(); // key -> { tabId, port, ready, resolveReady, seeded, pending, queue, warmFor }

// ======== a tab kept ready per AI ========
// When you highlight, the page asks for a ready tab for the AI that would answer. It loads in the
// background (and switches the AI to its temporary or private mode, sending nothing), then waits
// under a "wm-" key. The next side thread that needs a tab takes it over instead of opening one.
// An unused ready tab closes after WARM_MS.
const WARM_MS = 5 * 60000;
const warm = new Map(); // engine slot ('gemini', or 'site:https://…') -> { key, timer }
const slotFor = (engine, origin) => (engine === 'site' ? `site:${origin}` : engine);
function urlFor(engine, origin) {
	if (engine === 'site') return /^https:\/\/[a-z0-9.-]+$/i.test(origin || '') ? `${origin}/` : null;
	return HELPER_URLS[engine] || null;
}
function openHelperTab(key, url, extra = {}) {
	const h = { seeded: false, ...extra };
	h.ready = new Promise(r => { h.resolveReady = r; });
	helpers.set(key, h);
	return chrome.tabs.create({ url: `${url}#st-helper=${encodeURIComponent(key)}`, active: false })
		.then(tab => { h.tabId = tab.id; return h; }, (e) => { helpers.delete(key); throw e; });
}
function dropWarm(slot) {
	const w = warm.get(slot);
	if (!w) return;
	clearTimeout(w.timer);
	warm.delete(slot);
	const h = helpers.get(w.key);
	if (h?.tabId) chrome.tabs.remove(h.tabId).catch(() => {});
	helpers.delete(w.key);
}
async function warmUp(engine, origin) {
	const url = urlFor(engine, origin);
	if (!url) return { ok: false };
	const slot = slotFor(engine, origin);
	const w = warm.get(slot);
	if (w) {
		const h = helpers.get(w.key);
		if (h && await tabAlive(h.tabId)) {
			clearTimeout(w.timer); w.timer = setTimeout(() => dropWarm(slot), WARM_MS);
			return { ok: true, reused: true };
		}
		warm.delete(slot); helpers.delete(w.key);
	}
	const key = `wm-${engine.slice(0, 2)}-${Math.random().toString(36).slice(2, 12)}`;
	const entry = { key, timer: setTimeout(() => dropWarm(slot), WARM_MS) };
	warm.set(slot, entry);
	try {
		const h = await openHelperTab(key, url, { warmFor: slot });
		h.ready.then(() => h.port?.postMessage({ type: 'prepare', key }));
	} catch (e) { clearTimeout(entry.timer); warm.delete(slot); return { ok: false, error: e?.message }; }
	return { ok: true };
}
// Gives the ready tab for this AI to a thread: the same tab, now under the thread's key.
async function takeWarm(engine, origin, key) {
	const slot = slotFor(engine, origin);
	const w = warm.get(slot);
	if (!w) return null;
	clearTimeout(w.timer);
	warm.delete(slot);
	const h = helpers.get(w.key);
	helpers.delete(w.key);
	if (!h || !(await tabAlive(h.tabId))) return null;
	delete h.warmFor;
	h.key = key;
	helpers.set(key, h);
	h.port?.postMessage({ type: 'rekey', key, from: w.key });
	return h;
}

const CONTENT = (chrome.runtime.getManifest().content_scripts || []).find(c => (c.js || []).includes('src/content.js'));

chrome.runtime.onInstalled.addListener(async () => {
	if (!CONTENT) return;
	let extra = [];
	try { extra = (await chrome.scripting.getRegisteredContentScripts()).flatMap(s => s.matches || []); } catch { /* none */ }
	const tabs = await chrome.tabs.query({ url: [...CONTENT.matches, ...extra] });
	for (const tab of tabs) {
		if (!tab.id || tab.discarded) continue;
		try {
			if (CONTENT.css?.length) await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: CONTENT.css });
			await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT.js });
		} catch (e) {
			console.debug('[SideThread] could not load into tab', tab.id, e?.message);
		}
	}
});

async function tabAlive(tabId) {
	if (!tabId) return false;
	try { await chrome.tabs.get(tabId); return true; } catch { return false; }
}

function withTimeout(promise, ms, message) {
	return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(message)), ms))]);
}

chrome.tabs.onRemoved.addListener((tabId) => {
	for (const [key, h] of helpers) {
		if (h.tabId === tabId) {
			h.pending?.reject(Object.assign(new Error('The background answer tab was closed'), { kind: 'helper' }));
			helpers.delete(key);
		}
	}
});

// Sends one prompt to a helper tab and waits for its answer.
// Turns Stacks on or off for a site the user allowed in the popup. The popup asks Chrome for the
// site permission first; here the scripts are registered for it and loaded into the open tab.
async function siteSwitch({ type, origin, tabId }) {
	if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin || '')) throw new Error('Not a web site');
	const id = `stacks-${origin.replace(/^https:\/\//, '').replace(/[^a-z0-9]/gi, '_')}`;
	const existing = (await chrome.scripting.getRegisteredContentScripts({ ids: [id] })).length > 0;
	if (type === 'disable-site') {
		if (existing) await chrome.scripting.unregisterContentScripts({ ids: [id] });
		await chrome.permissions.remove({ origins: [`${origin}/*`] }).catch(() => {});
		return { ok: true };
	}
	if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) throw new Error('Chrome did not give access to this site');
	if (!existing) await chrome.scripting.registerContentScripts([{ id, matches: [`${origin}/*`], js: CONTENT.js, css: CONTENT.css || [], runAt: 'document_idle', persistAcrossSessions: true }]);
	if (tabId) {
		if (CONTENT.css?.length) await chrome.scripting.insertCSS({ target: { tabId }, files: CONTENT.css }).catch(() => {});
		await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT.js }).catch(() => {});
	}
	return { ok: true };
}

function runInHelper(h, key, prompt, onPartial) {
	return new Promise((resolve, reject) => {
		h.pending = { resolve, reject, onPartial };
		h.port.postMessage({ type: 'send', key, prompt });
	});
}

// Mermaid (the diagram library) is large, so it is added to a tab only when an answer has a diagram.
chrome.runtime.onMessage.addListener((m, sender, reply) => {
	if (m?.type === 'enable-site' || m?.type === 'disable-site') { siteSwitch(m).then(reply, e => reply({ ok: false, error: e?.message || String(e) })); return true; }
	if (m?.type === 'warm') { warmUp(m.engine, m.origin || sender.origin).then(reply, () => reply({ ok: false })); return true; }
	if (m?.type !== 'load-mermaid' || !sender.tab?.id) return false;
	chrome.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ['src/vendor/mermaid.min.js'] })
		.then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e?.message || String(e) }));
	return true;
});

chrome.runtime.onConnect.addListener((port) => {
	if (port.name === 'st-helper') {
		const tabId = port.sender?.tab?.id;
		port.onMessage.addListener((m) => {
			if (!m || typeof m.key !== 'string') return;
			let h = helpers.get(m.key);
			if (m.type === 'hello') {
				// Only a tab this worker opened for that key may serve it, so a page can't claim one.
				if (!h || (h.tabId && h.tabId !== tabId)) return;
				h.port = port; h.tabId = tabId;
				h.resolveReady?.();
				return;
			}
			if (m.type === 'idle') {
				// A helper tab with nothing to do closes, also one left over from before a restart.
				const id = h?.tabId || ((port.sender?.tab?.url || '').includes('#st-helper=') ? tabId : null);
				if (id) chrome.tabs.remove(id).catch(() => {});
				if (h?.warmFor) { clearTimeout(warm.get(h.warmFor)?.timer); warm.delete(h.warmFor); }
				helpers.delete(m.key);
				return;
			}
			const p = h?.pending;
			if (!p) return;
			if (m.type === 'partial') p.onPartial?.(m);
			else if (m.type === 'done') { h.pending = null; p.resolve(m); }
			else if (m.type === 'error') { h.pending = null; p.reject(Object.assign(new Error(m.message), { kind: m.kind })); }
		});
		port.onDisconnect.addListener(() => {
			for (const h of helpers.values()) if (h.port === port) h.port = null;
		});
		return;
	}

	if (port.name === 'st-ask') {
		port.onMessage.addListener(async (m) => {
			if (!m || m.type !== 'ask' || typeof m.key !== 'string') return;
			const siteUrl = m.engine === 'site' && /^https:\/\/[a-z0-9.-]+$/i.test(m.origin || '') ? `${m.origin}/` : null;
			if (m.engine === 'site' && !siteUrl) { port.postMessage({ type: 'error', message: 'No site to ask', kind: 'helper' }); return; }
			const engine = siteUrl ? 'site' : (HELPER_URLS[m.engine] ? m.engine : 'chatgpt');
			const name = ENGINE_NAMES[engine];
			const relay = p => port.postMessage({ type: 'partial', html: p.html || '', text: p.text || '', markdown: !!p.markdown });
			try {
				let h = helpers.get(m.key);
				if (!h || !(await tabAlive(h.tabId))) {
					// Keep one helper tab per conversation: close the tab of any other thread in it.
					const prefix = m.key.split('-').slice(0, 2).join('-') + '-';
					for (const [k, other] of helpers) {
						if (k !== m.key && k.startsWith(prefix) && other.tabId && !other.pending) { chrome.tabs.remove(other.tabId).catch(() => {}); helpers.delete(k); }
					}
					h = await takeWarm(engine, m.origin, m.key) || await openHelperTab(m.key, siteUrl || HELPER_URLS[engine]);
				}
				if (!h.port) await withTimeout(h.ready || Promise.resolve(), 30000, `The ${name} helper tab did not load. Are you signed in to ${name}?`);
				// Messages to one helper go one at a time.
				const prev = h.queue || Promise.resolve();
				let release;
				h.queue = new Promise(r => { release = r; });
				await prev;
				try {
					let reseeded = false;
					let last = null;
					if (!h.seeded) {
						if (!m.seed) throw Object.assign(new Error('The background tab has no context yet'), { kind: 'side-gone' });
						last = await runInHelper(h, m.key, m.seed, m.prompt ? null : relay);
						h.seeded = true;
						reseeded = !!m.prompt;
					}
					if (m.prompt) last = await runInHelper(h, m.key, m.prompt, relay);
					port.postMessage({ type: 'done', html: last?.html || '', text: last?.text || '', markdown: !!last?.markdown, reseeded });
				} finally {
					release();
				}
			} catch (e) {
				// The AI couldn't be put in its temporary or incognito mode: close its tab, nothing was sent there.
				if (e.kind === 'no-temp') { const h = helpers.get(m.key); if (h?.tabId) chrome.tabs.remove(h.tabId).catch(() => {}); helpers.delete(m.key); }
				port.postMessage({ type: 'error', message: e.message, kind: e.kind || 'helper' });
			}
		});
	}
});
