use super::*;
use bytes::BytesMut;

fn key() -> [u8; 16] {
    *b"0123456789abcdef"
}

#[test]
fn decoder_keeps_fragmented_frames_until_complete() {
    let mut decoder = TuyaFrameDecoder::default();
    let packet = encode_frame(TuyaProtocolVersion::V33, 7, 8, b"payload", &key(), None).unwrap();
    let mut bytes = BytesMut::new();
    for chunk in packet.chunks(3) {
        bytes.extend_from_slice(chunk);
        if bytes.len() < packet.len() {
            assert!(decoder.decode(&mut bytes).unwrap().is_none());
        }
    }
    assert_eq!(decoder.decode(&mut bytes).unwrap().unwrap(), packet);
    assert!(bytes.is_empty());
}

#[test]
fn decoder_rejects_bad_prefix_suffix_and_oversized_length() {
    let mut decoder = TuyaFrameDecoder::default();
    let mut bad_prefix = BytesMut::from(&[0, 0, 0, 0][..]);
    assert_eq!(
        decoder.decode(&mut bad_prefix).unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );

    let packet = encode_frame(TuyaProtocolVersion::V33, 1, 2, b"x", &key(), None).unwrap();
    let mut bad_suffix = BytesMut::from(packet.as_slice());
    let end = bad_suffix.len() - 1;
    bad_suffix[end] ^= 0x01;
    assert!(decoder.decode(&mut bad_suffix).is_err());

    let mut too_large = BytesMut::new();
    too_large.extend_from_slice(&FRAME_55AA.to_be_bytes());
    too_large.extend_from_slice(&[0; 8]);
    too_large.extend_from_slice(&((MAX_FRAME as u32) + 1).to_be_bytes());
    assert!(decoder.decode(&mut too_large).is_err());
}

#[test]
fn v33_crc_and_ecb_round_trip_rejects_plaintext_and_tampering() {
    let k = key();
    let body = b"{\"dps\":{\"1\":true}}";
    let encrypted = encode_application_payload(TuyaProtocolVersion::V33, 7, body, &k).unwrap();
    let packet = encode_frame(TuyaProtocolVersion::V33, 2, 7, &encrypted, &k, Some(0)).unwrap();
    let frame = decode_frame(TuyaProtocolVersion::V33, &packet, &k, true).unwrap();
    assert_eq!(frame.retcode, Some(0));
    assert_eq!(
        decode_application_payload(TuyaProtocolVersion::V33, 7, &frame.payload, &k).unwrap(),
        body
    );
    assert!(decode_application_payload(TuyaProtocolVersion::V33, 7, body, &k).is_err());

    let mut tampered = packet;
    tampered[20] ^= 1;
    assert!(decode_frame(TuyaProtocolVersion::V33, &tampered, &k, true).is_err());
}

#[test]
fn v34_session_negotiation_authenticates_response_and_frame_hmac() {
    let local = key();
    let client_nonce = [0x31; 16];
    let device_nonce = [0x92; 16];
    let mut client =
        TuyaSessionNegotiator::new(TuyaProtocolVersion::V34, local, client_nonce).unwrap();
    let start = client.start_payload().unwrap();
    assert_eq!(
        aes128_ecb_decrypt_padded(&local, &start).unwrap(),
        client_nonce
    );

    let mut response = device_nonce.to_vec();
    response.extend_from_slice(&hmac_sha256(&local, &client_nonce));
    let encrypted_response = aes128_ecb_encrypt_padded(&local, &response).unwrap();
    let (finish, session_key) = client.accept_response(&encrypted_response).unwrap();
    assert_eq!(
        aes128_ecb_decrypt_padded(&local, &finish).unwrap(),
        hmac_sha256(&local, &device_nonce)
    );
    assert_eq!(
        session_key,
        derive_session_key(
            TuyaProtocolVersion::V34,
            &local,
            &client_nonce,
            &device_nonce
        )
        .unwrap()
    );

    let app = encode_application_payload(TuyaProtocolVersion::V34, 7, b"{}", &session_key).unwrap();
    let packet = encode_frame(TuyaProtocolVersion::V34, 9, 7, &app, &session_key, Some(0)).unwrap();
    let decoded = decode_frame(TuyaProtocolVersion::V34, &packet, &session_key, true).unwrap();
    assert_eq!(
        decode_application_payload(TuyaProtocolVersion::V34, 7, &decoded.payload, &session_key)
            .unwrap(),
        b"{}"
    );
    let mut changed = packet;
    changed[16] ^= 1;
    assert!(decode_frame(TuyaProtocolVersion::V34, &changed, &session_key, true).is_err());
}

