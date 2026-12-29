use std::fs::{self, File};
use std::io::{BufReader, Cursor, Read, Seek};
use std::path::Path;

use fermate_core::markdown::{is_space, strip_extension};
use fermate_core::plan::ImportPlan;
use indexmap::IndexMap;
use zip::ZipArchive;
use zip::result::ZipError;

use crate::text::{decode, is_line_end};
use crate::{Error, Result, is_note};

/// The files by their path, in the order of the folder or the zip file.
pub type Exported = IndexMap<String, Vec<u8>>;

#[derive(Default)]
pub struct Source {
    pub files: Exported,
    /// Files that are not read, with the reason.
    pub skipped: Vec<String>,
}

/// Protects the memory from small zip files that unpack to huge ones.
const MAX_UNPACKED: u64 = 2 << 30;
/// Says that the name of a file in a zip is UTF-8.
const UTF8_NAME: u16 = 1 << 11;
/// Code page 850 from 0x80.
const CP850: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑ";

pub fn read_source(path: &Path) -> Result<Source> {
    let failed = |error| Error::File(path.to_owned(), error);
    let mut source = Source::default();
    // Reading a device would never end.
    if !fs::metadata(path).map_err(failed)?.is_file() {
        read_folder(path, "", &mut source, &mut MAX_UNPACKED.clone())?;
        return Ok(source);
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if strip_extension(&name, "zip").is_none() {
        let name = name.rsplit('\\').next().unwrap_or_default();
        let data = fs::read(path).map_err(failed)?;
        source.files.insert(name.to_owned(), data);
        return Ok(source);
    }
    let file = BufReader::new(File::open(path).map_err(failed)?);
    unzip(file, &mut source, &mut MAX_UNPACKED.clone(), false)
        .map_err(|reason| Error::Zip(path.to_owned(), reason))?;
    source.files = unwrap(source.files);
    Ok(source)
}

/// Links are left out, they can lead out of the folder.
fn read_folder(folder: &Path, prefix: &str, source: &mut Source, left: &mut u64) -> Result<()> {
    let failed = |error| Error::File(folder.to_owned(), error);
    let entries = fs::read_dir(folder).map_err(failed)?;
    let mut entries: Vec<_> = entries.collect::<Result<_, _>>().map_err(failed)?;
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let full = entry.path();
        let failed = |error| Error::File(full.clone(), error);
        let kind = entry.file_type().map_err(failed)?;
        let name = entry.file_name();
        let path = format!("{prefix}{}", name.to_string_lossy());
        let end = if kind.is_dir() { "/x" } else { "" };
        if is_hidden(&format!("{path}{end}")) {
            continue;
        }
        if kind.is_symlink() {
            source
                .skipped
                .push(format!("{path}, a link to another place"));
        }
        if !(kind.is_dir() || kind.is_file()) {
            continue;
        }
        if name.to_str().is_none() {
            return Err(failed(std::io::Error::other("the name is not Unicode")));
        }
        if kind.is_dir() {
            read_folder(&full, &format!("{path}/"), source, left)?;
        } else if is_part(&path) {
            let zip = BufReader::new(File::open(&full).map_err(failed)?);
            unzip(zip, source, left, true).map_err(|reason| Error::Zip(full.clone(), reason))?;
        } else {
            source.files.insert(path, fs::read(&full).map_err(failed)?);
        }
    }
    Ok(())
}

/// Hidden files, and what macOS and npm add. A page called ".NET" is a note, `.obsidian` is not.
fn is_hidden(path: &str) -> bool {
    let last = path.matches('/').count();
    path.split('/').enumerate().any(|(i, name)| {
        let is_from_mac = name
            .strip_prefix("._")
            .is_some_and(|rest| !rest.contains(is_line_end));
        let is_page = has_notion_id(name) || i == last && is_note(name);
        matches!(name, "." | ".." | "__MACOSX" | "node_modules")
            || is_from_mac
            || name.starts_with('.') && !is_page
    })
}

/// A space, 32 digits, and then the end or an extension.
fn has_notion_id(name: &str) -> bool {
    let mut spaces = name.char_indices().filter(|(_, c)| is_space(*c));
    spaces.any(|(at, space)| {
        let after = &name[at + space.len_utf8()..];
        after.split_at_checked(32).is_some_and(|(id, end)| {
            id.bytes().all(|b| b.is_ascii_hexdigit())
                && (end.is_empty() || end.starts_with('.') || end.eq_ignore_ascii_case("_all.csv"))
        })
    })
}

