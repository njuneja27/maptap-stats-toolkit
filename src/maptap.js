(function attachMapTapStats(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MapTapStats = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createApi() {
  const MONTHS =
    "January February March April May June July August September October November December".split(
      " "
    );
  const MONTH_PATTERN = MONTHS.join("|");
  const RESULT_START_PATTERN = new RegExp(
    String.raw`(?:https?:\/\/)?(?:www\.)?maptap\.gg\s+(${MONTH_PATTERN})\s+(\d{1,2})`,
    "giu"
  );
  const FINAL_SCORE_PATTERN = /Final\s+score:\s*(\d+)/iu;
  const FINAL_SCORE_GLOBAL_PATTERN = /Final\s+score:\s*\d+/giu;
  const SCORE_TOKEN_PATTERN = /(\d{1,3})\s*([^\d\s]+)/gu;
  const PERSON_HINT_PATTERN =
    /^(?:from\s+)?([A-Z][A-Za-z .'-]{1,40}?)(?:\s*[:\-]|$)/;
  const TAPBACK_PREFIX_PATTERN =
    /^\s*\+?[\W_]*[A-Za-z]*(?:Liked|Loved|Disliked|Laughed at|Emphasized|Questioned|Reacted)\b[^\n]*["'“”]$/iu;
  const TAPBACK_MESSAGE_PATTERN =
    /^\s*\+?[\W_]*[A-Za-z]*(?:Liked|Loved|Disliked|Laughed at|Emphasized|Questioned|Reacted)\b[^\n]*["'“”]/iu;

  function normalizeInput(input) {
    return String(input || "")
      .replace(/\r\n?/g, "\n")
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .trim();
  }

  function findResultStarts(text) {
    const starts = [];
    RESULT_START_PATTERN.lastIndex = 0;

    let match = RESULT_START_PATTERN.exec(text);
    while (match) {
      if (!isTapbackQuote(text, match.index)) {
        starts.push({
          index: match.index,
          end: RESULT_START_PATTERN.lastIndex,
          month: titleCase(match[1]),
          day: Number(match[2]),
          header: match[0],
        });
      }
      match = RESULT_START_PATTERN.exec(text);
    }

    return starts;
  }

  function parseAny(input, options) {
    const rawText = String(input || "").trim();
    const exportedMessages = readExportedMessages(rawText);
    if (exportedMessages) return parseMessages(exportedMessages, options);
    const text = normalizeInput(rawText);
    return parseChat(text, options);
  }

  function parseExportedMessages(messages, options) {
    return parseMessages(messages, options);
  }

  function parseMessages(messages, options) {
    if (!Array.isArray(messages)) return [];

    return messages.flatMap((message) => {
      const text = normalizeInput(message && message.text);
      if (!text || isTapbackMessage(text)) return [];

      return parseChat(text, {
        ...options,
        player: message.sender || (options && options.player) || "",
      }).map((result) => ({
        ...result,
        messageRowId: message.rowid || "",
        messageGuid: message.guid || "",
        sentAt: message.sent_at || "",
        senderHandle: message.sender_handle || "",
        isFromMe: Boolean(message.is_from_me),
      }));
    });
  }

  function parseExportedMessagesFromObject(value) {
    if (Array.isArray(value)) return value;
    if (value && Array.isArray(value.messages)) return value.messages;
    return null;
  }

  function readExportedMessages(text) {
    if (!/^\s*[\[{]/.test(text)) return null;

    try {
      return parseExportedMessagesFromObject(JSON.parse(text));
    } catch (error) {
      return null;
    }
  }

  function parseChat(input, options) {
    const text = normalizeInput(input);
    const starts = findResultStarts(text);

    return starts
      .map((start, index) => {
        const nextStart = starts[index + 1] ? starts[index + 1].index : text.length;
        const nextPlayer = starts[index + 1]
          ? inferPlayer(text.slice(0, nextStart), options)
          : "";
        const rawPrefix = text.slice(0, start.index);
        const rawBlock = text.slice(start.index, nextStart).trim();
        const result = parseBlock(rawBlock, start, rawPrefix, options);
        if (result && nextPlayer) {
          result.comment = stripTrailingLine(result.comment, nextPlayer);
        }
        return result;
      })
      .filter(Boolean);
  }

  function parseBlock(rawBlock, start, rawPrefix, options) {
    const finalMatch = FINAL_SCORE_PATTERN.exec(rawBlock);
    if (!finalMatch) return null;

    const player = inferPlayer(rawPrefix, options);
    const finalScore = Number(finalMatch[1]);
    const beforeFinal = rawBlock.slice(start.header.length, finalMatch.index);
    const afterFinal = rawBlock.slice(finalMatch.index + finalMatch[0].length).trim();
    const rounds = parseRoundScores(beforeFinal);

    return {
      id: `${start.month}-${start.day}-${player || "unknown"}-${finalScore}`,
      player,
      month: start.month,
      day: start.day,
      dateLabel: `${start.month} ${start.day}`,
      finalScore,
      rounds,
      comment: cleanComment(afterFinal),
      raw: rawBlock,
    };
  }

  function isTapbackQuote(text, matchIndex) {
    const lineStart = text.lastIndexOf("\n", matchIndex) + 1;
    const prefix = text.slice(lineStart, matchIndex);
    return TAPBACK_PREFIX_PATTERN.test(prefix.trim());
  }

  function isTapbackMessage(text) {
    return TAPBACK_MESSAGE_PATTERN.test(text);
  }

  function parseRoundScores(text) {
    const rounds = [];
    SCORE_TOKEN_PATTERN.lastIndex = 0;

    let match = SCORE_TOKEN_PATTERN.exec(text);
    while (match) {
      const score = Number(match[1]);
      if (score <= 100) {
        rounds.push({
          score,
          marker: match[2].trim(),
        });
      }
      match = SCORE_TOKEN_PATTERN.exec(text);
    }

    return rounds;
  }

  function inferPlayer(rawPrefix, options) {
    if (options && options.player) return String(options.player).trim();

    const prefix = scopePrefixForPlayer(rawPrefix)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-4);

    for (let index = prefix.length - 1; index >= 0; index -= 1) {
      const line = prefix[index];
      if (line.includes("maptap.gg")) continue;
      if (FINAL_SCORE_PATTERN.test(line)) continue;
      if (/\d/.test(line)) continue;
      if (/^\d{1,2}:\d{2}/.test(line)) continue;
      if (/^(today|yesterday)$/iu.test(line)) continue;

      const hint = PERSON_HINT_PATTERN.exec(line);
      if (hint) return hint[1].trim();
    }

    return "";
  }

  function scopePrefixForPlayer(rawPrefix) {
    const matches = [...String(rawPrefix || "").matchAll(FINAL_SCORE_GLOBAL_PATTERN)];
    if (!matches.length) return rawPrefix;

    const lastMatch = matches[matches.length - 1];
    return rawPrefix.slice(lastMatch.index + lastMatch[0].length);
  }

  function cleanComment(text) {
    const cleaned = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n")
      .replace(/^["',\s]+|["',\s]+$/g, "");

    return /^[,"']+$/.test(cleaned) ? "" : cleaned;
  }

  function stripTrailingLine(text, lineToStrip) {
    const lines = String(text || "").split("\n");
    if (lines[lines.length - 1] === lineToStrip) {
      lines.pop();
    }
    return lines.join("\n").trim();
  }

  function buildStats(results) {
    const sortedResults = [...results].sort(compareResults);
    const byPlayer = new Map();
    const byDate = new Map();

    sortedResults.forEach((result) => {
      const player = result.player || "Unknown";
      if (!byPlayer.has(player)) byPlayer.set(player, []);
      byPlayer.get(player).push(result);

      if (!byDate.has(result.dateLabel)) byDate.set(result.dateLabel, []);
      byDate.get(result.dateLabel).push(result);
    });

    const days = [...byDate.entries()]
      .map(([dateLabel, dayResults]) => summarizeDay(dateLabel, dayResults))
      .sort(compareDays);
    const latestSevenDateLabels = days.slice(-7).map((day) => day.dateLabel);

    const players = [...byPlayer.entries()]
      .map(([player, playerResults]) =>
        summarizePlayer(player, playerResults, byDate, latestSevenDateLabels)
      )
      .sort(comparePlayerSummaries);

    return {
      totalResults: sortedResults.length,
      averageScore: average(sortedResults.map((result) => result.finalScore)),
      bestScore: sortedResults.length
        ? Math.max(...sortedResults.map((result) => result.finalScore))
        : 0,
      players,
      days,
      trends: buildTrends(sortedResults),
      results: sortedResults,
    };
  }

  function buildTrends(results, options) {
    const minGames = (options && options.minGames) || 40;
    const windowSize = (options && options.windowSize) || 10;
    const byPlayer = new Map();

    results.forEach((result) => {
      const player = result.player || "Unknown";
      if (!byPlayer.has(player)) byPlayer.set(player, []);
      byPlayer.get(player).push(result);
    });

    return [...byPlayer.entries()]
      .filter(([, playerResults]) => playerResults.length >= minGames)
      .map(([player, playerResults]) => summarizeTrend(player, playerResults, windowSize))
      .sort(
        (a, b) =>
          b.latestWindowAverage - a.latestWindowAverage ||
          b.overallAverage - a.overallAverage
      );
  }

  function summarizeTrend(player, results, windowSize) {
    const sorted = [...results].sort(compareChronologicalResults);
    const scores = sorted.map((result) => result.finalScore);
    const midpoint = Math.floor(scores.length / 2);
    const firstWindow = scores.slice(0, windowSize);
    const latestWindow = scores.slice(-windowSize);
    const firstHalf = scores.slice(0, midpoint);
    const secondHalf = scores.slice(midpoint);
    const overallAverage = average(scores);
    const latestWindowAverage = average(latestWindow);

    return {
      player,
      games: scores.length,
      overallAverage,
      firstWindowAverage: average(firstWindow),
      latestWindowAverage,
      windowDelta: latestWindowAverage - average(firstWindow),
      firstHalfAverage: average(firstHalf),
      secondHalfAverage: average(secondHalf),
      halfDelta: average(secondHalf) - average(firstHalf),
      slopePer10Games: linearSlope(scores) * 10,
      recentVsOverall: latestWindowAverage - overallAverage,
      bestScore: Math.max(...scores),
      worstScore: Math.min(...scores),
      latestDateLabel: sorted[sorted.length - 1].dateLabel,
      rollingScores: rollingAverage(scores, 5),
    };
  }

  function summarizePlayer(player, results, byDate, latestSevenDateLabels) {
    const sorted = [...results].sort(compareChronologicalResults);
    const placements = sorted.map((result) => placementForResult(result, byDate));
    const wins = placements.filter((place) => place === 1).length;
    const scores = sorted.map((result) => result.finalScore);

    return {
      player,
      games: sorted.length,
      averageScore: average(scores),
      lastSevenAverage: lastSevenCalendarAverage(sorted, latestSevenDateLabels),
      bestScore: Math.max(...scores),
      wins,
      averagePlace: average(placements),
      latestScore: sorted[sorted.length - 1].finalScore,
    };
  }

  function summarizeDay(dateLabel, results) {
    const ordered = [...results].sort((a, b) => b.finalScore - a.finalScore);
    const scores = ordered.map((result) => result.finalScore);

    return {
      dateLabel,
      games: ordered.length,
      winner: ordered[0] || null,
      averageScore: average(scores),
      spread: Math.max(...scores) - Math.min(...scores),
      results: ordered.map((result, index) => ({
        ...result,
        place: index + 1,
      })),
    };
  }

  function placementForResult(result, byDate) {
    const dayResults = byDate.get(result.dateLabel) || [];
    const orderedScores = [...new Set(dayResults.map((day) => day.finalScore))].sort(
      (a, b) => b - a
    );
    return orderedScores.indexOf(result.finalScore) + 1;
  }

  function compareResults(a, b) {
    const monthDiff = MONTHS.indexOf(a.month) - MONTHS.indexOf(b.month);
    if (monthDiff !== 0) return monthDiff;
    return a.day - b.day || b.finalScore - a.finalScore;
  }

  function compareChronologicalResults(a, b) {
    if (a.sentAt && b.sentAt && a.sentAt !== b.sentAt) {
      return a.sentAt.localeCompare(b.sentAt);
    }
    return compareResults(a, b);
  }

  function compareDays(a, b) {
    const [aMonth, aDay] = a.dateLabel.split(" ");
    const [bMonth, bDay] = b.dateLabel.split(" ");
    return MONTHS.indexOf(aMonth) - MONTHS.indexOf(bMonth) || Number(aDay) - Number(bDay);
  }

  function comparePlayerSummaries(a, b) {
    const aHasLastSeven = Number.isFinite(a.lastSevenAverage);
    const bHasLastSeven = Number.isFinite(b.lastSevenAverage);

    if (aHasLastSeven && bHasLastSeven && a.lastSevenAverage !== b.lastSevenAverage) {
      return b.lastSevenAverage - a.lastSevenAverage;
    }

    if (aHasLastSeven !== bHasLastSeven) {
      return aHasLastSeven ? -1 : 1;
    }

    return b.averageScore - a.averageScore || b.games - a.games;
  }

  function lastSevenCalendarAverage(results, latestSevenDateLabels) {
    if (!latestSevenDateLabels || latestSevenDateLabels.length < 7) return null;

    const scoresByDate = new Map();
    results.forEach((result) => {
      if (!scoresByDate.has(result.dateLabel)) scoresByDate.set(result.dateLabel, []);
      scoresByDate.get(result.dateLabel).push(result.finalScore);
    });

    const dailyScores = latestSevenDateLabels.map((dateLabel) => {
      const scores = scoresByDate.get(dateLabel);
      return scores && scores.length ? average(scores) : null;
    });

    return dailyScores.every((score) => score !== null) ? average(dailyScores) : null;
  }

  function average(values) {
    if (!values.length) return 0;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }

  function rollingAverage(values, windowSize) {
    return values.map((_, index) => {
      const start = Math.max(0, index - windowSize + 1);
      return average(values.slice(start, index + 1));
    });
  }

  function linearSlope(values) {
    if (values.length < 2) return 0;

    const xAverage = average(values.map((_, index) => index + 1));
    const yAverage = average(values);
    const numerator = values.reduce(
      (sum, value, index) => sum + (index + 1 - xAverage) * (value - yAverage),
      0
    );
    const denominator = values.reduce(
      (sum, _value, index) => sum + (index + 1 - xAverage) ** 2,
      0
    );

    return denominator ? numerator / denominator : 0;
  }

  function titleCase(value) {
    return value.slice(0, 1).toUpperCase() + value.slice(1).toLowerCase();
  }

  return {
    parseAny,
    parseChat,
    parseExportedMessages,
    parseMessages,
    buildTrends,
    buildStats,
  };
});
