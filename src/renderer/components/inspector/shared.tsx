import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/** Card background used by every inspector section. */
export const sectionStyle: React.CSSProperties = { backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' };

/** Inputs and inner tiles sit one shade darker than their section. */
export const fieldStyle: React.CSSProperties = { backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' };

export const SectionTitle: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <div className={`text-[11px] font-semibold uppercase tracking-wider ${className}`} style={{ color: 'var(--orb-text-muted)' }}>
    {children}
  </div>
);

export const FieldLabel: React.FC<{ children: React.ReactNode; title?: string; htmlFor?: string }> = ({ children, title, htmlFor }) => (
  <label htmlFor={htmlFor} className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }} title={title}>
    {children}
  </label>
);

/** Copies text and remembers which item was copied for a moment, so its icon can turn into a check mark. */
export function useCopyFeedback(durationMs = 1300) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(
    (key: string, value: string) => {
      void navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopiedKey(null), durationMs);
    },
    [durationMs],
  );

  return { copiedKey, copy };
}

export const CopyIcon: React.FC<{ copied: boolean }> = ({ copied }) =>
  copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />;
