// sites/claude.js: how the extension reads and asks on claude.ai.
// Finding answers and highlights uses the page itself. The conversation is read with claude.ai's
// own conversation request to build a small context pack (src/core/pack.js), and each inline
// thread gets its own small temporary side chat, using the requests in src/adapter/claude-web.js.
// claude.ai's built-in "side question" is not used: on 20 Dec 2026 it answered a normal chat with
// error 501, "ask_side_question takes a Cowork session id, not a chat id".
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});
	const api = () => ST.api;

	// Selectors from lugia19/Claude-QoL docs/bard-rework.md ("Message identity in the DOM").
	const ANSWER = '[data-testid="assistant-message"], .font-claude-response';
	const USER = '[data-testid="user-message"]';

	const site = {
		id: 'claude',
		name: 'Claude',
		matches: () => location.hostname === 'claude.ai',
		ANSWER,
		ownEngine: 'claude',
		directEngine: 'claude', // answered with claude.ai's own requests, no background tab
		conversationId: () => location.pathname.match(/\/chat\/([0-9a-f-]{36})/i)?.[1] ?? null,
		answerOf(node) {
			const el = node?.nodeType === 1 ? node : node?.parentElement;
			return el?.closest?.(ANSWER) ?? null;
		},
		turnKeyOf: el => el?.closest?.('[data-turn-key]')?.getAttribute('data-turn-key') ?? null,
		answersForKey(key) {
			if (!key) return [];
			return Array.from(document.querySelectorAll(`[data-turn-key="${CSS.escape(key)}"]`)).flatMap(r => Array.from(r.matches(ANSWER) ? [r] : r.querySelectorAll(ANSWER)));
		},
		allAnswers: () => Array.from(document.querySelectorAll(ANSWER)),
		// The user's message just before this answer, in page order.
		promptFor(answerEl) {
			let found = null;
			for (const u of document.querySelectorAll(USER)) {
				if (u.compareDocumentPosition(answerEl) & Node.DOCUMENT_POSITION_FOLLOWING) found = u; else break;
			}
			return ST.textOf(found);
		},
		modeLabel: t => (t.sideTemporary ? 'Answered in a temporary side chat, kept out of your chat list. Nothing was added to your chat.' : t.sideConvId ? 'Answered in a separate side chat. Nothing was added to your chat.' : ''),
		sideUrl: t => (t.sideConvId ? `${location.origin}/chat/${t.sideConvId}${t.sideTemporary ? '?incognito' : ''}` : ''),
		canDeleteSide: () => false,
		async deleteSide() {},

		// Changes whenever a message is added to the page, so new main-chat messages are noticed.
		pageSignature() {
			const rows = document.querySelectorAll('[data-turn-key]');
			const last = rows.length ? rows[rows.length - 1].getAttribute('data-turn-key') : '';
			return `${rows.length}:${last}:${document.querySelectorAll(ANSWER).length}`;
		},

		// The conversation on screen (the branch you are on), read once from claude.ai's own
		// conversation request. Works on both account kinds (lugia19/Claude-QoL docs).
		async readConversation(conv) {
			const A = api();
			const org = A.orgId();
			if (!org) throw new Error('Could not find your claude.ai organization. Reload the page and try again');
			const tree = await A.getTree(org, conv);
			const branch = ST.branchTo(tree.chat_messages || [], tree.current_leaf_message_uuid);
			return { messages: branch.map(m => ({ id: m.uuid, role: ST.isAssistant(m) ? 'assistant' : 'user', text: ST.messageText(m) })) };
		},

		// Sends a message to this thread's own side chat, starting one when needed. New accounts get
		// a temporary (incognito) chat that stays out of your chat list.
		async threadSend(thread, msg, { onPartial }) {
			const A = api();
			const org = A.orgId();
			if (!org) throw new Error('Could not find your claude.ai organization. Reload the page and try again');
			thread.orgId = org;
			const start = async (text) => {
				const merged = !!document.querySelector('[data-turn-key]');
				rememberPlatform(merged ? 'merged' : 'legacy');
				thread.sideConvId = crypto.randomUUID();
				thread.sidePlatform = merged ? 'merged' : 'legacy';
				thread.sideTemporary = merged;
				thread.sideLastAssistantId = null;
				await ST.store.saveThread(thread); // so the side chat is never orphaned
				const send = merged ? A.sideChatSendMerged : A.sideChatSendLegacy;
				const reply = await send({ org, sideConv: thread.sideConvId, creating: true, temporary: merged, text, parentId: '', inlineAttachments: [], title: ST.titleFor(thread.quote), onPartial });
				thread.sideLastAssistantId = reply.assistantId;
				return { response: reply.text, sent: text };
			};
			if (msg.first) return start(msg.first);
			if (!thread.sideConvId) return start(await msg.restartWithQuestion());
			const send = thread.sidePlatform === 'legacy' ? A.sideChatSendLegacy : A.sideChatSendMerged;
			try {
				const reply = await send({ org, sideConv: thread.sideConvId, creating: false, text: msg.followUp, parentId: thread.sideLastAssistantId || '', onPartial });
				thread.sideLastAssistantId = reply.assistantId || thread.sideLastAssistantId;
				return { response: reply.text, sent: msg.followUp };
			} catch (e) {
				if (e.status === 404 || e.status === 410) return start(await msg.restartWithQuestion());
				throw e;
			}
		},
	};

	// Which kind of account this is, learned from a chat page, for the helper below (whose blank
	// new-chat page has no messages to tell).
	function rememberPlatform(p) { try { chrome.storage.local.set({ 'st:claudePlatform': p }); } catch { /* reload pending */ } }
	async function knownPlatform() {
		try { return (await chrome.storage.local.get('st:claudePlatform'))['st:claudePlatform'] || null; } catch { return null; }
	}

	// The helper used when Claude answers for another site: in a background claude.ai tab that the
	// extension opened, the first prompt starts a temporary side chat and later prompts continue it.
	let helperChat = null; // { conv, platform, last }
	(ST.helperSenders = ST.helperSenders || {}).claude = async function (prompt, onPartial) {
		const A = api();
		const org = A.orgId();
		if (!org) throw Object.assign(new Error('Could not find your claude.ai account in the helper tab. Are you signed in to claude.ai?'), { kind: 'helper' });
		const partial = text => onPartial?.({ text, markdown: true });
		if (!helperChat) {
			const tryOrder = (await knownPlatform()) === 'legacy' ? ['legacy', 'merged'] : ['merged', 'legacy'];
			let lastErr = null;
			for (const platform of tryOrder) {
				const conv = crypto.randomUUID();
				try {
					const send = platform === 'merged' ? A.sideChatSendMerged : A.sideChatSendLegacy;
					const reply = await send({ org, sideConv: conv, creating: true, temporary: platform === 'merged', text: prompt, parentId: '', inlineAttachments: [], title: 'Side question', onPartial: partial });
					helperChat = { conv, platform, last: reply.assistantId };
					rememberPlatform(platform);
					return { text: reply.text, markdown: true };
				} catch (e) {
					lastErr = e;
					if (e.status === 401 || e.status === 429 || ST.isContextGone(e)) break;
				}
			}
			throw lastErr;
		}
		const send = helperChat.platform === 'legacy' ? A.sideChatSendLegacy : A.sideChatSendMerged;
		const reply = await send({ org, sideConv: helperChat.conv, creating: false, text: prompt, parentId: helperChat.last || '', onPartial: partial });
		helperChat.last = reply.assistantId || helperChat.last;
		return { text: reply.text, markdown: true };
	};

	(ST.sites = ST.sites || []).push(site);
})();
