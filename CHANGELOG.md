# Changelog

## Unreleased

- A review, a note and the name of a new file are on the disk before they are shown as saved, so a power cut no longer takes the last ones
- The Anki sync no longer deletes cards whose notes could not be read
- A note with `\` in its name is no longer taken for one in a folder, on macOS and Linux
- Writing to a note that is a symbolic link changes the note that it leads to, and no longer replaces the link. Nothing is written, moved or deleted through a link that leads out of the vault
- A long heading above many cards no longer makes the index many times larger than the notes. Titles and texts above a card are shown up to 200 characters. The index is made again at the first start
- Notes with long rows of brackets, links or other signs open at once, where they took up to half a minute
- Properties and cards are found in notes that start with a byte order mark, as some programs on Windows write them
- HTML in a note keeps only tags that show something, such as `details`, `sub`, `kbd` or `img`. Forms, styles and the like are shown as text
- Wrong passwords are also counted for everyone behind one proxy and in one IPv6 network. Whoever has already logged in is not locked out by others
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
