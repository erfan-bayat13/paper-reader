use crate::providers::{empty_chat_providers, empty_speech_providers, find_chat, find_speech};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn trim(value: &Value) -> String {
    value.as_str().unwrap_or("").trim().to_string()
}

fn empty_record() -> Value {
    json!({
        "tts": { "provider": "local", "customVoice": "", "providers": empty_speech_providers() },
        "chat": { "provider": "openai", "providers": empty_chat_providers() },
    })
}

fn read_public_slot(raw: &Value, fallback: &Value) -> Value {
    json!({
        "key": "",
        "endpoint": if raw.get("endpoint").is_some() {
            let endpoint = trim(raw.get("endpoint").unwrap_or(&Value::Null));
            if endpoint.is_empty() { fallback.get("endpoint").cloned().unwrap_or(json!("")) } else { json!(endpoint) }
        } else { fallback.get("endpoint").cloned().unwrap_or(json!("")) },
        "model": if raw.get("model").is_some() {
            let model = trim(raw.get("model").unwrap_or(&Value::Null));
            if model.is_empty() { fallback.get("model").cloned().unwrap_or(json!("")) } else { json!(model) }
        } else { fallback.get("model").cloned().unwrap_or(json!("")) },
        "voice": if raw.get("voice").is_some() { json!(trim(raw.get("voice").unwrap_or(&Value::Null))) } else { fallback.get("voice").cloned().unwrap_or(json!("")) },
    })
}

pub struct SecretStore {
    path: PathBuf,
}

impl SecretStore {
    pub fn new(path: impl AsRef<Path>) -> Self {
        Self { path: path.as_ref().to_path_buf() }
    }

    pub async fn load<E, D, FutE, FutD>(&self, encrypt: E, decrypt: D) -> Result<Value, String>
    where
        E: Fn(String) -> FutE,
        D: Fn(String) -> FutD,
        FutE: std::future::Future<Output = Result<String, String>>,
        FutD: std::future::Future<Output = Result<String, String>>,
    {
        let raw = match fs::read_to_string(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(empty_record()),
            Err(error) => return Err(error.to_string()),
        };
        let parsed: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
        let mut record = empty_record();
        migrate_group(&mut record["tts"], parsed.get("tts").unwrap_or(&Value::Null), true);
        migrate_group(&mut record["chat"], parsed.get("chat").unwrap_or(&Value::Null), false);
        apply_keys(&mut record["tts"]["providers"], parsed.get("tts").and_then(|v| v.get("providers")).unwrap_or(&Value::Null), &decrypt).await?;
        apply_keys(&mut record["chat"]["providers"], parsed.get("chat").and_then(|v| v.get("providers")).unwrap_or(&Value::Null), &decrypt).await?;
        apply_legacy(&mut record, &parsed);
        let _ = encrypt;
        Ok(record)
    }

    pub async fn save<E, D, FutE, FutD>(&self, next: &Value, encrypt: E, decrypt: D) -> Result<Value, String>
    where
        E: Fn(String) -> FutE + Copy,
        D: Fn(String) -> FutD + Copy,
        FutE: std::future::Future<Output = Result<String, String>>,
        FutD: std::future::Future<Output = Result<String, String>>,
    {
        let mut current = self.load(encrypt, decrypt).await?;
        merge_save(&mut current, next);
        self.write_record(&current, encrypt).await?;
        Ok(public_status(&current))
    }

    pub async fn public_status<E, D, FutE, FutD>(&self, encrypt: E, decrypt: D) -> Result<Value, String>
    where
        E: Fn(String) -> FutE,
        D: Fn(String) -> FutD,
        FutE: std::future::Future<Output = Result<String, String>>,
        FutD: std::future::Future<Output = Result<String, String>>,
    {
        let record = self.load(encrypt, decrypt).await?;
        Ok(public_status(&record))
    }