/// Notion splits an export into zips inside of the zip, like `Export-Part-1.zip`.
fn is_part(path: &str) -> bool {
    strip_extension(path, "zip").is_some_and(|name| {
        let part = name.trim_end_matches(|c: char| c.is_ascii_digit());
        let start = part.len().checked_sub("-Part-".len());
        let start = start.and_then(|at| part.get(at..));
        part.len() < name.len() && start.is_some_and(|start| start.eq_ignore_ascii_case("-Part-"))
    })
}

/// Fails with a reason for the user. `left` is how much may still be unpacked. The parts of an
/// export have no other parts, a zip that holds itself would never end.
fn unzip(
    zip: impl Read + Seek,
    source: &mut Source,
    left: &mut u64,
    in_part: bool,
) -> Result<(), String> {
    let reason = |error: ZipError| error.to_string();
    let mut zip = ZipArchive::new(zip).map_err(reason)?;
    let mut wanted = Vec::new();
    for i in 0..zip.len() {
        let entry = zip.by_index_data(i).map_err(reason)?;
        let name = match entry.flags().as_u16() & UTF8_NAME {
            0 => unmarked_name(entry.name_raw()),
            _ => decode(entry.name_raw()),
        };
        let name = name.replace('\\', "/");
        let leads_out = name.split('/').any(|name| name == "..");
        if leads_out || !name.ends_with('/') && !is_hidden(&name) {
            if !leads_out {
                *left = left.checked_sub(entry.size()).ok_or_else(|| {
                    let limit = MAX_UNPACKED >> 30;
                    format!("it unpacks to more than {limit} GB. Unpack it and import the folder.")
                })?;
            }
            wanted.push((i, name, leads_out));
        }
    }
    for (i, name, leads_out) in wanted {
        if leads_out {
            source
                .skipped
                .push(format!("{name}, which leads out of the export"));
            continue;
        }
        let mut data = Vec::new();
        // A file that is larger than the zip says is an error as well.
        let read = zip.by_index(i).and_then(|mut file| {
            file.read_to_end(&mut data)?;
            Ok(())
        });
        read.map_err(|error| format!("{name}: {error}"))?;
        if !in_part && is_part(&name) {
            unzip(Cursor::new(data), source, left, true)
                .map_err(|reason| format!("{name}: {reason}"))?;
        } else {
            source.files.insert(name, data);
        }
    }
    Ok(())
}

/// The Finder writes names as UTF-8 and Windows as code page 850, both without the mark for UTF-8.
fn unmarked_name(name: &[u8]) -> String {
    if std::str::from_utf8(name).is_ok() {
        return decode(name);
    }
    let letter = |&byte: &u8| match byte {
        0xe1 => 'ß',
        0x80.. => CP850
            .chars()
            .nth(usize::from(byte - 0x80))
            .unwrap_or(char::from(byte)),
        _ => char::from(byte),
    };
    name.iter().map(letter).collect()
}

/// Without the one folder that has everything in it.
fn unwrap(files: Exported) -> Exported {
    let folder = |path: &String| path.split_once('/').map(|(folder, _)| folder.to_owned());
    let Some(top) = files.keys().next().and_then(folder) else {
        return files;
    };
    let is_graph = matches!(&*top, "pages" | "journals");
    if is_graph || files.keys().any(|path| folder(path).as_ref() != Some(&top)) {
        return files;
    }
    let files = files.into_iter();
    files
        .map(|(path, data)| (path[top.len() + 1..].to_owned(), data))
        .collect()
}

/// None if the file is not Unicode. It is then copied as it is, because a guess could change its
/// umlauts.
pub fn read_text(path: &str, data: &[u8], plan: &mut ImportPlan) -> Option<String> {
    let utf16 = |unit: fn([u8; 2]) -> u16| {
        let (units, rest) = data[2..].as_chunks::<2>();
        let units: Vec<u16> = units.iter().copied().map(unit).collect();
        String::from_utf16(&units).ok().filter(|_| rest.is_empty())
    };
    let text = match data {
        [0xff, 0xfe, ..] => utf16(u16::from_le_bytes),
        [0xfe, 0xff, ..] => utf16(u16::from_be_bytes),
        _ => std::str::from_utf8(data).is_ok().then(|| decode(data)),
    };
    if text.is_none() {
        plan.warnings.push(format!("{path} is not UTF-8 and is copied without changes. Save it as UTF-8 and import it again."));
    }
    text
}

/// The paths in the order of JavaScript, which compares UTF-16. Which of two files with the same
/// name gets a number depends on it.
pub fn sorted(files: &Exported) -> Vec<String> {
    let mut paths: Vec<String> = files.keys().cloned().collect();
    paths.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    paths
}
