// Simulated claude.ai and chatgpt.com pages (jsdom) with fake servers, to run the whole extension
// flow: select text -> Ask -> the thread opens inline under the paragraph -> ask -> answer shown and
// saved -> close -> reopen. It checks OUR code and the requests we send. It cannot prove what the
// real sites accept, and jsdom has no layout, so looks and motion are not checked here.
// Run with: NODE_PATH=<folder with jsdom installed>/node_modules node --test tests/simulated-page.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require(require.resolve('jsdom', { paths: (process.env.NODE_PATH || '').split(':') }));
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const mainEntry = manifest.content_scripts.find(c => c.js.includes('src/content.js'));
const scripts = mainEntry.js.map(f => fs.readFileSync(path.join(root, f), 'utf8'));
const bootstrap = fs.readFileSync(path.join(root, 'src/helper/bootstrap.js'), 'utf8');

const CONV = '11111111-1111-4111-8111-111111111111';
const GPT_CONV = 'c0ffee00-1111-4222-8333-444444444444';
const ORG = 'org-test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const enc = new TextEncoder();
const frame = (obj, flags = 0) => {
	const p = enc.encode(JSON.stringify(obj));
	const f = new Uint8Array(5 + p.length);
	f[0] = flags; new DataView(f.buffer).setUint32(1, p.length); f.set(p, 5);
	return f;
};

const ANSWER_HTML = '<h2>Hashes</h2><p>A hash maps data to a fixed size digest. It is one-way.</p><ul><li>Fast to compute</li><li>Hard to reverse</li></ul><p>Use SHA-256 for new work.</p>';

function claudeHtml({ merged = true } = {}) {
	return `<!doctype html><html lang="en-US"><body style="background:rgb(250,249,245);color:rgb(31,30,29)"><main>
<div ${merged ? 'data-turn-key="u1"' : ''}><div data-testid="user-message"><p>What is a hash function, briefly?</p></div></div>
<div ${merged ? 'data-turn-key="u1-hub-reply"' : ''}><div ${merged ? 'data-testid="assistant-message"' : 'class="font-claude-response"'}>${ANSWER_HTML}</div></div>
</main></body></html>`;
}

function chatgptHtml() {
	return `<!doctype html><html><body style="background:rgb(33,33,33);color:rgb(236,236,236)"><div role="region" aria-label="Conversation">
<div data-virtualized-turn=""><div data-turn-key="t1"><div data-content-search-turn-key="t1">
  <div data-conversation-role="user"><div data-user-message-bubble="true">What is a hash function, briefly?</div></div>
  <div data-conversation-role="assistant"><div data-chatgpt-assistant-response="" data-final-response=""><div data-response-body="m1">
    <div data-markdown-text-style="assistant-message">${ANSWER_HTML}</div></div></div></div>
  <div data-talvt-turn-state="complete"></div>
</div></div></div></div></body></html>`;
}

