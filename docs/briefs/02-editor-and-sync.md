# Brief 02: Editor and sync

## Who and why
Writers write everywhere: laptop, phone, on a train with no signal. Losing words is unforgivable.

## User stories
- I write in a clean, distraction-free editor with headings, lists, links, quotes and bold/italic.
- I organise writing by genre (scripts, blogs, social posts, chapters, stories, technical
  docs, emails) and group chapters into a book.
- I write offline on my phone and it syncs when I'm back online, merging with what I wrote on my laptop.
- I see version history and restore any earlier version.
- I export as Markdown, plain text and .docx; I copy a post ready for X or LinkedIn.

## Done when
- Rich-text editor (TipTap/ProseMirror) with a Yjs document per draft; local copy in IndexedDB;
  sync server for Yjs; installable PWA that works fully offline.
- Two devices editing the same document offline, then reconnecting, end with both changes
  and no lost text (Playwright test with two browser contexts and network toggled).
- Suggestions (spec 03) appear as underlines; clicking one opens the suggestion panel.
  Underlines stay attached to the right words while the user keeps typing, including on another device.
- Version history: automatic snapshots plus named versions; restore makes a new version.
- Character counts and limits per genre (X: 280, LinkedIn: 3,000, Instagram caption: 2,200),
  and a spoken-time estimate for scripts.
- URLs: /write, /write/[docId], /books/[bookId], /history/[docId].

## Non-functional
- Typing latency under 16 ms per keystroke on a mid-range Android phone, even in a 60,000-word chapter set.
- Opening a 10,000-word document under 1 s.

## Out of scope
Real-time co-editing with other people (the sync engine allows it later), comments from others.
