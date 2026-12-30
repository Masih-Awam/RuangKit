import React, { useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Mail, User } from 'lucide-react';
import type { ProblemDetail } from '@ruangkit/contracts';
import { RuangKitLogo } from '../../shared/ui/Primitives.tsx';

interface AuthViewProps {
  loading: boolean;
  problem: ProblemDetail | null;
  onLogin: (email: string, password: string) => Promise<boolean>;
  onRegister: (name: string, email: string, password: string) => Promise<boolean>;
  onClearError: () => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const AuthView: React.FC<AuthViewProps> = ({
  loading,
  problem,
  onLogin,
  onRegister,
  onClearError,
  onNotifyError,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [localError, setLocalError] = useState('');
  const [localFieldErrors, setLocalFieldErrors] = useState<Record<string, string>>({});
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setShowPassword(false);
    setShowConfirmPassword(false);
    setLocalError('');
    setLocalFieldErrors({});
    onClearError();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError('');
    setLocalFieldErrors({});
    onClearError();

    const errs: Record<string, string> = {};
    if (mode === 'register') {
      if (name.trim().length < 2) errs.name = 'Name min 2 characters.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Valid email required.';
      if (password.length < 6) errs.password = 'Password min 6 characters.';
      if (password !== confirmPassword) errs.confirmPassword = 'Passwords must match.';
      if (Object.keys(errs).length > 0) {
        const msg = Object.values(errs)[0];
        setLocalFieldErrors(errs);
        setLocalError(msg);
        onNotifyError('Check form', msg);
        return;
      }
      await onRegister(name.trim(), email.trim(), password);
    } else {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Valid email required.';
      if (!password) errs.password = 'Password required.';
      if (Object.keys(errs).length > 0) {
        const msg = Object.values(errs)[0];
        setLocalFieldErrors(errs);
        setLocalError(msg);
        onNotifyError('Check form', msg);
        return;
      }
      await onLogin(email.trim(), password);
    }
  };

  const fieldErrors = { ...(problem?.fieldErrors ?? {}), ...localFieldErrors };
  const displayError =
    localError ||
    (problem
      ? problem.status >= 500
        ? 'Internal service error.'
        : problem.detail
      : '');

  return (
    <div className="min-h-dvh bg-[#EFF4F0] dark:bg-[#0E1310] flex items-center justify-center p-3 sm:p-6 overflow-x-clip">
      <div className="w-full max-w-[920px] grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-stretch my-auto">
        <section className="lg:col-span-6 rounded-[24px] sm:rounded-[28px] min-h-[164px] sm:min-h-[240px] lg:min-h-[460px] bg-gradient-to-br from-[#65A30D] via-[#4C8724] to-[#2F5B16] text-white shadow-[0_16px_42px_rgba(32,68,24,0.22)] flex flex-col justify-between relative overflow-hidden p-5 sm:p-8">
          {!heroImgFailed && (
            <img
              src="/src/assets/images/auth_smart_home_1797130434545.jpg"
              alt="RuangKit smart home interior"
              referrerPolicy="no-referrer"
              onError={() => setHeroImgFailed(true)}
              className="absolute inset-0 w-full h-full object-cover select-none"
            />
          )}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-black/20 via-transparent to-black/60 pointer-events-none"
          />
          <div className="relative z-10">
            <div className="inline-flex items-center gap-2 bg-white/90 dark:bg-[#161E1A]/90 backdrop-blur-md text-[#142217] dark:text-[#EEF4EF] px-3.5 py-2 rounded-full shadow-sm">
              <RuangKitLogo size={20} />
              <span className="text-sm font-bold tracking-tight">RuangKit</span>
            </div>
          </div>
          <div className="relative z-10 mt-auto pt-10 sm:pt-16 lg:pt-20">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight drop-shadow-xs">
              Smart Home
            </h1>
            <p className="text-xs sm:text-sm text-white/90 mt-1">
              Live control &amp; energy.
            </p>
          </div>
        </section>

        <section className="lg:col-span-6 rk-card p-5 sm:p-8 flex flex-col justify-center">
          <div className="flex items-center gap-1 p-1 bg-[#EFF4F0] dark:bg-[#1E2822] rounded-full mb-6">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`flex-1 py-2.5 rounded-full text-xs font-semibold transition-all ${
                mode === 'login'
                  ? 'bg-[#559129] text-white shadow-xs'
                  : 'text-[#6C796F] dark:text-[#98A69B]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              className={`flex-1 py-2.5 rounded-full text-xs font-semibold transition-all ${
                mode === 'register'
                  ? 'bg-[#559129] text-white shadow-xs'
                  : 'text-[#6C796F] dark:text-[#98A69B]'
              }`}
            >
              Register
            </button>
          </div>

          <h2 className="text-xl font-bold text-[#142217] dark:text-[#EEF4EF] mb-5">
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </h2>

          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                  Name
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#6C796F] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    aria-invalid={Boolean(fieldErrors.name)}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your name"
                    className={`w-full pl-10 pr-4 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-sm text-[#142217] dark:text-[#EEF4EF] ${
                      fieldErrors.name ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                    }`}
                  />
                </div>
                {fieldErrors.name && (
                  <p className="mt-1 text-[11px] text-[#D9482B] font-medium">{fieldErrors.name}</p>
                )}
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#6C796F] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  aria-invalid={Boolean(fieldErrors.email)}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className={`w-full pl-10 pr-4 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-sm text-[#142217] dark:text-[#EEF4EF] ${
                    fieldErrors.email ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                  }`}
                />
              </div>
              {fieldErrors.email && (
                <p className="mt-1 text-[11px] text-[#D9482B] font-medium">{fieldErrors.email}</p>
              )}
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#6C796F] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  aria-invalid={Boolean(fieldErrors.password)}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 6 chars"
                  className={`w-full pl-10 pr-10 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-sm text-[#142217] dark:text-[#EEF4EF] ${
                    fieldErrors.password ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#6C796F] hover:text-[#142217] dark:hover:text-white transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {fieldErrors.password && (
                <p className="mt-1 text-[11px] text-[#D9482B] font-medium">{fieldErrors.password}</p>
              )}
            </div>

            {mode === 'register' && (
              <div>
                <label htmlFor="auth-confirm" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                  Confirm
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#6C796F] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-confirm"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    aria-invalid={Boolean(fieldErrors.confirmPassword)}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-sm text-[#142217] dark:text-[#EEF4EF] ${
                      fieldErrors.confirmPassword ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    aria-pressed={showConfirmPassword}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#6C796F] hover:text-[#142217] dark:hover:text-white transition-colors"
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {fieldErrors.confirmPassword && (
                  <p className="mt-1 text-[11px] text-[#D9482B] font-medium">
                    {fieldErrors.confirmPassword}
                  </p>
                )}
              </div>
            )}

            {displayError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#D9482B] dark:text-[#FCA5A5] px-3.5 py-2 text-xs font-medium flex items-center justify-between gap-2"
              >
                <span>{displayError}</span>
                {problem?.traceId && (
                  <span className="font-mono text-[10px] opacity-80 shrink-0">
                    {problem.traceId}
                  </span>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-full bg-[#A3E635] hover:bg-[#94D82D] disabled:opacity-60 text-[#14260D] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors mt-2"
            >
              {loading ? 'Loading...' : mode === 'login' ? 'Continue' : 'Register'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </section>
      </div>
    </div>
  );
};
