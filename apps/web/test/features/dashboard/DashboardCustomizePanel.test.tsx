// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DashboardCustomizePanel } from '../../../src/features/dashboard/DashboardCustomizePanel.tsx';
import {
  DASHBOARD_CARDS,
  MAX_HERO_IMAGE_BYTES,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import { DASHBOARD_SAVE_ERROR } from '../../../src/features/dashboard/dashboardLayoutStorage.ts';

function renderPanel(overrides: Partial<React.ComponentProps<typeof DashboardCustomizePanel>> = {}) {
  const props: React.ComponentProps<typeof DashboardCustomizePanel> = {
    hiddenCards: DASHBOARD_CARDS.slice(0, 2),
    onShowCard: vi.fn(),
    onResetLayout: vi.fn(),
    onSave: vi.fn(),
    onCancel: vi.fn(),
    isDirty: false,
    saveError: null,
    isCustomHeroImage: false,
    onSetHeroImage: vi.fn(() => ({ ok: true as const })),
    onResetHeroImage: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<DashboardCustomizePanel {...props} />) };
}

describe('DashboardCustomizePanel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows edit actions, hidden cards and save errors without immediate widget mutation actions', () => {
    const { props, rerender } = renderPanel({ isDirty: true, saveError: DASHBOARD_SAVE_ERROR });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(DASHBOARD_SAVE_ERROR);
    expect(screen.getByText('Add Card (2 hidden)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Widget/i })).toBeNull();
    expect(screen.getByText(/Hiding never deletes your widgets, scenes, or devices/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero' }));
    expect(props.onShowCard).toHaveBeenCalledWith('hero');
    fireEvent.click(screen.getByRole('button', { name: /Reset Layout/i }));
    expect(props.onResetLayout).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Save/i }));
    expect(props.onSave).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <DashboardCustomizePanel
        {...props}
        hiddenCards={[]}
        isDirty={false}
        saveError={null}
      />
    );
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/All cards are currently visible/i)).toBeInTheDocument();
  });

  it('validates and applies custom hero image URLs and reset', () => {
    const onSetHeroImage = vi.fn((url: string) =>
      url.startsWith('/') ? ({ ok: true } as const) : ({ ok: false, error: 'bad url' } as const)
    );
    const onResetHeroImage = vi.fn();
    renderPanel({ onSetHeroImage, onResetHeroImage, isCustomHeroImage: true });

    const input = screen.getByLabelText('Custom hero image URL');
    const apply = screen.getByRole('button', { name: 'Apply URL' });
    expect(apply).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSetHeroImage).toHaveBeenCalledWith('javascript:alert(1)');
    expect(screen.getByRole('alert')).toHaveTextContent('bad url');

    fireEvent.change(input, { target: { value: 'https://example.com/room.jpg' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Content Security Policy');
    expect(onSetHeroImage).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: '/assets/room.jpg' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSetHeroImage).toHaveBeenLastCalledWith('/assets/room.jpg');
    expect(input).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Reset Photo' }));
    expect(onResetHeroImage).toHaveBeenCalledTimes(1);
  });

  it('validates uploaded hero images before reading them and rejects undecodable images', () => {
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
    renderPanel({ onSetHeroImage, heroImage: 'data:image/png;base64,PREV' });
    expect(screen.getByAltText('Hero photo preview')).toHaveAttribute(
      'src',
      'data:image/png;base64,PREV'
    );
    const input = screen.getByLabelText('Upload hero image');

    const textFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [textFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent('JPG, PNG, or WebP');
    expect(onSetHeroImage).not.toHaveBeenCalled();

    const svgFile = new File(['<svg></svg>'], 'vector.svg', { type: 'image/svg+xml' });
    fireEvent.change(input, { target: { files: [svgFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent('JPG, PNG, or WebP');
    expect(onSetHeroImage).not.toHaveBeenCalled();

    const hugeFile = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(hugeFile, 'size', { value: MAX_HERO_IMAGE_BYTES + 1 });
    fireEvent.change(input, { target: { files: [hugeFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent('2 MB or smaller');
    expect(onSetHeroImage).not.toHaveBeenCalled();

    const validFile = new File(['image'], 'room.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [validFile] } });
    expect(onSetHeroImage).toHaveBeenCalledWith('data:image/png;base64,AAAA');
    expect(screen.queryByRole('alert')).toBeNull();

    decodeSucceeds = false;
    fireEvent.change(input, { target: { files: [validFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not decode');
    expect(onSetHeroImage).toHaveBeenCalledTimes(1);
  });

  it('offers explicit legacy import without auto-applying it', () => {
    const onImportLegacy = vi.fn();
    const onDismissLegacy = vi.fn();
    const { props, rerender } = renderPanel({
      legacyImportAvailable: true,
      onImportLegacy,
      onDismissLegacy,
    });
    expect(screen.getByText('Legacy card layout found')).toBeInTheDocument();
    expect(screen.getByText(/legacy hero photo is left untouched/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));
    expect(onImportLegacy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDismissLegacy).toHaveBeenCalledTimes(1);

    rerender(<DashboardCustomizePanel {...props} legacyImportAvailable={false} />);
    expect(screen.queryByText('Legacy card layout found')).toBeNull();
  });

  it('blocks Save while reading and ignores stale or unmounted FileReader callbacks', () => {
    type PendingReader = {
      result: string | null;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      readAsDataURL: () => void;
    };
    const pending: PendingReader[] = [];
    class PendingFileReader implements PendingReader {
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
    const view = renderPanel({ onSetHeroImage });
    const input = screen.getByLabelText('Upload hero image');
    const makeFile = (name: string) => new File(['image'], name, { type: 'image/png' });

    fireEvent.change(input, { target: { files: [makeFile('first.png')] } });
    expect(screen.getByRole('status')).toHaveTextContent('Reading the selected image');
    expect(screen.getByRole('button', { name: /Save/i })).toBeDisabled();

    // A newer selection supersedes the earlier pending read.
    fireEvent.change(input, { target: { files: [makeFile('second.png')] } });
    expect(pending).toHaveLength(2);
    pending[0].result = 'data:image/png;base64,FIRST';
    act(() => pending[0].onload?.());
    expect(onSetHeroImage).not.toHaveBeenCalled();
    pending[1].result = 'data:image/png;base64,SECOND';
    act(() => pending[1].onload?.());
    expect(onSetHeroImage).toHaveBeenCalledWith('data:image/png;base64,SECOND');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: /Save/i })).toBeEnabled();

    fireEvent.change(input, { target: { files: [makeFile('late.png')] } });
    expect(pending).toHaveLength(3);
    view.unmount();
    pending[2].result = 'data:image/png;base64,LATE';
    act(() => pending[2].onload?.());
    expect(onSetHeroImage).toHaveBeenCalledTimes(1);
  });

  it('applies uploaded photos under React StrictMode effect replay', () => {
    class MockFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = 'data:image/png;base64,STRICT';
        this.onload?.();
      }
    }
    class SyncImage {
      onload: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }
    vi.stubGlobal('FileReader', MockFileReader);
    vi.stubGlobal('Image', SyncImage);
    const onSetHeroImage = vi.fn(() => ({ ok: true as const }));
    render(
      <StrictMode>
        <DashboardCustomizePanel
          hiddenCards={[]}
          onShowCard={vi.fn()}
          onResetLayout={vi.fn()}
          onSave={vi.fn()}
          onCancel={vi.fn()}
          isDirty={false}
          saveError={null}
          isCustomHeroImage={false}
          onSetHeroImage={onSetHeroImage}
          onResetHeroImage={vi.fn()}
        />
      </StrictMode>
    );
    fireEvent.change(screen.getByLabelText('Upload hero image'), {
      target: { files: [new File(['image'], 'room.png', { type: 'image/png' })] },
    });
    expect(onSetHeroImage).toHaveBeenCalledWith('data:image/png;base64,STRICT');
    expect(screen.getByRole('button', { name: /Save/i })).toBeEnabled();
  });

  it('lets URL apply and Reset Photo supersede a pending upload', () => {
    const pending: Array<{ result: string | null; onload: (() => void) | null; readAsDataURL: () => void }> = [];
    class PendingFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        pending.push(this);
      }
    }
    vi.stubGlobal('FileReader', PendingFileReader);
    const onSetHeroImage = vi.fn(() => ({ ok: true as const }));
    const onResetHeroImage = vi.fn();
    renderPanel({ onSetHeroImage, onResetHeroImage, isCustomHeroImage: true });
    const input = screen.getByLabelText('Upload hero image');
    const urlInput = screen.getByLabelText('Custom hero image URL');

    fireEvent.change(input, {
      target: { files: [new File(['image'], 'pending.png', { type: 'image/png' })] },
    });
    expect(screen.getByRole('status')).toHaveTextContent('Reading the selected image');
    fireEvent.change(urlInput, { target: { value: '/assets/applied.jpg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply URL' }));
    expect(onSetHeroImage).toHaveBeenCalledWith('/assets/applied.jpg');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: /Save/i })).toBeEnabled();
    act(() => {
      pending[0].result = 'data:image/png;base64,STALE';
      pending[0].onload?.();
    });
    expect(onSetHeroImage).toHaveBeenCalledTimes(1);

    fireEvent.change(input, {
      target: { files: [new File(['image'], 'pending2.png', { type: 'image/png' })] },
    });
    expect(screen.getByRole('status')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset Photo' }));
    expect(onResetHeroImage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
    act(() => {
      pending[1].result = 'data:image/png;base64,STALE2';
      pending[1].onload?.();
    });
    expect(onSetHeroImage).toHaveBeenCalledTimes(1);
  });
});
