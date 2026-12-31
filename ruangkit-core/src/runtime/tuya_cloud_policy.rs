//! Manual-only Tuya Cloud request policy: shared client/token cache, request
//! accounting, cooldown/budget/rate-limit gates and in-flight coalescing.
//! No background task in this module ever initiates a vendor request.

pub(crate) use super::tuya_cloud_failure::CloudFailure;
use crate::registry::{self, CloudPolicyStateRow};
use crate::tuya_cloud::{
    CloudRequestEventKind, CloudRequestHooks, TuyaCloudClient, TuyaCloudError,
};
use crate::AppState;
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Utc};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{watch, Mutex as AsyncMutex};

#[derive(Clone)]
pub(super) struct PendingUsage {
    pub(super) identity: String,
    pub(super) category: &'static str,
    pub(super) attempted: bool,
    pub(super) failed: bool,
    pub(super) blocked: bool,
    pub(super) coalesced: bool,
    pub(super) at: String,
}

type InflightMap = HashMap<String, (u64, watch::Sender<Option<Result<Value, CloudFailure>>>)>;

pub(super) struct RuntimeState {
    identity: String,
    active_revision: Option<i64>,
    day: String,
    month: String,
    daily_budget: Option<u64>,
    daily_attempts: u64,
    cooldown_seconds: u64,
    retry_after_until: Option<DateTime<Utc>>,
    exhausted_code: Option<&'static str>,
    blocked_reason: Option<&'static str>,
    last_refresh_at: Option<DateTime<Utc>>,
    last_successful_refresh_at: Option<DateTime<Utc>>,
    last_refresh_error_code: Option<String>,
    last_refresh_error_at: Option<DateTime<Utc>>,
    pub(super) pending: Vec<PendingUsage>,
    inflight: InflightMap,
    active_scopes: std::collections::HashSet<String>,
    next_inflight: u64,
}

impl Default for RuntimeState {
    fn default() -> Self {
        let now = Utc::now();
        Self {
            identity: String::new(),
            active_revision: None,
            day: day_key(now),
            month: month_key(now),
            daily_budget: None,
            daily_attempts: 0,
            cooldown_seconds: 5,
            retry_after_until: None,
            exhausted_code: None,
            blocked_reason: None,
            last_refresh_at: None,
            last_successful_refresh_at: None,
            last_refresh_error_code: None,
            last_refresh_error_at: None,
            pending: Vec::new(),
            inflight: HashMap::new(),
            active_scopes: std::collections::HashSet::new(),
            next_inflight: 1,
        }
    }
}

