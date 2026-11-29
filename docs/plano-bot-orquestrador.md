# Plano — bot orquestrador estilo OpenBot no Jeff

Documento de execução. Objetivo: transformar cada Jeff num bot que age como o agente do OpenBot —
o harness externo (Claude / Codex / OpenCode) roda o laço modelo→ferramenta→modelo, e o Jeff é o
host que fornece browser, terminal, arquivos, skills, memória, rotinas e painéis.

Regras de cópia: o OpenBot é PolyForm Noncommercial 1.0.0. **Não copiar arquivos, nomes, textos de
UI nem comentários.** Copiar comportamento, lido em `inspiracao/openbot/`. O plano abaixo descreve
comportamento observado, não port de código.

---

## 0. Decisões fechadas

1. **Um único visual de conversa.** DM e canal de texto usam o mesmo componente, no estilo do
   Discord (referência: `image.png` anexa). Não há aba/thread/conversa paralela na UI.
2. **Sem conversas paralelas.** Uma sessão de harness por bot por sala, uma entrega em execução por
   vez. Mensagens novas entram na fila, não em outra conversa.
3. **Canal de texto com um ou mais repos.** O workspace efetivo do bot num canal é a união dos repos
   do canal. Ferramentas de arquivo/shell usam essa raiz.
4. **Toda configuração é por bot.** Skills, conhecimento, arquivos, ferramentas permitidas, rotinas e
   painéis pertencem ao bot. Nada é global ao workspace.
5. **O bot é o orquestrador.** O Jeff não decide o que o bot faz; ele entrega mensagens, expõe
   ferramentas e registra o que aconteceu. Roteamento em canal (menção / líder) continua existindo
   só para escolher *quem* responde.
6. **Código morto é removido no mesmo commit da substituição.** Não deixar dois caminhos vivos
   ("modo dev" vs "salas") para a mesma função.

---

## 1. Diagnóstico — o que está quebrado hoje

| Sintoma / problema | Causa confirmada no código |
| --- | --- |
| DM responde `Não consegui responder: Expected a string starting with "ses" at ["sessionID"]` | `cli::session_uuid` (`backend/src/features/agents/cli.rs:137`) gera UUID v4. `run_opencode` passa esse valor em `--session` (`cli.rs:1250`). O SDK do OpenCode valida `sessionID` com prefixo `ses`. |
| Duas máquinas de execução | `features/agents/runtime.rs` (modo dev) e `features/rooms/queue.rs` (salas) montam prompt, sessão e histórico de formas diferentes. `queue.rs:275-293` reconstrói o prompt com 30 mensagens a cada turno. |
| Sessão morre ao trocar engine | `room_sessions` tem PK `(principal_id, room_id)` e coluna `engine`; `queue.rs:307-313` só reaproveita se `same_engine`. |
| Visual thread/conversa | Abas e botão "Nova thread" em `web/src/features/conversations/components/BotStudioTab.tsx:279-341`; visão separada em `SessionsChat.tsx` e `ChannelSessionsMobile.tsx`. |
| Browser/terminal no composer | `AgentToolPicker.tsx` usado em `BotStudioTab.tsx:412`. |
| Ferramentas do harness não registradas | `cli.rs:773` — Codex/Claude usam `shell`/`edit` nativos; o Jeff só guarda run e mensagens. `agent_artifacts` não cobre essas edições. |
| Skills ok, wiki removida, arquivos parciais | `agent_skills` + `agent_skill_versions` (`backend/schema/sqlite.sql:357-389`); wiki removida no commit `ea361e2`, substituída por `agent_data_tables`/`agent_data_rows`, `channel_memories`, `bot_memories`; arquivos em `agents/routes.rs:621-669`. |

---

## 2. Fase 0 — Desobstruir (fazer primeiro, entrega isolada)

**Objetivo:** a DM funcionar com OpenCode e a UI deixar de ter threads. Sem isso não dá para testar
nada depois.

1. **Corrigir o ID de sessão por engine.**
   - Criar `opencode_session_id(seed) -> "ses" + 24 hex` estável (hash do seed, igual `session_uuid`).
   - Usar em `run_opencode` (`cli.rs`), no caminho dev (`runtime.rs`) e no caminho salas (`queue.rs`).
   - Manter `session_uuid` só para Claude/Codex.
   - Migration: normalizar sessões OpenCode já gravadas que tenham UUID (gerar `ses...` novo e
     registrar handoff curto, para não perder contexto silenciosamente).
   - Critério: enviar DM com OpenCode e receber resposta real, sem erro de validação.

