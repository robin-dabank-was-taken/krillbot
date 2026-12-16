const TIERS = [
  { id: "plankton", label: "Plankton", color: "#8fa3c4" },
  { id: "schooler", label: "Schooler", color: "#4de3ff" },
  { id: "rare", label: "Rare", color: "#ff5252" },
  { id: "deepcut", label: "Deep Cut", color: "#9d7bff" },
  { id: "krillion", label: "Krillion", color: "#ffd166" },
];

const state = {
  open: true,
  mode: "base",
  tier: "schooler",
  eachTurn: false,
  stream: false,
  prompt: "",
  pack: null,
  status: "Waiting for a category.",
  page: 0,
  burned: new Set(),
  said: new Set(),
  wrong: new Set(),
  busy: false,
  typing: "",
  scrapeFor: "",
  geminiKey: "",
  library: [],
  libraryOpen: false,
  libraryFocus: "",
};

let root;
let shadow;
let typingAbort = 0;

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function constraintsOf(prompt) {
  const text = String(prompt || "").toLowerCase();
  const start = text.match(/(?:start(?:ing)?|begin(?:ning)?)\s+with(?:\s+the\s+letter)?\s+([a-z])/);
  const end = text.match(/end(?:s|ing)?\s+with(?:\s+the\s+letter)?\s+([a-z])/);
  const letters = text.match(/(\d+)\s*[- ]\s*letters?/);
  return {
    start: start ? start[1] : "",
    end: end ? end[1] : "",
    letters: letters ? Number(letters[1]) : 0,
  };
}

function fits(answer, prompt) {
  const rules = constraintsOf(prompt);
  const key = norm(answer).replace(/ /g, "");
  if (!key) return false;
  if (rules.start && !norm(answer).startsWith(rules.start)) return false;
  if (rules.end && !key.endsWith(rules.end)) return false;
  if (rules.letters && key.length !== rules.letters) return false;
  return answer.length <= 60;
}

function onParty() {
  return location.pathname === "/party" || location.pathname.startsWith("/party/");
}

function currentPrompt() {
  const cards = [...document.querySelectorAll(".ds-card")];
  const live = cards.find(
    (card) =>
      !card.classList.contains("gone") &&
      !card.classList.contains("cleared") &&
      card.getClientRects().length
  );
  return live?.querySelector(".prompt")?.textContent?.replace(/\s+/g, " ").trim() || "";
}

function answerInput() {
  const input = document.querySelector('input[aria-label="Your answer"]');
  if (!input || input.disabled || !input.getClientRects().length) return null;
  return input;
}

function usedNow() {
  const used = new Set(state.burned);
  document.querySelectorAll(".pf-say").forEach((node) => {
    if (node.classList.contains("caret")) return;
    const text = node.textContent.trim();
    if (text) used.add(norm(text));
  });
  return used;
}

function available(tierId) {
  const list = (state.pack && state.pack.tiers && state.pack.tiers[tierId]) || [];
  return list.filter((answer) => !alreadySaid(answer) && fits(answer, state.prompt));
}

function isWrongBubble(node) {
  if (node.classList.contains("bad") || node.classList.contains("ds-reject") || node.classList.contains("ds-reject-shake")) return true;
  const decoration = getComputedStyle(node).textDecorationLine || "";
  return decoration.includes("line-through");
}

function tierInPack(key) {
  if (!state.pack?.tiers) return "";
  for (const tier of TIERS) {
    if ((state.pack.tiers[tier.id] || []).some((name) => norm(name) === key)) return tier.id;
  }
  return "";
}

function dropSuggestions(key) {
  if (!state.pack?.tiers) return;
  for (const tier of TIERS) {
    state.pack.tiers[tier.id] = (state.pack.tiers[tier.id] || []).filter((name) => norm(name) !== key);
  }
  state.baseSig = "";
}

function forgetLibrary(prompt, key) {
  const entry = findLibrary(prompt);
  if (!entry?.tiers) return;
  let changed = false;
  for (const tier of TIERS) {
    const list = entry.tiers[tier.id] || [];
    const next = list.filter((name) => norm(name) !== key);
    if (next.length !== list.length) {
      entry.tiers[tier.id] = next;
      changed = true;
    }
  }
  if (changed) saveLibrary();
}

