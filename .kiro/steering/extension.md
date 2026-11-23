---
inclusion: fileMatch
fileMatchPattern: "apps/extension/**"
---

# Chrome extension (MV3): rules and pitfalls

Check the Chrome extension docs (developer.chrome.com/docs/extensions) before using an API.
Chrome only; Firefox, Safari and Google Docs are out of scope.

## MV3 limits
- The service worker stops after about 30 s idle and loses all memory. Keep no state in
  globals; use `chrome.storage.session` for the token and `chrome.storage.local` for
  settings. Re-read on every wake.
- No remote code, no `eval`. Everything is bundled.
- Content scripts run in an isolated world but share the page's DOM. They can't use the
  page's JavaScript objects.

## Privacy and keys
- **No API key ever ships in the extension.** It calls `app.inkwise.io` through the service
  worker with a per-user revocable `api_token` (kind `extension`).
- **Host permissions are optional**, requested per site when the writer turns that site on
  (`chrome.permissions.request`). Text is sent only while the site is on.
- **Never read outside the compose box.** In Gmail exclude the quoted thread
  (`.gmail_quote`, collapsed "trimmed content"). Never read the inbox, profile pages or feeds.
- Quoted email text from other people is untrusted input; it never reaches a prompt.

## Each site's editor
| Site | Editor | Notes |
|---|---|---|
| Gmail compose | plain `contenteditable` | several compose windows at once; reply vs new |
| LinkedIn post box | Quill-like `contenteditable` (`.ql-editor`) | inside a modal; re-mounts on open |
| X compose | Draft.js | direct DOM edits corrupt its state |

- **Never mutate the site's editor DOM.** Underlines render in a Shadow-DOM overlay
  positioned with `Range.getClientRects()`, repositioned on scroll, resize and input.
- Apply an accepted rewrite by selecting the range and inserting text the way a user would
  (`document.execCommand('insertText')` still works in Draft.js and Quill); verify the
  editor's own state changed.
- Anchors are a text quote + offset re-anchored on each input event (there is no Yjs here).
- Selectors live in one file per site with a markup fixture. **If a selector fails, fall
  back to "Open in Inkwise"** and never break the page.

## Tests
- Playwright against saved copies of each site's editor markup (`apps/extension/fixtures/`).
- A manual checklist for live sites in `apps/extension/CHECKLIST.md`, run at each checkpoint.
- Isolation: an extension token for user A can't read user B's data.

## Release
Chrome Web Store review can take days. Submit as soon as LinkedIn works; keep an unpacked
build with instructions for judges.
