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
  groqKey: "",
  mistralKey: "",
  library: [],
  libraryOpen: false,
  libraryFocus: "",
};

let root;
let shadow;
let typingAbort = 0;
let tickTimer = 0;
let saidObserver = null;

function extensionAlive() {
  try {
    return Boolean(chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

function stopExtension() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = 0;
  if (saidObserver) saidObserver.disconnect();
}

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

function pufferVector() {
  const body = document.querySelector(".pf-pbody");
  if (!body) return null;
  const raw = getComputedStyle(body).transform;
  const match = raw && raw.match(/matrix\(\s*([-0-9.eE]+)[,\s]+([-0-9.eE]+)/);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const scale = Math.hypot(a, b);
  if (scale < 0.2) return null;
  const rect = body.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    fx: -a / scale,
    fy: -b / scale,
  };
}

function seatPoint(seat) {
  const sprite = seat.querySelector(".pf-spr, .pf-body, .pf-seat-in");
  const rect = (sprite || seat).getBoundingClientRect();
  if (rect.width < 2 && rect.height < 2) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, mine: seat.classList.contains("me") };
}

function pufferFacingMe() {
  const face = pufferVector();
  if (!face) return false;
  const seats = [...document.querySelectorAll(".pf-seat:not(.open)")].map(seatPoint).filter(Boolean);
  if (!seats.some((seat) => seat.mine)) return false;
  let best = null;
  let bestDot = -2;
  for (const seat of seats) {
    const dx = seat.x - face.x;
    const dy = seat.y - face.y;
    const dot = (face.fx * dx + face.fy * dy) / (Math.hypot(dx, dy) || 1);
    if (dot > bestDot) {
      bestDot = dot;
      best = seat;
    }
  }
  return !!(best && best.mine && bestDot > 0.35);
}

let turnCache = { at: 0, value: false };
function myTurn() {
  const now = Date.now();
  if (now - turnCache.at < 80) return turnCache.value;
  const value = !!document.querySelector(".pf-seat.me.hold") || pufferFacingMe();
  turnCache = { at: now, value };
  return value;
}

const KEY_NEIGHBORS = {
  a: "sqwz", b: "vn", c: "xv", d: "sf", e: "wr", f: "dg", g: "fh", h: "gj",
  i: "uo", j: "hk", k: "jl", l: "k", m: "n", n: "bm", o: "ip", p: "o",
  q: "w", r: "et", s: "ad", t: "ry", u: "yi", v: "cb", w: "qe", x: "zc",
  y: "tu", z: "x",
};

function mistype(character) {
  const lower = character.toLowerCase();
  const bag = KEY_NEIGHBORS[lower];
  if (!bag) return "";
  const pick = bag[Math.floor(Math.random() * bag.length)];
  return character === lower ? pick : pick.toUpperCase();
}

function keyGap(human, character, index, answer, tempo) {
  if (!human) {
    let gap = 18 + Math.random() * 24;
    if (character === " ") gap += 12;
    if (Math.random() < 0.08) gap += 20;
    return gap;
  }
  let gap = (52 + Math.random() * 70) * tempo;
  if (character === " ") gap += 40 + Math.random() * 80;
  else if (index > 0 && answer[index - 1] === " ") gap += 18 + Math.random() * 36;
  if (index > 0 && answer[index - 1].toLowerCase() === character.toLowerCase()) gap *= 0.6;
  if (Math.random() < 0.1) gap += 70 + Math.random() * 150;
  if (index > 16) gap *= 0.78;
  return gap;
}

function answerList() {
  if (state.mode === "shadows" || !state.pack?.ok) return [];
  if (state.mode === "adapted") return streamList();
  const list = [];
  for (const tier of ["plankton", "schooler", "rare", "deepcut", "krillion"]) {
    for (const answer of playable(tier)) list.push({ answer, tier });
  }
  return list;
}

async function writeAnswer(answer, human, token) {
  const input = answerInput();
  if (!input) return "wait";
  const blocked = taken(answer, token);
  if (blocked) return blocked;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const paint = (value, character, deleting) => {
    setter.call(input, value);
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      data: deleting ? null : character,
      inputType: deleting ? "deleteContentBackward" : "insertText",
    }));
  };
  const halt = async () => {
    const stop = taken(answer, token);
    if (!stop && answerInput()) return "";
    state.typing = "";
    if (!answerInput()) return stop || "passed";
    await clearAnswer(token, human);
    return stop || "wait";
  };
  input.focus();
  state.typing = "";
  const tempo = 0.82 + Math.random() * 0.36;
  await sleep(human ? 180 + Math.random() * 460 : 28 + Math.random() * 55);
  const letters = [...answer];
  let slipAt = -1;
  if (human && letters.length >= 5 && Math.random() < 0.32) {
    const spots = [];
    for (let i = 1; i < letters.length - 1; i += 1) if (/[a-z]/i.test(letters[i])) spots.push(i);
    if (spots.length) slipAt = spots[Math.floor(Math.random() * spots.length)];
  }
  let built = "";
  for (let index = 0; index < letters.length; index += 1) {
    const stopped = await halt();
    if (stopped) return stopped;
    const character = letters[index];
    if (index === slipAt) {
      const wrong = mistype(character);
      if (wrong) {
        built += wrong;
        state.typing = built;
        paint(built, wrong, false);
        await sleep(30 + Math.random() * 50);
        const slipped = await halt();
        if (slipped) return slipped;
        built = built.slice(0, -1);
        state.typing = built;
        paint(built, "", true);
        await sleep(40 + Math.random() * 60);
      }
    }
    const again = await halt();
    if (again) return again;
    built += character;
    state.typing = built;
    paint(built, character, false);
    await sleep(keyGap(human, character, index, answer, tempo));
  }
  await sleep(human ? 70 + Math.random() * 140 : 16 + Math.random() * 24);
  const stop = await halt();
  if (stop) return stop;
  state.typing = "";
  return norm(answerInput()?.value) === norm(answer) ? "ready" : "wait";
}

