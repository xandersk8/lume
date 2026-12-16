/* =====================================================================
   Lume · app.js — interface local para baixar música e vídeo do YouTube
   Sem dependências externas. Conversa com o servidor em /api/*.
   ===================================================================== */
(() => {
  "use strict";

  // ------------------------------------------------------------------
  // Atalhos e utilitários
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (value = "") =>
    String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const safeId = (value = "") => String(value).replace(/[^A-Za-z0-9_-]/g, "");
  const fallbackThumb = (videoId) => `https://i.ytimg.com/vi/${safeId(videoId)}/hqdefault.jpg`;
  const thumbOf = (item) =>
    item && typeof item.thumb === "string" && item.thumb ? item.thumb : item && item.videoId ? fallbackThumb(item.videoId) : "";
  const imgErrorAttr = (videoId) =>
    `this.onerror=null;this.src='${fallbackThumb(videoId)}'`;

  const nfCompact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
  const fmtViews = (n) => (n ? `${nfCompact.format(Number(n))} visualizações` : "");

  function fmtBytes(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return "—";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    let size = v;
    while (size >= 1024 && i < units.length - 1) {
      size /= 1024;
      i += 1;
    }
    const digits = size >= 100 || i === 0 ? 0 : 1;
    return `${size.toLocaleString("pt-BR", { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${units[i]}`;
  }

  function fmtDuration(sec) {
    const total = Math.round(Number(sec) || 0);
    if (total <= 0) return "00:00";
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
    return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
  }

  function fmtEta(sec) {
    const total = Math.round(Number(sec) || 0);
    if (total <= 0) return "quase lá";
    if (total < 60) return `${total}s`;
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}min${s ? ` ${s}s` : ""}`;
  }

  function fmtDate(ts) {
    if (!ts) return "";
    try {
      return new Date(Number(ts) * 1000).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "");
    } catch {
      return "";
    }
  }

  // ------------------------------------------------------------------
  // Catálogo de qualidades
  // ------------------------------------------------------------------
  const AUDIO_OPTIONS = [
    { id: "mp3-320", name: "MP3 320 kbps", desc: "Melhor qualidade, toca em tudo", rec: true },
    { id: "mp3-128", name: "MP3 128 kbps", desc: "Arquivo leve, ótimo para voz", rec: false },
    { id: "m4a", name: "M4A 192 kbps", desc: "Equilíbrio entre som e tamanho", rec: false },
    { id: "wav", name: "WAV sem perdas", desc: "Áudio original sem compressão", rec: false, tag: "Hi-Fi" },
  ];
  const AUDIO_NAMES = Object.fromEntries(AUDIO_OPTIONS.map((o) => [o.id, o.name]));

  function resTag(h) {
    if (h >= 4320) return "8K";
    if (h >= 2160) return "4K";
    if (h >= 1440) return "2K";
    if (h >= 1080) return "Full HD";
    if (h >= 720) return "HD";
    if (h >= 240) return "SD";
    return "Vídeo";
  }

  function videoOptions(info) {
    const hs = (info.heights || [])
      .map((h) => Number(h))
      .filter((h) => Number.isFinite(h) && h > 0)
      .sort((a, b) => b - a);
    if (!hs.length) {
      return [{ id: "best", name: "Melhor qualidade", desc: "Maior resolução disponível · MP4", rec: true }];
    }
    const maxH = hs[0];
    const opts = [{ id: "best", name: "Melhor qualidade", desc: `Até ${maxH}p · vídeo + áudio · MP4`, rec: true }];
    hs.forEach((h) => opts.push({ id: String(h), name: `${h}p`, desc: `${resTag(h)} · vídeo + áudio · MP4`, rec: false }));
    return opts;
  }

  function qualityLabelOf(mode, quality) {
    if (mode === "audio") return AUDIO_NAMES[quality] || String(quality).toUpperCase();
    return quality === "best" ? "MP4 melhor qualidade" : `MP4 ${quality}p`;
  }

  // ------------------------------------------------------------------
  // Estado da interface
  // ------------------------------------------------------------------
  const state = {
    info: null,
    mode: "audio",
    defaultMode: "audio",
    quality: { audio: "mp3-320", video: "best" },
    jobs: [],
    knownJobs: new Map(),
    hiddenJobs: new Set(),
    jobsSig: "",
    library: [],
    libFilter: "all",
    libSig: "",
    downloadDir: "~/Downloads/Lume",
    view: "inicio",
    analyzing: false,
    connFails: 0,
    pollTimer: null,
    polling: false,
    playingItem: null,
    lastFocus: null,
    toastCount: 0,
  };

  const HERO_COPY = {
    inicio: {
      eyebrow: "Música e vídeo, do jeito que você curte",
      title: "Baixe o que você ama.",
      grad: "Leve para onde quiser.",
      sub: "Cole um link do YouTube e escolha o formato. Em segundos, sua música ou seu vídeo fica salvo no computador, com a qualidade que você quiser.",
    },
    musica: {
      eyebrow: "Sua trilha sonora, sempre por perto",
      title: "Música boa não fica<br>esperando internet.",
      grad: "Baixe em MP3, M4A ou WAV.",
      sub: "Cole o link de um vídeo, de um Short ou de uma música do YouTube. O Lume extrai só o áudio, capricha na qualidade e guarda tudo na sua biblioteca.",
    },
    videos: {
      eyebrow: "Seus vídeos favoritos, no seu ritmo",
      title: "Assista quando quiser,<br>sem depender de sinal.",
      grad: "Baixe em MP4 na melhor qualidade.",
      sub: "Cole o link e escolha a resolução. O Lume junta imagem e som em um MP4 prontinho para assistir offline, na TV ou no celular.",
    },
  };

  const NAV_TITLES = { inicio: "Início", musica: "Música", videos: "Vídeos", biblioteca: "Biblioteca", downloads: "Downloads" };

  // ------------------------------------------------------------------
  // Toasts
  // ------------------------------------------------------------------
  function dismissToast(el) {
    if (!el || el.classList.contains("is-leaving")) return;
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 320);
  }

  function toast({ type = "info", title = "", message = "", timeout = 4800 } = {}) {
    const wrap = $("toasts");
    if (!wrap) return;
    const icon = type === "success" ? "i-check" : type === "error" ? "i-alert" : "i-sparkles";
    const el = document.createElement("div");
    el.className = `toast is-${type}`;
    el.setAttribute("role", type === "error" ? "alert" : "status");
    el.innerHTML =
      `<span class="toast-ico"><svg class="ico"><use href="#${icon}"/></svg></span>` +
      `<div class="toast-body"><strong>${esc(title)}</strong>${message ? `<p>${esc(message)}</p>` : ""}</div>` +
      `<button class="toast-close" type="button" aria-label="Fechar aviso"><svg class="ico"><use href="#i-x"/></svg></button>`;
    el.querySelector(".toast-close").addEventListener("click", () => dismissToast(el));
    while (wrap.children.length >= 4) wrap.firstElementChild.remove();
    wrap.appendChild(el);
    if (timeout > 0) setTimeout(() => dismissToast(el), timeout);
  }

  // ------------------------------------------------------------------
  // API
  // ------------------------------------------------------------------
  async function api(path, body) {
    let res;
    try {
      res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
    } catch {
      throw new Error("Não foi possível falar com o Lume. Verifique se o programa ainda está aberto e tente de novo.");
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || (data && data.error)) {
      throw new Error((data && data.error) || "Algo deu errado. Tente novamente em instantes.");
    }
    return data || {};
  }

  async function getState() {
    const res = await fetch("/api/state", { cache: "no-store" });
    if (!res.ok) throw new Error("state");
    return res.json();
  }

  const isActiveJob = (job) => ["queued", "downloading", "processing"].includes(job.status);

  // ------------------------------------------------------------------
  // Navegação / visão
  // ------------------------------------------------------------------
  function applyNavActive(view) {
    $$(".nav-item[data-nav]").forEach((btn) => {
      const active = btn.dataset.nav === view;
      btn.classList.toggle("is-active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    const crumb = $("crumbNow");
    if (crumb) crumb.textContent = NAV_TITLES[view] || "Início";
  }

  function applyFilterChips() {
    $$(".filter-chip").forEach((chip) => {
      const active = chip.dataset.filter === state.libFilter;
      chip.classList.toggle("is-active", active);
      chip.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function handleNav(view) {
    if (!NAV_TITLES[view]) return;
    closeSide();
    const prev = state.view;
    state.view = view;

    if (view === "biblioteca") {
      applyNavActive("inicio");
      state.view = prev;
      setLibFilter("all");
      $("biblioteca").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (view === "downloads") {
      if ($("downloads").hidden) {
        toast({ type: "info", title: "Nada por aqui agora", message: "Quando você iniciar um download, o progresso aparece nesta seção." });
        return;
      }
      applyNavActive("downloads");
      $("downloads").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    // Início, Música e Vídeos compartilham o palco principal
    applyNavActive(view);
    const copy = HERO_COPY[view] || HERO_COPY.inicio;
    $("heroEyebrow").textContent = copy.eyebrow;
    $("heroTitle").innerHTML = `${copy.title}<br><span class="grad-text" id="heroGrad">${copy.grad}</span>`;
    $("heroSub").textContent = copy.sub;
    state.defaultMode = view === "videos" ? "video" : "audio";

    if (view === "musica") setLibFilter("audio");
    else if (view === "videos") setLibFilter("video");
    else setLibFilter("all");

    if (state.info) setMode(state.defaultMode);

    const top = $("inicio");
    if (top) top.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function setLibFilter(filter) {
    state.libFilter = filter;
    applyFilterChips();
    renderLibrary();
  }

  // ------------------------------------------------------------------
  // Sidebar móvel
  // ------------------------------------------------------------------
  function openSide() {
    $("app").classList.add("side-open");
    $("scrim").hidden = false;
    document.body.classList.add("is-locked");
    $("menuBtn").setAttribute("aria-expanded", "true");
  }
  function closeSide() {
    const app = $("app");
    if (!app.classList.contains("side-open")) return;
    app.classList.remove("side-open");
    $("scrim").hidden = true;
    if ($("playerModal").hidden) document.body.classList.remove("is-locked");
    $("menuBtn").setAttribute("aria-expanded", "false");
  }

  // ------------------------------------------------------------------
  // Aviso de erro do link
  // ------------------------------------------------------------------
  function showLinkError(message) {
    $("linkErrorText").textContent = message || "Tente novamente.";
    $("linkError").hidden = false;
    const stage = $("stage");
    const rect = $("linkError").getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 8) $("linkError").scrollIntoView({ behavior: "smooth", block: "nearest" });
    else if (stage) stage.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function hideLinkError() {
    $("linkError").hidden = true;
  }

  // ------------------------------------------------------------------
  // Análise de link
  // ------------------------------------------------------------------
  function setAnalyzing(loading) {
    state.analyzing = loading;
    const btn = $("analyzeBtn");
    btn.classList.toggle("is-loading", loading);
    btn.disabled = loading;
    btn.setAttribute("aria-busy", loading ? "true" : "false");
  }

  function showSkeleton(show) {
    $("previewSkeleton").hidden = !show;
  }

  function clearStage({ clearInput = false } = {}) {
    state.info = null;
    $("previewCard").hidden = true;
    $("spotifyCard").hidden = true;
    $("previewSkeleton").hidden = true;
    hideLinkError();
    if (clearInput) {
      $("urlInput").value = "";
      $("urlInput").focus();
    }
  }

  async function analyze(rawUrl, { updateInput = false } = {}) {
    let url = String(rawUrl || "").trim();
    if (!url) {
      showLinkError("Cole o link de um vídeo ou música do YouTube, ou de uma faixa do Spotify, para começar.");
      $("urlInput").focus();
      return false;
    }
    if (state.analyzing) return false;

    if (updateInput) $("urlInput").value = url;
    hideLinkError();
    $("previewCard").hidden = true;
    $("spotifyCard").hidden = true;
    state.info = null;
    setAnalyzing(true);
    showSkeleton(true);

    // Leva o olhar para o palco, sem assustar quem já está vendo
    const stage = $("stage");
    requestAnimationFrame(() => {
      const rect = stage.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.72 || rect.bottom < 80) {
        stage.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });

    let ok = false;
    try {
      const data = await api("/api/info", { url });
      if (data.type === "spotify") {
        renderSpotify(data);
      } else if (data.type === "video") {
        renderPreview(data);
      } else {
        throw new Error("Não reconhecemos esse link. Use um vídeo do YouTube ou uma faixa do Spotify.");
      }
      ok = true;
    } catch (err) {
      showSkeleton(false);
      showLinkError(err && err.message ? err.message : "Não foi possível analisar esse link.");
    } finally {
      showSkeleton(false);
      setAnalyzing(false);
      $$(".cand-pick.is-loading").forEach((b) => b.classList.remove("is-loading"));
    }
    return ok;
  }

  // ------------------------------------------------------------------
  // Prévia (YouTube)
  // ------------------------------------------------------------------
  function renderPreview(data) {
    state.info = data;
    state.mode = state.defaultMode;
    if (state.mode === "video") {
      const opts = videoOptions(data);
      if (!opts.some((o) => o.id === state.quality.video)) state.quality.video = opts[0].id;
    }

    $("spotifyCard").hidden = true;
    $("previewCard").hidden = false;
    $("previewCard").classList.remove("no-ratio");

    const img = $("pvThumb");
    img.onerror = function () {
      this.onerror = null;
      this.src = fallbackThumb(data.id);
    };
    img.src = data.thumbnail || fallbackThumb(data.id);
    img.alt = `Capa de ${data.title || "vídeo"}`;
    $("pvTitle").textContent = data.title || "Vídeo sem título";
    $("pvTitle").title = data.title || "";
    $("pvChannel").textContent = data.channel || "YouTube";
    $("pvChannel").title = data.channel || "";
    $("pvAvatar").textContent = (data.channel || "Y").trim().charAt(0).toUpperCase() || "Y";

    const views = fmtViews(data.viewCount);
    $("pvViews").textContent = views || "YouTube";
    $("pvDuration").innerHTML = `<svg class="ico"><use href="#i-clock"/></svg>${esc(fmtDuration(data.duration))}`;
    $("pvDuration").title = "Duração do vídeo";
    const hs = (data.heights || []).map(Number).filter((h) => Number.isFinite(h) && h > 0);
    $("pvResolution").textContent = hs.length ? `até ${Math.max(...hs)}p` : "MP4";
    $("pvSourceBadge").innerHTML = `<span class="src-dot yt"></span>${esc(data.source || "YouTube")}`;

    setMode(state.mode);
  }

  function setMode(mode) {
    state.mode = mode === "video" ? "video" : "audio";
    const isAudio = state.mode === "audio";
    const tabAudio = $("tabAudio");
    const tabVideo = $("tabVideo");
    tabAudio.classList.toggle("is-active", isAudio);
    tabVideo.classList.toggle("is-active", !isAudio);
    tabAudio.setAttribute("aria-selected", isAudio ? "true" : "false");
    tabVideo.setAttribute("aria-selected", isAudio ? "false" : "true");
    $("qualityPanel").setAttribute("aria-labelledby", isAudio ? "tabAudio" : "tabVideo");
    renderQuality();
    updateCta();
  }

  function currentQualityOptions() {
    if (state.mode === "audio") return AUDIO_OPTIONS;
    return videoOptions(state.info || {});
  }

  function renderQuality() {
    const opts = currentQualityOptions();
    let current = state.quality[state.mode];
    if (!opts.some((o) => o.id === current)) {
      current = opts[0].id;
      state.quality[state.mode] = current;
    }
    $("qualityTitle").textContent = state.mode === "audio" ? "Formato do áudio" : "Qualidade do vídeo";
    $("qualityHint").textContent =
      state.mode === "audio" ? "Mais qualidade = arquivo maior" : "Resoluções disponíveis para este vídeo";
    $("qualityGrid").innerHTML = opts
      .map((o) => {
        const active = o.id === current;
        const badge = o.rec ? "<em>Recomendado</em>" : o.tag ? `<em>${esc(o.tag)}</em>` : "";
        return (
          `<button type="button" class="q-pill${active ? " is-active" : ""}" role="radio" aria-checked="${active}" data-q="${esc(o.id)}" tabindex="${active ? "0" : "-1"}">` +
          `<span class="q-top"><strong>${esc(o.name)}</strong>${badge}</span><small>${esc(o.desc)}</small></button>`
        );
      })
      .join("");
  }

  function updateCta() {
    const text = $("downloadBtnText");
    if (!text) return;
    text.textContent = state.mode === "video" ? "Baixar vídeo" : "Baixar música";
  }

  function currentMeta() {
    const info = state.info;
    if (!info) return null;
    return {
      id: info.id,
      title: info.title,
      channel: info.channel,
      duration: Number(info.duration) || 0,
      thumbnail: fallbackThumb(info.id),
    };
  }

  // ------------------------------------------------------------------
  // Spotify (metadados + candidatos do YouTube)
  // ------------------------------------------------------------------
  function renderSpotify(data) {
    state.info = null;
    $("previewCard").hidden = true;
    const card = $("spotifyCard");
    card.hidden = false;

    const cover = $("spCover");
    cover.onerror = () => {
      cover.style.visibility = "hidden";
    };
    if (data.thumbnail) {
      cover.style.visibility = "visible";
      cover.src = data.thumbnail;
      cover.alt = `Capa de ${data.title || "faixa"}`;
    } else {
      cover.removeAttribute("src");
      cover.style.visibility = "hidden";
    }
    $("spTitle").textContent = data.title || "Faixa do Spotify";
    $("spArtist").textContent = data.artist ? `por ${data.artist}` : "Faixa individual do Spotify";
    $("spQuery").textContent = `“${data.query || data.title || ""}”`;
    $("spExternal").href = data.spotifyUrl || "https://open.spotify.com";

    const list = $("spCandidates");
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];
    if (!candidates.length) {
      $("spCandSub").textContent = "Não encontramos uma versão correspondente no YouTube";
      list.innerHTML =
        `<div class="cand-empty">` +
        `<p><strong>Sem resultados automáticos.</strong> ${esc(data.searchError || "Tente buscar pelo nome da música e escolha uma versão manualmente.")}</p>` +
        `<button class="btn btn-soft btn-sm" type="button" data-open-search><svg class="ico"><use href="#i-search"/></svg>Buscar pelo nome</button>` +
        `</div>`;
      return;
    }
    $("spCandSub").textContent = "Escolha a versão que combina com a faixa do Spotify";
    list.innerHTML = candidates
      .map((c) => {
        const url = c.url || `https://www.youtube.com/watch?v=${safeId(c.id)}`;
        const dur = Number(c.duration) || 0;
        return (
          `<div class="cand-row" role="listitem">` +
          `<div class="cand-thumb"><img src="${esc(c.thumbnail || fallbackThumb(c.id))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="${imgErrorAttr(c.id)}">${dur ? `<span class="badge badge-duration">${esc(fmtDuration(dur))}</span>` : ""}</div>` +
          `<div class="cand-text"><strong>${esc(c.title || "Vídeo sem título")}</strong><small>${esc(c.channel || "YouTube")}${dur ? ` · ${esc(fmtDuration(dur))}` : ""}</small></div>` +
          `<button class="cand-pick" type="button" data-url="${esc(url)}"><span>Usar este</span><svg class="ico"><use href="#i-arrow"/></svg></button>` +
          `</div>`
        );
      })
      .join("");
  }

  // ------------------------------------------------------------------
  // Downloads
  // ------------------------------------------------------------------
  function jobStateMeta(job) {
    switch (job.status) {
      case "queued":
        return { cls: "is-queued", icon: "i-clock" };
      case "downloading":
        return { cls: "is-downloading", icon: "i-download" };
      case "processing":
        return { cls: "is-processing", icon: "i-sparkles" };
      case "done":
        return { cls: "is-done", icon: "i-check" };
      case "error":
        return { cls: "is-error", icon: "i-alert" };
      default:
        return { cls: "", icon: "i-clock" };
    }
  }

  function jobCardHtml(job) {
    const id = esc(job.id);
    const meta = jobStateMeta(job);
    const thumb = thumbOf(job);
    const actionId = safeId(job.videoId);
    let actions = "";
    if (job.status === "done") {
      actions =
        `<div class="job-actions">` +
        `<button class="btn btn-primary btn-sm" type="button" data-job-play="${id}"><svg class="ico"><use href="#i-play"/></svg>Tocar</button>` +
        `<button class="btn btn-ghost btn-sm" type="button" data-action="reveal"><svg class="ico"><use href="#i-folder"/></svg>Abrir pasta</button>` +
        `</div>`;
    } else if (job.status === "error") {
      actions =
        `<div class="job-actions">` +
        `<button class="btn btn-soft btn-sm" type="button" data-job-retry="${id}"><svg class="ico"><use href="#i-download"/></svg>Tentar novamente</button>` +
        `<button class="btn btn-ghost btn-sm" type="button" data-job-dismiss="${id}">Dispensar</button>` +
        `</div>`;
    }
    return (
      `<article class="job-card glass" data-job="${id}" aria-label="${esc(job.title || "Download")}">` +
      `<div class="job-thumb"><img src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="${imgErrorAttr(actionId)}"><span class="badge">${esc(job.format || "")}</span></div>` +
      `<div class="job-body">` +
      `<div class="job-top"><h3 class="job-title" title="${esc(job.title || "")}">${esc(job.title || "Sem título")}</h3><span class="job-state ${meta.cls}" aria-hidden="true"><svg class="ico"><use href="#${meta.icon}"/></svg></span></div>` +
      `<div class="job-meta"><span class="tag">${esc(job.format || "ARQUIVO")}</span><span>${esc(job.qualityLabel || "")}</span></div>` +
      `<div class="job-progress"><div class="job-bar" role="progressbar" aria-label="Progresso do download" aria-valuemin="0" aria-valuemax="100"><span class="job-fill"></span></div><span class="job-pct">0%</span></div>` +
      `<p class="job-stage" aria-live="off"></p>` +
      actions +
      `</div></article>`
    );
  }

  function paintJob(job) {
    const card = $("jobsGrid").querySelector(`[data-job="${safeId(job.id)}"]`);
    if (!card) return;
    const fill = card.querySelector(".job-fill");
    const pct = card.querySelector(".job-pct");
    const stage = card.querySelector(".job-stage");
    const bar = card.querySelector(".job-bar");
    let fillClass = "";
    let pctText = "0%";
    let stageText = "";
    let errored = false;

    switch (job.status) {
      case "queued":
        fillClass = "is-indeterminate";
        pctText = "0%";
        stageText = "Na fila, começando em instantes...";
        break;
      case "downloading": {
        const p = Math.max(0, Math.min(99.9, Number(job.progress) || 0));
        fillClass = "";
        pctText = `${Math.round(p)}%`;
        const parts = [];
        if (job.total) parts.push(`${fmtBytes(job.downloaded)} de ${fmtBytes(job.total)}`);
        else if (job.downloaded) parts.push(`${fmtBytes(job.downloaded)} baixados`);
        if (job.speed) parts.push(`${fmtBytes(job.speed)}/s`);
        if (job.eta !== null && job.eta !== undefined) parts.push(`faltam ${fmtEta(job.eta)}`);
        stageText = parts.join(" · ") || "Baixando...";
        fill.style.width = `${p}%`;
        bar.setAttribute("aria-valuenow", String(Math.round(p)));
        break;
      }
      case "processing":
        fillClass = "is-processing";
        pctText = "99%";
        stageText = job.stage || "Preparando o arquivo...";
        bar.setAttribute("aria-valuenow", "99");
        break;
      case "done":
        fillClass = "is-done";
        pctText = "100%";
        stageText = `${job.qualityLabel || job.format || "Arquivo"} · ${fmtBytes(job.filesize)} · concluído`;
        bar.setAttribute("aria-valuenow", "100");
        break;
      case "error":
        fillClass = "is-error";
        pctText = "—";
        stageText = job.error || "Não foi possível concluir o download.";
        errored = true;
        bar.removeAttribute("aria-valuenow");
        break;
      default:
        stageText = job.stage || "";
    }
    bar.setAttribute("aria-valuetext", pctText);
    fill.className = `job-fill ${fillClass}`.trim();
    if (job.status !== "downloading") fill.style.width = "";
    pct.textContent = pctText;
    stage.textContent = stageText;
    stage.classList.toggle("is-error-text", errored);
    stage.title = stageText;
  }

  function renderJobs() {
    const visible = state.jobs.filter((j) => !state.hiddenJobs.has(j.id));
    const section = $("downloads");
    section.hidden = visible.length === 0;
    const grid = $("jobsGrid");
    if (!visible.length) {
      state.jobsSig = "";
      grid.innerHTML = "";
      return;
    }
    const sig = visible
      .map((j) => [j.id, j.status, j.stage || "", j.error || "", j.file || "", j.qualityLabel || "", j.format || ""].join("|"))
      .join("~");
    if (sig !== state.jobsSig) {
      state.jobsSig = sig;
      grid.innerHTML = visible.map(jobCardHtml).join("");
    }
    visible.forEach(paintJob);

    const clearBtn = $("clearJobs");
    const finished = visible.filter((j) => !isActiveJob(j)).length;
    clearBtn.hidden = finished === 0;
  }

  function updateStatus() {
    const pill = $("statusPill");
    const label = $("statusText");
    const active = state.jobs.filter(isActiveJob);
    const downloads = active.filter((j) => j.status === "queued" || j.status === "downloading").length;
    pill.classList.remove("is-busy", "is-error");
    if (state.connFails >= 2) {
      pill.classList.add("is-error");
      label.textContent = "Lume indisponível";
    } else if (active.length) {
      pill.classList.add("is-busy");
      if (downloads > 0) label.textContent = `Baixando ${downloads} ${downloads === 1 ? "arquivo" : "arquivos"}`;
      else label.textContent = "Preparando arquivo";
    } else {
      label.textContent = "Tudo pronto";
    }
    updateNavCounts();
  }

  function updateNavCounts() {
    const activeCount = state.jobs.filter(isActiveJob).length;
    const jobBadge = $("navJobCount");
    if (jobBadge) {
      jobBadge.textContent = String(activeCount);
      jobBadge.hidden = activeCount === 0;
    }
    const libBadge = $("navLibCount");
    if (libBadge) {
      libBadge.textContent = String(state.library.length);
      libBadge.hidden = state.library.length === 0;
    }
  }

  function onJobEvents(jobs) {
    const nextKnown = new Map();
    for (const job of jobs) {
      const prev = state.knownJobs.get(job.id);
      if (prev && prev !== job.status) {
        if (job.status === "done") {
          toast({
            type: "success",
            title: "Download concluído",
            message: `${job.title || "Arquivo"} · ${job.qualityLabel || job.format || ""}`.replace(/ · $/, ""),
            timeout: 5200,
          });
        } else if (job.status === "error") {
          toast({
            type: "error",
            title: "Não foi possível baixar",
            message: job.error || "Tente novamente em instantes.",
            timeout: 7000,
          });
        }
      }
      nextKnown.set(job.id, job.status);
    }
    state.knownJobs = nextKnown;
  }

  async function startDownload(payload, { btn = null, scrollToJobs = true } = {}) {
    if (btn) btn.disabled = true;
    try {
      const res = await api("/api/download", payload);
      const job = res.job;
      if (!job || !job.id) throw new Error("O servidor não confirmou o download. Tente novamente.");
      state.jobs = state.jobs.filter((j) => j.id !== job.id);
      state.jobs.unshift(job);
      state.knownJobs.set(job.id, job.status);
      state.hiddenJobs.delete(job.id);
      renderJobs();
      updateStatus();
      schedulePollSoon();
      toast({
        type: "success",
        title: "Download adicionado",
        message: `${job.title || ""} · ${job.qualityLabel || job.format || ""}`.replace(/ · $/, ""),
        timeout: 3600,
      });
      if (scrollToJobs) {
        const section = $("downloads");
        if (!section.hidden) {
          setTimeout(() => section.scrollIntoView({ behavior: "smooth", block: "start" }), 140);
        }
      }
      return job;
    } catch (err) {
      toast({
        type: "error",
        title: "Não foi possível iniciar o download",
        message: err && err.message ? err.message : "Tente novamente em instantes.",
        timeout: 6500,
      });
      return null;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------
  // Biblioteca
  // ------------------------------------------------------------------
  function libCardHtml(item) {
    const id = esc(item.id);
    const isAudio = item.mode === "audio";
    const typeLabel = isAudio ? "Música" : "Vídeo";
    const typeIcon = isAudio ? "i-music" : "i-video";
    const cover = item.thumb || fallbackThumb(item.videoId);
    const qLabel = item.qualityLabel || qualityLabelOf(item.mode, item.quality);
    const date = fmtDate(item.createdAt);
    const size = fmtBytes(item.filesize);
    return (
      `<article class="lib-card glass" role="button" tabindex="0" data-open-lib="${id}" aria-label="Abrir player: ${esc(item.title || "arquivo")}">` +
      `<div class="lib-cover${isAudio ? " is-audio" : ""}">` +
      `<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="${imgErrorAttr(item.videoId)}">` +
      `<span class="badge badge-source lib-badge"><svg class="ico"><use href="#${typeIcon}"/></svg>${typeLabel}</span>` +
      `<span class="lib-format">${esc(item.format || (isAudio ? "ÁUDIO" : "MP4"))}</span>` +
      `<span class="lib-duration"><svg class="ico"><use href="#i-clock"/></svg>${esc(fmtDuration(item.duration))}</span>` +
      `<span class="lib-play" aria-hidden="true"><svg class="ico"><use href="#i-play"/></svg></span>` +
      `<button class="lib-delete" type="button" data-delete-lib="${id}" aria-label="Excluir ${esc(item.title || "arquivo")} do disco" title="Excluir do disco"><svg class="ico"><use href="#i-trash"/></svg></button>` +
      `</div>` +
      `<div class="lib-body">` +
      `<h3 class="lib-title" title="${esc(item.title || "")}">${esc(item.title || "Sem título")}</h3>` +
      `<p class="lib-channel">${esc(item.channel || "YouTube")}</p>` +
      `<div class="lib-meta" title="${esc(qLabel)} · ${esc(date)} · ${esc(size)}"><span class="lib-quality"><strong>${esc(item.format || "")}</strong> · ${esc(qLabel)}</span><span>${esc(date)}${date ? " · " : ""}${esc(size)}</span></div>` +
      `</div></article>`
    );
  }

  function renderLibrary() {
    const all = state.library;
    const filtered = state.libFilter === "all" ? all : all.filter((item) => item.mode === state.libFilter);
    const grid = $("libGrid");
    const empty = $("libEmpty");
    $("libCount").textContent = String(all.length);
    const totalBytes = all.reduce((sum, i) => sum + (Number(i.filesize) || 0), 0);
    $("libSub").textContent = all.length
      ? `${all.length} ${all.length === 1 ? "item" : "itens"} · ${fmtBytes(totalBytes)} ocupados no disco. Use a lixeira no card para excluir o que não quiser guardar.`
      : "Tudo o que você baixou fica aqui, prontinho para ouvir ou assistir.";

    const sig = `${state.libFilter}|${filtered.map((i) => `${i.id}:${i.file}`).join(",")}`;
    if (sig !== state.libSig) {
      state.libSig = sig;
      grid.innerHTML = filtered.map(libCardHtml).join("");
    }
    grid.hidden = filtered.length === 0;
    empty.hidden = filtered.length > 0;

    if (filtered.length === 0) {
      const isFilter = all.length > 0;
      if (!isFilter) {
        $("emptyTitle").textContent = "Sua biblioteca está esperando a primeira faixa";
        $("emptyText").textContent =
          "Cole um link do YouTube ali em cima ou busque pelo nome. Quando o download terminar, ele aparece aqui com capa, formato e botão de tocar.";
      } else if (state.libFilter === "audio") {
        $("emptyTitle").textContent = "Nenhuma música por aqui ainda";
        $("emptyText").textContent =
          "Você já tem vídeos salvos, mas ainda nenhum áudio. Escolha a aba Música na prévia de um link e baixe em MP3, M4A ou WAV.";
      } else {
        $("emptyTitle").textContent = "Nenhum vídeo por aqui ainda";
        $("emptyText").textContent =
          "Você já tem músicas salvas, mas ainda nenhum vídeo. Escolha a aba Vídeo na prévia de um link e baixe em MP4.";
      }
      $("emptyCta").hidden = isFilter;
    }
  }

  // ------------------------------------------------------------------
  // Player (modal)
  // ------------------------------------------------------------------
  function stopMedia() {
    const dialog = $("playerDialog");
    const audio = $("playerAudio");
    const stage = $("playerStage");
    if (dialog) dialog.classList.remove("is-playing");
    if (audio) {
      try {
        audio.pause();
      } catch {}
      audio.removeAttribute("src");
      try {
        audio.load();
      } catch {}
    }
    const video = $("playerVideo");
    if (video) {
      try {
        video.pause();
      } catch {}
      video.removeAttribute("src");
      try {
        video.load();
      } catch {}
    }
    if (stage) {
      stage.hidden = true;
      stage.innerHTML = "";
    }
    state.playingItem = null;
  }

  function mediaFailed(item) {
    if (!item) return;
    toast({
      type: "error",
      title: "Não foi possível reproduzir o arquivo",
      message: "Confira se o arquivo ainda está na pasta de downloads e tente abri-lo novamente.",
      timeout: 6000,
    });
  }

  function openPlayer(item) {
    if (!item || !item.mediaUrl) return;
    const modal = $("playerModal");
    const dialog = $("playerDialog");
    const audio = $("playerAudio");
    const stage = $("playerStage");
    const art = $("playerArt");
    const wasOpen = !modal.hidden;
    if (!wasOpen) state.lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    stopMedia();
    state.playingItem = item;
    dialog.classList.remove("is-playing");

    $("playerTitle").textContent = item.title || "Sem título";
    $("playerChannel").textContent = item.channel || "YouTube";
    $("playerFormat").textContent = item.format || "—";
    $("playerSize").textContent = fmtBytes(item.filesize);
    $("playerNote").textContent =
      item.mode === "video" ? "Vídeo em MP4 salvo no seu computador" : "Áudio salvo no seu computador";

    const cover = $("playerCover");
    cover.onerror = () => {
      if (item.videoId) {
        cover.onerror = null;
        cover.src = fallbackThumb(item.videoId);
      }
    };
    cover.src = thumbOf(item);
    cover.alt = "";

    modal.hidden = false;
    document.body.classList.add("is-locked");
    closeSide();
    $("playerControls").hidden = item.mode === "video";

    if (item.mode === "video") {
      art.hidden = true;
      stage.hidden = false;
      stage.innerHTML = `<video id="playerVideo" controls playsinline preload="metadata"></video>`;
      const video = $("playerVideo");
      video.src = item.mediaUrl;
      video.addEventListener("play", () => dialog.classList.add("is-playing"));
      video.addEventListener("pause", () => dialog.classList.remove("is-playing"));
      video.addEventListener("ended", () => dialog.classList.remove("is-playing"));
      video.addEventListener("error", () => {
        if (state.playingItem === item) mediaFailed(item);
      });
      const attempt = video.play();
      if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
    } else {
      art.hidden = false;
      audio.src = item.mediaUrl;
      try {
        audio.load();
      } catch {}
      const attempt = audio.play();
      if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
    }

    const focusTarget = dialog.querySelector(".player-top .icon-btn");
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  function closePlayer() {
    const modal = $("playerModal");
    if (!modal || modal.hidden) return;
    stopMedia();
    modal.hidden = true;
    const app = $("app");
    if (!app.classList.contains("side-open")) document.body.classList.remove("is-locked");
    if (state.lastFocus && state.lastFocus.isConnected) {
      try {
        state.lastFocus.focus({ preventScroll: true });
      } catch {}
    }
    state.lastFocus = null;
  }

  // ------------------------------------------------------------------
  // Busca por nome
  // ------------------------------------------------------------------
  function renderSearchResults(results) {
    const wrap = $("searchResults");
    if (!results.length) {
      wrap.innerHTML = `<p class="result-empty">Nada encontrado. Tente outras palavras.</p>`;
      return;
    }
    wrap.innerHTML = results
      .map((r) => {
        const dur = Number(r.duration) || 0;
        return (
          `<button class="result-row" type="button" data-url="${esc(r.url)}">` +
          `<span class="result-thumb"><img src="${esc(r.thumbnail || fallbackThumb(r.id))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="${imgErrorAttr(r.id)}">${dur ? `<span class="badge badge-duration">${esc(fmtDuration(dur))}</span>` : ""}</span>` +
          `<span class="result-text"><strong>${esc(r.title || "Vídeo sem título")}</strong><small>${esc(r.channel || "YouTube")}${dur ? ` · ${esc(fmtDuration(dur))}` : ""}</small></span>` +
          `<span class="result-go" aria-hidden="true"><svg class="ico"><use href="#i-arrow"/></svg></span>` +
          `</button>`
        );
      })
      .join("");
  }

  function searchSkeleton() {
    const wrap = $("searchResults");
    wrap.innerHTML = [0, 1, 2]
      .map(
        () =>
          `<div class="result-row" aria-hidden="true"><span class="result-thumb sk"></span><span class="result-text"><span class="sk sk-line w80"></span><span class="sk sk-line w45"></span></span></div>`
      )
      .join("");
  }

  async function runSearch(rawQuery) {
    const query = String(rawQuery || "").trim();
    if (!query) {
      toast({ type: "info", title: "Digite algo para buscar", message: "Pode ser o nome da música, do artista ou do vídeo." });
      $("searchInput").focus();
      return;
    }
    const btn = $("searchBtn");
    btn.classList.add("is-loading");
    btn.disabled = true;
    searchSkeleton();
    try {
      const data = await api("/api/search", { query });
      renderSearchResults(Array.isArray(data.results) ? data.results : []);
    } catch (err) {
      $("searchResults").innerHTML = `<p class="result-empty">${esc(err && err.message ? err.message : "A busca não funcionou. Tente de novo.")}</p>`;
      toast({ type: "error", title: "A busca não funcionou", message: err && err.message ? err.message : "Tente novamente.", timeout: 6000 });
    } finally {
      btn.classList.remove("is-loading");
      btn.disabled = false;
    }
  }

  function openSearchPanel() {
    const panel = $("searchPanel");
    panel.hidden = false;
    $("toggleSearch").setAttribute("aria-expanded", "true");
    setTimeout(() => $("searchInput").focus({ preventScroll: true }), 60);
  }

  // ------------------------------------------------------------------
  // Estado vindo do servidor
  // ------------------------------------------------------------------
  function applyState(data) {
    state.connFails = 0;
    if (data.downloadDir) state.downloadDir = data.downloadDir;
    const sideFolder = $("sideFolder");
    if (sideFolder) sideFolder.textContent = state.downloadDir;
    const pvFolder = $("pvFolder");
    if (pvFolder) pvFolder.textContent = state.downloadDir;
    if (data.ytdlp) $("footYtdlp").textContent = data.ytdlp;

    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    state.jobs = jobs;
    onJobEvents(jobs);
    state.library = Array.isArray(data.library) ? data.library : [];
    renderJobs();
    renderLibrary();
    updateStatus();
  }

  async function pollOnce() {
    if (state.polling) return;
    state.polling = true;
    try {
      const data = await getState();
      applyState(data);
    } catch {
      state.connFails += 1;
      updateStatus();
    } finally {
      state.polling = false;
    }
  }

  function schedulePollSoon() {
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(pollLoop, 300);
  }

  async function pollLoop() {
    clearTimeout(state.pollTimer);
    await pollOnce();
    const active = state.jobs.some(isActiveJob);
    let delay = active ? 800 : 7000;
    if (state.connFails > 0) delay = Math.min(3000 * state.connFails, 8000);
    state.pollTimer = setTimeout(pollLoop, delay);
  }

  async function refreshVisual() {
    try {
      applyState(await getState());
    } catch {}
  }

  // ------------------------------------------------------------------
  // Ações de pasta
  // ------------------------------------------------------------------
  async function revealFolder() {
    try {
      await api("/api/reveal", {});
      toast({ type: "info", title: "Pasta de downloads aberta", message: state.downloadDir, timeout: 2800 });
    } catch (err) {
      toast({
        type: "error",
        title: "Não foi possível abrir a pasta",
        message: (err && err.message) || `Abra manualmente: ${state.downloadDir}`,
        timeout: 6000,
      });
    }
  }

  // ------------------------------------------------------------------
  // Eventos
  // ------------------------------------------------------------------
  function bindEvents() {
    // Navegação (sidebar + marca)
    $$("[data-nav]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        handleNav(el.dataset.nav);
      });
    });

    // Sidebar móvel
    $("menuBtn").addEventListener("click", openSide);
    $("sideClose").addEventListener("click", closeSide);
    $("scrim").addEventListener("click", closeSide);

    // Formulário de link
    $("urlForm").addEventListener("submit", (e) => {
      e.preventDefault();
      analyze($("urlInput").value);
    });
    $("urlInput").addEventListener("input", hideLinkError);

    $("pasteBtn").addEventListener("click", async () => {
      const btn = $("pasteBtn");
      const input = $("urlInput");
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
        input.focus();
        toast({ type: "info", title: "Cole com o teclado", message: "Use Ctrl+V (ou Cmd+V) para colar o link no campo." });
        return;
      }
      try {
        const text = (await navigator.clipboard.readText() || "").trim();
        if (!text) {
          toast({ type: "info", title: "A área de transferência está vazia", message: "Copie o link do vídeo ou da música primeiro." });
          input.focus();
          return;
        }
        input.value = text;
        hideLinkError();
        input.focus();
        btn.classList.add("is-copied");
        setTimeout(() => btn.classList.remove("is-copied"), 1100);
      } catch {
        input.focus();
        toast({ type: "info", title: "Não consegui ler a área de transferência", message: "Use Ctrl+V (ou Cmd+V) para colar o link no campo." });
      }
    });

    // Erro do link
    $("linkErrorClose").addEventListener("click", hideLinkError);

    // Busca
    $("toggleSearch").addEventListener("click", () => {
      const panel = $("searchPanel");
      const open = panel.hidden;
      panel.hidden = !open;
      $("toggleSearch").setAttribute("aria-expanded", open ? "true" : "false");
      if (open) setTimeout(() => $("searchInput").focus({ preventScroll: true }), 60);
    });
    $("searchForm").addEventListener("submit", (e) => {
      e.preventDefault();
      runSearch($("searchInput").value);
    });
    $("searchResults").addEventListener("click", (e) => {
      const row = e.target.closest(".result-row[data-url]");
      if (!row) return;
      $("searchPanel").hidden = true;
      $("toggleSearch").setAttribute("aria-expanded", "false");
      analyze(row.dataset.url, { updateInput: true });
    });

    // Prévia: abas de modo e qualidade
    $("tabAudio").addEventListener("click", () => state.info && setMode("audio"));
    $("tabVideo").addEventListener("click", () => state.info && setMode("video"));
    $("qualityGrid").addEventListener("click", (e) => {
      const pill = e.target.closest(".q-pill[data-q]");
      if (!pill || !state.info) return;
      state.quality[state.mode] = pill.dataset.q;
      renderQuality();
      const active = $("qualityGrid").querySelector(".q-pill.is-active");
      if (active) active.focus({ preventScroll: true });
    });
    $("qualityGrid").addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      const pills = $$(".q-pill", $("qualityGrid"));
      const idx = pills.indexOf(document.activeElement);
      if (idx < 0) return;
      e.preventDefault();
      const dir = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
      pills[(idx + dir + pills.length) % pills.length].focus();
    });

    // Prévia: baixar e limpar
    $("downloadBtn").addEventListener("click", () => {
      const meta = currentMeta();
      if (!meta) return;
      startDownload(
        { mode: state.mode, quality: state.quality[state.mode], meta },
        { btn: $("downloadBtn") }
      );
    });
    $("discardBtn").addEventListener("click", () => {
      clearStage();
      $("urlInput").value = "";
      $("urlInput").focus();
    });

    // Spotify
    $("spotifyCard").addEventListener("click", (e) => {
      const pick = e.target.closest(".cand-pick[data-url]");
      if (pick) {
        if (state.analyzing) return;
        $$(".cand-pick.is-loading").forEach((b) => b.classList.remove("is-loading"));
        pick.classList.add("is-loading");
        analyze(pick.dataset.url, { updateInput: true });
        return;
      }
      if (e.target.closest("[data-open-search]")) openSearchPanel();
    });
    $("spRetry").addEventListener("click", () => {
      const url = ($("spExternal").getAttribute("href") || "").trim();
      if (url) analyze(url);
    });
    $("spClear").addEventListener("click", () => {
      clearStage();
      $("urlInput").value = "";
      $("urlInput").focus();
    });

    // Downloads
    $("jobsGrid").addEventListener("click", (e) => {
      const playBtn = e.target.closest("[data-job-play]");
      if (playBtn) {
        const jobId = playBtn.dataset.jobPlay;
        const job = state.jobs.find((j) => j.id === jobId);
        const item =
          state.library.find((l) => l.jobId === jobId) ||
          (job && job.libraryId ? state.library.find((l) => l.id === job.libraryId) : null);
        if (item) openPlayer(item);
        else toast({ type: "error", title: "Arquivo não encontrado na biblioteca", message: "Ele pode ter sido movido ou apagado da pasta de downloads." });
        return;
      }
      const retryBtn = e.target.closest("[data-job-retry]");
      if (retryBtn) {
        const job = state.jobs.find((j) => j.id === retryBtn.dataset.jobRetry);
        if (!job) return;
        state.hiddenJobs.add(job.id);
        renderJobs();
        updateStatus();
        startDownload(
          {
            mode: job.mode,
            quality: job.quality,
            meta: {
              id: job.videoId,
              title: job.title,
              channel: job.channel,
              duration: job.duration,
              thumbnail: job.thumb || fallbackThumb(job.videoId),
            },
          },
          { scrollToJobs: false }
        );
        return;
      }
      const dismissBtn = e.target.closest("[data-job-dismiss]");
      if (dismissBtn) {
        state.hiddenJobs.add(dismissBtn.dataset.jobDismiss);
        renderJobs();
        updateStatus();
      }
    });
    $("clearJobs").addEventListener("click", () => {
      state.jobs.filter((j) => !isActiveJob(j)).forEach((j) => state.hiddenJobs.add(j.id));
      renderJobs();
      updateStatus();
    });

    // Biblioteca
    $("libGrid").addEventListener("click", async (e) => {
      const delBtn = e.target.closest("[data-delete-lib]");
      if (delBtn) {
        e.stopPropagation();
        const item = state.library.find((l) => l.id === delBtn.dataset.deleteLib);
        if (!item) return;
        const ok = window.confirm(
          `Excluir "${item.title || "este arquivo"}" do disco?\n\nIsso apaga o arquivo (${fmtBytes(item.filesize)}) e tira o item da biblioteca. Não dá para desfazer.`
        );
        if (!ok) return;
        delBtn.disabled = true;
        try {
          const res = await api("/api/delete", { id: item.id });
          if (state.playingItem && state.playingItem.id === item.id) closePlayer();
          toast({
            type: "success",
            title: "Arquivo excluído",
            message: `${item.title || "Item"} removido · ${fmtBytes(res.freed || item.filesize)} liberados no disco.`,
          });
          await pollOnce();
        } catch (err) {
          delBtn.disabled = false;
          toast({ type: "error", title: "Não foi possível excluir", message: err.message, timeout: 6000 });
        }
        return;
      }
      const card = e.target.closest("[data-open-lib]");
      if (!card) return;
      const item = state.library.find((l) => l.id === card.dataset.openLib);
      if (item) openPlayer(item);
    });
    $("libGrid").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const card = e.target.closest("[data-open-lib]");
      if (!card) return;
      e.preventDefault();
      const item = state.library.find((l) => l.id === card.dataset.openLib);
      if (item) openPlayer(item);
    });
    $$(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => setLibFilter(chip.dataset.filter));
    });
    $("emptyCta").addEventListener("click", () => {
      const input = $("urlInput");
      handleNav(state.view === "videos" ? "videos" : state.view === "musica" ? "musica" : "inicio");
      setTimeout(() => {
        input.scrollIntoView({ behavior: "smooth", block: "center" });
        input.focus({ preventScroll: true });
      }, 80);
    });

    // Ações globais: abrir pasta
    document.addEventListener("click", (e) => {
      const reveal = e.target.closest('[data-action="reveal"]');
      if (reveal) {
        e.preventDefault();
        revealFolder();
      }
    });

    // Player modal
    $$("[data-close-player]").forEach((el) => el.addEventListener("click", closePlayer));
    $("playerAudio").addEventListener("play", () => $("playerDialog").classList.add("is-playing"));
    $("playerAudio").addEventListener("pause", () => $("playerDialog").classList.remove("is-playing"));
    $("playerAudio").addEventListener("ended", () => $("playerDialog").classList.remove("is-playing"));
    $("playerAudio").addEventListener("error", () => {
      const audio = $("playerAudio");
      if (state.playingItem && $("playerModal").hidden === false && audio.getAttribute("src")) {
        mediaFailed(state.playingItem);
      }
    });

    // Teclado global
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("playerModal").hidden) {
          closePlayer();
          return;
        }
        if ($("app").classList.contains("side-open")) closeSide();
      }
    });

    // Ao voltar para a aba, sincroniza
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        pollOnce();
        schedulePollSoon();
      }
    });

    // Se o servidor cair, tenta de novo com mais calma
    window.addEventListener("online", () => pollOnce());
  }

  // ------------------------------------------------------------------
  // Inicialização
  // ------------------------------------------------------------------
  async function init() {
    bindEvents();
    applyNavActive("inicio");
    applyFilterChips();
    updateCta();
    try {
      applyState(await getState());
    } catch {
      state.connFails = 2;
      updateStatus();
      toast({
        type: "error",
        title: "Não foi possível conectar ao Lume",
        message: "Verifique se o programa ainda está aberto e recarregue a página.",
        timeout: 8000,
      });
    }
    pollLoop();
    // Foco inicial no campo de link em telas grandes (sem atrapalhar o toque no celular)
    if (window.matchMedia("(min-width: 900px)").matches) {
      setTimeout(() => {
        const input = $("urlInput");
        if (input && !input.value && document.activeElement === document.body) input.focus({ preventScroll: true });
      }, 250);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
