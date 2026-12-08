import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Loader2 } from 'lucide-react';

export type LoadingStageStatus = 'pending' | 'loading' | 'done' | 'error';

export interface LoadingStageItem {
  id: string;
  label: string;
  status: LoadingStageStatus;
}

interface ContextualLoadingBannerProps {
  title: string;
  description: string;
  stages?: LoadingStageItem[];
  showElapsed?: boolean;
}

export const ContextualLoadingBanner: React.FC<ContextualLoadingBannerProps> = ({
  title,
  description,
  stages = [],
  showElapsed = true,
}) => {
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  useEffect(() => {
    const start = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 200);
    return () => window.clearInterval(timer);
  }, [title]);

  const elapsedSec = (elapsedMs / 1000).toFixed(1);

  return (
    <div
      className="dt-context-banner"
      role="status"
      aria-live="polite"
      data-testid="contextual-loading-banner"
    >
      <div className="dt-context-header">
        <div className="dt-context-title-row">
          <Loader2 size={16} className="dt-context-spinner animate-spin" aria-hidden="true" />
          <span className="dt-context-title">{title}</span>
        </div>
        {showElapsed && (
          <span className="dt-context-elapsed">
            <Clock size={12} aria-hidden="true" />
            <span>Elapsed: {elapsedSec}s</span>
          </span>
        )}
      </div>
      <p className="dt-context-desc">{description}</p>
      {stages.length > 0 && (
        <div className="dt-context-stages">
          {stages.map((stage) => (
            <span
              key={stage.id}
              className={`dt-context-step dt-context-step-${stage.status}`}
            >
              {stage.status === 'done' && <CheckCircle2 size={12} aria-hidden="true" />}
              {stage.status === 'loading' && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
              {stage.status === 'error' && <AlertCircle size={12} aria-hidden="true" />}
              <span>{stage.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
