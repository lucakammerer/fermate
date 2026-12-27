//! Who may use files and folders. Outside of Unix this is left to the system.

#[cfg(not(unix))]
pub(crate) use other::*;
#[cfg(unix)]
pub(crate) use unix::*;

#[cfg(unix)]
mod unix {
    use std::fs::{self, DirBuilder, File, Metadata};
    use std::io::{self, ErrorKind};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt, fchown};
    use std::path::{Path, PathBuf};

    fn user() -> u32 {
        // SAFETY: The call takes nothing and cannot fail.
        unsafe { libc::geteuid() }
    }

    pub(crate) fn is_own(file: &Metadata) -> bool {
        file.uid() == user()
    }

    fn create_private(path: &Path) -> io::Result<File> {
        let mut options = File::options();
        options.write(true).create_new(true).mode(0o600).open(path)
    }

    /// The same users may read and write the file as `old`.
    pub(crate) fn create_like(path: &Path, old: Option<&Metadata>) -> io::Result<File> {
        let Some(old) = old else {
            return File::create(path);
        };
        let file = create_private(path)?;
        keep_access(&file, old, old.mode());
        Ok(file)
    }

    /// The same users may read and write the folder as `like`, and its owner can always use it.
    pub(crate) fn create_folder_like(path: &Path, like: &Metadata) -> io::Result<()> {
        DirBuilder::new().mode(0o700).create(path)?;
        keep_access(&File::open(path)?, like, like.mode() | 0o700);
        Ok(())
    }

    /// Some file systems have no permissions, and only root can give a file to another user or to
    /// a group that the writer is not in.
    fn keep_access(file: &File, old: &Metadata, mut mode: u32) {
        if fchown(file, None, Some(old.gid())).is_err() {
            // The group is now one of the writer, to which the note was as to all others.
            mode = mode & !0o070 | (mode & 0o007) << 3;
        }
        let _ = fchown(file, Some(old.uid()), None);
        let _ = file.set_permissions(PermissionsExt::from_mode(mode));
    }

    /// What users other than the owner may do. The more private a folder is, the lower it is.
    pub(crate) fn openness(folder: &Metadata) -> u32 {
        folder.mode() & 0o77
    }

    /// Whether the same users may use both folders. Who is the owner or the group does not matter
    /// if they may do no more than the others.
    pub(crate) fn is_shared_alike(a: &Metadata, b: &Metadata) -> bool {
        let (group, others) = (a.mode() >> 3 & 7, a.mode() & 7);
        openness(a) == openness(b)
            && (a.gid() == b.gid() || group == others)
            && (a.uid() == b.uid() || group == 7)
    }

    /// The place for what only this user may read. If the file belongs to another user, this one
    /// gets one of their own.
    pub(crate) fn own_file(dir: &Path, name: &str) -> io::Result<PathBuf> {
        let mut file = dir.join(name);
        if fs::metadata(&file).is_ok_and(|found| !is_own(&found)) {
            file.set_file_name(name.replacen('.', &format!("-{}.", user()), 1));
        }
        match create_private(&file) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                // Some file systems have no permissions.
                let _ = fs::set_permissions(&file, PermissionsExt::from_mode(0o600));
            }
            created => drop(created?),
        }
        Ok(file)
    }
}

#[cfg(not(unix))]
mod other {
    use std::fs::{self, File, Metadata};
    use std::io;
    use std::path::{Path, PathBuf};

    pub(crate) fn is_own(_: &Metadata) -> bool {
        true
    }

    pub(crate) fn create_like(path: &Path, _: Option<&Metadata>) -> io::Result<File> {
        File::create(path)
    }

    pub(crate) fn create_folder_like(path: &Path, _: &Metadata) -> io::Result<()> {
        fs::create_dir(path)
    }

    pub(crate) fn openness(_: &Metadata) -> u32 {
        0
    }

    pub(crate) fn is_shared_alike(_: &Metadata, _: &Metadata) -> bool {
        true
    }

    pub(crate) fn own_file(dir: &Path, name: &str) -> io::Result<PathBuf> {
        Ok(dir.join(name))
    }
}
