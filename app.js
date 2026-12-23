/* ============================================================
   Transmissão de Tela — WebRTC via PeerJS (sem servidor próprio)

   UM LINK SÓ para todos:
   - Quem abre o link entra como RECEPTOR da sala e fica aguardando.
   - Qualquer um pode clicar em "Transmitir minha tela" e vira o
     TRANSMISSOR da sala; todos os outros passam a ver a tela dele.
   - Ao parar a transmissão, volta a ser receptor.
   - "?id=nome" no link escolhe outra sala.

   RESTRIÇÃO POR GPS (config.js → GPS):
   - O transmissor guarda a área permitida.
   - Cada receptor envia a posição do GPS a cada poucos segundos.
   - O transmissor só manda o vídeo enquanto o receptor estiver
     dentro da área; saiu, perdeu o sinal ou parou de enviar → corta.
   ============================================================ */

/* ------------------------------------------------------------
   SEGURANÇA — resumo dos controles implementados aqui:
   1. Via única: o transmissor NUNCA atende chamadas de mídia.
      Toda chamada recebida é fechada na hora. O receptor responde
      sem faixa de áudio ou vídeo, então nada sai do celular.
   2. O receptor nunca pede câmera ou microfone (sem getUserMedia).
   3. Mensagens do canal de dados: só dois tipos são aceitos, com
      tipo, tamanho e faixa de valores conferidos, e com limite de
      mensagens por minuto.
   4. Nada vindo da rede vira HTML ou código: todo texto recebido
      entra na tela como texto puro (textContent), nunca innerHTML.
   5. Aprovação manual de cada aparelho, limite de receptores e
      encerramento automático por tempo.
   ------------------------------------------------------------ */

const RETRY_MS = 4000;          // intervalo entre tentativas
const VIDEO_WAIT_MS = 25000;    // tempo máx. esperando o vídeo (iOS/4G demora mais)
const GPS_GESTO_MS = 8000;      // sem posição nesse tempo: pede toque na tela (iOS)
const MAX_TENTATIVAS_VIDEO = 3; // recomeços do vídeo antes de refazer a conexão
const TX_MAX_TENTATIVAS_ID = 6; // ~24 s tentando abrir a sala se o nome estiver ocupado

const PEER_CONFIG = {
  debug: 1,
  config: {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:global.stun.twilio.com:3478" },
    ],
  },
};

const FATAL_ERRORS = [
  "network", "server-error", "socket-error", "socket-closed",
  "ssl-unavailable", "unavailable-id",
];

const $ = (sel) => document.querySelector(sel);

/* ------------------------------------------------------------
   Plataforma — o Safari do iPhone tem duas diferenças que afetam
   este app: costuma precisar de um toque na tela para liberar a
   localização, e perde candidatos de rede se o vídeo demora.
   ------------------------------------------------------------ */
const EH_IOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// navegador embutido de outro app (WhatsApp, Teams, Gmail): no iPhone
// costuma bloquear localização e vídeo
const EH_APP_EMBUTIDO =
  /FBAN|FBAV|Instagram|Line|MicroMessenger|WhatsApp|Teams|GSA/i.test(navigator.userAgent) ||
  (EH_IOS && !/Safari/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent));
const ehNumero = (v) => typeof v === "number" && isFinite(v);
const textoCurto = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const statusBadge = $("#status-badge");

let salaAtual = "";

/* ---- código fixo deste aparelho (para liberar sem GPS) ---- */
const MEU_CODIGO = (() => {
  try {
    let c = localStorage.getItem("codigo-aparelho");
    if (!c) {
      const letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I
      c = Array.from({ length: 6 }, () => letras[Math.floor(Math.random() * letras.length)]).join("");
      localStorage.setItem("codigo-aparelho", c);
    }
    return c;
  } catch (e) {
    return "SEM-ID";
  }
})();

/* ------------------------- diagnóstico ------------------------- */
const DIAG = {
  navegador: EH_IOS ? "iPhone/iPad" : /Android/.test(navigator.userAgent) ? "Android" : "PC",
  appEmbutido: EH_APP_EMBUTIDO ? "SIM (abra no navegador)" : "não",
  https: window.isSecureContext ? "sim" : "NÃO",
  webrtc: typeof RTCPeerConnection === "function" ? "sim" : "NÃO",
  gpsSuporte: "geolocation" in navigator ? "sim" : "NÃO",
  codigo: MEU_CODIGO,
  etapa: "iniciando",
  sala: "",
  meuId: "",
  canal: "—",
  gpsPermissao: "não pedida",
  gpsPrecisao: "—",
  gpsEnvios: 0,
  video: "—",
  ultimoErro: "—",
};

function diag(campo, valor) {
  DIAG[campo] = valor;
  pintarDiag();
}

