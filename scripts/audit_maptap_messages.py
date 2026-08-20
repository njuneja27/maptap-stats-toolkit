#!/usr/bin/env python3
import argparse
import datetime as dt
import os
import re
import sqlite3
import sys


APPLE_EPOCH = dt.datetime(2001, 1, 1, tzinfo=dt.timezone.utc)
DEFAULT_DB = "~/Library/Messages/chat.db"
MAPTAP_RE = re.compile(r"maptap", re.IGNORECASE)
FINAL_SCORE_RE = re.compile(r"Final\s+score\s*:", re.IGNORECASE)
TAPBACK_RE = re.compile(
    r"^\s*\+?[\W_]*[A-Za-z]*(?:Liked|Loved|Disliked|Laughed at|Emphasized|Questioned|Reacted)\b[^\n]*[\"'“”]",
    re.IGNORECASE,
)
TAPBACK_TYPES = {2000, 2001, 2002, 2003, 2004, 2005}


def parse_args():
    parser = argparse.ArgumentParser(
        description="Count MapTap-like messages across local macOS Messages chats."
    )
    parser.add_argument("--db", default=DEFAULT_DB, help="Path to chat.db")
    parser.add_argument("--limit", type=int, default=20, help="Maximum chats to show")
    parser.add_argument("--chat-rowid", type=int, help="Show samples from one chat")
    parser.add_argument("--samples", type=int, default=0, help="Samples per class to print")
    return parser.parse_args()


def connect(db_path):
    expanded = os.path.expanduser(db_path)
    if not os.path.exists(expanded):
        raise FileNotFoundError(expanded)
    return sqlite3.connect(f"file:{expanded}?mode=ro", uri=True)


def apple_datetime(raw):
    if raw in (None, 0):
        return None

    value = float(raw)
    if value > 10**14:
        seconds = value / 1_000_000_000
    elif value > 10**11:
        seconds = value / 1_000_000
    else:
        seconds = value

    return (APPLE_EPOCH + dt.timedelta(seconds=seconds)).astimezone()


def format_dt(raw):
    value = apple_datetime(raw)
    return value.strftime("%Y-%m-%d %H:%M") if value else ""


def mask_handle(handle):
    if not handle:
        return ""
    if "@" in handle:
        name, domain = handle.split("@", 1)
        safe_name = name[:2] + "..." if len(name) > 2 else name + "..."
        return f"{safe_name}@{domain}"

    digits = re.sub(r"\D", "", handle)
    if len(digits) >= 4:
        return f"...{digits[-4:]}"

    return handle[:2] + "..." if len(handle) > 2 else handle


