import { Button, SegmentedControl } from "@pervidere/design-system";
import { IconAgent, IconTerminal } from "@pervidere/design-system/icons";
import type { AgentEngine, TerminalInfo } from "@pervidere/schema";
import { nameOf } from "../../lib/assistants.ts";
import { backToChat, leaveTerminal, openInTerminal, showEdit, useEditShown } from "../../lib/chatTerminal.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { replaceTerminal, useTerminals, wishFocus } from "../../lib/terminal.ts";
import { TerminalScreen } from "../terminal/TerminalPanel.tsx";
import { chatTerminalMenu, modeEntries } from "./chatTerminalMenus.tsx";
import { PointedChip } from "./PointedChip.tsx";
import "./chatTerminal.css";

/** Chat, the app's own conversation, or Terminal, the assistant's own program going on with it (lib/chatTerminal.ts). */
export function ModeSwitch({ chat, terminal, engine, disabled, busy }: { chat?: { root: string; thread: string }; terminal?: TerminalInfo; engine: AgentEngine; disabled: boolean; busy: boolean }) {
  const ai = nameOf(engine);
  const pick = (v: string) => chat && (v === "terminal" ? void openInTerminal(chat.root, chat.thread) : backToChat(chat.root, chat.thread));
  return (
    <SegmentedControl
      label={`${ai} as`}
      compact
      value={terminal ? "terminal" : "chat"}
      options={[
        { value: "chat", label: "Chat", icon: <IconAgent size={13} />, title: terminal ? `Back to Chat: this conversation goes on there` : undefined, disabled },
        { value: "terminal", label: "Terminal", icon: <IconTerminal size={13} />, title: terminal ? undefined : busy ? `Terminal: ${ai} is working in this chat` : `Terminal: this conversation in ${ai}'s own program`, disabled: disabled || (busy && !terminal) },
      ]}
      onValueChange={pick}
      onSegmentContextMenu={(_, e) => chat && !disabled && openMenu(e, () => modeEntries(chat.root, chat.thread, busy), ai)}
    />
  );
}

/** A chat in the terminal: the program's screen in the conversation's place, and what the editor adds to it. */
export function ChatTerminal({ t }: { t: TerminalInfo }) {
  const ai = nameOf(t.assistant!.engine);
  const { root, thread, linked } = t.assistant!;
  const edits = useTerminals((s) => s.edits[t.id]);
  const asked = useTerminals((s) => s.closing?.id === t.id);
  const shown = useEditShown((s) => s.id);
  const first = edits?.[0];
  const ended = t.exitCode !== undefined;
  const stay = () => {
    useTerminals.setState({ closing: undefined });
    wishFocus(t.id);
  };
  return (
    <div className="pv-term pv-chatterm" role="group" aria-label={`${ai} in the terminal`} data-chat-terminal={t.id}>
      {asked && (
        <div
          role="alertdialog"
          aria-label="Back to Chat?"
          className="pv-term__ask"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            stay();
          }}
        >
          <span>{first ? `${ai} waits for your answer to an edit` : `${ai} is working`}. Going back to Chat stops it.</span>
          <Button size="2xs" variant="ghost" autoFocus onClick={stay}>
            Stay
          </Button>
          <Button size="2xs" variant="outline" color="diff.removed.fg" onClick={() => void leaveTerminal(root, thread)}>
            Stop it
          </Button>
        </div>
      )}
      {!asked && first && first.id !== shown && (
        <div className="pv-term__ask" role="status">
          <span className="pv-chatterm__edit" title={first.file}>
            Edit to review: <code>{first.file.split("/").pop()}</code>
          </span>
          <Button size="2xs" colorPalette="accent" onClick={() => showEdit(first.id)}>
            Review
          </Button>
        </div>
      )}
      {ended && (
        <div className="pv-term__ask" role="status">
          <span>{ai}'s program ended.</span>
          <Button size="2xs" variant="ghost" onClick={() => void replaceTerminal(t.id)}>
            Start again
          </Button>
          <Button size="2xs" variant="outline" onClick={() => void leaveTerminal(root, thread)}>
            Back to Chat
          </Button>
        </div>
      )}
      <TerminalScreen
        id={t.id}
        onMenu={(e, s) =>
          openMenu(
            e,
            () =>
              chatTerminalMenu(t, s.menuState(t.id), {
                openLink: (l) => s.openLink(t.id, l),
                copy: () => s.copySelection(t.id),
                paste: () => void s.pasteInto(t.id),
                selectAll: () => s.selectAll(t.id),
                ...(first ? { review: () => showEdit(first.id) } : {}),
                ...(ended ? { again: () => void replaceTerminal(t.id) } : {}),
              }),
            ai,
          )
        }
      />
      {linked && !ended && (
        <div className="pv-chatterm__foot">
          <PointedChip one />
        </div>
      )}
    </div>
  );
}
