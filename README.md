# Buddy Bot

Buddy is a personal journal on Telegram. Send a text or voice note in a private chat, then revisit it in your daily note. You can also track tasks and read weekly and monthly reports.

This repository contains the bot and a web demo with sample messages. Buddy is in a private pilot. [Project roadmap](https://trello.com/c/XoGtpwma)

## Quick start

You’ll need **Node.js 24 or later** and the **pnpm** version specified in [package.json](package.json).

```sh
git clone https://github.com/VKappaKV/buddy-bot.git
cd buddy-bot
pnpm install --frozen-lockfile
```

**Web demo.** Run `pnpm dev:site` and open the URL Vite prints. The demo uses sample messages and requires no Telegram or Cloudflare credentials. Run `pnpm build:site` to generate the static site in `site/build/`.

**Local backend.** Run `pnpm dev`. Alchemy starts the Worker at `127.0.0.1:8878`, emulates D1, and applies the [migrations](migrations/). Alchemy keeps its local state in `.alchemy/`. To connect a test bot, follow the [phone setup](#test-telegram-from-a-phone).

## Use Buddy on Telegram

The optional [private agent beta](docs/buddy-agent-beta.md) uses one chat model for Buddy, its executor and its reviewer. Set `BUDDY_AGENT_MODEL` to opt in. In this mode a failed or paused AI decision leaves the text out of the diary. Use `/ricordi` to inspect or remove confirmed memories even while AI is paused.

Send a text message to save a note. For voice notes, Buddy sends the audio to Whisper on Workers AI, saves the transcript in D1, and confirms the note in chat after the write succeeds. Buddy processes the audio in memory.

| Command                                     | What it does                                                         |
| ------------------------------------------- | -------------------------------------------------------------------- |
| `/oggi`                                     | Read today’s notes.                                                  |
| `/giorno [YYYY-MM-DD] [page]`               | Read the latest finalized revision for a day. Defaults to yesterday. |
| `/correggi <text>`                          | Correct a note by replying to the original message.                  |
| `/settimana`, `/mese`                       | Read weekly and monthly reports based on the daily notes.            |
| `/attivita [page]`                          | List open and completed tasks.                                       |
| `/status <area>`                            | See progress and tasks recorded for an area.                         |
| `/obiettivi aiuto`, `/promemoria anteprima` | Show goal commands and preview reminders, respectively.              |
| `/vocali`                                   | See pending or expired voice transcriptions.                         |

`BUDDY_DIARY_TIME_ZONE` controls the journal’s time zone and defaults to `Europe/Rome`. The hosted pilot can enable natural-language requests, generated reflections in daily notes, and morning and evening briefings. [Hosted pilot configuration](docs/pilot-validation.md#t15-e-t19--riepiloghi-ospitati)

## Configuration

The variable definitions and defaults are in [.env.schema](.env.schema). Keep actual credentials in local files ignored by Git or in Worker secrets.

| Variable                                                     | Purpose                                                                                                   |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`                                         | Bot token. `TELEGRAM_TOKEN` is a supported alias.                                                         |
| `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_PAIR_CODE`              | Separate values for webhook authentication and pairing with your private chat.                            |
| `BUDDY_STT_ACCOUNT_ID`, `BUDDY_STT_API_TOKEN`                | Workers AI credentials for transcribing real voice notes.                                                 |
| `BUDDY_DIARY_INTENT_WORKER`, `BUDDY_DAILY_SUMMARIZER_WORKER` | Private Worker names for interpreting chat requests and generating daily reflections in the hosted pilot. |
| `BUDDY_OPENROUTER_API_KEY`, `BUDDY_AI_ADMIN_PASSWORD`        | OpenRouter key and separate operator password for `/admin/ai`.                                            |
| `BUDDY_BRIEFING_MORNING`, `BUDDY_BRIEFING_EVENING`           | Local briefing times in `HH:mm` format. Leave a value empty to disable that slot.                         |

### Route text features through OpenRouter

1. Configure `BUDDY_OPENROUTER_API_KEY` and set `BUDDY_AI_ADMIN_PASSWORD` to a random, URL-safe password (32–128 characters). Locally, use `.dev.vars`; the hosted pilot reads these values as secrets through Alchemy.
2. Compare models with `pnpm ai:models`. Pass exact model IDs as positional arguments to compare a shortlist, and set `--input`, `--output`, and `--requests` for your workload. For example:

   ```sh
   pnpm ai:models --input 4000 --output 500 --requests 10000 --limit 10
   ```

3. Open `/admin/ai` on the Worker’s origin and sign in as `admin`. Save an OpenRouter model, optional backup and provider preference separately for message interpretation and daily summaries (including the evening recap). Use **Ripristina percorso predefinito** to return that feature to its original path. Changes are stored in D1 and apply to the next routing decision.

OpenRouter receives the message text or the note texts needed by the selected feature. Buddy requests structured JSON, excludes providers that collect data for training, and requests zero-data-retention endpoints. For strict ZDR, select **ZDR only** in the OpenRouter privacy settings before routing personal data. The CLI filters for text, structured output and advertised ZDR availability. Account settings, provider availability and retention rules affect execution eligibility. [Provider selection](https://learn.openrouter.ai/courses/control-routing/provider-selection) · [OpenRouter model catalog](https://openrouter.ai/models)

### Limit AI usage in the private pilot

Start with one OpenRouter model such as `openai/gpt-oss-20b`, a dedicated key with a **$1 total credit limit** without resets, and a small manual top-up. Keep Auto Recharge off. OpenRouter can still bill requests that were already running when the key hits its limit. Check Activity and Recent Transactions to reconcile usage and card charges. [Credit limits](https://learn.openrouter.ai/courses/first-request/create-an-api-key) · [OpenRouter payment terms](https://openrouter.ai/terms#4-payment)

Alchemy sets `BUDDY_AI_LIMITS=15/40/600` by default on `buddy-pilot`. These numbers are the expected daily attempts, the daily maximum, and the monthly maximum, in UTC. They are starting estimates for one person. Inference and transcription share the counters. Each attempt is counted before contacting a service, including retries. The first attempt above the expected daily usage emits a warning. A request over a maximum pauses all new AI calls until the operator resumes them. An OpenRouter HTTP 402 also stops new AI calls. A failed budget check blocks the call. OpenRouter calls under this policy also cap the serialized request at 64 KiB, the endpoint price at $0.20/M input and $0.80/M output tokens, and the fixed request fee at $0.

Use `/ai_budget` in the paired Telegram chat to check the counters, `/ai_pausa` to stop new calls, and `/ai_riprendi` to clear the pause without clearing the counters. Exhausted windows still block new attempts. Set `BUDDY_AI_ENABLED=false` in the Alchemy configuration for a deployment-level stop. The daily and monthly windows advance in UTC. A request already admitted can still run to completion. The bot continues accepting plain text and puts queued voice jobs in its existing deferred queue.

Search Workers Logs for `buddy.ai.above-expected`, `buddy.ai.daily-limit`, `buddy.ai.monthly-limit`, `buddy.ai.provider-credit` and `buddy.ai.budget-unavailable`. For billing email, Cloudflare account budget alerts are informational. Cloudflare’s Workers and Durable Objects usage blocks cover supported compute operations. Workers AI, D1 and Queues have their own billing and quotas. Cloudflare AI Gateway Unified Billing can charge a negative balance to the payment method on file. [Cloudflare spending controls](https://developers.cloudflare.com/billing/manage/spend-management/) · [AI Gateway Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/)

The pilot cron sends one warning per UTC day and an alert when an automatic stop occurs. It sends to the paired owner’s private Telegram chat and can combine events waiting in the same tick. If Telegram delivery is unconfirmed, check Workers Logs for `buddy.ai.telegram-alert-unconfirmed` and ask the bot for `/ai_budget`. [Pre-beta checks](docs/pilot-validation.md#controlli-prima-della-beta-privata)

### Admin terminal

Run `pnpm admin:tui --demo` from an interactive terminal. For the demo tour, live credentials, resource IDs, and hosted pilot checks, see the [Buddy Admin TUI guide](docs/admin-tui.md).

### Test Telegram from a phone

1. Put the test bot token in `.dev.vars`. Add the Workers AI credentials to the same file if you want to test voice notes.
2. In `.dev.vars.phone`, set `BUDDY_TELEGRAM_PHONE_TEST=true` and set the webhook secret and pairing code.
3. Start the Worker and tunnel in separate terminals.

   ```sh
   pnpm dev:phone --stage buddy-phone-local
   cloudflared tunnel --url http://127.0.0.1:8878 --http-host-header 127.0.0.1:8878
   ```

4. Replace `TUNNEL_URL` with the HTTPS origin printed by `cloudflared` and register the webhook.

   ```sh
   node --env-file=.dev.vars --env-file=.dev.vars.phone scripts/telegram-webhook.mjs set TUNNEL_URL
   ```

5. Send the pairing code to the bot in a private chat. When the bot confirms with “Canale di test collegato.”, send a note and try `/oggi`.
6. When you’re done, repeat step 4 with `clear` in place of `set`, then stop the tunnel and Worker.

## Development and testing

```sh
pnpm hooks:install
pnpm check
pnpm test
```

`pnpm check` validates configuration, types, lint, and formatting. Run `pnpm format` to apply formatting. The Vitest suite uses Miniflare to exercise the Worker and D1 locally with simulated services. Lefthook and GitHub Actions run both checks and tests.

| Path                             | Contents                                                                   |
| -------------------------------- | -------------------------------------------------------------------------- |
| [src/](src/)                     | TypeScript Worker using Effect and Chat SDK. Code is grouped by feature.   |
| [site/](site/)                   | Static SvelteKit demo.                                                     |
| [migrations/](migrations/)       | Cloudflare D1 SQL migrations.                                              |
| [test/](test/)                   | Unit and integration tests.                                                |
| [scripts/](scripts/)             | Tools for webhooks, benchmarks, and recovery.                              |
| [alchemy.run.ts](alchemy.run.ts) | Cloudflare resources, service bindings, voice queues, and cron scheduling. |

## Documentation

- [Buddy architecture](docs/buddy-architettura.html)
- Phone testing, simulated failures, and provider comparisons on the Italian corpus. [Pilot validation](docs/pilot-validation.md)
- D1 backups, staging recovery, and post-restore checks. [Pilot recovery](docs/pilot-recovery.md)
- Project status, decisions, and verification notes. [Roadmap](https://trello.com/c/XoGtpwma) · [Work log](WORKLOG.md)

Run `node scripts/pilot-corpus.mjs --plan` to check the synthetic Italian test corpus locally. [Benchmark procedure](docs/pilot-validation.md#t07--confronto-sul-corpus-italiano) · [Pilot budget](https://trello.com/c/CAFnKqBX)

<a name="anteprima-del-pilota-cloudflare"></a>

### Preview the Cloudflare pilot

After connecting your Cloudflare profile to Alchemy, use the test bot’s local configuration files to preview the plan for the private pilot stage.

```sh
node --env-file=.dev.vars --env-file=.dev.vars.phone ./node_modules/alchemy/bin/cli.js plan --stage buddy-pilot --no-input
```

Fault testing uses a stage with its own bot and resources. [Isolated fault-testing stage](docs/pilot-validation.md#stage-isolato-per-t21-0407)

<a name="recuperare-un-vocale-dalla-coda-degli-errori"></a>

### Recover a voice note from the dead-letter queue

1. Resolve the cause of the failure and preview the message reference in the same stage’s dead-letter queue. [Preview queue messages](https://developers.cloudflare.com/queues/examples/list-messages-from-dash/)
2. Look up the original message ID in D1. If the note is missing, republish the same reference to the stage’s voice queue with the original ID.
3. Remove the message from the dead-letter queue after verifying the note in D1. Leave confirmations marked `sending` or `unknown` alone, since they may already have reached Telegram.

When Workers AI reports an exhausted quota (`3036`), the queued pilot retries after 00:01 UTC. D1 drops the reference after transcription or when it expires after 48 hours. Use `/vocali` to check its status. If Telegram returns `invalid file_id`, Buddy asks you to resend the voice note or write it as text. [Failure and retry checks](docs/pilot-validation.md#t21--accettazione-end-to-end)

<a name="provare-le-integrazioni-telegram"></a>

### Test the Telegram integrations

After validating the journal workflow, register the Mini App at `<origin>/integrazioni`. Set `BUDDY_INTEGRATIONS_ORIGIN` to the HTTPS origin without a trailing slash. Set `BUDDY_TELEGRAM_MINI_APP` to the bot name, followed by `/` and the app’s short name if it has one. Set the Worker secret `BUDDY_INTEGRATION_GRANT_KEY` to 32 random bytes encoded as base64url.

Register `<origin>/integrazioni/callback/github` and `<origin>/integrazioni/callback/linear` as callback URLs. Configure both client IDs and the GitHub secret. Use a GitHub App with read-only access to metadata, issues, and pull requests. Linear uses the `read` scope and PKCE.

Open `/integrazioni` for the catalog, then use `/collega github` or `/collega linear`. Use `/risorse` to see available resources, `/evidenze` to see imported activity, and `/scollega` to remove access and the saved selection from Buddy. [Integration setup and validation](docs/pilot-validation.md#t11t14--collegamento-ed-evidenze-delle-integrazioni)