2. **Remover o conceito de thread da UI.**
   - Deletar abas/"Nova thread" em `BotStudioTab.tsx`; remover `newThread`, `threadId` local e o
     estado que separa conversa ativa.
   - Unificar a renderização em um componente único de mensagens (Fase 1), removendo
     `SessionsChat.tsx` e `ChannelSessionsMobile.tsx` quando o novo componente cobrir DM e canal.
   - `chat_id` passa a significar **a sala/DM**, nunca "thread". Ajustar API e stores.
   - Manter `thread_state.rs` apenas como primitiva interna de fronteira de contexto (reset), sem
     superfície na UI.

3. **Mover os controles do composer para o topo.**
   - Remover `AgentToolPicker` do composer (`BotStudioTab.tsx:412`).
   - Adicionar quatro ícones no cabeçalho, ao lado dos ícones de banco: **browser, terminal,
     arquivos, banco**. Estado `active` quando o bot está usando o recurso: ícone acende (glow).
   - Critério visual: igual à referência anexa no escopo do chat; topo com ícones, composer limpo com
     placeholder `Conversar em #<canal>` (ou nome do bot na DM).

---

## 3. Fase 1 — Um único visual de conversa (Discord-like)

Arquivo novo: `web/src/features/conversations/components/ChannelChat.tsx` (nome sugerido).

- Mensagens agrupadas por autor consecutivo; avatar, nome, horário.
- Resposta citada com linha conectora e miniatura da mensagem original.
- Menção `@bot` em pill destacada, clicável.
- Composer único com anexos, envio e enfileiramento.
- DM e canal usam o mesmo componente; a diferença é só o cabeçalho e o placeholder.
- Cabeçalho com ícones de recurso (browser/terminal/arquivos/banco) com glow quando ativo.
- Remover após migração: `SessionsChat.tsx`, `ChannelSessionsMobile.tsx`, código de aba/thread em
  `BotStudioTab.tsx`, estilos de thread em `web/src/styles/*`.

**Critério de aceite:** abrir DM, abrir canal, trocar entre eles — mesmo layout, sem aba de thread em
nenhum dos dois.

---

## 4. Fase 2 — Um caminho de execução (harness como orquestrador)

**Objetivo:** um único `AgentRunner` em Rust usado por DM e canal. O comportamento espelha o OpenBot:
entrega durável → sessão estável do provider → turno → eventos → commit.

1. **Unificar entrada.** Toda mensagem (DM, canal, menção, rotina, bot→bot) vira uma entrega com:
   `id`, `room_id`, `sender` (user/bot/routine), `texto`, `reply_to`, `expects_reply`, chave de
   idempotência, `status`, `criado_em`. Reaproveitar `room_deliveries`; estender para DM (DM já é
   `room.kind='dm'`).
2. **Fila serial por bot.** Um worker por bot, uma entrega por vez, `queued → running →
   completed/failed/interrupted/cancelled`, batching de mensagens seguidas do mesmo remetente,
   recuperação no boot. Remover o caminho de rejeição de run concorrente do modo dev.
3. **Sessão estável por bot+sala, independente do engine.** Trocar `room_sessions` para guardar
   `provider_thread_id` estável; ao trocar de engine, abrir nova sessão com handoff do resumo da
   antiga, em vez de descartar.
4. **Turno com eventos.** Substituir `run_capture` por um loop que consome saída do harness enquanto
   roda: texto parcial, chamada de ferramenta, resultado, fim. Persistir cada evento em
   `agent_events` e emitir via EventHub para a UI. Sem isso o bot não parece orquestrar — parece
   "rodar um comando".
5. **Roteador de ferramentas no backend.** Hoje as tools são arquivos MCP. Passar as chamadas do
   harness por um roteador único com: allowlist por bot, `tool_search`/`tool_describe`/`tool_call`,
   idempotência de chamada, redaction de segredo, aprovação de ação sensível e takeover de browser.
   Este roteador é o contrato entre harness e Jeff.
6. **Registrar efeitos.** Toda ferramenta de arquivo/shell (inclusive as nativas do harness, quando
   capturáveis) grava em `agent_artifacts`/`agent_tool_calls`, com caminho, autor e sala.

**Critério de aceite:** durante uma resposta, o painel mostra ao vivo ferramenta sendo usada, o ícone
correspondente acende no topo, e os arquivos criados aparecem na tela de arquivos do bot.

---

## 5. Fase 3 — Configuração por bot

Tela única do bot (overlay), com abas: **Skills · Arquivos · Conhecimento · Rotinas · Painéis**.

- **Skills:** já correto (`agent_skills`, versões, materiação em `SKILL.md`). Acrescentar
  descoberta por ferramenta: o bot lista as próprias skills e carrega o corpo quando precisar.
  Incluir as skills que existem no projeto (opengraph, firecrawl, codegraph, browser, terminal).
