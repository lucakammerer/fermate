//! Code behind a line end that is no \n. Put into crates/importers/tests.
use fermate_importers::{Kind, import};

#[test]
fn zz_lines() {
    let dir = tempfile::tempdir().unwrap();
    for (i, (name, kind, file, text)) in [
        ("lone CR", Kind::RemNote, "P.md", "see `x`\r~~~ `\nWORDS that stay\n~~~\nmore\n"),
        ("lone CR, a sign before and behind", Kind::RemNote, "P.md", "see ` x\r~~~ `\nWORDS that stay\n~~~ y `\nmore\n"),
        ("lone CR", Kind::Notion, "P.md", "see ` x\r~~~ `\nWORDS that stay\n~~~\nmore\n"),
        ("U+2028", Kind::Notion, "P.md", "see ` x\u{2028}```js `\nWORDS that stay\n```\nmore\n"),
        ("private", Kind::Notion, "P.md", "a \u{e001}5\u{e002} b"),
        ("private", Kind::Notion, "P.md", "a `\u{e001}0\u{e002}` b"),
    ]
    .into_iter()
    .enumerate()
    {
        let at = dir.path().join(i.to_string());
        std::fs::create_dir(&at).unwrap();
        std::fs::write(at.join(file), text).unwrap();
        let plan = import(kind, &at, None).unwrap();
        for f in &plan.files {
            println!("##### {name}: {} {:?}", f.path, String::from_utf8_lossy(&f.content));
        }
    }
}