const RUIM = /^(NÃO|SIM \(|negada|erro |bloqueado|indisponível|sem suporte|sala fora|sinalização:|vídeo não)/;

function pintarDiag() {
  const lista = $("#diag-lista");
  if (!lista || !$("#diag-box").open) return;
  const rotulos = {
    navegador: "Aparelho", appEmbutido: "App embutido", https: "HTTPS", webrtc: "WebRTC",
    gpsSuporte: "Suporte a GPS", codigo: "Código do aparelho", etapa: "Etapa", sala: "Sala", meuId: "Meu ID",
    canal: "Canal de dados", gpsPermissao: "Permissão GPS", gpsPrecisao: "Precisão GPS",
    gpsEnvios: "Posições enviadas", video: "Vídeo", ultimoErro: "Último erro",
  };
  lista.textContent = "";
  Object.keys(rotulos).forEach((k) => {
    const dt = document.createElement("dt");
    dt.textContent = rotulos[k];
    const dd = document.createElement("dd");
    dd.textContent = String(DIAG[k]);
    const v = String(DIAG[k]);
    if (RUIM.test(v)) dd.className = "ruim";
    else if (v === "recebendo" || v === "aberto" || v === "concedida" || v === "ao vivo") dd.className = "bom";
    lista.appendChild(dt);
    lista.appendChild(dd);
  });
}

function textoDiag() {
  return Object.keys(DIAG).map((k) => k + ": " + DIAG[k]).join("\n") +
    "\nua: " + navigator.userAgent;
}

function setStatus(text, kind) {
  statusBadge.textContent = text;
  statusBadge.className = "badge badge-" + (kind || "off");
}

function baseUrl() {
  return window.location.origin + window.location.pathname;
}

function linkDaSala(sala) {
  return sala === SALA_PADRAO
    ? baseUrl()
    : baseUrl() + "?id=" + encodeURIComponent(sala);
}

let telaAtual = "rx";
let telaAntesDaConfig = "rx";

function mostrarTela(nome) {
  if (nome !== "cfg" && nome !== "hist") telaAtual = nome;
  $("#screen-rx").classList.toggle("hidden", nome !== "rx");
  $("#screen-tx").classList.toggle("hidden", nome !== "tx");
  $("#screen-cfg").classList.toggle("hidden", nome !== "cfg");
  $("#screen-hist").classList.toggle("hidden", nome !== "hist");
}

/* ============================================================
   CONFIGURAÇÕES — guardadas no navegador deste PC.
   Os valores do config.js são o ponto de partida.
   ============================================================ */

const PADRAO = {
  maxReceptores: SEG.MAX_RECEPTORES,
  exigirAprovacao: SEG.EXIGIR_APROVACAO,
  encerrarMin: SEG.TEMPO_CELULAR_MIN,
  exigirArea: GPS.ATIVO,
  precisaoMax: GPS.PRECISAO_MAX_M,
  timeoutSeg: Math.round(GPS.TIMEOUT_MS / 1000),
  fps: VIDEO.FPS,
  altura: VIDEO.ALTURA,
  mbps: VIDEO.MBPS,
};

function limitar(valor, min, max, padrao) {
  const n = Number(valor);
  if (valor === "" || valor == null || !isFinite(n)) return padrao;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// igual ao limitar(), mas aceita uma casa decimal (ex: 1.5 Mbps)
function limitarDecimal(valor, min, max, padrao) {
  const n = Number(valor);
  if (valor === "" || valor == null || !isFinite(n)) return padrao;
  return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
}

function lerConfigSalva() {
  try {
    const salvo = JSON.parse(localStorage.getItem("config-tx") || "{}");
    return salvo && typeof salvo === "object" ? salvo : {};
  } catch (e) {
    return {};
  }
}

function configAtual() {
  const s = lerConfigSalva();
  return {
    maxReceptores: limitar(s.maxReceptores, 1, 50, PADRAO.maxReceptores),
    exigirAprovacao: typeof s.exigirAprovacao === "boolean" ? s.exigirAprovacao : PADRAO.exigirAprovacao,
    encerrarMin: limitar(s.encerrarMin, 0, 1440, PADRAO.encerrarMin),
    exigirArea: typeof s.exigirArea === "boolean" ? s.exigirArea : PADRAO.exigirArea,
    precisaoMax: limitar(s.precisaoMax, 10, 2000, PADRAO.precisaoMax),
    timeoutSeg: limitar(s.timeoutSeg, 5, 600, PADRAO.timeoutSeg),
    fps: limitar(s.fps, 1, 30, PADRAO.fps),
    altura: limitar(s.altura, 0, 4320, PADRAO.altura),
    mbps: limitarDecimal(s.mbps, 0.2, 20, PADRAO.mbps),
  };
}

// joga os valores escolhidos dentro de SEG/GPS, que o resto do app lê
function aplicarConfig(cfg) {
  SEG.MAX_RECEPTORES = cfg.maxReceptores;
  SEG.EXIGIR_APROVACAO = cfg.exigirAprovacao;
  SEG.TEMPO_CELULAR_MIN = cfg.encerrarMin;
  GPS.ATIVO = cfg.exigirArea;
  GPS.PRECISAO_MAX_M = cfg.precisaoMax;
  GPS.TIMEOUT_MS = cfg.timeoutSeg * 1000;
  VIDEO.FPS = cfg.fps;
  VIDEO.ALTURA = cfg.altura;
  VIDEO.MBPS = cfg.mbps;
}

function salvarConfig(cfg) {
  const mudouAcesso = SEG.EXIGIR_APROVACAO !== cfg.exigirAprovacao ||
    GPS.ATIVO !== cfg.exigirArea || GPS.PRECISAO_MAX_M !== cfg.precisaoMax;

  try { localStorage.setItem("config-tx", JSON.stringify(cfg)); } catch (e) {}
  aplicarConfig(cfg);

  if (mudouAcesso) reavaliarTodos();
  mostrarInfoArea();
  avisarAreaNaConfig();
  atualizarListaReceptores();
  aplicarVideo();
}

// aplica as regras nos aparelhos já conectados, sem derrubar ninguém
function reavaliarTodos() {
  txViewers.forEach((entry) => {
    if (!SEG.EXIGIR_APROVACAO) entry.aprovado = true;
    entry.gpsPedido = false;
    avaliarReceptor(entry);
  });
}

// o tempo de GPS só corta alguém se houver área marcada
function avisarAreaNaConfig() {
  const semArea = areaDoTransmissor().pontos.length < 3;
  const el = $("#cfg-area-aviso");
  el.textContent = !GPS.ATIVO
    ? "Desligado: o GPS não é usado e o tempo abaixo não corta ninguém."
    : semArea
      ? "Nenhuma área marcada neste PC. Enquanto não marcar no mapa, o GPS não é usado e o tempo abaixo não corta ninguém."
      : "";
  el.classList.toggle("hidden", !el.textContent);
}

function lerFormVideo() {
  return {
    fps: limitar($("#cfg-fps").value, 1, 30, PADRAO.fps),
    altura: limitar($("#cfg-altura").value, 0, 4320, PADRAO.altura),
    mbps: limitarDecimal($("#cfg-mbps").value, 0.2, 20, PADRAO.mbps),
  };
}

function preencherFormVideo(cfg) {
  const sel = $("#cfg-altura");
  // altura fora da lista (escrita à mão no config.js) vira uma opção
  if (![...sel.options].some((o) => Number(o.value) === cfg.altura)) {
    sel.add(new Option(cfg.altura + "p", String(cfg.altura)));
  }
  sel.value = String(cfg.altura);
  $("#cfg-fps").value = cfg.fps;
  $("#cfg-mbps").value = cfg.mbps;
  pintarPrevisao();
}

function pintarPrevisao() {
  const v = lerFormVideo();
  const n = limitar($("#cfg-max").value, 1, 50, PADRAO.maxReceptores);
  $("#cfg-previsao").textContent =
    "No pior caso, " + n + (n === 1 ? " celular usa" : " celulares usam") + " até " +
    fmtNumero(n * v.mbps) + " Mbps de upload deste PC.";
}

function fmtNumero(n) {
  return n.toLocaleString("pt-BR", { maximumFractionDigits: n < 10 ? 1 : 0 });
}

function preencherFormConfig() {
  const cfg = configAtual();
  $("#cfg-max").value = cfg.maxReceptores;
  $("#cfg-aprovacao").checked = cfg.exigirAprovacao;
  $("#cfg-encerrar").value = cfg.encerrarMin;
  $("#cfg-area").checked = cfg.exigirArea;
  $("#cfg-precisao").value = cfg.precisaoMax;
  $("#cfg-timeout").value = cfg.timeoutSeg;
  preencherFormVideo(cfg);
  avisarAreaNaConfig();
  pintarLivres();
}

function lerFormConfig() {
  return Object.assign(lerFormVideo(), {
    maxReceptores: limitar($("#cfg-max").value, 1, 50, PADRAO.maxReceptores),
    exigirAprovacao: $("#cfg-aprovacao").checked,
    encerrarMin: limitar($("#cfg-encerrar").value, 0, 1440, PADRAO.encerrarMin),
    exigirArea: $("#cfg-area").checked,
    precisaoMax: limitar($("#cfg-precisao").value, 10, 2000, PADRAO.precisaoMax),
    timeoutSeg: limitar($("#cfg-timeout").value, 5, 600, PADRAO.timeoutSeg),
  });
}

function avisoConfig(texto) {
  const el = $("#cfg-aviso");
  el.textContent = texto;
  setTimeout(() => { if (el.textContent === texto) el.textContent = ""; }, 3000);
}

function abrirConfig() {
  telaAntesDaConfig = telaAtual;
  txLivres = carregarLivres();
  preencherFormConfig();
  mostrarTela("cfg");
}

/* ============================================================
   GEOMETRIA (área permitida)
   ============================================================ */

// área usada pelo transmissor: a salva neste navegador (area.html) ou a do config.js
function areaDoTransmissor() {
  try {
    const salva = JSON.parse(localStorage.getItem("area-permitida") || "null");
    if (Array.isArray(salva) && salva.length >= 3) return { pontos: salva, origem: "salva neste navegador" };
  } catch (e) {}
  if (Array.isArray(GPS.AREA) && GPS.AREA.length >= 3) return { pontos: GPS.AREA, origem: "config.js" };
  return { pontos: [], origem: "" };
}

// ponto dentro do polígono (ray casting) — [lat, lng]
function dentroDoPoligono(lat, lng, poligono) {
  let dentro = false;
  for (let i = 0, j = poligono.length - 1; i < poligono.length; j = i++) {
    const [yi, xi] = poligono[i];
    const [yj, xj] = poligono[j];
    const cruza = (yi > lat) !== (yj > lat) &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (cruza) dentro = !dentro;
  }
  return dentro;
}

// distância aproximada (m) do ponto até a borda do polígono
function distanciaAteBorda(lat, lng, poligono) {
  const R = 6371000;
  const kx = Math.cos((lat * Math.PI) / 180) * (Math.PI / 180) * R;
  const ky = (Math.PI / 180) * R;
  let min = Infinity;
  for (let i = 0, j = poligono.length - 1; i < poligono.length; j = i++) {
    const ax = (poligono[j][1] - lng) * kx, ay = (poligono[j][0] - lat) * ky;
    const bx = (poligono[i][1] - lng) * kx, by = (poligono[i][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    min = Math.min(min, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return min;
}

/* ============================================================
   RECEPTOR
   ============================================================ */

let rxAtivo = false;
let rxPeer = null;
let rxConn = null;
let rxCall = null;
let rxRetryTimer = null;
let rxVideoTimer = null;
let rxAoVivo = false;
let rxBloqueado = false;
let rxGpsWatch = null;
let rxGpsTimer = null;
let rxGpsGesto = null;
let rxGpsIntervalo = 5000;
let rxUltimaPos = null;
let rxPosEm = 0; // quando a última posição chegou
let rxTentativasVideo = 0;

function logRx(msg) {
  $("#rx-log").textContent = msg;
}

// pode transmitir só quem é PC com captura de tela (celular não suporta)
const PODE_TRANSMITIR =
  !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) &&
  !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

// tipo: "load" (carregando) | "wait" (aguardando) | "gps" | "block" (bloqueado)
function setRxOverlay(text, mostrarBotaoTx, tipo) {
  $("#btn-overlay-voltar").classList.add("hidden");
  const overlay = $("#rx-overlay");
  if (!text) {
    overlay.classList.add("hidden");
    return;
  }
  const [titulo, ...resto] = text.split("\n");
  $("#rx-overlay-titulo").textContent = titulo;
  $("#rx-overlay-text").textContent = resto.join("\n").trim();
  overlay.dataset.tipo = tipo || "load";
  $("#btn-overlay-tx").classList.toggle("hidden", !(mostrarBotaoTx && PODE_TRANSMITIR));
  overlay.classList.remove("hidden");
}

function atualizarChipSala() {
  $("#sala-chip-nome").textContent = salaAtual === SALA_PADRAO ? "principal" : salaAtual;
}

function iniciarReceptor() {
  mostrarTela("rx");
  $("#rx-sala-input").value = salaAtual;
  atualizarChipSala();
  rxAtivo = true;
  rxAoVivo = false;
  rxBloqueado = false;
  criarRxPeer();
}

function fecharConexaoRx() {
  clearTimeout(rxVideoTimer);
  pararGpsRx();
  rxBloqueado = false;
  if (rxConn) { const c = rxConn; rxConn = null; c.close(); }
  if (rxCall) { const c = rxCall; rxCall = null; c.close(); }
}

function pararReceptor() {
  rxAtivo = false;
  rxAoVivo = false;
  clearTimeout(rxRetryTimer);
  fecharConexaoRx();
  if (rxPeer) { const p = rxPeer; rxPeer = null; p.destroy(); }
  $("#rx-video").srcObject = null;
}

function trocarSala(nova) {
  nova = (nova || "").trim();
  if (!nova) return;
  salaAtual = nova;
  $("#rx-sala-input").value = nova;
  history.replaceState(null, "", linkDaSala(nova));

  clearTimeout(rxRetryTimer);
  fecharConexaoRx();
  rxAoVivo = false;
  $("#rx-video").srcObject = null;
  logRx("");

  setStatus("conectando...", "warn");
  setRxOverlay("Conectando\nSala " + nova, false, "load");
  atualizarChipSala();

  if (rxPeer && rxPeer.open && !rxPeer.destroyed && !rxPeer.disconnected) {
    tentarConectar();
  } else {
    if (rxPeer) { const p = rxPeer; rxPeer = null; p.destroy(); }
    criarRxPeer();
  }
}

function criarRxPeer() {
  if (!rxAtivo) return;
  setStatus("conectando...", "warn");
  setRxOverlay("Conectando\nLocalizando a transmissão...", false, "load");

  const peer = new Peer(PEER_CONFIG);
  rxPeer = peer;

  peer.on("open", (meuId) => {
    if (peer !== rxPeer) return;
    diag("meuId", String(meuId || "").slice(0, 8));
    diag("etapa", "ligado ao servidor");
    tentarConectar();
  });

  // o transmissor liga mandando a tela; o receptor só atende
  peer.on("call", (call) => {
    if (peer !== rxPeer) return;
    if (rxCall) rxCall.close();
    rxCall = call;
    call.answer();

    call.on("stream", (stream) => {
      if (call !== rxCall) return;
      clearTimeout(rxVideoTimer);
      rxTentativasVideo = 0;
      diag("video", "recebendo");
      diag("etapa", "ao vivo");
      const video = $("#rx-video");
      video.srcObject = stream;
      video.play().catch(() => {});
      rxAoVivo = true;
      rxBloqueado = false;
      resetZoom();
      setStatus("ao vivo", "ok");
      setRxOverlay(null);
      logRx('Assistindo a sala "' + salaAtual + '".');
    });

    const fim = () => {
      if (call !== rxCall) return;
      rxCall = null;
      if (rxBloqueado) return; // corte pelo GPS: a mensagem já foi mostrada
      perdeuTransmissao();
    };
    call.on("close", fim);
    call.on("error", fim);
  });

  peer.on("disconnected", () => {
    if (!rxAtivo || peer !== rxPeer || peer.destroyed) return;
    setTimeout(() => {
      if (rxAtivo && peer === rxPeer && !peer.destroyed && peer.disconnected) {
        peer.reconnect();
      }
    }, 1000);
  });

  peer.on("error", (err) => {
    if (peer !== rxPeer) return;

    if (err.type === "peer-unavailable") {
      rxAoVivo = false;
      diag("etapa", "sala fora do ar");
      setStatus("aguardando", "warn");
      setRxOverlay(
        "Aguardando transmissão\n" +
        "Nenhuma tela está sendo transmitida no momento.\n" +
        "A imagem aparece automaticamente assim que a transmissão começar.",
        true, "wait"
      );
      agendarTentativa();
      return;
    }

    if (FATAL_ERRORS.includes(err.type)) {
      setStatus("tentando...", "warn");
      diag("ultimoErro", "sinalização: " + err.type);
      setRxOverlay("Sem conexão\nVerifique a internet do aparelho. Tentando novamente...", false, "wait");
      rxPeer = null;
      peer.destroy();
      clearTimeout(rxRetryTimer);
      rxRetryTimer = setTimeout(criarRxPeer, RETRY_MS);
      return;
    }

    logRx("Aviso: " + err.type);
  });
}

function tentarConectar() {
  if (!rxAtivo || !rxPeer || rxPeer.destroyed) return;
  clearTimeout(rxRetryTimer);
  fecharConexaoRx();

  diag("sala", salaAtual);
  diag("etapa", "procurando a sala");
  diag("canal", "—");
  diag("video", "—");
  const conn = rxPeer.connect(salaAtual, { reliable: true, serialization: "json" });
  rxConn = conn;

  conn.on("open", () => {
    if (conn !== rxConn) return;
    enviarAoTransmissor({ tipo: "ola", codigo: MEU_CODIGO });
    diag("canal", "aberto");
    diag("etapa", "aguardando vídeo");
    rxTentativasVideo = 0;
    setRxOverlay("Conectando\nTransmissão encontrada. Carregando a imagem...", false, "load");
    esperarVideo(conn);
  });

  conn.on("data", (msg) => {
    if (conn !== rxConn || !msg || typeof msg !== "object") return;
    tratarMensagemRx(conn, msg);
  });

  conn.on("close", () => { if (conn === rxConn) { rxConn = null; pararGpsRx(); perdeuTransmissao(); } });
  conn.on("error", () => { if (conn === rxConn) { rxConn = null; pararGpsRx(); perdeuTransmissao(); } });
}

function esperarVideo(conn) {
  clearTimeout(rxVideoTimer);
  rxVideoTimer = setTimeout(() => {
    if (conn !== rxConn || rxAoVivo || rxBloqueado) return;
    rxTentativasVideo++;
    if (rxTentativasVideo <= MAX_TENTATIVAS_VIDEO) {
      // No Safari do iPhone a primeira oferta às vezes perde os
      // candidatos de rede. Pedir o reenvio resolve sem derrubar
      // a conexão (e sem precisar de nova autorização).
      diag("ultimoErro", "vídeo não chegou, pedindo reenvio " + rxTentativasVideo);
      enviarAoTransmissor({ tipo: "semVideo" });
      setRxOverlay("Carregando a imagem\nAjustando a conexão (tentativa " + rxTentativasVideo + ")...", false, "load");
      esperarVideo(conn);
    } else {
      setRxOverlay("A imagem não chegou\nA rede pode estar bloqueando a conexão. Tentando novamente...", false, "wait");
      agendarTentativa();
    }
  }, VIDEO_WAIT_MS);
}

function enviarAoTransmissor(msg) {
  try {
    if (rxConn && rxConn.open) rxConn.send(msg);
  } catch (e) {}
}

// Só três tipos de mensagem são aceitos vindos do transmissor.
// Qualquer outra coisa é descartada; nenhum texto recebido vira HTML.
function tratarMensagemRx(conn, msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
  const motivo = typeof msg.motivo === "string" ? msg.motivo.slice(0, 200) : "";

  switch (msg.tipo) {
    case "exigeGps":
      clearTimeout(rxVideoTimer);
      setRxOverlay(
        "Verificando sua localização\n" +
        "Esta visualização é liberada somente dentro da área operacional.\n" +
        "Permita o acesso à localização quando o navegador pedir.",
        false, "gps"
      );
      iniciarGpsRx(conn, {
        intervaloMs: ehNumero(msg.intervaloMs) ? Math.min(Math.max(msg.intervaloMs, 2000), 60000) : GPS.INTERVALO_MS,
      });
      break;

    case "bloqueado": {
      clearTimeout(rxVideoTimer);
      clearTimeout(rxRetryTimer); // segue conectado, só sem imagem
      if (msg.modo === "fim") { acessoEncerrado(motivo); break; }
      const espera = msg.modo === "espera";
      rxBloqueado = true;
      rxAoVivo = false;
      diag("video", "bloqueado");
      diag("etapa", espera ? "aguardando autorização" : "bloqueado");
      $("#rx-video").srcObject = null;
      resetZoom();
      setStatus(espera ? "aguardando" : "bloqueado", espera ? "warn" : "err");
      setRxOverlay(
        (espera ? "Aguardando autorização\n" : "Acesso bloqueado\n") + motivo +
        "\nCódigo deste aparelho: " + MEU_CODIGO +
        (espera
          ? "\nAssim que o operador autorizar, a imagem aparece aqui."
          : "\nA imagem volta automaticamente quando você estiver dentro da área autorizada."),
        false, espera ? "wait" : "block"
      );
      break;
    }

    case "liberado":
      rxBloqueado = false;
      if (!rxAoVivo) {
        setRxOverlay("Autorizado\nCarregando a imagem...", false, "load");
        esperarVideo(conn);
      }
      break;
  }
}

// O transmissor desconectou este celular: para tudo (vídeo, GPS e novas
// tentativas) até a pessoa tocar no botão.
function acessoEncerrado(motivo) {
  pararReceptor();
  resetZoom();
  diag("etapa", "desconectado pelo transmissor");
  diag("video", "—");
  setStatus("desconectado", "warn");
  setRxOverlay("Você foi desconectado\n" + motivo, false, "wait");
  $("#btn-overlay-voltar").classList.remove("hidden");
}

function iniciarGpsRx(conn, cfg) {
  pararGpsRx();
  rxGpsIntervalo = (cfg && cfg.intervaloMs) || GPS.INTERVALO_MS;

  if (!("geolocation" in navigator)) {
    diag("gpsPermissao", "sem suporte");
    enviarAoTransmissor({ tipo: "gpsErro", motivo: "aparelho sem localização" });
    return;
  }

  if (EH_APP_EMBUTIDO) {
    diag("ultimoErro", "navegador embutido de outro app");
  }

  diag("gpsPermissao", "pedindo...");
  pedirGps(true);

  // Em alguns iPhones a permissão só aparece depois de um toque na
  // tela. Se nada chegar, mostramos o botão.
  clearTimeout(rxGpsGesto);
  rxGpsGesto = setTimeout(() => {
    if (!rxUltimaPos && !rxBloqueado) mostrarBotaoGps();
  }, GPS_GESTO_MS);
}

function mostrarBotaoGps() {
  diag("gpsPermissao", "aguardando toque");
  setRxOverlay(
    "Toque para liberar a localização\n" +
    (EH_APP_EMBUTIDO
      ? "Esta página está aberta dentro de outro aplicativo. Abra no Safari ou no Chrome para a localização funcionar."
      : "O navegador precisa de um toque na tela para pedir a sua localização."),
    false, "gps"
  );
  $("#btn-overlay-gps").classList.remove("hidden");
}

function pedirGps(altaPrecisao) {
  const opcoes = {
    enableHighAccuracy: altaPrecisao,
    maximumAge: 3000,
    timeout: altaPrecisao ? 25000 : 40000,
  };

  const aoReceber = (pos) => {
    rxUltimaPos = pos;
    rxPosEm = Date.now();
    clearTimeout(rxGpsGesto);
    $("#btn-overlay-gps").classList.add("hidden");
    diag("gpsPermissao", "concedida");
    diag("gpsPrecisao", "±" + Math.round(pos.coords.accuracy) + " m");
    enviarPosicao();
  };

  const aoFalhar = (err) => {
    // tempo esgotado na alta precisão: tenta de novo sem ela
    if (altaPrecisao && err.code === 3) {
      diag("ultimoErro", "GPS preciso demorou, tentando modo normal");
      pedirGps(false);
      return;
    }
    tratarErroGps(err);
  };

  // leitura única (faz a permissão aparecer) + acompanhamento contínuo
  navigator.geolocation.getCurrentPosition(aoReceber, aoFalhar, opcoes);
  if (rxGpsWatch === null) {
    rxGpsWatch = navigator.geolocation.watchPosition(aoReceber, aoFalhar, opcoes);
  }

  clearInterval(rxGpsTimer);
  rxGpsTimer = setInterval(() => {
    // celular parado pode ficar sem avisos de posição: pede uma nova,
    // para distinguir "parado" de "sem sinal"
    if (Date.now() - rxPosEm >= rxGpsIntervalo * 0.8) {
      navigator.geolocation.getCurrentPosition(aoReceber, () => {}, {
        enableHighAccuracy: true, maximumAge: 0, timeout: 15000,
      });
    }
    enviarPosicao();
  }, rxGpsIntervalo);
}

// Alguns iPhones informam a hora da posição errada; nesse caso vale a
// hora em que ela chegou.
function idadeDaPosicao() {
  const desdeChegada = Date.now() - rxPosEm;
  const desdeLeitura = Date.now() - rxUltimaPos.timestamp;
  return desdeLeitura > desdeChegada && desdeLeitura < 3600000 ? desdeLeitura : desdeChegada;
}

function enviarPosicao() {
  if (!rxUltimaPos || !rxConn || !rxConn.open) return;
  const c = rxUltimaPos.coords;
  enviarAoTransmissor({
    tipo: "pos",
    lat: c.latitude,
    lng: c.longitude,
    precisao: c.accuracy,
    idadeMs: idadeDaPosicao(),
  });
  DIAG.gpsEnvios++;
  pintarDiag();
}

function tratarErroGps(err) {
  const motivos = {
    1: "permissão de localização negada",
    2: "localização indisponível (ligue o GPS)",
    3: "GPS demorou para responder",
  };
  const motivo = motivos[err.code] || "erro de GPS";
  diag("gpsPermissao", err.code === 1 ? "negada" : "erro " + err.code);
  diag("ultimoErro", motivo);
  enviarAoTransmissor({ tipo: "gpsErro", motivo });

  if (err.code === 1) {
    rxBloqueado = true;
    setStatus("bloqueado", "err");
    setRxOverlay(
      "Localização não permitida\n" +
      (EH_IOS
        ? "No iPhone: Ajustes → Privacidade e Segurança → Serviços de Localização → Safari, escolha \"Ao usar o app\" e ligue \"Localização Exata\". Depois recarregue a página."
        : "Toque no cadeado ao lado do endereço → Permissões → Localização → Permitir e recarregue a página."),
      false, "block"
    );
  } else if (!rxAoVivo) {
    mostrarBotaoGps(); // com imagem no ar, não cobre o vídeo
  }
}

function pararGpsRx() {
  if (rxGpsWatch !== null) {
    navigator.geolocation.clearWatch(rxGpsWatch);
    rxGpsWatch = null;
  }
  clearInterval(rxGpsTimer);
  clearTimeout(rxGpsGesto);
  rxGpsTimer = null;
  rxUltimaPos = null;
  $("#btn-overlay-gps").classList.add("hidden");
}

function perdeuTransmissao() {
  if (!rxAtivo) return;
  rxAoVivo = false;
  rxBloqueado = false;
  $("#rx-video").srcObject = null;
  resetZoom();
  setStatus("aguardando", "warn");
  setRxOverlay("Transmissão interrompida\nAguardando a transmissão ser retomada...", true, "wait");
  agendarTentativa();
}

function agendarTentativa() {
  clearTimeout(rxRetryTimer);
  rxRetryTimer = setTimeout(() => {
    if (!rxAtivo) return;
    if (rxPeer && !rxPeer.destroyed && !rxPeer.disconnected) {
      tentarConectar();
    } else {
      if (rxPeer) { const p = rxPeer; rxPeer = null; p.destroy(); }
      criarRxPeer();
    }
  }, RETRY_MS);
}

/* ============================================================
   TRANSMISSOR
   ============================================================ */

let txAtivo = false;
let txPeer = null;
let txStream = null;
let txViewers = new Map(); // peerId -> entry
let txRetryTimer = null;
let txWatchdog = null;
let txMedidor = null;
let txTentativasId = 0;
let txAbriuSala = false;
let txArea = { pontos: [], origem: "" };
let txAprovados = new Set();   // aparelhos já autorizados nesta sessão
let txLivres = new Set();      // códigos liberados do GPS
let txTempo = new Map(); // código → { desde, visto }: tempo já usado por celular
let wakeLock = null;

function logTx(msg) {
  $("#tx-log").textContent = msg;
}

function gpsAtivoNoTx() {
  return GPS.ATIVO && txArea.pontos.length >= 3;
}

/* ---- aparelhos liberados do GPS (config.js + este navegador) ---- */
function carregarLivres() {
  const lista = new Set();
  (Array.isArray(SEG.APARELHOS_LIVRES) ? SEG.APARELHOS_LIVRES : [])
    .forEach((c) => lista.add(String(c).toUpperCase().trim()));
  try {
    const salvos = JSON.parse(localStorage.getItem("aparelhos-livres") || "[]");
    if (Array.isArray(salvos)) salvos.forEach((c) => lista.add(String(c).toUpperCase().trim()));
  } catch (e) {}
  lista.delete("");
  return lista;
}

function salvarLivres() {
  const doConfig = new Set(
    (Array.isArray(SEG.APARELHOS_LIVRES) ? SEG.APARELHOS_LIVRES : [])
      .map((c) => String(c).toUpperCase().trim())
  );
  // guarda só os que foram liberados aqui; os do config.js já vêm no arquivo
  const proprios = [...txLivres].filter((c) => !doConfig.has(c));
  try { localStorage.setItem("aparelhos-livres", JSON.stringify(proprios)); } catch (e) {}
  pintarLivres();
}

function ehLivre(entry) {
  return !!entry.codigo && txLivres.has(entry.codigo);
}

function alternarLivre(entry) {
  if (!entry.codigo) return;
  if (txLivres.has(entry.codigo)) txLivres.delete(entry.codigo);
  else txLivres.add(entry.codigo);
  salvarLivres();
  entry.gpsPedido = false;
  avaliarReceptor(entry);
}

function removerLivre(codigo) {
  txLivres.delete(codigo);
  salvarLivres();
  txViewers.forEach((e) => {
    if (e.codigo === codigo) { e.gpsPedido = false; avaliarReceptor(e); }
  });
}

function pintarLivres() {
  const lista = [...txLivres].sort();
  const bloco = $("#tx-livres-bloco");
  if (bloco) bloco.classList.toggle("hidden", !lista.length);

  [$("#tx-livres"), $("#cfg-livres")].forEach((ul) => {
    if (!ul) return;
    ul.textContent = "";
    if (!lista.length && ul.id === "cfg-livres") {
      const li = document.createElement("li");
      li.className = "viewer-vazio";
      li.textContent = "Nenhum celular liberado. Todos precisam estar na área.";
      ul.appendChild(li);
      return;
    }
    lista.forEach((codigo) => {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = codigo;
      li.appendChild(span);
      li.appendChild(botaoLista("Remover", "btn-mini btn-mini-no", () => removerLivre(codigo)));
      ul.appendChild(li);
    });
  });
}

async function virarTransmissor() {
  const digitada = $("#rx-sala-input").value.trim();
  if (digitada && digitada !== salaAtual) {
    salaAtual = digitada;
    history.replaceState(null, "", linkDaSala(salaAtual));
  }

  if (rxAoVivo || rxBloqueado || (rxConn && rxConn.open)) {
    logRx('Já tem alguém transmitindo na sala "' + salaAtual + '". Peça para ele parar ou use outro nome de sala.');
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    const msg = !window.isSecureContext
      ? "A página não está em HTTPS — abra pelo link https:// do GitHub Pages."
      : "Este navegador/dispositivo não permite compartilhar a tela (celulares e tablets não suportam).\nTransmita a partir de um PC com Chrome ou Edge.";
    logRx(msg);
    alert(msg);
    return;
  }

  logRx("Abrindo a janela de escolha da tela...");
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: VIDEO.FPS, max: VIDEO.FPS } },
      audio: false, // somente vídeo
    });
  } catch (err) {
    if (err.name === "NotAllowedError" || err.name === "AbortError") {
      logRx(
        "A captura de tela foi cancelada ou bloqueada (" + err.name + ").\n" +
        "Se você não cancelou: clique no cadeado ao lado do endereço → Configurações do site → permita 'Compartilhar tela'."
      );
      return;
    }
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    } catch (err2) {
      const msg = "Não foi possível capturar a tela: " + err2.name + " — " + err2.message;
      logRx(msg);
      alert(msg);
      return;
    }
  }
  logRx("");

  pararReceptor();

  // segurança: descarta qualquer faixa de áudio que o sistema entregue
  stream.getAudioTracks().forEach((t) => { t.stop(); stream.removeTrack(t); });

  // avisa o codificador que é texto/tela: prioriza nitidez, não fluidez
  try { stream.getVideoTracks()[0].contentHint = "text"; } catch (e) {}

  txStream = stream;
  txAtivo = true;
  aplicarVideo();
  txTentativasId = 0;
  txAbriuSala = false;
  txArea = areaDoTransmissor();
  txStream.getVideoTracks()[0].addEventListener("ended", () => pararTransmissor());

  mostrarTela("tx");
  $("#tx-sala-nome").textContent = salaAtual;
  $("#tx-preview").srcObject = txStream;
  const link = linkDaSala(salaAtual);
  $("#tx-link-output").value = link;
  // QR gerado dentro da própria página: o link não é enviado a
  // nenhum serviço externo de geração de QR code.
  const canvas = $("#tx-qr");
  if (!QR.desenhar(canvas, link, { tamanho: 232, margem: 3 })) {
    canvas.classList.add("hidden");
  }
  logTx("");
  mostrarInfoArea();
  atualizarListaReceptores();

  txAprovados = new Set();
  txLivres = carregarLivres();
  pintarLivres();
  pedirWakeLock();
  clearInterval(txWatchdog);
  txWatchdog = setInterval(vigiar, 1000);
  clearInterval(txMedidor);
  txMedidor = setInterval(medirEnvio, 2000);
  pintarMedicao(null);
  criarTxPeer();
}

