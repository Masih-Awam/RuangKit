//! Tuya LAN framing and authenticated local-protocol primitives.
//!
//! The decoder deliberately retains incomplete TCP frames. It validates framing
//! and bounds before yielding bytes; callers then use `decode_frame` with the
//! negotiated protocol version and key to verify CRC/HMAC/GCM before consuming
//! any payload.

use aes::cipher::{generic_array::GenericArray, BlockDecrypt, BlockEncrypt};
use aes::Aes128;
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes128Gcm, Nonce,
};
use crc32fast::hash as crc32;
use hmac::{Hmac, Mac};
use rand::{rngs::OsRng, RngCore};
use sha2::Sha256;
use std::io;
use tokio_util::codec::Decoder;
use zeroize::Zeroize;

pub const FRAME_55AA: u32 = 0x0000_55aa;
pub const FRAME_6699: u32 = 0x0000_6699;
pub const SUFFIX_55AA: u32 = 0x0000_aa55;
pub const SUFFIX_6699: u32 = 0x0000_9966;

const HEADER_55AA: usize = 16;
const HEADER_6699: usize = 18;
const CRC_AND_SUFFIX: usize = 8;
const HMAC_AND_SUFFIX: usize = 36;
const GCM_NONCE_AND_TAG: usize = 28;
const MAX_FRAME: usize = 1024 * 1024;
const CMD_DP_QUERY: u32 = 0x0a;
const CMD_DP_QUERY_NEW: u32 = 0x10;
const CMD_UPDATEDPS: u32 = 0x12;
const CMD_HEARTBEAT: u32 = 0x09;
const CMD_SESS_KEY_NEG_START: u32 = 0x03;
const CMD_SESS_KEY_NEG_RESP: u32 = 0x04;
const CMD_SESS_KEY_NEG_FINISH: u32 = 0x05;
const CMD_LAN_EXT_STREAM: u32 = 0x40;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TuyaProtocolVersion {
    V33,
    V34,
    V35,
}

