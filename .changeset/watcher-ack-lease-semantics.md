---
'@vercel/board': patch
---

A pulled match now says what's left of its lease, as `lease_remaining_ms`, counted when the board answers from the end it wrote when it leased it: 0 is a lease that has run out. Acknowledging a watcher's match with that end reached and no pull since answers 409 `ack_grant_expired` and writes nothing, where it used to settle a match its watcher may not have run; repeating the ack that already took the match answers 409 `ack_consumed` and also writes nothing. A lease a pull replaced keeps 409 `stale_lease`, an unknown or another's match keeps 404 `no_match`, and sync's inbox keeps its answers.
