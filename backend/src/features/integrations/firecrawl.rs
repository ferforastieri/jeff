//! Native Firecrawl integration: clean markdown from the live web, with a
//! local cache so repeated searches and scrapes do not burn credits.
//! A key is optional (higher rate limits); keyless requests still work.

use serde_json::{json, Value};

use crate::errors::{bad_request, AppError, AppResult};
use crate::platform::store::Store;

const API: &str = "https://api.firecrawl.dev/v2";
const CACHE_TTL_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_MARKDOWN: usize = 24_000;

fn api_key() -> String {
    std::env::var("JEFF_FIRECRAWL_API_KEY")
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn cap(value: &str) -> String {
    if value.chars().count() <= MAX_MARKDOWN {
        return value.to_string();
    }
    let head: String = value.chars().take(MAX_MARKDOWN).collect();
    format!("{head}\n\n…conteúdo truncado pelo Jeff.")
}

async fn cached(store: &Store, key: &str) -> Option<Value> {
    let (payload, created): (String, i64) =
        sqlx::query_as("SELECT payload,created_at FROM firecrawl_cache WHERE key=$1")
            .bind(key)
            .fetch_one(store.pool())
            .await
            .ok()?;
    if chrono::Utc::now().timestamp_millis() - created > CACHE_TTL_MS {
        return None;
    }
    serde_json::from_str(&payload).ok()
}

async fn remember(store: &Store, key: &str, value: &Value) {
    let payload = value.to_string();
    let _ = sqlx::query(
        "INSERT INTO firecrawl_cache (key,payload,created_at) VALUES ($1,$2,$3) \
         ON CONFLICT(key) DO UPDATE SET payload=excluded.payload, created_at=excluded.created_at",
    )
    .bind(key)
    .bind(payload)
    .bind(chrono::Utc::now().timestamp_millis())
    .execute(store.pool())
    .await;
}

async fn post(client: &reqwest::Client, path: &str, body: Value) -> AppResult<Value> {
    let key = api_key();
    let mut request = client
        .post(format!("{API}{path}"))
        .header("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(60));
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    let response = request
        .json(&body)
        .send()
        .await
        .map_err(|error| AppError::Upstream(format!("Firecrawl: {error}")))?;
    let status = response.status();
    let raw = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "Firecrawl {status}: {}",
            raw.chars().take(400).collect::<String>()
        )));
    }
    serde_json::from_str(&raw)
        .map_err(|error| AppError::Upstream(format!("Firecrawl JSON: {error}")))
}

/// Search the live web and return compact results with optional markdown.
pub async fn search(
    client: &reqwest::Client,
    store: &Store,
    query: &str,
    limit: i64,
) -> AppResult<Value> {
    let query = query.trim();
    if query.is_empty() {
        return Err(bad_request("A busca precisa de um termo."));
    }
    let limit = limit.clamp(1, 10);
    let key = format!("search:{query}:{limit}");
    if let Some(hit) = cached(store, &key).await {
        return Ok(hit);
    }
    let data = post(
        client,
        "/search",
        json!({
            "query": query,
            "limit": limit,
            "scrapeOptions": { "formats": ["markdown"] },
        }),
    )
    .await?;
    let items = data["data"]["web"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .take(limit as usize)
        .map(|item| {
            json!({
                "url": item["url"].as_str().unwrap_or(""),
                "title": item["title"].as_str().unwrap_or(""),
                "description": item["description"].as_str().unwrap_or(""),
                "markdown": cap(item["markdown"].as_str().unwrap_or("")),
            })
        })
        .collect::<Vec<_>>();
    let result = json!({ "results": items });
    remember(store, &key, &result).await;
    Ok(result)
}

/// Scrape one URL into clean markdown, with a bounded payload.
pub async fn scrape(client: &reqwest::Client, store: &Store, url: &str) -> AppResult<Value> {
    let url = url.trim();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(bad_request("A URL deve começar com http:// ou https://."));
    }
    let key = format!("scrape:{url}");
    if let Some(hit) = cached(store, &key).await {
        return Ok(hit);
    }
    let data = post(
        client,
        "/scrape",
        json!({ "url": url, "formats": ["markdown"] }),
    )
    .await?;
    let markdown = data["data"]["markdown"].as_str().unwrap_or("");
    let result = json!({
        "url": url,
        "markdown": cap(markdown),
        "title": data["data"]["metadata"]["title"].as_str().unwrap_or(""),
    });
    remember(store, &key, &result).await;
    Ok(result)
}

/// Returns true when a key is configured by the server operator.
pub fn has_key() -> bool {
    !api_key().is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_is_capped() {
        let long = "x".repeat(30_000);
        let short = cap(&long);
        assert!(short.chars().count() < 25_000);
        assert!(short.contains("truncado"));
        assert_eq!(cap("curto"), "curto");
    }

    #[test]
    fn cache_keys_separate_search_and_scrape() {
        assert_ne!(format!("search:{}:5", "a"), format!("scrape:{}", "a"));
    }
}
