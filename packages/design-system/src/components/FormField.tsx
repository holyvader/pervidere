import { Field, Flex } from "@chakra-ui/react";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";

export interface FormFieldProps {
  label: ReactNode;
  /** A quieter line under the control. */
  hint?: ReactNode;
  /** Shown instead of the hint, in red; marks the control invalid (`aria-invalid`). */
  error?: ReactNode;
  required?: boolean;
  /** Kept as written somewhere else (a file's own value): the control is read-only, with a lock. */
  locked?: boolean;
  readOnly?: boolean;
  children: ReactNode;
}

/**
 * A labelled form control (Chakra `Field`): the label, the control (an `Input`, `Textarea`, `Select`…),
 * then a hint or an error. The control inside gets its id, `aria-invalid` and `aria-describedby`.
 */
export function FormField({ label, hint, error, required, locked, readOnly, children }: FormFieldProps) {
  return (
    <Field.Root invalid={!!error} required={required} readOnly={locked || readOnly} gap="1">
      <Field.Label fontSize="note" fontWeight="medium" color="fg.muted">
        <Flex as="span" align="center" gap="1">
          {label}
          {locked && <Lock size={11} aria-hidden />}
        </Flex>
        {required && <Field.RequiredIndicator />}
      </Field.Label>
      {children}
      {error ? (
        <Field.ErrorText fontSize="note">{error}</Field.ErrorText>
      ) : locked ? (
        <Field.HelperText fontSize="note" color="fg.subtle">
          Kept as written in the file.
        </Field.HelperText>
      ) : hint ? (
        <Field.HelperText fontSize="note" color="fg.subtle">
          {hint}
        </Field.HelperText>
      ) : null}
    </Field.Root>
  );
}
