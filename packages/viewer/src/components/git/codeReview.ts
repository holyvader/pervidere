import type { ReviewThread } from "@pervidere/schema";
import { createContext } from "react";
import type { DraftComment, LineComment } from "../../lib/review.ts";
import type { ThreadActions } from "../review/ReviewThreads.tsx";

/**
 * Review comments in the code (a pull / merge request compared): its threads under their lines
 * (Reply, Resolve), the drafts kept for the review, and a "+" on each line to write a new one.
 */
export interface CodeReview {
  threads: ReviewThread[];
  drafts: DraftComment[];
  actions: ThreadActions;
  /** A new comment: posted now, or kept as a draft for Submit review. */
  add: (c: LineComment, now: boolean) => Promise<void>;
  editDraft: (id: string, body: string) => void;
  removeDraft: (id: string) => void;
  /** A thread or draft to bring into sight (the Comments list's pick). */
  flash?: string;
}
export const CodeReviewContext = createContext<CodeReview | undefined>(undefined);
