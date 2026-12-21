/* ============================================================
     Editor da área permitida (polígono lat/lng)
     ============================================================ */
  const $ = (s) => document.querySelector(s);

  // ---------- mapa ----------
  const satelite = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 20, maxNativeZoom: 19, attribution: "Imagens © Esri" }
  );
  const ruas = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 20, maxNativeZoom: 19, attribution: "© OpenStreetMap",
  });

  const mapa = L.map("mapa", { layers: [satelite] }).setView([-20.27, -40.30], 12);
  L.control.layers({ "Satélite": satelite, "Ruas": ruas }).addTo(mapa);
  L.control.scale({ imperial: false }).addTo(mapa);

  // ---------- estado ----------
  let pontos = []; // [[lat, lng], ...]
  let marcadores = [];
  let fechada = false; // a área só vale depois de fechar no primeiro ponto
  const poligono = L.polygon([], {
    color: "#ecb11f", weight: 3, fillColor: "#007e7a", fillOpacity: 0.25,
  }).addTo(mapa);
  const linha = L.polyline([], {
    color: "#ecb11f", weight: 3, dashArray: "6 5",
  }).addTo(mapa);
  let marcadorEu = null;
  let circuloEu = null;

  function icone(n, primeiroAberto) {
    const classe = primeiroAberto ? "num-vertice num-primeiro" : "num-vertice";
    return L.divIcon({
      className: "",
      html: '<div class="' + classe + '">' + n + "</div>",
      iconSize: primeiroAberto ? [30, 30] : [22, 22],
      iconAnchor: primeiroAberto ? [15, 15] : [11, 11],
    });
  }

  function podeFechar() {
    return !fechada && pontos.length >= 3;
  }

  function fecharArea() {
    if (!podeFechar()) return;
    fechada = true;
    redesenhar();
  }

  function reabrirArea() {
    if (!fechada) return;
    fechada = false;
    redesenhar();
  }

  function redesenhar() {
    marcadores.forEach((m) => mapa.removeLayer(m));
    marcadores = pontos.map((p, i) => {
      const primeiroAberto = i === 0 && podeFechar();
      const m = L.marker(p, { draggable: true, icon: icone(i + 1, primeiroAberto) }).addTo(mapa);

      if (primeiroAberto) {
        m.bindTooltip("Clique aqui para fechar a área", { direction: "top", offset: [0, -14] });
      }

      m.on("drag", (ev) => {
        const ll = ev.target.getLatLng();
        pontos[i] = [arred(ll.lat), arred(ll.lng)];
        desenharContorno();
        atualizarTextos();
      });
      m.on("dragend", redesenhar);

      m.on("click", (ev) => {
        L.DomEvent.stop(ev); // não deixa o clique virar um ponto novo
        if (primeiroAberto) {
          fecharArea();
          return;
        }
        if (confirm("Remover o ponto " + (i + 1) + "?")) {
          pontos.splice(i, 1);
          if (pontos.length < 3) fechada = false;
          redesenhar();
        }
      });
      return m;
    });
    desenharContorno();
    atualizarTextos();
  }

  function desenharContorno() {
    if (fechada) {
      poligono.setLatLngs(pontos);
      linha.setLatLngs([]);
    } else {
      poligono.setLatLngs([]);
      linha.setLatLngs(pontos);
    }
  }

  function arred(v) { return Math.round(v * 1e6) / 1e6; } // ~10 cm

  function adicionarPonto(lat, lng) {
    if (fechada) return; // área pronta: reabra para continuar marcando
    pontos.push([arred(lat), arred(lng)]);
    redesenhar();
  }

  // ---------- medidas ----------
  function paraMetros(lat0) {
    const R = 6371000;
    return { kx: Math.cos((lat0 * Math.PI) / 180) * (Math.PI / 180) * R, ky: (Math.PI / 180) * R };
  }
  function areaM2(pts) {
    if (pts.length < 3) return 0;
    const { kx, ky } = paraMetros(pts[0][0]);
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      a += (pts[j][1] * kx) * (pts[i][0] * ky) - (pts[i][1] * kx) * (pts[j][0] * ky);
    }
    return Math.abs(a / 2);
  }
  function perimetroM(pts) {
    if (pts.length < 2) return 0;
    let p = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      p += mapa.distance(pts[i], pts[j]);
    }
    return p;
  }
  function dentroDoPoligono(lat, lng, pol) {
    let dentro = false;
    for (let i = 0, j = pol.length - 1; i < pol.length; j = i++) {
      const [yi, xi] = pol[i], [yj, xj] = pol[j];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) dentro = !dentro;
    }
    return dentro;
  }

  function atualizarTextos() {
    const a = areaM2(pontos);
    const medidas = $("#medidas");

    if (!pontos.length) {
      medidas.textContent = "Clique no mapa para marcar o primeiro canto da área.";
    } else if (pontos.length < 3) {
      medidas.textContent = pontos.length + " ponto(s) — marque pelo menos 3 cantos.";
    } else if (!fechada) {
      medidas.textContent = pontos.length + " pontos · falta fechar: clique no ponto 1 (o maior).";
    } else {
      medidas.textContent = pontos.length + " pontos · área ≈ " +
        (a > 10000 ? (a / 10000).toFixed(2) + " ha" : Math.round(a) + " m²") +
        " · perímetro ≈ " + Math.round(perimetroM(pontos)) + " m";
    }
    medidas.className = "medidas" + (fechada ? " medidas-ok" : "");

    $("#btn-fechar").classList.toggle("hidden", !podeFechar());
    $("#btn-reabrir").classList.toggle("hidden", !fechada);

    const linhas = pontos.map((p) => "    [" + p[0].toFixed(6) + ", " + p[1].toFixed(6) + "]").join(",\n");
    $("#codigo").value = fechada
      ? "  AREA: [\n" + linhas + ",\n  ],"
      : "// feche a área clicando no ponto 1";
  }

  // ---------- GPS ----------
  function lerGps() {
    return new Promise((ok, falha) => {
      if (!("geolocation" in navigator)) return falha(new Error("Sem suporte a localização"));
      navigator.geolocation.getCurrentPosition(ok, falha, {
        enableHighAccuracy: true, maximumAge: 0, timeout: 20000,
      });
    });
  }

  function mostrarEu(pos) {
    const ll = [pos.coords.latitude, pos.coords.longitude];
    if (marcadorEu) mapa.removeLayer(marcadorEu);
    if (circuloEu) mapa.removeLayer(circuloEu);
    circuloEu = L.circle(ll, { radius: pos.coords.accuracy, color: "#2fb866", weight: 1, fillOpacity: 0.15 }).addTo(mapa);
    marcadorEu = L.circleMarker(ll, { radius: 7, color: "#fff", weight: 2, fillColor: "#2fb866", fillOpacity: 1 })
      .addTo(mapa).bindTooltip("Você (±" + Math.round(pos.coords.accuracy) + " m)");
    return ll;
  }

  function erroGps(e) {
    const msgs = { 1: "Permissão de localização negada.", 2: "Localização indisponível (ligue o GPS).", 3: "GPS demorou para responder." };
    return msgs[e.code] || e.message;
  }

  $("#btn-minha-pos-add").addEventListener("click", async () => {
    const btn = $("#btn-minha-pos-add");
    btn.disabled = true; btn.textContent = "Lendo GPS...";
    try {
      const pos = await lerGps();
      const ll = mostrarEu(pos);
      const prec = Math.round(pos.coords.accuracy);
      if (prec > GPS.PRECISAO_MAX_M &&
          !confirm("Precisão ruim agora (±" + prec + " m). Adicionar mesmo assim?")) return;
      adicionarPonto(ll[0], ll[1]);
      mapa.setView(ll, Math.max(mapa.getZoom(), 17));
    } catch (e) {
      alert(erroGps(e));
    } finally {
      btn.disabled = false; btn.textContent = "Adicionar minha posição atual";
    }
  });

  $("#btn-ir-minha").addEventListener("click", async () => {
    try {
      const pos = await lerGps();
      mapa.setView(mostrarEu(pos), 18);
    } catch (e) { alert(erroGps(e)); }
  });

  $("#btn-testar").addEventListener("click", async () => {
    const r = $("#resultado-teste");
    if (!fechada) { r.textContent = "Feche a área clicando no ponto 1 antes de testar."; r.className = "resultado ruim"; return; }
    r.textContent = "Lendo GPS..."; r.className = "resultado";
    try {
      const pos = await lerGps();
      mostrarEu(pos);
      const prec = Math.round(pos.coords.accuracy);
      const dentro = dentroDoPoligono(pos.coords.latitude, pos.coords.longitude, pontos);
      const precOk = prec <= GPS.PRECISAO_MAX_M;
      r.textContent =
        (dentro ? "✅ Dentro da área" : "❌ Fora da área") + "\n" +
        (precOk ? "✅" : "⚠️") + " Precisão ±" + prec + " m (limite ±" + GPS.PRECISAO_MAX_M + " m)\n" +
        (dentro && precOk ? "Este aparelho seria LIBERADO." : "Este aparelho seria BLOQUEADO.");
      r.className = "resultado " + (dentro && precOk ? "ok" : "ruim");
    } catch (e) {
      r.textContent = erroGps(e); r.className = "resultado ruim";
    }
  });

  // ---------- ações ----------
  mapa.on("click", (ev) => adicionarPonto(ev.latlng.lat, ev.latlng.lng));
  $("#btn-desfazer").addEventListener("click", () => {
    if (fechada) { fechada = false; redesenhar(); return; } // primeiro reabre
    pontos.pop();
    redesenhar();
  });
  $("#btn-fechar").addEventListener("click", fecharArea);
  $("#btn-reabrir").addEventListener("click", reabrirArea);
  $("#btn-limpar").addEventListener("click", () => {
    if (pontos.length && confirm("Apagar todos os pontos?")) { pontos = []; fechada = false; redesenhar(); }
  });

  $("#form-ir").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const nums = $("#ir-coord").value.match(/-?\d+(?:[.,]\d+)?/g);
    if (!nums || nums.length < 2) return alert("Cole no formato: -20.2856, -40.2420");
    const lat = parseFloat(nums[0].replace(",", ".")), lng = parseFloat(nums[1].replace(",", "."));
    mapa.setView([lat, lng], 17);
  });

  $("#btn-salvar-local").addEventListener("click", () => {
    const m = $("#msg-salvar");
    if (!fechada) { m.textContent = "Feche a área clicando no ponto 1 antes de salvar."; m.className = "resultado ruim"; return; }
    localStorage.setItem("area-permitida", JSON.stringify(pontos));
    m.textContent = "✅ Área salva neste navegador. Pare e inicie a transmissão de novo para aplicar.";
    m.className = "resultado ok";
  });

  $("#btn-apagar-local").addEventListener("click", () => {
    localStorage.removeItem("area-permitida");
    const m = $("#msg-salvar");
    m.textContent = "Área local apagada. O transmissor volta a usar a do config.js.";
    m.className = "resultado";
  });

  $("#btn-copiar").addEventListener("click", () => {
    const t = $("#codigo");
    t.select();
    navigator.clipboard?.writeText(t.value).catch(() => {});
    $("#msg-salvar").textContent = "Código copiado. Cole no config.js substituindo a linha AREA: [],";
    $("#msg-salvar").className = "resultado ok";
  });

  // ---------- carrega a área existente ----------
  (function carregar() {
    let inicial = [];
    try { inicial = JSON.parse(localStorage.getItem("area-permitida") || "[]"); } catch (e) {}
    if (!Array.isArray(inicial) || inicial.length < 3) inicial = Array.isArray(GPS.AREA) ? GPS.AREA : [];
    pontos = inicial.map((p) => [Number(p[0]), Number(p[1])]);
    fechada = pontos.length >= 3;
    redesenhar();
    if (pontos.length >= 3) mapa.fitBounds(poligono.getBounds(), { padding: [40, 40] });
  })();

/* fallback do logo (sem onerror inline, por causa da CSP) */
(function logoFallback() {
  const img = document.getElementById("brand-logo");
  if (!img) return;
  img.addEventListener("error", () => {
    img.parentNode.remove();
    const nome = document.getElementById("brand-nome");
    if (nome) nome.classList.remove("hidden");
  });
})();
