// bootstrap.js: runs first on chatgpt.com. When the extension opened this tab as a helper, the
// address ends in #st-helper=<id>. ChatGPT may change the address soon after loading, so the id is
// kept in this tab's sessionStorage for the helper script.
(function () {
	'use strict';
	const m = location.hash.match(/^#st-helper=([\w-]{8,80})$/);
	if (m) {
		try { sessionStorage.setItem('st-helper-key', m[1]); } catch { /* storage blocked */ }
	}
})();
