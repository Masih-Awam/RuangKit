use super::*;

#[test]
fn ir_lease_is_exclusive_against_writes_and_released_on_drop() {
    let arbiter = Arc::new(DeviceArbiter::default());
    let token = CancellationToken::new();
    let ir = arbiter
        .try_acquire(
            "d_0123456789abcdef01234567",
            OperationKind::IrLearn,
            Some(token.clone()),
        )
        .unwrap();
    for kind in [
        OperationKind::Command,
        OperationKind::RawWrite,
        OperationKind::IrLearn,
        OperationKind::Lifecycle,
    ] {
        assert_eq!(
            arbiter
                .try_acquire("d_0123456789abcdef01234567", kind, None)
                .unwrap_err(),
            ArbiterBusy::IrLearn
        );
    }
    let other = arbiter
        .try_acquire("d_ffffffffffffffffffffffff", OperationKind::RawWrite, None)
        .unwrap();
    assert!(arbiter.cancel_ir("d_0123456789abcdef01234567"));
    assert!(token.is_cancelled());
    drop(ir);
    assert!(!arbiter.is_busy("d_0123456789abcdef01234567"));
    let write = arbiter
        .try_acquire("d_0123456789abcdef01234567", OperationKind::RawWrite, None)
        .unwrap();
    assert_eq!(
        arbiter
            .try_acquire("d_0123456789abcdef01234567", OperationKind::IrLearn, None)
            .unwrap_err(),
        ArbiterBusy::IrLearn
    );
    drop(write);
    drop(other);
}

#[test]
fn lifecycle_epochs_advance_on_acquisition() {
    let arbiter = Arc::new(DeviceArbiter::default());
    let key = "d_0123456789abcdef01234567";
    assert_eq!(arbiter.epoch(key), 0);
    {
        let _lease = arbiter
            .try_acquire(key, OperationKind::Lifecycle, None)
            .unwrap();
        assert_eq!(arbiter.epoch(key), 1);
    }
    assert_eq!(arbiter.epoch(key), 1);
}