/* ============================================================
   IMAGEM ENVIADA — FPS, resolução e teto de consumo
   ============================================================ */

function aplicarVideo() {
  if (!txAtivo || !txStream) return;
  const faixa = txStream.getVideoTracks()[0];
  // limitar já na captura alivia o processador do PC
  if (faixa) {
    faixa.applyConstraints({ frameRate: { ideal: VIDEO.FPS, max: VIDEO.FPS } }).catch(() => {});
  }
  txViewers.forEach(ajustarEnvio);
}

function remetenteDeVideo(entry) {
  const pc = entry.call && entry.call.peerConnection;
  if (!pc || pc.connectionState === "closed") return null;
  return pc.getSenders().find((s) => s.track && s.track.kind === "video") || null;
}

// Aplica os limites no envio de um celular. É repetido a cada medição:
// se a janela capturada mudar de tamanho, a redução é recalculada.
function ajustarEnvio(entry) {
  const envio = remetenteDeVideo(entry);
  if (!envio) return;
  const alturaTela = envio.track.getSettings().height || 0;
  const escala = VIDEO.ALTURA && alturaTela > VIDEO.ALTURA ? alturaTela / VIDEO.ALTURA : 1;
  const teto = Math.round(VIDEO.MBPS * 1e6);

  const p = envio.getParameters();
  if (!p.encodings || !p.encodings.length) return; // ainda negociando
  const e = p.encodings[0];
  if (e.maxBitrate === teto && e.maxFramerate === VIDEO.FPS &&
      Math.abs((e.scaleResolutionDownBy || 1) - escala) < 0.001) return;

  e.maxBitrate = teto;
  e.maxFramerate = VIDEO.FPS;
  e.scaleResolutionDownBy = escala;
  p.degradationPreference = "maintain-resolution"; // faltou banda: perde FPS, não nitidez
  envio.setParameters(p).catch(() => {}); // a próxima medição tenta de novo
}