impl RuntimeState {
    fn tick(&mut self, now: DateTime<Utc>) {
        let day = day_key(now);
        let month = month_key(now);
        if day != self.day {
            self.day = day;
            self.daily_attempts = 0;
            self.month = month;
        }
        if let Some(until) = self.retry_after_until {
            if until <= now {
                self.retry_after_until = None;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        identity: &str,
        category: &'static str,
        attempted: bool,
        failed: bool,
        blocked: bool,
        coalesced: bool,
        now: DateTime<Utc>,
    ) {
        self.pending.push(PendingUsage {
            identity: identity.to_owned(),
            category,
            attempted,
            failed,
            blocked,
            coalesced,
            at: now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        });
    }
}

struct CachedClient {
    revision: i64,
    identity: String,
    client: Arc<TuyaCloudClient>,
    uid: String,
    region: String,
}

pub struct CloudPolicy {
    pub(super) inner: Arc<CloudPolicyInner>,
}

pub(super) struct CloudPolicyInner {
    client: AsyncMutex<Option<CachedClient>>,
    pub(super) runtime: StdMutex<RuntimeState>,
}

impl Default for CloudPolicy {
    fn default() -> Self {
        Self {
            inner: Arc::new(CloudPolicyInner {
                client: AsyncMutex::new(None),
                runtime: StdMutex::new(RuntimeState::default()),
            }),
        }
    }
}

pub(crate) struct CloudClientHandle {
    pub client: Arc<TuyaCloudClient>,
    pub uid: String,
    pub region: String,
    pub identity: String,
    pub revision: i64,
    pub cooldown_seconds: u64,
}

pub(super) fn day_key(now: DateTime<Utc>) -> String {
    format!("{:04}-{:02}-{:02}", now.year(), now.month(), now.day())
}

pub(super) fn month_key(now: DateTime<Utc>) -> String {
    format!("{:04}-{:02}", now.year(), now.month())
}

pub(crate) fn config_identity(region: &str, client_id: &str, uid: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(region.as_bytes());
    hasher.update(b"\n");
    hasher.update(client_id.as_bytes());
    hasher.update(b"\n");
    hasher.update(uid.as_bytes());
    let digest = hasher.finalize();
    format!(
        "cloud_{}",
        digest
            .iter()
            .take(16)
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

fn static_exhausted_code(value: &str) -> &'static str {
    match value {
        "TUYA_CLOUD_SUBSCRIPTION_EXPIRED" => "TUYA_CLOUD_SUBSCRIPTION_EXPIRED",
        "TUYA_CLOUD_PERMISSION_DENIED" => "TUYA_CLOUD_PERMISSION_DENIED",
        _ => "TUYA_CLOUD_RATE_LIMITED",
    }
}

pub(super) fn parse_time(value: Option<&str>) -> Option<DateTime<Utc>> {
    value
        .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
        .map(|time| time.with_timezone(&Utc))
}

fn iso(time: Option<DateTime<Utc>>) -> Option<String> {
    time.map(|value| value.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

fn state_row(runtime: &RuntimeState) -> CloudPolicyStateRow {
    CloudPolicyStateRow {
        identity: runtime.identity.clone(),
        retry_after_until: iso(runtime.retry_after_until),
        exhausted_code: runtime.exhausted_code.map(str::to_owned),
        blocked_reason: runtime.blocked_reason.map(str::to_owned),
        last_refresh_at: iso(runtime.last_refresh_at),
        last_successful_refresh_at: iso(runtime.last_successful_refresh_at),
        last_refresh_error_code: runtime.last_refresh_error_code.clone(),
        last_refresh_error_at: iso(runtime.last_refresh_error_at),
    }
}

fn hooks_for(
    inner: &Arc<CloudPolicyInner>,
    identity: String,
    revision: i64,
) -> Arc<CloudRequestHooks> {
    let weak = Arc::downgrade(inner);
    let observer_identity = identity.clone();
    let observer: crate::tuya_cloud::CloudRequestObserver = Arc::new(move |category, kind| {
        let Some(inner) = weak.upgrade() else {
            return;
        };
        let Ok(mut runtime) = inner.runtime.lock() else {
            return;
        };
        let now = Utc::now();
        runtime.tick(now);
        let name = category.as_str();
        match kind {
            CloudRequestEventKind::Attempted => {
                runtime.push(&observer_identity, name, true, false, false, false, now);
                if runtime.identity == observer_identity {
                    runtime.daily_attempts = runtime.daily_attempts.saturating_add(1);
                }
            }
            CloudRequestEventKind::Succeeded => {}
            CloudRequestEventKind::Failed => {
                runtime.push(&observer_identity, name, false, true, false, false, now);
            }
        }
    });
    let gate_weak = Arc::downgrade(inner);
    let gate_identity = identity;
    let gate: crate::tuya_cloud::CloudRequestGate = Arc::new(move |category| {
        let Some(inner) = gate_weak.upgrade() else {
            return Err(TuyaCloudError::PolicyBlocked(
                "TUYA_CLOUD_POLICY_UNAVAILABLE",
            ));
        };
        let Ok(mut runtime) = inner.runtime.lock() else {
            return Err(TuyaCloudError::PolicyBlocked(
                "TUYA_CLOUD_POLICY_UNAVAILABLE",
            ));
        };
        let now = Utc::now();
        runtime.tick(now);
        if runtime.active_revision != Some(revision) || runtime.identity != gate_identity {
            return Err(TuyaCloudError::PolicyBlocked("TUYA_CLOUD_CONFIG_CHANGED"));
        }
        if runtime.retry_after_until.is_some() {
            runtime.push(
                &gate_identity,
                category.as_str(),
                false,
                false,
                true,
                false,
                now,
            );
            return Err(TuyaCloudError::PolicyBlocked("TUYA_CLOUD_RETRY_AFTER"));
        }
        if let Some(code) = runtime.exhausted_code {
            runtime.push(
                &gate_identity,
                category.as_str(),
                false,
                false,
                true,
                false,
                now,
            );
            return Err(TuyaCloudError::PolicyBlocked(code));
        }
        if runtime
            .daily_budget
            .is_some_and(|budget| runtime.daily_attempts >= budget)
        {
            runtime.push(
                &gate_identity,
                category.as_str(),
                false,
                false,
                true,
                false,
                now,
            );
            return Err(TuyaCloudError::PolicyBlocked(
                "TUYA_CLOUD_LOCAL_BUDGET_EXHAUSTED",
            ));
        }
        Ok(())
    });
    Arc::new(CloudRequestHooks { observer, gate })
}

impl CloudPolicy {
    pub(crate) async fn client(&self, state: &AppState) -> Result<CloudClientHandle, String> {
        let mut cache = self.inner.client.lock().await;
        let (
            region,
            client_id,
            uid,
            enabled,
            encrypted_secret,
            revision,
            local_budget,
            cooldown_seconds,
        ) = {
            let db = state.db.lock().await;
            db.query_row(
                "SELECT region,client_id,uid,enabled,client_secret,config_revision,local_daily_budget,refresh_cooldown_seconds FROM tuya_cloud_config WHERE id='default'",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, Option<i64>>(6)?,
                        row.get::<_, i64>(7)?,
                    ))
                },
            )
            .map_err(|_| "Tuya Cloud credentials are not configured".to_owned())?
        };
        if enabled == 0 {
            return Err("Tuya Cloud is disabled".to_owned());
        }
        let identity = config_identity(&region, &client_id, &uid);
        if let Some(cached) = cache.as_ref() {
            if cached.revision == revision && cached.identity == identity {
                let cooldown = self
                    .inner
                    .runtime
                    .lock()
                    .ok()
                    .map(|rt| rt.cooldown_seconds)
                    .unwrap_or(cooldown_seconds.clamp(0, 3600) as u64);
                return Ok(CloudClientHandle {
                    client: Arc::clone(&cached.client),
                    uid: cached.uid.clone(),
                    region: cached.region.clone(),
                    identity,
                    revision,
                    cooldown_seconds: cooldown,
                });
            }
        }
        flush_usage(state).await;
        let secret = state
            .secrets
            .decrypt(&encrypted_secret)
            .map_err(|_| "Tuya Cloud credential cannot be decrypted".to_owned())?;
        let hooks = hooks_for(&self.inner, identity.clone(), revision);
        let client = crate::runtime::adapters::build_cloud_client(
            &region,
            client_id,
            secrecy::SecretString::new(secret.into()),
            hooks,
        )?;
        let now = Utc::now();
        let day = day_key(now);
        let month = month_key(now);
        let budget = local_budget
            .map(|value| value.max(0) as u64)
            .or_else(|| {
                std::env::var("CORE_TUYA_CLOUD_DAILY_BUDGET")
                    .ok()
                    .and_then(|value| value.trim().parse::<u64>().ok())
            })
            .filter(|value| *value > 0);
        let (stored_state, attempts) = {
            let db = state.db.lock().await;
            let stored = registry::load_cloud_policy_state(&db, &identity)
                .ok()
                .flatten();
            let attempts = registry::cloud_usage_attempts_for_day(&db, &identity, &day)
                .unwrap_or(0)
                .max(0) as u64;
            (stored, attempts)
        };
        let handle = CloudClientHandle {
            client: Arc::clone(&client),
            uid: uid.clone(),
            region: region.clone(),
            identity: identity.clone(),
            revision,
            cooldown_seconds: cooldown_seconds.clamp(0, 3600) as u64,
        };
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            runtime.identity = identity.clone();
            runtime.active_revision = Some(revision);
            runtime.day = day;
            runtime.month = month;
            runtime.daily_budget = budget;
            runtime.daily_attempts = attempts;
            runtime.cooldown_seconds = handle.cooldown_seconds;
            runtime.retry_after_until = parse_time(
                stored_state
                    .as_ref()
                    .and_then(|row| row.retry_after_until.as_deref()),
            );
            runtime.exhausted_code = stored_state
                .as_ref()
                .and_then(|row| row.exhausted_code.as_deref())
                .map(static_exhausted_code);
            runtime.blocked_reason = stored_state
                .as_ref()
                .and_then(|row| row.blocked_reason.as_deref())
                .map(static_exhausted_code);
            runtime.last_refresh_at = parse_time(
                stored_state
                    .as_ref()
                    .and_then(|row| row.last_refresh_at.as_deref()),
            );
            runtime.last_successful_refresh_at = parse_time(
                stored_state
                    .as_ref()
                    .and_then(|row| row.last_successful_refresh_at.as_deref()),
            );
            runtime.last_refresh_error_code = stored_state
                .as_ref()
                .and_then(|row| row.last_refresh_error_code.clone());
            runtime.last_refresh_error_at = parse_time(
                stored_state
                    .as_ref()
                    .and_then(|row| row.last_refresh_error_at.as_deref()),
            );
            runtime.tick(now);
        }
        *cache = Some(CachedClient {
            revision,
            identity,
            client,
            uid,
            region,
        });
        Ok(handle)
    }

    pub(crate) async fn clear_for_config_change(&self, state: &AppState) {
        flush_usage(state).await;
        let mut cache = self.inner.client.lock().await;
        cache.take();
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            runtime.active_revision = None;
            runtime.retry_after_until = None;
            runtime.exhausted_code = None;
            runtime.blocked_reason = None;
            runtime.daily_attempts = 0;
            runtime.daily_budget = None;
            runtime.last_refresh_at = None;
            runtime.last_successful_refresh_at = None;
            runtime.last_refresh_error_code = None;
            runtime.last_refresh_error_at = None;
        }
        let db = state.db.lock().await;
        let _ = registry::clear_cloud_policy_state(&db);
    }

