use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use rand::RngCore;
use std::fs;
use std::path::{Path, PathBuf};

const SERVICE: &str = "paper-reader-rust";
const ACCOUNT: &str = "provider-secrets";

pub struct KeyBox {
    key: [u8; 32],
}

impl KeyBox {
    pub fn open(user_data: &Path) -> Result<Self, String> {
        if let Ok(entry) = keyring::v1::Entry::new(SERVICE, ACCOUNT) {
            if let Ok(stored) = entry.get_password() {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(stored.trim()) {
                    if bytes.len() == 32 {
                        let mut key = [0u8; 32];
                        key.copy_from_slice(&bytes);
                        return Ok(Self { key });
                    }
                }
            }
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            let encoded = base64::engine::general_purpose::STANDARD.encode(key);
            if entry.set_password(&encoded).is_ok() {
                return Ok(Self { key });
            }
        }
        let path = user_data.join("rust-window.key");
        if let Ok(raw) = fs::read(&path) {
            if raw.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&raw);
                return Ok(Self { key });
            }
        }
        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        fs::write(&path, key).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        Ok(Self { key })
    }

    pub fn encrypt(&self, plain: &str) -> Result<String, String> {
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|error| error.to_string())?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let encrypted = cipher
            .encrypt(nonce, plain.as_bytes())
            .map_err(|_| "Could not encrypt the saved key.".to_string())?;
        let mut packed = nonce_bytes.to_vec();
        packed.extend(encrypted);
        Ok(base64::engine::general_purpose::STANDARD.encode(packed))
    }

    pub fn decrypt(&self, encoded: &str) -> Result<String, String> {
        let packed = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| "Could not read the saved key.".to_string())?;
        if packed.len() < 13 {
            return Err("Could not read the saved key.".into());
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|error| error.to_string())?;
        let nonce = Nonce::from_slice(&packed[..12]);
        let plain = cipher
            .decrypt(nonce, &packed[12..])
            .map_err(|_| "Could not read the saved key.".to_string())?;
        String::from_utf8(plain).map_err(|_| "Could not read the saved key.".to_string())
    }
}

pub fn key_path(user_data: &Path) -> PathBuf {
    user_data.join("rust-window.key")
}
