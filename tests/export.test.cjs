const assert = require("node:assert");
const { exportText } = require("../src/export/index.js");
assert.equal(exportText([["a", "b"]]), "a\tb");
console.log("ok");