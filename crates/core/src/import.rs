//! What the imports from other programs have in common: names that every system accepts, text that
//! makes no cards by accident, and links that lead to the right file.

use std::collections::{HashMap, HashSet};

use crate::markdown::{basename, is_space, mask_inline, nfc, strip_extension, trim, trim_end};

const MAX_BYTES: usize = 200;
const SIGNS: [&str; 6] = [">>", "<<", "<>", "::", ";;", "{{"];

/// How names are compared: `Ä` can be one character or two.
pub fn folded(name: &str) -> String {
    nfc(name).to_lowercase()
}

/// A file or folder name that every system accepts, that Fermate does not hide and that fits into a
/// wikilink.
pub fn safe_name(name: &str) -> String {
    let is_unsafe = |c: char| c.is_control() || r#"\/:*?"<>|#^[]"#.contains(c);
    let name = nfc(name).replace(is_unsafe, "-");
    let mut safe = trim(&name).to_owned();
    if safe.starts_with('.') {
        safe.replace_range(..1, "-");
    }
    safe.truncate(safe.trim_end_matches(['.', ' ']).len());
    let device = safe.split('.').next().unwrap_or_default();
    if is_device(&device.to_ascii_lowercase()) {
        safe.insert(device.len(), '-');
    }
    if safe.len() > MAX_BYTES {
        let is_end = |end: &str| {
            (1..=10).contains(&end.len())
                && end.chars().all(|c| c == '_' || c.is_ascii_alphanumeric())
        };
        let end = safe.rsplit_once('.').filter(|(_, end)| is_end(end));
        let end = end.map_or_else(String::new, |(_, end)| format!(".{end}"));
        let mut len = MAX_BYTES - end.len();
        while !safe.is_char_boundary(len) {
            len -= 1;
        }
        safe = trim_end(&safe[..len]).to_owned() + &end;
    }
    if safe.is_empty() {
        return "Untitled".to_owned();
    }
    safe
}

/// Names that Windows keeps for itself, and the folder that Fermate hides.
fn is_device(name: &str) -> bool {
    matches!(name, "con" | "prn" | "aux" | "nul" | "node_modules")
        || ["com", "lpt"].iter().any(|port| {
            let number = name.strip_prefix(port);
            number.is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
        })
}

/// Text from another program, where `std::vector` or `a >> b` makes no card. Code keeps it as it
/// is.
pub fn literal(text: &str) -> String {
    let masked = mask_inline(text);
    let mut out = String::new();
    let mut done = 0;
    let mut start = 0;
    for word in masked.split(|c: char| is_space(c) || c.is_control() || c == '*') {
        let at = start;
        let separator = masked[at + word.len()..].chars().next();
        start += word.len() + separator.map_or(0, char::len_utf8);
        let Some(sign) = SIGNS.iter().filter_map(|sign| word.rfind(sign)).max() else {
            continue;
        };
        let is_sentence = sign + 2 < word.len() && word.ends_with(['.', ',', '?', '!', ':']);
        let end = at + word.len() - usize::from(is_sentence);
        out += &format!("{}`{}`", &text[done..at], &text[at..end]);
        done = end;
    }
    out + &text[done..]
}

/// Joins the parts of a path, of which some can be empty.
pub fn join(folder: &str, path: &str) -> String {
    let parts = [folder, path].into_iter().filter(|part| !part.is_empty());
    let mut path = parts.collect::<Vec<_>>().join("/");
    while path.contains("//") {
        path = path.replace("//", "/");
    }
    path
}

/// The path without `.md`.
pub fn stem(path: &str) -> &str {
    strip_extension(path, "md").unwrap_or(path)
}

pub fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Where the files of an export go. Each gets a path of its own, and links find it by its path in
/// the export.
pub struct Files {
    into: String,
    targets: HashMap<String, String>,
    used: HashSet<String>,
    folders: HashSet<String>,
    names: HashMap<String, usize>,
    /// The first number for each name that may be free.
    numbers: HashMap<String, usize>,
}

impl Files {
    pub fn new(into: &str) -> Self {
        Self {
            into: into.to_owned(),
            targets: HashMap::new(),
            used: HashSet::new(),
            folders: HashSet::new(),
            names: HashMap::new(),
            numbers: HashMap::new(),
        }
    }

    pub fn has(&self, path: &str) -> bool {
        self.used.contains(&folded(path))
    }

    pub fn add(&mut self, source: &str, path: &str) {
        let names = path.split('/').filter(|name| !name.is_empty());
        let mut names: Vec<String> = names.map(safe_name).collect();
        let name = names.pop().unwrap_or_else(|| "Untitled".to_owned());
        let mut folder = String::new();
        // Without its id, a page can have the name of an attachment without an extension.
        for name in names {
            folder = self.free(&(folder + &name), "", true);
            self.folders.insert(folded(&folder));
            folder.push('/');
        }
        let (name, end) = name.split_at(name.rfind('.').unwrap_or(name.len()));
        let target = self.free(&(folder + name), end, false);
        self.used.insert(folded(&target));
        *self.names.entry(link_name(&target)).or_default() += 1;
        self.targets.insert(nfc(source), target);
    }

    /// The first of `a.md`, `a (2).md`, `a (3).md` and so on that is not taken.
    fn free(&mut self, name: &str, end: &str, is_folder: bool) -> String {
        let is_taken =
            |path: &str| self.has(path) || !is_folder && self.folders.contains(&folded(path));
        let path = format!("{name}{end}");
        if !is_taken(&path) {
            return path;
        }
        let place = folded(&format!("{name}/{}", if is_folder { "/" } else { end }));
        let mut n = self.numbers.get(&place).copied().unwrap_or(2);
        let mut path = format!("{name} ({n}){end}");
        while is_taken(&path) {
            n += 1;
            path = format!("{name} ({n}){end}");
        }
        self.numbers.insert(place, n);
        path
    }

    /// Both paths of the export lead to the same file.
    pub fn alias(&mut self, source: &str, to: &str) {
        if let Some(target) = self.find(to).map(str::to_owned) {
            self.targets.insert(nfc(source), target);
        }
    }

    /// Relative to the folder of the import.
    pub fn find(&self, source: &str) -> Option<&str> {
        self.targets.get(&nfc(source)).map(String::as_str)
    }

    /// The path in the vault of a file that was added.
    pub fn path(&self, source: &str) -> String {
        join(&self.into, self.find(source).unwrap_or(source))
    }

    /// The name alone leads to the file only if no other one has it.
    pub fn link(&self, target: &str) -> String {
        if self.names.get(&link_name(target)) == Some(&1) {
            basename(target).to_owned()
        } else {
            stem(&join(&self.into, target)).to_owned()
        }
    }
}

fn link_name(target: &str) -> String {
    folded(basename(target))
}

pub fn wikilink(target: &str, label: &str, is_embed: bool) -> String {
    let label = label.replace('[', "(").replace(']', ")");
    let label = trim(&label);
    let embed = if is_embed { "!" } else { "" };
    if label.is_empty() || label == target {
        format!("{embed}[[{target}]]")
    } else {
        format!("{embed}[[{target}|{label}]]")
    }
}
