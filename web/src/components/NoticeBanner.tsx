'use client';

import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import type { UserNotice } from '@/lib/friendlyErrors';

export function NoticeBanner({
  notice,
  onDismiss,
}: {
  notice: UserNotice | null;
  onDismiss: () => void;
}) {
  if (!notice) return null;

  const styles = {
    success: {
      wrap: 'border-emerald-400/30 bg-emerald-950/55 text-emerald-50',
      icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300 mt-0.5" />,
      title: 'text-emerald-200',
    },
    info: {
      wrap: 'border-sky-400/30 bg-sky-950/55 text-sky-50',
      icon: <Info className="h-4 w-4 shrink-0 text-sky-300 mt-0.5" />,
      title: 'text-sky-200',
    },
    warning: {
      wrap: 'border-amber-400/30 bg-amber-950/50 text-amber-50',
      icon: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300 mt-0.5" />,
      title: 'text-amber-200',
    },
    error: {
      wrap: 'border-rose-400/30 bg-rose-950/55 text-rose-50',
      icon: <XCircle className="h-4 w-4 shrink-0 text-rose-300 mt-0.5" />,
      title: 'text-rose-200',
    },
  }[notice.tone];

  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      aria-live={notice.tone === 'error' ? 'assertive' : 'polite'}
      className={`rounded-2xl border px-4 py-3.5 backdrop-blur-xl shadow-xl flex items-start gap-3 ${styles.wrap}`}
    >
      {styles.icon}
      <div className="min-w-0 flex-1 space-y-1">
        <p className={`text-sm font-semibold leading-snug ${styles.title}`}>{notice.title}</p>
        <p className="text-xs leading-relaxed text-slate-200/90">{notice.message}</p>
        {notice.hint && <p className="text-[11px] leading-relaxed text-slate-300/75">{notice.hint}</p>}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white transition"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
