import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { type CutPath, fitPath, isLongPath, watchRoom } from "../../lib/fitPath.ts";
import "./fitPath.css";

/**
 * A path in the conversation: whole while it fits on a line, else with its middle left out
 * (lib/fitPath.ts). The whole path is its tooltip then, unless what it is in has one of its own (`plain`).
 * `children`: how it's drawn whole, when that isn't just its text. Anything that isn't a path stays as it is.
 */
export function FitPath({ path, plain, children }: { path: string; plain?: boolean; children?: ReactNode }) {
  return isLongPath(path) ? <Fitted path={path} plain={plain} children={children} /> : <>{children ?? path}</>;
}

function Fitted({ path, plain, children }: { path: string; plain?: boolean; children?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [drawn, setDrawn] = useState<{ path: string; cut?: CutPath; fits: boolean }>();
  const measure = () => {
    const next = ref.current && fitPath(ref.current, path);
    if (next) setDrawn((d) => (d?.path === path && d.fits === next.fits && d.cut?.head === next.cut?.head && d.cut?.gone === next.cut?.gone ? d : { path, ...next }));
  };
  // on every draw too: what stands beside it may have changed
  useLayoutEffect(measure);
  useLayoutEffect(() => watchRoom(ref.current!, measure), [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = drawn?.path === path ? drawn : undefined;
  const cut = now?.cut;
  return (
    <span ref={ref} data-path-cut={cut ? "" : undefined} title={cut && !plain ? path : undefined} style={now?.fits ? { whiteSpace: "nowrap" } : undefined}>
      {cut ? (
        <>
          {cut.head}
          <span className="pv-path__dots" aria-hidden />
          <span className="pv-path__gone">{cut.gone}</span>
          {cut.tail}
        </>
      ) : (
        (children ?? path)
      )}
    </span>
  );
}
