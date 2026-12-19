// Validate the frozen comment snapshot against the labels before scoring.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");

module.exports = function friendsRows() {
  const comments = require("../../data/v4/friends.json");
  const rows = [];
  const lines = fs.readFileSync(path.join(__dirname, "friends.csv"), "utf8").trim().split(/\r?\n/);
  for (const line of lines.slice(1)) {
    const [thread, id, digest, kind] = line.split(",");
    const body = comments[thread]?.[id];
    if (!body || crypto.createHash("sha256").update(body).digest("hex") !== digest) {
      throw Error("Missing or changed Friends example " + id);
    }
    if (kind === "unclear") continue;
    if (!["safe", "implicit", "explicit"].includes(kind)) throw Error("Unknown label for " + id);
    const text = body.replace(/!\[gif\]\(giphy[^)]*\)/gi, "").replace(/[*_~^`]+/g, "").replace(/\s+/g, " ").trim();
    rows.push({ kind, id, text, show: "friends", episode: 24, label: Number(kind !== "safe") });
  }
  return rows;
};
