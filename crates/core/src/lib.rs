use std::sync::LazyLock;

mod access;
pub mod cards;
pub mod course;
pub mod edit;
mod frontmatter;
pub mod fsrs;
pub mod markdown;
pub mod new_cards;
pub mod notes;
pub mod plan;
mod review_log;
pub mod schedule;
pub mod stats;
pub mod vault;
pub mod watch;

/// What users call the app. It stands only in `brand.json`, which TypeScript and the builds read too.
pub fn app_name() -> &'static str {
    static NAME: LazyLock<String> = LazyLock::new(|| {
        let brand: serde_json::Value =
            serde_json::from_str(include_str!("../../../brand.json")).expect("brand.json is JSON");
        let name = brand["name"].as_str();
        name.expect("brand.json has the name").to_owned()
    });
    &NAME
}
