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
	const chrome = {
		runtime: { getManifest: () => manifest, onMessage: { addListener: f => listeners.message.push(f) }, onConnect: { addListener: f => listeners.connect.push(f) }, onInstalled: { addListener: f => listeners.installed.push(f) } },
		tabs: {
			query: async () => [...tabs.values()],
			get: async id => { if (!tabs.has(id)) throw new Error('no tab'); return tabs.get(id); },
			create: async ({ url }) => { const t = { id: nextId++, url }; tabs.set(t.id, t); setTimeout(() => helperLoads(t), 5); return t; },
			remove: async id => { tabs.delete(id); listeners.removed.forEach(f => f(id)); },
			onRemoved: { addListener: f => listeners.removed.push(f) },
		},
		scripting: { insertCSS: async a => injected.push(['css', a]), executeScript: async a => injected.push(['js', a]) },
	};
	const helperPorts = [];
	function helperLoads(tab) {
		const key = decodeURIComponent(tab.url.split('#st-helper=')[1]);
		const p = makePort('st-helper', { tab: { id: tab.id } });
		p.received = [];
		helperPorts.push(p);
		listeners.connect.forEach(f => f(p));
		// The helper's side: answer each prompt.
		p.postMessage = (m) => { p.received.push(m); };
		const toBg = m => p.deliver(m);
		p.answer = (html) => { toBg({ type: 'partial', key, html: '<p>…</p>' }); toBg({ type: 'done', key, html, text: 'x' }); };
		toBg({ type: 'hello', key });
	}
	vm.runInNewContext(code, { chrome, console, setTimeout, clearTimeout, Promise, Map, encodeURIComponent });
	const ask = (key, seed, prompt) => {
		const port = makePort('st-ask', { tab: { id: 5 } });
		const got = [];
		port.postMessage = m => got.push(m); // background -> origin
		listeners.connect.forEach(f => f(port));
		port.deliver({ type: 'ask', key, seed, prompt });
		return got;
	};
	return { listeners, tabs, injected, helperPorts, ask };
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
