use super::*;
use sqlx::Row;
use std::collections::BTreeSet;
use std::path::{Path as StdPath, PathBuf};

fn parse_json(value: &str) -> Value {
    serde_json::from_str(value).unwrap_or(Value::Null)
}

fn push_agent_path(
    raw: &str,
    project_root: &str,
    drive_root: &StdPath,
    paths: &mut BTreeSet<String>,
) {
    let raw = raw.trim();
    if raw.is_empty() || raw.starts_with('/') {
        return;
    }
    let mut relative = PathBuf::new();
    let mut depth = 0usize;
    for part in raw.replace('\\', "/").split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if depth == 0 {
                return;
            }
            relative.pop();
            depth -= 1;
            continue;
        }
        relative.push(part);
        depth += 1;
    }
    if relative.as_os_str().is_empty() {
        return;
    }
    let absolute = PathBuf::from(project_root).join(&relative);
    let absolute = std::fs::canonicalize(&absolute).unwrap_or(absolute);
    let root = std::fs::canonicalize(drive_root).unwrap_or_else(|_| drive_root.to_path_buf());
    if let Ok(relative) = absolute.strip_prefix(&root) {
        let text = relative.to_string_lossy().replace('\\', "/");
        if !text.is_empty() {
            paths.insert(text);
        }
    }
}

fn collect_output_paths(value: &Value, add: &mut impl FnMut(&str)) {
    match value {
        Value::String(text) => {
            if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                collect_output_paths(&parsed, add);
            } else if !text.trim().is_empty() {
                add(text);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_output_paths(item, add);
            }
        }
        Value::Object(map) => {
            if let Some(path) = map.get("path").and_then(Value::as_str) {
                add(path);
            }
            for key in ["files", "results", "matches", "items", "data"] {
                if let Some(value) = map.get(key) {
                    collect_output_paths(value, add);
                }
            }
        }
        _ => {}
    }
}

fn collect_agent_paths(
    name: &str,
    input: &Value,
    output: Option<&Value>,
    project_root: &str,
    drive_root: &StdPath,
    paths: &mut BTreeSet<String>,
) {
    let mut add = |path: &str| push_agent_path(path, project_root, drive_root, paths);
    match name {
        "read_file" | "read" | "edit_file" | "edit" | "write_file" | "write" | "delete_file"
        | "delete" => {
            if let Some(path) = input
                .get("path")
                .or_else(|| input.get("filePath"))
                .and_then(Value::as_str)
            {
                add(path);
            }
        }
        "list_files" | "list" | "search" | "grep" | "glob" => {
            if let Some(output) = output {
                collect_output_paths(output, &mut add);
            }
        }
        _ => {}
    }
}