impl TuyaProtocolVersion {
    fn is_headerless_command(self, command: u32) -> bool {
        matches!(
            command,
            CMD_DP_QUERY
                | CMD_DP_QUERY_NEW
                | CMD_UPDATEDPS
                | CMD_HEARTBEAT
                | CMD_SESS_KEY_NEG_START
                | CMD_SESS_KEY_NEG_RESP
                | CMD_SESS_KEY_NEG_FINISH
                | CMD_LAN_EXT_STREAM
        )
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TuyaFrame {
    pub prefix: u32,
    pub sequence: u32,
    pub command: u32,
    pub retcode: Option<u32>,
    pub payload: Vec<u8>,
}

/// Streaming frame splitter for 55AA and 6699 TCP streams.
///
/// Authentication is version-specific and happens in `decode_frame`; this
/// decoder only checks safe frame size, known prefix and correct suffix.
pub struct TuyaFrameDecoder {
    max_frame: usize,
}

impl Default for TuyaFrameDecoder {
    fn default() -> Self {
        Self {
            max_frame: MAX_FRAME,
        }
    }
}

impl TuyaFrameDecoder {
    pub fn with_max_frame(max_frame: usize) -> io::Result<Self> {
        if !(HEADER_6699 + GCM_NONCE_AND_TAG + 4..=MAX_FRAME).contains(&max_frame) {
            return Err(invalid_input("invalid Tuya frame limit"));
        }
        Ok(Self { max_frame })
    }
}

impl Decoder for TuyaFrameDecoder {
    type Item = Vec<u8>;
    type Error = io::Error;

    fn decode(&mut self, src: &mut bytes::BytesMut) -> Result<Option<Self::Item>, Self::Error> {
        if src.len() < 4 {
            return Ok(None);
        }
        let prefix = read_u32(&src[..4])?;
        let (header_len, suffix, length_offset, min_body) = match prefix {
            FRAME_55AA => (HEADER_55AA, SUFFIX_55AA, 12, CRC_AND_SUFFIX),
            FRAME_6699 => (HEADER_6699, SUFFIX_6699, 14, GCM_NONCE_AND_TAG),
            _ => return Err(invalid_data("invalid Tuya frame prefix")),
        };
        if src.len() < header_len {
            return Ok(None);
        }
        let body_len = read_u32(&src[length_offset..length_offset + 4])? as usize;
        if body_len < min_body {
            return Err(invalid_data("Tuya frame length is too short"));
        }
        let total = match prefix {
            FRAME_55AA => header_len.checked_add(body_len),
            FRAME_6699 => header_len
                .checked_add(body_len)
                .and_then(|v| v.checked_add(4)),
            _ => None,
        }
        .ok_or_else(|| invalid_data("Tuya frame length overflow"))?;
        if total > self.max_frame {
            return Err(invalid_data("Tuya frame exceeds limit"));
        }
        if src.len() < total {
            return Ok(None);
        }
        let frame = &src[..total];
        if read_u32(&frame[total - 4..])? != suffix {
            return Err(invalid_data("invalid Tuya frame suffix"));
        }
        Ok(Some(src.split_to(total).to_vec()))
    }
}

/// Parse and authenticate a complete frame.
///
/// `has_retcode` is true for device responses. 55AA return codes are clear but
/// HMAC-covered; 6699 return codes are inside the authenticated ciphertext.
pub fn decode_frame(
    version: TuyaProtocolVersion,
    frame: &[u8],
    key: &[u8; 16],
    has_retcode: bool,
) -> io::Result<TuyaFrame> {
    if frame.len() < 4 {
        return Err(invalid_data("incomplete Tuya frame"));
    }
    let prefix = read_u32(&frame[..4])?;
    match (version, prefix) {
        (TuyaProtocolVersion::V33 | TuyaProtocolVersion::V34, FRAME_55AA) => {
            decode_55aa(version, frame, key, has_retcode)
        }
        (TuyaProtocolVersion::V35, FRAME_6699) => decode_6699(frame, key, has_retcode),
        _ => Err(invalid_data(
            "Tuya frame prefix does not match protocol version",
        )),
    }
}

/// Build a CRC32-, HMAC-, or GCM-protected frame for the selected protocol.
pub fn encode_frame(
    version: TuyaProtocolVersion,
    sequence: u32,
    command: u32,
    payload: &[u8],
    key: &[u8; 16],
    retcode: Option<u32>,
) -> io::Result<Vec<u8>> {
    let mut body = Vec::with_capacity(payload.len() + retcode.map_or(0, |_| 4));
    if let Some(code) = retcode {
        body.extend_from_slice(&code.to_be_bytes());
    }
    body.extend_from_slice(payload);
    match version {
        TuyaProtocolVersion::V33 => encode_55aa(sequence, command, &body, None),
        TuyaProtocolVersion::V34 => encode_55aa(sequence, command, &body, Some(key)),
        TuyaProtocolVersion::V35 => encode_6699(sequence, command, &body, key),
    }
}

pub fn encode_application_payload(
    version: TuyaProtocolVersion,
    command: u32,
    plaintext: &[u8],
    key: &[u8; 16],
) -> io::Result<Vec<u8>> {
    match version {
        TuyaProtocolVersion::V33 => {
            let mut encrypted = aes128_ecb_encrypt_padded(key, plaintext)?;
            if !plaintext.is_empty() && !version.is_headerless_command(command) {
                let mut output = version_header(version).to_vec();
                output.append(&mut encrypted);
                Ok(output)
            } else {
                Ok(encrypted)
            }
        }
        TuyaProtocolVersion::V34 => {
            if version.is_headerless_command(command) {
                return aes128_ecb_encrypt_padded(key, plaintext);
            }
            let mut data = version_header(version).to_vec();
            data.extend_from_slice(plaintext);
            aes128_ecb_encrypt_padded(key, &data)
        }
        TuyaProtocolVersion::V35 => {
            if version.is_headerless_command(command) {
                return Ok(plaintext.to_vec());
            }
            let mut data = version_header(version).to_vec();
            data.extend_from_slice(plaintext);
            Ok(data)
        }
    }
}

pub fn decode_application_payload(
    version: TuyaProtocolVersion,
    command: u32,
    payload: &[u8],
    key: &[u8; 16],
) -> io::Result<Vec<u8>> {
    match version {
        TuyaProtocolVersion::V33 => {
            if payload.is_empty() {
                return Ok(Vec::new());
            }
            let ciphertext = if payload.starts_with(b"3.3") {
                if payload.len() < 15 {
                    return Err(invalid_data("truncated Tuya 3.3 version header"));
                }
                &payload[15..]
            } else {
                payload
            };
            aes128_ecb_decrypt_padded(key, ciphertext)
        }
        TuyaProtocolVersion::V34 => {
            if payload.is_empty() {
                return Ok(Vec::new());
            }
            let mut plaintext = aes128_ecb_decrypt_padded(key, payload)?;
            strip_encrypted_version_header(&mut plaintext, version, command)?;
            Ok(plaintext)
        }
        TuyaProtocolVersion::V35 => {
            let mut plaintext = payload.to_vec();
            strip_encrypted_version_header(&mut plaintext, version, command)?;
            Ok(plaintext)
        }
    }
}

/// Stateful client side of Tuya's 3-message 3.4/3.5 session-key negotiation.
///
/// Call `start_payload`, send it in command 0x03, then pass the authenticated
/// command-0x04 payload to `accept_response`. The returned finish payload is for
/// command 0x05; the derived key is usable only after the caller sends it.
pub struct TuyaSessionNegotiator {
    version: TuyaProtocolVersion,
    local_key: [u8; 16],
    client_nonce: [u8; 16],
    device_nonce: Option<[u8; 16]>,
}

impl TuyaSessionNegotiator {
    pub fn new(
        version: TuyaProtocolVersion,
        local_key: [u8; 16],
        client_nonce: [u8; 16],
    ) -> io::Result<Self> {
        if version == TuyaProtocolVersion::V33 {
            return Err(invalid_input(
                "session negotiation requires Tuya 3.4 or 3.5",
            ));
        }
        Ok(Self {
            version,
            local_key,
            client_nonce,
            device_nonce: None,
        })
    }

    pub fn start_payload(&self) -> io::Result<Vec<u8>> {
        match self.version {
            TuyaProtocolVersion::V34 => {
                aes128_ecb_encrypt_padded(&self.local_key, &self.client_nonce)
            }
            TuyaProtocolVersion::V35 => Ok(self.client_nonce.to_vec()),
            TuyaProtocolVersion::V33 => Err(invalid_input("invalid session protocol")),
        }
    }

    /// Verify the device nonce proof and return `(finish_payload, session_key)`.
    pub fn accept_response(&mut self, encrypted_payload: &[u8]) -> io::Result<(Vec<u8>, [u8; 16])> {
        if self.device_nonce.is_some() {
            return Err(invalid_data("Tuya session response was already accepted"));
        }
        let payload = match self.version {
            TuyaProtocolVersion::V34 => {
                aes128_ecb_decrypt_padded(&self.local_key, encrypted_payload)?
            }
            TuyaProtocolVersion::V35 => encrypted_payload.to_vec(),
            TuyaProtocolVersion::V33 => return Err(invalid_input("invalid session protocol")),
        };
        if payload.len() != 48 {
            return Err(invalid_data("invalid Tuya session response length"));
        }
        let device_nonce: [u8; 16] = payload[..16]
            .try_into()
            .map_err(|_| invalid_data("invalid Tuya device nonce"))?;
        verify_hmac(&self.local_key, &self.client_nonce, &payload[16..])?;
        self.device_nonce = Some(device_nonce);
        let finish_proof = hmac_sha256(&self.local_key, &device_nonce);
        let finish_payload = match self.version {
            TuyaProtocolVersion::V34 => aes128_ecb_encrypt_padded(&self.local_key, &finish_proof)?,
            TuyaProtocolVersion::V35 => finish_proof,
            TuyaProtocolVersion::V33 => return Err(invalid_input("invalid session protocol")),
        };
        let session_key = derive_session_key(
            self.version,
            &self.local_key,
            &self.client_nonce,
            &device_nonce,
        )?;
        Ok((finish_payload, session_key))
    }
}

impl Drop for TuyaSessionNegotiator {
    fn drop(&mut self) {
        self.local_key.zeroize();
        self.client_nonce.zeroize();
        if let Some(device_nonce) = self.device_nonce.as_mut() {
            device_nonce.zeroize();
        }
    }
}

pub fn derive_session_key(
    version: TuyaProtocolVersion,
    local_key: &[u8; 16],
    client_nonce: &[u8; 16],
    device_nonce: &[u8; 16],
) -> io::Result<[u8; 16]> {
    if version == TuyaProtocolVersion::V33 {
        return Err(invalid_input(
            "session negotiation requires Tuya 3.4 or 3.5",
        ));
    }
    let mut mixed = [0u8; 16];
    for (out, (client, device)) in mixed
        .iter_mut()
        .zip(client_nonce.iter().zip(device_nonce.iter()))
    {
        *out = client ^ device;
    }
    let result = match version {
        TuyaProtocolVersion::V34 => aes128_ecb_encrypt(local_key, &mut mixed).map(|_| mixed),
        TuyaProtocolVersion::V35 => {
            let encrypted =
                aes_gcm_encrypt(local_key, client_nonce[..12].try_into().unwrap(), &mixed)?;
            if encrypted.len() != 32 {
                return Err(invalid_data("invalid Tuya 3.5 session derivation output"));
            }
            encrypted[..16]
                .try_into()
                .map_err(|_| invalid_data("invalid Tuya 3.5 session key"))
        }
        TuyaProtocolVersion::V33 => unreachable!(),
    };
    mixed.zeroize();
    result
}

pub fn aes128_ecb_encrypt(key: &[u8; 16], input: &mut [u8]) -> io::Result<()> {
    if !input.len().is_multiple_of(16) {
        return Err(invalid_input("AES ECB input must be block aligned"));
    }
    let cipher = Aes128::new(GenericArray::from_slice(key));
    for block in input.as_chunks_mut::<16>().0 {
        cipher.encrypt_block(GenericArray::from_mut_slice(block));
    }
    Ok(())
}

pub fn aes128_ecb_decrypt(key: &[u8; 16], input: &mut [u8]) -> io::Result<()> {
    if input.is_empty() || !input.len().is_multiple_of(16) {
        return Err(invalid_input("AES ECB input must contain complete blocks"));
    }
    let cipher = Aes128::new(GenericArray::from_slice(key));
    for block in input.as_chunks_mut::<16>().0 {
        cipher.decrypt_block(GenericArray::from_mut_slice(block));
    }
    Ok(())
}

pub fn aes128_ecb_encrypt_padded(key: &[u8; 16], input: &[u8]) -> io::Result<Vec<u8>> {
    let pad = 16 - input.len() % 16;
    let mut output = Vec::with_capacity(input.len() + pad);
    output.extend_from_slice(input);
    output.resize(input.len() + pad, pad as u8);
    aes128_ecb_encrypt(key, &mut output)?;
    Ok(output)
}

pub fn aes128_ecb_decrypt_padded(key: &[u8; 16], input: &[u8]) -> io::Result<Vec<u8>> {
    if input.is_empty() || !input.len().is_multiple_of(16) {
        return Err(invalid_data("invalid AES-ECB ciphertext length"));
    }
    let mut output = input.to_vec();
    aes128_ecb_decrypt(key, &mut output)?;
    let pad = *output
        .last()
        .ok_or_else(|| invalid_data("empty AES plaintext"))? as usize;
    if pad == 0 || pad > 16 || pad > output.len() {
        output.zeroize();
        return Err(invalid_data("invalid AES-ECB padding"));
    }
    let start = output.len() - pad;
    if output[start..].iter().any(|byte| *byte as usize != pad) {
        output.zeroize();
        return Err(invalid_data("invalid AES-ECB padding"));
    }
    output.truncate(start);
    Ok(output)
}

pub fn aes_gcm_encrypt(key: &[u8; 16], nonce: &[u8; 12], input: &[u8]) -> io::Result<Vec<u8>> {
    aes_gcm_encrypt_aad(key, nonce, input, &[])
}

pub fn aes_gcm_encrypt_aad(
    key: &[u8; 16],
    nonce: &[u8; 12],
    input: &[u8],
    aad: &[u8],
) -> io::Result<Vec<u8>> {
    Aes128Gcm::new_from_slice(key)
        .map_err(|_| invalid_input("invalid AES-GCM key"))?
        .encrypt(Nonce::from_slice(nonce), Payload { msg: input, aad })
        .map_err(|_| invalid_data("AES-GCM encryption failed"))
}

pub fn aes_gcm_decrypt_aad(
    key: &[u8; 16],
    nonce: &[u8; 12],
    input_and_tag: &[u8],
    aad: &[u8],
) -> io::Result<Vec<u8>> {
    if input_and_tag.len() < 16 {
        return Err(invalid_data("truncated AES-GCM tag"));
    }
    Aes128Gcm::new_from_slice(key)
        .map_err(|_| invalid_input("invalid AES-GCM key"))?
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: input_and_tag,
                aad,
            },
        )
        .map_err(|_| invalid_data("AES-GCM authentication failed"))
}

