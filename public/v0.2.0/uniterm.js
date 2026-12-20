// uniterm v0.2.0 — terminal compartilhado dos emuladores basic-m6502 e msdos-8086.
//
// Um componente, dois modos de entrada:
//   mode "line" — a UI segura a linha (campo + Send) e envia a linha inteira
//                 (maquinas orientadas a linha, ex.: MS-BASIC 6502).
//   mode "key"  — cada tecla vai na hora, com ascii + scancode set-1
//                 (maquinas que leem tecla a tecla, ex.: MS-DOS 8086).
//
// Protocolo (JSON nos dois sentidos) — ver PROTOCOL.md:
//   cliente -> servidor: {type:"input",data} | {type:"key",ascii,scancode}
//                        | {type:"control",name,params} | {type:"ping"}
//   servidor -> cliente: {type:"init"|"output"|"reset",output,...}
//                        | {type:"status"|"pong"|"ready",...} (vai para onMeta)
//                        | {type:"error",error}
//
// Uso:
//   import { createUniterm } from "https://uniterm.samuellopes.com.br/v0.2.0/uniterm.js";
//   const term = createUniterm({ mount: "#app", mode: "key", wsUrl: (sid) => `.../ws`, ... });

const SCANCODE_BY_CHAR = {
  "1": 0x02, "2": 0x03, "3": 0x04, "4": 0x05, "5": 0x06, "6": 0x07, "7": 0x08,
  "8": 0x09, "9": 0x0a, "0": 0x0b, "-": 0x0c, "=": 0x0d,
  q: 0x10, w: 0x11, e: 0x12, r: 0x13, t: 0x14, y: 0x15, u: 0x16, i: 0x17,
  o: 0x18, p: 0x19, "[": 0x1a, "]": 0x1b,
  a: 0x1e, s: 0x1f, d: 0x20, f: 0x21, g: 0x22, h: 0x23, j: 0x24, k: 0x25,
  l: 0x26, ";": 0x27, "'": 0x28, "`": 0x29, "\\": 0x2b,
  z: 0x2c, x: 0x2d, c: 0x2e, v: 0x2f, b: 0x30, n: 0x31, m: 0x32,
  ",": 0x33, ".": 0x34, "/": 0x35, " ": 0x39,
};

const MOBILE_MQ = "(max-width: 820px)";

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function iconBtn(pathD, label) {
  const b = el("button", "ut-iconbtn");
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + pathD + '"/></svg>';
  return b;
}

export class Uniterm {
  constructor(config) {
    this.cfg = Object.assign(
      {
        mode: "key",
        title: "uniterm",
        cursor: null, // null = padrao do modo (key: sim, line: nao)
        maxChars: 50000,
        columns: 0, // >0 ativa o fit de fonte mobile (ex.: 80)
        sessionParam: "query", // "query" | "path" | null
        reconnect: true,
        upperCase: false,
        promptGlyph: ">",
        placeholder: "",
        chips: [],
        quickKeys: [],
        actions: [],
        panels: [],
        rail: false,
        scanlines: false,
        onMeta: null,
        onFrame: null,
        readyText: null,
        transportFactory: null,
      },
      config
    );
    if (this.cfg.cursor === null) this.cfg.cursor = this.cfg.mode === "key";
    this.isMobile = () => window.matchMedia(MOBILE_MQ).matches;

    // Sessao: query (?session=) ou primeiro segmento do path (/slug).
    let sid = "";
    if (this.cfg.sessionParam === "query") {
      sid = new URLSearchParams(location.search).get("session") || "";
    } else if (this.cfg.sessionParam === "path") {
      sid = decodeURIComponent(location.pathname.split("/").filter(Boolean)[0] || "");
    }
    this.sessionId = (sid || "default").replace(/[^\w-]/g, "") || "default";

    this.screenText = "";
    this.currentLine = "";
    this.history = [];
    this.histIdx = -1;
    this.transport = null;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.ctrlLatch = false;
    this.altLatch = false;
    this.fontMode = "auto";
    this.fontSizePx = 15;
    this.charRatio = 0.6;
    this.openPanelId = null;

    this.buildDom();
    this.applyTheme();
    this.measureCharRatio();
    this.bindViewport();
    this.connect();
    this.applyFont();
  }

  /* ---------------- DOM ---------------- */

