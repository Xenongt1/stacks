// The service worker with a fake chrome API: opens one helper tab per side thread, relays messages
// both ways, reuses the tab for follow-ups, and loads the new version into open tabs after an update.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const code = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makePort(name, sender) {
	const msgL = [], discL = [];
	const port = { name, sender, sent: [], onMessage: { addListener: f => msgL.push(f) }, onDisconnect: { addListener: f => discL.push(f) },
		postMessage(m) { port.sent.push(m); port.peer?.deliver(m); }, deliver: m => msgL.forEach(f => f(m)), disconnect() { discL.forEach(f => f()); } };
	return port;
}

function setup() {
	const listeners = { connect: [], installed: [], removed: [], message: [] };
	const tabs = new Map([[5, { id: 5, url: 'https://claude.ai/chat/x' }]]);
	let nextId = 100;
	const injected = [];
	const registered = [];
	const granted = new Set();
	const chrome = {
		runtime: { getManifest: () => manifest, onMessage: { addListener: f => listeners.message.push(f) }, onConnect: { addListener: f => listeners.connect.push(f) }, onInstalled: { addListener: f => listeners.installed.push(f) } },
		tabs: {
			query: async () => [...tabs.values()],
			get: async id => { if (!tabs.has(id)) throw new Error('no tab'); return tabs.get(id); },
			create: async ({ url }) => { const t = { id: nextId++, url }; tabs.set(t.id, t); setTimeout(() => helperLoads(t), 5); return t; },
			remove: async id => { tabs.delete(id); listeners.removed.forEach(f => f(id)); },
			onRemoved: { addListener: f => listeners.removed.push(f) },
		},
		scripting: {
			insertCSS: async a => injected.push(['css', a]), executeScript: async a => injected.push(['js', a]),
			getRegisteredContentScripts: async ({ ids } = {}) => registered.filter(r => !ids || ids.includes(r.id)),
			registerContentScripts: async list => registered.push(...list),
			unregisterContentScripts: async ({ ids }) => { for (const id of ids) registered.splice(registered.findIndex(r => r.id === id), 1); },
		},
		permissions: { contains: async ({ origins }) => origins.every(o => granted.has(o)), remove: async ({ origins }) => origins.forEach(o => granted.delete(o)) },
	};
	const helperPorts = [];
	function helperLoads(tab) {
		let key = decodeURIComponent(tab.url.split('#st-helper=')[1]);
		const p = makePort('st-helper', { tab: { id: tab.id } });
		p.received = [];
		helperPorts.push(p);
		listeners.connect.forEach(f => f(p));
		// The helper's side: answer each prompt.
		p.postMessage = (m) => { p.received.push(m); if (m.type === 'rekey') key = m.key; };
		const toBg = m => p.deliver(m);
		p.answer = (html) => { toBg({ type: 'partial', key, html: '<p>…</p>' }); toBg({ type: 'done', key, html, text: 'x' }); };
		toBg({ type: 'hello', key });
	}
	const ctx = { chrome, console, setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; }, clearTimeout, Promise, Map, encodeURIComponent };
	vm.runInNewContext(code, ctx);
	const ask = (key, seed, prompt, engine) => {
		const port = makePort('st-ask', { tab: { id: 5 } });
		const got = [];
		port.postMessage = m => got.push(m); // background -> origin
		listeners.connect.forEach(f => f(port));
		port.deliver({ type: 'ask', key, seed, prompt, engine });
		return got;
	};
	return { listeners, tabs, injected, helperPorts, ask, registered, granted, ctx };
}

