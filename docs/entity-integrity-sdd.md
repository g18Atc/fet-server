# Entity integrity design

Entity PATCH and activity POST, PATCH, and DELETE acquire a project row lock before writing. This orders activity group mutations against each other and entity renames. Each rename reads the previous name inside the transaction, updates the entity, and propagates changes before commit. JSON arrays preserve ordering, length, and unrelated values. Constraint fields match by entity-specific FET names, with case and underscore normalization for API aliases. Nested constraint objects are visited without rewriting unrelated text.

Split totals are recomputed from the remaining rows with the same project and nonzero group ID. The PATCH response contains the updated total. Standalone activities use their own duration and never sum the shared zero group. Existing response formats and status codes are retained.

Run `npm test` for the rewrite unit test. With `TEST_DATABASE_URL` pointing at a disposable PostgreSQL database, the same command also runs HTTP and SQL assertions in a dedicated temporary schema. The suite covers all supported entity kinds, virtual-room nesting, project isolation, a forced rollback, simultaneous duration edits, and deleting the last sibling. CI provisions PostgreSQL 17 independently of Neon.
