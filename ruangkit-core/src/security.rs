use rand::{rngs::OsRng, RngCore};
use secrecy::{ExposeSecret, SecretString};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

pub fn random_core_key() -> Result<String, std::io::Error> {
    let mut bytes = [0u8; 16];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(std::io::Error::other)?;
    Ok(format!("core-{}", hex(&bytes)))
}

pub fn token_matches(candidate: &str, expected: &SecretString) -> bool {
    let candidate = Zeroizing::new(candidate.as_bytes().to_vec());
    candidate
        .as_slice()
        .ct_eq(expected.expose_secret().as_bytes())
        .into()
}

pub fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn verify_sha256(bytes: &[u8], expected: &str) -> bool {
    !expected.is_empty() && sha256(bytes).eq_ignore_ascii_case(expected)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn core_keys_are_128_bit_and_checksum_is_mandatory() {
        assert_eq!(random_core_key().unwrap().len(), 37);
        assert!(!verify_sha256(b"payload", ""));
        assert!(verify_sha256(b"payload", &sha256(b"payload")));
    }
}
