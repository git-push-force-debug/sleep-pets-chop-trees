# Sleep Pets & Chop Trees: guide site and Pip support chatbot

The official guide website for the Roblox game *Sleep Pets & Chop Trees*. It includes **Pip**, a chatbot that answers only from the game guide and cites its sources. When Pip can't answer, it hands the player to a person on the team, and an admin page shows chats, leads, numbers and the FAQ.

**Live site:** https://sleep-pets-chop-trees.vercel.app · **Demo walkthrough:** [docs/demo-script.md](docs/demo-script.md)

## How it works

There are three small apps. The website and the admin page never talk to each other. Both send their work to one API, and only the API holds the secret keys.

```mermaid
flowchart LR
  Player([Player]) --> Web[Website and Pip chat<br/>apps/web]
  Team([Team]) --> Admin[Admin page and Ask AI<br/>apps/admin]
  Web --> API[API<br/>apps/api]
  Admin --> API
  API --> DB[(Supabase<br/>chats, FAQ and settings)]
  Web -. sign-in and live updates .-> DB
  Admin -. sign-in and live updates .-> DB
  API --> Dify[Dify<br/>searches the game guide]
  API --> Gemini[Gemini<br/>writes answers and FAQ drafts]
  API --> Chatwoot[Chatwoot<br/>a person replies]
  API -. one-time pass .-> Eleven[ElevenLabs<br/>paid voice]
  Web -. live voice call .-> Eleven
```

Both apps also use Supabase directly to sign in and to read chats as they change. Database rules let players read only their own chat, and only the team can read the rest.

**When a player types a question**
1. The website sends it to the API.
2. Dify finds the matching parts of the game guide.
3. Gemini writes an answer using only those parts.
4. The API saves the answer and sends it back with its source.
5. If the guide has no answer, Pip says so and offers a person from the team.

If the answer depends on something the player didn't say, Pip asks first. See [Smart Questions](#smart-questions).

**Where things are**

| Folder | What is inside |
|---|---|
| [apps/web](apps/web/src) | The guide website and the chat with Pip |
| [apps/admin](apps/admin/src) | The admin page: chats, leads, knowledge, FAQ, numbers, Ask AI, team and settings |
| [apps/api](apps/api/src) | The API. `routes/` is what can be asked for, and `lib/` talks to each outside service |
| [packages/shared](packages/shared/src) | Types and screen parts used by more than one app |
| [content](content) | The game guide in English and Chinese |
| [supabase/migrations](supabase/migrations) | The database tables and who may read them |
| [scripts](scripts) | Setup, publishing and checks |

Each test sits beside the file it checks and ends in `.test.ts` or `.test.tsx`.

## Smart Questions

Sometimes Pip needs one more detail. Then Pip asks a short question with buttons, so the player can tap instead of type.

> **Player:** Do I need a flying animal to go to another biome?
> **Pip:** Which biome are you going to? **[Savanna] [Snowland] [Desert] …**

- Pip asks only when the answer really depends on it, and never twice in a row.
- After the tap, Pip searches the guide for the first question and the choice together.
- In a Paid voice call Pip can ask out loud, but the buttons don't appear.

| To change | Open |
|---|---|
| When Pip may ask | [prompt.ts](apps/api/src/lib/prompt.ts) |
| The checks on our server | [answer.ts](apps/api/src/lib/answer.ts) |
| How the buttons look | `ChoicesBlock` in [Blocks.tsx](packages/shared/src/ui/Blocks.tsx) |

## Ask AI

The team opens **Admin → Ask AI** and asks about the website in normal words, such as “How many chats did we get this week?” or “Which leads are still waiting?”

1. Our code counts the numbers, the same way the Analytics page does.
2. Gemini explains them. If something isn't there, it says so.

It can only read. It can't change, send or delete anything. Player emails are swapped for codes before anything goes to Google, and put back before the answer is shown.

| To change | Open |
|---|---|
| The page | [AskAi.tsx](apps/admin/src/pages/AskAi.tsx) |
| The rules for the AI | [askAi.ts](apps/api/src/routes/askAi.ts) |
| What the AI gets to know | [websiteFacts.ts](apps/api/src/lib/websiteFacts.ts) |

## FAQ