  buildDom() {
    const mount =
      typeof this.cfg.mount === "string"
        ? document.querySelector(this.cfg.mount)
        : this.cfg.mount;
    if (!mount) throw new Error("uniterm: mount nao encontrado");
    this.root = el("div", "ut-app");
    if (this.cfg.scanlines) this.root.classList.add("ut-scanlines");
    if (this.cfg.rail) this.root.classList.add("ut-with-rail");
    mount.appendChild(this.root);

    // Header
    const header = el("header", "ut-header");
    this.brandEl = el("span", "ut-brand", this.cfg.title);
    this.connBadge = el("span", "ut-badge ut-warn", "CONNECTING");
    this.headerExtra = el("span", "ut-header-extra");
    header.append(this.brandEl, this.connBadge, this.headerExtra);
    header.appendChild(el("span", "ut-spacer"));

    // Sessao (desktop fica no header; no mobile vai para a folha)
    this.sessionWrap = el("label", "ut-session");
    this.sessionWrap.appendChild(el("span", "", "Session"));
    this.sessionInput = el("input");
    this.sessionInput.type = "text";
    this.sessionInput.value = this.sessionId;
    this.sessionInput.maxLength = 64;
    this.sessionWrap.appendChild(this.sessionInput);
    const switchBtn = el("button", "", "Switch");
    switchBtn.type = "button";
    switchBtn.addEventListener("click", () => this.switchSession(this.sessionInput.value));
    this.sessionWrap.appendChild(switchBtn);
    header.appendChild(this.sessionWrap);

    // Acoes no header (desktop)
    this.headerActions = el("div", "ut-header-actions");
    header.appendChild(this.headerActions);

    // Controles mobile no header: A- A+ (fit), teclado (key), menu
    this.mobileActions = el("div", "ut-mobile-actions");
    if (this.cfg.columns > 0) {
      this.fontDownBtn = el("button", "ut-iconbtn", "A−");
      this.fontDownBtn.type = "button";
      this.fontInd = el("span", "ut-font-ind", "A");
      this.fontUpBtn = el("button", "ut-iconbtn", "A+");
      this.fontUpBtn.type = "button";
      this.fontDownBtn.addEventListener("click", () => this.bumpFont(-1));
      this.fontUpBtn.addEventListener("click", () => this.bumpFont(1));
      this.fontInd.addEventListener("click", () => {
        this.fontMode = "auto";
        this.applyFont();
      });
      this.mobileActions.append(this.fontDownBtn, this.fontInd, this.fontUpBtn);
    }
    if (this.cfg.mode === "key") {
      this.kbToggleBtn = iconBtn(
        "M2.5 6h19v12H2.5zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6",
        "Teclado"
      );
      // rect nao sai so com path; usa innerHTML proprio:
      this.kbToggleBtn.innerHTML =
        '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6"/></svg>';
      this.kbToggleBtn.addEventListener("click", () => {
        if (document.activeElement === this.kbInput) this.kbInput.blur();
        else this.kbInput.focus({ preventScroll: true });
      });
      this.mobileActions.appendChild(this.kbToggleBtn);
    }
    this.menuBtn = iconBtn("M4 7h16M4 12h16M4 17h16", "Ações");
    this.menuBtn.addEventListener("click", () => this.openSheet());
    this.mobileActions.appendChild(this.menuBtn);
    header.appendChild(this.mobileActions);
    this.root.appendChild(header);

    // Chips de comandos rapidos
    if (this.cfg.chips.length) {
      const nav = el("nav", "ut-chips");
      for (const chip of this.cfg.chips) {
        const b = el("button", "", chip.label);
        b.type = "button";
        b.addEventListener("click", () => {
          this.sendText(chip.text);
          this.focus();
        });
        nav.appendChild(b);
      }
      this.root.appendChild(nav);
    }

    // Area principal: tela + painel lateral (desktop)
    const main = el("main", "ut-main");
    this.screenEl = el("div", "ut-screen");
    this.screenEl.tabIndex = 0;
    this.screenEl.setAttribute("role", "textbox");
    this.screenEl.setAttribute("aria-label", this.cfg.title + " terminal");
    main.appendChild(this.screenEl);
    this.panelEl = el("aside", "ut-panel");
    main.appendChild(this.panelEl);
    this.root.appendChild(main);

    // Faixa de telemetria resumida (mobile)
    this.stripEl = el("div", "ut-strip");
    this.stripItems = el("span", "ut-strip-items");
    this.stripState = el("span", "ut-strip-state ut-warn", "BOOTING");
    this.stripEl.append(this.stripItems, el("span", "ut-spacer"), this.stripState);
    this.stripEl.addEventListener("click", () => this.openSheet());
    this.root.appendChild(this.stripEl);

    // Modo key: barra de teclas especiais (mobile)
    if (this.cfg.mode === "key") {
      this.buildKeybar();
    }

    // Modo line: quick keys (mobile) + barra de entrada
    if (this.cfg.mode === "line") {
      if (this.cfg.quickKeys.length) this.buildQuickKeys();
      const footer = el("footer", "ut-inputbar");
      footer.appendChild(el("span", "ut-prompt", this.cfg.promptGlyph));
      this.cmdInput = el("input");
      this.cmdInput.type = "text";
      this.cmdInput.autocomplete = "off";
      this.cmdInput.autocorrect = "off";
      this.cmdInput.spellcheck = false;
      this.cmdInput.placeholder = this.cfg.placeholder;
      this.cmdInput.setAttribute("enterkeyhint", "send");
      this.cmdInput.setAttribute(
        "autocapitalize",
        this.cfg.upperCase ? "characters" : "none"
      );
      const sendBtn = el("button", "", "Send");
      sendBtn.type = "button";
      sendBtn.addEventListener("click", () => this.submitLine());
      this.cmdInput.addEventListener("keydown", (e) => this.onLineKeydown(e));
      footer.append(this.cmdInput, sendBtn);
      this.root.appendChild(footer);
    }

    // Trilho de acoes (desktop, opcional)
    if (this.cfg.rail) {
      this.railEl = el("nav", "ut-rail");
      this.root.appendChild(this.railEl);
    }
    this.renderActions();

    // Folha de acoes (mobile)
    this.backdrop = el("div", "ut-backdrop");
    this.backdrop.addEventListener("click", () => this.closeSheets());
    this.root.appendChild(this.backdrop);
    this.sheet = el("section", "ut-sheet");
    this.root.appendChild(this.sheet);
    this.renderSheet();

    // Textarea oculta: teclado do sistema no modo key (mobile)
    if (this.cfg.mode === "key") {
      this.kbInput = el("textarea", "ut-kb");
      this.kbInput.autocomplete = "off";
      this.kbInput.autocorrect = "off";
      this.kbInput.setAttribute("autocapitalize", "none");
      this.kbInput.spellcheck = false;
      this.kbInput.setAttribute("enterkeyhint", "enter");
      this.kbInput.setAttribute("aria-label", "Entrada do terminal");
      this.root.appendChild(this.kbInput);
      this.bindKbInput();
      this.screenEl.addEventListener("keydown", (e) => this.onScreenKeydown(e));
      this.screenEl.addEventListener("paste", (e) => {
        e.preventDefault();
        const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
        if (text) this.sendText(text.replace(/\r?\n/g, "\r"));
      });
      this.screenEl.addEventListener("click", () => {
        if (this.isMobile()) this.kbInput.focus({ preventScroll: true });
      });
    }
    this.renderScreen();
  }

