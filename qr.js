/* ============================================================
   qr.js — gerador de QR code local (sem internet, sem terceiros)

   Modo byte, nível de correção M, versões 1 a 10.
   Uso: QR.desenhar(canvas, texto)  →  true/false

   Existe para que o link da sala NÃO seja enviado a nenhum
   serviço externo de geração de QR code.
   ============================================================ */

const QR = (() => {
  "use strict";

  // [codewords de correção por bloco, blocos g1, dados g1, blocos g2, dados g2]
  const TABELA_M = {
    1: [10, 1, 16, 0, 0],
    2: [16, 1, 28, 0, 0],
    3: [26, 1, 44, 0, 0],
    4: [18, 2, 32, 0, 0],
    5: [24, 2, 43, 0, 0],
    6: [16, 4, 27, 0, 0],
    7: [18, 4, 31, 0, 0],
    8: [22, 2, 38, 2, 39],
    9: [22, 3, 36, 2, 37],
    10: [26, 4, 43, 1, 44],
  };

  const ALINHAMENTO = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  };

  // ---------- aritmética de Galois GF(256) ----------
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function iniciarGalois() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

  function polinomioGerador(grau) {
    let g = [1];
    for (let i = 0; i < grau; i++) {
      const novo = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) {
        novo[j] ^= mul(g[j], EXP[i]);
        novo[j + 1] ^= g[j];
      }
      g = novo;
    }
    return g.reverse(); // g[0] = coeficiente líder (polinômio mônico)
  }

  function correcao(dados, qtd) {
    const g = polinomioGerador(qtd);
    const resto = new Array(qtd).fill(0);
    for (let i = 0; i < dados.length; i++) {
      const fator = dados[i] ^ resto[0];
      resto.shift();
      resto.push(0);
      if (fator !== 0) {
        for (let j = 0; j < qtd; j++) resto[j] ^= mul(g[j + 1], fator);
      }
    }
    return resto;
  }

  // ---------- montagem dos codewords ----------
  function paraBytes(texto) {
    return Array.from(new TextEncoder().encode(texto));
  }

  function capacidadeDados(versao) {
    const [ec, b1, d1, b2, d2] = TABELA_M[versao];
    return b1 * d1 + b2 * d2;
  }

  function escolherVersao(qtdBytes) {
    for (let v = 1; v <= 10; v++) {
      const bitsContador = v <= 9 ? 8 : 16;
      const bitsNecessarios = 4 + bitsContador + qtdBytes * 8;
      if (bitsNecessarios <= capacidadeDados(v) * 8) return v;
    }
    return 0; // não cabe
  }

  function montarCodewords(bytes, versao) {
    const bits = [];
    const push = (valor, qtd) => {
      for (let i = qtd - 1; i >= 0; i--) bits.push((valor >> i) & 1);
    };

    push(0b0100, 4);                       // modo byte
    push(bytes.length, versao <= 9 ? 8 : 16);
    bytes.forEach((b) => push(b, 8));

    const totalDados = capacidadeDados(versao);
    const maxBits = totalDados * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0); // terminador
    while (bits.length % 8 !== 0) bits.push(0);

    const dados = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dados.push(b);
    }
    const preenchimento = [0xec, 0x11];
    let k = 0;
    while (dados.length < totalDados) dados.push(preenchimento[k++ % 2]);

    // divide em blocos, calcula a correção e intercala
    const [qtdEc, b1, d1, b2, d2] = TABELA_M[versao];
    const blocosDados = [];
    const blocosEc = [];
    let pos = 0;
    for (let i = 0; i < b1 + b2; i++) {
      const tam = i < b1 ? d1 : d2;
      const bloco = dados.slice(pos, pos + tam);
      pos += tam;
      blocosDados.push(bloco);
      blocosEc.push(correcao(bloco, qtdEc));
    }

    const saida = [];
    const maxDados = Math.max(d1, d2);
    for (let i = 0; i < maxDados; i++) {
      for (const bloco of blocosDados) if (i < bloco.length) saida.push(bloco[i]);
    }
    for (let i = 0; i < qtdEc; i++) {
      for (const bloco of blocosEc) saida.push(bloco[i]);
    }
    return saida;
  }

  // ---------- matriz ----------
  function novaMatriz(tamanho) {
    const m = [];
    for (let i = 0; i < tamanho; i++) m.push(new Array(tamanho).fill(null));
    return m;
  }

  function colocarPadroes(m, versao) {
    const n = m.length;

    const finder = (linha, coluna) => {
      for (let i = -1; i <= 7; i++) {
        for (let j = -1; j <= 7; j++) {
          const r = linha + i, c = coluna + j;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          if (i < 0 || i > 6 || j < 0 || j > 6) {
            m[r][c] = 0; // separador branco em volta
          } else {
            const borda = i === 0 || i === 6 || j === 0 || j === 6;
            const centro = i >= 2 && i <= 4 && j >= 2 && j <= 4;
            m[r][c] = borda || centro ? 1 : 0;
          }
        }
      }
    };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);

    for (let i = 8; i < n - 8; i++) {
      const v = i % 2 === 0 ? 1 : 0;
      m[6][i] = v;
      m[i][6] = v;
    }

    const centros = ALINHAMENTO[versao];
    for (const r of centros) {
      for (const c of centros) {
        // os três cantos com finder não levam padrão de alinhamento
        if (r <= 8 && c <= 8) continue;
        if (r <= 8 && c >= n - 9) continue;
        if (r >= n - 9 && c <= 8) continue;
        for (let i = -2; i <= 2; i++) {
          for (let j = -2; j <= 2; j++) {
            const borda = Math.max(Math.abs(i), Math.abs(j));
            m[r + i][c + j] = borda === 1 ? 0 : 1;
          }
        }
      }
    }

    m[n - 8][8] = 1; // módulo sempre escuro

    // reserva área do formato
    for (let i = 0; i < 9; i++) {
      if (m[8][i] === null) m[8][i] = 0;
      if (m[i][8] === null) m[i][8] = 0;
    }
    for (let i = 0; i < 8; i++) {
      if (m[8][n - 1 - i] === null) m[8][n - 1 - i] = 0;
      if (m[n - 1 - i][8] === null) m[n - 1 - i][8] = 0;
    }

    // reserva área da versão (7 em diante)
    if (versao >= 7) {
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 3; j++) {
          m[i][n - 11 + j] = 0;
          m[n - 11 + j][i] = 0;
        }
      }
    }
  }

  function ehReservado(m, linha, coluna, versao) {
    const n = m.length;
    if (linha === 6 || coluna === 6) return true;                       // timing
    if (linha < 9 && coluna < 9) return true;                           // finder + formato
    if (linha < 9 && coluna >= n - 8) return true;
    if (linha >= n - 8 && coluna < 9) return true;
    if (versao >= 7) {
      if (linha < 6 && coluna >= n - 11 && coluna < n - 8) return true; // versão
      if (coluna < 6 && linha >= n - 11 && linha < n - 8) return true;
    }
    for (const r of ALINHAMENTO[versao]) {
      for (const c of ALINHAMENTO[versao]) {
        if (r <= 8 && c <= 8) continue;
        if (r <= 8 && c >= n - 9) continue;
        if (r >= n - 9 && c <= 8) continue;
        if (Math.abs(linha - r) <= 2 && Math.abs(coluna - c) <= 2) return true;
      }
    }
    return false;
  }

  function colocarDados(m, codewords, versao) {
    const n = m.length;
    const bits = [];
    codewords.forEach((b) => {
      for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
    });

    let idx = 0;
    let subindo = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--; // pula a coluna de timing
      for (let passo = 0; passo < n; passo++) {
        const linha = subindo ? n - 1 - passo : passo;
        for (let d = 0; d < 2; d++) {
          const coluna = col - d;
          if (ehReservado(m, linha, coluna, versao)) continue;
          m[linha][coluna] = idx < bits.length ? bits[idx++] : 0;
        }
      }
      subindo = !subindo;
    }
  }

  const MASCARAS = [
    (i, j) => (i + j) % 2 === 0,
    (i) => i % 2 === 0,
    (i, j) => j % 3 === 0,
    (i, j) => (i + j) % 3 === 0,
    (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
    (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
    (i, j) => ((((i * j) % 2) + ((i * j) % 3)) % 2) === 0,
    (i, j) => ((((i + j) % 2) + ((i * j) % 3)) % 2) === 0,
  ];

  function aplicarMascara(m, versao, mascara) {
    const n = m.length;
    const saida = m.map((linha) => linha.slice());
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (ehReservado(m, i, j, versao)) continue;
        if (MASCARAS[mascara](i, j)) saida[i][j] ^= 1;
      }
    }
    return saida;
  }

  function bitsFormato(mascara) {
    // nível M = 00
    let valor = (0b00 << 3) | mascara;
    let resto = valor << 10;
    for (let i = 14; i >= 10; i--) {
      if ((resto >> i) & 1) resto ^= 0x537 << (i - 10);
    }
    return ((valor << 10) | resto) ^ 0x5412;
  }

  function bitsVersao(versao) {
    let resto = versao << 12;
    for (let i = 17; i >= 12; i--) {
      if ((resto >> i) & 1) resto ^= 0x1f25 << (i - 12);
    }
    return (versao << 12) | resto;
  }

  function escreverFormato(m, mascara) {
    const n = m.length;
    const f = bitsFormato(mascara);
    const bit = (i) => (f >> i) & 1; // bit 14 = mais significativo

    // cópia 1: canto superior esquerdo, do bit 14 ao bit 0
    const posicoes = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    posicoes.forEach(([r, c], i) => { m[r][c] = bit(14 - i); });

    // cópia 2: bits 14..8 na coluna 8 (de baixo para cima), bits 7..0 na linha 8
    for (let i = 0; i <= 6; i++) m[n - 1 - i][8] = bit(14 - i);
    for (let i = 0; i <= 7; i++) m[8][n - 8 + i] = bit(7 - i);

    m[n - 8][8] = 1; // módulo sempre escuro
  }

  function escreverVersao(m, versao) {
    if (versao < 7) return;
    const n = m.length;
    const v = bitsVersao(versao);
    for (let i = 0; i < 18; i++) {
      const b = (v >> i) & 1;
      const linha = Math.floor(i / 3);
      const coluna = i % 3;
      m[linha][n - 11 + coluna] = b;
      m[n - 11 + coluna][linha] = b;
    }
  }

  function penalidade(m) {
    const n = m.length;
    let total = 0;

    // regra 1: sequências de 5 ou mais
    for (let i = 0; i < n; i++) {
      for (const ehLinha of [true, false]) {
        let cor = -1, seq = 0;
        for (let j = 0; j < n; j++) {
          const v = ehLinha ? m[i][j] : m[j][i];
          if (v === cor) seq++;
          else { if (seq >= 5) total += seq - 2; cor = v; seq = 1; }
        }
        if (seq >= 5) total += seq - 2;
      }
    }

    // regra 2: blocos 2x2
    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < n - 1; j++) {
        const v = m[i][j];
        if (v === m[i][j + 1] && v === m[i + 1][j] && v === m[i + 1][j + 1]) total += 3;
      }
    }

    // regra 3: padrão 1:1:3:1:1 com área clara
    const alvo1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const alvo2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    const casa = (arr, alvo) => alvo.every((v, k) => arr[k] === v);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= n - 11; j++) {
        const linha = [], coluna = [];
        for (let k = 0; k < 11; k++) { linha.push(m[i][j + k]); coluna.push(m[j + k][i]); }
        if (casa(linha, alvo1) || casa(linha, alvo2)) total += 40;
        if (casa(coluna, alvo1) || casa(coluna, alvo2)) total += 40;
      }
    }

    // regra 4: proporção de módulos escuros
    let escuros = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) escuros += m[i][j];
    const porcento = (escuros * 100) / (n * n);
    total += Math.floor(Math.abs(porcento - 50) / 5) * 10;

    return total;
  }

  // ---------- API ----------
  function gerar(texto, mascaraFixa) {
    const bytes = paraBytes(texto);
    const versao = escolherVersao(bytes.length);
    if (!versao) return null; // texto longo demais

    const codewords = montarCodewords(bytes, versao);
    const n = versao * 4 + 17;
    const base = novaMatriz(n);
    colocarPadroes(base, versao);
    colocarDados(base, codewords, versao);

    let melhor = null, melhorNota = Infinity;
    for (let mascara = 0; mascara < 8; mascara++) {
      if (mascaraFixa !== undefined && mascara !== mascaraFixa) continue;
      const m = aplicarMascara(base, versao, mascara);
      escreverFormato(m, mascara);
      escreverVersao(m, versao);
      const nota = penalidade(m);
      if (nota < melhorNota) { melhorNota = nota; melhor = m; }
    }
    return melhor;
  }

  function desenhar(canvas, texto, opcoes) {
    const m = gerar(texto);
    if (!m) return false;

    const margem = (opcoes && opcoes.margem) || 4;
    const n = m.length;
    const total = n + margem * 2;
    const escala = Math.max(1, Math.floor(((opcoes && opcoes.tamanho) || 240) / total));

    canvas.width = canvas.height = total * escala;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = (opcoes && opcoes.fundo) || "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = (opcoes && opcoes.cor) || "#0b1414";
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (m[i][j]) ctx.fillRect((j + margem) * escala, (i + margem) * escala, escala, escala);
      }
    }
    return true;
  }

  return { gerar, desenhar };
})();

if (typeof module !== "undefined") module.exports = QR;
