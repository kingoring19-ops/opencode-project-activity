const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Layout = ctx.GetService("Layout");
  const I18n = ctx.GetService("I18n");
  let Timeline = null;
  try {
    Timeline = ctx.GetService("Timeline");
  } catch (e) {
    Timeline = null;
  }

  const changed = ctx.CreateSignal();
  const searchEditor = ctx.CreateEditor("");
  const PANEL_ID = "activity";
  let lastRoutedId = "";
  const initialRouted = Sessions.Routed();
  if (initialRouted && initialRouted.id) lastRoutedId = initialRouted.id;

  // Per-session live activity state, keyed by session id.
  // Root sessions aggregate their descendants when the panel renders.
  const states = new Map();
  const parents = new Map();
  const tabBySession = new Map();
  const expandedKeys = new Set();

  let orderSeq = 0;
  let lastFireAt = 0;
  let fireScheduled = false;

  const STYLE = {
    label: Object.freeze({ size: 10, weight: "medium", color: "text-weaker" }),
    title: Object.freeze({ size: 14, weight: "semibold", color: "text-strong" }),
    card: Object.freeze({ w: "full", pad: 10, gap: 2, fill: "surface-1", radius: 8 }),
    statValue: Object.freeze({ size: 16, weight: "semibold", color: "text-strong" }),
    statSub: Object.freeze({ size: 10, color: "text-weaker" }),
    weak: Object.freeze({ size: 11, color: "text-weak" }),
    tiny: Object.freeze({ size: 10, color: "text-weaker" }),
    mono: Object.freeze({ size: 11, color: "text-weak", mono: true }),
    detail: Object.freeze({ size: 11, color: "text-weak" }),
    feedTitle: Object.freeze({ size: 12, weight: "medium", color: "text-base" }),
    time: Object.freeze({ size: 10, color: "text-weaker", mono: true }),
  };

  function notify(immediate) {
    const now = Date.now();
    if (immediate || now - lastFireAt > 100) {
      lastFireAt = now;
      changed.Fire();
      return;
    }
    if (fireScheduled) return;
    fireScheduled = true;
    task.delay(0.12, () => {
      fireScheduled = false;
      lastFireAt = Date.now();
      changed.Fire();
    });
  }

  function ensureState(sid) {
    let s = states.get(sid);
    if (!s) {
      s = {
        id: sid,
        parentId: parents.get(sid) || null,
        title: "",
        agent: "",
        busy: false,
        busySince: 0,
        lastEventAt: 0,
        phase: "idle",
        step: null,
        compacting: false,
        error: null,
        tools: new Map(),
        pendingNames: new Map(),
        pendingInputs: new Map(),
        shells: new Map(),
        feed: [],
        files: new Map(),
        pendingPermissions: new Map(),
        textStreams: new Map(),
        reasoningStreams: new Map(),
        textActiveAt: 0,
        reasoningActiveAt: 0,
        lastText: null,
        lastReasoning: null,
        usageCost: null,
        tokens: null,
      };
      states.set(sid, s);
      if (states.size > 120) pruneStates();
    }
    return s;
  }

  function pruneStates() {
    for (const [sid, s] of states) {
      if (states.size <= 100) break;
      if (!s.busy) states.delete(sid);
    }
  }

  function pruneTools(s) {
    if (s.tools.size <= 120) return;
    for (const [id, tool] of s.tools) {
      if (s.tools.size <= 100) break;
      if (tool.status !== "running") s.tools.delete(id);
    }
  }

  function pushFeed(s, item) {
    item.order = ++orderSeq;
    s.feed.push(item);
    if (s.feed.length > 80) s.feed.splice(0, s.feed.length - 80);
  }

  function normalizePath(p) {
    return String(p || "").replace(/\\/g, "/");
  }

  function relPath(p, dir) {
    let s = normalizePath(p);
    const d = normalizePath(dir).replace(/\/+$/, "");
    if (d && s.toLowerCase().startsWith(d.toLowerCase() + "/")) s = s.slice(d.length + 1);
    return s;
  }

  function shortText(value, max) {
    let s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    if (s.length > max) s = s.slice(0, Math.max(0, max - 1)) + "…";
    return s;
  }

  function firstLine(value, max) {
    const raw = String(value == null ? "" : value).split(/\r?\n/).find((x) => x.trim());
    return shortText(raw || "", max);
  }

  function errorText(err) {
    if (!err) return "";
    if (typeof err === "string") return shortText(err, 300);
    const msg = err.message || err.name || err.type;
    if (msg) return shortText(msg, 300);
    try {
      return shortText(JSON.stringify(err), 300);
    } catch (e) {
      return shortText(String(err), 300);
    }
  }

  function contentText(content) {
    if (!Array.isArray(content)) return "";
    const parts = [];
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      if (typeof part.text === "string" && part.text.trim()) parts.push(part.text.trim());
      else if (typeof part.content === "string" && part.content.trim()) parts.push(part.content.trim());
    }
    return shortText(parts.join(" · "), 300);
  }

  function toolDisplayName(name) {
    const n = String(name || "tool").toLowerCase();
    if (n === "bash") return "shell";
    if (n === "webfetch") return "fetch";
    if (n === "websearch") return "search";
    return n;
  }

  // Shell output is intentionally hidden from the Project Activity sidebar.
  function isShellToolName(name) {
    const n = String(name || "").toLowerCase();
    return n === "shell" || n === "bash";
  }

  function toolIcon(name) {
    const n = String(name || "").toLowerCase();
    if (n === "shell" || n === "bash") return "terminal";
    if (n === "read") return "file";
    if (n === "edit" || n === "write" || n === "multiedit" || n === "patch" || n === "apply_patch") return "pencil";
    if (n === "grep" || n === "glob") return "search";
    if (n === "webfetch" || n === "websearch") return "globe";
    if (n === "task" || n === "subagent") return "bot";
    if (n === "todowrite") return "list";
    if (n === "question") return "message-circle";
    if (n === "skill") return "sparkles";
    return "wrench";
  }

  function fileEntriesForTool(name, input) {
    const out = [];
    if (!input || typeof input !== "object") return out;
    const n = String(name || "").toLowerCase();
    const direct = input.filePath || input.file_path || input.path || input.filename;
    if (n === "read") {
      if (direct) out.push({ path: direct, op: "read" });
      return out;
    }
    if (n === "edit" || n === "write" || n === "multiedit" || n === "notebookedit") {
      if (direct) out.push({ path: direct, op: "edit" });
      return out;
    }
    if (n === "patch" || n === "apply_patch") {
      const text = String(input.patchText || input.patch || input.input || "");
      const re = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
      let m;
      while ((m = re.exec(text))) out.push({ path: m[1].trim(), op: "edit" });
      if (!out.length && direct) out.push({ path: direct, op: "edit" });
      return out;
    }
    if (direct && /(edit|write|create|delete)/.test(n)) out.push({ path: direct, op: "edit" });
    return out;
  }

  function toolDetail(name, input, dir) {
    const n = String(name || "").toLowerCase();
    const i = input && typeof input === "object" ? input : {};
    if (n === "shell" || n === "bash") return firstLine(i.command || i.cmd || i.script || "", 160);
    if (n === "read") {
      let p = relPath(i.filePath || i.path || "", dir);
      if (i.offset || i.limit) p += ":" + (i.offset || 1) + (i.limit ? "+" + i.limit : "");
      return p;
    }
    if (n === "edit" || n === "write" || n === "multiedit" || n === "patch" || n === "apply_patch") {
      const fp = i.filePath || i.path;
      if (fp) return relPath(fp, dir);
      return fileEntriesForTool(n, i).map((e) => relPath(e.path, dir)).join(", ");
    }
    if (n === "grep" || n === "glob") {
      const pat = i.pattern || i.query || "";
      return shortText(pat + (i.path ? "  " + relPath(i.path, dir) : ""), 140);
    }
    if (n === "webfetch") return shortText(i.url || i.urlString || "", 140);
    if (n === "websearch") return shortText(i.query || "", 140);
    if (n === "task" || n === "subagent") return shortText(i.description || i.subagent_type || i.agent || i.prompt || "", 120);
    if (n === "todowrite") {
      const todos = Array.isArray(i.todos) ? i.todos : [];
      const done = todos.filter((td) => td && (td.status === "completed" || td.completed)).length;
      return done + "/" + todos.length + " done";
    }
    if (n === "question") {
      const qs = Array.isArray(i.questions) ? i.questions : [];
      const first = qs[0];
      return shortText((first && first.question) || i.question || "", 120);
    }
    if (n === "skill") return shortText(i.name || i.skill || "", 100);
    const parts = [];
    for (const k of Object.keys(i)) {
      const v = i[k];
      if (v == null || typeof v === "object") continue;
      parts.push(k + ": " + shortText(v, 50));
      if (parts.length >= 2) break;
    }
    return parts.join(" · ");
  }

  function addFile(s, path, op, at) {
    if (!path) return;
    const key = normalizePath(path);
    if (!key || /^[a-z]+:\/\//i.test(key)) return;
    let f = s.files.get(key);
    if (!f) {
      f = { path: key, ops: new Set(), lastAt: at || Date.now(), count: 0 };
      s.files.set(key, f);
    }
    f.ops.add(op);
    f.lastAt = Math.max(f.lastAt || 0, at || Date.now());
    f.count++;
  }

  function markToolFiles(s, tool) {
    for (const e of fileEntriesForTool(tool.name, tool.input)) addFile(s, e.path, e.op, tool.startedAt || Date.now());
  }

  // ---------------------------------------------------------------- events

  function handleEvent(event) {
    if (!event || !event.type) return;
    const type = event.type;
    const data = event.data || {};
    const at = Date.now();

    if (type === "permission.asked" || type === "permission.replied") {
      const psid = data.sessionID;
      if (!psid) return;
      const pstate = ensureState(psid);
      pstate.lastEventAt = at;
      if (type === "permission.asked") {
        pstate.pendingPermissions.set(data.id, {
          id: data.id,
          action: data.action || "",
          resources: Array.isArray(data.resources) ? data.resources : [],
          message: data.message || "",
          at,
        });
        const detail = shortText([data.action || ""].concat(pstate.pendingPermissions.get(data.id).resources).join(" · "), 140);
        pushFeed(pstate, {
          id: "perm:" + data.id,
          at,
          kind: "permission",
          titleKey: "event.permissionAsked",
          detail,
          tone: "warning",
          icon: "alert-triangle",
        });
      } else {
        pstate.pendingPermissions.delete(data.requestID);
        const reply = typeof data.reply === "string" ? data.reply : data.reply ? JSON.stringify(data.reply) : "";
        pushFeed(pstate, {
          id: "perm:" + (++orderSeq),
          at,
          kind: "info",
          titleKey: "event.permissionReplied",
          titleArgs: { reply },
          tone: reply === "reject" || reply === "deny" ? "warning" : "success",
          icon: reply === "reject" || reply === "deny" ? "alert-triangle" : "circle-check",
        });
      }
      notify(true);
      return;
    }

    const sid = data.sessionID;
    if (!sid) return;
    const s = ensureState(sid);
    s.lastEventAt = at;

    switch (type) {
      case "session.created": {
        if (data.parentID) {
          parents.set(sid, data.parentID);
          s.parentId = data.parentID;
        }
        if (data.title) s.title = data.title;
        if (data.agent) s.agent = data.agent;
        if (data.parentID) {
          pushFeed(s, {
            id: "ev:" + (++orderSeq),
            at,
            kind: "subagent",
            titleKey: "event.subagentStarted",
            detail: shortText([data.agent || "", data.title || ""].filter(Boolean).join(" · ") || sid, 140),
            tone: "accent",
            icon: "bot",
          });
        }
        notify(true);
        return;
      }
      case "session.renamed": {
        if (data.title) s.title = data.title;
        notify(true);
        return;
      }
      case "session.agent.selected": {
        if (data.agent) s.agent = data.agent;
        notify(false);
        return;
      }
      case "session.execution.started": {
        s.busy = true;
        s.busySince = s.busySince || at;
        s.error = null;
        s.phase = "working";
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "info",
          titleKey: "event.turnStarted",
          tone: "accent",
          icon: "activity",
        });
        notify(true);
        return;
      }
      case "session.execution.succeeded": {
        s.busy = false;
        s.busySince = 0;
        s.step = null;
        s.phase = "idle";
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "success",
          titleKey: "event.turnCompleted",
          tone: "success",
          icon: "circle-check",
        });
        notify(true);
        return;
      }
      case "session.execution.failed": {
        s.busy = false;
        s.busySince = 0;
        s.step = null;
        s.phase = "error";
        const msg = errorText(data.error);
        s.error = { message: msg, at };
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "error",
          titleKey: "event.turnFailed",
          detail: msg,
          tone: "danger",
          icon: "circle-x",
        });
        notify(true);
        return;
      }
      case "session.execution.interrupted": {
        s.busy = false;
        s.busySince = 0;
        s.step = null;
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "warning",
          titleKey: "event.interrupted",
          detail: data.reason || "",
          tone: "warning",
          icon: "alert-triangle",
        });
        notify(true);
        return;
      }
      case "session.idle": {
        s.busy = false;
        s.busySince = 0;
        s.step = null;
        s.textStreams.clear();
        s.reasoningStreams.clear();
        notify(true);
        return;
      }
      case "session.step.started": {
        s.busy = true;
        s.busySince = s.busySince || at;
        s.step = {
          agent: data.agent || "",
          modelId: (data.model && data.model.id) || "",
          providerId: (data.model && data.model.providerID) || "",
          started: data.started || at,
        };
        if (data.agent) s.agent = data.agent;
        notify(false);
        return;
      }
      case "session.step.ended": {
        s.step = null;
        if (Array.isArray(data.files)) {
          for (const f of data.files) if (typeof f === "string") addFile(s, f, "edit", at);
        }
        if (data.cost != null) s.usageCost = data.cost;
        if (data.tokens) s.tokens = data.tokens;
        notify(false);
        return;
      }
      case "session.step.failed": {
        s.step = null;
        const msg = errorText(data.error);
        s.error = { message: msg, at };
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "error",
          titleKey: "event.stepFailed",
          detail: msg,
          messageId: data.assistantMessageID || "",
          tone: "danger",
          icon: "circle-x",
        });
        notify(true);
        return;
      }
      case "session.text.started": {
        const key = String(data.assistantMessageID || "m") + ":" + String(data.ordinal || 0);
        s.textStreams.set(key, "");
        s.textActiveAt = at;
        notify(false);
        return;
      }
      case "session.text.delta": {
        const key = String(data.assistantMessageID || "m") + ":" + String(data.ordinal || 0);
        const prev = s.textStreams.get(key) || "";
        const next = prev + String(data.delta || "");
        s.textStreams.set(key, next.length > 4000 ? next.slice(next.length - 4000) : next);
        s.textActiveAt = at;
        notify(false);
        return;
      }
      case "session.text.ended": {
        const key = String(data.assistantMessageID || "m") + ":" + String(data.ordinal || 0);
        const text = data.text || s.textStreams.get(key) || "";
        s.textStreams.delete(key);
        s.textActiveAt = at;
        if (text.trim()) {
          // Keep the latest text only for the Now card; do not add an Assistant row to the feed.
          s.lastText = { text: shortText(text, 600), at };
        }
        notify(true);
        return;
      }
      case "session.reasoning.started": {
        const key = String(data.assistantMessageID || "m") + ":" + String(data.ordinal || 0);
        s.reasoningStreams.set(key, "");
        s.reasoningActiveAt = at;
        notify(false);
        return;
      }
      case "session.reasoning.delta": {
        const key = String(data.assistantMessageID || "m") + ":" + String(data.ordinal || 0);
        const prev = s.reasoningStreams.get(key) || "";
        const next = prev + String(data.delta || "");
        s.reasoningStreams.set(key, next.length > 4000 ? next.slice(next.length - 4000) : next);
        s.reasoningActiveAt = at;
        notify(false);
        return;
      }
      case "session.reasoning.ended": {
        const key = String(data.assistantMessageID || "m") + ":" + String(data.ordinal || 0);
        const text = data.text || s.reasoningStreams.get(key) || "";
        s.reasoningStreams.delete(key);
        s.reasoningActiveAt = at;
        if (text.trim()) {
          s.lastReasoning = { text: shortText(text, 600), at };
          pushFeed(s, {
            id: "ev:" + (++orderSeq),
            at,
            kind: "thinking",
            titleKey: "event.thinking",
            detail: shortText(text, 260),
            messageId: data.assistantMessageID || "",
            tone: "info",
            icon: "brain",
          });
        }
        notify(false);
        return;
      }
      case "session.tool.input.started": {
        if (data.id && data.name) s.pendingNames.set(data.id, data.name);
        return;
      }
      case "session.tool.input.delta": {
        if (!data.id) return;
        const prev = s.pendingInputs.get(data.id) || "";
        s.pendingInputs.set(data.id, prev + String(data.delta || ""));
        return;
      }
      case "session.tool.input.ended": {
        if (data.id) s.pendingInputs.set(data.id, String(data.text || ""));
        return;
      }
      case "session.tool.called": {
        if (!data.id) return;
        const name = s.pendingNames.get(data.id) || "tool";
        let input = data.input && typeof data.input === "object" ? data.input : {};
        if ((!input || Object.keys(input).length === 0) && s.pendingInputs.get(data.id)) {
          try {
            input = JSON.parse(s.pendingInputs.get(data.id));
          } catch (e) {
            // keep empty object
          }
        }
        s.pendingNames.delete(data.id);
        s.pendingInputs.delete(data.id);
        const existing = s.tools.get(data.id);
        const tool = existing || {
          id: data.id,
          sid,
          name,
          input,
          status: "running",
          startedAt: at,
          endedAt: 0,
          errorText: "",
          messageId: "",
          progressAt: 0,
        };
        if (name !== "tool" || !tool.name) tool.name = name;
        if (input && Object.keys(input).length) tool.input = input;
        if (data.assistantMessageID) tool.messageId = data.assistantMessageID;
        tool.status = "running";
        tool.endedAt = 0;
        if (!tool.startedAt) tool.startedAt = at;
        s.tools.set(data.id, tool);
        pruneTools(s);
        markToolFiles(s, tool);
        s.phase = "tool";
        notify(true);
        return;
      }
      case "session.tool.progress": {
        if (!data.id) return;
        const tool = s.tools.get(data.id);
        if (tool) {
          tool.progressAt = at;
          tool.progress = data.metadata || null;
        }
        return;
      }
      case "session.tool.success": {
        if (!data.id) return;
        let tool = s.tools.get(data.id);
        const isNew = !tool;
        if (!tool) {
          let input = {};
          const pending = s.pendingInputs.get(data.id);
          if (pending) {
            try {
              input = JSON.parse(pending);
            } catch (e) {
              input = {};
            }
          }
          tool = {
            id: data.id,
            sid,
            name: s.pendingNames.get(data.id) || "tool",
            input,
            status: "running",
            startedAt: at,
            endedAt: 0,
            errorText: "",
            messageId: "",
            progressAt: 0,
          };
          s.tools.set(data.id, tool);
        }
        if (data.assistantMessageID) tool.messageId = data.assistantMessageID;
        tool.status = "completed";
        tool.endedAt = at;
        tool.outputText = contentText(data.content);
        s.pendingNames.delete(data.id);
        s.pendingInputs.delete(data.id);
        if (isNew) markToolFiles(s, tool);
        pruneTools(s);
        notify(true);
        return;
      }
      case "session.tool.failed": {
        if (!data.id) return;
        let tool = s.tools.get(data.id);
        const isNew = !tool;
        if (!tool) {
          let input = {};
          const pending = s.pendingInputs.get(data.id);
          if (pending) {
            try {
              input = JSON.parse(pending);
            } catch (e) {
              input = {};
            }
          }
          tool = {
            id: data.id,
            sid,
            name: s.pendingNames.get(data.id) || "tool",
            input,
            status: "running",
            startedAt: at,
            endedAt: 0,
            errorText: "",
            messageId: "",
            progressAt: 0,
          };
          s.tools.set(data.id, tool);
        }
        if (data.assistantMessageID) tool.messageId = data.assistantMessageID;
        tool.status = "failed";
        tool.endedAt = at;
        tool.errorText = errorText(data.error) || contentText(data.content);
        s.pendingNames.delete(data.id);
        s.pendingInputs.delete(data.id);
        if (isNew) markToolFiles(s, tool);
        pruneTools(s);
        notify(true);
        return;
      }
      case "session.shell.started": {
        const sh = data.shell || {};
        const cmd = String(sh.command || "");
        let duplicate = false;
        for (const tool of s.tools.values()) {
          if ((tool.name === "shell" || tool.name === "bash") && tool.status === "running" && String((tool.input && tool.input.command) || "").trim() === cmd.trim()) {
            duplicate = true;
            break;
          }
        }
        if (!duplicate) {
          const key = sh.id || "shell-" + (++orderSeq);
          const item = {
            id: "shell:" + sid + ":" + key,
            at: (sh.time && sh.time.started) || at,
            kind: "shell",
            titleKey: "event.shell",
            detail: firstLine(cmd, 160),
            fullDetail: cmd,
            tone: "accent",
            icon: "terminal",
            status: "running",
            expandable: true,
            shellKey: key,
          };
          s.shells.set(key, item);
          pushFeed(s, item);
          notify(true);
        }
        return;
      }
      case "session.shell.ended": {
        const sh = data.shell || {};
        const item = s.shells.get(sh.id);
        if (item) {
          const failed = sh.status && sh.status !== "exited" ? true : sh.exit != null && sh.exit !== 0;
          item.status = failed ? "failed" : "completed";
          item.endedAt = at;
          item.tone = failed ? "danger" : "success";
          item.icon = failed ? "circle-x" : "circle-check";
          item.titleKey = "event.shellDone";
          if (sh.exit != null) item.detail = firstLine(sh.command || item.detail, 120) + " · exit " + sh.exit;
          s.shells.delete(sh.id);
          notify(true);
        }
        return;
      }
      case "session.retry.scheduled": {
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "warning",
          titleKey: "event.retry",
          titleArgs: { attempt: data.attempt || 1 },
          detail: errorText(data.error),
          messageId: data.assistantMessageID || "",
          tone: "warning",
          icon: "alert-triangle",
        });
        notify(true);
        return;
      }
      case "session.compaction.started": {
        s.compacting = true;
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "info",
          titleKey: "event.compactionStarted",
          tone: "accent",
          icon: "activity",
        });
        notify(true);
        return;
      }
      case "session.compaction.ended": {
        s.compacting = false;
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "success",
          titleKey: "event.compactionEnded",
          tone: "success",
          icon: "circle-check",
        });
        notify(true);
        return;
      }
      case "session.synthetic": {
        pushFeed(s, {
          id: "ev:" + (++orderSeq),
          at,
          kind: "info",
          titleKey: "event.synthetic",
          detail: shortText(data.text || "", 220),
          tone: "info",
          icon: "info",
        });
        notify(false);
        return;
      }
      case "session.usage.updated": {
        if (data.cost != null) s.usageCost = data.cost;
        if (data.tokens) s.tokens = data.tokens;
        return;
      }
      case "session.deleted": {
        states.delete(sid);
        parents.delete(sid);
        notify(true);
        return;
      }
      default:
        return;
    }
  }

  Server.OnEvent("session.").Connect((event) => {
    try {
      handleEvent(event);
    } catch (e) {
      console.error("project-activity session event:", e);
    }
  });

  Server.OnEvent("permission.").Connect((event) => {
    try {
      handleEvent(event);
    } catch (e) {
      console.error("project-activity permission event:", e);
    }
  });

  Sessions.RoutedChanged.Connect((session) => {
    try {
      if (session && session.id) {
        Server.Invalidate("/api/session/" + Server.EncodeUri(session.id) + "/message");
        if (session.id !== lastRoutedId) {
          lastRoutedId = session.id;
          if (searchEditor.Text()) searchEditor.SetText("");
        }
      }
    } catch (e) {
      // ignore
    }
    notify(true);
  });

  // ------------------------------------------------------------- data helpers

  function getSession(sid) {
    try {
      return Sessions.Get(sid) || null;
    } catch (e) {
      return null;
    }
  }

  function collectTree(rootSid) {
    const parentOf = new Map();
    for (const pair of parents) parentOf.set(pair[0], pair[1]);
    try {
      const list = Sessions.List() || [];
      for (const sess of list) {
        if (sess && sess.id && sess.parentId) parentOf.set(sess.id, sess.parentId);
      }
    } catch (e) {
      // ignore
    }
    for (const pair of states) {
      if (pair[1] && pair[1].parentId) parentOf.set(pair[0], pair[1].parentId);
    }
    const children = [];
    const seen = new Set([rootSid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const pair of parentOf) {
        const child = pair[0];
        const parent = pair[1];
        if (seen.has(child)) continue;
        if (seen.has(parent)) {
          seen.add(child);
          children.push(child);
          grew = true;
        }
      }
    }
    return { all: [rootSid].concat(children), children };
  }

  function messagePath(sid) {
    return "/api/session/" + Server.EncodeUri(sid) + "/message?limit=40&order=desc";
  }

  function historyToolsFromResource(res, sid) {
    const out = [];
    if (!res || res.status !== "ready" || !res.json) return out;
    const list = Array.isArray(res.json.data) ? res.json.data : [];
    for (const msg of list) {
      if (!msg || msg.type !== "assistant" || !Array.isArray(msg.content)) continue;
      for (const part of msg.content) {
        if (!part || part.type !== "tool") continue;
        const st = part.state || {};
        const status = st.status === "completed" ? "completed" : st.status === "error" ? "failed" : "running";
        let err = "";
        if (status === "failed") err = errorText(st.error) || contentText(st.content);
        out.push({
          id: part.id || "",
          sid,
          messageId: msg.id || "",
          name: part.name || "tool",
          input: st.input && typeof st.input === "object" ? st.input : {},
          status,
          startedAt: (part.time && (part.time.ran || part.time.created)) || (msg.time && msg.time.created) || 0,
          endedAt: (part.time && part.time.completed) || 0,
          errorText: err,
          progressAt: 0,
        });
      }
    }
    out.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    return out.length > 80 ? out.slice(out.length - 80) : out;
  }

  function latestHistoryText(res) {
    if (!res || res.status !== "ready" || !res.json) return null;
    const list = Array.isArray(res.json.data) ? res.json.data : [];
    for (const msg of list) {
      if (!msg || msg.type !== "assistant" || !Array.isArray(msg.content)) continue;
      for (const part of msg.content) {
        if (part && part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          return { text: shortText(part.text, 600), at: (msg.time && msg.time.created) || 0 };
        }
      }
    }
    return null;
  }

  function fmtTime(ms) {
    if (!ms) return "--:--:--";
    const d = new Date(ms);
    const pad = (n) => (n < 10 ? "0" : "") + n;
    return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }

  function fmtDuration(ms) {
    if (!ms || ms < 0) return "";
    if (ms < 1000) return Math.max(0, Math.round(ms)) + "ms";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
    const sec = Math.floor(ms / 1000);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) return Math.floor(m / 60) + "h " + (m % 60) + "m";
    return m + "m " + (s < 10 ? "0" : "") + s + "s";
  }

  function fmtElapsed(ms) {
    if (!ms || ms < 0) return "00:00";
    const sec = Math.floor(ms / 1000);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) return Math.floor(m / 60) + ":" + String(m % 60).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  function fmtCost(cost) {
    if (!cost) return "$0.00";
    if (cost < 0.01) return "$" + cost.toFixed(4);
    return "$" + cost.toFixed(2);
  }

  function fmtCompact(n) {
    const v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
    if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return String(v);
  }

  function toneColor(tone) {
    if (tone === "success") return "status-success";
    if (tone === "warning") return "status-warning";
    if (tone === "danger") return "status-danger";
    if (tone === "accent") return "accent";
    if (tone === "info") return "status-info";
    return "icon-weak";
  }

  function isTreeBusy(treeIds) {
    for (const sid of treeIds) {
      const s = states.get(sid);
      if (s && s.busy) return true;
      const sess = getSession(sid);
      if (sess && (sess.busy || sess.status === "busy" || sess.status === "waiting-permission" || sess.status === "waiting-question")) return true;
    }
    return false;
  }

  function childLabel(sid, rootSid) {
    if (sid === rootSid) return "";
    const s = states.get(sid);
    const sess = getSession(sid);
    return (s && s.agent) || (sess && sess.agent) || (s && s.title) || (sess && sess.title) || I18n.T("tab.subagents");
  }

  function buildMergedTools(rootSid, treeIds, historyTools) {
    const treeSet = new Set(treeIds);
    const merged = new Map();
    for (const h of historyTools) {
      if (!treeSet.has(h.sid)) continue;
      merged.set(h.sid + "|" + h.id, Object.assign({}, h));
    }
    for (const sid of treeIds) {
      const s = states.get(sid);
      if (!s) continue;
      for (const live of s.tools.values()) {
        if (isShellToolName(live.name)) continue;
        const key = sid + "|" + live.id;
        const hist = merged.get(key);
        if (hist) {
          const next = Object.assign({}, hist, live);
          if (!live.name || live.name === "tool") next.name = hist.name || live.name;
          if ((!live.input || Object.keys(live.input).length === 0) && hist.input) next.input = hist.input;
          if (!live.startedAt) next.startedAt = hist.startedAt;
          if (!live.errorText) next.errorText = hist.errorText || "";
          if (!live.messageId && hist.messageId) next.messageId = hist.messageId;
          merged.set(key, next);
        } else {
          merged.set(key, Object.assign({}, live));
        }
      }
    }
    return Array.from(merged.values()).filter((t) => !isShellToolName(t.name));
  }

  function buildFeedItems(rootSid, treeIds, mergedTools) {
    const items = [];
    for (const tool of mergedTools) {
      items.push({
        key: "tool:" + tool.sid + ":" + tool.id,
        kind: "tool",
        at: tool.startedAt || 0,
        endedAt: tool.endedAt || 0,
        sid: tool.sid,
        toolId: tool.id,
        messageId: tool.messageId || "",
        name: tool.name || "tool",
        input: tool.input || {},
        status: tool.status,
        errorText: tool.errorText || "",
        outputText: tool.outputText || "",
        order: 0,
        expandable: true,
      });
    }
    for (const sid of treeIds) {
      const s = states.get(sid);
      if (!s) continue;
      for (const item of s.feed) {
        if (item.kind === "shell" || item.kind === "tool" || item.kind === "text") continue;
        items.push(Object.assign({ key: item.id, sid }, item));
      }
    }
    items.sort((a, b) => (a.at || 0) - (b.at || 0) || (a.order || 0) - (b.order || 0));
    return items.length > 140 ? items.slice(items.length - 140) : items;
  }

  function buildFiles(rootSid, treeIds, mergedTools, dir) {
    const map = new Map();
    function add(path, op, at) {
      const p = relPath(path, dir);
      if (!p || /^[a-z]+:\/\//i.test(p)) return;
      let f = map.get(p);
      if (!f) {
        f = { path: p, ops: new Set(), lastAt: at || 0 };
        map.set(p, f);
      }
      f.ops.add(op);
      f.lastAt = Math.max(f.lastAt || 0, at || 0);
    }
    for (const sid of treeIds) {
      const s = states.get(sid);
      if (!s) continue;
      for (const f of s.files.values()) {
        for (const op of f.ops) add(f.path, op, f.lastAt);
      }
    }
    for (const tool of mergedTools) {
      for (const e of fileEntriesForTool(tool.name, tool.input)) add(e.path, e.op, tool.startedAt || tool.endedAt || 0);
    }
    return Array.from(map.values()).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  }

  function pickSnippet(rootSid, treeIds, historyText) {
    let bestText = null;
    let bestReason = null;
    for (const sid of treeIds) {
      const s = states.get(sid);
      if (!s) continue;
      if (s.textActiveAt && Array.from(s.textStreams.values()).some((t) => t && t.trim())) {
        if (!bestText || s.textActiveAt > bestText.at) {
          const stream = Array.from(s.textStreams.values()).filter((t) => t && t.trim()).join("\n");
          bestText = { text: shortText(stream, 600), at: s.textActiveAt, live: true };
        }
      }
      if (s.reasoningActiveAt && Array.from(s.reasoningStreams.values()).some((t) => t && t.trim())) {
        if (!bestReason || s.reasoningActiveAt > bestReason.at) {
          const stream = Array.from(s.reasoningStreams.values()).filter((t) => t && t.trim()).join("\n");
          bestReason = { text: shortText(stream, 600), at: s.reasoningActiveAt, live: true };
        }
      }
      if (s.lastText && (!bestText || s.lastText.at > bestText.at)) {
        bestText = { text: s.lastText.text, at: s.lastText.at, live: false };
      }
    }
    if (historyText && (!bestText || historyText.at > bestText.at)) {
      bestText = { text: historyText.text, at: historyText.at, live: false };
    }
    return { text: bestText, reasoning: bestReason };
  }

  // ---------------------------------------------------------------- rendering

  function emptyState(iconName, titleKey, bodyKey) {
    return ui.col({ w: "full", grow: 1, center: true, gap: 8, pad: 24 }, [
      ui.icon(iconName, { size: 26, color: "text-weaker" }),
      ui.text(I18n.T(titleKey), { size: 13, weight: "medium", color: "text-weak" }),
      ui.text(I18n.T(bodyKey), { size: 11, color: "text-weaker", textAlign: "center" }),
    ]);
  }

  function statCard(label, value, sub, valueColor) {
    const children = [
      ui.text(label, STYLE.label),
      valueColor ? ui.text(value, STYLE.statValue, { color: valueColor }) : ui.text(value, STYLE.statValue),
    ];
    if (sub) children.push(ui.text(sub, STYLE.statSub, { noWrap: true, truncate: true }));
    return ui.col({ grow: 1, pad: 10, gap: 2, fill: "surface-1", radius: 8 }, children);
  }

  function renderFeedRow(view, item, rootSid, dir, now) {
    const isTool = item.kind === "tool";
    const expandable = Boolean(item.expandable);
    const expanded = expandedKeys.has(item.key);

    let title = "";
    let detail = "";
    let iconName = item.icon || "info";
    let iconColor = toneColor(item.tone || "info");
    let running = item.status === "running";
    let failed = item.status === "failed";
    let duration = "";

    if (isTool) {
      title = toolDisplayName(item.name);
      detail = toolDetail(item.name, item.input, dir);
      if (failed && item.errorText) detail = item.errorText;
      iconName = toolIcon(item.name);
      if (running) {
        iconColor = "accent";
        duration = item.at ? fmtDuration(Math.max(0, now - item.at)) : "";
      } else {
        iconColor = failed ? "status-danger" : "status-success";
        if (item.at && item.endedAt) duration = fmtDuration(item.endedAt - item.at);
      }
    } else {
      title = item.titleKey ? I18n.T(item.titleKey, item.titleArgs) : item.title || "";
      detail = item.detail || "";
      running = item.status === "running";
      if (item.at && item.endedAt) duration = fmtDuration(item.endedAt - item.at);
      else if (running && item.at) duration = fmtDuration(Math.max(0, now - item.at));
    }

    const agent = item.sid && item.sid !== rootSid ? childLabel(item.sid, rootSid) : "";
    const time = fmtTime(item.at);

    const titleRow = ui.row({ w: "full", gap: 6, align: "center" }, [
      agent ? ui.badge({ text: agent, variant: "subtle" }) : null,
      ui.text(title, STYLE.feedTitle, { grow: 1, noWrap: true, truncate: true }),
      duration ? ui.text(duration, STYLE.time, { noWrap: true }) : null,
    ].filter(Boolean));

    const colChildren = [titleRow];
    if (detail) {
      colChildren.push(
        ui.text(detail, STYLE.detail, {
          mono: isTool,
          color: failed ? "status-danger" : "text-weak",
          maxLines: expanded ? 8 : 2,
          truncate: !expanded,
          selectable: true,
        })
      );
    }

    const messageId = item.messageId || "";
    const navigable = Boolean(messageId) && Boolean(Timeline);
    const targetSid = item.sid || rootSid;
    const toggleExpanded = () => {
      if (expandedKeys.has(item.key)) expandedKeys.delete(item.key);
      else expandedKeys.add(item.key);
      notify(true);
    };

    const rowChildren = [
      ui.text(time, STYLE.time, { w: 54, noWrap: true }),
      running ? ui.loader({ size: 12 }) : ui.icon(iconName, { size: 13, color: iconColor }),
      ui.col({ grow: 1, gap: 2 }, colChildren),
    ];

    const mainProps = {
      key: "main",
      grow: 1,
      minW: 0,
      gap: 8,
      align: "start",
    };
    if (navigable) {
      mainProps.cursor = "pointer";
      mainProps.help = I18n.T("row.openInChat");
      mainProps.onPress = view.Handler(() => {
        try {
          Timeline.ScrollToMessage(targetSid, messageId, { highlight: true });
        } catch (e) {
          console.error("project-activity scroll to message:", e);
        }
      });
    } else if (expandable) {
      mainProps.cursor = "pointer";
      mainProps.onPress = view.Handler(toggleExpanded);
    }
    const mainRow = ui.row(mainProps, rowChildren);

    let detailsButton = null;
    if (expandable) {
      detailsButton = ui.iconButton({
        key: "details",
        icon: expanded ? "chevron-down" : "chevron-right",
        variant: "ghost-muted",
        size: "small",
        label: I18n.T("row.details"),
        help: I18n.T("row.details"),
        onPress: view.Handler(toggleExpanded),
      });
    }

    const outerChildren = [
      ui.row({ key: "line", w: "full", gap: 4, align: "start" }, [mainRow, detailsButton].filter(Boolean)),
    ];

    if (expanded) {
      let block = "";
      if (isTool) {
        try {
          block = JSON.stringify(item.input || {}, null, 2);
        } catch (e) {
          block = String(item.input);
        }
        if (failed && item.errorText) block += "\n\nError: " + item.errorText;
        if (item.outputText) block += "\n\nOutput: " + item.outputText;
      } else {
        block = item.fullDetail || detail || "";
      }
      if (block.length > 1600) block = block.slice(0, 1600) + "\n…";
      outerChildren.push(
        ui.col({ w: "full", pad: 8, fill: "surface-1", radius: 6, gap: 4 }, [
          ui.text(block, { size: 11, mono: true, color: "text-weak", selectable: true, maxLines: 24 }),
        ])
      );
    }

    const rowProps = {
      key: item.key,
      w: "full",
      gap: 6,
      px: 8,
      py: 6,
      radius: 6,
      fill: expanded ? "surface-1" : undefined,
      hover: (navigable || expandable) ? "surface-hover" : undefined,
    };
    return ui.col(rowProps, outerChildren);
  }

  function renderNowCard(view, ctxData) {
    const { busy, phaseLabel, phaseTone, phaseIcon, snippet, runningTools, pendingPerm, error, elapsed, rootSid, dir } = ctxData;
    const children = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.text(I18n.T("now"), Object.freeze({ size: 12, weight: "semibold", color: "text-strong" })),
        ui.pill({ text: phaseLabel, icon: phaseIcon, tone: phaseTone }),
        elapsed ? ui.text(I18n.T("elapsed", { time: elapsed }), STYLE.time, { noWrap: true }) : null,
      ].filter(Boolean)),
    ];

    if (pendingPerm) {
      const res = pendingPerm.resources && pendingPerm.resources.length ? " · " + shortText(pendingPerm.resources.join(", "), 100) : "";
      children.push(
        ui.row({ w: "full", gap: 6, align: "start" }, [
          ui.icon("alert-triangle", { size: 13, color: "status-warning" }),
          ui.text(shortText((pendingPerm.action || "") + res + (pendingPerm.message ? " — " + pendingPerm.message : ""), 200), { size: 11, color: "status-warning", maxLines: 3 }),
        ])
      );
    }

    if (runningTools.length) {
      const shown = runningTools.slice(0, 3);
      for (const tool of shown) {
        const agent = tool.sid !== rootSid ? childLabel(tool.sid, rootSid) : "";
        const det = toolDetail(tool.name, tool.input, dir);
        children.push(
          ui.row({ key: "now-tool:" + tool.sid + ":" + tool.id, w: "full", gap: 6, align: "center" }, [
            ui.loader({ size: 11 }),
            ui.text(toolDisplayName(tool.name), { size: 11, weight: "medium", color: "text-base", noWrap: true }),
            agent ? ui.badge({ text: agent, variant: "subtle" }) : null,
            ui.text(det, STYLE.tiny, { grow: 1, noWrap: true, truncate: true }),
          ].filter(Boolean))
        );
      }
      if (runningTools.length > shown.length) {
        children.push(ui.text("+" + (runningTools.length - shown.length) + " more", STYLE.tiny));
      }
    }

    if (error && !busy) {
      children.push(
        ui.row({ w: "full", gap: 6, align: "start" }, [
          ui.icon("circle-x", { size: 13, color: "status-danger" }),
          ui.text(error.message || I18n.T("phase.error"), { size: 11, color: "status-danger", maxLines: 4, selectable: true }),
        ])
      );
    } else if (snippet) {
      children.push(ui.text(snippet.text, { size: 11, color: "text-weak", maxLines: 4, selectable: true }));
    } else if (!busy && !runningTools.length) {
      children.push(ui.text(I18n.T("now.calm"), { size: 11, color: "text-weaker" }));
    }

    return ui.col({ w: "full", px: 12, pb: 8 }, [
      ui.col({ w: "full", pad: 10, gap: 6, fill: "surface-1", radius: 8 }, children),
    ]);
  }

  function searchHaystack(item, rootSid, dir) {
    const parts = [];
    if (item.kind === "tool") {
      parts.push(toolDisplayName(item.name), item.name, toolDetail(item.name, item.input, dir));
      try {
        parts.push(JSON.stringify(item.input || {}));
      } catch (e) {
        // ignore non-serializable input
      }
      if (item.errorText) parts.push(item.errorText);
      if (item.outputText) parts.push(item.outputText);
    } else {
      parts.push(item.titleKey ? I18n.T(item.titleKey, item.titleArgs) : item.title || "");
      if (item.detail) parts.push(item.detail);
      if (item.fullDetail) parts.push(item.fullDetail);
    }
    if (item.sid && item.sid !== rootSid) parts.push(childLabel(item.sid, rootSid));
    return parts.filter(Boolean).join("\n").toLowerCase();
  }

  function matchesSearch(item, tokens, rootSid, dir) {
    if (!tokens.length) return true;
    const hay = searchHaystack(item, rootSid, dir);
    for (const token of tokens) {
      if (hay.indexOf(token) === -1) return false;
    }
    return true;
  }

  function renderContent(view, props, session, tree, historyRes, live) {
    const rootSid = props.sessionId;
    const dir = props.directory || "";
    const now = Date.now();
    const treeIds = tree.all;
    const historyTools = historyToolsFromResource(historyRes, rootSid);
    const historyText = latestHistoryText(historyRes);
    const mergedTools = buildMergedTools(rootSid, treeIds, historyTools);
    const feed = buildFeedItems(rootSid, treeIds, mergedTools);
    const files = buildFiles(rootSid, treeIds, mergedTools, dir);
    const rootState = states.get(rootSid) || null;

    const runningTools = mergedTools.filter((t) => t.status === "running").sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    const doneTools = mergedTools.filter((t) => t.status === "completed").length;
    const failedTools = mergedTools.filter((t) => t.status === "failed").length;
    const totalTools = mergedTools.length;
    const edits = files.filter((f) => f.ops.has("edit")).length;
    const reads = files.filter((f) => f.ops.has("read")).length;

    let pendingPerm = null;
    let error = null;
    let compacting = false;
    let childActive = 0;
    for (const sid of treeIds) {
      const s = states.get(sid);
      if (!s) continue;
      if (!pendingPerm && s.pendingPermissions.size) pendingPerm = s.pendingPermissions.values().next().value;
      if (s.error && (!error || s.error.at > error.at)) error = s.error;
      if (s.compacting) compacting = true;
    }
    for (const cid of tree.children) {
      const cs = getSession(cid);
      if (isTreeBusy([cid])) childActive++;
      else if (cs && cs.busy) childActive++;
    }

    const sessionStatus = session && session.status ? session.status : "";
    const busy = session
      ? Boolean(session.busy) || sessionStatus === "busy" || sessionStatus === "waiting-permission" || sessionStatus === "waiting-question" || runningTools.length > 0
      : Boolean(rootState && rootState.busy) || runningTools.length > 0 || Boolean(pendingPerm);

    let statusKey = "badge.idle";
    let statusVariant = "neutral";
    if (pendingPerm || sessionStatus === "waiting-permission") {
      statusKey = "badge.waitingPermission";
      statusVariant = "warning";
    } else if (sessionStatus === "waiting-question") {
      statusKey = "badge.waitingQuestion";
      statusVariant = "warning";
    } else if (sessionStatus === "error" || (!busy && error)) {
      statusKey = "badge.error";
      statusVariant = "danger";
    } else if (busy) {
      statusKey = "badge.working";
      statusVariant = "accent";
    }

    const { text: snippet, reasoning: reasoningSnippet } = pickSnippet(rootSid, treeIds, historyText);

    let phaseLabel = I18n.T("phase.idle");
    let phaseTone = undefined;
    let phaseIcon = "activity";
    let showSnippet = null;

    const thinkingNow = reasoningSnippet && reasoningSnippet.live && busy;
    const writingNow = snippet && snippet.live && busy;

    if (pendingPerm || sessionStatus === "waiting-permission") {
      phaseLabel = I18n.T("phase.waitingPermission");
      phaseTone = "warning";
      phaseIcon = "alert-triangle";
      showSnippet = snippet;
    } else if (sessionStatus === "waiting-question") {
      phaseLabel = I18n.T("phase.waitingQuestion");
      phaseTone = "warning";
      phaseIcon = "message-circle";
      showSnippet = snippet;
    } else if (compacting) {
      phaseLabel = I18n.T("phase.compacting");
      phaseTone = "accent";
      phaseIcon = "activity";
      showSnippet = snippet;
    } else if (runningTools.length) {
      const first = runningTools[0];
      phaseLabel = runningTools.length === 1
        ? I18n.T("phase.runningTool", { name: toolDisplayName(first.name) })
        : I18n.T("phase.runningTools", { count: runningTools.length });
      phaseTone = "accent";
      phaseIcon = toolIcon(first.name);
      showSnippet = writingNow ? snippet : thinkingNow ? reasoningSnippet : snippet;
    } else if (writingNow) {
      phaseLabel = I18n.T("phase.writing");
      phaseTone = "accent";
      phaseIcon = "message-square";
      showSnippet = snippet;
    } else if (thinkingNow) {
      phaseLabel = I18n.T("phase.thinking");
      phaseTone = "accent";
      phaseIcon = "brain";
      showSnippet = reasoningSnippet;
    } else if (busy) {
      phaseLabel = I18n.T("phase.working");
      phaseTone = "accent";
      phaseIcon = "activity";
      showSnippet = snippet;
    } else if (error) {
      phaseLabel = I18n.T("phase.error");
      phaseTone = "danger";
      phaseIcon = "circle-x";
      showSnippet = snippet;
    } else {
      phaseLabel = I18n.T("phase.idle");
      phaseTone = undefined;
      phaseIcon = "activity";
      showSnippet = snippet;
    }

    let busySince = 0;
    if (rootState && rootState.busySince) busySince = rootState.busySince;
    else if (busy && session && session.updated) busySince = session.updated;
    const elapsed = busy && busySince ? fmtElapsed(now - busySince) : "";

    const cost = (session && typeof session.cost === "number" ? session.cost : rootState && rootState.usageCost) || 0;
    const usage = (session && session.usage) || null;
    const tokens = usage ? (usage.input || 0) + (usage.output || 0) : 0;
    const costSub = tokens ? fmtCompact(tokens) + " tokens" : "";

    // ----- header
    const header = ui.col({ w: "full", px: 14, pt: 12, pb: 8, gap: 6 }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.icon("activity", { size: 16, color: busy ? "accent" : "icon-weak", spin: busy, essential: true }),
        ui.text(I18n.T("title"), STYLE.title, { grow: 1, noWrap: true, truncate: true }),
        ui.badge({ text: I18n.T(statusKey), variant: statusVariant }),
      ]),
      ui.text(
        shortText(
          [session && session.title ? session.title : rootState && rootState.title ? rootState.title : "", session && session.agent ? session.agent : "", session && session.modelId ? session.modelId : ""].filter(Boolean).join(" · ") || rootSid,
          120
        ),
        STYLE.weak,
        { noWrap: true, truncate: true }
      ),
    ]);

    // ----- stats
    const stats = ui.col({ w: "full", cols: 2, gap: 8, px: 12, pb: 10 }, [
      statCard(
        I18n.T("stat.tools"),
        String(totalTools),
        I18n.T("stat.toolsSub", { running: runningTools.length, failed: failedTools }),
        failedTools ? "status-danger" : runningTools.length ? "accent" : undefined
      ),
      statCard(I18n.T("stat.files"), String(files.length), I18n.T("stat.filesSub", { edits, reads })),
      statCard(
        I18n.T("stat.subagents"),
        String(tree.children.length),
        I18n.T("stat.subagentsSub", { active: childActive }),
        childActive ? "accent" : undefined
      ),
      statCard(I18n.T("stat.cost"), fmtCost(cost), costSub),
    ]);

    // ----- now
    const nowCard = renderNowCard(view, {
      busy,
      phaseLabel,
      phaseTone,
      phaseIcon,
      snippet: showSnippet,
      runningTools,
      pendingPerm,
      error,
      elapsed,
      rootSid,
      dir,
    });

    // ----- tabs
    const tab = tabBySession.get(rootSid) || "activity";
    const tabs = ui.tabs({
      w: "full",
      px: 12,
      pb: 8,
      items: [
        { id: "activity", label: I18n.T("tab.activity"), badge: feed.length ? String(feed.length) : undefined },
        { id: "files", label: I18n.T("tab.files"), badge: files.length ? String(files.length) : undefined },
        { id: "subagents", label: I18n.T("tab.subagents"), badge: tree.children.length ? String(tree.children.length) : undefined },
      ],
      size: "small",
      variant: "pill",
      value: tab,
      onChange: view.Handler((ev) => {
        if (ev && ev.value) {
          tabBySession.set(rootSid, ev.value);
          notify(true);
        }
      }),
    });

    // ----- tab body
    let body = null;
    if (tab === "files") {
      if (!files.length) {
        body = emptyState("file", "files.emptyTitle", "files.emptyBody");
      } else {
        const rows = files.map((f) => {
          const badges = [];
          if (f.ops.has("edit")) badges.push(ui.badge({ key: "e", text: I18n.T("files.op.edit"), variant: "accent" }));
          if (f.ops.has("read")) badges.push(ui.badge({ key: "r", text: I18n.T("files.op.read"), variant: "neutral" }));
          return ui.col({ key: "file:" + f.path, w: "full", gap: 4, px: 8, py: 6, radius: 6, fill: "surface-1" }, [
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.icon("file", { size: 13, color: "icon-weak" }),
              ui.text(f.path, { size: 11, mono: true, color: "text-base", grow: 1, noWrap: true, truncate: true, selectable: true }),
            ]),
            ui.row({ w: "full", gap: 4, align: "center" }, badges.concat([
              ui.spacer(),
              ui.text(fmtTime(f.lastAt), STYLE.time, { noWrap: true }),
            ])),
          ]);
        });
        body = ui.col({ w: "full", grow: 1, scrollY: true, px: 12, pb: 12, gap: 6 }, rows);
      }
    } else if (tab === "subagents") {
      if (!tree.children.length) {
        body = emptyState("bot", "subagents.emptyTitle", "subagents.emptyBody");
      } else {
        const rows = tree.children.map((cid) => {
          const cs = getSession(cid);
          const s = states.get(cid);
          const active = (s && s.busy) || (cs && cs.busy) || false;
          const status = cs && cs.status ? cs.status : active ? "busy" : "idle";
          const isWaiting = status === "waiting-permission" || status === "waiting-question";
          const title = (cs && cs.title) || (s && s.title) || cid;
          const agent = (cs && cs.agent) || (s && s.agent) || "subagent";
          const activeTools = [];
          if (s) {
            for (const tool of s.tools.values()) if (tool.status === "running") activeTools.push(tool);
          }
          const activeText = activeTools.length
            ? I18n.T("phase.runningTool", { name: toolDisplayName(activeTools[0].name) }) + (activeTools[0].input ? " · " + shortText(toolDetail(activeTools[0].name, activeTools[0].input, dir), 90) : "")
            : I18n.T("subagents.noTool");
          return ui.col({ key: "sub:" + cid, w: "full", pad: 10, gap: 4, fill: "surface-1", radius: 8 }, [
            ui.row({ w: "full", gap: 6, align: "center" }, [
              active ? ui.loader({ size: 12 }) : ui.icon("bot", { size: 13, color: "icon-weak" }),
              ui.text(shortText(title, 80), { size: 12, weight: "semibold", color: "text-base", grow: 1, noWrap: true, truncate: true }),
              ui.badge({
                text: isWaiting ? I18n.T("badge.waitingQuestion") : active ? I18n.T("subagents.active") : I18n.T("subagents.idle"),
                variant: isWaiting ? "warning" : active ? "accent" : "neutral",
              }),
            ]),
            ui.text(shortText(agent + " · " + activeText, 140), STYLE.weak, { noWrap: true, truncate: true }),
          ]);
        });
        body = ui.col({ w: "full", grow: 1, scrollY: true, px: 12, pb: 12, gap: 6 }, rows);
      }
    } else {
      const query = String(searchEditor.Text() || "").trim();
      const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
      const matched = feed.filter((item) => matchesSearch(item, tokens, rootSid, dir));
      // Newest activity first: new work appears at the top of the list.
      const ordered = matched.slice().reverse();

      const searchRow = ui.row({ w: "full", gap: 8, align: "center", px: 12, pb: 8 }, [
        ui.field({
          key: "project-activity-search",
          editor: searchEditor,
          placeholder: I18n.T("search.placeholder"),
          label: I18n.T("search.placeholder"),
          icon: "search",
          clearable: Boolean(query),
          size: "small",
          grow: 1,
        }),
        query ? ui.text(I18n.T("search.results", { count: ordered.length }), STYLE.tiny, { noWrap: true }) : null,
      ].filter(Boolean));

      let listNode;
      if (query && !ordered.length) {
        listNode = emptyState("search", "search.emptyTitle", "search.emptyBody");
      } else if (!feed.length) {
        listNode = emptyState("activity", "feed.emptyTitle", "feed.emptyBody");
      } else {
        const rows = ordered.map((item) => renderFeedRow(view, item, rootSid, dir, now));
        listNode = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 8, pb: 8, gap: 2 }, rows);
      }
      body = ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [searchRow, listNode]);
    }

    // ----- footer
    const footer = ui.row({ w: "full", px: 14, py: 6, gap: 6, align: "center" }, [
      ui.icon("activity", { size: 10, color: live ? "status-success" : "text-weaker" }),
      ui.text(live ? I18n.T("footer.live") : I18n.T("footer.offline"), STYLE.tiny, { noWrap: true }),
      ui.spacer(),
      ui.text(fmtTime(now), STYLE.tiny, { mono: true, noWrap: true }),
    ]);

    return ui.col({ w: "full", h: "full", fill: "bg-base", color: "text-base" }, [
      header,
      stats,
      nowCard,
      tabs,
      body,
      footer,
    ]);
  }

  // ------------------------------------------------------------ contributions

  ctx.AddPanel({
    id: PANEL_ID,
    title: I18n.T("title"),
    description: I18n.T("cmd.openDesc"),
    icon: "activity",
    order: 0,
    first: true,
    width: 340,
    mobile: { title: I18n.T("title"), order: 1, kind: "tab", icon: "activity", cached: true },
    render: (view, props) => {
      const rootSid = props && props.sessionId;
      if (!rootSid) {
        return emptyState("activity", "feed.emptyTitle", "feed.emptyBody");
      }
      const session = getSession(rootSid) || Sessions.Routed();
      const tree = collectTree(rootSid);
      const live = Server.IsLive();
      const msgVersions = [];
      msgVersions.push(session ? session.version || 0 : 0);
      for (const cid of tree.children) {
        const cs = getSession(cid);
        msgVersions.push(cs ? cs.version || 0 : 0);
      }
      const histRes = Server.Resource(messagePath(rootSid), "m:" + (session ? session.messagesVersion || 0 : 0));
      const searchVersion = searchEditor.Version();
      const version = [
        rootSid,
        changed.Version(),
        searchVersion,
        session ? session.version : 0,
        session ? session.messagesVersion : 0,
        session ? session.busy : false,
        session ? session.status || "" : "",
        live ? 1 : 0,
        histRes ? histRes.status : "",
        histRes ? histRes.generation : 0,
        msgVersions.join("."),
      ].join("|");

      return view.Memo("project-activity", version, () => renderContent(view, props, session, tree, histRes, live));
    },
    onFocus: (props) => {
      try {
        if (props && props.sessionId) {
          Server.Invalidate("/api/session/" + Server.EncodeUri(props.sessionId) + "/message");
        }
      } catch (e) {
        // ignore
      }
      notify(true);
    },
  });

  ctx.AddCommand({
    id: "open",
    title: I18n.T("cmd.open"),
    description: I18n.T("cmd.openDesc"),
    group: "View",
    keywords: "project activity sidebar timeline tools files subagents progress",
    slash: { name: "activity" },
    requiresSession: true,
    run: () => {
      Layout.TogglePanel(PANEL_ID);
    },
  });

  ctx.AddSlot({
    id: "header-button",
    at: "session.header",
    order: 20,
    render: (view, props) => {
      const sid = props && props.sessionId;
      if (!sid) return null;
      const session = getSession(sid);
      const rootState = states.get(sid);
      const busy = session ? Boolean(session.busy) || session.status === "busy" : Boolean(rootState && rootState.busy);
      const running = rootState ? Array.from(rootState.tools.values()).filter((t) => t.status === "running").length : 0;
      const version = [sid, busy ? 1 : 0, running, changed.Version()].join("|");
      return view.Memo("header-button", version, () =>
        ui.iconButton({
          icon: "activity",
          label: I18n.T("title"),
          help: I18n.T("cmd.open"),
          size: "small",
          variant: "ghost",
          color: busy ? "accent" : "icon-weak",
          onPress: view.Handler(() => {
            Layout.TogglePanel(PANEL_ID);
          }),
        })
      );
    },
  });
});
