# Oysterun Web Client

This directory contains the React Host-side web client and its retained readiness artifacts.

It is not a `PreStage` product surface. It is a temporary personal-use tool for the founder to access the Host service.

## Purpose

It exists to:

- validate Host APIs and WebSocket behavior locally
- prototype UX before migrating flows into the phone app
- inspect registered and historical agents on the Host
- bootstrap agent roots with a local `.oysterun` config
- exercise the current coding-only first-party Host flow from the same runtime

This is not the production client app.
It should be treated as a local/dev web client surface.
It may later be migrated into the phone app, the desktop app, or a desktop client that runs its own local web server rather than remaining a standalone website.

## Source Location

```text
dev/client/web-chat/src/app/pages/Router.tsx
dev/client/web-chat/src/oysterun/surfaces/
```

The Host service serves this UI at:

```text
/app
```

## Current Deployment

Current production deployment:

```text
http://192.168.0.188:8802/app
```

Current router redirect:

```text
http://114.34.86.208:3333/app
```

Current staging local URL:

```text
http://localhost:9902/app
```

## Current Capabilities

- owner login and React Host pages
- Host-known agent catalog
- active/recent agent selection
- local `.oysterun` inspection and editing
- session stream and chat controls
- slash-command discovery
- Host-side folder browser for bootstrapping new agents
- coding-only interface-style selection when creating an agent or setting Host defaults

## Design Role

This UI should be used as:

- a local owner console
- a UX proving surface
- a staging tool for future phone-app flows

That means the goal is not just “make the Host debuggable.”
The goal is also:

- discover missing Host metadata
- discover awkward flows early
- refine agent selection and config editing before mobile implementation

## Notes

- The route remains `/app`, so existing bookmarks and router forwarding do not need to change.
- The Host serves the web-chat production build for every `/app/*` route.
- `dev/client/web/src/index.template.html` and `dev/client/web/index.html` are inert package/service-readiness markers, not a second UI implementation.
- `dev/client/web/src/styles.css` is still imported by the React Host-page frame.