async function medirEnvio() {
  if (!txAtivo) return;
  const medidas = [];
  await Promise.all([...txViewers.values()].map(async (entry) => {
    ajustarEnvio(entry);
    const envio = remetenteDeVideo(entry);
    if (!envio) { entry.medida = null; return; }
    let dados = null;
    try {
      (await envio.getStats()).forEach((r) => {
        if (r.type === "outbound-rtp" && r.kind === "video") dados = r;
      });
    } catch (e) {}
    if (!dados) return;
    const bytes = (dados.bytesSent || 0) + (dados.headerBytesSent || 0);
    const antes = entry.medida;
    entry.medida = { ssrc: dados.ssrc, bytes, t: dados.timestamp };
    if (!antes || antes.ssrc !== dados.ssrc || dados.timestamp <= antes.t) return;
    medidas.push({
      mbps: Math.max(0, (bytes - antes.bytes) * 8 / (dados.timestamp - antes.t) / 1000),
      fps: dados.framesPerSecond || 0,
      largura: dados.frameWidth || 0,
      altura: dados.frameHeight || 0,
      limite: dados.qualityLimitationReason || "none",
    });
  }));
  if (txAtivo) pintarMedicao(medidas);
}

function pintarMedicao(medidas) {
  const vazio = !medidas || !medidas.length;
  const por = (nome, texto) => document.querySelectorAll('[data-med="' + nome + '"]')
    .forEach((el) => { el.textContent = texto; });

  if (vazio) {
    ["total", "cada", "fps", "res"].forEach((n) => por(n, "—"));
    por("aviso", txAtivo
      ? "Conecte um celular para medir."
      : "Aparece quando houver transmissão com celular conectado.");
    return;
  }
  const total = medidas.reduce((s, m) => s + m.mbps, 0);
  const pior = medidas.reduce((a, b) => (b.fps < a.fps ? b : a));
  const cpu = medidas.filter((m) => m.limite === "cpu").length;
  const rede = medidas.filter((m) => m.limite === "bandwidth").length;
  por("total", fmtNumero(total) + " Mbps");
  por("cada", fmtNumero(total / medidas.length) + " Mbps");
  por("fps", String(Math.round(pior.fps)));
  por("res", pior.largura + "×" + pior.altura);
  por("aviso",
    cpu ? "O processador deste PC está limitando a imagem. Reduza o FPS ou a resolução."
    : rede ? "O envio bateu no limite: ou o teto de Mbps escolhido, ou a internet."
    : pior.fps < VIDEO.FPS * 0.8
      ? "Sem limitação. O FPS fica abaixo do escolhido quando a tela muda pouco: só vai quadro novo quando algo muda."
      : "Sem limitação de processador ou de internet.");
}

