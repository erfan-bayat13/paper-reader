use serde_json::{json, Value};

pub const POCKET_VOICES: &[&str] = &[
    "alba", "anna", "azelma", "bill_boerst", "caro_davy", "charles", "cosette", "eponine", "eve",
    "fantine", "george", "jane", "jean", "javert", "marius", "mary", "michael", "paul",
    "peter_yearsley", "stuart_bell", "vera",
];

pub const KOKORO_FALLBACK_VOICES: &[&str] = &[
    "af_heart", "af_bella", "af_nicole", "am_adam", "am_michael", "bf_emma", "bm_george",
];

pub fn list_voices() -> Value {
    let mut voices = vec![
        json!({"id":"local-kokoro","name":"Kokoro","backend":"local","engine":"kokoro","voice":"af_heart","lang":"en-US"}),
        json!({"id":"local-phonon","name":"Phonon","backend":"local","engine":"phonon","voice":"default","lang":"en-US"}),
        json!({"id":"local-pocket","name":"Pocket TTS","backend":"local","engine":"pocket","voice":"alba","lang":"en-US"}),
        json!({"id":"eleven-george","name":"George","backend":"elevenlabs","voiceId":"JBFqnCBsd6RMkjVDRZzb"}),
        json!({"id":"eleven-sarah","name":"Sarah","backend":"elevenlabs","voiceId":"EXAVITQu4vr4xnSDxMaL"}),
        json!({"id":"eleven-daniel","name":"Daniel","backend":"elevenlabs","voiceId":"onwK4e9ZLuTAKqWW03F9"}),
        json!({"id":"gradium-marlowe","name":"Marlowe","backend":"gradium","voiceId":"Bla6SbVMczYnOhfK"}),
        json!({"id":"gradium-warren","name":"Warren","backend":"gradium","voiceId":"2rvLkgYrTjtRKncj"}),
        json!({"id":"gradium-sydney","name":"Sydney","backend":"gradium","voiceId":"jtEKaLYNn6iif5PR"}),
        json!({"id":"gradium-john","name":"John","backend":"gradium","voiceId":"KWJiFWu2O9nMPYcR"}),
        json!({"id":"gradium-lydia","name":"Lydia","backend":"gradium","voiceId":"So1JQqkLvBzUhTIP"}),
        json!({"id":"gradium-jasper","name":"Jasper","backend":"gradium","voiceId":"A255XGZGUmCRQF3X"}),
    ];
    for name in ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"] {
        voices.push(json!({"id": format!("openai-{name}"), "name": name, "backend": "openai", "voice": name}));
    }
    json!(voices)
}

pub fn get_voice(id: &str) -> Option<Value> {
    list_voices()
        .as_array()
        .and_then(|voices| voices.iter().find(|voice| voice.get("id").and_then(|v| v.as_str()) == Some(id)).cloned())
}

pub fn catalog(eleven_configured: bool, gradium_configured: bool) -> Value {
    json!({
        "backends": [
            {"id":"local","name":"Local","optional": false},
            {"id":"elevenlabs","name":"ElevenLabs","optional": true},
            {"id":"gradium","name":"Gradium","optional": true},
        ],
        "voices": list_voices(),
        "elevenLabsConfigured": eleven_configured,
        "gradiumConfigured": gradium_configured,
        "pocketVoices": POCKET_VOICES,
        "kokoroVoices": KOKORO_FALLBACK_VOICES,
    })
}