async function sendReady(answer, token, human) {
  if (!myTurn()) return "hold";
  const late = taken(answer, token);
  if (late) {
    if (answerInput()) await clearAnswer(token, human);
    return late;
  }
  const input = answerInput();
  if (!input || norm(input.value) !== norm(answer)) return "hold";
  let button = null;
  const started = Date.now();
  while (Date.now() - started < 350) {
    if (!myTurn()) return "hold";
    const stolen = taken(answer, token);
    if (stolen) {
      if (answerInput()) await clearAnswer(token, human);
      return stolen;
    }
    button = document.querySelector('button[aria-label="Send answer"]');
    if (button && !button.disabled) break;
    await sleep(16);
  }
  if (!button || button.disabled || !myTurn()) return "hold";
  if (norm(answerInput()?.value) !== norm(answer)) return "hold";
  button.click();
  return "sent";
}

async function clearAnswer(token, human) {
  if (token !== typingAbort) return;
  const input = answerInput();
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  let current = input.value;
  while (current.length && token === typingAbort) {
    current = current.slice(0, -1);
    setter.call(input, current);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    await sleep(human ? 24 + Math.random() * 28 : 6 + Math.random() * 6);
  }
}

function refreshBasePick() {
  const signature = state.prompt + "|" + [...state.said].sort().join(",") + "|" + [...state.burned].sort().join(",");
  if (state.baseSig === signature && state.basePick) return state.basePick;
  state.baseSig = signature;
  state.basePick = wavePicks();
  return state.basePick;
}

function answerFailed(answer) {
  const key = norm(answer);
  if (!key) return false;
  return [...document.querySelectorAll(".pf-say")].some((node) => isWrongBubble(node) && norm(node.textContent) === key);
}