```mermaid
flowchart LR
  Ask[Players ask Pip] --> Find[Team presses<br/>Find common questions]
  Find --> Draft[AI writes drafts]
  Draft --> Check{Team checks}
  Check -- Publish --> Live[On the website,<br/>and Pip uses it]
  Check -- Edit --> Draft
  Check -- Delete --> Gone[Never suggested again]
```

- A question needs at least 2 different chats in the last 90 days.
- Drafts use only the game guide, in English and Chinese. If the guide has no answer, the draft says **Needs your answer**.
- Nothing is published without the team. Published answers show under **Popular questions** on the website's FAQ page, most asked first.

| To change | Open |
|---|---|
| The admin page | [Faq.tsx](apps/admin/src/pages/Faq.tsx) |
| The part on the website | [PopularQuestions.tsx](apps/web/src/pages/PopularQuestions.tsx) |
| How questions are found and drafts are written | [faqFinder.ts](apps/api/src/lib/faqFinder.ts) |
| Publish, edit and delete | [faq.ts](apps/api/src/routes/faq.ts) |

## Pip's voice

Pip has two voices. An admin picks one in **Admin → Settings → Pip's voice**. One click saves it.

| | Free | Paid |
|---|---|---|
| What it is | The browser's own voice | A live call with a human-like voice from ElevenLabs |
| Cost | Nothing | Uses ElevenLabs credits for each minute |
| Code | [voice/](apps/web/src/chat/voice) | [voice/paid/](apps/web/src/chat/voice/paid) and [paidVoice.ts](apps/api/src/routes/paidVoice.ts) |

Free is the default. If a paid call can't start, Pip uses Free.

### How a paid call works
1. The player presses the voice button. Our server checks the switch, then gets a one-time pass from ElevenLabs.
2. The browser uses the pass to join the call. The secret key never leaves our server.
3. When the player asks about the game, Pip looks up the guide through our server. The picture and source appear in the chat.
4. When the call ends, our server saves what was said to the chat.

While the player talks, the browser writes their words on screen, the same way the free voice does. This is only for show, because ElevenLabs sends finished sentences only. On phones, the sentence appears when the player stops talking.

### Set up the paid voice
1. Add `ELEVENLABS_API_KEY` to `.env.local`.
2. Run `npm run voice:setup`. It creates Pip's voice and saves `ELEVENLABS_AGENT_ID` for you.
3. Restart the API, then choose **Paid** in the admin page.
4. For the live site, run `bash scripts/deploy.sh --env` once. It sends both settings to the live API.

To change the voice, personality, call length or daily limit, edit the top of [setup-paid-voice.ts](scripts/setup-paid-voice.ts) and run `npm run voice:setup` again.

Calls stop after 5 minutes, or after 45 seconds of silence. Everyone together can make 20 calls a day. Recordings are off, and ElevenLabs deletes the written record after 7 days.

**Before real players use Paid:** ElevenLabs must approve apps aimed at people under 18 in writing. Keep the switch on **Free** until then.

### The free voice

Open Pip in Chrome, press the waveform beside the message box, and allow microphone access. Ask **“What is this game all about?”** The answer appears in chat while Pip speaks. Press the same button again to end voice and keep the conversation.

- **Quick answers** cover common English questions. The browser starts speaking immediately, and the server checks the same guide entry before saving it.
- **Other questions** go through Dify and Gemini. Pip can start speaking before the full answer arrives. Tables, images and sources stay in chat.
- **Voice commands** include “Repeat that”, “Read more” and “Goodbye”. Samantha is preferred for English when available. The browser chooses a compatible fallback on other devices.

Speech uses the browser’s built-in tools. Recognition may require an internet connection. If voice is unavailable, you can still type.

### Where to make changes

| To change | Open |
|---|---|
| Chat layout and voice toggle | [ChatPanel.tsx](apps/web/src/chat/ChatPanel.tsx) |
| Waveform colors and movement | [voice.css](apps/web/src/chat/voice/voice.css) |
| Free voice listening, interruptions and commands | [useVoice.ts](apps/web/src/chat/voice/useVoice.ts) |
| Free voice selection, speed and pronunciation | [speech.ts](apps/web/src/chat/voice/speech.ts) |
| Common questions and answers | [quickAnswers.ts](packages/shared/src/quickAnswers.ts) |
| How Pip phrases AI answers | [prompt.ts](apps/api/src/lib/prompt.ts) |

