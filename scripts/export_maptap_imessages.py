#!/usr/bin/env python3
import argparse
import datetime as dt
import glob
import json
import os
import re
import sqlite3
import sys


APPLE_EPOCH = dt.datetime(2001, 1, 1, tzinfo=dt.timezone.utc)
DEFAULT_DB = "~/Library/Messages/chat.db"
DEFAULT_CONTACTS_ROOT = "~/Library/Application Support/AddressBook"
MAPTAP_RE = re.compile(r"maptap\.gg", re.IGNORECASE)
FINAL_SCORE_RE = re.compile(r"Final\s+score\s*:", re.IGNORECASE)
TAPBACK_RE = re.compile(
    r"^\s*\+?[\W_]*[A-Za-z]*(?:Liked|Loved|Disliked|Laughed at|Emphasized|Questioned|Reacted)\b[^\n]*[\"'“”]",
    re.IGNORECASE,
)
TAPBACK_TYPES = {2000, 2001, 2002, 2003, 2004, 2005}


def parse_args():
    parser = argparse.ArgumentParser(
        description="Export MapTap messages from one local macOS Messages thread."
    )
    parser.add_argument("--db", default=DEFAULT_DB, help="Path to chat.db")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument(
        "--chat-rowid",
        dest="chat_rowids",
        type=int,
        action="append",
        help="chat.ROWID from list_imessage_chats.py; repeat for split copies of one thread",
    )
    target.add_argument("--chat-guid", help="chat.guid from Messages")
    parser.add_argument(
        "--out-json",
        default="data/maptap-messages.json",
        help="JSON export path",
    )
    parser.add_argument(
        "--out-text",
        default="data/maptap-paste.txt",
        help="Paste-friendly text export path",
    )
    parser.add_argument(
        "--include-all",
        action="store_true",
        help="Export every text message in the chat instead of only MapTap messages",
    )
    parser.add_argument(
        "--me-name",
        default="Me",
        help="Sender label to use for your own messages",
    )
    parser.add_argument(
        "--name",
        action="append",
        default=[],
        metavar="HANDLE=NAME",
        help="Map a sender handle to a display name. Can be passed multiple times.",
    )
    parser.add_argument(
        "--name-last4",
        action="append",
        default=[],
        metavar="LAST4=NAME",
        help="Map a phone handle by its last four digits. Can be passed multiple times.",
    )
    parser.add_argument(
        "--contacts",
        action="store_true",
        help="Resolve sender phone handles against local macOS Contacts.",
    )
    parser.add_argument(
        "--contacts-root",
        default=DEFAULT_CONTACTS_ROOT,
        help="Path to the macOS AddressBook folder used with --contacts.",
    )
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


def parse_name_map(values):
    name_map = {}
    for value in values:
        if "=" not in value:
            raise ValueError(f"--name must be HANDLE=NAME, got {value!r}")
        handle, name = value.split("=", 1)
        name_map[handle.strip()] = name.strip()
    return name_map


def parse_last4_name_map(values):
    name_map = {}
    for value in values:
        if "=" not in value:
            raise ValueError(f"--name-last4 must be LAST4=NAME, got {value!r}")
        last4, name = value.split("=", 1)
        last4 = re.sub(r"\D", "", last4)
        if len(last4) != 4:
            raise ValueError(f"--name-last4 key must have exactly 4 digits, got {value!r}")
        name_map[last4] = name.strip()
    return name_map


def normalize_phone_digits(value):
    digits = re.sub(r"\D", "", value or "")
    if len(digits) > 10 and digits.startswith("1"):
        return digits[-10:]
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def display_name_for_contact(row):
    pieces = [row["ZFIRSTNAME"], row["ZLASTNAME"]]
    full_name = " ".join(piece for piece in pieces if piece)
    return (
        full_name
        or row["ZNICKNAME"]
        or row["ZNAME"]
        or row["ZORGANIZATION"]
        or ""
    ).strip()


def contact_databases(contacts_root):
    root = os.path.expanduser(contacts_root)
    patterns = [
        os.path.join(root, "AddressBook-v22.abcddb"),
        os.path.join(root, "Sources", "*", "AddressBook-v22.abcddb"),
    ]
    paths = []
    for pattern in patterns:
        paths.extend(glob.glob(pattern))
    return sorted(set(paths))


