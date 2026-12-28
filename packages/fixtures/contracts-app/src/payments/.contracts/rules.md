# How payments are built
tags: payments, architecture

## Rules
PAY-R1 the rest of the app uses only the payment service
  outside uses only: payment-service.ts
  known: src/reports/daily.ts -> src/payments/ledger.ts
PAY-R2 only the provider client talks to the provider
  only provider-client.ts imports: node:https
