const { defineConfig } = require("playwright/test");

module.exports = defineConfig({
  testDir: "./tests",
  projects: [
    { name: "fixture", testMatch: "demo.spec.cjs" },
    { name: "friends", testMatch: "friends.spec.cjs" },
    { name: "reddit", testMatch: "reddit.live.spec.cjs" },
  ],
  reporter: [["list"], ["html", { open: "never" }]],
});
