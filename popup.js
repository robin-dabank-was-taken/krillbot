let library = [];
let live = { prompt: "", inMatch: false };
let focus = "";
let status = "";
let writing = false;
let dirty = false;
let renderedFocus = null;
let listScroll = 0;
let entryScroll = 0;
let libraryQuery = "";
let stickScroll = false;

const app = document.querySelector("#app");

function blankTiers() {
  return { plankton: [], schooler: [], rare: [], deepcut: [], krillion: [] };
}

function findEntry(prompt) {
  const key = norm(prompt);
  return library.find((entry) => norm(entry.prompt) === key) || null;
}

function countAnswers(entry) {
  return TIERS.reduce((sum, tier) => sum + ((entry.tiers && entry.tiers[tier.id] || []).length), 0);
}

function editing() {
  const active = document.activeElement;
  return !!(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
}

async function load() {
  const stored = await chrome.storage.local.get(["mahoraLibrary", "mahoraLive"]);
  library = Array.isArray(stored.mahoraLibrary) ? stored.mahoraLibrary : [];
  live = stored.mahoraLive || { prompt: "", inMatch: false };
  if (library.some((entry) => spreadEntry(entry) || trimEntry(entry))) await persist();
  render();
}

async function persist() {
  writing = true;
  library = library.slice(0, LIBRARY_CATEGORIES);
  await chrome.storage.local.set({ mahoraLibrary: library });
  writing = false;
}

function ensureEntry(prompt) {
  let entry = findEntry(prompt);
  if (entry) return entry;
  entry = {
    prompt,
    topic: "",
    source: "Edited",
    tiers: blankTiers(),
    at: Date.now(),
  };
  library = [entry, ...library].slice(0, LIBRARY_CATEGORIES);
  return entry;
}

function button(className, text) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}