    pub(crate) async fn clear_exhausted_guard(&self, state: &AppState) {
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            runtime.exhausted_code = None;
            runtime.blocked_reason = None;
        }
        let rows = self.current_state_row();
        if let Some(row) = rows {
            let db = state.db.lock().await;
            let _ = registry::save_cloud_policy_state(&db, &row);
        }
    }

    fn current_state_row(&self) -> Option<CloudPolicyStateRow> {
        let runtime = self.inner.runtime.lock().ok()?;
        if runtime.identity.is_empty() {
            return None;
        }
        Some(state_row(&runtime))
    }

    pub(crate) fn check_refresh_cooldown(
        &self,
        handle: &CloudClientHandle,
        force: bool,
    ) -> Result<(), CloudFailure> {
        if force {
            return Ok(());
        }
        let Ok(mut runtime) = self.inner.runtime.lock() else {
            return Ok(());
        };
        let now = Utc::now();
        runtime.tick(now);
        if let Some(last) = runtime.last_refresh_at {
            let next = last + ChronoDuration::seconds(handle.cooldown_seconds as i64);
            if next > now {
                runtime.push(&handle.identity, "status", false, false, true, false, now);
                return Err(CloudFailure::cooldown(next));
            }
        }
        Ok(())
    }

    pub(crate) fn mark_refresh_result(
        &self,
        identity: &str,
        revision: i64,
        success: bool,
        error: Option<&CloudFailure>,
    ) {
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            let now = Utc::now();
            runtime.tick(now);
            if runtime.identity == identity && runtime.active_revision == Some(revision) {
                runtime.last_refresh_at = Some(now);
                if success {
                    runtime.last_successful_refresh_at = Some(now);
                    runtime.last_refresh_error_code = None;
                    runtime.last_refresh_error_at = None;
                } else {
                    runtime.last_refresh_error_code = error.map(|value| value.code.to_owned());
                    runtime.last_refresh_error_at = Some(now);
                }
            }
        }
    }

    pub(crate) async fn persist_state(&self, state: &AppState, identity: &str, revision: i64) {
        let row = {
            let Ok(runtime) = self.inner.runtime.lock() else {
                return;
            };
            if runtime.identity != identity || runtime.active_revision != Some(revision) {
                return;
            }
            state_row(&runtime)
        };
        let db = state.db.lock().await;
        let _ = registry::save_cloud_policy_state(&db, &row);
    }

    pub(crate) async fn note_tuya_error(
        &self,
        state: &AppState,
        handle: &CloudClientHandle,
        error: &TuyaCloudError,
    ) {
        let now = Utc::now();
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            runtime.tick(now);
            if runtime.identity == handle.identity
                && runtime.active_revision == Some(handle.revision)
            {
                match error {
                    TuyaCloudError::RateLimited { retry_after_secs } => match retry_after_secs {
                        Some(seconds) => {
                            runtime.retry_after_until =
                                Some(now + ChronoDuration::seconds(*seconds as i64));
                        }
                        None => {
                            runtime.exhausted_code = Some("TUYA_CLOUD_RATE_LIMITED");
                            runtime.blocked_reason = Some("TUYA_CLOUD_RATE_LIMITED");
                        }
                    },
                    TuyaCloudError::Api { classification, .. }
                        if *classification == "subscription_expired" =>
                    {
                        runtime.exhausted_code = Some("TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
                        runtime.blocked_reason = Some("TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
                    }
                    TuyaCloudError::Api { classification, .. }
                        if *classification == "permission_denied" =>
                    {
                        runtime.exhausted_code = Some("TUYA_CLOUD_PERMISSION_DENIED");
                        runtime.blocked_reason = Some("TUYA_CLOUD_PERMISSION_DENIED");
                    }
                    _ => {}
                }
            }
        }
        self.persist_state(state, &handle.identity, handle.revision)
            .await;
    }

    pub(crate) fn try_scope(
        &self,
        key: &str,
        category: &'static str,
        identity: &str,
    ) -> Result<PolicyScopeGuard, CloudFailure> {
        let Ok(mut runtime) = self.inner.runtime.lock() else {
            return Err(CloudFailure::cancelled());
        };
        if !runtime.active_scopes.insert(key.to_owned()) {
            runtime.push(identity, category, false, false, true, false, Utc::now());
            let mut failure = CloudFailure::new(
                429,
                "Tuya Cloud operation already in progress",
                "TUYA_CLOUD_OPERATION_IN_PROGRESS",
                "An identical Cloud operation is already running; no extra vendor request was started",
                "policy",
                true,
            );
            failure.retry_after_seconds = Some(5);
            failure.next_allowed_at = Some(
                (Utc::now() + ChronoDuration::seconds(5))
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            );
            return Err(failure);
        }
        Ok(PolicyScopeGuard {
            inner: Arc::clone(&self.inner),
            key: key.to_owned(),
        })
    }

    pub(crate) async fn coalesced<F, Fut>(
        &self,
        key: String,
        category: &'static str,
        identity: String,
        action: F,
    ) -> Result<Value, CloudFailure>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<Value, CloudFailure>>,
    {
        let mut rx_waiter = None;
        let mut guard = None;
        {
            let Ok(mut runtime) = self.inner.runtime.lock() else {
                return Err(CloudFailure::cancelled());
            };
            if let Some((_, tx)) = runtime.inflight.get(&key) {
                let rx = tx.subscribe();
                rx_waiter = Some(rx);
                runtime.push(&identity, category, false, false, false, true, Utc::now());
            } else {
                let id = runtime.next_inflight;
                runtime.next_inflight = runtime.next_inflight.wrapping_add(1);
                let (tx, rx) = watch::channel(None);
                let _ = rx;
                runtime.inflight.insert(key.clone(), (id, tx.clone()));
                guard = Some(InflightGuard {
                    inner: Arc::clone(&self.inner),
                    key,
                    id,
                    tx,
                    completed: false,
                });
            }
        }
        if let Some(mut rx) = rx_waiter {
            let value = rx
                .wait_for(|slot| slot.is_some())
                .await
                .ok()
                .and_then(|slot| slot.clone())
                .unwrap_or_else(|| Err(CloudFailure::cancelled()));
            return value;
        }
        let Some(guard) = guard else {
            return Err(CloudFailure::cancelled());
        };
        let result = action().await;
        guard.complete(result.clone());
        result
    }
}

