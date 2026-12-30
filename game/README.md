# Peekapoo on AWS

The playable game: a public page anyone can open with a link, no accounts.

    CloudFront ─┬─ /        S3 (web/index.html)
                └─ /api/*   API Gateway ─ Lambda ─┬─ DynamoDB  (games, players, answers, votes)
                                                  ├─ S3        (photos, private, 90-day expiry)
                                                  ├─ Bedrock   (the photo judge, optional)
                                                  └─ SNS       (SMS reminders, optional)
    EventBridge ── every 5 minutes ── Lambda          (opens and reveals daily games, sends reminders)

## How the game runs

- **Players** join with a game code, a name and a PIN. They stay logged in on that device until they log out (Me tab), and can log in anywhere else with the code, name and PIN. Eight wrong PINs lock a player out for 15 minutes.
- **Daily game** (Game master tab): one random quest a day, a thing, a quality or a wild card, avoiding recent prompts. It opens at the start time, and reveals and closes itself at the end time. Nothing to do by hand.
- **Seeing others**: once you post your answer you see everyone's photos for that quest, can comment on them, vote for a favourite, and see the live leaderboard. Before posting, others' photos stay on the server.
- **New players** open a link and land on a welcome page (what the game is, who's playing, today's quest), play straight away, and pick a PIN after their first photo. The invite button writes a personal message from the game master.
- **Reminders**: when the daily quest opens, it posts to Slack, texts players who added a number under Me, or both. The game master picks.
- **Insights** (game master): daily answer rate, how many come back the next day, time to answer, drop-off from opening to voting, a one-tap "was this fun?" after each answer, per-player and per-quest tables, and a CSV of every event.
- **Players** (game master): edit anyone's name or mobile number, remove a player, or add someone yourself. A player you add gets an invite link to choose their PIN; their daily text carries that link until they join. "PIN reset link" lets someone who forgot their PIN choose a new one.
- **Many games**: a device signs in once. Any game link then joins with one tap, and the Games tab switches between games.
- Manual games (presets, several quests, any-time runs, test players) still work from the Game master tab.

All commands run from this `game/` folder (Node 22).

## Play locally (no AWS needed)

    npm install
    npm run dev                 # http://localhost:3000, and a Wi-Fi address for your phone

- Edit `web/index.html` and refresh. Edits to `src/*.ts` restart the server by themselves; games survive restarts (they live in `.dev-data/`, delete it to start over).
- Two players in one browser: open `http://localhost:3000/?p=2` in a second tab (any `p` value is a separate person).
- Or press **Add 2 test players** on the game master page: they join, answer each quest 5 to 60 seconds after it opens and vote at the reveal.
- The judge is a mock that accepts every photo (caption `!no`, `!partial`, `!retake` to see other outcomes). For the real judge locally: `ANTHROPIC_API_KEY=... npm run dev`, or `AWS_PROFILE=x JUDGE_MODEL_ID=<bedrock model id> npm run dev`.
- On your phone, open the Wi-Fi address the server prints. The photo button opens the camera there.

## Deploy to an AWS account

Once per account and region:

    npm run bootstrap -- --profile my-aws

Then, any time:

    npm run deploy -- --profile my-aws                       # prints Url = https://xxxx.cloudfront.net
    npm run deploy:fast -- --profile my-aws                  # Lambda or page change only, about 20 seconds
    npm run deploy -- --profile other -c stage=test          # a second copy (Peekapoo-test) in any account
    npm run destroy -- --profile my-aws                      # removes everything, including games and photos

The first deploy takes a few minutes (CloudFront). Region comes from the profile.

### Reminders

**Slack.** In the Slack workspace, create an app with an incoming webhook for the channel you want (api.slack.com/apps → Create app → Incoming Webhooks), copy the `https://hooks.slack.com/services/…` URL and paste it into the Daily game card. Press "Send a test". Some workspaces need an admin to approve new apps.

**SMS** (Amazon SNS). New AWS accounts are in the SNS SMS sandbox: they can only text numbers you have verified.

1. Each number needs a one-time code while the account is in the sandbox. The game handles it: when a player adds their number under Me, AWS texts them a code and they type it in. When you add or edit someone's number as game master, press Verify on their row and type the code they read out to you. (Up to 10 numbers in the sandbox.)
2. Set a monthly SMS spend limit in Text messaging preferences (the default is $1).
3. Players add their number under Me; turn on "Text players" in the Daily game card.

To text any number without verifying it, request production access for SNS SMS in the console. US numbers also need a registered origination number (toll-free or 10DLC). Canadian numbers usually work without one.

### Real photo judge

1. In the Bedrock console for that region, turn on access to a Claude model that accepts images.
2. Copy its model id (or inference profile id) and deploy with it:

       npm run deploy -- --profile my-aws -c judgeModel=<model id>

Without it the deployed game uses the mock judge. If a Bedrock call fails, the photo counts and the player sees "The judge is napping".

## Before real players depend on it

- The table and buckets are deleted with the stack (`RemovalPolicy.DESTROY`); switch to `RETAIN` in `infra/app.ts`.
- Anyone with a game code can join that game. There are no accounts; a player's token lives in their browser.
- API Gateway is throttled to 20 requests a second (burst 40); each open page polls every 2.5 seconds, so that is roughly 50 players at once.
- Costs at family scale are pennies: everything is pay per request, and Bedrock is the only real cost (one call per photo).

## Code

- `src/core.ts`    game rules (scoring, windows, daily quests, leaderboards, analytics, test players); pure
- `src/api.ts`     every endpoint; the same code runs in Lambda and in `npm run dev`
- `src/store.ts`   storage interface, plus in-memory and disk versions for dev
- `src/aws.ts`     DynamoDB, S3 and Bedrock versions
- `src/judge.ts`   judge prompt, mock judge, Anthropic API judge
- `src/notify.ts`  Slack and SMS senders (SMS goes through SNS in `src/aws.ts`)
- `web/index.html` the whole page; polls `/api/state`
- `infra/app.ts`   the CDK stack
- `npm test` runs the game tests
