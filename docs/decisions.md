# Decisions

What still holds and is not obvious from the code.

## Notes

- **Markdown is the database.** The files and the review log are the only state that matters. The index is a cache and can be deleted at any time.
- **Writes are splices.** The parser splits a file into blocks that cover every byte, and an edit replaces one of them. A file is never written again from a tree, so line endings, tabs and a missing newline at the end survive.
- **Ids come late.** A card has a temporary key made from its path and text. The id `^g-xxxxxx` is written when the card is first reviewed, synced or made by an agent. Opening a vault changes no note.
- **A review should not count for another card with the same text.** Equal cards are told apart by the headings, parents and answers that not all of them have, and numbered if those are the same too. How many there are is part of the key. When one is added or deleted, a queue from before is refused for them and has to be loaded again, because nobody can say which one a number meant. This is not perfect: if a note changes while its card is shown, another card can get the headings, answers and number that the first one had. In a test this happened with 20 of 150,000 random changes.
- **`::` is always a card.** This collides with inline fields of Dataview. The syntax of RemNote wins. Delimiters in code, formulas and links do not count.
- **A cloze beats a delimiter.** A line with `{{...}}` makes only cloze cards.
- **What stands above a card is cut** after 200 characters, or before a formula, code or bold text that goes on there, the title and each text on its own, because every card and every line of the search repeats it. Every cloze repeats the text around it, so a block makes cards only until they have a million characters. No key of a card depends on either.
- **HTML in a note only shows something.** The app has a list of tags and attributes that it keeps, and shows every other tag as text.
- **Links resolve like in Obsidian**: exact path, then the name closest to the folder of the note, then the shortest path. A Markdown link looks next to its note first.
- **A link to a heading** means the one with exactly this text, then one that differs only in punctuation, which Obsidian leaves out, then a path such as `Cell#Parts#Wall`.
- **A mention is offered only where a link breaks nothing**: not in headings, brackets, addresses or tables, and not for a note whose name has `]` or `|`. This leaves out some words in plain brackets, because only a full Markdown parser could tell them from a reference.
- **A rename that would break a link is refused.** Links change first and the file moves last, so a rename that was killed can be repeated.
- **What is reported as saved is on the disk.** This holds for the text of a note, a line in the review log, and the names of new files and folders. So the log is flushed once for each review, undo or import, and the folder of a changed note once for each call, for an import once for every 100 files. What other programs changed is only read and never flushed. Folders cannot be flushed on Windows and some file systems, and the Obsidian plugin can only append. Every other error is reported. Linux forgets what it could not write, so lines of the log that met an error are written again with the next review. They can then be in the log twice and count once.
- **Marks in a PDF are Markdown**, in `<name> highlights.md` next to it. There is no other store for them.
- **A `\` separates folders only if no file has it in its name.** Paths from Windows come this way, but on macOS and Linux `Bio\Cell.md` can also be one name, for example from a bad zip file. A new file in a folder with such a name goes there. This is decided once, when a path comes in.
- **Symbolic links are only read.** What is behind one is not in the index and opens only by its path. A write, a rename, a deletion or an import through a folder that is a link is refused, as it would change files outside of the vault. Where a note itself is a link, a write changes the note that it leads to, and is refused if that is not in the vault. Such a note cannot be renamed, as the new name would get a copy.
- **Notes that are not valid UTF-8** can be read and reviewed, but not changed.

## Several programs on one folder

- **One lock for all Fermate programs**, in two empty SQLite files that a folder sync has no reason to replace. Other editors do not know the lock, so a save also carries the hash of the text it is based on. If that is not on the disk any more, the user decides. A note moves with a rename and not as a copy, so it keeps what another program saves meanwhile. Between two file systems it is a copy, and its original is compared once more before it is deleted. Reviews are added under the same lock, so two programs cannot both grade a card as it was shown.
- **A note counts as whole once nobody has written it for 200 ms.** Obsidian and others empty a file and write the text a moment later, a long one in parts. In Obsidian this took 0.2 ms in the median and 81 ms at most. A change to a note that was written less than 200 ms ago waits, and the server answers everything that only reads meanwhile. Only a rename that has already changed links stops it while it waits. A time in the future does not count, and right before a write the clock of the disk decides, not the one of this computer. Until the note rests, the index keeps what it had of it if a card, a link or text is missing, and takes the new version if it only has more. So a note that gets a line all the time is shown with a delay of about a second at most. If the clock of the disk is off by more than 200 ms, the index can take a part for the whole for a moment.
- **The index knows which versions are from Fermate.** They are whole at once, so changes that follow each other do not wait. This holds for all programs that share the index and needs no clock and no right to set the time of a file. A folder sync can replace the index, and another user has an index of their own, so the file also gets a time that is 220 ms earlier where that is possible. It is never older than the version it replaces, as a folder sync keeps the newer one.
- **What stays possible.** Every write looks at the note right before it replaces it, and right after that at the file that was replaced, which gets its place back if another program has opened it in between. A save of another program is still lost if it stops for more than 200 ms between emptying the file and writing it, if it puts a new file in the place of the note in the moment between the look and the replacement, or if it has the file open without a change and writes to it only after the second look. Under load, 10 of about 95,000 saves that met a change were lost, with real Obsidian none in 9,000. Where a file system has no hard links there is no second look, and one that counts only whole seconds makes a note look older than it is. If Fermate is killed between the replacement and the second look while another program is writing the old file, that text is only in a hidden `.tmp` file next to the note, which is deleted after an hour. To bring it back, the name of that file would have to say which note it was, and the next start would have to add it as a copy. The other way round, an editor that read the note before Fermate changed it and saves after that takes the change of Fermate with it.
- **A new file never takes the place of another one.** It gets its name with a hard link, which fails if there is a file by now. Where a file system has no hard links, a last look leaves the same small window.
- **A program that never stops writing gets its way.** After about a second of tries for the same note a change ends with a conflict, as every other write waits for the lock meanwhile. A rename that ends like this first changes its links back. One that meets a different note each time goes on, and all other writes wait for it.
- **Nobody waits for a lock with the vault in hand.** An import or a sync of another program can take long, and until it is done the server would answer no page. Only writes wait, one after the other.
- **The index does not use WAL**, because a folder sync that replaces the file would then lose writes. A damaged index is deleted and made again.
- **Conflict copies of the review log are read, not merged.** Every `reviews*.jsonl` counts, each review once.
- **A name is written as its folder lists it.** On macOS and Windows `bio/cell.md` also opens `Bio/Cell.md`, and the note would be in the index twice.
- **A card in a note and in a copy of it** counts for the note. Copies are told by what a sync or the user adds to the name.
- **The index belongs to one user.** It has the text of private notes, so others get their own with what they may read.

## Learning

- **The schedule is a replay** of the review log through FSRS. Undo is a new line in the log. Several programs can append at once.
- **Exam mode** ends every interval on the day before the exam at the latest, and raises the new cards of a day so that all are in two days before it. It never lowers them, so an exam far away does not slow you down. In the last 36 hours nothing is moved, otherwise the last review would come back forever.
- **Readiness** is the mean chance to know a card on the day of the exam. A new card counts as zero.

## Around it

- **SQLite of Node** instead of a native module. The whole server is one file without `node_modules`.
- **MCP over HTTP has no state.** Every request gets a new server.
- **Fermate decides in the Anki sync** which cards exist and when they are due. Edits of simple cards and reviews go both ways. A second sync changes nothing.
- **The Anki sync deletes only what is gone for certain**, as a deleted note loses its schedule there. `anki.json` has the note of every card. A card is gone at once if its note is there without it, or is in the trash of the vault. If a card is missing, the sync looks again after 200 ms, and a note that has changed in between is one that another program is writing, whatever the clock of its disk says. Such a note and an empty one count as missing. If the whole note is missing, a folder sync may not have brought it yet, so its cards stay until a sync at least a day later still finds the folder without it, or the note empty. The day starts again when the note came back or the folder was away in between.
- **A folder that is not mounted never leads to a deletion**, no matter how long. A folder counts as there if it still has a card from the last sync; a new note in it proves nothing. If the folder is gone and one of its notes is in another folder under the same name, it was renamed. Otherwise the cards stay in Anki and only the user can delete them there. This also holds for cards that were synced last before `anki.json` had their notes.
- **A card can have moved to a place that cannot be read**: a closed note or folder, a link, or a note that iCloud keeps off this device. If such a place is new when a card goes, the card stays in Anki until the place can be read or is gone. Other deletions go on. Every message of the sync names the notes in question.
- **Reviews come from Anki before anything is deleted there.** An edit from Anki waits for the next sync if another program has changed the note meanwhile.
- **Imports are plans.** They are shown first, never overwrite, and can be applied again. If a note was changed since, the new file goes next to it as `(imported)`, and of cards with the same id those in the note count.
- **What an import cannot convert is copied as it is or named in a warning.** Code stays as it is, a file that is not Unicode is copied byte for byte, and `std::vector` or `a >> b` from another program goes into code, so it makes no card.
- **Every file of an export gets a path of its own**, with a name that every system accepts, and links are found by the path in the export. A Markdown folder keeps its names, as its links are not rewritten. Only a dot in front changes, because the note would be hidden.
- **Cards from an `.apkg` come from the templates of their note type.** A note becomes one line with `<>` only if both directions are the same, and fields that no card shows stand below it. A cloze inside of another one becomes a part of it. The block id of a card is made from the numbers of its note and its template in Anki, so a second import finds the reviews of the first. Earlier versions kept the second card of a note as the other direction of the first. An import copies the reviews from there to the new card, and leaves the old card and its reviews as they are. The statistics count these reviews twice.
- **Basic auth is the login.** The browser sends it with every request, also with server-sent events, so the app needs no login page. The name does not matter. Without a password the server only listens on this computer.
- **The demo has no way to a real vault.** With `FERMATE_DEMO=1` the server ignores every configured folder. What visitors upload is sent in a sandbox and never runs as a page of the website.
- **Old names stay readable.** Fermate was called Gyrus. Folders with `.gyrus`, settings with `GYRUS_` and the old Anki note type still work.

## The port to Rust

- **TypeScript is the reference.** Both get the same generated notes, logs and requests, and every difference is a bug in one of them.
- **Offsets are bytes** in Rust and UTF-16 units in TypeScript. What hands them over converts them.
- **The block parser is written by hand.** Regular expressions of the two languages disagree on whitespace and on what `.` matches.
- **Both use the same index file**, so they can run on one vault.
- **A request is done although its connection ends.** A tab that closes sends its last save and is gone. hyper would drop such a request, so the server has its own accept loop with `half_close`.
- **Not the default yet.** The demo and several commands exist only in TypeScript.
