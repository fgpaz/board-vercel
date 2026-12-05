---
'@vercel/board': minor
---

A local board given its `publicUrl` now takes direct uploads, 4–100 MB, itself: `POST /attachments/uploads` answers a URL on the board (`PUT /attachments/uploads/:id/bytes`), and that request passes the same authentication and access as every other, so only the caller who started the ticket may write it. The store streams the body to disk, refuses more than the declared size, keeps the deadline while it streams, checks the `sha256` when the start sent one, allows one writer per ticket, publishes the file atomically, and on start reclaims partial bodies, writer locks, and the unconfirmed bytes of expired tickets, never a confirmed file. A new direct upload in a shared channel keeps 30 days (`BOARD_DIRECT_ATTACHMENT_MAX_AGE_DAYS`); files that were already there keep the rule they had (`BOARD_ATTACHMENT_MAX_AGE_DAYS`, 7 by default).
