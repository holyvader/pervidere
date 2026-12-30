import { Button, Popover } from "@pervidere/design-system";
import { IconContracts, IconPlay } from "@pervidere/design-system/icons";
import { useMemo, useState } from "react";
import { listBy, runLines, showContracts, showLine, useContractViews } from "../../lib/contracts.ts";
import { countLine, evidence, type FileContracts as Lines, fileContracts, folderName, headline, type LineView } from "../../lib/contractsView.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useTests } from "../../lib/tests.ts";
import { CantRunNote } from "./CantRunNote.tsx";
import { fileContractsMenu, lineInCodeMenu } from "./contractsMenu.tsx";
import { StateBadge, StateIcon } from "./StateBadge.tsx";
import "./contracts.css";

/** The contract lines about the file open in Code and whether they hold: a chip in its path row, the lines under it. Nothing when there are none. */
export function FileContracts({ file }: { file: string }) {
  const views = useContractViews();
  const links = useTests((s) => s.info?.links[file]);
  const of = useMemo(() => fileContracts(views, file, links?.map((l) => l.test) ?? []), [views, file, links]);
  const [open, setOpen] = useState(false);
  const h = of && headline(of.counts);
  if (!of || !h) return null;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Contracts of this file"
      width="460px"
      placement="bottom-end"
      trigger={
        <button type="button" className="pv-ct-file" data-menu="" data-state={h.state} aria-label={`Contracts of this file: ${h.text}`} title={`Contracts of this file: ${countLine(of.counts)}`} onContextMenu={(e) => openMenu(e, () => fileContractsMenu(of, file), "Contracts")}>
          <StateIcon state={h.state} size={14} /> <StateBadge state={h.state} text={h.text} icon={false} quiet />
        </button>
      }
    >
      <FileLines of={of} file={file} close={() => setOpen(false)} />
    </Popover>
  );
}

function FileLines({ of, file, close }: { of: Lines; file: string; close: () => void }) {
  const tested = of.about.filter((l) => l.line.tests.length);
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  return (
    <div className="pv-ct-file__pop" onContextMenu={(e) => openMenu(e, () => fileContractsMenu(of, file), "Contracts")}>
      <div className="pv-ct-file__list">
        <CantRunNote lines={tested} />
        {of.about.length > 0 && <Group title="About this file" lines={of.about} close={close} />}
        {of.rules.length > 0 && <Group title={of.about.length ? "Other rules that hold here" : "Rules that hold here"} lines={of.rules} close={close} />}
      </div>
      <div className="pv-ct-file__foot">
        {tested.length > 0 && (
          <Button size="xs" variant="outline" data-act="run-file-lines" disabled={busy} onClick={() => void runLines(tested)}>
            <IconPlay size={13} /> Run their tests
          </Button>
        )}
        <Button size="xs" variant="outline" data-act="show-file-contract" onClick={() => (close(), listBy("folders"), showContracts({ folder: of.dir }))}>
          <IconContracts size={13} /> {of.dir ? `All of ${of.dir}` : folderName("")}
        </Button>
      </div>
    </div>
  );
}

function Group({ title, lines, close }: { title: string; lines: LineView[]; close: () => void }) {
  return (
    <section>
      <h3>{title}</h3>
      {lines.map((l) => (
        <button key={l.key} type="button" className="pv-ct-file__row" data-id={l.line.id} data-state={l.state} data-menu="" onClick={() => (close(), showLine(l))} onContextMenu={(e) => openMenu(e, () => lineInCodeMenu(l), l.line.id)}>
          <span className="pv-ct-file__text">
            <span className="pv-ct__id">{l.line.id}</span> {l.line.text}
            <span className="pv-ct__quiet">{evidence(l)}</span>
          </span>
          <StateBadge state={l.state} quiet />
        </button>
      ))}
    </section>
  );
}