function wipeInput(key) {
  const input = answerInput();
  if (!input || norm(input.value) !== key) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  let current = input.value;
  while (current.length) {
    current = current.slice(0, -1);
    setter.call(input, current);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  }
}

function noteSaid() {
  const own = norm(answerInput()?.value || "");
  let changed = false;
  document.querySelectorAll(".pf-say").forEach((node) => {
    const text = node.textContent.replace(/\s+/g, " ").trim();
    const key = norm(text);
    if (!key) return;
    if (isWrongBubble(node)) {
      if (state.wrong.has(key)) return;
      state.wrong.add(key);
      state.said.add(key);
      forgetLibrary(state.prompt, key);
      dropSuggestions(key);
      wipeInput(key);
      changed = true;
      return;
    }
    if (node.classList.contains("caret") && own && key === own) return;
    if (node.classList.contains("caret") && !tierInPack(key)) return;
    if (state.wrong.has(key) || state.said.has(key)) return;
    const tier = tierFromBubble(node) || tierInPack(key) || "schooler";
    state.said.add(key);
    dropSuggestions(key);
    if (state.prompt && rememberHeard(state.prompt, text, tier)) changed = true;
    else changed = true;
  });
  return changed;
}

function alreadySaid(answer) {
  return state.said.has(norm(answer)) || state.burned.has(norm(answer));
}

function playable(tierId) {
  const list = (state.pack && state.pack.tiers && state.pack.tiers[tierId]) || [];
  return list.filter((answer) => !alreadySaid(answer) && fits(answer, state.prompt));
}

function pickFrom(tiers, wave) {
  for (const tier of tiers) {
    const pool = playable(tier);
    if (!pool.length) continue;
    return { answer: pool[Math.floor(Math.random() * pool.length)], tier, wave };
  }
  return null;
}

function wavePicks() {
  return {
    first: pickFrom(["plankton", "schooler"], 1),
    second: pickFrom(["rare", "deepcut", "krillion"], 2),
  };
}

function streamList() {
  const krillions = playable("krillion");
  const deep = playable("deepcut");
  const list = [];
  const count = Math.max(krillions.length, deep.length);
  for (let index = 0; index < count; index++) {
    if (krillions[index]) list.push({ answer: krillions[index], tier: "krillion" });
    if (deep[index]) list.push({ answer: deep[index], tier: "deepcut" });
  }
  return list;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function taken(answer, token) {
  noteSaid();
  if (token !== typingAbort) return "stopped";
  if (alreadySaid(answer)) return "said";
  return "";
}

async function writeAnswer(answer, human, token) {
  const input = answerInput();
  if (!input) return "wait";
  const blocked = taken(answer, token);
  if (blocked) return blocked;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  input.focus();
  state.typing = "";
  let built = "";
  if (human) await sleep(40 + Math.random() * 50);
  for (const character of answer) {
    const stop = taken(answer, token);
    if (stop) {
      state.typing = "";
      await clearAnswer(token);
      return stop;
    }
    if (!answerInput()) {
      state.typing = "";
      return "passed";
    }
    built += character;
    state.typing = built;
    setter.call(input, built);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: character, inputType: "insertText" }));
    await sleep(human ? 6 + Math.random() * 10 : 4);
  }
  await sleep(human ? 25 : 10);
  const stop = taken(answer, token);
  if (stop) {
    state.typing = "";
    await clearAnswer(token);
    return stop;
  }
  const started = Date.now();
  let button = null;
  while (Date.now() - started < 350) {
    const late = taken(answer, token);
    if (late) {
      state.typing = "";
      await clearAnswer(token);
      return late;
    }
    button = document.querySelector('button[aria-label="Send answer"]');
    if (button && !button.disabled) break;
    await sleep(16);
  }
  state.typing = "";
  if (!button || button.disabled) return answerInput() ? "stuck" : "passed";
  if (taken(answer, token)) {
    await clearAnswer(token);
    return "said";
  }
  button.click();
  return "sent";
}

