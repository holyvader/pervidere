import { IconAgent } from "@pervidere/design-system/icons";
import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { connectAll, offerLabel, useConnectOffer } from "../../lib/connectorsDraft.ts";
import "./connectAll.css";

/**
 * Where requests are shown (the call tree's bar, the Endpoints head): the open project's requests the code doesn't
 * tell, put to the assistant all at once; while one is at them, and until its proposals are reviewed, that instead
 * (CONN-12). A plain one-action button: its entry is in the menus of the requests and of the Endpoints head.
 */
export function ConnectAll() {
  const offer = useConnectOffer();
  const engine = useEngine();
  const ai = engine && nameOf(engine);
  if (!offer || !ai) return null;
  const n = offer.n === 1 ? "1 request" : `${offer.n} requests`;
  return (
    <button
      type="button"
      className="pv-connect-all"
      data-connect-all={offer.kind}
      title={offer.kind === "connect" ? `The code doesn't tell what ${n} of this project ${offer.n === 1 ? "is" : "are"}. ${ai} reads the code and says, for you to review.` : offer.kind === "review" ? "What the assistant told about this project's requests: nothing is kept until you review it" : "Show how far it is"}
      onClick={(e) => (e.stopPropagation(), connectAll())}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <IconAgent size={12} /> {offerLabel(offer, ai)}
    </button>
  );
}