    async fn write_record<E, FutE>(&self, record: &Value, encrypt: E) -> Result<(), String>
    where
        E: Fn(String) -> FutE,
        FutE: std::future::Future<Output = Result<String, String>>,
    {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let stored = serialize_record(record, encrypt).await?;
        let temp = PathBuf::from(format!("{}.tmp", self.path.to_string_lossy()));
        fs::write(&temp, serde_json::to_vec_pretty(&stored).unwrap_or_default()).map_err(|error| error.to_string())?;
        fs::rename(&temp, &self.path).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}

fn migrate_group(target: &mut Value, incoming: &Value, speech: bool) {
    let empty = if speech { empty_speech_providers() } else { empty_chat_providers() };
    let stored = incoming.get("providers").cloned().unwrap_or(json!({}));
    if let Some(map) = empty.as_object() {
        for (id, fallback) in map {
            target["providers"][id] = read_public_slot(stored.get(id).unwrap_or(&Value::Null), fallback);
        }
    }
    if speech {
        if stored.get("custom").is_none() {
            if incoming.get("customUrl").is_some() {
                target["providers"]["custom"]["endpoint"] = json!(trim(incoming.get("customUrl").unwrap_or(&Value::Null)));
            }
            if incoming.get("customVoice").is_some() {
                target["providers"]["custom"]["voice"] = json!(trim(incoming.get("customVoice").unwrap_or(&Value::Null)));
            }
        }
        target["provider"] = json!(find_speech(&trim(incoming.get("provider").unwrap_or(&json!("local")))).id);
        target["customVoice"] = json!(if incoming.get("customVoice").is_some() {
            trim(incoming.get("customVoice").unwrap_or(&Value::Null))
        } else {
            String::new()
        });
    } else {
        if stored.get("custom").is_none() && incoming.get("customUrl").is_some() {
            target["providers"]["custom"]["endpoint"] = json!(trim(incoming.get("customUrl").unwrap_or(&Value::Null)));
        }
        if stored.get("openai").is_none() && incoming.get("model").is_some() {
            let model = trim(incoming.get("model").unwrap_or(&Value::Null));
            if !model.is_empty() {
                target["providers"]["openai"]["model"] = json!(model);
            }
        }
        target["provider"] = json!(find_chat(&trim(incoming.get("provider").unwrap_or(&json!("openai")))).id);
    }
}

async fn apply_keys<D, FutD>(providers: &mut Value, stored: &Value, decrypt: &D) -> Result<(), String>
where
    D: Fn(String) -> FutD,
    FutD: std::future::Future<Output = Result<String, String>>,
{
    let Some(map) = providers.as_object().cloned() else {
        return Ok(());
    };
    for id in map.keys() {
        let source = stored.get(id).cloned().unwrap_or(json!({}));
        if let Some(encoded) = source.get("keyEnc").and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()) {
            let plain = decrypt(encoded.to_string()).await.map_err(|_| "A saved API key could not be unlocked from secure storage.".to_string())?;
            providers[id]["key"] = json!(plain.trim());
        } else if let Some(plain) = source.get("key").and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()) {
            providers[id]["key"] = json!(plain);
        }
    }
    Ok(())
}

fn apply_legacy(record: &mut Value, parsed: &Value) {
    let speech = parsed.get("tts").cloned().unwrap_or(json!({}));
    let chat = parsed.get("chat").cloned().unwrap_or(json!({}));
    for (id, field) in [("elevenlabs", "elevenlabsKey"), ("gradium", "gradiumKey"), ("openai", "openaiKey"), ("custom", "customKey")] {
        if record["tts"]["providers"][id]["key"].as_str().unwrap_or("").is_empty() {
            let value = trim(speech.get(field).unwrap_or(&Value::Null));
            if !value.is_empty() {
                record["tts"]["providers"][id]["key"] = json!(value);
            }
        }
    }
    for (id, field) in [("openai", "openaiKey"), ("custom", "customKey")] {
        if record["chat"]["providers"][id]["key"].as_str().unwrap_or("").is_empty() {
            let value = trim(chat.get(field).unwrap_or(&Value::Null));
            if !value.is_empty() {
                record["chat"]["providers"][id]["key"] = json!(value);
            }
        }
    }
}

fn merge_slot(current: &Value, incoming: &Value) -> Value {
    let mut next = current.clone();
    if !incoming.is_object() {
        return next;
    }
    if incoming.get("key").is_some() {
        next["key"] = json!(trim(incoming.get("key").unwrap()));
    }
    if incoming.get("endpoint").is_some() {
        let endpoint = trim(incoming.get("endpoint").unwrap());
        next["endpoint"] = if endpoint.is_empty() { current.get("endpoint").cloned().unwrap_or(json!("")) } else { json!(endpoint) };
    }
    if incoming.get("model").is_some() {
        let model = trim(incoming.get("model").unwrap());
        next["model"] = if model.is_empty() { current.get("model").cloned().unwrap_or(json!("")) } else { json!(model) };
    }
    if incoming.get("voice").is_some() {
        next["voice"] = json!(trim(incoming.get("voice").unwrap()));
    }
    next
}