pub fn hmac_sha256(key: &[u8], payload: &[u8]) -> Vec<u8> {
    let mut mac =
        <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC-SHA256 accepts keys of every size");
    mac.update(payload);
    mac.finalize().into_bytes().to_vec()
}

fn encode_55aa(
    sequence: u32,
    command: u32,
    payload: &[u8],
    hmac_key: Option<&[u8; 16]>,
) -> io::Result<Vec<u8>> {
    let trailer_len = if hmac_key.is_some() {
        HMAC_AND_SUFFIX
    } else {
        CRC_AND_SUFFIX
    };
    let body_len = payload
        .len()
        .checked_add(trailer_len)
        .ok_or_else(|| invalid_input("Tuya payload too large"))?;
    let total = HEADER_55AA
        .checked_add(body_len)
        .ok_or_else(|| invalid_input("Tuya frame too large"))?;
    if total > MAX_FRAME || body_len > u32::MAX as usize {
        return Err(invalid_input("Tuya frame exceeds limit"));
    }
    let mut frame = Vec::with_capacity(total);
    frame.extend_from_slice(&FRAME_55AA.to_be_bytes());
    frame.extend_from_slice(&sequence.to_be_bytes());
    frame.extend_from_slice(&command.to_be_bytes());
    frame.extend_from_slice(&(body_len as u32).to_be_bytes());
    frame.extend_from_slice(payload);
    if let Some(key) = hmac_key {
        let tag = hmac_sha256(key, &frame);
        frame.extend_from_slice(&tag);
    } else {
        let checksum = crc32(&frame);
        frame.extend_from_slice(&checksum.to_be_bytes());
    }
    frame.extend_from_slice(&SUFFIX_55AA.to_be_bytes());
    Ok(frame)
}