async function clearAnswer(token) {
  if (token !== typingAbort) return;
  const input = answerInput();
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  let current = input.value;
  while (current.length && token === typingAbort) {
    current = current.slice(0, -1);
    setter.call(input, current);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    await sleep(6);
  }
}

async function watchResult(answer) {
  const started = Date.now();
  let saw = false;
  while (Date.now() - started < 280) {
    await sleep(25);
    const input = answerInput();
    if (!input) return "passed";
    if (norm(input.value) === norm(answer)) saw = true;
    if (document.querySelector(".ds-reject, .ds-reject-shake")) return "reject";
    if (saw && !input.value.trim()) return "reject";
  }
  return answerInput() ? "unknown" : "passed";
}

function refreshBasePick() {
  const signature = state.prompt + "|" + [...state.said].sort().join(",") + "|" + [...state.burned].sort().join(",");
  if (state.baseSig === signature && state.basePick) return state.basePick;
  state.baseSig = signature;
  state.basePick = wavePicks();
  return state.basePick;
}

async function runBase() {
  if (!state.pack?.ok) {
    state.status = state.pack?.error || "Still scraping.";
    render();
    return;
  }
  const { first, second } = refreshBasePick();
  if (!first && !second) {
    state.status = "Every scraped answer in this category is already out.";
    render();
    return;
  }
  if (!answerInput()) {
    state.status = "Armed. Waiting for the puffer.";
    state.eachTurn = true;
    save();
    render();
    return;
  }
  state.busy = true;
  const token = ++typingAbort;
  for (const pick of [first, second]) {
    if (!pick || token !== typingAbort || !answerInput()) break;
    noteSaid();
    if (alreadySaid(pick.answer)) continue;
    state.status = "Wave " + pick.wave + " · " + pick.answer;
    render();
    if (answerInput().value) await clearAnswer(token);
    if (token !== typingAbort || !answerInput()) break;
    const wrote = await writeAnswer(pick.answer, true, token);
    if (wrote === "said") {
      state.said.add(norm(pick.answer));
      state.status = "Someone said " + pick.answer + ".";
      continue;
    }
    if (wrote !== "sent") {
      state.status = wrote === "wait" ? "The puffer is not on you." : "Stopped.";
      break;
    }
    state.burned.add(norm(pick.answer));
    const result = await watchResult(pick.answer);
    if (result === "passed" || !answerInput()) {
      state.status = "Landed " + pick.answer;
      break;
    }
    state.status = "Wave " + pick.wave + " missed. Clearing.";
    render();
    await clearAnswer(token);
  }
  state.busy = false;
  render();
}

async function runStream() {
  if (!state.stream || state.busy) return;
  if (!state.pack?.ok) return;
  if (!answerInput()) return;
  state.busy = true;
  const token = ++typingAbort;
  while (state.stream && token === typingAbort) {
    noteSaid();
    const next = streamList()[0];
    if (!next || !answerInput()) break;
    state.status = "Typing " + next.answer;
    render();
    await clearAnswer(token);
    if (token !== typingAbort || !answerInput()) break;
    const wrote = await writeAnswer(next.answer, false, token);
    if (wrote === "said") {
      state.said.add(norm(next.answer));
      state.status = "Someone said " + next.answer + ".";
      continue;
    }
    if (wrote !== "sent") {
      state.status = wrote === "wait" ? "The puffer is not on you." : "Stopped.";
      break;
    }
    state.burned.add(norm(next.answer));
    const result = await watchResult(next.answer);
    if (result === "passed" || !answerInput()) {
      state.status = "Landed " + next.answer;
      break;
    }
    state.status = "Deleting " + next.answer;
    render();
    await clearAnswer(token);
  }
  state.busy = false;
  if (state.stream && answerInput() && !streamList().length) state.status = "No deep cuts or krillions left.";
  render();
}

function save() {
  chrome.storage.local.set({
    mahora: {
      mode: state.mode,
      tier: state.tier,
      eachTurn: state.eachTurn,
      stream: state.stream,
      open: state.open,
      geminiKey: state.geminiKey,
      libraryOpen: state.libraryOpen,
    },
  });
}

