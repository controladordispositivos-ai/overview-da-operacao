/* ============================================================
   CONFIGURAÇÃO — edite aqui
   ============================================================ */

// Nome da sala padrão. Use algo longo e pouco óbvio: o servidor de
// sinalização é público e o nome da sala é o primeiro filtro de acesso.
const SALA_PADRAO = "vale-overview-7k3q9m";

/* ---------------- Controles de acesso ----------------
   Estes são os valores iniciais. Na tela do transmissor, a aba
   "Configurações" muda todos eles sem mexer no código, e guarda a
   escolha no navegador daquele PC.
   ------------------------------------------------------- */
const SEG = {
  // true = o operador autoriza cada aparelho novo, um por um.
  // false = qualquer celular com o link entra direto.
  EXIGIR_APROVACAO: false,

  // Depois de autorizado, o aparelho é lembrado enquanto a transmissão
  // estiver no ar (não pede autorização de novo se a conexão cair).
  LEMBRAR_APROVACAO: true,

  // Máximo de aparelhos recebendo ao mesmo tempo.
  // O limite prático é a internet de subida e o processador do PC:
  // cada celular recebe seu próprio fluxo de vídeo.
  MAX_RECEPTORES: 25,

  // Aparelhos liberados para assistir de qualquer lugar, sem a
  // checagem de GPS. Use o código que aparece na tela do celular
  // (e na lista de receptores do transmissor), ex: ["A7K2M9"].
  // Também dá para liberar pelo botão "Sem GPS" na lista.
  APARELHOS_LIVRES: [],

  // Desconecta cada celular depois deste tempo assistindo, em minutos.
  // 0 = sem limite. A transmissão do PC nunca se encerra sozinha.
  TEMPO_CELULAR_MIN: 240,

  // Limite de mensagens por minuto que cada receptor pode enviar.
  // Acima disso o aparelho é desconectado (proteção contra inundação).
  MSG_MAX_POR_MIN: 120,
};

/* ---------------- Imagem enviada ---------------- */
// Também muda pela aba "Configurações", na hora, sem derrubar ninguém.
const VIDEO = {
  // Quadros por segundo enviados (1 a 30)
  FPS: 10,

  // Altura máxima da imagem em pixels: 1080, 900, 720, 540...
  // 0 = tamanho original da tela. Reduzir borra as letras pequenas.
  ALTURA: 0,

  // Teto de consumo por celular, em Mbps (0.2 a 20).
  // É um limite: tela parada gasta bem menos do que isso.
  MBPS: 3,
};

/* ---------------- Restrição por área (GPS) ---------------- */
// O vídeo só é enviado a receptores DENTRO da área.
// Atenção: é controle de uso, não barreira de segurança — ver a nota
// técnica. A posição é informada pelo próprio aparelho.
const GPS = {
  // true = exige GPS dos receptores | false = sem restrição
  ATIVO: true,

  // Polígono da área permitida: [[latitude, longitude], ...]
  // Desenhe a área em area.html e cole aqui o código gerado.
  // Vazio = restrição desligada (mesmo com ATIVO: true).
  AREA: [],

  // Precisão mínima aceita (metros). Leitura pior que isso = bloqueado.
  PRECISAO_MAX_M: 60,

  // De quanto em quanto tempo o receptor reenvia a posição
  INTERVALO_MS: 5000,

  // Sem posição nova por esse tempo = bloqueado
  TIMEOUT_MS: 20000,
};
