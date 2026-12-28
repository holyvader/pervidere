# Pervidere
tags: architecture

How the parts of the app depend on each other. A package's own rules are in its folder.

## Rules
PV-R1 Chakra is used only through the design system
  only packages/design-system imports: @chakra-ui/react
PV-R2 icons and styling libraries come only through the design system
  only packages/design-system imports: lucide-react, @emotion/*

## Always
PV-1 no file of the app imports itself, not through other files either
