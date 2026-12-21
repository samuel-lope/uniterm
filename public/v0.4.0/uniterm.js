// uniterm v0.4.0 — terminal compartilhado dos emuladores basic-m6502 e msdos-8086.
//
// v0.4.0: (1) correcao dos cursores fantasmas — a linha onde o cursor
// pousou guardava o bloco do cursor para sempre, porque o redesenho so
// acontecia quando o texto da linha mudava (e o bloco usa o mesmo
// caractere da celula); agora uma linha que ainda contem um bloco de
// cursor antigo e sempre redesenhada. (2) Colunas responsivas: abaixo
// do breakpoint (padrao 640px) a grade usa columnsNarrow (padrao 40),
// a fonte cresce e a tela ocupa o retrato do celular; ao cruzar o
// breakpoint o conteudo e re-envelopado na nova largura.
//
// Terminal de verdade: grade fixa de caracteres (padrao 80x25) com cursor
// na posicao real. A fonte e calculada para a grade caber na area
// disponivel (largura E altura), igual em qualquer tela e nos dois
// emuladores. O fluxo da maquina e interpretado como um terminal:
// CR volta a coluna, LF desce a linha (com rolagem para o scrollback),
// BS recua o cursor, ESC[2J limpa a grade, ESC[H leva o cursor ao inicio.
//
// Dois modos de entrada:
//   mode "line" — a linha e editada DENTRO da grade (eco local, historico,
//                 Ctrl+C), e enviada inteira no Enter (ex.: MS-BASIC 6502).
//   mode "key"  — cada tecla vai na hora, com ascii + scancode set-1, e a
//                 maquina faz o eco (ex.: MS-DOS 8086).
//
// Sessao: se a URL nao trouxer uma sessao nomeada, o terminal GERA a chave
// da sessao (aleatoria), guarda no navegador (localStorage) e passa a
// usa-la em todas as conexoes — cada visitante tem a sua maquina e o seu
// disco. A URL e atualizada para refletir a chave (link compartilhavel).
// term.newSession() gera uma chave nova.
//
// Protocolo (JSON nos dois sentidos) — ver PROTOCOL.md.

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
const SESSION_KEY = "uniterm:session:v1";
const ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function genSessionId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += ID_ALPHABET[b % ID_ALPHABET.length];
  return s;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function iconBtn(svgInner, label) {
  const b = el("button", "ut-iconbtn");
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML =
    '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">' +
    svgInner + "</svg>";
  return b;
}

export class Uniterm {
  constructor(config) {
    this.cfg = Object.assign(
      {
        mode: "key",
        title: "uniterm",
        cols: null, // null = cfg.columns ou 80
        columnsNarrow: null, // colunas abaixo do breakpoint (null = 40)
        breakpoint: 640, // largura (px) abaixo da qual vale columnsNarrow
        rows: 25,
        maxScrollback: 300,
        sessionParam: "query", // "query" | "path" | null
        reconnect: true,
        upperCase: false,
        chips: [],
        quickKeys: [],
        actions: [],
        panels: [],
        rail: false,
        scanlines: true, // visual unico do componente
        onMeta: null,
        onFrame: null,
        readyText: null,
        transportFactory: null,
      },
      config
    );
    this.baseCols = this.cfg.cols || this.cfg.columns || 80;
    this.cols = this.effectiveCols();
    this.rows = this.cfg.rows || 25;
    this.isMobile = () => window.matchMedia(MOBILE_MQ).matches;

    this.sessionId = this.resolveSession();
    this.transport = null;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.ctrlLatch = false;
    this.altLatch = false;
    this.charRatio = 0.6;
    this.openPanelId = null;

    // Grade + scrollback + cursor
    this.grid = [];
    this.scrollback = [];
    this.sbRendered = 0;
    this.cursor = { r: 0, c: 0 };
    this.hardClear();

    // Modo key: linha corrente (historico) e historico compartilhado
    this.currentLine = "";
    this.history = [];
    this.histIdx = -1;
    // Modo line: editor dentro da grade
    this.edit = null;
    // Supressao do eco da maquina: a linha enviada e ecoada de volta pela
    // maquina (o BASIC serial ecoa a linha executada); como a edicao ja
    // ecoou localmente, o eco identico no inicio da resposta e descartado.
    this.pendingEcho = null;
    this.echoHeld = "";
    this.echoSwallowNl = false;

    this.buildDom();
    this.measureCharRatio();
    this.bindViewport();
    this.connect();
    this.fitGrid();
  }

