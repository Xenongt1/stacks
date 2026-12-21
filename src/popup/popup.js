// popup.js: picks who answers side questions, and turns Stacks on or off for the open site.
(function () {
	'use strict';
	const $ = id => document.getElementById(id);
	const status = (text, err = false) => { $('status').textContent = text; $('status').classList.toggle('err', err); };
	const BUILT_IN = (chrome.runtime.getManifest().host_permissions || []).map(p => p.replace(/\/\*$/, ''));
	// Sites whose own AI Stacks already drives (src/core/engines.js and src/sites/).
	const OWN = ['https://claude.ai', 'https://chatgpt.com', 'https://chat.openai.com', 'https://gemini.google.com', 'https://www.perplexity.ai', 'https://grok.com', 'https://chat.deepseek.com'];
	const getSettings = async () => { const r = await chrome.storage.local.get('st:settings'); const s = r['st:settings']; return s && typeof s === 'object' ? s : {}; };
	const setSettings = async patch => chrome.storage.local.set({ 'st:settings': { ...(await getSettings()), ...patch } });

	chrome.storage.local.get('st:settings').then((r) => {
		const s = r['st:settings'] && typeof r['st:settings'] === 'object' ? r['st:settings'] : {};
		$('engine').value = s.engine || 'auto';
		if (!$('engine').value) $('engine').value = 'auto'; // a choice this version no longer has
		$('allow-deepseek').checked = !!s.allowHistory?.deepseek;
		$('show-list').checked = s.showList !== false;
	});
	if (/Mac/.test(navigator.platform || '')) $('shortcut').textContent = 'Option+S';
	$('show-list').addEventListener('change', async () => {
		await setSettings({ showList: $('show-list').checked });
		status($('show-list').checked ? 'Saved. The list shows on pages with side threads.' : 'Saved. The list is hidden.');
	});
	$('allow-deepseek').addEventListener('change', async () => {
		const r = await chrome.storage.local.get('st:settings');
		const s = r['st:settings'] && typeof r['st:settings'] === 'object' ? r['st:settings'] : {};
		await chrome.storage.local.set({ 'st:settings': { ...s, allowHistory: { ...(s.allowHistory || {}), deepseek: $('allow-deepseek').checked } } });
		status($('allow-deepseek').checked ? 'Saved. DeepSeek side chats will appear in your DeepSeek history.' : 'Saved. DeepSeek will not be asked.');
	});
	$('engine').addEventListener('change', async () => {
		const r = await chrome.storage.local.get('st:settings');
		const s = r['st:settings'] && typeof r['st:settings'] === 'object' ? r['st:settings'] : {};
		await chrome.storage.local.set({ 'st:settings': { ...s, engine: $('engine').value } });
		status('Saved. New side threads use it; existing ones keep the AI they started with.');
	});

	(async () => {
		const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
		let origin = '';
		try { const u = new URL(tab?.url || ''); if (u.protocol === 'https:') origin = u.origin; } catch { /* not a web page */ }
		const btn = $('site-btn');
		if (!origin) { $('site-text').textContent = 'Stacks works on web pages (https).'; return; }
		const host = new URL(origin).host;
		// For a chat site whose AI Stacks doesn't know, let it try that AI by guessing.
		const showAuto = async () => {
			if (OWN.includes(origin)) return;
			const s = await getSettings();
			$('auto-row').hidden = false;
			$('auto-text').textContent = `Try ${host}'s own AI. Only for an AI chat site. Stacks guesses where its message box is, and side chats there may be saved in its history.`;
			$('allow-auto').checked = !!s.allowAuto?.[origin];
			$('allow-auto').onchange = async () => {
				const cur = await getSettings();
				await setSettings({ allowAuto: { ...(cur.allowAuto || {}), [origin]: $('allow-auto').checked } });
				status($('allow-auto').checked ? `Saved. ${host}'s own AI answers side questions here.` : `Saved. ${host}'s own AI won't be asked.`);
			};
		};
		if (BUILT_IN.includes(origin)) { $('site-text').textContent = `Stacks is on for ${host}.`; showAuto(); return; }
		const on = await chrome.permissions.contains({ origins: [`${origin}/*`] });
		if (on) showAuto();
		$('site-text').textContent = on ? `Stacks is on for ${host}.` : `Stacks is off for ${host}. Turn it on to use side threads on this site.`;
		btn.textContent = on ? `Turn off for ${host}` : `Turn on for ${host}`;
		btn.hidden = false;
		btn.addEventListener('click', async () => {
			try {
				if (on) {
					await chrome.runtime.sendMessage({ type: 'disable-site', origin });
					status('Turned off. Reload the page to remove it.');
				} else {
					// Chrome shows its own prompt for the site here.
					const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
					if (!granted) { status('Chrome did not give access, so nothing changed.', true); return; }
					const r = await chrome.runtime.sendMessage({ type: 'enable-site', origin, tabId: tab.id });
					if (!r?.ok) throw new Error(r?.error || 'could not turn it on');
					status('Turned on. Select part of an answer to try it.');
					showAuto();
				}
				btn.hidden = true;
			} catch (e) { status(String(e.message || e), true); }
		});
	})();
})();