def normalize_text(text):
    cleaned = (
        str(text or "")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("￼", "")
        .strip()
    )
    cleaned = re.sub(
        r"^[+A-Za-z]*?(?=(?:https?://)?(?:www\.)?maptap\.gg)",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.split(
        r"\n(?:https?://(?:www\.)?maptap\S*|__kIM|NSDictionary|NSURL|NSNumber|NSValue|NSData|\[[0-9a-f]+\]bplist|DDScannerResult|NS\.rangeval)",
        cleaned,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0].strip()
    cleaned = re.sub(r"\n[iI]{1,2}$", "", cleaned).strip()
    return cleaned


def extract_blob_text(blob):
    if not blob:
        return ""

    chunks = []
    for encoding in ("utf-8", "utf-16-le", "utf-16-be"):
        decoded = blob.decode(encoding, errors="ignore")
        cleaned = "".join(
            char if char.isprintable() or char in "\n\t" else "\n" for char in decoded
        )
        for part in re.split(r"\n{2,}", cleaned):
            part = normalize_text(part)
            if MAPTAP_RE.search(part) or FINAL_SCORE_RE.search(part):
                chunks.append(part)

    chunks.extend(
        f"{chunks[index]}\n{chunks[index + 1]}" for index in range(len(chunks) - 1)
    )
    chunks = [normalize_text(chunk) for chunk in chunks]

    if not chunks:
        return ""

    result_chunks = [
        chunk for chunk in chunks if MAPTAP_RE.search(chunk) and FINAL_SCORE_RE.search(chunk)
    ]
    if result_chunks:
        return max(result_chunks, key=len)

    final_chunks = [chunk for chunk in chunks if FINAL_SCORE_RE.search(chunk)]
    if final_chunks:
        return max(final_chunks, key=len)

    return max(chunks, key=len)


def text_quality(text):
    if not text:
        return 0
    has_maptap = bool(MAPTAP_RE.search(text))
    has_final = bool(FINAL_SCORE_RE.search(text))
    if has_maptap and has_final:
        return 4
    if has_final:
        return 3
    if has_maptap:
        return 2
    return 1


def best_message_text(plain_text, attributed_body):
    plain = normalize_text(plain_text)
    attributed = extract_blob_text(attributed_body)
    candidates = [plain, attributed]
    return max(candidates, key=lambda text: (text_quality(text), len(text or "")))


def load_rows(conn):
    conn.row_factory = sqlite3.Row
    return conn.execute(
        """
        SELECT
          c.ROWID AS chat_rowid,
          COALESCE(NULLIF(c.display_name, ''), NULLIF(c.chat_identifier, ''), NULLIF(c.room_name, ''), '(untitled)') AS label,
          m.ROWID AS message_rowid,
          m.date AS date,
          m.associated_message_type AS associated_message_type,
          m.text AS text,
          m.attributedBody AS attributed_body
        FROM chat_message_join cmj
        JOIN chat c ON c.ROWID = cmj.chat_id
        JOIN message m ON m.ROWID = cmj.message_id
        ORDER BY m.date ASC, m.ROWID ASC
        """
    ).fetchall()


def load_rows_for_chat(conn, chat_id):
    conn.row_factory = sqlite3.Row
    return conn.execute(
        """
        SELECT
          c.ROWID AS chat_rowid,
          COALESCE(NULLIF(c.display_name, ''), NULLIF(c.chat_identifier, ''), NULLIF(c.room_name, ''), '(untitled)') AS label,
          m.ROWID AS message_rowid,
          m.date AS date,
          m.text AS text,
          m.attributedBody AS attributed_body,
          m.associated_message_type AS associated_message_type,
          m.is_from_me AS is_from_me,
          h.id AS sender_handle
        FROM chat_message_join cmj
        JOIN chat c ON c.ROWID = cmj.chat_id
        JOIN message m ON m.ROWID = cmj.message_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
        WHERE c.ROWID = ?
        ORDER BY m.date ASC, m.ROWID ASC
        """,
        (chat_id,),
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


def classify_text(text):
    has_maptap = bool(MAPTAP_RE.search(text))
    has_final = bool(FINAL_SCORE_RE.search(text))
    is_tapback = bool(TAPBACK_RE.search(text))

    if has_maptap and has_final and not is_tapback:
        return "result"
    if has_maptap and has_final and is_tapback:
        return "tapback"
    if has_maptap:
        return "maptap_only"
    if has_final:
        return "final_only"
    return ""


def is_tapback_row(row):
    return int(row["associated_message_type"] or 0) in TAPBACK_TYPES


def summarize(conn, rows):
    chats = {}

    for row in rows:
        text = best_message_text(row["text"], row["attributed_body"])
        if is_tapback_row(row) and (MAPTAP_RE.search(text) or FINAL_SCORE_RE.search(text)):
            kind = "tapback"
        else:
            kind = classify_text(text)
        if not kind:
            continue

        chat_id = row["chat_rowid"]
        if chat_id not in chats:
            handles = load_handles(conn, chat_id)
            chats[chat_id] = {
                "chat_rowid": chat_id,
                "label": row["label"],
                "participants": ", ".join(mask_handle(handle) for handle in handles),
                "first": row["date"],
                "last": row["date"],
                "result": 0,
                "tapback": 0,
                "maptap_only": 0,
                "final_only": 0,
            }

        chats[chat_id]["first"] = min(chats[chat_id]["first"], row["date"])
        chats[chat_id]["last"] = max(chats[chat_id]["last"], row["date"])
        chats[chat_id][kind] += 1

    return sorted(
        chats.values(),
        key=lambda item: (item["result"], item["maptap_only"], item["final_only"], item["last"]),
        reverse=True,
    )


def print_table(rows, limit):
    headers = [
        "rowid",
        "results",
        "tapbacks",
        "maptap",
        "final",
        "first",
        "last",
        "label",
        "participants",
    ]
    widths = [7, 7, 8, 6, 6, 16, 16, 26, 38]
    print("  ".join(value.ljust(width) for value, width in zip(headers, widths)))
    print("  ".join("-" * width for width in widths))

    for row in rows[:limit]:
        values = [
            str(row["chat_rowid"]),
            str(row["result"]),
            str(row["tapback"]),
            str(row["maptap_only"]),
            str(row["final_only"]),
            format_dt(row["first"]),
            format_dt(row["last"]),
            row["label"][:26],
            row["participants"][:38],
        ]
        print("  ".join(value.ljust(width) for value, width in zip(values, widths)))


def print_samples(rows, sample_count):
    if sample_count <= 0:
        return

    buckets = {"result": [], "maptap_only": [], "final_only": [], "tapback": []}
    for row in rows:
        text = best_message_text(row["text"], row["attributed_body"])
        if is_tapback_row(row) and (MAPTAP_RE.search(text) or FINAL_SCORE_RE.search(text)):
            kind = "tapback"
        else:
            kind = classify_text(text)
        if kind in buckets and len(buckets[kind]) < sample_count:
            sender = "Me" if row["is_from_me"] else mask_handle(row["sender_handle"])
            buckets[kind].append(
                {
                    "date": format_dt(row["date"]),
                    "rowid": row["message_rowid"],
                    "sender": sender,
                    "text": "\n".join(text.splitlines()[:8]),
                }
            )

    for kind, samples in buckets.items():
        if not samples:
            continue
        print()
        print(f"{kind} samples")
        print("-" * (len(kind) + 8))
        for sample in samples:
            print(f"{sample['date']} row {sample['rowid']} sender {sample['sender']}")
            print(sample["text"])
            print()


def main():
    args = parse_args()
    try:
        conn = connect(args.db)
        if args.chat_rowid:
            rows = load_rows_for_chat(conn, args.chat_rowid)
            summaries = summarize(conn, rows)
            print_table(summaries, args.limit)
            print_samples(rows, args.samples)
        else:
            rows = load_rows(conn)
            summaries = summarize(conn, rows)
            print_table(summaries, args.limit)
            if not summaries:
                print("No MapTap-like messages found.", file=sys.stderr)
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
