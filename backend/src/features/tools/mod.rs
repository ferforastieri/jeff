//! One catalog for every Jeff tool, shared by the dev runtime and room bots.
//! The harnesses still receive the tools through their own adapters, but the
//! definitions and the categories come from this module.

use serde_json::Value;

use crate::features::agents::tools;
use crate::features::rooms::gateway;

pub fn category(name: &str) -> &'static str {
    if name.starts_with("browser") || name == "browser_snapshot" {
        "browser"
    } else if name == "shell" || name.starts_with("terminal") {
        "terminal"
    } else if matches!(
        name,
        "read_file" | "write_file" | "edit_file" | "scoped_files"
    ) {
        "files"
    } else if name.starts_with("routine") || name == "create_routine" || name == "list_routines" {
        "routines"
    } else if name.starts_with("create_panel") || name == "panel" {
        "panels"
    } else if name == "create_card" || name == "move_card" || name == "list_cards" {
        "board"
    } else {
        "other"
    }
}

/// Every tool definition exposed by the Jeff, from both execution surfaces.
pub fn common_definitions() -> Vec<Value> {
    let mut all = Vec::new();
    all.extend(tools::shared_data_definitions());
    all.extend(tools::tool_catalog_definitions());
    all.extend(tools::channel_memory_definitions());
    all.extend(tools::firecrawl_definitions());
    all.extend(tools::codegraph_definitions());
    all.extend(tools::parity_definitions());
    all.extend(tools::memory_definitions());
    all.push(tools::ask_user_definition());
    all.extend(tools::terminal_definitions());
    all.extend(tools::browser_definitions());
    all.extend(gateway::definitions(false, false));
    all
}

use axum::Json;

pub async fn catalog() -> Json<Value> {
    Json(serde_json::json!({ "tools": compact_catalog() }))
}

/// Compact catalog for the model: name and one-line description only.
pub fn compact_catalog() -> Vec<Value> {
    common_definitions()
        .into_iter()
        .map(|tool| {
            serde_json::json!({
                "name": tool["name"].as_str().unwrap_or(""),
                "description": tool["description"].as_str().unwrap_or(""),
                "category": category(tool["name"].as_str().unwrap_or("")),
            })
        })
        .collect()
}