  /* ---------------- Sessao ---------------- */

  resolveSession() {
    let fromUrl = "";
    if (this.cfg.sessionParam === "query") {
      fromUrl = new URLSearchParams(location.search).get("session") || "";
    } else if (this.cfg.sessionParam === "path") {
      fromUrl = decodeURIComponent(location.pathname.split("/").filter(Boolean)[0] || "");
    }
    fromUrl = fromUrl.replace(/[^\w-]/g, "");
    if (fromUrl) {
      this.persistSession(fromUrl);
      return fromUrl;
    }
    if (!this.cfg.sessionParam) return "default";
    let stored = "";
    try { stored = localStorage.getItem(SESSION_KEY) || ""; } catch {}
    const sid = stored && /^[\w-]+$/.test(stored) ? stored : genSessionId();
    this.persistSession(sid);
    this.reflectSessionInUrl(sid);
    return sid;
  }

  persistSession(sid) {
    try { localStorage.setItem(SESSION_KEY, sid); } catch {}
  }

  reflectSessionInUrl(sid) {
    if (this.cfg.sessionParam === "query") {
      history.replaceState(null, "", "?session=" + encodeURIComponent(sid));
    } else if (this.cfg.sessionParam === "path") {
      history.replaceState(null, "", "/" + encodeURIComponent(sid));
    }
  }

  switchSession(raw) {
    const next = (raw || "").replace(/[^\w-]/g, "") || "default";
    this.sessionId = next;
    this.persistSession(next);
    this.reflectSessionInUrl(next);
    this.sessionInput.value = next;
    if (this.sessionInputM) this.sessionInputM.value = next;
    this.hardClear();
    this.renderScreen(true);
    this.reconnect();
    if (this.cfg.onSession) this.cfg.onSession(next, this);
  }

