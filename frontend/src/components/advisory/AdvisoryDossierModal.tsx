import React, { useEffect } from 'react';
import { FlaskConical, MapPin, ShieldCheck, X } from 'lucide-react';
import { AdvisoryRecommendation, AuthUser } from '../../types/twin';
import { formatScenarioUrnText } from '../../utils/advisoryFormatting';
import { AdvisoryCard } from './AdvisoryCard';

interface AdvisoryDossierModalProps {
  advisory: AdvisoryRecommendation;
  currentUser?: AuthUser | null;
  initialReviewerName?: string;
  onClose: () => void;
  onNavigateToEntity?: (entityId: string) => void;
  onNavigateToScenarios?: () => void;
  onAdvisoryUpdated?: () => void;
  onRequestAuthorize: (advisory: AdvisoryRecommendation) => void;
}

export const AdvisoryDossierModal: React.FC<AdvisoryDossierModalProps> = ({
  advisory,
  currentUser,
  initialReviewerName,
  onClose,
  onNavigateToEntity,
  onNavigateToScenarios,
  onAdvisoryUpdated,
  onRequestAuthorize
}) => {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const formattedTitle = formatScenarioUrnText(advisory.title);
  const shortEntity = formatScenarioUrnText(advisory.targetEntityId) || 'N/A';

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="authorize-modal-dialog advisory-dossier-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="advisory-dossier-modal-heading"
      >
        <div className="authorize-modal-header">
          <div className="authorize-modal-title-group">
            <div className="authorize-modal-icon-badge" aria-hidden="true">
              <ShieldCheck size={17} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2
                id="advisory-dossier-modal-heading"
                style={{ fontSize: '15px', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}
              >
                {formattedTitle}
              </h2>
              <span style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)', fontFamily: 'var(--font-mono)' }}>
                {advisory.recommendationId} | {shortEntity}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="authorize-modal-close-btn"
            onClick={onClose}
            aria-label="Close advisory dossier"
          >
            <X size={16} />
          </button>
        </div>

        <div className="authorize-modal-body">
          <AdvisoryCard
            advisory={advisory}
            inModal
            currentUser={currentUser}
            initialReviewerName={initialReviewerName}
            onAdvisoryUpdated={onAdvisoryUpdated}
            onRequestAuthorize={() => onRequestAuthorize(advisory)}
          />
        </div>

        <div className="authorize-modal-footer" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {onNavigateToEntity && (
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                style={{ height: '32px' }}
                onClick={() => {
                  onClose();
                  onNavigateToEntity(advisory.targetEntityId);
                }}
              >
                <MapPin size={13} />
                <span>Inspect on Map</span>
              </button>
            )}
            {advisory.domain === 'TRAFFIC' && onNavigateToScenarios && (
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                style={{ height: '32px' }}
                onClick={() => {
                  onClose();
                  onNavigateToScenarios();
                }}
              >
                <FlaskConical size={13} />
                <span>Test in Scenario Studio</span>
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="eval-action-btn eval-action-neutral"
              style={{ height: '32px' }}
              onClick={onClose}
            >
              Close
            </button>
            <button
              type="button"
              className="eval-action-btn eval-action-primary"
              style={{ height: '32px' }}
              onClick={() => onRequestAuthorize(advisory)}
            >
              <ShieldCheck size={13} />
              <span>{advisory.status === 'ACKNOWLEDGED' ? 'Re-Issue Work Order' : 'Authorize / Dispatch Order'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
