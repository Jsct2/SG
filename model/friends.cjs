// Read the Friends test set from data/shows/friends and check it against the labelled snapshot
// (sources/friends_labels.csv: thread, comment id, SHA-256 of the body, label) before scoring.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const folder = path.join(root, "data", "shows", "friends");
const lines = file => fs.readFileSync(file, "utf8").trim().split(/\r?\n/);

module.exports = function friendsRows() {
  const labels = new Map(lines(path.join(root, "sources", "friends_labels.csv")).slice(1).map(line => {
    const [thread, id, digest, kind] = line.split(",");
    return [thread + "/" + id, { digest, kind }];
  }));
  const rows = [];
  for (const line of lines(path.join(folder, "testing_index.txt")).slice(1)) {
    const [doc, thread, id] = line.split("\t");
    const body = fs.readFileSync(path.join(folder, "testing_dataset", doc + ".txt"), "utf8");
    const label = labels.get(thread + "/" + id);
    if (!label || crypto.createHash("sha256").update(body).digest("hex") !== label.digest) {
      throw Error("Missing or changed Friends example " + id);
    }
    const { kind } = label;
    if (kind === "unclear") continue;
    if (!["safe", "implicit", "explicit"].includes(kind)) throw Error("Unknown label for " + id);
    const text = body.replace(/!\[gif\]\(giphy[^)]*\)/gi, "").replace(/[*_~^`]+/g, "").replace(/\s+/g, " ").trim();
    rows.push({ kind, id, text, show: "friends", episode: 24, label: Number(kind !== "safe") });
  }
  return rows;
};