Run `npm test` to check the project. With the environment variables configured and Vercel signed in, `bash scripts/preview.sh` deploys the website, admin page and API to a preview. The admin page is at `/admin-panel/`. It uses the existing database and support services.

## Tools
Everything uses a free plan except the optional paid voice.

| Part | Tool |
|---|---|
| AI model | Google Gemini (AI Studio) |
| Knowledge base | Dify cloud (guide + team FAQs) |
| Database, auth, realtime | Supabase |
| Hand-off to a person | Chatwoot cloud, free plan (website inbox, polled) |
| Apps | React + Vite (site, admin), Fastify API, npm workspaces |
| Paid voice *(optional)* | ElevenLabs, paid plan |
| Hosting | Vercel |

## Prerequisites
Node 20.6+, plus free accounts for Supabase, Dify, Google AI Studio, Chatwoot and Vercel (`npm i -g vercel`).

## Settings (`.env.local` in the repo root, never committed)
| Name | Where to get it |
|---|---|
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | Supabase → Project settings → API |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Google AI Studio → API key; model names such as `gemini-3.5-flash-lite` and `gemini-3.5-flash` |
| `DIFY_API_BASE`, `DIFY_DATASET_API_KEY` | Dify → Knowledge → API (`https://api.dify.ai`) |
| `DIFY_PUBLIC_DATASET_ID`, `DIFY_INTERNAL_DATASET_ID`, `DIFY_ADMIN_FAQ_DOCUMENT_ID` | Written for you by `npm run dify:sync` |
| `CHATWOOT_BASE_URL`, `CHATWOOT_WEBSITE_TOKEN`, `CHATWOOT_ACCOUNT_ID` | Chatwoot → Settings → Inboxes → Website inbox |
| `ELEVENLABS_API_KEY` *(optional)* | ElevenLabs → Developers → API keys. Only the paid voice needs it |
| `ELEVENLABS_AGENT_ID` *(optional)* | Written for you by `npm run voice:setup` |
| `SITE_URL`, `ADMIN_URL` | Your site and admin URLs (`http://localhost:5173` / `5174` locally) |
| `ADMIN_EMAILS` | Comma-separated emails that get admin-panel accounts |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL`, `VITE_CHATWOOT_ACCOUNT_ID` | Browser-safe copies for the web and admin apps (`VITE_API_URL=http://localhost:8787` locally) |
| `GUIDE_HTML` *(optional)* | Path to the guide HTML export, only needed to re-ingest the guide |

Check every key with `npm run check:connections`. It prints ✓/✗ only and never shows values.

## Set up and run
1. `npm install`
2. In the Supabase SQL editor, run `supabase/migrations/0001` → `0005` in order.
3. *(Only if the guide changed)* `npm run ingest`. The parsed guide is already in `content/`.
4. `npm run dify:sync`: creates the Dify datasets, uploads the guide and writes the dataset ids into `.env.local`.
5. `npx tsx --env-file=.env.local scripts/create-admins.ts`: creates admin accounts. Passwords go to `.admin-credentials`, which is gitignored and never printed.
6. `npx tsx --env-file=.env.local scripts/seed-demo.ts`: loads 40 synthetic chats for the dashboard. Add `--clear` to remove them.
   Then `npx tsx --env-file=.env.local scripts/seed-faq.ts`: adds 3 synthetic team FAQs (the second knowledge source). Safe to re-run.
7. Start the three apps in separate terminals:
   - `npm run dev -w apps/web` → http://localhost:5173
   - `npm run dev -w apps/admin` → http://localhost:5174
   - `npx tsx watch --env-file=.env.local apps/api/src/dev.ts` → http://localhost:8787
8. Run the tests: `npx vitest run`
9. Deploy all three to Vercel: `bash scripts/deploy.sh`. Add `--env` to also upload the API settings.

## Useful scripts
- `npx tsx --env-file=.env.local scripts/ask.ts "how do I rebirth?"`: ask Pip from the terminal.
- `npx tsx --env-file=.env.local scripts/e2e-live.ts`: end-to-end check against the live site (it creates a real chat; add `--handoff` to also open a test ticket).

*Not affiliated with Roblox Corporation. Demo data is synthetic; no real player data is used.*
