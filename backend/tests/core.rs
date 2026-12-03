use std::path::Path;

use jeff_server::auth::{hash_password, verify_password, AuthManager};
use jeff_server::crypto::sha256_hex;
use jeff_server::store::Store;
use jeff_server::workspace::WorkspaceService;

#[test]
fn passwords_use_argon2_and_verify() {
    let hash = hash_password("correct horse battery staple").unwrap();
    assert!(hash.starts_with("$argon2id$"));
    assert!(verify_password(&hash, "correct horse battery staple"));
    assert!(!verify_password(&hash, "wrong"));
}

#[tokio::test]
async fn registration_creates_the_admin_and_authenticates_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
    let auth = AuthManager::new(store.clone(), false);
    let login = auth
        .register_by_email("admin@example.com", "Admin", "secret123", "web")
        .await
        .unwrap();
    assert!(login.user.is_admin());
    assert_eq!(login.user.display_name, "Admin");

    let (session, user) = auth.authenticate(&login.token).await.unwrap();
    assert_eq!(session.id, login.session.id);
    assert_eq!(user.username, "admin@example.com");

    assert!(auth
        .login_with_email("admin@example.com", "wrong", "web")
        .await
        .is_err());
    let again = auth
        .login_with_email("ADMIN@example.com", "secret123", "web")
        .await
        .unwrap();
    assert_eq!(again.user.id, login.user.id);

    auth.logout(&session.id).await.unwrap();
    assert!(auth.authenticate(&login.token).await.is_err());
}

#[tokio::test]
async fn email_login_never_creates_an_account() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
    let auth = AuthManager::new(store.clone(), false);
    assert!(auth
        .login_with_email("missing@example.com", "secret123", "web")
        .await
        .is_err());
    assert_eq!(store.user_count().await.unwrap(), 0);
}

#[tokio::test]
async fn legacy_installer_admin_is_removed_before_the_first_account() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
    store
        .create_user(
            "admin",
            &hash_password("printed").unwrap(),
            "admin",
            "Admin",
        )
        .await
        .unwrap();
    store.remove_legacy_admin().await.unwrap();
    assert_eq!(store.user_count().await.unwrap(), 0);

    let auth = AuthManager::new(store.clone(), false);
    let first = auth
        .register_by_email("admin@example.com", "Admin", "secret123", "web")
        .await
        .unwrap();
    assert!(first.user.is_admin());
}

#[tokio::test]
async fn workspace_rejects_escapes_and_handles_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    let workspace = WorkspaceService::new(vec![root.clone()]).unwrap();
    let entries = workspace.list(Path::new(&root), "").unwrap();
    assert!(entries.iter().any(|entry| entry.name == "src"));
    let file = workspace.read(Path::new(&root), "src/main.rs").unwrap();
    assert_eq!(file.content, "fn main() {}\n");
    assert_eq!(file.hash, sha256_hex(file.content.as_bytes()));

    let updated = workspace
        .write(
            Path::new(&root),
            "src/main.rs",
            "fn main() { println!(\"ok\"); }\n",
            &file.hash,
        )
        .unwrap();
    assert_ne!(updated.hash, file.hash);
    assert!(matches!(
        workspace.write(Path::new(&root), "src/main.rs", "x", &file.hash),
        Err(jeff_server::errors::AppError::FileConflict)
    ));
    assert!(workspace.read(Path::new(&root), "../outside").is_err());

    std::fs::create_dir_all(root.join("src/temp")).unwrap();
    std::fs::write(root.join("src/temp/old.txt"), "old\n").unwrap();
    workspace.delete(Path::new(&root), "src/temp").unwrap();
    assert!(!root.join("src/temp").exists());

    std::fs::write(root.join("src/old.txt"), "old\n").unwrap();
    workspace.delete(Path::new(&root), "src/old.txt").unwrap();
    assert!(!root.join("src/old.txt").exists());
    assert!(workspace.delete(Path::new(&root), "").is_err());
    assert!(workspace.delete(Path::new(&root), "../outside").is_err());
}

#[tokio::test]
async fn store_persists_projects_and_profiles() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
    let project = store
        .create_project(jeff_server::model::Project {
            id: "project".into(),
            name: "Repo".into(),
            root: dir.path().to_string_lossy().to_string(),
            color: "#43E6A0".into(),
            created_at: String::new(),
            updated_at: String::new(),
        })
        .await
        .unwrap();
    assert_eq!(store.project("project").await.unwrap().name, "Repo");
    assert_eq!(store.list_projects().await.unwrap().len(), 1);
    store.set_setting("theme", "dark").await.unwrap();
    assert_eq!(store.setting("theme").await.unwrap(), "dark");
    store.delete_project(&project.id).await.unwrap();
    assert!(store.list_projects().await.unwrap().is_empty());
}