function fakeClaude({ nativeStatus = 200, nativeAnswer = 'Because hashing loses information.', nativeSilent = false, replyFor = null } = {}) {
	const gone = new Set();
	const calls = [];
	const streams = new Set();
	const sideChats = new Map();
	const main = [
		{ uuid: 'u1', sender: 'human', parent_message_uuid: '00000000-0000-4000-8000-000000000000', index: 0, content: [{ type: 'text', text: 'What is a hash function, briefly?' }] },
		{ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'u1', index: 1, stop_reason: 'end_turn', content: [{ type: 'text', text: '## Hashes\nA hash maps data to a fixed size digest. It is one-way.\n- Fast to compute\n- Hard to reverse\n\nUse SHA-256 for new work.' }] },
	];
	const push = (obj) => { for (const c of streams) c.enqueue(frame({ event: obj })); };
	const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
	const fetch = async (url, init = {}) => {
		const u = new URL(url, 'https://claude.ai');
		const method = init.method || 'GET';
		calls.push({ path: u.pathname, method, headers: init.headers, body: init.body });
		if (u.pathname.endsWith('/StreamTimeline')) {
			let ctrl;
			const body = new ReadableStream({ start(c) { ctrl = c; streams.add(c); c.enqueue(frame({ event: { update: { replaceAllState: true } } })); }, cancel() { streams.delete(ctrl); } });
			init.signal?.addEventListener('abort', () => { streams.delete(ctrl); try { ctrl.close(); } catch {} });
			return new Response(body, { status: 200, headers: { 'content-type': 'application/connect+json' } });
		}
		if (u.pathname.endsWith('/PerformAction')) {
			const b = JSON.parse(init.body);
			if (b.askSideQuestion) {
				if (nativeStatus !== 200) return new Response('{"code":"not_found"}', { status: nativeStatus });
				if (nativeSilent) return new Response('', { status: 200 });
				setTimeout(() => push({ mutationAck: { highWaterMark: b.header.mutationId, applied: true } }), 10);
				setTimeout(() => push({ sideQuestionAnswer: { mutationId: b.header.mutationId, answered: { response: typeof nativeAnswer === 'function' ? nativeAnswer(b) : nativeAnswer } } }), 30);
				return new Response('', { status: 200 });
			}
			if (b.sendMessage) {
				const conv = b.header.conversationId;
				if (gone.has(conv)) return new Response('{"code":"not_found"}', { status: 404 });
				const msgs = sideChats.get(conv) || [];
				const s = b.sendMessage;
				msgs.push({ uuid: s.messageId, sender: 'human', parent_message_uuid: s.parentMessageId, index: msgs.length, content: [{ type: 'text', text: s.text }] });
				msgs.push({ uuid: s.assistantMessageId, sender: 'assistant', parent_message_uuid: s.messageId, index: msgs.length, stop_reason: 'end_turn', content: [{ type: 'text', text: replyFor ? replyFor(s.text, (msgs.length + 1) / 2) : `Side reply ${(msgs.length + 1) / 2}` }] });
				sideChats.set(conv, msgs);
				return new Response('', { status: 200 });
			}
			return new Response('', { status: 200 });
		}
		const conv = u.pathname.match(/chat_conversations\/([^/?]+)/)?.[1];
		if (method === 'GET' && conv === CONV) {
			return json({ uuid: CONV, current_leaf_message_uuid: main.at(-1).uuid, chat_messages: main });
		}
		if (method === 'GET' && sideChats.has(conv)) {
			const msgs = sideChats.get(conv);
			return json({ uuid: conv, chat_messages: msgs, current_leaf_message_uuid: msgs.at(-1)?.uuid });
		}
		if (method === 'POST' && u.pathname.endsWith('/chat_conversations')) {
			const b = JSON.parse(init.body); sideChats.set(b.uuid, []); return json({ uuid: b.uuid }, 201);
		}
		if (method === 'POST' && u.pathname.endsWith('/completion')) {
			const b = JSON.parse(init.body);
			const msgs = sideChats.get(conv);
			msgs.push({ uuid: b.turn_message_uuids.human_message_uuid, sender: 'human', parent_message_uuid: b.parent_message_uuid, index: msgs.length, content: [{ type: 'text', text: b.prompt }] });
			msgs.push({ uuid: b.turn_message_uuids.assistant_message_uuid, sender: 'assistant', parent_message_uuid: b.turn_message_uuids.human_message_uuid, index: msgs.length, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Legacy reply' }] });
			const sse = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Legacy reply"}}\n\n';
			return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
		}
		if (method === 'DELETE') { sideChats.delete(conv); return new Response(null, { status: 204 }); }
		return new Response('not mocked', { status: 500 });
	};
	return { fetch, calls, sideChats, main, gone };
}

function makeChrome(store, extra = {}) {
	return {
		runtime: { id: 'test-extension', getManifest: () => manifest, connect: extra.connect || (() => { throw new Error('no background'); }), sendMessage: (m, cb) => { if (cb) { cb({ ok: false, error: 'no background in this test' }); return undefined; } (extra.sent || []).push(m); return Promise.resolve({ ok: true }); } },
		storage: { local: {
			async get(k) { if (k === null) return structuredClone(store); const keys = Array.isArray(k) ? k : [k]; return Object.fromEntries(keys.filter(x => x in store).map(x => [x, structuredClone(store[x])])); },
			async set(o) { Object.assign(store, structuredClone(o)); },
			async remove(k) { for (const x of [].concat(k)) delete store[x]; },
		} },
	};
}

function makePage({ html, url, fetch, store = {}, connect, before, sent } = {}) {
	const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
	const w = dom.window;
	w.document.cookie = `lastActiveOrg=${ORG}`;
	w.chrome = makeChrome(store, { connect, sent });
	Object.assign(w, { fetch: fetch || (async () => new Response('no', { status: 500 })), Response, ReadableStream, TextEncoder, TextDecoder, DecompressionStream, Blob, AbortController, Headers });
	Object.defineProperty(w, 'crypto', { value: globalThis.crypto });
	if (!w.CSS) w.CSS = {};
	if (!w.CSS.escape) w.CSS.escape = s => String(s).replace(/["\\]/g, '\\$&');
	const rect = { left: 10, top: 10, right: 100, bottom: 30, width: 90, height: 20 };
	w.Range.prototype.getBoundingClientRect = () => rect;
	w.Range.prototype.getClientRects = () => [rect];
	w.Element.prototype.scrollIntoView = () => {};
	w.confirm = () => true;
	before?.(w);
	for (const s of scripts) w.eval(s);
	return { w, store };
}

const shadowOf = w => w.document.querySelector('[data-side-thread-host]')?.shadowRoot;
const pillBtn = w => w.document.querySelector('[data-side-thread-pill]').shadowRoot.querySelector('button');

async function select(w, text = 'fixed size digest') {
	const p = [...w.document.querySelectorAll('p')].find(x => x.textContent.includes(text));
	const i = p.firstChild.data.indexOf(text);
	const range = w.document.createRange();
	range.setStart(p.firstChild, i);
	range.setEnd(p.firstChild, i + text.length);
	const sel = w.getSelection();
	sel.removeAllRanges(); sel.addRange(range);
	w.document.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
	await sleep(40);
	return p;
}

async function openInline(w, text) {
	const p = await select(w, text);
	assert.equal(pillBtn(w).style.display, 'inline-flex', 'the Ask button shows next to the selection');
	pillBtn(w).click();
	await sleep(40);
	const sh = shadowOf(w);
	assert.ok(sh, 'the thread opened');
	return { p, sh };
}

async function ask(sh, text) {
	const ta = sh.querySelector('textarea');
	ta.value = text;
	ta.dispatchEvent(new ta.ownerDocument.defaultView.Event('input'));
	sh.querySelector('.send').click();
	await sleep(10);
	for (let i = 0; i < 400 && sh.querySelector('.pending'); i++) await sleep(25);
	await sleep(20);
}

const performActions = calls => calls.filter(c => c.path.endsWith('/PerformAction')).map(c => JSON.parse(c.body));

test('claude.ai: each thread gets its own small side chat; the first message is a small pack, follow-ups send only the question', async () => {
	const server = fakeClaude();
	// A longer conversation: an earlier turn about salts that relates to the question.
	server.main.unshift(
		{ uuid: 'u0', sender: 'human', parent_message_uuid: '00000000-0000-4000-8000-000000000000', index: 0, content: [{ type: 'text', text: 'How do websites store passwords?' }] },
		{ uuid: 'a0', sender: 'assistant', parent_message_uuid: 'u0', index: 1, stop_reason: 'end_turn', content: [{ type: 'text', text: 'They store a salted hash. A salt is random data added before hashing so equal passwords give different digests.' }] },
		{ uuid: 'u9', sender: 'human', parent_message_uuid: 'a0', index: 2, content: [{ type: 'text', text: 'Tell me about pizza ovens.' }] },
		{ uuid: 'a9', sender: 'assistant', parent_message_uuid: 'u9', index: 3, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Wood fired ovens reach very high heat and bake fast.' }] },
	);
	server.main.find(m => m.uuid === 'u1').parent_message_uuid = 'a9';
	const { w, store } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	const sends = () => performActions(server.calls).filter(b => b.sendMessage);
	const { p, sh } = await openInline(w);
	assert.equal(p.nextElementSibling?.hasAttribute('data-side-thread-host'), true, 'opens right after the paragraph');
	await sleep(200);
	assert.equal(sends().length, 0, 'opening a thread sends nothing');

	await ask(sh, 'Why does a salt help here?');
	assert.match(sh.querySelector('.log').textContent, /Side reply 1/);
	const first = sends()[0];
	const text = first.sendMessage.text;
	assert.equal(first.sendMessage.isTemporary, true, 'kept out of the chat list');
	assert.notEqual(first.header.conversationId, CONV, 'the main chat is never written to');
	assert.match(text, /^I'm asking a side question/);
	assert.match(text, /What I've asked in that conversation so far, in order:\n[\s\S]*How do websites store passwords\?/);
	assert.match(text, /A related passage[\s\S]*salt is random data/, 'the related earlier passage is found on this computer');
	assert.doesNotMatch(text, /Wood fired/, 'unrelated answers stay out (only the question list mentions them)');
	assert.match(text, /The part of that answer around what I highlighted:[\s\S]*fixed size digest/);
	assert.match(text, /What I highlighted: "fixed size digest"\n\nMy question: Why does a salt help here\?/, 'the question comes last');
	assert.match(text, /```mermaid/, 'asks for diagrams in a form the thread can draw');
	assert.ok(text.length < 3500, `small (${text.length} chars)`);

	await ask(sh, 'Shorter please');
	const follow = sends()[1];
	assert.equal(follow.sendMessage.text, 'Shorter please', 'a follow-up is only the question');
	assert.equal(follow.header.conversationId, first.header.conversationId);
	assert.equal(follow.sendMessage.parentMessageId, first.sendMessage.assistantMessageId);

	// A different highlight is a different thread with its own small side chat.
	await openInline(w, 'SHA-256');
	const hosts = w.document.querySelectorAll('[data-side-thread-host]');
	assert.equal(hosts.length, 2);
	await ask(hosts[1].shadowRoot, 'Is SHA-3 better?');
	const second = sends()[2];
	assert.notEqual(second.header.conversationId, first.header.conversationId, 'its own side chat');
	assert.match(second.sendMessage.text, /What I highlighted: "SHA-256"/);
	const saved = store[`st:t3:claude:${CONV}`];
	assert.equal(saved.length, 2);
	assert.ok(saved.every(t => t.mode === 'pack'));

	// If a thread's side chat is gone, the next follow-up starts a new one with the pack and the
	// thread's earlier questions, instead of failing.
	server.gone.add(first.header.conversationId);
	await ask(sh, 'One more thing?');
	const restarted = sends().at(-1);
	assert.notEqual(restarted.header.conversationId, first.header.conversationId);
	assert.match(restarted.sendMessage.text, /Earlier in this side thread I asked: Why does a salt help here\?/);
	assert.match(restarted.sendMessage.text, /My question: One more thing\?/);
	assert.match(sh.querySelector('.log').textContent, /One more thing\?/);
	w.close();
});

test('answers render tables, code, lists and maths, and scripts are removed', async () => {
	const answer = [
		'| Name | Size |', '|:--|--:|', '| SHA-256 | 32 |', '| MD5 | 16 |', '',
		'- one', '  1. nested', '', '```python', 'print("<b>hi</b>")', '```', '',
		'Inline $x^2$ costs $5 and $10.', '', '$$\\frac{a}{b}$$', '',
		'<script>alert(1)</script><img src=x onerror=alert(1)>', '', 'See [ok](https://example.com) and [bad](javascript:alert(1)) and <b onclick="x()">bold</b>.', '',
		'![A chart](https://example.com/chart.png) ![local](http://example.com/a.png)', '',
		'```mermaid', 'graph TD', '  A[Data] --> B[Digest]', '```', '',
		'```svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" onclick="alert(1)"/><script>alert(2)</script><a href="javascript:x()"><rect width="1" height="1"/></a></svg>', '```',
	].join('\n');
	const server = fakeClaude({ replyFor: () => answer });
	const { w } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	const { sh } = await openInline(w);
	await ask(sh, 'Show me');
	const a = sh.querySelector('.a');
	assert.equal(a.querySelectorAll('.table-wrap tbody tr').length, 2);
	assert.ok(a.querySelector('ul li ol li'));
	assert.equal(a.querySelector('.code pre code').textContent, 'print("<b>hi</b>")');
	assert.ok(a.querySelector('.math-block math semantics annotation'));
	assert.equal(a.querySelectorAll('p math').length, 1);
	assert.ok(!a.querySelector('script'));
	const imgs = [...a.querySelectorAll('img')];
	assert.equal(imgs.length, 1, 'only the https picture is kept');
	assert.equal(imgs[0].getAttribute('src'), 'https://example.com/chart.png');
	assert.equal(imgs[0].getAttribute('loading'), 'lazy');
	// The diagram code is marked to be drawn. Mermaid cannot run in this test page, so the code
	// stays visible as a code block, which is also what you see if drawing fails.
	assert.equal(a.querySelector('.code[data-draw="mermaid"] pre').textContent.trim(), 'graph TD\n  A[Data] --> B[Digest]');
	// The SVG drawing is shown as a picture, with its scripts, handlers and links removed.
	await sleep(80);
	const fig = a.querySelector('.drawing svg');
	assert.ok(fig, 'the SVG is drawn');
	assert.ok(fig.querySelector('circle'));
	assert.ok(!fig.querySelector('script'));
	assert.ok(![...fig.querySelectorAll('*')].some(el => el.hasAttribute('onclick') || el.hasAttribute('href')));
	assert.match(a.querySelector('details summary').textContent, /Show SVG code/);
	assert.ok(![...a.querySelectorAll('*')].some(el => [...el.attributes].some(at => /^on/i.test(at.name))));
	assert.equal([...a.querySelectorAll('a')].filter(l => l.getAttribute('href')).length, 1);
	w.close();
});

test('claude.ai: close folds it away, and selecting the same sentence again brings the thread back', async () => {
	const server = fakeClaude();
	const { w } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	const { sh } = await openInline(w);
	await ask(sh, 'Why is it one-way?');
	sh.querySelector('.close').click();
	await sleep(400);
	assert.equal(w.document.querySelector('[data-side-thread-host]'), null, 'gone from the page');
	const again = await openInline(w);
	assert.match(again.sh.querySelector('.log').textContent, /Side reply 1/, 'history is back');
	w.close();
});

test('claude.ai: if the site redraws the answer, the open thread is put back under its sentence', async () => {
	const server = fakeClaude();
	const { w } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	await openInline(w);
	const answer = w.document.querySelector('[data-testid="assistant-message"]');
	answer.innerHTML = ANSWER_HTML; // React re-render: our element is dropped
	assert.equal(w.document.querySelector('[data-side-thread-host]'), null);
	await sleep(500);
	const host = w.document.querySelector('[data-side-thread-host]');
	assert.ok(host, 'put back');
	assert.match(host.previousElementSibling.textContent, /fixed size digest/);
	w.close();
});

test('claude.ai older layout: the thread side chat goes through /completion', async () => {
	const server = fakeClaude();
	const { w, store } = makePage({ html: claudeHtml({ merged: false }), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	const { sh } = await openInline(w);
	await ask(sh, 'Why?');
	assert.match(sh.querySelector('.log').textContent, /Legacy reply/);
	await ask(sh, 'And then?');
	const comps = server.calls.filter(c => c.path.endsWith('/completion')).map(c => JSON.parse(c.body));
	assert.equal(comps.length, 2, 'the pack with the question, then the follow-up');
	assert.match(comps[0].prompt, /^I'm asking a side question[\s\S]*What is a hash function[\s\S]*My question: Why\?/);
	assert.equal(comps[1].prompt, 'And then?');
	assert.ok(!server.calls.some(c => c.path.endsWith('/PerformAction')));
	assert.equal(store[`st:t3:claude:${CONV}`][0].sidePlatform, 'legacy');
	w.close();
});

test('saved data from 0.1/0.2 is migrated, broken entries are dropped, and the page keeps working', async () => {
	const server = fakeClaude();
	const old = {
		[`st:threads:${CONV}`]: [
			{ id: 'old-1', convId: CONV, orgId: ORG, turnKey: 'u1-hub-reply', quote: 'fixed size digest', mode: 'sidechat', sideConvId: 'side-1', sidePlatform: 'merged', exchanges: [{ question: 'Old q', response: 'Old answer' }] },
			{ id: 'broken', quote: '' },
			null, 'nonsense',
		],
		'st:settings': 'not an object',
	};
	const { w, store } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch, store: structuredClone(old) });
	await sleep(80);
	assert.equal(store[`st:threads:${CONV}`], undefined, 'old key removed');
	assert.equal(store['st:schema'], 3);
	assert.deepEqual(store[`st:t3:claude:${CONV}`].map(t => t.id), ['old-1']);
	const { sh } = await openInline(w);
	assert.match(sh.querySelector('.log').textContent, /Old answer/, 'old thread reopens');
	w.close();
});

test('after an update, the old copy in the page asks for a reload instead of showing a raw error', async () => {
	const server = fakeClaude();
	const { w } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	const { sh } = await openInline(w);
	await sleep(300);
	const before = performActions(server.calls).length;
	delete w.chrome.runtime.id;
	w.chrome.storage.local.get = async () => { throw new Error('Extension context invalidated.'); };
	await ask(sh, 'Why?');
	assert.match(sh.querySelector('.err').textContent, /Reload this page/);
	assert.equal(performActions(server.calls).length, before, 'no question was sent');
	w.close();
});

test('a newer copy loaded into the page makes the older one step aside', async () => {
	const server = fakeClaude();
	const { w } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	assert.equal(w.document.querySelectorAll('[data-side-thread-pill]').length, 1);
	w.eval(scripts.at(-1)); // the background worker loads content.js again after an update
	await sleep(50);
	assert.equal(w.document.querySelectorAll('[data-side-thread-pill]').length, 1, 'only one Ask button');
	await openInline(w);
	assert.equal(w.document.querySelectorAll('[data-side-thread-host]').length, 1, 'only one thread opened');
	w.close();
});

// ---------------- ChatGPT ----------------

function fakeBackground({ answerHtml = '<p>Short answer.</p><table><tr><th>a</th></tr><tr><td>1</td></tr></table>', markdown = null } = {}) {
	const asks = [];
	const connect = ({ name }) => {
		assert.equal(name, 'st-ask');
		const listeners = [];
		return {
			onMessage: { addListener: f => listeners.push(f) },
			onDisconnect: { addListener() {} },
			disconnect() {},
			postMessage(m) {
				asks.push(m);
				setTimeout(() => listeners.forEach(f => f({ type: 'partial', html: '<p>Short</p>' })), 10);
				const md = markdown && markdown(m);
				if (m.engine === 'site' && md === null) { setTimeout(() => listeners.forEach(f => f({ type: 'done', html: '<p>Site answer</p>', text: 'Site answer', reseeded: false })), 30); return; }
				setTimeout(() => listeners.forEach(f => f(md != null ? { type: 'done', text: md, markdown: true, reseeded: false } : { type: 'done', html: answerHtml, text: 'Short answer.', reseeded: false })), 30);
			},
		};
	};
	return { connect, asks };
}

test('ChatGPT: a thread sends its pack once to a background temporary chat, then only questions', async () => {
	const bg = fakeBackground();
	const { w, store } = makePage({ html: chatgptHtml(), url: `https://chatgpt.com/c/${GPT_CONV}`, connect: bg.connect });
	await sleep(50);
	const { p, sh } = await openInline(w);
	assert.equal(p.nextElementSibling?.hasAttribute('data-side-thread-host'), true);
	await sleep(150);
	assert.equal(bg.asks.length, 0, 'opening sends nothing');
	await ask(sh, 'Why is it one-way?');
	assert.match(bg.asks[0].key, /^ch-44444444-[0-9a-f]{12}$/);
	assert.equal(bg.asks[0].engine, 'chatgpt');
	assert.match(bg.asks[0].seed, /^I'm asking a side question[\s\S]*What is a hash function, briefly\?[\s\S]*My question: Why is it one-way\?/);
	assert.equal(bg.asks[0].prompt, null, 'the pack carries the question');
	assert.match(sh.querySelector('.log').textContent, /Short answer/);
	assert.ok(sh.querySelector('.a .table-wrap table'), 'the table from ChatGPT is kept');
	assert.equal(store[`st:t3:chatgpt:${GPT_CONV}`][0].mode, 'pack');
	await ask(sh, 'And SHA-3?');
	assert.equal(bg.asks[1].key, bg.asks[0].key, 'same background chat');
	assert.equal(bg.asks[1].prompt, 'And SHA-3?');
	assert.match(bg.asks[1].seed, /reply only with the word Ready/, 'a small restart pack travels along, used only if the tab was closed');
	await openInline(w, 'SHA-256');
	const sh2 = w.document.querySelectorAll('[data-side-thread-host]')[1].shadowRoot;
	await ask(sh2, 'Is it safe?');
	assert.notEqual(bg.asks[2].key, bg.asks[0].key, 'a new highlight gets its own small chat');
	w.close();
});

test('ChatGPT helper tab: types the prompt, sends it, and returns the answer without ChatGPT\'s buttons', async () => {
	const html = `<!doctype html><html><body><div data-composer-input=""><div class="ProseMirror" contenteditable="true" role="textbox" data-composer-markdown="" aria-label="Ask ChatGPT"></div></div><div id="thread"></div></body></html>`;
	const { w } = makePage({
		html, url: 'https://chatgpt.com/?temporary-chat=true#st-helper=thread-key-123',
		before: (w) => {
			w.eval(bootstrap);
			// jsdom has no clipboard classes; Chrome does.
			w.DataTransfer = class { constructor() { this.d = {}; } setData(k, v) { this.d[k] = v; } getData(k) { return this.d[k] ?? ''; } };
			w.ClipboardEvent = class extends w.Event { constructor(t, i = {}) { super(t, i); this.clipboardData = i.clipboardData; } };
			const box = w.document.querySelector('.ProseMirror');
			let typed = '';
			box.addEventListener('paste', (e) => { typed = e.clipboardData.getData('text/plain'); box.textContent = typed; e.preventDefault(); });
			box.addEventListener('keydown', (e) => {
				if (e.key !== 'Enter' || !typed) return;
				box.textContent = '';
				const turn = w.document.createElement('div');
				turn.setAttribute('data-turn-key', 't9');
				turn.innerHTML = '<div data-markdown-text-style="assistant-message"><p>Part</p></div><div data-talvt-turn-state="streaming"></div>';
				w.document.getElementById('thread').appendChild(turn);
				w.sentPrompt = typed;
				setTimeout(() => {
					turn.querySelector('[data-markdown-text-style]').innerHTML = '<p>Full answer <span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span><span class="katex-html" aria-hidden="true">x</span></span></p><button>Copy</button>';
					turn.querySelector('[data-talvt-turn-state]').setAttribute('data-talvt-turn-state', 'complete');
				}, 200);
			});
			const msgs = [];
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage: m => msgs.push(m) }) });
			w.helperMsgs = msgs;
		},
	});
	await sleep(50);
	assert.equal(w.document.querySelector('[data-side-thread-pill]'), null, 'no UI in a helper tab');
	assert.equal(w.helperMsgs[0].type, 'hello');
	assert.equal(w.helperMsgs[0].key, 'thread-key-123');
	const partials = [];
	const r = await w.SideThread.helperSend('Hello there', h => partials.push(h), { stableMs: 3000 });
	assert.equal(w.sentPrompt, 'Hello there');
	assert.match(r.html, /Full answer/);
	assert.doesNotMatch(r.html, /katex-html|<button/);
	assert.match(r.html, /<math>/);
	assert.ok(partials.length >= 1);
	w.close();
});

test('a selection that cuts words in half is widened to whole words', async () => {
	const server = fakeClaude();
	const { w } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch });
	await sleep(50);
	const { sh } = await openInline(w, 'ixed size dig');
	assert.match(sh.querySelector('.empty').textContent, /“fixed size digest”/);
	w.close();
});

// ---------------- Voice ----------------

test('ChatGPT voice: the mic uses ChatGPT\'s own Dictate button, moves the words into the thread and puts the main draft back', async () => {
	const bg = fakeBackground();
	const html = chatgptHtml().replace('</body>', '<form><div class="ProseMirror" contenteditable="true" role="textbox" data-composer-markdown="" aria-label="Ask ChatGPT">my draft</div><button type="button" data-dictation-button="idle" aria-label="Dictate">mic</button></form></body>');
	const { w } = makePage({
		html, url: `https://chatgpt.com/c/${GPT_CONV}`, connect: bg.connect,
		before: (w) => {
			w.Element.prototype.getClientRects = () => [{ width: 10, height: 10 }];
			const box = () => w.document.querySelector('[data-composer-markdown]');
			// jsdom has no execCommand; Chrome does. This stand-in edits the main box the same way.
			w.document.execCommand = (cmd, _ui, value) => { if (cmd === 'insertText') box().textContent = value; if (cmd === 'delete') box().textContent = ''; return true; };
			w.addEventListener('DOMContentLoaded', () => {});
			const btn = w.document.querySelector('[data-dictation-button]');
			btn.addEventListener('click', () => {
				if (btn.getAttribute('data-dictation-button') === 'idle') { w.boxAtStart = box().textContent; btn.setAttribute('data-dictation-button', 'recording'); }
				else { btn.setAttribute('data-dictation-button', 'idle'); setTimeout(() => { box().textContent = 'why is it one way'; }, 150); }
			});
		},
	});
	await sleep(50);
	const { sh } = await openInline(w);
	const mic = sh.querySelector('.mic');
	assert.equal(mic.hidden, false, 'the mic shows');
	mic.click();
	await sleep(80);
	assert.equal(w.boxAtStart, '', 'the main box was emptied before recording');
	assert.equal(mic.dataset.state, 'listening');
	mic.click();
	for (let i = 0; i < 200 && mic.dataset.state; i++) await sleep(25);
	assert.equal(sh.querySelector('textarea').value, 'why is it one way');
	assert.equal(w.document.querySelector('[data-composer-markdown]').textContent, 'my draft', 'the main draft is back');
	assert.equal(bg.asks.length, 0, 'nothing was sent');
	w.close();
});

test('claude.ai voice: with no dictation button on the page, Chrome speech recognition fills the box', async () => {
	const server = fakeClaude();
	const { w } = makePage({
		html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch,
		before: (w) => {
			w.webkitSpeechRecognition = class {
				start() { setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'what is a digest' }], { isFinal: true })] }), 20); }
				stop() { setTimeout(() => this.onend?.(), 10); }
				abort() {}
			};
		},
	});
	await sleep(50);
	const { sh } = await openInline(w);
	const ta = sh.querySelector('textarea');
	ta.value = 'Quick:';
	sh.querySelector('.mic').click();
	await sleep(80);
	assert.equal(ta.value, 'Quick: what is a digest');
	sh.querySelector('.mic').click();
	await sleep(60);
	assert.equal(sh.querySelector('.mic').dataset.state, '');
	assert.equal(performActions(server.calls).length, 0, 'nothing was sent');
	w.close();
});

