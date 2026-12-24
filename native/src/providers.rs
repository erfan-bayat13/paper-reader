use serde_json::{json, Value};

#[derive(Clone, Debug)]
pub struct ProviderSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub group: &'static str,
    pub kind: &'static str,
    pub default_endpoint: &'static str,
    pub default_model: &'static str,
    pub key_required: bool,
    pub endpoint_required: bool,
    pub model_required: bool,
}

pub const CHAT_PROVIDERS: &[ProviderSpec] = &[
    ProviderSpec { id: "openai", name: "OpenAI", group: "chat", kind: "openai-compatible", default_endpoint: "https://api.openai.com/v1", default_model: "gpt-4o-mini", key_required: true, endpoint_required: true, model_required: true },
    ProviderSpec { id: "anthropic", name: "Anthropic", group: "chat", kind: "anthropic", default_endpoint: "https://api.anthropic.com/v1", default_model: "claude-3-5-haiku-latest", key_required: true, endpoint_required: true, model_required: true },
    ProviderSpec { id: "custom", name: "Custom", group: "chat", kind: "openai-compatible", default_endpoint: "", default_model: "gpt-4o-mini", key_required: false, endpoint_required: true, model_required: true },
    ProviderSpec { id: "ollama", name: "Local", group: "chat", kind: "ollama", default_endpoint: "http://127.0.0.1:11434", default_model: "llama3.2", key_required: false, endpoint_required: true, model_required: true },
];

pub const SPEECH_PROVIDERS: &[ProviderSpec] = &[
    ProviderSpec { id: "local", name: "Local", group: "speech", kind: "local", default_endpoint: "", default_model: "", key_required: false, endpoint_required: false, model_required: false },
    ProviderSpec { id: "elevenlabs", name: "ElevenLabs", group: "speech", kind: "elevenlabs", default_endpoint: "https://api.elevenlabs.io", default_model: "", key_required: true, endpoint_required: true, model_required: false },
    ProviderSpec { id: "gradium", name: "Gradium", group: "speech", kind: "gradium", default_endpoint: "https://api.gradium.ai", default_model: "", key_required: true, endpoint_required: true, model_required: false },
    ProviderSpec { id: "openai", name: "OpenAI", group: "speech", kind: "openai-speech", default_endpoint: "https://api.openai.com/v1/audio/speech", default_model: "tts-1", key_required: true, endpoint_required: true, model_required: false },
    ProviderSpec { id: "custom", name: "Custom", group: "speech", kind: "custom-speech", default_endpoint: "", default_model: "", key_required: false, endpoint_required: true, model_required: false },
];

fn spec_json(spec: &ProviderSpec) -> Value {
    json!({
        "id": spec.id,
        "name": spec.name,
        "group": spec.group,
        "kind": spec.kind,
        "defaultEndpoint": spec.default_endpoint,
        "defaultModel": spec.default_model,
        "keyRequired": spec.key_required,
        "endpointRequired": spec.endpoint_required,
        "modelRequired": spec.model_required,
    })
}

pub fn catalog() -> Value {
    json!({
        "chat": CHAT_PROVIDERS.iter().map(spec_json).collect::<Vec<_>>(),
        "speech": SPEECH_PROVIDERS.iter().map(spec_json).collect::<Vec<_>>(),
    })
}

pub fn find_chat(id: &str) -> &'static ProviderSpec {
    CHAT_PROVIDERS.iter().find(|spec| spec.id == id).unwrap_or(&CHAT_PROVIDERS[0])
}

pub fn find_speech(id: &str) -> &'static ProviderSpec {
    SPEECH_PROVIDERS.iter().find(|spec| spec.id == id).unwrap_or(&SPEECH_PROVIDERS[0])
}

pub fn empty_chat_providers() -> Value {
    let mut providers = serde_json::Map::new();
    for spec in CHAT_PROVIDERS {
        providers.insert(
            spec.id.to_string(),
            json!({ "key": "", "endpoint": spec.default_endpoint, "model": spec.default_model }),
        );
    }
    Value::Object(providers)
}

pub fn empty_speech_providers() -> Value {
    let mut providers = serde_json::Map::new();
    for spec in SPEECH_PROVIDERS {
        if spec.id == "local" {
            continue;
        }
        providers.insert(
            spec.id.to_string(),
            json!({
                "key": "",
                "endpoint": spec.default_endpoint,
                "voice": if spec.id == "openai" { "alloy" } else { "" },
            }),
        );
    }
    Value::Object(providers)
}