function saveLibrary() {
  chrome.storage.local.set({ mahoraLibrary: state.library });
}

function findLibrary(prompt) {
  const key = norm(prompt);
  return state.library.find((entry) => norm(entry.prompt) === key) || null;
}

function libraryReady(prompt) {
  const entry = findLibrary(prompt);
  if (!entry || !entry.tiers) return null;
  const any = TIERS.some((tier) => Array.isArray(entry.tiers[tier.id]) && entry.tiers[tier.id].length);
  return any ? entry : null;
}

function packFrom(entry) {
  const tiers = { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] };
  for (const tier of TIERS) {
    const list = entry.tiers && entry.tiers[tier.id];
    tiers[tier.id] = Array.isArray(list) ? list.slice() : [];
  }
  return { ok: true, topic: entry.topic || "", source: "Library", tiers };
}

function tierFromBubble(node) {
  const raw = node.style.getPropertyValue("--cc") || "";
  const match = raw.match(/--tier-([a-z]+)/i);
  if (!match) return "";
  const id = match[1].toLowerCase() === "tooclever" ? "plankton" : match[1].toLowerCase();
  return TIERS.some((tier) => tier.id === id) ? id : "";
}

function rememberHeard(prompt, answer, tierId) {
  const clean = String(answer || "").replace(/\s+/g, " ").trim();
  if (!prompt || !tierId || clean.length < 2 || clean.length > 60) return false;
  const key = norm(prompt);
  let entry = state.library.find((item) => norm(item.prompt) === key);
  if (!entry) {
    entry = {
      prompt,
      topic: "",
      source: "Other players",
      tiers: { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] },
      at: Date.now(),
    };
  }
  const list = entry.tiers[tierId] || (entry.tiers[tierId] = []);
  if (list.some((name) => norm(name) === norm(clean))) return false;
  list.push(clean);
  if (list.length > 40) list.splice(0, list.length - 40);
  entry.source = "Said";
  entry.at = Date.now();
  state.library = [entry, ...state.library.filter((item) => item !== entry)].slice(0, 200);
  saveLibrary();
  return true;
}

function harvestOthers() {
  const changed = noteSaid();
  if (!changed) return false;
  const entry = findLibrary(state.prompt);
  if (entry && state.pack?.source === "Library") {
    state.pack = packFrom(entry);
    for (const tier of TIERS) {
      state.pack.tiers[tier.id] = state.pack.tiers[tier.id].filter((name) => !state.said.has(norm(name)) && !state.wrong.has(norm(name)));
    }
    state.baseSig = "";
  }
  return true;
}

function tierMeta(id) {
  return TIERS.find((tier) => tier.id === id) || TIERS[0];
}