#[test]
fn v35_gcm_frame_authenticates_header_nonce_payload_and_tag() {
    let k = key();
    let payload =
        encode_application_payload(TuyaProtocolVersion::V35, 7, b"{\"dps\":{}}", &k).unwrap();
    let packet = encode_frame(TuyaProtocolVersion::V35, 11, 7, &payload, &k, Some(0)).unwrap();
    let mut decoder = TuyaFrameDecoder::default();
    let mut bytes = BytesMut::from(packet.as_slice());
    let raw = decoder.decode(&mut bytes).unwrap().unwrap();
    let frame = decode_frame(TuyaProtocolVersion::V35, &raw, &k, true).unwrap();
    assert_eq!(frame.sequence, 11);
    assert_eq!(frame.retcode, Some(0));
    assert_eq!(
        decode_application_payload(TuyaProtocolVersion::V35, 7, &frame.payload, &k).unwrap(),
        b"{\"dps\":{}}"
    );

    let mut changed_header = raw.clone();
    changed_header[10] ^= 1;
    assert!(decode_frame(TuyaProtocolVersion::V35, &changed_header, &k, true).is_err());
    let mut changed_tag = raw;
    let tag = changed_tag.len() - 5;
    changed_tag[tag] ^= 1;
    assert!(decode_frame(TuyaProtocolVersion::V35, &changed_tag, &k, true).is_err());
}

#[test]
fn v35_session_derivation_and_response_proof_are_version_specific() {
    let local = key();
    let client_nonce = [4; 16];
    let device_nonce = [5; 16];
    let mut client =
        TuyaSessionNegotiator::new(TuyaProtocolVersion::V35, local, client_nonce).unwrap();
    assert_eq!(client.start_payload().unwrap(), client_nonce);
    let mut response = device_nonce.to_vec();
    response.extend_from_slice(&hmac_sha256(&local, &client_nonce));
    let (finish, session_key) = client.accept_response(&response).unwrap();
    assert_eq!(finish, hmac_sha256(&local, &device_nonce));
    assert_eq!(
        session_key,
        derive_session_key(
            TuyaProtocolVersion::V35,
            &local,
            &client_nonce,
            &device_nonce
        )
        .unwrap()
    );
    assert!(
        client.accept_response(&response).is_err(),
        "session replay must fail closed"
    );
    assert!(TuyaSessionNegotiator::new(TuyaProtocolVersion::V33, local, client_nonce).is_err());
}

#[test]
fn ecb_ciphertext_may_begin_with_json_delimiters_and_empty_control_keeps_header() {
    let k = key();
    let mut found = None;
    for value in 0u8..=u8::MAX {
        let encrypted = aes128_ecb_encrypt_padded(&k, &[value; 16]).unwrap();
        if encrypted.starts_with(b"{") || encrypted.starts_with(b"[") {
            found = Some(encrypted);
            break;
        }
    }
    let cipher = found.expect("find ciphertext beginning with a JSON delimiter");
    assert!(decode_application_payload(TuyaProtocolVersion::V33, 0x0a, &cipher, &k).is_ok());

    for version in [TuyaProtocolVersion::V34, TuyaProtocolVersion::V35] {
        let encoded = encode_application_payload(version, 7, b"", &k).unwrap();
        assert!(!encoded.is_empty());
        assert_eq!(
            decode_application_payload(version, 7, &encoded, &k).unwrap(),
            b""
        );
    }
}

#[test]
fn ecb_padding_is_checked_and_block_helpers_stay_strict() {
    let k = key();
    let cipher = aes128_ecb_encrypt_padded(&k, b"hello").unwrap();
    assert_eq!(aes128_ecb_decrypt_padded(&k, &cipher).unwrap(), b"hello");
    assert!(aes128_ecb_decrypt_padded(&k, &[0; 15]).is_err());
    assert!(aes128_ecb_encrypt(&k, &mut [1; 15]).is_err());
}

#[test]
fn aes_ecb_matches_fips_197_known_answer_vector() {
    let key: [u8; 16] = hex_array("000102030405060708090a0b0c0d0e0f");
    let mut block: [u8; 16] = hex_array("00112233445566778899aabbccddeeff");
    aes128_ecb_encrypt(&key, &mut block).unwrap();
    assert_eq!(block, hex_array("69c4e0d86a7b0430d8cdb78070b4c55a"));
    aes128_ecb_decrypt(&key, &mut block).unwrap();
    assert_eq!(block, hex_array("00112233445566778899aabbccddeeff"));
}

fn hex_array<const N: usize>(value: &str) -> [u8; N] {
    let bytes = (0..N)
        .map(|index| u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).unwrap())
        .collect::<Vec<_>>();
    bytes.try_into().ok().unwrap()
}
