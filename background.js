// background.js: the extension's service worker. It does two things.
// 1. ChatGPT side threads (experimental): it opens a background tab with a ChatGPT temporary chat
//    for a side thread, sends it the thread's context pack, then passes follow-ups and answers
//    between that tab and the chat you are reading. One such tab per conversation is kept.
// 2. After an install or update, it loads the new version into claude.ai and ChatGPT tabs that are
//    already open, so they don't keep running a disconnected old copy. Old copies are told to stop.
'use strict';

const HELPER_URL = 'https://chatgpt.com/?temporary-chat=true';
const helpers = new Map(); // key -> { tabId, port, ready, resolveReady, seeded, pending, queue }

const CONTENT = (chrome.runtime.getManifest().content_scripts || []).find(c => (c.js || []).includes('src/content.js'));

chrome.runtime.onInstalled.addListener(async () => {
	if (!CONTENT) return;
	const tabs = await chrome.tabs.query({ url: CONTENT.matches });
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
			h.pending?.reject(Object.assign(new Error('The ChatGPT background tab was closed'), { kind: 'helper' }));
			helpers.delete(key);
		}
	}
});

// Sends one prompt to a helper tab and waits for its answer.
function runInHelper(h, key, prompt, onPartial) {
	return new Promise((resolve, reject) => {
		h.pending = { resolve, reject, onPartial };
		h.port.postMessage({ type: 'send', key, prompt });
	});
}

// Mermaid (the diagram library) is large, so it is added to a tab only when an answer has a diagram.
chrome.runtime.onMessage.addListener((m, sender, reply) => {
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
				if (!h) { h = {}; helpers.set(m.key, h); }
				h.port = port; h.tabId = tabId;
				h.resolveReady?.();
				return;
			}
			if (m.type === 'idle') {
				if (h?.tabId) chrome.tabs.remove(h.tabId).catch(() => {});
				helpers.delete(m.key);
				return;
			}
			const p = h?.pending;
			if (!p) return;
			if (m.type === 'partial') p.onPartial?.(m.html);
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
			try {
				let h = helpers.get(m.key);
				if (!h || !(await tabAlive(h.tabId))) {
					// Keep one helper tab per conversation: close the tab of any other thread in it.
					const prefix = m.key.split('-').slice(0, 2).join('-') + '-';
					for (const [k, other] of helpers) {
						if (k !== m.key && k.startsWith(prefix) && other.tabId && !other.pending) { chrome.tabs.remove(other.tabId).catch(() => {}); helpers.delete(k); }
					}
					h = { seeded: false };
					h.ready = new Promise(r => { h.resolveReady = r; });
					helpers.set(m.key, h);
					const tab = await chrome.tabs.create({ url: `${HELPER_URL}#st-helper=${encodeURIComponent(m.key)}`, active: false });
					h.tabId = tab.id;
				}
				if (!h.port) await withTimeout(h.ready || Promise.resolve(), 30000, 'The ChatGPT helper tab did not load. Are you signed in to ChatGPT?');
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
						last = await runInHelper(h, m.key, m.seed, m.prompt ? null : html => port.postMessage({ type: 'partial', html }));
						h.seeded = true;
						reseeded = !!m.prompt;
					}
					if (m.prompt) last = await runInHelper(h, m.key, m.prompt, html => port.postMessage({ type: 'partial', html }));
					port.postMessage({ type: 'done', html: last?.html || '', text: last?.text || '', reseeded });
				} finally {
					release();
				}
			} catch (e) {
				port.postMessage({ type: 'error', message: e.message, kind: e.kind || 'helper' });
			}
		});
	}
});