fn encode_6699(
    sequence: u32,
    command: u32,
    plaintext: &[u8],
    key: &[u8; 16],
) -> io::Result<Vec<u8>> {
    let encrypted_len = 12usize
        .checked_add(plaintext.len())
        .and_then(|value| value.checked_add(16))
        .ok_or_else(|| invalid_input("Tuya payload too large"))?;
    let total = HEADER_6699
        .checked_add(encrypted_len)
        .and_then(|value| value.checked_add(4))
        .ok_or_else(|| invalid_input("Tuya frame too large"))?;
    if total > MAX_FRAME || encrypted_len > u32::MAX as usize {
        return Err(invalid_input("Tuya frame exceeds limit"));
    }
    let mut frame = Vec::with_capacity(total);
    frame.extend_from_slice(&FRAME_6699.to_be_bytes());
    frame.extend_from_slice(&0u16.to_be_bytes());
    frame.extend_from_slice(&sequence.to_be_bytes());
    frame.extend_from_slice(&command.to_be_bytes());
    frame.extend_from_slice(&(encrypted_len as u32).to_be_bytes());
    let aad = frame[4..HEADER_6699].to_vec();
    let mut nonce = [0u8; 12];
    getrandom_fill(&mut nonce)?;
    let ciphertext = aes_gcm_encrypt_aad(key, &nonce, plaintext, &aad)?;
    frame.extend_from_slice(&nonce);
    frame.extend_from_slice(&ciphertext);
    frame.extend_from_slice(&SUFFIX_6699.to_be_bytes());
    Ok(frame)
}

