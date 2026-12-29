# Changelog

## Unreleased

- A review, a note and the name of a new file are on the disk before they are shown as saved, so a power cut no longer takes the last ones. An error of the disk is reported, and the review is written again when it is sent again
- Two programs that grade a card at once no longer both count
- The Anki sync no longer deletes cards whose notes could not be read, are in a folder that is not mounted, behind a link or only in iCloud. It names them, and you can delete them in Anki. If only the note is missing, its cards are deleted there after a day, as a folder sync may still bring it. Reviews are taken from Anki before a card is deleted there
- The Anki sync no longer overwrites what another program writes to a card meanwhile
- Agents can pass the `reps` of a card to `grade_card`, so that a repeated call counts once
- A note with `\` in its name or in that of its folder is no longer taken for one in another folder, on macOS and Linux
- Writing to a note that is a symbolic link changes the note that it leads to, and no longer replaces the link. Such a note cannot be renamed. Nothing is written, moved or deleted through a link that leads out of the vault

## 0.1.0

First public version.

- Notes, cards, courses with exam dates, reviews and search in the browser
- PDF viewer with marks
- MCP server, Anki sync, importers and an Obsidian plugin
- Image for amd64 and arm64
- Website in German and English with a demo in which every visitor has their own copy
- Vaults and settings from Gyrus, the name before, still work
