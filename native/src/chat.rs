use crate::providers::find_chat;
use serde_json::{json, Value};

fn clip_paper(text: &str) -> String {
    let source = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if source.len() <= 24000 {
        source
    } else {
        format!("{}…", &source[..source.floor_char_boundary(24000)])
    }
}

async fn read_error(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let detail = response.text().await.unwrap_or_default().chars().take(240).collect();
    (status, detail)
}

fn chat_completions_url(url: &str) -> String {
    let raw = if url.is_empty() { "https://api.openai.com/v1/chat/completions" } else { url }.trim_end_matches('/');
    if raw.to_lowercase().ends_with("/chat/completions") {
        raw.to_string()
    } else {
        format!("{raw}/chat/completions")
    }
}

fn anthropic_messages_url(url: &str) -> String {
    let raw = if url.is_empty() { "https://api.anthropic.com/v1" } else { url }.trim_end_matches('/');
    if raw.to_lowercase().ends_with("/messages") {
        raw.to_string()
    } else if raw.to_lowercase().ends_with("/v1") {
        format!("{raw}/messages")
    } else {
        format!("{raw}/v1/messages")
    }
}

pub async fn ask_paper(options: &Value, secrets: &Value) -> Result<String, String> {
    let question = options.get("question").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if question.is_empty() {
        return Err("Enter a question about the paper.".into());
    }
    let paper = clip_paper(options.get("paperText").and_then(|v| v.as_str()).unwrap_or(""));
    if paper.is_empty() {
        return Err("Open a paper before asking a question.".into());
    }
    let provider = secrets["chat"]["provider"].as_str().unwrap_or("openai");
    let slot = &secrets["chat"]["providers"][provider];
    let spec = find_chat(provider);
    let api_key = slot.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let endpoint = slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or(spec.default_endpoint).trim().to_string();
    let model = slot.get("model").and_then(|v| v.as_str()).unwrap_or(spec.default_model).trim().to_string();
    let history = options.get("history").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut messages = vec![
        json!({"role":"system","content":"You help a researcher read one academic paper. Answer only from the paper text. If the paper does not say, say so. Keep answers short."}),
        json!({"role":"user","content": format!("Paper text:\n{paper}")}),
    ];
    for item in history.into_iter().rev().take(8).rev() {
        if item.get("role").and_then(|v| v.as_str()).is_some() && item.get("content").and_then(|v| v.as_str()).is_some() {
            messages.push(json!({
                "role": if item["role"] == "assistant" { "assistant" } else { "user" },
                "content": item["content"],
            }));
        }
    }
    messages.push(json!({"role":"user","content": question}));

    if spec.kind == "ollama" {
        return ask_ollama(&endpoint, &model, &messages).await;
    }
    if spec.endpoint_required && endpoint.is_empty() {
        return Err("Add a chat endpoint in Settings.".into());
    }
    if spec.key_required && api_key.is_empty() {
        return Err("Add a chat API key in Settings.".into());
    }
    if spec.kind == "anthropic" {
        return ask_anthropic(&endpoint, &api_key, &model, &messages).await;
    }
    ask_openai(&endpoint, &api_key, &model, &messages).await
}

async fn ask_openai(url: &str, api_key: &str, model: &str, messages: &[Value]) -> Result<String, String> {
    let client = reqwest::Client::new();
    let mut request = client.post(chat_completions_url(url)).json(&json!({
        "model": if model.is_empty() { "gpt-4o-mini" } else { model },
        "messages": messages,
    }));
    if !api_key.is_empty() {
        request = request.bearer_auth(api_key);
    }
    let response = request.send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        let (status, detail) = read_error(response).await;
        return Err(format!("Chat request failed ({status}){}", if detail.is_empty() { String::new() } else { format!(": {detail}") }));
    }
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    payload["choices"][0]["message"]["content"]
        .as_str()
        .map(|text| text.to_string())
        .filter(|text| !text.is_empty())
        .ok_or_else(|| "The chat provider returned an empty reply.".into())
}

async fn ask_anthropic(url: &str, api_key: &str, model: &str, messages: &[Value]) -> Result<String, String> {
    let system = messages
        .iter()
        .filter(|item| item["role"] == "system")
        .filter_map(|item| item["content"].as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut merged: Vec<Value> = Vec::new();
    for item in messages.iter().filter(|item| item["role"] != "system") {
        let role = if item["role"] == "assistant" { "assistant" } else { "user" };
        let content = item["content"].as_str().unwrap_or("").to_string();
        if let Some(last) = merged.last_mut() {
            if last["role"] == role {
                last["content"] = json!(format!("{}\n\n{}", last["content"].as_str().unwrap_or(""), content));
                continue;
            }
        }
        merged.push(json!({ "role": role, "content": content }));
    }
    if merged.first().map(|item| item["role"] != "user").unwrap_or(false) {
        merged.insert(0, json!({"role":"user","content":"Continue from the paper."}));
    }
    let client = reqwest::Client::new();
    let mut request = client
        .post(anthropic_messages_url(url))
        .header("anthropic-version", "2023-06-01")
        .json(&json!({
            "model": if model.is_empty() { "claude-3-5-haiku-latest" } else { model },
            "max_tokens": 1024,
            "system": system,
            "messages": merged,
        }));
    if !api_key.is_empty() {
        request = request.header("x-api-key", api_key);
    }
    let response = request.send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        let (status, detail) = read_error(response).await;
        return Err(format!("Chat request failed ({status}){}", if detail.is_empty() { String::new() } else { format!(": {detail}") }));
    }
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    let text = payload["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|block| block["type"] == "text")
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    if text.trim().is_empty() {
        Err("The chat provider returned an empty reply.".into())
    } else {
        Ok(text)
    }
}

async fn ask_ollama(url: &str, model: &str, messages: &[Value]) -> Result<String, String> {
    let base = if url.is_empty() { "http://127.0.0.1:11434" } else { url }.trim_end_matches('/');
    let response = reqwest::Client::new()
        .post(format!("{base}/api/chat"))
        .json(&json!({
            "model": if model.is_empty() { "llama3.2" } else { model },
            "stream": false,
            "messages": messages,
        }))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        let (status, detail) = read_error(response).await;
        return Err(format!("Local model request failed ({status}){}", if detail.is_empty() { String::new() } else { format!(": {detail}") }));
    }
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    payload["message"]["content"]
        .as_str()
        .map(|text| text.to_string())
        .filter(|text| !text.is_empty())
        .ok_or_else(|| "The local model returned an empty reply.".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn clipping_math_at_the_context_boundary_is_utf8_safe() {
        let prefix = "a".repeat(23_999);
        assert_eq!(super::clip_paper(&format!("{prefix}∈ℝ")), format!("{prefix}…"));
    }
}