async function keepAnswers() {
  if (state.busy || state.mode === "shadows") return;
  if (!state.pack?.ok) {
    state.status = state.pack?.error || "Still scraping.";
    render();
    return;
  }
  state.busy = true;
  const token = ++typingAbort;
  const human = state.mode !== "adapted";
  let away = 0;
  let sentAnswer = "";
  let sentAt = 0;
  while (token === typingAbort && state.mode !== "shadows" && !(state.mode === "adapted" && holdAuto)) {
    const input = answerInput();
    if (!input) {
      away += 1;
      if (away > 25) break;
      await sleep(100);
      continue;
    }
    away = 0;
    noteSaid();
    const bar = input.value.trim();
    if (bar && state.said.has(norm(bar)) && norm(bar) !== norm(sentAnswer)) {
      state.status = "Someone said " + bar + ".";
      render();
      await clearAnswer(token, human);
      continue;
    }
    const list = answerList();
    if (!list.length) {
      state.status = state.mode === "adapted" ? "No deep cuts or krillions left." : "Every scraped answer in this category is already out.";
      if (bar) await clearAnswer(token, human);
      break;
    }
    const pick = list[0];
    if (norm(bar) !== norm(pick.answer)) {
      state.status = "Typing " + pick.answer;
      render();
      if (bar) await clearAnswer(token, human);
      if (token !== typingAbort || !answerInput()) continue;
      const wrote = await writeAnswer(pick.answer, human, token);
      if (wrote === "said" || wrote === "stopped") continue;
      if (wrote !== "ready") break;
    }
    const failed = sentAnswer && (answerFailed(sentAnswer) || (myTurn() && Date.now() - sentAt > 700));
    if (sentAnswer && !myTurn()) sentAnswer = "";
    else if (failed) sentAnswer = "";
    if (sentAnswer || !myTurn()) {
      const nextStatus = sentAnswer ? "Sent " + sentAnswer + "." : "Holding " + pick.answer + ".";
      if (state.status !== nextStatus) {
        state.status = nextStatus;
        render();
      }
      await sleep(80);
      continue;
    }
    const sent = await sendReady(pick.answer, token, human);
    if (sent === "said" || sent === "stopped") continue;
    if (sent !== "sent") {
      await sleep(80);
      continue;
    }
    state.burned.add(norm(pick.answer));
    sentAnswer = pick.answer;
    sentAt = Date.now();
    state.status = "Sent " + pick.answer + ".";
    render();
  }
  state.busy = false;
  render();
}

function save() {
  if (!extensionAlive()) return;
  chrome.storage.local.set({
    mahora: {
      mode: state.mode,
      tier: state.tier,
      eachTurn: state.eachTurn,
      stream: state.stream,
      open: state.open,
      geminiKey: state.geminiKey,
      groqKey: state.groqKey,
      mistralKey: state.mistralKey,
      libraryOpen: state.libraryOpen,
    },
  }).catch(() => stopExtension());
}

function saveLibrary() {
  if (!extensionAlive()) return;
  chrome.storage.local.set({ mahoraLibrary: state.library }).catch(() => stopExtension());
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
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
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
  sub.textContent = myTurn() ? "your turn" : state.stream || state.eachTurn ? "armed" : "puffer party";
  if (myTurn() || state.stream || state.eachTurn) {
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
      ? "Types the next answer ahead. Sends only while the puffer faces you."
      : state.mode === "adapted"
        ? "Keeps the next deep cut or krillion ready. Sends only while the puffer faces you."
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
      ? state.geminiKey || state.groqKey || state.mistralKey
        ? "Asking a saved model and searching…"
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
      holdAuto = !state.stream;
      save();
      render();
      if (state.stream) keepAnswers();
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
    go.addEventListener("click", () => keepAnswers());
    list.appendChild(go);
    scroll.appendChild(list);
  }

  strip.appendChild(scroll);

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
  strip.appendChild(keyField("Gemini key", "Gemini key saved on this browser", "Paste from aistudio.google.com/apikey", state.geminiKey, (value) => {
    state.geminiKey = value;
  }));
  strip.appendChild(keyField("Groq key", "Groq key saved on this browser", "Paste from console.groq.com", state.groqKey, (value) => {
    state.groqKey = value;
  }));
  strip.appendChild(keyField("Mistral key", "Mistral key saved on this browser", "Paste from console.mistral.ai", state.mistralKey, (value) => {
    state.mistralKey = value;
  }));
  strip.appendChild(libraryBlock());
  shadow.appendChild(strip);
}

