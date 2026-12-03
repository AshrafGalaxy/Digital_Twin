import React, { useState } from 'react';
import {
  LogIn,
  ShieldCheck,
  Mail,
  KeyRound,
  Eye,
  EyeOff,
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { MunicipalRole, AuthUser } from '../../types/twin';
import { loginMunicipalUser } from '../../services/api';
import { DigitalTwinLogo } from '../common/DigitalTwinLogo';

interface AuthPageViewProps {
  onAuthSuccess: (user: AuthUser) => void;
  onNavigateHome: () => void;
  onNavigateProvisioning?: () => void;
}

const DEV_ACCOUNTS: Array<{
  role: MunicipalRole;
  label: string;
  email: string;
  password: string;
}> = [
  {
    role: 'Traffic Systems Engineer',
    label: 'Traffic',
    email: 'traffic.engineer@pmc.gov.in',
    password: 'traffic123',
  },
  {
    role: 'Energy Grid Manager',
    label: 'Grid',
    email: 'grid.manager@pmc.gov.in',
    password: 'energy123',
  },
  {
    role: 'Executive Auditor',
    label: 'Auditor',
    email: 'auditor@pmc.gov.in',
    password: 'audit123',
  },
  {
    role: 'Municipal Analyst',
    label: 'Analyst',
    email: 'analyst@pmc.gov.in',
    password: 'analyst123',
  },
  {
    role: 'Civic Observer',
    label: 'Observer',
    email: 'observer@pmc.gov.in',
    password: 'observer123',
  },
];

export const AuthPageView: React.FC<AuthPageViewProps> = ({
  onAuthSuccess,
  onNavigateHome,
  onNavigateProvisioning
}) => {
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [showDevAccess, setShowDevAccess] = useState<boolean>(false);

  const [signInEmail, setSignInEmail] = useState<string>('');
  const [signInPassword, setSignInPassword] = useState<string>('');

  const isDev = React.useMemo(() => {
    if (typeof window === 'undefined') return false;
    if (import.meta.env.DEV) return true;
    const host = window.location.hostname;
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      import.meta.env.MODE === 'development'
    );
  }, []);

  const handleRequestAccess = () => {
    if (onNavigateProvisioning) {
      onNavigateProvisioning();
      return;
    }
    window.location.hash = 'provisioning';
  };

  const handleQuickSignIn = async (email: string, password: string) => {
    setSignInEmail(email);
    setSignInPassword(password);
    setErrorMessage(null);
    setIsLoading(true);
    try {
      const user = await loginMunicipalUser(email, password);
      onAuthSuccess(user);
    } catch (err: any) {
      setErrorMessage(err.message || 'Authentication failed.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!signInEmail.trim() || !signInPassword.trim()) {
      setErrorMessage('Enter both your email and password.');
      return;
    }

    setIsLoading(true);
    try {
      const user = await loginMunicipalUser(signInEmail.trim(), signInPassword.trim());
      onAuthSuccess(user);
    } catch (err: any) {
      setErrorMessage(err.message || 'Invalid credentials. Verify your email and password.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="auth-root">
      <nav className="auth-top-bar" aria-label="Auth Navigation">
        <button type="button" className="auth-back-link" onClick={onNavigateHome} aria-label="Back to Overview">
          <ArrowLeft size={14} aria-hidden="true" />
          <span>Overview</span>
        </button>
      </nav>

      <main className="auth-container" id="main-content">
        <section className="auth-card" aria-labelledby="auth-heading">
          <div className="auth-header-minimal">
            <button
              type="button"
              className="auth-logo-badge"
              onClick={onNavigateHome}
              title="Return to Platform Overview"
              aria-label="Return to Platform Overview"
            >
              <DigitalTwinLogo size={28} />
            </button>
            <h1 id="auth-heading" className="auth-title">
              Sign in to Twin Console
            </h1>
            <p className="auth-subtitle">
              Provisioned access for corridor operations and advisory review
            </p>
          </div>

          {errorMessage && (
            <div className="auth-error-banner" role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSignInSubmit} className="auth-form-minimal">
            <div className="input-group">
              <label className="input-label" htmlFor="signin-email">
                Email
              </label>
              <div className="input-wrapper">
                <Mail size={14} className="input-icon" aria-hidden="true" />
                <input
                  id="signin-email"
                  type="text"
                  className="auth-input"
                  placeholder="name@agency.gov"
                  value={signInEmail}
                  onChange={(e) => setSignInEmail(e.target.value)}
                  autoComplete="username"
                  autoFocus
                  required
                />
              </div>
            </div>

            <div className="input-group">
              <label className="input-label" htmlFor="signin-password">
                Password
              </label>
              <div className="input-wrapper">
                <KeyRound size={14} className="input-icon" aria-hidden="true" />
                <input
                  id="signin-password"
                  type={showPassword ? 'text' : 'password'}
                  className="auth-input"
                  placeholder="Enter password"
                  value={signInPassword}
                  onChange={(e) => setSignInPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  className="input-action-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              className="auth-btn-primary"
              disabled={isLoading}
            >
              <LogIn size={14} aria-hidden="true" />
              <span>{isLoading ? 'Signing in...' : 'Sign In'}</span>
            </button>
          </form>

          <div className="auth-footer-toggle">
            <span>Need provisioned access?</span>
            <button
              type="button"
              className="auth-link-btn"
              onClick={handleRequestAccess}
            >
              Request access
            </button>
          </div>

          {isDev && (
            <div className="auth-dev-drawer">
              <button
                type="button"
                className="auth-dev-toggle"
                onClick={() => setShowDevAccess((prev) => !prev)}
                aria-expanded={showDevAccess}
              >
                <span>Local dev quick sign-in</span>
                {showDevAccess ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>

              {showDevAccess && (
                <div className="auth-dev-grid">
                  {DEV_ACCOUNTS.map((demo) => (
                    <button
                      key={demo.role}
                      type="button"
                      className="auth-dev-chip"
                      onClick={() => handleQuickSignIn(demo.email, demo.password)}
                      disabled={isLoading}
                      title={`Sign in as ${demo.role}`}
                    >
                      {demo.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="auth-dev-chip auth-dev-chip-primary"
                    onClick={() => handleQuickSignIn('demo', 'demo')}
                    disabled={isLoading}
                    title="Local development shortcut session"
                  >
                    Demo
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="auth-minimal-disclaimer">
            <ShieldCheck size={12} aria-hidden="true" />
            <span>Invite-only credentials issued after provisioning approval</span>
          </div>
        </section>
      </main>
    </div>
  );
};
