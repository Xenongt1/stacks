// logic.js: pure helpers with no browser or network access, so they can be unit tested in Node.
// Everything is published on globalThis.SideThread.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	// The parent id that means "start of the conversation" on the legacy /completion endpoint
	// (source: lugia19/Claude-QoL content/helpers/claude-api.js, ROOT_MESSAGE_UUID).
	ST.ROOT_MESSAGE_UUID = '00000000-0000-4000-8000-000000000000';
	ST.HUB_REPLY_SUFFIX = '-hub-reply';

	ST.normalizeSpace = function (text) {
		return String(text ?? '').replace(/\s+/g, ' ').trim();
	};

	// The plain text of a message from the conversation tree GET (legacy shape: content[] blocks of
	// type "text"; older messages may only have a top-level "text").
	ST.messageText = function (msg) {
		if (!msg) return '';
		if (Array.isArray(msg.content)) {
			const parts = [];
			for (const b of msg.content) {
				if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
				// An artifact (claude.ai's side panel documents), if Claude made one anyway: keep its
				// content so diagrams and drawings still show. Shape assumed, not checked live.
				else if (b && b.type === 'tool_use' && b.input && typeof b.input.content === 'string') {
					const t = String(b.input.type || '');
					const lang = /mermaid/.test(t) ? 'mermaid' : /svg/.test(t) ? 'svg' : /markdown/.test(t) ? '' : (b.input.language || '');
					parts.push(lang === '' && /markdown/.test(t) ? b.input.content : '```' + lang + '\n' + b.input.content + '\n```');
				}
			}
			if (parts.length) return parts.join('\n\n');
		}
		return typeof msg.text === 'string' ? msg.text : '';
	};

	ST.isAssistant = function (msg) {
		return !!msg && msg.sender !== 'human';
	};

	// Messages from the root down to leafId, following parent_message_uuid.
	ST.branchTo = function (messages, leafId) {
		const byId = new Map((messages || []).map(m => [m.uuid, m]));
		const out = [];
		const seen = new Set();
		let cur = byId.get(leafId);
		while (cur && !seen.has(cur.uuid)) {
			seen.add(cur.uuid);
			out.push(cur);
			cur = byId.get(cur.parent_message_uuid);
		}
		return out.reverse();
	};

	// A row's data-turn-key -> message uuid. Assistant rows answering a merged-era send are keyed
	// "<parent user uuid>-hub-reply"; that key means the lowest-index assistant child of that user
	// message (rule documented in lugia19/Claude-QoL docs/bard-rework.md, "Message identity in the DOM").
	ST.resolveTurnKey = function (key, messages) {
		if (!key) return null;
		if (!key.endsWith(ST.HUB_REPLY_SUFFIX)) return key;
		const parent = key.slice(0, -ST.HUB_REPLY_SUFFIX.length);
		let best = null;
		for (const m of messages || []) {
			if (!ST.isAssistant(m) || m.parent_message_uuid !== parent) continue;
			if (!best) { best = m; continue; }
			const a = m.index ?? 0, b = best.index ?? 0;
			if (a < b || (a === b && String(m.created_at || '') < String(best.created_at || ''))) best = m;
		}
		return best ? best.uuid : null;
	};

	// The assistant message whose text contains the quote, preferring the branch on screen, latest first.
	ST.findAssistantByQuote = function (messages, branch, quote) {
		const needle = ST.normalizeSpace(quote).toLowerCase();
		if (!needle) return null;
		const has = m => ST.isAssistant(m) && ST.normalizeSpace(ST.messageText(m)).toLowerCase().includes(needle);
		const onBranch = [...(branch || [])].reverse().find(has);
		if (onBranch) return onBranch;
		return [...(messages || [])].reverse().find(has) || null;
	};

	// The branch as a plain transcript for seeding a side chat. Keeps the newest messages when it has
	// to cut, because the highlighted answer is at the end.
	ST.buildTranscript = function (branch, { maxChars = 300000 } = {}) {
		const blocks = (branch || []).map(m => `${ST.isAssistant(m) ? 'Claude' : 'User'}:\n${ST.messageText(m).trim()}`);
		let truncated = false;
		while (blocks.length > 1 && blocks.join('\n\n---\n\n').length > maxChars) {
			blocks.shift();
			truncated = true;
		}
		let text = blocks.join('\n\n---\n\n');
		if (text.length > maxChars) { text = text.slice(text.length - maxChars); truncated = true; }
		const head = truncated ? '[Earlier messages were left out to keep this file small.]\n\n' : '';
		return head + text;
	};

	ST.titleFor = function (quote) {
		const q = ST.normalizeSpace(quote);
		return 'Side · ' + (q.length > 48 ? q.slice(0, 47) + '…' : q);
	};

	ST.nativeQuestion = function (quote, question, isFirst) {
		if (!isFirst) return question.trim();
		return `About this part of your answer:\n"${ST.normalizeSpace(quote)}"\n\n${question.trim()}`;
	};

	// Cuts text to max characters. With a quote, keeps the window around it; otherwise keeps the start.
	ST.clipAround = function (text, max, quote) {
		text = String(text || '');
		if (text.length <= max) return text;
		let at = -1;
		const words = ST.normalizeSpace(quote || '').split(' ').filter(Boolean).slice(0, 8);
		if (words.length) {
			const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));
			const m = re.exec(text);
			if (m) at = m.index;
		}
		const start = at < 0 ? 0 : Math.max(0, Math.min(at - Math.floor(max / 3), text.length - max));
		const end = start + max;
		return (start > 0 ? '[…] ' : '') + text.slice(start, end) + (end < text.length ? ' […]' : '');
	};

	// The small piece of the main chat a side chat needs: the answer the highlight is in and the
	// message that asked for it, plus short clips of the few exchanges before them. branch is the
	// path from the root to that answer, so its last message is the answer.
	ST.buildFocusedContext = function (branch, quote, { answerMax = 12000, askMax = 3000, earlierMessages = 4, earlierMax = 800 } = {}) {
		const msgs = (branch || []).filter(m => ST.messageText(m).trim());
		if (!msgs.length) return '';
		const answer = msgs[msgs.length - 1];
		const asked = msgs.length > 1 && !ST.isAssistant(msgs[msgs.length - 2]) ? msgs[msgs.length - 2] : null;
		const before = msgs.slice(0, msgs.length - (asked ? 2 : 1));
		const earlier = before.slice(-earlierMessages);
		const who = m => (ST.isAssistant(m) ? 'Claude' : 'Me');
		const parts = [];
		if (before.length > earlier.length) parts.push('[Earlier parts of the chat left out]');
		for (const m of earlier) {
			const full = ST.messageText(m).trim();
			const clip = ST.clipAround(full, earlierMax);
			parts.push(`${who(m)}${clip === full ? '' : ' (shortened)'}:\n${clip}`);
		}
		if (asked) parts.push(`Me:\n${ST.clipAround(ST.messageText(asked).trim(), askMax)}`);
		parts.push(`Claude:\n${ST.clipAround(ST.messageText(answer).trim(), answerMax, quote)}`);
		return parts.join('\n\n---\n\n');
	};

	ST.sideChatFirstPrompt = function (quote, question, context) {
		const lines = [];
		if (context) {
			lines.push('Here is the relevant part of my main chat with you, so you have its context.', '<main_chat_excerpt>', context, '</main_chat_excerpt>');
			lines.push('In your last answer there you wrote this part:');
		} else {
			lines.push('In an earlier answer you wrote this part:');
		}
		lines.push(`"${ST.normalizeSpace(quote)}"`, `My side question about it: ${question.trim()}`, 'Answer this side question directly and keep it focused.');
		return lines.join('\n\n');
	};

	// ======== the smallest useful context (v0.3) ========
	// What goes to a fresh side chat: the message that led to the answer (short), the part of the
	// answer around the highlight, then the highlight and the question last. Nothing else from the
	// chat. Follow-ups in the same side chat send only the new question, because the side chat
	// already holds the earlier turns. See RESEARCH.md, "How little to send".
	ST.CONTEXT_LIMITS = { prompt: 600, excerpt: 2400, earlierAnswer: 700 };

	ST.buildSidePrompt = function ({ prompt, excerpt, quote, question, earlier = [] }) {
		const L = ST.CONTEXT_LIMITS;
		const parts = ["I'm asking a side question about one part of an earlier answer of yours. Here is just the context needed, trimmed."];
		if (prompt && prompt.trim()) parts.push(`My message that led to that answer:\n"""\n${ST.clipAround(prompt.trim(), L.prompt)}\n"""`);
		if (excerpt && excerpt.trim()) parts.push(`The part of your answer around it:\n"""\n${ST.clipAround(excerpt.trim(), L.excerpt, quote)}\n"""`);
		// Earlier turns of THIS side thread, only when a side chat has to be started again.
		for (const e of earlier) parts.push(`Earlier in this side thread I asked: ${e.question}\nYou answered (shortened):\n"""\n${ST.clipAround(e.response || '', L.earlierAnswer)}\n"""`);
		parts.push(`The exact part I mean: "${ST.normalizeSpace(quote)}"`);
		parts.push(`My question: ${String(question || '').trim()}`);
		parts.push('Answer only this side question, directly and briefly.');
		return parts.join('\n\n');
	};

	// ======== one side chat per conversation (v0.4) ========
	// The first time you ask in a conversation, the whole conversation goes once, in a compact text
	// form, to one hidden side chat. Every later side question in that conversation, from any
	// highlight, goes to the same side chat with only the highlight, a few words around it, your
	// question and any main-chat messages added since. See RESEARCH.md, "Context in 0.4".
	ST.SEED_LIMITS = { maxChars: 100000, oldMessage: 1200, codeLines: 40 };

	// Shortens one message: tidies whitespace, drops images and HTML comments, and cuts very long
	// code blocks to their start and end.
	ST.compactText = function (text, { codeLines = ST.SEED_LIMITS.codeLines } = {}) {
		let t = String(text || '').replace(/\r\n/g, '\n');
		t = t.replace(/<!--[\s\S]*?-->/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '[image]');
		t = t.replace(/```([^\n]*)\n([\s\S]*?)```/g, (all, lang, body) => {
			const lines = body.replace(/\n$/, '').split('\n');
			if (lines.length <= codeLines) return all;
			const keep = Math.floor(codeLines * 0.6), tail = Math.floor(codeLines * 0.2);
			return '```' + lang + '\n' + lines.slice(0, keep).join('\n') + `\n[… ${lines.length - keep - tail} lines of code left out]\n` + lines.slice(-tail).join('\n') + '\n```';
		});
		t = t.split('\n').map(l => l.replace(/[ \t]+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n');
		return t.trim();
	};

	// The conversation as compact text. Newest messages are kept whole; once the budget runs low,
	// older ones are cut short, and the oldest are left out with a note.
	ST.compactConversation = function (messages, { maxChars = ST.SEED_LIMITS.maxChars, oldMessage = ST.SEED_LIMITS.oldMessage } = {}) {
		const label = m => (m.role === 'user' ? 'User' : 'Assistant');
		const out = [];
		let used = 0, left = 0;
		const list = (messages || []).filter(m => m && String(m.text || '').trim());
		for (let i = list.length - 1; i >= 0; i--) {
			const full = ST.compactText(list[i].text);
			const room = maxChars - used;
			let body = used < maxChars * 0.6 ? full : ST.clipAround(full, oldMessage);
			if (body.length > room) {
				if (room < 400) { left = i + 1; break; }
				body = ST.clipAround(body, room - 40);
			}
			const block = `${label(list[i])}:\n${body}`;
			out.unshift(block);
			used += block.length + 2;
		}
		if (left) out.unshift(`[${left} earlier message${left === 1 ? '' : 's'} left out to keep this short]`);
		return out.join('\n\n');
	};

	ST.buildSeed = function (messages, opts) {
		return [
			'Below is a conversation between me and an assistant, in compact form. I will ask side questions about parts of it. Answer each one using this conversation as context. For now reply only with the word Ready.',
			'<conversation>',
			ST.compactConversation(messages, opts),
			'</conversation>',
		].join('\n');
	};

	ST.buildHubQuestion = function ({ n, quote, nearby, question, delta }) {
		const parts = [];
		if (delta) parts.push(`New messages in the main conversation since you last saw it:\n<new_messages>\n${delta}\n</new_messages>`);
		parts.push(`Side question ${n}. It is about this part of the conversation:\n"${ST.normalizeSpace(quote)}"`);
		const near = ST.normalizeSpace(nearby || '');
		if (near && near !== ST.normalizeSpace(quote)) parts.push(`Words around it: "${ST.clipAround(near, 320, quote)}"`);
		parts.push(`Question: ${String(question || '').trim()}`);
		parts.push('Answer this side question directly and briefly, using the conversation above.');
		return parts.join('\n\n');
	};

	ST.buildHubFollowUp = function ({ n, question, delta }) {
		const head = delta ? `New messages in the main conversation since you last saw it:\n<new_messages>\n${delta}\n</new_messages>\n\n` : '';
		return `${head}Follow-up on side question ${n}: ${String(question || '').trim()}`;
	};

	// ======== a small context pack per side question (v0.5) ========
	// Instead of sending the whole conversation, each new side thread gets a pack built on your
	// computer, at no cost to your plan:
	//   1. an outline of the conversation: your own messages in order, each cut short,
	//   2. your message that led to the highlighted answer,
	//   3. the part of that answer around the highlight,
	//   4. up to three short passages from elsewhere in the conversation that share the most words
	//      with the highlight and your question,
	//   5. the highlight and your question, last.
	// Follow-ups in the same thread send only the question. See RESEARCH.md, "Context in 0.5".
	ST.PACK_LIMITS = { outline: 2000, outlineItem: 140, prompt: 600, section: 2400, passage: 600, passages: 3 };

	const STOP = new Set('the and for that this with you your are was were but not have has had can could would should will what when where which who why how all any each few more most other some such into than then them they their there these those about from over under again also just only very much many like make made does did done being been its it\'s our out off own same too here once both while because between through during before after above below while what\'s don\'t isn\'t aren\'t was wasn\'t one two may might must shall let lets use used using via per get got say said'.split(' '));
	ST.terms = function (text) {
		return (String(text || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_'-]{2,}/gu) || []).filter(w => !STOP.has(w));
	};

	// Splits messages into passages of up to `size` characters along paragraph breaks.
	ST.chunkMessages = function (messages, size = ST.PACK_LIMITS.passage) {
		const out = [];
		(messages || []).forEach((m, i) => {
			const paras = ST.compactText(m.text).split(/\n{2,}/);
			let cur = '';
			const flush = () => { if (cur.trim()) out.push({ msgIndex: i, role: m.role, text: cur.trim() }); cur = ''; };
			for (const p of paras) {
				if ((cur + '\n\n' + p).length > size && cur) flush();
				if (p.length > size) { for (let k = 0; k < p.length; k += size) { cur = p.slice(k, k + size); flush(); } }
				else cur = cur ? cur + '\n\n' + p : p;
			}
			flush();
		});
		return out;
	};

	// The passages that best match the query words, by BM25 (a standard search ranking).
	ST.pickRelated = function (chunks, query, { k = ST.PACK_LIMITS.passages, exclude = new Set() } = {}) {
		const q = [...new Set(ST.terms(query))];
		if (!q.length || !chunks.length) return [];
		const docs = chunks.map(c => ST.terms(c.text));
		const N = docs.length, avg = docs.reduce((a, d) => a + d.length, 0) / N || 1;
		const df = new Map(q.map(t => [t, docs.filter(d => d.includes(t)).length]));
		const scored = chunks.map((c, i) => {
			if (exclude.has(c.msgIndex)) return { c, s: 0 };
			const d = docs[i];
			let s = 0;
			for (const t of q) {
				const f = d.filter(x => x === t).length;
				if (!f) continue;
				const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
				s += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.length / avg));
			}
			return { c, s };
		});
		return scored.filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).map(x => x.c);
	};

	// Your own messages in order, as an outline of what the conversation is about.
	ST.outline = function (messages, { maxChars = ST.PACK_LIMITS.outline, item = ST.PACK_LIMITS.outlineItem } = {}) {
		const qs = (messages || []).filter(m => m.role === 'user').map(m => ST.normalizeSpace(m.text)).filter(Boolean);
		const lines = qs.map((t, i) => `${i + 1}. ${t.length > item ? t.slice(0, item - 1) + '…' : t}`);
		let text = lines.join('\n');
		if (text.length <= maxChars) return text;
		// Keep the first two and as many of the latest as fit.
		const head = lines.slice(0, 2), tail = [];
		let used = head.join('\n').length + 40;
		for (let i = lines.length - 1; i >= 2 && used + lines[i].length + 1 <= maxChars; i--) { tail.unshift(lines[i]); used += lines[i].length + 1; }
		return [...head, `[… ${lines.length - head.length - tail.length} more of my messages]`, ...tail].join('\n');
	};

	// Finds the highlighted answer in the conversation and builds everything the pack needs.
	ST.contextFor = function (messages, { quote, question, domAnswerText = '' }) {
		const needle = ST.normalizeSpace(quote).toLowerCase();
		let ai = -1;
		for (let i = (messages || []).length - 1; i >= 0; i--) {
			if (messages[i].role === 'assistant' && ST.normalizeSpace(messages[i].text).toLowerCase().includes(needle)) { ai = i; break; }
		}
		let prompt = '';
		if (ai > 0) for (let i = ai - 1; i >= 0; i--) if (messages[i].role === 'user') { prompt = messages[i].text; break; }
		const section = ai >= 0 ? messages[ai].text : domAnswerText;
		const exclude = new Set(ai >= 0 ? [ai, ai - 1] : []);
		const related = ST.pickRelated(ST.chunkMessages(messages), `${quote} ${question}`, { exclude });
		return { outline: ST.outline(messages), prompt, section, related };
	};

	const FORMAT_NOTE = 'Reply in this message only, without creating artifacts or files. Use Markdown, with Markdown tables for tables, $…$ for maths, and a ```mermaid code block when a diagram or drawing helps.';

	ST.buildPack = function ({ outline, prompt, section, related = [], quote, question, earlier = [], restart = false }) {
		const L = ST.PACK_LIMITS;
		const parts = ["I'm asking a side question about part of a longer conversation with an assistant. Here is the context you need, picked from that conversation."];
		if (outline) parts.push(`What I've asked in that conversation so far, in order:\n${outline}`);
		if (prompt && prompt.trim()) parts.push(`My message just before the answer I'm asking about:\n"""\n${ST.clipAround(ST.compactText(prompt), L.prompt)}\n"""`);
		if (section && section.trim()) parts.push(`The part of that answer around what I highlighted:\n"""\n${ST.clipAround(ST.compactText(section), L.section, quote)}\n"""`);
		for (const r of related) parts.push(`A related passage from elsewhere in the conversation (${r.role === 'user' ? 'my message' : 'an answer'}):\n"""\n${r.text}\n"""`);
		for (const e of earlier) parts.push(`Earlier in this side thread I asked: ${e.question}\nYou answered (shortened):\n"""\n${ST.clipAround(e.response || ST.normalizeSpace(e.text || ''), 700)}\n"""`);
		parts.push(`What I highlighted: "${ST.normalizeSpace(quote)}"`);
		if (restart) parts.push(`I'll send my next question in a moment. For now reply only with the word Ready.`);
		else parts.push(`My question: ${String(question || '').trim()}\n\nAnswer only this, directly and briefly. ${FORMAT_NOTE}`);
		return parts.join('\n\n');
	};

	// Plain text of a rendered element, keeping paragraph and list breaks where the browser can.
	ST.textOf = function (el) {
		if (!el) return '';
		const t = typeof el.innerText === 'string' ? el.innerText : el.textContent;
		return String(t || '').replace(/\n{3,}/g, '\n\n').trim();
	};

	ST.randomHex = function (n) {
		const bytes = new Uint8Array(Math.ceil(n / 2));
		globalThis.crypto.getRandomValues(bytes);
		return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').slice(0, n);
	};

	// ======== Connect frames ========
	// A Connect streaming frame is flags(1) + length(4, big-endian) + payload. Flag 0x01 = gzip,
	// 0x02 = end of stream (payload is JSON trailers). Source: claude-ext-common scripts/bard/README.md.

	ST.encodeConnectFrame = function (payloadBytes, endStream = false) {
		const frame = new Uint8Array(5 + payloadBytes.length);
		frame[0] = endStream ? 0x02 : 0;
		new DataView(frame.buffer).setUint32(1, payloadBytes.length);
		frame.set(payloadBytes, 5);
		return frame;
	};

	// Splits as many whole frames as buffer holds. Returns { frames: [{ flags, payload }], rest }.
	ST.splitConnectFrames = function (buffer) {
		const frames = [];
		let offset = 0;
		while (buffer.length - offset >= 5) {
			const len = new DataView(buffer.buffer, buffer.byteOffset + offset + 1, 4).getUint32(0);
			if (buffer.length - offset - 5 < len) break;
			frames.push({ flags: buffer[offset], payload: buffer.slice(offset + 5, offset + 5 + len) });
			offset += 5 + len;
		}
		return { frames, rest: buffer.slice(offset) };
	};

	ST.concatBytes = function (a, b) {
		const out = new Uint8Array(a.length + b.length);
		out.set(a, 0);
		out.set(b, a.length);
		return out;
	};

	// ======== SSE (legacy /completion stream) ========

	// Feeds text into an SSE splitter; returns complete events' data strings and keeps the remainder.
	ST.createSseSplitter = function () {
		let buf = '';
		return {
			push(text) {
				buf += text.replace(/\r\n/g, '\n');
				const out = [];
				let idx;
				while ((idx = buf.indexOf('\n\n')) !== -1) {
					const raw = buf.slice(0, idx);
					buf = buf.slice(idx + 2);
					const data = raw.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
					const event = (raw.split('\n').find(l => l.startsWith('event:')) || '').slice(6).trim();
					if (data) out.push({ event, data });
				}
				return out;
			},
		};
	};

	// Text added by one legacy completion event. Handles both shapes seen over the years: the older
	// { completion: "..." } and the Messages-style content_block_delta with a text_delta. Unverified
	// against a live legacy account in this build.
	ST.legacyDeltaText = function (json) {
		if (!json || typeof json !== 'object') return '';
		if (json.type === 'content_block_delta' && json.delta && json.delta.type === 'text_delta') return json.delta.text || '';
		if (typeof json.completion === 'string') return json.completion;
		return '';
	};

	// ======== locating a quote in text nodes (for highlights) ========

	// texts: the strings of consecutive text nodes. Returns { start: [nodeIndex, offset], end: [nodeIndex, offset] }
	// for the first whitespace-insensitive match of quote, or null.
	ST.locateQuote = function (texts, quote) {
		const needle = ST.normalizeSpace(quote);
		if (!needle) return null;
		let flat = '';
		const map = []; // flat index -> [nodeIndex, offset]
		let lastWasSpace = true;
		texts.forEach((t, ni) => {
			for (let i = 0; i < t.length; i++) {
				const ch = t[i];
				if (/\s/.test(ch)) {
					if (lastWasSpace) continue;
					flat += ' ';
					map.push([ni, i]);
					lastWasSpace = true;
				} else {
					flat += ch;
					map.push([ni, i]);
					lastWasSpace = false;
				}
			}
		});
		const at = flat.indexOf(needle);
		if (at === -1) return null;
		const s = map[at];
		const e = map[at + needle.length - 1];
		return { start: [s[0], s[1]], end: [e[0], e[1] + 1] };
	};

	if (typeof module !== 'undefined' && module.exports) module.exports = ST;
})();