function css() {
  return `
    :host { all: initial; }
    .strip, .tab { font: 12px/1.35 ui-sans-serif, system-ui, sans-serif; color: #e7e1d6; }
    .strip {
      width: 244px; height: 100vh; box-sizing: border-box;
      background: #10141c; border-left: 1px solid #3a3122;
      display: flex; flex-direction: column; box-shadow: -8px 0 24px rgba(0,0,0,.35);
    }
    header { display: flex; gap: 8px; align-items: center; padding: 10px; border-bottom: 1px solid #2a261c; }
    header img { width: 28px; height: 28px; }
    header strong { display: block; letter-spacing: .14em; font-size: 11px; }
    header span { color: #9a917f; font-size: 10px; }
    header button, .tab { background: transparent; color: #e7e1d6; border: 0; cursor: pointer; }
    .modes, .tiers, .list { display: flex; flex-direction: column; gap: 4px; padding: 8px; }
    .modes { border-bottom: 1px solid #2a261c; }
    button.choice, button.tier, button.answer, button.go, button.more {
      text-align: left; border: 1px solid #2c3344; background: #161b26; color: #e7e1d6;
      border-radius: 4px; padding: 6px 8px; cursor: pointer; font: inherit;
    }
    button.choice.on { border-color: #ffd166; }
    button.tier { border-left: 3px solid var(--c); }
    button.tier.on { background: color-mix(in srgb, var(--c) 22%, #161b26); }
    button.answer { display: flex; justify-content: space-between; gap: 8px; }
    button.answer b { font-weight: 600; }
    button.answer em { font-style: normal; color: #9a917f; font-size: 10px; }
    button.go { background: #2a2418; border-color: #ffd166; color: #ffd166; text-align: center; }
    .meta, .status, .purpose { margin: 0; padding: 0 10px 8px; color: #9a917f; }
    .prompt { margin: 8px 10px 0; color: #fff; }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 0 8px 8px; color: #9a917f; }
    .row input { accent-color: #ffd166; }
    .key { display: flex; flex-direction: column; gap: 4px; padding: 0 8px 10px; color: #9a917f; font-size: 10px; }
    .key input {
      width: 100%; box-sizing: border-box; background: #161b26; color: #e7e1d6;
      border: 1px solid #2c3344; border-radius: 4px; padding: 6px 8px; font: inherit;
    }
    .library { border-top: 1px solid #2a261c; padding: 8px; display: flex; flex-direction: column; gap: 4px; max-height: 42vh; overflow: auto; }
    .library .cat { margin: 6px 0 2px; color: #9a917f; font-size: 10px; letter-spacing: .06em; text-transform: uppercase; }
    .scroll { overflow: auto; flex: 1; }
    .tab {
      width: 36px; height: 100vh; background: #10141c; border-left: 1px solid #3a3122;
      display: flex; align-items: flex-start; justify-content: center; padding-top: 10px;
    }
    .tab img { width: 22px; height: 22px; }
    .dot { width: 6px; height: 6px; border-radius: 50%; background: #ffd166; display: inline-block; margin-left: 4px; }
  `;
}

function ensure() {
  if (root?.isConnected) return;
  root = document.createElement("div");
  root.id = "mahorabot-root";
  root.style.cssText = "position:fixed;top:0;right:0;height:100vh;z-index:2147483646;";
  shadow = root.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = css();
  shadow.appendChild(style);
  document.documentElement.appendChild(root);
  shadow.addEventListener("pointerdown", (event) => event.stopPropagation());
}

function button(className, text) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}

