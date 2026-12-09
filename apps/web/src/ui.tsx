import type { ReactNode } from 'react';

export function ErrorBanner({ message }: { message: string | null }): ReactNode {
  if (message === null || message.length === 0) {
    return null;
  }
  return (
    <div className="alert alert-error" role="alert">
      {message}
    </div>
  );
}

export function StatusPill({ active }: { active: boolean }): ReactNode {
  return (
    <span className={active ? 'pill pill-active' : 'pill pill-muted'}>
      {active ? 'Active' : 'Archived'}
    </span>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}): ReactNode {
  return (
    <div className="page-header">
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      {actions === undefined ? null : <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }): ReactNode {
  return <div className="empty-state">{children}</div>;
}
