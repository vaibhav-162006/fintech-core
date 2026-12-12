# Learning Log

## Day 1 - Ledger basics
- Float math breaks money (0.1 + 0.2 != 0.3), so store integers in paise.
- Double-entry: every transfer = a debit row + a credit row, same amount, same transfer_id.
- Balance is derived (credits minus debits), not stored.
- DB enforces: positive amounts, valid account, valid direction.
- DB does NOT enforce: balanced transfers, duplicate transfers (fixed on Day 2).
- Sequence ids can have gaps; failed inserts still consume ids.

## Day 2 - Atomicity, idempotency, balanced transfers
- BEGIN ... COMMIT groups steps; a failure rolls back everything, including the transfers row.
- UNIQUE idempotency_key in the DB blocks duplicate (retried) payments, even from buggy code.
- A deferred constraint trigger checks "debits = credits" at COMMIT, after all rows are in.
- Migrations: numbered .sql files record how the schema evolved.

## Day 3 - Race conditions and row locking
- Race condition: two transactions both read the balance, both pass the check, both write. The account goes negative.
- Constraints did not catch it: each transfer balanced on its own. "Transfer balances" and "account never goes negative" are separate rules.
- Fix: SELECT ... FOR UPDATE on the account row. The second transaction waits, then reads the true balance.
- The lock only works if every transfer path takes it first.
- Open transactions hold locks: watch for "idle in transaction" in pg_stat_activity.
- Pessimistic locking (lock first) vs optimistic (detect conflict at commit, retry): compare later.

## Day 4 - Node connects to Postgres
- pg Pool: a set of reusable connections. Scripts must call pool.end() or they never exit.
- Config lives in .env (git-ignored) and is loaded with --env-file=.env.
- db.ts throws if DATABASE_URL is missing, so a forgotten variable fails loudly.
- Bug: "localhost" reached a different Postgres on my Mac. 127.0.0.1 reached the Docker one.
- Errors by layer: ECONNREFUSED = nothing listening; role/database does not exist = Postgres rejected login; relation does not exist = Postgres rejected the query.

## Day 5 - transfer() function
- One client from the pool for the whole transaction: BEGIN, lock, check, write, COMMIT.
- Idempotency key returns the original result on retry (replayed: true) and moves no money.
- ROLLBACK in catch undoes every step since BEGIN, including the transfers row.
- Gap: same key with different values is silently treated as a retry. Fix: store the request details and compare.

## Day 6 - Concurrency stress test
- Fired 50 simultaneous transfers at an account that could afford 10. With FOR UPDATE: exactly 10 succeeded, sender ended at 0.
- Without FOR UPDATE: more than 10 succeeded and the sender went negative. The lock does real work.
- The total across accounts still summed correctly even in the failing run, so "ledger balances" does not mean "no account overspent".
- Promise.allSettled starts everything at once and keeps failures as results. A for loop with await would run them one by one and test nothing.
- Bug: the test compared against a misspelled error string, so 40 correct rejections were counted as unexpected errors. Strings are checked by no one, so share them as constants.

## Day 7 - Reconciliation job
- A script re-checks the whole ledger: every transfer balances, no customer account negative, total is zero, no completed transfer without entries.
- It is a second line of defense for bugs, direct SQL edits, and bypassed code paths.
- It found 9 real overdrafts left by my no-lock stress runs (-33000 = 21 successes instead of 10).
- Fixed with one balanced correcting transfer from Treasury, never by editing or deleting history.
- A balanced transfer can still overdraw an account (caught by check 2); an unbalanced one breaks the ledger total (caught by checks 1 and 3).
- Triggers guard new writes only; reconciliation finds old problems.
- Treasury is allowed to be negative because it issues the money.

## Day 8 - HTTP API
- Express wraps transfer(): read the Idempotency-Key header and the JSON body, validate, call transfer(), answer with a status code.
- 201 = created, 200 = replayed retry, 400 = caller's mistake, 422 = understood but cannot be done (insufficient funds), 500 = our fault.
- The idempotency key lives in a header, like Stripe, so "which request" is separate from "what it says".
- Never send internal error text to callers; log it for ourselves.

