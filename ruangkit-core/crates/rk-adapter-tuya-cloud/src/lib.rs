//! Bounded, signed Tuya OpenAPI v2 client.

pub mod tuya_cloud;

fn ensure_rustls_crypto_provider() {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    });
}
pub use tuya_cloud::*;
