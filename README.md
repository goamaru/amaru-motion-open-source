# Amaru Motion

Amaru Motion is a local-first productivity workbench built with Next.js,
React, TypeScript, and PostgreSQL. It brings tasks, projects, Google Calendar,
Gmail, calendar holds, and an optional local AI assistant into one interface.

## Features

- Task and project planning with dependencies and calendar timeblocking
- Google Calendar agenda, availability, event, and hold workflows
- Gmail reading, drafting, labels, folders, and attachment handling
- Client onboarding and optional HubSpot, Fireflies, Zoom, and Places integrations
- Local MLX and optional sidecar assistant backends with tool calling
- Progressive Web App support

## Requirements

- Node.js 20 or newer
- Docker, or a PostgreSQL 17 database
- Google OAuth credentials with Calendar and Gmail access
- Optional: an OpenAI-compatible local model server such as MLX

## Local setup

```bash
git clone https://github.com/goamaru/amaru-motion-open-source.git
cd amaru-motion-open-source
cp .env.example .env.local
docker compose up -d
npm ci
npm run dev
```

Open `http://127.0.0.1:3000`. Before signing in, configure the Google OAuth
credentials and set `AUTH_ALLOWED_EMAIL_DOMAIN` to your own Workspace domain.
Never commit `.env.local` or generated integration credentials.

Agreement documents are not bundled because they are organization-specific.
See [templates/README.md](templates/README.md) if you want to enable agreement
generation.

## Validation

```bash
npm test
npx tsc --noEmit
npm run lint
npm run build
```

## License

Amaru Motion is available under the [BSD 3-Clause License](LICENSE).