fn merge_save(current: &mut Value, incoming: &Value) {
    let tts = incoming.get("tts").cloned().unwrap_or(json!({}));
    let chat = incoming.get("chat").cloned().unwrap_or(json!({}));
    if let Some(map) = current["chat"]["providers"].as_object().cloned() {
        for id in map.keys() {
            current["chat"]["providers"][id] = merge_slot(&map[id], chat.get("providers").and_then(|v| v.get(id)).unwrap_or(&Value::Null));
        }
    }
    if let Some(map) = current["tts"]["providers"].as_object().cloned() {
        for id in map.keys() {
            current["tts"]["providers"][id] = merge_slot(&map[id], tts.get("providers").and_then(|v| v.get(id)).unwrap_or(&Value::Null));
        }
    }
    if chat.get("openaiKey").is_some() { current["chat"]["providers"]["openai"]["key"] = json!(trim(&chat["openaiKey"])); }
    if chat.get("customKey").is_some() { current["chat"]["providers"]["custom"]["key"] = json!(trim(&chat["customKey"])); }
    if chat.get("customUrl").is_some() { current["chat"]["providers"]["custom"]["endpoint"] = json!(trim(&chat["customUrl"])); }
    if tts.get("elevenlabsKey").is_some() { current["tts"]["providers"]["elevenlabs"]["key"] = json!(trim(&tts["elevenlabsKey"])); }
    if tts.get("gradiumKey").is_some() { current["tts"]["providers"]["gradium"]["key"] = json!(trim(&tts["gradiumKey"])); }
    if tts.get("openaiKey").is_some() { current["tts"]["providers"]["openai"]["key"] = json!(trim(&tts["openaiKey"])); }
    if tts.get("customKey").is_some() { current["tts"]["providers"]["custom"]["key"] = json!(trim(&tts["customKey"])); }
    if tts.get("customUrl").is_some() { current["tts"]["providers"]["custom"]["endpoint"] = json!(trim(&tts["customUrl"])); }
    if tts.get("customVoice").is_some() { current["tts"]["providers"]["custom"]["voice"] = json!(trim(&tts["customVoice"])); }
    current["tts"]["provider"] = json!(find_speech(&trim(tts.get("provider").unwrap_or(current["tts"].get("provider").unwrap_or(&json!("local"))))).id);
    current["chat"]["provider"] = json!(find_chat(&trim(chat.get("provider").unwrap_or(current["chat"].get("provider").unwrap_or(&json!("openai"))))).id);
    if tts.get("customVoice").is_some() {
        current["tts"]["customVoice"] = json!(trim(&tts["customVoice"]));
    }
}

async fn serialize_record<E, FutE>(record: &Value, encrypt: E) -> Result<Value, String>
where
    E: Fn(String) -> FutE,
    FutE: std::future::Future<Output = Result<String, String>>,
{
    async fn slot<E, FutE>(value: &Value, encrypt: &E) -> Result<Value, String>
    where
        E: Fn(String) -> FutE,
        FutE: std::future::Future<Output = Result<String, String>>,
    {
        let key = value.get("key").and_then(|v| v.as_str()).unwrap_or("");
        let key_enc = if key.is_empty() { String::new() } else { encrypt(key.to_string()).await? };
        Ok(json!({
            "keyEnc": key_enc,
            "endpoint": value.get("endpoint").and_then(|v| v.as_str()).unwrap_or(""),
            "model": value.get("model").and_then(|v| v.as_str()).unwrap_or(""),
            "voice": value.get("voice").and_then(|v| v.as_str()).unwrap_or(""),
        }))
    }
    let mut chat = serde_json::Map::new();
    if let Some(map) = record["chat"]["providers"].as_object() {
        for (id, value) in map {
            chat.insert(id.clone(), slot(value, &encrypt).await?);
        }
    }
    let mut speech = serde_json::Map::new();
    if let Some(map) = record["tts"]["providers"].as_object() {
        for (id, value) in map {
            speech.insert(id.clone(), slot(value, &encrypt).await?);
        }
    }
    Ok(json!({
        "tts": {
            "provider": record["tts"]["provider"],
            "customVoice": record["tts"]["customVoice"],
            "providers": speech,
        },
        "chat": {
            "provider": record["chat"]["provider"],
            "providers": chat,
        }
    }))
}

