import { useEffect, useState } from 'react';
import { ArrowLeft, Crown, Eye, EyeOff, KeyRound, ShieldAlert, ShieldOff, Terminal } from 'lucide-react';
import { bootstrapRole, fetchAuthStatus, loginRole } from '../services/api';
import type { AuthRole } from '../services/api';

interface AdminAuthViewProps {
  role: AuthRole;
  onAuthenticated: (token: string, email: string, authenticatedRole: AuthRole) => void;
  onBackToStore: () => void;
  onSwitchRole?: (targetRole: AuthRole) => void;
}

export function AdminAuthView({
  role,
  onAuthenticated,
  onBackToStore,
  onSwitchRole,
}: AdminAuthViewProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [panelDisabled, setPanelDisabled] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoadingStatus(true);
    setError(null);
    setEmail('');
    setPassword('');
    setConfirmPassword('');

    fetchAuthStatus(role)
      .then((status) => {
        setNeedsSetup(status.needsSetup);
        setPanelDisabled(role === 'admin' && status.adminPanelEnabled === false);
      })
      .catch(() => {
        setError('Unable to reach server.');
      })
      .finally(() => setLoadingStatus(false));
  }, [role]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (needsSetup) {
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setSubmitting(true);
      const res = await bootstrapRole(role, email, password);
      setSubmitting(false);
      if (res.ok && res.token) {
        onAuthenticated(res.token, res.email || email, res.role || role);
      } else {
        setError(res.error || 'Setup failed.');
      }
      return;
    }

    setSubmitting(true);
    const res = await loginRole(role, email, password);
    setSubmitting(false);
    if (res.ok && res.token) {
      onAuthenticated(res.token, res.email || email, res.role || role);
    } else {
      setError(res.error || 'Invalid email or password.');
    }
  }

  const isOwner = role === 'owner';

  if (!loadingStatus && panelDisabled) {
    return (
      <div className="terminal-grid-bg flex min-h-screen flex-col items-center justify-center bg-[var(--bg-color)] p-5 text-[var(--text-main)]">
        <div className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-red-500/40 bg-red-950/30">
            <ShieldOff className="h-7 w-7 text-[var(--primary)]" />
          </div>
          <p className="font-mono-tabular mb-1 text-[11px] font-semibold tracking-widest text-red-400 uppercase">
            Access Locked
          </p>
          <h1 className="font-display mb-2 text-2xl font-bold tracking-tight">
            Admin Panel Disabled
          </h1>
          <p className="mb-6 text-xs leading-relaxed text-[var(--text-muted)]">
            The admin terminal has been temporarily suspended by the Owner. Owner Control remains active.
          </p>
          <div className="flex flex-col gap-2.5">
            {onSwitchRole && (
              <button
                type="button"
                onClick={() => onSwitchRole('owner')}
                className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-[var(--primary)] py-2.5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] cursor-pointer"
              >
                <Crown className="h-4 w-4" />
                Owner Sign In
              </button>
            )}
            <button
              type="button"
              onClick={onBackToStore}
              className="min-h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] py-2.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer"
            >
              Back to Storefront
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="terminal-grid-bg flex min-h-screen flex-col items-center justify-center bg-[var(--bg-color)] p-5 text-[var(--text-main)]">
      <div className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-7 shadow-2xl">
        <div className="mb-6 flex items-center justify-between border-b border-[var(--border)] pb-3.5">
          <button
            type="button"
            onClick={onBackToStore}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)] transition hover:text-[var(--text-main)] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Storefront
          </button>

          {onSwitchRole && (
            <button
              type="button"
              onClick={() => onSwitchRole(isOwner ? 'admin' : 'owner')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-400 transition hover:text-red-300 cursor-pointer"
            >
              {isOwner ? (
                <>
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Admin Login
                </>
              ) : (
                <>
                  <Crown className="h-3.5 w-3.5" />
                  Owner Login
                </>
              )}
            </button>
          )}
        </div>

        <div className="mb-6 text-center">
          <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-xl border border-red-500/40 bg-red-950/30">
            {needsSetup ? (
              <KeyRound className="h-6 w-6 text-[var(--primary)]" />
            ) : isOwner ? (
              <Crown className="h-6 w-6 text-[var(--primary)]" />
            ) : (
              <Terminal className="h-6 w-6 text-[var(--primary)]" />
            )}
          </div>
          <p className="font-mono-tabular mb-1 text-[11px] font-semibold tracking-widest text-red-400 uppercase">
            {isOwner ? 'LAYLOCH // OWNER TERMINAL' : 'LMOD // ADMIN TERMINAL'}
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            {loadingStatus
              ? 'Checking Access...'
              : needsSetup
              ? isOwner
                ? 'Claim LAYLOCH Owner'
                : 'Claim Admin Access'
              : isOwner
              ? 'Owner Authentication'
              : 'Admin Authentication'}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
            {needsSetup
              ? isOwner
                ? 'First-run setup: register your Owner credentials to unlock all Render controls.'
                : 'First-run setup: register your admin credentials to manage mods & .zip packages.'
              : isOwner
              ? 'Restricted master control — authorized owner session required.'
              : 'Authorized administrators only.'}
          </p>
        </div>

        {!loadingStatus && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
                {isOwner ? 'Owner Email' : 'Admin Email'}
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={isOwner ? 'owner@lmod.local' : 'admin@lmod.local'}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3.5 py-2.5 text-sm text-[var(--text-main)] outline-none transition focus:border-[var(--primary)]"
              />
            </div>

            <div>
              <label htmlFor="auth-pass" className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
                {isOwner ? 'Master Password' : 'Password'}
              </label>
              <div className="relative">
                <input
                  id="auth-pass"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] py-2.5 pr-10 pl-3.5 text-sm text-[var(--text-main)] outline-none transition focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute top-1/2 right-3 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"
                >
                  {showPassword ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {needsSetup && (
              <div>
                <label
                  htmlFor="auth-pass-confirm"
                  className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]"
                >
                  Confirm Password
                </label>
                <input
                  id="auth-pass-confirm"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm password"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3.5 py-2.5 text-sm text-[var(--text-main)] outline-none transition focus:border-[var(--primary)]"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-400"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="min-h-11 w-full rounded-lg bg-[var(--primary)] py-3 text-sm font-bold text-white transition hover:bg-[var(--primary-hover)] disabled:opacity-60 cursor-pointer"
            >
              {submitting
                ? 'Verifying...'
                : needsSetup
                ? isOwner
                  ? 'Save & Enter Owner Control'
                  : 'Save & Enter Admin Panel'
                : isOwner
                ? 'Sign In As Owner'
                : 'Sign In'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
