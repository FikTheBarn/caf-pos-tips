# Café POS Tips — Shopify POS App

A custom Shopify POS app that enables tip collection at the point of sale via a home tile and modal UI. Built with a full Remix backend, Prisma database, and webhook handling for app lifecycle events — serving operational and bookkeeping needs for multi-location café environments.

## What it does
- Displays a tip collection tile on the Shopify POS home screen
- Opens a modal UI for staff to process customer tips at checkout
- Records tip data via a Remix backend with a Prisma-backed database
- Handles Shopify app lifecycle webhooks (install, uninstall, etc.)
- Supports multi-location café operations

## Tech stack
- Remix (React / Node.js)
- Prisma + database
- Shopify POS UI Extensions (home tile + modal)
- Shopify CLI
- Webhooks (app lifecycle events)

## Architecture

```
POS home tile (React UI Extension)
        ↓
Staff triggers tip modal
        ↓
Tip amount submitted → Remix backend
        ↓
Prisma records tip data to database
        ↓
Data available for operational reporting and bookkeeping
```

## Setup
1. Clone the repo
2. Copy `.env.example` to `.env` and fill in your values
3. Install dependencies: `npm install`
4. Set up your database: `npx prisma migrate dev`
5. Run `shopify app dev` to start local development
6. Deploy with `shopify app deploy`

## Environment variables
See `.env.example` for required configuration.
