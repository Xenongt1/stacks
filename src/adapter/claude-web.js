// claude-web.js: the ONLY file that knows claude.ai's private web requests. When the site changes,
// fix things here. Every request runs from the content script inside the claude.ai tab, so it carries
// your own login cookies, like the site's own buttons. No API key is used anywhere.
//
// Sources for each detail are in RESEARCH.md. "Schema only" means the request exists in claude.ai's
// own published schema but nobody has documented testing it; this build has not been run against a
// live account either.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});
	const log = (...a) => console.debug('[SideThread]', ...a);

	// ======== where we are ========

	function orgId() {
		for (const c of document.cookie.split(';')) {
			const [k, v] = c.trim().split('=');
			if (k === 'lastActiveOrg' && v) return decodeURIComponent(v);
		}
		return null;
	}

	function conversationId() {
		return location.pathname.match(/\/chat\/([0-9a-f-]{36})/i)?.[1] ?? null;
	}

	const locale = () => document.documentElement.lang || navigator.language || 'en-US';
	const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
	const sleep = ms => new Promise(r => setTimeout(r, ms));

	class ApiError extends Error {
		constructor(message, { status = 0, body = '', kind = 'http' } = {}) {
			super(message);
			this.status = status;
			this.body = body;
			this.kind = kind;
		}
	}

	// ======== reading a conversation (works on both account kinds) ========

	function treeUrl(org, conv) {
		return `/api/organizations/${org}/chat_conversations/${conv}?tree=True&rendering_mode=messages&render_all_tools=true&consistency=strong`;
	}

	async function getTree(org, conv) {
		const res = await fetch(treeUrl(org, conv), { credentials: 'include' });
		if (!res.ok) throw new ApiError(`Reading the chat failed (${res.status})`, { status: res.status, body: await res.text().catch(() => '') });
		return res.json();
	}

	// Merged-experience chats carry a "platform" key in the tree GET; legacy ones don't.
	const isMergedTree = tree => tree && Object.prototype.hasOwnProperty.call(tree, 'platform');
	const isUpgradedTree = tree => tree?.workspace_upgraded === true;

	// ======== merged experience: Connect RPC ========

	const RPC_BASE = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';

	function rpcInit(org, body, contentType) {
		return {
			method: 'POST',
			credentials: 'include',
			headers: {
				'content-type': contentType,
				'connect-protocol-version': '1',
				'x-organization-uuid': org,
				'anthropic-client-platform': 'web_claude_ai',
			},
			body,
		};
	}

	const newMutationId = () => ({ sessionId: 'sess_st' + ST.randomHex(16), version: '1' });

	async function performAction(org, conv, action, mutationId = newMutationId()) {
		const body = JSON.stringify({
			header: { conversationId: conv, mutationId, displayLanguage: locale() },
			...action,
		});
		const res = await fetch(RPC_BASE + 'PerformAction', rpcInit(org, body, 'application/json'));
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new ApiError(`claude.ai refused the request (${res.status})`, { status: res.status, body: text, kind: 'rpc' });
		}
		return mutationId;
	}

	async function gunzip(bytes) {
		const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}

	// Calls onFrame(json) for each Connect frame of a StreamTimeline response, plain or wrapped in SSE.
	async function readFrames(response, onFrame) {
		const reader = response.body.getReader();
		const isSse = (response.headers.get('content-type') || '').includes('text/event-stream');
		const td = new TextDecoder();
		let buffer = new Uint8Array(0);
		const sse = isSse ? ST.createSseSplitter() : null;
		const handle = async (frame) => {
			let payload = frame.payload;
			if (frame.flags & 0x01) payload = await gunzip(payload);
			if (frame.flags & 0x02) return undefined; // end of stream, trailers only
			let json;
			try { json = JSON.parse(td.decode(payload)); } catch { return undefined; }
			return onFrame(json);
		};
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return undefined;
				if (sse) {
					for (const ev of sse.push(td.decode(value, { stream: true }))) {
						let bytes;
						try { bytes = Uint8Array.from(atob(ev.data.replace(/\s+/g, '')), c => c.charCodeAt(0)); } catch { continue; }
						for (const f of ST.splitConnectFrames(bytes).frames) {
							const r = await handle(f);
							if (r !== undefined) return r;
						}
					}
				} else {
					buffer = ST.concatBytes(buffer, value);
					const { frames, rest } = ST.splitConnectFrames(buffer);
					buffer = rest;
					for (const f of frames) {
						const r = await handle(f);
						if (r !== undefined) return r;
					}
				}
			}
		} finally {
			reader.cancel().catch(() => {});
		}
	}

	// Watches a conversation's StreamTimeline. onEvent(streamEvent) runs for every event; return
	// anything but undefined to stop and resolve with it. The server closes the stream every few
	// seconds, so it is reopened until the deadline. onOpen runs once the first frame (the snapshot)
	// has arrived. Resolves null at the deadline.
	async function watchTimeline(org, conv, onEvent, { deadline, onOpen, signal } = {}) {
		const body = ST.encodeConnectFrame(new TextEncoder().encode(JSON.stringify({ conversationId: conv, displayLanguage: locale() })));
		let opened = false;
		while (Date.now() < deadline && !signal?.aborted) {
			const abort = new AbortController();
			const timer = setTimeout(() => abort.abort(), Math.max(0, deadline - Date.now()));
			const stop = () => abort.abort();
			signal?.addEventListener('abort', stop, { once: true });
			try {
				const init = rpcInit(org, body, 'application/connect+json');
				init.signal = abort.signal;
				const res = await fetch(RPC_BASE + 'StreamTimeline', init);
				if (!res.ok) {
					const text = await res.text().catch(() => '');
					throw new ApiError(`Watching the chat failed (${res.status})`, { status: res.status, body: text, kind: 'rpc' });
				}
				const result = await readFrames(res, (json) => {
					if (!opened) { opened = true; onOpen?.(); }
					const ev = json.event ?? json.result?.event;
					return ev ? onEvent(ev) : undefined;
				});
				if (result !== undefined) return result;
			} catch (e) {
				if (e instanceof ApiError) throw e;
				if (!abort.signal.aborted) { log('stream dropped, reopening', e); await sleep(800); }
			} finally {
				clearTimeout(timer);
				signal?.removeEventListener('abort', stop);
			}
		}
		return null;
	}

	// ---- Mode 1: claude.ai's own side question (merged accounts) ----
	// PerformAction ask_side_question { question, history[{ question, response }] }, answered on the
	// StreamTimeline as side_question_answer { mutation_id, answered { response } | unanswered { reason,
	// display_text } }. SCHEMA ONLY (claude-ext-common net/bard-schema.js, snapshot 2026-12-05).
	// Nothing is added to the chat: the main conversation stays exactly where it was.
	async function askSideQuestion({ org, conv, question, history, timeoutMs = 180000, noAckMs = 20000, signal }) {
		const mutationId = newMutationId();
		const deadline = Date.now() + timeoutMs;
		let notYetSince = 0;
		let heard = false; // any acknowledgement or answer for our request
		let resolveOpen;
		const opened = new Promise(r => { resolveOpen = r; });
		const local = new AbortController();
		signal?.addEventListener('abort', () => local.abort(), { once: true });
		let watchError = null;
		const watch = watchTimeline(org, conv, (ev) => {
			const ack = ev.mutationAck;
			const ours = a => a?.highWaterMark?.sessionId === mutationId.sessionId || a?.mutationId?.sessionId === mutationId.sessionId;
			if (ours(ack) || (ev.update?.mutationAcks ?? []).some(ours)) heard = true;
			if (ack?.error && ack.highWaterMark?.sessionId === mutationId.sessionId) {
				return { ok: false, reason: 'REJECTED', displayText: ack.error.message || ack.error.type || JSON.stringify(ack.error) };
			}
			for (const a of ev.update?.mutationAcks ?? []) {
				if (a?.error && a.highWaterMark?.sessionId === mutationId.sessionId) {
					return { ok: false, reason: 'REJECTED', displayText: a.error.message || a.error.type || JSON.stringify(a.error) };
				}
			}
			const ans = ev.sideQuestionAnswer;
			if (!ans) {
				if (notYetSince && Date.now() - notYetSince > 20000) return { ok: false, reason: 'REASON_NOT_YET', displayText: '' };
				return undefined;
			}
			if (ans.mutationId?.sessionId && ans.mutationId.sessionId !== mutationId.sessionId) return undefined;
			heard = true;
			if (ans.answered) return { ok: true, text: ans.answered.response ?? '' };
			if (ans.unanswered) {
				// REASON_NOT_YET may be a "still working" signal; give it a little time before giving up.
				if (ans.unanswered.reason === 'REASON_NOT_YET') { notYetSince ||= Date.now(); return undefined; }
				return { ok: false, reason: ans.unanswered.reason || 'UNKNOWN', displayText: ans.unanswered.displayText || '' };
			}
			return undefined;
		}, { deadline, onOpen: () => resolveOpen(), signal: local.signal });
		watch.catch((e) => { watchError = e; resolveOpen(); });
		// Open the stream first so the answer can't arrive before we listen.
		await Promise.race([opened, sleep(6000)]);
		if (watchError) throw watchError;
		try {
			await performAction(org, conv, {
				askSideQuestion: { question, history: (history || []).map(h => ({ question: h.question, response: h.response })) },
			}, mutationId);
		} catch (e) {
			local.abort();
			throw e;
		}
		// If claude.ai never even acknowledges the request, don't sit there for minutes.
		const NO_ACK = Symbol('no-ack');
		let result;
		for (;;) {
			const r = await Promise.race([watch, sleep(noAckMs).then(() => NO_ACK)]);
			if (r !== NO_ACK) { result = r; break; }
			if (!heard) {
				local.abort();
				throw new ApiError('claude.ai did not acknowledge the side question', { kind: 'timeout', body: 'NO_ACK' });
			}
		}
		if (signal?.aborted) throw new ApiError('Stopped', { kind: 'aborted' });
		if (!result) throw new ApiError('No answer came back in time', { kind: 'timeout' });
		if (!result.ok) throw new ApiError(result.displayText || `claude.ai did not answer (${result.reason})`, { kind: 'unanswered', body: result.reason });
		return result.text;
	}

	// ---- Mode 2: a side chat seeded with the conversation so far ----

	// Polls the tree until the assistant message has a stop_reason, reporting partial text as it grows.
	async function waitForReply({ org, conv, userId, assistantId, onPartial, signal }) {
		const started = Date.now();
		let accepted = false;
		let interval = 600;
		while (Date.now() - started < (accepted ? 15 * 60000 : 90000)) {
			if (signal?.aborted) throw new ApiError('Stopped', { kind: 'aborted' });
			await sleep(interval);
			interval = Math.min(interval * 1.15, 1500);
			let tree;
			try { tree = await getTree(org, conv); } catch (e) { if (e.status === 404) continue; throw e; }
			const msgs = tree.chat_messages || [];
			accepted ||= msgs.some(m => m.uuid === userId);
			let reply = assistantId ? msgs.find(m => m.uuid === assistantId) : null;
			if (!reply && accepted) reply = msgs.find(m => m.parent_message_uuid === userId && ST.isAssistant(m));
			if (reply) {
				accepted = true;
				const text = ST.messageText(reply);
				if (text) onPartial?.(text);
				if (reply.stop_reason) return { text, assistantId: reply.uuid, tree };
			}
		}
		throw new ApiError(accepted ? 'The reply never finished' : 'The side chat message was not accepted', { kind: 'timeout' });
	}

	// Merged accounts: PerformAction send_message. The first send creates the chat (we choose its id).
	// Fields from lugia19/Claude-QoL docs/bard-rework.md "Sending our own messages" (verified there 2026-10-10).
	async function sideChatSendMerged({ org, sideConv, creating, text, parentId, inlineAttachments, model, title, temporary, onPartial, signal }) {
		const messageId = crypto.randomUUID();
		const assistantMessageId = crypto.randomUUID();
		const sendMessage = {
			messageId,
			assistantMessageId,
			text,
			parentMessageId: parentId || '',
			timezone: timezone(),
			locale: locale(),
			attachments: [],
			inlineAttachments: inlineAttachments || [],
		};
		if (creating && model) sendMessage.model = { identifier: model };
		// An incognito (temporary) chat stays out of your chat list. Field send_message.is_temporary,
		// checked by claude-ext-common on 2026-10-07 (scripts/bard/README.md, "Incognito (temporary) chats").
		if (creating && temporary) sendMessage.isTemporary = true;
		await performAction(org, sideConv, { sendMessage });
		// Rename while the reply is being written, not after, so it costs no extra wait.
		const renamed = creating && title && !temporary
			? sleep(400).then(() => performAction(org, sideConv, { renameConversation: { title } })).catch(e => log('rename failed', e))
			: null;
		const reply = await waitForReply({ org, conv: sideConv, userId: messageId, assistantId: assistantMessageId, onPartial, signal });
		await renamed;
		return reply;
	}

	// Legacy accounts: create the chat, then POST /completion and read its SSE. Body fields from
	// toast-api (prompt, attachments, files, timezone, model) and lugia19/Claude-Usage-Extension
	// (parent_message_uuid, turn_message_uuids.assistant_message_uuid). The key human_message_uuid is
	// a guess by analogy. UNTESTED in this build.
	async function sideChatSendLegacy({ org, sideConv, creating, text, parentId, inlineAttachments, model, title, onPartial, signal }) {
		if (creating) {
			const res = await fetch(`/api/organizations/${org}/chat_conversations`, {
				method: 'POST', credentials: 'include',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ uuid: sideConv, name: title || '' }),
			});
			if (!res.ok) throw new ApiError(`Creating the side chat failed (${res.status})`, { status: res.status, body: await res.text().catch(() => '') });
		}
		const humanId = crypto.randomUUID();
		const assistantId = crypto.randomUUID();
		const body = {
			prompt: text,
			parent_message_uuid: parentId || ST.ROOT_MESSAGE_UUID,
			timezone: timezone(),
			attachments: (inlineAttachments || []).map(a => ({
				file_name: a.fileName, file_type: a.fileType, file_size: Number(a.fileSize), extracted_content: a.extractedContent,
			})),
			files: [],
			turn_message_uuids: { human_message_uuid: humanId, assistant_message_uuid: assistantId },
		};
		if (creating && model) body.model = model;
		const res = await fetch(`/api/organizations/${org}/chat_conversations/${sideConv}/completion`, {
			method: 'POST', credentials: 'include', signal,
			headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
			body: JSON.stringify(body),
		});
		if (!res.ok) throw new ApiError(`The side chat message failed (${res.status})`, { status: res.status, body: await res.text().catch(() => '') });
		let streamed = '';
		const reader = res.body.getReader();
		const td = new TextDecoder();
		const sse = ST.createSseSplitter();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			for (const ev of sse.push(td.decode(value, { stream: true }))) {
				let json;
				try { json = JSON.parse(ev.data); } catch { continue; }
				const add = ST.legacyDeltaText(json);
				if (add) { streamed += add; onPartial?.(streamed); }
			}
		}
		// Confirm from the tree, which also gives the real assistant id if the server chose its own.
		const tree = await getTree(org, sideConv);
		const msgs = tree.chat_messages || [];
		const reply = msgs.find(m => m.uuid === assistantId) || msgs.find(m => m.uuid === tree.current_leaf_message_uuid);
		return { text: reply ? ST.messageText(reply) : streamed, assistantId: reply?.uuid || null, tree };
	}

	async function deleteConversation(org, conv) {
		const res = await fetch(`/api/organizations/${org}/chat_conversations/${conv}`, { method: 'DELETE', credentials: 'include' });
		if (!res.ok && res.status !== 404) throw new ApiError(`Deleting the side chat failed (${res.status})`, { status: res.status });
	}

	// ======== the page (DOM) ========
	// Merged UI: rows carry [data-turn-key]; assistant text is [data-testid="assistant-message"].
	// Older UI: assistant text was .font-claude-response. (lugia19/Claude-QoL docs/bard-rework.md.)
	const ASSISTANT_SELECTOR = '[data-testid="assistant-message"], .font-claude-response';

	function assistantElementOf(node) {
		const el = node?.nodeType === 1 ? node : node?.parentElement;
		return el?.closest?.(ASSISTANT_SELECTOR) ?? null;
	}

	function turnKeyOf(el) {
		return el?.closest?.('[data-turn-key]')?.getAttribute('data-turn-key') ?? null;
	}

	function allAssistantElements() {
		return Array.from(document.querySelectorAll(ASSISTANT_SELECTOR));
	}

	function assistantElementsForKey(key) {
		if (!key) return [];
		const rows = document.querySelectorAll(`[data-turn-key="${CSS.escape(key)}"]`);
		return Array.from(rows).flatMap(r => Array.from(r.querySelectorAll(ASSISTANT_SELECTOR)));
	}

	ST.api = {
		ApiError,
		orgId,
		conversationId,
		getTree,
		isMergedTree,
		isUpgradedTree,
		askSideQuestion,
		sideChatSendMerged,
		sideChatSendLegacy,
		deleteConversation,
		dom: { ASSISTANT_SELECTOR, assistantElementOf, turnKeyOf, allAssistantElements, assistantElementsForKey },
	};
})();
