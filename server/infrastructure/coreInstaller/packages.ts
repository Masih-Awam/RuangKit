export interface CoreBinaryTarget {
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  filename: string;
  available: boolean;
  url: string;
  sizeBytes?: number;
  sha256?: string;
}

export interface CoreInstallerPackage {
  id: string;
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  label: string;
  format: 'exe' | 'app' | 'deb' | 'setup';
  filename: string;
  available: boolean;
  primary: boolean;
  url: string;
  sizeBytes?: number;
}

export interface CoreInstallerManifest {
  version: string;
  releasedAt: string;
  cloudBaseUrl: string;
  cloudMqttUrl: string;
  assetBaseUrl?: string;
  prebuiltAvailableCount: number;
  scripts: {
    unix: string;
    windows: string;
  };
  commands: {
    unix: string;
    windows: string;
  };
  bundleTarGzUrl: string;
  bundleZipUrl: string;
  packages: CoreInstallerPackage[];
  binaries: CoreBinaryTarget[];
}

export const BINARY_TARGETS: ReadonlyArray<{
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  filename: string;
}> = [
  { os: 'linux', arch: 'amd64', filename: 'ruangkit-core-linux-amd64' },
  { os: 'linux', arch: 'arm64', filename: 'ruangkit-core-linux-arm64' },
  { os: 'darwin', arch: 'arm64', filename: 'ruangkit-core-darwin-arm64' },
  { os: 'darwin', arch: 'amd64', filename: 'ruangkit-core-darwin-amd64' },
  { os: 'windows', arch: 'amd64', filename: 'ruangkit-core-windows-amd64.exe' },
  { os: 'windows', arch: 'arm64', filename: 'ruangkit-core-windows-arm64.exe' },
];

export type PackageDef = {
  id: string;
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  label: string;
  format: 'exe' | 'app' | 'deb' | 'setup';
  primary: boolean;
  sourceBinary: string;
  debArch?: 'amd64' | 'arm64';
};

export const PACKAGE_DEFS: ReadonlyArray<PackageDef> = [
  {
    id: 'windows-amd64-exe',
    os: 'windows',
    arch: 'amd64',
    label: 'Windows Setup (.exe · 64-bit)',
    format: 'exe',
    primary: true,
    sourceBinary: 'ruangkit-core-windows-amd64.exe',
  },
  {
    id: 'windows-arm64-exe',
    os: 'windows',
    arch: 'arm64',
    label: 'ARM64 (.exe)',
    format: 'exe',
    primary: false,
    sourceBinary: 'ruangkit-core-windows-arm64.exe',
  },
  {
    id: 'macos-arm64-app',
    os: 'darwin',
    arch: 'arm64',
    label: 'macOS Installer (.app · Apple Silicon)',
    format: 'app',
    primary: true,
    sourceBinary: 'ruangkit-core-darwin-arm64',
  },
  {
    id: 'macos-amd64-app',
    os: 'darwin',
    arch: 'amd64',
    label: 'Intel (.app)',
    format: 'app',
    primary: false,
    sourceBinary: 'ruangkit-core-darwin-amd64',
  },
  {
    id: 'linux-amd64-deb',
    os: 'linux',
    arch: 'amd64',
    label: 'Ubuntu / Debian (.deb · x64)',
    format: 'deb',
    primary: true,
    sourceBinary: 'ruangkit-core-linux-amd64',
    debArch: 'amd64',
  },
  {
    id: 'linux-arm64-deb',
    os: 'linux',
    arch: 'arm64',
    label: 'Raspberry Pi / ARM64 (.deb)',
    format: 'deb',
    primary: false,
    sourceBinary: 'ruangkit-core-linux-arm64',
    debArch: 'arm64',
  },
  {
    id: 'linux-amd64-setup',
    os: 'linux',
    arch: 'amd64',
    label: 'Universal Setup (x64)',
    format: 'setup',
    primary: false,
    sourceBinary: 'ruangkit-core-linux-amd64',
  },
  {
    id: 'linux-arm64-setup',
    os: 'linux',
    arch: 'arm64',
    label: 'Universal Setup (ARM64)',
    format: 'setup',
    primary: false,
    sourceBinary: 'ruangkit-core-linux-arm64',
  },
];


export type ClickablePackageResult =
  | { kind: 'file'; filePath: string; filename: string; contentType: string }
  | { kind: 'buffer'; buffer: Buffer; filename: string; contentType: string };
