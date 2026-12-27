import type { MouseEvent, ReactNode } from "react";

interface PanelSectionProps {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  /** A control at the right of the header (a "+" button): using it doesn't fold the section. */
  action?: ReactNode;
  /** A control right after the title (the Materials panel's assets button): using it doesn't fold the section either. */
  titleAction?: ReactNode;
}

/**
 * A click in the summary folds the section; one on its controls shouldn't. A checkbox (the Effects
 * toggle) never folds it, and cancelling its click would undo the change it just made.
 */
const keepSectionOpen = (event: MouseEvent) => {
  if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
};

export function PanelSection({ title, children, defaultOpen = true, action, titleAction }: PanelSectionProps) {
  return (
    <details className="section" open={defaultOpen}>
      <summary className="section-header">
        <div className="section-title-row">
          <i className="ti ti-chevron-right chevron"></i>
          <span className="section-label">{title}</span>
          {titleAction && (
            <div className="section-action" onClick={keepSectionOpen}>
              {titleAction}
            </div>
          )}
        </div>
        {action && (
          <div className="section-action" onClick={keepSectionOpen}>
            {action}
          </div>
        )}
      </summary>
      <div className="section-body">
        {children}
      </div>
    </details>
  );
}
