//! Per-canonical-device operation arbiter shared by raw writes, canonical
//! commands, IR learning and lifecycle operations. The arbiter is intentionally
//! lock-free w.r.t. network I/O: leases are short-lived registrations and RAII
//! guards always release on every terminal path.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OperationKind {
    Command,
    RawWrite,
    IrLearn,
    Lifecycle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArbiterBusy {
    IrLearn,
    Device,
}

impl ArbiterBusy {
    pub fn code(self) -> &'static str {
        match self {
            Self::IrLearn => "TUYA_IR_SESSION_BUSY",
            Self::Device => "TUYA_DEVICE_BUSY",
        }
    }
}

#[derive(Debug)]
struct LeaseEntry {
    id: u64,
    kind: OperationKind,
    cancel: Option<CancellationToken>,
}

#[derive(Debug, Default)]
pub struct DeviceArbiter {
    inner: Mutex<ArbiterState>,
}

#[derive(Debug, Default)]
struct ArbiterState {
    next_id: u64,
    leases: HashMap<String, LeaseEntry>,
    epochs: HashMap<String, u64>,
}

#[derive(Debug)]
pub struct OperationLease {
    arbiter: Arc<DeviceArbiter>,
    key: String,
    id: u64,
}

impl Drop for OperationLease {
    fn drop(&mut self) {
        let mut state = self.arbiter.inner.lock().expect("arbiter poisoned");
        if state
            .leases
            .get(&self.key)
            .is_some_and(|entry| entry.id == self.id)
        {
            state.leases.remove(&self.key);
        }
    }
}

impl DeviceArbiter {
    pub fn try_acquire(
        self: &Arc<Self>,
        key: &str,
        kind: OperationKind,
        cancel: Option<CancellationToken>,
    ) -> Result<OperationLease, ArbiterBusy> {
        let mut state = self.inner.lock().expect("arbiter poisoned");
        if let Some(existing) = state.leases.get(key) {
            if existing.kind == OperationKind::IrLearn || kind == OperationKind::IrLearn {
                return Err(ArbiterBusy::IrLearn);
            }
            if existing.kind == OperationKind::Lifecycle || kind == OperationKind::Lifecycle {
                return Err(ArbiterBusy::Device);
            }
            // Command/RawWrite are serialized by CommandLocks; concurrent
            // registration here indicates a caller bypassed that lock.
            return Err(ArbiterBusy::Device);
        }
        state.next_id = state.next_id.wrapping_add(1).max(1);
        let id = state.next_id;
        if kind == OperationKind::Lifecycle {
            *state.epochs.entry(key.to_owned()).or_default() += 1;
        }
        state
            .leases
            .insert(key.to_owned(), LeaseEntry { id, kind, cancel });
        Ok(OperationLease {
            arbiter: Arc::clone(self),
            key: key.to_owned(),
            id,
        })
    }

    pub fn cancel_ir(&self, key: &str) -> bool {
        let state = self.inner.lock().expect("arbiter poisoned");
        if let Some(entry) = state.leases.get(key) {
            if entry.kind == OperationKind::IrLearn {
                if let Some(token) = &entry.cancel {
                    token.cancel();
                    return true;
                }
            }
        }
        false
    }

    pub fn is_ir_active(&self, key: &str) -> bool {
        self.inner
            .lock()
            .expect("arbiter poisoned")
            .leases
            .get(key)
            .is_some_and(|entry| entry.kind == OperationKind::IrLearn)
    }

    pub fn has_ir_leases(&self) -> bool {
        self.inner
            .lock()
            .expect("arbiter poisoned")
            .leases
            .values()
            .any(|entry| entry.kind == OperationKind::IrLearn)
    }

    pub fn is_busy(&self, key: &str) -> bool {
        self.inner
            .lock()
            .expect("arbiter poisoned")
            .leases
            .contains_key(key)
    }

    pub fn epoch(&self, key: &str) -> u64 {
        self.inner
            .lock()
            .expect("arbiter poisoned")
            .epochs
            .get(key)
            .copied()
            .unwrap_or(0)
    }

    pub fn bump_epoch(&self, key: &str) -> u64 {
        let mut state = self.inner.lock().expect("arbiter poisoned");
        let value = state.epochs.entry(key.to_owned()).or_default();
        *value = value.wrapping_add(1);
        *value
    }
}

pub async fn acquire_lifecycle(
    arbiter: &Arc<DeviceArbiter>,
    key: &str,
    timeout: std::time::Duration,
) -> Result<OperationLease, ArbiterBusy> {
    if arbiter.is_ir_active(key) {
        let _ = arbiter.cancel_ir(key);
    }
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match arbiter.try_acquire(key, OperationKind::Lifecycle, None) {
            Ok(lease) => return Ok(lease),
            Err(busy) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(busy);
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        }
    }
}

#[cfg(test)]
#[path = "../../test/operations.rs"]
mod tests;
