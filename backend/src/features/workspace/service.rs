use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, RwLock};

use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use tokio::process::Command;
use walkdir::WalkDir;

use crate::errors::{AppError, AppResult};
use crate::model::{FileContent, FileEntry, GitChange, Repository, SearchMatch};

const MAX_READ_SIZE: u64 = 5 * 1024 * 1024;

/// A folder is offered as a project when it has a manifest, or when it was
/// already a repository before source control was removed. `.git` is only a
/// folder marker here: nothing reads or runs Git for the workbench anymore.
fn is_project_dir(path: &Path) -> bool {
    [
        ".git",
        "package.json",
        "Cargo.toml",
        "go.mod",
        "pyproject.toml",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "Gemfile",
        "composer.json",
        "CMakeLists.txt",
        "deno.json",
    ]
    .iter()
    .any(|marker| path.join(marker).exists())
}

fn ignored_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | ".next"
            | "dist"
            | "build"
            | ".cache"
            | "vendor"
            | ".gradle"
            | ".idea"
            | ".vscode"
            | "target"
            | "bin"
            | "__pycache__"
            | ".venv"
            | "venv"
            | ".pytest_cache"
            | ".mypy_cache"
            | ".turbo"
            | ".parcel-cache"
            | ".nuxt"
            | ".svelte-kit"
            | "coverage"
            | "Pods"
            | "DerivedData"
            | "_build"
            | "obj"
            | ".terraform"
    )
}

#[derive(Clone)]
pub struct WorkspaceService {
    roots: Arc<RwLock<Vec<PathBuf>>>,
    repos_cache: Arc<RwLock<Option<(std::time::Instant, Vec<Repository>)>>>,
}

impl WorkspaceService {
    pub fn new(roots: Vec<PathBuf>) -> AppResult<Self> {
        let resolved = resolve_roots(&roots)?;
        Ok(Self {
            roots: Arc::new(RwLock::new(resolved)),
            repos_cache: Arc::new(RwLock::new(None)),
        })
    }

    pub fn roots(&self) -> Vec<PathBuf> {
        self.roots
            .read()
            .map(|roots| roots.clone())
            .unwrap_or_default()
    }

    pub fn add_root(&self, root: &Path) -> AppResult<PathBuf> {
        let resolved = resolve_root(root)?;
        let mut roots = self
            .roots
            .write()
            .map_err(|_| crate::errors::internal("root lock"))?;
        if !roots.iter().any(|existing| existing == &resolved) {
            roots.push(resolved.clone());
        }
        if let Ok(mut cache) = self.repos_cache.write() {
            *cache = None;
        }
        Ok(resolved)
    }

    pub fn remove_root(&self, root: &Path) -> AppResult<()> {
        let resolved = resolve_root(root)?;
        let mut roots = self
            .roots
            .write()
            .map_err(|_| crate::errors::internal("root lock"))?;
        if let Some(index) = roots.iter().position(|existing| existing == &resolved) {
            roots.remove(index);
            return Ok(());
        }
        Err(AppError::Forbidden)
    }

    pub fn validate_root(&self, root: &Path) -> AppResult<PathBuf> {
        let resolved = resolve_root(root)?;
        let allowed = self.roots();
        if allowed
            .iter()
            .any(|allowed| resolved == *allowed || resolved.starts_with(allowed))
        {
            return Ok(resolved);
        }
        Err(AppError::Forbidden)
    }