pub(crate) struct PolicyScopeGuard {
    inner: Arc<CloudPolicyInner>,
    key: String,
}

impl Drop for PolicyScopeGuard {
    fn drop(&mut self) {
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            runtime.active_scopes.remove(&self.key);
        }
    }
}

struct InflightGuard {
    inner: Arc<CloudPolicyInner>,
    key: String,
    id: u64,
    tx: watch::Sender<Option<Result<Value, CloudFailure>>>,
    completed: bool,
}

impl InflightGuard {
    fn complete(mut self, result: Result<Value, CloudFailure>) {
        self.completed = true;
        let _ = self.tx.send(Some(result));
        if let Ok(mut runtime) = self.inner.runtime.lock() {
            if runtime
                .inflight
                .get(&self.key)
                .is_some_and(|(id, _)| *id == self.id)
            {
                runtime.inflight.remove(&self.key);
            }
        }
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if !self.completed {
            let _ = self.tx.send(Some(Err(CloudFailure::cancelled())));
            if let Ok(mut runtime) = self.inner.runtime.lock() {
                if runtime
                    .inflight
                    .get(&self.key)
                    .is_some_and(|(id, _)| *id == self.id)
                {
                    runtime.inflight.remove(&self.key);
                }
            }
        }
    }
}

pub(crate) use super::tuya_cloud_usage::{flush_usage, usage_summary, usage_summary_locked};
