// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AuthView } from '../../../../../src/components/views/AuthView';

describe('src/components/views/AuthView', () => {
  it('validates login and register forms, toggles password fields, handles server problems and hero image error', async () => {
    const onLogin = vi.fn(async () => true);
    const onRegister = vi.fn(async () => true);
    const onClearError = vi.fn();
    const onNotifyError = vi.fn();

    const { rerender } = render(
      <AuthView
        loading={false}
        problem={null}
        onLogin={onLogin}
        onRegister={onRegister}
        onClearError={onClearError}
        onNotifyError={onNotifyError}
      />
    );

    // Hero image error fallback
    fireEvent.error(screen.getByAltText('RuangKit smart home interior'));
    expect(screen.queryByAltText('RuangKit smart home interior')).toBeNull();

    // Login invalid submit
    const form = screen.getByRole('button', { name: 'Continue' }).closest('form')!;
    fireEvent.submit(form);
    expect(onNotifyError).toHaveBeenCalledWith('Check form', 'Valid email required.');
    expect(screen.getByText('Password required.')).toBeInTheDocument();

    // Toggle login password reveal & valid login
    const pwInput = screen.getByLabelText('Password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(pwInput).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'raka@ruangkit.io' } });
    fireEvent.change(pwInput, { target: { value: 'secret123' } });
    fireEvent.submit(form);
    expect(onLogin).toHaveBeenCalledWith('raka@ruangkit.io', 'secret123');

    // Switch to register mode
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(onClearError).toHaveBeenCalled();

    // Invalid register fields
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'bad' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: '123' } });
    fireEvent.change(screen.getByLabelText('Confirm'), { target: { value: '456' } });
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
    expect(screen.getAllByText('Name min 2 characters.').length).toBeGreaterThan(0);
    expect(screen.getByText('Passwords must match.')).toBeInTheDocument();

    // Toggle confirm password & valid register
    const confirmInput = screen.getByLabelText('Confirm');
    fireEvent.click(screen.getByRole('button', { name: 'Show confirm password' }));
    expect(confirmInput).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide confirm password' }));

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alice' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'alice@ruangkit.io' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.change(confirmInput, { target: { value: 'password123' } });
    fireEvent.submit(confirmInput.closest('form')!);
    expect(onRegister).toHaveBeenCalledWith('Alice', 'alice@ruangkit.io', 'password123');

    // Server 4xx problem with traceId + fieldErrors
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    rerender(
      <AuthView
        loading={false}
        problem={{
          type: 't',
          title: 'Err',
          status: 401,
          detail: 'Wrong credentials',
          traceId: 'tr-401',
          fieldErrors: { email: 'Check email' },
        }}
        onLogin={onLogin}
        onRegister={onRegister}
        onClearError={onClearError}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText('Wrong credentials')).toBeInTheDocument();
    expect(screen.getByText('tr-401')).toBeInTheDocument();
    expect(screen.getByText('Check email')).toBeInTheDocument();

    // Server 5xx problem & loading state
    rerender(
      <AuthView
        loading={true}
        problem={{
          type: 't',
          title: 'Err',
          status: 500,
          detail: 'db crash',
        }}
        onLogin={onLogin}
        onRegister={onRegister}
        onClearError={onClearError}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText('Internal service error.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Loading\.\.\./i })).toBeDisabled();
  });
});