function render() {
  if (!onParty()) {
    root?.remove();
    root = null;
    return;
  }
  ensure();
  [...shadow.querySelectorAll(".strip, .tab")].forEach((node) => node.remove());
  const icon = chrome.runtime.getURL("icons/icon48.png");
  if (!state.open) {
    const tab = document.createElement("button");
    tab.className = "tab";
    tab.type = "button";
    tab.title = "Open Mahorabot";
    const image = document.createElement("img");
    image.src = icon;
    image.alt = "";
    tab.appendChild(image);
    tab.addEventListener("click", () => {
      state.open = true;
      save();
      render();
    });
    shadow.appendChild(tab);
    return;
  }

  const strip = document.createElement("aside");
  strip.className = "strip";
  const header = document.createElement("header");
  const image = document.createElement("img");
  image.src = icon;
  image.alt = "";
  const titles = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = "MAHORABOT";
  const sub = document.createElement("span");
  sub.textContent = state.stream || state.eachTurn ? "armed" : "puffer party";
  if (state.stream || state.eachTurn) {
    const dot = document.createElement("i");
    dot.className = "dot";
    sub.appendChild(dot);
  }
  titles.style.flex = "1";
  titles.append(name, sub);
  const collapse = button("", "›");
  collapse.title = "Collapse";
  collapse.addEventListener("click", () => {
    state.open = false;
    save();
    render();
  });
  header.append(image, titles, collapse);
  strip.appendChild(header);

  const modes = document.createElement("div");
  modes.className = "modes";
  for (const [id, label] of [
    ["base", "Base Form"],
    ["adapted", "Adapted Mode"],
    ["shadows", "Ten Shadows"],
  ]) {
    const node = button("choice" + (state.mode === id ? " on" : ""), label);
    node.addEventListener("click", () => {
      state.mode = id;
      save();
      render();
    });
    modes.appendChild(node);
  }
  strip.appendChild(modes);

  const prompt = document.createElement("p");
  prompt.className = "prompt";
  prompt.textContent = state.prompt || "No category yet.";
  strip.appendChild(prompt);

  const purpose = document.createElement("p");
  purpose.className = "purpose";
  purpose.textContent =
    state.mode === "base"
      ? "Two waves. An immediate answer first, then one from a higher-point tier."
      : state.mode === "adapted"
        ? "Keeps typing, sending, and deleting deep cuts and krillions until you stop it."
        : "Five choices for the last tier you clicked. Nothing is sent until you pick.";
  strip.appendChild(purpose);

  const refresh = button("go", "Refresh");
  refresh.title = "Scrape this category again (Alt+Shift+R)";
  refresh.style.margin = "0 8px 8px";
  refresh.addEventListener("click", () => refreshScrape());
  strip.appendChild(refresh);

  const scroll = document.createElement("div");
  scroll.className = "scroll";
  if (!state.pack) {
    const wait = document.createElement("p");
    wait.className = "meta";
    wait.textContent = state.prompt
      ? state.geminiKey
        ? "Asking Gemini and searching…"
        : "Asking a web AI and searching…"
      : "Open a round and the strip will read the category.";
    scroll.appendChild(wait);
  } else if (!state.pack.ok) {
    const err = document.createElement("p");
    err.className = "meta";
    err.textContent = state.pack.error || "Scrape failed.";
    scroll.appendChild(err);
  } else if (state.mode === "shadows") {
    const tiers = document.createElement("div");
    tiers.className = "tiers";
    for (const tier of TIERS) {
      const node = button("tier" + (state.tier === tier.id ? " on" : ""), tier.label);
      node.style.setProperty("--c", tier.color);
      node.addEventListener("click", () => {
        state.tier = tier.id;
        state.page = 0;
        save();
        render();
      });
      tiers.appendChild(node);
    }
    scroll.appendChild(tiers);
    const answers = available(state.tier);
    const slice = answers.slice(state.page * 5, state.page * 5 + 5);
    const list = document.createElement("div");
    list.className = "list";
    if (!slice.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "Nothing left in " + tierMeta(state.tier).label + ".";
      list.appendChild(empty);
    }
    for (const answer of slice) {
      const node = button("answer", "");
      const label = document.createElement("b");
      label.textContent = answer;
      node.appendChild(label);
      node.addEventListener("click", () => dropIn(answer));
      list.appendChild(node);
    }
    if (answers.length > 5) {
      const more = button("more", "More in " + tierMeta(state.tier).label);
      more.addEventListener("click", () => {
        const pages = Math.ceil(answers.length / 5);
        state.page = (state.page + 1) % pages;
        render();
      });
      list.appendChild(more);
    }
    scroll.appendChild(list);
  } else if (state.mode === "adapted") {
    const list = document.createElement("div");
    list.className = "list";
    const upcoming = streamList().slice(0, 8);
    if (!upcoming.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "No deep cuts or krillions left.";
      list.appendChild(empty);
    }
    upcoming.forEach((item, index) => {
      const node = button("answer", "");
      const label = document.createElement("b");
      label.textContent = (index === 0 ? "Next · " : "") + item.answer;
      const tag = document.createElement("em");
      tag.textContent = tierMeta(item.tier).label;
      tag.style.color = tierMeta(item.tier).color;
      node.append(label, tag);
      list.appendChild(node);
    });
    const go = button("go", state.stream ? "Stop stream" : "Start stream");
    go.addEventListener("click", () => {
      state.stream = !state.stream;
      state.eachTurn = false;
      save();
      render();
      if (state.stream) runStream();
      else typingAbort += 1;
    });
    list.appendChild(go);
    scroll.appendChild(list);
  } else {
    const list = document.createElement("div");
    list.className = "list";
    const waves = state.pack ? refreshBasePick() : { first: null, second: null };
    for (const [label, pick] of [
      ["Wave 1", waves.first],
      ["Wave 2", waves.second],
    ]) {
      const preview = document.createElement("p");
      preview.className = "prompt";
      preview.textContent = pick ? label + " · " + pick.answer : label + " · none left";
      list.appendChild(preview);
      if (!pick) continue;
      const tag = document.createElement("p");
      tag.className = "meta";
      tag.textContent = tierMeta(pick.tier).label;
      tag.style.color = tierMeta(pick.tier).color;
      list.appendChild(tag);
    }
    const go = button("go", "Type it");
    go.addEventListener("click", () => runBase());
    list.appendChild(go);
    scroll.appendChild(list);
    const row = document.createElement("label");
    row.className = "row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = state.eachTurn;
    box.addEventListener("change", () => {
      state.eachTurn = box.checked;
      if (box.checked) state.stream = false;
      save();
      render();
    });
    row.append(box, document.createTextNode(" Each turn"));
    strip.appendChild(scroll);
    strip.appendChild(row);
  }

  if (state.mode !== "base") strip.appendChild(scroll);

  const status = document.createElement("p");
  status.className = "status";
  status.textContent = state.status;
  strip.appendChild(status);

  if (state.pack?.ok) {
    const src = document.createElement("p");
    src.className = "meta";
    src.textContent = state.pack.source;
    strip.appendChild(src);
  }
  const keyRow = document.createElement("label");
  keyRow.className = "key";
  keyRow.append(document.createTextNode(state.geminiKey ? "Gemini key saved on this browser" : "Gemini key"));
  const keyInput = document.createElement("input");
  keyInput.type = "password";
  keyInput.autocomplete = "off";
  keyInput.spellcheck = false;
  keyInput.placeholder = "Paste from aistudio.google.com/apikey";
  keyInput.value = state.geminiKey || "";
  keyInput.addEventListener("input", () => {
    state.geminiKey = keyInput.value.trim();
  });
  keyInput.addEventListener("change", () => {
    state.geminiKey = keyInput.value.trim();
    save();
    if (state.prompt) scrape(state.prompt, true);
  });
  keyRow.appendChild(keyInput);
  strip.appendChild(keyRow);
  strip.appendChild(libraryBlock());
  shadow.appendChild(strip);
}

