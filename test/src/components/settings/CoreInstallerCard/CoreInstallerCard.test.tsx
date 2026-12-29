// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { CoreInstallerCard } from '../../../../../src/components/settings/CoreInstallerCard';

describe('src/components/settings/CoreInstallerCard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const makeManifest = (opts: { preview?: boolean; withPackages?: boolean } = {}) => ({
    version: '1.3.2',
    releasedAt: '2026-01-01T00:00:00Z',
    cloudBaseUrl: opts.preview ? 'https://ais-dev-demo.run.app' : 'https://ruangkit.io',
    cloudMqttUrl: 'mqtts://broker.emqx.io:8883',
    prebuiltAvailableCount: opts.withPackages ? 3 : 0,
    scripts: {
      unix: opts.preview ? '/api/installer/core/script.sh' : 'https://ruangkit.io/install.sh',
      windows: opts.preview ? '/api/installer/core/script.ps1' : 'https://ruangkit.io/install.ps1',
    },
    commands: {
      unix: opts.preview ? 'curl -fsSL https://ais-pre-demo/install.sh | sh' : 'curl -fsSL https://ruangkit.io/install.sh | sh',
      windows: opts.preview ? 'irm https://ais-dev-demo/install.ps1 | iex' : 'irm https://ruangkit.io/install.ps1 | iex',
    },
    bundleTarGzUrl: '/api/installer/core/bundle.tar.gz',
    bundleZipUrl: '/api/installer/core/bundle.zip',
    packages: opts.withPackages
      ? [
          {
            id: 'win-amd64',
            os: 'windows',
            arch: 'amd64',
            label: 'Windows Installer (.exe)',
            format: 'exe',
            filename: 'ruangkit-core.exe',
            available: true,
            primary: true,
            url: '/dl/win.exe',
            sizeBytes: 12 * 1024 * 1024,
          },
          {
            id: 'win-arm64',
            os: 'windows',
            arch: 'arm64',
            label: 'Windows ARM64',
            format: 'setup',
            filename: 'ruangkit-core-arm64.exe',
            available: true,
            primary: false,
            url: '/dl/win-arm64.exe',
            sizeBytes: 10 * 1024 * 1024,
          },
          {
            id: 'mac-arm64',
            os: 'darwin',
            arch: 'arm64',
            label: 'macOS App',
            format: 'app',
            filename: 'ruangkit.dmg',
            available: true,
            primary: true,
            url: '/dl/mac.dmg',
          },
          {
            id: 'lin-amd64',
            os: 'linux',
            arch: 'amd64',
            label: 'Debian (.deb)',
            format: 'deb',
            filename: 'ruangkit.deb',
            available: true,
            primary: true,
            url: '/dl/lin.deb',
          },
        ]
      : [],
  });

  it('loads packages for detected OS, copies CLI command, handles clipboard rejection, and switches OS tabs', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)',
      configurable: true,
    });
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('clipboard blocked'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => makeManifest({ withPackages: true, preview: false }),
      }))
    );

    render(<CoreInstallerCard />);

    await waitFor(() => {
      expect(screen.getByText('macOS App')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => {
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    // Wait >1.8s or switch OS & trigger rejected clipboard
    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    expect(screen.getByText('Windows Installer (.exe)')).toBeInTheDocument();
    expect(screen.getByText('12.0 MB')).toBeInTheDocument();
    expect(screen.getByText('Windows ARM64')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Copy|Copied/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Linux' }));
    expect(screen.getByText('Debian (.deb)')).toBeInTheDocument();
  });

  it('handles error + retry, fallback source bundles, and preview URL notice for Windows and Unix', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64)',
      configurable: true,
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => makeManifest({ withPackages: false, preview: true }),
      });
    vi.stubGlobal('fetch', fetchMock);

    render(<CoreInstallerCard />);

    await waitFor(() => {
      expect(screen.getByText('Unable to load installer right now.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.getByText('Source Bundle (.zip)')).toBeInTheDocument();
    });
    expect(screen.getByText('install.ps1')).toBeInTheDocument();
    expect(screen.getByText(/cargo build --release --bin ruangkit-core/)).toBeInTheDocument();
    expect(screen.getByText(/ruangkit-core\.exe tui/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Linux' }));
    expect(screen.getByText('Source Bundle (.tar.gz)')).toBeInTheDocument();
    expect(screen.getByText('install.sh')).toBeInTheDocument();
    expect(screen.getByText(/\.\/target\/release\/ruangkit-core tui/)).toBeInTheDocument();
  });

  it('handles Linux UA detection, http-prefixed scripts without prebuilt packages, and copy reset timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (X11; Linux x86_64)',
      configurable: true,
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => makeManifest({ withPackages: false, preview: false }),
      }))
    );

    render(<CoreInstallerCard />);

    await waitFor(() => {
      expect(screen.getByText('Source Bundle (.tar.gz)')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument());

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.getByText('Copy')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    expect(screen.getByRole('link', { name: 'install.ps1' })).toHaveAttribute(
      'href',
      'https://ruangkit.io/install.ps1?download=1'
    );
  });

  it('does not render manifest download links with unsafe protocols', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64)',
      configurable: true,
    });
    const unsafeManifest = {
      ...makeManifest({ withPackages: true }),
      bundleZipUrl: 'javascript:alert(1)',
      scripts: { unix: 'javascript:alert(1)', windows: 'data:text/html,unsafe' },
      packages: [
        {
          id: 'unsafe', os: 'windows', arch: 'amd64', label: 'Unsafe Installer',
          format: 'exe', filename: 'unsafe.exe', available: true, primary: true,
          url: 'javascript:alert(1)',
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => unsafeManifest })));
    render(<CoreInstallerCard />);
    await waitFor(() => expect(screen.queryByText('Unsafe Installer')).toBeNull());
    expect(screen.queryByRole('link', { name: 'install.ps1' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Source Bundle (.zip)' })).toBeNull();
  });

  it('aborts an in-flight manifest request when unmounted', () => {
    let fetchSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) => {
      fetchSignal = options.signal as AbortSignal;
      return new Promise(() => {});
    }));
    const { unmount } = render(<CoreInstallerCard />);
    expect(fetchSignal?.aborted).toBe(false);
    unmount();
    expect(fetchSignal?.aborted).toBe(true);
  });

  it('clears the copied feedback timeout on unmount', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (X11; Linux x86_64)',
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => makeManifest() })));
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const { unmount } = render(<CoreInstallerCard />);
    await waitFor(() => expect(screen.getByText('Source Bundle (.tar.gz)')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument());
    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });
});
