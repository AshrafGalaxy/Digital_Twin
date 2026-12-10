import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Info, X } from 'lucide-react';

interface CaveatNoticePillProps {
  label: string;
  title: string;
  message: string;
  icon?: 'alert' | 'info';
}

interface PopoverGeometry {
  left: number;
  width: number;
  arrowLeft: number;
}

/**
 * Compact header pill with viewport-clamped speech-bubble popover (Strategy 1).
 */
export const CaveatNoticePill: React.FC<CaveatNoticePillProps> = ({
  label,
  title,
  message,
  icon = 'alert'
}) => {
  const TriggerIcon = icon === 'info' ? Info : AlertTriangle;
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [geometry, setGeometry] = useState<PopoverGeometry>({
    left: -300,
    width: 420,
    arrowLeft: 360
  });
  const containerRef = useRef<HTMLDivElement>(null);

  const updatePopoverGeometry = useCallback(() => {
    const el = containerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const margin = 16;
    const maxW = Math.max(240, window.innerWidth - margin * 2);
    const panelWidth = Math.min(420, maxW);

    // Prefer aligning panel right edge with the pill right edge, clamped cleanly inside viewport
    const desiredViewportLeft = rect.right - panelWidth;
    const clampedViewportLeft = Math.max(
      margin,
      Math.min(desiredViewportLeft, window.innerWidth - panelWidth - margin)
    );
    const relativeLeft = clampedViewportLeft - rect.left;
    const triggerCenterRelativeToPanel = rect.width / 2 - relativeLeft;
    const arrowLeft = Math.max(20, Math.min(panelWidth - 20, triggerCenterRelativeToPanel));

    setGeometry({
      left: Math.round(relativeLeft),
      width: Math.round(panelWidth),
      arrowLeft: Math.round(arrowLeft)
    });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePopoverGeometry();
  }, [isOpen, updatePopoverGeometry]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('resize', updatePopoverGeometry);
    window.addEventListener('scroll', updatePopoverGeometry, true);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('resize', updatePopoverGeometry);
      window.removeEventListener('scroll', updatePopoverGeometry, true);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen, updatePopoverGeometry]);

  return (
    <div className="caveat-pill-wrap" ref={containerRef}>
      <button
        type="button"
        className={`caveat-pill-trigger ${isOpen ? 'open' : ''}`}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={title}
      >
        <TriggerIcon size={12} style={{ flexShrink: 0 }} aria-hidden="true" />
        <span>{label}</span>
      </button>

      {isOpen && (
        <div
          className="caveat-popover-panel"
          role="dialog"
          aria-label={title}
          style={{
            left: `${geometry.left}px`,
            width: `${geometry.width}px`
          }}
        >
          <span
            className="caveat-popover-arrow"
            style={{ left: `${geometry.arrowLeft}px` }}
            aria-hidden="true"
          />
          <div className="caveat-popover-header">
            <span className="caveat-popover-title">
              <TriggerIcon size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
              <span>{title}</span>
            </span>
            <button
              type="button"
              className="caveat-popover-close"
              onClick={() => setIsOpen(false)}
              aria-label={`Close ${label}`}
            >
              <X size={13} />
            </button>
          </div>
          <p className="caveat-popover-body">{message}</p>
        </div>
      )}
    </div>
  );
};