// Tempo máximo de cada celular. O transmissor nunca se encerra sozinho:
// só o celular que passou do tempo é desconectado.
function verificarTempoDosCelulares() {
  const agora = Date.now();
  const limiteMs = SEG.TEMPO_CELULAR_MIN * 60000;
  let mudou = false;
  txViewers.forEach((entry) => {
    if (entry.encerrando) return;
    if (!entry.desde) {
      if (entry.estado !== "assistindo") return;
      // queda de sinal ou página recarregada não zera o tempo
      const t = txTempo.get(entry.codigo);
      entry.desde = t && agora - t.visto < 60000 ? t.desde : agora;
      mudou = true;
    }
    if (entry.codigo) txTempo.set(entry.codigo, { desde: entry.desde, visto: agora });
    if (limiteMs > 0 && agora - entry.desde >= limiteMs) {
      txTempo.delete(entry.codigo);
      encerrarAcesso(entry, "Seu tempo de visualização terminou.", "tempo encerrado");
    }
  });
  txTempo.forEach((t, codigo) => { if (agora - t.visto > 60000) txTempo.delete(codigo); });
  if (mudou) atualizarListaReceptores();
}

// Desconecta um celular. Ele fica fora até a pessoa tocar em
// "Assistir de novo" (não reconecta sozinho).
function encerrarAcesso(entry, aviso, motivoHistorico) {
  if (entry.encerrando) return;
  entry.encerrando = true;
  entry.motivoFim = motivoHistorico;
  entry.estado = "desconectando";
  if (entry.call) { const c = entry.call; entry.call = null; c.close(); }
  enviarAoReceptor(entry, { tipo: "bloqueado", modo: "fim", motivo: aviso });
  atualizarListaReceptores();
  setTimeout(() => removerReceptor(entry), 600);
}

function vigiar() {
  verificarTempoDosCelulares();
  verificarReceptoresParados();
  txViewers.forEach(anotarHistorico);
  gravarHistorico(false);
}

function mostrarInfoArea() {
  const el = $("#tx-area-info");
  if (!GPS.ATIVO) {
    el.textContent = "Restrição por localização desligada nas Configurações. Qualquer pessoa com o link pode assistir.";
    el.className = "area-info area-off";
  } else if (txArea.pontos.length < 3) {
    el.textContent = "Área não definida — qualquer pessoa com o link pode assistir. Marque a área autorizada.";
    el.className = "area-info area-warn";
  } else {
    el.textContent =
      "Ativa — somente aparelhos dentro da área (" + txArea.pontos.length + " pontos, " + txArea.origem + ") " +
      "com GPS de até ±" + GPS.PRECISAO_MAX_M + " m.";
    el.className = "area-info area-on";
  }
}

function criarTxPeer() {
  if (!txAtivo) return;
  clearTimeout(txRetryTimer);
  setStatus("abrindo sala...", "warn");

  const peer = new Peer(salaAtual, PEER_CONFIG);
  txPeer = peer;

  peer.on("open", () => {
    if (peer !== txPeer) return;
    txAbriuSala = true;
    txTentativasId = 0;
    setStatus("transmitindo", "ok");
    logTx('Sala "' + salaAtual + '" no ar. Aguardando receptores...');
  });

  // VIA ÚNICA: o transmissor nunca aceita mídia de ninguém.
  // Qualquer chamada recebida é fechada sem ser atendida.
  peer.on("call", (chamada) => {
    try { chamada.close(); } catch (e) {}
    logTx("Uma tentativa de enviar mídia para este PC foi recusada.");
  });

  // o receptor nunca pede câmera nem microfone; nada é capturado aqui

  peer.on("connection", (conn) => {
    conn.on("open", () => {
      if (!txAtivo || !txStream || peer !== txPeer) return;

      const antigo = txViewers.get(conn.peer);
      if (antigo) removerReceptor(antigo);

      if (txViewers.size >= SEG.MAX_RECEPTORES) {
        // lotado: espera o código, porque pode ser um celular que já
        // ocupa uma vaga voltando (página recarregada)
        conn.semVaga = true;
        setTimeout(() => { if (conn.semVaga) recusarPorLimite(conn, ""); }, 3000);
        return;
      }
      admitirReceptor(conn);
    });

    conn.on("data", (msg) => {
      if (conn.semVaga) {
        if (!msg || msg.tipo !== "ola") return;
        const codigo = limparCodigo(msg.codigo);
        const jaTemVaga = codigo && [...txViewers.values()].some((e) => e.codigo === codigo);
        if (!jaTemVaga) { recusarPorLimite(conn, codigo); return; }
        conn.semVaga = false;
        substituirAntigos(codigo, null);
        admitirReceptor(conn);
      }
      const entry = txViewers.get(conn.peer);
      if (!entry || entry.conn !== conn) return;
      if (!dentroDoLimite(entry)) return;
      tratarMensagemTx(entry, msg);
    });

    conn.on("close", () => {
      const entry = txViewers.get(conn.peer);
      if (entry && entry.conn === conn) removerReceptor(entry);
    });
    conn.on("error", () => {
      const entry = txViewers.get(conn.peer);
      if (entry && entry.conn === conn) removerReceptor(entry);
    });
  });

  peer.on("disconnected", () => {
    if (!txAtivo || peer !== txPeer || peer.destroyed) return;
    setStatus("reconectando...", "warn");
    setTimeout(() => {
      if (txAtivo && peer === txPeer && !peer.destroyed && peer.disconnected) {
        peer.reconnect();
      }
    }, 1000);
  });

  peer.on("error", (err) => {
    if (peer !== txPeer) return;

    if (err.type === "invalid-id") {
      pararTransmissor('Nome de sala inválido ("' + salaAtual + '"). Use só letras, números e hífen.');
      return;
    }

    if (err.type === "unavailable-id") {
      txTentativasId++;
      if (!txAbriuSala && txTentativasId >= TX_MAX_TENTATIVAS_ID) {
        pararTransmissor('Já tem outro transmissor usando a sala "' + salaAtual + '". Use outro nome de sala.');
        return;
      }
      logTx("Nome da sala ainda ocupado (talvez a sessão anterior). Tentando de novo...");
    } else if (FATAL_ERRORS.includes(err.type)) {
      logTx("Conexão com o servidor caiu (" + err.type + "). Tentando de novo...");
    } else {
      logTx("Aviso: " + err.type);
      return;
    }

    setStatus("tentando...", "warn");
    txPeer = null;
    peer.destroy();
    txViewers.forEach(removerReceptor);
    txRetryTimer = setTimeout(criarTxPeer, RETRY_MS);
  });
}

function admitirReceptor(conn) {
  const entry = {
    id: conn.peer,
    conn,
    call: null,
    estado: "aguardando",
    detalhe: "",
    ultimaMsg: Date.now(),
    janelaMsg: Date.now(),
    contaMsg: 0,
    codigo: "",
    dentroArea: !gpsAtivoNoTx(),
    aprovado: !SEG.EXIGIR_APROVACAO || (SEG.LEMBRAR_APROVACAO && txAprovados.has(conn.peer)),
  };
  txViewers.set(conn.peer, entry);
  avaliarReceptor(entry);
}

function recusarPorLimite(conn, codigo) {
  conn.semVaga = false;
  anotarRecusado(codigo, "limite de celulares atingido");
  try {
    conn.send({ tipo: "bloqueado", motivo: "Limite de aparelhos conectados atingido." });
    setTimeout(() => conn.close(), 500);
  } catch (e) {}
}

// Um celular ocupa uma linha só: quando ele volta (página recarregada,
// troca de rede), a conexão anterior sai na hora, sem esperar expirar.
// Se for outra aba aberta no mesmo celular, a antiga recebe o aviso e
// não fica disputando a vaga.
function substituirAntigos(codigo, atual) {
  [...txViewers.values()].forEach((e) => {
    if (e === atual || e.codigo !== codigo) return;
    anotarHistorico(e); // fecha a conta do tempo assistido até aqui
    e.substituido = true;
    e.encerrando = true;
    if (e.call) { const c = e.call; e.call = null; c.close(); }
    enviarAoReceptor(e, { tipo: "bloqueado", modo: "fim", motivo: "A transmissão foi aberta em outra aba deste celular." });
    txViewers.delete(e.id);
    setTimeout(() => { try { e.conn.close(); } catch (err) {} }, 600);
  });
}

// limite de mensagens por minuto — protege contra inundação
function dentroDoLimite(entry) {
  const agora = Date.now();
  if (agora - entry.janelaMsg > 60000) {
    entry.janelaMsg = agora;
    entry.contaMsg = 0;
  }
  entry.contaMsg++;
  if (entry.contaMsg > SEG.MSG_MAX_POR_MIN) {
    logTx("Aparelho desconectado por excesso de mensagens.");
    removerReceptor(entry);
    return false;
  }
  return true;
}

// Só estes dois tipos de mensagem são aceitos. Qualquer outra coisa
// que chegue pelo canal de dados é descartada sem ser interpretada.
function limparCodigo(c) {
  return textoCurto(c, 12).toUpperCase().replace(/[^A-Z0-9-]/g, "");
}

function tratarMensagemTx(entry, msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;

  if (msg.tipo === "pos") {
    if (!ehNumero(msg.lat) || !ehNumero(msg.lng)) return;
    if (msg.lat < -90 || msg.lat > 90 || msg.lng < -180 || msg.lng > 180) return;
    if (!ehNumero(msg.precisao) || msg.precisao < 0) return;
    avaliarPosicao(entry, msg);
    return;
  }

  if (msg.tipo === "ola") {
    entry.ultimaMsg = Date.now();
    const codigo = limparCodigo(msg.codigo);
    if (codigo) {
      substituirAntigos(codigo, entry);
      entry.codigo = codigo;
      avaliarReceptor(entry);
    }
    return;
  }

  if (msg.tipo === "semVideo") {
    entry.ultimaMsg = Date.now();
    entry.tentativasVideo = (entry.tentativasVideo || 0) + 1;
    if (entry.estado === "assistindo" && entry.tentativasVideo <= MAX_TENTATIVAS_VIDEO) {
      logTx("Reenviando o vídeo para " + entry.id.slice(0, 6).toUpperCase() +
            " (tentativa " + entry.tentativasVideo + ").");
      if (entry.call) { const c = entry.call; entry.call = null; c.close(); }
      setTimeout(() => {
        if (txAtivo && txViewers.get(entry.id) === entry) liberarReceptor(entry);
      }, 700);
    }
    return;
  }

  if (msg.tipo === "gpsErro") {
    entry.ultimaMsg = Date.now();
    const motivo = textoCurto(msg.motivo, 60) || "sem GPS";
    // Falha passageira: quem está assistindo tem o tempo configurado para
    // o sinal voltar; quem corta é verificarReceptoresParados().
    // Permissão negada corta na hora.
    if (entry.call && entry.dentroArea && !/negada/.test(motivo)) {
      entry.detalhe = "sinal de GPS perdido";
      atualizarListaReceptores();
      return;
    }
    entry.dentroArea = false;
    entry.detalhe = motivo;
    avaliarReceptor(entry, "Sem GPS: " + entry.detalhe + ".");
  }
}