  renderActions() {
    const mk = (action, inRail) => {
      let b;
      if (action.href) {
        b = el("a", "ut-btn");
        b.href = action.href;
        b.target = "_blank";
        b.rel = "noopener";
        b.textContent = action.label;
      } else {
        b = el("button", "ut-btn");
        b.type = "button";
        if (inRail && action.icon) {
          b.innerHTML = action.icon;
          b.title = action.label;
          b.setAttribute("aria-label", action.label);
        } else {
          b.textContent = action.label;
        }
        b.addEventListener("click", () => {
          if (action.panel) this.togglePanel(action.panel);
          if (action.onAction) action.onAction(this);
          if (this.isMobile()) this.closeSheets();
          this.focus();
        });
      }
      if (action.danger) b.classList.add("ut-danger");
      if (action.id) b.dataset.actionId = action.id;
      return b;
    };
    this.headerActions.innerHTML = "";
    for (const a of this.cfg.actions) this.headerActions.appendChild(mk(a, false));
    if (this.railEl) {
      this.railEl.innerHTML = "";
      for (const a of this.cfg.actions) if (!a.href) this.railEl.appendChild(mk(a, true));
    }
    // Na folha mobile as acoes sao remontadas a cada abertura (renderSheet).
    this.sheetActions = this.cfg.actions.map((a) => mk(a, false));
  }