    pub fn list(&self, root: &Path, relative: &str) -> AppResult<Vec<FileEntry>> {
        let dir = resolve_existing(root, relative)?;
        if !dir.is_dir() {
            return Err(crate::errors::bad_request(format!(
                "{relative:?} is not a directory"
            )));
        }
        let mut entries = Vec::new();
        for item in fs::read_dir(&dir)? {
            let Ok(item) = item else { continue };
            let name = item.file_name().to_string_lossy().to_string();
            if ignored_dir(&name) {
                continue;
            }
            let Ok(metadata) = item.metadata() else {
                continue;
            };
            let path = dir.join(&name);
            // A folder the server cannot enter is a deployment permission
            // problem, not a project file; showing it would only offer actions
            // that fail with EACCES.
            if metadata.is_dir() && fs::read_dir(&path).is_err() {
                continue;
            }
            let Ok(relative_path) = path.strip_prefix(root) else {
                continue;
            };
            entries.push(FileEntry {
                name,
                path: relative_path.to_string_lossy().replace('\\', "/"),
                dir: metadata.is_dir(),
                size: metadata.len() as i64,
                mod_time: modified(&metadata),
            });
        }
        entries.sort_by(|a, b| {
            b.dir
                .cmp(&a.dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(entries)
    }

    pub fn read(&self, root: &Path, relative: &str) -> AppResult<FileContent> {
        let path = resolve_existing(root, relative)?;
        let metadata = fs::metadata(&path)?;
        if metadata.is_dir() {
            return Err(crate::errors::bad_request(format!(
                "{relative:?} is a directory"
            )));
        }
        if metadata.len() > MAX_READ_SIZE {
            return Err(AppError::TooLarge);
        }
        let data = fs::read(&path)?;
        if data.iter().take(8192).any(|byte| *byte == 0) {
            return Err(AppError::Binary);
        }
        let relative_path = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let hash = crate::crypto::sha256_hex(&data);
        let content = String::from_utf8(data)
            .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned());
        Ok(FileContent {
            path: relative_path,
            content,
            hash,
            mod_time: modified(&metadata),
            size: metadata.len() as i64,
        })
    }

    pub fn move_path(&self, root: &Path, from: &str, to: &str) -> AppResult<()> {
        let source = resolve_existing(root, from)?;
        let destination = resolve_for_write(root, to)?;
        if source == destination {
            return Ok(());
        }
        if destination.exists() {
            return Err(AppError::Conflict);
        }
        if source.is_dir() && destination.starts_with(&source) {
            return Err(AppError::BadRequest(
                "cannot move a folder into itself".into(),
            ));
        }
        fs::rename(&source, &destination)?;
        Ok(())
    }

    pub fn delete(&self, root: &Path, relative: &str) -> AppResult<()> {
        let path = resolve_for_write(root, relative)?;
        let metadata = fs::symlink_metadata(&path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                AppError::NotFound
            } else {
                AppError::Io(error)
            }
        })?;
        if metadata.is_dir() {
            fs::remove_dir_all(&path)?;
        } else {
            fs::remove_file(&path)?;
        }
        Ok(())
    }