## Day 9 - Automated API tests
- Tests call the running API over HTTP (black box) and assert the status code AND the effect on balances.
- Each test makes fresh accounts with unique names, so tests never depend on each other or on old data.
- Failing tests found real bugs: a typo in the response key (trnasferId), a missing 404 for unknown accounts, and no 422 mapping for INSUFFICIENT_FUNDS.
- A retry test must reuse the SAME idempotency key; different keys mean different transfers.
- The server must be restarted after editing code, because tsx does not reload by itself.
- Changing code on purpose to see a test fail proves the test can catch the bug.

## Day 10 - Self-starting tests and Docker Compose
- Split app.ts (builds the Express app) from server.ts (calls listen), so tests can start their own copy on a free port (port 0 = pick any free one).
- Compose runs the database and the API together with one command.
- Postgres runs .sql files in docker-entrypoint-initdb.d on first start, only on an empty data directory. A failed init needs docker compose down -v before retrying.
- depends_on with a healthcheck waits until the database is READY, not merely started.
- down keeps data (named volume); down -v wipes it.
- .dockerignore keeps .env and node_modules out of the image.
- Bugs found: a missing ":" in a test URL, double quotes in SQL (column name, not text), and a space inside 'CREDIT ' that a CHECK constraint rejected.

## Day 11 - GitHub Actions CI
- CI runs the same steps on a clean machine for every push: fresh Postgres service container, schema, seed, tests, stress test, reconciliation.
- The workflow creates its own .env, because the real one is git-ignored and must never be committed.
- A green badge in the README is proof a recruiter can see without running anything.
- First failure: "password authentication failed". The database was started with one password and the URL used another. The log line named the cause directly.
- Annotations show only the exit code; the step log has the real error. psql exit code 2 = could not connect.
- git revert adds a correcting commit instead of rewriting history, like a correcting transfer in the ledger.

## Day 13 - Risk engine, rules layer
- A risk engine scores a transfer BEFORE it is posted: ALLOW, REVIEW (human check), or BLOCK.
- Rules: velocity, unusual amount vs the sender's average, large payment to a new receiver, draining the balance, daily limit. Each adds points and a reason.
- assessTransfer is a pure function (features in, decision out), so it is tested with simple cases and no database.
- Boundaries are tested on purpose (4 vs 5 transfers, exactly 5x the average), because off-by-one mistakes live there.
- Reasons make every decision explainable, which regulators and customers both need.
- Thresholds are invented for learning; real ones come from data. The rules also give a baseline for the machine learning model later.
- Known gap: many small transfers that each stay under every threshold.

## Day 14 - Risk engine connected to the ledger
- Flow: collect facts from the ledger, ask the guard, save the decision, then act: ALLOW runs transfer(), REVIEW holds (202), BLOCK declines (403).
- Facts (features.ts) come from plain SQL over journal_entries: velocity, average size, new receiver, last 24 hours, balance.
- risk_decisions stores every decision with its reasons, as an audit trail and for tuning rules.
- Customers see only TRANSFER_DECLINED; reasons stay internal so fraudsters cannot learn which rule fired.
- A retry of an already-completed key is not judged again. A transfer the sender cannot afford skips the guard and is rejected as insufficient funds (422).
- Known gaps: the guard runs outside the transfer's transaction, so two simultaneous requests can both pass the velocity check. Held transfers have no approve/reject flow yet. Retrying a held request adds another decision row.

