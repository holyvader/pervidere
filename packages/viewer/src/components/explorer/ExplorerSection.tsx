import { IconChevronDown, IconChevronRight } from "@pervidere/design-system/icons";
import type { MenuEntry } from "@pervidere/design-system";
import type { ReactNode } from "react";
import { menuOn } from "../../lib/menuHost.ts";
import { sectionGrow, useSectionSizes } from "../../lib/sectionSizes.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { groups } from "../menus/menuParts.ts";
import { SectionSash } from "./SectionSash.tsx";
import "./explorer.css";

/**
 * One collapsible section of the Explorer side view (VS Code's view sections): a 22px header
 * (chevron, title in capitals, its actions on hover), then its content. Open sections share the
 * height by `grow`, or as dragged with the sash on a section's top edge (SectionSash); a closed one is only its header. Whether it's open is kept (`pervidere.explorer.<id>`).
 * `bare`: the view's own content, named by the view's bar: no header, always open.
 */
export function ExplorerSection({ id, title, grow = 1, defaultOpen = true, actions, menu, bare, children }: { id: string; title: ReactNode; grow?: number; defaultOpen?: boolean; actions?: ReactNode; menu?: () => MenuEntry[]; bare?: boolean; children: ReactNode }) {
  const [kept, setOpen] = usePersistentState(`pervidere.explorer.${id}`, defaultOpen);
  const open = bare || kept;
  const size = useSectionSizes((s) => s.sizes[id]);
  // the header's right-click: fold, then the section's own actions
  const headMenu = menuOn(() => groups([{ type: "item", value: "fold", label: open ? "Collapse section" : "Expand section", onSelect: () => setOpen(!open) }], menu?.()), typeof title === "string" ? title : undefined);
  return (
    <section className="pv-xsection" data-xsection={id} data-open={open || undefined} data-grow={grow} style={open ? { flexGrow: sectionGrow(size ?? grow) } : undefined} aria-label={typeof title === "string" ? title : undefined}>
      <SectionSash title={typeof title === "string" ? title : id} />
      {!bare && <div className="pv-xsection__head" onContextMenu={headMenu}>
        <button type="button" className="pv-xsection__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
          <span className="pv-xsection__title">{title}</span>
        </button>
        {open && actions && <span className="pv-xsection__actions">{actions}</span>}
      </div>}
      {open && <div className="pv-xsection__body">{children}</div>}
    </section>
  );
}