function libraryBlock() {
  const library = document.createElement("div");
  library.className = "library";
  const toggle = button("choice" + (state.libraryOpen ? " on" : ""), "Library · " + state.library.length);
  toggle.addEventListener("click", () => {
    state.libraryOpen = !state.libraryOpen;
    save();
    render();
  });
  library.appendChild(toggle);
  if (!state.libraryOpen) return library;
  if (!state.library.length) {
    const empty = document.createElement("p");
    empty.className = "meta";
    empty.textContent = "Words anyone says land here. Wrong ones are dropped.";
    library.appendChild(empty);
    return library;
  }
  for (const entry of state.library) {
    const open = state.libraryFocus === norm(entry.prompt);
    const row = button("answer", "");
    const label = document.createElement("b");
    label.textContent = entry.prompt;
    row.appendChild(label);
    row.addEventListener("click", () => {
      const key = norm(entry.prompt);
      state.libraryFocus = open ? "" : key;
      if (key === norm(state.prompt)) {
        state.pack = packFrom(entry);
        state.page = 0;
        state.baseSig = "";
        state.status = "From the library.";
      }
      render();
    });
    library.appendChild(row);
    if (!open) continue;
    for (const tier of TIERS) {
      const names = (entry.tiers && entry.tiers[tier.id]) || [];
      if (!names.length) continue;
      const cat = document.createElement("div");
      cat.className = "cat";
      cat.textContent = tier.label;
      cat.style.color = tier.color;
      library.appendChild(cat);
      for (const answer of names.filter((name) => !state.wrong.has(norm(name)))) {
        const node = button("answer", "");
        const name = document.createElement("b");
        name.textContent = answer;
        node.appendChild(name);
        node.addEventListener("click", () => dropIn(answer));
        library.appendChild(node);
      }
    }
  }
  return library;
}

async function dropIn(answer) {
  noteSaid();
  if (alreadySaid(answer)) {
    state.status = "Already said.";
    render();
    return;
  }
  const input = answerInput();
  if (!input) {
    state.status = "Queued " + answer + " for your turn.";
    state.queued = answer;
    render();
    return;
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, answer);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: answer, inputType: "insertText" }));
  input.focus();
  state.status = "Dropped in " + answer + ". You send.";
  render();
}