  renderSheet() {
    this.sheet.innerHTML = "";
    const handle = el("div", "ut-handle");
    handle.addEventListener("click", () => this.closeSheets());
    this.sheet.appendChild(handle);

    this.sheet.appendChild(el("h3", "", "SESSÃO"));
    const srow = el("div", "ut-sheet-session");
    this.sessionInputM = el("input");
    this.sessionInputM.type = "text";
    this.sessionInputM.value = this.sessionId;
    this.sessionInputM.maxLength = 64;
    const sw = el("button", "", "Trocar");
    sw.type = "button";
    sw.addEventListener("click", () => {
      this.switchSession(this.sessionInputM.value);
      this.closeSheets();
    });
    srow.append(this.sessionInputM, sw);
    this.sheet.appendChild(srow);

    if (this.sheetActions && this.sheetActions.length) {
      this.sheet.appendChild(el("h3", "", "AÇÕES"));
      const grid = el("div", "ut-sheet-grid");
      for (const b of this.sheetActions) grid.appendChild(b);
      this.sheet.appendChild(grid);
    }

    // Paineis hospedados entram na folha (mobile) e no aside (desktop).
    this.sheetPanels = el("div", "ut-sheet-panels");
    this.sheet.appendChild(this.sheetPanels);
    this.panelTitleEl = el("div", "ut-panel-title");
    this.panelBodyEl = el("div", "ut-panel-body");
    this.panelEl.append(this.panelTitleEl, this.panelBodyEl);

    this.sheet.appendChild(el("h3", "", "STATUS"));
    this.sheetMeta = el("div", "ut-sheet-meta");
    this.sheet.appendChild(this.sheetMeta);
  }

