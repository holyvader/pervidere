import type { MouseEvent, ReactNode } from "react";
import { IconClose, IconDetails, IconDone, IconError, IconWarning } from "../icons.ts";
import type { NoticeKind } from "../statusTones.ts";
import { ActionIconButton } from "./ActionIconButton.tsx";
import "./noticeCard.css";

export type { NoticeKind } from "../statusTones.ts";

export interface NoticeCardProps {
  kind: NoticeKind;
  children: ReactNode;
  /** Who says it, over the words, when it isn't the app itself. */
  title?: string;
  /** Beside the title: "1 of 3". */
  aside?: string;
  /** The one thing to do about it. */
  action?: { label: string; onClick: () => void };
  onClose?: () => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
}

/** Each kind's icon. */
export const NOTICE_ICONS = { done: IconDone, info: IconDetails, warning: IconWarning, failed: IconError };

/**
 * A message of the app over the window: a card in the theme's panel colours and shape, where only the icon
 * has the kind's colour. A failure is tinted red with a line on top, so it isn't missed.
 */
export function NoticeCard({ kind, children, title, aside, action, onClose, onContextMenu }: NoticeCardProps) {
  const Icon = NOTICE_ICONS[kind];
  return (
    <div className="pv-notice pv-cut" data-kind={kind} role={kind === "failed" ? "alert" : "status"} {...(onContextMenu ? { "data-menu": "", tabIndex: -1, onContextMenu } : {})}>
      <Icon size={16} className="pv-notice__icon" aria-hidden />
      <span className="pv-notice__text">
        {title && (
          <span className="pv-notice__head">
            <b>{title}</b>
            {aside && <span>{aside}</span>}
          </span>
        )}
        {children}
      </span>
      {action && (
        <button type="button" className="pv-notice__action" onClick={action.onClick}>
          {action.label}
        </button>
      )}
      {onClose && <ActionIconButton label="Close" icon={<IconClose size={14} />} size="2xs" onClick={onClose} />}
    </div>
  );
}
