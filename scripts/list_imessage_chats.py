#!/usr/bin/env python3
import argparse
import datetime as dt
import os
import re
import sqlite3
import sys


APPLE_EPOCH = dt.datetime(2001, 1, 1, tzinfo=dt.timezone.utc)
DEFAULT_DB = "~/Library/Messages/chat.db"


def parse_args():
    parser = argparse.ArgumentParser(
        description="List local macOS Messages chats without exporting message bodies."
    )
    parser.add_argument("--db", default=DEFAULT_DB, help="Path to chat.db")
    parser.add_argument("--limit", type=int, default=40, help="Maximum chats to show")
    parser.add_argument(
        "--search",
        default="",
        help="Case-insensitive filter against display labels and handle IDs",
    )
    parser.add_argument(
        "--min-handles",
        type=int,
        default=2,
        help="Only show chats with at least this many non-me handles",
    )
    parser.add_argument(
        "--full-handles",
        action="store_true",
        help="Show full phone numbers/emails instead of masked handles",
    )
    return parser.parse_args()


def connect(db_path):
    expanded = os.path.expanduser(db_path)
    if not os.path.exists(expanded):
        raise FileNotFoundError(expanded)
    return sqlite3.connect(f"file:{expanded}?mode=ro", uri=True)


def apple_timestamp(raw):
    if raw in (None, 0):
        return ""

    value = float(raw)
    if value > 10**14:
        seconds = value / 1_000_000_000
    elif value > 10**11:
        seconds = value / 1_000_000
    else:
        seconds = value

    return (APPLE_EPOCH + dt.timedelta(seconds=seconds)).astimezone().strftime(
        "%Y-%m-%d %H:%M"
    )


def mask_handle(handle):
    if "@" in handle:
        name, domain = handle.split("@", 1)
        safe_name = name[:2] + "..." if len(name) > 2 else name + "..."
        return f"{safe_name}@{domain}"

    digits = re.sub(r"\D", "", handle)
    if len(digits) >= 4:
        return f"...{digits[-4:]}"

    return handle[:2] + "..." if len(handle) > 2 else handle


def load_chats(conn, limit):
    conn.row_factory = sqlite3.Row
    return conn.execute(
        """
        WITH counts AS (
          SELECT
            cmj.chat_id,
            COUNT(*) AS message_count,
            MAX(m.date) AS last_date
          FROM chat_message_join cmj
          JOIN message m ON m.ROWID = cmj.message_id
          GROUP BY cmj.chat_id
        ),
        handle_counts AS (
          SELECT chat_id, COUNT(*) AS handle_count
          FROM chat_handle_join
          GROUP BY chat_id
        )
        SELECT
          c.ROWID AS rowid,
          c.guid AS guid,
          COALESCE(NULLIF(c.display_name, ''), NULLIF(c.chat_identifier, ''), NULLIF(c.room_name, ''), '(untitled)') AS label,
          c.service_name AS service,
          COALESCE(counts.message_count, 0) AS message_count,
          counts.last_date AS last_date,
          COALESCE(handle_counts.handle_count, 0) AS handle_count
        FROM chat c
        LEFT JOIN counts ON counts.chat_id = c.ROWID
        LEFT JOIN handle_counts ON handle_counts.chat_id = c.ROWID
        ORDER BY counts.last_date DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()


def load_handles(conn, chat_id):
    return [
        row["id"]
        for row in conn.execute(
            """
            SELECT h.id
            FROM chat_handle_join chj
            JOIN handle h ON h.ROWID = chj.handle_id
            WHERE chj.chat_id = ?
            ORDER BY h.id
            """,
            (chat_id,),
        ).fetchall()
    ]


def matches_search(row, handles, search):
    if not search:
        return True

    haystack = " ".join(
        [str(row["rowid"]), row["label"] or "", row["guid"] or "", *handles]
    ).lower()
    return all(term in haystack for term in search.lower().split())


def print_table(rows):
    headers = ["rowid", "last message", "msgs", "handles", "label", "participants"]
    widths = [7, 16, 6, 7, 28, 42]
    header_line = "  ".join(
        value.ljust(width) for value, width in zip(headers, widths)
    )
    print(header_line)
    print("  ".join("-" * width for width in widths))

    for row in rows:
        values = [
            str(row["rowid"]),
            apple_timestamp(row["last_date"]),
            str(row["message_count"]),
            str(row["handle_count"]),
            row["label"][:28],
            row["participants"][:42],
        ]
        print("  ".join(value.ljust(width) for value, width in zip(values, widths)))


def main():
    args = parse_args()

    try:
        conn = connect(args.db)
        rows = []
        for row in load_chats(conn, max(args.limit * 3, args.limit)):
            if row["handle_count"] < args.min_handles:
                continue

            handles = load_handles(conn, row["rowid"])
            if not matches_search(row, handles, args.search):
                continue

            shown_handles = handles if args.full_handles else [mask_handle(h) for h in handles]
            rows.append({**dict(row), "participants": ", ".join(shown_handles)})
            if len(rows) >= args.limit:
                break

        print_table(rows)
        if not rows:
            print("No chats matched.", file=sys.stderr)
    except PermissionError as error:
        print(
            f"Permission denied reading Messages DB: {error}\n"
            "Grant Full Disk Access to Terminal/Codex, then try again.",
            file=sys.stderr,
        )
        sys.exit(1)
    except (sqlite3.OperationalError, sqlite3.DatabaseError) as error:
        print(
            f"Could not read Messages DB: {error}\n"
            "If this is a privacy error, grant Full Disk Access to Terminal/Codex.",
            file=sys.stderr,
        )
        sys.exit(1)
    except FileNotFoundError as error:
        print(f"Messages DB not found: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
