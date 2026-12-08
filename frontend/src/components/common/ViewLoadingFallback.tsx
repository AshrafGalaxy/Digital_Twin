import React from 'react';
import { Loader2 } from 'lucide-react';
import { SkeletonBlock, SkeletonCard, SkeletonKpiGrid } from './Skeleton';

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
      className="dt-view-fallback-shell"
      style={{ background: 'var(--color-surface)' }}
    >
      <div className="dt-view-fallback-status">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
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
                color: 'var(--color-text, #E2E8F0)',
              }}
            >
              {displayLabel}
            </span>
            <span
              style={{
                fontSize: '11px',
                color: 'var(--color-text-muted, #94A3B8)',
              }}
            >
              Initializing module chunk
            </span>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <SkeletonBlock width="84px" height="24px" radius="6px" />
          <SkeletonBlock width="108px" height="24px" radius="6px" />
        </div>
      </div>

      <SkeletonKpiGrid count={4} />

      <div className="dt-view-fallback-panels">
        <SkeletonCard rows={5} showHeader showFooter />
        <SkeletonCard rows={5} showHeader showFooter />
      </div>
    </div>
  );
};
