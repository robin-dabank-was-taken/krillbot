const fs = require("fs");
const vm = require("vm");

vm.runInThisContext(fs.readFileSync(__dirname + "/library.js", "utf8"), { filename: "library.js" });
vm.runInThisContext(
  fs.readFileSync(__dirname + "/content.js", "utf8").split("chrome.storage.onChanged.addListener")[0],
  { filename: "content.js" }
);

const cases = [
  ["Name a fruit or vegetable that starts with a vowel", "apple", true, "banana", false],
  ["Name a fruit that starts with a consonant", "banana", true, "apple", false],
  ["Words ending with a vowel", "banana", true, "carrot", false],
  ["Something containing a vowel", "cat", true, "rhythm", false],
  ["starts with the letter s", "salmon", true, "apple", false],
  ["starts with a", "apple", true, "banana", false],
  ["starts with a or b", "apple", true, "carrot", false],
  ["starts with a or b", "berry", true, "carrot", false],
  ["A word that starts with qu", "queen", true, "apple", false],
  ["contains the phrase cat", "education", true, "dog", false],
  ["begins with a-m", "apple", true, "zebra", false],
  ["begins with n-z", "zebra", true, "apple", false],
  ["contains a number", "mp3", true, "apple", false],
  ["contains a hyphen", "x-ray", true, "apple", false],
  ["contains a space", "ice cream", true, "apple", false],
  ["5 letter words starting with s", "story", true, "salmon", false],
  ["ends with ing", "running", true, "run", false],
  ["starts and ends with a vowel", "area", true, "cat", false],
];

let failed = 0;
for (const [prompt, yes, yesOk, no, noOk] of cases) {
  const y = fits(yes, prompt);
  const n = fits(no, prompt);
  if (y !== yesOk || n !== noOk) {
    failed += 1;
    console.log("FAIL", prompt);
    console.log(constraintsOf(prompt));
    console.log(yes, y, no, n);
  }
}
if (failed) {
  console.log(failed + " failed");
  process.exit(1);
}
console.log("all " + cases.length + " ok");
