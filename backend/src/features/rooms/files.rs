use serde_json::Value;

/// The file paths touched by a write/edit/delete tool call. Native harnesses
/// name the field differently (`filePath`, `path`) and apply patches carry the
/// path in the patch text; collect both shapes so the channel can list what it
/// generated without knowing which Jeff did it.
pub fn paths_from_tool(name: &str, input: &Value) -> Vec<String> {
    let file_tool = matches!(
        name,
        "write"
            | "write_file"
            | "edit"
            | "edit_file"
            | "delete"
            | "delete_file"
            | "create"
            | "create_file"
            | "apply_patch"
            | "patch"
            | "multiedit"
    );
    if !file_tool {
        return Vec::new();
    }
    let mut paths = Vec::new();
    for key in ["path", "filePath", "file_path", "filename", "file"] {
        if let Some(path) = input.get(key).and_then(Value::as_str) {
            let path = path.trim();
            if !path.is_empty() {
                paths.push(path.to_string());
            }
        }
    }
    for key in ["patch", "input", "diff"] {
        if let Some(text) = input.get(key).and_then(Value::as_str) {
            for line in text.lines() {
                for prefix in [
                    "*** Update File: ",
                    "*** Add File: ",
                    "*** Delete File: ",
                    "*** Move to: ",
                ] {
                    if let Some(path) = line.strip_prefix(prefix) {
                        let path = path.trim();
                        if !path.is_empty() {
                            paths.push(path.to_string());
                        }
                    }
                }
            }
        }
    }
    paths.sort();
    paths.dedup();
    paths
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_common_path_keys() {
        assert_eq!(
            paths_from_tool("write", &json!({ "filePath": "src/main.rs" })),
            vec!["src/main.rs"]
        );
        assert_eq!(
            paths_from_tool("edit_file", &json!({ "path": "web/app.tsx" })),
            vec!["web/app.tsx"]
        );
    }

    #[test]
    fn reads_apply_patch_headers() {
        let patch = "*** Begin Patch\n*** Update File: src/lib.rs\n*** Add File: docs/new.md\n*** End Patch";
        assert_eq!(
            paths_from_tool("apply_patch", &json!({ "patch": patch })),
            vec!["docs/new.md", "src/lib.rs"]
        );
    }

    #[test]
    fn ignores_tools_that_do_not_write_files() {
        assert!(paths_from_tool("bash", &json!({ "command": "ls" })).is_empty());
    }
}