  newSession() {
    this.switchSession(genSessionId());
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

    const header = el("header", "ut-header");
    this.brandEl = el("span", "ut-brand", this.cfg.title);
    this.connBadge = el("span", "ut-badge ut-warn", "CONNECTING");
    this.headerExtra = el("span", "ut-header-extra");
    header.append(this.brandEl, this.connBadge, this.headerExtra);
    header.appendChild(el("span", "ut-spacer"));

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

    this.headerActions = el("div", "ut-header-actions");
    header.appendChild(this.headerActions);

    this.mobileActions = el("div", "ut-mobile-actions");
    this.kbToggleBtn = iconBtn(
      '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6"/>',
      "Teclado"
    );
    this.kbToggleBtn.addEventListener("click", () => {
      if (document.activeElement === this.kbInput) this.kbInput.blur();
      else this.kbInput.focus({ preventScroll: true });
    });
    this.menuBtn = iconBtn('<path d="M4 7h16M4 12h16M4 17h16"/>', "Ações");
    this.menuBtn.addEventListener("click", () => this.openSheet());
    this.mobileActions.append(this.kbToggleBtn, this.menuBtn);
    header.appendChild(this.mobileActions);
    this.root.appendChild(header);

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

    this.mainEl = el("main", "ut-main");
    this.screenEl = el("div", "ut-screen");
    this.screenEl.tabIndex = 0;
    this.screenEl.setAttribute("role", "textbox");
    this.screenEl.setAttribute("aria-label", this.cfg.title + " terminal");
    this.rowsEl = el("div", "ut-rows");
    this.screenEl.appendChild(this.rowsEl);
    this.mainEl.appendChild(this.screenEl);
    this.panelEl = el("aside", "ut-panel");
    this.mainEl.appendChild(this.panelEl);
    this.root.appendChild(this.mainEl);

    this.stripEl = el("div", "ut-strip");
    this.stripItems = el("span", "ut-strip-items");
    this.stripState = el("span", "ut-strip-state ut-warn", "BOOTING");
    this.stripEl.append(this.stripItems, el("span", "ut-spacer"), this.stripState);
    this.stripEl.addEventListener("click", () => this.openSheet());
    this.root.appendChild(this.stripEl);

    if (this.cfg.mode === "key") this.buildKeybar();
    if (this.cfg.mode === "line" && this.cfg.quickKeys.length) this.buildQuickKeys();

    if (this.cfg.rail) {
      this.railEl = el("nav", "ut-rail");
      this.root.appendChild(this.railEl);
    }
    this.renderActions();

    this.backdrop = el("div", "ut-backdrop");
    this.backdrop.addEventListener("click", () => this.closeSheets());
    this.root.appendChild(this.backdrop);
    this.sheet = el("section", "ut-sheet");
    this.root.appendChild(this.sheet);
    this.renderSheet();

    // Textarea oculta: teclado do sistema (mobile), nos dois modos.
    this.kbInput = el("textarea", "ut-kb");
    this.kbInput.autocomplete = "off";
    this.kbInput.autocorrect = "off";
    this.kbInput.setAttribute("autocapitalize", this.cfg.mode === "line" && this.cfg.upperCase ? "characters" : "none");
    this.kbInput.spellcheck = false;
    this.kbInput.setAttribute("enterkeyhint", "enter");
    this.kbInput.setAttribute("aria-label", "Entrada do terminal");
    this.root.appendChild(this.kbInput);
    this.bindKbInput();

    this.screenEl.addEventListener("click", () => {
      if (this.isMobile()) this.kbInput.focus({ preventScroll: true });
    });
    if (this.cfg.mode === "key") {
      this.screenEl.addEventListener("keydown", (e) => this.onKeyScreenKeydown(e));
      this.screenEl.addEventListener("paste", (e) => {
        e.preventDefault();
        const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
        if (text) this.sendText(text.replace(/\r?\n/g, "\r"));
      });
    } else {
      this.screenEl.addEventListener("keydown", (e) => this.onLineScreenKeydown(e));
      this.screenEl.addEventListener("paste", (e) => {
        e.preventDefault();
        const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
        if (text) this.editInsert(text.replace(/[\r\n]+/g, " "));
      });
    }
    this.renderScreen(true);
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
        e.preventDefault();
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
          this.edit = null;
          this.ensureEdit();
          this.editInsert(q.exec);
          this.editEnter();
        } else if (q.ctrl) {
          this.breakLine();
        } else if (q.insert !== undefined) {
          this.editInsert(q.insert);
        } else if (q.hist) {
          this.editHistory(q.hist);
        }
        this.focus();
      });
      bar.appendChild(b);
    }
    this.root.appendChild(bar);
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
        if (!this.isMobile()) this.screenEl.focus();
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

  handleMessage(data) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      this.writeOutput(String(data));
      return;
    }
    if (this.cfg.onFrame && this.cfg.onFrame(msg, this)) return;
    switch (msg.type) {
      case "init":
      case "reset":
        this.pendingEcho = null;
        this.echoHeld = "";
        this.echoSwallowNl = false;
        this.hardClear();
        this.writeOutput(msg.output || "");
        this.dispatchMeta(msg);
        break;
      case "output":
        this.writeOutput(this.filterEcho(msg.output || ""));
        this.dispatchMeta(msg);
        break;
      case "ready": {
        this.dispatchMeta(msg);
        if (this.cfg.readyText) {
          const t = this.cfg.readyText(msg, this);
          if (t) this.writeOutput(t);
        }
        break;
      }
      case "error":
        this.writeOutput("\n[error: " + (msg.error || "?") + "]\n");
        break;
      default:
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

  /* ---------------- Grade do terminal ---------------- */

  blankRow() {
    return new Array(this.cols).fill(" ");
  }

  hardClear() {
    this.grid = [];
    for (let i = 0; i < this.rows; i++) this.grid.push(this.blankRow());
    this.scrollback = [];
    this.sbRendered = 0;
    this.cursor = { r: 0, c: 0 };
    this.edit = null;
  }

  clearScreen() {
    this.hardClear();
    this.renderScreen(true);
  }

  scrollUp() {
    this.scrollback.push(this.grid[0].join(""));
    if (this.scrollback.length > this.cfg.maxScrollback) {
      this.scrollback.splice(0, this.scrollback.length - this.cfg.maxScrollback);
      this.sbRendered = Math.min(this.sbRendered, this.scrollback.length);
    }
    this.grid.shift();
    this.grid.push(this.blankRow());
  }

  lineFeed() {
    this.cursor.r++;
    if (this.cursor.r >= this.rows) {
      this.scrollUp();
      this.cursor.r = this.rows - 1;
    }
  }

  writeOutput(chunk) {
    if (!chunk) return;
    if (this.edit) this.edit = null; // saida da maquina cancela a edicao local
    for (let i = 0; i < chunk.length; i++) {
      if (chunk.startsWith("\x1b[2J\x1b[H", i)) {
        for (let r = 0; r < this.rows; r++) this.grid[r] = this.blankRow();
        this.cursor = { r: 0, c: 0 };
        i += 6;
        continue;
      }
      if (chunk.startsWith("\x1b[2J", i)) {
        for (let r = 0; r < this.rows; r++) this.grid[r] = this.blankRow();
        this.cursor = { r: 0, c: 0 };
        i += 3;
        continue;
      }
      if (chunk.startsWith("\x1b[H", i)) {
        this.cursor = { r: 0, c: 0 };
        i += 2;
        continue;
      }
      const ch = chunk[i];
      if (ch === "\r") { this.cursor.c = 0; continue; }
      if (ch === "\n") { this.cursor.c = 0; this.lineFeed(); continue; } // ONLCR: NL = CR+LF, como nos terminais seriais
      if (ch === "\x08") { this.cursor.c = Math.max(0, this.cursor.c - 1); continue; }
      if (ch < " " && ch !== "\t") continue;
      this.grid[this.cursor.r][this.cursor.c] = ch === "\t" ? " " : ch;
      this.cursor.c++;
      if (this.cursor.c >= this.cols) {
        this.cursor.c = 0;
        this.lineFeed();
      }
    }
    this.renderScreen(false);
  }

  renderScreen(full) {
    if (full) {
      this.rowsEl.innerHTML = "";
      this.sbRendered = 0;
    }
    // Scrollback: acrescenta apenas as linhas novas.
    while (this.sbRendered < this.scrollback.length) {
      const d = el("div", "ut-row");
      d.textContent = this.scrollback[this.sbRendered];
      this.rowsEl.insertBefore(d, this.rowsEl.children[this.sbRendered] || null);
      this.sbRendered++;
    }
    // Grade: (re)desenha as linhas visiveis apos o scrollback.
    for (let r = 0; r < this.rows; r++) {
      let d = this.rowsEl.children[this.sbRendered + r];
      if (!d) {
        d = el("div", "ut-row");
        this.rowsEl.appendChild(d);
      }
      const text = this.grid[r].join("");
      if (r === this.cursor.r && document.activeElement !== this.sessionInput) {
        const before = text.slice(0, this.cursor.c);
        const cur = text[this.cursor.c] || " ";
        const after = text.slice(this.cursor.c + 1);
        d.innerHTML = "";
        d.appendChild(document.createTextNode(before));
        const span = el("span", "ut-cell-cursor", cur);
        d.appendChild(span);
        d.appendChild(document.createTextNode(after));
      } else if (d.textContent !== text || d.querySelector(".ut-cell-cursor")) {
        // Uma linha que ainda guarda o bloco do cursor de uma posicao
        // antiga e redesenhada mesmo com o texto igual — sem isto, cada
        // linha onde o cursor pousou virava um cursor fantasma.
        d.textContent = text;
      }
    }
    // Remove linhas excedentes (apos hard clear com scrollback menor).
    while (this.rowsEl.children.length > this.sbRendered + this.rows) {
      this.rowsEl.removeChild(this.rowsEl.lastChild);
    }
    this.screenEl.scrollTop = this.screenEl.scrollHeight;
  }

  /* ---------------- Fonte: ajuste a grade ---------------- */

  measureCharRatio() {
    const probe = document.createElement("span");
    // A fonte medida tem de ser a da tela (a variavel --ut-mono vive no
    // .ut-app; medir no body cairia numa fonte qualquer).
    const fam = this.screenEl ? getComputedStyle(this.screenEl).fontFamily : "monospace";
    probe.style.cssText =
      "position:absolute;visibility:hidden;white-space:pre;font-size:100px;font-family:" + fam + ";";
    probe.textContent = "M".repeat(100);
    document.body.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    if (w > 0) this.charRatio = w / 100 / 100;
    probe.remove();
  }

  /* ---------------- Colunas responsivas ---------------- */

  effectiveCols() {
    const narrow = this.cfg.columnsNarrow || 40;
    const bp = this.cfg.breakpoint || 640;
    return (window.innerWidth || 9999) < bp ? Math.min(narrow, this.baseCols) : this.baseCols;
  }

  // Re-envelopa o conteudo (scrollback + grade) na nova largura e
  // redesenha do zero. As linhas logicas sao as linhas atuais sem os
  // espacos da direita; quebras antigas viram linhas proprias e sao
  // re-envelopadas como as demais — o conteudo se preserva, as quebras
  // podem mudar de lugar.
  rebuildGrid(newCols) {
    const logical = [];
    for (const line of this.scrollback) logical.push(line.replace(/\s+$/, ""));
    for (const row of this.grid) logical.push(row.join("").replace(/\s+$/, ""));
    while (logical.length && logical[logical.length - 1] === "") logical.pop();
    const wrapped = [];
    for (const line of logical) {
      if (line === "") { wrapped.push(""); continue; }
      for (let i = 0; i < line.length; i += newCols) wrapped.push(line.slice(i, i + newCols));
    }
    if (!wrapped.length) wrapped.push("");
    this.cols = newCols;
    const overflow = Math.max(0, wrapped.length - this.rows);
    this.scrollback = wrapped.slice(0, overflow).map((l) => l.padEnd(newCols, " "));
    const visible = wrapped.slice(overflow);
    while (visible.length < this.rows) visible.push("");
    this.grid = visible.map((l) => l.padEnd(newCols, " ").split("").slice(0, newCols));
    const lastTextRow = visible.length - 1;
    let lastRow = lastTextRow;
    while (lastRow > 0 && visible[lastRow] === "") lastRow--;
    const lt = (visible[lastRow] || "").replace(/\s+$/, "");
    this.cursor = { r: lastRow, c: Math.min(newCols - 1, lt.length) };
    this.edit = null;
    if (this.rowsEl) {
      this.rowsEl.innerHTML = "";
      this.sbRendered = 0;
      this.renderScreen(true);
    }
    this.fitGrid();
  }

  onViewportResize() {
    const target = this.effectiveCols();
    if (target !== this.cols && this.grid) this.rebuildGrid(target);
    else this.fitGrid();
  }

  fitGrid() {
    if (!this.mainEl) return;
    const availW = this.mainEl.clientWidth - 2;
    const availH = this.mainEl.clientHeight - 2;
    if (availW <= 40 || availH <= 40) return;
    const fsW = availW / (this.cols * this.charRatio);
    const fsH = availH / (this.rows * 1.25);
    const fs = Math.max(6, Math.min(40, Math.min(fsW, fsH)));
    this.screenEl.style.fontSize = fs.toFixed(2) + "px";
    this.screenEl.style.height = Math.floor(this.rows * fs * 1.25) + "px";
  }

  bindViewport() {
    const mq = window.matchMedia(MOBILE_MQ);
    const onChange = () => {
      this.onViewportResize();
      if (!this.isMobile()) this.closeSheets();
    };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => this.onViewportResize(), 120);
    });
    window.addEventListener("orientationchange", () => setTimeout(() => this.onViewportResize(), 120));
    if (window.visualViewport) {
      let timer = null;
      window.visualViewport.addEventListener("resize", () => {
        this.root.style.setProperty("--ut-app-height", window.visualViewport.height + "px");
        this.onViewportResize();
        clearTimeout(timer);
        timer = setTimeout(() => {
          this.screenEl.scrollTop = this.screenEl.scrollHeight;
        }, 60);
      });
      this.root.style.setProperty("--ut-app-height", window.visualViewport.height + "px");
    }
  }

  /* ---------------- Paineis e folha ---------------- */

  togglePanel(id) {
    if (this.isMobile()) {
      this.openSheetPanel(id);
      return;
    }
    if (this.openPanelId === id) {
      this.openPanelId = null;
      this.root.classList.remove("ut-panel-open");
      this.fitGrid();
      return;
    }
    this.openPanelId = id;
    const panel = this.cfg.panels.find((p) => p.id === id);
    if (!panel) return;
    this.panelTitleEl.textContent = panel.title || "";
    this.panelBodyEl.innerHTML = "";
    panel.render(this.panelBodyEl, this);
    this.root.classList.add("ut-panel-open");
    this.fitGrid();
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
    if (this.isMobile()) {
      this.kbInput.focus({ preventScroll: true });
    } else {
      this.screenEl.focus();
    }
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

  onKeyScreenKeydown(e) {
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

  /* ---------------- Entrada: modo line (editor na grade) ---------------- */

  cellIndex() {
    return this.cursor.r * this.cols + this.cursor.c;
  }

  setCell(idx, ch) {
    const r = Math.floor(idx / this.cols);
    const c = idx % this.cols;
    if (r >= 0 && r < this.rows) this.grid[r][c] = ch;
  }

  ensureEdit() {
    if (!this.edit) {
      this.edit = { buf: "", pos: 0, startIdx: this.cellIndex(), prevLen: 0 };
      this.histIdx = this.history.length;
    }
    return this.edit;
  }

  echoEdit() {
    const ed = this.edit;
    if (!ed) return;
    // Se a regiao de edicao nao couber ate o fim da grade, rola para cima.
    while (ed.startIdx + ed.buf.length >= this.rows * this.cols) {
      this.scrollUp();
      ed.startIdx -= this.cols;
    }
    const total = Math.max(ed.prevLen, ed.buf.length);
    for (let i = 0; i < total; i++) {
      this.setCell(ed.startIdx + i, i < ed.buf.length ? ed.buf[i] : " ");
    }
    ed.prevLen = ed.buf.length;
    const cur = ed.startIdx + ed.pos;
    this.cursor = { r: Math.floor(cur / this.cols), c: cur % this.cols };
    this.renderScreen(false);
  }

  editInsert(str) {
    const ed = this.ensureEdit();
    for (const ch of str) {
      if (ch < " ") continue;
      ed.buf = ed.buf.slice(0, ed.pos) + ch + ed.buf.slice(ed.pos);
      ed.pos++;
    }
    this.echoEdit();
  }

  editBackspace() {
    const ed = this.edit;
    if (!ed || ed.pos === 0) return;
    ed.buf = ed.buf.slice(0, ed.pos - 1) + ed.buf.slice(ed.pos);
    ed.pos--;
    this.echoEdit();
  }

  editDelete() {
    const ed = this.edit;
    if (!ed || ed.pos >= ed.buf.length) return;
    ed.buf = ed.buf.slice(0, ed.pos) + ed.buf.slice(ed.pos + 1);
    this.echoEdit();
  }

  editEnter() {
    const ed = this.edit;
    if (!ed) return;
    const raw = ed.buf;
    if (raw.length > 0) {
      this.history.push(raw);
      if (this.history.length > 100) this.history.shift();
    }
    this.histIdx = this.history.length;
    // Cursor vai para o inicio da linha seguinte a regiao editada.
    const lastIdx = Math.max(ed.startIdx, ed.startIdx + raw.length - 1);
    let targetRow = Math.floor(lastIdx / this.cols) + 1;
    while (targetRow >= this.rows) {
      this.scrollUp();
      targetRow--;
    }
    this.cursor = { r: targetRow, c: 0 };
    this.edit = null;
    const line = this.cfg.upperCase ? raw.toUpperCase() : raw;
    this.renderScreen(false);
    if (line.length > 0) {
      this.pendingEcho = line;
      this.echoHeld = "";
      this.echoSwallowNl = false;
    }
    this.sendText(line + "\r");
  }

  filterEcho(t) {
    if (this.echoSwallowNl) {
      this.echoSwallowNl = false;
      if (t.startsWith("\r\n")) t = t.slice(2);
      else if (t.startsWith("\n")) t = t.slice(1);
      if (!t) return "";
    }
    if (this.pendingEcho === null || this.pendingEcho === undefined) return t;
    const p = this.pendingEcho;
    if (t.startsWith(p)) {
      this.pendingEcho = null;
      let rest = t.slice(p.length);
      if (rest.startsWith("\r\n")) rest = rest.slice(2);
      else if (rest.startsWith("\n")) rest = rest.slice(1);
      return rest;
    }
    if (t.length > 0 && p.startsWith(t)) {
      this.echoHeld += t;
      this.pendingEcho = p.slice(t.length);
      if (this.pendingEcho === "") {
        this.pendingEcho = null;
        this.echoSwallowNl = true;
      }
      return "";
    }
    const out = this.echoHeld + t;
    this.echoHeld = "";
    this.pendingEcho = null;
    return out;
  }

  editHistory(dir) {
    const ed = this.ensureEdit();
    if (dir < 0) {
      if (this.history.length === 0) return;
      if (this.histIdx > 0) this.histIdx--;
      else return;
    } else {
      if (this.histIdx >= this.history.length) return;
      this.histIdx++;
    }
    ed.buf = this.histIdx < this.history.length ? this.history[this.histIdx] : "";
    ed.pos = ed.buf.length;
    this.echoEdit();
  }

  breakLine() {
    this.edit = null;
    this.sendText("\x03");
  }

  onLineScreenKeydown(e) {
    if (e.metaKey) return;
    if (e.key === "Enter") { e.preventDefault(); this.ensureEdit(); this.editEnter(); return; }
    if (e.key === "Backspace") { e.preventDefault(); this.editBackspace(); return; }
    if (e.key === "Delete") { e.preventDefault(); this.editDelete(); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); this.editHistory(-1); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); this.editHistory(1); return; }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const ed = this.ensureEdit();
      if (ed.pos > 0) { ed.pos--; this.echoEdit(); }
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const ed = this.ensureEdit();
      if (ed.pos < ed.buf.length) { ed.pos++; this.echoEdit(); }
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      const ed = this.ensureEdit();
      ed.pos = 0;
      this.echoEdit();
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      const ed = this.ensureEdit();
      ed.pos = ed.buf.length;
      this.echoEdit();
      return;
    }
    if (e.ctrlKey && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      this.breakLine();
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      this.editInsert(e.key);
    }
  }

  /* ---------------- Teclado do sistema (mobile) ---------------- */

  bindKbInput() {
    let kbMirror = "";
    let lastEnterAt = 0;
    let lastBkspAt = 0;
    const isKey = () => this.cfg.mode === "key";
    this.kbInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        lastEnterAt = Date.now();
        this.kbInput.value = "";
        kbMirror = "";
        if (isKey()) this.submitCurrentLine();
        else { this.ensureEdit(); this.editEnter(); }
      } else if (e.key === "Backspace") {
        e.preventDefault();
        lastBkspAt = Date.now();
        this.kbInput.value = kbMirror.slice(0, -1);
        kbMirror = this.kbInput.value;
        if (isKey()) this.backspaceKey();
        else this.editBackspace();
      }
    });
    this.kbInput.addEventListener("input", () => {
      const v = this.kbInput.value;
      if (v.length > kbMirror.length) {
        const added = v.slice(kbMirror.length);
        for (const ch of added) {
          if (ch === "\n" || ch === "\r") {
            if (Date.now() - lastEnterAt > 300) {
              if (isKey()) this.submitCurrentLine();
              else { this.ensureEdit(); this.editEnter(); }
            }
          } else if (isKey()) {
            this.typeChar(ch);
          } else {
            this.editInsert(ch);
          }
        }
      } else if (v.length < kbMirror.length) {
        const n = kbMirror.length - v.length;
        if (Date.now() - lastBkspAt > 300) {
          for (let i = 0; i < n; i++) {
            if (isKey()) this.backspaceKey();
            else this.editBackspace();
          }
        }
      }
      kbMirror = v;
      if (kbMirror.length > 32) {
        this.kbInput.value = "";
        kbMirror = "";
      }
    });
  }
}

export function createUniterm(config) {
  return new Uniterm(config);
}