    pub fn write(
        &self,
        root: &Path,
        relative: &str,
        content: &str,
        base_hash: &str,
    ) -> AppResult<FileContent> {
        let path = resolve_for_write(root, relative)?;
        if let Ok(metadata) = fs::metadata(&path) {
            if metadata.is_dir() {
                return Err(crate::errors::bad_request(format!(
                    "{relative:?} is a directory"
                )));
            }
            if !base_hash.is_empty() {
                let mut current = fs::File::open(&path)?;
                let mut digest = Sha256::new();
                std::io::copy(&mut current, &mut digest)?;
                if hex::encode(digest.finalize()) != base_hash {
                    return Err(AppError::FileConflict);
                }
            }
        }
        let parent = path.parent().ok_or(AppError::Forbidden)?;
        let permissions = fs::metadata(&path)
            .map(|metadata| metadata.permissions())
            .or_else(|_| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    Ok::<std::fs::Permissions, std::io::Error>(std::fs::Permissions::from_mode(
                        0o644,
                    ))
                }
                #[cfg(not(unix))]
                {
                    fs::metadata(parent).map(|metadata| metadata.permissions())
                }
            })?;
        let mut temporary = tempfile::Builder::new()
            .prefix(".jeff-")
            .tempfile_in(parent)?;
        temporary.as_file().set_permissions(permissions)?;
        temporary.write_all(content.as_bytes())?;
        temporary.as_file().sync_all()?;
        temporary
            .persist(&path)
            .map_err(|error| AppError::Io(error.error))?;
        self.read(root, relative)
    }

    pub fn create_dir(&self, root: &Path, relative: &str) -> AppResult<()> {
        let path = resolve_for_write(root, relative)?;
        fs::create_dir_all(path)?;
        Ok(())
    }

    pub fn write_bytes(&self, root: &Path, relative: &str, content: &[u8]) -> AppResult<i64> {
        let path = resolve_for_write(root, relative)?;
        let parent = path.parent().ok_or(AppError::Forbidden)?;
        let mut temporary = tempfile::Builder::new()
            .prefix(".jeff-")
            .tempfile_in(parent)?;
        temporary.write_all(content)?;
        temporary.as_file().sync_all()?;
        temporary
            .persist(&path)
            .map_err(|error| AppError::Io(error.error))?;
        Ok(content.len() as i64)
    }

    /// Resolves a file for streaming downloads without loading it into memory.
    pub fn resolve_file(&self, root: &Path, relative: &str) -> AppResult<(PathBuf, u64)> {
        let path = resolve_existing(root, relative)?;
        let metadata = fs::metadata(&path)?;
        if metadata.is_dir() {
            return Err(AppError::BadRequest("path is a directory".into()));
        }
        Ok((path, metadata.len()))
    }

    pub async fn search(
        &self,
        root: &Path,
        query: &str,
        max_results: usize,
    ) -> AppResult<Vec<SearchMatch>> {
        if query.trim().is_empty() {
            return Ok(Vec::new());
        }
        let max_results = if max_results == 0 || max_results > 500 {
            100
        } else {
            max_results
        };
        let root = root.to_path_buf();
        let query = query.to_string();
        tokio::task::spawn_blocking(move || search_blocking(&root, &query, max_results))
            .await
            .map_err(|error| crate::errors::internal(error.to_string()))?
    }

    pub fn files(&self, root: &Path, query: &str, limit: usize) -> AppResult<Vec<String>> {
        let limit = if limit == 0 || limit > 200 { 80 } else { limit };
        let needle = query.trim().to_lowercase();
        let match_all = needle.is_empty()
            || needle == "*"
            || needle == "**"
            || needle == "**/*"
            || needle == ".";
        let mut files = Vec::new();
        for entry in WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| {
                entry.depth() == 0
                    || !entry.file_type().is_dir()
                    || !ignored_dir(&entry.file_name().to_string_lossy())
            })
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let relative = entry
                .path()
                .strip_prefix(root)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .replace('\\', "/");
            if !match_all && !relative.to_lowercase().contains(&needle) {
                continue;
            }
            files.push(relative);
            if files.len() >= limit {
                break;
            }
        }
        files.sort();
        Ok(files)
    }

    /// Creates a new folder under a workspace root, so a project can start
    /// from an empty folder without leaving the app.
    pub async fn create_repo(&self, parent: &str, name: &str) -> AppResult<Repository> {
        let parent = self.validate_root(Path::new(parent))?;
        let name = validate_repo_name(name)?;
        let path = parent.join(&name);
        if path.exists() {
            return Err(AppError::Conflict);
        }
        fs::create_dir(&path)?;
        if let Ok(mut cache) = self.repos_cache.write() {
            *cache = None;
        }
        Ok(Repository {
            relative: name.clone(),
            name,
            path: path.to_string_lossy().to_string(),
            root: parent.to_string_lossy().to_string(),
        })
    }

    pub fn find_repos(&self, query: &str, limit: usize) -> Vec<Repository> {
        let limit = if limit == 0 || limit > 500 {
            200
        } else {
            limit
        };
        let needle = query.trim().to_lowercase();
        let all = self.all_repos();
        all.into_iter()
            .filter(|repo| {
                if needle.is_empty() {
                    return true;
                }
                format!("{} {} {}", repo.name, repo.relative, repo.path)
                    .to_lowercase()
                    .contains(&needle)
            })
            .take(limit)
            .collect()
    }

    /// The workspace tree changes rarely, but walking it takes seconds. Keep
    /// the repo list for a minute so opening the picker is instant after the
    /// first scan.
    fn all_repos(&self) -> Vec<Repository> {
        if let Ok(cache) = self.repos_cache.read() {
            if let Some((at, repos)) = cache.as_ref() {
                if at.elapsed() < std::time::Duration::from_secs(300) {
                    return repos.clone();
                }
            }
        }
        let repos = self.scan_repos();
        if let Ok(mut cache) = self.repos_cache.write() {
            *cache = Some((std::time::Instant::now(), repos.clone()));
        }
        repos
    }

    fn scan_repos(&self) -> Vec<Repository> {
        let mut seen = std::collections::HashSet::new();
        let mut repos = Vec::new();
        for root in self.roots() {
            for entry in WalkDir::new(&root)
                .follow_links(false)
                .max_depth(5)
                .into_iter()
                .filter_entry(|entry| {
                    entry.depth() == 0
                        || !entry.file_type().is_dir()
                        || !ignored_dir(&entry.file_name().to_string_lossy())
                })
                .filter_map(Result::ok)
            {
                if !entry.file_type().is_dir() || entry.path() == root {
                    continue;
                }
                if !is_project_dir(entry.path()) {
                    continue;
                }
                let path = entry.path().to_path_buf();
                if !seen.insert(path.clone()) {
                    continue;
                }
                let relative = path
                    .strip_prefix(&root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                let name = path
                    .file_name()
                    .map(|value| value.to_string_lossy().to_string())
                    .unwrap_or_else(|| relative.clone());
                repos.push(Repository {
                    name,
                    path: path.to_string_lossy().to_string(),
                    root: root.to_string_lossy().to_string(),
                    relative,
                });
            }
        }
        // A repository owns everything below it. A package.json inside a repo
        // (workspace packages, examples, fixtures) is part of that repo, not a
        // separate repository the picker should offer.
        repos.sort_by_key(|repo| Path::new(&repo.path).components().count());
        let mut kept: Vec<Repository> = Vec::new();
        for repo in repos {
            if kept
                .iter()
                .any(|parent| Path::new(&repo.path).starts_with(&parent.path))
            {
                continue;
            }
            kept.push(repo);
        }
        kept.sort_by(|a, b| a.relative.cmp(&b.relative));
        kept
    }

    /// The branch the repo is on and the local branches the select can offer.
    pub async fn git_branches(&self, root: &Path) -> AppResult<(String, Vec<String>)> {
        let current = git_current_branch(root).await;
        let raw = git_output(
            root,
            &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        )
        .await
        .unwrap_or_default();
        let mut branches = raw
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect::<Vec<_>>();
        if !current.is_empty() && !branches.iter().any(|name| name == &current) {
            branches.push(current.clone());
        }
        branches.sort();
        branches.dedup();
        Ok((current, branches))
    }

    /// Creates and checks out a branch in the repo itself. This never creates
    /// a worktree: agents must work in the channel's repo, not a sibling folder.
    pub async fn git_create_branch(&self, root: &Path, name: &str) -> AppResult<String> {
        git_validate_branch(root, name).await?;
        git_run(root, &["checkout", "-b", name.trim()]).await?;
        Ok(git_current_branch(root).await)
    }

    pub async fn git_switch_branch(&self, root: &Path, name: &str) -> AppResult<String> {
        git_validate_branch(root, name).await?;
        git_run(root, &["checkout", name.trim()]).await?;
        Ok(git_current_branch(root).await)
    }

    /// Read-only diff data: working tree (staged included) against HEAD. No
    /// staging, committing or branch operations are exposed through the app.
    pub async fn git_changes(&self, root: &Path) -> Vec<GitChange> {
        let status = git_output(
            root,
            &["status", "--porcelain=v1", "--untracked-files=normal"],
        )
        .await
        .unwrap_or_default();
        let mut changes = Vec::new();
        for line in status.lines().take(200) {
            if line.len() < 3 {
                continue;
            }
            let code = line[..2].trim().to_string();
            let mut path = line[2..].trim().to_string();
            if let Some((_, target)) = path.rsplit_once(" -> ") {
                path = target.to_string();
            }
            if path.ends_with('/') {
                continue;
            }
            let original = git_show(root, &format!("HEAD:{path}")).await;
            let modified = fs::read_to_string(root.join(&path)).unwrap_or_default();
            if original == modified || original.len() > 512 * 1024 || modified.len() > 512 * 1024 {
                continue;
            }
            changes.push(GitChange {
                path,
                status: code,
                original,
                modified,
            });
        }
        changes
    }
}

