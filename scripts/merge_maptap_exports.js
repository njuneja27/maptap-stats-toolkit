const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_OUT_JSON = path.join(ROOT, "data", "maptap-messages.json");
const DEFAULT_OUT_TEXT = path.join(ROOT, "data", "maptap-paste.txt");

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputs = args.inputs.length
    ? args.inputs
    : [
        path.join(ROOT, "data", "maptap-main-messages.json"),
        path.join(ROOT, "data", "maptap-alex-brodeur-messages.json"),
      ];

  const payloads = inputs.map((input) => readPayload(input));
  const merged = mergePayloads(payloads);

  writeJson(args.outJson, merged.payload);
  writePasteText(args.outText, merged.payload.messages);

  console.log(
    `Merged ${merged.totalInputMessages} input messages into ${merged.payload.messages.length} unique MapTap messages.`
  );
  console.log(`Skipped ${merged.duplicatesSkipped} duplicate message results.`);
  console.log(`JSON: ${args.outJson}`);
  console.log(`Text: ${args.outText}`);
}

function parseArgs(argv) {
  const args = {
    inputs: [],
    outJson: DEFAULT_OUT_JSON,
    outText: DEFAULT_OUT_TEXT,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--out-json") {
      args.outJson = path.resolve(argv[++index]);
    } else if (arg === "--out-text") {
      args.outText = path.resolve(argv[++index]);
    } else {
      args.inputs.push(path.resolve(arg));
    }
  }

  return args;
}

function readPayload(inputPath) {
  return {
    inputPath,
    payload: JSON.parse(fs.readFileSync(inputPath, "utf8")),
  };
}

function mergePayloads(payloads) {
  const seen = new Set();
  const messages = [];
  let totalInputMessages = 0;
  let duplicatesSkipped = 0;

  payloads.forEach(({ inputPath, payload }) => {
    const sourceName = path.basename(inputPath);
    const sourceChatRowId = payload.source && payload.source.chat_rowid;
    const payloadMessages = Array.isArray(payload.messages) ? payload.messages : [];
    totalInputMessages += payloadMessages.length;

    payloadMessages.forEach((message) => {
      const key = messageKey(message);
      if (seen.has(key)) {
        duplicatesSkipped += 1;
        return;
      }

      seen.add(key);
      messages.push({
        ...message,
        source_export: sourceName,
        source_chat_rowid: sourceChatRowId || "",
      });
    });
  });

  messages.sort(compareMessages);

  return {
    totalInputMessages,
    duplicatesSkipped,
    payload: {
      exported_at: new Date().toISOString(),
      source: {
        exports: payloads.map(({ inputPath, payload }) => ({
          file: path.basename(inputPath),
          chat_rowid: payload.source && payload.source.chat_rowid,
          messages: Array.isArray(payload.messages) ? payload.messages.length : 0,
          contacts_resolved: payload.source && payload.source.contacts_resolved,
        })),
        total_input_messages: totalInputMessages,
        duplicates_skipped: duplicatesSkipped,
      },
      messages,
    },
  };
}

function messageKey(message) {
  const text = normalizeText(message.text);
  const dateLabel = resultDateLabel(text);
  const finalScore = finalScoreText(text);
  return [message.sender || "", dateLabel, finalScore].join("|");
}

function resultDateLabel(text) {
  const match = /maptap\.gg\s+([A-Z][a-z]+\s+\d{1,2})/i.exec(text);
  return match ? titleCaseDate(match[1]) : "";
}

function finalScoreText(text) {
  const match = /Final\s+score:\s*(\d+)/i.exec(text);
  return match ? match[1] : "";
}

function normalizeText(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim();
}

function titleCaseDate(value) {
  const [month, day] = String(value).split(/\s+/);
  return `${month.slice(0, 1).toUpperCase()}${month.slice(1).toLowerCase()} ${Number(day)}`;
}

function compareMessages(a, b) {
  const sentAtDiff = String(a.sent_at || "").localeCompare(String(b.sent_at || ""));
  if (sentAtDiff) return sentAtDiff;
  return Number(a.rowid || 0) - Number(b.rowid || 0);
}

function writeJson(outputPath, payload) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
}

function writePasteText(outputPath, messages) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const text = messages
    .map((message) => `${message.sender}\n${String(message.text || "").trim()}`)
    .join("\n\n");
  fs.writeFileSync(outputPath, `${text}\n`);
}

main();
