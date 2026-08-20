const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { buildStats, parseAny, parseMessages } = require("../src/maptap");

test("parses the synthetic sample dataset", () => {
  const input = fs.readFileSync("data/maptap-messages.json", "utf8");
  const stats = buildStats(parseAny(input));

  assert.equal(stats.totalResults, 21);
  assert.equal(stats.days.length, 7);
  assert.equal(stats.players.length, 3);
  assert.equal(stats.players.filter((player) => Number.isFinite(player.lastSevenAverage)).length, 3);
});

test("ignores reaction quotes while preserving valid results", () => {
  const results = parseMessages([
    {
      sender: "Player One",
      text: `+bReacted to “www.maptap.gg January 7
99a 99b 99c 99d 99e
Final score: 995”`,
    },
    {
      sender: "Player Two",
      text: `www.maptap.gg January 7
90a 90b 90c 90d 90e
Final score: 900`,
    },
  ]);

  assert.equal(results.length, 1);
  assert.equal(results[0].player, "Player Two");
});