## Day 14 - Risk engine connected to the ledger
- Flow: collect facts from the ledger, ask the guard, save the decision, then act: ALLOW runs transfer(), REVIEW holds (202), BLOCK declines (403).
- Facts (features.ts) come from plain SQL over journal_entries: velocity, average size, new receiver, last 24 hours, balance.
- risk_decision stores every decision with its reasons, as an audit trail and for tuning rules.
- Customers see only TRANSFER_DECLINED; reasons stay internal so fraudsters cannot learn which rule fired.
- A retry of an already-completed key is not judged again. A transfer the sender cannot afford skips the guard and is rejected as insufficient funds (422).
- Bugs: sendLast24hMinor vs sentLast24hMinor, a wrong key in a test (body.status vs body.error), a table renamed in the database but not in the code. A missing field is undefined, so a rule stays silent with no error. Only tests with known expected answers caught them.
- When a test fails, the bug can be in the code or in the test. Check which one matches the design before changing either.
- Known gaps: the guard runs outside the transfer's transaction, so two simultaneous requests can both pass the velocity check. Held transfers have no approve/reject flow yet. Retrying a held request adds another decision row.

## Day 15 - Held payments get a review (pieces 1 and 2)
- Design: a held payment is a small state machine: PENDING_REVIEW -> APPROVED -> COMPLETED/FAILED, or -> REJECTED. A reviewer's approval must re-check the balance under the lock, because the world changed while it waited.
- reviews stores the original request, because the reviewer approves it hours later and the system must be able to run it.
- UNIQUE idempotency key on reviews makes a customer's retries harmless; INSERT ... ON CONFLICT DO NOTHING handles two retries at the same instant.
- A retry of a held payment is not judged again, which also closed the gap of duplicate risk_decision rows.
- Bug: a space inside 'PENDING_REVIEW ' in a CHECK made the table reject its own default. Always read \d output after creating a table.
- Concepts to come: compare-and-set (UPDATE ... WHERE status = 'PENDING_REVIEW') so only one of two reviewers wins.

## Day 16 - Reviewer queue
- Approving a held payment is two writes (mark approved, move money). They must not drift apart if the server dies in between.
- Option 1 (chosen): one transaction for claim + transfer + finish. A crash rolls everything back, so the review stays PENDING_REVIEW. Simple when everything is in one database.
- Option 2: claim, execute, finish with a sweeper. Needed when part of the work is outside your database; relies on an idempotent execute step.
- Idempotency key is the safety net under both: a repeated approval moves money once.
- GET /reviews lists held payments oldest first with the guard's reasons. Known gap: no authentication, so anyone can read the reasons.

## Day 16 - Reviewer queue
- Approving a held payment is two writes (mark approved, move money). They must not drift apart if the server dies in between.
- Option 1 (chosen): one transaction for claim + transfer + finish. A crash rolls everything back, so the review stays PENDING_REVIEW. Simple when everything is in one database.
- Option 2: claim, execute, finish with a sweeper. Needed when part of the work is outside your database; relies on an idempotent execute step.
- Idempotency key is the safety net under both: a repeated approval moves money once.
- GET /reviews lists held payments oldest first with the guard's reasons. Known gap: no authentication, so anyone can read the reasons.
- Bug: the test got an HTML 404 page where it expected JSON, because the route path did not match. Print the start of the response body in the failure message, so the cause is visible.

## Day 17 - Rejecting held payments
- Review states are one-way: PENDING_REVIEW -> COMPLETED | FAILED | REJECTED, all final. A decision that can be flipped later is worth nothing as evidence.
- Rejecting a held payment needs no ledger entry, because nothing was posted. Undoing a COMPLETED payment would need a new correcting transfer, never an edit.
- reject locks the review (FOR UPDATE), reads the status after the lock, requires a reason, and records who and when. A late second decision gets 409.
- The customer sees only TRANSFER_DECLINED after a rejection; the reason stays internal for analysts and auditors.
- An unknown review status returns 500 instead of a silent success, so a new state cannot slip through unnoticed.
- Known gaps: decided_by is an unverified claim because there is no authentication; no reconciliation check yet that review status agrees with the ledger.