fn resolve_roots(roots: &[PathBuf]) -> AppResult<Vec<PathBuf>> {
    roots.iter().map(|root| resolve_root(root)).collect()
}

fn resolve_root(root: &Path) -> AppResult<PathBuf> {
    let absolute = if root.is_absolute() {
        root.to_path_buf()
    } else {
        std::env::current_dir()?.join(root)
    };
    let real = absolute.canonicalize()?;
    if !real.is_dir() {
        return Err(crate::errors::bad_request(format!(
            "workspace root {} is not a directory",
            root.display()
        )));
    }
    Ok(real)
}

fn safe_relative(relative: &str) -> AppResult<PathBuf> {
    let path = Path::new(relative);
    if path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir | Component::Prefix(_)))
    {
        return Err(AppError::Forbidden);
    }
    let mut clean = PathBuf::new();
    for component in path.components() {
        if let Component::Normal(value) = component {
            clean.push(value);
        }
    }
    Ok(clean)
}

fn resolve_existing(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let root = root.canonicalize()?;
    let relative = safe_relative(relative)?;
    let path = root.join(relative);
    let real = path.canonicalize().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound
        } else {
            AppError::Io(error)
        }
    })?;
    if real != root && !real.starts_with(&root) {
        return Err(AppError::Forbidden);
    }
    Ok(real)
}

