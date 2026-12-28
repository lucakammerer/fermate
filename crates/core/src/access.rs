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

    use crate::vault::flush_folder;

    fn user() -> u32 {
        // SAFETY: The call takes nothing and cannot fail.
        unsafe { libc::geteuid() }
    }

    fn is_own(file: &Metadata) -> bool {
        file.uid() == user()
    }

    /// Then its content is also that of a file somewhere else.
    pub(crate) fn has_other_names(file: &Metadata) -> bool {
        file.nlink() > 1
    }

    /// The innermost place that can be seen belongs to the user who keeps the path private.
    pub(crate) fn is_kept_by_other(path: &Path) -> bool {
        let seen = path.ancestors().find_map(|place| fs::metadata(place).ok());
        seen.is_some_and(|place| !is_own(&place))
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    pub(crate) struct Access {
        user: u32,
        group: u32,
        mode: u32,
    }

    /// To another group a file or folder is as to all others.
    fn for_other_group(mode: u32) -> u32 {
        mode & !0o070 | (mode & 0o007) << 3
    }

    impl Access {
        pub(crate) fn of(file: &Metadata) -> Self {
            Self {
                user: file.uid(),
                group: file.gid(),
                mode: file.mode(),
            }
        }

        fn mode_for(&self, group: u32) -> u32 {
            if group == self.group {
                self.mode
            } else {
                for_other_group(self.mode)
            }
        }

        /// Lets nobody list or use a folder who may not do that with all of these.
        pub(crate) fn common(folders: &[Self]) -> Option<Self> {
            let first = *folders.iter().min_by_key(|folder| folder.mode & 0o77)?;
            let modes = folders.iter().map(|folder| folder.mode_for(first.group));
            let mode = modes.fold(first.mode, |mode, other| mode & other);
            Some(Self { mode, ..first })
        }

        /// Whether the folder is for the same users as `like`, as far as `create_folder_like` can
        /// do that. Who is the owner does not matter if the group may do the same.
        pub(crate) fn is_like(&self, like: &Self) -> bool {
            self.mode & 0o77 == like.mode_for(self.group) & 0o77
                && (self.user == like.user || self.mode & 0o70 == 0o70)
        }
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
        keep_access(&file, Access::of(old));
        Ok(file)
    }

    /// The same users may read and write the folder as `like`, and its owner can always use it.
    pub(crate) fn create_folder_like(path: &Path, like: Access) -> io::Result<()> {
        DirBuilder::new().mode(0o700).create(path)?;
        let mode = like.mode | 0o700;
        keep_access(&File::open(path)?, Access { mode, ..like });
        path.parent().into_iter().for_each(flush_folder);
        Ok(())
    }

    /// Some file systems have no permissions, and only root can give a file to another user or to
    /// a group that the writer is not in.
    fn keep_access(file: &File, access: Access) {
        let mode = match fchown(file, None, Some(access.group)) {
            Ok(()) => access.mode,
            // The group is now one of the writer.
            Err(_) => for_other_group(access.mode),
        };
        let _ = fchown(file, Some(access.user), None);
        let _ = file.set_permissions(PermissionsExt::from_mode(mode));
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

    #[cfg(test)]
    mod tests {
        use super::*;

        /// Only root can make folders for groups that it is not in.
        #[test]
        fn no_other_group_gets_what_only_the_one_of_a_folder_may_see() {
            let folder = |group, mode| Access {
                user: 1,
                group,
                mode,
            };
            let common = |folders: [Access; 2]| Access::common(&folders).unwrap();
            assert_eq!(common([folder(1, 0o750), folder(2, 0o750)]).mode, 0o700);
            let one_group = common([folder(1, 0o755), folder(2, 0o750)]);
            assert_eq!(one_group, folder(2, 0o750));
            // Without the group the first file in the trash made it so, and the next ones have to
            // find it.
            assert!(folder(2, 0o700).is_like(&folder(1, 0o750)));
            assert!(!folder(2, 0o750).is_like(&folder(1, 0o750)));
        }
    }
}

#[cfg(not(unix))]
mod other {
    use std::fs::{self, File, Metadata};
    use std::io;
    use std::path::{Path, PathBuf};

    /// The standard library cannot tell yet.
    pub(crate) fn has_other_names(_: &Metadata) -> bool {
        false
    }

    pub(crate) fn is_kept_by_other(_: &Path) -> bool {
        false
    }

    #[derive(Clone, Copy)]
    pub(crate) struct Access;

    impl Access {
        pub(crate) fn of(_: &Metadata) -> Self {
            Self
        }

        pub(crate) fn common(folders: &[Self]) -> Option<Self> {
            folders.first().copied()
        }

        pub(crate) fn is_like(&self, _: &Self) -> bool {
            true
        }
    }

    pub(crate) fn create_like(path: &Path, _: Option<&Metadata>) -> io::Result<File> {
        File::create(path)
    }

    pub(crate) fn create_folder_like(path: &Path, _: Access) -> io::Result<()> {
        fs::create_dir(path)
    }

    pub(crate) fn own_file(dir: &Path, name: &str) -> io::Result<PathBuf> {
        Ok(dir.join(name))
    }
}