// ---------------- 0.6: Gemini, any page, engines ----------------

function geminiHtml() {
	return `<!doctype html><html><body style="background:rgb(255,255,255);color:rgb(31,31,31)"><chat-window><infinite-scroller>
<div class="conversation-container" id="c1aa11"><user-query><span><div class="query-text">How do websites store passwords?</div></span></user-query>
  <model-response><message-content><div class="markdown" aria-busy="false"><p>They store a salted hash. A salt is random data added before hashing.</p></div></message-content></model-response></div>
<div class="conversation-container" id="c2bb22"><user-query><span><div class="query-text">What is a hash function, briefly?</div></span></user-query>
  <model-response><message-content><div class="markdown" aria-busy="false">${ANSWER_HTML}</div></message-content></model-response></div>
</infinite-scroller></chat-window></body></html>`;
}

test('Gemini: highlight in an answer, the pack comes from Gemini\'s page, and a Gemini temporary chat answers', async () => {
	const bg = fakeBackground();
	const { w, store } = makePage({ html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect: bg.connect });
	await sleep(50);
	const { p, sh } = await openInline(w);
	assert.equal(p.nextElementSibling?.hasAttribute('data-side-thread-host'), true, 'opens under the paragraph');
	await ask(sh, 'Why does a salt help?');
	assert.equal(bg.asks[0].engine, 'gemini');
	assert.match(bg.asks[0].seed, /What I've asked in that conversation so far, in order:\n1\. How do websites store passwords\?\n2\. What is a hash function, briefly\?/);
	assert.match(bg.asks[0].seed, /My message just before the answer I'm asking about:\n"""\nWhat is a hash function, briefly\?/);
	assert.match(bg.asks[0].seed, /A related passage[\s\S]*salt is random data/);
	assert.match(sh.querySelector('.log').textContent, /Short answer/);
	assert.match(sh.querySelector('.mode').textContent, /Gemini in a temporary chat/);
	const saved = store['st:t3:gemini:1548df0cb7546862'];
	assert.equal(saved[0].engine, 'gemini');
	assert.equal(saved[0].turnKey, 'c2bb22');
	w.close();
});

test('Perplexity: the general layer finds the answer, and Perplexity itself answers by default', async () => {
	const html = `<!doctype html><html><body><main>
<div class="question">Explain hashing</div>
<div class="prose"><h2>Hashes</h2><p>A hash maps data to a fixed size digest. It is one-way.</p><p>Use SHA-256 for new work.</p></div>
<textarea placeholder="Ask anything"></textarea></main></body></html>`;
	const bg = fakeBackground({ markdown: () => '| a | b |\n|--|--|\n| 1 | 2 |' });
	const { w, store } = makePage({ html, url: 'https://www.perplexity.ai/search/hashing-abc', connect: bg.connect });
	await sleep(50);
	const { p, sh } = await openInline(w);
	assert.equal(p.nextElementSibling?.hasAttribute('data-side-thread-host'), true);
	await ask(sh, 'Why one-way?');
	assert.equal(bg.asks[0].engine, 'perplexity');
	assert.match(bg.asks[0].key, /^pe-/);
	assert.match(bg.asks[0].seed, /The part of that answer around what I highlighted:[\s\S]*fixed size digest/);
	assert.ok(sh.querySelector('.a .table-wrap table'), 'the answer\'s table is drawn');
	assert.match(sh.querySelector('.mode').textContent, /Perplexity in an incognito session/);
	assert.ok(Object.keys(store).some(k => k.startsWith('st:t3:web:www.perplexity.ai')));
	w.close();
});

test('any other page with no chat markers: a plain article still works', async () => {
	const html = `<!doctype html><html><body><article><h1>Notes</h1><p>Lattice problems are believed to be hard even for quantum computers, which is why they are used in post-quantum cryptography.</p><p>Learning with errors adds small noise to linear equations, and recovering the secret from noisy equations is hard.</p></article></body></html>`;
	const bg = fakeBackground({ markdown: () => 'Because of the noise.' });
	const store = {};
	const { w } = makePage({ html, url: 'https://example.com/notes', connect: bg.connect, store });
	await sleep(50);
	const { sh } = await openInline(w, 'adds small noise');
	// No AI of its own here, and none picked: nothing is sent, and the thread says what to do.
	await ask(sh, 'Why does noise help?');
	assert.equal(bg.asks.length, 0);
	assert.match(sh.querySelector('.err').textContent, /tick Try this site's own AI, or pick another AI there/);
	store['st:settings'] = { engine: 'claude' };
	await ask(sh, 'Why does noise help?');
	assert.equal(bg.asks[0].engine, 'claude', 'the AI picked in the popup answers');
	assert.match(bg.asks[0].seed, /adds small noise to linear equations/);
	assert.match(sh.querySelector('.log').textContent, /Because of the noise/);
	w.close();
});

test('the engine picked in the popup answers on claude.ai too, and old threads keep theirs', async () => {
	const server = fakeClaude();
	const bg = fakeBackground();
	const { w, store } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: server.fetch, connect: bg.connect, store: { 'st:settings': { engine: 'chatgpt' } } });
	await sleep(80);
	const { sh } = await openInline(w);
	await ask(sh, 'Why?');
	assert.equal(bg.asks[0].engine, 'chatgpt');
	assert.equal(performActions(server.calls).filter(b => b.sendMessage).length, 0, 'claude.ai was not asked');
	store['st:settings'] = { engine: 'claude' };
	await ask(sh, 'And then?');
	assert.equal(bg.asks[1].engine, 'chatgpt', 'the thread keeps the AI it started with');
	w.close();
});

test('Gemini helper tab: turns on the temporary chat, types, sends and returns the answer', async () => {
	const html = `<!doctype html><html><body><temp-chat-button><button aria-label="Turn on temporary chat">t</button></temp-chat-button>
<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt for Gemini"></div></rich-textarea><button aria-label="Send message">send</button><div id="hist"></div></body></html>`;
	const { w } = makePage({
		html, url: 'https://gemini.google.com/app#st-helper=ge-page-abc123',
		before: (w) => {
			w.eval(bootstrap);
			const box = () => w.document.querySelector('.ql-editor');
			w.document.execCommand = (cmd, _ui, v) => { if (cmd === 'insertText') box().textContent = v; return true; };
			const temp = w.document.querySelector('temp-chat-button button');
			temp.addEventListener('click', () => temp.setAttribute('aria-label', 'Turn off temporary chat'));
			w.document.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
				w.sent = box().textContent; box().textContent = '';
				const r = w.document.createElement('model-response');
				r.innerHTML = '<message-content><div class="markdown" aria-busy="true"><p>Par</p></div></message-content>';
				w.document.getElementById('hist').appendChild(r);
				setTimeout(() => { r.querySelector('.markdown').innerHTML = '<p>Full answer</p><button>Copy</button>'; r.querySelector('.markdown').setAttribute('aria-busy', 'false'); }, 150);
			});
			const msgs = [];
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage: m => msgs.push(m) }) });
			w.helperMsgs = msgs;
		},
	});
	await sleep(50);
	assert.equal(w.helperMsgs[0].type, 'hello');
	const r = await w.SideThread.geminiSend('Hello Gemini');
	assert.equal(w.sent, 'Hello Gemini');
	assert.equal(w.document.querySelector('temp-chat-button button').getAttribute('aria-label'), 'Turn off temporary chat');
	assert.match(r.html, /Full answer/);
	assert.doesNotMatch(r.html, /<button/);
	w.close();
});