function avaliarPosicao(entry, msg) {
  entry.ultimaMsg = Date.now();
  const lat = msg.lat, lng = msg.lng;
  const precisao = Math.round(msg.precisao);
  const idade = ehNumero(msg.idadeMs) ? Math.max(0, msg.idadeMs) : 0;
  entry.ultimaPosEm = Math.max(entry.ultimaPosEm || 0, Date.now() - idade);

  if (idade > GPS.TIMEOUT_MS) {
    entry.dentroArea = false;
    entry.detalhe = "sem sinal de GPS";
    avaliarReceptor(entry, "Sem sinal de GPS. Mantenha a página aberta e a localização ligada.");
    return;
  }
  if (!(precisao <= GPS.PRECISAO_MAX_M)) {
    entry.dentroArea = false;
    entry.detalhe = "GPS fraco ±" + precisao + " m";
    avaliarReceptor(entry, "Sinal de GPS fraco (±" + precisao + " m). Vá para um lugar mais aberto ou ative a localização precisa.");
    return;
  }
  if (!dentroDoPoligono(lat, lng, txArea.pontos)) {
    const d = Math.round(distanciaAteBorda(lat, lng, txArea.pontos));
    entry.dentroArea = false;
    entry.detalhe = "fora (" + d + " m)";
    avaliarReceptor(entry, "Você está fora da área autorizada (≈" + d + " m da borda).");
    return;
  }

  entry.dentroArea = true;
  entry.detalhe = "dentro ±" + precisao + " m";
  avaliarReceptor(entry);
}

/* Decide o estado de um receptor a partir de duas condições
   independentes: autorização do operador e posição dentro da área.
   A imagem só é enviada quando as duas valem. */
function avaliarReceptor(entry, motivoArea) {
  if (!txAtivo || !txPeer || !txStream || entry.encerrando) return;

  if (!entry.aprovado) {
    entry.estado = "aguardando autorização";
    if (entry.call) { const c = entry.call; entry.call = null; c.close(); }
    enviarAoReceptor(entry, {
      tipo: "bloqueado",
      modo: "espera",
      motivo: "Aguardando o operador do supervisório autorizar este aparelho.",
    });
    atualizarListaReceptores();
    return;
  }

  if (gpsAtivoNoTx() && ehLivre(entry)) {
    entry.detalhe = "liberado sem GPS";
    liberarReceptor(entry);
    return;
  }

  if (gpsAtivoNoTx()) {
    if (!entry.gpsPedido) {
      entry.gpsPedido = true;
      entry.gpsPedidoEm = Date.now();
      entry.estado = "aguardando GPS";
      enviarAoReceptor(entry, {
        tipo: "exigeGps",
        intervaloMs: GPS.INTERVALO_MS,
        precisaoMaxM: GPS.PRECISAO_MAX_M,
      });
      atualizarListaReceptores();
      return;
    }
    if (!entry.dentroArea) {
      entry.estado = "bloqueado";
      if (entry.call) { const c = entry.call; entry.call = null; c.close(); }
      enviarAoReceptor(entry, {
        tipo: "bloqueado",
        modo: "bloqueio",
        motivo: motivoArea || "Fora da área autorizada.",
      });
      atualizarListaReceptores();
      return;
    }
  }

  liberarReceptor(entry);
}

function enviarAoReceptor(entry, msg) {
  try {
    if (entry.conn && entry.conn.open) entry.conn.send(msg);
  } catch (e) {}
}

function liberarReceptor(entry) {
  if (entry.encerrando) return;
  if (!txAtivo || !txPeer || !txStream) return;
  const estavaLiberado = entry.estado === "assistindo";
  entry.estado = "assistindo";

  if (!entry.call) {
    enviarAoReceptor(entry, { tipo: "liberado" });
    const call = txPeer.call(entry.id, txStream);
    entry.call = call;
    ajustarEnvio(entry);
    const fim = () => {
      if (entry.call === call) {
        entry.call = null;
        if (entry.estado === "assistindo") entry.estado = "reconectando";
        atualizarListaReceptores();
      }
    };
    call.on("close", fim);
    call.on("error", fim);
  } else if (!estavaLiberado) {
    enviarAoReceptor(entry, { tipo: "liberado" });
  }
  atualizarListaReceptores();
}

function autorizarReceptor(entry) {
  entry.aprovado = true;
  if (SEG.LEMBRAR_APROVACAO) txAprovados.add(entry.id);
  avaliarReceptor(entry);
}

function recusarReceptor(entry) {
  txAprovados.delete(entry.id);
  txTempo.delete(entry.codigo);
  encerrarAcesso(entry, "O operador encerrou o seu acesso.", "encerrado pelo operador");
}

function removerReceptor(entry) {
  if (txViewers.get(entry.id) === entry) encerrarHistorico(entry);
  if (entry.call) { const c = entry.call; entry.call = null; c.close(); }
  try { if (entry.conn && entry.conn.open) entry.conn.close(); } catch (e) {}
  if (txViewers.get(entry.id) === entry) txViewers.delete(entry.id);
  atualizarListaReceptores();
}

// Corta a imagem de quem ficou mais tempo que o permitido sem uma
// posição NOVA (GPS desligado, sem sinal, tela apagada, app fechado).
function verificarReceptoresParados() {
  if (!gpsAtivoNoTx()) return;
  const agora = Date.now();
  txViewers.forEach((entry) => {
    if (!entry.aprovado || !entry.call || ehLivre(entry)) return;
    const base = Math.max(entry.ultimaPosEm || 0, entry.gpsPedidoEm || 0);
    if (agora - base > GPS.TIMEOUT_MS) {
      entry.dentroArea = false;
      entry.detalhe = "sem sinal de GPS";
      avaliarReceptor(entry, "Sem sinal de GPS. Mantenha a página aberta e a localização ligada.");
    }
  });
}

function atualizarListaReceptores() {
  const lista = [...txViewers.values()];
  lista.forEach(anotarHistorico);
  const assistindo = lista.filter((e) => e.estado === "assistindo").length;
  const pendentes = lista.filter((e) => !e.aprovado).length;
  const bloqueados = lista.filter((e) => e.aprovado && e.estado === "bloqueado").length;
  $("#m-assistindo").textContent = assistindo;
  $("#m-bloqueados").textContent = bloqueados;
  $("#m-conectados").textContent = lista.length;
  $("#tx-viewer-count").textContent = assistindo + "/" + lista.length;

  const aviso = $("#tx-pendentes");
  if (aviso) {
    aviso.textContent = pendentes
      ? pendentes + (pendentes === 1 ? " aparelho aguardando sua autorização" : " aparelhos aguardando sua autorização")
      : "";
    aviso.classList.toggle("hidden", !pendentes);
  }

  const ul = $("#tx-viewer-list");
  ul.textContent = "";
  if (!lista.length) {
    const li = document.createElement("li");
    li.className = "viewer-vazio";
    li.textContent = "Nenhum aparelho conectado. Envie o link ou o QR code.";
    ul.appendChild(li);
    return;
  }

  lista.forEach((e) => {
    const li = document.createElement("li");

    const info = document.createElement("div");
    info.className = "viewer-id";
    info.appendChild(icone("#i-celular"));

    const nome = document.createElement("div");
    // texto puro: nada vindo da rede é interpretado como HTML
    nome.textContent = "Aparelho " + (e.codigo || e.id.slice(0, 6).toUpperCase());
    const saida = e.desde && SEG.TEMPO_CELULAR_MIN > 0 && !e.encerrando
      ? "sai às " + new Date(e.desde + SEG.TEMPO_CELULAR_MIN * 60000)
          .toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
      : "";
    const detalhe = [e.detalhe, saida].filter(Boolean).join(" · ");
    if (detalhe) {
      const d = document.createElement("span");
      d.className = "viewer-detalhe";
      d.textContent = detalhe;
      nome.appendChild(d);
    }
    info.appendChild(nome);
    li.appendChild(info);

    const acoes = document.createElement("div");
    acoes.className = "viewer-acoes";

    if (!e.aprovado) {
      acoes.appendChild(botaoLista("Autorizar", "btn-mini btn-mini-ok", () => autorizarReceptor(e)));
      acoes.appendChild(botaoLista("Recusar", "btn-mini btn-mini-no", () => recusarReceptor(e)));
    } else {
      const pill = document.createElement("span");
      const cls = e.estado === "assistindo" ? "pill-ok" : e.estado === "bloqueado" ? "pill-block" : "pill-wait";
      pill.className = "pill " + cls;
      pill.textContent = e.estado;
      acoes.appendChild(pill);
      if (gpsAtivoNoTx() && e.codigo) {
        const livre = ehLivre(e);
        acoes.appendChild(botaoLista(
          livre ? "Exigir GPS" : "Sem GPS",
          "btn-mini " + (livre ? "btn-mini-livre" : ""),
          () => alternarLivre(e)
        ));
      }
      acoes.appendChild(botaoLista("Encerrar", "btn-mini btn-mini-no", () => recusarReceptor(e)));
    }

    li.appendChild(acoes);
    ul.appendChild(li);
  });
}

function icone(href) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", href);
  svg.appendChild(use);
  return svg;
}

function botaoLista(texto, classe, aoClicar) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = classe;
  b.textContent = texto;
  b.addEventListener("click", aoClicar);
  return b;
}

/* ============================================================
   HISTÓRICO DE ACESSOS — guardado só no navegador deste PC.
   Cada visita conta uma vez: "acesso" se a imagem chegou a ser
   liberada, "tentativa" se não. Reconexão em até 1 minuto continua a
   mesma visita, para queda de sinal não inflar a contagem.
   ============================================================ */

const HIST_CHAVE = "historico-acessos";
const HIST_MAX_REGISTROS = 1000;
const HIST_MAX_APARELHOS = 300;
const HIST_MESMA_VISITA_MS = 60000;

let hist = lerHistorico();
let histMudou = false;
let histGravadoEm = 0;

function lerHistorico() {
  try {
    const h = JSON.parse(localStorage.getItem(HIST_CHAVE) || "null");
    if (h && h.aparelhos && typeof h.aparelhos === "object" && Array.isArray(h.registros)) return h;
  } catch (e) {}
  return { aparelhos: {}, registros: [] };
}

function gravarHistorico(agora) {
  if (!histMudou || (!agora && Date.now() - histGravadoEm < 5000)) return;
  try { localStorage.setItem(HIST_CHAVE, JSON.stringify(hist)); } catch (e) {}
  histMudou = false;
  histGravadoEm = Date.now();
  if (!$("#screen-hist").classList.contains("hidden")) pintarHistorico();
}

