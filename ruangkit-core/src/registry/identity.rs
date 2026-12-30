use super::*;

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

// ---------------------------------------------------------------------------
// Core identity
// ---------------------------------------------------------------------------

pub fn ensure_core_id(db: &Connection) -> rusqlite::Result<String> {
    if let Some(existing) = db
        .query_row("SELECT core_id FROM core_identity WHERE id=1", [], |row| {
            row.get::<_, String>(0)
        })
        .optional()?
    {
        return Ok(existing);
    }
    let generated = generate_core_id().map_err(|_| rusqlite::Error::InvalidQuery)?;
    db.execute(
        "INSERT OR IGNORE INTO core_identity(id, core_id, created_at) VALUES(1, ?1, ?2)",
        params![generated, now_iso()],
    )?;
    db.query_row("SELECT core_id FROM core_identity WHERE id=1", [], |row| {
        row.get::<_, String>(0)
    })
}

pub fn regenerate_core_id(db: &Connection) -> Result<String, String> {
    let generated = generate_core_id()?;
    db.execute(
        "INSERT INTO core_identity(id, core_id, created_at) VALUES(1, ?1, ?2) ON CONFLICT(id) DO UPDATE SET core_id=excluded.core_id, created_at=excluded.created_at",
        params![generated, now_iso()],
    )
    .map_err(|error| format!("could not regenerate Core ID: {error}"))?;
    Ok(generated)
}

// ---------------------------------------------------------------------------
// Scoped local credentials
// ---------------------------------------------------------------------------

pub struct IssuedToken {
    pub id: String,
    pub token: String,
    pub scope: PrincipalScope,
}

pub fn issue_token(
    db: &Connection,
    name: &str,
    scope: PrincipalScope,
) -> Result<IssuedToken, String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 128 || name.chars().any(char::is_control) {
        return Err("Token name must be 1-128 printable characters".into());
    }
    use rand::{rngs::OsRng, RngCore};
    let mut random = [0u8; 32];
    OsRng
        .try_fill_bytes(&mut random)
        .map_err(|_| "secure random source unavailable".to_owned())?;
    let token = format!(
        "rkt_{}",
        random
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    );
    let id = format!("tok_{}", uuid::Uuid::new_v4().simple());
    let created_at = now_iso();
    db.execute(
        "INSERT INTO api_tokens(id, name, scope, token_hash, created_at) VALUES(?1, ?2, ?3, ?4, ?5)",
        params![id, name, scope.as_str(), crate::security::sha256(token.as_bytes()), created_at],
    )
    .map_err(|error| format!("could not store token: {error}"))?;
    Ok(IssuedToken { id, token, scope })
}

pub fn list_tokens(db: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = db
        .prepare("SELECT id,name,scope,created_at,last_used_at,revoked_at FROM api_tokens ORDER BY created_at DESC")
        .map_err(|error| format!("could not list tokens: {error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "name": row.get::<_, String>(1)?,
                "scope": row.get::<_, String>(2)?,
                "createdAt": row.get::<_, String>(3)?,
                "lastUsedAt": row.get::<_, Option<String>>(4)?,
                "revokedAt": row.get::<_, Option<String>>(5)?,
            }))
        })
        .map_err(|error| format!("could not list tokens: {error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("could not list tokens: {error}"))
}

pub fn revoke_token(db: &Connection, id: &str) -> Result<bool, String> {
    let changed = db
        .execute(
            "UPDATE api_tokens SET revoked_at=?2 WHERE id=?1 AND revoked_at IS NULL",
            params![id, now_iso()],
        )
        .map_err(|error| format!("could not revoke token: {error}"))?;
    Ok(changed > 0)
}

/// Authenticate a stored scoped token. Only the SHA-256 hash is persisted.
pub fn verify_scoped_token(db: &Connection, candidate: &str) -> Option<(String, PrincipalScope)> {
    if candidate.len() < 16 || candidate.len() > 512 {
        return None;
    }
    let hash = crate::security::sha256(candidate.as_bytes());
    let found: Option<(String, String)> = db
        .query_row(
            "SELECT id, scope FROM api_tokens WHERE token_hash=?1 AND revoked_at IS NULL",
            [hash],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();
    let (id, scope) = found?;
    let _ = db.execute(
        "UPDATE api_tokens SET last_used_at=?2 WHERE id=?1",
        params![id, now_iso()],
    );
    PrincipalScope::parse(&scope).map(|scope| (id, scope))
}

// ---------------------------------------------------------------------------
// Device registry
// ---------------------------------------------------------------------------
