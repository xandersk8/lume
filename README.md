# Lume · música & vídeo

Interface bonita e moderna para baixar **músicas e vídeos do YouTube** e ouvir/assistir tudo direto no navegador, com biblioteca local. Roda inteiramente no seu computador, sem cadastro, sem nuvem e sem anúncios.

![Tema](https://img.shields.io/badge/tema-aurora%20da%20meia--noite-8b5cf6) ![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB) ![Dependências](https://img.shields.io/badge/frontend-sem%20dependências-f472b6)

## Como abrir

```bash
cd lume
./iniciar.sh
```

O script sobe o servidor local em `http://127.0.0.1:8765` e abre a interface no navegador padrão. Se nada abrir, acesse o endereço manualmente.

- `LUME_PORT=9000 ./iniciar.sh` usa outra porta.
- `LUME_NO_BROWSER=1 ./iniciar.sh` só sobe o servidor, sem abrir o navegador.
- Para encerrar o servidor: `pkill -f "lume/server.py"` (ou feche o processo `python3 server.py`).

Requisitos: Python 3.10+ e FFmpeg no PATH (para converter em MP3/WAV e juntar vídeo + áudio em MP4). O yt-dlp atualizado já vem embutido no projeto, não é preciso instalar nada via pip.

## O que dá para fazer

- **Colar link ou buscar pelo nome**: cole um link do YouTube (vídeo comum, Shorts, YouTube Music) ou digite o nome da música/vídeo para buscar.
- **Prévia antes de baixar**: capa, título, canal, visualizações, duração e resoluções disponíveis.
- **Música**: MP3 320 kbps, MP3 128 kbps, M4A 192 kbps ou WAV sem perdas.
- **Vídeo**: MP4 na melhor qualidade disponível ou em uma resolução específica (1080p, 720p, 480p, 360p...).
- **Downloads em tempo real**: progresso, velocidade, tempo restante, etapa de conversão e botão de tentar novamente em caso de erro.
- **Biblioteca**: grade com capa, tipo, formato, duração, tamanho e data; filtros Tudo / Músicas / Vídeos. O cabeçalho mostra quanto a biblioteca ocupa no disco e cada card tem um botão de lixeira para excluir o arquivo quando não quiser mais guardar.
- **Player integrado**: toca o áudio ou o vídeo baixado direto na interface, com equalizador animado para músicas.
- **Abrir pasta**: botão que abre a pasta de downloads no gerenciador de arquivos do sistema.
- **Visual**: tema escuro "aurora da meia-noite", efeito vidro, gradientes violeta → magenta → rosa, fontes Sora + Inter embutidas e layout responsivo para celular.

## Spotify: o que é possível (e o que não é)

Links de faixas do Spotify são aceitos de forma legítima e transparente:

1. O Lume lê os metadados públicos da faixa (capa, título e artista) e monta uma busca no YouTube.
2. Ele mostra até 5 versões encontradas no YouTube para você escolher.
3. Ao clicar em **Usar este**, a versão escolhida abre na mesma prévia de música/vídeo para baixar do YouTube.

O Lume **não baixa arquivos do Spotify**: as faixas do serviço são protegidas por DRM e contornar essa proteção não é algo que o programa faça. Por isso a interface explica isso claramente e oferece o caminho alternativo pelo YouTube. Playlists e álbuns (de qualquer serviço) ainda não são suportados; use links de vídeos/faixas individuais.

## Onde ficam os arquivos

- **Downloads**: `~/Downloads/Lume` (pode ser alterado com `LUME_DOWNLOAD_DIR=/outro/caminho`).
- **Biblioteca e capas em cache**: `lume/data/library.json` e `lume/data/thumbs/`.
- **Log do servidor**: `lume/data/server.log`.

Os arquivos são salvos com o nome `Título [id-do-vídeo].ext`, o que permite baixar a mesma música em formatos diferentes sem sobrescrever um ao outro.

## Rodando num servidor (Docker/VPS): cookies do YouTube

O YouTube bloqueia IPs de datacenter (VPS, nuvem) pedindo verificação de login: *"Sign in to confirm you're not a bot"*. No seu computador isso não acontece, mas num container em servidor acontece sempre.

A solução é dar ao Lume os cookies de uma sessão logada no YouTube:

1. No navegador, instale uma extensão de exportar cookies (ex.: "Get cookies.txt LOCALLY").
2. Abra o YouTube logado na sua conta e exporte os cookies do site no formato Netscape.
3. Salve o arquivo como `data/cookies.txt` (no Docker: dentro do volume montado em `/data`), ou aponte `LUME_COOKIES_FILE=/caminho/cookies.txt`.

O Lume detecta o arquivo automaticamente e passa a usá-lo na análise, na busca e nos downloads. O campo `cookies` em `GET /api/state` mostra se ele foi encontrado. Cookies expiram de tempos em tempos: se a verificação voltar, exporte de novo. Não compartilhe esse arquivo, ele equivale à sua sessão logada.

Cookies sozinhos nem sempre bastam num servidor: sem um **PO Token**, o YouTube esconde os formatos e o yt-dlp responde *"No video formats found"*. Por isso a imagem do Lume já traz o Deno (para o desafio "n" do YouTube) e o plugin do [bgutil-ytdlp-pot-provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider); falta só rodar o provedor ao lado e apontar `LUME_POT_PROVIDER_URL` para ele:

```yaml
services:
  lume:
    build: .
    ports:
      - "8765:8765"
    environment:
      - LUME_POT_PROVIDER_URL=http://bgutil-provider:4416
    volumes:
      - ./data:/data
      - ./downloads:/downloads
    depends_on:
      - bgutil-provider
  bgutil-provider:
    image: brainicism/bgutil-ytdlp-pot-provider:2.0.2
    init: true
    restart: unless-stopped
    # sem publicar a porta: o provedor não tem autenticação
```

Com Docker avulso, sem o provedor de PO Token (só funciona onde o YouTube não exige token):

```bash
docker build -t lume .
docker run -d --name lume -p 8765:8765 \
  -v "$PWD/data:/data" -v "$PWD/downloads:/downloads" lume
```

## Estrutura do projeto

```
lume/
├── iniciar.sh              # sobe o servidor e abre o navegador
├── server.py               # servidor HTTP local + API + downloads com yt-dlp
├── bin/yt-dlp              # yt-dlp atualizado (zipapp) usado pela linha de comando
├── vendor/yt_dlp/          # mesma versão do yt-dlp como biblioteca Python
├── static/
│   ├── index.html          # interface (marcação semântica e ícones SVG inline)
│   ├── css/style.css       # tema "aurora da meia-noite", responsivo, acessível
│   ├── js/app.js           # lógica da interface (sem dependências)
│   └── fonts/              # Sora e Inter em woff2 (servidas localmente)
└── data/                   # biblioteca, capas em cache e log
```

## API local

O servidor escuta apenas em `127.0.0.1`. Rotas usadas pela interface:

| Rota | Descrição |
| --- | --- |
| `GET /api/state` | downloads em memória, biblioteca persistida, pasta e versão do yt-dlp |
| `POST /api/info` | `{ "url": "..." }` analisa um link do YouTube ou do Spotify |
| `POST /api/search` | `{ "query": "..." }` busca vídeos no YouTube |
| `POST /api/download` | `{ "mode", "quality", "meta" }` inicia um download em segundo plano |
| `POST /api/delete` | `{ "id" }` exclui o item da biblioteca e apaga o arquivo do disco |
| `POST /api/reveal` | abre a pasta de downloads no gerenciador de arquivos |
| `GET /media/<arquivo>` | entrega o arquivo salvo com suporte a Range (para o player) |
| `GET /thumbs/<arquivo>` | capas em cache |

## Decisões técnicas

- **Servidor**: `ThreadingHTTPServer` da biblioteca padrão do Python. Nada de pip, Node ou build step.
- **Download**: o yt-dlp é usado como biblioteca Python (`vendor/yt_dlp`) para permitir hooks de progresso e pós-processamento em tempo real; a interface nunca executa comandos arbitrários.
- **Segurança**: o servidor só aceita links do YouTube e do Spotify, valida ids de vídeo, bloqueia travessia de diretório em `/media` e `/static`, limita o tamanho das requisições e escapa todo texto dinâmico antes de inseri-lo no HTML.
- **Persistência**: a biblioteca é gravada de forma atômica em `data/library.json`; itens cujo arquivo não existe mais são ignorados. Os jobs em andamento ficam em memória.
- **Acessibilidade**: navegação por teclado nas abas e pílulas de qualidade, `aria-selected`/`aria-checked`, `aria-live` nos avisos, foco devolvido ao fechar o player, `prefers-reduced-motion` respeitado.

## Limitações conhecidas

- Playlists, álbuns, transmissões ao vivo e vídeos privados/exclusivos para membros não são suportados (a interface mostra uma mensagem amigável).
- O Spotify serve apenas como ponto de partida para buscar a faixa no YouTube; nenhum áudio é extraído do Spotify.
- Em redes com bloqueio ou verificação anti-robô do YouTube, o download pode falhar temporariamente; use o botão **Tentar novamente** ou troque de link.
- O Lume é feito para uso pessoal com conteúdo seu ou com permissão. Respeite os direitos autorais e os termos dos serviços.

## Testes manuais já realizados

- Análise e download real de um vídeo curto do YouTube em MP3 320 kbps e MP4 240p, com progresso e pós-processamento aparecendo na interface.
- Reprodução do MP3 e do MP4 no player integrado com entrega via HTTP Range (`206 Partial Content`).
- Link do Spotify → busca de 5 versões no YouTube → seleção de uma candidata → prévia carregada.
- Busca por nome com 6 resultados e abertura de um resultado na prévia.
- Erros amigáveis para playlist, link inválido, faixa indisponível e transmissão ao vivo.
- Layout verificado em viewport desktop (1440×900) e celular (390×844), sem rolagem horizontal.