function render() {
  const current = app.querySelector("main");
  if (current && renderedFocus !== null) {
    if (renderedFocus) entryScroll = current.scrollTop;
    else listScroll = current.scrollTop;
  }
  if (focus && focus !== renderedFocus) entryScroll = 0;
  const top = stickScroll ? 0 : focus ? entryScroll : listScroll;
  if (stickScroll) {
    if (focus) entryScroll = 0;
    else listScroll = 0;
    stickScroll = false;
  }
  const searching = document.activeElement && document.activeElement.classList.contains("library-search");
  app.replaceChildren();
  const header = document.createElement("header");
  const image = document.createElement("img");
  image.src = "icons/icon48.png";
  image.alt = "";
  const titles = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = "MAHORABOT";
  const sub = document.createElement("span");
  sub.textContent = "Library";
  titles.append(name, sub);
  header.append(image, titles);
  const main = document.createElement("main");
  if (live.inMatch && live.prompt) {
    const banner = document.createElement("p");
    banner.className = "live";
    banner.textContent = "Live match · " + live.prompt;
    banner.addEventListener("click", () => {
      focus = norm(live.prompt);
      render();
    });
    main.appendChild(banner);
  }
  main.appendChild(searchField());
  const needle = norm(libraryQuery);
  if (!focus) {
    const add = button("go", "New category");
    add.addEventListener("click", () => {
      focus = "new";
      render();
    });
    main.appendChild(add);
    const shown = library.filter((entry) => libraryMatches(entry, libraryQuery));
    if (!library.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "Nothing saved yet.";
      main.appendChild(empty);
    } else if (!shown.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = "No matches.";
      main.appendChild(empty);
    }
    for (const entry of shown) {
      const node = button("row", "");
      const label = document.createElement("b");
      label.textContent = entry.prompt || "Untitled";
      const tag = document.createElement("em");
      tag.textContent = String(countAnswers(entry));
      node.append(label, tag);
      node.addEventListener("click", () => {
        focus = norm(entry.prompt);
        render();
      });
      main.appendChild(node);
    }
  } else {
    const entry = focus === "new" ? null : findEntry(focus);
    const head = document.createElement("div");
    head.className = "back";
    const back = button("", "←");
    back.title = "Back to library";
    back.addEventListener("click", () => {
      focus = "";
      render();
    });
    const prompt = document.createElement("input");
    prompt.value = entry ? entry.prompt : "";
    prompt.placeholder = "Category";
    head.append(back, prompt);
    main.appendChild(head);
    const lists = {};
    const promptHit = !needle || norm((entry && entry.prompt) || "").includes(needle);
    for (const tier of TIERS) {
      lists[tier.id] = ((entry && entry.tiers && entry.tiers[tier.id]) || []).slice();
      const shown = lists[tier.id]
        .map((answer, index) => ({ answer, index }))
        .filter((item) => promptHit || norm(item.answer).includes(needle));
      if (needle && !promptHit && !shown.length) continue;
      const label = document.createElement("p");
      label.className = "tier";
      label.textContent = tier.label;
      label.style.color = tier.color;
      main.appendChild(label);
      shown.forEach(({ answer, index }) => {
        const row = document.createElement("div");
        row.className = "entry";
        const field = document.createElement("input");
        field.value = answer;
        const tierPick = document.createElement("select");
        for (const choice of TIERS) {
          const option = document.createElement("option");
          option.value = choice.id;
          option.textContent = choice.label;
          if (choice.id === tier.id) option.selected = true;
          tierPick.appendChild(option);
        }
        const remove = button("", "×");
        const commit = async () => {
          const current = focus === "new" ? ensureEntry(prompt.value.trim()) : findEntry(focus);
          if (!current) return;
          const clean = libraryName(field.value);
          const from = current.tiers[tier.id] || (current.tiers[tier.id] = []);
          const destination = tierPick.value;
          if (!clean) from.splice(index, 1);
          else if (destination !== tier.id) {
            from.splice(index, 1);
            const next = current.tiers[destination] || (current.tiers[destination] = []);
            if (!next.some((item) => sameText(item, clean))) next.push(clean);
          } else from[index] = clean;
          makeRoom(current, destination === tier.id ? tier.id : destination);
          current.at = Date.now();
          focus = norm(current.prompt);
          await persist();
          render();
        };
        field.addEventListener("change", commit);
        tierPick.addEventListener("change", commit);
        remove.addEventListener("click", () => {
          field.value = "";
          commit();
        });
        row.append(field, tierPick, remove);
        main.appendChild(row);
      });
      const adder = document.createElement("div");
      adder.className = "add";
      const field = document.createElement("input");
      field.placeholder = "Add " + tier.label;
      const go = button("go", "Add");
      const submit = async () => {
        const named = prompt.value.replace(/\s+/g, " ").trim();
        if (named.length < 2) {
          status = "Name the category first.";
          render();
          return;
        }
        const clean = libraryName(field.value);
        if (!clean) {
          status = field.value.trim().length > 25 ? "No shortcut for that long answer." : "Enter an answer.";
          render();
          return;
        }
        const current = ensureEntry(named);
        const list = current.tiers[tier.id] || (current.tiers[tier.id] = []);
        if (!list.some((item) => sameText(item, clean))) {
          list.push(clean);
          makeRoom(current, tier.id);
        }
        current.at = Date.now();
        focus = norm(current.prompt);
        status = "Added " + clean + ".";
        await persist();
        render();
      };
      go.addEventListener("click", submit);
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") submit();
      });
      adder.append(field, go);
      main.appendChild(adder);
    }
    const save = button("go", "Save category");
    save.addEventListener("click", async () => {
      const named = prompt.value.replace(/\s+/g, " ").trim();
      if (named.length < 2) {
        status = "Name the category first.";
        render();
        return;
      }
      const current = entry || ensureEntry(named);
      if (norm(current.prompt) !== norm(named)) {
        library = library.filter((item) => item !== current && norm(item.prompt) !== norm(named));
        current.prompt = named;
        library = [current, ...library].slice(0, LIBRARY_CATEGORIES);
      }
      settleEntry(current);
      current.at = Date.now();
      focus = norm(named);
      status = "Saved " + named + ".";
      await persist();
      render();
    });
    main.appendChild(save);
    if (entry) {
      const del = button("", "Delete category");
      del.addEventListener("click", async () => {
        library = library.filter((item) => norm(item.prompt) !== norm(entry.prompt));
        focus = "";
        status = "Removed " + entry.prompt + ".";
        await persist();
        render();
      });
      main.appendChild(del);
    }
  }
  const note = document.createElement("p");
  note.className = "status";
  note.textContent = status;
  app.append(header, main, note);
  main.scrollTop = top;
  requestAnimationFrame(() => {
    main.scrollTop = top;
  });
  renderedFocus = focus;
  if (searching) {
    const next = app.querySelector("input.library-search");
    if (next) {
      next.focus();
      const end = next.value.length;
      next.setSelectionRange(end, end);
    }
  }
}

function searchField() {
  const input = document.createElement("input");
  input.type = "search";
  input.className = "library-search";
  input.placeholder = "Search library";
  input.value = libraryQuery;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.addEventListener("input", () => {
    libraryQuery = input.value;
    stickScroll = true;
    render();
  });
  return input;
}

function sameText(a, b) {
  return norm(a) === norm(b);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.mahoraLive) live = changes.mahoraLive.newValue || { prompt: "", inMatch: false };
  if (changes.mahoraLibrary) {
    library = Array.isArray(changes.mahoraLibrary.newValue) ? changes.mahoraLibrary.newValue : [];
  }
  if (!changes.mahoraLive && !changes.mahoraLibrary) return;
  if (writing) return;
  if (editing()) {
    dirty = true;
    return;
  }
  render();
});

document.addEventListener("focusout", () => {
  setTimeout(() => {
    if (!dirty || editing()) return;
    dirty = false;
    render();
  }, 0);
});

load();
