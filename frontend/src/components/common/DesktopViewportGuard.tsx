import React, { useState, useEffect, useMemo } from 'react';
import { Monitor, Share2, Copy, Check, Mail, ArrowLeft } from 'lucide-react';
import { useNotify } from './NotificationContext';

interface DesktopViewportGuardProps {
  minWidth?: number;
  strictLockout?: boolean;
  onReturnToLanding?: () => void;
  onOpenProvisioning?: () => void;
}

export function buildDesktopHandoffUrl(currentHref?: string): string {
  if (!currentHref) {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return `${window.location.origin}/#operations`;
    }
    return '/#operations';
  }
  try {
    const parsed = new URL(currentHref);
    const rawHash = (parsed.hash || '').replace(/^#/, '');
    if (!rawHash || rawHash === 'landing' || rawHash === 'auth' || rawHash === 'signin') {
      parsed.hash = '#operations';
    }
    return parsed.toString();
  } catch {
    return currentHref;
  }
}

export const DesktopViewportGuard: React.FC<DesktopViewportGuardProps> = ({
  minWidth = 640,
  strictLockout = true,
  onReturnToLanding,
  onOpenProvisioning
}) => {
  const notify = useNotify();
  const [isSmallScreen, setIsSmallScreen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < minWidth;
  });
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'shared' | 'error'>('idle');

  useEffect(() => {
    const handleResize = () => {
      setIsSmallScreen(window.innerWidth < minWidth);
    };

    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [minWidth]);

  const desktopUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/#operations';
    return buildDesktopHandoffUrl(window.location.href);
  }, [isSmallScreen]);

  const handleCopyDesktopLink = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(desktopUrl);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = desktopUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'absolute';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopyStatus('copied');
      notify.success('Desktop Handoff Copied', 'Console URL copied to clipboard.');
      window.setTimeout(() => setCopyStatus('idle'), 3000);
    } catch {
      setCopyStatus('error');
      notify.error('Copy Failed', 'Unable to copy desktop handoff URL.');
      window.setTimeout(() => setCopyStatus('idle'), 3000);
    }
  };

  const handleSendToDesktop = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Digital Twin Urban Operations Console',
          text: 'Open this Digital Twin link on your desktop browser:',
          url: desktopUrl
        });
        setCopyStatus('shared');
        notify.success('Desktop Link Shared', 'Shared console URL via device share sheet.');
        window.setTimeout(() => setCopyStatus('idle'), 3000);
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return;
        }
      }
    }
    await handleCopyDesktopLink();
  };

  const mailtoHref = useMemo(() => {
    const subject = encodeURIComponent('Digital Twin Console - Open on Desktop');
    const body = encodeURIComponent(
      `Open the Digital Twin Urban Operations Console on your desktop browser:\n\n${desktopUrl}`
    );
    return `mailto:?subject=${subject}&body=${body}`;
  }, [desktopUrl]);

  if (!isSmallScreen && !strictLockout) {
    return null;
  }
  if (!isSmallScreen) {
    return null;
  }

  return (
    <div
      className="desktop-viewport-guard"
      role="dialog"
      aria-modal="true"
      aria-labelledby="viewport-guard-title-id"
    >
      <div className="viewport-guard-backdrop" />
      <div className="viewport-guard-card">
        <div className="viewport-guard-icon-container">
          <div className="viewport-guard-icon-circle">
            <Monitor size={28} className="viewport-guard-icon" />
          </div>
        </div>

        <span className="viewport-guard-kicker font-mono">DESKTOP CONSOLE ONLY</span>

        <h2 id="viewport-guard-title-id" className="viewport-guard-title">
          Open on Your Desktop
        </h2>

        <p className="viewport-guard-desc">
          Open on your desktop to launch the dashboard, the operational console, 3D geospatial maps, and telemetry workspaces.
        </p>

        <div className="viewport-guard-url-box font-mono" aria-label="Desktop link preview">
          {desktopUrl}
        </div>

        <div className="viewport-guard-actions">
          <button
            type="button"
            className="viewport-fullscreen-btn"
            onClick={handleSendToDesktop}
          >
            <Share2 size={15} />
            <span>Send Link to Desktop</span>
          </button>

          <div className="viewport-guard-secondary-row">
            <button
              type="button"
              className="viewport-secondary-btn"
              onClick={handleCopyDesktopLink}
            >
              {copyStatus === 'copied' ? <Check size={14} /> : <Copy size={14} />}
              <span>{copyStatus === 'copied' ? 'Link Copied' : 'Copy Link'}</span>
            </button>

            <a
              href={mailtoHref}
              className="viewport-secondary-btn"
            >
              <Mail size={14} />
              <span>Email to Self</span>
            </a>
          </div>

          {copyStatus === 'copied' && (
            <p className="viewport-guard-feedback" role="status">
              Desktop link copied to clipboard. Paste it into your desktop browser.
            </p>
          )}
          {copyStatus === 'shared' && (
            <p className="viewport-guard-feedback" role="status">
              Link shared. Open it from your desktop browser or messages.
            </p>
          )}
          {copyStatus === 'error' && (
            <p className="viewport-guard-feedback error" role="status">
              Copy manually from the link box above to open on desktop.
            </p>
          )}
        </div>

        <div className="viewport-guard-footer-nav">
          {onReturnToLanding && (
            <button
              type="button"
              className="viewport-return-btn"
              onClick={onReturnToLanding}
            >
              <ArrowLeft size={14} />
              <span>Back to Overview</span>
            </button>
          )}
          {onOpenProvisioning && (
            <button
              type="button"
              className="viewport-override-btn"
              onClick={onOpenProvisioning}
            >
              Request Agency Access
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