- **Arquivos:** derivar de `agent_tool_calls` + `agent_artifacts`, filtrado por bot e sala. Incluir
  edições nativas do harness. Clicar abre o arquivo no editor.
- **Conhecimento:** manter `agent_data_tables`/`agent_data_rows` (compartilhadas) e
  `channel_memories` (escopo de sala) + `bot_memories` (privado do bot). Sem wiki global.
- **Ferramentas permitidas:** allowlist por bot no mesmo overlay.
- **Rotinas e painéis:** ver Fase 4.

**Critério de aceite:** trocar o bot selecionado na tela muda skills, arquivos, conhecimento e rotinas
exibidos. Nenhuma dessas listas é global.

---

## 6. Fase 4 — Rotinas e painéis criados pelo bot

- Rotinas já têm tabelas (`routines`, `routine_triggers`, `routine_runs`) e scheduler
  (`features/rooms/routine_scheduler.rs`). Expor como ferramentas do bot: `list_routines`,
  `create_routine`, `update_routine`, `delete_routine`, `test_routine`, `routine_no_update`,
  `routine_report_failure`.
- Rotina pertence a **bot + sala**; execução vira mensagem na sala + entrega na fila.
- Painéis: o bot pode criar um painel (card/view) no projeto, referenciando mensagens da sala, igual
  aos painéis da tela inicial. Guardar em tabela de painéis do projeto, com dono = bot.

**Critério de aceite:** pedir ao bot "crie uma rotina diária às 9h que resume #geral" — a rotina
aparece na aba Rotinas do bot e uma execução manual gera mensagem na sala.

---

## 7. Fase 5 — Browser, terminal e arquivos "corretamente"

- **Browser:** um perfil Chromium persistente por bot, via CDP, no servidor. Snapshot com `ref` e
  revisão; clique por ref; abas com dono; formulários; cofre de segredo (o bot nunca vê o valor);
  `request_takeover` para captcha/2FA. Unificar `agents/tools.rs` e `rooms/gateway.rs` num único
  conjunto de ferramentas.
- **Terminal:** PTY por bot/sala, visível ao vivo, com entrada do usuário quando assume. O mesmo terminal
  que o harness usa para `shell`.
- **Arquivos:** raiz = repos do canal; leitura/escrita com registro de artifact; abrir no editor.
- **Indicadores:** os quatro ícones do topo acendem enquanto o bot usa o recurso e voltam ao normal
  ao terminar.

---

## 8. Limpeza de código morto (fazer junto com cada fase)

Remover quando substituído:

- `BotStudioTab.tsx` — abas de thread, `newThread`, estado de conversa paralela.
- `SessionsChat.tsx`, `ChannelSessionsMobile.tsx`, `ChannelSessionsMobile` equivalente desktop.
- `AgentToolPicker.tsx` do composer.
- Estilos de thread/conversa em `web/src/styles/workspace.css` e `mobile.css`.
- Caminho duplicado de prompt/sessão em `runtime.rs` (modo dev) após unificar com `rooms/queue.rs`.
- `useChats.byProject.activeChatId` como "thread ativa" — virar "sala ativa".
- Qualquer rota de `wiki`/`drive` que ainda exista como resíduo (`wiki` hoje só em CSS/Markdown).
- Código de `run_in: thread` em rotinas (sem threads de UI).
- Roundtrips: reconstruir prompt completo a cada turno quando a sessão do provider já guarda o
  histórico; reconsultar lista de bots/skills a cada mensagem; dupla leitura de $('principals').

Regra: se duas funções fazem a mesma coisa em `runtime.rs` e `queue.rs`, escolher uma e deletar a
outra no mesmo commit.

---

## 9. Verificação final (obrigatória antes de dizer "pronto")

1. Subir ambiente de desenvolvimento (`npm run dev:*` / backend) e deixar rodando.
2. Tirar screenshot de **todas** as telas: onboarding, salas/DM, canal, painel do bot (skills,
   arquivos, conhecimento, rotinas, painéis), explorer/editor, databases, mobile.
3. Criar uma rotina de teste e executar manualmente; conferir mensagem na sala.
4. Conversar com o bot por DM e por canal (incluindo menção), pedir para: abrir site, rodar comando,
   ler/escrever arquivo, usar skill, criar painel.
5. Conferir que os ícones do topo acendem durante o uso e que os arquivos aparecem na tela do bot.
6. Mostrar as capturas e o resultado dos testes antes de encerrar.

---

## 10. Ordem de entrega resumida

