use std::env;
use std::error::Error;

use gyrus_core::vault::Vault;
use jiff::tz::TimeZone;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let vault = match args.as_slice() {
        [] => env::var_os("GYRUS_VAULT").unwrap_or_default(),
        [option, dir] if option == "--vault" || option == "-v" => dir.clone(),
        _ => return Err("Usage: gyrus-mcp [--vault <dir>]".into()),
    };
    // Without a name it is the current folder, which can be any other project.
    let root = env::current_dir()?.join(&vault);
    if vault.is_empty() && !root.join(".gyrus").exists() {
        let root = root.display();
        return Err(format!("{root} is not a vault, and this command would write card ids into its notes. Name your vault with --vault or GYRUS_VAULT.").into());
    }
    let vault = Vault::open(root, TimeZone::system())?;
    Ok(gyrus_mcp::serve_stdio(vault)?)
}
