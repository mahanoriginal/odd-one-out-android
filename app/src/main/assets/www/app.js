(function () {
  "use strict";

  const PALETTE = [
    "#F43F5E", "#8B5CF6", "#06B6D4", "#10B981", "#F59E0B",
    "#EC4899", "#3B82F6", "#14B8A6", "#F97316", "#A855F7",
    "#84CC16", "#E11D48"
  ];

  const ALL_CATEGORIES = [
    "Numbers & Habits",
    "People in This Room",
    "Food & Lifestyle",
    "Pop Culture & Media",
    "Wild & Hypothetical",
    "Spicy & Confessions",
    "Custom"
  ];

  const hasAndroidBridge = typeof window.AndroidBridge !== "undefined";
  const isBrowserGuest =
    !hasAndroidBridge &&
    (window.location.protocol === "http:" || window.location.protocol === "https:");

  // Global App State
  const state = {
    view: isBrowserGuest ? "guest_join" : "home",
    questions: [],
    customQuestions: loadLocal("ooo_custom_questions", []),
    importedQuestions: loadLocal("ooo_imported_questions", []),
    usedIds: new Set(),

    // Pass-and-Play State
    pnp: {
      players: loadLocal("ooo_pnp_players", [
        { id: "p1", name: "Player 1", color: PALETTE[0], score: 0 },
        { id: "p2", name: "Player 2", color: PALETTE[1], score: 0 },
        { id: "p3", name: "Player 3", color: PALETTE[2], score: 0 },
        { id: "p4", name: "Player 4", color: PALETTE[3], score: 0 }
      ]),
      selectedCategories: [], // empty = all
      timerSeconds: 180,
      votingEnabled: true,
      roundNumber: 0,
      pair: null,
      imposterId: null,
      lastImposterId: null,
      turnIndex: 0,
      showingQuestion: false,
      answers: {}, // playerId -> string
      accusedId: null,
      timerLeft: 0,
      timerRunning: false,
      timerHandle: null
    },

    // Hotspot Multiplayer State (Host or Guest)
    net: {
      role: isBrowserGuest ? "guest" : null, // "host" | "guest"
      baseUrl: isBrowserGuest ? "" : "http://127.0.0.1:8080",
      hostInfo: null, // { primaryIp, url, ips, roomCode, qrSvg }
      playerId: null,
      playerName: loadLocal("ooo_my_name", ""),
      lastHostIp: loadLocal("ooo_last_host_ip", "192.168.43.1"),
      serverState: null,
      pollHandle: null,
      draftAnswer: "",
      renderedPhaseKey: ""
    }
  };

  function loadLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveLocal(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function vibrate(ms) {
    try {
      if (hasAndroidBridge) window.AndroidBridge.vibrate(ms);
      else if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initials(name) {
    const s = (name || "?").trim();
    return s.slice(0, 2).toUpperCase();
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? "0" : ""}${r}`;
  }

  // Load all 360 questions synchronously from questions.js (safe on Android WebView file:// & HTTP)
  async function loadQuestions() {
    if (Array.isArray(window.QUESTIONS_DB) && window.QUESTIONS_DB.length > 0) {
      state.questions = window.QUESTIONS_DB;
    } else {
      try {
        const res = await fetch("questions.json");
        const data = await res.json();
        state.questions = Array.isArray(data) ? data : [];
      } catch (e) {
        state.questions = [];
      }
    }
    render();
  }

  function getAllQuestions() {
    return state.questions.concat(state.customQuestions, state.importedQuestions);
  }

  // =========================================================
  // AI QUESTION IMPORT / EXPORT
  // =========================================================
  function normalizeQuestionText(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function pairKey(q) {
    return normalizeQuestionText(q.majority) + "||" + normalizeQuestionText(q.imposter);
  }

  // Parse an import file's text. Returns {added, duplicates, invalid} and
  // appends new pairs to state.importedQuestions (persisted).
  function importQuestionsFromText(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      // Tolerate AI output wrapped in markdown fences / surrounding prose:
      // grab the outermost [...] array if present.
      const start = text.indexOf("[");
      const end = text.lastIndexOf("]");
      if (start === -1 || end <= start) throw new Error("No JSON array found in file.");
      data = JSON.parse(text.slice(start, end + 1));
    }
    const items = Array.isArray(data)
      ? data
      : data && Array.isArray(data.questions)
        ? data.questions
        : null;
    if (!items) throw new Error("File must be a JSON array of question pairs.");

    const seen = new Set(getAllQuestions().map(pairKey));
    let added = 0, duplicates = 0, invalid = 0;
    for (const item of items) {
      if (!item || typeof item !== "object") { invalid++; continue; }
      const majority = String(item.majority || item.main || "").trim();
      const imposter = String(item.imposter || item.odd || "").trim();
      if (!majority || !imposter || normalizeQuestionText(majority) === normalizeQuestionText(imposter)) {
        invalid++;
        continue;
      }
      const pair = {
        id: 20000 + Date.now() + added,
        category: String(item.category || "Custom").trim() || "Custom",
        majority,
        imposter
      };
      const key = pairKey(pair);
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      state.importedQuestions.push(pair);
      added++;
    }
    if (added > 0) saveLocal("ooo_imported_questions", state.importedQuestions);
    return { added, duplicates, invalid };
  }

  function copyTextToClipboard(text) {
    const fallback = () => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (_) {}
      document.body.removeChild(ta);
      return ok;
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallback());
    }
    return Promise.resolve(fallback());
  }

  function buildAiPrompt() {
    const existing = getAllQuestions().map((q) => "- " + q.majority).join("\n");
    return [
      "You are creating question pairs for the party game \"Odd One Out\".",
      "",
      "How the game works: every player secretly receives a question and writes an answer.",
      "All players get the SAME \"majority\" question, except ONE imposter who gets a different",
      "\"imposter\" question. Then all answers are revealed together and everyone must find",
      "whose answer does not fit the majority question.",
      "",
      "CRITICAL RULE: the majority and imposter questions must produce answers of the SAME",
      "TYPE and similar range, so the imposter's answer blends in. Examples:",
      "- both answers are numbers (\"How many hours do you sleep?\" / \"How many hours are you on your phone?\")",
      "- both answers are colors, both are names of people, both are foods, both are places,",
      "  both are yes/no, both are a rating from 1 to 10, both are a year, etc.",
      "If the answer types differ, the imposter is instantly obvious and the pair is useless.",
      "The two questions must still be clearly different questions, not rewordings of each other.",
      "",
      "Create 50 NEW question pairs. Family-friendly, funny, easy to answer quickly, varied",
      "categories (use categories like \"Numbers & Habits\", \"Food & Lifestyle\",",
      "\"Pop Culture & Media\", \"People in This Room\", \"Wild & Hypothetical\", or your own).",
      "",
      "Reply with ONLY a JSON array, no explanation, no markdown fences, in exactly this format:",
      '[{"category":"Numbers & Habits","majority":"...","imposter":"..."}]',
      "",
      "Do NOT repeat or closely reword any of these existing majority questions:",
      existing
    ].join("\n");
  }

  function exportQuestions() {
    const data = getAllQuestions().map((q) => ({
      category: q.category || "Custom",
      majority: q.majority,
      imposter: q.imposter
    }));
    const text = JSON.stringify(data, null, 2);
    // Android WebView silently drops Blob downloads (no DownloadListener for
    // blob: URLs), so in the app go straight to the clipboard.
    if (hasAndroidBridge) {
      copyTextToClipboard(text).then((ok) =>
        showToast(ok ? "Exported " + data.length + " pairs — copied to clipboard, paste into a .json file." : "Export failed.")
      );
      return;
    }
    let downloaded = false;
    try {
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "odd-one-out-questions.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      downloaded = true;
    } catch (_) {}
    if (downloaded) {
      showToast("Exported " + data.length + " question pairs.");
    } else {
      copyTextToClipboard(text).then((ok) =>
        showToast(ok ? "Download unavailable — questions copied to clipboard." : "Export failed.")
      );
    }
  }

  // Android Back Button Hook
  window.handleAndroidBack = function () {
    if (state.view === "home") return "EXIT";
    goBack();
    return "HANDLED";
  };

  function goBack() {
    stopPnpTimer();
    if (state.view === "pnp_setup" || state.view === "custom_questions" || state.view === "how_to_play") {
      state.view = "home";
      render();
      return;
    }
    if (state.view === "pnp_turn" || state.view === "pnp_reveal" || state.view === "pnp_result") {
      state.view = "pnp_setup";
      render();
      return;
    }
    if (state.view === "guest_join") {
      if (isBrowserGuest) return;
      state.view = "home";
      render();
      return;
    }
    if (state.view === "net_room") {
      stopPolling();
      if (state.net.role === "host" && hasAndroidBridge) {
        window.AndroidBridge.stopHostServer();
      }
      state.net.playerId = null;
      state.net.serverState = null;
      state.view = isBrowserGuest ? "guest_join" : "home";
      render();
      return;
    }
    state.view = "home";
    render();
  }

  document.getElementById("btn-back").addEventListener("click", goBack);

  function setTopbar(title, showBack, badge) {
    document.getElementById("topbar-title").textContent = title;
    document.getElementById("btn-back").classList.toggle("hidden", !showBack);
    document.getElementById("topbar-badge").textContent = badge || "";
  }

  // =========================================================
  // RENDER ROUTER
  // =========================================================
  function render() {
    const root = document.getElementById("view-root");
    switch (state.view) {
      case "home":
        setTopbar("ODD ONE OUT", false, `${getAllQuestions().length} Pairs`);
        renderHome(root);
        break;
      case "how_to_play":
        setTopbar("HOW TO PLAY", true, "");
        renderHowToPlay(root);
        break;
      case "custom_questions":
        setTopbar("CUSTOM QUESTIONS", true, `${state.customQuestions.length} Added`);
        renderCustomQuestions(root);
        break;
      case "pnp_setup":
        setTopbar("PASS & PLAY", true, `${state.pnp.players.length} Players`);
        renderPnpSetup(root);
        break;
      case "pnp_turn":
        setTopbar(`ROUND ${state.pnp.roundNumber}`, true, `Turn ${state.pnp.turnIndex + 1}/${state.pnp.players.length}`);
        renderPnpTurn(root);
        break;
      case "pnp_reveal":
        setTopbar(`ROUND ${state.pnp.roundNumber} · DEFEND`, true, "Pass & Play");
        renderPnpReveal(root);
        break;
      case "pnp_result":
        setTopbar(`ROUND ${state.pnp.roundNumber} · RESULT`, true, "Pass & Play");
        renderPnpResult(root);
        break;
      case "host_setup":
        setTopbar("HOST HOTSPOT", true, "Local Server");
        renderHostSetup(root);
        break;
      case "guest_join":
        setTopbar("JOIN ROOM", !isBrowserGuest, "Hotspot");
        renderGuestJoin(root);
        break;
      case "net_room":
        renderNetRoom(root);
        break;
    }
  }

  // =========================================================
  // HOME SCREEN
  // =========================================================
  function renderHome(root) {
    root.innerHTML = `
      <div class="hero">
        <div class="hero-badge">Offline Social Deduction</div>
        <h1>ODD ONE OUT</h1>
        <p>Everyone gets the same question—except one Imposter with a sneaky twist. Reveal all answers, defend yours, and catch the liar.</p>
      </div>

      <button class="mode-card" id="go-pnp">
        <div class="mode-icon violet">📱</div>
        <div>
          <div class="mode-title">Pass &amp; Play</div>
          <div class="mode-desc">One phone, 3–12 players. Built-in privacy screens so nobody peeks at your question.</div>
        </div>
      </button>

      <button class="mode-card" id="go-host">
        <div class="mode-icon rose">📡</div>
        <div>
          <div class="mode-title">Host Hotspot Room</div>
          <div class="mode-desc">Turn on your hotspot &amp; host locally. Friends scan a QR code in their browser—no app needed!</div>
        </div>
      </button>

      <button class="mode-card" id="go-join">
        <div class="mode-icon cyan">🔗</div>
        <div>
          <div class="mode-title">Join Hotspot Room</div>
          <div class="mode-desc">Connected to a friend's hotspot or Wi-Fi? Enter their IP to play from your own phone.</div>
        </div>
      </button>

      <div class="spacer-sm"></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="go-rules">📖 How to Play</button>
        <button class="btn btn-secondary" id="go-custom">✨ Custom Qs</button>
      </div>

      <div class="spacer-sm"></div>
      <div class="card">
        <div class="section-title">🤖 AI Questions</div>
        <p class="muted" id="ai-count">${state.questions.length} built-in + ${state.importedQuestions.length} imported</p>
        <div class="btn-row">
          <button class="btn btn-secondary" id="ai-import">📥 Import questions</button>
          <button class="btn btn-secondary" id="ai-export">📤 Export questions</button>
        </div>
        <div class="spacer-sm"></div>
        <div class="btn-row">
          <button class="btn btn-secondary" id="ai-prompt">🤖 Copy AI prompt</button>
          <button class="btn btn-secondary" id="ai-clear">🗑 Clear imported</button>
        </div>
        <input type="file" id="ai-file" accept=".json,.txt,application/json,text/plain" class="hidden" />
      </div>
    `;

    document.getElementById("go-pnp").onclick = () => {
      vibrate(15);
      state.view = "pnp_setup";
      render();
    };
    document.getElementById("go-host").onclick = () => {
      vibrate(15);
      state.view = "host_setup";
      render();
    };
    document.getElementById("go-join").onclick = () => {
      vibrate(15);
      state.view = "guest_join";
      render();
    };
    document.getElementById("go-rules").onclick = () => {
      state.view = "how_to_play";
      render();
    };
    document.getElementById("go-custom").onclick = () => {
      state.view = "custom_questions";
      render();
    };
    const aiFile = document.getElementById("ai-file");
    document.getElementById("ai-import").onclick = () => aiFile.click();
    aiFile.onchange = () => {
      const file = aiFile.files && aiFile.files[0];
      aiFile.value = "";
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const r = importQuestionsFromText(String(reader.result || ""));
          vibrate(20);
          showToast(`Added ${r.added} new, skipped ${r.duplicates} duplicates, ${r.invalid} invalid`);
          render();
        } catch (e) {
          showToast("Import failed: " + e.message);
        }
      };
      reader.onerror = () => showToast("Could not read that file.");
      reader.readAsText(file);
    };
    document.getElementById("ai-export").onclick = () => exportQuestions();
    document.getElementById("ai-prompt").onclick = () => {
      copyTextToClipboard(buildAiPrompt()).then((ok) =>
        showToast(ok ? "AI prompt copied — paste it into any AI chat." : "Copy failed.")
      );
    };
    document.getElementById("ai-clear").onclick = () => {
      if (!state.importedQuestions.length) {
        showToast("No imported questions to clear.");
        return;
      }
      if (confirm(`Delete all ${state.importedQuestions.length} imported questions? Built-in and custom pairs stay.`)) {
        state.importedQuestions = [];
        saveLocal("ooo_imported_questions", state.importedQuestions);
        showToast("Imported questions cleared.");
        render();
      }
    };
  }

  function renderHowToPlay(root) {
    root.innerHTML = `
      <div class="card">
        <h3 style="margin-top:0">1. Secret Questions</h3>
        <p class="muted">Every player sees a question and types an answer. Everyone gets the exact same question—except <strong>one random Imposter</strong>, who gets a subtly different question with a similar answer range.</p>
        <h3>2. Reveal &amp; Defend</h3>
        <p class="muted">Once everyone submits, the <strong>Majority Question</strong> and <strong>every player's answer</strong> appear together on one screen. Now everyone has to defend their answer out loud!</p>
        <h3>3. Catch the Imposter</h3>
        <p class="muted">Did someone answer "11" to how many hours they sleep because their secret question was actually about phone screen time? Interrogate them, vote, and reveal the Imposter!</p>
        <h3>📡 Playing via Hotspot (Zero Internet)</h3>
        <p class="muted">One player turns on their phone's <strong>Mobile Hotspot</strong> (or connects everyone to the same Wi-Fi) and taps <strong>Host Hotspot Room</strong>. Everyone else connects to that hotspot and either scans the QR code in Chrome/Safari or taps <strong>Join Hotspot Room</strong> in the app.</p>
      </div>
    `;
  }

  function renderCustomQuestions(root) {
    const listHtml = state.customQuestions.length
      ? state.customQuestions
          .map(
            (q, i) => `
        <div class="card" style="padding:12px">
          <div style="font-size:0.88rem;margin-bottom:5px"><strong style="color:#34D399">Majority:</strong> ${esc(q.majority)}</div>
          <div style="font-size:0.88rem;margin-bottom:8px"><strong style="color:#FDA4AF">Imposter:</strong> ${esc(q.imposter)}</div>
          <button class="btn btn-secondary btn-sm" data-del-cq="${i}">Delete</button>
        </div>`
          )
          .join("")
      : `<p class="muted">No custom question pairs yet. Add your own inside jokes above!</p>`;

    root.innerHTML = `
      <div class="card">
        <div class="section-title">Add a Custom Pair</div>
        <label class="field-label">Majority Question</label>
        <input id="cq-maj" class="input" placeholder="e.g., How many hours do you sleep?" />
        <div class="spacer-sm"></div>
        <label class="field-label">Imposter Question (Similar Answer Range!)</label>
        <input id="cq-imp" class="input" placeholder="e.g., How many hours are you on your phone?" />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="cq-add">Add Question Pair</button>
      </div>
      <div class="section-title">Your Custom Pairs (${state.customQuestions.length})</div>
      ${listHtml}
    `;

    document.getElementById("cq-add").onclick = () => {
      const maj = document.getElementById("cq-maj").value.trim();
      const imp = document.getElementById("cq-imp").value.trim();
      if (!maj || !imp) {
        showToast("Enter both the Majority and Imposter questions.");
        return;
      }
      state.customQuestions.push({
        id: 10000 + Date.now(),
        category: "Custom",
        majority: maj,
        imposter: imp
      });
      saveLocal("ooo_custom_questions", state.customQuestions);
      vibrate(20);
      showToast("Custom question pair saved!");
      render();
    };

    root.querySelectorAll("[data-del-cq]").forEach((btn) => {
      btn.onclick = () => {
        const idx = parseInt(btn.getAttribute("data-del-cq"), 10);
        state.customQuestions.splice(idx, 1);
        saveLocal("ooo_custom_questions", state.customQuestions);
        render();
      };
    });
  }

  // =========================================================
  // PASS & PLAY MODE
  // =========================================================
  function renderPnpSetup(root) {
    const pnp = state.pnp;
    const availCats = ALL_CATEGORIES.filter(
      (c) => c !== "Custom" || state.customQuestions.length > 0
    );

    root.innerHTML = `
      <div class="card">
        <div class="section-title">Players (3–12)</div>
        <div class="input-row">
          <input id="pnp-new-name" class="input" maxlength="20" placeholder="Enter player name..." />
          <button class="btn btn-primary btn-sm" id="pnp-add-btn">+ Add</button>
        </div>
        <div class="player-list">
          ${pnp.players
            .map(
              (p, i) => `
            <div class="player-row">
              <div class="player-left">
                <div class="avatar" style="background:${p.color}">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
                ${p.score > 0 ? `<span class="tag tag-amber">${p.score} pts</span>` : ""}
              </div>
              <button class="icon-btn" style="width:32px;height:32px;font-size:0.9rem" data-rm-p="${i}">✕</button>
            </div>`
            )
            .join("")}
        </div>
      </div>

      <div class="card">
        <div class="section-title">Categories (Tap to Filter · None = All ${getAllQuestions().length})</div>
        <div class="chip-grid">
          ${availCats
            .map((cat) => {
              const active = pnp.selectedCategories.includes(cat);
              return `<button class="chip ${active ? "active" : ""}" data-cat="${esc(cat)}">${esc(cat)}</button>`;
            })
            .join("")}
        </div>
      </div>

      <div class="card">
        <div class="section-title">Round Settings</div>
        <label class="field-label">Discussion Timer</label>
        <div class="chip-grid" style="margin-bottom:14px">
          ${[
            [0, "Off"],
            [120, "2 Min"],
            [180, "3 Min"],
            [300, "5 Min"]
          ]
            .map(
              ([sec, lbl]) =>
                `<button class="chip ${pnp.timerSeconds === sec ? "active" : ""}" data-timer="${sec}">${lbl}</button>`
            )
            .join("")}
        </div>
        <label class="field-label">Scoreboard &amp; Group Accusation</label>
        <div class="chip-grid">
          <button class="chip ${pnp.votingEnabled ? "active" : ""}" id="pnp-vote-on">Enabled</button>
          <button class="chip ${!pnp.votingEnabled ? "active" : ""}" id="pnp-vote-off">Casual (No Scores)</button>
        </div>
      </div>

      <button class="btn btn-primary" id="pnp-start" ${pnp.players.length < 3 ? "disabled" : ""}>
        🚀 Start Round ${pnp.roundNumber + 1}
      </button>
    `;

    const nameInput = document.getElementById("pnp-new-name");
    const addPlayer = () => {
      const val = nameInput.value.trim();
      if (!val) return;
      if (pnp.players.length >= 12) {
        showToast("Maximum 12 players!");
        return;
      }
      if (pnp.players.some((p) => p.name.toLowerCase() === val.toLowerCase())) {
        showToast("That name is already in the room.");
        return;
      }
      pnp.players.push({
        id: "p" + Date.now() + Math.floor(Math.random() * 999),
        name: val,
        color: PALETTE[pnp.players.length % PALETTE.length],
        score: 0
      });
      saveLocal("ooo_pnp_players", pnp.players);
      vibrate(15);
      render();
    };

    document.getElementById("pnp-add-btn").onclick = addPlayer;
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") addPlayer();
    });

    root.querySelectorAll("[data-rm-p]").forEach((btn) => {
      btn.onclick = () => {
        const idx = parseInt(btn.getAttribute("data-rm-p"), 10);
        pnp.players.splice(idx, 1);
        saveLocal("ooo_pnp_players", pnp.players);
        render();
      };
    });

    root.querySelectorAll("[data-cat]").forEach((btn) => {
      btn.onclick = () => {
        const c = btn.getAttribute("data-cat");
        const idx = pnp.selectedCategories.indexOf(c);
        if (idx >= 0) pnp.selectedCategories.splice(idx, 1);
        else pnp.selectedCategories.push(c);
        render();
      };
    });

    root.querySelectorAll("[data-timer]").forEach((btn) => {
      btn.onclick = () => {
        pnp.timerSeconds = parseInt(btn.getAttribute("data-timer"), 10);
        render();
      };
    });

    document.getElementById("pnp-vote-on").onclick = () => {
      pnp.votingEnabled = true;
      render();
    };
    document.getElementById("pnp-vote-off").onclick = () => {
      pnp.votingEnabled = false;
      render();
    };

    document.getElementById("pnp-start").onclick = () => startPnpRound();
  }

  function startPnpRound() {
    const pnp = state.pnp;
    if (pnp.players.length < 3) {
      showToast("Add at least 3 players first!");
      return;
    }
    const all = getAllQuestions();
    let pool = pnp.selectedCategories.length
      ? all.filter((q) => pnp.selectedCategories.includes(q.category))
      : all;
    if (!pool.length) pool = all;

    let avail = pool.filter((q) => !state.usedIds.has(q.id));
    if (!avail.length) {
      state.usedIds.clear();
      avail = pool;
    }
    const picked = avail[Math.floor(Math.random() * avail.length)];
    state.usedIds.add(picked.id);

    let impPool = pnp.players;
    if (pnp.players.length > 3 && pnp.lastImposterId) {
      impPool = pnp.players.filter((p) => p.id !== pnp.lastImposterId);
    }
    const imp = impPool[Math.floor(Math.random() * impPool.length)];

    pnp.pair = picked;
    pnp.imposterId = imp.id;
    pnp.lastImposterId = imp.id;
    pnp.turnIndex = 0;
    pnp.showingQuestion = false;
    pnp.answers = {};
    pnp.accusedId = null;
    pnp.roundNumber += 1;

    vibrate(25);
    state.view = "pnp_turn";
    render();
  }

  function renderPnpTurn(root) {
    const pnp = state.pnp;
    const player = pnp.players[pnp.turnIndex];

    if (!pnp.showingQuestion) {
      root.innerHTML = `
        <div class="card handoff-box">
          <div class="handoff-avatar" style="background:${player.color}">${esc(initials(player.name))}</div>
          <div class="muted" style="text-transform:uppercase;font-weight:800;letter-spacing:1px">Pass the Phone To</div>
          <div class="handoff-name">${esc(player.name)}</div>
          <div class="handoff-sub">Make sure nobody else is peeking at your screen!</div>
          <button class="btn btn-primary" id="pnp-reveal-q">👁️ Tap to See My Question</button>
        </div>
      `;
      document.getElementById("pnp-reveal-q").onclick = () => {
        vibrate(15);
        pnp.showingQuestion = true;
        render();
      };
      return;
    }

    const qText =
      player.id === pnp.imposterId ? pnp.pair.imposter : pnp.pair.majority;

    root.innerHTML = `
      <div class="card card-accent question-card">
        <span class="tag tag-violet">${esc(pnp.pair.category)}</span>
        <div class="question-text">${esc(qText)}</div>
      </div>

      <div class="card">
        <label class="field-label">${esc(player.name)}'s Answer</label>
        <textarea id="pnp-ans-input" class="textarea" maxlength="200" placeholder="Type your honest (or convincing) answer..."></textarea>
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="pnp-lock-ans">🔒 Lock In Answer</button>
      </div>
    `;

    const ansEl = document.getElementById("pnp-ans-input");
    setTimeout(() => ansEl.focus(), 80);

    document.getElementById("pnp-lock-ans").onclick = () => {
      const val = ansEl.value.trim();
      if (!val) {
        showToast("Please type an answer before locking in!");
        return;
      }
      pnp.answers[player.id] = val;
      vibrate(25);
      if (pnp.turnIndex + 1 < pnp.players.length) {
        pnp.turnIndex += 1;
        pnp.showingQuestion = false;
        render();
      } else {
        startPnpReveal();
      }
    };
  }

  function startPnpReveal() {
    const pnp = state.pnp;
    stopPnpTimer();
    pnp.timerLeft = pnp.timerSeconds;
    pnp.timerRunning = pnp.timerSeconds > 0;
    state.view = "pnp_reveal";
    render();
    if (pnp.timerRunning) {
      pnp.timerHandle = setInterval(() => {
        if (!pnp.timerRunning) return;
        pnp.timerLeft -= 1;
        const el = document.getElementById("pnp-timer-val");
        if (el) {
          el.textContent = formatTime(pnp.timerLeft);
          el.classList.toggle("urgent", pnp.timerLeft <= 20);
        }
        if (pnp.timerLeft <= 0) {
          stopPnpTimer();
          vibrate(80);
          showToast("⏰ Time's up! Cast your accusation!");
        }
      }, 1000);
    }
  }

  function stopPnpTimer() {
    if (state.pnp.timerHandle) {
      clearInterval(state.pnp.timerHandle);
      state.pnp.timerHandle = null;
    }
    state.pnp.timerRunning = false;
  }

  function renderPnpReveal(root) {
    const pnp = state.pnp;
    const timerHtml =
      pnp.timerSeconds > 0
        ? `
      <div class="timer-bar">
        <div>
          <div style="font-size:0.72rem;font-weight:800;color:var(--text-muted);text-transform:uppercase">Defense Timer</div>
          <div id="pnp-timer-val" class="timer-val ${pnp.timerLeft <= 20 ? "urgent" : ""}">${formatTime(pnp.timerLeft)}</div>
        </div>
        <button class="btn btn-secondary btn-sm" id="pnp-toggle-timer">${pnp.timerRunning ? "Pause" : "Resume"}</button>
      </div>`
        : "";

    root.innerHTML = `
      <div class="card card-accent question-card" style="padding:18px 16px">
        <span class="tag tag-green">MAJORITY QUESTION</span>
        <div class="question-text" style="font-size:1.22rem">${esc(pnp.pair.majority)}</div>
      </div>

      ${timerHtml}

      <div class="section-title">
        All Answers ${pnp.votingEnabled ? "· Tap Who the Group Accuses" : "· Defend Your Answer Out Loud!"}
      </div>

      <div class="answers-grid">
        ${pnp.players
          .map(
            (p) => `
          <div class="answer-card ${pnp.votingEnabled ? "votable" : ""} ${pnp.accusedId === p.id ? "selected" : ""}" data-accuse="${p.id}">
            <div class="answer-header">
              <div class="player-left">
                <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.78rem">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
              </div>
              ${pnp.accusedId === p.id ? `<span class="tag tag-rose">Accused</span>` : ""}
            </div>
            <div class="answer-body">${esc(pnp.answers[p.id] || "")}</div>
          </div>`
          )
          .join("")}
      </div>

      <button class="btn btn-danger" id="pnp-reveal-imp">
        🎭 Reveal the Imposter
      </button>
    `;

    const toggleBtn = document.getElementById("pnp-toggle-timer");
    if (toggleBtn) {
      toggleBtn.onclick = () => {
        pnp.timerRunning = !pnp.timerRunning;
        toggleBtn.textContent = pnp.timerRunning ? "Pause" : "Resume";
      };
    }

    if (pnp.votingEnabled) {
      root.querySelectorAll("[data-accuse]").forEach((card) => {
        card.onclick = () => {
          vibrate(12);
          const id = card.getAttribute("data-accuse");
          pnp.accusedId = pnp.accusedId === id ? null : id;
          render();
        };
      });
    }

    document.getElementById("pnp-reveal-imp").onclick = () => {
      stopPnpTimer();
      vibrate(45);
      if (pnp.votingEnabled && pnp.accusedId) {
        if (pnp.accusedId === pnp.imposterId) {
          pnp.players.forEach((p) => {
            if (p.id !== pnp.imposterId) p.score += 1;
          });
        } else {
          const imp = pnp.players.find((p) => p.id === pnp.imposterId);
          if (imp) imp.score += 2;
        }
        saveLocal("ooo_pnp_players", pnp.players);
      }
      state.view = "pnp_result";
      render();
    };
  }

  function renderPnpResult(root) {
    const pnp = state.pnp;
    const imp = pnp.players.find((p) => p.id === pnp.imposterId);
    const caught = pnp.votingEnabled && pnp.accusedId === pnp.imposterId;
    const sorted = [...pnp.players].sort((a, b) => b.score - a.score);

    root.innerHTML = `
      <div class="card card-danger" style="text-align:center;padding:24px 16px">
        <span class="tag tag-rose">THE IMPOSTER WAS</span>
        <div class="handoff-avatar" style="background:${imp.color};margin-top:14px;width:68px;height:68px;font-size:1.7rem">${esc(initials(imp.name))}</div>
        <div style="font-size:1.75rem;font-weight:900;margin-bottom:4px">${esc(imp.name)}</div>
        <div class="muted">Answered: <strong style="color:#fff">"${esc(pnp.answers[imp.id])}"</strong></div>
        ${
          pnp.votingEnabled && pnp.accusedId
            ? `<div style="margin-top:10px"><span class="tag ${caught ? "tag-green" : "tag-rose"}">${
                caught ? "Group Caught Them! (+1 Crew)" : "Imposter Escaped! (+2 Imposter)"
              }</span></div>`
            : ""
        }
      </div>

      <div class="compare-box">
        <div class="compare-item maj">
          <div class="compare-label" style="color:#34D399">Majority Question</div>
          <div class="compare-q">${esc(pnp.pair.majority)}</div>
        </div>
        <div class="compare-item imp">
          <div class="compare-label" style="color:#FDA4AF">${esc(imp.name)}'s Secret Imposter Question</div>
          <div class="compare-q">${esc(pnp.pair.imposter)}</div>
        </div>
      </div>

      ${
        pnp.votingEnabled
          ? `
        <div class="card">
          <div class="section-title">Scoreboard</div>
          <div class="player-list">
            ${sorted
              .map(
                (p, idx) => `
              <div class="player-row">
                <div class="player-left">
                  <span style="font-weight:800;color:var(--text-muted);width:20px">#${idx + 1}</span>
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                  <div class="player-name">${esc(p.name)}</div>
                </div>
                <span class="tag tag-amber">${p.score} pts</span>
              </div>`
              )
              .join("")}
          </div>
        </div>`
          : ""
      }

      <div class="btn-row">
        <button class="btn btn-secondary" id="pnp-back-setup">Players</button>
        <button class="btn btn-primary" id="pnp-next-round">Next Round →</button>
      </div>
    `;

    document.getElementById("pnp-back-setup").onclick = () => {
      state.view = "pnp_setup";
      render();
    };
    document.getElementById("pnp-next-round").onclick = () => startPnpRound();
  }

  // =========================================================
  // HOTSPOT MULTIPLAYER: HOST SETUP & GUEST JOIN
  // =========================================================
  function renderHostSetup(root) {
    root.innerHTML = `
      <div class="card">
        <div class="section-title">Host a Local Hotspot Room</div>
        <p class="muted" style="margin-top:0">
          Turn on your phone's <strong>Mobile Hotspot</strong> (or connect everyone to the same Wi-Fi). No internet needed! Friends will scan a QR code to play right in their browser.
        </p>
        <label class="field-label">Your Player Name</label>
        <input id="host-name" class="input" maxlength="20" value="${esc(state.net.playerName)}" placeholder="Enter your name..." />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="btn-launch-host">📡 Start Hotspot Server</button>
      </div>
    `;

    document.getElementById("btn-launch-host").onclick = async () => {
      const name = document.getElementById("host-name").value.trim();
      if (!name) {
        showToast("Please enter your name first.");
        return;
      }
      if (!hasAndroidBridge) {
        showToast("Hosting requires the Android app!");
        return;
      }
      state.net.playerName = name;
      saveLocal("ooo_my_name", name);

      const raw = window.AndroidBridge.startHostServer();
      const info = JSON.parse(raw);
      if (!info.ok) {
        showToast("Error: " + (info.error || "Failed to start server"));
        return;
      }
      state.net.role = "host";
      state.net.baseUrl = "http://127.0.0.1:" + info.port;
      state.net.hostInfo = info;

      // Sync custom + imported questions in background: with 1000+ imported
      // questions, sequential uploads must never block entering the room.
      (async () => {
        for (const cq of state.customQuestions.concat(state.importedQuestions)) {
          try {
            await apiPost("/api/add_custom_question", {
              majority: cq.majority,
              imposter: cq.imposter
            });
          } catch (_) {}
        }
      })();

      // Join own room as host
      try {
        const res = await apiPost("/api/join", { name, isHost: true });
        state.net.playerId = res.playerId;
        state.net.serverState = res.state;
        state.net.renderedPhaseKey = "";
        state.view = "net_room";
        vibrate(25);
        startPolling();
        render();
      } catch (e) {
        showToast("Could not connect to local server: " + e.message);
      }
    };
  }

  function renderGuestJoin(root) {
    root.innerHTML = `
      <div class="hero" style="padding:10px 4px 16px">
        <div class="hero-badge">Hotspot Multiplayer</div>
        <h1 style="font-size:1.85rem">JOIN THE ROOM</h1>
        <p>Connect to the Host's Mobile Hotspot or Wi-Fi, then enter your name to jump in.</p>
      </div>

      <div class="card">
        ${
          !isBrowserGuest
            ? `
          <label class="field-label">Host IP Address</label>
          <input id="guest-ip" class="input" value="${esc(state.net.lastHostIp)}" placeholder="e.g., 192.168.43.1" />
          <div class="spacer-sm"></div>`
            : ""
        }
        <label class="field-label">Your Name</label>
        <input id="guest-name" class="input" maxlength="20" value="${esc(state.net.playerName)}" placeholder="Enter your name..." />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="btn-join-room">🚀 Join Room</button>
      </div>
    `;

    document.getElementById("btn-join-room").onclick = async () => {
      const name = document.getElementById("guest-name").value.trim();
      if (!name) {
        showToast("Please enter your name.");
        return;
      }
      state.net.playerName = name;
      saveLocal("ooo_my_name", name);

      if (!isBrowserGuest) {
        let ip = document.getElementById("guest-ip").value.trim();
        if (!ip) {
          showToast("Enter the Host's IP address.");
          return;
        }
        ip = ip.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        state.net.lastHostIp = ip;
        saveLocal("ooo_last_host_ip", ip);
        state.net.baseUrl = ip.includes(":") ? "http://" + ip : "http://" + ip + ":8080";
      } else {
        state.net.baseUrl = "";
      }

      try {
        const res = await apiPost("/api/join", { name, isHost: false });
        state.net.role = "guest";
        state.net.playerId = res.playerId;
        state.net.serverState = res.state;
        state.net.renderedPhaseKey = "";
        state.view = "net_room";
        vibrate(25);
        startPolling();
        render();
      } catch (e) {
        showToast("Can't reach Host! Make sure you're on their Hotspot.");
      }
    };
  }

  // =========================================================
  // NETWORK API & LIVE POLLING
  // =========================================================
  async function apiGet(path) {
    const res = await fetch(state.net.baseUrl + path, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function apiPost(path, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    let res;
    try {
      res = await fetch(state.net.baseUrl + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function startPolling() {
    stopPolling();
    state.net.pollHandle = setInterval(async () => {
      if (state.view !== "net_room" || !state.net.playerId) return;
      try {
        const st = await apiGet(`/api/state?playerId=${encodeURIComponent(state.net.playerId)}`);
        const prev = state.net.serverState;
        state.net.serverState = st;

        if (!st.isInRoom) {
          stopPolling();
          showToast("You were removed from the room.");
          state.view = isBrowserGuest ? "guest_join" : "home";
          render();
          return;
        }

        // Preserve textarea input while user is typing during ANSWERING!
        const activeTag = document.activeElement ? document.activeElement.id : "";
        const phaseChanged =
          !prev ||
          prev.phase !== st.phase ||
          prev.roundNumber !== st.roundNumber;

        if (phaseChanged) {
          state.net.draftAnswer = "";
          vibrate(20);
          render();
        } else if (activeTag === "net-ans-input") {
          // Only update the progress counter without wiping the textarea
          const prog = document.getElementById("net-ans-progress");
          if (prog) {
            const done = st.players.filter((p) => p.hasAnswered).length;
            prog.textContent = `${done} / ${st.players.length} locked in`;
          }
        } else {
          render();
        }
      } catch (_) {}
    }, 1100);
  }

  function stopPolling() {
    if (state.net.pollHandle) {
      clearInterval(state.net.pollHandle);
      state.net.pollHandle = null;
    }
  }

  // =========================================================
  // HOTSPOT ROOM LIVE VIEWS
  // =========================================================
  function renderNetRoom(root) {
    const st = state.net.serverState;
    if (!st) {
      root.innerHTML = `<div class="card" style="text-align:center">Connecting...</div>`;
      return;
    }
    const isHost = st.isHost;
    setTopbar(
      st.phase === "LOBBY" ? `ROOM ${st.roomCode}` : `ROUND ${st.roundNumber}`,
      true,
      isHost ? "HOST" : "GUEST"
    );

    if (st.phase === "LOBBY") {
      renderNetLobby(root, st, isHost);
    } else if (st.phase === "ANSWERING") {
      renderNetAnswering(root, st, isHost);
    } else if (st.phase === "REVEAL") {
      renderNetReveal(root, st, isHost);
    } else if (st.phase === "RESULT") {
      renderNetResult(root, st, isHost);
    }
  }

  function renderNetLobby(root, st, isHost) {
    const hostInfo = state.net.hostInfo;
    const hostInviteHtml =
      isHost && hostInfo
        ? `
      <div class="card card-accent" style="text-align:center">
        <div class="section-title" style="color:#C4B5FD">Invite Friends on Your Hotspot</div>
        <div class="qr-wrap">${hostInfo.qrSvg}</div>
        <div class="muted">Friends scan this QR or open in Chrome/Safari:</div>
        <div class="url-box">${esc(hostInfo.url)}</div>
        ${
          hostInfo.ips && hostInfo.ips.length > 1
            ? `<div class="muted" style="font-size:0.76rem">Other IPs: ${hostInfo.ips.map((ip) => esc(ip + ":8080")).join(" · ")}</div>`
            : ""
        }
        <div class="spacer-sm"></div>
        <button class="btn btn-secondary btn-sm" id="btn-refresh-ip">🔄 Refresh Hotspot IP</button>
      </div>`
        : `
      <div class="card card-accent" style="text-align:center">
        <span class="tag tag-green">Connected to Room ${esc(st.roomCode)}</span>
        <div style="font-size:1.15rem;font-weight:800;margin-top:10px">Waiting for Host to start the round...</div>
      </div>`;

    const playersHtml = st.players
      .map(
        (p) => `
      <div class="player-row">
        <div class="player-left">
          <div class="avatar" style="background:${p.color}">${esc(initials(p.name))}</div>
          <div class="player-name">${esc(p.name)}</div>
          ${p.isHost ? `<span class="tag tag-violet">Host</span>` : ""}
          ${p.score > 0 ? `<span class="tag tag-amber">${p.score} pts</span>` : ""}
        </div>
        ${
          isHost && !p.isHost
            ? `<button class="icon-btn" style="width:30px;height:30px;font-size:0.85rem" data-kick="${p.id}">✕</button>`
            : ""
        }
      </div>`
      )
      .join("");

    const hostControlsHtml = isHost
      ? `
      <div class="card">
        <div class="section-title">Categories (None = All ${st.totalQuestions})</div>
        <div class="chip-grid" style="margin-bottom:14px">
          ${ALL_CATEGORIES.map((cat) => {
            const active = (st.selectedCategories || []).includes(cat);
            return `<button class="chip ${active ? "active" : ""}" data-net-cat="${esc(cat)}">${esc(cat)}</button>`;
          }).join("")}
        </div>
        <label class="field-label">In-App Voting &amp; Scoreboard</label>
        <div class="chip-grid">
          <button class="chip ${st.votingEnabled ? "active" : ""}" id="net-vote-on">Enabled</button>
          <button class="chip ${!st.votingEnabled ? "active" : ""}" id="net-vote-off">Casual</button>
        </div>
      </div>

      <button class="btn btn-primary" id="btn-net-start" ${st.players.length < 3 ? "disabled" : ""}>
        🚀 Start Round (${st.players.length} Players)
      </button>
      ${st.players.length < 3 ? `<p class="muted" style="text-align:center;margin-top:8px">Need at least 3 players in the room to start.</p>` : ""}`
      : "";

    root.innerHTML = `
      ${hostInviteHtml}
      <div class="card">
        <div class="section-title">Players in Room (${st.players.length}/12)</div>
        <div class="player-list">${playersHtml}</div>
      </div>
      ${hostControlsHtml}
    `;

    const refBtn = document.getElementById("btn-refresh-ip");
    if (refBtn && hasAndroidBridge) {
      refBtn.onclick = () => {
        const info = JSON.parse(window.AndroidBridge.getNetworkInfo());
        state.net.hostInfo = Object.assign({}, state.net.hostInfo, info);
        showToast("Refreshed IP: " + info.primaryIp);
        render();
      };
    }

    root.querySelectorAll("[data-kick]").forEach((btn) => {
      btn.onclick = async () => {
        await apiPost("/api/kick", { targetId: btn.getAttribute("data-kick") });
      };
    });

    root.querySelectorAll("[data-net-cat]").forEach((btn) => {
      btn.onclick = async () => {
        const c = btn.getAttribute("data-net-cat");
        const cats = [...(st.selectedCategories || [])];
        const idx = cats.indexOf(c);
        if (idx >= 0) cats.splice(idx, 1);
        else cats.push(c);
        await apiPost("/api/settings", { categories: cats });
      };
    });

    const vOn = document.getElementById("net-vote-on");
    const vOff = document.getElementById("net-vote-off");
    if (vOn) vOn.onclick = () => apiPost("/api/settings", { votingEnabled: true });
    if (vOff) vOff.onclick = () => apiPost("/api/settings", { votingEnabled: false });

    const startBtn = document.getElementById("btn-net-start");
    if (startBtn) {
      startBtn.onclick = async () => {
        try {
          await apiPost("/api/start", {});
          vibrate(25);
        } catch (e) {
          showToast(e.message);
        }
      };
    }
  }

  function renderNetAnswering(root, st, isHost) {
    const doneCount = st.players.filter((p) => p.hasAnswered).length;
    const alreadySubmitted = Boolean(st.myAnswer);

    if (!alreadySubmitted) {
      root.innerHTML = `
        <div class="card card-accent question-card">
          <span class="tag tag-violet">${esc(st.category)}</span>
          <div class="question-text">${esc(st.myQuestion)}</div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <label class="field-label" style="margin:0">Your Secret Answer</label>
            <span id="net-ans-progress" class="tag tag-green">${doneCount} / ${st.players.length} locked in</span>
          </div>
          <textarea id="net-ans-input" class="textarea" maxlength="200" placeholder="Type your answer...">${esc(state.net.draftAnswer)}</textarea>
          <div class="spacer-md"></div>
          <button class="btn btn-primary" id="btn-net-submit">🔒 Lock In Answer</button>
        </div>
      `;

      const inp = document.getElementById("net-ans-input");
      inp.addEventListener("input", () => {
        state.net.draftAnswer = inp.value;
      });

      document.getElementById("btn-net-submit").onclick = async () => {
        const val = inp.value.trim();
        if (!val) {
          showToast("Please type an answer first.");
          return;
        }
        try {
          const updated = await apiPost("/api/answer", {
            playerId: state.net.playerId,
            answer: val
          });
          state.net.serverState = updated;
          state.net.draftAnswer = "";
          vibrate(25);
          render();
        } catch (e) {
          showToast(e.message);
        }
      };
      return;
    }

    root.innerHTML = `
      <div class="card card-success" style="text-align:center;padding:22px 16px">
        <span class="tag tag-green">Answer Locked In!</span>
        <div style="font-size:1.2rem;font-weight:800;margin:10px 0 4px">"${esc(st.myAnswer)}"</div>
        <div class="muted">Waiting for everyone else (${doneCount} / ${st.players.length} submitted)...</div>
      </div>

      <div class="card">
        <div class="section-title">Submission Status</div>
        <div class="player-list">
          ${st.players
            .map(
              (p) => `
            <div class="player-row">
              <div class="player-left">
                <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
              </div>
              <span class="tag ${p.hasAnswered ? "tag-green" : "tag-amber"}">${p.hasAnswered ? "✓ Ready" : "Typing..."}</span>
            </div>`
            )
            .join("")}
        </div>
      </div>

      ${
        isHost
          ? `<button class="btn btn-secondary" id="btn-force-reveal">⚡ Force Reveal Answers Now</button>`
          : ""
      }
    `;

    const forceBtn = document.getElementById("btn-force-reveal");
    if (forceBtn) {
      forceBtn.onclick = () => apiPost("/api/force_reveal", {});
    }
  }

  function renderNetReveal(root, st, isHost) {
    const votedCount = st.players.filter((p) => p.hasVoted).length;

    root.innerHTML = `
      <div class="card card-accent question-card" style="padding:18px 16px">
        <span class="tag tag-green">MAJORITY QUESTION</span>
        <div class="question-text" style="font-size:1.22rem">${esc(st.majorityQuestion)}</div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div class="section-title" style="margin:0">
          All Answers ${st.votingEnabled ? "· Tap Suspect to Vote" : "· Defend Out Loud!"}
        </div>
        ${st.votingEnabled ? `<span class="tag tag-amber">${votedCount}/${st.players.length} Voted</span>` : ""}
      </div>

      <div class="answers-grid">
        ${st.players
          .map((p) => {
            const isMyVote = st.myVote === p.id;
            const isMe = p.id === state.net.playerId;
            const canVote = st.votingEnabled && !isMe;
            return `
            <div class="answer-card ${canVote ? "votable" : ""} ${isMyVote ? "selected" : ""}" ${canVote ? `data-vote="${p.id}"` : ""}>
              <div class="answer-header">
                <div class="player-left">
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.78rem">${esc(initials(p.name))}</div>
                  <div class="player-name">${esc(p.name)} ${isMe ? "(You)" : ""}</div>
                </div>
                ${isMyVote ? `<span class="tag tag-rose">Your Vote</span>` : ""}
              </div>
              <div class="answer-body">${esc(p.answer || "")}</div>
            </div>`;
          })
          .join("")}
      </div>

      ${
        isHost
          ? `<button class="btn btn-danger" id="btn-net-reveal-imp">🎭 Reveal the Imposter</button>`
          : `<div class="muted" style="text-align:center">Defend your answer! Host will reveal the Imposter when discussion ends.</div>`
      }
    `;

    root.querySelectorAll("[data-vote]").forEach((card) => {
      card.onclick = async () => {
        vibrate(15);
        const targetId = card.getAttribute("data-vote");
        const updated = await apiPost("/api/vote", {
          playerId: state.net.playerId,
          targetId
        });
        state.net.serverState = updated;
        render();
      };
    });

    const revBtn = document.getElementById("btn-net-reveal-imp");
    if (revBtn) {
      revBtn.onclick = async () => {
        vibrate(45);
        await apiPost("/api/reveal_imposter", {});
      };
    }
  }

  function renderNetResult(root, st, isHost) {
    const imp = st.players.find((p) => p.id === st.imposterId) || {
      name: st.imposterName,
      color: "#F43F5E",
      answer: ""
    };
    const sorted = [...st.players].sort((a, b) => b.score - a.score);

    root.innerHTML = `
      <div class="card card-danger" style="text-align:center;padding:24px 16px">
        <span class="tag tag-rose">THE IMPOSTER WAS</span>
        <div class="handoff-avatar" style="background:${imp.color};margin-top:14px;width:68px;height:68px;font-size:1.7rem">${esc(initials(imp.name))}</div>
        <div style="font-size:1.75rem;font-weight:900;margin-bottom:4px">${esc(imp.name)}</div>
        <div class="muted">Answered: <strong style="color:#fff">"${esc(imp.answer)}"</strong></div>
        ${
          st.votingEnabled
            ? `<div style="margin-top:10px"><span class="tag ${st.imposterCaught ? "tag-green" : "tag-rose"}">${
                st.imposterCaught ? "Imposter Caught! (+1 Crew)" : "Imposter Escaped! (+2 Imposter)"
              }</span></div>`
            : ""
        }
      </div>

      <div class="compare-box">
        <div class="compare-item maj">
          <div class="compare-label" style="color:#34D399">Majority Question</div>
          <div class="compare-q">${esc(st.majorityQuestion)}</div>
        </div>
        <div class="compare-item imp">
          <div class="compare-label" style="color:#FDA4AF">${esc(imp.name)}'s Secret Imposter Question</div>
          <div class="compare-q">${esc(st.imposterQuestion)}</div>
        </div>
      </div>

      ${
        st.votingEnabled
          ? `
        <div class="card">
          <div class="section-title">Votes &amp; Scoreboard</div>
          <div class="player-list">
            ${sorted
              .map(
                (p, idx) => `
              <div class="player-row">
                <div class="player-left">
                  <span style="font-weight:800;color:var(--text-muted);width:20px">#${idx + 1}</span>
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                  <div>
                    <div class="player-name">${esc(p.name)}</div>
                    ${p.voteTargetName ? `<div style="font-size:0.74rem;color:var(--text-muted)">Voted: ${esc(p.voteTargetName)}</div>` : ""}
                  </div>
                </div>
                <span class="tag tag-amber">${p.score} pts</span>
              </div>`
              )
              .join("")}
          </div>
        </div>`
          : ""
      }

      ${
        isHost
          ? `
        <div class="btn-row">
          <button class="btn btn-secondary" id="btn-net-lobby">Lobby</button>
          <button class="btn btn-primary" id="btn-net-next">Next Round →</button>
        </div>`
          : `<div class="muted" style="text-align:center">Waiting for Host to start the next round...</div>`
      }
    `;

    const lobbyBtn = document.getElementById("btn-net-lobby");
    const nextBtn = document.getElementById("btn-net-next");
    if (lobbyBtn) lobbyBtn.onclick = () => apiPost("/api/back_to_lobby", {});
    if (nextBtn) nextBtn.onclick = () => apiPost("/api/start", {});
  }

  // Boot
  loadQuestions();
})();
