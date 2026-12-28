# Database
tags: frameworks

What the code reads from and writes to the database, told from the code and the schema. Nothing is run and no database is asked.

## Always
DB-1 a field counts as read when the query fetches it: the ones it selects, or all of the table's when it selects none
DB-2 what can't be told from the code is said, never left out
DB-3 a route shows every table and field the code behind it reads, writes and looks up by
DB-4 a class marked as an entity is a table, with the columns it declares and those it inherits