## Day 18 - Measuring a risk guard
- A rule engine judges one payment at a time. A fraud ring's pattern (12 identical payments spread over hours) exists only across payments, so no single rule sees it. Fraudsters also learn the thresholds and stay under them.
- Every extra check catches more fraud and also holds more honest customers. The question for any rule is how many honest people it annoys per fraud it catches.
- Accuracy is a trap when fraud is rare: a guard that holds nothing scores 99.8% and catches no fraud. Use precision (of the held, how many were fraud) and recall (of the fraud, how many were held).
- Training data needs the raw facts saved with each decision and a verdict. risk_decision keeps reasons, not the numbers; reviews keeps human verdicts only for held payments, so missed fraud is never labeled.
- Wrote a pure measure() function with tests using the story's numbers.

## Day 18 - Measuring a risk guard
- A rule engine judges one payment at a time. A fraud ring's pattern (12 identical payments spread over hours) exists only across payments, so no single rule sees it. Fraudsters also learn the thresholds and stay under them.
- Every extra check catches more fraud and also holds more honest customers. The question for any rule is how many honest people it annoys per fraud it catches.
- Accuracy is a trap when fraud is rare: a guard that holds nothing scores 99.8% and catches no fraud. Use precision (of the held, how many were fraud) and recall (of the fraud, how many were held).
- Training data needs the raw facts saved with each decision and a verdict. risk_decision keeps reasons, not the numbers; reviews keeps human verdicts only for held payments, so missed fraud is never labeled.
- Wrote a pure measure() function with tests using the story's numbers.
- Bug: the function was not exported, so the test saw "measure is not a function". A missing export looks like a missing function.

## Day 19 - Saving the facts behind each decision
- A training row is one payment: features (facts known at decision time) plus a label (was it fraud). Accuracy and precision grade the model; they are not what it predicts.
- Labels: REJECTED for fraud reasons = fraud, COMPLETED = honest, FAILED = insufficient funds (not fraud). Unreviewed payments are assumed honest, which is a known source of noise.
- risk_decision.features (JSONB) stores the exact facts the guard saw, for every decision including ALLOW.
- Facts must be a snapshot from decision time. Recomputing later would let the payment count itself and let future payments leak in (data leakage).
- A model trained on synthetic data only recovers the patterns we put in the generator. Honest claim: no statement about real fraud.
- Bugs: an INSERT with two jsonb columns had its values swapped and Postgres accepted it silently (the nth column, nth placeholder and nth value must be the same thing); a test searched for a key with an extra dash and got no row. A failing lookup should assert that the row exists, so the message explains itself.

## Day 20 - Synthetic training data
- Real fraud data does not exist in this project, so a seeded generator writes fake payments to data/payments.csv, with the same six facts the guard saves plus the amount and an isFraud label.
- A fixed seed makes the data reproducible: same seed, same file. Without it, results change every run and bugs cannot be reproduced.
- About 1.5% fraud, like real life. 50% would be easy and unrealistic. With rare fraud, accuracy is a trap (Day 18), so precision and recall are the real scores.
- The fraud pattern deliberately stays under the guard's thresholds, so the model is not just rediscovering our rules.
- Honest claim: a model trained on this data only recovers the patterns we planted. It says nothing about real fraud.
- The CSV lives outside the database and outside git (data/ is ignored); it can be regenerated from the seed.

## Day 21 - First Python: checking the data and the baseline
- Check a dataset before training: column names match the guard's, no blank cells, labels only true/false, fraud share about 1.5%, no column that leaks the answer.
- The never-flag guard scores about 98.5% accuracy and catches nothing. A model must beat it on recall, and beat the rule guard at the same number of holds.
- Train/test split: the model learns from 80% and is graded on a sealed 20% it has never seen. A model graded on its own training rows can score near 100% by memorizing.
- A seeded shuffle makes the split reproducible.
- Python for a JS developer: dict is an object, list comprehension replaces map/filter, f-strings replace template literals, indentation replaces braces.

