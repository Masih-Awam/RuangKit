package tuyalocal

import (
	"bytes"
	"crypto/aes"
	"crypto/md5"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"strings"

	"github.com/ruangkit/core/internal/domain"
)

const (
	framePrefix55AA uint32 = 0x000055aa
	frameSuffixAA55 uint32 = 0x0000aa55

	cmdDPQuery    uint32 = 10
	cmdControl    uint32 = 7
	cmdControlNew uint32 = 13
	cmdStatus     uint32 = 8
	cmdHeartbeat  uint32 = 9
)

var tuyaUDPKey = md5.Sum([]byte("yGAdlopoPVldABfn"))

func pkcs7Pad(data []byte, blockSize int) []byte {
	pad := blockSize - (len(data) % blockSize)
	return append(data, bytes.Repeat([]byte{byte(pad)}, pad)...)
}

func pkcs7Unpad(data []byte) ([]byte, error) {
	if len(data) == 0 || len(data)%aes.BlockSize != 0 {
		return nil, errors.New("invalid padded block length")
	}
	pad := int(data[len(data)-1])
	if pad == 0 || pad > aes.BlockSize || pad > len(data) {
		return nil, errors.New("invalid pkcs7 padding")
	}
	for _, b := range data[len(data)-pad:] {
		if int(b) != pad {
			return nil, errors.New("corrupt pkcs7 padding")
		}
	}
	return data[:len(data)-pad], nil
}