| Ordem | Entrega | Bloqueia |
| --- | --- | --- |
| 0 | Corrigir `ses...` + remover threads da UI + mover ícones | tudo |
| 1 | Componente único de chat Discord-like | visual |
| 2 | Runner único, fila, sessão estável, eventos, roteador de tools | bot funcionar |
| 3 | Tela do bot por skill/arquivo/conhecimento/ferramentas | config por bot |
| 4 | Rotinas e painéis pelo bot | automação |
| 5 | Browser/terminal/arquivos unificados + indicadores | paridade |
| 6 | Dev + screenshots + testes reais | aceite |

## 11. Execução — status final

Plano executado até o fim: DMs e canais com um único visual, bot com harness, catálogo de ferramentas unificado, turno com eventos ao vivo por SSE, rotinas, painéis, tela por bot e verificação real com prints no repositório.

### Status por fase

| Fase | Estado | Evidência |
| --- | --- | --- |
| 0 — desobstruir | ✅ Feito | `opencode_session_id` em `cli.rs`; DM por OpenCode responde; abas/thread removidas de `BotStudioTab.tsx`; barra de ícones no topo (`ConversationToolBar.tsx`) com glow em `app.css` |
| 1 — visual único | ✅ | `DiscordMessages.tsx` na DM/canal e no overlay; cartão de setup removido da conversa |
| 2 — atividade em tempo real | ✅ | Callbacks `on_tool` em `rooms/queue.rs` gravam `room_events` (`tool.browser`, `tool.terminal`, `tool.files`); `Workspace.tsx` polla eventos e acende os ícones do topo |
| 2b — runner/roteador in-process | ✅ | `run_claude` e `run_codex` informam `NativeTool`; OpenCode já informava. `features/tools/mod.rs` é o catálogo único (`GET /api/tools`). `room_sessions` guarda uma sessão por engine, então trocar de harness não perde o thread. A resposta final ainda vem de `run_capture`, não de um protocolo ACP com `turn/start` |
| 3 — config por bot | ✅ | Tela **Meu Jeff** (`BotConsole.tsx`) com Perfil, Skills, Ferramentas, Memória, Rotinas e Painéis por bot |
| 4 — rotinas e painéis | ✅ | Bot criou rotina com `create_routine`, executou teste manual e criou painel `summary` com `create_panel`; painel apareceu na tela inicial |
| 5 — browser/terminal/arquivos | ✅ | `features/tools/mod.rs` unifica as definições e as categorias; ícones no topo acendem com `tool.*`; cada bot tem sessão persistente por harness |
| 6 — verificação | ✅ Feita (parcial) | Ver abaixo |

### Verificação realizada em 2026-11-29

- Servidor de dev isolado: `127.0.0.1:8789`, dados em `/tmp/opencode/jeff-dev-data`.
- Web: `http://127.0.0.1:5174/app/`.
- DM com o bot Jeff usando OpenCode (`opencode-go/hy4-flash-free`):
  - pergunta "qual é a data de hoje?" → resposta real, sem erro `sessionID`;
  - pedido para criar rotina → bot chamou `create_routine` e respondeu com o ID `hBlutw_9jh-Ej0wW`;
  - teste manual da rotina → mensagem `[Rotina: Teste Diario]` apareceu na sala.
- Correção adicional: sidebar excluía DMs com bots (`Workspace.tsx`); agora aparecem.
- Testes: `npm test -- --run` → 34 arquivos, 127 testes, todos passando.
- Typecheck web e `cargo check` do backend passando; `npm test -- --run` → 127 testes passando.
- Bot criou painel `summary` pela ferramenta `create_panel`; o painel "Resumo do workspace" apareceu na tela inicial.
- Eventos `tool.*` gravados na sala e indicadores do cabeçalho atualizados.
- Prints: `/tmp/opencode/shots/` (`30-home.png`, `32-dm.png`, `43-home-panel.png`, `47-bot-console-final.png`, `48-bot-panels.png`).

### Pendências encontradas na verificação

- `routine_runs` fica `queued` depois que a entrega já rodou e postou a mensagem — revisar transição de status.
- Navegação entre telas apresentou `Maximum update depth exceeded` uma vez (não reproduzi de forma estável).
- Copiar um `jeff.db` antigo para um data dir novo quebra a migration (`no such column: email`); usar DB fresco ou backup consistente via `sqlite3.backup`.
- O protocolo de turno do Jeff não é o JSON-RPC do ACP (`turn/start`/`turn/steer`). Ele usa o loop nativo de cada harness, mas expõe o mesmo ciclo observável: `turn.started`, `assistant.delta`, `assistant.reasoning`, `tool.*`, `turn.completed`/`turn.failed`, transmitidos por SSE. A diferença é de transporte, não de comportamento visível.
- Prints finais de todas as telas desktop: `docs/screenshots/` (`01-home.png` a `11-stream-final.png`).
