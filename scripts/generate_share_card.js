const fs = require("node:fs");
const path = require("node:path");
const { buildStats, parseAny } = require("../src/maptap");

const ROOT = path.resolve(__dirname, "..");
const DATA_PATH = path.join(ROOT, "data", "maptap-messages.json");
const SVG_PATH = path.join(ROOT, "artifacts", "maptap-share-card.svg");
const HTML_PATH = path.join(ROOT, "artifacts", "maptap-share-card.html");
const WIDTH = 1080;
const HEIGHT = 1080;
const COLORS = {
  bg: "#f5f4f0",
  ink: "#26231f",
  muted: "#6f6a61",
  surface: "#ffffff",
  surfaceAlt: "#efede6",
  border: "#d8d3c8",
  primary: "#2f6f4e",
  accent: "#a64935",
  gold: "#b8842f",
};

function main() {
  const rawJson = fs.readFileSync(DATA_PATH, "utf8");
  const exported = JSON.parse(rawJson);
  const stats = buildStats(parseAny(rawJson));
  const mainChatWinsByPlayer = buildMainChatWinsByPlayer(exported);
  const allPlayersWithMainWins = withMainChatWins(stats.players, mainChatWinsByPlayer);
  const qualifiedPlayers = allPlayersWithMainWins.filter((player) =>
    Number.isFinite(player.lastSevenAverage)
  );
  const updatedAt = exported.exported_at
    ? new Date(exported.exported_at)
    : new Date();
  const svg = renderSvg(stats, updatedAt, qualifiedPlayers, allPlayersWithMainWins);

  fs.mkdirSync(path.dirname(SVG_PATH), { recursive: true });
  fs.writeFileSync(SVG_PATH, svg);
  fs.writeFileSync(HTML_PATH, renderHtml(svg));
  console.log(`Wrote ${SVG_PATH}`);
  console.log(`Wrote ${HTML_PATH}`);
}