def load_contact_name_map(handles, contacts_root):
    wanted = {
        normalize_phone_digits(handle): handle
        for handle in handles
        if normalize_phone_digits(handle)
    }
    if not wanted:
        return {}

    contact_names = {}
    query = """
        SELECT
          p.ZFULLNUMBER,
          p.ZLASTFOURDIGITS,
          r.ZFIRSTNAME,
          r.ZLASTNAME,
          r.ZNICKNAME,
          r.ZORGANIZATION,
          r.ZNAME
        FROM ZABCDPHONENUMBER p
        JOIN ZABCDRECORD r ON r.Z_PK = COALESCE(p.ZOWNER, p.Z22_OWNER)
    """

    for db_path in contact_databases(contacts_root):
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
            conn.row_factory = sqlite3.Row
            rows = conn.execute(query).fetchall()
        except sqlite3.Error:
            continue

        for row in rows:
            digits = normalize_phone_digits(row["ZFULLNUMBER"])
            if digits not in wanted:
                continue

            name = display_name_for_contact(row)
            if name:
                contact_names.setdefault(wanted[digits], name)

    return contact_names


def mask_handle(handle):
    if "@" in handle:
        name, domain = handle.split("@", 1)
        safe_name = name[:2] + "..." if len(name) > 2 else name + "..."
        return f"{safe_name}@{domain}"

    digits = re.sub(r"\D", "", handle)
    if len(digits) >= 4:
        return f"...{digits[-4:]}"

    return handle[:2] + "..." if len(handle) > 2 else handle


def chat_ids_for_args(conn, args):
    conn.row_factory = sqlite3.Row
    if args.chat_rowids:
        chat_ids = list(dict.fromkeys(args.chat_rowids))
        placeholders = ", ".join("?" for _ in chat_ids)
        rows = conn.execute(
            f"SELECT ROWID FROM chat WHERE ROWID IN ({placeholders})", chat_ids
        ).fetchall()
        found = {int(row["ROWID"]) for row in rows}
        missing = [chat_id for chat_id in chat_ids if chat_id not in found]
        if missing:
            raise ValueError(f"No chat matched row id(s): {', '.join(map(str, missing))}")
        return chat_ids

    row = conn.execute(
        "SELECT ROWID FROM chat WHERE guid = ?", (args.chat_guid,)
    ).fetchone()
    if not row:
        raise ValueError("No chat matched the provided row id or guid")

    return [int(row["ROWID"])]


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
            if "maptap.gg" in part.lower() or "final score" in part.lower():
                chunks.append(part)

    chunks.extend(
        f"{chunks[index]}\n{chunks[index + 1]}" for index in range(len(chunks) - 1)
    )
    chunks = [normalize_text(chunk) for chunk in chunks]

    if chunks:
        result_chunks = [
            chunk for chunk in chunks if MAPTAP_RE.search(chunk) and FINAL_SCORE_RE.search(chunk)
        ]
        if result_chunks:
            return max(result_chunks, key=len)

        final_chunks = [chunk for chunk in chunks if FINAL_SCORE_RE.search(chunk)]
        if final_chunks:
            return max(final_chunks, key=len)

        return max(chunks, key=len)

    return ""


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


def is_maptap_text(text):
    return bool(MAPTAP_RE.search(text) and FINAL_SCORE_RE.search(text))


def is_tapback_text(text):
    return bool(TAPBACK_RE.search(text))


def is_tapback_row(row):
    return int(row["associated_message_type"] or 0) in TAPBACK_TYPES


def load_messages(conn, chat_ids):
    conn.row_factory = sqlite3.Row
    placeholders = ", ".join("?" for _ in chat_ids)
    return conn.execute(
        f"""
        SELECT
          m.ROWID AS rowid,
          m.guid AS guid,
          m.date AS date,
          m.is_from_me AS is_from_me,
          m.associated_message_type AS associated_message_type,
          m.associated_message_guid AS associated_message_guid,
          m.text AS text,
          m.attributedBody AS attributed_body,
          h.id AS sender_handle
        FROM chat_message_join cmj
        JOIN message m ON m.ROWID = cmj.message_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
        WHERE cmj.chat_id IN ({placeholders})
        ORDER BY m.date ASC, m.ROWID ASC
        """,
        chat_ids,
    ).fetchall()