test('the first call opens a helper tab and sends the context pack; later calls send only the question', async () => {
	const env = setup();
	const got = env.ask('t-c0ffee00-aaaaaaaaaaaa', 'PACK WITH QUESTION', null);
	await sleep(40);
	assert.equal(env.helperPorts.length, 1);
	assert.match([...env.tabs.values()].at(-1).url, /chatgpt\.com\/\?temporary-chat=true#st-helper=t-c0ffee00-aaaaaaaaaaaa/);
	assert.equal(env.helperPorts[0].received[0].prompt, 'PACK WITH QUESTION');
	env.helperPorts[0].answer('<p>Ready</p>');
	await sleep(10);
	assert.deepEqual(got.map(m => m.type), ['partial', 'done']);
	const got2 = env.ask('t-c0ffee00-aaaaaaaaaaaa', 'RESTART PACK', 'A follow-up');
	await sleep(20);
	assert.equal(env.helperPorts.length, 1, 'same tab');
	assert.equal(env.helperPorts[0].received.length, 2, JSON.stringify(got2));
	assert.equal(env.helperPorts[0].received[1].prompt, 'A follow-up', 'no pack again');
	env.helperPorts[0].answer('<p>A</p>');
	await sleep(10);
	assert.equal(got2.at(-1).type, 'done');
	assert.equal(got2.at(-1).reseeded, false);
});

test('if the helper tab was closed, a new one gets the saved conversation first, then the question', async () => {
	const env = setup();
	env.ask('t-c0ffee00-bbbbbbbbbbbb', 'SEED', null);
	await sleep(40);
	env.helperPorts[0].answer('<p>Ready</p>');
	await sleep(10);
	const firstTab = [...env.tabs.values()].at(-1).id;
	env.tabs.delete(firstTab); env.listeners.removed.forEach(f => f(firstTab));
	const got = env.ask('t-c0ffee00-bbbbbbbbbbbb', 'SEED', 'Side question 2');
	await sleep(40);
	assert.equal(env.helperPorts.length, 2);
	assert.equal(env.helperPorts[1].received[0].prompt, 'SEED');
	env.helperPorts[1].answer('<p>Ready</p>');
	await sleep(10);
	assert.equal(env.helperPorts[1].received[1].prompt, 'Side question 2');
	env.helperPorts[1].answer('<p>B</p>');
	await sleep(10);
	assert.equal(got.at(-1).type, 'done');
	assert.equal(got.at(-1).reseeded, true);
});

test('after install or update, the content scripts are loaded into open tabs', async () => {
	const env = setup();
	await env.listeners.installed[0]();
	assert.deepEqual(env.injected.map(x => x[0]), ['css', 'js']);
	assert.ok(env.injected[1][1].files.includes('src/content.js'));
});

test('a new side thread in the same conversation closes the older idle helper tab', async () => {
	const env = setup();
	env.ask('t-c0ffee00-aaaaaaaaaaaa', 'PACK 1', null);
	await sleep(40);
	env.helperPorts[0].answer('<p>One</p>');
	await sleep(10);
	const firstTab = env.helperPorts[0].sender.tab.id;
	env.ask('t-c0ffee00-cccccccccccc', 'PACK 2', null);
	await sleep(40);
	assert.equal(env.helperPorts.length, 2);
	assert.equal(env.tabs.has(firstTab), false, 'the older tab was closed');
	env.ask('t-99999999-dddddddddddd', 'PACK 3', null);
	await sleep(40);
	assert.equal(env.tabs.has(env.helperPorts[1].sender.tab.id), true, 'another conversation keeps its own tab');
});

test('the diagram library is added to a tab only when it asks', async () => {
	const env = setup();
	assert.equal(env.injected.length, 0);
	const reply = await new Promise((resolve) => {
		const keep = env.listeners.message[0]({ type: 'load-mermaid' }, { tab: { id: 5 }, frameId: 0 }, resolve);
		assert.equal(keep, true);
	});
	assert.equal(reply.ok, true);
	assert.equal(env.injected[0][1].files.join(), 'src/vendor/mermaid.min.js');
	assert.equal(env.listeners.message[0]({ type: 'other' }, { tab: { id: 5 } }, () => {}), false);
});

test('each engine opens its own temporary chat page', async () => {
	const env = setup();
	env.ask('cl-aaaaaaaa-111111111111', 'P', null, 'claude');
	env.ask('ge-aaaaaaaa-222222222222', 'P', null, 'gemini');
	await sleep(40);
	const urls = [...env.tabs.values()].map(t => t.url);
	assert.ok(urls.includes('https://claude.ai/new#st-helper=cl-aaaaaaaa-111111111111'));
	assert.ok(urls.includes('https://gemini.google.com/app#st-helper=ge-aaaaaaaa-222222222222'));
});

test('a Markdown answer from the Claude helper is passed on as Markdown', async () => {
	const env = setup();
	const got = env.ask('cl-bbbbbbbb-333333333333', 'P', null, 'claude');
	await sleep(40);
	const hp = env.helperPorts[0];
	hp.deliver({ type: 'partial', key: 'cl-bbbbbbbb-333333333333', text: 'Hal', markdown: true });
	hp.deliver({ type: 'done', key: 'cl-bbbbbbbb-333333333333', text: '**Half**', markdown: true });
	await sleep(10);
	assert.equal(got[0].markdown, true);
	assert.equal(got[0].text, 'Hal');
	assert.equal(got.at(-1).markdown, true);
	assert.equal(got.at(-1).text, '**Half**');
});

test('turning a site on registers the scripts for it only when Chrome gave access', async () => {
	const env = setup();
	const call = m => new Promise(r => env.listeners.message[0](m, {}, r));
	const refused = await call({ type: 'enable-site', origin: 'https://chat.example.org', tabId: 5 });
	assert.equal(refused.ok, false);
	assert.equal(env.registered.length, 0);
	env.granted.add('https://chat.example.org/*');
	const ok = await call({ type: 'enable-site', origin: 'https://chat.example.org', tabId: 5 });
	assert.equal(ok.ok, true);
	assert.equal(env.registered[0].matches[0], 'https://chat.example.org/*');
	assert.ok(env.registered[0].js.includes('src/content.js'));
	assert.ok(env.injected.some(x => x[0] === 'js'), 'loaded into the open tab');
	assert.equal((await call({ type: 'enable-site', origin: 'javascript:alert(1)' })).ok, false);
	await call({ type: 'disable-site', origin: 'https://chat.example.org' });
	assert.equal(env.registered.length, 0);
});

test('a page that claims a helper key it was not opened for is ignored', async () => {
	const env = setup();
	const intruder = makePort('st-helper', { tab: { id: 5 } });
	env.listeners.connect.forEach(f => f(intruder));
	intruder.deliver({ type: 'hello', key: 'cl-aaaaaaaa-999999999999' });
	const got = env.ask('cl-aaaaaaaa-999999999999', 'SECRET PACK', null, 'claude');
	await sleep(40);
	assert.equal(intruder.sent.length, 0, 'the intruding page received nothing');
	assert.equal(env.helperPorts.at(-1).received[0].prompt, 'SECRET PACK', 'the real helper tab got it');
	assert.equal(got.length, 0);
});

const warmUp = (env, engine, origin = 'https://chatgpt.com') => new Promise(r => env.listeners.message.forEach(f => f({ type: 'warm', engine, origin }, { origin, tab: { id: 5 } }, r)));

test('highlighting loads a ready tab for the AI, and the next side thread takes it over', async () => {
	const env = setup();
	const r = await warmUp(env, 'gemini');
	assert.equal(r.ok, true);
	await sleep(30);
	assert.equal(env.helperPorts.length, 1);
	const tab = [...env.tabs.values()].at(-1);
	assert.match(tab.url, /gemini\.google\.com\/app#st-helper=wm-ge-/);
	assert.equal(env.helperPorts[0].received[0].type, 'prepare', 'the tab gets ready (private mode) before any question');
	const again = await warmUp(env, 'gemini');
	assert.equal(again.reused, true, 'one ready tab per AI');
	assert.equal(env.helperPorts.length, 1);
	const got = env.ask('ge-aaaaaaaa-111111111111', 'PACK', null, 'gemini');
	await sleep(30);
	assert.equal(env.helperPorts.length, 1, 'no new tab was opened');
	const rec = env.helperPorts[0].received;
	assert.deepEqual(rec.slice(1).map(m => m.type), ['rekey', 'send']);
	assert.equal(rec[1].key, 'ge-aaaaaaaa-111111111111');
	assert.equal(rec[2].prompt, 'PACK');
	env.helperPorts[0].answer('<p>Hi</p>');
	await sleep(10);
	assert.equal(got.at(-1).type, 'done');
	// The next highlight loads a new ready tab, since the first one now belongs to a thread.
	await warmUp(env, 'gemini');
	await sleep(30);
	assert.equal(env.helperPorts.length, 2);
});

test('a ready tab is not made for an AI Stacks doesn\'t know, or a bad site address', async () => {
	const env = setup();
	assert.equal((await warmUp(env, 'nope')).ok, false);
	assert.equal((await warmUp(env, 'site', 'javascript:alert(1)')).ok, false);
	assert.equal(env.tabs.size, 1);
	assert.equal((await warmUp(env, 'site', 'https://chat.example.org')).ok, true);
	await sleep(20);
	assert.ok([...env.tabs.values()].some(t => /^https:\/\/chat\.example\.org\/#st-helper=wm-si-/.test(t.url)));
});

test('the guessing driver opens the page\'s own site', async () => {
	const env = setup();
	env.ask('si-aaaaaaaa-111111111111', 'P', null, 'site');
	await sleep(40);
	assert.equal([...env.tabs.values()].length, 1, 'no origin, no tab');
	const port = makePort('st-ask', { tab: { id: 5 } }); const got = []; port.postMessage = m => got.push(m);
	env.listeners.connect.forEach(f => f(port));
	port.deliver({ type: 'ask', key: 'si-aaaaaaaa-222222222222', seed: 'P', prompt: null, engine: 'site', origin: 'https://chat.example.org' });
	await sleep(40);
	assert.ok([...env.tabs.values()].some(t => t.url === 'https://chat.example.org/#st-helper=si-aaaaaaaa-222222222222'));
});
