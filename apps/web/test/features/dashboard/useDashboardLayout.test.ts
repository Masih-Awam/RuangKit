import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_HERO_IMAGE,
  isAllowedHeroImageUrl,
  useDashboardLayout,
} from '../../../src/features/dashboard/useDashboardLayout.ts';

describe('useDashboardLayout', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('validates allowed hero image URLs and rejects unsafe schemes', () => {
    expect(isAllowedHeroImageUrl('https://example.com/room.jpg')).toBe(true);
    expect(isAllowedHeroImageUrl('http://192.168.1.5/room.png')).toBe(true);
    expect(isAllowedHeroImageUrl('/assets/room.jpg')).toBe(true);
    expect(isAllowedHeroImageUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedHeroImageUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedHeroImageUrl('//evil.example.com/x.png')).toBe(false);
    expect(isAllowedHeroImageUrl('')).toBe(false);
  });

  it('detaches, reattaches, resets cards and persists custom hero image', () => {
    const { result, unmount } = renderHook(() => useDashboardLayout());
    expect(result.current.isVisible('hero')).toBe(true);
    expect(result.current.hiddenCards).toHaveLength(0);

    act(() => result.current.hideCard('air_co2'));
    act(() => result.current.hideCard('power_load'));
    expect(result.current.isVisible('air_co2')).toBe(false);
    expect(result.current.isVisible('power_load')).toBe(false);
    expect(result.current.hiddenCards.map((c) => c.id)).toEqual(['power_load', 'air_co2']);

    act(() => {
      const bad = result.current.setHeroImage('javascript:alert(1)');
      expect(bad.ok).toBe(false);
      const ok = result.current.setHeroImage('https://example.com/my-room.jpg');
      expect(ok.ok).toBe(true);
    });
    expect(result.current.heroImage).toBe('https://example.com/my-room.jpg');
    expect(result.current.isCustomHeroImage).toBe(true);
    unmount();

    // Re-mounting reads persisted layout & hero image from localStorage
    const remount = renderHook(() => useDashboardLayout());
    expect(remount.result.current.isVisible('air_co2')).toBe(false);
    expect(remount.result.current.heroImage).toBe('https://example.com/my-room.jpg');

    act(() => remount.result.current.showCard('air_co2'));
    expect(remount.result.current.isVisible('air_co2')).toBe(true);

    act(() => {
      remount.result.current.resetCards();
      remount.result.current.resetHeroImage();
    });
    expect(remount.result.current.hiddenCards).toHaveLength(0);
    expect(remount.result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
  });
});
