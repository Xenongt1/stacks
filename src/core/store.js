// store.js: side threads and settings in chrome.storage.local (on this computer only).
// Schema 3 (v0.3): threads are keyed by site and chat. Older saved data is migrated once and any
// entry that doesn't look right is dropped instead of breaking the page.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	// After the extension is updated, removed or reloaded, scripts already running in open tabs lose
	// their connection to it, and every chrome.* call throws "Extension context invalidated".
	ST.extensionAlive = function () {
		try { return !!(globalThis.chrome && chrome.runtime && chrome.runtime.id); } catch { return false; }
	};
	ST.isContextGone = function (e) {
		return e?.kind === 'reload' || /extension context invalidated/i.test(String(e?.message || e || ''));
	};
	const area = () => {
		if (!ST.extensionAlive()) {
			const e = new Error('The extension was updated or reloaded');
			e.kind = 'reload';
			throw e;
		}
		return chrome.storage.local;
	};

	const SCHEMA = 3;
	const threadsKey = (site, conv) => `st:t3:${site}:${conv}`;
	const DEFAULT_SETTINGS = { engine: 'auto' }; // auto or an engine name (src/core/engines.js); showList false hides the thread list

	// Keeps only well-formed threads, filling fields that older versions didn't have.
	ST.normalizeThread = function (t, site, conv) {
		if (!t || typeof t !== 'object' || typeof t.id !== 'string' || typeof t.quote !== 'string' || !t.quote.trim()) return null;
		const exchanges = Array.isArray(t.exchanges)
			? t.exchanges.filter(e => e && typeof e.question === 'string' && (typeof e.response === 'string' || typeof e.html === 'string'))
			: [];
		return {
			id: t.id,
			site: t.site || site,
			convId: t.convId || conv,
			orgId: typeof t.orgId === 'string' ? t.orgId : null,
			turnKey: typeof t.turnKey === 'string' ? t.turnKey : null,
			quote: t.quote,
			createdAt: Number(t.createdAt) || Date.now(),
			updatedAt: Number(t.updatedAt) || Date.now(),
			mode: ['native', 'sidechat', 'helper', 'hub', 'pack'].includes(t.mode) ? t.mode : null,
			engine: ['claude', 'chatgpt', 'gemini', 'perplexity', 'grok', 'deepseek', 'site'].includes(t.engine) ? t.engine : null,
			hubN: Number.isInteger(t.hubN) ? t.hubN : null,
			hubFor: Number(t.hubFor) || null,
			sideConvId: typeof t.sideConvId === 'string' ? t.sideConvId : null,
			sideTemporary: !!t.sideTemporary,
			sidePlatform: t.sidePlatform === 'legacy' ? 'legacy' : (t.sidePlatform === 'merged' ? 'merged' : null),
			sideLastAssistantId: typeof t.sideLastAssistantId === 'string' ? t.sideLastAssistantId : null,
			fallbackReason: typeof t.fallbackReason === 'string' ? t.fallbackReason : '',
			exchanges,
		};
	};

	let migrated = null;
	async function migrate() {
		if (migrated) return migrated;
		migrated = (async () => {
			const s = area();
			const { 'st:schema': have } = await s.get('st:schema');
			if (have >= SCHEMA) return;
			const all = await s.get(null);
			const out = {};
			const remove = [];
			for (const [k, v] of Object.entries(all)) {
				const m = k.match(/^st:threads:(.+)$/); // v0.1 and v0.2 kept claude.ai threads here
				if (!m) continue;
				remove.push(k);
				const list = (Array.isArray(v) ? v : []).map(t => ST.normalizeThread(t, 'claude', m[1])).filter(Boolean);
				// Side chats from v0.1/v0.2 were normal (listed) chats.
				if (list.length) out[threadsKey('claude', m[1])] = list;
			}
			out['st:schema'] = SCHEMA;
			await s.set(out);
			if (remove.length) await s.remove(remove);
		})().catch((e) => { migrated = null; throw e; });
		return migrated;
	}

	ST.store = {
		migrate,
		async getSettings() {
			const r = await area().get('st:settings');
			const v = r['st:settings'];
			return { ...DEFAULT_SETTINGS, ...(v && typeof v === 'object' ? v : {}) };
		},
		async isNativeBlocked(org) {
			const r = await area().get(`st:nativeBlocked:${org}`);
			return !!r[`st:nativeBlocked:${org}`];
		},
		async setNativeBlocked(org, value) {
			if (value) await area().set({ [`st:nativeBlocked:${org}`]: Date.now() });
			else await area().remove(`st:nativeBlocked:${org}`);
		},
		async listThreads(site, conv) {
			await migrate();
			const r = await area().get(threadsKey(site, conv));
			const raw = r[threadsKey(site, conv)];
			return (Array.isArray(raw) ? raw : []).map(t => ST.normalizeThread(t, site, conv)).filter(Boolean);
		},
		async saveThread(thread) {
			const list = await ST.store.listThreads(thread.site, thread.convId);
			const i = list.findIndex(t => t.id === thread.id);
			thread.updatedAt = Date.now();
			if (i === -1) list.push(thread); else list[i] = thread;
			await area().set({ [threadsKey(thread.site, thread.convId)]: list });
		},
		async deleteThread(site, conv, id) {
			const list = (await ST.store.listThreads(site, conv)).filter(t => t.id !== id);
			await area().set({ [threadsKey(site, conv)]: list });
		},
	};
})();