fn decode_55aa(
    version: TuyaProtocolVersion,
    frame: &[u8],
    key: &[u8; 16],
    has_retcode: bool,
) -> io::Result<TuyaFrame> {
    if frame.len() < HEADER_55AA + CRC_AND_SUFFIX || read_u32(&frame[..4])? != FRAME_55AA {
        return Err(invalid_data("incomplete or invalid 55AA frame"));
    }
    let length = read_u32(&frame[12..16])? as usize;
    if HEADER_55AA.checked_add(length) != Some(frame.len()) {
        return Err(invalid_data("55AA frame length mismatch"));
    }
    if read_u32(&frame[frame.len() - 4..])? != SUFFIX_55AA {
        return Err(invalid_data("invalid 55AA suffix"));
    }
    let trailer_len = match version {
        TuyaProtocolVersion::V33 => CRC_AND_SUFFIX,
        TuyaProtocolVersion::V34 => HMAC_AND_SUFFIX,
        TuyaProtocolVersion::V35 => return Err(invalid_data("wrong protocol for 55AA frame")),
    };
    if length < trailer_len {
        return Err(invalid_data("55AA integrity field is truncated"));
    }
    let integrity_start = frame.len() - trailer_len;
    match version {
        TuyaProtocolVersion::V33 => {
            let supplied = read_u32(&frame[integrity_start..integrity_start + 4])?;
            if crc32(&frame[..integrity_start]) != supplied {
                return Err(invalid_data("Tuya CRC32 mismatch"));
            }
        }
        TuyaProtocolVersion::V34 => {
            let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key)
                .map_err(|_| invalid_input("invalid Tuya HMAC key"))?;
            mac.update(&frame[..integrity_start]);
            mac.verify_slice(&frame[integrity_start..integrity_start + 32])
                .map_err(|_| invalid_data("Tuya HMAC-SHA256 mismatch"))?;
        }
        TuyaProtocolVersion::V35 => unreachable!(),
    }
    let (retcode, payload_start) = if has_retcode {
        if integrity_start < HEADER_55AA + 4 {
            return Err(invalid_data("55AA return code is truncated"));
        }
        (
            Some(read_u32(&frame[HEADER_55AA..HEADER_55AA + 4])?),
            HEADER_55AA + 4,
        )
    } else {
        (None, HEADER_55AA)
    };
    Ok(TuyaFrame {
        prefix: FRAME_55AA,
        sequence: read_u32(&frame[4..8])?,
        command: read_u32(&frame[8..12])?,
        retcode,
        payload: frame[payload_start..integrity_start].to_vec(),
    })
}

