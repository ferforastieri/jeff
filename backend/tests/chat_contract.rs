use jeff_server::features::agents::{models::AgentSpec, repository::Repository};
use jeff_server::{ai::AiService, store::Store};
use serde_json::json;

#[tokio::test]
async fn usage_is_scoped_to_the_chat_and_keeps_each_jeff_separate() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("db")).await.unwrap();
    let user = store
        .create_user("owner", "unused-fixture-hash", "admin", "Owner")
        .await
        .unwrap();
    let project = store.create_project(serde_json::from_value(json!({"id":"project","name":"Project","root":dir.path().display().to_string(),"color":"#0063D1","createdAt":"","updatedAt":""})).unwrap()).await.unwrap();
    let repo = Repository(store.clone());
    for (id, chat, input, output, context) in [
        ("first", "chat-one", 100i64, 20i64, 3000i64),
        ("second", "chat-two", 9000, 1000, 10000),
    ] {
        let agent: AgentSpec =
            serde_json::from_value(json!({"id":id,"chatId":chat,"name":id,"handle":id})).unwrap();
        repo.profiles(user.id, &project.id, &[agent.clone()])
            .await
            .unwrap();
        let session = repo
            .session(user.id, &project.id, &agent, None)
            .await
            .unwrap();
        let run = repo
            .create_run(user.id, &project.id, &session, id, None, &agent)
            .await
            .unwrap();
        sqlx::query("INSERT INTO agent_model_calls VALUES($1,$2,'turn','custom','model',$3,$4,0,0,$5,1,'stop',1)")
            .bind(id).bind(run.id).bind(input).bind(output).bind(context).execute(store.pool()).await.unwrap();
    }
    let one = repo
        .usage(user.id, &project.id, Some("chat-one"))
        .await
        .unwrap();
    assert_eq!(one["inputTokens"], 100);
    assert_eq!(one["outputTokens"], 20);
    assert_eq!(one["calls"], 1);
    assert_eq!(one["contextTokens"], 3000);
    assert_eq!(one["byAgent"].as_array().unwrap().len(), 1);
    assert_eq!(one["byAgent"][0]["agentId"], "first");
    let two = repo
        .usage(user.id, &project.id, Some("chat-two"))
        .await
        .unwrap();
    assert_eq!(two["inputTokens"], 9000);
    assert_eq!(two["byAgent"][0]["agentId"], "second");
    assert_eq!(
        repo.usage(user.id, &project.id, None).await.unwrap()["calls"],
        2
    );
}

#[tokio::test]
async fn old_layout_model_ids_migrate_to_their_own_connections_idempotently() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("db")).await.unwrap();
    let ai = AiService::new(store, &dir.path().join("key")).unwrap();
    ai.save(serde_json::from_value(json!({"provider":"custom","baseUrl":"https://opencode.ai/inference/go/openai/v1","apiKey":"fixture","model":"deepseek-v4.1-flash","maxTokens":4096,"temperature":0,"autocomplete":false,"systemPrompt":""})).unwrap()).await.unwrap();
    ai.save_connection(serde_json::from_value(json!({"label":"OpenAI","provider":"openai","baseUrl":"https://api.openai.com/v1","apiKey":"fixture"})).unwrap()).await.unwrap();
    let connection = ai.connections().await.unwrap().remove(0);
    let mut layout = json!({"chats":{"jeffs":[
        {"name":"Jeff","model":"openai/gpt-6-astra","personality":"Careful"},
        {"name":"Beto","model":"opencode-go/deepseek-v4.1-flash","personality":"Direct"}
    ]}});
    ai.migrate_layout_models(&mut layout).await.unwrap();
    assert_eq!(
        layout["chats"]["jeffs"][0]["model"],
        format!("{}::gpt-6-astra", connection.id)
    );
    assert_eq!(
        layout["chats"]["jeffs"][1]["model"],
        "default::deepseek-v4.1-flash"
    );
    assert!(layout["chats"]["jeffs"][0].get("agentMode").is_none());
    assert_eq!(layout["chats"]["jeffs"][1]["personality"], "Direct");
    let canonical = layout.clone();
    ai.migrate_layout_models(&mut layout).await.unwrap();
    assert_eq!(layout, canonical);
    let openai = ai
        .resolve(layout["chats"]["jeffs"][0]["model"].as_str().unwrap())
        .await
        .unwrap();
    assert_eq!(openai.provider, "openai");
    assert_eq!(openai.model, "gpt-6-astra");
}

#[tokio::test]
async fn full_snapshot_includes_messages_older_than_the_recent_window() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("db")).await.unwrap();
    let user = store
        .create_user("owner", "fixture", "admin", "Owner")
        .await
        .unwrap();
    let project = store.create_project(serde_json::from_value(json!({
        "id":"project", "name":"Project", "root":dir.path(), "color":"#0063D1", "createdAt":"", "updatedAt":""
    })).unwrap()).await.unwrap();
    let repo = Repository(store.clone());
    let agent: AgentSpec =
        serde_json::from_value(json!({"id":"bot","chatId":"chat","name":"Bot","handle":"bot"}))
            .unwrap();
    repo.profiles(user.id, &project.id, std::slice::from_ref(&agent))
        .await
        .unwrap();
    let session = repo
        .session(user.id, &project.id, &agent, None)
        .await
        .unwrap();
    sqlx::query("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<165)
        INSERT INTO agent_messages(id,session_id,role,body,display,content_text,estimated_tokens,created_at)
        SELECT 'm'||i,$1,'user','{}',json_object('id','m'||i),'',0,i FROM n")
        .bind(session.id).execute(store.pool()).await.unwrap();
    let recent = repo
        .snapshot(user.id, &project.id, "chat", None, false)
        .await
        .unwrap();
    assert_eq!(recent["messages"].as_array().unwrap().len(), 160);
    assert_eq!(recent["hasMore"], true);
    let all = repo
        .snapshot(user.id, &project.id, "chat", None, true)
        .await
        .unwrap();
    let messages = all["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 165);
    assert_eq!(messages.first().unwrap()["id"], "m1");
    assert_eq!(messages.last().unwrap()["id"], "m165");
    assert_eq!(all["hasMore"], false);
}
