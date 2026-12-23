# Transmissão de Tela

App web simples para transmitir a tela de um PC (o **transmissor**) para um ou mais PCs **receptores**, direto pelo navegador — sem precisar instalar nada e sem precisar de servidor próprio. Usa WebRTC através da biblioteca [PeerJS](https://peerjs.com/) (que usa o servidor público de sinalização deles só para "apresentar" os dois lados um ao outro; o vídeo em si vai direto de PC para PC).

## Como funciona

- O **Transmissor** abre uma "sala" com um ID (nome) e compartilha a tela (ou uma janela/aba específica) usando `getDisplayMedia`.
- O(s) **Receptor(es)** entram com o mesmo ID da sala e recebem o vídeo em tempo real.
- Pode ter vários receptores ao mesmo tempo assistindo o mesmo transmissor.
- Se o transmissor clicar em "Parar compartilhamento" pelo próprio navegador, a transmissão encerra automaticamente dos dois lados.

## Como usar

Um link só para todos: `https://SEU-USUARIO.github.io/SEU-REPOSITORIO/`

1. Todo mundo que abre o link entra como **receptor** da sala e fica aguardando.
2. No PC que vai mostrar o programa, clique em **"🖥️ Transmitir minha tela"** e escolha a tela/janela.
3. Todos os outros que estão com o link aberto (ou que abrirem depois) passam a ver a tela automaticamente.
4. **Parar transmissão** faz esse PC voltar a ser receptor; outro pode assumir a transmissão.

- Só um transmissor por sala. Se já tiver alguém transmitindo, o botão avisa.
- Para corrigir o nome da sala, digite no campo de cima e clique em **Conectar** (ou **↺ Padrão**).
- O nome fixo da sala fica na constante `SALA_PADRAO` no topo do `app.js` — use algo pouco óbvio, porque o servidor de sinalização do PeerJS é público.
- Outra sala por link: `...?id=nome-da-sala`.

## Configurações (aba no transmissor)

Tudo abaixo muda pela aba **Configurações**, na tela do transmissor (ou no botão de engrenagem, no topo), sem mexer no código. A escolha fica salva no navegador daquele PC; os valores do `config.js` são só o ponto de partida.

| Ajuste | O que faz |
| --- | --- |
| Quadros por segundo (FPS) | 1 a 30 (padrão 10). Vale na hora. |
| Resolução | Original da tela (padrão) até 360p. Reduzir borra as letras pequenas. Vale na hora. |
| Teto de consumo por celular | 0,2 a 20 Mbps (padrão 3). É um limite, não um gasto fixo. Vale na hora. |
| Máximo de celulares ao mesmo tempo | 1 a 50. Cada celular recebe seu próprio fluxo, então o limite real é o upload e o processador do PC. |
| Pedir autorização para cada celular novo | Desligado (padrão): quem tem o link entra direto. Ligado: cada aparelho espera o operador clicar em Autorizar. |
| Desconectar cada celular após | Em minutos; 0 desliga o limite. Conta de quando o celular começou a assistir. Ele volta tocando em "Assistir de novo". O PC continua transmitindo. |
| Exigir que o celular esteja dentro da área | Liga ou desliga a checagem por GPS para todos, menos os liberados. |
| Tempo sem sinal de GPS até cortar a imagem | Em segundos. Só tem efeito com a área marcada. |
| Precisão mínima aceita do GPS | Em metros. Leitura pior que isso conta como fora da área. |
| Celulares liberados sem GPS | Lista de códigos que acessam de qualquer lugar. |

**Medição ao vivo:** as duas abas do transmissor mostram o upload total, o consumo por celular, o FPS e a resolução que estão saindo de verdade, e avisam se o processador ou a internet está limitando.

**Celulares com acesso livre:** cada celular mostra um código fixo de 6 caracteres (em "Diagnóstico da conexão", e na tela de espera). Para liberar, digite o código na aba Configurações, ou clique em **Sem GPS** ao lado do aparelho na lista de receptores. Para valer em qualquer PC que transmita, coloque os códigos em `SEG.APARELHOS_LIVRES` no `config.js`.

## Histórico de acessos

A aba **Histórico** mostra, por celular, quantas vezes acessou, quantas tentou sem conseguir, o tempo assistindo e a última vez, além das últimas 100 visitas com o motivo. Dá para baixar em CSV e limpar.

- Fica só no navegador do PC transmissor (até 1000 visitas e 300 celulares).
- Reconexão em até 1 minuto conta como a mesma visita.
- O código identifica o navegador do celular, não a pessoa.
- Tentativas com a transmissão desligada não são registradas.

## Restrição por área (GPS)

O vídeo só é enviado para receptores **dentro da área permitida** (ex: dentro da indústria).

1. Abra `area.html` (ou o link "🗺️ Marcar / editar a área permitida" na tela do transmissor).
2. Na vista de satélite, clique nos cantos da área, um em seguida do outro. Ou vá ao local com o celular, ande pelo perímetro e toque em **"📍 Adicionar minha posição atual"** em cada canto.
3. Salve de um destes jeitos:
   - **"💾 Usar neste navegador"**: vale só para o PC transmissor onde você salvou.
   - **"📋 Copiar código"** e colar no `config.js`, no lugar de `AREA: [],`. Depois faça o push no GitHub. Assim vale para qualquer PC que transmitir.
4. A área só fecha quando você clicar de volta no **ponto 1** (o marcador maior). Até lá a linha fica tracejada e aberta, o que permite contornar com calma. Use **Reabrir para editar** se precisar continuar.
5. Use **"Estou dentro da área?"** para testar com o celular no local.

Como funciona: o receptor manda a posição do GPS a cada 5 s. O transmissor confere se o ponto está dentro do polígono e se a precisão é melhor que `PRECISAO_MAX_M`. Se estiver fora, com GPS fraco ou sem enviar posição há mais de 20 s, o vídeo é cortado. Quando a posição volta a ficar válida, o vídeo volta sozinho. A tela do transmissor mostra o status de cada receptor (🟢 assistindo / 🔴 bloqueado / 🟡 aguardando GPS).

Ajustes no `config.js`: `GPS.ATIVO`, `GPS.AREA`, `GPS.PRECISAO_MAX_M`, `GPS.INTERVALO_MS`, `GPS.TIMEOUT_MS`.

**Limitações:**
- **PCs como receptores** normalmente não têm GPS. A localização deles vem do Wi-Fi/IP, com precisão ruim, e por isso costumam ser bloqueados. Se precisar, aumente `PRECISAO_MAX_M` (ao custo de aceitar leituras menos precisas).
- O celular precisa manter a página aberta na tela. Com a tela apagada, o GPS para e o vídeo é cortado até a pessoa voltar.
- **Não é uma barreira de segurança forte.** A verificação roda no navegador, e o GPS pode ser falsificado com apps de "localização falsa" ou por alguém que saiba mexer no código da página. Serve para impedir o uso casual fora da área. Para conteúdo sigiloso, combine com controle de rede (por exemplo, só funcionar na Wi-Fi interna) ou com login.

## Segurança

Resumo dos controles. A nota técnica completa, para a área de TI, está no documento à parte.

**Via única — o celular só assiste**
- O transmissor nunca atende chamadas de mídia: toda chamada recebida é fechada na hora.
- O receptor atende sem faixa de áudio ou vídeo e nunca pede câmera nem microfone, então nada sai do celular.
- Não existe canal de comando: o celular não clica, não digita e não controla nada no PC. O que ele recebe é vídeo.

**Controle de acesso**
- Por padrão, qualquer celular com o link entra direto. A autorização manual de cada aparelho pode ser ligada na aba **Configurações**; em qualquer caso o operador pode encerrar o acesso de alguém a qualquer momento.
- Limite de aparelhos simultâneos e tempo máximo de visualização por celular.
- Restrição por área via GPS, somada à autorização.
- Aparelhos específicos podem assistir de qualquer lugar: o celular mostra um código de 6 caracteres, e o operador clica em **Sem GPS** na lista (ou o código entra em `SEG.APARELHOS_LIVRES`, no `config.js`).
- A transmissão é somente vídeo: o áudio do PC nunca é capturado.

**Dados e código**
- O vídeo vai cifrado de ponta a ponta entre os dois navegadores (DTLS-SRTP, obrigatório no WebRTC) e não passa por servidor de vídeo.
- Só dois tipos de mensagem são aceitos no canal de dados, com tipo, faixa e tamanho conferidos, e com limite por minuto.
- Nada vindo da rede vira HTML: todo texto recebido entra na tela como texto puro.
- Content-Security-Policy restritiva, bibliotecas externas com hash fixo (SRI) e proteção contra enquadramento em outro site.
- O QR code é gerado dentro da própria página: o link da sala não é enviado a nenhum serviço externo.

## Publicar no GitHub Pages

```bash
git init
git add .
git commit -m "Primeira versão do app de transmissão de tela"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/SEU-REPOSITORIO.git
git push -u origin main
```

Depois, no repositório no GitHub: **Settings → Pages → Source: Deploy from a branch → Branch: `main` / `(root)`**. Em alguns minutos o app fica disponível em `https://SEU-USUARIO.github.io/SEU-REPOSITORIO/`.

## Limitações conhecidas

- `getDisplayMedia` (compartilhar tela) exige HTTPS — funciona no GitHub Pages normalmente, mas não abrindo o `index.html` direto do disco (`file://`). Para testar localmente, rode um servidor simples, ex: `python -m http.server` e acesse `http://localhost:8000`.
- O compartilhamento de tela via navegador não funciona dentro de VMs/RDP em alguns casos e pode exigir permissão do Windows para captura de tela.
- Sem um servidor TURN próprio, em redes muito restritivas (firewalls corporativos fechados) a conexão direta entre os PCs pode falhar. Para a maioria das redes domésticas/4G isso não é problema.