## Day 22 - First model
- A random forest is many decision trees, each learned from random samples, voting. The score is the share of trees voting fraud: high means risky.
- Overfitting: the model memorizes quirks of the training rows. It scores near-perfect on rows it has seen and worse on new ones, so only the sealed test rows give the real grade.
- Test rows must never be used to tune anything; tuning needs a validation slice carved out of the training rows.
- Hold the top N riskiest by score (Ritu's capacity) rather than a fixed threshold, and compare models at the same N.
- The label column must never be a feature: that is leakage, and it produces fake near-perfect scores.
- Honest limit: the fraud is planted with clear patterns, so a good score here says nothing about real fraud.

## Day 23 - Comparing the rule guard and the model fairly
- A fair comparison keeps the same rows, the same capacity (number of holds), the same information, and no peeking (the model never trained on the test rows).
- Ties in scores need a seeded random tie-break, or the file order decides who gets held.
- The Python copy of the rules is checked against the same cases as src/risk.test.ts, so the two guards cannot silently drift.
- Our fraud is planted under the rules' thresholds, so the rules lose by construction. A model win proves it finds planted patterns, not that it beats rules on real fraud.
- Run the experiment with several seeds. A difference smaller than the wobble between splits is not real.

## Day 24 - Shipping a model safely
- A wrong block costs a legitimate customer a failed payment, so a model that decides money needs a fallback (rules if the model is slow or down) and a latency budget.
- Shadow mode: the model scores every payment and the score is saved, but the rules keep deciding. After months, compare what the model would have done with reviewer outcomes at the same number of holds.
- Only rule-held payments get a verdict, so the model's blind spot is never labeled. Sending a small random sample of its high-scoring "allowed" payments to review fixes that.
- The model sees only the facts we give it. It cannot use device, location or account age, and real fraud systems rely on those. A stated limitation.
- Drift: the world changes and the model decays. Labels arrive late, so watch label-free signals (input shifts, the share of high scores) and early proxies (complaints, chargebacks).

## Day 26 - Load testing, first measurements
- An average hides slow requests. Use percentiles: p99 is the time 99% of requests beat, so 1 in 100 is slower. Throughput (requests per second) and latency (time per request) trade off until a bottleneck appears.
- Payments from one sender queue on the row lock (SELECT ... FOR UPDATE), so they are slower by design; different senders run in parallel.
- A load test must avoid the risk guard's thresholds (6th payment per minute is held, daily limit), or it measures holds and not ledger writes. Setup: 3,000 senders sending one small payment each.
- Compare tests fairly: same machine, same data size, same traffic shape, same connections, same duration; repeat runs.
- Load tests run against the disposable Compose stack, not the dev database.

## Day 27 - Indexes
- \d showed journal_entries had only a primary-key index. Postgres indexes primary keys and UNIQUE columns automatically, but not foreign key columns, so account_id and transfer_id were unindexed.
- Every query filtering by account_id (the risk guard's five facts, the balance check) and the balanced-transfer trigger (which sums by transfer_id on every inserted row) scanned the whole table.
- EXPLAIN ANALYZE shows how Postgres finds rows: Seq Scan reads everything, Index Scan jumps to the matches.
- An index costs disk space and slightly slower writes; worth it when reads are far more frequent.
- Measure before and after on a fresh stack with the same load, and save the before first.

## Day 28 - Contention and the hot account
- One account can process at most 1000 / W payments per second, where W is the time (ms) the lock is held. More servers do not help: they join the same queue for one row.
- An idle CPU with slow responses signals contention (requests asleep waiting for the lock), not heavy computation.
- To measure the lock alone, call transfer() directly: HTTP and the risk guard would dominate (the guard holds the 6th payment per minute, and held payments never take the lock).
- Ways to relieve a hot account: shrink the work inside the lock (indexes, balance snapshot), batch payouts into one transaction, split the account into sub-accounts.

## Day 29 - Balance snapshots
- accounts.balance_minor is a cached value kept in step with the ledger by a trigger on journal_entries, in the same transaction. A trigger covers every path, including direct SQL, so none can forget to update it.
- The ledger stays the source of truth; reconciliation check 5 compares each stored balance with the sum of its entries.
- transfer() now reads one stored number from the locked row instead of summing the account's history.
- New hazards: crediting a receiver now updates its row, so (1) opposite transfers can deadlock, fixed by always locking accounts in id order, and (2) a hot receiver becomes a queue, just like a hot sender.
- Concepts: cache vs source of truth, deadlock, lock ordering.

## Day 29-30 - Balance snapshots and a deadlock
- accounts.balance_minor is a cached value kept in step with the ledger by a trigger on journal_entries, in the same transaction. The ledger stays the source of truth; reconciliation check 5 compares them.
- transfer() reads one stored number from the locked row instead of summing the account's history.
- Crediting a receiver now locks its row, so opposite transfers (A pays B, B pays A) can deadlock. Postgres waits 1 second before it breaks a deadlock, so 51 failures took 37 seconds.
- My first fix (one SELECT ... WHERE id = ANY(...) ORDER BY id FOR UPDATE) did not guarantee lock order: FOR UPDATE locks rows as the scan returns them, not in ORDER BY order. The fix is two separate statements, lower id first, so the order is fixed in code. Test time: 37 s to 71 ms.
- Measurements taken on broken code are thrown away. Get the tests green before measuring.

## Day 30 - Load test after the snapshot
- A load test where every payment failed (0/2000) measured nothing. Print failure reasons, and only trust runs where every payment succeeds.
- The balance check read the wrong account because second was computed wrongly; 18 tests and the stress test still passed, because no test had a sender poorer than its receiver. The load test found it. A regression test now covers both id orders.
- One account row is a queue whether it sends or receives: with the stored balance, a shared receiver capped many senders at about 1,700 payments/s (own receivers: about 5,200).
- The snapshot's benefit shows on accounts with long histories, which this test does not have.

## Day 31 - What the snapshot actually buys
- Throughput of one account is limited by the time spent inside its row lock: 1000 / (ms under the lock) payments per second.
- Without an index, reading an account's balance costs the same for every account (it scans the whole table). With an index, it costs in proportion to that account's own history. A stored balance costs the same however long the history.
- An index also costs write time and disk space: every insert updates every index.
- Benchmark shape: 1,000 ordinary accounts (1,000 entries each) and one hot account (200,000). Disposable stack only, because the bulk load creates unbalanced entries that reconcile would flag.

## Day 33 - Login
- Authentication proves who you are; authorization checks what you may do. Piece 1 is authentication; roles and ownership checks come next.
- Passwords are stored as a salted scrypt hash, never plain text; the random salt makes identical passwords look different.
- A JWT is signed, not secret: anyone can read the user id and role inside, but nobody can change them without breaking the signature. It expires after an hour.
- Login returns the same 401 for an unknown email and a wrong password, so the endpoint does not reveal which emails exist. (A known leak remains: an unknown email skips the slow hash, so timing could still reveal it.)
- KYC checks who a customer is once, at sign-up; authentication proves it on every later request. The server must look up a customer's accounts from the token, never trust fromAccountId in the request.
- JWT_SECRET lives in .env (never committed); the committed compose and CI files use a dev-only value.

## Day 34 - Protecting the routes
- 401 means "I do not know who you are" (no, forged or expired token); 403 means "I know who you are and you may not do this" (wrong role, or someone else's account).
- A token only says who you are. The server must still compare the caller with the resource on every request, or Neha can name Sam's account with her own valid token (broken object-level authorization).
- decided_by comes from the verified token, never from the request body.
- Separation of duties: a reviewer cannot approve a payment sent from their own account. It cannot stop collusion with a different reviewer.
- Accounts with no owner match nobody, so Treasury and seed accounts cannot be used through the API.

## Day 34 - Protecting the routes (done)
- 401 means "I do not know who you are" (no, forged or expired token); 403 means "I know who you are and you may not do this" (wrong role, or someone else's account).
- A token only says who you are. The server must still compare the caller with the resource on every request, or a customer can name someone else's account with their own valid token.
- decided_by comes from the verified token, never from the request body.
- Separation of duties: a reviewer cannot approve a payment sent from their own account. It cannot stop collusion with a different reviewer.
- Bug: the test helper defaulted to the customer's token for approve, so every approve got 403. When a request is refused, look at whose token it carries and read the error body.
- Accounts with no owner match nobody, so Treasury and seed accounts cannot be used through the API.

## Day 35 — Protecting the Balance Endpoint

### What I implemented
- Added `requireAuth` middleware to GET /accounts/:id/balance.
- Customers can view only their own account balances.
- Reviewers can view balances of any account.
- Added account ownership verification using user_id.
- Unauthenticated requests receive 401.
- Unauthorized account access receives 403.
- Nonexistent accounts return 404.

### Tests added
- No token returns 401.
- Forged token returns 401.
- Customer can read their own balance.
- Customer cannot read another customer's balance.
- Reviewer can read another customer's balance.
- Nonexistent account returns 404 for authenticated users.

### Key concepts learned
- Authentication identifies the user.
- Authorization checks user permissions.
- A valid JWT does not automatically grant access to every resource.
- Account ownership must be verified on the server.

### Result
- All 30 tests passed.
- Changes pushed to GitHub.

Day 35 completed.

## Day 35 - First frontend screen and demo seed
- A JWT is stateless: the server stores nothing. The browser keeps the token in sessionStorage and sends it as a Bearer header. HttpOnly cookies protect better against theft but need CSRF protection.
- XSS: if untrusted text is inserted as HTML, someone else's script can read a stored token. textContent, never innerHTML, for anything that came from the server.
- Serving the page from the same Express app is same-origin, so no CORS setup is needed.
- Money stays integer paise everywhere; the page divides by 100 only to display.
- Demo seed: DEMO_SEED=1 creates a demo customer, reviewer and funded account on startup, repeatably, so a fresh clone is usable.
- The Dockerfile only copies what it is told to: public/ needed its own COPY line (same trap as the missing config/db).
- GET /accounts/:id/balance is now protected: owners and reviewers only.

## Day 37 - The race demo
- 50 simultaneous payments from an account that can afford 10: the server fires them through the real transfer() and reports counts and balances measured from the ledger afterwards, plus its own checks (never negative, exactly 10, conserved, stored equals ledger).
- It bypasses the risk guard on purpose (the guard would hold the 6th payment per minute and hide the lock); the page says so.
- A demo endpoint that creates accounts and moves money needs limits: switched off unless DEMO_SEED=1, customers only, one run per user per 10 seconds (in memory).
- Removing FOR UPDATE makes the screen show FAIL lines, so the demo can catch the bug.

## Day 37 - The race demo
- 50 simultaneous payments from an account that can afford 10: the server fires them through the real transfer() and reports counts and balances measured from the ledger afterwards, plus its own checks (never negative, exactly 10, conserved, stored equals ledger).
- It bypasses the risk guard on purpose (the guard would hold the 6th payment per minute and hide the lock); the page says so.
- A demo endpoint that creates accounts and moves money needs limits: switched off unless DEMO_SEED=1, customers only, one run per user per 10 seconds (in memory).
- Removing FOR UPDATE makes the screen show FAIL lines, so the demo can catch the bug.

## Day 37 - The race demo
- 50 simultaneous payments from an account that can afford 10: the server fires them through the real transfer() and reports counts and balances measured from the ledger afterwards, plus its own checks (never negative, exactly 10, conserved, stored equals ledger).
- It bypasses the risk guard on purpose (the guard would hold the 6th payment per minute and hide the lock); the page says so.
- A demo endpoint that creates accounts and moves money needs limits: switched off unless DEMO_SEED=1, customers only, one run per user per 10 seconds (in memory).
- Removing FOR UPDATE makes the screen show FAIL lines, so the demo can catch the bug.
