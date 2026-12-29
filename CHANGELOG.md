# Changelog

## Unreleased

- A review, a note and the name of a new file are on the disk before they are shown as saved, so a power cut no longer takes the last ones
- The Anki sync no longer deletes cards whose notes could not be read
- A note with `\` in its name is no longer taken for one in a folder, on macOS and Linux
- Writing to a note that is a symbolic link changes the note that it leads to, and no longer replaces the link. Nothing is written, moved or deleted through a link that leads out of the vault

## 0.1.0

First public version.

- Notes, cards, courses with exam dates, reviews and search in the browser
- PDF viewer with marks
- MCP server, Anki sync, importers and an Obsidian plugin
- Image for amd64 and arm64
- Website in German and English with a demo in which every visitor has their own copy
- Vaults and settings from Gyrus, the name before, still work