fn resolve_for_write(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let root = root.canonicalize()?;
    let relative = safe_relative(relative)?;
    if relative.as_os_str().is_empty() {
        return Err(AppError::Forbidden);
    }
    let path = root.join(relative);
    let parent = path.parent().ok_or(AppError::Forbidden)?;
    // Uploads regularly target nested folders that do not exist yet. Create
    // them (after `safe_relative` removed any traversal) before the temporary
    // file is opened in `write_bytes`; otherwise the OS answers ENOENT.
    fs::create_dir_all(parent)?;
    let real_parent = parent.canonicalize()?;
    if real_parent != root && !real_parent.starts_with(&root) {
        return Err(AppError::Forbidden);
    }
    Ok(path)
}

fn modified(metadata: &fs::Metadata) -> String {
    metadata
        .modified()
        .ok()
        .map(DateTime::<Utc>::from)
        .map(|time| time.to_rfc3339())
        .unwrap_or_default()
}

fn search_blocking(root: &Path, query: &str, max_results: usize) -> AppResult<Vec<SearchMatch>> {
    if let Ok(mut child) = std::process::Command::new("rg")
        .args([
            "-n",
            "--no-heading",
            "--color",
            "never",
            "--hidden",
            "--glob",
            "!.git/**",
            "--glob",
            "!**/.git/**",
            "--glob",
            "!node_modules/**",
            "--glob",
            "!**/node_modules/**",
            "--glob",
            "!dist/**",
            "--glob",
            "!**/dist/**",
            "--glob",
            "!build/**",
            "--glob",
            "!**/build/**",
            "--glob",
            "!target/**",
            "--glob",
            "!**/target/**",
            "--max-count",
            "20",
            "--",
            query,
        ])
        .current_dir(root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        let mut matches = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            let mut reader = BufReader::new(stdout);
            let mut bytes = Vec::new();
            while matches.len() < max_results {
                bytes.clear();
                match reader.read_until(b'\n', &mut bytes) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let line = String::from_utf8_lossy(&bytes);
                let mut parts = line.splitn(3, ':');
                let Some(path) = parts.next() else { continue };
                let Some(line_no) = parts.next() else {
                    continue;
                };
                let Some(preview) = parts.next() else {
                    continue;
                };
                matches.push(SearchMatch {
                    path: path.replace('\\', "/"),
                    line: line_no.parse().unwrap_or(0),
                    column: 0,
                    preview: preview.trim().to_string(),
                });
            }
        }
        if matches.len() == max_results {
            let _ = child.kill();
        }
        let status = child.wait()?;
        if matches.len() == max_results || status.success() {
            return Ok(matches);
        }
    }
    let needle = query.to_lowercase();
    let mut matches = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || !entry.file_type().is_dir()
                || !ignored_dir(&entry.file_name().to_string_lossy())
        })
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() > 1024 * 1024 {
            continue;
        }
        let Ok(content) = fs::read_to_string(entry.path()) else {
            continue;
        };
        for (index, line) in content.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                let relative = entry
                    .path()
                    .strip_prefix(root)
                    .unwrap_or(entry.path())
                    .to_string_lossy()
                    .replace('\\', "/");
                matches.push(SearchMatch {
                    path: relative,
                    line: index + 1,
                    column: 0,
                    preview: line.trim().to_string(),
                });
                if matches.len() >= max_results {
                    return Ok(matches);
                }
            }
        }
    }
    Ok(matches)
}

