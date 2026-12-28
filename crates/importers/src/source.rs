use std::fs::{self, File};
use std::io::{BufReader, Read, Seek};
use std::path::Path;

use fermate_core::markdown::strip_extension;
use indexmap::IndexMap;
use zip::ZipArchive;
use zip::result::ZipError;

use crate::text::decode;
use crate::{Error, Result};

/// The files by their path, in the order of the folder or the zip file.
pub type Files = IndexMap<String, Vec<u8>>;

/// Protects the memory from small zip files that unpack to huge ones.
const MAX_UNPACKED: u64 = 2 << 30;
/// Says that the name of a file in a zip is UTF-8.
const UTF8_NAME: u16 = 1 << 11;

pub fn read_source(path: &Path) -> Result<Files> {
    let failed = |error| Error::File(path.to_owned(), error);
    let mut files = Files::new();
    // Reading a device would never end.
    if !fs::metadata(path).map_err(failed)?.is_file() {
        read_folder(path, "", &mut files)?;
        return Ok(files);
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if strip_extension(&name, "zip").is_none() {
        let name = name.rsplit('\\').next().unwrap_or_default();
        files.insert(name.to_owned(), fs::read(path).map_err(failed)?);
        return Ok(files);
    }
    let zip = BufReader::new(File::open(path).map_err(failed)?);
    let files = read_zip(zip).map_err(|reason| Error::Zip(path.to_owned(), reason))?;
    Ok(unwrap(files))
}

/// Links are left out, they can lead out of the folder.
fn read_folder(folder: &Path, prefix: &str, files: &mut Files) -> Result<()> {
    let failed = |error| Error::File(folder.to_owned(), error);
    let entries = fs::read_dir(folder).map_err(failed)?;
    let mut entries: Vec<_> = entries.collect::<Result<_, _>>().map_err(failed)?;
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let full = entry.path();
        let failed = |error| Error::File(full.clone(), error);
        let kind = entry.file_type().map_err(failed)?;
        let name = entry.file_name();
        if is_left_out(&name.to_string_lossy()) || !(kind.is_dir() || kind.is_file()) {
            continue;
        }
        let name = name.into_string();
        let name = name.map_err(|_| failed(std::io::Error::other("the name is not Unicode")))?;
        let path = format!("{prefix}{name}");
        if kind.is_dir() {
            read_folder(&full, &format!("{path}/"), files)?;
        } else {
            files.insert(path, fs::read(&full).map_err(failed)?);
        }
    }
    Ok(())
}

/// Hidden files, among them `.` and `..`, and what macOS and npm add.
fn is_left_out(path: &str) -> bool {
    path.split('/')
        .any(|name| name.starts_with('.') || matches!(name, "__MACOSX" | "node_modules"))
}

/// Fails with a reason for the user.
fn read_zip(zip: impl Read + Seek) -> Result<Files, String> {
    let reason = |error: ZipError| error.to_string();
    let mut zip = ZipArchive::new(zip).map_err(reason)?;
    let mut wanted = Vec::new();
    let mut unpacked = 0u64;
    for i in 0..zip.len() {
        let entry = zip.by_index_data(i).map_err(reason)?;
        let name = match entry.flags().as_u16() & UTF8_NAME {
            0 => entry.name_raw().iter().copied().map(char::from).collect(),
            _ => decode(entry.name_raw()),
        };
        if !name.ends_with('/') && !is_left_out(&name) {
            unpacked = unpacked.saturating_add(entry.size());
            wanted.push((i, name));
        }
    }
    if unpacked > MAX_UNPACKED {
        return Err(format!(
            "it unpacks to more than {} GB. Unpack it and import the folder.",
            MAX_UNPACKED >> 30
        ));
    }
    let mut files = Files::new();
    for (i, name) in wanted {
        let mut data = Vec::new();
        // A file that is larger than the zip says is an error as well.
        let read = zip.by_index(i).and_then(|mut file| {
            file.read_to_end(&mut data)?;
            Ok(())
        });
        read.map_err(|error| format!("{name}: {error}"))?;
        files.insert(name, data);
    }
    Ok(files)
}

/// Without the one folder that has everything in it.
fn unwrap(files: Files) -> Files {
    let folder = |path: &String| path.split_once('/').map(|(folder, _)| folder.to_owned());
    let Some(top) = files.keys().next().and_then(folder) else {
        return files;
    };
    if files.keys().any(|path| folder(path).as_ref() != Some(&top)) {
        return files;
    }
    let files = files.into_iter();
    files
        .map(|(path, data)| (path[top.len() + 1..].to_owned(), data))
        .collect()
}
