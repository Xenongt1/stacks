// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ST = require(path.join(__dirname, '..', 'src', 'core', 'logic.js'));

const tree = [
	{ uuid: 'u1', sender: 'human', parent_message_uuid: ST.ROOT_MESSAGE_UUID, index: 0, content: [{ type: 'text', text: 'What is a hash?' }] },
	{ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'u1', index: 1, content: [{ type: 'text', text: 'A hash maps data to a fixed size digest.\n\nIt is one-way.' }] },
	{ uuid: 'a1b', sender: 'assistant', parent_message_uuid: 'u1', index: 3, content: [{ type: 'text', text: 'Retry answer.' }] },
	{ uuid: 'u2', sender: 'human', parent_message_uuid: 'a1', index: 2, content: [{ type: 'text', text: 'And SHA-256?' }] },
	{ uuid: 'a2', sender: 'assistant', parent_message_uuid: 'u2', index: 4, text: 'SHA-256 outputs 256 bits.' },
];

test('branchTo walks parents from the leaf', () => {
	assert.deepEqual(ST.branchTo(tree, 'a2').map(m => m.uuid), ['u1', 'a1', 'u2', 'a2']);
	assert.deepEqual(ST.branchTo(tree, 'missing'), []);
});

test('resolveTurnKey handles plain ids and -hub-reply keys', () => {
	assert.equal(ST.resolveTurnKey('a2', tree), 'a2');
	assert.equal(ST.resolveTurnKey('u1-hub-reply', tree), 'a1'); // lowest index child, not the retry
	assert.equal(ST.resolveTurnKey('nope-hub-reply', tree), null);
	assert.equal(ST.resolveTurnKey(null, tree), null);
});

test('findAssistantByQuote ignores whitespace and case, prefers the branch', () => {
	const branch = ST.branchTo(tree, 'a2');
	assert.equal(ST.findAssistantByQuote(tree, branch, 'fixed   size\ndigest').uuid, 'a1');
	assert.equal(ST.findAssistantByQuote(tree, branch, 'sha-256 OUTPUTS').uuid, 'a2');
	assert.equal(ST.findAssistantByQuote(tree, branch, 'not there'), null);
});

test('buildTranscript labels speakers and trims oldest first', () => {
	const full = ST.buildTranscript(ST.branchTo(tree, 'a1'));
	assert.match(full, /^User:\nWhat is a hash\?/);
	assert.match(full, /Claude:\nA hash maps/);
	const small = ST.buildTranscript(ST.branchTo(tree, 'a2'), { maxChars: 60 });
	assert.match(small, /^\[Earlier messages were left out/);
	assert.match(small, /SHA-256 outputs 256 bits\.$/);
});

test('Connect frames round trip and split across chunks', () => {
	const enc = new TextEncoder();
	const f1 = ST.encodeConnectFrame(enc.encode('{"a":1}'));
	const f2 = ST.encodeConnectFrame(enc.encode('{}'), true);
	const all = ST.concatBytes(f1, f2);
	const part = ST.splitConnectFrames(all.slice(0, 9));
	assert.equal(part.frames.length, 0);
	const rest = ST.splitConnectFrames(ST.concatBytes(part.rest, all.slice(9)));
	assert.equal(rest.frames.length, 2);
	assert.equal(new TextDecoder().decode(rest.frames[0].payload), '{"a":1}');
	assert.equal(rest.frames[1].flags, 2);
	assert.equal(rest.rest.length, 0);
});

test('SSE splitter and legacy deltas', () => {
	const s = ST.createSseSplitter();
	const evs = [...s.push('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\ndata: {"comp'),
		...s.push('letion":"lo"}\n\n')];
	assert.equal(evs.length, 2);
	assert.equal(evs.map(e => ST.legacyDeltaText(JSON.parse(e.data))).join(''), 'Hello');
});

test('locateQuote maps a whitespace-insensitive match back to text nodes', () => {
	const texts = ['A hash maps ', 'data', ' to a fixed\n  size digest.'];
	const loc = ST.locateQuote(texts, 'maps data to a fixed size');
	assert.deepEqual(loc.start, [0, 7]);
	assert.deepEqual(loc.end, [2, 18]);
	assert.equal(texts[2].slice(0, loc.end[1]), ' to a fixed\n  size');
	assert.equal(ST.locateQuote(texts, 'missing'), null);
});

test('prompts carry the quote', () => {
	assert.match(ST.nativeQuestion('one-way  function', 'Why?', true), /"one-way function"\n\nWhy\?$/);
	assert.equal(ST.nativeQuestion('x', ' Why? ', false), 'Why?');
	assert.match(ST.sideChatFirstPrompt('q', 'Why?'), /side question about it: Why\?/);
	assert.ok(ST.titleFor('x'.repeat(100)).length <= 56);
});

test('buildFocusedContext keeps the answer and its question, clips the rest', () => {
	const mk = (i, s, t) => ({ uuid: 'm' + i, sender: s, index: i, content: [{ type: 'text', text: t }] });
	const branch = [mk(0, 'human', 'old q'), mk(1, 'assistant', 'x'.repeat(5000)), mk(2, 'human', 'q1'), mk(3, 'assistant', 'a1'),
		mk(4, 'human', 'q2'), mk(5, 'assistant', 'a2'), mk(6, 'human', 'why?'), mk(7, 'assistant', 'y'.repeat(20000) + ' the key sentence here ' + 'z'.repeat(20000))];
	const c = ST.buildFocusedContext(branch, 'the key sentence here');
	assert.ok(c.length < 20000, 'small');
	assert.match(c, /\[Earlier parts of the chat left out\]/);
	assert.match(c, /Me:\nwhy\?/);
	assert.match(c, /the key sentence here/, 'window kept around the highlight');
	assert.doesNotMatch(c, /old q/);
	const p = ST.sideChatFirstPrompt('the key sentence here', 'What?', c);
	assert.match(p, /^Here is the relevant part of my main chat/);
	assert.match(p, /My side question about it: What\?/);
});

test('the conversation seed is compact: long code cut, newest kept whole, oldest left out past the budget', () => {
	const code = '```js\n' + Array.from({ length: 100 }, (_, i) => `line${i}`).join('\n') + '\n```';
	const msgs = [
		{ id: '1', role: 'user', text: 'first question' },
		{ id: '2', role: 'assistant', text: 'x'.repeat(5000) },
		{ id: '3', role: 'user', text: 'q2   \n\n\n\nmore' },
		{ id: '4', role: 'assistant', text: 'see\n' + code + '\n![img](http://a)' },
	];
	const seed = ST.buildSeed(msgs, { maxChars: 2000, oldMessage: 300 });
	assert.match(seed, /^Below is a conversation/);
	assert.match(seed, /\[… 68 lines of code left out\]/);
	assert.match(seed, /User:\nq2\n\nmore/);
	assert.match(seed, /\[image\]/);
	assert.match(seed, /Assistant:\nx+ \[…\]/, 'an older long message is cut short');
	assert.ok(seed.length < 2400);
	const tight = ST.buildSeed(msgs, { maxChars: 450, oldMessage: 300 });
	assert.match(tight, /earlier messages? left out to keep this short\]/);
	assert.doesNotMatch(tight, /first question/);
	const q = ST.buildHubQuestion({ n: 3, quote: 'fixed size', nearby: 'A hash maps data to a fixed size digest.', question: 'why?', delta: '' });
	assert.match(q, /^Side question 3\. It is about this part of the conversation:\n"fixed size"/);
	assert.equal(ST.buildHubFollowUp({ n: 3, question: 'more?' }), 'Follow-up on side question 3: more?');
});

