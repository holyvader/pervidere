import { createContext, useContext } from "react";
import { engineOf, useAgent } from "../../lib/agent.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { useThreads } from "../../lib/threads.ts";

/*
 * A chat drawn outside the assistant's panel, of a project that may not be the one on screen (the
 * Overview's Chat tab). Its cards ask here whose chat they are in; in the panel there is none, and they
 * act on the chat on screen as before.
 */
export interface ChatPlace {
  root: string;
  thread: string;
  /** Puts text in the box under this chat. */
  compose: (text: string) => void;
  /** Shows what changed in a file of its project. */
  showFile: (path: string) => void;
}
export const ChatAt = createContext<ChatPlace | undefined>(undefined);
export const useChatAt = () => useContext(ChatAt);

/** The assistant's name in the chat a card is in. */
export function useChatName(): string {
  const at = useChatAt();
  const s = useAssistants();
  const away = useThreads((t) => (at && !(t.shown?.root === at.root && t.shown.thread === at.thread) ? at : undefined));
  const kept = useThreads((t) => (away ? t.byProject[away.root]?.conv[away.thread] : undefined));
  const here = useAgent((a) => engineOf(a, s));
  return nameOf(away ? engineOf(kept ?? {}, s) : here);
}
