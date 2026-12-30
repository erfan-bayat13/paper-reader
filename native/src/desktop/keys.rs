use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use rand::RngCore;
use std::fs;
use std::path::{Path, PathBuf};

const SERVICE: &str = "paper-reader-rust";
const ACCOUNT: &str = "provider-secrets";

pub struct KeyBox {
    path: PathBuf,
    key: std::cell::OnceCell<[u8; 32]>,
}

impl KeyBox {
    pub fn new(user_data: &Path) -> Self {
        Self {
            path: user_data.join("rust-window.key"),
            key: Default::default(),
        }
    }

    fn key(&self, create: bool) -> Result<&[u8; 32], String> {
        if let Some(key) = self.key.get() {
            return Ok(key);
        }
        let key = self.unlock(create)?;
        Ok(self.key.get_or_init(|| key))
    }

    fn unlock(&self, create: bool) -> Result<[u8; 32], String> {
        // Only a confirmed missing entry can justify creating a new key.
        let entry = keyring::v1::Entry::new(SERVICE, ACCOUNT);
        if let Ok(entry) = &entry {
            match entry.get_password() {
                Ok(stored) => {
                    return base64::engine::general_purpose::STANDARD
                        .decode(stored.trim())
                        .ok()
                        .and_then(|bytes| bytes.try_into().ok())
                        .ok_or_else(|| "Invalid Paper Reader keychain entry.".into());
                }
                Err(keyring::v1::Error::NoEntry) => {}
                Err(error) => return Err(format!("Could not access the Paper Reader keychain item: {error}")),
            }
        }
        match fs::read(&self.path) {
            Ok(raw) => return raw.try_into().map_err(|_| "Invalid local key file.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        if !create {
            return Err("The key for the saved credentials is missing.".into());
        }
        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        if let Ok(entry) = entry {
            let encoded = base64::engine::general_purpose::STANDARD.encode(key);
            entry.set_password(&encoded).map_err(|e| e.to_string())?;
        } else {
            use std::io::Write;
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            options
                .open(&self.path)
                .and_then(|mut file| file.write_all(&key))
                .map_err(|e| e.to_string())?;
        }
        Ok(key)
    }

    pub fn encrypt(&self, plain: &str) -> Result<String, String> {
        let cipher = Aes256Gcm::new_from_slice(self.key(true)?).map_err(|error| error.to_string())?;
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
        let cipher = Aes256Gcm::new_from_slice(self.key(false)?).map_err(|error| error.to_string())?;
        let nonce = Nonce::from_slice(&packed[..12]);
        let plain = cipher
            .decrypt(nonce, &packed[12..])
            .map_err(|_| "Could not read the saved key.".to_string())?;
        String::from_utf8(plain).map_err(|_| "Could not read the saved key.".to_string())
    }
}