/// Files the Jeffs created or touched, relative to the Drive root. It reads
/// both the gateway tool table and the native harness transcripts, so old and
/// new harnesses feed the same filter.
pub(super) async fn agent_files(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let drive_root = state
        .store
        .workspace_project()
        .await
        .map(|project| PathBuf::from(project.root))
        .unwrap_or_default();
    if drive_root.as_os_str().is_empty() {
        return Ok(Json(json!({ "paths": [] })));
    }

    let mut paths = BTreeSet::new();
    let calls = sqlx::query(
        "SELECT t.name, t.arguments, t.result, p.root AS project_root \
         FROM agent_tool_calls t \
         JOIN agent_runs r ON r.id = t.run_id \
         JOIN projects p ON p.id = r.project_id \
         WHERE r.user_id = $1 AND t.state = 'completed'",
    )
    .bind(auth.user.id)
    .fetch_all(state.store.pool())
    .await?;
    for row in calls {
        let name: String = row.try_get("name")?;
        let arguments: String = row.try_get("arguments")?;
        let result: Option<String> = row.try_get("result").ok().flatten();
        let project_root: String = row.try_get("project_root")?;
        let input = parse_json(&arguments);
        let output = result.as_deref().map(parse_json);
        collect_agent_paths(
            &name,
            &input,
            output.as_ref(),
            &project_root,
            &drive_root,
            &mut paths,
        );
    }

    let messages = sqlx::query(
        "SELECT m.display, p.root AS project_root \
         FROM agent_messages m \
         JOIN agent_runs r ON r.id = m.run_id \
         JOIN projects p ON p.id = r.project_id \
         WHERE r.user_id = $1 AND m.role = 'tool'",
    )
    .bind(auth.user.id)
    .fetch_all(state.store.pool())
    .await?;
    for row in messages {
        let display: String = row.try_get("display")?;
        let project_root: String = row.try_get("project_root")?;
        let display = parse_json(&display);
        let name = display
            .get("title")
            .or_else(|| display.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let detail = display
            .get("detail")
            .and_then(Value::as_str)
            .map(parse_json)
            .unwrap_or(Value::Null);
        if !detail.is_null() {
            collect_agent_paths(
                name,
                detail.get("input").unwrap_or(&Value::Null),
                detail.get("output"),
                &project_root,
                &drive_root,
                &mut paths,
            );
        }
    }

    Ok(Json(json!({
        "paths": paths.into_iter().collect::<Vec<_>>(),
    })))
}

pub(super) async fn tree(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Vec<crate::model::FileEntry>>> {
    let project = state.store.project(&project_id).await?;
    Ok(Json(state.workspace.list(
        FsPath::new(&project.root),
        query.get("path").map(String::as_str).unwrap_or(""),
    )?))
}

pub(super) async fn files(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    let files = state.workspace.files(
        FsPath::new(&project.root),
        query.get("q").map(String::as_str).unwrap_or(""),
        80,
    )?;
    Ok(Json(json!({ "files": files })))
}

pub(super) async fn read_file(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<crate::model::FileContent>> {
    let project = state.store.project(&project_id).await?;
    Ok(Json(state.workspace.read(
        FsPath::new(&project.root),
        query.get("path").map(String::as_str).unwrap_or(""),
    )?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WriteFileRequest {
    path: String,
    content: String,
    base_hash: String,
}

pub(super) async fn write_file(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<WriteFileRequest>,
) -> AppResult<Json<crate::model::FileContent>> {
    let project = state.store.project(&project_id).await?;
    let file = state.workspace.write(
        FsPath::new(&project.root),
        &input.path,
        &input.content,
        &input.base_hash,
    )?;
    state.events.publish(&project_id, "files", Some(input.path));
    Ok(Json(file))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NewPathRequest {
    path: String,
}

pub(super) async fn make_dir(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<NewPathRequest>,
) -> AppResult<Response> {
    let project = state.store.project(&project_id).await?;
    state
        .workspace
        .create_dir(FsPath::new(&project.root), &input.path)?;
    state.events.publish(&project_id, "files", Some(input.path));
    Ok((StatusCode::CREATED, Json(json!({ "ok": true }))).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UploadFileRequest {
    path: String,
    data: String,
}

pub(super) async fn upload_file(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<UploadFileRequest>,
) -> AppResult<Response> {
    let project = state.store.project(&project_id).await?;
    let data = base64::engine::general_purpose::STANDARD
        .decode(input.data.as_bytes())
        .map_err(|_| AppError::BadRequest("invalid base64 file".into()))?;
    if data.len() > 32 * 1024 * 1024 {
        return Err(AppError::TooLarge);
    }
    let size = state
        .workspace
        .write_bytes(FsPath::new(&project.root), &input.path, &data)?;
    state.events.publish(&project_id, "files", Some(input.path));
    Ok((
        StatusCode::CREATED,
        Json(json!({ "ok": true, "size": size })),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MovePathRequest {
    from: String,
    to: String,
}

pub(super) async fn move_path(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<MovePathRequest>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    state
        .workspace
        .move_path(FsPath::new(&project.root), &input.from, &input.to)?;
    state.events.publish(&project_id, "files", Some(input.to));
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn delete_path(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    let path = query.get("path").map(String::as_str).unwrap_or("");
    state.workspace.delete(FsPath::new(&project.root), path)?;
    state
        .events
        .publish(&project_id, "files", Some(path.to_string()));
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn raw_file(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Response> {
    let project = state.store.project(&project_id).await?;
    let path = query.get("path").map(String::as_str).unwrap_or("");
    let (path, size) = state
        .workspace
        .resolve_file(FsPath::new(&project.root), path)?;
    let file = tokio::fs::File::open(&path).await?;
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download")
        .replace(['"', '\r', '\n'], "_");
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CONTENT_LENGTH, size)
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}\""),
        )
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(file)))
        .map_err(|error| AppError::Internal(error.into()))?)
}

#[derive(Deserialize)]
pub(super) struct SearchRequest {
    query: String,
    limit: Option<usize>,
}

pub(super) async fn search(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<SearchRequest>,
) -> AppResult<Json<Vec<crate::model::SearchMatch>>> {
    let project = state.store.project(&project_id).await?;
    Ok(Json(
        state
            .workspace
            .search(
                FsPath::new(&project.root),
                &input.query,
                input.limit.unwrap_or(100),
            )
            .await?,
    ))
}

pub(super) async fn git_changes(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    let changes = state
        .workspace
        .git_changes(FsPath::new(&project.root))
        .await;
    Ok(Json(json!({ "changes": changes })))
}

pub(super) async fn list_repos(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let workspace = state.workspace.clone();
    let search = query.get("q").cloned().unwrap_or_default();
    // Walking the workspace is synchronous; keep it off the async runtime so a
    // large repository tree cannot stall the rest of the API.
    let repos = tokio::task::spawn_blocking(move || workspace.find_repos(&search, 500))
        .await
        .map_err(|error| crate::errors::internal(error.to_string()))?;
    Ok(Json(json!({ "repos": repos })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CreateRepoRequest {
    /// Workspace root that receives the new folder.
    parent: String,
    /// Folder name, a single path segment.
    name: String,
}

pub(super) async fn create_repo(
    State(state): State<Arc<AppState>>,
    Json(input): Json<CreateRepoRequest>,
) -> AppResult<Response> {
    let repo = state
        .workspace
        .create_repo(&input.parent, &input.name)
        .await?;
    Ok((StatusCode::CREATED, Json(repo)).into_response())
}

pub(super) async fn list_workspace_roots(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(
        json!({ "roots": state.workspace.roots().iter().map(|path| path.to_string_lossy().to_string()).collect::<Vec<_>>() }),
    )
}

#[derive(Deserialize)]
pub(super) struct WorkspaceRootRequest {
    path: String,
}

pub(super) async fn add_workspace_root(
    State(state): State<Arc<AppState>>,
    Json(input): Json<WorkspaceRootRequest>,
) -> AppResult<Json<Value>> {
    state
        .workspace
        .add_root(PathBuf::from(&input.path).as_path())?;
    persist_workspace_roots(&state).await?;
    Ok(list_workspace_roots(State(state)).await)
}

pub(super) async fn remove_workspace_root(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let path = query
        .get("path")
        .filter(|value| !value.is_empty())
        .ok_or_else(|| AppError::BadRequest("path is required".into()))?;
    state.workspace.remove_root(PathBuf::from(path).as_path())?;
    persist_workspace_roots(&state).await?;
    Ok(list_workspace_roots(State(state)).await)
}

pub(super) async fn persist_workspace_roots(state: &AppState) -> AppResult<()> {
    let roots: Vec<String> = state
        .workspace
        .roots()
        .iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect();
    state
        .store
        .set_setting("workspace_roots", &serde_json::to_string(&roots)?)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_paths_are_relative_to_the_drive_root() {
        let dir = tempfile::tempdir().unwrap();
        let drive = dir.path().join("repos");
        let project = drive.join("pessoal").join("toph");
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::write(project.join("src/main.rs"), "fn main() {}").unwrap();
        let mut paths = BTreeSet::new();

        push_agent_path("src/main.rs", project.to_str().unwrap(), &drive, &mut paths);
        push_agent_path(
            "src/../README.md",
            project.to_str().unwrap(),
            &drive,
            &mut paths,
        );
        push_agent_path(
            "../outside.rs",
            project.to_str().unwrap(),
            &drive,
            &mut paths,
        );

        assert_eq!(
            paths.into_iter().collect::<Vec<_>>(),
            vec![
                "pessoal/toph/README.md".to_string(),
                "pessoal/toph/src/main.rs".to_string()
            ]
        );
    }

    #[test]
    fn tool_outputs_supply_searched_and_listed_files() {
        let mut paths = Vec::new();
        collect_output_paths(
            &json!([{"path": "src/a.rs"}, {"path": "src/b.rs"}]),
            &mut |path| paths.push(path.to_string()),
        );
        collect_output_paths(&json!({"files": ["src/c.rs"]}), &mut |path| {
            paths.push(path.to_string())
        });
        assert_eq!(paths, vec!["src/a.rs", "src/b.rs", "src/c.rs"]);
    }
}

#[derive(Deserialize)]
pub(super) struct WikiPageInput {
    title: String,
    body: String,
}

#[derive(Deserialize)]
pub(super) struct WikiFactInput {
    text: String,
}

#[derive(Deserialize)]
pub(super) struct WikiImportInput {
    query: String,
}

pub(super) async fn wiki_pages(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(project_id): Path<String>,
) -> AppResult<Json<Value>> {
    let pages = crate::features::workspace::wiki::list_pages(&state.store, &project_id).await?;
    let _ = auth;
    Ok(Json(json!({ "pages": pages.iter().map(|p| json!({
        "slug": p.slug, "title": p.title, "body": p.body, "source": p.source,
        "sourceUrl": p.source_url, "updatedAt": p.updated_at, "updatedBy": p.updated_by,
    })).collect::<Vec<_>>() })))
}

pub(super) async fn wiki_read_page(
    State(state): State<Arc<AppState>>,
    Path((project_id, slug)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let page =
        crate::features::workspace::wiki::read_page(&state.store, &project_id, &slug).await?;
    Ok(Json(match page {
        Some(p) => {
            json!({"slug": p.slug, "title": p.title, "body": p.body, "source": p.source, "sourceUrl": p.source_url})
        }
        None => json!({ "page": null }),
    }))
}

pub(super) async fn wiki_save_page(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path((project_id, slug)): Path<(String, String)>,
    Json(input): Json<WikiPageInput>,
) -> AppResult<Json<Value>> {
    let page = crate::features::workspace::wiki::write_page(
        &state.store,
        &project_id,
        &input.title,
        &input.body,
        "user",
        "",
        &format!("user:{}", auth.user.id),
    )
    .await?;
    let _ = slug;
    Ok(Json(json!({"slug": page.slug})))
}

pub(super) async fn wiki_delete_page(
    State(state): State<Arc<AppState>>,
    Path((project_id, slug)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    crate::features::workspace::wiki::delete_page(&state.store, &project_id, &slug).await?;
    Ok(Json(json!({"ok": true})))
}

pub(super) async fn wiki_facts(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
) -> AppResult<Json<Value>> {
    Ok(Json(
        json!({ "facts": crate::features::workspace::wiki::list_facts(&state.store, &project_id).await? }),
    ))
}

pub(super) async fn wiki_add_fact(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<WikiFactInput>,
) -> AppResult<Json<Value>> {
    let id =
        crate::features::workspace::wiki::add_fact(&state.store, &project_id, &input.text, "user")
            .await?;
    Ok(Json(json!({"id": id})))
}

pub(super) async fn wiki_delete_fact(
    State(state): State<Arc<AppState>>,
    Path((project_id, id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    crate::features::workspace::wiki::delete_fact(&state.store, &project_id, &id).await?;
    Ok(Json(json!({"ok": true})))
}

pub(super) async fn wiki_import_url(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<WikiImportInput>,
) -> AppResult<Json<Value>> {
    let result = crate::features::integrations::firecrawl::scrape(
        &reqwest::Client::new(),
        &state.store,
        &input.query,
    )
    .await?;
    let body = result["markdown"].as_str().unwrap_or("");
    let title = result["title"].as_str().unwrap_or("");
    let page = crate::features::workspace::wiki::write_page(
        &state.store,
        &project_id,
        if title.is_empty() {
            &input.query
        } else {
            title
        },
        body,
        "firecrawl",
        &input.query,
        "user",
    )
    .await?;
    Ok(Json(json!({"slug": page.slug})))
}

pub(super) async fn wiki_import_codegraph(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<WikiImportInput>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    let root = std::path::Path::new(&project.root);
    let result =
        crate::features::agents::tools::codegraph_run(root, &["explore", &input.query]).await?;
    let page = crate::features::workspace::wiki::write_page(
        &state.store,
        &project_id,
        &input.query,
        result["output"].as_str().unwrap_or(""),
        "codegraph",
        "",
        "user",
    )
    .await?;
    Ok(Json(json!({"slug": page.slug})))
}

#[derive(Deserialize)]
pub(super) struct WikiRestoreInput {
    revision_id: String,
}

pub(super) async fn wiki_revisions(
    State(state): State<Arc<AppState>>,
    Path((project_id, slug)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let revisions =
        crate::features::workspace::wiki::revisions(&state.store, &project_id, &slug).await?;
    Ok(Json(json!({ "revisions": revisions })))
}

pub(super) async fn wiki_restore_revision(
    State(state): State<Arc<AppState>>,
    Path((project_id, slug)): Path<(String, String)>,
    Json(input): Json<WikiRestoreInput>,
) -> AppResult<Json<Value>> {
    let page = crate::features::workspace::wiki::restore_revision(
        &state.store,
        &project_id,
        &slug,
        &input.revision_id,
    )
    .await?;
    Ok(Json(json!({ "slug": page.slug })))
}
