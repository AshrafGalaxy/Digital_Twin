import React from 'react';

export interface SkeletonBlockProps {
  width?: string | number;
  height?: string | number;
  radius?: string;
  className?: string;
  style?: React.CSSProperties;
}

export const SkeletonBlock: React.FC<SkeletonBlockProps> = ({
  width = '100%',
  height = '12px',
  radius,
  className = '',
  style,
}) => {
  const mergedStyle: React.CSSProperties = {
    width,
    height,
    ...(radius ? { borderRadius: radius } : {}),
    ...style,
  };

  return (
    <span
      aria-hidden="true"
      className={`dt-skeleton-line ${className}`.trim()}
      style={mergedStyle}
    />
  );
};

export interface SkeletonCardProps {
  rows?: number;
  showHeader?: boolean;
  showFooter?: boolean;
  compact?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const DEFAULT_ROW_WIDTHS = ['44%', '78%', '62%', '86%', '54%'];

export const SkeletonCard: React.FC<SkeletonCardProps> = ({
  rows = 2,
  showHeader = true,
  showFooter = false,
  compact = false,
  className = '',
  style,
}) => {
  const rowCount = Math.max(1, rows);

  return (
    <div
      aria-hidden="true"
      className={`dt-skeleton-card ${compact ? 'dt-skeleton-card--compact' : ''} ${className}`.trim()}
      style={style}
    >
      {showHeader && (
        <div className="dt-skeleton-card-header">
          <SkeletonBlock width="42%" height={compact ? '10px' : '11px'} />
          <SkeletonBlock width="56px" height={compact ? '16px' : '18px'} radius="999px" />
        </div>
      )}
      <div className="dt-skeleton-card-body">
        <SkeletonBlock width="58%" height={compact ? '20px' : '26px'} />
        {Array.from({ length: rowCount }).map((_, idx) => (
          <SkeletonBlock
            key={idx}
            width={DEFAULT_ROW_WIDTHS[(idx + 1) % DEFAULT_ROW_WIDTHS.length]}
            height={compact ? '10px' : '11px'}
          />
        ))}
      </div>
      {showFooter && (
        <div className="dt-skeleton-card-footer">
          <SkeletonBlock width="68%" height="10px" />
        </div>
      )}
    </div>
  );
};

export interface SkeletonKpiGridProps {
  count?: number;
  className?: string;
}

export const SkeletonKpiGrid: React.FC<SkeletonKpiGridProps> = ({
  count = 4,
  className = 'eval-kpi-grid',
}) => {
  return (
    <div aria-hidden="true" className={className}>
      {Array.from({ length: count }).map((_, idx) => (
        <SkeletonCard key={idx} rows={2} showHeader showFooter />
      ))}
    </div>
  );
};

export interface SkeletonTableRowsProps {
  rows?: number;
  columns?: number;
  columnWidths?: string[];
}

const DEFAULT_COL_WIDTHS = ['78%', '56%', '64%', '48%', '72%', '44%'];

export const SkeletonTableRows: React.FC<SkeletonTableRowsProps> = ({
  rows = 4,
  columns = 5,
  columnWidths,
}) => {
  return (
    <>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <tr key={rowIdx} aria-hidden="true" className="dt-skeleton-table-row">
          {Array.from({ length: columns }).map((__, colIdx) => {
            const width =
              columnWidths?.[colIdx] ??
              DEFAULT_COL_WIDTHS[(rowIdx + colIdx) % DEFAULT_COL_WIDTHS.length];
            return (
              <td key={colIdx}>
                <SkeletonBlock width={width} height="12px" />
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
};
