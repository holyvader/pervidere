# Sample shop
tags: architecture

A small shop with orders and payments, made up to show contracts. Change the amounts and rules to your own.

## Rules
APP-R1 business code never draws anything: it doesn't know about React or the screens
  only src/ui, src/main.tsx imports: react, src/ui
APP-R2 money is counted in whole grosze, with src/money.ts
APP-R3 business code never reads files
  never imports: node:fs