/// A new repository is one folder directly under a workspace root: a single
/// path segment, never a dotted name (`.git`, `..`) and no separators.
fn validate_repo_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(crate::errors::bad_request("informe um nome para a pasta"));
    }
    let clean =
        safe_relative(name).map_err(|_| crate::errors::bad_request("nome de pasta inválido"))?;
    let mut components = clean.components();
    let (Some(Component::Normal(value)), None) = (components.next(), components.next()) else {
        return Err(crate::errors::bad_request(
            "o nome deve ser uma única pasta, sem barras",
        ));
    };
    let value = value.to_string_lossy().to_string();
    if value.starts_with('.') || value.chars().any(char::is_control) {
        return Err(crate::errors::bad_request("nome de pasta inválido"));
    }
    if value.len() > 64 {
        return Err(crate::errors::bad_request("o nome da pasta é longo demais"));
    }
    Ok(value)
}

async fn git_current_branch(root: &Path) -> String {
    git_output(root, &["branch", "--show-current"])
        .await
        .unwrap_or_default()
        .trim()
        .to_string()
}

async fn git_validate_branch(root: &Path, name: &str) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() || name.len() > 200 || name.starts_with('-') || name.contains('\0') {
        return Err(crate::errors::bad_request("Nome de branch inválido."));
    }
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["check-ref-format", "--branch", name])
        .output()
        .await?;
    if !output.status.success() {
        return Err(crate::errors::bad_request("Nome de branch inválido."));
    }
    Ok(())
}

async fn git_run(root: &Path, args: &[&str]) -> AppResult<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(crate::errors::bad_request(if stderr.is_empty() {
            "O git não conseguiu concluir a operação.".to_string()
        } else {
            format!("Git: {stderr}")
        }));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

