import { Alert, Text } from "@pervidere/design-system";
import { listShown, type Refusal } from "../../lib/gitWrite.ts";

/** A write dialog's refusal (design §3): the line, the files (8 at most, "+N more"), the line after. */
export function RefusalAlert({ refusal }: { refusal: Refusal }) {
  const { shown, more } = listShown(refusal.files ?? []);
  return (
    <div data-refusal={refusal.code} role="alert">
      <Alert status={refusal.code === "error" || refusal.code === "network" ? "error" : "warning"} title={refusal.text}>
        {shown.length > 0 && (
          <ul className="pv-gitlog__refusal-files">
            {shown.map((f) => (
              <li key={f} className="pv-gitlog__mono">
                {f}
              </li>
            ))}
            {more > 0 && <li>+{more} more</li>}
          </ul>
        )}
        {refusal.after && <Text fontSize="sm">{refusal.after}</Text>}
      </Alert>
    </div>
  );
}
