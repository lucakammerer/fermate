# Self-hosting

The image `ghcr.io/lucakammerer/fermate` serves one folder with notes on port 4747, for amd64 and arm64. Everything but `/api/health` asks for the password.

## Compose

[compose.yaml](../compose.yaml) is the command of the README as a file:

```sh
FERMATE_PASSWORD=your-password docker compose up -d
```

The notes are in `./notes`, or where `FERMATE_NOTES` points to.

## The folder

The server gives up root before it starts and takes the user that owns the mounted folder, so your files stay yours. If Docker had to make the folder, or it belongs to root, it is given to user 1000, the first user on most Linux systems. If your number is another one, make the folder yourself before the first start. With `--user` the server runs as that user and changes nothing.

A folder that is mounted over SMB does not work, as SQLite finds its database locked there.

## Behind a proxy

Fermate speaks plain HTTP. To reach it from outside, put a proxy with TLS in front of it and leave the port on 127.0.0.1. The proxy has to pass on the `Host` header, add the address of the visitor to the end of `X-Forwarded-For`, and must not hold back `/api/events`, which stays open. For Caddy this is enough:

```
notes.example.com {
  reverse_proxy 127.0.0.1:4747
}
```

After ten wrong passwords an address has to wait for up to a minute, and after a hundred everyone in the same IPv6 network (/48). Whoever has already logged in from an address can go on there. Only the proxy may reach the port: whoever reaches it directly from a private address can make up addresses, and guess without these limits. `X-Forwarded-For` only counts if the proxy reaches Fermate from a private address, as in the same computer or Docker network. A proxy with a public address is taken for one visitor.

## Settings

| Variable | Meaning |
| --- | --- |
| `FERMATE_PASSWORD` | Required. The name at the login does not matter. |
| `FERMATE_TOKEN` | Agents use it as bearer token for `/mcp` instead of the password. |
| `ANTHROPIC_API_KEY` | Turns on card suggestions. They send the text of a note to Anthropic when you ask for them. |
| `TZ` | When a day begins, such as `Europe/Berlin`. Without it the days of UTC count. |
| `FERMATE_DEMO` | `1` shows the website and the public demo instead, and never a folder with notes. |

Without Docker the server also starts without a password and then only listens on this computer, where every other account can read and change your notes.

An upload can have up to 100 MB, every other request up to 20 MB.

## Update and backup

```sh
docker pull ghcr.io/lucakammerer/fermate
docker rm -f fermate
```

Then run the command of the README again. `latest` follows the main branch; `0.1.0` and the full id of a commit are tags too.

Back up the folder. The notes and `.fermate/reviews.jsonl` are all that matters.

## The demo

[compose.demo.yaml](../compose.demo.yaml) runs the website on `/` and the app with sample notes on `/demo/` in German and `/en/demo/` in English. Whoever changes something gets a copy, which is deleted 60 minutes later. It needs no volume and no password. Run it only behind a proxy that writes the address of the visitor into `X-Forwarded-For`, because the limits for one address depend on it. Behind Cloudflare the address in `CF-Connecting-IP` counts.
