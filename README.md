# JustWrite

A quiet place to write. Plain text, one good font, nothing else.

## Run it

Needs Node 22 or newer. There are no dependencies to install.

```sh
npm run add-user -- <username>   # asks for a password; run again to change it
npm start                        # http://127.0.0.1:3000
```

## Run it in Docker

```sh
mkdir -p data                                        # first time only, as your own user (uid 1000)
docker compose up -d --build                         # http://127.0.0.1:3000
docker compose exec write node scripts/add-user.js <username>
docker compose logs -f write
```

The container runs as uid 1000 and keeps everything in `./data`, mounted at
`/data`. It only listens on `127.0.0.1:3000` on the host, so Caddy (or another
reverse proxy) puts it on the internet. After a `git pull`, run
`docker compose up -d --build` again to deploy the new version.

Moving the server from `justwrite.service` to Docker (same port and data
folder, so Caddy needs no change):

```sh
cd ~/justWrite && git pull
sudo systemctl disable --now justwrite.service
docker compose up -d --build
```

## Using it

- Opening the page loads the file you edited most recently.
- **Ctrl/Cmd+S** or **Save** saves. A file's name is its first line.
- **Files** (top left) lists every file with when it was created and last edited, and has **New file**. Dark mode and logging out are at the bottom of that panel.
- If a file was saved somewhere else (another tab or device) after you opened it, saving won't overwrite that. It offers to save your text as a new file instead.

## Settings

Environment variables:

| Variable   | Default     | Meaning                          |
|------------|-------------|----------------------------------|
| `PORT`     | `3000`      | Port to listen on                |
| `HOST`     | `127.0.0.1` | Address to listen on             |
| `DATA_DIR` | `./data`    | Where users, sessions and files live |

The session cookie is `Secure`, so logging in works on `http://localhost` and behind HTTPS (e.g. Caddy), but not over plain HTTP on any other address.

## Data

Everything lives in `DATA_DIR`. Back that folder up; nothing else holds state.

- `users.json`: usernames and scrypt password hashes
- `sessions.json`: logged-in sessions (only hashes of the cookie tokens)
- `files/<user id>/index.json`: each file's title, `createdAt`, `updatedAt`, version
- `files/<user id>/<file id>.txt`: the text itself

## Tests

```sh
npm test
```
