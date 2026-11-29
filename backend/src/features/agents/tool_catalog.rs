//! OpenBot-style compact tool catalog. The prompt advertises tool_search,
//! tool_describe and tool_call; the full schemas are loaded on demand.

use serde_json::{json, Value};

use super::tools;

fn all_definitions() -> Vec<Value> {
    let mut defs = vec![tools::ask_user_definition()];
    defs.extend(tools::tool_catalog_definitions());
    defs.extend(tools::shared_data_definitions());
    defs.extend(tools::channel_memory_definitions());
    defs.extend(tools::wiki_definitions());
    defs.extend(tools::parity_definitions());
    defs.extend(tools::memory_definitions());
    defs.extend(tools::codegraph_definitions());
    defs.extend(tools::firecrawl_definitions());
    defs.extend(tools::browser_definitions());
    defs.extend(tools::terminal_definitions());
    defs
}

fn compact(def: &Value) -> Value {
    let description = def["description"]
        .as_str()
        .unwrap_or("")
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(220)
        .collect::<String>();
    let arguments = def["inputSchema"]["properties"]
        .as_object()
        .map(|props| props.keys().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    json!({
        "name": def["name"].as_str().unwrap_or(""),
        "description": description,
        "arguments": arguments,
    })
}

pub fn search(query: &str) -> Value {
    let needle = query.trim().to_lowercase();
    let items: Vec<Value> = all_definitions()
        .iter()
        .filter(|def| {
            let name = def["name"].as_str().unwrap_or("").to_lowercase();
            let description = def["description"].as_str().unwrap_or("").to_lowercase();
            needle.is_empty() || name.contains(&needle) || description.contains(&needle)
        })
        .take(30)
        .map(compact)
        .collect();
    json!({ "count": items.len(), "tools": items })
}

pub fn describe(name: &str) -> Value {
    match all_definitions()
        .into_iter()
        .find(|def| def["name"].as_str() == Some(name))
    {
        Some(def) => json!({ "tool": def }),
        None => json!({ "error": "Ferramenta não encontrada. Use tool_search." }),
    }
}

pub fn is_catalog_tool(name: &str) -> bool {
    matches!(name, "tool_search" | "tool_describe" | "tool_call")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_finds_codegraph_and_returns_schema() {
        let found = search("codebase");
        assert!(found["count"].as_u64().unwrap_or(0) >= 4);
        let described = describe("codebase_explore");
        assert!(described["tool"]["inputSchema"]["properties"]["query"].is_object());
        assert!(describe("não-existe")["error"].is_string());
    }
}
