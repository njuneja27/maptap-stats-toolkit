# MapTap Stats Toolkit

This is a small local toolkit for turning MapTap results from an iMessage
thread into player statistics, a qualified rolling-seven-day leaderboard, and
a shareable PNG card.

It is not a hosted AI agent. The importer and parser run locally on macOS, and
the Messages database is never uploaded anywhere by these scripts.

## Requirements

- macOS with Messages, for the iMessage importer
- Python 3
- Node.js 18 or newer
- Quick Look, only if you want to render the HTML card as a PNG

There are no third-party packages to install.

For local development, run the included smoke tests with:

```bash
npm test
```

## Try the sample data

The included `data/maptap-messages.json` is synthetic. It contains no real
messages, phone numbers, email addresses, or chat participants.

From this directory:

```bash
node scripts/generate_share_card.js
```

That writes:

- `artifacts/maptap-share-card.svg`
- `artifacts/maptap-share-card.html`

To render the card as a PNG on macOS:

```bash
mkdir -p artifacts
qlmanage -t -s 1080 -o artifacts artifacts/maptap-share-card.html
cp artifacts/maptap-share-card.html.png artifacts/maptap-share-card.png
```

The included `index.html` is also a simple browser dashboard. Open it directly
and paste the contents of `sample-data/maptap-paste.txt`, then choose Analyze.

## Import an iMessage thread

First identify the relevant chat rows without exporting message bodies:

```bash
python3 scripts/list_imessage_chats.py --limit 40
```

macOS may require Full Disk Access for the terminal application running the
command. Then export MapTap messages from one chat row:

```bash
python3 scripts/export_maptap_imessages.py \
  --chat-rowid ROWID \
  --me-name "My Name" \
  --contacts \
  --out-json data/maptap-main-messages.json \
  --out-text data/maptap-main-paste.txt
```

Messages can split one group conversation across multiple chat rows. In that
case, repeat `--chat-rowid` for every row that belongs to the same thread:

```bash
python3 scripts/export_maptap_imessages.py \
  --chat-rowid OLD_ROWID \
  --chat-rowid CURRENT_ROWID \
  --me-name "My Name" \
  --contacts \
  --out-json data/maptap-main-messages.json \
  --out-text data/maptap-main-paste.txt
```

The exporter keeps only messages containing both `maptap.gg` and `Final score:`
and ignores ordinary chat. Additional comments attached to a valid result are
preserved. iMessage reaction quotes are excluded.

If a contact is stored as an email address and Contacts does not resolve it,
provide an explicit mapping:

```bash
--name someone@example.com="Display Name"
```

## Merge optional backfill data

If historical results came from another export, merge it with the main export:

```bash
node scripts/merge_maptap_exports.js \
  data/maptap-main-messages.json \
  data/maptap-backfill-messages.json
```

The merge is deduplicated by sender, game date, and final score.

## Privacy checklist

- Do not share `data/` exports from a real Messages database.
- Do not commit real message exports to a public repository.
- Use `--contacts` only on your own Mac; it reads local Contacts to label
  sender handles.
- Share the generated PNG or synthetic sample data when you only need to show
  the output.