async fn git_output(root: &Path, args: &[&str]) -> AppResult<String> {
    let mut command = Command::new("git");
    command.arg("-C").arg(root).args(args);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output = command.output().await?;
    if !output.status.success() {
        return Ok(String::new());
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

async fn git_show(root: &Path, spec: &str) -> String {
    git_output(root, &["show", spec]).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_files_treats_glob_star_as_match_all() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "x").unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/b.ts"), "y").unwrap();
        let service = WorkspaceService::new(vec![dir.path().to_path_buf()]).unwrap();
        let files = service.files(dir.path(), "*", 100).unwrap();
        assert!(files.contains(&"a.txt".to_string()));
        assert!(files.contains(&"src/b.ts".to_string()));
    }

    #[tokio::test]
    async fn create_repo_makes_a_folder_under_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let service = WorkspaceService::new(vec![dir.path().to_path_buf()]).unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let repo = service
            .create_repo(&root, "  novo-projeto  ")
            .await
            .unwrap();
        assert_eq!(repo.name, "novo-projeto");
        assert_eq!(repo.relative, "novo-projeto");
        assert!(dir.path().join("novo-projeto").is_dir());
        assert!(!dir.path().join("novo-projeto/.git").exists());
        // The same name cannot be created twice.
        assert!(matches!(
            service.create_repo(&root, "novo-projeto").await,
            Err(AppError::Conflict)
        ));
    }

    #[tokio::test]
    async fn create_repo_rejects_names_that_are_not_one_folder() {
        let dir = tempfile::tempdir().unwrap();
        let service = WorkspaceService::new(vec![dir.path().to_path_buf()]).unwrap();
        let root = dir.path().to_string_lossy().to_string();
        for name in ["", "  ", ".", "..", ".git", "a/b", "../fora", "/abs"] {
            assert!(
                service.create_repo(&root, name).await.is_err(),
                "{name:?} should be rejected"
            );
        }
        assert!(!dir.path().join("fora").exists());
    }

    #[test]
    fn write_bytes_creates_missing_parent_directories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let service = WorkspaceService::new(vec![root.to_path_buf()]).unwrap();
        let size = service
            .write_bytes(root, "jeff-generated/chat-1.png", b"imagem")
            .unwrap();
        assert_eq!(size, 6);
        assert_eq!(
            std::fs::read(root.join("jeff-generated/chat-1.png")).unwrap(),
            b"imagem"
        );
    }

    #[test]
    fn write_bytes_still_rejects_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let service = WorkspaceService::new(vec![root.to_path_buf()]).unwrap();
        assert!(service.write_bytes(root, "../fora.txt", b"x").is_err());
    }

    #[test]
    fn scan_repos_keeps_only_the_outer_repository() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("pessoal/toph/src")).unwrap();
        std::fs::write(root.join("pessoal/toph/package.json"), "{}").unwrap();
        // A workspace package inside the repo must not become a second repo.
        std::fs::create_dir_all(root.join("pessoal/toph/packages/ui")).unwrap();
        std::fs::write(root.join("pessoal/toph/packages/ui/package.json"), "{}").unwrap();
        std::fs::create_dir_all(root.join("pessoal/sem-manifesto/src")).unwrap();
        std::fs::write(root.join("pessoal/sem-manifesto/src/a.ts"), "").unwrap();
        let service = WorkspaceService::new(vec![root.to_path_buf()]).unwrap();
        let paths: Vec<String> = service
            .find_repos("", 500)
            .into_iter()
            .map(|repo| repo.relative)
            .collect();
        assert!(paths.contains(&"pessoal/toph".to_string()), "{paths:?}");
        assert!(
            !paths.contains(&"pessoal/toph/packages/ui".to_string()),
            "{paths:?}"
        );
        assert!(
            !paths.iter().any(|path| path.ends_with("/src")),
            "{paths:?}"
        );
        assert!(
            !paths.contains(&"pessoal/sem-manifesto".to_string()),
            "{paths:?}"
        );
    }

    #[tokio::test]
    async fn git_changes_compares_the_working_tree_with_head() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .status()
                .unwrap()
                .success());
        };
        git(&["init", "-q"]);
        std::fs::write(root.join("a.txt"), "old").unwrap();
        git(&["add", "--", "a.txt"]);
        git(&[
            "-c",
            "user.email=jeff@example.com",
            "-c",
            "user.name=Jeff",
            "commit",
            "-q",
            "-m",
            "init",
        ]);
        std::fs::write(root.join("a.txt"), "new").unwrap();
        let service = WorkspaceService::new(vec![root.to_path_buf()]).unwrap();
        let changes = service.git_changes(root).await;
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].path, "a.txt");
        assert_eq!(changes[0].original, "old");
        assert_eq!(changes[0].modified, "new");
    }

    #[tokio::test]
    async fn git_branches_create_and_switch_in_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .status()
                .unwrap()
                .success());
        };
        git(&["init", "-q"]);
        std::fs::write(root.join("a.txt"), "x").unwrap();
        git(&["add", "--", "a.txt"]);
        git(&[
            "-c",
            "user.email=jeff@example.com",
            "-c",
            "user.name=Jeff",
            "commit",
            "-q",
            "-m",
            "init",
        ]);
        let service = WorkspaceService::new(vec![root.to_path_buf()]).unwrap();
        let (initial, _) = service.git_branches(root).await.unwrap();
        assert!(!initial.is_empty());
        assert_eq!(
            service.git_create_branch(root, "feat/test").await.unwrap(),
            "feat/test"
        );
        let (current, branches) = service.git_branches(root).await.unwrap();
        assert_eq!(current, "feat/test");
        assert!(
            branches.iter().any(|name| name == "feat/test"),
            "{branches:?}"
        );
        assert!(service.git_create_branch(root, "feat/test").await.is_err());
        assert!(service.git_create_branch(root, "-invalida").await.is_err());
        assert_eq!(
            service.git_switch_branch(root, &initial).await.unwrap(),
            initial
        );
    }
}
