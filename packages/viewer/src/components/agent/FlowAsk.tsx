import { ActionIconButton, Button } from "@pervidere/design-system";
import { IconClose, IconFlows } from "@pervidere/design-system/icons";
import type { ReactNode } from "react";
import { answerCheckpoint } from "../../lib/agentLoop.ts";
import { changesLine, type FlowAsk, useAskLater } from "../../lib/flowAsk.ts";
import { goToFlow } from "../../lib/flowPill.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { flowAskMenu } from "./composerMenus.tsx";

/** A flow's question over the message box (lib/flowAsk.ts). `text`: what's written in the box, which goes with the answer; `taken`: it went; `permission`: the card of one, which has its own buttons. */
export function FlowAskCard({ ask, text, taken, permission }: { ask: FlowAsk; text: string; taken: () => void; permission: ReactNode }) {
  const { flow, item, here } = ask;
  const changes = changesLine(item);
  const later = () => useAskLater.setState({ id: item.id });
  const yes = () => (answerCheckpoint(item.id, true, text.trim()), taken());
  const no = () => (answerCheckpoint(item.id, false, text.trim()), taken());
  return (
    <div className="pv-ask pv-cut" role="group" aria-label={`${flow.name} needs your answer`} onContextMenu={(e) => openMenu(e, () => flowAskMenu(ask, later), flow.name)}>
      <div className="pv-ask__in pv-cut">
        <div className="pv-ask__head">
          <IconFlows size={15} aria-hidden />
          <b title={flow.name}>{flow.name}</b>
          <span>needs your answer</span>
          <ActionIconButton data-menu="" label={here ? "Answer later (it stays in the conversation)" : "Answer later (it stays in the top bar)"} icon={<IconClose />} size="2xs" color="fg.subtle" onClick={later} />
        </div>
        {item.kind === "permission" ? (
          permission
        ) : (
          <>
            <p className="pv-ask__text">{item.text}</p>
            <div className="pv-ask__acts">
              <span>{item.yes ? "What you write below goes with your answer" : `Or write below what to change${changes ? `: ${changes}` : ""}`}</span>
              {!here && (
                <Button size="xs" variant="outline" onClick={() => goToFlow(flow)}>
                  Open run
                </Button>
              )}
              {item.yes && (
                <Button size="xs" variant="outline" onClick={no}>
                  Don't
                </Button>
              )}
              <Button size="xs" colorPalette="accent" onClick={yes}>
                {item.yes ?? "Approve"}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