// ---- 0.5 context pack ----
const conv = [
	{ id: 'u0', role: 'user', text: 'How do websites store passwords?' },
	{ id: 'a0', role: 'assistant', text: 'They store a salted hash. A salt is random data added before hashing.' },
	{ id: 'u1', role: 'user', text: 'Tell me about pizza ovens.' },
	{ id: 'a1', role: 'assistant', text: 'Wood fired ovens bake fast.' },
	{ id: 'u2', role: 'user', text: 'What is a hash function?' },
	{ id: 'a2', role: 'assistant', text: 'A hash maps data to a fixed size digest. It is one-way, so you cannot get the data back.' },
];

test('contextFor finds the highlighted answer, its prompt and a related earlier passage', () => {
	const c = ST.contextFor(conv, { quote: 'fixed size digest', question: 'Why does a salt help?' });
	assert.match(c.prompt, /What is a hash function/);
	assert.match(c.section, /fixed size digest/);
	assert.ok(c.related.some(r => /salt is random data/.test(r.text)), 'the salt passage is picked');
	assert.ok(!c.related.some(r => /pizza|Wood fired/.test(r.text)), 'unrelated passages are not');
	assert.ok(!c.related.some(r => /fixed size digest/.test(r.text)), 'the highlighted answer is not repeated');
	assert.match(c.outline, /^1\. How do websites store passwords\?\n2\. Tell me about pizza ovens\.\n3\. What is a hash function\?$/);
});

test('the outline keeps the first two questions and the latest when it is long', () => {
	const many = Array.from({ length: 60 }, (_, i) => ({ role: 'user', text: `Question number ${i + 1} about something quite long to fill the outline space` }));
	const o = ST.outline(many);
	assert.ok(o.length <= ST.PACK_LIMITS.outline + 40, `${o.length}`);
	assert.match(o, /^1\. Question number 1 /);
	assert.match(o, /2\. Question number 2 /);
	assert.match(o, /60\. Question number 60 /);
});

test('buildPack puts the question last and stays small', () => {
	const c = ST.contextFor(conv, { quote: 'fixed size digest', question: 'Why does a salt help?' });
	const pack = ST.buildPack({ ...c, quote: 'fixed size digest', question: 'Why does a salt help?' });
	assert.match(pack, /What I highlighted: "fixed size digest"\n\nMy question: Why does a salt help\?\n\nAnswer only this/);
	assert.match(pack, /without creating artifacts/);
	assert.ok(pack.length < 2500, `${pack.length}`);
	const restart = ST.buildPack({ ...c, quote: 'fixed size digest', earlier: [{ question: 'Why?', response: 'Because.' }], restart: true });
	assert.match(restart, /Earlier in this side thread I asked: Why\?/);
	assert.match(restart, /reply only with the word Ready\.$/);
});

test('messageText keeps diagram and drawing artifacts as code blocks', () => {
	const t = ST.messageText({ content: [
		{ type: 'text', text: 'Here is a diagram.' },
		{ type: 'tool_use', name: 'artifacts', input: { type: 'application/vnd.ant.mermaid', content: 'graph TD\nA-->B' } },
		{ type: 'tool_use', name: 'artifacts', input: { type: 'image/svg+xml', content: '<svg></svg>' } },
	] });
	assert.equal(t, 'Here is a diagram.\n\n```mermaid\ngraph TD\nA-->B\n```\n\n```svg\n<svg></svg>\n```');
});
