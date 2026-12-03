use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use jeff_server::config::Config;
use reqwest::cookie::{CookieStore, Jar};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::COOKIE;
use tokio_tungstenite::tungstenite::Message;

#[tokio::test]
async fn terminal_websocket_streams_commands_and_output() {
    if !cfg!(unix) {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    let server = jeff_server::start_embedded(Config::local(
        dir.path().join("data"),
        PathBuf::from(&workspace),
        "127.0.0.1:0".into(),
    ))
    .await
    .unwrap();
    let origin = format!("http://{}", server.addr);
    let jar = Arc::new(Jar::default());
    let client = reqwest::Client::builder()
        .cookie_provider(jar.clone())
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let login: serde_json::Value = client
        .post(format!("{origin}/api/auth/register"))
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
    let status: serde_json::Value = client
        .get(format!("{origin}/api/onboarding"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let project_id = status["projectId"].as_str().unwrap();
    let terminal: serde_json::Value = client
        .post(format!("{origin}/api/projects/{project_id}/terminals"))
        .header("X-Jeff-CSRF", csrf.as_str())
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let terminal_id = terminal["id"].as_str().unwrap();

    let listed: serde_json::Value = client
        .get(format!("{origin}/api/projects/{project_id}/terminals"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(
        listed["terminals"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == terminal_id),
        "created terminal should remain listed for its project"
    );

    // The user can keep several terminals open. The one they focus is the
    // terminal the agent drives, so both must point at the same PTY.
    let second: serde_json::Value = client
        .post(format!("{origin}/api/projects/{project_id}/terminals"))
        .header("X-Jeff-CSRF", csrf.as_str())
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_id = second["id"].as_str().unwrap();
    let selected: serde_json::Value = client
        .put(format!(
            "{origin}/api/projects/{project_id}/terminals/active"
        ))
        .header("X-Jeff-CSRF", csrf.as_str())
        .json(&serde_json::json!({ "terminalId": second_id }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(selected["ok"], true);

    let listed: serde_json::Value = client
        .get(format!("{origin}/api/projects/{project_id}/terminals"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(listed["activeId"], second_id);

    let agent_terminal: serde_json::Value = client
        .get(format!("{origin}/api/projects/{project_id}/agent/terminal"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        agent_terminal["id"], second_id,
        "the agent must run in the terminal the user selected"
    );

    // Leave the first terminal selected for the websocket part below.
    client
        .put(format!(
            "{origin}/api/projects/{project_id}/terminals/active"
        ))
        .header("X-Jeff-CSRF", csrf.as_str())
        .json(&serde_json::json!({ "terminalId": terminal_id }))
        .send()
        .await
        .unwrap();

    let ws_url = format!("ws://{}/api/terminals/{terminal_id}/ws", server.addr);
    let mut request = ws_url.into_client_request().unwrap();
    let cookie_url = reqwest::Url::parse(&origin).unwrap();
    if let Some(cookies) = jar.cookies(&cookie_url) {
        request
            .headers_mut()
            .insert(COOKIE, cookies.to_str().unwrap().parse().unwrap());
    }
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    socket
        .send(Message::Binary(
            b"printf 'jeff-terminal-ok\\n'\n".to_vec().into(),
        ))
        .await
        .unwrap();

    let found = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(message) = socket.next().await {
            let message = message.unwrap();
            if let Message::Binary(data) = message {
                let text = String::from_utf8_lossy(&data);
                if text.contains("jeff-terminal-ok") {
                    return true;
                }
            }
        }
        false
    })
    .await
    .unwrap();
    assert!(found, "terminal did not stream command output");
    server.shutdown();
}
