// Tokenize documents with the model's own tokenizer (SpoilerCore.lexicalTokens), so dictionary.txt
// lists exactly the terms the model can learn. Reads one JSON string per line on stdin and writes
// one JSON array of tokens per line on stdout.
const path = require("node:path");
const readline = require("node:readline");
const Core = require(path.join(__dirname, "..", "extension", "spoiler_core.js"));

const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim()) process.stdout.write(JSON.stringify(Core.lexicalTokens(JSON.parse(line))) + "\n");
});
