// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { getSafeDownloadUrl, validateBrokerUrl, validateCoreUrl } from '../../../src/shared/utils/secureUrls.ts';

describe('secure URL validation', () => {
  it('accepts HTTPS and same-origin relative downloads, and safely appends the download query', () => {
    expect(getSafeDownloadUrl('https://downloads.ruangkit.io/core.zip')).toBe('https://downloads.ruangkit.io/core.zip');
    expect(getSafeDownloadUrl('/api/install.sh?channel=stable', true)).toBe('/api/install.sh?channel=stable&download=1');
  });

  it('rejects executable, cleartext, credential-bearing, and protocol-relative download URLs', () => {
    expect(getSafeDownloadUrl('javascript:alert(1)')).toBeNull();
    expect(getSafeDownloadUrl('http://downloads.ruangkit.io/core.zip')).toBeNull();
    expect(getSafeDownloadUrl('//attacker.example/file')).toBeNull();
    expect(getSafeDownloadUrl('https://alice:secret@downloads.ruangkit.io/core.zip')).toBeNull();
  });

  it('validates broker and Core URL schemes and reports cleartext transport', () => {
    expect(validateBrokerUrl('mqtts://broker.example:8883')).toEqual({
      valid: true,
      url: 'mqtts://broker.example:8883',
      secure: true,
    });
    expect(validateBrokerUrl('mqtt://broker.local:1883')).toMatchObject({ valid: true, secure: false });
    expect(validateBrokerUrl('mqtts://alice:pw@broker.example')).toMatchObject({ valid: false });
    expect(validateCoreUrl('javascript:alert(1)')).toMatchObject({ valid: false });
    expect(validateCoreUrl('http://core.local:8787')).toMatchObject({ valid: true, secure: false });
  });
});