function keyField(label, savedLabel, placeholder, value, assign) {
  const row = document.createElement("label");
  row.className = "key";
  row.append(document.createTextNode(value ? savedLabel : label));
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = placeholder;
  input.value = value || "";
  input.addEventListener("input", () => assign(input.value.trim()));
  input.addEventListener("change", () => {
    assign(input.value.trim());
    save();
    if (state.prompt) scrape(state.prompt, true);
  });
  row.appendChild(input);
  return row;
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

function highCount(pack) {
  return ["rare", "deepcut", "krillion"].reduce((sum, id) => sum + ((pack && pack.tiers && pack.tiers[id]) || []).length, 0);
}

function mergeShown(base, extra) {
  const tiers = { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] };
  const seen = new Set();
  for (const tier of TIERS) {
    const names = [...((base && base.tiers && base.tiers[tier.id]) || []), ...((extra && extra.tiers && extra.tiers[tier.id]) || [])];
    for (const name of names) {
      const key = norm(name);
      if (!key || seen.has(key) || state.said.has(key) || state.wrong.has(key)) continue;
      seen.add(key);
      tiers[tier.id].push(name);
    }
  }
  return {
    ok: true,
    topic: (extra && extra.topic) || (base && base.topic) || "",
    source: [base && base.source, extra && extra.source].filter(Boolean).join(" · "),
    tiers,
    partial: false,
  };
}

async function askExtension(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    const text = String(error && error.message || error);
    if (/context invalidated/i.test(text)) stopExtension();
    return { ok: false, error: /context invalidated/i.test(text) ? "Reload this Krillion tab. The extension was updated." : text };
  }
}

let scrapeToken = 0;
async function scrape(prompt, force) {
  if (!prompt) return;
  if (!force && state.loading === prompt) return;
  if (!force && state.scrapeFor === prompt && state.pack?.ok && !state.pack.partial && highCount(state.pack) >= 6) return;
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
  const token = ++scrapeToken;
  const stored = !force && libraryReady(prompt);
  if (stored) {
    state.loading = "";
    state.pack = packFrom(stored);
    state.libraryFocus = norm(prompt);
    state.status = highCount(state.pack) >= 6 ? "From the library." : "From the library. Thinking about the next ones…";
    render();
    if (highCount(state.pack) >= 6) return;
  } else {
    state.pack = null;
    state.status = "Grabbing fast answers…";
    render();
    const fast = await askExtension({ type: "scrape", phase: "fast", prompt, force: !!force });
    if (token !== scrapeToken || state.prompt !== prompt) return;
    if (!fast) {
      state.loading = "";
      state.pack = { ok: false, error: "No reply from the scraper. Reload the extension." };
      state.status = state.pack.error;
      render();
      return;
    }
    if (fast.ok && !fast.partial) {
      state.loading = "";
      state.pack = fast;
      state.status = "Got answers from " + (fast.source || "the library") + ".";
      render();
      return;
    }
    if (fast.ok) {
      state.pack = fast;
      state.loading = "";
      state.status = "Fast answers ready. Thinking about the next ones…";
      render();
    }
  }
  const avoid = state.pack?.ok ? TIERS.flatMap((tier) => state.pack.tiers[tier.id] || []) : [];
  const thought = await askExtension({ type: "scrape", phase: "think", prompt, force: !!force, avoid });
  if (token !== scrapeToken || state.prompt !== prompt) return;
  state.loading = "";
  if (thought?.ok) {
    state.pack = state.pack?.ok ? mergeShown(state.pack, thought) : thought;
    state.baseSig = "";
    state.status = "Added the deeper answers.";
  } else if (!state.pack?.ok) {
    state.pack = thought || { ok: false, error: "Scrape failed." };
    state.status = state.pack.error || "Scrape failed.";
  } else {
    state.status = thought?.error || "Fast answers only. The deeper pass missed.";
  }
  render();
}

let wasEnabled = false;
let holdAuto = false;
function tryAuto() {
  if (state.mode === "shadows" || state.busy) return;
  if (state.mode === "adapted" && holdAuto) return;
  if (!state.pack?.ok || !answerInput() || !answerList().length) return;
  keepAnswers();
}

function tick() {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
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
    }
  }
  wasEnabled = enabled;
  tryAuto();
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
  if (typeof saved.groqKey === "string") state.groqKey = saved.groqKey;
  if (typeof saved.mistralKey === "string") state.mistralKey = saved.mistralKey;
  if (typeof saved.libraryOpen === "boolean") state.libraryOpen = saved.libraryOpen;
  if (Array.isArray(stored.mahoraLibrary)) state.library = stored.mahoraLibrary;
  render();
}).catch(() => stopExtension());

tickTimer = setInterval(tick, 400);
let saidFrame = 0;
saidObserver = new MutationObserver(() => {
  if (!extensionAlive()) {
    stopExtension();
    return;
  }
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
