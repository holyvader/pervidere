import { Alert, Box, Button } from "@pervidere/design-system";
import { useExplorer } from "../store.ts";

/** A short message at the bottom of the canvas (store `notice`); click to dismiss. Its action (D9) runs and dismisses. */
export function Notice() {
  const notice = useExplorer((s) => s.notice);
  const action = useExplorer((s) => s.noticeAction);
  if (!notice) return null;
  return (
    <Box position="absolute" bottom="24" left="50%" transform="translateX(-50%)" zIndex="1300" maxW="520px" onClick={() => useExplorer.getState().notify(undefined)} cursor="pointer">
      <Alert status="warning" title={notice}>
        {action && (
          <Button size="2xs" variant="outline" mt="1" onClick={(e) => (e.stopPropagation(), useExplorer.getState().notify(undefined), action.run())}>
            {action.label}
          </Button>
        )}
      </Alert>
    </Box>
  );
}
