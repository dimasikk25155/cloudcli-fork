import React from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';

type WorkbenchToggleProps = {
  /** Desktop: the canvas is shown next to the chat. */
  active: boolean;
  onClick: () => void;
  /** Phone (≤768 px): «Холст» opens the canvas over the chat. */
  isMobile: boolean;
};

/** «Холст» switch in the chat header (mod `modWorkbench`). */
export default function WorkbenchToggle({ active, onClick, isMobile }: WorkbenchToggleProps) {
  const label = 'Холст';
  const Icon = active && !isMobile ? PanelRightClose : PanelRightOpen;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={isMobile ? undefined : active}
      title={isMobile ? 'Открыть холст' : active ? 'Скрыть холст' : 'Открыть холст рядом с чатом'}
      aria-label={isMobile ? 'Открыть холст' : active ? 'Скрыть холст' : 'Открыть холст'}
      className={`inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors ${
        active && !isMobile ? 'bg-primary/10 text-primary' : 'text-foreground/80 hover:bg-accent hover:text-foreground'
      }`}
      data-workbench-toggle
    >
      <Icon className="h-4 w-4" aria-hidden />
      {/* Phone: icon only, so the header tabs keep their room (390 px).
          Desktop: the label only on wide screens — at 1440 px it pushed the
          right-hand group into the centred session title. */}
      {!isMobile && <span className="hidden 2xl:inline">{label}</span>}
    </button>
  );
}