pub fn public_status(record: &Value) -> Value {
    let mut chat_slots = serde_json::Map::new();
    if let Some(map) = record["chat"]["providers"].as_object() {
        for (id, slot) in map {
            let spec = find_chat(id);
            let has_key = !slot.get("key").and_then(|v| v.as_str()).unwrap_or("").is_empty();
            let has_endpoint = !slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or("").is_empty();
            chat_slots.insert(id.clone(), json!({
                "configured": if spec.key_required { has_key } else { has_endpoint },
                "hasKey": has_key,
                "endpoint": slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or(""),
                "model": slot.get("model").and_then(|v| v.as_str()).unwrap_or(""),
            }));
        }
    }
    let mut speech_slots = serde_json::Map::new();
    if let Some(map) = record["tts"]["providers"].as_object() {
        for (id, slot) in map {
            let spec = find_speech(id);
            let has_key = !slot.get("key").and_then(|v| v.as_str()).unwrap_or("").is_empty();
            let has_endpoint = !slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or("").is_empty();
            speech_slots.insert(id.clone(), json!({
                "configured": if spec.key_required { has_key } else if spec.endpoint_required { has_endpoint } else { true },
                "hasKey": has_key,
                "endpoint": slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or(""),
                "voice": slot.get("voice").and_then(|v| v.as_str()).unwrap_or(""),
            }));
        }
    }
    let chat_provider = record["chat"]["provider"].as_str().unwrap_or("openai");
    let tts_provider = record["tts"]["provider"].as_str().unwrap_or("local");
    let chat_active = &record["chat"]["providers"][chat_provider];
    let speech_active = &record["tts"]["providers"][tts_provider];
    json!({
        "tts": {
            "provider": tts_provider,
            "elevenlabsConfigured": !record["tts"]["providers"]["elevenlabs"]["key"].as_str().unwrap_or("").is_empty(),
            "gradiumConfigured": !record["tts"]["providers"]["gradium"]["key"].as_str().unwrap_or("").is_empty(),
            "openaiConfigured": !record["tts"]["providers"]["openai"]["key"].as_str().unwrap_or("").is_empty(),
            "customConfigured": !record["tts"]["providers"]["custom"]["endpoint"].as_str().unwrap_or("").is_empty(),
            "customUrl": record["tts"]["providers"]["custom"]["endpoint"].as_str().unwrap_or(""),
            "customVoice": record["tts"]["customVoice"].as_str().filter(|v| !v.is_empty()).unwrap_or(record["tts"]["providers"]["custom"]["voice"].as_str().unwrap_or("")),
            "providers": speech_slots,
            "active": {
                "configured": if tts_provider == "local" { true } else { !speech_active.get("key").and_then(|v| v.as_str()).unwrap_or("").is_empty() || !speech_active.get("endpoint").and_then(|v| v.as_str()).unwrap_or("").is_empty() },
                "hasKey": !speech_active.get("key").and_then(|v| v.as_str()).unwrap_or("").is_empty(),
                "endpoint": speech_active.get("endpoint").and_then(|v| v.as_str()).unwrap_or(""),
            }
        },
        "chat": {
            "provider": chat_provider,
            "openaiConfigured": !record["chat"]["providers"]["openai"]["key"].as_str().unwrap_or("").is_empty(),
            "anthropicConfigured": !record["chat"]["providers"]["anthropic"]["key"].as_str().unwrap_or("").is_empty(),
            "customConfigured": !record["chat"]["providers"]["custom"]["endpoint"].as_str().unwrap_or("").is_empty(),
            "customUrl": record["chat"]["providers"]["custom"]["endpoint"].as_str().unwrap_or(""),
            "model": chat_active.get("model").and_then(|v| v.as_str()).unwrap_or("gpt-4o-mini"),
            "ollamaUrl": record["chat"]["providers"]["ollama"]["endpoint"].as_str().unwrap_or("http://127.0.0.1:11434"),
            "ollamaModel": record["chat"]["providers"]["ollama"]["model"].as_str().unwrap_or("llama3.2"),
            "providers": chat_slots,
            "active": {
                "configured": if chat_provider == "ollama" || chat_provider == "custom" { !chat_active.get("endpoint").and_then(|v| v.as_str()).unwrap_or("").is_empty() } else { !chat_active.get("key").and_then(|v| v.as_str()).unwrap_or("").is_empty() },
                "hasKey": !chat_active.get("key").and_then(|v| v.as_str()).unwrap_or("").is_empty(),
                "endpoint": chat_active.get("endpoint").and_then(|v| v.as_str()).unwrap_or(""),
                "model": chat_active.get("model").and_then(|v| v.as_str()).unwrap_or(""),
            }
        }
    })
}
