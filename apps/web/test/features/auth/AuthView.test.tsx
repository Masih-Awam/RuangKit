// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AuthView } from '../../../src/features/auth/AuthView.tsx';

describe('src/features/auth/AuthView', () => {
  it('renders centered Nexus card, pairing code state, error handling, and loading state', async () => {
    const onStartNexusSignIn = vi.fn(async () => {});
    const onCancelNexusSignIn = vi.fn(async () => {});
    const onClearError = vi.fn();

    const { rerender } = render(
      <AuthView
        loading={false}
        problem={null}
        devicePairing={null}
        onStartNexusSignIn={onStartNexusSignIn}
        onCancelNexusSignIn={onCancelNexusSignIn}
        onClearError={onClearError}
      />
    );

    expect(screen.getByRole('heading', { name: 'RuangKit' })).toBeInTheDocument();
    expect(screen.getByText('Manage your smart home in one place.')).toBeInTheDocument();
    expect(screen.getByText('by Masih Awam')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Continue with Nexus/i }));
    expect(onStartNexusSignIn).toHaveBeenCalledTimes(1);

    rerender(
      <AuthView
        loading={false}
        problem={{
          type: 't',
          title: 'Err',
          status: 401,
          detail: 'Pairing expired',
        }}
        devicePairing={null}
        onStartNexusSignIn={onStartNexusSignIn}
        onCancelNexusSignIn={onCancelNexusSignIn}
        onClearError={onClearError}
      />
    );
    expect(screen.getByText('Pairing expired')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(onClearError).toHaveBeenCalledTimes(1);

    rerender(
      <AuthView
        loading={false}
        problem={null}
        devicePairing={{
          transactionId: 'tx-1',
          userCode: 'ABCD-1234',
          verificationUri: 'https://masihawam.com/oidc/device',
          verificationUriComplete: 'https://masihawam.com/oidc/device?user_code=ABCD-1234',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
          expiresIn: 120,
          intervalSeconds: 5,
        }}
        onStartNexusSignIn={onStartNexusSignIn}
        onCancelNexusSignIn={onCancelNexusSignIn}
        onClearError={onClearError}
      />
    );
    expect(screen.getByText('ABCD-1234')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open Nexus/i })).toHaveAttribute(
      'href',
      'https://masihawam.com/oidc/device?user_code=ABCD-1234'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancelNexusSignIn).toHaveBeenCalledTimes(1);

    rerender(
      <AuthView
        loading={true}
        problem={{ type: 't', title: 'Err', status: 500, detail: 'db crash' }}
        devicePairing={null}
        onStartNexusSignIn={onStartNexusSignIn}
        onCancelNexusSignIn={onCancelNexusSignIn}
        onClearError={onClearError}
      />
    );
    expect(screen.getByText('Internal service error.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connecting to Nexus/i })).toBeDisabled();
  });
});
