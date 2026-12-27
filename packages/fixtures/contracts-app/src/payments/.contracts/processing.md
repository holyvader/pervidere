# Processing a payment

A payment can be processed only if everything under Requires is true.

## Requires
PAY-1 confirmed: the order is confirmed
PAY-2 free: the order isn't paid, and no other payment for it is running
PAY-3 amount: the amount equals what is left to pay
  how: what is left is read again when the payment starts, not taken from the page
  because: two people paying one order from two pages
    used to charge it twice (SHOP-214)
  tickets: SHOP-214, #45

## Ensures
PAY-8 what is left to pay goes down by exactly the amount charged

## Always
PAY-9 refunds never add up to more than was paid

## Assumes
PAY-A1 the provider treats a repeated payment number as the same payment
  because: the provider's documentation says so

## Scenario PAY-11 The customer clicks Pay twice
Given order ORD-7 is confirmed and 250 PLN is left to pay
And a payment of 250 PLN for ORD-7 is running
When the customer sends the same payment again
Then the customer is charged 250 PLN once
And both requests return the same payment

## Scenario PAY-12 The provider declines the card
Given order ORD-7 is confirmed and 250 PLN is left to pay
When the provider declines the card
Then the order stays unpaid
And the customer can try another card

## Scenario PAY-13 The provider doesn't answer
Given order ORD-7 is confirmed and 250 PLN is left to pay
When the provider doesn't answer in 30 seconds
Then the payment is unknown and the order stays unpaid
And we ask the provider before charging again