// registro: c = código, i = início, f = fim, s = ms assistidos,
//           a = conseguiu acessar, m = motivo, x = visita encerrada
function abrirVisita(codigo) {
  const agora = Date.now();
  let ap = Object.prototype.hasOwnProperty.call(hist.aparelhos, codigo) ? hist.aparelhos[codigo] : null;

  const ultima = ap && hist.registros.filter((r) => r.c === codigo).pop();
  if (ultima && !ultima.x && agora - ultima.f < HIST_MESMA_VISITA_MS) return ultima;

  if (!ap) {
    const todos = Object.keys(hist.aparelhos);
    if (todos.length >= HIST_MAX_APARELHOS) {
      todos.sort((x, y) => hist.aparelhos[x].ultimo - hist.aparelhos[y].ultimo);
      delete hist.aparelhos[todos[0]];
    }
    ap = hist.aparelhos[codigo] = { acessos: 0, tentativas: 0, ms: 0, primeiro: agora, ultimo: agora };
  }
  const visita = { c: codigo, i: agora, f: agora, s: 0, a: false, m: "" };
  hist.registros.push(visita);
  if (hist.registros.length > HIST_MAX_REGISTROS) hist.registros.shift();
  ap.tentativas++;
  ap.ultimo = agora;
  histMudou = true;
  return visita;
}

function anotarHistorico(entry) {
  if (!entry.codigo || entry.substituido) return; // o código chega logo após a conexão
  const agora = Date.now();
  if (!entry.visita || !hist.aparelhos[entry.codigo]) {
    entry.visita = abrirVisita(entry.codigo);
    entry.histEm = agora;
  }
  const v = entry.visita;
  const ap = hist.aparelhos[entry.codigo];
  const assistindo = entry.estado === "assistindo";

  if (assistindo && !v.a) {
    v.a = true;
    ap.acessos++;
    ap.tentativas = Math.max(0, ap.tentativas - 1);
  }
  if (entry.histAssistia) {
    v.s += agora - entry.histEm;
    ap.ms += agora - entry.histEm;
  }
  entry.histAssistia = assistindo;
  entry.histEm = agora;
  v.f = agora;
  ap.ultimo = agora;
  v.m = assistindo ? "" :
    entry.motivoFim ||
    (entry.estado === "aguardando GPS" ? "não enviou a localização"
      : entry.estado === "aguardando autorização" ? "não autorizado"
      : entry.estado === "bloqueado" ? entry.detalhe || "bloqueado" : v.m);
  histMudou = true;
}

function encerrarHistorico(entry) {
  if (!entry.codigo || entry.substituido) return;
  anotarHistorico(entry);
  if (entry.motivoFim) {
    entry.visita.m = entry.motivoFim;
    entry.visita.x = true; // desconectado de propósito: a volta conta como novo acesso
  }
  gravarHistorico(true);
}

function anotarRecusado(codigo, motivo) {
  if (!codigo) return;
  const v = abrirVisita(codigo);
  v.f = Date.now();
  hist.aparelhos[codigo].ultimo = v.f;
  if (!v.a) v.m = motivo;
  histMudou = true;
  gravarHistorico(true);
}

function abrirHistorico() {
  mostrarTela("hist");
  pintarHistorico();
}

function fmtQuando(ms) {
  return new Date(ms).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

function fmtDuracao(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + " s";
  const min = Math.floor(s / 60);
  return min < 60 ? min + " min" : Math.floor(min / 60) + " h " + String(min % 60).padStart(2, "0") + " min";
}

function linhaTabela(corpo, celulas) {
  const tr = document.createElement("tr");
  celulas.forEach((texto) => {
    const td = document.createElement("td");
    td.textContent = texto; // sempre texto puro
    tr.appendChild(td);
  });
  corpo.appendChild(tr);
}

function pintarHistorico() {
  const codigos = Object.keys(hist.aparelhos)
    .sort((x, y) => hist.aparelhos[y].ultimo - hist.aparelhos[x].ultimo);
  const soma = (campo) => codigos.reduce((s, c) => s + hist.aparelhos[c][campo], 0);
  $("#h-celulares").textContent = codigos.length;
  $("#h-acessos").textContent = soma("acessos");
  $("#h-tentativas").textContent = soma("tentativas");

  $("#hist-vazio").classList.toggle("hidden", codigos.length > 0);
  $("#hist-dados").classList.toggle("hidden", !codigos.length);

  const conectados = new Set([...txViewers.values()].map((e) => e.codigo));
  const t1 = $("#hist-aparelhos");
  t1.textContent = "";
  codigos.forEach((c) => {
    const a = hist.aparelhos[c];
    linhaTabela(t1, [c, a.acessos, a.tentativas, fmtDuracao(a.ms), conectados.has(c) ? "conectado agora" : fmtQuando(a.ultimo)]);
  });

  const t2 = $("#hist-registros");
  t2.textContent = "";
  hist.registros.slice(-100).reverse().forEach((r) => {
    linhaTabela(t2, [
      fmtQuando(r.i), r.c, r.a ? "Acessou" : "Não acessou",
      r.a ? fmtDuracao(r.s) : "—", r.m || "—",
    ]);
  });
}

function baixarHistorico() {
  // aspas em tudo, e apóstrofo no que o Excel leria como fórmula
  const cel = (v) => {
    const t = String(v);
    return '"' + (/^[=+\-@]/.test(t) ? "'" : "") + t.replace(/"/g, '""') + '"';
  };
  const linhas = [["Início", "Fim", "Celular", "Resultado", "Segundos assistidos", "Motivo"]];
  hist.registros.forEach((r) => linhas.push([
    new Date(r.i).toLocaleString("pt-BR"), new Date(r.f).toLocaleString("pt-BR"),
    r.c, r.a ? "Acessou" : "Não acessou", Math.round(r.s / 1000), r.m,
  ]));
  const csv = "\ufeff" + linhas.map((l) => l.map(cel).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "historico-acessos.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function limparHistorico() {
  if (!confirm("Apagar todo o histórico de acessos deste PC? Não dá para desfazer.")) return;
  hist = { aparelhos: {}, registros: [] };
  // quem está conectado agora recomeça a contagem
  txViewers.forEach((e) => { e.visita = null; e.histAssistia = false; });
  histMudou = true;
  gravarHistorico(true);
  pintarHistorico();
}

// área marcada ou alterada em outra aba: vale na hora
window.addEventListener("storage", (ev) => {
  if (ev.key !== "area-permitida") return;
  avisarAreaNaConfig();
  if (!txAtivo) return;
  txArea = areaDoTransmissor();
  mostrarInfoArea();
  reavaliarTodos();
});

function pararTransmissor(mensagem) {
  if (!txAtivo) return;
  txAtivo = false;
  clearTimeout(txRetryTimer);
  clearInterval(txWatchdog);
  clearInterval(txMedidor);
  pintarMedicao(null);
  txViewers.forEach(removerReceptor);
  txViewers.clear();
  if (txStream) {
    txStream.getTracks().forEach((t) => t.stop());
    txStream = null;
  }
  if (txPeer) { const p = txPeer; txPeer = null; p.destroy(); }
  $("#tx-preview").srcObject = null;
  liberarWakeLock();

  iniciarReceptor();
  logRx(typeof mensagem === "string" ? mensagem : "Você parou de transmitir.");
}

async function pedirWakeLock() {
  try {
    if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
  } catch (e) {}
}
function liberarWakeLock() {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}
document.addEventListener("visibilitychange", () => {
  if (txAtivo && document.visibilityState === "visible") pedirWakeLock();
});

/* ============================================================
   BOTÕES
   ============================================================ */

$("#rx-sala-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  trocarSala($("#rx-sala-input").value);
  $("#rx-sala-form").classList.add("hidden");
});
$("#btn-rx-padrao").addEventListener("click", () => {
  trocarSala(SALA_PADRAO);
  $("#rx-sala-form").classList.add("hidden");
});
$("#btn-sala-chip").addEventListener("click", () => {
  const f = $("#rx-sala-form");
  f.classList.toggle("hidden");
  if (!f.classList.contains("hidden")) $("#rx-sala-input").focus();
});
if (!PODE_TRANSMITIR) $("#btn-rx-tx").classList.add("hidden");
$("#btn-rx-tx").addEventListener("click", virarTransmissor);
$("#btn-overlay-tx").addEventListener("click", virarTransmissor);
$("#btn-overlay-voltar").addEventListener("click", () => {
  setStatus("conectando...", "warn");
  setRxOverlay("Conectando\nProcurando a transmissão...", false, "load");
  iniciarReceptor();
});

$("#btn-rx-fullscreen").addEventListener("click", () => {
  const wrap = $("#rx-video-wrap");
  const video = $("#rx-video");
  if (document.fullscreenElement) document.exitFullscreen();
  else if (wrap.requestFullscreen) wrap.requestFullscreen();
  else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); // iPhone
});


$("#btn-overlay-gps").addEventListener("click", () => {
  $("#btn-overlay-gps").classList.add("hidden");
  setRxOverlay("Verificando sua localização\nAguarde o aviso do navegador e toque em Permitir.", false, "gps");
  rxGpsWatch = null; // força um novo watch, com o gesto do usuário
  pedirGps(true);
  clearTimeout(rxGpsGesto);
  rxGpsGesto = setTimeout(() => {
    if (!rxUltimaPos && !rxBloqueado) mostrarBotaoGps();
  }, GPS_GESTO_MS * 2);
});

$("#diag-box").addEventListener("toggle", pintarDiag);
$("#btn-diag-copiar").addEventListener("click", () => {
  const t = textoDiag();
  navigator.clipboard?.writeText(t).catch(() => {});
  $("#btn-diag-copiar").textContent = "Diagnóstico copiado";
  setTimeout(() => { $("#btn-diag-copiar").textContent = "Copiar diagnóstico"; }, 2000);
});

/* ---- configurações ---- */
$("#btn-config").addEventListener("click", () => {
  if (!$("#screen-cfg").classList.contains("hidden")) mostrarTela(telaAntesDaConfig);
  else abrirConfig();
});

document.querySelectorAll(".aba").forEach((aba) => {
  aba.addEventListener("click", () => {
    if (aba.dataset.aba === "cfg") abrirConfig();
    else if (aba.dataset.aba === "hist") abrirHistorico();
    else mostrarTela(txAtivo ? "tx" : telaAntesDaConfig);
  });
});

$("#btn-cfg-salvar").addEventListener("click", () => {
  salvarConfig(lerFormConfig());
  preencherFormConfig();
  avisoConfig("Configurações salvas.");
});

// todo campo vale assim que é alterado
["#cfg-fps", "#cfg-altura", "#cfg-mbps", "#cfg-max", "#cfg-aprovacao",
 "#cfg-encerrar", "#cfg-area", "#cfg-timeout", "#cfg-precisao"].forEach((id) => {
  $(id).addEventListener("change", () => {
    salvarConfig(lerFormConfig());
    preencherFormConfig();
    avisoConfig("Alteração aplicada.");
  });
});
["#cfg-fps", "#cfg-mbps", "#cfg-max"].forEach((id) => {
  $(id).addEventListener("input", pintarPrevisao);
});

$("#btn-cfg-padrao").addEventListener("click", () => {
  try { localStorage.removeItem("config-tx"); } catch (e) {}
  salvarConfig(configAtual());
  preencherFormConfig();
  avisoConfig("Valores do config.js restaurados.");
});

$("#cfg-livre-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const codigo = $("#cfg-livre-input").value.toUpperCase().trim().replace(/[^A-Z0-9-]/g, "");
  if (!codigo) return;
  txLivres.add(codigo);
  salvarLivres();
  txViewers.forEach((e) => {
    if (e.codigo === codigo) { e.gpsPedido = false; avaliarReceptor(e); }
  });
  $("#cfg-livre-input").value = "";
  avisoConfig("Celular " + codigo + " liberado.");
});

