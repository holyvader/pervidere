import { Button, HStack, Input, Modal, Text, VStack } from "@pervidere/design-system";
import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import { useRef, useState } from "react";
import { pinSnapshot } from "../../lib/coverage.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { closeRunName as close, RUN_NAME_MAX, runNameOk, useRenameRun } from "../../lib/runName.ts";
import { renameRunMenu } from "./runNameMenu.ts";

/** The prompt for a kept run's name (lib/runName.ts). */
export function RenameRunDialog() {
  const run = useRenameRun((s) => s.run);
  if (!run) return null;
  return <RenamePrompt key={run.id} run={run} />;
}

function RenamePrompt({ run }: { run: CoverageSnapshotInfo }) {
  const [name, setName] = useState(run.pinned ?? run.git?.branch ?? "baseline");
  const input = useRef<HTMLInputElement>(null);
  const ok = runNameOk(name);
  const save = () => {
    if (!ok) return;
    close();
    void pinSnapshot(run.id, ok);
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={run.pinned ? "Rename the kept run" : "Keep this run as a baseline"}
      description={run.scope.label}
      size="sm"
      initialFocusEl={input}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest("input")) return;
        openMenu(e, () => renameRunMenu(name, save, !!run.pinned));
      }}
      footer={
        <HStack>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button colorPalette="accent" disabled={!ok} onClick={save} data-run-name-ok="">
            {run.pinned ? "Rename" : "Keep"}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="2" data-menu="" tabIndex={-1}>
        <Input
          ref={input}
          size="sm"
          aria-label="Name of the kept run"
          data-run-name=""
          value={name}
          maxLength={RUN_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
        />
        <Text fontSize="xs" color="fg.muted">
          Kept runs stay until you unpin them (5 per package).
        </Text>
      </VStack>
    </Modal>
  );
}