function refreshScrape() {
  const prompt = state.prompt || currentPrompt();
  if (!prompt) {
    state.status = "No category on screen yet.";
    render();
    return;
  }
  scrape(prompt, true);
}

let scrapeToken = 0;
async function scrape(prompt, force) {
  if (!prompt) return;
  if (!force && state.loading === prompt) return;
  if (!force && state.scrapeFor === prompt && state.pack?.ok) return;
  state.loading = prompt;
  state.scrapeFor = prompt;
  if (norm(state.prompt) !== norm(prompt)) {
    state.said = new Set();
    state.wrong = new Set();
  }
  state.prompt = prompt;
  state.page = 0;
  state.burned = new Set();
  state.baseSig = "";
  const stored = !force && libraryReady(prompt);
  if (stored) {
    state.loading = "";
    state.pack = packFrom(stored);
    state.libraryFocus = norm(prompt);
    state.status = "From the library.";
    render();
    return;
  }
  state.pack = null;
  state.status = state.geminiKey ? "Asking Gemini and searching…" : "Asking a web AI and searching…";
  render();
  const token = ++scrapeToken;
  let pack;
  try {
    pack = await chrome.runtime.sendMessage({ type: "scrape", prompt, force: !!force });
  } catch (error) {
    pack = { ok: false, error: String(error && error.message || error) };
  }
  if (token !== scrapeToken) return;
  if (!pack) pack = { ok: false, error: "No reply from the scraper. Reload the extension." };
  if (state.prompt !== prompt) {
    if (state.loading === prompt) state.loading = "";
    return;
  }
  state.loading = "";
  state.pack = pack;
  state.status = !pack.ok
    ? pack.error || "Scrape failed."
    : pack.warning
      ? pack.warning + " Showing " + pack.source + "."
      : /Gemini|Web AI/.test(String(pack.source || ""))
        ? "Got answers from " + pack.source + "."
        : "Web AI missed this pass. Showing " + pack.source + ". Hit Refresh.";
  render();
}

let wasEnabled = false;
function tick() {
  if (!onParty()) {
    if (root) {
      root.remove();
      root = null;
    }
    return;
  }
  const heard = harvestOthers();
  if (heard && !state.busy && state.open) {
    state.baseSig = "";
    const typingKey = shadow?.activeElement && shadow.activeElement.tagName === "INPUT";
    if (!typingKey) render();
  }
  const prompt = currentPrompt();
  if (prompt && prompt !== state.prompt) scrape(prompt);
  else if (!root) render();
  const enabled = !!answerInput();
  if (enabled && !wasEnabled) {
    if (state.queued && state.mode === "shadows") {
      const answer = state.queued;
      state.queued = "";
      dropIn(answer);
    } else if (state.mode === "adapted" && state.stream) runStream();
    else if (state.mode === "base" && state.eachTurn) runBase();
  }
  wasEnabled = enabled;
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "toggle") {
    state.open = !state.open;
    save();
    render();
  }
  if (message?.type === "refresh") refreshScrape();
});

chrome.storage.local.get(["mahora", "mahoraLibrary"]).then((stored) => {
  const saved = stored.mahora || {};
  if (saved.mode) state.mode = saved.mode;
  if (saved.tier) state.tier = saved.tier;
  state.eachTurn = !!saved.eachTurn;
  state.stream = !!saved.stream;
  if (typeof saved.open === "boolean") state.open = saved.open;
  if (typeof saved.geminiKey === "string") state.geminiKey = saved.geminiKey;
  if (typeof saved.libraryOpen === "boolean") state.libraryOpen = saved.libraryOpen;
  if (Array.isArray(stored.mahoraLibrary)) state.library = stored.mahoraLibrary;
  render();
});

setInterval(tick, 400);
let saidFrame = 0;
const saidObserver = new MutationObserver(() => {
  if (!onParty() || !harvestOthers()) return;
  if (state.busy || !state.open) return;
  cancelAnimationFrame(saidFrame);
  saidFrame = requestAnimationFrame(() => {
    const typingKey = shadow?.activeElement && shadow.activeElement.tagName === "INPUT";
    if (!typingKey) render();
  });
});
saidObserver.observe(document.documentElement, {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ["class"],
});
render();