#[tokio::test]
async fn chat_history_is_paginated_by_scope() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
    let user = store
        .create_user(
            "history-user",
            &hash_password("secret").unwrap(),
            "admin",
            "History",
        )
        .await
        .unwrap();
    store
        .create_project(jeff_server::model::Project {
            id: "history-project".into(),
            name: "History".into(),
            root: dir.path().join("history").to_string_lossy().to_string(),
            color: "#43E6A0".into(),
            created_at: String::new(),
            updated_at: String::new(),
        })
        .await
        .unwrap();

    let layout = serde_json::json!({
        "tabs": [],
        "activeTabId": null,
        "chats": {
            "version": 3,
            "chat": {
                "id": "chat-one",
                "name": "checkout",
                "description": "pagamentos",
                "createdAt": 1,
                "updatedAt": 1
            },
            "jeffs": []
        }
    });
    store
        .save_workspace_layout(user.id, "history-project", &layout.to_string())
        .await
        .unwrap();

    let saved: serde_json::Value = serde_json::from_str(
        &store
            .workspace_layout(user.id, "history-project")
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(saved["chats"]["chat"]["name"], "checkout");

    let mut messages = Vec::new();
    for index in 0..55 {
        messages.push(serde_json::json!({
            "id": format!("conversation-{index:02}"),
            "chatId": "chat-one",
            "role": "assistant",
            "content": format!("answer {index}"),
            "createdAt": index * 2,
        }));
        messages.push(serde_json::json!({
            "id": format!("activity-{index:02}"),
            "chatId": "chat-one",
            "role": "tool",
            "content": "{}",
            "detail": format!("output {index}"),
            "createdAt": index * 2 + 1,
        }));
    }
    store
        .save_workspace_messages(user.id, "history-project", messages)
        .await
        .unwrap();

    let first = store
        .workspace_messages(
            user.id,
            "history-project",
            "chat",
            Some("chat-one"),
            "conversation",
            None,
            20,
        )
        .await
        .unwrap();
    assert_eq!(first.items.len(), 20);
    assert!(first.has_more);
    assert_eq!(first.items.first().unwrap()["id"], "conversation-35");
    assert_eq!(first.items.last().unwrap()["id"], "conversation-54");

    let second = store
        .workspace_messages(
            user.id,
            "history-project",
            "chat",
            Some("chat-one"),
            "conversation",
            first.next_cursor.as_ref(),
            20,
        )
        .await
        .unwrap();
    assert_eq!(second.items.first().unwrap()["id"], "conversation-15");
    assert_eq!(second.items.last().unwrap()["id"], "conversation-34");

    let activity = store
        .workspace_messages(
            user.id,
            "history-project",
            "chat",
            Some("chat-one"),
            "activity",
            None,
            10,
        )
        .await
        .unwrap();
    assert_eq!(activity.items.len(), 10);
    assert!(activity
        .items
        .iter()
        .all(|message| message["role"] == "tool"));

    let deleted = store
        .delete_workspace_messages(
            user.id,
            "history-project",
            Some("chat"),
            Some("chat-one"),
            None,
        )
        .await
        .unwrap();
    assert_eq!(deleted, 110);

    let empty = store
        .workspace_messages(
            user.id,
            "history-project",
            "chat",
            Some("chat-one"),
            "conversation",
            None,
            20,
        )
        .await
        .unwrap();
    assert!(empty.items.is_empty());
}

#[tokio::test]
async fn later_accounts_need_an_invite_and_keep_their_password() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
    let auth = AuthManager::new(store.clone(), false);
    let first = auth
        .register_by_email("admin@example.com", "Admin", "secret123", "web")
        .await
        .unwrap();
    assert!(first.user.is_admin());
    assert!(auth
        .register_by_email("member@example.com", "Member", "other123", "web")
        .await
        .is_err());

    let invite = store
        .create_invite(first.user.id, "member", 7)
        .await
        .unwrap();
    let member = store
        .accept_invite(
            &invite.token,
            "member@example.com",
            "member@example.com",
            &hash_password("other123").unwrap(),
            "Member",
        )
        .await
        .unwrap();
    assert!(!member.is_admin());
    assert_eq!(member.id, first.user.id + 1);
    assert!(auth
        .login_with_email("member@example.com", "secret123", "web")
        .await
        .is_err());
    assert!(auth
        .login_with_email("member@example.com", "other123", "web")
        .await
        .is_ok());
}