def ensure_parent(path):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)


def sender_for(row, name_map, contact_name_map, last4_name_map, me_name):
    if int(row["is_from_me"] or 0) == 1:
        return me_name

    handle = row["sender_handle"] or "Unknown"
    digits = re.sub(r"\D", "", handle)
    if handle in name_map:
        return name_map[handle]

    if handle in contact_name_map:
        return contact_name_map[handle]

    if len(digits) >= 4 and digits[-4:] in last4_name_map:
        return last4_name_map[digits[-4:]]

    return mask_handle(handle)


def build_exports(rows, name_map, contact_name_map, last4_name_map, me_name, include_all):
    messages = []
    scanned = 0
    skipped_empty = 0

    for row in rows:
        scanned += 1
        if not include_all and is_tapback_row(row):
            continue

        text = best_message_text(row["text"], row["attributed_body"])
        if not text:
            skipped_empty += 1
            continue

        matched = is_maptap_text(text)
        if not include_all and matched and is_tapback_text(text):
            continue

        if not include_all and not matched:
            continue

        sent_at = apple_datetime(row["date"])
        messages.append(
            {
                "rowid": row["rowid"],
                "guid": row["guid"],
                "sent_at": sent_at.isoformat() if sent_at else "",
                "sender": sender_for(
                    row,
                    name_map,
                    contact_name_map,
                    last4_name_map,
                    me_name,
                ),
                "sender_handle": row["sender_handle"] or "",
                "is_from_me": bool(row["is_from_me"]),
                "is_maptap": matched,
                "text": text,
            }
        )

    return messages, scanned, skipped_empty


def write_json(path, payload):
    ensure_parent(path)
    with open(path, "w", encoding="utf-8") as file:
        json.dump(payload, file, ensure_ascii=False, indent=2)
        file.write("\n")


def write_paste_text(path, messages):
    ensure_parent(path)
    with open(path, "w", encoding="utf-8") as file:
        for message in messages:
            file.write(f"{message['sender']}\n")
            file.write(message["text"].strip())
            file.write("\n\n")


def main():
    args = parse_args()

    try:
        name_map = parse_name_map(args.name)
        last4_name_map = parse_last4_name_map(args.name_last4)
        conn = connect(args.db)
        chat_ids = chat_ids_for_args(conn, args)
        rows = load_messages(conn, chat_ids)
        handles = {row["sender_handle"] for row in rows if row["sender_handle"]}
        contact_name_map = (
            load_contact_name_map(handles, args.contacts_root) if args.contacts else {}
        )
        messages, scanned, skipped_empty = build_exports(
            rows,
            name_map,
            contact_name_map,
            last4_name_map,
            args.me_name,
            args.include_all,
        )
        payload = {
            "exported_at": dt.datetime.now().astimezone().isoformat(),
            "source": {
                "database": os.path.expanduser(args.db),
                "chat_rowid": chat_ids[0] if len(chat_ids) == 1 else None,
                "chat_rowids": chat_ids,
                "messages_scanned": scanned,
                "empty_messages_skipped": skipped_empty,
                "include_all": args.include_all,
                "contacts_resolved": len(contact_name_map),
            },
            "messages": messages,
        }

        write_json(args.out_json, payload)
        write_paste_text(args.out_text, messages)

        print(
            f"Scanned {scanned} messages; exported {len(messages)} "
            f"{'messages' if args.include_all else 'MapTap messages'}."
        )
        print(f"Chat row ids: {', '.join(map(str, chat_ids))}")
        print(f"JSON: {args.out_json}")
        print(f"Text: {args.out_text}")
    except PermissionError as error:
        print(
            f"Permission denied reading Messages DB: {error}\n"
            "Grant Full Disk Access to Terminal/Codex, then try again.",
            file=sys.stderr,
        )
        sys.exit(1)
    except (sqlite3.OperationalError, ValueError) as error:
        print(
            f"Could not export Messages thread: {error}\n"
            "If this is a privacy error, grant Full Disk Access to Terminal/Codex.",
            file=sys.stderr,
        )
        sys.exit(1)
    except FileNotFoundError as error:
        print(f"Messages DB not found: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