function renderSvg(stats, updatedAt, qualifiedPlayers, allPlayersWithMainWins) {
  const latestDay = stats.days[stats.days.length - 1];
  const layout = shareCardLayout(qualifiedPlayers.length);
  const dateLabel = updatedAt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="${COLORS.bg}"/>
  <text x="56" y="76" ${font(56, 850)} fill="${COLORS.ink}">MapTap Leaderboard</text>
  <text x="58" y="116" ${font(25, 700)} fill="${COLORS.muted}">${stats.totalResults} results · ${stats.days.length} days · updated ${escapeXml(dateLabel)}</text>
  ${summaryCards(stats, latestDay, allPlayersWithMainWins)}
  ${leaderboard(qualifiedPlayers, layout)}
  ${aggregateAverageChart(stats.days, layout)}
</svg>`;
}

function summaryCards(stats, latestDay, players) {
  const winsLeader =
    [...players].sort(
      (a, b) => b.wins - a.wins || b.averageScore - a.averageScore
    )[0] || null;
  const cards = [
    ["Average", formatNumber(stats.averageScore)],
    ["Best", String(stats.bestScore)],
    ["Wins", winsLeader ? `${winsLeader.player} (${winsLeader.wins})` : "—"],
    [
      latestDay ? latestDay.dateLabel : "Latest",
      latestDay && latestDay.winner
        ? `${shortName(latestDay.winner.player)}, ${latestDay.winner.finalScore}`
        : "—",
    ],
  ];

  return `<g>
    ${cards
      .map(([label, value], index) => {
        const x = 56 + index * 244;
        return `<rect x="${x}" y="154" width="220" height="102" rx="14" fill="${COLORS.surface}" stroke="${COLORS.border}"/>
        <text x="${x + 22}" y="192" ${font(22, 750)} fill="${COLORS.muted}">${escapeXml(label)}</text>
        ${fitText(value, x + 22, 232, 176, 28, 850, COLORS.ink)}`;
      })
      .join("")}
  </g>`;
}

function shareCardLayout(playerCount) {
  if (playerCount <= 7) {
    return {
      chartY: 790,
      chartHeight: 234,
      standings: {
        headerY: 318,
        rowStart: 364,
        rowHeight: 58,
        rowBoxHeight: 48,
        rowBoxYOffset: 38,
        rowTextYOffset: -6,
        rankSize: 25,
        nameSize: 25,
        avgSize: 25,
        statSize: 23,
        radius: 11,
      },
    };
  }

  if (playerCount <= 9) {
    return {
      chartY: 844,
      chartHeight: 180,
      standings: {
        headerY: 318,
        rowStart: 364,
        rowHeight: 58,
        rowBoxHeight: 48,
        rowBoxYOffset: 38,
        rowTextYOffset: -6,
        rankSize: 25,
        nameSize: 25,
        avgSize: 25,
        statSize: 23,
        radius: 11,
      },
    };
  }

  const chartY = 814;
  const rowStart = 356;
  const rowHeight = Math.max(
    36,
    Math.min(42, Math.floor((chartY - rowStart - 18) / playerCount))
  );
  const rowBoxHeight = Math.max(30, rowHeight - 6);

  return {
    chartY,
    chartHeight: 210,
    standings: {
      headerY: 318,
      rowStart,
      rowHeight,
      rowBoxHeight,
      rowBoxYOffset: rowBoxHeight - 7,
      rowTextYOffset: -3,
      rankSize: 21,
      nameSize: 21,
      avgSize: 21,
      statSize: 20,
      radius: 9,
    },
  };
}

function leaderboard(players, layout) {
  const {
    headerY,
    rowStart,
    rowHeight,
    rowBoxHeight,
    rowBoxYOffset,
    rowTextYOffset,
    rankSize,
    nameSize,
    avgSize,
    statSize,
    radius,
  } = layout.standings;

  return `<g>
    <text x="56" y="${headerY}" ${font(38, 850)} fill="${COLORS.ink}">Qualified Standings</text>
    <text x="512" y="${headerY}" ${font(21, 850)} fill="${COLORS.muted}" text-anchor="end">7D</text>
    <text x="620" y="${headerY}" ${font(21, 850)} fill="${COLORS.muted}" text-anchor="end">AVG</text>
    <text x="718" y="${headerY}" ${font(21, 850)} fill="${COLORS.muted}" text-anchor="end">GMS</text>
    <text x="836" y="${headerY}" ${font(21, 850)} fill="${COLORS.muted}" text-anchor="end">BEST</text>
    <text x="982" y="${headerY}" ${font(21, 850)} fill="${COLORS.muted}" text-anchor="end">WINS</text>
    ${players
      .map((player, index) => {
        const y = rowStart + index * rowHeight;
        const textY = y + rowTextYOffset;
        const rank = index + 1;
        const fill = index % 2 === 0 ? COLORS.surface : COLORS.surfaceAlt;
        return `<rect x="56" y="${y - rowBoxYOffset}" width="968" height="${rowBoxHeight}" rx="${radius}" fill="${fill}" stroke="${COLORS.border}"/>
        <text x="86" y="${textY}" ${font(rankSize, 850)} fill="${rank <= 3 ? COLORS.gold : COLORS.muted}">#${rank}</text>
        <text x="162" y="${textY}" ${font(nameSize, 850)} fill="${COLORS.ink}">${escapeXml(player.player)}</text>
        <text x="512" y="${textY}" ${font(avgSize, 850)} fill="${COLORS.primary}" text-anchor="end">${formatOptionalNumber(player.lastSevenAverage)}</text>
        <text x="620" y="${textY}" ${font(statSize, 780)} fill="${COLORS.ink}" text-anchor="end">${formatNumber(player.averageScore)}</text>
        <text x="718" y="${textY}" ${font(statSize, 780)} fill="${COLORS.muted}" text-anchor="end">${player.games}</text>
        <text x="836" y="${textY}" ${font(statSize, 780)} fill="${COLORS.muted}" text-anchor="end">${player.bestScore}</text>
        <text x="982" y="${textY}" ${font(statSize, 850)} fill="${COLORS.primary}" text-anchor="end">${player.wins}</text>`;
      })
      .join("")}
  </g>`;
}

function buildMainChatWinsByPlayer(exported) {
  const messages = mainChatMessages(exported);
  const mainChatStats = buildStats(parseAny(JSON.stringify({ messages })));
  return new Map(mainChatStats.players.map((player) => [player.player, player.wins]));
}

function mainChatMessages(exported) {
  if (!exported || !Array.isArray(exported.messages)) return [];

  const source = exported.source || {};
  if (source.chat_rowid || (Array.isArray(source.chat_rowids) && source.chat_rowids.length)) {
    return exported.messages;
  }

  return exported.messages.filter(
    (message) => message.source_export === "maptap-main-messages.json"
  );
}

function withMainChatWins(players, winsByPlayer) {
  return players.map((player) => ({
    ...player,
    wins: winsByPlayer.get(player.player) || 0,
  }));
}

function aggregateAverageChart(days, layout) {
  if (!days.length) return "";

  const chart = buildAggregateAverageChart(days);
  const first = chart.points[0];
  const latest = chart.points[chart.points.length - 1];
  const middle = chart.points[Math.floor((chart.points.length - 1) / 2)];
  const chartY = layout.chartY;
  const chartHeight = layout.chartHeight;
  const plot = {
    x: 86,
    y: chartY + 80,
    width: 908,
    height: chartHeight - 108,
  };
  const rawPath = pathFromSeries(chart.points, (point) => point.averageScore, chart.domain, plot);
  const smoothPath = pathFromSeries(
    chart.points,
    (point) => point.smoothedAverage,
    chart.domain,
    plot
  );
  const latestPoint = pointForValue(
    chart.points.length - 1,
    latest.smoothedAverage,
    chart.points.length,
    chart.domain,
    plot
  );

  return `<g>
    <rect x="56" y="${chartY}" width="968" height="${chartHeight}" rx="14" fill="${COLORS.surface}" stroke="${COLORS.border}"/>
    <text x="86" y="${chartY + 40}" ${font(31, 850)} fill="${COLORS.ink}">Group Average Over Time</text>
    <text x="86" y="${chartY + 70}" ${font(20, 720)} fill="${COLORS.muted}">${chart.points.length} days · daily avg + 5-day smooth · latest ${formatNumber(latest.averageScore)} · ${formatSigned(latest.averageScore - first.averageScore)} since ${escapeXml(first.dateLabel)}</text>
    ${gridLine(plot.y, plot)}
    ${gridLine(plot.y + plot.height / 2, plot)}
    ${gridLine(plot.y + plot.height, plot)}
    <text x="${plot.x + plot.width}" y="${plot.y + 16}" ${font(16, 720)} fill="${COLORS.muted}" text-anchor="end">${formatNumber(chart.domain.max)}</text>
    <text x="${plot.x + plot.width}" y="${plot.y + plot.height - 6}" ${font(16, 720)} fill="${COLORS.muted}" text-anchor="end">${formatNumber(chart.domain.min)}</text>
    <path d="${rawPath}" fill="none" stroke="${COLORS.border}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${smoothPath}" fill="none" stroke="${COLORS.primary}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${latestPoint.x}" cy="${latestPoint.y}" r="5" fill="${COLORS.primary}"/>
    <text x="${plot.x}" y="${chartY + chartHeight - 8}" ${font(17, 720)} fill="${COLORS.muted}">${escapeXml(first.dateLabel)}</text>
    <text x="${plot.x + plot.width / 2}" y="${chartY + chartHeight - 8}" ${font(17, 720)} fill="${COLORS.muted}" text-anchor="middle">${escapeXml(middle.dateLabel)}</text>
    <text x="${plot.x + plot.width}" y="${chartY + chartHeight - 8}" ${font(17, 720)} fill="${COLORS.muted}" text-anchor="end">${escapeXml(latest.dateLabel)}</text>
  </g>`;
}

function buildAggregateAverageChart(days) {
  const windowSize = days.length >= 20 ? 5 : 3;
  const dailyAverages = days.map((day) => day.averageScore);
  const smoothedAverages = rollingAverage(dailyAverages, windowSize);
  const values = dailyAverages.concat(smoothedAverages);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const domain = {
    min: Math.max(0, Math.floor((min - 15) / 25) * 25),
    max: Math.ceil((max + 15) / 25) * 25,
  };

  return {
    domain,
    points: days.map((day, index) => ({
      dateLabel: day.dateLabel,
      averageScore: day.averageScore,
      smoothedAverage: smoothedAverages[index],
    })),
  };
}

function pathFromSeries(points, valueForPoint, domain, plot) {
  return points
    .map((point, index) => {
      const { x, y } = pointForValue(index, valueForPoint(point), points.length, domain, plot);
      return `${index === 0 ? "M" : "L"} ${round(x)} ${round(y)}`;
    })
    .join(" ");
}

function pointForValue(index, value, count, domain, plot) {
  const x =
    count > 1
      ? plot.x + (index / (count - 1)) * plot.width
      : plot.x + plot.width / 2;
  const y =
    plot.y +
    ((domain.max - value) / Math.max(1, domain.max - domain.min)) * plot.height;

  return { x, y };
}

function gridLine(y, plot) {
  return `<line x1="${plot.x}" y1="${round(y)}" x2="${plot.x + plot.width}" y2="${round(y)}" stroke="${COLORS.border}" stroke-width="1"/>`;
}

function rollingAverage(values, windowSize) {
  return values.map((_value, index) => {
    const start = Math.max(0, index - windowSize + 1);
    const window = values.slice(start, index + 1);
    return window.reduce((sum, value) => sum + value, 0) / window.length;
  });
}

function round(value) {
  return Number(value.toFixed(1));
}

function renderHtml(svg) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=${WIDTH}, initial-scale=1" />
    <title>MapTap Share Card</title>
    <style>
      html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: ${COLORS.bg}; }
      svg { display: block; width: ${WIDTH}px; height: ${HEIGHT}px; }
    </style>
  </head>
  <body>${svg}</body>
</html>
`;
}

function fitText(text, x, y, maxWidth, size, weight, color) {
  const safeText = String(text);
  const roughWidth = safeText.length * size * 0.53;
  const finalSize =
    roughWidth > maxWidth ? Math.max(18, Math.floor(size * (maxWidth / roughWidth))) : size;
  return `<text x="${x}" y="${y}" ${font(finalSize, weight)} fill="${color}">${escapeXml(safeText)}</text>`;
}

function shortName(name) {
  const parts = String(name).split(" ");
  return parts.length > 1 ? `${parts[0]} ${parts[1].slice(0, 1)}.` : name;
}

function formatNumber(value) {
  return Number(value).toFixed(1).replace(/\.0$/, "");
}

function formatOptionalNumber(value) {
  return Number.isFinite(value) ? formatNumber(value) : "—";
}

function formatSigned(value) {
  return `${value >= 0 ? "+" : "-"}${formatNumber(Math.abs(value))}`;
}

function font(size, weight) {
  return `font-family="-apple-system, BlinkMacSystemFont, Helvetica Neue, Arial, sans-serif" font-size="${size}" font-weight="${weight}"`;
}

function escapeXml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

main();
