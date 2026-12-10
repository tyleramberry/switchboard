/* Switchboard UI. Vanilla JS, no framework, no build step. */
(function () {
  "use strict";

  // ---------- token: taken from ?token= once, kept in sessionStorage, removed from the URL ----------
  var params = new URLSearchParams(location.search);
  var TOKEN = params.get("token") || sessionStorage.getItem("sb-token") || "";
  // ?embed=inbox (legacy) or ?embed=1 (clean embed target): frameless Inbox only, sized for the
  // Hermes Desktop plugin pane / iframe.
  var EMBED_PARAM = params.get("embed");
  var EMBED = EMBED_PARAM === "inbox" || EMBED_PARAM === "1";
  if (params.get("token")) {
    sessionStorage.setItem("sb-token", TOKEN);
    history.replaceState(null, "", location.pathname + (EMBED ? "?embed=" + EMBED_PARAM : "") + location.hash);
  }
  if (EMBED) document.documentElement.classList.add("embed");

  // ---------- icons (1.5px stroke) ----------
  var ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    memory: '<path d="M5 4h10l4 4v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M14 4v5h5"/><path d="M8 13h8M8 17h5"/>',
    handoff: '<path d="M4 12h12"/><path d="M12 6l6 6-6 6"/><path d="M20 4v16"/>',
    skills: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
    secrets: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.2"/>',
    harness: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><path d="M7 9l2 2-2 2M12 13h4"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    minus: '<path d="M6 12h12"/>',
    commit: '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M14 9l2 2"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.01"/>',
    play: '<path d="M7 5l12 7-12 7z"/>',
    inbox: '<path d="M4 13l2.5-8h11L20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13h4.5l1 2.5h5l1-2.5H20"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    pin: '<path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z"/><path d="M12 14v6"/>',
    activity: '<path d="M3 12h4l2.5-7 4 14 2.5-7H21"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  };
  function icon(name) { return '<span class="icon"><svg viewBox="0 0 24 24">' + (ICONS[name] || "") + "</svg></span>"; }
  function hydrateIcons(root) {
    (root || document).querySelectorAll("[data-icon]").forEach(function (el) {
      el.innerHTML = '<svg viewBox="0 0 24 24">' + (ICONS[el.getAttribute("data-icon")] || "") + "</svg>";
      el.classList.add("icon");
      el.removeAttribute("data-icon");
    });
  }

  // ---------- helpers ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function api(method, path, body) {
    var opt = { method: method, headers: { "x-switchboard-token": TOKEN } };
    if (body !== undefined) { opt.headers["content-type"] = "application/json"; opt.body = JSON.stringify(body); }
    return fetch(path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }

  var toastTimer;
  function toast(msg, isErr) {
    var t = $("#toast");
    t.textContent = msg;
    t.className = "toast" + (isErr ? " err" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isErr ? 6000 : 2600);
  }
  function fail(e) { toast(e.message || String(e), true); }

  /** Safe markdown: escape everything first, then add a small set of tags. */
  function md(src) {
    var lines = esc(src).split("\n");
    var out = [], inCode = false, list = null, para = [];
    function inline(s) {
      return s
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    }
    function flushPara() { if (para.length) { out.push("<p>" + inline(para.join(" ")) + "</p>"); para = []; } }
    function flushList() { if (list) { out.push("</" + list + ">"); list = null; } }
    lines.forEach(function (l) {
      if (/^```/.test(l)) { flushPara(); flushList(); out.push(inCode ? "</code></pre>" : "<pre><code>"); inCode = !inCode; return; }
      if (inCode) { out.push(l + "\n"); return; }
      var m;
      if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) { flushPara(); flushList(); out.push("<h" + m[1].length + ">" + inline(m[2]) + "</h" + m[1].length + ">"); return; }
      if ((m = /^\s*[-*]\s+(.*)$/.exec(l))) { flushPara(); if (list !== "ul") { flushList(); out.push("<ul>"); list = "ul"; } out.push("<li>" + inline(m[1]) + "</li>"); return; }
      if ((m = /^\s*\d+\.\s+(.*)$/.exec(l))) { flushPara(); if (list !== "ol") { flushList(); out.push("<ol>"); list = "ol"; } out.push("<li>" + inline(m[1]) + "</li>"); return; }
      if ((m = /^&gt;\s?(.*)$/.exec(l))) { flushPara(); flushList(); out.push("<blockquote>" + inline(m[1]) + "</blockquote>"); return; }
      if (/^---+$/.test(l.trim())) { flushPara(); flushList(); out.push("<hr>"); return; }
      if (!l.trim()) { flushPara(); flushList(); return; }
      para.push(l);
    });
    flushPara(); flushList();
    if (inCode) out.push("</code></pre>");
    return out.join("");
  }
  function snippet(s) { return esc(s).replace(/\[([^\]]*)\]/g, "<mark>$1</mark>"); }
  function diffHtml(d) {
    return '<pre class="diff">' + String(d).split("\n").map(function (l) {
      var c = /^\+\+\+|^---/.test(l) ? "hunk" : l[0] === "+" ? "add" : l[0] === "-" ? "del" : l[0] === "@" ? "hunk" : "";
      return '<span class="' + c + '">' + esc(l) + "</span>";
    }).join("") + "</pre>";
  }
  function pill(text, kind) { return '<span class="pill ' + (kind || "") + '"><span class="dot"></span>' + esc(text) + "</span>"; }
  function yesNo(v) { return v ? '<span class="check" title="yes">' + icon("check") + "</span>" : '<span class="cross" title="no">' + icon("minus") + "</span>"; }
  function splitList(s) { return String(s || "").split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }

  // ---------- modal ----------
  function openModal(title, html, onMount) {
    $("#modal-title").textContent = title;
    $("#modal-body").innerHTML = html;
    hydrateIcons($("#modal-body"));
    $("#modal").hidden = false;
    if (onMount) onMount($("#modal-body"));
    var first = $("#modal-body input, #modal-body textarea");
    if (first) first.focus();
  }
  function closeModal() { $("#modal").hidden = true; $("#modal-body").innerHTML = ""; }
  $("#modal-close").addEventListener("click", closeModal);
  $("#modal").addEventListener("mousedown", function (e) { if (e.target.id === "modal") closeModal(); });

  // ---------- theme ----------
  function syncThemeLabel() {
    var dark = document.documentElement.getAttribute("data-theme") === "dark";
    $("#theme-label").textContent = dark ? "Light" : "Dark";
    var b = $("#theme-toggle .icon");
    if (b) b.innerHTML = '<svg viewBox="0 0 24 24">' + ICONS[dark ? "sun" : "moon"] + "</svg>";
  }
  $("#theme-toggle").addEventListener("click", function () {
    var next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("sb-theme", next); } catch (e) { /* ignore */ }
    syncThemeLabel();
  });

  // ---------- nav ----------
  var SECTIONS = [
    { id: "inbox", label: "Inbox", icon: "inbox" },
    { id: "todos", label: "Tasks", icon: "check" },
    { id: "dashboard", label: "Dashboard", icon: "dashboard" },
    { id: "memory", label: "Memory", icon: "memory" },
    { id: "handoffs", label: "Handoffs", icon: "handoff" },
    { id: "skills", label: "Skills", icon: "skills" },
    { id: "secrets", label: "Secrets", icon: "secrets" },
    { id: "harnesses", label: "Harnesses", icon: "harness" },
    { id: "activity", label: "Activity", icon: "activity" },
  ];
  var counts = {};
  function renderNav() {
    var cur = route().section;
    $("#nav").innerHTML = SECTIONS.map(function (s) {
      var c = counts[s.id];
      return '<a href="#/' + s.id + '" class="' + (cur === s.id ? "active" : "") + '">' + icon(s.icon) + "<span>" + s.label + "</span>" +
        (c != null ? '<span class="count">' + c + "</span>" : "") + "</a>";
    }).join("");
  }
  function route() {
    var h = location.hash.replace(/^#\/?/, "");
    var i = h.indexOf("/");
    var section = i === -1 ? h : h.slice(0, i);
    var arg = i === -1 ? "" : decodeURIComponent(h.slice(i + 1));
    if (EMBED) section = "inbox";
    if (!SECTIONS.some(function (s) { return s.id === section; })) section = "dashboard";
    return { section: section, arg: arg };
  }
  function go(section, arg) { location.hash = "#/" + section + (arg ? "/" + encodeURIComponent(arg) : ""); }

  // ---------- narrow-window nav drawer (<= 900px) ----------
  function openDrawer() {
    var sb = $(".sidebar");
    if (sb) sb.classList.add("open");
    var bd = $("#sidebar-backdrop");
    if (bd) bd.hidden = false;
  }
  function closeDrawer() {
    var sb = $(".sidebar");
    if (sb) sb.classList.remove("open");
    var bd = $("#sidebar-backdrop");
    if (bd) bd.hidden = true;
  }
  $("#menu-btn").addEventListener("click", openDrawer);
  $("#sidebar-backdrop").addEventListener("click", closeDrawer);
  // Navigating (via the nav links) closes the drawer.
  $("#nav").addEventListener("click", function (e) { if (e.target.closest("a")) closeDrawer(); });

  function setPage(title, actionsHtml) {
    $("#page-title").textContent = title;
    $("#topbar-actions").innerHTML = actionsHtml || "";
    hydrateIcons($("#topbar-actions"));
  }

  // ---------- git commit (the only path to a Home commit) ----------
  var gitState = null;
  function commitButton() {
    var n = gitState && gitState.repo ? gitState.changes.length : 0;
    var label = !gitState || !gitState.repo ? "Not a git repo" : n ? "Commit changes (" + n + ")" : "No changes";
    return '<button class="btn" id="commit-btn" ' + (n ? "" : "disabled") + ">" + icon("commit") + "<span>" + label + "</span></button>";
  }
  function refreshGit() {
    return api("GET", "/api/git").then(function (g) {
      gitState = g;
      var b = $("#commit-btn");
      if (b) { b.outerHTML = commitButton(); bindCommit(); }
    }).catch(function () {});
  }
  function bindCommit() {
    var b = $("#commit-btn");
    if (!b) return;
    b.addEventListener("click", function () {
      var list = (gitState.changes || []).map(function (c) {
        return '<li><span class="tag">' + esc(c.status) + '</span><span class="mono small grow">' + esc(c.path) + "</span></li>";
      }).join("");
      openModal("Commit changes to Home",
        '<div class="stack"><div class="card"><ul class="list">' + list + "</ul></div>" +
        '<label class="field">Message<input type="text" id="commit-msg" value="Update Home from Switchboard UI"></label>' +
        '<div class="modal-foot"><button class="btn" id="c-cancel">Cancel</button><button class="btn primary" id="c-go">Commit</button></div></div>',
        function (root) {
          $("#c-cancel", root).onclick = closeModal;
          $("#c-go", root).onclick = function () {
            api("POST", "/api/commit", { message: $("#commit-msg", root).value }).then(function (r) {
              closeModal(); toast("Committed " + r.commit); gitState = r.git; render();
            }).catch(fail);
          };
        });
    });
  }
  function headerWithCommit(title, extra) {
    setPage(title, (extra || "") + commitButton());
    bindCommit();
  }

  // ---------- views ----------
  var view = $("#view");

  function viewDashboard() {
    headerWithCommit("Dashboard", '<button class="btn" id="dash-refresh">' + icon("refresh") + "<span>Refresh</span></button>");
    $("#dash-refresh").onclick = render;
    view.innerHTML = '<div class="faint">Loading</div>';
    return api("GET", "/api/dashboard").then(function (d) {
      gitState = d.git;
      $("#home-path").textContent = d.home;
      $("#home-path").title = d.home;
      counts = { inbox: d.inboxOpenCount, todos: d.counts.todos, memory: d.counts.notes, handoffs: d.counts.handoffs, skills: d.counts.skills, secrets: d.counts.secrets };
      renderNav();
      headerWithCommit("Dashboard", '<button class="btn" id="dash-refresh">' + icon("refresh") + "<span>Refresh</span></button>");
      $("#dash-refresh").onclick = render;
      var pinKind = d.pin === "pinned" ? "ok" : d.pin === "tampered" ? "err" : "warn";
      var errs = d.doctor.filter(function (f) { return f.severity === "error"; }).length;
      var warns = d.doctor.filter(function (f) { return f.severity === "warning"; }).length;
      var stat = function (label, value, href) { return '<a class="stat" href="' + href + '"><div class="label">' + label + '</div><div class="value">' + value + "</div></a>"; };
      var attention = d.attention.length
        ? d.attention.map(function (a) {
          return '<li class="clickable" data-kind="' + esc(a.kind) + '" data-target="' + esc(a.target || "") + '">' + icon("alert") +
            '<span class="grow">' + esc(a.message) + '</span><span class="tag">' + esc(a.kind) + "</span></li>";
        }).join("")
        : '<li class="empty">Nothing needs attention.</li>';
      var findings = d.doctor.length
        ? d.doctor.map(function (f) {
          return '<div class="finding"><span class="sev ' + f.severity + '">' + f.severity + '</span><div class="grow"><div>' +
            (f.secret ? '<span class="mono">' + esc(f.secret) + "</span>: " : "") + esc(f.message) + '</div><div class="faint small">' + esc(f.hint) + "</div></div></div>";
        }).join("")
        : '<div class="empty">Doctor found no problems.</div>';
      var changes = !d.git.repo
        ? '<div class="empty">Home is not a git repository.</div>'
        : d.git.changes.length
          ? '<ul class="list">' + d.git.changes.slice(0, 30).map(function (c) {
            return '<li><span class="tag">' + esc(c.status) + '</span><span class="mono small">' + esc(c.path) + "</span></li>";
          }).join("") + "</ul>"
          : '<div class="empty">Working tree clean.</div>';
      view.innerHTML =
        '<div class="stack content-narrow">' +
        '<div class="stats">' + stat("Inbox", d.inboxOpenCount, "#/inbox") + stat("Notes", d.counts.notes, "#/memory") + stat("Handoffs", d.counts.handoffs, "#/handoffs") +
        stat("Skills", d.counts.skills, "#/skills") + stat("Secrets", d.counts.secrets, "#/secrets") +
        stat("Harnesses wired", d.counts.harnesses, "#/harnesses") + stat("Open tasks", d.counts.todos, "#/todos") + "</div>" +
        '<div class="card"><div class="card-head"><h3>Needs attention</h3><span class="sub">' + d.attention.length + '</span></div><ul class="list" id="attn">' + attention + "</ul></div>" +
        '<div class="grid-2">' +
        '<div class="card"><div class="card-head"><h3>Doctor</h3><div class="right">' + pill("manifest " + d.pin, pinKind) +
        pill(errs + " errors", errs ? "err" : "ok") + pill(warns + " warnings", warns ? "warn" : "") + "</div></div>" + findings + "</div>" +
        '<div class="card"><div class="card-head"><h3>Home git status</h3><span class="sub">' + (d.git.repo ? d.git.changes.length + " changed" : "") + "</span></div>" + changes + "</div>" +
        "</div></div>";
      $$("#attn li[data-kind]").forEach(function (li) {
        li.onclick = function () {
          var k = li.getAttribute("data-kind"), t = li.getAttribute("data-target");
          if (k === "inbox") go("inbox");
          else if (k === "duplicate") go("memory", t);
          else if (k === "secret" || k === "manifest") go("secrets");
          else if (k === "skill") go("skills", t);
          else if (k === "harness") go("harnesses");
        };
      });
    });
  }

  // memory
  var memState = { q: "", type: "", selected: "", editing: false };
  function noteForm(n) {
    n = n || { title: "", body: "", type: "note", tags: [], source: "" };
    return '<div class="stack">' +
      '<label class="field">Title<input type="text" id="n-title" value="' + esc(n.title) + '"></label>' +
      '<div class="form-grid"><label class="field">Type<select id="n-type">' +
      ["note", "handoff", "decision", "preference", "reference"].concat(["note", "handoff", "decision", "preference", "reference"].indexOf(n.type) === -1 ? [n.type] : [])
        .map(function (t) { return "<option" + (t === n.type ? " selected" : "") + ">" + esc(t) + "</option>"; }).join("") +
      '</select></label><label class="field">Tags <span class="field-hint">comma separated</span><input type="text" id="n-tags" value="' + esc((n.tags || []).join(", ")) + '"></label></div>' +
      '<label class="field">Body <span class="field-hint">markdown; never paste secret values (the server refuses them)</span><textarea class="code" id="n-body" rows="16">' + esc(n.body) + "</textarea></label>" +
      '<div id="n-err"></div></div>';
  }
  function readNoteForm(root) {
    return { title: $("#n-title", root).value, type: $("#n-type", root).value, tags: splitList($("#n-tags", root).value), body: $("#n-body", root).value };
  }
  function viewMemory(arg) {
    if (arg) memState.selected = arg;
    headerWithCommit("Memory", '<button class="btn primary" id="new-note">' + icon("plus") + "<span>New note</span></button>");
    $("#new-note").onclick = function () {
      openModal("New note", noteForm() + '<div class="modal-foot"><button class="btn" id="nn-cancel">Cancel</button><button class="btn primary" id="nn-save">Save note</button></div>', function (root) {
        $("#nn-cancel", root).onclick = closeModal;
        $("#nn-save", root).onclick = function () {
          api("POST", "/api/memory", readNoteForm(root)).then(function (r) {
            closeModal(); toast("Note saved"); memState.selected = r.path; refreshGit(); go("memory", r.path); renderMemoryList(); renderNote();
          }).catch(function (e) { $("#n-err", root).innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
        };
      });
    };
    view.innerHTML =
      '<div class="split"><div class="card sticky"><div class="card-head" style="gap:8px">' +
      '<input type="search" id="mem-q" placeholder="Search memory" value="' + esc(memState.q) + '">' +
      '<select id="mem-type" style="width:120px"><option value="">All types</option>' +
      ["note", "handoff", "decision", "preference", "reference"].map(function (t) { return "<option" + (t === memState.type ? " selected" : "") + ">" + t + "</option>"; }).join("") +
      '</select></div><div class="note-list" id="mem-list"></div></div><div id="mem-detail"></div></div>';
    var t;
    $("#mem-q").addEventListener("input", function (e) { memState.q = e.target.value; clearTimeout(t); t = setTimeout(renderMemoryList, 160); });
    $("#mem-type").addEventListener("change", function (e) { memState.type = e.target.value; renderMemoryList(); });
    return Promise.all([renderMemoryList(), renderNote()]);
  }
  function renderMemoryList() {
    var qs = "?q=" + encodeURIComponent(memState.q) + "&type=" + encodeURIComponent(memState.type);
    return api("GET", "/api/memory" + qs).then(function (r) {
      var el = $("#mem-list");
      if (!el) return;
      if (!r.results.length) { el.innerHTML = '<div class="empty">' + (memState.q ? "No matches." : "No notes yet.") + "</div>"; return; }
      el.innerHTML = r.results.map(function (n) {
        return '<div class="note-item' + (n.path === memState.selected ? " active" : "") + '" data-path="' + esc(n.path) + '">' +
          '<div class="t">' + esc(n.title) + "</div>" +
          '<div class="m"><span>' + esc(n.type) + "</span><span>" + esc(n.date) + "</span>" + (n.source ? "<span>" + esc(n.source) + "</span>" : "") + "</div>" +
          '<div class="x">' + (r.mode === "search" ? snippet(n.snippet) : esc(n.excerpt)) + "</div></div>";
      }).join("");
      $$(".note-item", el).forEach(function (it) {
        it.onclick = function () { memState.selected = it.getAttribute("data-path"); memState.editing = false; history.replaceState(null, "", "#/memory/" + encodeURIComponent(memState.selected)); $$(".note-item", el).forEach(function (x) { x.classList.toggle("active", x === it); }); renderNote(); };
      });
    }).catch(fail);
  }
  function renderNote() {
    var el = $("#mem-detail");
    if (!el) return Promise.resolve();
    if (!memState.selected) { el.innerHTML = '<div class="card"><div class="empty">Select a note, or press &#8984;K to jump to one.</div></div>'; return Promise.resolve(); }
    return api("GET", "/api/memory/note?path=" + encodeURIComponent(memState.selected)).then(function (r) {
      var n = r.note;
      if (memState.editing) {
        el.innerHTML = '<div class="card"><div class="card-head"><h3>Edit note</h3><span class="sub mono">' + esc(n.path) + '</span><div class="right"><button class="btn sm" id="e-cancel">Cancel</button><button class="btn sm primary" id="e-save">Save</button></div></div><div class="card-body">' + noteForm(n) + "</div></div>";
        $("#e-cancel").onclick = function () { memState.editing = false; renderNote(); };
        $("#e-save").onclick = function () {
          api("PUT", "/api/memory/note?path=" + encodeURIComponent(n.path), readNoteForm(el)).then(function () {
            memState.editing = false; toast("Saved"); refreshGit(); renderNote(); renderMemoryList();
          }).catch(function (e) { $("#n-err", el).innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
        };
        return;
      }
      el.innerHTML = '<div class="card"><div class="card-head"><div class="grow"><h3>' + esc(n.title) + '</h3><div class="row small faint" style="margin-top:4px;flex-wrap:wrap">' +
        '<span class="pill">' + esc(n.type) + '</span><span class="mono">' + esc(n.date) + "</span>" + (n.source ? "<span>from " + esc(n.source) + "</span>" : "") +
        (n.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + "</span>"; }).join("") +
        '</div></div><div class="right"><button class="btn sm" id="n-edit">' + icon("edit") + '<span>Edit</span></button><button class="btn sm danger" id="n-del">' + icon("trash") + "<span>Delete</span></button></div></div>" +
        '<div class="card-body md">' + md(n.body) + '</div><div class="card-body faint small mono" style="border-top:1px solid var(--border)">memory/' + esc(n.path) + "</div></div>";
      $("#n-edit").onclick = function () { memState.editing = true; renderNote(); };
      $("#n-del").onclick = function () {
        openModal("Delete note", '<p class="muted">Delete <strong>' + esc(n.title) + '</strong>? The file is removed from Home. Until you commit, git can restore it.</p><div class="modal-foot"><button class="btn" id="d-c">Cancel</button><button class="btn primary" id="d-go">Delete</button></div>', function (root) {
          $("#d-c", root).onclick = closeModal;
          $("#d-go", root).onclick = function () {
            api("DELETE", "/api/memory/note?path=" + encodeURIComponent(n.path)).then(function () {
              closeModal(); toast("Deleted"); memState.selected = ""; refreshGit(); history.replaceState(null, "", "#/memory"); renderNote(); renderMemoryList();
            }).catch(fail);
          };
        });
      };
    }).catch(function (e) { el.innerHTML = '<div class="card"><div class="empty">' + esc(e.message) + "</div></div>"; });
  }

  // handoffs
  var handoffFilter = "open";
  function viewHandoffs() {
    headerWithCommit("Handoffs", '<div class="seg" id="h-seg"><button data-v="open">Open</button><button data-v="resolved">Resolved</button><button data-v="all">All</button></div>');
    $$("#h-seg button").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-v") === handoffFilter);
      b.onclick = function () { handoffFilter = b.getAttribute("data-v"); render(); };
    });
    return api("GET", "/api/handoffs").then(function (list) {
      var shown = list.filter(function (h) { return handoffFilter === "all" || (handoffFilter === "resolved" ? h.resolved : !h.resolved); });
      if (!shown.length) { view.innerHTML = '<div class="card content-narrow"><div class="empty">No ' + (handoffFilter === "all" ? "" : handoffFilter + " ") + "handoffs. Agents write them with memory_write and type handoff.</div></div>"; return; }
      view.innerHTML = '<div class="stack content-narrow">' + shown.map(function (h) {
        return '<div class="card"><div class="card-head"><div class="grow"><h3>' + esc(h.title) + '</h3><div class="row small faint" style="margin-top:4px">' +
          '<span class="mono">' + esc(h.date) + "</span>" + (h.source ? "<span>from " + esc(h.source) + "</span>" : "") +
          h.tags.filter(function (t) { return t !== "resolved" && t !== "handoff"; }).map(function (t) { return '<span class="tag">' + esc(t) + "</span>"; }).join("") +
          '</div></div><div class="right">' + (h.resolved ? pill("resolved", "ok") : pill("open", "warn")) +
          '<button class="btn sm" data-open="' + esc(h.path) + '">Open</button><button class="btn sm" data-res="' + esc(h.path) + '" data-to="' + (!h.resolved) + '">' + (h.resolved ? "Reopen" : "Mark resolved") + "</button></div></div>" +
          '<div class="card-body md">' + md(h.body) + "</div></div>";
      }).join("") + "</div>";
      $$("[data-open]").forEach(function (b) { b.onclick = function () { go("memory", b.getAttribute("data-open")); }; });
      $$("[data-res]").forEach(function (b) {
        b.onclick = function () {
          api("POST", "/api/handoffs/resolve", { path: b.getAttribute("data-res"), resolved: b.getAttribute("data-to") === "true" })
            .then(function () { toast("Updated"); refreshGit(); render(); }).catch(fail);
        };
      });
    });
  }

  // skills
  function viewSkills(arg) {
    headerWithCommit("Skills", '<button class="btn primary" id="new-skill">' + icon("plus") + "<span>New skill</span></button>");
    $("#new-skill").onclick = function () {
      openModal("New skill",
        '<div class="stack"><label class="field">Name <span class="field-hint">lowercase, digits, . _ -</span><input type="text" id="s-name" placeholder="weekly-review"></label>' +
        '<label class="field">Description <span class="field-hint">starts with "Use when"</span><input type="text" id="s-desc" placeholder="Use when ..."></label>' +
        '<div id="s-err"></div><div class="modal-foot"><button class="btn" id="s-c">Cancel</button><button class="btn primary" id="s-go">Create from template</button></div></div>',
        function (root) {
          $("#s-c", root).onclick = closeModal;
          $("#s-go", root).onclick = function () {
            api("POST", "/api/skills", { name: $("#s-name", root).value.trim(), description: $("#s-desc", root).value.trim() }).then(function (r) {
              closeModal(); toast("Skill created"); refreshGit(); go("skills", r.name);
            }).catch(function (e) { $("#s-err", root).innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
          };
        });
    };
    return api("GET", "/api/skills").then(function (list) {
      var sel = arg || (list[0] && list[0].name) || "";
      view.innerHTML = '<div class="split"><div class="card sticky"><div class="card-head"><h3>Library</h3><span class="sub">' + list.length + '</span></div><div class="note-list">' +
        (list.length ? list.map(function (s) {
          return '<div class="note-item' + (s.name === sel ? " active" : "") + '" data-name="' + esc(s.name) + '"><div class="t mono">' + esc(s.name) + '</div><div class="x">' + esc(s.description) + "</div></div>";
        }).join("") : '<div class="empty">No skills yet.</div>') +
        '</div></div><div id="skill-detail"></div></div>';
      $$(".note-item[data-name]").forEach(function (it) { it.onclick = function () { go("skills", it.getAttribute("data-name")); }; });
      var s = list.filter(function (x) { return x.name === sel; })[0];
      if (s) return renderSkill(s);
    });
  }
  function renderSkill(s) {
    var el = $("#skill-detail");
    return api("GET", "/api/skills/" + encodeURIComponent(s.name)).then(function (f) {
      var v = s.visibility || {};
      el.innerHTML = '<div class="stack"><div class="card"><div class="card-head"><div class="grow"><h3 class="mono">' + esc(s.name) + '</h3><div class="faint small" style="margin-top:3px">' + esc(s.description) + "</div></div>" +
        '<div class="right"><button class="btn sm" id="sk-revert">Revert</button><button class="btn sm primary" id="sk-save">Save SKILL.md</button></div></div>' +
        '<div class="card-body"><textarea class="code" id="sk-body" rows="22" spellcheck="false">' + esc(f.content) + '</textarea><div id="sk-err" style="margin-top:8px"></div></div></div>' +
        '<div class="card"><div class="card-head"><h3>Visible in</h3></div><table class="tbl"><thead><tr><th>Harness</th><th>Visible</th><th>How</th></tr></thead><tbody>' +
        "<tr><td>Hermes</td><td>" + yesNo(v.hermes) + '</td><td class="faint small">skills.external_dirs includes Home/skills</td></tr>' +
        "<tr><td>Claude Code</td><td>" + yesNo(v.claude) + '</td><td class="faint small">symlink in ~/.claude/skills (re-run setup claude-code for new skills)</td></tr>' +
        "<tr><td>Codex</td><td>" + yesNo(v.codex) + '</td><td class="faint small">symlink in $CODEX_HOME/skills</td></tr>' +
        '<tr><td>Any MCP harness</td><td>' + yesNo(true) + '</td><td class="faint small">skill_list / skill_get tools</td></tr>' +
        "</tbody></table></div>" +
        (s.files.length > 1 ? '<div class="card"><div class="card-head"><h3>Files</h3></div><ul class="list">' + s.files.map(function (x) { return '<li class="mono small">' + esc(x) + "</li>"; }).join("") + "</ul></div>" : "") +
        "</div>";
      $("#sk-revert").onclick = function () { $("#sk-body").value = f.content; };
      $("#sk-save").onclick = function () {
        api("PUT", "/api/skills/" + encodeURIComponent(s.name), { file: "SKILL.md", content: $("#sk-body").value }).then(function () {
          toast("Saved"); $("#sk-err").innerHTML = ""; refreshGit();
        }).catch(function (e) { $("#sk-err").innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
      };
    }).catch(fail);
  }

  // secrets
  function entryForm(e) {
    e = e || { name: "", purpose: "", env: "", service: "switchboard", account: "", hosts: [], http: null, commands: [], timeout_sec: 30 };
    var cmds = (e.commands || []).map(function (c) { return c.program + (c.args && c.args.length ? "  " + c.args.join("  ") : ""); }).join("\n");
    return '<div class="stack"><div class="form-grid">' +
      '<label class="field">Name <span class="field-hint">UPPER_SNAKE</span><input type="text" id="e-name" value="' + esc(e.name) + '"' + (e.name ? " readonly" : "") + "></label>" +
      '<label class="field">Env var <span class="field-hint">defaults to name</span><input type="text" id="e-env" value="' + esc(e.env || "") + '"></label>' +
      '<label class="field full">Purpose<input type="text" id="e-purpose" value="' + esc(e.purpose) + '"></label>' +
      '<label class="field">Keychain service<input type="text" id="e-service" value="' + esc(e.service || "switchboard") + '"></label>' +
      '<label class="field">Keychain account <span class="field-hint">defaults to name</span><input type="text" id="e-account" value="' + esc(e.account || "") + '"></label>' +
      '<label class="field full">Allowed hosts <span class="field-hint">comma separated, exact hosts</span><input type="text" id="e-hosts" value="' + esc((e.hosts || []).join(", ")) + '"></label>' +
      '<label class="field">HTTP header <span class="field-hint">optional</span><input type="text" id="e-hh" value="' + esc(e.http ? e.http.header : "") + '" placeholder="Authorization"></label>' +
      '<label class="field">HTTP template<input type="text" id="e-ht" value="' + esc(e.http ? e.http.template : "") + '" placeholder="Bearer {value}"></label>' +
      '<label class="field full">Allowed commands <span class="field-hint">one per line: /absolute/program then arg regexes separated by two spaces</span><textarea class="code" id="e-cmds" rows="4" spellcheck="false">' + esc(cmds) + "</textarea></label>" +
      '<label class="field">Timeout (seconds)<input type="number" id="e-timeout" min="1" max="300" value="' + esc(e.timeout_sec || 30) + '"></label>' +
      '</div><div id="e-check"></div></div>';
  }
  function readEntry(root) {
    var cmds = $("#e-cmds", root).value.split("\n").map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
      var parts = l.split(/\s{2,}|\t/);
      return { program: parts[0], args: parts.slice(1) };
    });
    var hh = $("#e-hh", root).value.trim(), ht = $("#e-ht", root).value.trim();
    return {
      name: $("#e-name", root).value.trim(), env: $("#e-env", root).value.trim(), purpose: $("#e-purpose", root).value.trim(),
      service: $("#e-service", root).value.trim(), account: $("#e-account", root).value.trim(),
      hosts: splitList($("#e-hosts", root).value), http: hh || ht ? { header: hh, template: ht } : null,
      commands: cmds, timeout_sec: Number($("#e-timeout", root).value) || undefined,
    };
  }
  function showCheck(root, r) {
    var html = r.errors.length
      ? '<div class="errbox"><strong>Doctor rejects this entry.</strong><br>' + r.errors.map(esc).join("<br>") + "</div>"
      : '<div class="okbox">Valid. ' + (r.findings.length ? r.findings.map(function (f) { return esc(f.severity + ": " + f.message); }).join("<br>") : "No doctor findings.") + "</div>";
    $("#e-check", root).innerHTML = html;
  }
  function openEntry(e, mode) {
    openModal(mode === "create" ? "Add secret" : "Edit " + e.name,
      entryForm(e) + '<p class="faint small">Saving validates with the manifest parser and doctor, writes secrets.manifest.yaml, then re-pins it. Values are set separately.</p>' +
      '<div class="modal-foot"><button class="btn" id="e-validate">Validate</button><button class="btn primary" id="e-save">Save and re-pin</button></div>',
      function (root) {
        $("#e-validate", root).onclick = function () {
          api("POST", "/api/secrets/validate", { entry: readEntry(root), mode: mode }).then(function (r) { showCheck(root, r); }).catch(fail);
        };
        $("#e-save", root).onclick = function () {
          api(mode === "create" ? "POST" : "PUT", "/api/secrets/entry", { entry: readEntry(root) }).then(function (r) {
            closeModal(); toast("Saved " + r.name + ", manifest re-pinned"); refreshGit(); render();
          }).catch(function (err) { $("#e-check", root).innerHTML = '<div class="errbox">' + esc(err.message) + "</div>"; });
        };
      });
  }
  function openSetValue(name, present) {
    openModal((present ? "Rotate " : "Set ") + name,
      '<div class="stack"><p class="muted">The value goes straight into the configured store. It is never shown again, never logged, and no screen in Switchboard can reveal it.</p>' +
      '<label class="field">Value<input type="password" id="v-val" autocomplete="off" spellcheck="false"></label><div id="v-err"></div>' +
      '<div class="modal-foot"><button class="btn" id="v-c">Cancel</button><button class="btn primary" id="v-go">' + (present ? "Rotate value" : "Store value") + "</button></div></div>",
      function (root) {
        $("#v-c", root).onclick = closeModal;
        $("#v-go", root).onclick = function () {
          var input = $("#v-val", root);
          var value = input.value;
          input.value = "";
          api("POST", "/api/secrets/value", { name: name, value: value }).then(function () {
            closeModal(); toast("Stored " + name); render();
          }).catch(function (e) { $("#v-err", root).innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
          value = null;
        };
      });
  }
  function viewSecrets() {
    headerWithCommit("Secrets", '<button class="btn primary" id="add-secret">' + icon("plus") + "<span>Add secret</span></button>");
    $("#add-secret").onclick = function () { openEntry(null, "create"); };
    return api("GET", "/api/secrets").then(function (d) {
      var pinKind = d.pin === "pinned" ? "ok" : d.pin === "tampered" ? "err" : "warn";
      var byName = {};
      d.entries.forEach(function (e) { byName[e.name] = e; });
      var rows = d.secrets.length ? d.secrets.map(function (s) {
        var present = s.present === true;
        var progs = (s.commands || []).map(function (c) { return c.program.split("/").pop(); });
        return "<tr><td><div class=\"mono\">" + esc(s.name) + '</div><div class="faint small">' + esc(s.purpose || "No purpose") + "</div></td>" +
          "<td>" + (present ? pill("present", "ok") : pill(typeof s.present === "string" ? "unknown" : "missing", "warn")) + "</td>" +
          '<td class="small">' + (progs.length ? progs.map(function (p) { return '<span class="tag">' + esc(p) + "</span>"; }).join(" ") : '<span class="faint">none</span>') + "</td>" +
          '<td class="small">' + (s.hosts.length ? s.hosts.map(function (h) { return '<span class="tag">' + esc(h) + "</span>"; }).join(" ") : '<span class="faint">none</span>') + "</td>" +
          '<td style="text-align:right;white-space:nowrap"><button class="btn sm" data-val="' + esc(s.name) + '" data-present="' + present + '">' + icon("key") + "<span>" + (present ? "Rotate" : "Set value") + '</span></button> <button class="btn sm" data-edit="' + esc(s.name) + '">Edit</button> <button class="btn sm danger" data-del="' + esc(s.name) + '">Delete</button></td></tr>';
      }).join("") : '<tr><td colspan="5"><div class="empty">No secrets in the manifest.</div></td></tr>';
      var findings = d.findings.length ? d.findings.map(function (f) {
        return '<div class="finding"><span class="sev ' + f.severity + '">' + f.severity + '</span><div class="grow"><div>' + (f.secret ? '<span class="mono">' + esc(f.secret) + "</span>: " : "") + esc(f.message) + '</div><div class="faint small">' + esc(f.hint) + "</div></div></div>";
      }).join("") : '<div class="empty">No doctor findings.</div>';
      view.innerHTML = '<div class="stack">' +
        (d.error ? '<div class="errbox">' + esc(d.error) + "</div>" : "") +
        '<div class="card"><div class="card-head"><h3>Manifest</h3><span class="sub">names and allowlists only, never values</span><div class="right">' + pill("manifest " + d.pin, pinKind) + "</div></div>" +
        '<table class="tbl"><thead><tr><th>Name</th><th>Value</th><th>Programs</th><th>Hosts</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
        '<div class="card"><div class="card-head"><h3>Doctor</h3></div>' + findings + "</div></div>";
      hydrateIcons(view);
      $$("[data-val]").forEach(function (b) { b.onclick = function () { openSetValue(b.getAttribute("data-val"), b.getAttribute("data-present") === "true"); }; });
      $$("[data-edit]").forEach(function (b) { b.onclick = function () { openEntry(byName[b.getAttribute("data-edit")], "update"); }; });
      $$("[data-del]").forEach(function (b) {
        b.onclick = function () {
          var n = b.getAttribute("data-del");
          openModal("Delete " + n, '<p class="muted">Remove <span class="mono">' + esc(n) + '</span> from the manifest, delete its value from the store, and re-pin.</p><div class="modal-foot"><button class="btn" id="x-c">Cancel</button><button class="btn primary" id="x-go">Delete</button></div>', function (root) {
            $("#x-c", root).onclick = closeModal;
            $("#x-go", root).onclick = function () {
              api("DELETE", "/api/secrets/entry?name=" + encodeURIComponent(n)).then(function () { closeModal(); toast("Deleted " + n); refreshGit(); render(); }).catch(fail);
            };
          });
        };
      });
    });
  }

  // harnesses
  function viewHarnesses() {
    headerWithCommit("Harnesses");
    return api("GET", "/api/harnesses").then(function (list) {
      var kind = function (s) { return s === "installed" ? "ok" : s === "error" ? "err" : s === "manual" ? "" : "warn"; };
      view.innerHTML = '<div class="stack content-narrow">' + list.map(function (h) {
        return '<div class="card"><div class="card-head"><h3>' + esc(h.label) + '</h3><span class="sub">' + (h.tested === "tested" ? "tested" : h.tested === "manual" ? "manual steps" : "untested") + '</span><div class="right">' + pill(h.state, kind(h.state)) +
          (h.state !== "manual" ? '<button class="btn sm" data-diff="' + h.id + '">Preview diff</button>' : "") +
          (h.id === "hermes" || h.id === "claude-code" ? '<button class="btn sm" data-test="' + h.id + '">' + icon("play") + "<span>Quick test</span></button>" : "") +
          '</div></div><div class="card-body small"><ul class="list" style="margin:-14px -16px">' + h.notes.map(function (n) { return '<li class="faint mono small">' + esc(n) + "</li>"; }).join("") + '</ul></div><div id="hx-' + h.id + '"></div></div>';
      }).join("") + "</div>";
      hydrateIcons(view);
      $$("[data-diff]").forEach(function (b) {
        b.onclick = function () {
          var id = b.getAttribute("data-diff");
          api("GET", "/api/harnesses/" + id + "/diff").then(function (d) {
            var changes = d.files.length + d.links.length;
            openModal("Setup " + id + " (dry run)",
              (changes ? d.files.map(function (f) { return '<div class="small mono faint" style="margin:8px 0 4px">' + esc(f.path) + (f.isNew ? " (new file)" : "") + "</div>" + diffHtml(f.diff); }).join("") +
                (d.links.length ? '<div class="card" style="margin-top:12px"><ul class="list">' + d.links.map(function (l) { return '<li class="mono small">+ ' + esc(l.link) + " &rarr; " + esc(l.target) + "</li>"; }).join("") + "</ul></div>" : "")
                : '<div class="okbox">Already set up. Nothing would change.</div>') +
              '<p class="faint small">Apply backs up every file it edits next to the original.</p><div class="modal-foot"><button class="btn" id="a-c">Close</button>' + (changes ? '<button class="btn primary" id="a-go">Apply</button>' : "") + "</div>",
              function (root) {
                $("#a-c", root).onclick = closeModal;
                var go2 = $("#a-go", root);
                if (go2) go2.onclick = function () {
                  api("POST", "/api/harnesses/" + id + "/apply").then(function (r) {
                    closeModal(); toast("Applied " + id); render();
                    setTimeout(function () { var el = $("#hx-" + id); if (el) el.innerHTML = '<div class="card-body" style="border-top:1px solid var(--border)"><pre class="log">' + esc(r.log.join("\n")) + "</pre></div>"; }, 200);
                  }).catch(fail);
                };
              });
          }).catch(fail);
        };
      });
      $$("[data-test]").forEach(function (b) {
        b.onclick = function () {
          var id = b.getAttribute("data-test");
          var el = $("#hx-" + id);
          el.innerHTML = '<div class="card-body faint small" style="border-top:1px solid var(--border)">Running</div>';
          api("POST", "/api/harnesses/" + id + "/test").then(function (r) {
            el.innerHTML = '<div class="card-body" style="border-top:1px solid var(--border)"><div class="row small" style="margin-bottom:6px">' + pill(r.ok ? "passed" : "failed", r.ok ? "ok" : "err") + '<span class="mono faint">' + esc(r.command) + '</span></div><pre class="log">' + esc(r.output) + "</pre></div>";
          }).catch(fail);
        };
      });
    });
  }

  // ---------- tasks: personal + agent to-do list (Asana-style) ----------
  // Tyler's personal tasks stay with him; agent tasks are assigned to teammate agents that
  // claim, comment, and check them off. No two-way Asana sync: this is the native store.
  var td = { owner: "all", assignee: "", project: "", status: "", q: "", group: "section", selected: "", data: null, all: [] };
  var TDPRIO = { p0: "err", p1: "warn", p2: "", p3: "" };
  var TD_STATUS = ["todo", "in_progress", "blocked", "done"];
  var TD_STATUS_LABEL = { todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done" };
  var TD_AGENTS = ["hermes", "claude-code", "codex", "grokbot", "backend-dev", "frontend-dev", "qa-tester", "pm"];

  function tdQuery() {
    var qs = [];
    if (td.owner !== "all") qs.push("owner=" + encodeURIComponent(td.owner));
    if (td.assignee) qs.push("assignee=" + encodeURIComponent(td.assignee));
    if (td.project) qs.push("project=" + encodeURIComponent(td.project));
    if (td.status) qs.push("status=" + encodeURIComponent(td.status));
    if (td.q) qs.push("q=" + encodeURIComponent(td.q));
    return qs.length ? "?" + qs.join("&") : "";
  }
  function tdOpenCount() {
    if (!td.data) return 0;
    var s = td.data.summary.byStatus || {};
    return (s.todo || 0) + (s.in_progress || 0) + (s.blocked || 0);
  }
  function tdOptionList(current, values, allLabel) {
    var seen = {}, out = ["<option value=\"\">" + esc(allLabel) + "</option>"];
    values.concat(current ? [current] : []).forEach(function (v) {
      if (!v || seen[v]) return; seen[v] = 1;
      out.push("<option" + (v === current ? " selected" : "") + ">" + esc(v) + "</option>");
    });
    return out.join("");
  }
  function tdDueHtml(t) {
    if (!t.dueDate) return "";
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var d = new Date(t.dueDate + "T00:00:00");
    var kind = d.getTime() < today.getTime() ? "overdue" : d.getTime() === today.getTime() ? "today" : "";
    return '<span class="td-due ' + kind + '">' + esc(t.dueDate) + "</span>";
  }
  function tdRow(t) {
    var done = t.status === "done";
    return '<div class="td-row' + (done ? " done" : "") + (t.id === td.selected ? " active" : "") + '" data-id="' + esc(t.id) + '">' +
      '<button class="td-check' + (done ? " on" : "") + '" data-check="' + esc(t.id) + '" data-done="' + done + '" title="' + (done ? "Reopen" : "Complete") + '">' + (done ? icon("check") : "") + "</button>" +
      '<div class="td-main"><div class="td-title">' + esc(t.title) + (t.description ? '<span class="td-note-dot" title="has notes"></span>' : "") + "</div>" +
      '<div class="td-meta">' + pill(t.priority.toUpperCase(), TDPRIO[t.priority]) +
      '<span class="td-assignee' + (t.ownerType === "agent" ? " agent" : "") + '">' + esc(t.assignee) + "</span>" +
      (t.project && t.project !== "General" ? '<span class="tag">' + esc(t.project) + "</span>" : "") +
      (t.status === "blocked" ? pill("blocked", "err") : t.status === "in_progress" ? pill("in progress", "warn") : "") +
      tdDueHtml(t) + "</div></div></div>";
  }
  function tdGroups(list) {
    var key = td.group === "project" ? "project" : "section";
    var order = [], by = {};
    list.forEach(function (t) {
      var k = t[key] || (key === "project" ? "General" : "Today");
      if (!by[k]) { by[k] = []; order.push(k); }
      by[k].push(t);
    });
    return order.map(function (k) {
      return '<div class="td-group"><div class="td-group-head"><span>' + esc(k) + '</span><span class="faint small">' + by[k].length + "</span></div>" + by[k].map(tdRow).join("") + "</div>";
    }).join("");
  }
  function viewTodos() {
    headerWithCommit("Tasks",
      '<div class="seg" id="td-seg"><button data-v="all">All</button><button data-v="personal">Personal</button><button data-v="agent">Agent teammates</button></div>' +
      '<button class="btn" id="td-import">Import list</button>' +
      '<button class="btn" id="td-dispatch">Dispatch</button>' +
      '<button class="btn primary" id="td-new">' + icon("plus") + "<span>New task</span></button>");
    $$("#td-seg button").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-v") === td.owner);
      b.onclick = function () { td.owner = b.getAttribute("data-v"); td.selected = ""; render(); };
    });
    $("#td-new").onclick = function () { openTodoForm(null); };
    $("#td-import").onclick = tdImport;
    $("#td-dispatch").onclick = tdDispatch;
    view.innerHTML =
      '<div class="td">' +
      '<div class="td-bar card"><div class="td-add">' +
      '<input type="text" id="td-quick" placeholder="Add a task and press Enter" autocomplete="off">' +
      '<select id="td-add-owner"><option value="personal">Personal (Tyler)</option><option value="agent">Agent teammate</option></select>' +
      '<input type="text" id="td-add-assignee" placeholder="assignee" value="hermes" disabled>' +
      '<button class="btn primary" id="td-quick-add">' + icon("plus") + "<span>Add</span></button></div>" +
      '<div class="td-filters">' +
      '<input type="search" id="td-q" placeholder="Search tasks" value="' + esc(td.q) + '">' +
      '<select id="td-f-status">' + ["", "todo", "in_progress", "blocked", "done"].map(function (s) { return '<option value="' + s + '"' + (s === td.status ? " selected" : "") + ">" + (s ? TD_STATUS_LABEL[s] : "All statuses") + "</option>"; }).join("") + "</select>" +
      '<select id="td-f-assignee"></select>' +
      '<select id="td-f-project"></select>' +
      '<div class="seg" id="td-group"><button data-v="section">Section</button><button data-v="project">Project</button></div>' +
      "</div></div>" +
      '<div class="split"><div id="td-list" class="card sticky"><div class="faint" style="padding:16px">Loading</div></div><div id="td-detail"></div></div></div>';
    $$("#td-group button").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-v") === td.group); b.onclick = function () { td.group = b.getAttribute("data-v"); $$("#td-group button").forEach(function (x) { x.classList.toggle("on", x === b); }); renderTodoList(); }; });
    $("#td-add-owner").onchange = function () { var agent = this.value === "agent"; $("#td-add-assignee").disabled = !agent; if (agent) $("#td-add-assignee").focus(); };
    $("#td-quick-add").onclick = tdQuickAdd;
    $("#td-quick").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); tdQuickAdd(); } });
    var dt;
    $("#td-q").addEventListener("input", function (e) { td.q = e.target.value; clearTimeout(dt); dt = setTimeout(loadTodos, 160); });
    $("#td-f-status").onchange = function (e) { td.status = e.target.value; loadTodos(); };
    $("#td-f-assignee").onchange = function (e) { td.assignee = e.target.value; loadTodos(); };
    $("#td-f-project").onchange = function (e) { td.project = e.target.value; loadTodos(); };
    return loadTodos();
  }
  function loadTodos() {
    return Promise.all([
      api("GET", "/api/todos?limit=500").then(function (r) { td.all = r.todos; }),
      api("GET", "/api/todos" + tdQuery()).then(function (r) { td.data = r; }),
    ]).then(function () {
      counts.todos = (td.data.summary.byStatus.todo || 0) + (td.data.summary.byStatus.in_progress || 0) + (td.data.summary.byStatus.blocked || 0);
      renderNav();
      tdFillOptions();
      renderTodoList();
      renderTodoDetail();
    }).catch(fail);
  }
  function tdFillOptions() {
    var seenA = {}, seenP = {};
    TD_AGENTS.forEach(function (a) { seenA[a] = 1; });
    td.all.forEach(function (t) { seenA[t.assignee] = 1; seenP[t.project] = 1; });
    var a = $("#td-f-assignee"), p = $("#td-f-project");
    if (a) a.innerHTML = tdOptionList(td.assignee, Object.keys(seenA).sort(), "Anyone");
    if (p) p.innerHTML = tdOptionList(td.project, Object.keys(seenP).sort(), "All projects");
  }
  function renderTodoList() {
    var el = $("#td-list");
    if (!el) return;
    if (!td.data || !td.data.todos.length) {
      el.innerHTML = '<div class="empty">' + (td.q || td.assignee || td.project || td.status || td.owner !== "all" ? "No tasks match." : "No tasks yet. Add one above.") + "</div>";
      return;
    }
    el.innerHTML = tdGroups(td.data.todos);
    $$(".td-row", el).forEach(function (row) {
      row.onclick = function (e) {
        if (e.target.closest("[data-check]")) return;
        td.selected = row.getAttribute("data-id");
        $$(".td-row", el).forEach(function (r) { r.classList.toggle("active", r === row); });
        renderTodoDetail();
      };
    });
    $$("[data-check]", el).forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); tdToggle(b.getAttribute("data-check"), b.getAttribute("data-done") === "true"); };
    });
  }
  function renderTodoDetail() {
    var el = $("#td-detail");
    if (!el) return Promise.resolve();
    if (!td.selected) { el.innerHTML = '<div class="card"><div class="empty">Select a task to see its notes and comments.</div></div>'; return Promise.resolve(); }
    return api("GET", "/api/todos/" + encodeURIComponent(td.selected)).then(function (r) {
      var t = r.todo, comments = r.comments;
      var meta = pill(t.priority.toUpperCase(), TDPRIO[t.priority]) +
        '<span class="pill">' + esc(TD_STATUS_LABEL[t.status]) + "</span>" +
        '<span class="td-assignee' + (t.ownerType === "agent" ? " agent" : "") + '">' + esc(t.assignee) + "</span>" +
        '<span class="tag">' + esc(t.project) + "</span>" + '<span class="tag">' + esc(t.section) + "</span>" +
        (t.dueDate ? '<span class="faint small">due ' + esc(t.dueDate) + "</span>" : "");
      var controls = '<div class="td-controls">' +
        '<label class="td-ctl">Status<select id="td-d-status">' + TD_STATUS.map(function (s) { return "<option value=\"" + s + "\"" + (s === t.status ? " selected" : "") + ">" + TD_STATUS_LABEL[s] + "</option>"; }).join("") + "</select></label>" +
        '<label class="td-ctl">Assignee<input type="text" id="td-d-assignee" value="' + esc(t.assignee) + '"></label>' +
        '<label class="td-ctl">Priority<select id="td-d-priority">' + ["p0", "p1", "p2", "p3"].map(function (p) { return "<option value=\"" + p + "\"" + (p === t.priority ? " selected" : "") + ">" + p.toUpperCase() + "</option>"; }).join("") + "</select></label>" +
        '<label class="td-ctl">Section<input type="text" id="td-d-section" value="' + esc(t.section) + '"></label>' +
        '<label class="td-ctl">Due<input type="date" id="td-d-due" value="' + esc(t.dueDate || "") + '"></label>' +
        '<button class="btn sm primary" id="td-d-save">Save</button></div>';
      el.innerHTML = '<div class="stack"><div class="card">' +
        '<div class="card-head"><div class="grow"><div class="td-detail-title' + (t.status === "done" ? " done" : "") + '">' + esc(t.title) + "</div>" +
        '<div class="row small faint" style="margin-top:6px;flex-wrap:wrap">' + meta + "</div></div>" +
        '<div class="right">' + (t.status === "done" ? '<button class="btn sm" id="td-d-reopen">Reopen</button>' : '<button class="btn sm" id="td-d-complete">' + icon("check") + "<span>Complete</span></button>") +
        '<button class="btn sm" id="td-d-edit">' + icon("edit") + '<span>Edit</span></button><button class="btn sm danger" id="td-d-del">' + icon("trash") + "<span>Delete</span></button></div></div>" +
        (t.description ? '<div class="card-body md">' + md(t.description) + "</div>" : "") +
        '<div class="card-body" style="border-top:1px solid var(--border)">' + controls + "</div></div>" +
        tdDispatchCard(r.dispatch) +
        '<div class="card"><div class="card-head"><h3>Comments</h3><span class="sub">' + comments.length + "</span></div>" +
        (comments.length ? '<ul class="list">' + comments.map(function (c) {
          return '<li><div class="grow"><div class="row" style="gap:8px"><span class="td-assignee">' + esc(c.author) + '</span><span class="faint small">' + esc(ago(c.createdAt)) + "</span></div><div class=\"md\" style=\"margin-top:4px\">" + md(c.body) + "</div></div></li>";
        }).join("") + "</ul>" : '<div class="empty">No comments yet. Agents leave progress notes here.</div>') +
        '<div class="card-body" style="border-top:1px solid var(--border)"><div class="row" style="align-items:flex-start"><textarea id="td-c-body" rows="2" placeholder="Add a comment" style="min-height:52px"></textarea>' +
        '<button class="btn primary" id="td-c-add">Comment</button></div><div class="faint small" style="margin-top:6px">Posting as <span class="mono" id="td-c-author">' + esc(t.ownerType === "agent" ? t.assignee : "tyler") + "</span></div></div></div></div>";
      $("#td-d-status").onchange = function () { tdPatch(t.id, { status: this.value }); };
      $("#td-d-priority").onchange = function () { tdPatch(t.id, { priority: this.value }); };
      $("#td-d-save").onclick = function () {
        tdPatch(t.id, { assignee: $("#td-d-assignee").value.trim(), section: $("#td-d-section").value.trim(), dueDate: $("#td-d-due").value || null });
      };
      var completeBtn = $("#td-d-complete"), reopenBtn = $("#td-d-reopen");
      if (completeBtn) completeBtn.onclick = function () { tdPatch(t.id, { status: "done" }); };
      if (reopenBtn) reopenBtn.onclick = function () { tdPatch(t.id, { status: "todo" }); };
      $("#td-d-edit").onclick = function () { openTodoForm(t); };
      $("#td-d-del").onclick = function () { tdDelete(t.id); };
      $("#td-c-add").onclick = function () {
        var body = $("#td-c-body").value.trim();
        if (!body) return;
        var author = t.ownerType === "agent" ? t.assignee : "tyler";
        api("POST", "/api/todos/" + encodeURIComponent(t.id) + "/comments", { author: author, body: body })
          .then(function () { toast("Comment added"); renderTodoDetail(); }).catch(fail);
      };
    }).catch(function (e) { el.innerHTML = '<div class="card"><div class="empty">' + esc(e.message) + "</div></div>"; });
  }
  function tdToggle(id, done) {
    api("PATCH", "/api/todos/" + encodeURIComponent(id), { status: done ? "todo" : "done" })
      .then(function () { toast(done ? "Reopened" : "Completed"); refreshGit(); return loadTodos(); }).catch(fail);
  }
  function tdPatch(id, patch) {
    api("PATCH", "/api/todos/" + encodeURIComponent(id), patch)
      .then(function () { refreshGit(); return loadTodos(); }).catch(fail);
  }
  function tdDelete(id) {
    openModal("Delete task", '<p class="muted">Delete this task and its comments? This cannot be undone.</p><div class="modal-foot"><button class="btn" id="tdd-c">Cancel</button><button class="btn primary" id="tdd-go">Delete</button></div>', function (root) {
      $("#tdd-c", root).onclick = closeModal;
      $("#tdd-go", root).onclick = function () {
        api("DELETE", "/api/todos/" + encodeURIComponent(id)).then(function () { closeModal(); toast("Deleted"); td.selected = ""; refreshGit(); loadTodos(); }).catch(fail);
      };
    });
  }
  // Morning dispatch: paste a list, then let Switchboard pick a harness per agent task.
  function tdImport() {
    var form = '<div class="stack">' +
      '<label class="field">One task per line <span class="field-hint">@codex @claude @hermes @grokbot pin a harness, @me keeps it yours, !p1 sets priority</span>' +
      '<textarea class="code" id="tdi-text" rows="10" placeholder="- Fix the failing sync test @codex !p1&#10;- Summarize this week\'s inbox&#10;- Call the bank @me"></textarea></label>' +
      '<label class="field">Section<input type="text" id="tdi-section" value="Today"></label>' +
      '<div id="tdi-err"></div></div>';
    openModal("Import a to-do list", form + '<div class="modal-foot"><button class="btn" id="tdi-c">Cancel</button><button class="btn primary" id="tdi-go">Import</button></div>', function (root) {
      $("#tdi-c", root).onclick = closeModal;
      $("#tdi-go", root).onclick = function () {
        api("POST", "/api/todos/import", { text: $("#tdi-text", root).value, section: $("#tdi-section", root).value.trim() || "Today" })
          .then(function (r) { closeModal(); toast("Imported " + r.created.length + " task" + (r.created.length === 1 ? "" : "s")); refreshGit(); loadTodos(); })
          .catch(function (e) { $("#tdi-err", root).innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
      };
    });
  }
  function tdDispatchRows(items) {
    if (!items.length) return '<div class="empty">No open agent tasks to dispatch in Today.</div>';
    return '<ul class="list">' + items.map(function (i) {
      var head = i.harness ? (i.action === "queue" ? "queued for " : "") + i.harness : "skipped";
      return '<li><div class="grow"><div class="row" style="gap:8px"><span class="td-assignee' + (i.harness ? " agent" : "") + '">' + esc(head) + "</span>" + esc(i.title) + "</div>" +
        '<div class="faint small" style="margin-top:4px">' + esc(i.reason) + "</div></div></li>";
    }).join("") + "</ul>";
  }
  function tdDispatch() {
    api("POST", "/api/todos/dispatch", { dryRun: true }).then(function (plan) {
      var n = plan.started + plan.queued;
      openModal("Dispatch Today's agent tasks", tdDispatchRows(plan.items) +
        '<p class="faint small">Each task runs in the background; results land as comments and the task is completed, or blocked with an Inbox card.</p>' +
        '<div class="modal-foot"><button class="btn" id="tdx-c">Cancel</button>' + (n ? '<button class="btn primary" id="tdx-go">Dispatch ' + n + "</button>" : "") + "</div>", function (root) {
        $("#tdx-c", root).onclick = closeModal;
        var go = $("#tdx-go", root);
        if (go) go.onclick = function () {
          go.disabled = true;
          api("POST", "/api/todos/dispatch", { dryRun: false })
            .then(function (r) { closeModal(); toast("Started " + r.started + (r.queued ? ", queued " + r.queued : "")); refreshGit(); loadTodos(); }).catch(fail);
        };
      });
    }).catch(fail);
  }
  function tdDispatchCard(rows) {
    if (!rows || !rows.length) return "";
    var label = { completed: "done", failed: "failed", timed_out: "timed out", usage_limit: "usage limit", needs_tyler: "needs you", runner_lost: "runner exited", refused: "refused" };
    var last = rows[rows.length - 1];
    return '<div class="card"><div class="card-head"><h3>Dispatch</h3><span class="sub">' + rows.length + " attempt" + (rows.length === 1 ? "" : "s") + "</span></div>" +
      '<ul class="list">' + rows.map(function (r) {
        var state = r.status === "done" || r.status === "failed" ? (label[r.outcome] || r.outcome) : r.status;
        var kind = r.status === "done" ? "ok" : r.status === "failed" ? "err" : "warn";
        return '<li><div class="grow"><div class="row" style="gap:8px"><span class="td-assignee agent">' + esc(r.harness) + "</span>" + pill(state, kind) +
          (r.delegationId ? '<span class="mono faint small">' + esc(r.delegationId) + "</span>" : "") + (r.cardId ? '<span class="mono faint small">' + esc(r.cardId) + "</span>" : "") + "</div>" +
          '<div class="faint small" style="margin-top:4px">' + esc(r.reason) + (r.error ? " · " + esc(r.error) : "") + "</div></div></li>";
      }).join("") + "</ul>" +
      (last.summary ? '<div class="card-body md" style="border-top:1px solid var(--border)">' + md(last.summary) + "</div>" : "") + "</div>";
  }
  function tdQuickAdd() {
    var title = $("#td-quick") ? $("#td-quick").value.trim() : "";
    if (!title) return;
    var ownerType = $("#td-add-owner").value === "agent" ? "agent" : "personal";
    var assignee = ownerType === "agent" ? ($("#td-add-assignee").value.trim() || "hermes") : "tyler";
    api("POST", "/api/todos", { title: title, ownerType: ownerType, assignee: assignee })
      .then(function (r) { $("#td-quick").value = ""; toast("Task added"); td.selected = r.todo.id; refreshGit(); return loadTodos(); }).catch(fail);
  }
  function openTodoForm(todo) {
    var t = todo || { title: "", description: "", project: "General", section: "Today", ownerType: "personal", assignee: "tyler", priority: "p2", dueDate: "" };
    var form =
      '<div class="stack">' +
      '<label class="field">Title<input type="text" id="tdf-title" value="' + esc(t.title) + '"></label>' +
      '<label class="field">Notes <span class="field-hint">markdown; never paste secret values</span><textarea class="code" id="tdf-desc" rows="6">' + esc(t.description || "") + "</textarea></label>" +
      '<div class="form-grid">' +
      '<label class="field">Owner<select id="tdf-owner"><option value="personal"' + (t.ownerType === "personal" ? " selected" : "") + '>Personal (Tyler)</option><option value="agent"' + (t.ownerType === "agent" ? " selected" : "") + ">Agent teammate</option></select></label>" +
      '<label class="field">Assignee <span class="field-hint">tyler, hermes, claude-code, ...</span><input type="text" id="tdf-assignee" value="' + esc(t.assignee) + '"></label>' +
      '<label class="field">Project <span class="field-hint">one word (no spaces)</span><input type="text" id="tdf-project" value="' + esc(t.project) + '"></label>' +
      '<label class="field">Section <span class="field-hint">Today, This Week, Backlog</span><input type="text" id="tdf-section" value="' + esc(t.section) + '"></label>' +
      '<label class="field">Priority<select id="tdf-priority">' + ["p0", "p1", "p2", "p3"].map(function (p) { return "<option value=\"" + p + "\"" + (p === t.priority ? " selected" : "") + ">" + p.toUpperCase() + "</option>"; }).join("") + "</select></label>" +
      '<label class="field">Due<input type="date" id="tdf-due" value="' + esc(t.dueDate || "") + '"></label>' +
      "</div><div id=\"tdf-err\"></div></div>";
    openModal(todo ? "Edit task" : "New task", form + '<div class="modal-foot"><button class="btn" id="tdf-c">Cancel</button><button class="btn primary" id="tdf-save">' + (todo ? "Save" : "Create task") + "</button></div>", function (root) {
      $("#tdf-c", root).onclick = closeModal;
      $("#tdf-save", root).onclick = function () {
        var body = {
          title: $("#tdf-title", root).value.trim(),
          description: $("#tdf-desc", root).value,
          ownerType: $("#tdf-owner", root).value,
          assignee: $("#tdf-assignee", root).value.trim(),
          project: $("#tdf-project", root).value.trim() || "General",
          section: $("#tdf-section", root).value.trim() || "Today",
          priority: $("#tdf-priority", root).value,
          dueDate: $("#tdf-due", root).value || null,
        };
        var req = todo ? api("PATCH", "/api/todos/" + encodeURIComponent(todo.id), body) : api("POST", "/api/todos", body);
        req.then(function (r) {
          closeModal(); toast(todo ? "Saved" : "Task created"); td.selected = r.todo.id; refreshGit(); loadTodos();
        }).catch(function (e) { $("#tdf-err", root).innerHTML = '<div class="errbox">' + esc(e.message) + "</div>"; });
      };
    });
  }
  // activity / audit log
  var auditState = { action: "", outcome: "", q: "", limit: 100, offset: 0, open: {} };
  var OUTCOME_KIND = { ok: "ok", denied: "warn", error: "err" };
  function auditElapsed(iso) {
    var t = Date.parse(iso);
    if (isNaN(t)) return String(iso || "");
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 90) return "just now";
    if (s < 5400) return Math.round(s / 60) + "m ago";
    if (s < 129600) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }
  function auditChip(label, kind, attr, value) {
    var on = auditState[attr] === value;
    return '<button class="chip' + (kind ? " " + kind : "") + (on ? " on" : "") + '" data-' + attr + '="' + esc(value) + '">' + esc(label) + "</button>";
  }
  function viewAudit() {
    setPage("Activity", '<button class="btn" id="audit-refresh">' + icon("refresh") + "<span>Refresh</span></button>");
    $("#audit-refresh").onclick = function () { auditState.offset = 0; renderAudit(); };
    view.innerHTML =
      '<div class="stack" id="audit-root">' +
      '<div class="card"><div class="card-head audit-filters">' +
      '<input type="search" id="audit-q" placeholder="Search action, target, summary" value="' + esc(auditState.q) + '">' +
      '<div class="chips" id="audit-outcomes"></div>' +
      '</div><div class="card-body audit-actions" id="audit-actions"></div></div>' +
      '<div class="stats" id="audit-stats"></div>' +
      '<div class="card"><div class="card-head"><h3>Timeline</h3><span class="sub" id="audit-count"></span><div class="right" id="audit-pager"></div></div>' +
      '<div id="audit-table"></div></div>' +
      "</div>";
    var t;
    $("#audit-q").addEventListener("input", function (e) {
      auditState.q = e.target.value; auditState.offset = 0;
      clearTimeout(t); t = setTimeout(renderAudit, 180);
    });
    return renderAudit();
  }
  function renderAudit() {
    var qs = [];
    if (auditState.action) qs.push("action=" + encodeURIComponent(auditState.action));
    if (auditState.outcome) qs.push("outcome=" + encodeURIComponent(auditState.outcome));
    if (auditState.q) qs.push("q=" + encodeURIComponent(auditState.q));
    qs.push("limit=" + auditState.limit, "offset=" + auditState.offset);
    return Promise.all([
      api("GET", "/api/audit?" + qs.join("&")),
      api("GET", "/api/audit?limit=1"),
    ]).then(function (res) {
      var data = res[0], all = res[1];
      var root = $("#audit-root"); if (!root) return;
      var s = data.summary, totals = all.summary;
      var ok = s.byOutcome.ok || 0, denied = s.byOutcome.denied || 0, err = s.byOutcome.error || 0;
      $("#audit-stats").innerHTML =
        '<div class="stat"><div class="label">Events</div><div class="value">' + data.total + "</div></div>" +
        '<div class="stat"><div class="label">OK</div><div class="value">' + ok + "</div></div>" +
        '<div class="stat"><div class="label">Denied</div><div class="value">' + denied + "</div></div>" +
        '<div class="stat"><div class="label">Errors</div><div class="value">' + err + "</div></div>" +
        '<div class="stat"><div class="label">Actions tracked</div><div class="value">' + Object.keys(totals.byAction).length + "</div></div>" +
        '<div class="stat"><div class="label">All logged</div><div class="value">' + ((totals.byOutcome.ok || 0) + (totals.byOutcome.denied || 0) + (totals.byOutcome.error || 0)) + "</div></div>";
      var actions = Object.keys(totals.byAction).sort();
      $("#audit-actions").innerHTML =
        auditChip("All actions", "", "action", "") +
        actions.map(function (a) { return auditChip(a + "  " + totals.byAction[a], "", "action", a); }).join("");
      $("#audit-outcomes").innerHTML =
        auditChip("All", "", "outcome", "") +
        ["ok", "denied", "error"].map(function (o) { return auditChip(o + "  " + (totals.byOutcome[o] || 0), OUTCOME_KIND[o], "outcome", o); }).join("");
      $$(".chip[data-action]", $("#audit-actions")).forEach(function (b) {
        b.onclick = function () { auditState.action = b.getAttribute("data-action"); auditState.offset = 0; renderAudit(); };
      });
      $$(".chip[data-outcome]", $("#audit-outcomes")).forEach(function (b) {
        b.onclick = function () { auditState.outcome = b.getAttribute("data-outcome"); auditState.offset = 0; renderAudit(); };
      });
      $("#audit-count").textContent = data.total
        ? "showing " + (data.offset + 1) + " to " + (data.offset + data.entries.length) + " of " + data.total
        : "no matching events";
      $("#audit-pager").innerHTML =
        (auditState.offset > 0 ? '<button class="btn sm" id="audit-prev">Newer</button>' : "") +
        (auditState.offset + data.limit < data.total ? '<button class="btn sm" id="audit-next">Older</button>' : "");
      var prev = $("#audit-prev"), next = $("#audit-next");
      if (prev) prev.onclick = function () { auditState.offset = Math.max(0, auditState.offset - auditState.limit); renderAudit(); };
      if (next) next.onclick = function () { auditState.offset += auditState.limit; renderAudit(); };
      if (!data.entries.length) { $("#audit-table").innerHTML = '<div class="empty">No activity yet. Agent tool calls (memory, skills, secrets, inbox) show up here.</div>'; return; }
      $("#audit-table").innerHTML = '<table class="tbl audit-tbl"><thead><tr><th>When</th><th>Action</th><th>Harness</th><th>Target</th><th>Outcome</th><th>Summary</th></tr></thead><tbody>' +
        data.entries.map(function (e, i) {
          var key = auditState.offset + ":" + i;
          var open = auditState.open[key];
          return '<tr class="clickable" data-row="' + i + '">' +
            '<td class="mono small" title="' + esc(e.ts) + '">' + esc(auditElapsed(e.ts)) + "</td>" +
            '<td><span class="tag">' + esc(e.action) + "</span></td>" +
            '<td class="small mono">' + esc(e.harness || "-") + "</td>" +
            '<td class="small mono">' + esc(e.target || "-") + "</td>" +
            "<td>" + pill(e.outcome, OUTCOME_KIND[e.outcome] || "") + "</td>" +
            '<td class="small">' + esc(e.summary || "") + "</td></tr>" +
            '<tr class="audit-detail" data-detail="' + i + '"' + (open ? "" : " hidden") + '><td colspan="6"><pre class="log">' + esc(JSON.stringify(e, null, 2)) + "</pre></td></tr>";
        }).join("") + "</tbody></table>";
      $$("tr[data-row]", $("#audit-table")).forEach(function (tr) {
        tr.onclick = function () {
          var i = tr.getAttribute("data-row");
          var key = auditState.offset + ":" + i;
          var d = $('tr[data-detail="' + i + '"]', $("#audit-table"));
          auditState.open[key] = d.hidden;
          d.hidden = !d.hidden;
        };
      });
    }).catch(fail);
  }

  function render() {
    renderNav();
    var r = route();
    var fn = { inbox: viewInbox, todos: viewTodos, dashboard: viewDashboard, memory: viewMemory, handoffs: viewHandoffs, skills: viewSkills, secrets: viewSecrets, harnesses: viewHarnesses, activity: viewAudit }[r.section];
    view.scrollTop = 0;
    Promise.resolve(fn(r.arg)).catch(function (e) {
      if (e.status === 401) view.innerHTML = '<div class="card content-narrow"><div class="empty">This page needs the token. Open the URL printed by <span class="mono">switchboard ui</span>.</div></div>';
      else view.innerHTML = '<div class="errbox content-narrow">' + esc(e.message) + "</div>";
    });
  }

  // ---------- inbox (single-card focus mode) ----------
  // Shortcuts: 1-4 pick that option, a approve (option 1), s snooze 2h, S snooze until tomorrow,
  // m toggle "save as rule", v dictate feedback, j/k next/previous card, f focus feedback.
  var ib = { view: "open", cards: [], counts: null, idx: 0, rule: false, busy: false, rec: null, blobs: [] };
  var PRIO = { p0: "err", p1: "warn", p2: "", p3: "" };
  function ago(iso) {
    var s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return "just now";
    if (s < 5400) return Math.round(s / 60) + "m ago";
    if (s < 129600) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }
  function inboxActive() { return route().section === "inbox" && !!$("#ib-root"); }
  function releaseBlobs() { ib.blobs.forEach(function (u) { URL.revokeObjectURL(u); }); ib.blobs = []; }
  function viewInbox() {
    setPage("Inbox", '<div class="seg" id="ib-seg"><button data-v="open">Open</button><button data-v="snoozed">Snoozed</button><button data-v="resolved">Resolved</button></div>');
    $$("#ib-seg button").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-v") === ib.view);
      b.onclick = function () { ib.view = b.getAttribute("data-v"); ib.idx = 0; loadInbox(); };
    });
    view.innerHTML = '<div id="ib-root" class="ib"><div class="faint">Loading</div></div>';
    return loadInbox();
  }
  function loadInbox() {
    return api("GET", "/api/inbox?view=" + ib.view).then(function (r) {
      ib.cards = r.cards; ib.counts = r.counts;
      ib.idx = Math.min(ib.idx, Math.max(r.cards.length - 1, 0));
      counts.inbox = r.counts.open; renderNav();
      $$("#ib-seg button").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-v") === ib.view); });
      renderInbox();
    });
  }
  function renderInbox() {
    var root = $("#ib-root");
    if (!root) return;
    releaseBlobs();
    stopDictation();
    var c = ib.counts || { open: 0, snoozed: 0, resolved: 0 };
    var tabs = EMBED ? '<div class="ib-embed-tabs seg" id="ib-seg2">' + ["open", "snoozed", "resolved"].map(function (v) {
      return '<button data-v="' + v + '" class="' + (v === ib.view ? "on" : "") + '">' + v[0].toUpperCase() + v.slice(1) + " " + c[v] + "</button>";
    }).join("") + "</div>" : "";
    if (ib.view === "resolved") { root.innerHTML = tabs + resolvedList(); bindEmbedTabs(); return; }
    if (!ib.cards.length) {
      root.innerHTML = tabs + '<div class="ib-empty card"><div class="ib-empty-mark">' + icon("check") + "</div><h2>" + (ib.view === "open" ? "Inbox zero" : "Nothing snoozed") +
        '</h2><p class="muted">' + (ib.view === "open" ? "No agent is waiting on you." + (c.snoozed ? " " + c.snoozed + " snoozed." : "") : "Snoozed cards come back on their own.") +
        '</p><p class="faint small">Agents add cards with <span class="mono">switchboard inbox submit</span>.</p></div>';
      bindEmbedTabs(); return;
    }
    var k = ib.cards[ib.idx];
    var meta = pill(k.priority.toUpperCase(), PRIO[k.priority]) +
      (k.blockingCount ? '<span class="pill">blocks ' + esc(k.blockingCount) + "</span>" : "") +
      '<span class="tag">' + esc(k.harness + (k.agent ? "/" + k.agent : "")) + "</span>" +
      (k.project ? '<span class="tag">' + esc(k.project) + "</span>" : "") +
      (k.session ? '<span class="tag" title="Deciding resumes this session with your answer">resumes ' + esc(k.harness) + " session</span>" : "") +
      (k.origin === "auto" ? '<span class="faint small">from the agent\'s closing question</span>' : "") +
      '<span class="faint small">' + esc(ago(k.createdAt)) + "</span>" +
      (k.snoozedUntil && ib.view === "snoozed" ? '<span class="faint small">until ' + esc(new Date(k.snoozedUntil).toLocaleString()) + "</span>" : "");
    var opts = k.options.map(function (o, i) {
      return '<button class="ib-opt' + (i === 0 ? " rec" : "") + '" data-key="' + esc(o.key) + '"><kbd>' + esc(o.key) + "</kbd><span>" + esc(o.label) + "</span></button>";
    }).join("");
    var arts = k.artifacts.length ? '<div class="ib-arts">' + k.artifacts.map(function (a, i) {
      return '<figure><img data-art="' + i + '" alt="' + esc(a.caption || a.file) + '">' + (a.caption ? "<figcaption>" + esc(a.caption) + "</figcaption>" : "") + "</figure>";
    }).join("") + "</div>" : "";
    root.innerHTML = tabs +
      '<div class="ib-nav"><button class="icon-btn" id="ib-prev" title="Previous (k)">&lsaquo;</button><span class="mono small faint">' + (ib.idx + 1) + " of " + ib.cards.length + '</span><button class="icon-btn" id="ib-next" title="Next (j)">&rsaquo;</button></div>' +
      '<article class="ib-card card"><div class="ib-meta">' + meta + "</div>" +
      '<h2 class="ib-title">' + esc(k.title) + '</h2><p class="ib-summary">' + esc(k.summary) + "</p>" +
      (k.details ? '<details class="ib-details"' + (k.harness === "mysi" ? " open" : "") + '><summary>Details</summary><div class="md">' + md(k.details) + "</div></details>" : "") + arts +
      '<div class="ib-opts">' + opts + "</div>" +
      '<div class="ib-feedback"><textarea id="ib-fb" rows="2" maxlength="2000" placeholder="Optional feedback for the agent (f to type, v to dictate)"></textarea>' +
      '<button class="icon-btn" id="ib-mic" title="Dictate (v)">' + icon("mic") + "</button></div>" +
      '<div class="ib-custom"><input type="text" id="ib-custom" maxlength="200" placeholder="Or write your own answer" autocomplete="off">' +
      '<button class="btn primary" id="ib-custom-send">Send</button></div>' +
      '<div class="ib-actions"><button class="btn sm" id="ib-z2">' + icon("clock") + '<span>Snooze 2h</span><kbd>s</kbd></button>' +
      '<button class="btn sm" id="ib-zt"><span>Tomorrow</span><kbd>S</kbd></button>' +
      '<button class="btn sm' + (ib.rule ? " on" : "") + '" id="ib-rule" aria-pressed="' + ib.rule + '">' + icon("pin") + '<span>Save as rule</span><kbd>m</kbd></button></div>' +
      "</article>" +
      '<div class="ib-keys faint small"><span><kbd>1</kbd>-<kbd>4</kbd> decide</span><span><kbd>a</kbd> approve</span><span><kbd>s</kbd> snooze</span><span><kbd>m</kbd> rule</span><span><kbd>v</kbd> dictate</span><span><kbd>j</kbd>/<kbd>k</kbd> move</span></div>';
    $$(".ib-opt", root).forEach(function (b) { b.onclick = function () { decideCard(b.getAttribute("data-key")); }; });
    $("#ib-prev").onclick = function () { moveCard(-1); };
    $("#ib-next").onclick = function () { moveCard(1); };
    $("#ib-z2").onclick = function () { snoozeCard("2h"); };
    $("#ib-zt").onclick = function () { snoozeCard("tomorrow"); };
    $("#ib-rule").onclick = toggleRule;
    $("#ib-mic").onclick = toggleDictation;
    $("#ib-custom-send").onclick = decideCustom;
    $("#ib-custom").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); decideCustom(); } });
    bindEmbedTabs();
    k.artifacts.forEach(function (a, i) {
      fetch("/api/inbox/artifact/" + encodeURIComponent(k.id) + "/" + encodeURIComponent(a.file), { headers: { "x-switchboard-token": TOKEN } })
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); })
        .then(function (b) { var u = URL.createObjectURL(b); ib.blobs.push(u); var img = $('[data-art="' + i + '"]', root); if (img) img.src = u; })
        .catch(function () { var img = $('[data-art="' + i + '"]', root); if (img) img.replaceWith(Object.assign(document.createElement("div"), { className: "faint small", textContent: "image unavailable" })); });
    });
  }
  function bindEmbedTabs() {
    $$("#ib-seg2 button").forEach(function (b) { b.onclick = function () { ib.view = b.getAttribute("data-v"); ib.idx = 0; loadInbox().catch(fail); }; });
  }
  function resolvedList() {
    if (!ib.cards.length) return '<div class="card"><div class="empty">No resolved decisions yet. Resolved cards are kept for 30 days.</div></div>';
    return '<div class="card"><ul class="list">' + ib.cards.map(function (k) {
      return '<li><div class="grow"><div>' + esc(k.title) + '</div><div class="faint small">' + esc(k.harness) + " &middot; " + esc(ago(k.decidedAt)) + " &middot; " +
        esc(k.decisionLabel) + (k.feedback ? " &middot; &ldquo;" + esc(k.feedback) + "&rdquo;" : "") + "</div>" +
        wakeDetail(k) + "</div>" +
        (k.savedAsRule ? pill("rule", "ok") : "") + wakePill(k) + "</li>";
    }).join("") + "</ul></div>";
  }
  var WAKE = { waking: ["resuming ", "warn"], woken: ["resumed ", "ok"], failed: ["resume failed", "err"] };
  function wakePill(k) {
    if (!k.wake) return k.pickedUpAt ? pill("picked up", "") : pill("waiting for agent", "warn");
    var w = WAKE[k.wake.status] || [k.wake.status, ""];
    return pill(k.wake.status === "failed" ? w[0] : w[0] + k.harness, w[1]);
  }
  function wakeDetail(k) {
    if (!k.wake) return "";
    if (k.wake.status === "failed") return '<div class="small ib-wake-err">' + esc(k.wake.error || "the resume failed") + "</div>";
    if (k.wake.status === "woken" && k.wake.reply) return '<details class="small"><summary class="faint">Agent replied ' + esc(ago(k.wake.finishedAt || k.decidedAt)) + '</summary><div class="mono small ib-wake-reply">' + esc(k.wake.reply) + "</div></details>";
    return k.wake.status === "waking" ? '<div class="faint small">Resuming the session with your answer since ' + esc(ago(k.wake.startedAt || k.decidedAt)) + "</div>" : "";
  }
  function moveCard(d) {
    if (!ib.cards.length) return;
    ib.idx = (ib.idx + d + ib.cards.length) % ib.cards.length;
    ib.rule = false;
    renderInbox();
  }
  function toggleRule() {
    ib.rule = !ib.rule;
    var b = $("#ib-rule");
    if (b) { b.classList.toggle("on", ib.rule); b.setAttribute("aria-pressed", String(ib.rule)); }
    toast(ib.rule ? "This decision will be saved as a standing rule in memory/" : "Rule off");
  }
  function decideCard(key) {
    var k = ib.cards[ib.idx];
    if (!k || ib.busy || ib.view === "resolved") return;
    if (!k.options.some(function (o) { return o.key === key; })) return;
    ib.busy = true;
    var fb = $("#ib-fb") ? $("#ib-fb").value.trim() : "";
    api("POST", "/api/inbox/" + encodeURIComponent(k.id) + "/decide", { decision: key, feedback: fb || undefined, save_rule: ib.rule })
      .then(function (r) {
        decisionToast(r);
        ib.rule = false;
        if (r.rule) refreshGit();
        return loadInbox();
      })
      .catch(fail)
      .then(function () { ib.busy = false; });
  }
  function decisionToast(r) {
    toast("Decided: " + r.card.decisionLabel + (r.rule ? " (rule saved)" : "") +
      (r.card.wake ? (r.card.wake.status === "failed" ? ". Resume failed: " + r.card.wake.error : ". Resuming the " + r.card.harness + " session") : ""), r.card.wake && r.card.wake.status === "failed");
  }
  function decideCustom() {
    var k = ib.cards[ib.idx];
    if (!k || ib.busy || ib.view === "resolved") return;
    var inp = $("#ib-custom");
    if (!inp) return;
    var text = inp.value.trim();
    if (!text) return;
    ib.busy = true;
    api("POST", "/api/inbox/" + encodeURIComponent(k.id) + "/decide", { decision: text, save_rule: ib.rule })
      .then(function (r) {
        decisionToast(r);
        ib.rule = false;
        if (r.rule) refreshGit();
        return loadInbox();
      })
      .catch(fail)
      .then(function () { ib.busy = false; });
  }
  function snoozeCard(until) {
    var k = ib.cards[ib.idx];
    if (!k || ib.busy || ib.view === "resolved") return;
    ib.busy = true;
    api("POST", "/api/inbox/" + encodeURIComponent(k.id) + "/snooze", { until: until })
      .then(function () { toast("Snoozed until " + (until === "2h" ? "2 hours from now" : "tomorrow 9am")); return loadInbox(); })
      .catch(fail)
      .then(function () { ib.busy = false; });
  }
  // Free, on-device-or-browser dictation via the Web Speech API. Nothing is sent to Switchboard
  // until you decide; the transcript lands in the feedback box where you can edit it.
  function stopDictation() { if (ib.rec) { try { ib.rec.stop(); } catch (e) { /* already stopped */ } ib.rec = null; } var m = $("#ib-mic"); if (m) m.classList.remove("live"); }
  function toggleDictation() {
    if (ib.rec) { stopDictation(); return; }
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var box = $("#ib-fb");
    if (!SR || !box) { toast("Dictation is not available in this browser. Type instead, or use the OS dictation key.", true); if (box) box.focus(); return; }
    var rec = new SR();
    rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || "en-US";
    var base = box.value ? box.value.replace(/\s*$/, " ") : "";
    rec.onresult = function (e) {
      var finalText = "", interim = "";
      for (var i = 0; i < e.results.length; i++) { if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript; }
      box.value = (base + finalText + interim).slice(0, 2000);
    };
    rec.onerror = function (e) { toast("Dictation stopped: " + (e.error || "error"), true); stopDictation(); };
    rec.onend = function () { if (ib.rec === rec) stopDictation(); };
    try { rec.start(); ib.rec = rec; $("#ib-mic").classList.add("live"); toast("Listening. Press v again to stop."); } catch (err) { fail(err); }
  }
  document.addEventListener("keydown", function (e) {
    if (!inboxActive() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!$("#palette").hidden || !$("#modal").hidden) return;
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || "");
    if (typing) { if (e.key === "Escape") e.target.blur(); return; }
    var k = e.key, handled = true;
    if (/^[1-4]$/.test(k)) decideCard(k);
    else if (k === "a") decideCard("1");
    else if (k === "s") snoozeCard("2h");
    else if (k === "S") snoozeCard("tomorrow");
    else if (k === "m") { if (ib.view !== "resolved" && ib.cards.length) toggleRule(); }
    else if (k === "v") { if ($("#ib-fb")) toggleDictation(); }
    else if (k === "f") { var fb = $("#ib-fb"); if (fb) fb.focus(); }
    else if (k === "j" || k === "ArrowRight") moveCard(1);
    else if (k === "k" || k === "ArrowLeft") moveCard(-1);
    else handled = false;
    if (handled) e.preventDefault();
  });

  // ---------- command palette ----------
  var palItems = [], palSel = 0, palNotes = [], palSkills = [];
  function openPalette() {
    $("#palette").hidden = false;
    var inp = $("#palette-input");
    inp.value = "";
    inp.focus();
    palNotes = []; palSkills = [];
    renderPalette("");
    api("GET", "/api/memory").then(function (r) { palNotes = r.results; renderPalette(inp.value); }).catch(function () {});
    api("GET", "/api/skills").then(function (r) { palSkills = r; renderPalette(inp.value); }).catch(function () {});
  }
  function closePalette() { $("#palette").hidden = true; }
  function renderPalette(q) {
    q = q.toLowerCase().trim();
    var match = function (s) { return !q || s.toLowerCase().indexOf(q) !== -1; };
    palItems = SECTIONS.filter(function (s) { return match(s.label); }).map(function (s) { return { label: s.label, kind: "Section", icon: s.icon, run: function () { go(s.id); } }; })
      .concat(palNotes.filter(function (n) { return match(n.title) || match(n.path); }).slice(0, 12).map(function (n) {
        return { label: n.title, kind: n.type === "handoff" ? "Handoff" : "Note", icon: "memory", run: function () { memState.selected = n.path; go("memory", n.path); } };
      }))
      .concat(palSkills.filter(function (s) { return match(s.name); }).slice(0, 8).map(function (s) {
        return { label: s.name, kind: "Skill", icon: "skills", run: function () { go("skills", s.name); } };
      }))
      .concat(match("toggle dark mode theme") ? [{ label: "Toggle dark mode", kind: "Action", icon: "moon", run: function () { $("#theme-toggle").click(); } }] : []);
    palSel = Math.min(palSel, Math.max(palItems.length - 1, 0));
    $("#palette-list").innerHTML = palItems.length ? palItems.map(function (it, i) {
      return '<li data-i="' + i + '" class="' + (i === palSel ? "sel" : "") + '">' + icon(it.icon) + "<span>" + esc(it.label) + '</span><span class="kind">' + it.kind + "</span></li>";
    }).join("") : '<div class="palette-group">No results</div>';
    $$("#palette-list li").forEach(function (li) {
      li.onmousemove = function () { palSel = +li.getAttribute("data-i"); $$("#palette-list li").forEach(function (x) { x.classList.toggle("sel", x === li); }); };
      li.onclick = function () { choose(+li.getAttribute("data-i")); };
    });
  }
  function choose(i) { var it = palItems[i]; closePalette(); if (it) it.run(); }
  $("#palette-input").addEventListener("input", function (e) { palSel = 0; renderPalette(e.target.value); });
  $("#palette-input").addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown") { palSel = Math.min(palSel + 1, palItems.length - 1); renderPalette(e.target.value); e.preventDefault(); }
    else if (e.key === "ArrowUp") { palSel = Math.max(palSel - 1, 0); renderPalette(e.target.value); e.preventDefault(); }
    else if (e.key === "Enter") { choose(palSel); e.preventDefault(); }
  });
  $("#palette").addEventListener("mousedown", function (e) { if (e.target.id === "palette") closePalette(); });
  $("#open-palette").addEventListener("click", openPalette);
  document.addEventListener("keydown", function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#palette").hidden ? openPalette() : closePalette(); }
    else if (e.key === "Escape") { if (!$("#palette").hidden) closePalette(); else if (!$("#modal").hidden) closeModal(); else if (!$("#sidebar-backdrop").hidden) closeDrawer(); }
  });

  // ---------- boot ----------
  hydrateIcons();
  syncThemeLabel();
  window.addEventListener("hashchange", function () {
    var r = route();
    if (r.section === "memory" && $("#mem-list") && r.arg) { memState.selected = r.arg; memState.editing = false; renderNav(); renderMemoryList(); renderNote(); return; }
    render();
  });
  api("GET", "/api/dashboard").then(function (d) {
    counts = { inbox: d.inboxOpenCount, todos: d.counts.todos, memory: d.counts.notes, handoffs: d.counts.handoffs, skills: d.counts.skills, secrets: d.counts.secrets };
    gitState = d.git;
    $("#home-path").textContent = d.home;
    renderNav();
  }).catch(function () {});
  render();

  // ---------- gentle live refresh (every 5s, only while the tab is visible) ----------
  function userTyping() {
    var a = document.activeElement;
    return !!a && a !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
  }
  function pollTick() {
    if (document.visibilityState !== "visible") return;
    if (inboxActive()) {
      if (ib.busy || ib.rec) return; // mid-decision or dictating
      if (userTyping()) return; // typing feedback or a custom answer
      loadInbox().catch(function () {});
    } else if (route().section === "todos" && $("#td-list")) {
      if (!$("#modal").hidden) return; // a modal is open
      if (userTyping()) return; // typing in an input/textarea
      loadTodos().catch(function () {});
    }
  }
  setInterval(pollTick, 5000);
})();
