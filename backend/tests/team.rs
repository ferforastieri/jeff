use std::path::PathBuf;
use std::time::Duration;

use jeff_server::config::Config;
use serde_json::Value;

#[tokio::test]
async fn members_and_channel_visibility() {
    let dir = tempfile::tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    let config = Config::local(
        dir.path().join("data"),
        PathBuf::from(&workspace),
        "127.0.0.1:0".into(),
    );
    let server = jeff_server::start_embedded(config).await.unwrap();
    let base = format!("http://{}", server.addr);

    let admin = reqwest::Client::builder()
        .cookie_store(true)
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let before: Value = admin
        .post(format!("{base}/api/auth/email-status"))
        .json(&serde_json::json!({"email":"admin@example.com"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(before["registrationOpen"], true, "{before}");

    let login: Value = admin
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "email": "admin@example.com",
            "name": "Admin",
            "password": "secret123",
            "kind": "web"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let csrf = login["csrfToken"].as_str().unwrap().to_string();

    // Once the admin exists, a new email cannot self-register.
    let stranger = reqwest::Client::builder()
        .cookie_store(true)
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let rejected = stranger
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "email": "stranger@example.com",
            "name": "Stranger",
            "password": "secret123",
            "kind": "web"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(rejected.status(), reqwest::StatusCode::BAD_REQUEST);
    let after: Value = stranger
        .post(format!("{base}/api/auth/email-status"))
        .json(&serde_json::json!({"email":"member@example.com"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after["registrationOpen"], false, "{after}");

    let status: Value = admin
        .get(format!("{base}/api/onboarding"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let workspace_project = status["projectId"].as_str().unwrap().to_string();
    assert_eq!(status["done"], false);
    assert_eq!(status["isAdmin"], true);
    assert!(status["devMode"].is_null());

    // The silent workspace project never appears in the repo picker.
    let projects: Vec<Value> = admin
        .get(format!("{base}/api/projects"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(projects.is_empty());

    // Invite a member and accept it from a separate session.
    let invite: Value = admin
        .post(format!("{base}/api/invites"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({"role":"member","days":7}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token = invite["token"].as_str().unwrap().to_string();

    let member = reqwest::Client::builder()
        .cookie_store(true)
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let info: Value = member
        .get(format!("{base}/api/auth/invite/{token}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(info["valid"], true);
    assert_eq!(info["role"], "member");

    let accepted: Value = member
        .post(format!("{base}/api/auth/invite/{token}"))
        .json(&serde_json::json!({
            "email": "ana@example.com",
            "password": "senha-forte",
            "displayName": "Ana"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(accepted["user"]["role"], "member");
    assert!(accepted["user"]["devAccess"].is_null());

    // A member starts with no visible channels.
    let visible: Value = member
        .get(format!("{base}/api/channels"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(visible["rooms"].as_array().unwrap().is_empty());
    let member_status: Value = member
        .get(format!("{base}/api/onboarding"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(member_status["devMode"].is_null());

    // Admin creates a channel; the member still cannot see it.
    let channel: Value = admin
        .post(format!("{base}/api/channels"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({"name":"Vendas"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let channel_id = channel["id"].as_str().unwrap().to_string();
    assert_eq!(channel["name"], "Vendas");

    let visible: Value = member
        .get(format!("{base}/api/channels"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(visible["rooms"].as_array().unwrap().is_empty());

    // Granting the channel happens through the member's tag.
    let tags: Value = admin
        .get(format!("{base}/api/tags"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let member_tag = tags["tags"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tag| tag["name"] == "Membro")
        .unwrap();
    let mut channel_ids = member_tag["channelIds"].as_array().unwrap().clone();
    channel_ids.push(serde_json::json!(channel_id));
    let granted = admin
        .patch(format!(
            "{base}/api/tags/{}",
            member_tag["id"].as_str().unwrap()
        ))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({
            "name": "Membro",
            "allChannels": false,
            "channelIds": channel_ids
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(granted.status(), 200);
    let visible: Value = member
        .get(format!("{base}/api/channels"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(visible["rooms"].as_array().unwrap().len(), 1);

    // A member cannot invite, change the team, or create channels.
    let refused = member
        .post(format!("{base}/api/invites"))
        .header("X-Jeff-CSRF", accepted["csrfToken"].as_str().unwrap_or(""))
        .json(&serde_json::json!({"role":"admin"}))
        .send()
        .await
        .unwrap();
    assert_eq!(refused.status(), 403);
    let refused_channel = member
        .post(format!("{base}/api/channels"))
        .header("X-Jeff-CSRF", accepted["csrfToken"].as_str().unwrap_or(""))
        .json(&serde_json::json!({"name":"Nao"}))
        .send()
        .await
        .unwrap();
    assert_eq!(refused_channel.status(), 403);

    // A time zone outside the IANA database is refused before anything is written.
    let invalid = admin
        .post(format!("{base}/api/onboarding"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({
            "agentName": "Nico",
            "timezone": "Mars/Olympus"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(invalid.status(), 400);

    // Onboarding creates the config agent, its direct conversation and Geral.
    let done: Value = admin
        .post(format!("{base}/api/onboarding"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({
            "activity": "dev",
            "objective": "organizar o trabalho",
            "tools": "VS Code, terminal",
            "agentName": "Nico",
            "teamName": "Time do teste",
            "timezone": "Europe/Lisbon",
            "avatar": {"kind": "person", "recipe": {"skin": "s2"}},
            "workspaceLogo": "data:image/png;base64,abc"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(done["ok"], true);
    assert!(done["agentId"].as_str().is_some());
    assert!(done["dmRoomId"].as_str().is_some());
    assert!(done["invite"]["token"].as_str().is_some());

    // The workspace name and time zone are persisted and reported back.
    let after: Value = admin
        .get(format!("{base}/api/onboarding"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after["teamName"], "Time do teste");
    assert_eq!(after["timezone"], "Europe/Lisbon");
    assert_eq!(after["workspaceLogo"], "data:image/png;base64,abc");
    assert_eq!(after["workspaceState"]["projectId"], workspace_project);
    assert_eq!(after["workspaceState"]["roomId"], done["dmRoomId"]);

    // The profile avatar rides on the human principal.
    let principals: Value = admin
        .get(format!("{base}/api/principals"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(principals["me"]["avatar"]["kind"], "person");
    assert_eq!(principals["me"]["avatar"]["recipe"]["skin"], "s2");

    let again = admin
        .post(format!("{base}/api/onboarding"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({
            "agentName": "Nico"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(again.status(), 409);

    let rooms: Value = admin
        .get(format!("{base}/api/channels"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let rooms = rooms["rooms"].as_array().cloned().unwrap_or_default();
    assert!(rooms.iter().any(|room| room["name"] == "Geral"));
    assert!(rooms.iter().any(|room| room["kind"] == "dm"));

    // A member who already posted in a channel can still be removed cleanly.
    let sent = member
        .post(format!("{base}/api/channels/{channel_id}/messages"))
        .header("X-Jeff-CSRF", accepted["csrfToken"].as_str().unwrap_or(""))
        .json(&serde_json::json!({"text": "mensagem da Ana"}))
        .send()
        .await
        .unwrap();
    assert!(
        sent.status().is_success(),
        "member message failed: {}",
        sent.status()
    );
    let member_id = accepted["user"]["id"].as_i64().unwrap();
    let removed = admin
        .delete(format!("{base}/api/team/{member_id}"))
        .header("X-Jeff-CSRF", &csrf)
        .send()
        .await
        .unwrap();
    assert_eq!(
        removed.status(),
        200,
        "{}",
        removed.text().await.unwrap_or_default()
    );
    let gone = member
        .get(format!("{base}/api/onboarding"))
        .send()
        .await
        .unwrap();
    assert_eq!(gone.status(), 401);

    // Channels and categories keep the order the sidebar sends.
    let second: Value = admin
        .post(format!("{base}/api/channels"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({"name":"Ordem"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_id = second["id"].as_str().unwrap();
    let reordered = admin
        .put(format!("{base}/api/channels/order"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({"ids":[second_id, channel_id]}))
        .send()
        .await
        .unwrap();
    assert_eq!(reordered.status(), 200);
    let rooms: Value = admin
        .get(format!("{base}/api/channels"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let position = |name: &str| {
        rooms["rooms"]
            .as_array()
            .unwrap()
            .iter()
            .find(|room| room["name"] == name)
            .and_then(|room| room["position"].as_i64())
            .unwrap()
    };
    assert!(position("Ordem") < position("Vendas"));

    let first_category: Value = admin
        .post(format!("{base}/api/channel-categories"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({"name":"Primeira"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_category: Value = admin
        .post(format!("{base}/api/channel-categories"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({"name":"Segunda"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let reordered = admin
        .put(format!("{base}/api/channel-categories/order"))
        .header("X-Jeff-CSRF", &csrf)
        .json(&serde_json::json!({
            "ids":[
                second_category["id"].as_str().unwrap(),
                first_category["id"].as_str().unwrap()
            ]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reordered.status(), 200);
    let categories: Value = admin
        .get(format!("{base}/api/channel-categories"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let category_position = |name: &str| {
        categories["categories"]
            .as_array()
            .unwrap()
            .iter()
            .find(|category| category["name"] == name)
            .and_then(|category| category["position"].as_i64())
            .unwrap()
    };
    assert!(category_position("Segunda") < category_position("Primeira"));
}