fn decode_6699(frame: &[u8], key: &[u8; 16], has_retcode: bool) -> io::Result<TuyaFrame> {
    if frame.len() < HEADER_6699 + GCM_NONCE_AND_TAG + 4 || read_u32(&frame[..4])? != FRAME_6699 {
        return Err(invalid_data("incomplete or invalid 6699 frame"));
    }
    let encrypted_len = read_u32(&frame[14..18])? as usize;
    if HEADER_6699
        .checked_add(encrypted_len)
        .and_then(|value| value.checked_add(4))
        != Some(frame.len())
    {
        return Err(invalid_data("6699 frame length mismatch"));
    }
    if encrypted_len < GCM_NONCE_AND_TAG || read_u32(&frame[frame.len() - 4..])? != SUFFIX_6699 {
        return Err(invalid_data("invalid 6699 frame trailer"));
    }
    let nonce: &[u8; 12] = frame[HEADER_6699..HEADER_6699 + 12]
        .try_into()
        .map_err(|_| invalid_data("invalid 6699 nonce"))?;
    let aad = &frame[4..HEADER_6699];
    let payload_end = frame.len() - 4;
    let mut plaintext =
        aes_gcm_decrypt_aad(key, nonce, &frame[HEADER_6699 + 12..payload_end], aad)?;
    let (retcode, payload_start) = if has_retcode {
        if plaintext.len() < 4 {
            plaintext.zeroize();
            return Err(invalid_data("6699 return code is truncated"));
        }
        let code = read_u32(&plaintext[..4])?;
        (Some(code), 4)
    } else {
        (None, 0)
    };
    let payload = plaintext[payload_start..].to_vec();
    plaintext.zeroize();
    Ok(TuyaFrame {
        prefix: FRAME_6699,
        sequence: read_u32(&frame[6..10])?,
        command: read_u32(&frame[10..14])?,
        retcode,
        payload,
    })
}