test('Gemini helper tab: if the temporary chat can\'t be turned on, nothing is sent', async () => {
	const html = `<!doctype html><html><body><rich-textarea><div class="ql-editor" contenteditable="true" role="textbox"></div></rich-textarea><button aria-label="Send message">send</button></body></html>`;
	const { w } = makePage({
		html, url: 'https://gemini.google.com/app#st-helper=ge-page-def456',
		before: (w) => {
			w.eval(bootstrap);
			w.document.querySelector('[aria-label="Send message"]').addEventListener('click', () => { w.sent = true; });
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	await assert.rejects(w.SideThread.geminiSend('Hello', null, {}), (e) => /temporary chat, so nothing was sent/.test(e.message) && e.kind === 'no-temp');
	assert.equal(w.sent, undefined);
	w.close();
});

test('Claude helper tab: the first prompt starts a temporary side chat, later prompts continue it', async () => {
	const server = fakeClaude({ replyFor: (t) => `Reply to ${t}` });
	const { w } = makePage({
		html: '<!doctype html><html><body><main></main></body></html>', url: 'https://claude.ai/new#st-helper=cl-page-abc123', fetch: server.fetch,
		before: (w) => {
			w.eval(bootstrap);
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	assert.equal(w.document.querySelector('[data-side-thread-pill]'), null, 'no UI in a helper tab');
	const send = w.SideThread.helperSenders.claude;
	const a = await send('Pack and question');
	assert.equal(a.markdown, true);
	assert.match(a.text, /Reply to Pack and question/);
	const b = await send('Follow-up');
	const sends = performActions(server.calls).filter(x => x.sendMessage);
	assert.equal(sends[0].sendMessage.isTemporary, true);
	assert.equal(sends[1].header.conversationId, sends[0].header.conversationId, 'same side chat');
	assert.equal(sends[1].sendMessage.parentMessageId, sends[0].sendMessage.assistantMessageId);
	assert.match(b.text, /Reply to Follow-up/);
	w.close();
});

test('Gemini helper tab: a switch that Gemini draws late is still found, and the temporary chat card confirms it', async () => {
	const html = `<!doctype html><html><body><rich-textarea><div class="ql-editor" contenteditable="true" role="textbox"></div></rich-textarea><button aria-label="Send message">send</button><div id="top"></div><div id="hist"></div></body></html>`;
	const { w } = makePage({
		html, url: 'https://gemini.google.com/app#st-helper=ge-page-late01',
		before: (w) => {
			w.eval(bootstrap);
			const box = () => w.document.querySelector('.ql-editor');
			w.document.execCommand = (cmd, _ui, v) => { if (cmd === 'insertText') box().textContent = v; return true; };
			// The switch appears 1.2 s after the message box, and its label never changes; only the card shows.
			setTimeout(() => {
				w.document.getElementById('top').innerHTML = '<temp-chat-button><button aria-label="Turn on temporary chat">t</button></temp-chat-button>';
				w.document.querySelector('temp-chat-button button').addEventListener('click', () => { w.document.getElementById('top').insertAdjacentHTML('beforeend', '<div class="temporary-chat-card">Temporary chat</div>'); });
			}, 1200);
			w.document.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
				w.sent = box().textContent;
				const r = w.document.createElement('model-response');
				r.innerHTML = '<message-content><div class="markdown" aria-busy="false"><p>Late but fine</p></div></message-content>';
				w.document.getElementById('hist').appendChild(r);
			});
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	const r = await w.SideThread.geminiSend('Hi');
	assert.equal(w.sent, 'Hi');
	assert.match(r.html, /Late but fine/);
	w.close();
});

test('Gemini page: if Gemini can\'t go temporary, nothing is sent anywhere and the thread says why', async () => {
	const asks = [];
	const connect = () => {
		const listeners = [];
		return {
			onMessage: { addListener: f => listeners.push(f) }, onDisconnect: { addListener() {} }, disconnect() {},
			postMessage(m) {
				asks.push(m);
				setTimeout(() => listeners.forEach(f => f({ type: 'error', message: 'Could not switch Gemini to a temporary chat, so nothing was sent', kind: 'no-temp' })), 20);
			},
		};
	};
	const { w } = makePage({ html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect });
	await sleep(50);
	const { sh } = await openInline(w);
	await ask(sh, 'Why?');
	assert.deepEqual(asks.map(a => a.engine), ['gemini'], 'Claude is not asked unless picked');
	assert.match(sh.querySelector('.err').textContent, /Could not switch Gemini to a temporary chat/);
	w.close();
});

test('the thread lines up with the paragraph above it, measured where the paragraph really is', async () => {
	const { w } = makePage({
		html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect: fakeBackground().connect,
		before: (w) => {
			// jsdom has no layout: the paragraph is drawn 233 px from the left and 708 px wide (like
			// Gemini's centred column), and a block after it starts at 10 px across the whole width.
			w.Element.prototype.getBoundingClientRect = function () {
				if (this.tagName === 'P' || this.tagName === 'H2' || this.tagName === 'UL') return { left: 233, top: 0, width: 708, height: 20, right: 941, bottom: 20 };
				if (this.hasAttribute('data-side-thread-host')) { const l = 10 + (parseFloat(this.style.marginLeft) || 0); const wd = parseFloat(this.style.width) || 1154; return { left: l, top: 0, width: wd, height: 50, right: l + wd, bottom: 50 }; }
				return { left: 10, top: 0, width: 1154, height: 400, right: 1164, bottom: 400 };
			};
		},
	});
	await sleep(50);
	const { p } = await openInline(w);
	const host = p.nextElementSibling;
	assert.equal(host.style.marginLeft, '223px');
	assert.equal(host.style.width, '708px');
	w.close();
});

test('Perplexity helper tab: turns on incognito, types, sends and returns the answer', async () => {
	const html = `<!doctype html><html><body><button aria-label="Use incognito: create anonymous sessions that aren't saved to your history and expire after 24 hours">i</button>
<div contenteditable="true" role="textbox" data-lexical-editor="true" aria-label="Ask anything…"></div><button aria-label="Submit">go</button><main id="m"></main></body></html>`;
	const { w } = makePage({
		html, url: 'https://www.perplexity.ai/#st-helper=pe-page-abc123',
		before: (w) => {
			w.eval(bootstrap);
			const box = () => w.document.querySelector('[data-lexical-editor]');
			w.document.execCommand = (cmd, _ui, v) => { if (cmd === 'insertText') box().textContent = v; return true; };
			const inc = w.document.querySelector('button[aria-label^="Use incognito"]');
			inc.addEventListener('click', () => inc.setAttribute('aria-label', 'Exit incognito'));
			w.document.querySelector('[aria-label="Submit"]').addEventListener('click', () => {
				w.sent = box().textContent;
				setTimeout(() => { w.document.getElementById('m').innerHTML = '<div class="prose"><p>Perplexity answer</p></div>'; }, 100);
			});
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	const r = await w.SideThread.perplexitySend('Hello Perplexity', null, { stableMs: 300 });
	assert.equal(w.sent, 'Hello Perplexity');
	assert.equal(w.document.querySelector('button').getAttribute('aria-label'), 'Exit incognito');
	assert.match(r.html, /Perplexity answer/);
	w.close();
});

// ---------------- 0.8: DeepSeek and Grok ----------------

function deepseekHtml() {
	const msg = (k, inner) => `<div data-virtual-list-item-key="${k}"><div class="ds-message">${inner}</div></div>`;
	return `<!doctype html><html><body><div class="ds-virtual-list"><div class="ds-virtual-list-items"><div class="ds-virtual-list-visible-items">
${msg(1, 'What is a hash function, briefly?')}
${msg(2, `<div class="ds-think-content"><div class="ds-markdown"><p>Thinking about digests and salts before answering here.</p></div></div><div class="ds-markdown ds-assistant-message-main-content">${ANSWER_HTML}</div>`)}
</div></div></div><textarea placeholder="Message DeepSeek" name="search"></textarea></body></html>`;
}

test('DeepSeek: reads the answer without its thinking, and asks only after you allow history', async () => {
	const bg = fakeBackground();
	const store = {};
	const { w } = makePage({ html: deepseekHtml(), url: 'https://chat.deepseek.com/a/chat/s/b07eb226-38af-4f5c-a709-f6a5fbe65ae6', connect: bg.connect, store });
	await sleep(50);
	const { p, sh } = await openInline(w);
	assert.equal(p.nextElementSibling?.hasAttribute('data-side-thread-host'), true);
	await ask(sh, 'Why?');
	assert.equal(bg.asks.length, 0, 'nothing sent without permission');
	assert.match(sh.querySelector('.err').textContent, /DeepSeek has no private chat[\s\S]*Nothing was sent/);
	store['st:settings'] = { allowHistory: { deepseek: true } };
	await ask(sh, 'Why?');
	assert.equal(bg.asks[0].engine, 'deepseek');
	assert.match(bg.asks[0].seed, /My message just before the answer I'm asking about:\n"""\nWhat is a hash function, briefly\?/);
	assert.doesNotMatch(bg.asks[0].seed, /Thinking about digests/, 'the thinking panel is left out');
	assert.match(sh.querySelector('.mode').textContent, /saved in your DeepSeek history/);
	w.close();
});

test('Grok page: Grok answers by default', async () => {
	const html = `<!doctype html><html><body><main><div class="message-bubble"><div class="response-content-markdown"><p>A hash maps data to a fixed size digest. It is one-way.</p><p>Use SHA-256 for new work.</p></div></div><textarea aria-label="Ask Grok anything"></textarea></main></body></html>`;
	const bg = fakeBackground();
	const { w } = makePage({ html, url: 'https://grok.com/c/abc', connect: bg.connect });
	await sleep(50);
	const { sh } = await openInline(w);
	await ask(sh, 'Why?');
	assert.equal(bg.asks[0].engine, 'grok');
	assert.match(sh.querySelector('.mode').textContent, /Grok in a private chat/);
	w.close();
});

test('Grok helper tab: turns on Private Chat, types into the box, sends and reads the answer', async () => {
	const html = `<!doctype html><html><body><button aria-label="Switch to Private Chat">Private</button><textarea aria-label="Ask Grok anything"></textarea><button aria-label="Send">send</button><main id="m"></main></body></html>`;
	const { w } = makePage({
		html, url: 'https://grok.com/#st-helper=gr-page-abc123',
		before: (w) => {
			w.eval(bootstrap);
			const priv = w.document.querySelector('button[aria-label="Switch to Private Chat"]');
			priv.addEventListener('click', () => { priv.setAttribute('aria-label', 'Exit Private Chat'); priv.setAttribute('aria-pressed', 'true'); });
			w.document.querySelector('[aria-label="Send"]').addEventListener('click', () => {
				w.sent = w.document.querySelector('textarea').value;
				setTimeout(() => { w.document.getElementById('m').innerHTML = '<div class="response-content-markdown"><p>Grok answer</p></div>'; }, 100);
			});
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	const r = await w.SideThread.grokSend('Hello Grok', null, { stableMs: 300 });
	assert.equal(w.sent, 'Hello Grok');
	assert.equal(w.document.querySelector('button').getAttribute('aria-pressed'), 'true');
	assert.match(r.html, /Grok answer/);
	w.close();
});

test('DeepSeek helper tab: types, presses the round Send button and reads the answer, not the thinking', async () => {
	const html = `<!doctype html><html><body><div id="m"></div><div><div><div><textarea placeholder="Message DeepSeek" name="search"></textarea><div role="button" class="ds-button ds-button--primary ds-button--filled ds-button--circle">s</div></div></div></div></body></html>`;
	const { w } = makePage({
		html, url: 'https://chat.deepseek.com/#st-helper=de-page-abc123',
		before: (w) => {
			w.eval(bootstrap);
			w.document.querySelector('.ds-button--primary').addEventListener('click', () => {
				w.sent = w.document.querySelector('textarea').value;
				setTimeout(() => { w.document.getElementById('m').innerHTML = '<div class="ds-message"><div class="ds-think-content"><div class="ds-markdown"><p>thinking</p></div></div><div class="ds-markdown ds-assistant-message-main-content"><p>DeepSeek answer</p></div></div>'; }, 100);
			});
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	const r = await w.SideThread.deepseekSend('Hello DeepSeek', null, { stableMs: 300 });
	assert.equal(w.sent, 'Hello DeepSeek');
	assert.match(r.html, /DeepSeek answer/);
	assert.doesNotMatch(r.html, /thinking/);
	w.close();
});

// ---------------- 0.9: universal ----------------

test('an unknown chat site: nothing is sent until you allow its own AI, then it is asked by guessing', async () => {
	const html = `<!doctype html><html><body><main><div class="prose"><p>Lattice problems are believed to be hard even for quantum computers.</p><p>Learning with errors adds small noise to linear equations.</p></div><textarea placeholder="Message"></textarea></main></body></html>`;
	const bg = fakeBackground({ markdown: () => null });
	const store = {};
	const { w } = makePage({ html, url: 'https://chat.example.org/c/1', connect: bg.connect, store });
	await sleep(50);
	const { sh } = await openInline(w, 'adds small noise');
	await ask(sh, 'Why?');
	assert.equal(bg.asks.length, 0);
	assert.match(sh.querySelector('.err').textContent, /tick Try this site's own AI/);
	store['st:settings'] = { allowAuto: { 'https://chat.example.org': true } };
	await ask(sh, 'Why?');
	assert.equal(bg.asks[0].engine, 'site');
	assert.equal(bg.asks[0].origin, 'https://chat.example.org');
	assert.match(sh.querySelector('.mode').textContent, /this site's own AI/);
	w.close();
});

test('Chrome\'s built-in AI is gone: a setting left from 0.9 falls back to the site\'s own AI', async () => {
	const bg = fakeBackground();
	const { w } = makePage({ html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect: bg.connect, store: { 'st:settings': { engine: 'chrome' } } });
	await sleep(50);
	const { sh } = await openInline(w);
	await ask(sh, 'Why?');
	assert.equal(bg.asks[0].engine, 'gemini');
	w.close();
});

test('the guessing driver finds the message box and Send, and reads the new answer', async () => {
	const html = `<!doctype html><html><body><div id="chat"><div class="msg"><p>An old answer that was already here before.</p></div></div>
<form><div><input type="search" placeholder="Search chats"><textarea placeholder="Type a message"></textarea><button type="button" aria-label="Send message">→</button></div></form></body></html>`;
	const { w } = makePage({
		html, url: 'https://chat.example.org/#st-helper=si-page-abc123',
		before: (w) => {
			w.document.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
				const q = w.document.querySelector('textarea').value;
				w.sent = q;
				const chat = w.document.getElementById('chat');
				chat.insertAdjacentHTML('beforeend', `<div class="msg user">${q}</div>`);
				setTimeout(() => chat.insertAdjacentHTML('beforeend', '<div class="msg bot"><p>The new answer from this site, long enough to count.</p></div>'), 120);
			});
			w.chrome = makeChrome({}, { connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {} }) });
		},
	});
	await sleep(50);
	assert.equal(w.SideThread.helperKey(), 'si-page-abc123', 'the key is read from the address when bootstrap did not run');
	const r = await w.SideThread.autoSend('My side question here', null, { stableMs: 300 });
	assert.equal(w.sent, 'My side question here');
	assert.match(r.text, /The new answer from this site/);
	assert.doesNotMatch(r.text, /old answer|My side question/);
	w.close();
});

// ---------------- 0.10: faster, the list, the shortcut ----------------

test('highlighting asks for a ready tab for the AI that would answer, but not on claude.ai', async () => {
	const sent = [];
	const { w } = makePage({ html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect: fakeBackground().connect, sent });
	await sleep(50);
	await select(w);
	assert.equal(JSON.stringify(sent), JSON.stringify([{ type: 'warm', engine: 'gemini', origin: 'https://gemini.google.com' }]));
	await select(w, 'one-way');
	assert.equal(sent.length, 1, 'not again right away');
	w.close();
	const sent2 = [];
	const { w: w2 } = makePage({ html: claudeHtml(), url: `https://claude.ai/chat/${CONV}`, fetch: fakeClaude().fetch, sent: sent2 });
	await sleep(50);
	await select(w2);
	assert.equal(sent2.length, 0, 'claude.ai is asked directly, no tab');
	w2.close();
	const sent3 = [];
	const { w: w3 } = makePage({ html: deepseekHtml(), url: 'https://chat.deepseek.com/a/chat/s/abc', connect: fakeBackground().connect, sent: sent3 });
	await sleep(50);
	await select(w3);
	assert.equal(sent3.length, 0, 'DeepSeek is not opened before you allow its history');
	w3.close();
});

test('Alt+S opens a side thread on the selected text', async () => {
	const { w } = makePage({ html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect: fakeBackground().connect });
	await sleep(50);
	const p = await select(w);
	w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ß', code: 'KeyS', altKey: true, bubbles: true }));
	await sleep(40);
	assert.ok(shadowOf(w), 'the thread opened');
	assert.equal(p.nextElementSibling?.hasAttribute('data-side-thread-host'), true);
	w.close();
});

test('the list shows the side threads in this chat and opens the one you pick', async () => {
	const bg = fakeBackground();
	const store = {};
	const { w } = makePage({ html: geminiHtml(), url: 'https://gemini.google.com/app/1548df0cb7546862', connect: bg.connect, store });
	await sleep(50);
	const listRoot = () => w.document.querySelector('[data-side-thread-list]')?.shadowRoot;
	assert.equal(listRoot().querySelector('.btn').style.display, 'none', 'hidden with no threads');
	const { sh } = await openInline(w);
	await ask(sh, 'Why?');
	await sleep(50);
	assert.equal(listRoot().querySelector('.btn').style.display, 'inline-flex');
	assert.equal(listRoot().querySelector('.count').textContent, '1');
	sh.querySelector('.close').click();
	await sleep(400);
	assert.equal(shadowOf(w), undefined, 'closed');
	listRoot().querySelector('.btn').click();
	const item = listRoot().querySelector('.item');
	assert.match(item.textContent, /fixed size digest/);
	assert.match(item.textContent, /1 question/);
	item.click();
	await sleep(40);
	assert.ok(shadowOf(w), 'picking it opened the thread again');
	assert.equal(listRoot().querySelector('.panel').hidden, true);
	w.close();
});
