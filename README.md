# tg-bot

Telegram broadcast bot. Owner-only control via chat. 24/7 on Railway.

## Commands

- `/start` — menu
- `/ping` — health
- `/groups` — kelola grup
- `/targets` — kelola target user
- `/addtarget <user_id> <label>`
- `/deltarget <user_id>`
- `/broadcast` — mulai broadcast
- `/status` — antrian
- `/logs` — error terakhir
- `/purge` — hapus job >14 hari
- `/cancel` — batal

## Env

- `BOT_TOKEN`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `OWNER_TELEGRAM_ID`

## Start

`npm start` (Railway)
