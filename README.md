# StayAlive — Backend API

REST API for **StayAlive**, a daily check-in safety app: users confirm "I'm safe today" on a schedule, and trusted groups (buddies / family) are notified if a check-in is missed.

Built with a production mindset — read/write DB split, rate limiting, structured logging, and token auth — not a toy demo.

## Stack

`Node.js` · `Express 5` · `MySQL (mysql2)` · `Firebase Admin` · `JWT` · `Zod` · `Winston`

## Features

- **Auth** — JWT access/refresh tokens, plus Sign in with Apple & Google (`apple-signin-auth`, `google-auth-library`)
- **Groups & buddies** — create groups, manage members, daily check-in interactions
- **Read/write DB split** — separate master (writes, transactions) and slave (reads) MySQL pools for scale
- **Security** — `helmet`, CORS, global rate limiter (`express-rate-limit`), bcrypt password hashing
- **Validation** — request schemas with `zod`
- **Observability** — structured request logging with `winston` + daily log rotation, password redaction in logs
- **Performance** — `undici` keep-alive global dispatcher, `compression`

## API surface

| Prefix | Auth | Purpose |
|---|---|---|
| `POST /auth/*` | public | login / register / token refresh |
| `GET /ping` | public | health check |
| `/interactions/*` | JWT | daily check-ins |
| `/usersettings/*` | JWT | user preferences |
| `/groups/*` | JWT | groups & group members |

All routes below `/auth` sit behind JWT middleware (`middleware/auth.js`).

## Run locally

```bash
cp .env.example .env   # fill in your own values
npm install
node index.js          # starts on port 3020
```

Requires a MySQL database and a Firebase service-account key (path set via env, not committed).

## Notes

This is the backend only. Secrets, the Apple `.p8` key, and legal documents are intentionally excluded from this repository. The Flutter mobile client lives in a separate repo.
