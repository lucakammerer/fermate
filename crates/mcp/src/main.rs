use std::env;
use std::error::Error;

use fermate_core::vault::Vault;
use jiff::tz::TimeZone;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let vault = match args.as_slice() {
        [] => fermate_core::setting("VAULT").unwrap_or_default(),
        [option, dir] if option == "--vault" || option == "-v" => dir.clone(),
        _ => return Err("Usage: fermate-mcp [--vault <dir>]".into()),
    };
    // Without a name it is the current folder, which can be any other project.
    let root = env::current_dir()?.join(&vault);
    if vault.is_empty() && !fermate_core::vault_dir(&root).exists() {
        let root = root.display();
        return Err(format!("{root} is not a vault, and this command would write card ids into its notes. Name your vault with --vault or FERMATE_VAULT.").into());
    }
    let vault = Vault::open(root, TimeZone::system())?;
    Ok(fermate_mcp::serve_stdio(vault)?)
}
