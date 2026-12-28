use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;

use fermate_importers::Kind;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub type Export = Vec<(String, Vec<u8>)>;

pub const BLOCK: &str = "6650c1a2-1111-4222-8333-444455556666";
const NOTION_ID: &str = "0123456789abcdef0123456789abcdef";

pub fn export<const N: usize>(files: [(&str, &str); N]) -> Export {
    files
        .map(|(path, content)| (path.to_owned(), content.into()))
        .into()
}

/// The exports in the tests of `packages/importers`.
pub fn fixtures() -> [(Kind, Export); 4] {
    let id = NOTION_ID;
    let week = format!("1{}", &id[1..]);
    let remnote = export([(
        "Bio.txt",
        "Mitose >> Zellteilung\nMeiose >>>\n\tReduktionsteilung\n\tKeimzellen\n- Hund <> dog\n",
    )]);
    let cells = format!(
        "title:: Cells\ntags:: [[bio]], [[exam]]\n\n- Mitochondria #card\n  id:: {BLOCK}\n  collapsed:: true\n  - powerhouse of the cell\n- TODO read chapter 2\n- The {{{{cloze nucleus}}}} holds DNA"
    );
    let logseq = export([
        ("pages/Biology___Cells.md", &cells),
        ("journals/2024_03_01.md", &format!("- See (({BLOCK}))")),
        ("logseq/config.edn", "{}"),
    ]);
    let course = format!(
        "# Course\n\nStatus: Active\nTeacher: Dr. Who\n\nSee [Week 1](Course%20{id}/Week%201%20{week}.md) and ![diagram](Course%20{id}/diagram.png)."
    );
    let notion = export([
        (&format!("Course {id}.md"), &course),
        (
            &format!("Course {id}/Week 1 {week}.md"),
            &format!("# Week 1\n\nBack to [Course](../Course%20{id}.md)"),
        ),
        (&format!("Course {id}/diagram.png"), "png"),
        (
            &format!("Tasks {id}.csv"),
            "Name,Done\n\"Read, then summarize\",Yes\n",
        ),
    ]);
    let markdown = export([
        ("a.md", "# A\r\n\r\n- x >> y\r\n"),
        ("img/p.png", "\0\u{1}"),
        (".obsidian/app.json", "{}"),
    ]);
    [
        (Kind::RemNote, remnote),
        (Kind::Logseq, logseq),
        (Kind::Notion, notion),
        (Kind::Markdown, markdown),
    ]
}

/// Leaves out files that cannot be next to the others or have a name that the system refuses.
pub fn write_folder(folder: &Path, files: &Export) {
    fs::create_dir_all(folder).unwrap();
    for (path, content) in files {
        let path = folder.join(path);
        if fs::create_dir_all(path.parent().unwrap()).is_ok() {
            let _ = fs::write(path, content);
        }
    }
}

pub fn zipped(files: &Export) -> Vec<u8> {
    zipped_with(CompressionMethod::Deflated, files)
}

/// The first of several files with the same name, and the folders like in every zip of the Finder.
pub fn zipped_with(method: CompressionMethod, files: &Export) -> Vec<u8> {
    let options = SimpleFileOptions::default().compression_method(method);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, content) in files {
        for (end, _) in path.match_indices('/') {
            // Refused if it is already there.
            let _ = zip.add_directory(&path[..end], options);
        }
        let started = zip.start_file(path.as_str(), options);
        if started.is_ok() {
            zip.write_all(content).unwrap();
        }
    }
    zip.finish().unwrap().into_inner()
}

/// Changes the header of every file in the list at the end of the zip.
pub fn edit_headers(zip: &mut [u8], edit: impl Fn(&mut [u8])) {
    for at in 0..zip.len() - 46 {
        if zip[at..].starts_with(b"PK\x01\x02") {
            edit(&mut zip[at..at + 46]);
        }
    }
}
