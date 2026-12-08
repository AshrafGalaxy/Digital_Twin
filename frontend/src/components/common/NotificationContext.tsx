import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';

export type NotificationVariant = 'success' | 'info' | 'warning' | 'error' | 'loading';

export interface NotificationAction {
  label: string;
  onClick: () => void;
}

export interface NotifyOptions {
  id?: string;
  title: string;
  description?: string;
  variant?: NotificationVariant;
  durationMs?: number;
  action?: NotificationAction;
}

export interface NotificationItem {
  id: string;
  title: string;
  description?: string;
  variant: NotificationVariant;
  durationMs: number;
  action?: NotificationAction;
  createdAt: number;
}

export interface NotificationApi {
  show: (options: NotifyOptions) => string;
  update: (id: string, options: Omit<NotifyOptions, 'id'>) => void;
  dismiss: (id: string) => void;
  clearAll: () => void;
  success: (title: string, description?: string, options?: Partial<NotifyOptions>) => string;
  info: (title: string, description?: string, options?: Partial<NotifyOptions>) => string;
  warning: (title: string, description?: string, options?: Partial<NotifyOptions>) => string;
  error: (title: string, description?: string, options?: Partial<NotifyOptions>) => string;
  loading: (title: string, description?: string, options?: Partial<NotifyOptions>) => string;
  setSurfaceTheme: (theme: 'dark' | 'light' | null) => void;
}

const MAX_VISIBLE_TOASTS = 4;

function defaultDurationForVariant(variant: NotificationVariant): number {
  switch (variant) {
    case 'error':
    case 'loading':
      return 0;
    case 'warning':
      return 6000;
    case 'success':
    case 'info':
    default:
      return 4500;
  }
}

const NOOP_NOTIFY: NotificationApi = {
  show: (options) => options.id || 'noop-toast',
  update: () => undefined,
  dismiss: () => undefined,
  clearAll: () => undefined,
  success: (_title, _desc, options) => options?.id || 'noop-toast',
  info: (_title, _desc, options) => options?.id || 'noop-toast',
  warning: (_title, _desc, options) => options?.id || 'noop-toast',
  error: (_title, _desc, options) => options?.id || 'noop-toast',
  loading: (_title, _desc, options) => options?.id || 'noop-toast',
  setSurfaceTheme: () => undefined,
};

const NotificationContext = createContext<NotificationApi>(NOOP_NOTIFY);

export const useNotify = (): NotificationApi => useContext(NotificationContext);

interface ToastCardProps {
  item: NotificationItem;
  onDismiss: (id: string) => void;
}

const ToastCard: React.FC<ToastCardProps> = ({ item, onDismiss }) => {
  const [paused, setPaused] = useState<boolean>(false);

  useEffect(() => {
    if (paused || item.durationMs <= 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      onDismiss(item.id);
    }, item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item.id, item.durationMs, item.createdAt, paused, onDismiss]);

  const renderIcon = () => {
    switch (item.variant) {
      case 'success':
        return <CheckCircle2 size={17} className="dt-toast-icon" aria-hidden="true" />;
      case 'warning':
        return <AlertTriangle size={17} className="dt-toast-icon" aria-hidden="true" />;
      case 'error':
        return <AlertCircle size={17} className="dt-toast-icon" aria-hidden="true" />;
      case 'loading':
        return <Loader2 size={17} className="dt-toast-icon animate-spin" aria-hidden="true" />;
      case 'info':
      default:
        return <Info size={17} className="dt-toast-icon" aria-hidden="true" />;
    }
  };

  const isAssertive = item.variant === 'error' || item.variant === 'warning';

  return (
    <div
      className={`dt-toast-card dt-toast-${item.variant}`}
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      data-testid={`toast-${item.variant}`}
    >
      <div className="dt-toast-rail" aria-hidden="true" />
      <div className="dt-toast-body">
        <div className="dt-toast-icon-wrap">{renderIcon()}</div>
        <div className="dt-toast-copy">
          <div className="dt-toast-title">{item.title}</div>
          {item.description && <div className="dt-toast-desc">{item.description}</div>}
          {item.action && (
            <button
              type="button"
              className="dt-toast-action"
              onClick={() => {
                item.action?.onClick();
                onDismiss(item.id);
              }}
            >
              {item.action.label}
            </button>
          )}
        </div>
        <button
          type="button"
          className="dt-toast-close"
          onClick={() => onDismiss(item.id)}
          aria-label={`Dismiss notification: ${item.title}`}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [surfaceTheme, setSurfaceTheme] = useState<'dark' | 'light' | null>(null);
  const seqRef = useRef<number>(1);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    setItems([]);
  }, []);

  const show = useCallback((options: NotifyOptions): string => {
    const variant: NotificationVariant = options.variant || 'info';
    const durationMs =
      typeof options.durationMs === 'number' ? options.durationMs : defaultDurationForVariant(variant);
    const id = options.id || `dt-toast-${Date.now()}-${seqRef.current++}`;
    const entry: NotificationItem = {
      id,
      title: options.title,
      description: options.description,
      variant,
      durationMs,
      action: options.action,
      createdAt: Date.now(),
    };

    setItems((prev) => {
      const idx = prev.findIndex((existing) => existing.id === id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = entry;
        return next;
      }
      const next = [...prev, entry];
      if (next.length <= MAX_VISIBLE_TOASTS) {
        return next;
      }
      // Prefer dropping oldest non-loading/non-error toast first
      const droppableIdx = next.findIndex((t) => t.variant !== 'loading' && t.variant !== 'error');
      if (droppableIdx !== -1) {
        next.splice(droppableIdx, 1);
        return next;
      }
      return next.slice(next.length - MAX_VISIBLE_TOASTS);
    });

    return id;
  }, []);

  const update = useCallback(
    (id: string, options: Omit<NotifyOptions, 'id'>) => {
      show({ ...options, id });
    },
    [show]
  );

  const api = useMemo<NotificationApi>(
    () => ({
      show,
      update,
      dismiss,
      clearAll,
      success: (title, description, options) =>
        show({ ...options, title, description, variant: 'success' }),
      info: (title, description, options) =>
        show({ ...options, title, description, variant: 'info' }),
      warning: (title, description, options) =>
        show({ ...options, title, description, variant: 'warning' }),
      error: (title, description, options) =>
        show({ ...options, title, description, variant: 'error' }),
      loading: (title, description, options) =>
        show({ ...options, title, description, variant: 'loading' }),
      setSurfaceTheme,
    }),
    [show, update, dismiss, clearAll]
  );

  return (
    <NotificationContext.Provider value={api}>
      {children}
      <div
        className="dt-toast-viewport"
        role="region"
        aria-label="Platform Notifications"
        data-testid="notification-viewport"
        data-surface-theme={surfaceTheme ?? undefined}
      >
        {items.map((item) => (
          <ToastCard key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </NotificationContext.Provider>
  );
};