  buildKeybar() {
    const bar = el("div", "ut-keybar");
    const keys = [
      { k: "esc", label: "esc" },
      { k: "tab", label: "tab" },
      { k: "ctrl", label: "ctrl", latch: true },
      { k: "alt", label: "alt", latch: true },
      { k: "left", svg: "M15 5l-7 7 7 7" },
      { k: "up", svg: "M5 15l7-7 7 7" },
      { k: "down", svg: "M5 9l7 7 7-7" },
      { k: "right", svg: "M9 5l7 7-7 7" },
      { k: "enter", svg: "M20 6v5H7M7 11l5-5M7 11l5 5", wide: true },
      { k: "bksp", svg: "M21 6H8l-5 6 5 6h13a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1zM12 10l6 6M18 10l-6 6" },
    ];
    for (const def of keys) {
      const b = el("button", def.wide ? "wide" : "");
      b.type = "button";
      if (def.svg) {
        b.innerHTML =
          '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="' +
          def.svg + '"/></svg>';
      } else {
        b.textContent = def.label;
      }
      if (def.k === "ctrl") this.ctrlLatchBtn = b;
      if (def.k === "alt") this.altLatchBtn = b;
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault(); // nao rouba o foco: mantem o teclado aberto
        this.onKeybar(def.k);
      });
      bar.appendChild(b);
    }
    this.root.appendChild(bar);
  }

  buildQuickKeys() {
    const bar = el("div", "ut-quickkeys");
    for (const q of this.cfg.quickKeys) {
      const b = el("button", "", q.label);
      b.type = "button";
      b.addEventListener("click", () => {
        if (q.exec !== undefined) {
          this.sendText(q.exec + "\r");
        } else if (q.ctrl) {
          this.sendRawControl(q.ctrl);
        } else if (q.insert !== undefined) {
          this.insertAtCursor(q.insert);
        } else if (q.hist) {
          this.stepLineHistory(q.hist);
        }
        this.cmdInput.focus();
      });
      bar.appendChild(b);
    }
    this.root.appendChild(bar);
  }

  applyTheme() {
    const t = this.cfg.theme || {};
    const map = {
      "--ut-fg": t.fg, "--ut-dim": t.dim, "--ut-accent": t.accent,
      "--ut-bg": t.bg, "--ut-panel": t.panel, "--ut-border": t.border,
      "--ut-warn": t.warn, "--ut-err": t.err,
    };
    for (const [k, v] of Object.entries(map)) {
      if (v) this.root.style.setProperty(k, v);
    }
  }

  /* ---------------- Transporte ---------------- */

  connect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.transport) {
      try { this.transport.close(); } catch {}
      this.transport = null;
    }
    this.setConn("warn", "CONNECTING");
    const handlers = {
      onOpen: () => {
        this.reconnectAttempt = 0;
        this.setConn("ok", "ONLINE");
        if (this.cfg.mode === "key" && !this.isMobile()) this.screenEl.focus();
        if (this.cfg.mode === "line") this.cmdInput.focus();
      },
      onMessage: (data) => this.handleMessage(data),
      onClose: () => {
        this.setConn("err", "RECONNECTING");
        if (this.cfg.reconnect) {
          const delay = Math.min(8000, 400 * Math.pow(2, this.reconnectAttempt++));
          this.reconnectTimer = setTimeout(() => this.connect(), delay);
        }
      },
    };
    if (this.cfg.transportFactory) {
      this.transport = this.cfg.transportFactory(this.sessionId, handlers);
    } else {
      const url = this.cfg.wsUrl(this.sessionId);
      const ws = new WebSocket(url);
      ws.addEventListener("open", handlers.onOpen);
      ws.addEventListener("message", (ev) => handlers.onMessage(ev.data));
      ws.addEventListener("close", handlers.onClose);
      ws.addEventListener("error", () => {});
      this.transport = {
        send: (s) => { if (ws.readyState === WebSocket.OPEN) ws.send(s); },
        close: () => { ws.onclose = null; ws.close(); },
        isOpen: () => ws.readyState === WebSocket.OPEN,
      };
    }
  }

  reconnect() {
    this.reconnectAttempt = 0;
    this.connect();
  }

  setConn(level, label) {
    this.connBadge.textContent = label;
    this.connBadge.className = "ut-badge ut-" + level;
    this.stripState.textContent = label === "ONLINE" ? this.stripState.dataset.state || "READY" : label;
    this.stripState.className = "ut-strip-state ut-" + level;
  }

  send(obj) {
    if (this.transport) this.transport.send(JSON.stringify(obj));
  }

  sendText(text) {
    this.send({ type: "input", data: text });
  }

  sendKey(ascii, scancode) {
    this.send({ type: "key", ascii, scancode });
  }

  control(name, params) {
    this.send(Object.assign({ type: "control", name }, params || {}));
  }

  sendRawControl(ch) {
    // Modo line: controles vao como texto cru via frame input (a maquina
    // recebe o byte de controle, ex.: \x03 = Break).
    this.sendText(ch);
  }

  handleMessage(data) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      this.applyOutput(String(data));
      return;
    }
    if (this.cfg.onFrame && this.cfg.onFrame(msg, this)) return;
    switch (msg.type) {
      case "init":
      case "reset":
        this.screenText = "";
        this.currentLine = "";
        this.applyOutput(msg.output || "");
        this.dispatchMeta(msg);
        break;
      case "output":
        this.applyOutput(msg.output || "");
        this.dispatchMeta(msg);
        break;
      case "ready": {
        this.dispatchMeta(msg);
        if (this.cfg.readyText) {
          const t = this.cfg.readyText(msg, this);
          if (t) this.applyOutput(t);
        }
        break;
      }
      case "error":
        this.applyOutput("\n[error: " + (msg.error || "?") + "]\n");
        break;
      default: // status, pong e demais frames de telemetria
        this.dispatchMeta(msg);
    }
  }

  dispatchMeta(msg) {
    if (!this.cfg.onMeta) return;
    const view = this.cfg.onMeta(msg, this) || {};
    if (view.strip) {
      this.stripItems.innerHTML = "";
      for (const [label, value] of view.strip) {
        const s = el("span", "", label + " ");
        const b = el("b", "", String(value));
        s.appendChild(b);
        this.stripItems.appendChild(s);
      }
    }
    if (view.state) {
      this.stripState.dataset.state = view.state.text;
      if (this.transport && this.transport.isOpen && this.transport.isOpen()) {
        this.stripState.textContent = view.state.text;
        this.stripState.className = "ut-strip-state ut-" + (view.state.level || "ok");
      }
    }
    if (view.sheet) {
      this.sheetMeta.innerHTML = "";
      for (const [label, value] of view.sheet) {
        const s = el("span", "", label + " ");
        const b = el("b", "", String(value));
        s.appendChild(b);
        this.sheetMeta.appendChild(s);
      }
    }
    if (view.header) {
      this.headerExtra.textContent = view.header;
    }
  }

  /* ---------------- Tela ---------------- */

  applyOutput(chunk) {
    if (!chunk) return;
    let text = this.screenText;
    for (let i = 0; i < chunk.length; i++) {
      if (chunk.startsWith("\x1b[2J\x1b[H", i)) { text = ""; i += 6; continue; }
      if (chunk.startsWith("\x1b[2J", i)) { text = ""; i += 3; continue; }
      const ch = chunk[i];
      if (ch === "\r") continue;
      if (ch === "\x08") { text = text.slice(0, -1); continue; }
      text += ch;
    }
    if (text.length > this.cfg.maxChars) text = text.slice(-this.cfg.maxChars);
    this.screenText = text;
    this.renderScreen();
  }

  renderScreen() {
    this.screenEl.textContent = this.screenText;
    if (this.cfg.cursor) {
      const cur = el("span", "ut-cursor");
      this.screenEl.appendChild(cur);
    }
    this.screenEl.scrollTop = this.screenEl.scrollHeight;
  }

  clearScreen() {
    this.screenText = "";
    this.renderScreen();
  }

  /* ---------------- Sessao e paineis ---------------- */

  switchSession(raw) {
    const next = (raw || "").replace(/[^\w-]/g, "") || "default";
    this.sessionId = next;
    this.sessionInput.value = next;
    if (this.sessionInputM) this.sessionInputM.value = next;
    if (this.cfg.sessionParam === "query") {
      history.replaceState(null, "", "?session=" + encodeURIComponent(next));
    }
    this.screenText = "";
    this.currentLine = "";
    this.renderScreen();
    this.reconnect();
    if (this.cfg.onSession) this.cfg.onSession(next, this);
  }

  togglePanel(id) {
    if (this.isMobile()) {
      this.openSheetPanel(id);
      return;
    }
    if (this.openPanelId === id) {
      this.openPanelId = null;
      this.root.classList.remove("ut-panel-open");
      return;
    }
    this.openPanelId = id;
    const panel = this.cfg.panels.find((p) => p.id === id);
    if (!panel) return;
    this.panelTitleEl.textContent = panel.title || "";
    this.panelBodyEl.innerHTML = "";
    panel.render(this.panelBodyEl, this);
    this.root.classList.add("ut-panel-open");
  }

  openSheetPanel(id) {
    const panel = this.cfg.panels.find((p) => p.id === id);
    if (!panel) return;
    this.openSheet();
    this.sheetPanels.innerHTML = "";
    const title = el("h3", "", (panel.title || "").toUpperCase());
    const body = el("div", "ut-panel-body");
    this.sheetPanels.append(title, body);
    panel.render(body, this);
  }

  refreshPanel() {
    if (this.openPanelId && !this.isMobile()) {
      const panel = this.cfg.panels.find((p) => p.id === this.openPanelId);
      if (panel) {
        this.panelBodyEl.innerHTML = "";
        panel.render(this.panelBodyEl, this);
      }
    }
  }

  openSheet() {
    this.sheet.classList.add("open");
    this.backdrop.classList.add("open");
  }

  closeSheets() {
    this.sheet.classList.remove("open");
    this.backdrop.classList.remove("open");
  }

  focus() {
    if (this.cfg.mode === "line") {
      this.cmdInput.focus();
    } else if (this.isMobile()) {
      this.kbInput.focus({ preventScroll: true });
    } else {
      this.screenEl.focus();
    }
  }

  /* ---------------- Entrada: modo line ---------------- */

  submitLine() {
    let line = this.cmdInput.value;
    if (line.length > 0) {
      this.history.push(line);
      if (this.history.length > 100) this.history.shift();
    }
    this.histIdx = this.history.length;
    this.cmdInput.value = "";
    if (this.cfg.upperCase) line = line.toUpperCase();
    this.sendText(line + "\r");
  }

  onLineKeydown(e) {
    if (e.key === "Enter") {
      e.preventDefault();
      this.submitLine();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      this.stepLineHistory(-1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      this.stepLineHistory(1);
    } else if (e.ctrlKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      this.sendRawControl("\x03");
    }
  }

  stepLineHistory(dir) {
    if (dir < 0) {
      if (this.history.length > 0 && this.histIdx > 0) {
        this.histIdx--;
        this.cmdInput.value = this.history[this.histIdx];
      }
    } else {
      if (this.histIdx < this.history.length - 1) {
        this.histIdx++;
        this.cmdInput.value = this.history[this.histIdx];
      } else {
        this.histIdx = this.history.length;
        this.cmdInput.value = "";
      }
    }
  }

  insertAtCursor(str) {
    const input = this.cmdInput;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + str + input.value.slice(end);
    const pos = start + str.length;
    input.setSelectionRange(pos, pos);
    input.focus();
  }

  /* ---------------- Entrada: modo key ---------------- */

  submitCurrentLine() {
    if (this.currentLine.trim()) {
      this.history.unshift(this.currentLine);
      if (this.history.length > 50) this.history.pop();
    }
    this.histIdx = -1;
    this.currentLine = "";
    this.sendKey(0x0d, 0x1c);
  }

  backspaceKey() {
    if (this.currentLine.length > 0) this.currentLine = this.currentLine.slice(0, -1);
    this.sendKey(0x08, 0x0e);
  }

  sendCtrlCKey() {
    this.currentLine = "";
    this.sendKey(0x03, 0x2e);
  }

  historyUpKey() {
    if (this.history.length === 0) return;
    this.histIdx = Math.min(this.history.length - 1, this.histIdx + 1);
    const erase = "\x08".repeat(this.currentLine.length);
    this.currentLine = this.history[this.histIdx];
    this.sendText(erase + this.currentLine);
  }

  historyDownKey() {
    const erase = "\x08".repeat(this.currentLine.length);
    if (this.histIdx <= 0) {
      this.histIdx = -1;
      this.currentLine = "";
      if (erase) this.sendText(erase);
    } else {
      this.histIdx--;
      this.currentLine = this.history[this.histIdx];
      this.sendText(erase + this.currentLine);
    }
  }

  onScreenKeydown(e) {
    if (e.metaKey) return;
    if (e.ctrlKey && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      this.sendCtrlCKey();
      return;
    }
    if (e.key === "Enter") { e.preventDefault(); this.submitCurrentLine(); return; }
    if (e.key === "Backspace") { e.preventDefault(); this.backspaceKey(); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); this.historyUpKey(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); this.historyDownKey(); return; }
    if (e.key === "ArrowLeft") { e.preventDefault(); this.sendKey(0, 0x4b); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); this.sendKey(0, 0x4d); return; }
    if (e.key === "Escape") { e.preventDefault(); this.sendKey(0x1b, 0x01); return; }
    if (e.key === "Tab") { e.preventDefault(); this.currentLine += "\t"; this.sendKey(0x09, 0x0f); return; }
    if (e.key.length === 1) {
      e.preventDefault();
      const lower = e.key.toLowerCase();
      const scan = SCANCODE_BY_CHAR[lower] || 0;
      if (e.ctrlKey) {
        const code = lower.charCodeAt(0);
        if (code >= 97 && code <= 122) this.sendKey(code - 96, scan);
        return;
      }
      if (e.altKey) { this.sendKey(0, scan); return; }
      this.currentLine += e.key;
      this.sendKey(e.key.charCodeAt(0), scan);
    }
  }

  setLatch(which, on) {
    if (which === "ctrl") {
      this.ctrlLatch = on;
      if (this.ctrlLatchBtn) this.ctrlLatchBtn.classList.toggle("latched", on);
    } else {
      this.altLatch = on;
      if (this.altLatchBtn) this.altLatchBtn.classList.toggle("latched", on);
    }
  }

  typeChar(ch) {
    const lower = ch.toLowerCase();
    if (this.ctrlLatch) {
      this.setLatch("ctrl", false);
      const code = lower.charCodeAt(0);
      if (code >= 97 && code <= 122) {
        const ascii = code - 96;
        if (ascii === 3) { this.sendCtrlCKey(); return; }
        this.sendKey(ascii, SCANCODE_BY_CHAR[lower] || 0);
        return;
      }
      if (ch === " ") { this.sendKey(0, 0x39); return; }
    }
    if (this.altLatch) {
      this.setLatch("alt", false);
      this.sendKey(0, SCANCODE_BY_CHAR[lower] || 0);
      return;
    }
    this.currentLine += ch;
    this.sendText(ch);
  }

  onKeybar(key) {
    if (key === "esc") this.sendKey(0x1b, 0x01);
    else if (key === "tab") { this.currentLine += "\t"; this.sendKey(0x09, 0x0f); }
    else if (key === "ctrl") this.setLatch("ctrl", !this.ctrlLatch);
    else if (key === "alt") this.setLatch("alt", !this.altLatch);
    else if (key === "left") this.sendKey(0, 0x4b);
    else if (key === "right") this.sendKey(0, 0x4d);
    else if (key === "up") this.historyUpKey();
    else if (key === "down") this.historyDownKey();
    else if (key === "enter") this.submitCurrentLine();
    else if (key === "bksp") this.backspaceKey();
  }

  bindKbInput() {
    let kbMirror = "";
    let lastEnterAt = 0;
    let lastBkspAt = 0;
    this.kbInput.addEventListener("keydown", (e) => {
      // Alguns teclados emitem keydown real; Enter/Backspace sao tratados
      // aqui e o evento `input` duplicado e suprimido pela janela de 300 ms.
      if (e.key === "Enter") {
        e.preventDefault();
        lastEnterAt = Date.now();
        this.kbInput.value = "";
        kbMirror = "";
        this.submitCurrentLine();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        lastBkspAt = Date.now();
        this.kbInput.value = kbMirror.slice(0, -1);
        kbMirror = this.kbInput.value;
        this.backspaceKey();
      }
    });
    this.kbInput.addEventListener("input", () => {
      const v = this.kbInput.value;
      if (v.length > kbMirror.length) {
        const added = v.slice(kbMirror.length);
        for (const ch of added) {
          if (ch === "\n" || ch === "\r") {
            if (Date.now() - lastEnterAt > 300) this.submitCurrentLine();
          } else {
            this.typeChar(ch);
          }
        }
      } else if (v.length < kbMirror.length) {
        const n = kbMirror.length - v.length;
        if (Date.now() - lastBkspAt > 300) {
          for (let i = 0; i < n; i++) this.backspaceKey();
        }
      }
      kbMirror = v;
      if (kbMirror.length > 32) {
        this.kbInput.value = "";
        kbMirror = "";
      }
    });
  }

  /* ---------------- Fonte (fit) e viewport ---------------- */

  measureCharRatio() {
    const probe = document.createElement("span");
    probe.style.cssText =
      "position:absolute;visibility:hidden;white-space:pre;font-family:var(--ut-mono);font-size:100px;";
    probe.textContent = "M".repeat(100);
    document.body.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    if (w > 0) this.charRatio = w / 100 / 100;
    probe.remove();
  }

  applyFont() {
    if (!this.cfg.columns) return;
    if (!this.isMobile()) {
      this.screenEl.style.fontSize = "";
      return;
    }
    if (this.fontMode === "auto") {
      const avail = this.screenEl.clientWidth - 20;
      const fit = avail / (this.cfg.columns * this.charRatio);
      this.fontSizePx = Math.max(7, Math.min(16, fit));
      if (this.fontInd) this.fontInd.textContent = "A";
    }
    this.screenEl.style.fontSize = this.fontSizePx.toFixed(1) + "px";
    this.renderScreen();
  }

  bumpFont(delta) {
    this.fontMode = "manual";
    this.fontSizePx = Math.max(6, Math.min(24, this.fontSizePx + delta));
    if (this.fontInd) this.fontInd.textContent = String(Math.round(this.fontSizePx));
    this.applyFont();
  }

  bindViewport() {
    const mq = window.matchMedia(MOBILE_MQ);
    const onChange = () => {
      this.applyFont();
      if (!this.isMobile()) this.closeSheets();
    };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    window.addEventListener("resize", () => this.applyFont());
    window.addEventListener("orientationchange", () => setTimeout(() => this.applyFont(), 120));
    if (window.visualViewport) {
      let timer = null;
      window.visualViewport.addEventListener("resize", () => {
        this.root.style.setProperty("--ut-app-height", window.visualViewport.height + "px");
        clearTimeout(timer);
        timer = setTimeout(() => {
          this.screenEl.scrollTop = this.screenEl.scrollHeight;
        }, 60);
      });
      this.root.style.setProperty("--ut-app-height", window.visualViewport.height + "px");
    }
  }
}

export function createUniterm(config) {
  return new Uniterm(config);
}
