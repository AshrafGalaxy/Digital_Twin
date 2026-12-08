import React from 'react';
import { Loader2 } from 'lucide-react';

interface ViewLoadingFallbackProps {
  label?: string;
}

export const ViewLoadingFallback: React.FC<ViewLoadingFallbackProps> = ({ label }) => {
  const displayLabel = label ? `Loading ${label}...` : 'Loading view...';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        minHeight: '320px',
        padding: '24px',
        background: 'var(--color-surface)',
        color: 'var(--color-text)',
      }}
    >
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '10px',
          padding: '10px 16px',
          borderRadius: 'var(--radius-md, 8px)',
          border: '1px solid var(--color-border)',
          background: 'var(--color-surface-raised, var(--color-surface))',
        }}
      >
        <Loader2
          size={16}
          className="animate-spin"
          style={{ color: 'var(--color-primary, #2563EB)', flexShrink: 0 }}
          aria-hidden="true"
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span
            style={{
              fontSize: '13px',
              fontWeight: 600,
              color: 'var(--color-text)',
            }}
          >
            {displayLabel}
          </span>
          <span
            style={{
              fontSize: '11px',
              color: 'var(--color-text-muted)',
            }}
          >
            Initializing module chunk
          </span>
        </div>
      </div>
    </div>
  );
};