fn strip_encrypted_version_header(
    payload: &mut Vec<u8>,
    version: TuyaProtocolVersion,
    command: u32,
) -> io::Result<()> {
    if version.is_headerless_command(command) {
        return Ok(());
    }
    let header = version_header(version);
    if payload.len() < header.len() || !payload.starts_with(&header[..3]) {
        payload.zeroize();
        return Err(invalid_data("encrypted Tuya version header is missing"));
    }
    payload.drain(..header.len());
    Ok(())
}

fn version_header(version: TuyaProtocolVersion) -> [u8; 15] {
    let mut header = [0u8; 15];
    match version {
        TuyaProtocolVersion::V33 => header[..3].copy_from_slice(b"3.3"),
        TuyaProtocolVersion::V34 => header[..3].copy_from_slice(b"3.4"),
        TuyaProtocolVersion::V35 => header[..3].copy_from_slice(b"3.5"),
    }
    header
}

fn verify_hmac(key: &[u8], message: &[u8], expected: &[u8]) -> io::Result<()> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key)
        .map_err(|_| invalid_input("invalid Tuya HMAC key"))?;
    mac.update(message);
    mac.verify_slice(expected)
        .map_err(|_| invalid_data("Tuya session HMAC mismatch"))
}

fn read_u32(bytes: &[u8]) -> io::Result<u32> {
    let value: [u8; 4] = bytes
        .try_into()
        .map_err(|_| invalid_data("truncated Tuya integer"))?;
    Ok(u32::from_be_bytes(value))
}

fn invalid_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn invalid_input(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn getrandom_fill(bytes: &mut [u8]) -> io::Result<()> {
    OsRng
        .try_fill_bytes(bytes)
        .map_err(|_| io::Error::other("secure random source unavailable"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::BytesMut;

    fn key() -> [u8; 16] {
        *b"0123456789abcdef"
    }

    #[test]
    fn decoder_keeps_fragmented_frames_until_complete() {
        let mut decoder = TuyaFrameDecoder::default();
        let packet =
            encode_frame(TuyaProtocolVersion::V33, 7, 8, b"payload", &key(), None).unwrap();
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

        let app =
            encode_application_payload(TuyaProtocolVersion::V34, 7, b"{}", &session_key).unwrap();
        let packet =
            encode_frame(TuyaProtocolVersion::V34, 9, 7, &app, &session_key, Some(0)).unwrap();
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
}