$("#btn-hist-csv").addEventListener("click", baixarHistorico);
$("#btn-hist-limpar").addEventListener("click", limparHistorico);

$("#btn-tx-stop").addEventListener("click", () => pararTransmissor());
$("#btn-copy-link").addEventListener("click", () => {
  const input = $("#tx-link-output");
  input.select();
  navigator.clipboard?.writeText(input.value).catch(() => {});
  logTx("Link copiado.");
});

/* ============================================================
   ZOOM NO RECEPTOR (pinça, arrastar, dois toques, rodinha)
   ============================================================ */

const ZOOM_MAX = 8;
const ZOOM_DUPLO_TOQUE = 2.5;

const zoom = { s: 1, x: 0, y: 0 };
let pinca = null;
let arrasto = null;
let ultimoToque = { t: 0, x: 0, y: 0 };

const zoomWrap = $("#rx-video-wrap");
const zoomVideo = $("#rx-video");

function limitarZoom() {
  const w = zoomWrap.clientWidth;
  const h = zoomWrap.clientHeight;
  zoom.s = Math.min(ZOOM_MAX, Math.max(1, zoom.s));
  zoom.x = Math.min(0, Math.max(w - w * zoom.s, zoom.x));
  zoom.y = Math.min(0, Math.max(h - h * zoom.s, zoom.y));
}

function aplicarZoom(suave) {
  limitarZoom();
  zoomVideo.style.transition = suave ? "transform 0.2s ease" : "none";
  zoomVideo.style.transform =
    "translate(" + zoom.x + "px," + zoom.y + "px) scale(" + zoom.s + ")";
  $("#btn-rx-zoom-reset").classList.toggle("hidden", zoom.s <= 1.01);
}

function zoomNoPonto(novaEscala, px, py, suave) {
  const cx = (px - zoom.x) / zoom.s;
  const cy = (py - zoom.y) / zoom.s;
  zoom.s = Math.min(ZOOM_MAX, Math.max(1, novaEscala));
  zoom.x = px - cx * zoom.s;
  zoom.y = py - cy * zoom.s;
  aplicarZoom(suave);
}

function resetZoom() {
  zoom.s = 1; zoom.x = 0; zoom.y = 0;
  aplicarZoom(true);
}

function pontoRelativo(ev) {
  const r = zoomWrap.getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
}
function distancia(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function meio(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }

/* ----------------------------------------------------------------
   Gestos de toque (iPhone e Android).
   Usa eventos de toque em vez de ponteiro: no Safari do iPhone,
   capturar o primeiro dedo impedia o segundo de chegar, e a pinça
   não funcionava — só sobrava o zoom do toque duplo.
   ---------------------------------------------------------------- */

function pontosDoToque(ev) {
  const r = zoomWrap.getBoundingClientRect();
  return Array.from(ev.touches).map((t) => ({ x: t.clientX - r.left, y: t.clientY - r.top }));
}

zoomWrap.addEventListener("touchstart", (ev) => {
  if (!rxAoVivo) return;
  ev.preventDefault(); // impede o zoom da própria página no iPhone
  const p = pontosDoToque(ev);

  if (p.length >= 2) {
    pinca = { dist: distancia(p[0], p[1]), s: zoom.s, x: zoom.x, y: zoom.y, meio: meio(p[0], p[1]) };
    arrasto = null;
  } else if (p.length === 1) {
    arrasto = { px: p[0].x, py: p[0].y, x: zoom.x, y: zoom.y, moveu: false };
    pinca = null;
  }
}, { passive: false });

zoomWrap.addEventListener("touchmove", (ev) => {
  if (!rxAoVivo) return;
  ev.preventDefault();
  const p = pontosDoToque(ev);

  if (p.length >= 2 && pinca) {
    const m = meio(p[0], p[1]);
    const escala = Math.min(ZOOM_MAX, Math.max(1, pinca.s * distancia(p[0], p[1]) / pinca.dist));
    const cx = (pinca.meio.x - pinca.x) / pinca.s;
    const cy = (pinca.meio.y - pinca.y) / pinca.s;
    zoom.s = escala;
    zoom.x = m.x - cx * escala;
    zoom.y = m.y - cy * escala;
    aplicarZoom(false);
  } else if (p.length === 1 && arrasto) {
    if (Math.abs(p[0].x - arrasto.px) + Math.abs(p[0].y - arrasto.py) > 4) arrasto.moveu = true;
    if (zoom.s > 1) {
      zoom.x = arrasto.x + (p[0].x - arrasto.px);
      zoom.y = arrasto.y + (p[0].y - arrasto.py);
      aplicarZoom(false);
    }
  }
}, { passive: false });

function fimDoToque(ev) {
  if (!rxAoVivo) return;
  const restantes = ev.touches ? ev.touches.length : 0;

  if (restantes >= 2) return;
  if (restantes === 1) {
    // sobrou um dedo depois da pinça: segue arrastando a partir dele
    const p = pontosDoToque(ev)[0];
    arrasto = { px: p.x, py: p.y, x: zoom.x, y: zoom.y, moveu: true };
    pinca = null;
    return;
  }

  const eraToqueSimples = arrasto && !arrasto.moveu && !pinca;
  const ponto = ev.changedTouches && ev.changedTouches[0];
  pinca = null;
  arrasto = null;

  if (eraToqueSimples && ponto) {
    const r = zoomWrap.getBoundingClientRect();
    const p = { x: ponto.clientX - r.left, y: ponto.clientY - r.top };
    const agora = Date.now();
    if (agora - ultimoToque.t < 300 &&
        Math.hypot(p.x - ultimoToque.x, p.y - ultimoToque.y) < 40) {
      if (zoom.s > 1.01) resetZoom();
      else zoomNoPonto(ZOOM_DUPLO_TOQUE, p.x, p.y, true);
      ultimoToque.t = 0;
    } else {
      ultimoToque = { t: agora, x: p.x, y: p.y };
    }
  }
}
zoomWrap.addEventListener("touchend", fimDoToque);
zoomWrap.addEventListener("touchcancel", fimDoToque);

// Safari do iPhone: bloqueia o zoom da página sobre o vídeo
["gesturestart", "gesturechange", "gestureend"].forEach((nome) => {
  zoomWrap.addEventListener(nome, (ev) => ev.preventDefault());
});

/* ---- mouse (PC) ---- */
zoomWrap.addEventListener("mousedown", (ev) => {
  if (!rxAoVivo) return;
  const r = zoomWrap.getBoundingClientRect();
  arrasto = { px: ev.clientX - r.left, py: ev.clientY - r.top, x: zoom.x, y: zoom.y, moveu: false };
});

window.addEventListener("mousemove", (ev) => {
  if (!rxAoVivo || !arrasto || zoom.s <= 1) return;
  const r = zoomWrap.getBoundingClientRect();
  const p = { x: ev.clientX - r.left, y: ev.clientY - r.top };
  if (Math.abs(p.x - arrasto.px) + Math.abs(p.y - arrasto.py) > 4) arrasto.moveu = true;
  zoom.x = arrasto.x + (p.x - arrasto.px);
  zoom.y = arrasto.y + (p.y - arrasto.py);
  aplicarZoom(false);
});

window.addEventListener("mouseup", () => { arrasto = null; });

zoomWrap.addEventListener("dblclick", (ev) => {
  if (!rxAoVivo) return;
  const r = zoomWrap.getBoundingClientRect();
  const p = { x: ev.clientX - r.left, y: ev.clientY - r.top };
  if (zoom.s > 1.01) resetZoom();
  else zoomNoPonto(ZOOM_DUPLO_TOQUE, p.x, p.y, true);
});

zoomWrap.addEventListener("wheel", (ev) => {
  if (!rxAoVivo) return;
  ev.preventDefault();
  const r = zoomWrap.getBoundingClientRect();
  zoomNoPonto(zoom.s * (ev.deltaY < 0 ? 1.15 : 1 / 1.15), ev.clientX - r.left, ev.clientY - r.top, false);
}, { passive: false });

$("#btn-rx-zoom-reset").addEventListener("click", resetZoom);
window.addEventListener("resize", () => aplicarZoom(false));
document.addEventListener("fullscreenchange", () => resetZoom());

/* ============================================================
   INÍCIO
   ============================================================ */

(function init() {
  aplicarConfig(configAtual());
  txLivres = carregarLivres();
  if (PODE_TRANSMITIR) $("#btn-config").classList.remove("hidden");

  if (EH_APP_EMBUTIDO) {
    logRx("Esta página está aberta dentro de outro aplicativo. Para a localização e o vídeo funcionarem no iPhone, abra o link no Safari (menu ··· → Abrir no Safari).");
  }
  const params = new URLSearchParams(window.location.search);
  salaAtual = (params.get("id") || params.get("sala") || SALA_PADRAO).trim();
  iniciarReceptor();
})();

window.addEventListener("beforeunload", () => {
  rxAtivo = false;
  if (txAtivo) txViewers.forEach(encerrarHistorico);
  txAtivo = false;
  pararGpsRx();
  if (txPeer) txPeer.destroy();
  if (rxPeer) rxPeer.destroy();
});

/* ---- fallback do logo (sem onerror inline, por causa da CSP) ---- */
(function logoFallback() {
  const img = $("#brand-logo");
  if (!img) return;
  img.addEventListener("error", () => {
    img.parentNode.remove();
    const nome = $("#brand-nome");
    if (nome) nome.classList.remove("hidden");
  });
})();

/* ---- proteção contra enquadramento em outro site (clickjacking) ----
   O GitHub Pages não permite definir cabeçalhos HTTP, então a checagem
   é feita aqui: se a página for aberta dentro de um iframe de outro
   site, o conteúdo não é exibido. ---- */
(function antiEnquadramento() {
  try {
    if (window.top !== window.self) {
      document.documentElement.textContent =
        "Esta página não pode ser exibida dentro de outro site.";
      window.top.location = window.self.location;
    }
  } catch (e) {
    document.documentElement.textContent =
      "Esta página não pode ser exibida dentro de outro site.";
  }
})();
