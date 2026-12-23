import { Button as ChakraButton, type ButtonProps } from "@chakra-ui/react";
import { forwardRef } from "react";

/** A button with a name: two corners cut like the logo (shapes.css). Icon-only buttons (`ActionIconButton`) keep their small round corners. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ className, ...rest }, ref) {
  return <ChakraButton ref={ref} className={className ? `pv-cut pv-cut--sm ${className}` : "pv-cut pv-cut--sm"} {...rest} />;
});
