//! Measures the release gates of SPEC.md on the notes of `scripts/gates.ts`, which runs it.

use std::time::Instant;

use fermate_core::notes::unlinked;
use fermate_core::vault::Vault;
use jiff::tz::TimeZone;

/// The median and the slowest of nine runs.
fn measure(name: &str, run: impl Fn() -> usize) {
    let mut found = 0;
    let mut times: Vec<f64> = (0..9)
        .map(|_| {
            let start = Instant::now();
            found = run();
            start.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    times.sort_by(f64::total_cmp);
    let [median, slowest] = [times[4], times[8]];
    println!("{name:28} {median:7.1} ms, slowest {slowest:7.1} ms, {found} found");
}

fn main() {
    let dir = std::env::args().nth(1).expect("which folder?");
    let start = Instant::now();
    let vault = Vault::open(&dir, TimeZone::UTC).unwrap();
    let cards = vault.cards().unwrap().len();
    let time = start.elapsed().as_millis();
    println!("open from the index with {cards} cards {time} ms");
    for text in [
        "a",
        "c",
        "the",
        "the a",
        "ce",
        "cell",
        "Zelle die",
        "gra",
        "fünu",
        "Note 77",
        "Alias 77",
        "42",
        "细胞",
        "分裂",
        "nothinglikethis",
    ] {
        measure(&format!("search {text}"), || {
            vault.search(text, 30).unwrap().len()
        });
    }
    let resolve = || vault.resolve("Note 9999", None).unwrap();
    measure("resolve", || resolve().iter().len());
    let backlinks = |path: &str| vault.backlinks(path).unwrap().len();
    measure("backlinks, many links", || backlinks("Folder 7/Note 7.md"));
    measure("backlinks, few links", || backlinks("Folder 8/Note 8.md"));
    let mentions = || unlinked(&vault, "Folder 8/Note 8.md").unwrap();
    measure("unlinked", || mentions().len());
    measure("tags", || vault.tags().unwrap().len());
    measure("files", || vault.files().unwrap().len());
}