func encryptAES128ECB(plaintext, key []byte) ([]byte, error) {
	if len(key) != 16 {
		return nil, errors.New("AES-128 key must be 16 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	padded := pkcs7Pad(plaintext, aes.BlockSize)
	out := make([]byte, len(padded))
	for i := 0; i < len(padded); i += aes.BlockSize {
		block.Encrypt(out[i:i+aes.BlockSize], padded[i:i+aes.BlockSize])
	}
	return out, nil
}

func decryptAES128ECB(ciphertext, key []byte) ([]byte, error) {
	if len(key) != 16 {
		return nil, errors.New("AES-128 key must be 16 bytes")
	}
	if len(ciphertext) == 0 || len(ciphertext)%aes.BlockSize != 0 {
		return nil, errors.New("invalid AES-ECB ciphertext length")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	out := make([]byte, len(ciphertext))
	for i := 0; i < len(ciphertext); i += aes.BlockSize {
		block.Decrypt(out[i:i+aes.BlockSize], ciphertext[i:i+aes.BlockSize])
	}
	return pkcs7Unpad(out)
}

// Encode55AA builds a Tuya v3.1/v3.3 binary LAN TCP packet (0x000055aa ... CRC32 ... 0x0000aa55).
func Encode55AA(seq uint32, cmd uint32, payload []byte, key []byte, version string) ([]byte, error) {
	body := payload
	if version == "3.3" && cmd != cmdDPQuery && cmd != cmdHeartbeat && len(payload) > 0 {
		enc, err := encryptAES128ECB(payload, key)
		if err != nil {
			return nil, err
		}
		header33 := make([]byte, 15)
		copy(header33[:3], []byte("3.3"))
		body = append(header33, enc...)
	} else if version == "3.3" && (cmd == cmdDPQuery || cmd == cmdHeartbeat) && len(payload) > 0 {
		enc, err := encryptAES128ECB(payload, key)
		if err != nil {
			return nil, err
		}
		body = enc
	}

	totalLen := uint32(len(body) + 8) // payload + 4B CRC + 4B suffix
	pkt := make([]byte, 16+len(body)+8)
	binary.BigEndian.PutUint32(pkt[0:4], framePrefix55AA)
	binary.BigEndian.PutUint32(pkt[4:8], seq)
	binary.BigEndian.PutUint32(pkt[8:12], cmd)
	binary.BigEndian.PutUint32(pkt[12:16], totalLen)
	copy(pkt[16:16+len(body)], body)

	crc := crc32.ChecksumIEEE(pkt[:16+len(body)])
	binary.BigEndian.PutUint32(pkt[16+len(body):20+len(body)], crc)
	binary.BigEndian.PutUint32(pkt[20+len(body):24+len(body)], frameSuffixAA55)
	return pkt, nil
}

// Decode55AA extracts command code and JSON payload from a 0x000055aa frame.
func Decode55AA(frame []byte, key []byte) (cmd uint32, jsonPayload map[string]any, consumed int, err error) {
	if len(frame) < 24 {
		return 0, nil, 0, errors.New("incomplete tuya frame")
	}
	if binary.BigEndian.Uint32(frame[0:4]) != framePrefix55AA {
		return 0, nil, 0, errors.New("missing 0x000055aa prefix")
	}
	cmd = binary.BigEndian.Uint32(frame[8:12])
	length := int(binary.BigEndian.Uint32(frame[12:16]))
	totalFrameLen := 16 + length
	if totalFrameLen > len(frame) || length < 8 {
		return 0, nil, 0, errors.New("frame length out of bounds")
	}

	raw := frame[16 : totalFrameLen-8]
	// Return code takes 4 bytes when present
	if len(raw) >= 4 && binary.BigEndian.Uint32(raw[:4]) <= 1 {
		raw = raw[4:]
	}
	if len(raw) == 0 {
		return cmd, map[string]any{}, totalFrameLen, nil
	}

	if bytes.HasPrefix(raw, []byte("3.3")) && len(raw) > 15 {
		raw = raw[15:]
	}

	trimmed := bytes.TrimSpace(raw)
	var plain []byte
	if bytes.HasPrefix(trimmed, []byte("{")) {
		plain = trimmed
	} else {
		dec, decErr := decryptAES128ECB(raw, key)
		if decErr != nil {
			return cmd, nil, totalFrameLen, fmt.Errorf("decrypt error: %w", decErr)
		}
		plain = dec
	}

	s := string(plain)
	start := strings.IndexByte(s, '{')
	end := strings.LastIndexByte(s, '}')
	if start == -1 || end <= start {
		return cmd, map[string]any{}, totalFrameLen, nil
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(s[start:end+1]), &parsed); err != nil {
		return cmd, nil, totalFrameLen, err
	}
	return cmd, parsed, totalFrameLen, nil
}

// ParseUDPBroadcast decodes a Tuya LAN UDP discovery packet on ports 6666/6667.
func ParseUDPBroadcast(pkt []byte) (domain.TuyaDiscoveredDevice, bool) {
	if len(pkt) < 28 {
		return domain.TuyaDiscoveredDevice{}, false
	}
	payload := pkt
	if binary.BigEndian.Uint32(pkt[0:4]) == framePrefix55AA && len(pkt) > 28 {
		payload = pkt[20 : len(pkt)-8]
	}

	var jsonStr string
	if bytes.HasPrefix(bytes.TrimSpace(payload), []byte("{")) {
		jsonStr = string(payload)
	} else {
		dec, err := decryptAES128ECB(payload, tuyaUDPKey[:])
		if err != nil {
			return domain.TuyaDiscoveredDevice{}, false
		}
		jsonStr = string(dec)
	}

	start := strings.IndexByte(jsonStr, '{')
	end := strings.LastIndexByte(jsonStr, '}')
	if start == -1 || end <= start {
		return domain.TuyaDiscoveredDevice{}, false
	}

	var obj map[string]any
	if err := json.Unmarshal([]byte(jsonStr[start:end+1]), &obj); err != nil {
		return domain.TuyaDiscoveredDevice{}, false
	}

	id, _ := obj["gwId"].(string)
	if id == "" {
		id, _ = obj["devId"].(string)
	}
	ip, _ := obj["ip"].(string)
	ver, _ := obj["version"].(string)
	if ver == "" {
		ver = "3.3"
	}
	prodKey, _ := obj["productKey"].(string)
	if id == "" || ip == "" {
		return domain.TuyaDiscoveredDevice{}, false
	}

	return domain.TuyaDiscoveredDevice{
		ID:         id,
		IP:         ip,
		Version:    ver,
		ProductKey: prodKey,
	}, true
}
