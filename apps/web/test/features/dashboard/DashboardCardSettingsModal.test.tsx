// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as authClient from '../../../src/shared/infrastructure/authClient.ts';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DashboardCardSettingsModal } from '../../../src/features/dashboard/DashboardCardSettingsModal.tsx';
import {
  DEFAULT_HERO_IMAGE,
  MAX_HERO_IMAGE_BYTES,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

const state = createMockAppState();
const heroWidget = state.widgets.find((widget) => widget.id === 'wid-2')!;

function renderModal(
  overrides: Partial<React.ComponentProps<typeof DashboardCardSettingsModal>> = {}
) {
  const props: React.ComponentProps<typeof DashboardCardSettingsModal> = {
    cardId: 'hero',
    state,
    heroImage: '/assets/current.jpg',
    isCustomHeroImage: true,
    onSetHeroImage: vi.fn(() => ({ ok: true as const })),
    onResetHeroImage: vi.fn(),
    onUpdateWidget: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<DashboardCardSettingsModal {...props} />) };
}

describe('DashboardCardSettingsModal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('stages hero image URL changes locally and discards them on Cancel', () => {
    const { props } = renderModal();
    expect(screen.getByRole('dialog', { name: 'Home Climate settings' })).toBeInTheDocument();
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute('src', '/assets/current.jpg');

    const input = screen.getByLabelText('Custom hero image URL');
    const useUrl = screen.getByRole('button', { name: 'Use URL' });
    expect(useUrl).toBeDisabled();

    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Use an https://');

    fireEvent.change(input, { target: { value: 'https://example.com/room.jpg' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Content Security Policy');

    fireEvent.change(input, { target: { value: '/assets/room.jpg' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute('src', '/assets/room.jpg');
    expect(props.onSetHeroImage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onSetHeroImage).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('applies hero photo draft changes or reset only when confirmed', () => {
    const onSetHeroImage = vi.fn(() => ({ ok: true as const }));
    const onResetHeroImage = vi.fn();
    const first = renderModal({ onSetHeroImage, onResetHeroImage });

    fireEvent.change(screen.getByLabelText('Custom hero image URL'), {
      target: { value: '/assets/room.jpg' },
    });
    fireEvent.submit(screen.getByLabelText('Custom hero image URL').closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'Apply Settings' }));
    expect(onSetHeroImage).toHaveBeenCalledWith('/assets/room.jpg');
    expect(onResetHeroImage).not.toHaveBeenCalled();
    first.unmount();

    renderModal({
      heroImage: '/assets/custom.jpg',
      isCustomHeroImage: true,
      onSetHeroImage,
      onResetHeroImage,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Photo' }));
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute('src', DEFAULT_HERO_IMAGE);
    fireEvent.click(screen.getByRole('button', { name: 'Apply Settings' }));
    expect(onResetHeroImage).toHaveBeenCalledTimes(1);
  });

  it('validates climate binding and persists optional room sensor selection', () => {
    const onSetClimateConfig = vi.fn();
    const customState = createMockAppState({
      cores: [{ ...state.cores[0], id: 'core-1', name: 'Home Core', status: 'connected' }],
      devices: [
        {
          id: 'dev-sensor',
          coreId: 'core-1',
          roomId: 'room-1',
          name: 'Bedroom Temp',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T20:00:00Z',
          metrics: { temperature: 25.4 },
        },
      ],
    });
    renderModal({
      state: customState,
      onSetClimateConfig,
    });

    // Unconfigured state keeps Unbound selected and shows empty candidate message.
    expect(
      screen.getByText('No climate or IR devices found across your Cores.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('combobox', { name: 'Temperature sensor' }));
    fireEvent.click(screen.getByRole('option', { name: 'Home Core · Bedroom Temp (°C)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply Settings' }));
    expect(onSetClimateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceKind: 'none',
        sensorDeviceId: 'dev-sensor',
      })
    );
  });

  it('derives routing from searched device across Cores, shows unsupported reasons, and offers IR setup action', async () => {
    vi.spyOn(authClient, 'listTuyaIrRemotesRequest').mockResolvedValue({
      remotes: [],
      remoteCount: 0,
    } as unknown as Awaited<ReturnType<typeof authClient.listTuyaIrRemotesRequest>>);
    const onSetClimateConfig = vi.fn();
    const onOpenDevices = vi.fn();
    const manyExtras = Array.from({ length: 200 }, (_, idx) => ({
      id: `dev-extra-${idx}`,
      coreId: 'core-2',
      roomId: 'room-1',
      name: `Extra Climate ${idx}`,
      category: 'climate' as const,
      protocol: 'zigbee2mqtt' as const,
      capabilities: [
        { id: 'target_temperature', kind: 'property', access: 'read_write', valueType: 'number', deviceClass: 'thermostat' },
      ],
      isOn: false,
      isFavorite: false,
      online: true,
      lastSeen: new Date().toISOString(),
    }));
    const multiState = createMockAppState({
      cores: [
        { ...state.cores[0], id: 'core-1', name: 'WSL2 Core', status: 'connected' },
        { ...state.cores[0], id: 'core-2', name: 'Windows Core', status: 'connected' },
      ],
      devices: [
        {
          id: 'dev-cloud-ir',
          coreId: 'core-1',
          roomId: 'room-1',
          name: 'IR AC Rumah',
          category: 'switches',
          protocol: 'tuya_cloud',
          tuyaMode: 'cloud',
          tuyaCategory: 'wnykq',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          capabilities: [],
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
        },
        {
          id: 'dev-ir-1',
          coreId: 'core-1',
          roomId: 'room-1',
          name: 'Tuya bgnl',
          category: 'switches',
          protocol: 'tuya_local',
          tuyaMode: 'local',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
        },
        ...manyExtras,
      ],
    });
    renderModal({
      state: multiState,
      token: 'tok',
      onSetClimateConfig,
      onOpenDevices,
    });

    // CP04: 200+ candidates use shared Pagination (12 per page by default) instead of a hard cap.
    expect(screen.getByRole('navigation', { name: 'Control device candidates pagination' })).toBeInTheDocument();
    expect(screen.getByText('202 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Showing 13–24')).toBeInTheDocument();

    // Unsupported Cloud Smart IR is shown disabled with explicit reason.
    fireEvent.change(screen.getByLabelText('Search control devices'), {
      target: { value: 'IR AC Rumah' },
    });
    const cloudBtn = screen.getByRole('option', { name: /IR AC Rumah/ });
    expect(cloudBtn).toBeDisabled();
    expect(screen.getByText(/Cloud IR is unsupported/)).toBeInTheDocument();

    // Searching across Cores finds Local IR blaster and derives IR routing + shows setup action when 0 remotes exist.
    fireEvent.change(screen.getByLabelText('Search control devices'), {
      target: { value: 'bgnl' },
    });
    const localBtn = screen.getByRole('option', { name: /Tuya bgnl/ });
    expect(localBtn).toBeEnabled();
    expect(localBtn).toHaveTextContent('Local IR');
    expect(localBtn).toHaveTextContent('Local · WSL2 Core · Online');
    fireEvent.click(localBtn);

    expect(await screen.findByText(/No learned IR remotes on Tuya bgnl yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Devices to Learn IR' }));
    expect(onOpenDevices).toHaveBeenCalledTimes(1);
  });

  it('blocks applying an IR binding when remote compatibility cannot be verified (F11)', () => {
    const onSetClimateConfig = vi.fn();
    const irState = createMockAppState({
      cores: [{ ...state.cores[0], id: 'core-1', name: 'Home Core', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          coreId: 'core-1',
          roomId: 'room-1',
          name: 'IR Blaster',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
        },
      ],
    });
    renderModal({
      state: irState,
      token: null,
      climateConfig: {
        name: 'Bedroom AC',
        sourceKind: 'ir',
        coreId: 'core-1',
        deviceId: 'dev-ir-1',
        remoteId: 'rem-stale',
        remoteName: 'Deleted Remote',
      },
      onSetClimateConfig,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Apply Settings' }));
    expect(screen.getByText(/Cannot verify IR remote compatibility/)).toBeInTheDocument();
    expect(onSetClimateConfig).not.toHaveBeenCalled();
  });

  it('validates uploaded hero images and keeps the previous preview on decode failure', () => {
    class MockFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = 'data:image/png;base64,AAAA';
        this.onload?.();
      }
    }
    let decodeSucceeds = true;
    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        if (decodeSucceeds) this.onload?.();
        else this.onerror?.();
      }
    }
    vi.stubGlobal('FileReader', MockFileReader);
    vi.stubGlobal('Image', MockImage);
    const onSetHeroImage = vi.fn(() => ({ ok: true as const }));
    renderModal({ onSetHeroImage });
    const input = screen.getByLabelText('Upload hero image');

    fireEvent.change(input, {
      target: { files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })] },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('JPG, PNG, or WebP');

    const svg = new File(['<svg></svg>'], 'vector.svg', { type: 'image/svg+xml' });
    fireEvent.change(input, { target: { files: [svg] } });
    expect(screen.getByRole('alert')).toHaveTextContent('JPG, PNG, or WebP');

    const huge = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(huge, 'size', { value: MAX_HERO_IMAGE_BYTES + 1 });
    fireEvent.change(input, { target: { files: [huge] } });
    expect(screen.getByRole('alert')).toHaveTextContent('2 MB or smaller');

    const valid = new File(['image'], 'room.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [valid] } });
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute(
      'src',
      'data:image/png;base64,AAAA'
    );
    expect(onSetHeroImage).not.toHaveBeenCalled();

    decodeSucceeds = false;
    fireEvent.change(input, { target: { files: [valid] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not decode');
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute(
      'src',
      'data:image/png;base64,AAAA'
    );
  });

  it('blocks Apply Photo while reading and ignores stale FileReader callbacks', () => {
    const pending: Array<{
      result: string | null;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      readAsDataURL: () => void;
    }> = [];
    class PendingFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        pending.push(this);
      }
    }
    class SyncImage {
      onload: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }
    vi.stubGlobal('FileReader', PendingFileReader);
    vi.stubGlobal('Image', SyncImage);
    const onSetHeroImage = vi.fn(() => ({ ok: true as const }));
    renderModal({ onSetHeroImage });
    const input = screen.getByLabelText('Upload hero image');
    const makeFile = (name: string) => new File(['image'], name, { type: 'image/png' });

    fireEvent.change(input, { target: { files: [makeFile('first.png')] } });
    expect(screen.getByRole('status')).toHaveTextContent('Reading the selected image');
    expect(screen.getByRole('button', { name: 'Apply Settings' })).toBeDisabled();

    fireEvent.change(input, { target: { files: [makeFile('second.png')] } });
    expect(pending).toHaveLength(2);
    pending[0].result = 'data:image/png;base64,FIRST';
    act(() => pending[0].onload?.());
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute('src', '/assets/current.jpg');

    pending[1].result = 'data:image/png;base64,SECOND';
    act(() => pending[1].onload?.());
    expect(screen.getByRole('button', { name: 'Apply Settings' })).toBeEnabled();
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute(
      'src',
      'data:image/png;base64,SECOND'
    );
  });

  it('edits widget metadata in the modal with validation and immediate-save distinction', () => {
    const onUpdateWidget = vi.fn();
    const onClose = vi.fn();
    renderModal({ cardId: `widget:${heroWidget.id}`, onUpdateWidget, onClose });
    expect(screen.getByRole('dialog', { name: 'Dimmer settings' })).toBeInTheDocument();
    expect(screen.getByText(/Saves immediately to server/i)).toBeInTheDocument();
    expect(screen.getByText(/Layout Cancel does not undo widget updates/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Widget title'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Title is required.');
    expect(onUpdateWidget).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Widget title'), { target: { value: 'Fan Speed' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Widget accent' }));
    fireEvent.click(screen.getByRole('option', { name: 'coral' }));
    fireEvent.change(screen.getByLabelText('Widget min'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('Widget max'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Max must be greater than Min/i);
    expect(onUpdateWidget).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Widget min'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Widget max'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
    expect(onUpdateWidget).toHaveBeenCalledWith(heroWidget.id, {
      title: 'Fan Speed',
      accent: 'coral',
      min: 10,
      max: 90,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('discards unapplied widget changes on Cancel, closes on Escape, and skips non-configurable cards', () => {
    const onUpdateWidget = vi.fn();
    const onClose = vi.fn();
    const { rerender } = renderModal({
      cardId: `widget:${heroWidget.id}`,
      onUpdateWidget,
      onClose,
    });
    fireEvent.change(screen.getByLabelText('Widget title'), { target: { value: 'Discard me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onUpdateWidget).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <DashboardCardSettingsModal
        cardId="power_load"
        state={state}
        heroImage={DEFAULT_HERO_IMAGE}
        isCustomHeroImage={false}
        onSetHeroImage={vi.fn(() => ({ ok: true as const }))}
        onResetHeroImage={vi.fn()}
        onClose={onClose}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
