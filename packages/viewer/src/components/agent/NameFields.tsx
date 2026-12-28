import { Button, FormField, Input } from "@pervidere/design-system";
import { ID_HINT, idFrom, shownName, typedTitle } from "../../lib/shownName.ts";

/** The two fields a new agent, skill or flow is named with. */
export interface Naming {
  title: string;
  /** The id. */
  name: string;
  /** The user wrote the id: it no longer follows the name. */
  ownId?: boolean;
}

/** Name (any words) and ID (its file's name): a new one's follows the name until it's written by hand; a saved one's stays. */
export function NameFields({ value, onChange, create, idError }: { value: Naming; onChange: (v: Naming) => void; create: boolean; idError?: string }) {
  return (
    <>
      <FormField label="Name" required={create}>
        <Input size="sm" value={value.title} placeholder={create ? undefined : shownName(value)} onChange={(e) => {
          const title = typedTitle(e.target.value);
          onChange({ ...value, title, ...(create && !value.ownId ? { name: idFrom(title) } : {}) });
        }} />
      </FormField>
      <FormField label="ID" required={create} error={idError} readOnly={!create} hint={create ? (value.ownId ? ID_HINT : "Follows the name until you change it. It names the file, and can't be changed later.") : "Its file's name: assistants and flows know it by this."}>
        <Input size="sm" fontFamily="mono" value={value.name} readOnly={!create} onChange={(e) => onChange({ ...value, name: e.target.value.trim(), ownId: true })} />
      </FormField>
      {create && value.ownId && value.name !== idFrom(value.title) && !!idFrom(value.title) && (
        <Button size="2xs" variant="ghost" color="fg.muted" alignSelf="flex-start" mt="-2" onClick={() => onChange({ ...value, name: idFrom(value.title), ownId: false })}>
          Make it from the name
        </Button>
      )}
    </>
  );
}
