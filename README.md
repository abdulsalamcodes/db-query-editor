# DB Query Editor (Local)

Small local web UI that mimics the AWS RDS/Aurora Query Editor:
- Paste a `DATABASE_URL` or fill host/user/password
- Run arbitrary SQL and view results in a table
- Save connection profiles (no passwords)
- Save queries and re-run them later
- Query history (last 50)

## Quick start

```bash
cd db-query-editor
npm install
npm run dev
```

Open `http://localhost:7788`.

## Notes

- This tool is intended to run locally.
- Connection details are not persisted by default (there is an optional "remember" toggle in the UI; passwords/URLs are never stored).
- SSL is supported (including optional CA PEM text).
