//! What is reported as saved after the disk reported an error.
#![cfg(target_os = "linux")]

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};

use fermate_core::fsrs::Rating;
use fermate_core::vault::{Shown, Vault};
use jiff::tz::TimeZone;
use tempfile::TempDir;

const KEY: &str = "g-aaaaaa:f";

static LOG_FAILS: AtomicBool = AtomicBool::new(false);
static FOLDERS_FAIL: AtomicBool = AtomicBool::new(false);
static LOG_FLUSHES: AtomicUsize = AtomicUsize::new(0);

fn disk_error() -> libc::c_int {
    // SAFETY: The place belongs to this thread.
    unsafe { *libc::__errno_location() = libc::EIO };
    -1
}

/// Takes the place of the one in libc, which only the review log uses.
#[unsafe(no_mangle)]
pub extern "C" fn fdatasync(file: libc::c_int) -> libc::c_int {
    if LOG_FAILS.swap(false, SeqCst) {
        return disk_error();
    }
    LOG_FLUSHES.fetch_add(1, SeqCst);
    // SAFETY: The call takes any number.
    unsafe { libc::syscall(libc::SYS_fdatasync, file) as libc::c_int }
}

/// Takes the place of the one in libc.
#[unsafe(no_mangle)]
pub extern "C" fn fsync(file: libc::c_int) -> libc::c_int {
    // SAFETY: All zeros are valid, and the call fills it.
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: The pointer is valid for the call.
    unsafe { libc::fstat(file, &mut stat) };
    if stat.st_mode & libc::S_IFMT == libc::S_IFDIR && FOLDERS_FAIL.load(SeqCst) {
        return disk_error();
    }
    // SAFETY: The call takes any number.
    unsafe { libc::syscall(libc::SYS_fsync, file) as libc::c_int }
}

fn vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.md"), "- Nucleus >> DNA ^g-aaaaaa\n").unwrap();
    let vault = Vault::open(dir.path(), TimeZone::UTC).unwrap();
    (dir, vault)
}

#[test]
fn a_review_that_is_sent_again_is_on_the_disk_before_it_is_reported_as_saved() {
    let (_dir, mut vault) = vault();
    let send = |vault: &mut Vault| {
        let shown = Shown {
            id: Some("r1"),
            reps: Some(0),
        };
        vault.grade_shown(KEY, Rating::Good, 0, None, "web", shown)
    };
    LOG_FAILS.store(true, SeqCst);
    assert!(send(&mut vault).is_err());
    assert!(!LOG_FAILS.load(SeqCst));
    let before = LOG_FLUSHES.load(SeqCst);
    send(&mut vault).unwrap();
    assert!(LOG_FLUSHES.load(SeqCst) > before);
}

#[test]
fn a_note_in_the_trash_keeps_its_original_while_the_name_of_the_copy_is_not_on_the_disk() {
    let (dir, mut vault) = vault();
    FOLDERS_FAIL.store(true, SeqCst);
    let _ = vault.trash("a.md");
    assert!(dir.path().join("a.md").exists());
}

#[test]
fn a_review_that_found_the_disk_full_can_be_sent_again() {
    const NAME: &str = "a_review_that_found_the_disk_full_can_be_sent_again";
    let send = |vault: &mut Vault| {
        let shown = Shown {
            id: Some("full"),
            reps: Some(1),
        };
        vault.grade_shown(KEY, Rating::Good, 0, None, "web", shown)
    };
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let mut vault = Vault::open(dir, TimeZone::UTC).unwrap();
        assert!(send(&mut vault).is_err());
        return;
    }
    let (dir, mut vault) = vault();
    vault.grade(KEY, Rating::Good, 0, None, "").unwrap();
    let log = dir.path().join(".fermate/reviews.jsonl");
    let mut text = std::fs::read_to_string(&log).unwrap();
    // Leaves room for half a line.
    text += &"x".repeat(1_024_000 - 50 - text.len());
    text.replace_range(text.len() - 1.., "\n");
    std::fs::write(&log, &text).unwrap();
    let status = std::process::Command::new("sh")
        .args(["-c", "trap '' XFSZ; ulimit -f 2000; exec \"$@\"", "sh"])
        .arg(std::env::current_exe().unwrap())
        .args(["--exact", NAME])
        .env("FERMATE_TEST_VAULT", dir.path())
        .status()
        .unwrap();
    assert!(status.success());
    assert_eq!(std::fs::metadata(&log).unwrap().len(), 1_024_000);
    let mut vault = Vault::open(dir.path(), TimeZone::UTC).unwrap();
    assert_eq!(send(&mut vault).unwrap().reps, 2);
    assert_eq!(vault.review_entries().len(), 2);
}
