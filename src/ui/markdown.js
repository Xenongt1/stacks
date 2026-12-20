// markdown.js: turns an answer's Markdown into safe HTML for the panel.
// Parsing is done by marked (MIT), maths by KaTeX (MIT) as MathML, and every result goes through
// DOMPurify (Apache-2.0 / MPL-2.0) before it is shown, so a reply can never inject scripts or styles.
// All three are vendored unchanged in src/vendor/.
(function () {
	'use strict';
	const ST = (globalThis.SideThread = globalThis.SideThread || {});

	const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

	function tex(src, displayMode) {
		const katex = globalThis.katex;
		if (!katex) return `<code>${esc(src)}</code>`;
		try {
			return katex.renderToString(src, { displayMode, output: 'mathml', throwOnError: false, strict: 'ignore', trust: false });
		} catch {
			return `<code>${esc(src)}</code>`;
		}
	}

	// Maths the way Claude writes it: $$…$$ or \[…\] for display, \(…\) or $…$ inline.
	// Inline $…$ needs a non-space just inside each $ and no digit right after the closing $, so
	// prices like "$5 and $10" stay plain text.
	const mathExtensions = [
		{
			name: 'blockMath', level: 'block',
			start(src) { const m = src.match(/\$\$|\\\[/); return m ? m.index : undefined; },
			tokenizer(src) {
				const m = /^\$\$([\s\S]+?)\$\$[^\S\n]*(?:\n|$)/.exec(src) || /^\\\[([\s\S]+?)\\\][^\S\n]*(?:\n|$)/.exec(src);
				if (m) return { type: 'blockMath', raw: m[0], text: m[1].trim() };
			},
			renderer(t) { return `<div class="math-block">${tex(t.text, true)}</div>`; },
		},
		{
			name: 'inlineMath', level: 'inline',
			start(src) { const m = src.match(/\$|\\\(/); return m ? m.index : undefined; },
			tokenizer(src) {
				let m = /^\$\$([^$]+?)\$\$/.exec(src);
				if (m) return { type: 'inlineMath', raw: m[0], text: m[1].trim(), display: true };
				m = /^\\\(([\s\S]+?)\\\)/.exec(src);
				if (m) return { type: 'inlineMath', raw: m[0], text: m[1].trim(), display: false };
				m = /^\$(?=\S)([^$\n]*?\S)\$(?!\d)/.exec(src);
				if (m) return { type: 'inlineMath', raw: m[0], text: m[1], display: false };
			},
			renderer(t) { return tex(t.text, t.display); },
		},
	];

	let parser = null;
	function getParser() {
		if (parser) return parser;
		const { Marked } = globalThis.marked || {};
		if (!Marked) return null;
		parser = new Marked({ gfm: true, breaks: false, async: false });
		parser.use({ extensions: mathExtensions });
		parser.use({
			renderer: {
				// Raw HTML in a reply is shown as text, never as markup.
				html(token) { return esc(token.text ?? token.raw ?? ''); },
				// Wide tables scroll sideways inside the panel instead of squashing.
				table(token) {
					const head = token.header.map(c => `<th${c.align ? ` style="text-align:${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</th>`).join('');
					const rows = token.rows.map(r => `<tr>${r.map(c => `<td${c.align ? ` style="text-align:${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</td>`).join('')}</tr>`).join('');
					return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
				},
				code(token) {
					const lang = (token.lang || '').trim().split(/\s+/)[0].toLowerCase();
					return codeBox(lang, token.text);
				},
				link(token) {
					const href = String(token.href || '');
					const text = this.parser.parseInline(token.tokens);
					if (!/^https?:\/\//i.test(href)) return text;
					return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
				},
				image(token) {
					const src = String(token.href || '');
					if (!/^https:\/\//i.test(src)) return esc(token.text || '');
					return `<img src="${esc(src)}" alt="${esc(token.text || '')}" loading="lazy">`;
				},
			},
		});
		return parser;
	}

	const purifyConfig = {
		USE_PROFILES: { html: true, mathMl: true },
		ADD_TAGS: ['semantics', 'annotation'], // KaTeX's MathML keeps the TeX source in a hidden annotation
		ADD_ATTR: ['target', 'encoding'],
		FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'svg', 'video', 'audio', 'object', 'embed'],
		FORBID_ATTR: ['id'],
	};
	// Only the class names we add ourselves survive.
	const KEEP_CLASSES = new Set(['table-wrap', 'code', 'code-head', 'copy', 'math-block', 'katex']);

	// Code blocks get a label and a Copy button. Diagram code (Mermaid) and SVG drawings are marked
	// so the thread can draw them (ST.enhanceAnswer below).
	const DIAGRAM_START = /^\s*(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|gantt|pie|mindmap|timeline|journey|quadrantChart|xychart(-beta)?|sankey(-beta)?|gitGraph|block(-beta)?|packet(-beta)?|architecture(-beta)?|kanban|radar(-beta)?|treemap(-beta)?)\b/;
	ST.codeKind = function (lang, text) {
		if (lang === 'mermaid' || (!lang || lang === 'code') && DIAGRAM_START.test(text)) return 'mermaid';
		if (lang === 'svg' || (!lang || lang === 'code' || lang === 'xml' || lang === 'html') && /^\s*<svg[\s>]/i.test(text)) return 'svg';
		return '';
	};
	function codeBox(lang, text) {
		const kind = ST.codeKind(lang, text);
		return `<div class="code"${kind ? ` data-draw="${kind}"` : ''}><div class="code-head"><span>${esc(lang || 'code')}</span><button type="button" class="copy">Copy</button></div><pre><code>${esc(text)}</code></pre></div>`;
	}

	function sanitize(html) {
		const DOMPurify = globalThis.DOMPurify;
		if (!DOMPurify) return null;
		const clean = DOMPurify.sanitize(html, purifyConfig);
		// Strip any class we didn't put there ourselves.
		const tpl = document.createElement('template');
		tpl.innerHTML = clean;
		for (const el of tpl.content.querySelectorAll('[class]')) {
			const keep = el.className.split(/\s+/).filter(c => KEEP_CLASSES.has(c));
			if (keep.length) el.className = keep.join(' '); else el.removeAttribute('class');
		}
		for (const el of tpl.content.querySelectorAll('[style]')) {
			if (!/^text-align:(left|center|right)$/.test(el.getAttribute('style'))) el.removeAttribute('style');
		}
		for (const img of tpl.content.querySelectorAll('img')) {
			if (!/^https:\/\//i.test(img.getAttribute('src') || '')) img.remove(); else img.setAttribute('loading', 'lazy');
		}
		for (const a of tpl.content.querySelectorAll('a')) {
			if (!/^https?:\/\//i.test(a.getAttribute('href') || '')) a.removeAttribute('href');
			a.setAttribute('target', '_blank');
			a.setAttribute('rel', 'noopener noreferrer');
		}
		return tpl.innerHTML;
	}

	// HTML that another site already rendered (ChatGPT answers read from its own page). It is cleaned
	// the same way: no scripts, no styles, no classes but ours, links made safe; tables and code get
	// the same wrappers as Markdown answers so they look the same.
	ST.sanitizeAnswerHtml = function (html) {
		const DOMPurify = globalThis.DOMPurify;
		if (!DOMPurify) return fallback(String(html || '').replace(/<[^>]*>/g, ' '));
		const clean = DOMPurify.sanitize(String(html || ''), { ...purifyConfig, FORBID_TAGS: [...purifyConfig.FORBID_TAGS, 'button'] });
		const tpl = document.createElement('template');
		tpl.innerHTML = clean;
		const c = tpl.content;
		for (const el of c.querySelectorAll('[class]')) el.removeAttribute('class');
		for (const el of c.querySelectorAll('[style]')) el.removeAttribute('style');
		for (const t of c.querySelectorAll('table')) {
			const w = document.createElement('div'); w.className = 'table-wrap';
			t.replaceWith(w); w.appendChild(t);
		}
		for (const img of c.querySelectorAll('img')) {
			if (!/^https:\/\//i.test(img.getAttribute('src') || '')) img.remove(); else img.setAttribute('loading', 'lazy');
		}
		for (const pre of c.querySelectorAll('pre')) {
			const box = document.createElement('div'); box.className = 'code';
			const kind = ST.codeKind('', pre.textContent || '');
			if (kind) box.setAttribute('data-draw', kind);
			const head = document.createElement('div'); head.className = 'code-head';
			const label = document.createElement('span'); label.textContent = 'code';
			const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'copy'; copy.textContent = 'Copy';
			head.append(label, copy);
			pre.replaceWith(box); box.append(head, pre);
		}
		for (const a of c.querySelectorAll('a')) {
			if (!/^https?:\/\//i.test(a.getAttribute('href') || '')) a.removeAttribute('href');
			a.setAttribute('target', '_blank');
			a.setAttribute('rel', 'noopener noreferrer');
		}
		return tpl.innerHTML;
	};

	// Very small fallback if the vendored libraries failed to load: plain escaped text.
	const fallback = md => `<p>${esc(md).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>`;

	// Draws Mermaid diagrams and SVG drawings found in an answer. Mermaid (MIT) is large, so it is
	// loaded only the first time a diagram appears (background.js adds it to this tab).
	const drawn = new Map(); // code -> svg markup
	let mermaidReady = null;
	function loadMermaid() {
		if (globalThis.mermaid) return Promise.resolve(globalThis.mermaid);
		if (!mermaidReady) {
			mermaidReady = new Promise((resolve, reject) => {
				try {
					chrome.runtime.sendMessage({ type: 'load-mermaid' }, (r) => {
						if (chrome.runtime.lastError || !r?.ok || !globalThis.mermaid) { mermaidReady = null; reject(new Error(r?.error || chrome.runtime.lastError?.message || 'mermaid did not load')); }
						else resolve(globalThis.mermaid);
					});
				} catch (e) { mermaidReady = null; reject(e); }
			});
		}
		return mermaidReady;
	}
	const svgClean = svg => (globalThis.DOMPurify ? globalThis.DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'], FORBID_TAGS: ['foreignObject', 'script', 'image'], FORBID_ATTR: ['href', 'xlink:href'] }) : '');
	let seq = 0;
	ST.enhanceAnswer = async function (root, { dark = false } = {}) {
		for (const box of root.querySelectorAll('.code[data-draw]:not([data-drawn])')) {
			const code = box.querySelector('pre')?.textContent || '';
			const kind = box.getAttribute('data-draw');
			box.setAttribute('data-drawn', 'pending');
			try {
				let svg = drawn.get(kind + dark + code);
				if (!svg) {
					if (kind === 'svg') svg = svgClean(code);
					else {
						const m = await loadMermaid();
						m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', flowchart: { htmlLabels: false }, fontFamily: 'inherit' });
						const out = await m.render(`st-diagram-${Date.now()}-${seq++}`, code);
						svg = svgClean(out.svg);
					}
					if (!svg) throw new Error('empty drawing');
					drawn.set(kind + dark + code, svg);
				}
				const fig = document.createElement('div');
				fig.className = 'drawing';
				fig.innerHTML = svg;
				const details = document.createElement('details');
				const summary = document.createElement('summary');
				summary.textContent = kind === 'svg' ? 'Show SVG code' : 'Show diagram code';
				box.replaceWith(fig);
				details.append(summary, box);
				fig.after(details);
				box.setAttribute('data-drawn', 'yes');
			} catch (e) {
				console.debug('[SideThread] could not draw', kind, e?.message || e);
				box.setAttribute('data-drawn', 'failed');
			}
		}
	};

	const cache = new Map();
	ST.renderMarkdown = function (md) {
		const src = String(md ?? '');
		if (cache.has(src)) return cache.get(src);
		let out;
		try {
			const p = getParser();
			const html = p ? p.parse(src) : null;
			out = (html != null && sanitize(html)) ?? fallback(src);
		} catch (e) {
			console.warn('[SideThread] markdown failed', e);
			out = fallback(src);
		}
		if (cache.size > 200) cache.delete(cache.keys().next().value);
		cache.set(src, out);
		return out;
	};
})();
