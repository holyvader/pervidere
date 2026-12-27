# Why: Processing a payment

## PAY-3 the amount equals what is left to pay
Two people paying one order from two pages used to charge it twice (SHOP-214).
The page showed what was left when it was opened, and both were right then.

We thought of locking the order while someone pays, and dropped it: a closed
page kept it locked.

tickets: SHOP-214, #45
