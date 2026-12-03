use std::sync::Arc;
use std::time::Duration;

use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use chrono::{Duration as ChronoDuration, Utc};

use crate::crypto::{random_secret, token_hash};
use crate::errors::{AppError, AppResult};
use crate::model::{Session, User};
use crate::store::Store;

const ARGON_MEMORY: u32 = 64 * 1024;
const ARGON_ITERATIONS: u32 = 3;
const ARGON_PARALLELISM: u32 = 2;
const ARGON_KEY_LENGTH: usize = 32;

#[derive(Clone)]
pub struct AuthManager {
    store: Store,
    secure_cookies: bool,
    session_ttl: ChronoDuration,
    dummy_hash: Arc<String>,
}

pub struct LoginResult {
    pub token: String,
    pub session: Session,
    pub user: User,
    pub csrf_token: String,
}

impl AuthManager {
    pub fn new(store: Store, secure_cookies: bool) -> Self {
        let dummy_hash =
            hash_password("jeff-invalid-password-placeholder").unwrap_or_else(|_| String::new());
        Self {
            store,
            secure_cookies,
            session_ttl: ChronoDuration::days(30),
            dummy_hash: Arc::new(dummy_hash),
        }
    }

    pub fn secure_cookies(&self) -> bool {
        self.secure_cookies
    }

    pub async fn login(
        &self,
        username: &str,
        password: &str,
        kind: &str,
    ) -> AppResult<LoginResult> {
        let user = match self.store.user_by_username(username).await {
            Ok(user) => user,
            Err(AppError::NotFound) => {
                let _ = verify_password(self.dummy_hash.as_str(), password);
                return Err(AppError::Unauthorized);
            }
            Err(error) => return Err(error),
        };
        if !verify_password(&user.password_hash, password) {
            return Err(AppError::Unauthorized);
        }
        self.create_session(user, kind).await
    }

    /// Creates a session for an already authenticated user. Pairing codes use
    /// this path so a phone can join a local server without the admin password.
    pub async fn session_for_user(&self, user_id: i64, kind: &str) -> AppResult<LoginResult> {
        let user = self.store.user_by_id(user_id).await?;
        self.create_session(user, kind).await
    }

    async fn create_session(&self, user: User, kind: &str) -> AppResult<LoginResult> {
        let raw = random_secret(32);
        let hash = token_hash(&raw);
        let session_id = random_secret(16);
        let expires = Utc::now() + self.session_ttl;
        let session = self
            .store
            .create_session(&session_id, user.id, &hash, kind, expires)
            .await?;
        Ok(LoginResult {
            token: raw,
            session,
            user,
            csrf_token: random_secret(24),
        })
    }

    pub async fn authenticate(&self, raw: &str) -> AppResult<(Session, User)> {
        if raw.is_empty() {
            return Err(AppError::Unauthorized);
        }
        let hash = token_hash(raw);
        let (session, user) = self.store.session_by_token_hash(&hash).await?;
        let _ = self.store.touch_session(&session.id).await;
        Ok((session, user))
    }

    /// Classic email + password login. The account must already exist; a new
    /// email is registered explicitly by the client, never by logging in.
    pub async fn login_with_email(
        &self,
        email: &str,
        password: &str,
        kind: &str,
    ) -> AppResult<LoginResult> {
        let email = normalize_email(email)?;
        let user = match self.store.user_by_email(&email).await {
            Ok(user) => user,
            Err(AppError::NotFound) => {
                let _ = verify_password(self.dummy_hash.as_str(), password);
                return Err(AppError::Unauthorized);
            }
            Err(error) => return Err(error),
        };
        if !verify_password(&user.password_hash, password) {
            return Err(AppError::Unauthorized);
        }
        self.create_session(user, kind).await
    }

    /// Whether an email already belongs to an account (no session, no write).
    pub async fn email_exists(&self, email: &str) -> AppResult<bool> {
        let email = normalize_email(email)?;
        match self.store.user_by_email(&email).await {
            Ok(_) => Ok(true),
            Err(AppError::NotFound) => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// Creates the first account (email + name + password). That account is the
    /// admin; every later account must accept an invite. The session is created
    /// here only after the first account is written.
    pub async fn register_by_email(
        &self,
        email: &str,
        name: &str,
        password: &str,
        kind: &str,
    ) -> AppResult<LoginResult> {
        let email = normalize_email(email)?;
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 60 {
            return Err(AppError::BadRequest(
                "Informe um nome de até 60 caracteres.".into(),
            ));
        }
        let length = password.chars().count();
        if length < 8 {
            return Err(AppError::BadRequest(
                "A senha precisa ter pelo menos 8 caracteres.".into(),
            ));
        }
        if length > 128 {
            return Err(AppError::BadRequest(
                "A senha pode ter no máximo 128 caracteres.".into(),
            ));
        }
        if self.store.user_by_email(&email).await.is_ok() {
            return Err(AppError::Conflict);
        }
        let users = self.store.list_users().await?;
        if !users.is_empty() {
            return Err(AppError::BadRequest(
                "O cadastro é apenas por convite. Peça um link ao admin do time.".into(),
            ));
        }
        let hash = hash_password(password).map_err(|error| AppError::Internal(error.into()))?;
        let role = "admin";
        let user = self
            .store
            .create_email_user(&email, role, name, &hash)
            .await?;
        self.create_session(user, kind).await
    }

    /// Kept for callers that change profile data; there is no session cache
    /// anymore, so the next request already re-reads the row.
    pub async fn invalidate_session_cache(&self, _session_id: &str) {
        // No session cache: the next request reads the row again.
    }

    pub async fn logout(&self, session_id: &str) -> AppResult<()> {
        self.store.delete_session(session_id).await?;
        Ok(())
    }

    pub fn session_ttl(&self) -> Duration {
        Duration::from_secs(30 * 24 * 60 * 60)
    }
}

fn normalize_email(raw: &str) -> AppResult<String> {
    let email = raw.trim().to_lowercase();
    if email.len() > 254 || !email.contains('@') || email.starts_with('@') || email.ends_with('@') {
        return Err(AppError::BadRequest("Informe um e-mail válido.".into()));
    }
    Ok(email)
}

fn argon2() -> Argon2<'static> {
    let params = Params::new(
        ARGON_MEMORY,
        ARGON_ITERATIONS,
        ARGON_PARALLELISM,
        Some(ARGON_KEY_LENGTH),
    )
    .expect("valid argon2 params");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    argon2()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|error| anyhow::anyhow!(error.to_string()))
}

pub fn verify_password(encoded: &str, password: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(encoded) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}
