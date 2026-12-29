# Changelog

## Unreleased

- A review, a note and the name of a new file are on the disk before they are shown as saved, so a power cut no longer takes the last ones. An error of the disk is reported, and the review is written again when it is sent again
- An answer that was still on its way to a slow server when the browser was closed is no longer lost. The browser keeps it and sends it the next time, and it counts once, for the time when you gave it. If you took it back, it does not count
- When you study a note right after a change to it, you see its cards as they are now, and the change no longer shows up as a conflict
- In Firefox and on a slow connection a file gets the new name also if you reload or close the page right after typing its title
- When the connection breaks in the middle of an answer, the app tries again. It went blank before
- On the smallest phones the bar above a note says which course it is in
- Two programs that grade a card at once no longer both count
- On macOS, a note that another program moves or adds right after Fermate has started no longer keeps its old place until the next start
- In the demo, many requests of one visitor at once no longer keep the others waiting for seconds
- Linking a mention no longer changes headings, footnotes, references or addresses
- Links to headings with punctuation and to `Note#Heading#Subheading` lead to the heading
- Hits of the search in code and links are shown right
- Imports from Notion, Logseq, RemNote and Anki keep text, links, images and cards that were lost or changed, and name what they cannot convert
- A second import no longer hides the cards of a note that you changed since the first. Cards from Anki keep their reviews, also if an earlier version imported them. Their file is then added as `(imported)`, and you can delete the older one
- When a note changes while its card is shown, the review no longer goes to another card with the same text, apart from rare cases
- The Anki sync no longer deletes cards whose notes could not be read, are in a folder that is not mounted, behind a link or only in iCloud. It names them, and you can delete them in Anki. If only the note is missing, its cards are deleted there after a day, as a folder sync may still bring it. Reviews are taken from Anki before a card is deleted there
- The Anki sync no longer overwrites what another program writes to a card meanwhile
- Agents can pass the `reps` of a card to `grade_card`, so that a repeated call counts once
- A note with `\` in its name or in that of its folder is no longer taken for one in another folder, on macOS and Linux
- Writing to a note that is a symbolic link changes the note that it leads to, and no longer replaces the link. Such a note cannot be renamed. Nothing is written, moved or deleted through a link that leads out of the vault
- A long heading above many cards no longer makes the index many times larger than the notes. Titles and texts above a card are shown up to 200 characters, and end before a formula, code or bold text that does not fit. The index is made again at the first start
- Notes with long rows of brackets, links or other signs open at once, where they took up to half a minute
- Properties and cards are found in notes that start with a byte order mark, as some programs on Windows write them
- HTML in a note keeps only tags that show something, such as `details`, `sub`, `kbd` or `img`. Forms, styles and the like are shown as text
- Wrong passwords are also counted for a whole IPv6 network. Whoever has already logged in is not locked out by others
- An upload can have up to 100 MB, every other request up to 20 MB
- `compose.yaml` limits the memory to 1 GB and lets no process gain privileges

## 0.1.0

First public version.

- Notes, cards, courses with exam dates, reviews and search in the browser
- PDF viewer with marks
- MCP server, Anki sync, importers and an Obsidian plugin
- Image for amd64 and arm64
- Website in German and English with a demo in which every visitor has their own copy
- Vaults and settings from Gyrus, the name before, still work
