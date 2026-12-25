let activityFilter = 'all', stationFilter = '', activityQuery = ''
let goalSearch = null
const productionStations = [['planning','Planejamento'],['implementation','Implementação'],['review','Revisão']]
let connectionModeChoice = null
let token, data, selected = localStorage.getItem('engineer-project') || '', currentTask = null
const view = document.querySelector('#view'), dialog = document.querySelector('#dialog'), content = document.querySelector('#dialog-content')
const $ = selector => document.querySelector(selector)
const ROOM_MODE_KEY = 'engineer-factory-rooms'
const ACTIVITY_VIEW_KEY = 'engineer-factory-activity-view'
const kanbanEnabled = () => localStorage.getItem(ACTIVITY_VIEW_KEY) === 'kanban'
const LOCALE_KEY = 'engineer-factory-locale'
const roomModeEnabled = () => localStorage.getItem(ROOM_MODE_KEY) !== 'false'
let locale = localStorage.getItem(LOCALE_KEY) === 'en' ? 'en' : 'pt-BR'
const reasoningOptions = ['none','minimal','low','medium','high','xhigh','max','ultra','persistent'].map(id=>({id,label:id}))
const effortHelp = 'Codex, Gemini e Claude aceitam low, medium, high, xhigh e max. Só o Codex aceita minimal, ultra e persistent. Só o Gemini aceita none. A Factory omite o esforço para o padrão do executor, valores sem suporte e o endpoint compatível.'
const EN_MAP = {
  'Linha de produção':'Production floor','Projetos cadastrados':'Registered projects',
  'Conecte seu primeiro projeto':'Connect your first project','Sem projeto ativo':'No active project',
  'Aguardando trabalho':'Idle','Em espera':'Waiting','Em execução':'Running','Na fila de execução':'Queued',
  'Atividades abertas':'Open activities','Opções do projeto':'Project options',
  'Selecionado':'Selected','Selecionar':'Select','Configurar':'Configure','Verificar configuração':'Check setup',
  'REPOSITÓRIO':'REPOSITORY','FONTE DE INSTRUÇÕES':'INSTRUCTION SOURCE',
  'Novos ambientes: .worktrees/ neste projeto':'New workspaces: .worktrees/ in this project',
  'Novos ambientes: clones privados do Engineer Factory':'New workspaces: private Engineer Factory clones',
  'Projeto indisponível':'Unavailable project','Worktree precisa de atenção':'Worktree needs attention',
  'Confirmar preparação manual':'Confirm manual setup',
  'O ambiente foi preservado após uma preparação incompleta. Confira o Git e conclua o bootstrap no editor ou terminal.':'The workspace was preserved after incomplete setup. Check Git and finish setup in your editor or terminal.',
  'Buscar por título ou objetivo':'Search by title or goal','Limpar filtros':'Reset filters',
  'Filtrar atividades':'Filter activities','Atividades do projeto':'Project activities',
  'Buscando nos objetivos…':'Searching goals…','Busca por objetivo indisponível. Exibindo títulos.':'Goal search unavailable. Showing title matches.',
  'Nenhum resultado':'No results','Tente outro termo ou limpe os filtros.':'Try a different term or reset the filters.',
  'Nenhuma atividade aberta nesta estação':'No open activities at this station',
  'Limpe os filtros para ver as outras estações e o histórico.':'Reset filters to see other stations and history.',
  'Remover estação':'Remove station','Abrir atividades':'Open activities','Resultados':'Results',
  'Atividade encerrada · consulte o histórico':'Closed activity · see history',
  'Esta atividade mudou em outro cliente. Seu rascunho foi preservado.':'This activity changed in another client. Your draft has been preserved.',
  'Atualizar atividade e descartar rascunho':'Refresh activity and discard draft',
  'Atividade arquivada. Reabra para alterar sua execução.':'Activity archived. Reopen it to change how it runs.',
  'Atividade encerrada após os commits.':'Activity closed after the commits.',
  'Atividade encerrada manualmente. O resultado técnico abaixo permanece preservado.':'Activity closed manually. The technical result below has been preserved.',
  'Organizar atividade':'Organize activity',
  'Decida sobre a documentação para continuar':'Decide on documentation to continue',
  'Confira a divisão sugerida e decida':'Review the suggested split and decide',
  'Continue pelas partes abaixo':'Continue with the parts below','Tudo pronto para começar':'Ready to start',
  'Trabalho em andamento · nenhuma ação necessária':'Work in progress · no action needed',
  'Na fila · a execução continuará automaticamente':'Queued · execution will continue automatically',
  'Responda para continuar':'Answer to continue',
  'Decida como tratar os apontamentos':'Decide how to handle findings','Importe o arquivo gerado para continuar':'Import the generated file to continue',
  'Confira e aprove a importação':'Review and approve the import','Resolva a pendência para continuar':'Resolve the pending item to continue',
  'A execução falhou · confira o motivo e tente novamente':'Run failed · check the cause and retry',
  'Resolva o bloqueio para retomar':'Resolve the blocker to resume','Retome de onde a atividade parou':'Resume where the activity stopped',
  'Confira os arquivos e recupere a aplicação':'Check the files and recover the application',
  'Atividade concluída':'Activity completed','Confira o que faltou na inspeção':'Review the incomplete inspection',
  'Copiado.':'Copied.',
  'Use Ctrl+C para copiar o texto selecionado.':'Use Ctrl+C to copy the selected text.',
  'Versões dos clientes':'Client versions',
  'Consultar versões':'Check versions',
  'Consultar novamente':'Check again',
  'Consultando versões…':'Checking versions…',
  'Não foi possível consultar as versões. Tente novamente.':'Could not check versions. Try again.',
  'A consulta é local e não instala nem atualiza clientes.':'This local check does not install or update clients.',
  'Instale as dependências para usar a versão fixada e a CLI correspondente.':'Install dependencies to use the pinned version and its CLI.',
  'Reinicie a Factory quando estiver ociosa, antes de iniciar novas atividades.':'Restart the Factory when idle before starting new activities.',
  'Velocidade do Codex':'Codex speed',
  'Herdar velocidade':'Inherit speed',
  'Padrão do Codex':'Codex default',
  'Não aplicado':'Not applied',
  'Não se aplica':'Not applicable',
  'Provedor da etapa':'Stage provider',
  'Configuração do passo':'Step settings',
  'Modelo e velocidade desta atividade':'Activity model and speed',
  'Salvar configuração da atividade':'Save activity settings',
  'Velocidade agendada':'Scheduled speed',
  'Projetos':'Projects','Atividades':'Activities','Reviews da Factory':'Factory Reviews','Melhorias do Engineer Factory':'Engineer Factory Improvements','Conexões':'Connections',
  'Projeto ativo':'Active project','Selecione um projeto':'Select a project','Atualizar':'Refresh','Fechar':'Close',
  'Decidir divisão':'Decide split','Acompanhar partes':'Track parts','Inspeção incompleta':'Incomplete inspection',
  'Gerar ou importar artefatos':'Generate or import artifacts','Revisar importação de artefato':'Review artifact import',
  'Responder perguntas':'Answer questions','Revisar escopo':'Revise scope','Preparada':'Draft','Na fila':'Queued',
  'Em andamento':'Running','Aprovar plano':'Approve plan','Escolher alterações':'Review changes','Decidir apontamentos':'Triage findings',
  'Concluída':'Completed','Pronta para revisão humana':'Ready for human review','Interrompida':'Interrupted','Falhou':'Failed',
  'Bloqueada':'Blocked','Pendente':'Pending','Aplicada':'Applied','Rejeitada':'Rejected','Adiada':'Deferred','Recuperação necessária':'Recovery required',
  'Triagem de backlog':'Backlog triage','Descoberta':'Discovery','Plano de commits':'Commit plan','Divisão da feature':'Feature split',
  'Divisão em PRs':'PR split','Simplificação':'Simplification','Entendimento da entrega':'Delivery explanation','Rascunho de PR':'PR draft',
  'Planejamento':'Planning','Implementação':'Implementation','Impacto documental':'Documentation impact','Documentação complementar':'Additional docs',
  'Qualidade':'Quality','Code review':'Code Review','Ajustes':'Remediation','Propostas':'Proposals','Investigação':'Investigation','Finalizada':'Done',
  'Revisão':'Review','Etapa atual':'Current stage','Resumo':'Summary','Evidências':'Evidence','Todas':'All','Pendentes / incompletas':'Pending / incomplete',
  'Concluídas / encerradas':'Completed / closed','Arquivadas':'Archived','Abrir atividade':'Open activity','Revisar alterações':'Review changes',
  'Organizar':'Organize','Sala em pixel art':'Stage visuals','Nova atividade':'New activity','Ver o que falta configurar':'Check project readiness',
  'Escolha o que você quer fazer':'Choose what you want to do','Ver todos os tipos de atividade':'View all activity types',
  'Modelos de fluxo':'Workflow templates','Configurações de execução':'Execution settings','Configurar paralelismo':'Configure concurrency',
  'Ativar notificações do desktop':'Enable desktop notifications','Desativar notificações do desktop':'Disable desktop notifications',
  'Acompanhe o trabalho e as decisões pendentes.':'Track active work and pending human decisions.',
  'Cada projeto mantém suas próprias instruções.':'Each project owns its own instructions, skills, and hooks.',
  'Preparar base / revisão Git':'Prepare Git base / revision','Adicionar projeto':'Add project','Configurar projeto':'Configure project',
  'Comece pelo contexto':'Start with project context','Cadastre o repositório e a pasta que contém as instruções atualizadas.':'Register a local repository and its project-owned instruction source.',
  'Escolha um projeto para começar':'Select a project to get started','Selecione um projeto no topo da página ou cadastre um em Projetos.':'Pick a project at the top or register one under Projects.',
  'Nenhuma atividade neste grupo':'No activities in this filter','Nenhuma atividade neste projeto':'No activities in this project',
  'Escolha outro filtro para consultar o histórico.':'Choose another filter to browse past activities.',
  'Escolha uma das opções acima para criar sua primeira atividade.':'Pick an option above to create your first activity.',
  'Revisar comparação Git':'Review Git comparison','Revisão base':'Base ref','Revisão final':'Head ref','Auditoria':'Quality',
  'Conferir contexto e destinatários':'Preview context & recipients','Autorizar envio do contexto':'Authorize context dispatch',
  'Autorizar envio e iniciar review':'Authorize & start review','Comparar executores com um caso fictício':'Compare workers on a synthetic case',
  'Executor':'Worker','Caso':'Case','Executar caso fictício':'Run synthetic case','Ver revisão':'Inspect review','Revisão da Factory':'Factory Review',
  'Interromper revisão':'Cancel review','Registrar leitura do relatório':'Acknowledge report','Opções avançadas':'Advanced options',
  'Ver pendência':'Open','Pendências para merge':'Pending merge items','Sem pendência específica registrada nas revisões desta versão.':'No open review gaps recorded for this version.',
  'Aprovar e aplicar':'Approve & apply','Rejeitar':'Reject','Adiar':'Defer','Revisar por trecho':'Review hunks','Editar diff':'Edit diff',
  'Reformular proposta':'Revise proposal','Salvar provedor':'Save provider','Verificar Codex e GitHub':'Verify Codex & GitHub',
  'Adicionar integração':'Add integration','Configuração e disponibilidade do projeto':'Project readiness & setup',
  'Conferir hooks do agente':'Inspect agent hooks','Gerar contexto do repositório':'Generate repository context',
  'Conferir branch':'Check branch','Cadastrar projeto':'Register project','Atualizar configuração':'Update configuration',
  'Preparar este repositório para a Factory':'Prepare this repository for Factory','Salvar projeto':'Save project',
  'Arquivos de instruções obrigatórios (um por linha)':'Required instruction files (one per line)',
  'Criar atividade':'Create activity','Iniciar atividade':'Start activity','Aprovar plano':'Approve plan',
  'Preparar commits':'Prepare commits','Preparar rascunho de PR':'Prepare PR draft','Aprovar commits e hooks':'Approve commits & hooks',
  'Enviar branch ao GitHub':'Push branch to GitHub','Pronta para iniciar':'Ready to start','A executar':'Upcoming',
  'Tempo até a primeira revisão humana por perfil':'Time to first human review by profile',
  'Nova funcionalidade':'New feature','Correção urgente':'Hotfix','Revisar código':'Code review','Revisar e corrigir':'Review and fix',
  'Entender o código':'Understand code','Fazer uma pergunta':'Ask a question','Preparar projeto':'Prepare project',
  'Confira as alterações e decida':'Review proposed changes and decide','Evidência e causa':'Evidence & rationale',
  'Confira o plano e autorize a execução':'Review the plan and authorize execution',
  'Exportar relatório HTML':'Export HTML report','Ver relatório completo':'View full report',
  'Parecer consolidado':'Consolidated verdict','Apontamentos consolidados':'Consolidated findings',
  'Perguntas para o autor':'Questions for author','Validações pendentes':'Pending validations',
  'Sem diff de proposta registrado':'No proposal diff recorded',
  'Triagem de testes':'Test triage','Endpoint local / OpenAI-compatible (Ollama / vLLM)':'Local / OpenAI-compatible endpoint (Ollama / vLLM)',
  'Endpoint local salvo.':'Local endpoint saved.',
  'Salvar endpoint local':'Save local endpoint','URL base (ex.: http://127.0.0.1:11434/v1)':'Base URL (e.g. http://127.0.0.1:11434/v1)',
  'Modelo (ex.: qwen3:8b)':'Model (e.g. qwen3:8b)','Variável de ambiente da chave (opcional)':'API key env var name (optional)',
  'Executar testes focados':'Run focused tests','Testes focados (isolado / integração)':'Focused tests (isolated / integration)',
  'Gerar preview dos testes':'Preview focused tests','Executar testes agora':'Run tests now',
  'Colocar selecionadas na esteira':'Queue selected in pipeline','Colocar prontas na esteira':'Queue ready cards in pipeline',
  'Iniciar atividades automaticamente após criar':'Start activities immediately after creating',
  'Já na esteira':'In pipeline','Abrir atividade na esteira':'Open activity in pipeline',
  'Skills e fluxos':'Skills & flows','Skills do projeto e atividades customizadas':'Project skills & custom activities',
  'Skills descobertas no projeto':'Discovered project skills','Criar atividade':'Create activity',
  'Vincular etapa':'Bind stage','Vincular':'Bind','Atividades customizadas do projeto':'Project custom activities',
  'Construtor de atividade customizada':'Custom activity builder','Etapas do fluxo':'Workflow steps',
  '+ Etapa padrão':'+ Built-in stage','+ Skill do projeto':'+ Project skill',
  'Salvar atividade customizada':'Save custom activity','Nova atividade customizada':'New custom activity',
  'Somente leitura':'Read-only','Com alterações em workspace':'Workspace changes (proposals)',
  'Inserir Planejamento antes':'Insert Planning first','Remover':'Remove','Editar':'Edit','Iniciar':'Start',
  'Nenhuma skill encontrada nas pastas padrão (.codex/skills, .claude/skills, .agents/skills, .gemini/skills, skills/).':'No skills found in standard directories (.codex/skills, .claude/skills, .agents/skills, .gemini/skills, skills/).',
  'Nenhuma atividade customizada criada ainda. Use "Criar atividade" em uma skill acima ou monte um fluxo abaixo.':'No custom activities yet. Click "Create activity" on a skill above or build a workflow below.',
  'Etapas propostas após a implementação':'Recommended post-implementation stages',
  'ESLint antes da revisão (determinístico, sem tokens)':'ESLint before review (deterministic, 0 tokens)',
  'Selecione ao menos uma etapa de verificação após a implementação.':'Select at least one verification stage after implementation.',
  'Executar testes unitários isolados (bwrap) antes da revisão':'Run isolated unit tests (bwrap) before review',
  'Aplicar automaticamente correções determinísticas do ESLint nas linhas alteradas do plano':'Automatically apply deterministic ESLint fixes on changed lines in the plan',
  'Testes unitários isolados antes da revisão (bwrap, 0 tokens se passar)':'Isolated unit tests before review (bwrap, 0 tokens if passing)',
  'Testes unitários antes da revisão':'Unit tests before review',
  'Consultar relatório integral dos testes':'View full test report',
  'Saída completa dos testes isolados':'Full isolated test output',
  'Revogar aplicação automática do ESLint':'Revoke automatic ESLint fixes',
  'Aplicar correções do ESLint automaticamente':'Apply ESLint fixes automatically',
  'Roteamento por etapa':'Per-stage routing',
  'Modo de roteamento':'Routing mode',
  'Somente o provedor principal':'Primary provider only',
  'Misto com substituições por etapa':'Mixed with per-stage overrides',
  'Provedor principal':'Primary provider',
  'Modelo principal (vazio usa o padrão do executor)':'Primary model (blank uses the executor default)',
  'Esforço automático por etapa e risco':'Automatic effort by stage and risk',
  'Modelo padrão do projeto':'Project default model',
  'Editar esforço e substituições por etapa':'Edit effort and per-stage overrides',
  'Herdar principal':'Inherit primary',
  'Modelo da etapa':'Stage model',
  'Herdar esforço':'Inherit effort',
  'Automático por etapa e risco':'Automatic by stage and risk',
  'Herdar esforço preserva a política do projeto. Automático por etapa e risco solicita o cálculo automático mesmo com um esforço padrão fixado no projeto.':'Inherit effort preserves the project policy. Automatic by stage and risk requests automatic calculation even when the project has a fixed default effort.',
  'Padrão do executor':'Executor default',
  'Decidido pelo executor':'Selected by the executor',
  'Etapa':'Stage',
  'Modelo solicitado':'Requested model',
  'Conferir roteamento':'Preview routing',
  'Confirmar roteamento exibido':'Confirm displayed routing',
  'Escolhas para novas atividades':'Choices for new activities',
  'Disponível':'Available',
  'Indisponível':'Unavailable',
  'A disponibilidade não altera sua seleção. Uma etapa indisponível será bloqueada.':'Availability does not change your selection. An unavailable stage will be blocked.',
  'Ao trocar o principal, as substituições anteriores são removidas. Escolha o modo misto para configurar novas substituições.':'Changing the primary removes previous overrides. Select mixed mode to configure new overrides.',
  [effortHelp]:'Codex, Gemini and Claude accept low, medium, high, xhigh and max. Only Codex accepts minimal, ultra and persistent. Only Gemini accepts none. Factory omits effort for the executor default, unsupported values and the compatible endpoint.',
  'Esforço da triagem':'Triage effort',
  'Esforço de raciocínio':'Reasoning effort',
  'Regra do projeto':'Project policy',
  'A prévia perdeu a validade. Confira novamente o roteamento.':'The preview is no longer valid. Preview the routing again.',
  'Confira o provedor e o identificador do modelo.':'Check the provider and model ID.',
  'Modelo efetivo da conexão':'Effective connection model',
  'Roteamento da Factory':'Factory routing',
  'Provedor':'Provider',
  'Esforço solicitado':'Requested effort',
  'Esforço enviado':'Applied effort',
  'Modelo reportado':'Reported model',
  'Padrão da etapa':'Stage default',
  'Defaults ativos da Factory por etapa':'Active Factory per-stage defaults',
  'Defaults de roteamento aplicados na Factory.':'Routing defaults applied to Factory.',
  'Limpar roteamento por etapa':'Clear per-stage routing',
  'Roteamento por etapa removido.':'Per-stage routing removed.',
  'Refazer análise':'Re-run analysis',
  'Branch base de hotfix (opcional)':'Hotfix base branch (optional)',
  'Remoto':'Remote',
  'Revisão local':'Local revision',
  'Branch local resolvida':'Resolved local branch',
  'Base de comparação':'Comparison base',
  'Partida':'Starting ref',
  'Perfil':'Profile',
  'Explorar ideia':'Explore an idea','Avaliar divisão da feature':'Assess feature split','Avaliar divisão em PRs':'Assess PR split',
  'Simplificar código':'Simplify code','Entender entrega ou fluxo':'Understand delivery or workflow','Auditar checkout':'Audit checkout',
  'Correção de problema':'Hotfix','Revisar alteração':'Review changes','Corrigir apontamentos':'Fix findings',
  'Documentação':'Documentation','Melhorar instruções do projeto':'Improve project instructions','Perguntar ao projeto':'Ask the project','Personalizado':'Custom',
  'Objetivo e critérios de aceite':'Goal and acceptance criteria','Dar um título (opcional)':'Add a title (optional)','Título (opcional)':'Title (optional)',
  'Nome':'Name','Descrição (opcional)':'Description (optional)','Modo da atividade':'Activity mode','Etapa padrão':'Built-in stage',
  'Skill do projeto':'Project skill','Modo da skill':'Skill mode','Escrita (propostas)':'Write (proposals)','Plano':'Plan',
  'Provedor / modelo opcional desta etapa':'Optional provider and model for this stage','Herdar padrão':'Inherit default',
  'Modelo (opcional)':'Model (optional)','Esforço':'Reasoning effort','Provedor':'Provider',
  'Adicione uma ou mais etapas abaixo para montar o fluxo.':'Add one or more stages to build the flow.',
  'Etapas de escrita exigem Planejamento (plan) com aprovação humana antes da primeira alteração.':'Writing stages require Planning (plan) and human approval before the first change.',
  'Informe um nome para a atividade customizada.':'Enter a name for the custom activity.',
  'Adicione ao menos uma etapa ao fluxo.':'Add at least one stage to the flow.',
  'Imagens para a investigação':'Investigation images','Já tem links da atividade?':'Activity links',
  'Alterar base ou ambiente da atividade':'Change base or activity environment','Modelos que vão trabalhar nesta atividade':'Models for this activity',
  'Código e branch da atividade':'Activity code and branch','Escolher branch':'Choose branch','Usar esta branch':'Use this branch',
  'Branch da atividade':'Activity branch','Branch no novo ambiente':'Branch in the new environment','Adicionar imagens':'Add images',
  'Ao criar, a atividade fica preparada. Na próxima tela você inicia a execução; planos e alterações continuam sujeitos às aprovações do fluxo.':'Creating an activity prepares it. Start execution on the next screen. Plans and changes remain subject to workflow approvals.',
  'Branch de trabalho':'Working branch',
  'Base esperada':'Expected base',
  'Snapshot Git':'Git snapshot',
  'Justifique a exceção de base':'Explain the base exception',
  'Confira a base e justifique a exceção.':'Review the base and explain the exception.',
  'A base diverge da convenção do projeto.':'The base differs from the project convention.',
  'Busque e confira os SHAs da base antes de criar a atividade.':'Prepare and review the Git commits before creating the activity.',
  'Aguarde a prévia da base remota e confira os SHAs antes de criar.':'Wait for the remote base preview and review the commits before creating the activity.',
  'Confira o SHA da revisão local antes de criar.':'Review the local revision commit before creating the activity.',
  'Buscar base e conferir SHAs':'Fetch base and review commits',
  'Atualizar branches e SHAs':'Refresh branches and commits',
  'Conferir SHA local':'Review local commit',
  'Busque novamente após mudar a seleção.':'Prepare the base again after changing the selection.',
  'Tente a busca novamente ou selecione uma revisão local.':'Retry the fetch or select a local revision.',
  'Revisão local (sem atualizar remoto)':'Local revision (without fetching)',
  'Buscar branches no origin e fixar SHAs':'Fetch branches from origin and pin commits',
  'Origem da base':'Base origin',
  'Branch ou commit local de partida (sem buscar atualizações)':'Local starting branch or commit (without fetching)',
  'Branch base remota':'Remote comparison branch',
  'Branch de partida / revisão':'Starting branch or revision',
  'Conferir promoção':'Review promotion',
  'Confirmar promoção':'Confirm promotion',
  'Retomar início da atividade':'Resume starting the activity',
  'Revisão local opcional':'Optional local revision',
  'Solicitar ajustes':'Request changes',
  'Revisar escopo da correção':'Review correction scope',
  'Revisar escopo dos ajustes obrigatórios':'Review required correction scope',
  'Arquivos acrescentados':'Added files',
  'Motivo da decisão':'Decision reason',
  'Aprovar escopo e corrigir':'Approve scope and correct',
  'Como deseja tratar os apontamentos?':'How should the findings be handled?',
  'Decisão de base registrada':'Recorded base decision',
  'O operador aprova o plano pelo digest exibido.':'The operator approves the plan using its displayed digest.',
  'Melhorias futuras':'Future improvements',
  'Decidir propostas em conjunto':'Decide proposals together',
  'Propostas selecionadas':'Selected proposals','Aprovar todas':'Approve all','Aprovar selecionadas':'Approve selected',
  'Adiar selecionadas':'Defer selected','Rejeitar selecionadas':'Reject selected','Selecione propostas.':'Select proposals.',
  'O agente pode aprovar propostas limitadas aos caminhos do plano aprovado.':'The agent can approve proposals limited to the approved plan paths.',
  'O operador decide as propostas do plano.':'The operator decides on plan proposals.',
  'Após aprovar o plano, a condução automática pode aplicar propostas verificadas e encaminhar correções obrigatórias dentro do escopo aprovado.':'After plan approval, automatic execution can apply verified proposals and route required fixes within the approved scope.',
  'O ESLint pode aplicar correções determinísticas nas linhas alteradas dos caminhos aprovados.':'ESLint may apply deterministic fixes to changed lines in approved paths.',
  'Cada decisão usa o digest aplicável. A execução para em ready_for_manual_review para revisão humana. A entrega requer autorização própria.':'Each decision uses the applicable digest. Execution stops at ready_for_manual_review for human review. Delivery requires separate authorization.',
  'Pergunta':'Question',
  'Responder e continuar':'Answer and continue',
  'Responder e revisar plano':'Answer and revise plan',
  'Responda esta pergunta para continuar.':'Answer this question to continue.',
  'Respostas genéricas como ok ou continuar não resolvem perguntas do planejador. Informe uma decisão ou resposta concreta.':'Generic acknowledgements such as ok or continue do not resolve planner questions. Provide a concrete answer or decision.',
}
function tr(value) {
  if (locale !== 'en' || typeof value !== 'string' || !value) return value
  if (Object.hasOwn(EN_MAP, value)) return EN_MAP[value]
  let out = value
    .replace(/^Etapa (\d+)$/, 'Stage $1')
    .replace(/^Tentativas anteriores \((\d+)\)$/, 'Previous attempts ($1)')
    .replace(/^Tentativas anteriores$/, 'Previous attempts')
    .replace(/^Todas as pendências \((\d+)\)$/, 'All pending items ($1)')
    .replace(/^Pendências para merge · (\d+)$/, 'Pending merge items · $1')
    .replace(/^Até (\d+) etapas simultâneas$/, 'Up to $1 concurrent stages')
    .replace(/^Etapas simultâneas: sem limite$/, 'Concurrent stages: unlimited')
    .replace(/^1 atividade precisa de atenção$/, '1 activity needs attention')
    .replace(/^(\d+) atividades precisam de atenção$/, '$1 activities need attention')
    .replace(/^Conectar (.+)$/, 'Connect $1')
    .replace(/^Reconectar (.+)$/, 'Reconnect $1')
    .replace(/^Usar conexão própria · (.+)$/, 'Use isolated connection · $1')
    .replace(/^Provedores detectados \((\d+)\/4 funcionais\)$/, 'Detected providers ($1/4 working)')
    .replace(/ · há (\d+ min)$/, ' · $1 ago')
    .replace(/\bImplementação · /g, 'Implementation · ')
    .replace(/\bPlanejamento · /g, 'Planning · ')
    .replace(/\bQualidade · /g, 'Quality · ')
    .replace(/\bCode review · /g, 'Code Review · ')
    .replace(/\bFinalizada · /g, 'Done · ')
    .replace(/Entrega pronta para sua revisão/g, 'Delivery ready for your review')
    .replace(/Confira o plano e autorize a execução/g, 'Review the plan and authorize execution')
    .replace(/Diff pronto para aprovação/g, 'Diff ready for approval')
    .replace(/Pronta para revisão humana/g, 'Ready for human review')
    .replace(/Revisar e aprovar as alterações propostas/g, 'Review and approve proposed changes')
    .replace(/Aguardar aprovação do plano/g, 'Awaiting plan approval')
    .replace(/Retomar a execução interrompida/g, 'Resume interrupted run')
    .replace(/Fazer a revisão humana/g, 'Complete human review')
    .replace(/(\d+) arquivo\(s\)/g, '$1 file(s)')
    .replace(/(\d+) arquivo\b/g, '$1 file')
    .replace(/(\d+) arquivos\b/g, '$1 files')
    .replace(/Não foi possível concluir esta ação\. Confira os dados e tente novamente\./g, 'Could not complete this action. Check the details and try again.')
  return out
}
function syncChromeLocale() {
  document.documentElement.lang = locale
  const en = locale === 'en'
  const brandSpan = document.querySelector('.brand span')
  if (brandSpan) brandSpan.textContent = en ? 'Your engineering work, with context.' : 'Seu trabalho, com contexto.'
  const navMap = en
    ? { '#projects':'Projects','#tasks':'Activities','#factory':'Factory Reviews','#improvements':'Factory Improvements','#connections':'Connections' }
    : { '#projects':'Projetos','#tasks':'Atividades','#factory':'Reviews da Factory','#improvements':'Melhorias do Engineer Factory','#connections':'Conexões' }
  document.querySelector('aside nav').setAttribute('aria-label',en?'Main navigation':'Navegação principal')
  document.querySelectorAll('aside nav a').forEach(a => { const h = a.getAttribute('href'); if (navMap[h]) a.querySelector('span').textContent = navMap[h] })
  $('#attention').setAttribute('aria-label',en?'Attention across all projects':'Atenção em todos os projetos')
  const note = document.querySelector('.aside-note')
  if (note) note.textContent = en ? 'Local execution\nProject-owned rules\nHuman decisions' : 'Execução local\nInstruções por projeto\nDecisões sob seu controle'
  const eyebrow = document.querySelector('header .eyebrow')
  if (eyebrow) eyebrow.textContent = en ? 'ENGINEERING CONTROL PLANE' : 'ESPAÇO DE ENGENHARIA'
  const pickerLabel = document.querySelector('label[for=project]')
  if (pickerLabel) pickerLabel.textContent = en ? 'Active project' : 'Projeto ativo'
  const refBtn = $('#refresh')
  if (refBtn) refBtn.textContent = en ? 'Refresh' : 'Atualizar'
  const attHint = document.querySelector('#attention-details > p.muted')
  if (attHint) attHint.textContent = en ? 'Across all projects · open an activity to respond or continue.' : 'Todos os projetos · abra uma atividade para responder ou continuar.'
  const closeBtn = document.querySelector('#dialog .close')
  if (closeBtn) closeBtn.setAttribute('aria-label', en ? 'Close' : 'Fechar')
  document.querySelectorAll('.locale-switch button[data-locale]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.locale === locale))
  })
}
function fmtLocale() { return locale === 'en' ? 'en-US' : 'pt-BR' }
let localeWrite = null, localeRevision = 0, localeUnconfirmed = false
function persistLocale(wanted) {
  if (localeWrite?.locale === wanted) return localeWrite.ready
  if (!localeWrite && !localeUnconfirmed && (!data?.settings || !Object.hasOwn(data.settings,'locale') || data.settings.locale === wanted)) return Promise.resolve(true)
  const previous = localeWrite?.ready
  const write = {locale:wanted}
  localeWrite = write
  localeRevision++
  write.ready = Promise.resolve(previous).then(async()=>{
    try {
      // A lost response can follow a successful server-side write.
      localeUnconfirmed = true
      const saved = await api('factory.locale',{locale:wanted})
      if (saved.locale !== wanted) return false
      localeUnconfirmed = false
      if (data?.settings) data.settings.locale = wanted
      return true
    } catch {
      return false
    } finally {
      localeRevision++
      if (localeWrite === write) localeWrite = null
    }
  })
  return write.ready
}
function setLocale(next) {
  locale = next === 'en' ? 'en' : 'pt-BR'
  localStorage.setItem(LOCALE_KEY, locale)
  syncChromeLocale()
  const panel = dialog.open ? content.querySelector('[data-workspace-validation]') : null
  const mergePanel = dialog.open ? content.querySelector('[data-merge-validation]') : null
  panel?.redraw()
  mergePanel?.redraw()
  if (dialog.open) {
    content.querySelector('[data-historical-review-html]')?.redraw()
    content.querySelectorAll('[data-review-gate]').forEach(cell => cell.redraw())
  }
  if (data) {
    void persistLocale(locale)
    renderAttention(); renderPage({preserveDialog:Boolean(panel || mergePanel)})
  }
}
let viewGeneration = 0, modalGeneration = 0, overviewGeneration = 0, pendingActions = 0, polling = false
class ObsoleteResponse extends Error {}
const labels = { awaiting_split_decision:'Decidir divisão',awaiting_parts:'Acompanhar partes', incomplete:'Inspeção incompleta', awaiting_artifacts:'Gerar ou importar artefatos',awaiting_artifact_approval:'Revisar importação de artefato',awaiting_answers:'Responder perguntas',revision_required:'Revisar escopo',draft:'Preparada',queued:'Na fila',running:'Em andamento',awaiting_plan_approval:'Aprovar plano',awaiting_changes_approval:'Escolher alterações',awaiting_findings_decision:'Decidir apontamentos',completed:'Concluída',ready_for_manual_review:'Pronta para revisão humana',interrupted:'Interrompida',failed:'Falhou',blocked:'Bloqueada',pending:'Pendente',applied:'Aplicada',rejected:'Rejeitada',deferred:'Adiada',recovery_required:'Recuperação necessária' }
const stageLabels = { 'backlog-triage':'Triagem de backlog', intake:'Descoberta', 'commit-plan':'Plano de commits', 'feature-decompose':'Divisão da feature','feature-split-prs':'Divisão em PRs', simplify:'Simplificação',understanding:'Entendimento da entrega', 'draft-pr':'Rascunho de PR',plan:'Planejamento',execute:'Implementação','documentation-check':'Impacto documental',openapi:'OpenAPI',documentation:'Documentação complementar',quality:'Qualidade',review:'Code review',remediate:'Ajustes','test-triage':'Triagem de testes',propose:'Propostas',answer:'Investigação',done:'Finalizada' }
function stageLabel(stage, taskOrSteps) {
  if (stageLabels[stage]) return stageLabels[stage]
  const steps = Array.isArray(taskOrSteps) ? taskOrSteps : taskOrSteps?.customSteps
  const found = Array.isArray(steps) ? steps.find(item => item.stage === stage) : null
  if (found?.label) return found.label
  if (typeof stage === 'string' && stage.startsWith('skill:')) return 'Skill · ' + stage.slice(6)
  return stage || ''
}
const stepLabel=step=>step.stage.startsWith('skill:')?step.label||step.skillName||stageLabel(step.stage):tr(step.label||stageLabel(step.stage))
function el(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = tr(text); if (className) node.className = className; return node }
function literal(tag, text, className) { return Object.assign(el(tag, undefined, className), {textContent:text}) }
function append(parent, ...children) { children.filter(Boolean).forEach(child => parent.append(child)); return parent }
function button(text, action, cls='', disabledWhenIdle) {
  const node=el('button',text,cls);node.type='button'
  node.onclick=async()=>{
    if(node.disabled)return
    node.disabled=true;pendingActions++
    try{await guard(action)}finally{pendingActions--;node.disabled=disabledWhenIdle?.()??false}
  }
  return node
}
function clearNotice() { const node=$('#notice');node.hidden=true;node.textContent='';content.querySelector('[data-action-error]')?.remove();content.querySelectorAll('[aria-invalid]').forEach(node=>{node.removeAttribute('aria-invalid');node.removeAttribute('aria-describedby')}) }
function notice(message, error=false) { const node=$('#notice'); node.hidden=false; node.textContent=tr(message); node.className=error?'error':'' }
function invalid(message, field) { const error=new Error(message);error.userMessage=message;error.field=field;throw error }
function showError(error) {
  const messages={'Provide a bounded task goal.':'Informe um objetivo e critérios de aceite para a atividade.','Select a connector to read the task link.':'Selecione uma conexão para ler o link da tarefa.','Select a local revision.':'Informe uma revisão local válida para criar o ambiente.'}
  const message=error.userMessage||messages[error.message]||(/^(A busca no origin|Não foi possível buscar as branches)/.test(error.message)?error.message:null)||(error instanceof SyntaxError?'Confira o formato dos dados nas opções avançadas.':'Não foi possível concluir esta ação. Confira os dados e tente novamente.')
  if(!dialog.open){notice(message,true);error.field?.focus();return}
  content.querySelector('[data-action-error]')?.remove()
  const node=el('div',message,'error');node.dataset.actionError='';node.id='action-error';node.setAttribute('role','alert');node.tabIndex=-1
  if(!error.userMessage&&!messages[error.message])code(node,'Detalhes técnicos',error.message)
  content.querySelector('h2').after(node)
  const target=error.field||content.querySelector('[name=goal]');if(target){for(let parent=target.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;target.setAttribute('aria-invalid','true');target.setAttribute('aria-describedby','action-error');target.focus()}else node.focus()
}
async function guard(action) { const page=viewGeneration,modal=modalGeneration;try { await action() } catch(error) { if(!(error instanceof ObsoleteResponse)&&page===viewGeneration&&modal===modalGeneration)showError(error) } }
function advanced(parent,title='Opções avançadas') { const node=el('details');append(node,el('summary',title));parent.append(node);return node }
function choices(parent,label,items,values=[]) { const box=el('fieldset');box.append(el('legend',label));for(const item of items){const node=el('input');node.type='checkbox';node.value=item.id;node.checked=values.includes(item.id);append(box,append(el('label',item.label),node))}if(!items.length)box.append(el('p','Nenhum item disponível.','muted'));parent.append(box);return ()=>[...box.querySelectorAll('input:checked')].map(node=>node.value) }
async function api(command,input={}) { const page=viewGeneration,generation=modalGeneration;const response=await fetch('/api/command',{method:'POST',headers:{'Content-Type':'application/json','X-Engineer-Token':token},body:JSON.stringify({command,input})}); const value=await response.json(); if(!['activity.wait','factory.locale'].includes(command)&&(page!==viewGeneration||generation!==modalGeneration))throw new ObsoleteResponse(); if(!response.ok)throw Object.assign(new Error(value.error),{status:response.status}); return value }
function field(parent,label,name,value='',type='text') { const node=el(type==='textarea'?'textarea':'input'); node.name=name; node.value=value; if(type!=='textarea')node.type=type; const wrapper=el('label',label); append(wrapper,node); parent.append(wrapper); return node }
function select(parent,label,options,value='') { const wrapper=el('label',label),node=el('select'); options.forEach(item=>{const option=el('option',item.label);option.value=item.id;node.append(option)});node.value=value||options[0]?.id||'';append(wrapper,node);parent.append(wrapper);return node }
function modal(title,renderTitle=el) { clearNotice();content.onpaste=null;modalGeneration++; delete dialog.dataset.taskId;delete dialog.dataset.dirty; content.replaceChildren(renderTitle('h2',title)); if(!dialog.open)dialog.showModal();return content }
function badge(status) { return el('span',labels[status]||status,'badge '+(['completed','ready_for_manual_review','applied'].includes(status)?'good':status?.startsWith('awaiting')?'hold':'')) }
function artifactGuidance(status){return {awaiting_artifacts:'Gere o artefato pelo procedimento do projeto e use Importar artefato externo para preparar o diff.',awaiting_artifact_approval:'Revise a origem e o diff da importação pendente. A aplicação exige sua aprovação explícita.'}[status]}
function project(id=selected) { const value=data.projects.find(item=>item.id===id);if(!value)throw new Error('Selecione ou cadastre um projeto.');return value }
function code(parent,title,value,render=el) { const details=el('details');append(details,render('summary',title),render('pre',typeof value==='string'?value:JSON.stringify(value,null,2)));parent.append(details) }
async function refresh(render=true,fresh=false,{preserveDialog=false}={}) {
  const generation=++overviewGeneration, preference=localeRevision
  const latest=await api('overview',{view:'dashboard',fresh})
  if(generation!==overviewGeneration)return
  if(preference!==localeRevision && data?.settings?.locale && latest.settings)latest.settings.locale=data.settings.locale
  data=latest
  if(!localStorage.getItem(LOCALE_KEY)&&data.settings?.locale){locale=data.settings.locale==='en'?'en':'pt-BR';syncChromeLocale()}
  const picker=$('#project')
  const options=JSON.stringify([locale,data.projects.map(item=>[item.id,item.name])])
  if(picker.dataset.options!==options){
    picker.dataset.options=options
    picker.replaceChildren(Object.assign(el('option','Selecione um projeto'),{value:''}))
    for(const item of data.projects)picker.append(Object.assign(el('option'),{value:item.id,textContent:item.name}))
  }
  if(!data.projects.some(item=>item.id===selected)&&!dialog.open){
    const next=data.projects[0]?.id||''
    if(next!==selected){resetActivityFilters();selected=next}
  }
  if(picker.value!==selected)picker.value=selected
  renderAttention()
  if(fresh)cancelGoalSearch()
  if(render)renderPage({preserveDialog})
  else updateProductionFloor()
  return true
}
function warningMilestone(task){return task.usage?.warningMilestone||0}
const attentionActions = {
  awaiting_split_decision:'Decidir divisão',awaiting_parts:'Acompanhar partes e integração',
  awaiting_answers:'Responder perguntas', awaiting_plan_approval:'Aprovar o plano', awaiting_changes_approval:'Revisar e decidir alterações',
  awaiting_findings_decision:'Decidir apontamentos', awaiting_artifacts:'Gerar ou importar artefatos', awaiting_artifact_approval:'Aprovar importação de artefato',
  revision_required:'Resolver pendência e continuar', ready_for_manual_review:'Fazer a revisão humana', incomplete:'Conferir a inspeção incompleta',
  failed:'Conferir a falha e decidir nova tentativa', interrupted:'Retomar a execução interrompida', blocked:'Conferir o bloqueio',
  recovery_required:'Conferir recuperação pendente', draft:'Iniciar a atividade preparada',
}
async function openTask(task){
  selectProject(task.projectId)
  window.history.replaceState(null,'',location.pathname+'#tasks');renderPage();await inspect(task.id)
}
function minutes(seconds) { return Math.round(seconds / 60) + ' min' }
function waitingTime(task) {
  return task.timing?.pendingSince ? ' · há ' + minutes(Math.max(0,Date.now()-Date.parse(task.timing.pendingSince))/1000) : ''
}
function renderAttention(){
  const tasks=data.tasks.filter(task=>(attentionActions[task.status]||warningMilestone(task)>0&&!['completed'].includes(task.status))&&!['closed','archived'].includes(task.organization?.state))
  const panel=$('#attention'),list=$('#attention-list'),summary=$('#attention-summary')
  panel.hidden=!tasks.length
  const title=tr(tasks.length===1?'1 atividade precisa de atenção':tasks.length+' atividades precisam de atenção')
  if(summary.textContent!==title)summary.textContent=title
  document.title=tasks.length?'('+tasks.length+') '+(locale==='en'?'Attention':'Atenção')+' · Engineer Factory':'Engineer Factory'
  const signature=JSON.stringify([locale,tasks.map(task=>[task.id,task.projectId,task.title,task.status,task.stage,waitingTime(task),warningMilestone(task),data.projects.find(project=>project.id===task.projectId)?.name])])
  if(list.dataset.signature===signature)return
  list.dataset.signature=signature
  const announcement=title+tasks.filter(task=>warningMilestone(task)>0).map(task=>' · '+task.title+validationCopy(': aviso de ',': warning at ')+warningMilestone(task)+validationCopy(' milhão(ões) de tokens, sem bloqueio',' million tokens, no block')).join('')
  const status=$('#attention-status')
  if(status.textContent!==announcement)status.textContent=announcement
  const focused=document.activeElement?.closest('[data-attention-task]')?.dataset.attentionTask
  list.replaceChildren()
  for(const task of tasks){
    const projectName=data.projects.find(project=>project.id===task.projectId)?.name||tr('Projeto indisponível')
    const row=el('article',undefined,'attention-item')
    const open=button('Ver pendência',()=>openTask(task),'quiet');open.dataset.attentionTask=task.id;open.setAttribute('aria-label',tr('Abrir atividade')+': '+task.title+' · '+projectName)
    append(row,append(el('div'),literal('small',projectName),literal('strong',task.title),el('p',tr(nextActionText(task))+tr(waitingTime(task))),warningMilestone(task)>0?el('p',validationCopy('Aviso: ','Warning: ')+(warningMilestone(task)*1000000).toLocaleString(fmtLocale())+validationCopy(' tokens atingidos · sem bloqueio',' tokens reached · no block'),'muted'):null),open);list.append(row)
  }
  if(focused){const target=[...list.querySelectorAll('[data-attention-task]')].find(node=>node.dataset.attentionTask===focused);if(target)target.focus({preventScroll:true});else if(tasks.length)summary.focus()}
}
function renderPage({preserveDialog=false}={}) { if(!preserveDialog&&!dialog.dataset.cleanupPending){clearNotice();if(dialog.open)dialog.close();viewGeneration++;modalGeneration++;}const requested=location.hash.slice(1)||'projects',page=requested==='agent'?'tasks':requested;if(requested==='agent')window.history.replaceState(null,'','#tasks');document.querySelectorAll('nav a').forEach(node=>{const active=node.hash==='#'+page;node.classList.toggle('active',active);if(active)node.setAttribute('aria-current','page');else node.removeAttribute('aria-current')});if(page!=='tasks')resetActivityFilters();$('#heading').textContent=tr({projects:'Projetos',tasks:'Atividades',factory:'Reviews da Factory',improvements:'Melhorias do Engineer Factory',connections:'Conexões'}[page]||'Projetos');$('#project').hidden=page==='improvements';document.querySelector('label[for=project]').hidden=page==='improvements';view.replaceChildren();({projects:projectsPage,tasks:tasksPage,factory:factoryPage,improvements:improvementsPage,connections:connectionsPage}[page]||projectsPage)() }
function factoryPage(){void guard(async()=>{
  const state=await api('factory.overview')
  const names=[{id:'codex',label:'Codex'},{id:'gemini',label:'Gemini · Antigravity'},{id:'claude',label:'Claude'},{id:'openai-compatible',label:'OpenAI-compatible (Ollama / vLLM)'}]
  if(selected){
    const panel=append(el('section',undefined,'card'),el('h2','Revisar comparação Git'))
    const base=field(panel,'Revisão base','factoryBase',project().baseBranch||'develop')
    const head=field(panel,'Revisão final','factoryHead','HEAD')
    const quality=select(panel,'Auditoria',names,factoryStageProvider('quality')),review=select(panel,'Revisão',names,factoryStageProvider('review'))
    panel.append(button('Conferir contexto e destinatários',async()=>{
      const run=await api('factory.preview',{projectId:selected,base:base.value,head:head.value,quality:quality.value,review:review.value})
      const body=modal('Autorizar envio do contexto')
      body.append(el('p','As duas etapas recebem o contexto exibido. A revisão também recebe o relatório da auditoria.'))
      code(body,'Destinatários, regras, diffs e evidência dos hooks',run.packet)
      body.append(el('p',run.digest,'path'),button('Autorizar envio e iniciar review',async()=>{
        await api('factory.start',{id:run.id,digest:run.digest,authorize:true});dialog.close();renderPage()
      }))
    }));view.append(panel)
  }
  const pilot=advanced(view,'Comparar executores com um caso fictício')
  const which=select(pilot,'Executor',names,data.defaultProvider||'codex'),fixture=select(pilot,'Caso',state.cases.map(id=>({id,label:id})))
  pilot.append(button('Executar caso fictício',async()=>{
    const result=await api('factory.pilot',{provider:which.value,case:fixture.value})
    code(pilot,'Resultado do caso',result)
  }))
  if(state.pilot.length)code(pilot,'Resultados registrados',state.pilot.map(({provider,case:id,status,outcome,elapsedMs})=>({provider,case:id,status,outcome,elapsedMs})))
  for(const row of state.reviews.filter(r=>r.projectId===selected)){
    const card=append(el('article',undefined,'card'),el('strong',row.stages.map(s=>s.provider).join(' → ')),badge(row.status))
    card.append(button('Ver revisão',async()=>{
      const run=await api('factory.inspect',{id:row.id}),body=modal('Revisão da Factory')
      body.append(badge(run.status),el('p',run.packet.base.slice(0,12)+' → '+run.packet.head.slice(0,12)))
      if(run.reason)body.append(el('p',run.reason))
      code(body,'Resultados e evidências',run.results)
      if(run.status==='running')body.append(button('Interromper revisão',async()=>{await api('factory.cancel',{id:run.id});dialog.close();renderPage()}))
      if(run.status==='awaiting_human_review')body.append(button('Registrar leitura do relatório',async()=>{await api('factory.acknowledge',{id:run.id,digest:run.reportDigest});dialog.close();renderPage()}))
    }));view.append(card)
  }
})}
function empty(title,text) {append(view,append(el('div',undefined,'empty'),el('strong',title),el('p',text)))}
function productionStation(task){
  if(['closed','archived'].includes(activityBucket(task)))return ''
  return task.status==='ready_for_manual_review'?'review':activityStation(task.stage,task)
}
function selectProject(id){
  resetActivityFilters()
  selected=id
  localStorage.setItem('engineer-project',id)
  $('#project').value=id
}
function selectProjectOnFloor(id){
  selectProject(id)
  updateProductionFloor()
}
function openStation(id){
  resetActivityFilters()
  stationFilter=id
  window.history.pushState(null,'',location.pathname+'#tasks')
  renderPage()
  $('#activity-search')?.focus()
}
function projectLayoutKey(){
  return JSON.stringify([locale,Boolean(selected),data.projects.map(p=>[p.id,p.name,p.repository,p.instructionsRef,p.instructionsRoot,Boolean(p.worktree),p.customActivities?.length]),data.workspaces.filter(w=>w.readiness==='needs_attention').map(w=>[w.id,w.path,w.branch])])
}
let renderedProjectLayout=''
function updateProductionFloor(){
  const floor=$('#production-floor')
  if(!floor)return
  if(renderedProjectLayout!==projectLayoutKey()&&!dialog.open&&!view.contains(document.activeElement)){
    const expanded=new Set([...view.querySelectorAll('[data-project-id] details[open]')].map(node=>node.closest('[data-project-id]').dataset.projectId))
    view.replaceChildren();projectsPage()
    for(const card of view.querySelectorAll('[data-project-id]'))if(expanded.has(card.dataset.projectId))card.querySelector('details').open=true
    return
  }
  const active=data.projects.find(item=>item.id===selected)
  const heading=view.querySelector('.floor-heading p')
  if(active&&heading&&heading.textContent!==active.name)heading.textContent=active.name
  const counts=new Map(),stations=new Map(productionStations.map(([id])=>[id,{total:0,running:0,queued:0}]))
  for(const task of data.tasks){
    if(['closed','archived'].includes(activityBucket(task)))continue
    counts.set(task.projectId,(counts.get(task.projectId)||0)+1)
    if(task.projectId!==selected)continue
    const count=stations.get(productionStation(task))
    if(!count)continue
    count.total++
    if(task.status==='running')count.running++
    if(task.status==='queued')count.queued++
  }
  for(const [id,label] of productionStations){
    const control=floor.querySelector('[data-station="'+id+'"]')
    const {total,running,queued}=stations.get(id)
    const waiting=total-running-queued
    const state=running?'running':queued?'queued':waiting?'waiting':'idle'
    const description=total?[running&&running+' '+validationCopy('em execução','running'),queued&&queued+' '+validationCopy('na fila','queued'),waiting&&waiting+' '+validationCopy('em espera','waiting')].filter(Boolean).join(' · '):tr('Aguardando trabalho')
    control.disabled=!active
    control.dataset.state=state
    const totalNode=control.querySelector('.bay-count'),status=control.querySelector('.bay-state')
    if(totalNode.textContent!==String(total))totalNode.textContent=String(total)
    if(status.textContent!==description)status.textContent=description
    control.setAttribute('aria-label',[tr(label),active?.name||tr('Sem projeto ativo'),tr('Atividades abertas')+' '+total,description,active&&tr('Abrir atividades')].filter(Boolean).join(' · '))
  }
  for(const card of view.querySelectorAll('[data-project-id]')){
    const current=card.dataset.projectId===selected
    card.classList.toggle('selected',current)
    const selectButton=card.querySelector('[data-select-project]')
    const label=tr(current?'Selecionado':'Selecionar')
    if(selectButton.textContent!==label)selectButton.textContent=label
    selectButton.disabled=current
    const node=card.querySelector('.project-total'),text=tr('Atividades abertas')+' · '+(counts.get(card.dataset.projectId)||0)
    if(node.textContent!==text)node.textContent=text
  }
}
function projectsPage(){
  renderedProjectLayout=projectLayoutKey()
  const active=data.projects.find(item=>item.id===selected)
  const intro=el('div',undefined,'floor-heading')
  const copy=el('div')
  append(copy,el('h2',active?'Linha de produção':'Conecte seu primeiro projeto'),active?el('p',undefined,'muted'):el('p','Cadastre o repositório e a pasta que contém as instruções atualizadas.','muted'))
  append(intro,copy,button(validationCopy('Permissões dos clientes','Client permissions'),clientPermissions,'quiet'),
    active?button('Nova atividade',activityChooser,'primary-action'):button('Adicionar projeto',()=>projectForm(),'primary-action'))
  const floor=el('section',undefined,'production-floor');floor.id='production-floor';floor.setAttribute('aria-label',tr('Linha de produção'))
  for(const [index,[id,label]] of productionStations.entries()){
    const control=button('',()=>openStation(id),'floor-station');control.dataset.station=id
    const title=append(el('span',undefined,'bay-title'),el('small',String(index+1).padStart(2,'0')),el('strong',label),el('span',undefined,'bay-arrow'))
    const indicators=append(el('span',undefined,'bay-indicators'),el('strong','0','bay-count'),el('span',undefined,'bay-lamp'),el('span',undefined,'bay-state'))
    append(control,title,$('#station-art').content.cloneNode(true),indicators);floor.append(control)
  }
  append(view,intro,floor)
  if(data.projects.length){
    const heading=append(el('div',undefined,'row between project-heading'),el('h2','Projetos cadastrados'),button('Adicionar projeto',()=>projectForm(),'quiet'))
    const grid=el('div',undefined,'grid project-grid');append(view,heading,grid)
    for(const item of data.projects){
      const card=el('article',undefined,'card project-card');card.dataset.projectId=item.id
      const name=literal('h3',item.name)
      const selectButton=button('',async()=>{
        selectProjectOnFloor(item.id)
        await refresh()
      },'quiet',()=>selected===item.id)
      selectButton.dataset.selectProject=''
      const start=button('Iniciar atividade',()=>{selectProject(item.id);renderPage();return activityChooser()},'quiet')
      start.setAttribute('aria-label',tr('Iniciar atividade')+' · '+item.name)
      append(card,append(el('div',undefined,'row between'),name,el('small',undefined,'project-total')),el('small','REPOSITÓRIO'),literal('p',item.repository||'','path'),el('small','FONTE DE INSTRUÇÕES'),literal('p',[item.instructionsRef,item.instructionsRoot].filter(Boolean).join(' · '),'path'),append(el('div',undefined,'actions'),selectButton,start))
      const options=advanced(card,'Opções do projeto')
      options.append(el('p',item.worktree?'Novos ambientes: .worktrees/ neste projeto':'Novos ambientes: clones privados do Engineer Factory','muted'))
      if(item.customActivities?.length)options.append(el('p',item.customActivities.length+validationCopy(' atividade(s) customizada(s)',' custom activities'),'muted'))
      const actions=append(el('div',undefined,'actions'),button('Skills e fluxos',()=>projectSkillsAndFlowsForm(project(item.id)),'quiet'),button('Configurar',()=>projectForm(project(item.id)),'quiet'),button(validationCopy('Receitas de validação','Validation recipes'),()=>projectRecipeForm(project(item.id)),'quiet'),button('Verificar configuração',()=>readinessForm(item.id),'quiet'),button('Preparar base / revisão Git',()=>{selectProject(item.id);renderPage();gitPrepareForm()},'quiet'))
      actions.append(cleanupButton(item.id),button('Full Auto',()=>fullAutoForm(item.id),'quiet'))
      options.append(actions);grid.append(card)
    }
  }
  updateProductionFloor()
  for(const workspace of data.workspaces.filter(item=>item.readiness==='needs_attention')){
    const card=el('article',undefined,'card section');append(card,el('h3','Worktree precisa de atenção'),el('p',workspace.path,'path'),el('p','Branch: '+workspace.branch),el('p','O ambiente foi preservado após uma preparação incompleta. Confira o Git e conclua o bootstrap no editor ou terminal.'))
    card.append(button('Confirmar preparação manual',async()=>{const note=window.prompt('Descreva a preparação conferida neste ambiente:');if(note?.trim()){await api('workspace.recover',{id:workspace.id,note});await refresh()}},'quiet'));view.append(card)
  }
}
function projectRecipeForm(item) {
  const copy = validationCopy
  const body = modal(copy('Receitas de validação','Validation recipes')+' · '+item.name)
  body.append(el('p',copy('Configure executáveis e argumentos sem credenciais. Salvar não executa verificações.','Configure credential-free executables and arguments. Saving does not run checks.')))
  const editors = ['integration','typecheck','openapi','full'].map(mode => {
    const recipe = item.testRecipes?.[mode]
    const section = advanced(body,validationLabel({id:mode}))
    const enabled = field(section,copy('Habilitar receita','Enable recipe'),mode+'Enabled','','checkbox')
    enabled.checked = Boolean(recipe)
    section.append(el('p',mode === 'integration'
      ? copy('Execução no host com confirmação dos serviços.','Host execution with service confirmation.')
      : copy('Sandbox de leitura na raiz do workspace. Sem filtro, a verificação cobre o projeto.','Read-only sandbox at the workspace root. Without a filter, the check covers the project.'),'muted'))
    const command = field(section,copy('Executável','Executable'),mode+'Command',recipe?.command || '')
    const args = field(section,copy('Argumentos em array JSON','Arguments as a JSON array'),mode+'Args',JSON.stringify(recipe?.args || []),'textarea')
    const pattern = field(section,copy('Filtro de caminhos (opcional)','Path pattern (optional)'),mode+'Pattern',recipe?.pathPattern || '')
    if(mode==='full')pattern.closest('label')?.setAttribute('hidden','')
    const prerequisites = field(section,copy('Pré-requisitos','Prerequisites'),mode+'Prerequisites',recipe?.prerequisites || '')
    const timeout = field(section,copy('Tempo limite em ms','Timeout in ms'),mode+'Timeout',String(recipe?.timeoutMs ?? 120000),'number')
    timeout.min = '5000'; timeout.max = '600000'
    const update = () => {for (const node of [command,args,pattern,prerequisites,timeout]) node.disabled = !enabled.checked}
    enabled.onchange = update; update()
    return recipes => {
      if (!enabled.checked) {delete recipes[mode]; return}
      if (!command.value.trim()) invalid(copy('Informe o executável.','Enter the executable.'),command)
      let values
      try { values = JSON.parse(args.value) } catch { invalid(copy('Informe um array JSON de argumentos.','Enter a JSON argument array.'),args) }
      if (!Array.isArray(values) || !values.every(value=>typeof value==='string')) invalid(copy('Use apenas argumentos de texto.','Use string arguments only.'),args)
      const timeoutMs = Number(timeout.value)
      if (!Number.isInteger(timeoutMs) || timeoutMs < 5000 || timeoutMs > 600000) invalid(copy('Use de 5000 a 600000 ms.','Use 5000 to 600000 ms.'),timeout)
      recipes[mode] = {command:command.value.trim(),args:values,pathPattern:pattern.value,prerequisites:prerequisites.value,timeoutMs}
    }
  })
  body.append(button(copy('Salvar receitas','Save recipes'),async()=>{
    const recipes = {...item.testRecipes}
    for (const read of editors) read(recipes)
    await api('project.test-recipes',{id:item.id,recipes,expectedDigest:item.testRecipesDigest ?? null})
    dialog.close(); await refresh()
  }))
}
function projectForm(item={}){
  if(item.id&&!item.instructionsRef){manualProjectForm(item);return}
  branchProjectForm(item)
}
function autoConductField(parent,item) {
  const input=field(parent,'Conduzir até revisão humana após aprovação do plano','autoConduct','','checkbox')
  input.checked=item.autoConduct===true
  return input
}
function automaticRoutingField(parent, item) {
  const input = field(parent, 'Esforço automático por etapa e risco', 'automaticRouting', '', 'checkbox')
  input.checked = item.automaticRouting ?? !item.id
  return input
}
function branchProjectForm(item={}){
  const body=modal(item.id?'Configurar projeto pela branch':'Adicionar projeto')
  append(body,el('p','Selecione o repositório local e a branch que contém as instruções. As skills e o procedimento de worktree serão reconhecidos sem copiar dados de outra instalação.'))
  const name=field(body,'Nome do projeto','name',item.name||''),repository=field(body,'Pasta do repositório','repository',item.repository||''),ref=field(body,'Branch das instruções','instructionsRef',item.instructionsRef||item.baseBranch||'develop')
  const extra=advanced(body,'Opções do projeto')
  const baseLabel=validationCopy('Branch base padrão das atividades','Default activity base branch')
  const base=field(extra,baseLabel,'baseBranch',item.baseBranch||'')
  base.placeholder=validationCopy('Deixe em branco para conferir a base local','Leave blank to check the local base')
  if(item.baseBranch)extra.append(literal('p',validationCopy('Base cadastrada: ','Registered base: ')+item.baseBranch,'muted'))
  const hotfixBase = field(extra,'Branch base de hotfix (opcional)','hotfixBaseBranch',item.hotfixBaseBranch||'')
  body.append(button('Usar arquivos de uma pasta local',()=>manualProjectForm({...item,name:name.value,repository:repository.value,instructionsRoot:item.instructionsRoot||repository.value,baseBranch:base.value,hotfixBaseBranch:hotfixBase.value.trim()||null}),'quiet'))
  extra.append(el('p',validationCopy('Sem uma base cadastrada, deixe o campo vazio para conferir origin/HEAD ou uma única branch local entre main, master e develop. A branch das instruções é independente.','With no registered base, leave this blank to check origin/HEAD or a single local branch among main, master and develop. The instruction branch is independent.')))
  const routing=automaticRoutingField(extra,item),autoConduct=autoConductField(extra,item)
  const model=field(extra,'Modelo padrão do projeto','model',item.model||''),riskModel=field(extra,'Modelo mínimo para revisões de risco','riskModel',item.riskModel||''),reasoning=select(extra,'Esforço de raciocínio',[{id:'auto',label:'Automático por etapa e risco'},...['low','medium','high','xhigh'].map(id=>({id,label:id}))],item.reasoning||(item.id?'medium':'auto')),stageModels=modelFields(extra,item)
  const nativeWorktree=el('input')
  nativeWorktree.type='checkbox'
  nativeWorktree.checked=true
  extra.append(append(el('label'),nativeWorktree,el('span','Usar git worktree add se o projeto não tiver wrapper. A preparação das dependências fica com o operador.')))
  const result=el('section');let generation=0
  const payload=()=>({id:item.id,name:name.value,repository:repository.value,instructionsRef:ref.value,nativeWorktree:nativeWorktree.checked,baseBranch:base.value.trim(),hotfixBaseBranch:hotfixBase.value.trim()||null,autoConduct:autoConduct.checked,automaticRouting:routing.checked,model:model.value,riskModel:riskModel.value,reasoning:reasoning.value,stageModels:stageModels()})
  function invalidate(){generation++;result.replaceChildren();clearNotice()}
  for(const field of body.querySelectorAll('input,select,textarea'))field.addEventListener('input',invalidate)
  function setupError(error){
    if(error.message==='Choose a base branch explicitly.')invalid(validationCopy('Não há uma sugestão local única. Informe a branch base e confira novamente.','No unique local suggestion is available. Enter the base branch and check again.'),base)
    if(error.message==='The selected base branch is unavailable locally.')invalid(validationCopy('A base selecionada não está disponível localmente. Informe uma branch existente e confira novamente.','The selected base is unavailable locally. Enter an existing branch and check again.'),base)
    if(error.message==='Invalid default base branch.')invalid(validationCopy('Informe uma branch base válida.','Enter a valid base branch.'),base)
    if(error.message==='A configuração mudou. Confira a branch novamente.')invalid(validationCopy('A configuração mudou. Confira a branch novamente.','The configuration changed. Check the branch again.'),base)
    throw error
  }
  body.append(button('Conferir branch',async()=>{
    invalidate()
    const current=generation,input=payload()
    let packet
    try{packet=await api('project.setup-preview',input)}catch(error){if(current!==generation)return;setupError(error)}
    if(current!==generation)return
    if(!packet.baseBranch)invalid(validationCopy('Informe a branch base e confira novamente.','Enter the base branch and check again.'),base)
    result.append(literal('p',baseLabel+' · '+packet.baseBranch,'path'))
    append(result,el('p','Instruções: '+packet.instructionsRef+' · '+packet.revision,'path'),el('p',packet.skills.length+' skills reconhecidas. Novos ambientes: worktrees no projeto.'),el('p','Referência local: atualize a branch pelo Git quando necessário. Esta conferência não faz pull.','muted'));if(packet.unavailableSkills?.length)code(result,'Skills opcionais ausentes por etapa',packet.unavailableSkills);if(packet.missing.length||packet.localMismatch.length){for(const value of packet.missing)result.append(el('p','Falta na branch: '+value,'callout'));for(const value of packet.localMismatch)result.append(el('p','Arquivo local diferente da branch: '+value,'callout'));return}if(packet.effectiveHotfixBaseBranch)result.append(el('p',tr('Branch base de hotfix (opcional)')+' · '+packet.effectiveHotfixBaseBranch,'path'));code(result,'Skills reconhecidas',packet.skills);code(result,'Procedimento do projeto para criar worktrees',packet.worktree);append(result,el('p','Salvar habilita este procedimento para futuras criações de ambiente. Instalação de dependências, configuração de ambiente e validações seguem as regras do projeto.'),button(item.id?'Atualizar configuração':'Cadastrar projeto',async()=>{
      if(current!==generation)return
      try{await api('project.setup',{...input,digest:packet.digest})}catch(error){
        if(current!==generation)return
        invalidate()
        setupError(error)
      }
      dialog.close();await refresh()
    }))
  }))
  if (!item.id) {
    body.append(el('p','Primeiro uso? Cadastre a pasta local para preparar as instruções. A atividade abre para você conferir o objetivo antes de iniciar.'))
    const preparationRoot=field(body,'Pasta externa das instruções e skills (opcional)','preparationRoot','')
    body.append(button('Preparar este repositório para a Factory',async()=>{
      const prepared=await api('project.prepare',{repository:repository.value,name:name.value,...(preparationRoot.value.trim()&&{instructionsRoot:preparationRoot.value.trim()})})
      if(!dialog.open)return
      const updated=await refresh(false)
      if(!updated||!dialog.open)return
      if(!data.projects.some(item=>item.id===prepared.id)){
        invalid(validationCopy('O projeto preparado ainda não está disponível. Atualize e tente novamente.','The prepared project is not available yet. Refresh and try again.'),repository)
      }
      selectProject(prepared.id)
      renderPage({preserveDialog:true})
      await taskForm({profile:'onboarding',goal:'Preparar as instruções e skills necessárias para usar a Factory neste projeto.'})
    },'quiet'))
  }
  body.append(result)
}
function manualProjectForm(item={}){const body=modal(item.id?'Configurar projeto':'Adicionar projeto');body.append(el('p','Cada nova atividade lê os arquivos atuais desta pasta, inclusive alterações sem commit. Atividades já criadas conservam a versão de suas instruções.'),button('Usar instruções de uma branch',()=>branchProjectForm(item),'quiet'));const name=field(body,'Nome','name',item.name),repository=field(body,'Pasta do repositório','repository',item.repository),instructions=field(body,'Pasta das docs e skills atualizadas','instructions',item.instructionsRoot),entry=field(body,'Arquivo de entrada','entry',item.entryInstruction||'AGENTS.md');const extra=advanced(body);extra.append(entry.parentElement);const paths=field(extra,'Arquivos ou diretórios de instruções (um por linha)','paths',(item.instructionPaths||['AGENTS.md','CLAUDE.md','GEMINI.md','.github/copilot-instructions.md','CONTRIBUTING.md','.codex/skills','.claude/skills','.agents/skills','.gemini/skills','skills','docs/ARCHITECTURE.md','docs/CONVENTIONS.md','docs/TESTING.md','docs/API_CONTRACT.md']).join('\n'),'textarea');
  const requiredPaths = field(extra,'Arquivos de instruções obrigatórios (um por linha)','requiredInstructionPaths',(item.requiredInstructionPaths || []).join('\n'),'textarea')
  const pathList = node => node.value.split('\n').map(path => path.trim()).filter(Boolean)
  const routing=automaticRoutingField(body,item),autoConduct=autoConductField(body,item);const model=field(body,'Modelo padrão do projeto','model',item.model);const skills=field(extra,'Skills por etapa (JSON; opcional)','skills',item.skills?JSON.stringify(item.skills,null,2):'','textarea');const baseBranch=field(extra,'Branch base padrão','baseBranch',item.baseBranch||'develop');const hotfixBase=field(extra,'Branch base de hotfix (opcional)','hotfixBaseBranch',item.hotfixBaseBranch||'');const stageModels=modelFields(body,item);const riskModel=field(extra,'Modelo mínimo para revisões de risco','riskModel',item.riskModel||'');const reasoning=select(body,'Esforço de raciocínio',[{id:'auto',label:'Automático por etapa e risco'},...['low','medium','high','xhigh'].map(id=>({id,label:id}))],item.reasoning||(item.id?'medium':'auto'));append(body,button('Salvar projeto',async()=>{await api('project.save',{id:item.id,name:name.value,repository:repository.value,instructionsRoot:instructions.value,entryInstruction:entry.value,instructionPaths:pathList(paths),
    requiredInstructionPaths: item.requiredInstructionPaths || requiredPaths.value.trim() ? pathList(requiredPaths) : undefined,
    autoConduct:autoConduct.checked,automaticRouting:routing.checked,model:model.value,reasoning:reasoning.value,baseBranch:baseBranch.value,hotfixBaseBranch:hotfixBase.value.trim()||null,stageModels:stageModels(),riskModel:riskModel.value,...(skills.value.trim()?{skills:JSON.parse(skills.value)}:{})});dialog.close();await refresh()}))}
async function projectSkillsAndFlowsForm(item,{builder=false,activityId=null}={}){
  const heading=(builder?validationCopy('Editor de fluxo','Flow editor'):tr('Skills do projeto e atividades customizadas'))+' · '+item.name
  const body=modal(heading,literal)
  const generation=modalGeneration
  const loading=el('p',validationCopy('Carregando skills e fluxos do projeto…','Loading project skills and flows…'),'muted')
  loading.setAttribute('role','status');body.append(loading)
  let info
  try{info=await api('project.custom-activities',{id:item.id,action:'list'})}catch(error){
    if(generation===modalGeneration&&dialog.open){loading.remove();showError(error);if(builder)body.append(button(validationCopy('Voltar à seleção','Back to chooser'),activityChooser,'quiet'))}
    return
  }
  if(generation!==modalGeneration||!dialog.open||builder&&selected!==item.id)return
  body.replaceChildren(literal('h2',heading))
  const discoveredSection=el('section',undefined,'section')
  discoveredSection.append(el('h3','Skills descobertas no projeto'),el('p','Skills encontradas na fonte de instruções selecionada (.codex/skills, .claude/skills, .agents/skills, .gemini/skills e skills/). Transforme qualquer skill em atividade ou vincule-a a uma etapa padrão.','muted'))
  const bindableStages=['plan','execute','remediate','quality','review','simplify','understanding','draft-pr','intake','answer','commit-plan','openapi','propose']
  if(!info.skills.length){
    discoveredSection.append(el('p','Nenhuma skill encontrada nas pastas padrão (.codex/skills, .claude/skills, .agents/skills, .gemini/skills, skills/).','muted'))
  }else{
    const list=el('div',undefined,'grid')
    info.skills.forEach(skill=>{
      const card=el('article',undefined,'card')
      const bound=Object.entries(info.stageBindings||{}).filter(([,v])=>v===skill.path||v===skill.name).map(([k])=>stageLabels[k]||k)
      append(card,el('strong',skill.label||skill.name),el('div',undefined,'actions'))
      card.lastChild.append(el('span',skill.source||'codex','badge'),el('span',skill.access==='workspace-write'?'Escrita (propostas)':'Somente leitura','badge'))
      if(bound.length)card.append(el('small','Vinculada a: '+bound.join(', '),'muted'))
      append(card,el('p',skill.path,'path'),skill.description?el('p',skill.description,'muted'):null)
      const row=el('div',undefined,'actions')
      row.append(button('Criar atividade',async()=>{
        await api('project.custom-activities',{id:item.id,action:'from-skill',skillName:skill.name})
        await refresh(false)
        await projectSkillsAndFlowsForm(data.projects.find(p=>p.id===item.id)||item)
      }))
      const stagePick=select(row,'Vincular etapa',bindableStages.map(id=>({id,label:stageLabels[id]||id})),'review')
      row.append(button('Vincular',async()=>{
        await api('project.bind-skill',{id:item.id,stage:stagePick.value,skill:skill.path})
        await refresh(false)
        await projectSkillsAndFlowsForm(data.projects.find(p=>p.id===item.id)||item)
      },'quiet'))
      card.append(row)
      list.append(card)
    })
    discoveredSection.append(list)
  }
  if(!builder)body.append(discoveredSection)

  const customSection=el('section',undefined,'section')
  customSection.append(el('h3','Atividades customizadas do projeto'))
  let editingId=null
  let draftSteps=[]
  const loadActivity=act=>{
    editingId=act.id
    builderName.value=act.label
    builderDesc.value=act.description||''
    targetSelect.value=act.target
    draftSteps=act.steps.map(step=>({...step}))
    renderBuilder();builderName.focus()
  }
  const requiresWorkspace=step=>step.mode==='write'||step.mode==='plan'||step.stage==='documentation-check'
  const insertStep=step=>{
    if(draftSteps.length>=15)invalid(validationCopy('O fluxo admite até 15 etapas.','A flow supports up to 15 stages.'),position)
    const index=Number(position.value)
    draftSteps.splice(index,0,step)
    if(requiresWorkspace(step))targetSelect.value='workspace'
    renderBuilder(index)
  }
  const renderBuilder=focusIndex=>{
    stepsList.replaceChildren()
    position.replaceChildren()
    for(let index=0;index<=draftSteps.length;index++){
      const label=index===draftSteps.length?validationCopy('No final','At the end'):validationCopy('Antes de ','Before ')+(index+1)+' · '+stepLabel(draftSteps[index])
      position.append(Object.assign(literal('option',label),{value:String(index)}))
    }
    position.value=String(draftSteps.length)
    stepCount.textContent=draftSteps.length+' / 15'
    const readConflict=targetSelect.value==='read'&&draftSteps.some(requiresWorkspace)
    const hasWriteBeforePlan=(()=>{let seenPlan=false;for(const s of draftSteps){if(s.stage==='plan')seenPlan=true;if((s.mode==='write'||s.stage==='documentation-check')&&!seenPlan)return true}return false})()
    guardNote.replaceChildren()
    if(readConflict)guardNote.append(el('p',validationCopy('Selecione o modo com alterações em workspace para estas etapas.','Select workspace changes for these stages.'),'stop-reason'))
    if(hasWriteBeforePlan){
      append(guardNote,el('p','Etapas de escrita exigem Planejamento (plan) com aprovação humana antes da primeira alteração.','stop-reason'),button('Inserir Planejamento antes',()=>{
        const existing=draftSteps.findIndex(step=>step.stage==='plan')
        if(existing<0&&draftSteps.length>=15)invalid(validationCopy('Remova uma etapa para inserir o plano.','Remove a stage to insert planning.'),position)
        const plan=existing<0?{stage:'plan',label:'Planejamento',mode:'plan'}:draftSteps.splice(existing,1)[0]
        draftSteps.unshift(plan)
        targetSelect.value='workspace'
        renderBuilder(0)
      },'quiet'))
    }
    if(!draftSteps.length){
      stepsList.append(el('li','Adicione uma ou mais etapas abaixo para montar o fluxo.','muted'))
      if(Number.isInteger(focusIndex))position.focus()
      return
    }
    draftSteps.forEach((step,index)=>{
      const card=el('li',undefined,'flow-node')
      card.tabIndex=-1;card.dataset.stage=step.stage
      const label=stepLabel(step)
      const head=el('div',undefined,'row')
      append(head,literal('strong',`${index+1}. ${label}`),literal('span',step.stage,'path'),el('span',step.mode==='write'?'Escrita (propostas)':step.mode==='plan'?'Plano':'Somente leitura','badge'))
      if(step.stage==='plan'||step.mode==='write')head.append(el('span',step.stage==='plan'?validationCopy('Aprovação humana do plano','Human plan approval'):validationCopy('Propostas sujeitas à aprovação','Proposals subject to approval'),'badge hold'))
      if(['quality','review'].includes(step.stage))head.append(el('span',validationCopy('Revisão','Review'),'badge good'))
      const controls=el('div',undefined,'actions')
      const move=offset=>{
        const [moved]=draftSteps.splice(index,1)
        draftSteps.splice(index+offset,0,moved)
        renderBuilder(index+offset)
      }
      const control=(text,action,description)=>{
        const node=button(text,action,'quiet')
        node.setAttribute('aria-label',description+' · '+(index+1)+' · '+label)
        controls.append(node)
      }
      if(index>0)control('↑',()=>move(-1),validationCopy('Mover para cima','Move up'))
      if(index<draftSteps.length-1)control('↓',()=>move(1),validationCopy('Mover para baixo','Move down'))
      control('Remover',()=>{draftSteps.splice(index,1);renderBuilder(Math.min(index,draftSteps.length-1))},tr('Remover'))
      append(card,head,controls)
      const rt=advanced(card,'Provedor / modelo opcional desta etapa')
      const prov=select(rt,'Provedor',[{id:'',label:'Herdar padrão'},...['codex','claude','gemini','openai-compatible'].map(id=>({id,label:id}))],step.provider||'')
      prov.onchange=()=>{step.provider=prov.value||undefined}
      const mod=field(rt,'Modelo (opcional)','stepModel',step.model||'')
      mod.oninput=()=>{step.model=mod.value.trim()||undefined}
      const eff=select(rt,'Esforço',[{id:'',label:'Herdar padrão'},...['minimal','low','medium','high','xhigh','max'].map(id=>({id,label:id}))],step.reasoning||'')
      eff.onchange=()=>{step.reasoning=eff.value||undefined}
      stepsList.append(card)
    })
    if(Number.isInteger(focusIndex))stepsList.children[focusIndex]?.focus()
  }

  if(!info.customActivities.length){
    customSection.append(el('p','Nenhuma atividade customizada criada ainda. Use "Criar atividade" em uma skill acima ou monte um fluxo abaixo.','muted'))
  }else{
    info.customActivities.forEach(act=>{
      const card=el('article',undefined,'card')
      const flowText=act.steps.map(s=>s.label||stageLabel(s.stage)).join(' → ')
      append(card,el('strong',act.label),el('span',act.target==='workspace'?'Com alterações em workspace':'Somente leitura','badge'),act.description?el('p',act.description,'muted'):null,el('p',flowText,'path'))
      const row=el('div',undefined,'actions')
      row.append(
        button('Iniciar',()=>{selectProjectOnFloor(item.id);return taskForm({profile:'custom:'+act.id})}),
        button('Editar',()=>loadActivity(act),'quiet'),
        button('Remover',async()=>{
          await api('project.custom-activities',{id:item.id,action:'delete',activityId:act.id})
          await refresh(false)
          await projectSkillsAndFlowsForm(data.projects.find(p=>p.id===item.id)||item)
        },'quiet')
      )
      card.append(row)
      customSection.append(card)
    })
  }
  if(!builder)body.append(customSection)

  const builderSection=el('section',undefined,'section flow-builder')
  if(builder)builderSection.append(button(validationCopy('Voltar à seleção','Back to chooser'),activityChooser,'quiet'))
  builderSection.append(el('h3','Construtor de atividade customizada'))
  const builderName=field(builderSection,'Nome','customActivityName','')
  const builderDesc=field(builderSection,'Descrição (opcional)','customActivityDescription','')
  const targetSelect=select(builderSection,'Modo da atividade',[{id:'read',label:'Somente leitura'},{id:'workspace',label:'Com alterações em workspace'}],'read')
  builderName.maxLength=80;builderDesc.maxLength=300
  targetSelect.onchange=()=>renderBuilder()
  const position=select(builderSection,validationCopy('Inserir etapa','Insert stage'),[])
  position.name='flowPosition'
  const addRow=el('div',undefined,'actions')
  const builtInPick=select(addRow,'Etapa padrão',info.builtInStages.map(s=>({id:s.id,label:`${tr(s.label)} (${s.id})`})),info.builtInStages.some(s=>s.id==='plan')?'plan':info.builtInStages[0]?.id)
  builtInPick.name='flowStage'
  addRow.append(button('+ Etapa padrão',()=>{
    const found=info.builtInStages.find(s=>s.id===builtInPick.value)
    if(!found)return
    insertStep({stage:found.id,label:found.label,mode:found.mode})
  },'quiet'))
  builderSection.append(addRow)
  if(info.skills.length){
    const skillRow=el('div',undefined,'actions')
    const skillPick=select(skillRow,'Skill do projeto',info.skills.map(s=>({id:s.name,label:`${s.label||s.name} (${s.source})`})),info.skills[0].name)
    const modePick=select(skillRow,'Modo da skill',[{id:'read',label:'Somente leitura'},{id:'write',label:'Escrita (propostas)'}],info.skills[0].access==='workspace-write'?'write':'read')
    skillPick.name='flowSkill';modePick.name='flowSkillMode'
    skillPick.onchange=()=>{const s=info.skills.find(x=>x.name===skillPick.value);if(s)modePick.value=s.access==='workspace-write'?'write':'read'}
    skillRow.append(button('+ Skill do projeto',()=>{
      const s=info.skills.find(x=>x.name===skillPick.value)
      if(!s)return
      insertStep({stage:'skill:'+s.name,label:s.label||s.name,mode:modePick.value,skillName:s.name,skillPath:s.path})
    },'quiet'))
    builderSection.append(skillRow)
  }
  const guardNote=el('div'),stepsList=el('ol',undefined,'flow-path'),stepCount=el('span',undefined,'badge')
  guardNote.setAttribute('role','status');stepCount.setAttribute('aria-live','polite')
  stepsList.setAttribute('aria-label',tr('Etapas do fluxo'))
  builderSection.append(append(el('div',undefined,'row between'),el('h4','Etapas do fluxo'),stepCount),guardNote,stepsList)
  renderBuilder()
  const saveRow=el('div',undefined,'actions')
  saveRow.append(button('Salvar atividade customizada',async()=>{
    const label=builderName.value.trim()
    if(!label)invalid('Informe um nome para a atividade customizada.',builderName)
    if(!draftSteps.length)invalid('Adicione ao menos uma etapa ao fluxo.',position)
    if(guardNote.childElementCount)invalid(validationCopy('Corrija o destino ou a ordem das etapas antes de salvar.','Correct the target or stage order before saving.'),position)
    const slug=label.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,64)||'custom-activity'
    if(!editingId&&info.customActivities.some(act=>act.id===slug))invalid(validationCopy('Esse nome corresponde a um fluxo existente. Edite o fluxo ou escolha outro nome.','This name matches an existing flow. Edit it or choose another name.'),builderName)
    const result=await api('project.custom-activities',{id:item.id,action:'upsert',activity:{...(editingId?{id:editingId}:{}),label,description:builderDesc.value.trim(),target:targetSelect.value,steps:draftSteps}})
    editingId=result.activity.id
    await refresh(false)
    if(generation!==modalGeneration||!dialog.open)return
    if(builder){if(selected===item.id)activityChooser({focusProfile:'custom:'+editingId});return}
    await projectSkillsAndFlowsForm(data.projects.find(p=>p.id===item.id)||item)
  }))
  builderSection.append(saveRow)
  body.append(builderSection)
  if(activityId){
    const activity=info.customActivities.find(act=>act.id===activityId)
    if(activity)loadActivity(activity)
    else{
      builderSection.replaceChildren(el('p',validationCopy('Este fluxo não está mais disponível.','This flow is no longer available.'),'stop-reason'),button(validationCopy('Voltar à seleção','Back to chooser'),activityChooser,'quiet'))
      builderSection.querySelector('button').focus()
    }
  }else if(builder)builderName.focus()
}
function cancelGoalSearch(){
  if(goalSearch)window.clearTimeout(goalSearch.timer)
  goalSearch=null
}
function resetActivityFilters(){
  cancelGoalSearch()
  activityQuery='';stationFilter='';activityFilter='all'
}
function scheduleGoalSearch(all){
  const query=activityQuery.trim(),projectId=selected
  if(!query||!all.length){cancelGoalSearch();return}
  // Goals belong to the activity identity. Status and timing changes do not change the search set.
  const key=JSON.stringify([projectId,query,all.map(task=>task.id).sort()])
  if(goalSearch?.key===key)return
  // Keep matches for unchanged activity identities while the same search refreshes.
  const ids=goalSearch?.projectId===projectId&&goalSearch.query===query?goalSearch.ids:new Set()
  cancelGoalSearch()
  const request={key,projectId,query,ids,state:'loading'}
  goalSearch=request
  const current=()=>goalSearch===request&&selected===projectId&&$('#activity-list')!==null
  request.timer=window.setTimeout(async()=>{
    if(!current())return
    try{
      const result=await api('task.search-goals',{projectId,query})
      if(!current())return
      if(!Array.isArray(result?.ids)||!result.ids.every(id=>typeof id==='string'))throw new Error('Invalid search response.')
      request.ids=new Set(result.ids);request.state='ready'
    }catch(error){
      if(!current())return
      if(error instanceof ObsoleteResponse){cancelGoalSearch();updateActivityCards();return}
      request.ids=new Set()
      request.state='unavailable'
    }
    updateActivityCards()
  },250)
}
function activitySearchControls(rooms){
  const bar=el('div',undefined,'activity-tools')
  const label=el('label','Buscar por título ou objetivo','activity-search-label')
  const input=el('input');input.type='search';input.id='activity-search';input.maxLength=200;input.autocomplete='off'
  input.placeholder=tr('Buscar por título ou objetivo');input.value=activityQuery
  input.setAttribute('aria-keyshortcuts','/');input.setAttribute('aria-describedby','search-status')
  label.append(input)
  const clear=()=>{resetActivityFilters();input.value='';updateActivityCards();input.focus()}
  input.oninput=()=>{activityQuery=input.value;updateActivityCards()}
  input.onkeydown=event=>{if(event.key==='Escape'&&!event.isComposing){event.preventDefault();clear()}}
  const reset=button('Limpar filtros',clear,'quiet');reset.id='reset-activity-filters'
  const station=button('',()=>{stationFilter='';updateActivityCards();input.focus()},'quiet station-filter');station.id='station-filter'
  const status=el('p',undefined,'search-status muted');status.id='search-status';status.setAttribute('role','status');status.setAttribute('aria-atomic','true')
  const modes=el('div',undefined,'activity-modes')
  modes.setAttribute('role','group')
  modes.setAttribute('aria-label',validationCopy('Visualização de atividades','Activity view'))
  for(const [mode,name] of [['list',validationCopy('Lista','List')],['kanban','Kanban']]){
    const control=button(name,()=>{
      localStorage.setItem(ACTIVITY_VIEW_KEY,mode)
      updateActivityCards()
    },'quiet')
    control.dataset.activityView=mode
    control.setAttribute('aria-controls','activity-list')
    modes.append(control)
  }
  append(bar,label,station,reset,rooms,modes);append(view,bar,status)
}
document.addEventListener('keydown',event=>{
  if(event.key!=='/'||event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||dialog.open)return
  if(event.target.closest?.('input,textarea,select,[contenteditable]'))return
  const input=$('#activity-search')
  if(input){event.preventDefault();input.focus();input.select()}
})
const activityPriority=['feature','hotfix','code-review','fix-code-review','review-fix','simplify','understanding','question','pr-draft','documentation','audit','feature-decompose','feature-split-prs','onboarding','improvement','workspace']
function activityReadiness(p,id){
  return id.startsWith('custom:')?p.readiness?.customActivities?.find(item=>item.id===id.slice(7)):p.readiness?.activities?.find(item=>item.id===id)
}
async function activityDiscoveryAvailable(id){
  try{
    const catalog=await api('project.skills',{id})
    return catalog.some(skill=>skill.name==='repo-feature-brainstorm')
  }catch{return undefined}
}
function supportsConditionalIntake(spec){
  return ['feature','hotfix'].includes(spec.id)
}
function activityDisplayStages(spec,stages=spec.stages,discoveryAvailable=false){
  if(spec.id==='custom'||spec.target!=='workspace')return stages
  if(spec.id==='review-fix')return ['review','plan','execute','simplify','documentation-check','quality','review','understanding']
  const intake=discoveryAvailable&&supportsConditionalIntake(spec)
  return [...(intake?['intake']:[]),...stages.slice(0,2),'simplify','documentation-check',...stages.slice(2),'understanding']
}
function activityReadinessReason(readiness){
  const configuration=(readiness.configuration||[]).map(message=>{
    if(locale!=='en')return message
    switch(message){
      case 'Não foi possível ler a fonte de instruções. Confira a pasta, a referência e os arquivos selecionados.':return 'Could not read the instruction source. Check the folder, reference and selected files.'
      case 'Confira a pasta do repositório Git.':return 'Check the Git repository folder.'
      case 'Caminho de modelo de PR inválido na skill selecionada.':return 'Invalid PR template path in the selected skill.'
      case 'Há vários modelos de PR. Selecione um caminho na skill com PR template: `caminho.md` e crie uma atividade com a fonte atualizada.':return 'Multiple PR templates found. Select a path in the skill using PR template: `path.md` and create an activity with the updated source.'
    }
    return message.replace(/^Falta o arquivo de instruções (.+)$/,'Missing instruction file: $1')
      .replace(/^Modelo de PR ausente ou vazio na fonte fixada: (.+)\. Confira a fonte e crie uma atividade com as instruções atualizadas\.$/,'Missing or empty PR template in the pinned source: $1. Check the source and create an activity with the updated instructions.')
  })
  const missing=(readiness.missing||[]).map(({message,skill,stage})=>{
    if(locale!=='en')return message
    const absent=message.match(/^Falta (?:a skill )?(.+) na fonte selecionada\.$/)
    if(absent)return `Skill ${skill||absent[1]} is missing from the selected source.`
    const unbound=message.match(/^Configure a skill da etapa (.+) em Skills por etapa\.$/)
    if(unbound)return `Configure the skill for stage ${stage||unbound[1]} in Skills by stage.`
    return message
  })
  return [...configuration,...missing].join(' ')
}
function activityChooser({focusProfile=''}={}){
  const p=project(),body=modal(tr('Nova atividade')+' · '+p.name,literal)
  const generation=modalGeneration
  const current=()=>dialog.open&&generation===modalGeneration&&selected===p.id
  const panel=el('section',undefined,'activity-picker')
  const bar=el('div',undefined,'row between')
  const search=field(bar,validationCopy('Buscar por nome ou etapa','Search by name or stage'),'activitySearch','','search')
  search.autocomplete='off'
  const edit=activityId=>{if(current())return projectSkillsAndFlowsForm(project(p.id),{builder:true,activityId})}
  bar.append(button(validationCopy('Criar novo fluxo','Create new flow'),()=>edit(null),'primary-action'))
  const status=el('p',undefined,'muted'),grid=el('div',undefined,'activity-options')
  status.setAttribute('role','status');grid.id='activity-results';search.setAttribute('aria-controls',grid.id)
  append(panel,bar,status,grid);body.append(panel)
  const history=new Map(data.tasks.filter(task=>task.projectId===p.id).map(task=>[task.id,task]))
  let discoveryAvailable
  const entries=data.profiles.map((spec,index)=>({key:spec.id,profile:spec.id,name:tr(spec.label),original:spec.label,spec,stages:activityDisplayStages(spec),rank:activityPriority.includes(spec.id)?activityPriority.indexOf(spec.id):activityPriority.length+index}))
  for(const flow of p.customActivities||[])entries.push({key:'custom:'+flow.id,profile:'custom:'+flow.id,name:flow.label,flow,stages:flow.steps.map(step=>step.stage),rank:100})
  const localizedStageLabels=entry=>entry.flow?entry.flow.steps.map(stepLabel):entry.stages.map(stage=>tr(stageLabel(stage)))
  const matches=new Map(),counts=new Map()
  const countHistory=()=>{
    counts.clear()
    for(const task of history.values()){
      const key=task.profile==='custom'?'custom:'+task.customActivity?.id:matches.get(task.id)||task.profile
      counts.set(key,(counts.get(key)||0)+1)
    }
  }
  countHistory()
  const normalize=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  let message=validationCopy('Carregando modelos…','Loading templates…')
  const draw=()=>{
    if(!current())return
    const focused=grid.contains(document.activeElement)?document.activeElement:null
    const query=normalize(search.value.trim())
    const visible=entries.filter(entry=>normalize([entry.name,entry.original,entry.profile,entry.template?.id,...entry.stages,...localizedStageLabels(entry),...(entry.flow?.steps.map(step=>step.label)||[])].join(' ')).includes(query))
    visible.sort((a,b)=>(counts.get(b.key)||0)-(counts.get(a.key)||0)||a.rank-b.rank||a.name.localeCompare(b.name,fmtLocale())||a.key.localeCompare(b.key))
    const cards=[]
    for(const entry of visible){
      if(!entry.card){
        const card=el('article',undefined,'activity-pick')
        const action=button('',()=>{
          if(!current())return
          return taskForm({profile:entry.profile,discoveryAvailable,...(entry.template?{factoryTemplate:entry.template}:{})})
        },'activity-option')
        action.dataset.profile=entry.profile;action.dataset.choice=entry.key
        const readiness=activityReadiness(p,entry.profile)
        action.disabled=readiness?.available===false
        const kind=entry.flow?validationCopy('Fluxo do projeto','Project flow'):entry.template?validationCopy('Modelo','Template')+' · '+entry.template.id.slice(0,12):tr('Perfil')
        entry.path=literal('span',localizedStageLabels(entry).join(' → '))
        append(action,literal('small',kind),literal('strong',entry.name),entry.path)
        card.append(action)
        if(action.disabled){
          const reason=activityReadinessReason(readiness)
          card.append(literal('span',validationCopy('Configuração pendente','Setup required')+(reason?' · '+reason:''),'activity-blocked'))
        }
        if(entry.flow){
          const change=button('Editar',()=>edit(entry.flow.id),'quiet')
          change.setAttribute('aria-label',tr('Editar')+' · '+entry.name);card.append(change)
        }
        entry.card=card
      }
      cards.push(entry.card)
    }
    grid.replaceChildren(...cards)
    if(focused?.isConnected)focused.focus({preventScroll:true})
    status.textContent=[visible.length?visible.length+validationCopy(' opções · mais usadas neste projeto primeiro',' options · most used in this project first'):validationCopy('Nenhum resultado. Tente outro nome ou etapa.','No results. Try another name or stage.'),message].filter(Boolean).join(' · ')
  }
  search.oninput=draw;draw()
  const saved=entries.find(entry=>entry.key===focusProfile)?.card
  ;(saved?.querySelector('button:not(:disabled)')||search).focus()
  async function loadTemplates(){
    let templates
    try{templates=await api('factory.templates')}catch{
      message=validationCopy('Modelos indisponíveis.','Templates unavailable.');draw();return
    }
    if(!current())return
    const queue=[]
    const profilesWithHistory=new Set([...history.values()].map(task=>task.profile))
    for(const template of templates){
      const {profile,name,stages}=template.value
      const spec=data.profiles.find(item=>item.id===profile)
      if(!spec)continue
      const entry={key:'template:'+template.id,profile,name,spec,stages:activityDisplayStages(spec,stages,discoveryAvailable),template,rank:101}
      entries.push(entry)
      if(profilesWithHistory.has(profile))queue.push(entry)
    }
    message=queue.length?validationCopy('Consultando histórico dos modelos…','Checking template history…'):'';draw()
    const failed=new Set()
    async function worker(){
      while(current()&&queue.length){
        const entry=queue.shift()
        try{
          const {ids}=await api('task.search-goals',{projectId:p.id,query:'Factory template revision: '+entry.template.id})
          if(!current())return
          for(const id of new Set(ids)){
            if(history.get(id)?.profile!==entry.profile)continue
            matches.set(id,matches.has(id)?null:entry.key)
          }
        }catch{failed.add(entry.profile)}
      }
    }
    await Promise.all(Array.from({length:Math.min(3,queue.length)},worker))
    if(!current())return
    for(const [id,task] of history)if(failed.has(task.profile))matches.delete(id)
    countHistory()
    message=failed.size?validationCopy('Histórico de alguns modelos indisponível.','Some template history is unavailable.'):''
    draw()
  }
  void loadTemplates()
  void activityDiscoveryAvailable(p.id).then(available=>{
    if(!current()||available===undefined)return
    discoveryAvailable=available
    if(!available)return
    for(const entry of entries){
      if(!entry.spec)continue
      entry.stages=activityDisplayStages(entry.spec,entry.template?.value.stages,available)
      if(entry.path)entry.path.textContent=localizedStageLabels(entry).join(' → ')
    }
    draw()
  })
}
function tasksPage(){
  if(!selected){empty('Escolha um projeto para começar','Selecione um projeto no topo da página ou cadastre um em Projetos.');return}
  const chooser=el('section',undefined,'activity-chooser');chooser.setAttribute('aria-labelledby','activity-choice-heading')
  const heading=el('h2','Escolha o que você quer fazer','visually-hidden');heading.id='activity-choice-heading'
  append(chooser,heading,button('Nova atividade',activityChooser,'primary-action'))
  chooser.append(button(connectionText('Caixa de entrada','Inbox'),async()=>{
    const projectId=selected
    const body=modal(connectionText('Caixa de entrada','Inbox'))
    const rows=await api('factory.inbox',{projectId})
    if(!rows.length)body.append(el('p',connectionText('Nenhuma pendência ou conclusão.','No decisions or results yet.')))
    for(const {id,title,next,unread,revision,updatedAt} of rows){
      body.append(button((unread?'● ':'')+title+' · '+next+' · '+new Date(updatedAt).toLocaleString(),async()=>{
        await api('factory.acknowledge',{projectId,id,revision})
        await inspect(id)
      }))
    }
  },'quiet'))
  chooser.append(button(validationCopy('Verificar entregas externas','Check outside deliveries'),()=>checkOutsideDeliveries(selected),'quiet'))
  const readinessButton=button('Ver o que falta configurar',()=>readinessForm(selected),'quiet')
  const addChoices=(parent,items)=>{const grid=el('div',undefined,'activity-options');for(const item of items){const action=button('',()=>taskForm({profile:item.id}),'activity-option');action.setAttribute('aria-label',item.id==='code-review'?tr('Nova atividade')+' · '+tr(item.label):tr(item.label));action.dataset.profile=item.id;const readiness=project().readiness?.activities.find(value=>value.id===item.id);if(readiness&&!readiness.available){action.disabled=true;action.title=[...readiness.configuration,...readiness.missing.map(value=>value.message)].join(' ')}append(action,el('strong',item.label),el('span',item.description));grid.append(action)}parent.append(grid)}
  addChoices(advanced(chooser,'Ver todos os tipos de atividade'),[...activityPriority.map(id=>data.profiles.find(item=>item.id===id)).filter(Boolean),...data.profiles.filter(item=>!activityPriority.includes(item.id))])
  const templatesButton=button('Modelos de fluxo',async()=>{
    const body=modal('Modelos de fluxo'),templates=await api('factory.templates')
    const editor=(preset={})=>{
      const box=append(el('section',undefined,'card'),el('h3',preset.name?'Duplicar modelo':'Novo modelo'))
      const name=field(box,'Nome do modelo','templateName',preset.name?preset.name+' · cópia':'')
      const profile=select(box,'Perfil',data.profiles.map(p=>({id:p.id,label:p.label})),preset.profile||'workspace')
      const quality=el('input'),review=el('input')
      for(const [node,stage,label] of [[quality,'quality','Qualidade'],[review,'review','Revisão']]){
        node.type='checkbox';node.checked=!preset.stages||preset.stages.includes(stage)
        box.append(append(el('label'),node,el('span',label)))
      }
      const readProviders=providerFields(box,preset)
      const seq=el('p');box.append(seq)
      function stages(){return profile.value==='workspace'?['plan','execute',...(quality.checked?['quality']:[]),...(review.checked?['review']:[])]:data.profiles.find(p=>p.id===profile.value).stages}
      const update=()=>{quality.disabled=review.disabled=profile.value!=='workspace';seq.textContent=stages().map(s=>stageLabels[s]||s).join(' → ')}
      profile.onchange=quality.onchange=review.onchange=update;update()
      box.append(button('Salvar versão',async()=>{
        const t=await api('factory.template',{name:name.value,profile:profile.value,stages:stages(),...readProviders()})
        box.replaceChildren(el('p','Versão salva · '+t.id.slice(0,12)),button('Criar atividade',()=>taskForm({profile:t.value.profile,factoryTemplate:t})))
      }));body.append(box)
    }
    body.append(button('Novo modelo',()=>editor()))
    for(const t of templates)body.append(append(el('section',undefined,'card'),el('strong',t.value.name),el('p',t.value.stages.join(' → ')),button('Usar modelo',()=>taskForm({profile:t.value.profile,factoryTemplate:t})),button('Duplicar modelo',()=>editor(t.value),'quiet')))
  },'quiet')
  view.append(chooser)
  const settings=el('div',undefined,'row');append(settings,el('span',data.settings.concurrency===null?'Etapas simultâneas: sem limite':`Até ${data.settings.concurrency} etapas simultâneas`,'muted'),button('Configurar paralelismo',()=>concurrencyForm(),'quiet'));const execution=advanced(chooser,'Configurações de execução');append(execution,settings,append(el('div',undefined,'actions'),readinessButton,templatesButton))
  const notifications = data.settings.desktopNotifications === true
  execution.querySelector('.actions').append(button(notifications?'Desativar notificações do desktop':'Ativar notificações do desktop',async()=>{
    try { await api('settings.notifications',{enabled:!notifications}) }
    catch(error){if(error instanceof ObsoleteResponse)throw error;error.userMessage=error.message;throw error}
    await refresh()
  },'quiet'))
  const rooms=button('Sala em pixel art',()=>{
    localStorage.setItem(ROOM_MODE_KEY,String(!roomModeEnabled()))
    updateRoomMode()
  },'quiet')
  function updateRoomMode(){
    const active=roomModeEnabled()
    rooms.setAttribute('aria-pressed',String(active))
    view.querySelector('#activity-list')?.classList.toggle('pixel-rooms',active)
  }
  rooms.setAttribute('aria-controls','activity-list')
  activitySearchControls(rooms)
  const filters=el('div',undefined,'row activity-filters');filters.id='activity-filters';filters.setAttribute('role','group');filters.setAttribute('aria-label',tr('Filtrar atividades'));view.append(filters)
  const disk=el('p','','muted');disk.id='factory-storage';view.append(disk)
  const history=el('details');history.id='review-times';view.append(history)
  const list=el('section');list.id='activity-list';list.setAttribute('aria-label',tr('Atividades do projeto'));view.append(list)
  updateRoomMode()
  updateActivityCards()
  void guard(async()=>{await loadPreviousServerProgress();updateActivityCards()})
}
function stageCards(task){
  const flow=el('ol',undefined,'steps stage-flow');flow.setAttribute('aria-label','Fluxo da atividade')
  const stages=[...(task.stages||[])];if(task.stage==='remediate'&&!stages.includes('remediate'))stages.splice(Math.max(0,stages.indexOf('simplify')),0,'remediate')
  const current=stages[task.stageIndex]===task.stage?task.stageIndex:stages.indexOf(task.stage),finished=task.stage==='done'&&['completed','ready_for_manual_review'].includes(task.status)
  stages.forEach((stage,index)=>{
    const active=index===current,done=finished||current>=0&&index<current
    const recorded=task.results?.filter(item=>item.stage===stage).at(-1)
    const state=task.status==='incomplete'&&task.stage==='done'&&recorded?(recorded.result.reviewAssessment?.objectiveGate==='partial'?'Inspeção incompleta':'Etapa analisada'):active?(task.status==='running'?'Em andamento':task.status==='queued'?'Na fila':task.status==='draft'?'Pronta para iniciar':labels[task.status]||task.status):done?'Concluída':'A executar'
    const card=el('li',undefined,'stage-card'+(active?' current':'')+(done?' finished':''));card.dataset.stage=stage
    if(active)card.setAttribute('aria-current','step')
    const step=task.customSteps?.[index]
    const isSkill=stage.startsWith('skill:')
    const label=isSkill&&step?.stage===stage?stepLabel(step):stageLabel(stage,task)
    const name=isSkill?literal('strong',label):el('strong',label)
    append(card,el('small',`Etapa ${index+1}`),name,el('span',state,'stage-state'));flow.append(card)
  })
  return flow
}
function activityBucket(task){
  if(task.organization?.state==='archived')return 'archived'
  if(task.organization?.state==='closed'||task.status==='completed')return 'closed'
  return ['running','queued'].includes(task.status)?'running':'pending'
}
function stalePolicyHelp(recovery,policy){
  return policy.version===1 || recovery==='new_approval'
    ? validationCopy('Autorização invalidada. Restaurar as condições não a reativa. É necessária uma nova aprovação.',
      'Authorization invalidated. Restoring conditions cannot reactivate it. A new approval is required.')
    : validationCopy('Restaure as condições aprovadas e consulte a política novamente. Se continuar bloqueada, revise a autorização.',
      'Restore the approved conditions and check the policy again. If still blocked, review the authorization.')
}

function fullAutoLabels(){
  const copy=validationCopy
  return {disabled:copy('Desativado','Disabled'),active:copy('Ativo','Active'),revoked:copy('Revogado','Revoked'),
    expired:copy('Expirado','Expired'),stale:copy('Autorização desatualizada','Stale authorization')}
}

function mobileSelfCheck(parent,projectId){
  const copy=validationCopy
  const details=advanced(parent,copy('Autodiagnóstico móvel','Mobile self-check'))
  append(details,
    el('p',copy('Na conexão MCP administrativa de origem, consulte os comandos abaixo. Se compatible for false, conclua o trabalho ativo, reabra a Factory e reconecte o cliente.',
      'On the originating administrative MCP connection, check the commands below. If compatible is false, finish active work, reopen Factory and reconnect the client.')),
    literal('pre','factory_capabilities {}\nfactory_mobile '+JSON.stringify({projectId,operation:'status'}),'path'),
    el('p',copy('supported indica suporte a formulários. Se for false, use uma conexão interativa autorizada com elicitation.form. enabled indica se as decisões móveis estão disponíveis agora. persistent indica confiança persistente. Com enabled ativo e persistent inativo, confira o prazo da sessão temporária em until.',
      'supported indicates form support. If false, use an authorized interactive connection with elicitation.form. enabled indicates whether mobile decisions are available now. persistent indicates persistent trust. When enabled is true and persistent is false, check the temporary session deadline in until.')),
    el('p',copy('Se enabled for false, confira o compartilhamento e a confiança no seletor local. Cada formulário exige uma decisão humana. Dot, Orca Relay e conectividade celular não foram verificados.',
      'If enabled is false, check sharing and trust in the local picker. Each form requires a human decision. Dot, Orca Relay and cellular connectivity are unverified.'),'muted'))
}

async function clientPermissions(){
  const copy=validationCopy
  const body=modal(copy('Permissões dos clientes','Client permissions'))
  const inventory=el('section'),selection=el('section')
  const loading=()=>el('p',copy('Consultando…','Loading…'),'muted')
  const unavailable=()=>el('p',copy('Consulta indisponível. Atualize as permissões e tente novamente.',
    'Read unavailable. Refresh permissions and try again.'),'error')
  append(body,button(copy('Atualizar permissões','Refresh permissions'),clientPermissions,'quiet'),
    el('p',copy('Escolha uma conexão administrativa. Para compartilhar um projeto, solicite factory_select nessa conexão e confirme no seletor local. Em Conectar assistente, escolha a conexão e use Gerenciar decisões móveis para alterar ou revogar a confiança, ou Revogar acesso para remover a conexão.',
      'Choose an administrative connection. To share a project, request factory_select on that connection and confirm in the local picker. In Connect assistant, choose the connection and use Manage mobile decisions to change or revoke trust, or Revoke access to remove the connection.')),
    el('p',copy('Full Auto usa somente assinaturas e termina na revisão humana. Uma autorização recuperável pode voltar a valer se as condições aprovadas forem restauradas. Revogue a autorização para impedir sua reutilização.',
      'Full Auto uses subscriptions only and ends at human review. A recoverable authorization may become active again if the approved conditions are restored. Revoke the authorization to prevent reuse.'),'muted'),inventory,selection)
  inventory.append(loading())
  try{
    const {clients,incomplete}=await api('factory.clients')
    if(!inventory.isConnected)return
    if(!Array.isArray(clients)||typeof incomplete!=='boolean'||clients.some(id=>typeof id!=='string'||!/^engineer-factory-[0-9a-f]{16}$/.test(id))){
      inventory.replaceChildren(unavailable());return
    }
    inventory.replaceChildren()
    if(incomplete)inventory.append(el('p',copy('Inventário incompleto. Confira as conexões no seletor local.',
      'Incomplete inventory. Check connections in the local picker.'),'error'))
    if(!clients.length&&!incomplete)inventory.append(el('p',copy('Nenhuma conexão administrativa ativa.','No active administrative connections.')))
    for(const client of clients)inventory.append(button(client,()=>inspectClient(client),'quiet'))
  }catch{inventory.replaceChildren(unavailable())}

  async function inspectClient(client){
    const list=el('section')
    selection.replaceChildren(literal('h3',client),list)
    list.append(loading())
    try{
      const access=await api('factory.mobile-preview',{client})
      if(!list.isConnected)return
      const {projects,trusted}=access
      if(access.client!==client||!Array.isArray(projects)||!Array.isArray(trusted)||
        projects.some(item=>typeof item?.id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(item.id))||
        trusted.some(id=>!projects.some(item=>item.id===id))){list.replaceChildren(unavailable());return}
      list.replaceChildren()
      if(!projects.length)list.append(el('p',copy('Nenhum projeto compartilhado.','No shared projects.')))
      for(const {id:projectId,name} of projects){
        const card=el('section',undefined,'card'),result=el('div')
        const registered=data.projects.find(item=>item.id===projectId)
        append(card,literal('h4',(registered&&registered.name===name?name+' · ':'')+projectId),
          el('p',trusted.includes(projectId)?copy('Confiança móvel persistente','Persistent mobile trust'):
            copy('Sem confiança móvel persistente','No persistent mobile trust')),
          button(copy('Consultar Full Auto','Check Full Auto'),()=>inspectPolicy(result,client,projectId),'quiet'),
          registered&&button(copy('Gerenciar Full Auto','Manage Full Auto'),()=>fullAutoForm(projectId,client),'quiet'),result)
        mobileSelfCheck(card,projectId)
        list.append(card)
      }
    }catch{list.replaceChildren(unavailable())}
  }

  async function inspectPolicy(result,client,projectId){
    result.replaceChildren(loading())
    try{
      const {status,policy,recovery}=await api('full-auto.status',{client,projectId})
      if(!result.isConnected)return
      const labels=fullAutoLabels()
      if(!Object.hasOwn(labels,status)||(status==='disabled'?policy!==null:policy?.client!==client||policy.projectId!==projectId)){
        result.replaceChildren(unavailable());return
      }
      result.replaceChildren(literal('p','Full Auto · '+labels[status]))
      if(!policy)return
      if(status==='stale')result.append(el('p',stalePolicyHelp(recovery,policy)))
      if(policy.mode==='persistent')result.append(el('p',copy('Persistente','Persistent')))
      if(policy.mode==='temporary')result.append(el('p',copy('Temporário','Temporary')))
      if(typeof policy.expiresAt==='string'&&Number.isFinite(Date.parse(policy.expiresAt)))
        result.append(literal('p',copy('Expiração · ','Expiration · ')+new Date(policy.expiresAt).toLocaleString(fmtLocale())))
      if(Array.isArray(policy.paths)&&policy.paths.length){
        const paths=policy.paths.filter(path=>typeof path==='string'&&path.length<=500&&/^[a-zA-Z0-9_@-][a-zA-Z0-9_@./-]*$/.test(path)&&
          path.replace(/\/$/,'').split('/').every(part=>part&&!part.startsWith('.')))
        if(paths.length)append(result,el('strong',copy('Caminhos da política','Policy paths')),literal('pre',paths.join('\n'),'path'))
        if(paths.length!==policy.paths.length)result.append(el('p',copy('Alguns caminhos não estão disponíveis.','Some paths are unavailable.'),'muted'))
      }
    }catch{result.replaceChildren(unavailable())}
  }
}

async function fullAutoForm(projectId,selectedClient=''){
  const copy=validationCopy
  const body=modal('Full Auto')
  const labels=fullAutoLabels()
  append(body,literal('p',project(projectId).name),
    el('p',copy('Escolha um cliente administrativo que já tenha acesso a este projeto. A Factory poderá aprovar o plano, aplicar propostas nos caminhos autorizados e executar as revisões. A execução termina na revisão humana.',
      'Choose an administrative client that already has access to this project. Factory can approve the plan, apply proposals within authorized paths and run reviews. Execution ends at human review.')),
    el('p',copy('Somente assinaturas. Sem exclusões, instalação, troca de provedor, créditos pagos, commits ou publicação. Confira a recarga automática na conta antes de autorizar. A verificação de cota não confirma essa configuração.',
      'Subscriptions only. No deletions, installation, provider fallback, paid credits, commits or publication. Check account auto-reload before authorizing. The allowance check cannot verify that setting.')))
  const client=el('input'),paths=el('textarea'),previewPanel=el('section'),statusPanel=el('section')
  const mode=el('select')
  for(const [value,label] of [['temporary',copy('Temporário — até 24 horas nesta sessão','Temporary — up to 24 hours in this session')],
    ['persistent',copy('Persistente — sem expiração, inclusive após reiniciar','Persistent — no expiration, including after restart')]]){
    const option=el('option',label);option.value=value;mode.append(option)
  }
  client.value=selectedClient
  client.placeholder='engineer-factory-…'
  paths.placeholder='src/example.mjs\ntests/'
  paths.rows=4
  const invalidate=()=>{revision++;previewPanel.replaceChildren()}
  let revision=0
  const checkPolicy=()=>button(copy('Consultar política','Check policy'),inspect,'quiet')
  let checkButton=checkPolicy()
  client.oninput=()=>{
    invalidate()
    statusPanel.replaceChildren()
    // A pending read belongs to the previous client. Keep the new selection usable.
    if(checkButton.disabled){
      const replacement=checkPolicy()
      checkButton.replaceWith(replacement)
      checkButton=replacement
    }
  }
  paths.oninput=mode.onchange=invalidate
  async function inspect(){
    invalidate()
    statusPanel.replaceChildren()
    const request=revision,owner=client.value.trim(),page=viewGeneration,generation=modalGeneration
    const current=()=>request===revision && statusPanel.isConnected && client.value.trim()===owner &&
      page===viewGeneration && generation===modalGeneration
    let state
    try{
      state=await api('full-auto.status',{projectId,client:owner})
    }catch(error){
      if(error instanceof ObsoleteResponse || !current())return
      statusPanel.append(el('p',copy('Consulta indisponível. Tente consultar a política novamente.',
        'Read unavailable. Try checking the policy again.'),'error'))
      return
    }
    if(!current())return
    if(state.policy && (state.policy.client!==owner || state.policy.projectId!==projectId))return
    statusPanel.append(el('p',labels[state.status]))
    if(!state.policy)return
    if(state.status==='stale')statusPanel.append(el('p',stalePolicyHelp(state.recovery,state.policy)))
    statusPanel.append(literal('pre',JSON.stringify(state.policy,null,2),'path'))
    if(!state.policy.revokedAt)statusPanel.append(button(copy('Revogar Full Auto','Revoke Full Auto'),async()=>{
      if(!statusPanel.isConnected || client.value.trim()!==owner)return
      invalidate()
      const decision=revision
      await api('full-auto.disable',{projectId,client:owner,digest:state.policy.digest})
      if(decision===revision && statusPanel.isConnected)await inspect()
    },'quiet'))
  }
  append(body,append(el('label'),el('span',copy('Cliente administrativo confiável','Trusted administrative client')),client),
    checkButton,statusPanel,
    append(el('label'),el('span',copy('Duração da autorização','Authorization duration')),mode),
    el('p',copy('A opção persistente continua ativa até a revogação ou uma mudança nas condições aprovadas. Cada nova autorização exige sua confirmação.',
      'Persistent authorization remains active until revoked or approved conditions change. Each new authorization requires your confirmation.')),
    append(el('label'),el('span',copy('Um caminho por linha. Termine diretórios com /.','One path per line. End directories with /.')),paths),
    button(copy('Ver política','Preview policy'),async()=>{
      invalidate()
      const request=revision
      const input={projectId,client:client.value.trim(),mode:mode.value,paths:paths.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)}
      const policy=await api('full-auto.preview',input)
      if(request!==revision || !previewPanel.isConnected || policy.projectId!==projectId || policy.client!==input.client ||
        policy.mode!==input.mode || policy.version!==2 || (input.mode==='persistent'?policy.expiresAt!==null:!(Date.parse(policy.expiresAt)>Date.now())))return
      const confirm=el('input');confirm.type='checkbox'
      const authorize=button(copy('Autorizar Full Auto','Authorize Full Auto'),async()=>{
        if(request!==revision || !previewPanel.isConnected || !confirm.checked || client.value.trim()!==input.client || mode.value!==input.mode)return
        invalidate()
        const decision=revision
        await api('full-auto.enable',{projectId,client:input.client,digest:policy.digest,confirm:true})
        if(decision===revision && statusPanel.isConnected)await inspect()
      },'',()=>!confirm.checked)
      authorize.disabled=true
      confirm.onchange=()=>{authorize.disabled=!confirm.checked}
      append(previewPanel,literal('pre',JSON.stringify(policy,null,2),'path'),
        append(el('label'),confirm,el('span',copy('Confirmo esta política e o digest exibido.','I confirm this policy and the displayed digest.'))),authorize)
    },'quiet'),previewPanel)
  body.append(button(copy('Ativar em vários projetos','Enable for multiple projects'),async()=>{
    invalidate()
    const request=revision,owner=client.value.trim()
    const result=await api('full-auto.batch-projects',{client:owner})
    if(request!==revision || !client.isConnected || client.value.trim()!==owner || result.client!==owner)return
    fullAutoBatchForm(projectId,owner,result.projects)
  },'quiet'))
  if(selectedClient)await inspect()
}
function fullAutoBatchForm(projectId,client,projects){
  const copy=validationCopy
  const body=modal(copy('Full Auto persistente em lote','Persistent Full Auto batch'))
  const selection=el('fieldset'),panel=el('section')
  let revision=0,busy=false
  const invalidate=()=>{revision++;panel.replaceChildren()}
  append(body,literal('p',client),el('p',copy(
    'Selecione de 2 a 10 projetos já compartilhados. Informe de 1 a 50 caminhos por projeto, um por linha. Termine diretórios com /.',
    'Select 2 to 10 already shared projects. Enter 1 to 50 paths per project, one per line. End directories with /.')),
    el('p',copy('A autorização permanece após reiniciar, até revogação ou mudança nas condições. Projetos futuros ficam de fora. Somente assinaturas, com revisão humana antes da entrega.',
      'Authorization survives restart until revoked or conditions change. Future projects are excluded. Subscriptions only, with human review before delivery.')),selection)
  const rows=projects.map(({id,name})=>{
    const checked=el('input'),paths=el('textarea')
    checked.type='checkbox';paths.disabled=true;paths.rows=3;paths.placeholder='src/example.mjs\ntests/'
    checked.onchange=()=>{paths.disabled=!checked.checked;invalidate()}
    paths.oninput=invalidate
    append(selection,append(el('label'),checked,literal('span',name+' · '+id)),
      append(el('label'),literal('span',copy('Caminhos de ','Paths for ')+name),paths))
    return {id,checked,paths}
  })
  const selected=()=>rows.filter(row=>row.checked.checked).map(row=>({projectId:row.id,
    paths:row.paths.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)}))
  const back=button(copy('Voltar à política individual','Back to individual policy'),()=>fullAutoForm(projectId,client),'quiet')
  const review=button(copy('Ver lote','Preview batch'),async()=>{
    if(busy)return
    invalidate()
    const request=revision,projects=selected()
    if(projects.length<2 || projects.length>10 || projects.some(item=>!item.paths.length || item.paths.length>50))
      invalid(copy('Selecione de 2 a 10 projetos com 1 a 50 caminhos cada.','Select 2 to 10 projects with 1 to 50 paths each.'))
    const preview=await api('full-auto.batch-preview',{client,projects})
    if(request!==revision || !panel.isConnected || preview.client!==client || preview.until<=Date.now() ||
      JSON.stringify(projects)!==JSON.stringify(selected()) || preview.items.length!==projects.length)return
    const ordered=[...projects].sort((a,b)=>a.projectId<b.projectId?-1:1)
    if(preview.items.some(({projectId,policy},index)=>projectId!==ordered[index].projectId || policy.projectId!==projectId ||
      policy.client!==client || policy.mode!=='persistent' || policy.version!==2 || policy.expiresAt!==null ||
      JSON.stringify(policy.paths)!==JSON.stringify([...ordered[index].paths].sort())))return
    const items=preview.items.map(({projectId,policy})=>({projectId,digest:policy.digest}))
    const authorize=button(copy('Confirmar no diálogo do sistema','Confirm in desktop dialog'),async()=>{
      if(busy || request!==revision || !panel.isConnected || !authorize.isConnected ||
        JSON.stringify(projects)!==JSON.stringify(selected()))return
      if(Date.now()>=preview.until){invalidate();invalid(copy('Prévia expirada. Confira o lote novamente.','Preview expired. Review the batch again.'))}
      busy=true;selection.disabled=true;review.disabled=true;back.disabled=true
      invalidate()
      panel.append(el('p',copy('Confira o lote no diálogo do sistema.','Review the batch in the desktop dialog.')))
      try{
        const result=await api('full-auto.batch-enable',{client,digest:preview.digest,items})
        if(!panel.isConnected)return
        if(result.status!=='enabled' || result.client!==client || result.digest!==preview.digest ||
          result.items.length!==items.length || result.items.some((item,index)=>item.projectId!==items[index].projectId || item.digest!==items[index].digest))
          throw new Error('Unexpected Full Auto batch receipt.')
        panel.replaceChildren(el('p',copy('Políticas persistentes ativadas.','Persistent policies enabled.')),
          literal('pre',JSON.stringify(result,null,2),'path'))
      }catch(error){
        if(panel.isConnected)panel.replaceChildren(el('p',copy(
          'Ativação não confirmada. Consulte cada política antes de tentar novamente.',
          'Activation was not confirmed. Check each policy before trying again.')))
        throw error
      }finally{busy=false;selection.disabled=false;review.disabled=false;back.disabled=false}
    })
    append(panel,literal('p',copy('Confirme até ','Confirm by ')+new Date(preview.until).toISOString()),
      literal('pre',JSON.stringify(preview,null,2),'path'),authorize)
  },'quiet')
  append(body,review,panel,back)
}
function cleanupButton(projectId){
  return button(validationCopy('Limpar worktrees','Clean up worktrees'),()=>cleanupForm(projectId),'quiet')
}
const deliveryLabels={
  merged:['Conteúdo integrado','Content merged'],pull_request_open:['Pull request ainda aberto','Pull request still open'],
  pushed_without_pull_request:['Branch enviada sem pull request','Branch pushed without a pull request'],
  local_changes_only:['Alterações apenas locais','Local changes only'],no_changes:['Sem alterações','No changes'],
  undetermined:['Entrega não confirmada','Delivery undetermined'],open:['aberto','open'],closed:['fechado sem integração','closed without merging'],
  untracked:['arquivo não rastreado','untracked file'],uncommitted:['alteração sem commit','uncommitted change'],unpushed:['commit não enviado','unpushed commit'],
  no_reviewed_content:['Não há propostas aplicadas para conferir.','There are no applied proposals to check.'],
  no_net_change:['O conteúdo voltou ao estado inicial.','The content returned to its initial state.'],
  read_only_activity:['Atividade somente de leitura.','Read-only activity.'],unsupported_target:['Tipo de atividade não compatível.','Unsupported activity type.'],
  activity_active:['A atividade está em uso.','The activity is active.'],activity_changed_or_active:['A atividade mudou ou está em uso.','The activity changed or is active.'],
  activity_base_unavailable:['O commit inicial não está disponível.','The starting commit is unavailable.'],
  base_unknown:['Não foi possível identificar a branch de destino.','The target branch could not be identified.'],
  branch_unknown:['Não foi possível identificar a branch da atividade.','The activity branch could not be identified.'],
  base_reverted:['O conteúdo foi revertido na branch de destino.','The content was reverted on the target branch.'],
  worktree_missing:['A worktree não foi encontrada.','The worktree was not found.'],worktree_unreadable:['Não foi possível conferir a worktree.','The worktree could not be checked.'],
  local_work_at_risk:['Há trabalho local sem uma cópia confirmada.','Local work has no confirmed copy.'],
  local_work_limit:['O trabalho local excede o limite da verificação.','Local work exceeds the check limit.'],
  content_not_proven:['Não foi possível confirmar o conteúdo revisado.','The reviewed content could not be confirmed.'],
  pull_request_closed:['O pull request foi fechado sem integração.','The pull request was closed without merging.'],
  pull_request_other_target:['O pull request aponta para outro destino.','The pull request targets another destination.'],
  pull_request_ambiguous:['Não foi possível identificar um único pull request.','A unique pull request could not be identified.'],
  pushed_pull_request_unknown:['A branch foi enviada, mas o pull request não pôde ser conferido.','The branch was pushed, but the pull request could not be checked.'],
  proposal_unavailable:['Uma proposta aplicada não está disponível.','An applied proposal is unavailable.'],
  reviewed_path_limit:['Há caminhos revisados demais para esta verificação.','There are too many reviewed paths for this check.'],
  history_limit:['O histórico excede o limite da verificação.','History exceeds the check limit.'],
  time_limit:['A verificação atingiu o limite de tempo.','The check reached its time limit.'],
  git_unavailable:['Não foi possível consultar o Git.','Git could not be queried.'],git_timeout:['A consulta ao Git expirou.','The Git query timed out.'],
  git_output_limit:['A resposta do Git excede o limite.','The Git response exceeds the limit.'],
  github_remote_unsupported:['O repositório remoto não é compatível com a consulta ao GitHub.','The remote repository does not support this GitHub lookup.'],
  github_login_required:['Conecte o GitHub para conferir pull requests.','Connect GitHub to check pull requests.'],
  github_unavailable:['Não foi possível consultar o GitHub.','GitHub could not be reached.'],github_timeout:['A consulta ao GitHub expirou.','The GitHub query timed out.'],
  github_limit:['O limite de consultas ao GitHub foi atingido.','The GitHub lookup limit was reached.'],
  github_invalid_response:['O GitHub devolveu uma resposta inválida.','GitHub returned an invalid response.'],
  github_tree_truncated:['O GitHub devolveu uma lista incompleta de arquivos.','GitHub returned an incomplete file list.'],
  check_failed:['A verificação não pôde ser concluída.','The check could not be completed.'],
}
function deliveryLabel(code){return Object.hasOwn(deliveryLabels,code)?validationCopy(...deliveryLabels[code]):code}
function renderOutsideDelivery(parent,item,compact=false){
  if(!item)return
  const copy=validationCopy
  const summary=literal('p',[copy('Entrega externa','Outside delivery'),deliveryLabel(item.state),
    copy('Verificada em ','Checked at ')+new Date(item.checkedAt).toLocaleString(fmtLocale()),
    item.stale&&copy('Desatualizada','Stale')].filter(Boolean).join(' · '),item.stale?'callout':'muted')
  summary.dataset.outsideDelivery='';parent.append(summary)
  if(compact)return
  if(item.pull){
    const {number,state,url}=item.pull
    const status=state==='merged'?copy('integrado','merged'):deliveryLabel(state)
    const line=literal('p','Pull request #'+number+' · '+status,state==='open'?'callout':'')
    try{
      const link=new URL(url)
      if(link.origin==='https://github.com'&&!link.username&&!link.password){
        const anchor=el('a',copy('Ver no GitHub','View on GitHub'))
        anchor.href=link.href;anchor.target='_blank';anchor.rel='noopener noreferrer'
        line.append(document.createTextNode(' · '),anchor)
      }
    }catch{}
    parent.append(line)
  }
  if(item.changedAfterReview)parent.append(el('p',copy('O conteúdo mudou após a revisão.','Content changed after review.'),'callout'))
  if(item.sharedWith?.length){
    parent.append(el('p',copy('Branch ou worktree compartilhada com outras atividades.','Branch or worktree shared with other activities.'),'callout'))
    for(const id of item.sharedWith)parent.append(literal('p',id,'path'))
  }
  for(const reason of item.reasons||[])parent.append(literal('p',deliveryLabel(reason)))
  if(item.differingPaths?.length){
    const paths=advanced(parent,copy('Caminhos divergentes','Differing paths')+' ('+item.differingPaths.length+')')
    for(const path of item.differingPaths)paths.append(literal('p',path,'path'))
  }
  if(item.atRiskCount){
    const work=advanced(parent,copy('Trabalho local em risco','Local work at risk')+' ('+item.atRiskCount+')')
    for(const entry of item.atRisk||[])work.append(literal('p',entry.path+' · '+deliveryLabel(entry.kind),'path'))
    if(item.atRiskCount>(item.atRisk?.length||0))work.append(el('p',copy('A lista exibida é parcial.','Only part of the list is shown.')))
  }
}
function canCloseDelivery(item){return item?.eligible===true&&!item.atRiskCount&&!item.atRisk?.length}
async function checkOutsideDeliveries(projectId){
  const copy=validationCopy,body=modal(copy('Entregas externas','Outside deliveries'))
  const generation=modalGeneration,items=new Map()
  const current=()=>dialog.open&&generation===modalGeneration
  const progress=el('p',copy('Verificando atividades abertas…','Checking open activities…'))
  progress.setAttribute('role','status')
  append(body,literal('p',project(projectId).name),progress)
  let offset=0,listDigest,total
  try{
    while(current()){
      const page=await api('task.delivery-check',{projectId,offset})
      if(!current())return
      if(page.projectId!==projectId||page.offset!==offset)throw new Error()
      if(offset===0){listDigest=page.listDigest;total=page.total}
      else if(page.listDigest!==listDigest||page.total!==total)throw new Error()
      for(const item of page.items)items.set(item.id,item)
      progress.textContent=copy('Atividades verificadas','Activities checked')+' · '+items.size+' / '+page.total
      if(page.nextOffset===null){
        if(items.size!==total)throw new Error()
        break
      }
      if(!Number.isSafeInteger(page.nextOffset)||page.nextOffset<=offset)throw new Error()
      offset=page.nextOffset
    }
  }catch(error){
    if(error instanceof ObsoleteResponse||!current())return
    body.append(el('p',copy('Verificação incompleta. Os resultados recebidos foram mantidos.','Check incomplete. Results received so far were kept.'),'callout'))
  }
  if(!current())return
  const ordered=[...items.values()].sort((a,b)=>Number(canCloseDelivery(b))-Number(canCloseDelivery(a)))
  if(!ordered.length)body.append(el('p',copy('Nenhuma atividade verificada.','No activities checked.')))
  for(let start=0;start<ordered.length;start+=50){
    const batch=ordered.slice(start,start+50),ids=batch.map(item=>item.id)
    const range=ordered.length>50?' · '+(start+1)+'–'+(start+batch.length):''
    body.append(button(copy('Conferir encerramento','Preview closure')+range,()=>deliveryClosure(projectId,ids)))
    if(!start&&ordered.length>50)body.append(el('p',copy('Atividades nas próximas prévias','Activities in later previews')+' · '+(ordered.length-50)))
    const list=advanced(body,copy('Resultados da verificação','Check results')+range)
    for(const item of batch){
      const panel=append(el('section',undefined,'section'),literal('strong',item.title||item.id))
      renderOutsideDelivery(panel,item);list.append(panel)
    }
  }
  await refresh(false);updateActivityCards()
}
async function deliveryClosure(projectId,ids){
  const copy=validationCopy,body=modal(copy('Encerrar entregas externas','Close outside deliveries'))
  const generation=modalGeneration,heading=body.firstElementChild
  const retry=()=>button(copy('Gerar nova prévia','Create a new preview'),()=>deliveryClosure(projectId,ids),'quiet')
  const changed=()=>{
    const message=el('p',copy('A prévia mudou ou foi recusada. Confira uma nova prévia antes de encerrar.','The preview changed or was rejected. Review a new preview before closing.'),'callout')
    message.setAttribute('role','alert');body.replaceChildren(heading,message,retry())
  }
  const packet=async()=>{
    const view=await api('task.delivery-close-preview',{projectId,ids})
    if(view.projectId!==projectId||!view.digest||view.items.length!==ids.length||view.items.some((item,index)=>item.id!==ids[index]))throw new Error()
    return view
  }
  const loading=el('p',copy('Conferindo a entrega…','Checking delivery…'));loading.setAttribute('role','status');body.append(loading)
  let preview
  try{preview=await packet()}catch(error){if(!(error instanceof ObsoleteResponse)&&generation===modalGeneration)changed();return}
  if(!dialog.open||generation!==modalGeneration)return
  loading.remove()
  append(body,literal('p',project(projectId).name),literal('p','Digest · '+preview.digest,'path'),
    el('p',copy('Encerrar preserva o histórico, as worktrees, as branches e os arquivos. Um pull request aberto continuará aberto.','Closing preserves history, worktrees, branches and files. An open pull request stays open.')))
  const controls=[]
  const groups=[copy('Elegíveis para encerramento','Eligible for closure'),copy('Trabalho local em risco','Local work at risk'),copy('Não confirmadas','Undetermined')]
  const group=item=>item.atRiskCount||item.atRisk?.length?1:canCloseDelivery(item)?0:2
  groups.forEach((title,index)=>{
    const items=preview.items.filter(item=>group(item)===index)
    body.append(el('h3',title+' ('+items.length+')'))
    for(const item of items){
      const panel=el('section',undefined,'card section'),box=el('input')
      box.type='checkbox';box.value=item.id;box.checked=false;box.disabled=index!==0
      panel.append(append(el('label'),box,literal('span',(item.title||item.id)+' · '+item.id,'path')))
      renderOutsideDelivery(panel,item);body.append(panel);controls.push({box,item})
    }
  })
  const note=field(body,copy('Motivo do encerramento','Closure reason'),'deliveryNote','','textarea');note.maxLength=1000
  const confirm=field(body,copy('Confirmo o encerramento das atividades selecionadas.','I confirm closure of the selected activities.'),'deliveryConfirm','','checkbox')
  const cancel=button(copy('Cancelar','Cancel'),()=>dialog.close(),'quiet')
  const close=dialog.querySelector('form[method="dialog"] button')
  const selection=()=>controls.filter(({box})=>box.checked).map(({item})=>item.id)
  let submitted=false,confirmed=[]
  const matches=()=>confirm.checked&&confirmed.length>0&&JSON.stringify(confirmed)===JSON.stringify(selection())&&
    controls.every(({box,item})=>!box.checked||box.value===item.id&&canCloseDelivery(item))
  const disabled=()=>submitted||!matches()||!note.value.trim()||note.value.length>1000
  const apply=button(copy('Encerrar selecionadas','Close selected'),async()=>{
    if(submitted)return
    if(!matches()){changed();return}
    if(disabled())return
    submitted=true
    const selectedIds=[...confirmed],reason=note.value
    const pending=el('p',copy('Conferindo a seleção e aguardando o resultado…','Checking the selection and waiting for the result…'),'callout')
    pending.setAttribute('role','status');body.append(pending)
    const preventDismiss=event=>event.preventDefault()
    dialog.dataset.cleanupPending='true';cancel.disabled=close.disabled=note.disabled=confirm.disabled=true
    for(const {box} of controls)box.disabled=true
    dialog.addEventListener('cancel',preventDismiss);close.form.addEventListener('submit',preventDismiss)
    let sent=false,response
    try{
      const current=await packet()
      if(current.digest!==preview.digest||!matches()||note.value!==reason||
        !selectedIds.every(id=>canCloseDelivery(current.items.find(item=>item.id===id)))){changed();return}
      sent=true
      response=await api('task.delivery-close',{projectId,ids,selectedIds,digest:preview.digest,confirm:true,note:reason})
      if(response.projectId!==projectId||response.results.length!==selectedIds.length||
        response.results.some((entry,index)=>entry.id!==selectedIds[index]||!['closed','failed'].includes(entry.status)))throw new Error()
    }catch(error){
      if(error instanceof ObsoleteResponse)throw error
      if(!sent||error.status===400)changed()
      else{
        const warning=el('p',copy('Resultado incerto. Confira as atividades antes de tomar outra decisão. O encerramento não será reenviado.','Outcome unknown. Inspect the activities before another decision. Closure will not be retried.'),'callout')
        warning.setAttribute('role','alert');body.replaceChildren(heading,warning)
      }
      try{await refresh(false)}catch(refreshError){
        if(refreshError instanceof ObsoleteResponse)throw refreshError
        return
      }
      updateActivityCards();return
    }finally{
      dialog.removeEventListener('cancel',preventDismiss);close.form.removeEventListener('submit',preventDismiss)
      cancel.disabled=close.disabled=false;delete dialog.dataset.cleanupPending;pending.remove()
    }
    const result=modal(copy('Resultado do encerramento','Closure results'))
    for(const entry of response.results){
      const item=preview.items.find(item=>item.id===entry.id)
      const panel=append(el('section',undefined,'card section'),literal('strong',(item.title||item.id)+' · '+entry.id),
        el('p',entry.status==='closed'?copy('Encerrada','Closed'):copy('Não encerrada','Not closed')))
      if(entry.reason)panel.append(literal('p',deliveryLabel(entry.reason),'callout'))
      result.append(panel)
    }
    result.append(button(copy('Fechar','Close'),()=>dialog.close(),'quiet'))
    await refresh(true,true,{preserveDialog:true})
  },'',disabled)
  const update=()=>{apply.disabled=disabled()}
  for(const {box} of controls)box.onchange=()=>{confirm.checked=false;confirmed=[];update()}
  confirm.onchange=()=>{confirmed=confirm.checked?selection():[];update()}
  note.oninput=update;update();append(body,apply,cancel)
  await refresh(false);updateActivityCards()
}
async function cleanupForm(projectId){
  const copy=validationCopy
  const preview=await api('workspace.cleanup-preview',{projectId})
  const body=modal(copy('Limpeza opcional de worktrees','Optional worktree cleanup'))
  const reasons={
    principal:copy('Checkout principal','Principal checkout'),runtime:copy('Factory em execução ou dados privados','Running Factory or private data'),
    protected:copy('Projeto ou fonte de instruções em uso','Registered project or instruction source'),locked:copy('Bloqueada pelo Git','Locked by Git'),
    missing:copy('Diretório ausente','Missing directory'),prunable:copy('Registro pendente de manutenção do Git','Prunable Git record'),
    conflict:copy('Conflito ou identidade ambígua','Conflict or ambiguous identity'),nested:copy('Repositório ou worktree aninhada','Nested repository or worktree'),
    submodule:copy('Submódulo presente','Submodule present'),operation:copy('Operação Git em andamento','Git operation in progress'),
    activity:copy('Atividade não finalizada','Unfinished activity'),active:copy('Execução ou prévia ativa','Active run or preview'),
    ownership:copy('Cadastro ou identificação divergente','Registration or ownership mismatch'),unsafe:copy('Caminho, link ou leitura insegura','Unsafe path, link or unreadable data'),
    modified:copy('Alterações locais incompatíveis','Unsupported local changes'),index:copy('Índice com entradas ocultas ou especiais','Hidden or special index entries'),
    busy:copy('Ambiente ocupado','Workspace busy'),stale:copy('A prévia mudou','Preview changed'),preservation:copy('Falha na preservação','Preservation failed'),
    reference:copy('Falha na referência de recuperação','Recovery reference failed'),git:copy('O Git recusou a remoção','Git refused removal'),record:copy('Confira o registro e a recuperação manualmente','Check registration and recovery manually')
  }
  append(body,literal('p',project(projectId).name),el('p',copy('A remoção é local e preserva as branches. Arquivos ignorados e rascunhos elegíveis serão preservados em armazenamento privado. Diretórios indicados serão movidos por inteiro e permanecerão na recuperação mesmo se a remoção falhar.','Removal is local and keeps branches. Ignored files and eligible drafts will be preserved in private storage. Listed directories will be moved intact and remain in recovery even if removal fails.')),literal('p','Digest · '+preview.digest,'path'))
  const controls=[]
  for(const item of preview.candidates){
    const panel=el('section',undefined,'card section')
    const checkbox=el('input');checkbox.type='checkbox';checkbox.value=item.id;checkbox.disabled=item.status!=='eligible'
    const label=append(el('label'),checkbox,literal('span',item.path,'path'))
    append(panel,label,literal('p',(item.branch||copy('HEAD destacado','Detached HEAD'))+' · '+(item.head||'—'),'path'),el('p',checkbox.disabled?copy('Bloqueada','Blocked'):copy('Disponível para remoção','Eligible for removal')))
    for(const reason of item.blockers)panel.append(el('p',reasons[reason]||reason,'callout'))
    if(item.preserve.length){
      const files=advanced(panel,copy('Arquivos a preservar','Files to preserve')+' ('+item.preserve.length+')')
      for(const file of item.preserve)files.append(literal('p',file.path+' · '+(file.ignored?copy('ignorado','ignored'):copy('rascunho','draft'))+(file.kind==='directory'?copy(' · mover diretório inteiro',' · move entire directory'):file.kind==='link'?copy(' · link simbólico',' · symbolic link'):''),'path'))
    }
    controls.push(checkbox);body.append(panel)
  }
  const confirm=field(body,copy('Confirmo a remoção das worktrees selecionadas e a preservação indicada.','I confirm removal of the selected worktrees and the listed preservation.'),'cleanupConfirm','','checkbox')
  const selection=()=>controls.filter(node=>node.checked&&!node.disabled).map(node=>node.value)
  const cancel=button(copy('Cancelar','Cancel'),()=>dialog.close(),'quiet')
  const close=dialog.querySelector('form[method="dialog"] button')
  const preventDismiss=event=>event.preventDefault()
  async function submit(candidateIds){
    const pending=el('p',copy('Remoção em andamento. Aguarde o resultado.','Removal in progress. Wait for the result.'),'callout')
    pending.setAttribute('role','status')
    body.append(pending)
    dialog.dataset.cleanupPending='true'
    cancel.disabled=close.disabled=true
    dialog.addEventListener('cancel',preventDismiss)
    close.form.addEventListener('submit',preventDismiss)
    try{
      return await api('workspace.cleanup-apply',{projectId,candidateIds,digest:preview.digest,confirm:true})
    }finally{
      dialog.removeEventListener('cancel',preventDismiss)
      close.form.removeEventListener('submit',preventDismiss)
      cancel.disabled=close.disabled=false
      delete dialog.dataset.cleanupPending
      pending.remove()
    }
  }
  let submitted=false
  const disabled=()=>submitted||!confirm.checked||!selection().length
  const apply=button(copy('Remover selecionadas','Remove selected'),async()=>{
    const candidateIds=selection()
    if(disabled())return
    submitted=true
    for(const node of [...controls,confirm]){node.checked=false;node.disabled=true}
    let response
    try{response=await submit(candidateIds)}
    catch(error){
      if(error instanceof ObsoleteResponse)throw error
      body.append(el('p',copy('Não foi possível confirmar esta prévia. Confira o estado atual antes de tentar novamente.','This preview could not be confirmed. Check the current state before retrying.'),'callout'),cleanupButton(projectId))
      await refresh(true,true,{preserveDialog:true});return
    }
    const result=modal(copy('Resultado da limpeza','Cleanup results'))
    for(const entry of response.results){
      const item=preview.candidates.find(candidate=>candidate.id===entry.id)
      const panel=el('section',undefined,'card section')
      append(panel,literal('p',item?.path||entry.id,'path'),el('p',entry.status==='removed'?copy('Removida','Removed'):copy('Não removida','Not removed')))
      if(entry.reason)panel.append(el('p',reasons[entry.reason]||entry.reason,'callout'))
      if(entry.recoveryId)panel.append(literal('p',copy('Cópia privada · ','Private copy · ')+'worktree-recovery-'+entry.recoveryId,'path'))
      if(entry.recoveryRef)panel.append(literal('p',copy('Referência de recuperação · ','Recovery reference · ')+entry.recoveryRef,'path'))
      result.append(panel)
    }
    result.append(cleanupButton(projectId),button(copy('Fechar','Close'),()=>dialog.close(),'quiet'))
    await refresh(true,true,{preserveDialog:true})
  },'',disabled)
  const update=()=>{apply.disabled=disabled()}
  for(const node of controls)node.onchange=()=>{confirm.checked=false;update()}
  confirm.onchange=update;update()
  append(body,apply,cancel)
}
function organizationForm(task){
  const body=modal('Organizar atividade · '+task.title)
  append(body,el('p','Encerrar retira a atividade das pendências, preservando etapas incompletas, perguntas e apontamentos. Arquivar oculta da lista principal. Nenhuma dessas ações aprova código ou apaga histórico.'))
  const action=select(body,'Ação',[{id:'close',label:'Encerrar e mover para concluídas / encerradas'},{id:'archive',label:'Arquivar e ocultar da lista principal'},{id:'reopen',label:'Reabrir / restaurar na lista'},{id:'group',label:'Definir grupo de atividade ou feature'}]);action.name='organizationAction'
  const group=field(body,'Grupo / feature (vazio usa a atividade original)','activityGroup',task.organization?.group||'');group.maxLength=120;group.parentElement.hidden=true
  action.onchange=()=>{group.parentElement.hidden=action.value!=='group'}
  const note=field(body,'Motivo','organizationNote','','textarea')
  body.append(button('Salvar organização',async()=>{if(!note.value.trim())invalid('Informe o motivo.',note);const selectedAction=action.value;await api('task.organize',{id:task.id,action:selectedAction,group:group.value,note:note.value});if(['close','archive'].includes(selectedAction)){const done=modal(validationCopy('Organização salva','Organization saved'));append(done,el('p',validationCopy('O histórico foi preservado. A limpeza de worktrees é opcional.','History was preserved. Worktree cleanup is optional.')),cleanupButton(task.projectId),button(validationCopy('Fechar','Close'),()=>dialog.close(),'quiet'));await refresh(true,false,{preserveDialog:true})}else{dialog.close();await refresh()}}))
}
function renderImportedReviews(container,item){
  if(item.provider!=='github'||item.kind!=='pull')return
  const reviews=item.reviews||[]
  container.append(el('p',reviews.length+' comentários e avaliações importados · '+reviews.filter(review=>review.state==='CHANGES_REQUESTED').length+' avaliações com alterações solicitadas.','callout'))
  if(item.truncated)container.append(el('p','Importação parcial: o limite de comentários foi atingido. Há contexto adicional no GitHub.','callout'))
  for(const review of reviews){
    const entry=el('section',undefined,'section')
    append(entry,el('strong',[review.state==='CHANGES_REQUESTED'?'Alterações solicitadas':review.state||'Comentário',review.author,review.path&&(review.path+(review.line?':'+review.line:''))].filter(Boolean).join(' · ')),el('p',review.body||'Avaliação sem texto.','message'))
    if(review.url){try{const url=new URL(review.url);if(url.protocol==='https:'&&url.hostname==='github.com'){const link=el('a','Ver no GitHub');link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';entry.append(link)}}catch{}}
    container.append(entry)
  }
  container.append(el('p','Para tratar os pedidos, selecione “Revisar e corrigir”. Os pedidos serão conferidos contra o código atual; plano e alterações continuam sujeitos à aprovação.','muted'))
}
function since(at){
  const seconds=Math.max(0,Math.floor((Date.now()-Date.parse(at))/1000))
  return seconds<60?seconds+' s':Math.floor(seconds/60)+' min'
}
function progressText(task,progress){
  if(!progress)return ''
  if(task.status==='awaiting_changes_approval'&&Number.isInteger(progress.pendingFiles))return 'Diff pronto para aprovação · '+progress.pendingFiles+(progress.pendingFiles===1?' arquivo':' arquivos')
  const notices=locale==='en'?{capacity:'Provider reported insufficient capacity',retry:'Provider reported a retry',timeout:'Response timed out',error:'Failure recorded'}:{capacity:'Provedor informou falta de capacidade',retry:'Provedor informou nova tentativa',timeout:'Tempo de resposta esgotado',error:'Falha registrada'}
  if(task.status==='failed')return notices[progress.providerNotice]||''
  if(task.status!=='running'||!progress.startedAt||!progress.lastAction)return ''
  const action=progress.lastAction
  if(locale==='en'){
    const operation={command_execution:'Command',mcp_tool_call:'Tool call',web_search:'Search'}[action.kind]
    const actionText=operation?(action.file?'Read '+action.file:operation+({started:' · started',completed:' · completed',failed:' · failed'}[action.phase]||'')):'Stage started'
    return (notices[progress.providerNotice]||'Waiting for the worker')+'. '+actionText+' '+since(action.at)+' ago. Stage time: '+since(progress.startedAt)+(progress.limitMinutes?' of '+progress.limitMinutes+' min':'')+'.'
  }
  const operation={command_execution:'Comando',mcp_tool_call:'Consulta a ferramenta',web_search:'Busca'}[action.kind]
  const actionText=operation?(action.file?'Consultou '+action.file:operation+({started:' · início registrado',completed:' · conclusão registrada',failed:' · falha registrada'}[action.phase]||'')):'Etapa iniciada'
  const wait=notices[progress.providerNotice]||'Aguardando retorno do executor'
  return wait+'. '+actionText+' há '+since(action.at)+'. Tempo da etapa: '+since(progress.startedAt)+(progress.limitMinutes?' de '+progress.limitMinutes+' min':'')+'.'
}

// A running server can keep its pinned runner while serving the updated UI.
const previousServerProgress=new Map()
function previousServerProgressKey(task){
  return [task.status,task.stage,task.attempts,task.updatedAt].join('/')
}
function progressFromInspection(result){
  if(result.task.progress!==undefined)return result.task.progress
  if(result.task.status==='awaiting_changes_approval')return {pendingFiles:new Set(result.proposals.filter(p=>['pending','deferred'].includes(p.status)).flatMap(p=>p.changes.map(c=>c.path))).size}
  if(result.task.status!=='running')return null
  const start=result.events.findLastIndex(e=>e.type==='stage_started'&&e.data.stage===result.task.stage)
  if(start<0)return null
  const event=result.events.slice(start+1).findLast(e=>e.type==='model'&&e.data.type==='activity'&&['command_execution','mcp_tool_call','web_search'].includes(e.data.itemType))
  return {startedAt:result.events[start].at,limitMinutes:result.task.limits?.minutes,lastAction:event?{at:event.at,kind:event.data.itemType,phase:'started'}:{at:result.events[start].at,kind:'stage_started'}}
}
async function loadPreviousServerProgress(){
  if(activityQuery.trim()||stationFilter)return
  const tasks=data.tasks.filter(t=>t.projectId===selected&&t.progress===undefined&&['running','awaiting_changes_approval'].includes(t.status)&&!['closed','archived'].includes(t.organization?.state))
  for(const task of tasks){
    if(activityQuery.trim()||stationFilter)return
    const key=previousServerProgressKey(task)
    let cached=previousServerProgress.get(task.id)
    if(!cached||cached.key!==key){
      const result=await api('task.inspect',{id:task.id})
      if(result.task.id!==task.id||result.task.status!==task.status)continue
      cached={key,progress:progressFromInspection(result)};previousServerProgress.set(task.id,cached)
    }else if(task.status==='running'&&cached.progress){
      const response=await api('task.progress',{id:task.id})
      const event=response.lastEvent
      if(response.status===task.status&&response.attempts===task.attempts&&event?.type==='model'&&event.data.type==='activity'&&['command_execution','mcp_tool_call','web_search'].includes(event.data.itemType)){
        cached.progress.lastAction={at:event.at,kind:event.data.itemType,phase:'started'}
      }
    }
  }
}
function activityStation(stage, task) {
  if (['intake','plan','feature-decompose','feature-split-prs','backlog-triage'].includes(stage)) return 'planning'
  if (['execute','remediate','simplify','propose','documentation','openapi'].includes(stage)) return 'implementation'
  if (['quality','review','answer','understanding','documentation-check','commit-plan','draft-pr'].includes(stage)) return 'review'
  if (typeof stage === 'string' && stage.startsWith('skill:')) {
    const step = task?.customSteps?.find(item => item.stage === stage)
    if (step?.mode === 'write') return 'implementation'
    const planIdx = task?.stages?.indexOf('plan') ?? -1
    const idx = task?.stages?.indexOf(stage) ?? -1
    if (planIdx >= 0 && idx >= 0 && idx < planIdx) return 'planning'
    return 'review'
  }
  return ''
}

const validationCopy = (pt,en) => locale === 'en' ? en : pt
const validationNames = {
  eslint:['ESLint','ESLint'], isolated:['Testes isolados','Isolated tests'], integration:['Testes de integração','Integration tests'],
  full:['Suíte completa obrigatória antes do commit','Mandatory full suite before commit'], typecheck:['Verificação de tipos','Typecheck'], openapi:['Validação OpenAPI','OpenAPI validation'],
  external:['Evidência externa','External evidence'], condition:['Condição do parecer','Review condition'],
}
const validationStates = {
  passed:['Passou','Passed'], failed_code:['Falhou no código','Code failed'], did_not_start:['Não iniciou','Did not start'],
  pending:['Pendente','Pending'], not_applicable:['Não aplicável','Not applicable'], unknown:['Indeterminado ou sem registro','Unknown or not recorded'],
}
const reviewVerdicts = {
  approved:['Aprovado','Approved'], approved_with_conditions:['Aprovado com condições','Approved with conditions'],
  blocked:['Bloqueado','Blocked'], unknown:['Sem parecer registrado','No verdict recorded'],
}
const validationSources = {
  factory:['Engineer Factory','Engineer Factory'], operator:['Operador','Operator'], readiness:['Prontidão do workspace','Workspace readiness'],
  review:['Parecer','Review'], none:['Sem registro','Not recorded'],
}
const reviewGateNames = {
  scope:['Escopo','Scope'], architecture:['Arquitetura','Architecture'], security:['Segurança','Security'],
  reliability:['Confiabilidade','Reliability'], contracts:['Contratos','Contracts'], tests:['Testes','Tests'], design:['Design','Design'],
}
function reviewGateName(gate) {
  return Object.hasOwn(reviewGateNames, gate) ? validationCopy(...reviewGateNames[gate]) : undefined
}
function validationLabel(item, reviewStatus) {
  if (item.text) {
    const condition = reviewStatus?.conditions?.find(condition => condition.id === item.id)
    const gate = condition?.sources?.find(source => source.gate)?.gate
    const name = reviewGateName(gate)
    return name ? name+' · '+item.text : item.text
  }
  return validationCopy(...(validationNames[item.id] || validationNames[item.kind] || validationNames.external))
}
const mergeValidationReasons = {
  awaiting_external_result:['Aguardando evidência externa ou CI.','Awaiting external evidence or CI.'],
  external_executor_required:['Registre o resultado externo deste item.','Record the external result for this item.'],
  external_start_reason_not_recorded:['Motivo da falha ao iniciar não registrado.','Start failure reason not recorded.'],
  process_interrupted:['Execução interrompida.','Execution interrupted.'],
  test_environment_unavailable:['Ambiente dos testes indisponível.','Test environment unavailable.'],
  test_executable_unavailable:['Executável dos testes indisponível.','Test executable unavailable.'],
  test_assertion_failed:['Os testes registraram falha de asserção.','Tests reported an assertion failure.'],
  cause_not_recorded:['A causa da falha está indeterminada.','The failure cause is unknown.'],
  validation_result_unavailable:['Resultado indisponível.','Result unavailable.'],
  validation_preparation_failed:['Falha ao preparar a verificação.','Check preparation failed.'],
  not_selected:['Fora da seleção.','Not selected.'],
  not_pending:['Sem nova execução pendente.','No retry pending.'],
  no_matching_files:['Nenhum arquivo aplicável.','No matching files.'],
  skipped_no_paths:['Nenhum arquivo aplicável.','No matching files.'],
  not_declared:['Ferramenta ou receita ausente.','Tool or recipe not declared.'],
  no_verified_installation:['Instalação sem verificação.','No verified installation.'],
  conflicting_plugin_installations:['Instalações de plugins em conflito.','Conflicting plugin installations.'],
  eslint_or_sandbox_failed:['Falha do ESLint ou do sandbox.','ESLint or sandbox failed.'],
}
function validationReason(reason) {
  const translation = Object.hasOwn(mergeValidationReasons, reason) ? mergeValidationReasons[reason]
    : Object.hasOwn(workspaceReadinessReasons, reason) ? workspaceReadinessReasons[reason] : null
  return translation ? validationCopy(...translation) : reason
}
function mergeValidationPanel(task) {
  const panel = el('section',undefined,'handoff-summary')
  panel.dataset.mergeValidation = ''
  const {reviewStatus,mergeValidation} = task.handoff
  let preview = null, approvalNote = '', confirmed = false, busy = false, running = false, errorText = ''
  const eligible = mergeValidation.checks.filter(item => item.kind === 'local' && ['pending','did_not_start'].includes(item.status) &&
    (item.id === 'eslint' || item.recipeDigest))
  let checkIds = eligible.filter(item=>['eslint','isolated','integration'].includes(item.id)).map(item=>item.id)
  const invalidatePreview = () => {
    preview = null
    approvalNote = ''
    confirmed = false
  }
  const copy = validationCopy
  const act = async action => {
    busy = true; errorText = ''; panel.redraw()
    try { await action() }
    catch (error) {
      if (error instanceof ObsoleteResponse) return
      errorText = error.message
    } finally { busy = false; running = false; if (panel.isConnected) panel.redraw() }
  }
  panel.redraw = () => {
    const verdict = reviewVerdicts[reviewStatus?.verdict] || reviewVerdicts.unknown
    panel.replaceChildren(el('h3',copy('Status da revisão','Review status')),el('p',copy(...verdict)))
    if (reviewStatus?.quality) panel.append(el('p','Quality · '+copy(...(reviewVerdicts[reviewStatus.quality.verdict] || reviewVerdicts.unknown))))
    for (const check of reviewStatus?.remainingChecks || []) panel.append(el('p',check,'muted'))
    panel.append(el('h3',copy('Validação de merge','Merge validation')),el('p',mergeValidation.baseline,'path'))
    const list = el('ul')
    for (const item of mergeValidation.checks) {
      const state = validationStates[item.status] || validationStates.unknown
      const source = validationSources[item.source] || validationSources.none
      const details = [validationLabel(item, reviewStatus), copy(...state), copy(...source),
        item.evidence?.status === 'failed' && item.status !== 'failed_code' ? copy('Tentativa falhou','Attempt failed') : null,
        validationReason(item.reason), item.kind === 'external' ? item.evidence?.category : null, item.evidence?.reference].filter(Boolean)
      const entry = el('li',details.join(' · ')); entry.dataset.validationItem = item.id; list.append(entry)
      const attemptReportId = item.evidence?.attemptReportId
      if (attemptReportId && item.kind === 'local') {
        entry.append(el('p',copy('Tentativa','Attempt')+' · '+attemptReportId,'path'))
        entry.append(button(copy('Abrir relatório','Open report'),async()=>{
          const input = {taskId:task.id,baseline:mergeValidation.baseline,attemptReportId}
          const report = item.id === 'eslint' ? await api('task.lint-report',input)
            : await api('task.test-report',{...input,mode:item.id})
          const output = el('pre'); output.textContent = JSON.stringify(report,null,2)
          entry.querySelector('pre')?.remove(); entry.append(output)
        },'quiet'))
      }
    }
    panel.append(list)
    const continuation = copy('O workspace revisado mudou. Crie uma continuação.','The reviewed workspace changed. Create a continuation.')
    if (errorText) panel.append(el('p',/create a continuation/i.test(errorText) ? continuation : errorText,'callout'))
    if (['closed','archived'].includes(task.organization?.state)) return
    if (mergeValidation.baseline !== task.baseline) {
      panel.append(el('p',continuation,'callout'))
      return
    }
    if (eligible.length) {
      const box = el('fieldset'); box.append(el('legend',copy('Verificações locais','Local checks')))
      for (const item of eligible) {
        const option = field(box,validationLabel(item),'mergeCheck','','checkbox')
        option.value = item.id; option.checked = checkIds.includes(item.id); option.disabled = busy
        option.onchange = () => {
          checkIds = [...box.querySelectorAll('input:checked')].map(node=>node.value)
          invalidatePreview()
          errorText = ''; panel.redraw()
        }
      }
      panel.append(box)
    }
    const load = button(copy('Prévia das verificações pendentes','Preview pending checks'),()=>act(async()=>{
      invalidatePreview()
      preview = await api('task.merge-validation-preview',{id:task.id,checkIds:[...checkIds]})
    }),'quiet')
    const record = button(copy('Registrar evidência externa','Record external evidence'),()=>evidenceForm(task),'quiet')
    record.disabled = busy; load.disabled = busy || !checkIds.length
    panel.append(load,record)
    if (running) panel.append(button(copy('Interromper verificações','Stop checks'),()=>api('task.stop',{id:task.id}),'danger'))
    if (!preview) return
    panel.append(el('p',preview.digest,'path'))
    if (preview.workspaceId) panel.append(el('p','Workspace · '+preview.workspaceId,'path'))
    for (const item of preview.excluded || []) panel.append(el('p',validationLabel(item, reviewStatus)+' · '+validationReason(item.reason),'muted'))
    if (!preview.checks.length) {
      panel.append(el('p',copy('Nenhuma verificação local elegível.','No eligible local checks.')))
      return
    }
    for (const check of preview.checks) {
      panel.append(el('h4',validationLabel(check)))
      const command = el('pre'); command.textContent = JSON.stringify([check.command,...check.args])
      panel.append(command,el('p',[copy('Diretório','Working directory')+' · '+(check.cwd || '.'),
        check.scope === 'project' ? copy('Projeto inteiro','Whole project') : copy('Arquivos alterados','Changed files'),
        check.environment === 'host' || check.id === 'integration' ? copy('Host','Host') : copy('Sandbox de leitura','Read-only sandbox'),
        check.timeoutMs ? check.timeoutMs+' ms' : null].filter(Boolean).join(' · '),'muted'))
      if (check.recipeDigest) panel.append(el('p',copy('Digest da receita','Recipe digest')+' · '+check.recipeDigest,'path'))
      if (check.readinessReason) panel.append(el('p',validationReason(check.readinessReason),'muted'))
      if (check.prerequisites) panel.append(el('p',copy('Pré-requisitos','Prerequisites')+' · '+check.prerequisites,'muted'))
      if (check.paths?.length) panel.append(el('p',check.paths.join(', '),'path'))
    }
    if (preview.checks.length !== checkIds.length) {
      panel.append(el('p',copy('Revise as exclusões e ajuste a seleção.','Review exclusions and adjust the selection.'),'callout'))
      return
    }
    const needsConfirmation = preview.checks.some(check => check.requiresDependencyConfirmation)
    if (needsConfirmation) {
      const checkbox = field(panel,copy('Confirmo que os serviços de integração estão disponíveis','I confirm the integration services are available'),'confirmMergeDependencies','','checkbox')
      checkbox.checked = confirmed; checkbox.onchange = () => {confirmed = checkbox.checked}
    }
    const note = field(panel,copy('Motivo da aprovação','Approval note'),'mergeValidationNote',approvalNote)
    note.oninput = () => {approvalNote = note.value}
    const approve = button(copy('Executar verificações aprovadas','Run approved checks'),async()=>{
      if (!note.value.trim()) invalid(copy('Informe o motivo da aprovação.','Enter an approval note.'),note)
      if (needsConfirmation && !confirmed) invalid(copy('Confirme os serviços de integração.','Confirm the integration services.'))
      await act(async()=>{
        const digest = preview.digest
        preview = null; running = true; panel.redraw()
        await api('task.merge-validation-run',{id:task.id,checkIds:[...checkIds],digest,note:note.value,confirmDependenciesReady:confirmed})
        await inspect(task.id)
      })
    })
    approve.disabled = busy; panel.append(approve)
  }
  panel.redraw()
  return panel
}

function renderHandoff(parent, task, compact = false) {
  const handoff=task.handoff
  if (!handoff) return
  if (handoff.mergeValidation) {
    if (!compact) parent.append(mergeValidationPanel(task))
    else if (handoff.mergeValidation.pendingCount) parent.append(el('small',validationCopy('Pendências para merge','Open merge checks')+' · '+handoff.mergeValidation.pendingCount,'handoff-count'))
    return
  }
  const pending=handoff.pending || []
  const distinct=[...new Set(pending)]
  if (compact) {
    if (pending.length) parent.append(el('small','Pendências para merge · '+distinct.length,'handoff-count'))
    return
  }
  const panel=el('section',undefined,'handoff-summary')
  panel.append(el('strong','Pendências para merge'))
  if (handoff.lint) panel.append(el('p','ESLint · '+(['errors','passed','warnings'].includes(handoff.lint.status)
    ? handoff.lint.onChangedLines+' diagnóstico(s) nas linhas alteradas' : handoff.lint.status)))
  if (pending.length) {
    const highlights=el('ul')
    distinct.slice(0,2).forEach(gap=>highlights.append(el('li',gap)))
    panel.append(highlights)
    const full=advanced(panel,'Todas as pendências ('+pending.length+')')
    const list=el('ol')
    pending.forEach(gap=>list.append(el('li',gap)))
    full.append(list)
  } else panel.append(el('p','Sem pendência específica registrada nas revisões desta versão.'))
  parent.append(panel)
}

function revealActivityEvidence(node) {
  for (let parent=node; parent; parent=parent.parentElement) if(parent.tagName==='DETAILS')parent.open=true
  node.tabIndex=-1
  node.focus({preventScroll:true})
  node.scrollIntoView?.({block:'start'})
}

function activityDetailHeader(body, task, next, history) {
  const header=el('div',undefined,'activity-detail-header')
  const station=productionStation(task)||activityStation(task.stage,task)
  header.dataset.station=station
  header.dataset.roomState=task.status
  const archived=['closed','archived'].includes(task.organization?.state)
  const scene=el('div',undefined,'activity-scene')
  scene.setAttribute('aria-hidden','true')
  if(station && task.status==='running' && !archived && roomModeEnabled()){
    scene.append(el('span',undefined,'scene-light-plane'))
  }
  header.append(scene)
  const status=append(el('div',undefined,'activity-detail-status'),badge(task.status),el('strong',stageLabels[task.stage]||task.stage))
  header.append(status)
  const stations=el('div',undefined,'station-selector')
  for(const [id,label] of productionStations){
    const records=[...body.querySelectorAll('[data-result-stage]')].filter(node=>activityStation(node.dataset.resultStage,task)===id)
    const evidence=records.findLast(node=>node.dataset.resultStage===task.stage)||records.at(-1)
    const target=evidence || (id==='planning' && task.plan ? [...history.querySelectorAll('details')].find(node=>node.firstChild?.textContent==='Plano e arquivos autorizados') : null) || (id===station ? next.querySelector('h3') : null)
    const control=el('button',label,'station')
    control.type='button'
    if(id===station){
      control.setAttribute('aria-current','step')
      control.append(el('small','Etapa atual'))
      if(task.status==='running'&&!archived)control.classList.add('station-running')
    }
    control.disabled=!target
    if(target)control.onclick=()=>revealActivityEvidence(target)
    stations.append(control)
  }
  header.append(stations)
  const links=el('nav',undefined,'activity-shortcuts')
  links.setAttribute('aria-label','Navegar na atividade')
  const proposal=body.querySelector('.proposal .split')?.closest('details')
  for(const [label,target] of [['Resumo',next.querySelector('h3')],['Diff',proposal],['Evidências',history]]) {
    const control=el('button',label,'quiet')
    control.type='button';control.disabled=!target
    if(target)control.onclick=()=>revealActivityEvidence(target)
    else control.title='Sem diff de proposta registrado'
    links.append(control)
  }
  header.append(links)
  next.prepend(header)
  if (task.workspaceValidation) header.after(workspaceValidationPanel(task))
}

const workspaceReadinessReasons = {
  eslint_config_resolved:['Configuração efetiva do workspace confirmada.','Effective workspace configuration confirmed.'],
  eslint_not_declared:['ESLint não está declarado no manifesto.','ESLint is not declared in the manifest.'],
  recipe_not_declared:['Configure uma receita no projeto se precisar deste modo.','Configure a project recipe if you need this mode.'],
  binary_resolved:['Executável verificado no ambiente da receita.','Executable verified in the recipe environment.'],
  binary_not_found:['Disponibilize o comando configurado e verifique novamente.','Make the configured command available and recheck.'],
  permission_denied:['Confira a permissão de execução do binário.','Check the executable permission on the binary.'],
  incompatible_dependencies:['Confira as diferenças ou gere uma prévia de instalação.','Review the differences or preview an installation.'],
  unverified_packages:['Confira as versões instaladas de ESLint e seus plugins.','Check the installed versions of ESLint and its plugins.'],
  no_representative_file:['Inclua um arquivo JavaScript ou TypeScript adequado no workspace.','Include a suitable JavaScript or TypeScript file in the workspace.'],
  ignored_file:['Ajuste a configuração do ESLint para o arquivo escolhido.','Adjust the ESLint configuration for the selected file.'],
  probe_limit_reached:['Limite de arquivos da sondagem atingido.','Probe file limit reached.'],
  plugin_resolution_failed:['Confira se o parser e os plugins do alvo estão disponíveis.','Check that the target parser and plugins are available.'],
  eslint_config_failed:['Confira a configuração do ESLint no workspace.','Check the workspace ESLint configuration.'],
  sandbox_unavailable:['Confira o Bubblewrap e as montagens no host.','Check Bubblewrap and mounts on the host.'],
  invalid_dependency_inputs:['Confira os manifestos e lockfiles dos dois checkouts.','Check manifests and lockfiles in both checkouts.'],
}

function workspaceValidationPanel(task) {
  const panel = el('section',undefined,'callout')
  panel.dataset.workspaceValidation = ''
  let validation = task.workspaceValidation, installation = task.workspaceInstall, preview = null, busy = false, notice = null
  let activityStatus = task.status, cancelling = false
  panel.revision = 0
  panel.approving = false
  const copy = (pt,en) => locale === 'en' ? en : pt
  const states = {
    ready:['Pronto','Ready'], missing_binary:['Binário indisponível','Executable unavailable'],
    config_resolution_failed:['Falha de configuração','Configuration failed'], not_declared:['Não declarado','Not declared'],
    inconclusive:['Inconclusivo','Inconclusive'],
    running:['Instalando','Installing'], interrupted:['Instalação interrompida','Installation interrupted'],
    completed:['Instalação concluída','Installation completed'], failed:['Falha na instalação','Installation failed'],
  }
  const reasons = workspaceReadinessReasons
  const actionTranslations = new Map([
    ...Object.values(reasons).map(([pt,en])=>[en,pt]),
    ['Declare ESLint in the workspace manifest if lint validation is needed.',
      'Declare o ESLint no manifesto do workspace se precisar de validação de lint.'],
    ['The ESLint probe reached its file limit. Review ignore rules and recheck, or let review lint the actual changed files.',
      'A sondagem do ESLint atingiu o limite de arquivos. Revise as regras de exclusão e verifique novamente ou deixe a revisão executar o lint nos arquivos alterados.'],
  ])
  const changes = {added:['Adicionado','Added'],removed:['Removido','Removed'],changed:['Alterado','Changed']}
  const sources = {none:['Nenhuma instalação selecionada','No installation selected'],principal:['Checkout principal','Principal checkout'],private_cache:['Cache privado da Factory','Factory private cache']}
  const act = async action => {
    busy = true; notice = null; panel.revision++; panel.redraw()
    try { await action() }
    finally { busy = false; panel.revision++; if (panel.isConnected) panel.redraw() }
  }
  panel.observe = progress => {
    const nextValidation = progress.workspaceValidation ?? validation
    const nextInstall = progress.workspaceInstall === undefined ? installation : progress.workspaceInstall
    const nextStatus = progress.status ?? activityStatus
    const changed = nextStatus !== activityStatus || nextValidation.status !== validation.status ||
      nextValidation.identity !== validation.identity || JSON.stringify(nextValidation.actions) !== JSON.stringify(validation.actions) ||
      JSON.stringify(nextInstall) !== JSON.stringify(installation)
    validation = nextValidation
    installation = nextInstall
    activityStatus = nextStatus
    if (changed) panel.redraw()
  }
  const refresh = async () => {
    validation = await api('task.validation-check',{id:task.id})
    preview = null
  }
  panel.redraw = () => {
    panel.replaceChildren(el('h3',copy('Preparação do workspace','Workspace validation')))
    if (validation.status === 'pending') panel.append(el('p',copy('Verificação pendente.','Check pending.')))
    if (validation.packages === 'not_declared') panel.append(el('p',copy('O workspace não declara pacotes.','The workspace does not declare packages.')))
    if (sources[validation.dependencyOrigin]) panel.append(el('p',copy(...sources[validation.dependencyOrigin])))
    const list = el('ul')
    const tools = Object.fromEntries(Object.entries(validationNames).map(([name,labels])=>[name,copy(...labels)]))
    for (const [name,check] of Object.entries(validation.checks || {})) {
      const row = el('li')
      const reason = reasons[check.reason] ? copy(...reasons[check.reason]) : check.reason
      const action = validation.actions?.[name]
      const guidance = copy(actionTranslations.get(action) ?? action,action)
      row.textContent = [tools[name],copy(...(states[check.status] || [check.status,check.status])),check.path,reason,
        guidance === reason ? null : guidance].filter(Boolean).join(' · ')
      list.append(row)
    }
    for (const item of validation.differences || []) {
      const row = el('li'); row.textContent = copy(...changes[item.change]) + ' · ' + item.path; list.append(row)
    }
    if (list.childNodes.length) panel.append(list)
    if (states[installation?.status]) panel.append(el('p',copy(...states[installation.status])))
    if (notice) panel.append(el('p',copy(...notice)))
    if (['closed','archived'].includes(task.organization?.state)) return
    const check = button(copy('Verificar novamente','Recheck workspace'),()=>act(refresh),'quiet')
    check.disabled = busy || cancelling || ['queued','running'].includes(activityStatus) || installation?.status === 'running'
    panel.append(check)
    if (installation?.status === 'running') {
      const cancel = button(copy('Cancelar instalação','Cancel installation'),async()=>{
        cancelling = true; panel.revision++; panel.redraw()
        try {
          const stopped = await api('task.stop',{id:task.id})
          installation = stopped.workspaceInstall
        } finally {
          cancelling = false; panel.revision++
          if (panel.isConnected) panel.redraw()
        }
      },'quiet')
      cancel.disabled = cancelling
      panel.append(cancel)
    } else if (validation.canInstall && !['queued','running'].includes(activityStatus)) {
      const review = button(copy('Prévia da instalação','Preview installation'),()=>act(async()=>{
        preview = await api('task.install-preview',{id:task.id})
      }),'quiet')
      review.disabled = busy; panel.append(review)
    }
    if (!preview) return
    const details = el('pre')
    details.textContent = [preview.manager + ' ' + preview.version,[preview.command,...preview.args].join(' '),
      copy('Scripts desativados','Scripts disabled'),preview.lockfile + ' · ' + preview.lockfileDigest,preview.destination,preview.digest].join('\n')
    panel.append(details)
    const approve = button(copy('Aprovar instalação','Approve installation'),()=>{
      const note = window.prompt(copy('Registre a aprovação da instalação exibida.','Record approval of the displayed installation.'))
      if (!note?.trim()) return
      const approved = preview.digest
      panel.approving = true
      return act(async()=>{
        try {
          const result = await api('task.install-approve',{id:task.id,digest:approved,note})
          validation = result.validation; installation = {status:result.status,digest:approved}
        } catch (error) {
          if (error instanceof ObsoleteResponse) throw error
          if (/cancelled/i.test(error.message)) installation = {status:'interrupted',digest:approved}
          else notice = /expired/i.test(error.message)
            ? ['A prévia expirou. Gere uma nova.','The preview expired. Generate a new one.']
            : ['Confira a instalação e gere uma nova prévia.','Check the installation and generate a new preview.']
        } finally { panel.approving = false; preview = null }
      })
    })
    approve.disabled = busy || cancelling || installation?.status === 'running'; panel.append(approve)
  }
  panel.redraw()
  return panel
}

function activityListPriority(task){
  const bucket=activityBucket(task)
  if(bucket==='closed'||bucket==='archived')return 3
  if(task.status==='running')return 0
  if(task.status==='queued'||task.status?.startsWith('awaiting_')||
    ['ready_for_manual_review','revision_required'].includes(task.status))return 1
  return 2
}
function activityLane(status){
  if(status==='draft')return 'draft'
  if(status==='queued'||status==='running'||status==='completed')return status
  if(status==='ready_for_manual_review')return 'review'
  if(status==='awaiting_parts')return 'parts'
  if(status?.startsWith('awaiting_')||status==='revision_required')return 'decision'
  if(['blocked','failed','interrupted','recovery_required','incomplete'].includes(status))return 'attention'
  return 'other'
}
function activityColumns(list,tasks){
  const titles=[
    ['draft','Rascunhos','Drafts'],['queued','Na fila','Queued'],['running','Em execução','Running'],
    ['parts','Aguardando partes','Waiting for parts'],['decision','Aguardando decisão','Awaiting a decision'],
    ['attention','Bloqueios e erros','Blockers and errors'],['review','Revisão humana','Human review'],
    ['completed','Concluídas','Completed'],['other','Outros estados','Other states']
  ]
  const counts=new Map()
  for(const task of tasks){
    const lane=activityLane(task.status)
    counts.set(lane,(counts.get(lane)||0)+1)
  }
  const previous=new Map([...list.querySelectorAll('[data-activity-lane]')].map(node=>[node.dataset.activityLane,node]))
  const columns=new Map()
  for(const [lane,pt,en] of titles){
    const count=counts.get(lane)
    if(!count)continue
    let column=previous.get(lane)
    if(!column){
      column=el('section',undefined,'activity-lane')
      column.dataset.activityLane=lane
      const heading=el('h2')
      heading.id='activity-lane-'+lane
      column.setAttribute('aria-labelledby',heading.id)
      column.append(heading)
    }
    const heading=validationCopy(pt,en)+' ('+count.toLocaleString(locale)+')'
    if(column.firstChild.textContent!==heading)column.firstChild.textContent=heading
    columns.set(lane,column)
    previous.delete(lane)
    list.append(column)
  }
  for(const column of previous.values())column.remove()
  return columns
}
function kanbanFacts(task,previous,hasProgress){
  const facts=[]
  if(previous)facts.push(validationCopy('Tentativa anterior','Previous attempt'))
  if(hasProgress&&!['closed','archived'].includes(task.organization?.state))facts.push(tr(nextActionText(task)))
  if(task.usage?.lastProvider)facts.push(validationCopy('Último provedor registrado','Last recorded provider')+' · '+task.usage.lastProvider)
  if(Number.isFinite(task.timing?.executionSeconds))facts.push(validationCopy('Execução','Execution')+' · '+task.timing.executionSeconds.toLocaleString(locale)+' s')
  if(Number.isFinite(task.tokens))facts.push(task.tokens.toLocaleString(locale)+' tokens')
  return facts
}
function updateActivityCards(){
  const list=$('#activity-list');if(!list)return
  const all=data.tasks.filter(item=>item.projectId===selected).sort((a,b)=>(Date.parse(b.updatedAt||b.createdAt)||0)-(Date.parse(a.updatedAt||a.createdAt)||0)||a.id.localeCompare(b.id))
  scheduleGoalSearch(all)
  const query=activityQuery.trim().toLowerCase()
  const matches=all.filter(task=>(!stationFilter||productionStation(task)===stationFilter)&&(!query||String(task.title||'').toLowerCase().includes(query)||goalSearch?.ids.has(task.id)))
  const station=$('#station-filter')
  station.hidden=!stationFilter
  if(stationFilter){
    const label=tr(productionStations.find(([id])=>id===stationFilter)[1])
    station.textContent=label+' ×';station.setAttribute('aria-label',tr('Remover estação')+' · '+label)
  }
  const disk=$('#factory-storage')
  if(disk){
    const s=data.storage
    disk.hidden=!s
    if(s){
      const size=bytes=>(bytes/1024**3).toFixed(2)+' GiB'
      const en=locale==='en'
      disk.className=s.lowSpace?'warning':'muted'
      disk.textContent=(s.lowSpace?(en?'Low space · ':'Pouco espaço · '):'')+size(s.freeBytes)+
        (en?' free · ':' livres · ')+s.backupCount+' backups · '+size(s.logicalBytes)+(en?' logical size':' de tamanho lógico')
    }
  }
  const history=$('#review-times')
  if(history){
    const samples=new Map()
    for(const task of all){
      const seconds=task.timing?.firstReviewSeconds
      if(!Number.isFinite(seconds))continue
      if(!samples.has(task.profile))samples.set(task.profile,[])
      samples.get(task.profile).push(seconds)
    }
    history.hidden=!samples.size
    history.replaceChildren(el('summary','Tempo até a primeira revisão humana por perfil'))
    for(const [profile,values] of samples){
      values.sort((a,b)=>a-b)
      const n=values.length,median=(values[Math.floor((n-1)/2)]+values[Math.floor(n/2)])/2
      history.append(el('p',(data.profiles.find(item=>item.id===profile)?.label||profile)+' · '+n+' atividade(s) · mediana '+minutes(median)+' · P90 '+minutes(values[Math.ceil(n*.9)-1])))
    }
  }
  const filters=$('#activity-filters')
  if(filters&&!filters.children.length)for(const [id,label] of [['all','Todas'],['running','Em andamento'],['pending','Pendentes / incompletas'],['closed','Concluídas / encerradas'],['archived','Arquivadas']]){const node=button(label,()=>{activityFilter=id;updateActivityCards()},'quiet');node.dataset.filter=id;node.dataset.label=label;filters.append(node)}
  const tasksForFilter=filter=>matches.filter(task=>{
    const bucket=activityBucket(task)
    return filter==='all'?bucket!=='archived':bucket===filter
  })
  for(const node of filters?.children||[]){
    const count=tasksForFilter(node.dataset.filter).length
    node.textContent=tr(node.dataset.label)+' ('+count+')'
    node.setAttribute('aria-pressed',String(node.dataset.filter===activityFilter))
  }
  const tasks=tasksForFilter(activityFilter)
  const searchStatus=$('#search-status')
  const message=goalSearch?.state==='loading'?tr('Buscando nos objetivos…'):goalSearch?.state==='unavailable'?tr('Busca por objetivo indisponível. Exibindo títulos.'):query||stationFilter?tr('Resultados')+' · '+tasks.length:''
  if(searchStatus.textContent!==message)searchStatus.textContent=message
  searchStatus.hidden=!message
  list.setAttribute('aria-busy',String(goalSearch?.state==='loading'))
  if(activityFilter==='all')tasks.sort((a,b)=>activityListPriority(a)-activityListPriority(b))
  const focused=document.activeElement,focusId=focused?.closest('[data-activity-id]')?.dataset.activityId,focusAction=focused?.dataset.cardAction
  const existing=new Map([...list.querySelectorAll('[data-activity-id]')].map(node=>[node.dataset.activityId,node]))
  const board=kanbanEnabled()
  for(const control of view.querySelectorAll('[data-activity-view]'))control.setAttribute('aria-pressed',String(control.dataset.activityView===(board?'kanban':'list')))
  if(list.classList.contains('activity-kanban')!==board)list.replaceChildren()
  list.classList.toggle('activity-kanban',board)
  list.querySelector('.empty')?.remove()
  if(!tasks.length){
    if(focusId)$('#activity-search').focus()
    if(goalSearch?.state==='loading'){list.replaceChildren();return}
    const title=query?'Nenhum resultado':stationFilter&&activityFilter==='all'?'Nenhuma atividade aberta nesta estação':all.length?'Nenhuma atividade neste grupo':'Nenhuma atividade neste projeto'
    const hint=query?'Tente outro termo ou limpe os filtros.':stationFilter?'Limpe os filtros para ver as outras estações e o histórico.':all.length?'Escolha outro filtro para consultar o histórico.':'Escolha uma das opções acima para criar sua primeira atividade.'
    list.replaceChildren(append(el('div',undefined,'empty'),el('strong',title),el('p',hint)))

    return
  }
  const columns=board?activityColumns(list,tasks):null
  const groupsByKey=new Map()
  for(const group of board?list.querySelectorAll('[data-activity-group]'):list.children)if(group.dataset.activityGroup)groupsByKey.set(group.dataset.activityGroup,group)
  const orderedGroups=new Set()
  const byId=new Map(all.map(task=>[task.id,task]))
  const visible=new Set(tasks.map(task=>task.id))
  const childrenByParent=new Map()
  for(const child of all){
    if(!child.parentTaskId)continue
    if(!childrenByParent.has(child.parentTaskId))childrenByParent.set(child.parentTaskId,[])
    childrenByParent.get(child.parentTaskId).push(child)
  }
  const predecessors=new Set(tasks.filter(item=>{
    const parent=visible.has(item.parentTaskId)&&byId.get(item.parentTaskId)
    return parent && !item.splitParentId && (item.objectiveId||parent.id)===(parent.objectiveId||parent.id)
  }).map(item=>item.parentTaskId))
  for(const task of tasks){
    const root=byId.get(task.objectiveId||task.parentTaskId)||task
    const groupName=task.organization?.group||root.organization?.group
    const lane=board?activityLane(task.status):''
    const identity=groupName?'feature:'+groupName:'objective:'+(task.objectiveId||task.parentTaskId||task.id)
    const groupKey=board?lane+':'+identity:identity
    let group=groupsByKey.get(groupKey)
    if(!group){group=el('section',undefined,'activity-group');group.dataset.activityGroup=groupKey;group.append(literal('h3',groupName||root.title));groupsByKey.set(groupKey,group)}
    if(!orderedGroups.has(group)){
      if(board)group.firstChild.textContent=groupName||root.title||root.id
      const parent=board?columns.get(lane):list
      parent.append(group);orderedGroups.add(group)
    }
    let progress=task.progress
    if(progress===undefined){
      const cached=previousServerProgress.get(task.id)
      if(cached&&cached.key===previousServerProgressKey(task))progress=cached.progress
    }
    const progressDetail=progressText(task,progress)
    const detail=tr(progressDetail||nextActionText(task))+tr(waitingTime(task))
    const children=childrenByParent.get(task.id)||[]
    const previous=predecessors.has(task.id) && !['running','queued','awaiting_parts'].includes(task.status)
    const version=JSON.stringify([task,detail,children.map(item => [item.id,item.title])]);let card=existing.get(task.id);existing.delete(task.id)
    let container=group
    if(!board&&previous){
      container=group.querySelector('.previous-attempts')||advanced(group,'Tentativas anteriores')
      container.className='previous-attempts'
    }
    const facts=board?kanbanFacts(task,previous,!!progressDetail):[]
    const factsText=facts.join(' · ')
    if(card?.dataset.version===version){
      const metadata=card.querySelector('.kanban-facts')
      if(!factsText)metadata?.remove()
      else if(!metadata)card.querySelector('.activity-card-copy').append(literal('p',factsText,'kanban-facts'))
      else if(metadata.textContent!==factsText)metadata.textContent=factsText
      container.append(card);continue
    }
    const next=el('article',undefined,'card activity-card');next.dataset.activityId=task.id;next.dataset.version=version;next.dataset.roomState=task.status;next.dataset.station=productionStation(task)||activityStation(task.stage,task)
    const reviewChanges=task.status==='awaiting_changes_approval'&&!['closed','archived'].includes(task.organization?.state)
    const open=button(reviewChanges?'Revisar alterações':'Abrir atividade',()=>inspect(task.id),reviewChanges?'':'quiet');open.dataset.cardAction='open'
    const organize=button('Organizar',()=>organizationForm(task),'quiet');organize.dataset.cardAction='organize';organize.disabled=['running','queued'].includes(task.status)
    const main=el('div',undefined,'activity-card-copy')
    const title=literal('h3',task.title||task.id)
    const nextStep=el('p',undefined,'activity-next')
    append(nextStep,el('strong',stageLabel(task.stage,task)),document.createTextNode(' · '+detail))
    append(main,title,nextStep)
    if(task.organization?.state==='closed'||task.organization?.state==='archived')main.append(el('small',nextActionText(task)))
    renderHandoff(main,task,true)
    if(!['closed','archived'].includes(task.organization?.state))renderOutsideDelivery(main,task.outsideDelivery,true)
    if(factsText)main.append(literal('p',factsText,'kanban-facts'))
    const bench=el('div',undefined,'activity-bench');bench.setAttribute('aria-hidden','true')
    append(next,bench,main,badge(task.status),append(el('div',undefined,'actions'),open,organize))
    card?.remove()
    container.append(next)
  }
  existing.forEach(node=>node.remove())
  for(const group of orderedGroups){
    const past=group.querySelector('.previous-attempts')
    if(past){
      const count=past.querySelectorAll('[data-activity-id]').length
      if(count){past.firstChild.textContent=tr('Tentativas anteriores ('+count+')');group.append(past)}
      else past.remove()
    }
    const current=group.querySelector(':scope > .activity-card h3')
    group.firstChild.hidden=!board && !!current && group.firstChild.textContent===current.textContent
  }
  for(const group of groupsByKey.values())if(!orderedGroups.has(group))group.remove()
  if(focusId){
    const card=[...list.querySelectorAll('[data-activity-id]')].find(node=>node.dataset.activityId===focusId)
    const target=card?.querySelector(focusAction==='organize'?'[data-card-action=organize]':'[data-card-action=open]')
    if(target&&!target.disabled&&!target.closest('details:not([open])'))target.focus({preventScroll:true})
    else $('#activity-search').focus()
  }
}

function concurrencyForm(){
  const body=modal('Configurar paralelismo')
  body.append(el('p','Preferência desta instalação, compartilhada entre os projetos. Padrão: 10 etapas simultâneas.'))
  const mode=select(body,'Modo',[{id:'limited',label:'Definir limite (1 a 50)'},{id:'unlimited',label:'Sem limite'}],data.settings.concurrency===null?'unlimited':'limited');mode.name='concurrencyMode'
  const limit=field(body,'Etapas simultâneas','concurrency',data.settings.concurrency??10,'number');limit.min='1';limit.max='50';limit.step='1'
  const update=()=>{limit.disabled=mode.value==='unlimited';limit.parentElement.hidden=limit.disabled};mode.onchange=update;update()
  body.append(el('p','Sem limite libera todas as etapas elegíveis da fila. O consumo depende da máquina e da disponibilidade do provedor. Dependências, aprovações e exclusividade por diretório continuam valendo.','muted'))
  body.append(button('Salvar paralelismo',async()=>{
    const concurrency=mode.value==='unlimited'?null:Number(limit.value)
    if(concurrency!==null&&(!Number.isInteger(concurrency)||concurrency<1||concurrency>50))invalid('Informe um número inteiro de 1 a 50.',limit)
    await api('settings.save',{concurrency});dialog.close();await refresh()
  }))
}
function providerFields(parent,preset={},changed=()=>{}) {
  const providers=[{id:'',label:'Herdar padrão'},...['codex','claude','gemini','openai-compatible'].map(id=>({id,label:id}))]
  const executor=select(parent,'Executor do fluxo',providers,preset.provider)
  const overrides=advanced(parent,'Executores por etapa')
  const stageExecutors=Object.keys(stageLabels).filter(stage=>stage!=='done').map(stage=>[stage,select(overrides,stageLabels[stage],providers,preset.stageProviders?.[stage])])
  executor.onchange=changed
  for(const [stage,node] of stageExecutors){node.name='provider-'+stage;node.onchange=changed}
  return ()=>({provider:executor.value||undefined,stageProviders:Object.fromEntries(stageExecutors.filter(([,node])=>node.value).map(([stage,node])=>[stage,node.value]))})
}
function delegationSummary(parent, delegation) {
  parent.replaceChildren(el('p','O operador aprova o plano pelo digest exibido.','muted'),
    el('p',delegation.proposals?'O agente pode aprovar propostas limitadas aos caminhos do plano aprovado.':'O operador decide as propostas do plano.','muted'))
  if(delegation.autoConduct)parent.append(el('p','Após aprovar o plano, a condução automática pode aplicar propostas verificadas e encaminhar correções obrigatórias dentro do escopo aprovado.','muted'))
  if(delegation.lintFixes)parent.append(el('p','O ESLint pode aplicar correções determinísticas nas linhas alteradas dos caminhos aprovados.','muted'))
  parent.append(el('p','Cada decisão usa o digest aplicável. A execução para em ready_for_manual_review para revisão humana. A entrega requer autorização própria.','muted'))
}
function showImplementationBase(parent, choice) {
  const label=(key,value)=>el('p',tr(key)+' · '+value,'path')
  append(parent,label(choice.origin==='remote'?'Remoto':'Revisão local',choice.remoteName||choice.headRef),
    label('Base de comparação',choice.baseRef+' · '+choice.baseSha),label('Partida',choice.headRef+' · '+choice.headSha),
    label('Perfil',choice.profile),label('Base esperada',choice.expectedBranch),label('Digest',choice.digest))
  if(choice.snapshotId)parent.append(label('Snapshot Git',choice.snapshotId+' · '+choice.snapshotDigest))
  if(choice.localBaseBranch)parent.append(label('Branch local resolvida',choice.localBaseBranch))
  if(choice.workspaceBranch)parent.append(label('Branch de trabalho',choice.workspaceBranch))
  if(choice.conflicts.length)parent.append(el('p','A base diverge da convenção do projeto.','callout'))
  if(choice.note)parent.append(el('p',choice.note))
}
function tokenLimitLabel(value){
  return value==='unlimited'?connectionText('Sem limite de tokens da atividade','No activity token limit'):String(value??'—')
}
function activityTokenFields(parent,projectId,profile){
  const copy=connectionText
  const mode=select(parent,copy('Limite de tokens da atividade','Activity token limit'),[
    {id:'inherit',label:copy('Herdar padrão','Inherit default')},
    {id:'finite',label:copy('Definir limite','Set limit')},
    {id:'unlimited',label:tokenLimitLabel('unlimited')}])
  mode.name='tokenMode'
  const amount=field(parent,copy('Limite de tokens (1000–10000000)','Token limit (1000–10000000)'),'activityTokens','1000000','number')
  amount.min=1000;amount.max=10000000;amount.step=1
  const status=el('p',undefined,'muted'),decision=el('div')
  status.setAttribute('aria-live','polite')
  let version=0,selection=null
  const overrides=()=>{
    if(mode.value==='inherit')return {}
    if(mode.value==='unlimited')return {tokens:'unlimited'}
    const tokens=Number(amount.value)
    if(mode.value!=='finite'||!Number.isSafeInteger(tokens)||tokens<1000||tokens>10000000)
      invalid(copy('Informe um limite inteiro entre 1000 e 10000000.','Enter an integer limit between 1000 and 10000000.'),amount)
    return {tokens}
  }
  function refresh(){
    const request=++version,kind=profile()
    selection=null;decision.replaceChildren();amount.parentElement.hidden=mode.value!=='finite'
    status.textContent=copy('Conferindo limite de tokens…','Checking token limit…')
    if(mode.value==='finite'&&(!amount.value||!amount.validity.valid)){
      status.textContent=copy('Informe um limite válido.','Enter a valid limit.')
      return
    }
    return guard(async()=>{
      const values=overrides()
      const preview=await api('task.limits-preview',{projectId,profile:kind,tokenOnly:true,overrides:values})
      if(request!==version||kind!==profile())return
      const origins={legacy:copy('Padrão original','Original default'),profile:copy('Perfil','Profile'),project:copy('Projeto','Project'),project_profile:copy('Perfil no projeto','Project profile'),activity:copy('Atividade','Activity')}
      status.textContent=copy('Limite efetivo','Effective limit')+' · '+tokenLimitLabel(preview.limits.tokens)+' · '+origins[preview.origins.tokens]
      selection={kind,values,preview,request}
    })
  }
  mode.onchange=refresh;amount.oninput=refresh
  const configure=button(copy('Revisar padrão de tokens do projeto','Review project token default'),async()=>{
    const values=overrides(),request=version
    const current=await api('settings.activity-preview',{projectId,limits:null})
    if(request!==version)return
    const limits={...current.current}
    if(values.tokens===undefined)delete limits.tokens
    else limits.tokens=values.tokens
    const input={projectId,limits:Object.keys(limits).length?limits:null}
    const packet=await api('settings.activity-preview',input)
    if(request!==version)return
    if(packet.revision!==current.revision)invalid(copy('Os padrões mudaram. Confira novamente.','Defaults changed. Review again.'),mode)
    const message=values.tokens===undefined?copy('Remover o padrão de tokens deste projeto','Remove this project token default'):copy('Salvar para novas atividades deste projeto','Save for new activities in this project')+' · '+tokenLimitLabel(values.tokens)
    decision.replaceChildren(el('p',message),el('pre',JSON.stringify(packet,null,2)),button(copy('Confirmar padrão do projeto','Confirm project default'),async()=>{
      if(request!==version)return
      await api('settings.activity-apply',{...input,digest:packet.digest,confirm:true})
      if(request===version){mode.value='inherit';await refresh()}
    }))
  })
  parent.append(status,el('p',copy('Para remover o padrão do projeto, escolha Herdar padrão e revise a alteração. Os demais limites continuam valendo.','To remove the project default, select Inherit default and review the change. Other limits still apply.'),'muted'),configure,decision)
  return {refresh,read(){
    const values=overrides()
    if(!selection||selection.kind!==profile()||selection.values.tokens!==values.tokens||selection.request!==version)
      invalid(copy('Aguarde a prévia atual do limite de tokens. Se necessário, selecione o modo novamente.','Wait for the current token preview. Select the mode again if needed.'),mode)
    const {preview,request}=selection
    return {tokens:preview.limits.tokens,limitSelection:{tokenOnly:true,overrides:values,digest:preview.digest},current:()=>request===version&&selection?.kind===profile()}
  }}
}
async function taskForm(prefill={}){
  if(!prefill.sourceUrl&&prefill.goal&&prefill.goal.trim().split(/\s+/).every(value=>/^https:\/\//.test(value)))prefill={...prefill,sourceUrl:prefill.goal.trim(),goal:''}
  const p = project()
  const parentTask = prefill.parentTask
  const modelPreviews = parentTask
    ? await api('task.continuation-model-previews', { id: parentTask.id, projectId: p.id })
    : p.modelPreviews
  const body = modal(tr('Nova atividade')+' · '+p.name,literal)
  const inheritedPolicy = parentTask?.project?.providerPolicy
  const selectedFlow=el('div',undefined,'selected-flow row between')
  const selectedName=el('strong');selectedName.setAttribute('aria-live','polite')
  selectedFlow.append(selectedName);body.append(selectedFlow)
  const title=field(body,'Título (opcional)','title',prefill.title),goal=field(body,'Objetivo e critérios de aceite','goal',prefill.goal,'textarea');goal.required=true;goal.maxLength=99999
  const customActs=p.customActivities||[]
  const resolveSpec=value=>{
    if(typeof value==='string'&&value.startsWith('custom:')){
      const act=customActs.find(item=>item.id===value.slice(7))
      if(act)return {id:'custom',customActivityId:act.id,label:act.label,target:act.target,description:act.description||'Fluxo customizado do projeto.',stages:act.steps.map(s=>s.stage),customSteps:act.steps}
    }
    return data.profiles.find(item=>item.id===value)
  }
  const profileOptions=[...data.profiles.map(item=>({id:item.id,label:item.label})),...customActs.map(act=>({id:'custom:'+act.id,label:'Custom · '+act.label}))]
  const requestedProfile=prefill.profile==='custom'&&parentTask?.customActivity?.id?'custom:'+parentTask.customActivity.id:prefill.profile||'feature'
  const profileSelect=select(body,'Perfil',profileOptions,requestedProfile);profileSelect.name='profile'
  const forecastNote=el('p',undefined,'muted')
  body.append(forecastNote)
  for(const option of profileSelect.options){
    const status=activityReadiness(p,option.value)
    if(status&&!status.available){option.disabled=true;option.textContent+=validationCopy(' · configuração pendente',' · setup required')}
  }
  if(!resolveSpec(profileSelect.value)||profileSelect.selectedOptions[0]?.disabled&&prefill.factoryTemplate){
    body.append(el('p',validationCopy('O fluxo selecionado não está disponível neste projeto.','The selected flow is unavailable in this project.'),'stop-reason'),button(validationCopy('Voltar à seleção','Back to chooser'),activityChooser,'quiet'))
    return
  }
  if(!prefill.profile&&profileSelect.selectedOptions[0]?.disabled)profileSelect.value=[...profileSelect.options].find(option=>!option.disabled)?.value||profileSelect.value
  const workflow=advanced(body,validationCopy('Tipo, etapas e controles de execução','Type, stages and execution controls'));workflow.append(profileSelect.parentElement)
  if(!prefill.factoryTemplate)selectedFlow.append(button(validationCopy('Alterar tipo','Change type'),()=>{workflow.open=true;profileSelect.focus()},'quiet'))
  else selectedFlow.append(literal('span',validationCopy('Revisão fixa','Fixed revision')+' · '+prefill.factoryTemplate.id.slice(0,12),'badge hold'))
  const readProviderFields=providerFields(workflow,prefill.factoryTemplate?.value,()=>explain())
  const readProviders=()=>{
    const providers = readProviderFields()
    // An empty stage map replaces the parent's stage overrides in task.create.
    if (parentTask && !Object.keys(providers.stageProviders).length) delete providers.stageProviders
    return providers
  }
  const detail=el('p',undefined,'muted');workflow.append(detail)
  const preparationMode=select(body,'Roteiros de preparação',[{id:'auto',label:'Automático pelos documentos ausentes'},{id:'architecture',label:'Arquitetura'},{id:'testing',label:'Testes'},{id:'both',label:'Arquitetura e testes'},{id:'general',label:'Somente preparação geral'}],'auto')
  preparationMode.name='preparationMode'
  const prepareHooks=el('input');prepareHooks.type='checkbox';prepareHooks.checked=true;prepareHooks.name='prepareAgentHooks'
  const hookOption=append(el('label'),prepareHooks,el('span','Propor hooks se estiverem ausentes na fonte de instruções'))
  const prepareWrapper=el('input');prepareWrapper.type='checkbox';prepareWrapper.name='prepareWorktreeWrapper'
  const wrapperOption=append(el('label'),prepareWrapper,el('span','Propor scripts/worktree.cjs para copiar ou preparar os arquivos que este projeto precisa'))
  body.append(hookOption,wrapperOption)
  goal.parentElement.classList.add('task-request');goal.placeholder=validationCopy('Descreva o problema ou a mudança desejada e como saberemos que ficou pronto.','Describe the problem or change and how to verify the outcome.')
  const naming=advanced(body,'Dar um título (opcional)');naming.append(title.parentElement)
  const attachments=advanced(body,validationCopy('Anexar imagens · Ctrl+V','Attach images · Ctrl+V'));goal.parentElement.after(attachments)
  attachments.append(el('h3','Imagens para a investigação'),el('p','Anexe prints do email ou do problema, ou use Ctrl+V para colar uma imagem neste formulário. Claude e Codex aceitam até 5 imagens PNG, JPEG ou WebP, com até 10 MB cada. O executor Gemini (agy) aceita somente texto nesta integração: a atividade continua normalmente sem enviar as imagens e registra a conferência visual como pendência. Inclua no objetivo o assunto do email e o que deveria aparecer.','muted'))
  const picker=field(attachments,'Adicionar imagens','imageUploads','','file');picker.multiple=true;picker.accept='image/png,image/jpeg,image/webp'
  const selectedImages=[],imageList=el('div');imageList.setAttribute('aria-live','polite');attachments.append(imageList)
  const renderImages=()=>{imageList.replaceChildren();for(const file of selectedImages){const row=el('div',undefined,'actions');row.append(el('span',file.name+' · '+Math.ceil(file.size/1024)+' KB'),button('Remover '+file.name,()=>{selectedImages.splice(selectedImages.indexOf(file),1);renderImages()},'quiet'));imageList.append(row)}}
  const addImages=files=>{
    if(selectedImages.length+files.length>5)invalid('Anexe no máximo 5 imagens.',picker)
    if(files.some(file=>!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>10*1024*1024))invalid('Use imagens PNG, JPEG ou WebP de até 10 MB.',picker)
    clearNotice();selectedImages.push(...files);attachments.open=true;renderImages()
  }
  picker.onchange=()=>guard(async()=>{const files=Array.from(picker.files);picker.value='';addImages(files)})
  body.onpaste=event=>{
    const clipboard=event.clipboardData
    if(!clipboard)return
    const items=Array.from(clipboard.items||[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/'))
    const files=items.length?items.map(item=>item.getAsFile()).filter(Boolean):Array.from(clipboard.files||[]).filter(file=>file.type.startsWith('image/'))
    if(!files.length)return
    event.preventDefault()
    return guard(async()=>addImages(files))
  }
  const readImage=file=>new Promise((resolve,reject)=>{const reader=new window.FileReader();reader.onload=()=>resolve({name:file.name,base64:String(reader.result).split(',')[1]});reader.onerror=()=>reject(new Error('Não foi possível ler a imagem '+file.name));reader.readAsDataURL(file)})


  const lintBeforeReview=field(workflow,'Executar ESLint nos arquivos alterados antes da revisão','lintBeforeReview','','checkbox')
  lintBeforeReview.checked=true
  const testBeforeReview=field(workflow,'Executar testes unitários isolados (bwrap) antes da revisão','testBeforeReview','','checkbox')
  testBeforeReview.checked=Boolean(p.testRecipes?.isolated)
  const autoConduct=autoConductField(workflow,p)
  const delegateProposals=field(workflow,'Delegar ao agente a aprovação de propostas dentro do plano até a revisão humana','delegateProposals','','checkbox')
  const delegateLintFixes=field(workflow,'Aplicar automaticamente correções determinísticas do ESLint nas linhas alteradas do plano','delegateLintFixes','','checkbox')
  workflow.append(el('p',locale==='en'?'Lint fixes include verified Prettier formatting on changed lines.':'As correções de lint incluem formatação verificada do Prettier nas linhas alteradas.','muted'))
  const conduct=p.conductMode ?? (p.autoConduct?'automatic':data.settings.conductMode || 'manual')
  autoConduct.checked=conduct==='automatic'
  delegateProposals.checked=conduct==='assisted'
  delegateLintFixes.checked=conduct!=='manual'
  const custom=el('div');custom.dataset.profileFields='custom'
  const quality=el('input');quality.type='checkbox';quality.checked=true;const review=el('input');review.type='checkbox';review.checked=true
  append(custom,append(el('label','Incluir Quality'),quality),append(el('label','Incluir Code Review'),review));workflow.append(custom)
  const sourcePanel=advanced(body,'Já tem links da atividade?');sourcePanel.open=Boolean(prefill.sourceUrl)
  const sourceUrl=field(sourcePanel,'Card, comentário Jira, Linear ou GitHub (um link por linha)','url',prefill.sourceUrl||'','textarea')
  const connector=select(sourcePanel,'Conexão para ler o link',[{id:'',label:'Detectar automaticamente pelo link'},...data.connectors.map(item=>({id:item.id,label:item.name}))],prefill.connectorId||'');connector.name='connector'
  let sourceImport=null,sourceVersion=0
  const imported=el('div');imported.setAttribute('aria-live','polite')
  const invalidateSources=()=>{invalidateBase();sourceImport=null;sourceVersion++;cardSelect.replaceChildren();syncCard();imported.replaceChildren(el('p','Links alterados. Importe novamente para atualizar o contexto.','muted'))}
  const commentExcerpts = el('div')
  sourcePanel.append(commentExcerpts)
  const updateCommentFields = () => {
    const previous = new Map([...commentExcerpts.querySelectorAll('textarea')].map(node => [node.dataset.url, node.value]))
    commentExcerpts.replaceChildren()
    for (const url of new Set(sourceUrl.value.trim().split(/\s+/).filter(link => /[?]focusedCommentId=\d+$/.test(link)))) {
      const input = field(commentExcerpts, 'Trecho do comentário Jira · ' + url.split('=').pop(), 'commentExcerpt', previous.get(url) || '', 'textarea')
      input.dataset.url = url
      input.maxLength = 2000
      input.oninput = invalidateSources
    }
  }
  updateCommentFields()
  sourceUrl.oninput=()=>{invalidateSources();updateCommentFields()};connector.onchange=invalidateSources
  const related=field(sourcePanel,connectionText('Ler também cards vinculados ao PR','Also read linked issues'),'followRelated','','checkbox')
  related.onchange=invalidateSources
  sourcePanel.append(button('Importar informações dos links',async()=>{
    const excerpts = new Map([...commentExcerpts.querySelectorAll('textarea')].map(node => [node.dataset.url, node.value.trim()]))
    const links=sourceUrl.value.split(/\s+/).map(value=>value.trim()).filter(Boolean).map(url => excerpts.has(url) ? {url, excerpt: excerpts.get(url)} : url)
    if(!links.length)invalid('Informe ao menos um link para importar.',sourceUrl)
    const version=++sourceVersion
    invalidateBase()
    const result=await api('source.import',{projectId:p.id,links,connectorId:connector.value||null,followRelated:related.checked})
    if(version!==sourceVersion)return
    sourceImport=result;invalidateBase();imported.replaceChildren()
    const cards=result.items.filter(item=>item.card)
    cardSelect.replaceChildren(Object.assign(el('option','Selecione o card principal'),{value:''}),...cards.map(item=>Object.assign(el('option',item.card.key+' · '+item.card.title),{value:item.url})))
    cardSelect.value=cards.length===1?cards[0].url:'';syncCard();updateSummary()
    for(const item of result.items){const card=el('article',undefined,'card section');append(card,el('h3',item.title||item.url),el('p',item.connectorName||item.provider),el('p',item.body||'Conteúdo da integração disponível nos detalhes.','message'));renderImportedReviews(card,item);code(card,'Conteúdo importado',item);imported.append(card)}
    for(const error of result.errors)imported.append(el('p',error.url+' — '+[error.reason,error.message].filter(Boolean).join(' · '),'callout'))
    if(!result.errors.length&&result.items.length){
      if(profileSelect.value==='backlog-triage' && !title.value.trim())title.value='Triagem · '+cards.map(item=>item.card.key).join(', ')
      if(!title.value.trim()){title.value=result.items.find(item=>item.title)?.title||'';lastCardTitle=title.value}
      if(!goal.value.trim())goal.value=profileSelect.value==='backlog-triage'?'Avaliar o que resta de cada card em origin/'+(p.baseBranch||'develop')+'.':'Trabalhe com o contexto importado dos links. '+(profileSelect.value==='review-fix'?'Classifique os comentários e pedidos de alteração do PR, confira quais ainda se aplicam ao código atual e proponha os ajustes necessários dentro do escopo.':profileSelect.value==='code-review'?'Revise o PR considerando os requisitos dos cards relacionados.':'Atenda ao objetivo do tipo de atividade selecionado e aos requisitos da atividade vinculada.')
      imported.prepend(el('p','Contexto importado. Confira o pedido e crie a atividade quando estiver pronto.','callout'))
      const pulls=result.items.filter(item=>item.provider==='github'&&item.kind==='pull')
      if(pulls.length){
        workspace.value='';baseMode.value='remote';updateBase();workspacePanel.open=true
        if(pulls.length===1)await preparePull(pulls[0],result.id,version)
        else {
          imported.append(el('p','Escolha qual PR define o código desta revisão. Os demais links continuam como contexto.','callout'))
          for(const pull of pulls)imported.append(button('Revisar PR · '+pull.url,()=>preparePull(pull,result.id,version),'quiet'))
        }
      }
    }
  },'quiet'),imported)
  const cardPanel=advanced(body,'Branch da atividade')
  const cardSelect=select(cardPanel,'Card principal',[]);cardSelect.name='cardUrl'
  const branchName=field(cardPanel,'Branch no novo ambiente','workspaceBranch');branchName.placeholder='feature/DEMO-123-add-content'
  cardPanel.append(el('p','Use feature/CARD ou fix/CARD, com descrição opcional após o número. Sem card importado, deixe em branco para gerar o nome.','muted'))
  let lastCardTitle='', branchContext=''
  function selectedCard(){
    return sourceImport?.items.find(item=>item.url===cardSelect.value)?.card
  }
  function syncCard(){
    const supported=['feature','hotfix'].includes(profileSelect.value)&&!workspace.value
    cardPanel.hidden=!supported
    cardSelect.parentElement.hidden=!sourceImport?.items.some(item=>item.card)
    if(supported&&!cardSelect.parentElement.hidden)cardPanel.open=true
    const card=selectedCard()
    const context=[p.id,profileSelect.value,card?.key||'',supported].join('/')
    if(context!==branchContext){
      branchName.value=supported&&card?(profileSelect.value==='hotfix'?'fix/':'feature/')+card.key:''
      branchContext=context
    }
    if(supported&&card){if(!title.value.trim()||title.value===lastCardTitle)title.value=card.title;lastCardTitle=card.title}
  }
  cardSelect.onchange=()=>{syncCard();invalidateChoice()}
  branchName.oninput=()=>invalidateChoice()
  const feedbackPanel=el('div');feedbackPanel.dataset.profileFields='feedback';body.append(feedbackPanel)
  const since=field(feedbackPanel,'Feedback a partir de (opcional)','since','','date'),until=field(feedbackPanel,'Feedback até (opcional)','until','','date')
  const feedbackList=el('div');feedbackPanel.append(feedbackList);let selectedFeedback=()=>prefill.feedbackIds||[],feedbackReady=false,feedbackLoading=false
  const baseSummary=el('p',undefined,'task-context');body.append(baseSummary);const workspacePanel=advanced(body,'Alterar base ou ambiente da atividade');const extra=advanced(body)
  const branchPicker=el('section',undefined,'card section');workspacePanel.before(branchPicker)
  branchPicker.append(el('h3','Código e branch da atividade'))
  branchPicker.append(baseSummary)
  let quickEdited=false
  const quickBranch=field(branchPicker,'Escolher branch','quickBranch',p.currentCheckout?.branch||p.baseBranch||'develop')
  const branchHelp=el('p','Digite a branch desejada e confira os commits. A preparação busca no origin; o repositório atual permanece na mesma branch.','muted');branchPicker.append(branchHelp)
  const chooseBranch=button('Usar esta branch',async()=>{
    if(!quickBranch.value.trim())invalid('Informe a branch desejada.',quickBranch)
    quickEdited=false;workspace.value='';analysisWorktree.value='';baseMode.value='remote';remoteHead.value=quickBranch.value.trim()
    if(!['code-review','audit','review-fix','feature-split-prs'].includes(profileSelect.value))remoteBase.value=remoteHead.value
    updateBase();workspacePanel.open=true;syncCard();await prepareBaseButton.onclick()
  },'quiet');branchPicker.append(chooseBranch)

  const workspaces=data.workspaces.filter(item=>item.projectId===p.id&&item.readiness!=='needs_attention')
  const workspace=select(workspacePanel,'Ambiente de implementação',[{id:'',label:p.worktree?'Criar worktree no projeto':'Criar clone isolado'},...workspaces.map(item=>({id:item.id,label:item.path}))],prefill.workspaceId||'')
  if(p.worktree) workspacePanel.append(button('Selecionar worktree existente',async()=>{
    const candidates=await api('workspace.existing',{projectId:p.id})
    const panel=el('section');workspacePanel.append(panel)
    if(!candidates.length){panel.append(el('p','Nenhuma worktree disponível.'));return}
    const selected=select(panel,'Worktree do projeto',candidates.map(item=>({id:item.path,label:item.branch+' · '+item.head.slice(0,10)+' · '+item.path+(item.dirty?' · alterações locais':'')})))
    panel.append(button('Usar worktree selecionada',async()=>{
      const candidate=candidates.find(item=>item.path===selected.value)
      const item=await api('workspace.register',{projectId:p.id,...candidate})
      if(!workspaces.some(known=>known.id===item.id)){
        workspaces.push({...item,currentCheckout:{branch:candidate.branch,commit:candidate.head}})
        const option=el('option',item.path);option.value=item.id;workspace.append(option)
      }
      workspace.value=item.id;quickEdited=false;quickBranch.value=candidate.branch;analysisWorktree.value='';workspace.onchange();panel.remove()
    }))
  },'quiet'))
  const analysisWorktree=field(workspacePanel,'Worktree existente para análise (opcional)','analysisWorktree',prefill.analysisWorktree||'')
  const baseMode=select(workspacePanel,'Origem da base',[{id:'local',label:'Revisão local (sem atualizar remoto)'},{id:'remote',label:'Buscar branches no origin e fixar SHAs'}]);baseMode.name='baseMode'
  const revision=field(workspacePanel,'Branch ou commit local de partida (sem buscar atualizações)','revision',p.baseBranch||'develop')
  const remotePanel=el('section');branchPicker.append(remotePanel);remotePanel.hidden=true
  const remoteBase=field(remotePanel,'Branch base remota','remoteBase',p.baseBranch||'develop'),remoteHead=field(remotePanel,'Branch de partida / revisão','remoteHead',p.baseBranch||'develop')
  remotePanel.append(el('p','A branch de partida fornece o código da atividade. A branch base é a referência de comparação. Neste modo, a revisão local não é utilizada.','muted'))
  const gitPreview=el('div'), localPanel=el('section'), localPreview=el('div');remotePanel.append(gitPreview);branchPicker.append(localPanel);localPanel.append(localPreview)
  const delegation=el('section');branchPicker.after(delegation)
  let preparedGit=null,baseChoice=null,overrideNote=null,baseRequest=0,selectedPull=null
  const pullNeedsConfirmation=()=>profileSelect.value==='hotfix'
  const delegationInput=()=>({...(profileSelect.value==='feature' && conduct==='assisted' &&
    !autoConduct.checked && delegateProposals.checked && delegateLintFixes.checked && {requestedConduct:'assisted'}),autoConduct:autoConduct.checked,delegateProposals:delegateProposals.checked,delegateLintFixes:delegateLintFixes.checked,lintBeforeReview:lintBeforeReview.checked})
  const updateDelegation=()=>{
    delegation.hidden=resolveSpec(profileSelect.value).target!=='workspace'
    const settings=delegationInput()
    delegationSummary(delegation,{autoConduct:settings.autoConduct,proposals:settings.autoConduct||settings.delegateProposals,lintFixes:settings.lintBeforeReview&&settings.delegateLintFixes})
  }
  const invalidateChoice=()=>{preparedGit=null;baseChoice=null;overrideNote=null;prepareBaseButton.textContent=tr('Buscar base e conferir SHAs');baseRequest++;gitPreview.textContent=tr('Busque novamente após mudar a seleção.');localPreview.replaceChildren();updateSummary();updateDelegation()}
  const invalidateBase=()=>{selectedPull=null;invalidateChoice()}
  const baseInputs=()=>{
    const spec=resolveSpec(profileSelect.value)
    return {projectId:p.id,profile:spec.id,customActivityId:spec.customActivityId,
      sourceImportId:sourceImport?.id||null,cardUrl:!cardPanel.hidden&&cardSelect.value||null,workspaceBranch:!cardPanel.hidden&&branchName.value.trim()||null,...delegationInput()}
  }
  const acceptBase=(choice,parent)=>{
    baseChoice=choice;parent.replaceChildren();showImplementationBase(parent,choice)
    overrideNote=choice.conflicts.length?field(parent,'Justifique a exceção de base','baseOverrideNote','','textarea'):null
  }
  remoteBase.oninput=invalidateBase;remoteHead.oninput=invalidateBase
  quickBranch.oninput=()=>{quickEdited=true;invalidateBase()}
  const updateBase=({pull=null}={})=>{
    const spec=resolveSpec(profileSelect.value), available=!workspace.value&&!['instructions'].includes(spec.target)&&spec.id!=='backlog-triage'
    selectedPull=pull;invalidateChoice();remotePanel.hidden=!available||baseMode.value!=='remote';localPanel.hidden=!available||baseMode.value!=='local'||spec.target!=='workspace'
    revision.parentElement.hidden=localPanel.hidden;baseMode.parentElement.hidden=Boolean(workspace.value)
  }
  workspace.onchange=updateBase;baseMode.onchange=updateBase
  async function prepareWithProgress(command,input,request){
    const requestId='git-'+Date.now()+'-'+Math.random().toString(36).slice(2)
    const generation=modalGeneration
    const current=()=>request===baseRequest&&generation===modalGeneration&&dialog.open
    const labels={reusing:'Reaproveitando objetos Git locais',fetching:'Consultando o remoto e buscando objetos ausentes',counting:'Contando objetos no remoto',compressing:'Compactando objetos no remoto',receiving:'Recebendo objetos',resolving:'Processando objetos recebidos',verifying:'Conferindo SHAs e ancestral comum',completed:'Busca concluída',failed:'Busca interrompida'}
    let finished=false,polling=false
    gitPreview.setAttribute('role','status')
    gitPreview.textContent=labels.reusing+'…'
    const timer=setInterval(async()=>{
      if(finished||polling||!current())return
      polling=true
      try{
        const status=await api('git.prepare-progress',{projectId:p.id,requestId})
        if(!finished&&current())gitPreview.textContent=(labels[status.phase]||'Buscando código')+(status.percent==null?'…':' · '+status.percent+'%')+' · '+status.elapsedSeconds+' s'
      }catch{/* Progress is advisory; only the preparation result confirms the snapshot. */}
      finally{polling=false}
    },1000)
    try{return await api(command,{...input,requestId})}
    finally{finished=true;clearInterval(timer)}
  }
  const prepareBaseButton=button('Buscar base e conferir SHAs',async()=>{
    if(selectedPull)return preparePull(selectedPull,sourceImport.id,sourceVersion)
    const request=++baseRequest;const base=remoteBase.value.trim(),head=remoteHead.value.trim()
    const generation=modalGeneration, selection=baseInputs()
    const current=()=>request===baseRequest&&generation===modalGeneration&&dialog.open
    preparedGit=null;baseChoice=null;overrideNote=null;updateSummary()
    try {
      const record=await prepareWithProgress('git.prepare',{projectId:p.id,baseBranch:base,headBranch:head},request)
      if(!current())return
      const choice=resolveSpec(profileSelect.value).target==='workspace'?await api('task.base-preview',{...selection,baseOrigin:'remote',baseBranch:base,headBranch:head,gitSnapshotId:record.id,gitSnapshotDigest:record.digest}):null
      if(!current())return
      if(choice)acceptBase(choice,gitPreview)
      else gitPreview.replaceChildren(el('p',tr('Base de comparação')+' · '+record.baseBranch+' · '+record.baseSha,'path'),el('p',tr('Partida')+' · '+record.headBranch+' · '+record.headSha,'path'))
      preparedGit=record;prepareBaseButton.textContent=tr('Atualizar branches e SHAs');updateSummary()
    } catch(error){
      if(!current())return
      gitPreview.replaceChildren(el('p','Tente a busca novamente ou selecione uma revisão local.','callout'),
        button('Revisão local',()=>{baseMode.value='local';baseMode.onchange();workspacePanel.open=true;revision.focus()},'quiet'));throw error
    }
  },'quiet');remotePanel.append(prepareBaseButton)
  const prepareLocalButton=button('Conferir SHA local',async()=>{
    const request=++baseRequest,generation=modalGeneration
    baseChoice=null;overrideNote=null;localPreview.replaceChildren()
    const choice=await api('task.base-preview',{...baseInputs(),baseOrigin:'local',revision:revision.value.trim()})
    if(request===baseRequest&&generation===modalGeneration&&dialog.open)acceptBase(choice,localPreview)
  },'quiet');localPanel.append(prepareLocalButton)
  for(const input of [autoConduct,delegateProposals,delegateLintFixes,lintBeforeReview])input.addEventListener('change',()=>{
    if(selectedPull&&!pullNeedsConfirmation())updateDelegation();else invalidateChoice()
  })
  async function preparePull(pull,sourceImportId,version,snapshot=null){
    if(!snapshot){
      quickEdited=false;quickBranch.value=pull.pull?.head?.ref||''
      remoteBase.value=pull.pull?.base?.ref||'';remoteHead.value=pull.pull?.head?.ref||''
      workspace.value='';baseMode.value='remote'
    }
    updateBase({pull})
    const request=baseRequest,generation=modalGeneration
    const current=()=>version===sourceVersion&&request===baseRequest&&generation===modalGeneration&&dialog.open
    try {
      const record=snapshot||await prepareWithProgress('git.prepare-imported-pr',{projectId:p.id,sourceImportId,url:pull.url},request)
      if(!current())return
      preparedGit=record
      if(pullNeedsConfirmation()){
        const choice=await api('task.base-preview',{...baseInputs(),baseOrigin:'remote',baseBranch:record.baseBranch,headBranch:record.headBranch,gitSnapshotId:record.id,gitSnapshotDigest:record.digest})
        if(!current())return
        acceptBase(choice,gitPreview)
        gitPreview.prepend(el('p','PR: '+pull.url))
      }else{
        gitPreview.replaceChildren(el('p','PR: '+pull.url),el('p','Base: '+record.baseBranch+' · '+record.baseSha,'path'),el('p','Revisão: '+record.headBranch+' · '+record.headSha,'path'),el('p','Código do PR preparado. A atividade será criada em um ambiente isolado ao confirmar.','muted'))
      }
      prepareBaseButton.textContent=tr('Atualizar branches e SHAs');updateSummary()
    } catch(error){if(!current())return;gitPreview.replaceChildren(el('p',error.message,'callout'));throw error}
  }
  if(workspace.value)updateBase()
  const modelDetails=advanced(body,'Modelos que vão trabalhar nesta atividade');const modelsPanel=el('section');modelsPanel.dataset.modelPreview='';modelDetails.append(modelsPanel)
  if(data.settings?.codexSpeed==='fast')modelDetails.append(el('p',copy('Novas atividades do Codex herdam Fast.','New Codex activities inherit Fast.'),'muted'))
  const readModel = activityModelFields(modelDetails, {}, () => explain())
  const imageFiles=field(extra,'Imagens locais (caminhos absolutos, um por linha)','images','','textarea')
  const intake=select(extra,'Profundidade do planejamento',[{id:'compact',label:'Compacto: escopo delimitado'},{id:'full',label:'Completo: alternativas, riscos e rollout'}],'compact')
  const risk=select(extra,'Risco da atividade',[{id:'green',label:'Baixo'},{id:'yellow',label:'Moderado'},{id:'red',label:'Alto'}],'yellow')
  const skillPanel=el('div');extra.append(skillPanel);let selectedSkill='',skillInputs={};const loadSkills=button('Escolher skill especializada',async()=>{const catalog=await api('project.skills',{id:p.id});skillPanel.replaceChildren();const pick=select(skillPanel,'Skill',[{id:'',label:'Fluxo padrão'},...catalog.filter(x=>x.contextBuilder || x.calculator || (profileSelect.value==='question'?x.access==='read-only'&&!x.analysisProfile:x.executable)).map(x=>({id:x.name,label:x.label}))]);const fields=el('div');skillPanel.append(fields);pick.onchange=()=>{selectedSkill=pick.value;skillInputs={};fields.replaceChildren();const entry=catalog.find(x=>x.name===pick.value);if(entry?.contextBuilder){
      const generate=button('Gerar contexto no checkout selecionado',async()=>{
        generate.disabled=true
        try {
          const result=await api('skill.context-build',{projectId:p.id,workspaceId:workspace.value||null,digest:entry.contextBuilder.digest})
          code(fields,'Contexto gerado',result)
        } finally { generate.disabled=false }
      })
      generate.name='contextBuilder'
      fields.append(generate)
      return
    }
    if(entry?.calculator){
      const inputs=field(fields,'Parâmetros da calculadora (JSON)','calculatorInput',JSON.stringify(Object.fromEntries(entry.calculator.sourceFields.map(key=>[key,''])),null,2),'textarea')
      fields.append(button('Calcular no checkout selecionado',async()=>{
        const result=await api('skill.calculate',{projectId:p.id,workspaceId:workspace.value||null,skill:entry.name,digest:entry.calculator.digest,inputs:JSON.parse(inputs.value)})
        code(fields,'Resultado do cálculo',result)
      }))
      return
    }
    if(entry)entry.fields.forEach(item=>{const node=item.type==='select'?select(fields,item.label,item.options.map(option=>({id:option.value,label:option.label}))):item.type==='boolean'?select(fields,item.label,[{id:'',label:'Selecione'},{id:'true',label:'Sim'},{id:'false',label:'Não'}]):field(fields,item.label,item.name,'',item.type==='number'?'number':'textarea');node.dataset.skillType=item.type||'textarea';node.name=item.name;skillInputs[item.name]=node})}});skillPanel.append(loadSkills)
  const dependencies=choices(extra,'Atividades predecessoras',data.tasks.filter(item=>item.projectId===p.id).map(item=>({id:item.id,label:item.title})),prefill.dependencies||[])
  const activityTokens=activityTokenFields(extra,p.id,()=>resolveSpec(profileSelect.value).id)
  extra.append(el('p',connectionText('Quando há um teto de tokens e um limite de chamadas, a verificação ocorre entre chamadas. Uma chamada pode exceder o saldo.','With finite token and call limits, usage is checked between calls. One call may exceed the remaining balance.'),'muted'))
  const tokenBasis=select(extra,connectionText('Contagem de tokens','Token accounting'),[{id:'total',label:connectionText('Total processado (inclui cache)','Total processed (includes cache)')},{id:'uncached_output',label:connectionText('Entrada sem cache + saída','Uncached input + output')}],'uncached_output');tokenBasis.name='tokenBasis'
  const limits={};for(const [key,label,min,max] of [['maxCallsPerProvider',connectionText('Chamadas por provedor','Calls per provider'),1,50],['maxAttempts','Máximo de etapas',1,50],['maxRemediationRounds','Rodadas de ajustes',0,5],['minutes','Tempo por etapa (minutos)',1,180]]){const node=field(extra,label+' (opcional)',key,'','number');node.min=min;node.max=max;node.step=1;limits[key]=node}
  function updateSummary(){const spec=resolveSpec(profileSelect.value);baseSummary.textContent=spec.id==='backlog-triage'?'Base da triagem: origin/'+(p.baseBranch||'develop')+' será buscada e fixada na criação.':spec.target==='instructions'?'Código consultado: '+checkoutLabel(p.currentCheckout)+'. Destino das propostas: instruções do projeto.':workspace.value?'Ambiente: '+(workspaces.find(item=>item.id===workspace.value)?.path||workspace.value)+' · '+checkoutLabel(workspaces.find(item=>item.id===workspace.value)?.currentCheckout):baseMode.value==='remote'?'Base remota: '+remoteHead.value+' → '+remoteBase.value+(preparedGit?' · SHAs conferidos.':' · confira os SHAs antes de criar.'):spec.target==='read'?analysisWorktree.value.trim()?'Worktree selecionado: '+analysisWorktree.value.trim()+' · branch e commit serão registrados na criação.':'Código local (somente de leitura): '+checkoutLabel(p.currentCheckout)+' · sem atualizar o remoto.':(p.worktree?'Worktree em '+p.repository+'/.worktrees/'+(branchName.value?branchName.value.replaceAll('/','-'):'activity-<id>')+' a partir de ':'Ambiente separado a partir de ')+revision.value+' local · sem atualizar o remoto.'}
  revision.oninput=invalidateBase;analysisWorktree.oninput=updateSummary
  const baseChanged=updateBase;workspace.onchange=()=>{baseChanged();syncCard();updateSummary()};baseMode.onchange=workspace.onchange
  const plannedFlow=el('section');workflow.append(plannedFlow)
  let discoveryAvailable=prefill.discoveryAvailable
  const renderStagePreview=item=>{
    const isCustom=item.id==='custom'
    const stages=item.id==='workspace'?['plan','execute',...(quality.checked?['quality']:[]),...(review.checked?['review']:[])]:item.stages
    const displayStages=activityDisplayStages(item,stages,discoveryAvailable)
    const path=isCustom?item.customSteps.map(stepLabel):displayStages.map(stage=>tr(stageLabel(stage)))
    detail.textContent=item.description+validationCopy(' Etapas: ',' Stages: ')+path.join(' → ')+(!isCustom&&item.target==='workspace'?validationCopy('. OpenAPI e documentação complementar entram conforme o escopo aprovado.','. OpenAPI and additional documentation depend on the approved scope.'):'')
    plannedFlow.replaceChildren(stageCards({stages:displayStages,customSteps:item.customSteps}))
    const chosen = readModel()
    const providers = readProviders()
    const flowProvider = providers.provider ?? (parentTask ? inheritedPolicy?.provider ?? 'codex' : undefined)
    const stageProviders = providers.stageProviders ?? inheritedPolicy?.stages
    const dropsStageDefaults = Boolean(providers.provider || (parentTask && providers.stageProviders))
    const preview = modelPreviews?.[risk.value]
    const records = preview?.filter(record => isCustom ? record.customActivityId === item.customActivityId : !record.customActivityId)
      .map(record => previewModel(record, isCustom ? item.customSteps[record.stageIndex] : null))
    function previewModel(record, step) {
      const baselineProvider = record.provider ?? factoryStageProvider(record.stage)
      const provider = parentTask && !dropsStageDefaults
        ? baselineProvider
        : step?.provider ?? stageProviders?.[record.stage] ?? flowProvider ?? baselineProvider
      const projectTier = p.stageServiceTierConfigured === true ? p.stageModels?.[record.stage]?.serviceTier : null
      const requestedServiceTier = chosen.serviceTier ?? (record.requestedServiceTier === undefined ? projectTier : record.requestedServiceTier) ?? null
      const primary = flowProvider ?? data.factoryRouting?.defaultProvider ?? data.defaultProvider ?? 'codex'
      let unrouted = null
      if (provider !== baselineProvider || dropsStageDefaults) {
        unrouted = record.unrouted?.[provider]
        const retainsPrimaryBinding = !dropsStageDefaults || !record.secondaryRequiresPrimary
        if (provider !== primary && retainsPrimaryBinding) unrouted = record.secondary?.[provider] ?? unrouted
        else if (provider === primary && !dropsStageDefaults) unrouted = record.primaryOverride ?? unrouted
      }
      const useActivityModel = compatiblePreviewModel(provider, chosen.model, primary)
      return {
        ...record,
        ...(provider !== baselineProvider ? { model:null, reasoning:null, escalation:null } : {}),
        ...unrouted,
        ...(useActivityModel ? chosen : {}),
        ...(useActivityModel && chosen.model ? { source:'activity', escalation:null } : {}),
        provider,
        ...previewServiceTier(provider, requestedServiceTier),
      }
    }
    renderModels(modelsPanel,records,!isCustom&&item.target==='workspace'?[...displayStages,'openapi','documentation','remediate']:displayStages)
  }
  const explain=()=>{
    const item=resolveSpec(profileSelect.value)
    const isCustom=item.id==='custom'
    autoConduct.parentElement.hidden=delegateProposals.parentElement.hidden=delegateLintFixes.parentElement.hidden=lintBeforeReview.parentElement.hidden=item.target!=='workspace'
    testBeforeReview.parentElement.hidden=item.target!=='workspace'||!p.testRecipes?.isolated
    wrapperOption.hidden=hookOption.hidden=item.id!=='onboarding'
    preparationMode.parentElement.hidden=item.id!=='onboarding'
    limits.maxRemediationRounds.max=item.id==='hotfix'?'1':'5'
    for(const [key,value] of Object.entries({maxCallsPerProvider:item.id==='feature'?18:item.id==='code-review'?3:'',
      maxAttempts:item.id==='feature'?18:'',maxRemediationRounds:item.id==='feature'?3:item.id==='code-review'?0:''})){
      const input=limits[key]
      if(!input.dataset.edited)input.value=value
      input.oninput=()=>{input.dataset.edited='true'}
    }
    selectedName.textContent=prefill.factoryTemplate?.value.name||(isCustom?item.label:tr(item.label))
    if(item.id==='backlog-triage'||prefill.sourceUrl)sourcePanel.open=true
    if(item.id==='workspace'&&!prefill.factoryTemplate)workflow.open=true
    syncCard();updateSummary()
    renderStagePreview(item)
    analysisWorktree.parentElement.hidden=!['feature-decompose','feature-split-prs'].includes(item.id);if(!analysisWorktree.parentElement.hidden)workspacePanel.open=true
    skillPanel.hidden=isCustom||(item.target!=='workspace'&&item.id!=='question');if(skillPanel.hidden){selectedSkill='';skillInputs={}}
    revision.parentElement.hidden=item.target==='read'||baseMode.value==='remote'||Boolean(workspace.value)
    forecastNote.textContent=item.target==='workspace'
      ?connectionText('Previsão de aprovações · início com provedores, plano e alterações sem delegação, ampliação de escopo e revisão humana. O cliente e o sistema podem pedir confirmação.',
        'Approval forecast · provider start, plan and undelegated edits, scope extensions and human review. Client and OS prompts may apply.')
      :item.target==='read'?connectionText('Previsão · confirme o envio aos provedores.','Forecast · confirm provider access.')
      :connectionText('Previsão · confirme o uso dos provedores e qualquer alteração de instruções.','Forecast · confirm provider use and any instruction changes.')
    workspace.options[0].textContent=item.target==='read'?'Repositório cadastrado (somente leitura)':p.worktree?'Criar worktree no projeto':'Criar clone isolado';custom.hidden=item.id!=='workspace';feedbackPanel.hidden=!['improvement','fix-code-review'].includes(item.id);workspacePanel.hidden=item.target==='instructions';quickBranch.parentElement.hidden=item.target==='instructions';chooseBranch.hidden=item.target==='instructions';branchHelp.hidden=item.target==='instructions'
    if(item.id==='backlog-triage'){
      workspacePanel.hidden=true;quickBranch.parentElement.hidden=true;chooseBranch.hidden=true;branchHelp.hidden=true
    }
    if(!feedbackPanel.hidden&&!feedbackReady&&!feedbackLoading){feedbackLoading=true;feedbackList.textContent='Carregando feedbacks…';const generation=modalGeneration;guard(async()=>{try{const values=await api('feedback.list',{projectId:p.id});if(generation!==modalGeneration)return;feedbackList.replaceChildren();selectedFeedback=choices(feedbackList,'Feedbacks para análise',values.map(value=>({id:value.id,label:value.text})),prefill.feedbackIds||[]);feedbackReady=true}finally{feedbackLoading=false}})}
  }
  let discoveryPending=false
  function loadDiscovery(spec){
    if(!supportsConditionalIntake(spec)||discoveryAvailable!==undefined||discoveryPending)return
    discoveryPending=true
    const generation=modalGeneration
    void activityDiscoveryAvailable(p.id).then(available=>{
      discoveryPending=false
      if(!dialog.open||generation!==modalGeneration||selected!==p.id||available===undefined)return
      discoveryAvailable=available
      const item=resolveSpec(profileSelect.value)
      if(available&&supportsConditionalIntake(item))renderStagePreview(item)
    })
  }
  function setProfileBase(){
    const spec=resolveSpec(profileSelect.value)
    loadDiscovery(spec)
    activityTokens.refresh()
    const branch=(spec.id==='hotfix'&&p.hotfixBaseBranch)||p.baseBranch||'develop'
    revision.value=branch
    if(selectedPull){
      explain()
      return guard(()=>preparePull(selectedPull,sourceImport.id,sourceVersion,preparedGit))
    }
    remoteBase.value=remoteHead.value=branch
    baseMode.value=spec.target==='workspace'?'remote':'local'
    if(spec.target==='workspace'&&!workspace.value){quickBranch.value=branch;quickEdited=false}
    explain();updateBase()
  }
  profileSelect.onchange=setProfileBase;quality.onchange=explain;review.onchange=explain;risk.onchange=explain;setProfileBase();if(prefill.chooseBranch){workspace.value='';baseMode.value='remote';updateBase();workspacePanel.open=true;quickBranch.focus()}
  append(body,el('p','Ao criar, a atividade fica preparada. Na próxima tela você inicia a execução; planos e alterações continuam sujeitos às aprovações do fluxo.','muted'),button('Criar atividade',async()=>{
    clearNotice()
    if(skillPanel.querySelector('[name=contextBuilder]'))invalid('Use Gerar contexto no checkout selecionado.',skillPanel)
    if(skillPanel.querySelector('[name=calculatorInput]'))invalid('Use Calcular no checkout selecionado para executar esta skill.',skillPanel)
    const triage=profileSelect.value==='backlog-triage'
    if(triage && !sourceImport)invalid('Importe até 10 cards Jira antes de criar a triagem.',sourceUrl)
    if(!triage&&!goal.value.trim()&&sourceUrl.value.trim()&&!sourceImport)invalid('Importe as informações dos links para preencher o pedido.',sourceUrl)
    if(!triage&&!goal.value.trim()||goal.value.length>=100000)invalid('Informe um objetivo e critérios de aceite para a atividade.',goal)
    if(sourceUrl.value.trim()&&!sourceImport&&!connector.value)invalid('Selecione uma conexão para ler o link da tarefa.',connector)
    if(sourceImport?.errors.length)invalid('Resolva os links que falharam e importe novamente antes de criar.',sourceUrl)
    if(commentExcerpts.childElementCount && !sourceImport)invalid('Importe e confira o trecho do comentário antes de criar.',sourceUrl)
    if(sourceUrl.value.trim().split(/\s+/).length>1&&!sourceImport)invalid('Importe as informações dos links antes de criar.',sourceUrl)
    const spec=resolveSpec(profileSelect.value)
    const readiness=spec.id==='custom'?p.readiness?.customActivities?.find(item=>item.id===spec.customActivityId):p.readiness?.activities.find(item=>item.id===profileSelect.value);if(readiness&&!readiness.available)invalid('Esta atividade tem configuração pendente. Consulte Ver o que falta configurar.',profileSelect);const usesFeedback=['improvement','fix-code-review'].includes(spec.id)
    if(usesFeedback&&!feedbackReady)invalid('Aguarde o carregamento dos feedbacks. Se houver falha, selecione o perfil novamente.',profileSelect)
    if(!cardPanel.hidden&&!cardSelect.parentElement.hidden&&!cardSelect.value)invalid('Selecione o card principal para definir o título e a branch.',cardSelect)
    if(!cardPanel.hidden && cardSelect.value && !branchName.value.trim())invalid('Informe a branch para o card selecionado.',branchName)
    if(!triage&&spec.target!=='instructions'&&quickEdited)invalid('Clique em Usar esta branch para conferir a nova seleção.',quickBranch)
    const useRemote=!triage&&spec.target!=='instructions'&&!workspace.value&&baseMode.value==='remote'
    const budget={tokenBasis:tokenBasis.value};for(const [key,node] of Object.entries(limits)){if(node.value!==''){const value=Number(node.value);if(!Number.isInteger(value)||value<Number(node.min)||value>Number(node.max))invalid('Informe um limite inteiro entre '+node.min+' e '+node.max+'.',node);budget[key]=value}}
    if(usesFeedback&&since.value&&until.value&&since.value>until.value)invalid('A data final deve ser igual ou posterior à inicial.',until)
    const generation=modalGeneration
    const usePullSnapshot=useRemote&&selectedPull&&preparedGit
    const confirmBase=spec.target==='workspace'&&!workspace.value&&(!usePullSnapshot||pullNeedsConfirmation())
    if(useRemote&&!preparedGit)invalid('Busque e confira os SHAs da base antes de criar a atividade.',prepareBaseButton)
    if(confirmBase&&!baseChoice){
      if(useRemote)invalid('Aguarde a prévia da base remota e confira os SHAs antes de criar.',prepareBaseButton)
      invalid('Confira o SHA da revisão local antes de criar.',prepareLocalButton)
    }
    if(confirmBase&&overrideNote&&!overrideNote.value.trim())invalid('Confira a base e justifique a exceção.',overrideNote)
    const tokenChoice=activityTokens.read()
    budget.tokens=tokenChoice.tokens
    const selectionRequest=baseRequest
    const baseConfirmation=confirmBase?{baseOrigin:baseChoice.origin,baseChoiceDigest:baseChoice.digest,baseOverrideNote:overrideNote?.value.trim()}:{}
    const localImages=imageFiles.value.split('\n').map(x=>x.trim()).filter(Boolean)
    if(localImages.length+selectedImages.length>5)invalid('Anexe no máximo 5 imagens, incluindo caminhos locais.',picker)
    const uploadedImages=await Promise.all(selectedImages.map(readImage))
    const needsHooks=spec.id==='onboarding' && prepareHooks.checked && !(await api('project.hooks-preview',{id:p.id})).digest
    if(selectionRequest!==baseRequest||generation!==modalGeneration||!dialog.open||!tokenChoice.current())return
    const task=await api('task.create',{projectId:p.id,...baseConfirmation,...readProviders(),...(prefill.factoryTemplate?{factoryTemplateId:prefill.factoryTemplate.id}:{}),...(spec.target==='workspace'?{...delegationInput(),...(p.testRecipes?.isolated?{testBeforeReview:testBeforeReview.checked}:{})}:{}),activityModel:readModel(),...(['feature-decompose','feature-split-prs'].includes(spec.id)&&analysisWorktree.value.trim()?{analysisWorktree:analysisWorktree.value.trim()}:{}),workspaceId:triage||spec.target==='instructions'?null:workspace.value||null,createWorkspace:spec.target==='workspace'&&!workspace.value&&!useRemote,revision:useRemote?undefined:revision.value.trim(),...(useRemote?{gitSnapshotId:preparedGit.id,gitSnapshotDigest:preparedGit.digest}:{}),parentTaskId:parentTask?.id||null,profile:spec.id,...(spec.customActivityId?{customActivityId:spec.customActivityId}:{}),...(spec.id==='onboarding'?{preparationMode:preparationMode.value,prepareAgentHooks:needsHooks,...(prepareWrapper.checked && {prepareWorktreeWrapper:true})}:{}),...(spec.id==='workspace'?{stages:['plan','execute',...(quality.checked?['quality']:[]),...(review.checked?['review']:[])]}:{}),title:title.value,goal:goal.value.trim(),dependencies:dependencies(),feedbackIds:usesFeedback?selectedFeedback():[],sourceImportId:sourceImport?.id||null,...(!cardPanel.hidden&&branchName.value?{...(cardSelect.value?{cardUrl:cardSelect.value}:{}),workspaceBranch:branchName.value.trim()}:{}),sourceUrl:sourceImport?'':sourceUrl.value.trim(),connectorId:connector.value,since:usesFeedback?since.value||null:null,until:usesFeedback&&until.value?until.value+'T23:59:59.999Z':null,limits:budget,limitSelection:tokenChoice.limitSelection,risk:risk.value,intakeMode:intake.value,images:[...localImages,...uploadedImages],executionSkill:selectedSkill||null,skillInput:Object.fromEntries(Object.entries(skillInputs).map(([key,node])=>[key,node.dataset.skillType==='boolean'?(node.value===''?undefined:node.value==='true'):node.dataset.skillType==='number'?(node.value===''?undefined:Number(node.value)):node.dataset.skillType==='string-list'?node.value.split('\n').map(value=>value.trim()).filter(Boolean):node.value]))})
    await refresh(false);if(generation===modalGeneration&&dialog.open)await inspect(task.id)
  }))
  if(prefill.factoryTemplate){profileSelect.disabled=true;quality.checked=prefill.factoryTemplate.value.stages.includes('quality');review.checked=prefill.factoryTemplate.value.stages.includes('review');quality.disabled=review.disabled=true;explain()}
  if(!prefill.chooseBranch)goal.focus()
}
function renderFeatureAnalysis(parent,analysis,freshness){
  const section=el('section',undefined,'card section');parent.append(section)
  const decisions={keep_together:'Manter a feature junta',split:'Divisão recomendada',needs_decision:'Decisão necessária'}
  append(section,el('h3',decisions[analysis.decision]||analysis.decision),el('p',analysis.reason),el('p','Papel da base: '+analysis.baseRole),el('p','Proposta de divisão; confira abaixo a decisão e o acompanhamento.','muted'))
  if(freshness&&freshness!=='current')section.append(el('p','A origem mudou ou não está disponível. Faça uma nova análise antes de usar este plano.','callout'))
  if(analysis.slices.length){
    const table=el('table'),head=el('tr');['Parte','Depende de','Branch de partida','Destino do PR'].forEach(label=>head.append(el('th',label)));table.append(append(el('thead'),head));const rows=el('tbody');table.append(rows)
    for(const slice of analysis.slices){const row=el('tr');[slice.title,slice.dependsOn.join(', ')||'Nenhuma',slice.startRef,slice.prTarget].forEach(value=>row.append(el('td',value)));rows.append(row)}section.append(table)
    section.append(el('p','Ordem de integração: '+analysis.integrationOrder.join(' → ')))
    analysis.waves.forEach((wave,index)=>section.append(el('p','Etapa '+(index+1)+': '+wave.join(' + '))))
  }
  for(const question of analysis.openQuestions)section.append(el('p',question,'callout'))
  for(const risk of analysis.risks)section.append(el('p',risk,'muted'))
  code(section,'Evidências e plano completo',analysis)
}
function renderSplitActions(parent,task,result){
  if(task.splitParentId){parent.append(button('Voltar à feature principal',()=>inspect(task.splitParentId),'quiet'));return}
  if(result.split){
    append(parent,el('p','A atividade principal acompanha a feature. Cada parte mantém suas aprovações, commits e PR; as dependências usam o commit revisado da base.'))
    for(const node of [...result.split.nodes,...(result.split.joins||[]),...(result.split.integration?[result.split.integration]:[])]){
      const child=data.tasks.find(item=>item.id===node.taskId),row=el('div',undefined,'card')
      append(row,el('strong',node.title),el('p',node.branch+' → '+node.prTarget,'path'),el('p',child?(labels[child.status]||child.status):'Aguardando dependências: '+(node.dependsOn.join(', ')||'preparação')))
      if(node.error)row.append(el('p',node.error,'callout'))
      if(node.taskId)row.append(button('Abrir parte',()=>inspect(node.taskId),'quiet'));parent.append(row)
    }
    if(result.split.state==='active')parent.append(button('Conferir próximo passo',()=>splitAdvanceForm(task)))
    else parent.append(el('p','Partes e integração concluídas. Os PRs continuam disponíveis em cada parte.'))
    return
  }
  if(task.status==='completed'&&task.featureAnalysis?.openQuestions?.length){const answer=field(parent,'Resposta para reavaliar a divisão','splitAnswer','','textarea');parent.append(button('Responder e reavaliar divisão',async()=>{if(!answer.value.trim())invalid('Responda à dúvida para continuar.',answer);await api('split.answer',{taskId:task.id,digest:result.analysisDigest,text:answer.value});await inspect(task.id)}))}
  if(task.featureAnalysis?.decision==='split'&&result.analysisFreshness==='current'&&['awaiting_split_decision','completed','ready_for_manual_review'].includes(task.status))parent.append(button('Conferir e aprovar divisão',()=>splitApprovalForm(task)))
  if(task.status==='awaiting_split_decision')parent.append(button('Continuar sem dividir',async()=>{await api('split.keep',{taskId:task.id,digest:result.analysisDigest,note:'Operador decidiu manter a implementação junta.'});await inspect(task.id)},'quiet'))
}
async function splitApprovalForm(task){
  const packet=await api('split.preview',{taskId:task.id}),body=modal('Aprovar divisão · '+task.title)
  if(packet.maxParallel)body.append(el('p',(locale==='en'?'Maximum parallel parts · ':'Máximo de partes simultâneas · ')+packet.maxParallel))
  append(body,el('p','A origem será preservada. As partes serão criadas em ambientes separados; dependentes aguardam revisão e commits da base.'),el('p','Base fixada: '+packet.baseBranch+' · '+packet.baseSha,'path'),el('p','Referência local fixada; atualização remota não verificada.','muted'))
  for(const node of packet.nodes){const section=el('section',undefined,'card');append(section,el('h3',node.title),el('p','Branch: '+node.branch+' · PR para: '+node.prTarget),el('p','Partida: '+(node.dependsOn.length?'commit revisado de '+node.dependsOn.join(', '):packet.baseSha)),el('p','Ambiente: '+node.worktree,'path'),el('p','Arquivos: '+node.paths.join(', ')));if(node.dependsOn.length&&node.prTarget===packet.baseBranch)section.append(el('p','Este PR inclui as mudanças herdadas até que as dependências entrem na branch de destino.','callout'));if(node.edits.length)code(section,'Conteúdo exato da extração',node.edits);body.append(section)}
  append(body,el('p','Branch de conferência da integração: '+packet.integrationBranch),button('Aprovar divisão e iniciar partes',async()=>{await api('split.approve',{taskId:task.id,digest:packet.digest,note:'Aprovo os destinos, dependências e conteúdo exibidos.'});await refresh();await inspect(task.id)}),button('Voltar',()=>inspect(task.id),'quiet'))
}
async function splitAdvanceForm(task){
  const packet=await api('split.advance-preview',{taskId:task.id}),body=modal('Próximo passo da feature')
  for(const item of packet.waiting){const row=el('div');append(row,el('p',item.id+': '+item.reason));if(item.taskId)row.append(button('Abrir parte e continuar',()=>inspect(item.taskId)));body.append(row)}
  for(const item of packet.ready)body.append(el('p','Liberar '+item.id+' a partir do commit '+item.sha,'path'))
  for(const item of [...packet.aggregates,...(packet.retries||[])]){append(body,el('h3',item.title),el('p','Branch: '+item.branch),el('p','A integração passa por revisão própria e aprovação de commits.'));code(body,'Conteúdo exato a integrar',item.edits)}
  if(packet.integration)body.append(el('p','Integração revisada e commitada. Concluir o acompanhamento desta feature.'))
  if(packet.ready.length||packet.aggregates.length||packet.retries?.length||packet.integration)body.append(button('Aprovar e continuar',async()=>{await api('split.advance',{taskId:task.id,digest:packet.digest,note:'Aprovo os commits de partida e a integração exibida.'});await refresh();await inspect(task.id)}))
  else body.append(el('p','Conclua as partes indicadas e aprove seus commits para liberar o próximo passo.'))
  body.append(button('Voltar à feature',()=>inspect(task.id),'quiet'))
}
function renderFindingDetails(parent,finding){
  for(const [label,value] of [['Local',finding.location||'Consulte as evidências; local não registrado neste formato.'],['Motivo',finding.reason||'Consulte o resumo da etapa; motivo detalhado não registrado neste formato.'],['Como reproduzir',finding.reproduction||'Procedimento não registrado. Não há comprovação de execução neste apontamento.'],['Como resolver',finding.recommendation]])append(parent,el('strong',label),el('p',value,'message'))
  const comment=finding.prComment||finding.title+'\n\n'+finding.recommendation
  const text=field(parent,'Comentário no PR','prComment',comment,'textarea');text.readOnly=true
  parent.append(button('Copiar comentário do PR',async()=>{try{await window.navigator.clipboard.writeText(comment);notice('Comentário copiado.')}catch{text.focus();text.select();notice('Use Ctrl+C para copiar o comentário.')}},'quiet'))
}
function reviewResponseForm(task,report){
  const body=modal('Registrar resposta · '+task.title)
  const subjects=[...report.questions.map(value=>({id:value,label:value})),...report.findings.map(item=>({id:item.rootCauseKey,label:item.title}))]
  const subject=select(body,'Pergunta ou apontamento',subjects);subject.name='responseSubject'
  const text=field(body,'Resposta','reviewResponse','','textarea'),source=field(body,'Fonte da resposta (autor, link ou decisão)','responseSource','')
  append(body,el('p','A resposta será preservada como contexto para a próxima revisão. Ela não aprova o PR nem resolve automaticamente o apontamento.','muted'),button('Registrar resposta',async()=>{if(!text.value.trim())invalid('Informe a resposta.',text);if(!source.value.trim())invalid('Informe a fonte.',source);await api('task.review-response',{id:task.id,digest:report.digest,subject:subject.value,text:text.value,source:source.value});await inspect(task.id)}))
}
function findingAnswer(parent,record){
  const answer=record.answer
  append(parent,el('h4',record.question),el('p',answer.shortAnswer,'message'))
  for(const [name,items] of [['Evidências',answer.evidence],['Premissas',answer.assumptions],['A confirmar',answer.unverified]]){
    if(items?.length){const list=el('ul');for(const value of items)list.append(el('li',value));append(parent,el('strong',name),list)}
  }
  if(answer.recommendation)parent.append(el('p',answer.recommendation,'message'))
}
function findingQuestions(card,task,report,finding){
  const panel=advanced(card,'Perguntar sobre este achado')
  panel.dataset.finding=finding.rootCauseKey
  panel.dataset.report=report.digest
  const history=el('div')
  for(const record of task.findingAnswers||[])if(record.finding===finding.rootCauseKey && record.baseline===task.baseline)findingAnswer(history,record)
  const question=field(panel,'Sua pergunta','findingQuestion','','textarea')
  question.maxLength=4000
  append(panel,button('Enviar pergunta ao Q&A',async()=>{
    if(!question.value.trim())invalid('Escreva uma pergunta sobre este achado.',question)
    let record
    try { record=await api('review.ask-finding',{id:task.id,digest:report.digest,finding:finding.rootCauseKey,question:question.value}) }
    catch(error){if(!(error instanceof ObsoleteResponse))error.userMessage=error.message;throw error}
    findingAnswer(history,record);question.value=''
  }),history)
  return panel
}
function renderReviewPrevention(body,task) {
  const copy=validationCopy
  const panel=el('section',undefined,'card section')
  panel.dataset.reviewPrevention=''
  const reportArea=el('div'), confirmation=el('div')
  const generation=modalGeneration, project=selected, language=locale, projectId=task.projectId
  let version=0, historyVersion=0
  const contextCurrent=()=>generation===modalGeneration && project===selected &&
    language===locale && currentTask===task.id && dialog.open && panel.isConnected
  const current=ticket=>ticket===version && contextCurrent()
  const list=el('select'), picker=el('div'), paging=el('div')
  picker.hidden=true
  list.setAttribute('aria-label',copy('Atividade de origem','Source activity'))
  const addOption=id=>{
    if([...list.options].some(item=>item.value===id))return
    const row=data.tasks.find(item=>item.id===id && item.projectId===projectId)
    list.append(Object.assign(el('option',row?.title || id),{value:id}))
  }
  addOption(task.id)
  const labels={
    documentation:copy('Guia','Guide'),skill:copy('Skill de execução','Execution skill'),validation:copy('Script de validação','Validation script'),
    documented:copy('Orientação localizada','Guidance located'),possible_guidance_gap:copy('Possível lacuna de orientação','Possible guidance gap'),
    reference_existing_check:copy('Tornar a verificação existente explícita','Make the existing check explicit'),
    document_execution_check:copy('Registrar a verificação para o Execute','Document the check for Execute'),
    add_execute_checkpoint:copy('Adicionar uma verificação à skill de Execute','Add an Execute skill checkpoint'),
    add_regression_validation:copy('Propor validação da regressão','Propose regression validation'),
    remediate:copy('Correção selecionada','Selected for correction'),accept:copy('Aceito pelo operador','Accepted by operator'),
    out_of_scope:copy('Fora do escopo','Out of scope'),false_positive:copy('Falso positivo','False positive'),
    future_debt:copy('Débito futuro','Future debt'),before_merge:copy('Antes do merge','Before merge'),
    optional:copy('Opcional','Optional'),conflicting:copy('Decisões divergentes','Conflicting decisions'),untriaged:copy('Sem triagem','Untriaged'),
  }
  async function requestCurrent(isCurrent,command,input) {
    if(!isCurrent())return null
    try {
      const result=await api(command,input)
      return isCurrent() ? result : null
    } catch(error) {
      if(isCurrent())throw error
      return null
    }
  }
  async function readReport(offset=0,digest) {
    const reading=++version, id=list.value
    reportArea.replaceChildren()
    confirmation.replaceChildren()
    const result=await requestCurrent(()=>current(reading),'task.prevention-report',{projectId,id,...(offset && {offset,digest})})
    if(!result)return
    const report=result.report
    if(!report){
      reportArea.append(el('p',copy('Sem conclusão verificável para esta atividade.','Verified completion is unavailable for this activity.')))
      return
    }
    append(reportArea,el('p',copy('Causas recorrentes','Recurring causes')+' · '+report.recurrenceCount),
      el('p',copy('Tentativas de revisão com falha','Failed review attempts')+' · '+report.failedAttempts))
    if(!report.recurrenceCount)reportArea.append(el('p',copy('Nenhuma causa recorrente registrada.','No recurring causes recorded.')))
    if(report.history==='verified_historical_transitions')reportArea.append(el('p',copy(
      'Histórico verificado. Algumas rodadas podem ter apenas a posição do resultado.',
      'Verified history. Some rounds may only have a result position.'),'muted'))
    if(report.orchestration)reportArea.append(el('p',copy(
      'O histórico registra novas tentativas após respostas de revisão inválidas. Confira a cobertura exigida antes da próxima execução.',
      'The journal records retries after invalid review responses. Check required coverage before the next run.')))
    if(report.failures?.length){
      const attempts=advanced(reportArea,copy('Evidência das tentativas de revisão','Review attempt evidence'))
      for(const failure of report.failures)attempts.append(el('p',stageLabel(failure.stage,task)+' · '+failure.attempt+
        ' · '+failure.evidence.map(event=>event.id).join(', '),'path'))
    }
    const toggles=[]
    const invalidate=()=>{version++;confirmation.replaceChildren()}
    for(const cause of report.causes){
      const group=el('fieldset')
      group.append(el('legend',(cause.paths.join(', ') || cause.id.slice(0,12))+' · '+cause.count))
      const reference=cause.guidance ? ' · '+cause.guidance.path+':'+cause.guidance.line : ''
      group.append(el('p',labels[cause.classification]+reference))
      if(!cause.guidance)group.append(el('p',copy('A busca verifica apenas citações exatas nas instruções congeladas.',
        'The search checks exact citations in frozen instructions only.'),'muted'))
      if(cause.conflict)group.append(el('p',copy('Evidências divergentes ou insuficientes.','Conflicting or insufficient evidence.')))
      const events=el('ul')
      for(const row of cause.occurrences)events.append(el('li',stageLabel(row.stage,task)+' · '+
        copy('resultado','result')+' '+(row.resultIndex+1)+' · '+labels[row.disposition]+
        (row.round == null ? '' : ' · '+copy('rodada','round')+' '+(row.round+1))))
      group.append(events)
      if(cause.omittedOccurrences)group.append(el('p',copy('Ocorrências adicionais no histórico','Additional occurrences in history')+' · '+cause.omittedOccurrences))
      for(const item of cause.recommendations){
        const box=Object.assign(el('input'),{type:'checkbox',value:item.id,disabled:!item.selectable})
        box.onchange=invalidate
        if(item.selectable)toggles.push({box,kind:item.kind})
        group.append(append(el('label'),box,el('span',labels[item.kind]+' · '+labels[item.action])))
      }
      reportArea.append(group)
    }
    if(toggles.length){
      const targets=advanced(reportArea,copy('Destinos alternativos','Alternative destinations'))
      const destinations={}
      for(const kind of new Set(toggles.map(item=>item.kind))){
        const target=field(targets,labels[kind],kind,'')
        target.placeholder=copy('Usar o destino configurado','Use the configured destination')
        target.oninput=invalidate
        destinations[kind]=target
      }
      reportArea.append(button(copy('Conferir rascunho de prevenção','Preview prevention draft'),async()=>{
        const checked=toggles.filter(({box})=>box.checked)
        if(!checked.length)invalid(copy('Selecione recomendações para continuar.','Select recommendations to continue.'))
        const recommendationIds=checked.map(({box})=>box.value)
        const destinationPaths=Object.fromEntries(checked.flatMap(({kind})=>destinations[kind].value.trim()
          ? [[kind,destinations[kind].value.trim()]] : []))
        const reading=++version, input={projectId,id,recommendationIds,...(Object.keys(destinationPaths).length && {destinationPaths})}
        const isCurrent=()=>current(reading)
        confirmation.replaceChildren()
        const preview=await requestCurrent(isCurrent,'task.prevention-followup-preview',input)
        if(!preview)return
        if(preview.reportDigest!==report.digest)invalid(copy('O relatório mudou. Consulte a atividade novamente.','The report changed. Read the activity again.'))
        confirmation.dataset.preventionConfirmation=''
        append(confirmation,el('h4',copy('Confirmar destino do rascunho','Confirm draft destination')),
          el('p',preview.id+' · '+preview.reportDigest,'path'),el('p',preview.base.revision,'path'),
          el('p',preview.paths.join(', '),'path'),el('p',preview.digest,'path'))
        const {tokens,maxAttempts,maxRemediationRounds,maxCallsPerProvider}=preview.limits
        append(confirmation,
          el('h4',copy('Limites da atividade','Activity limits')),
          el('p',copy('Tokens','Tokens')+' · '+tokenLimitLabel(tokens)),
          el('p',copy('Máximo de etapas','Maximum stage attempts')+' · '+maxAttempts),
          el('p',copy('Rodadas de ajustes','Remediation rounds')+' · '+maxRemediationRounds),
          el('p',copy('Chamadas por provedor','Calls per provider')+' · '+maxCallsPerProvider))
        if(preview.base.instructionRef)confirmation.append(el('p',preview.base.instructionRef,'path'))
        if(preview.base.conflicts.length)confirmation.append(el('p',copy(
          'A revisão escolhida difere da base padrão do projeto. Justifique a exceção.',
          'The chosen revision differs from the default project base. Explain the exception.')))
        const note=field(confirmation,copy('Motivo da decisão','Decision reason'),'preventionNote','','textarea')
        note.maxLength=4000
        append(confirmation,button(copy('Criar rascunho vinculado','Create linked draft'),async()=>{
          if(!isCurrent())return
          if(!note.value.trim())invalid(copy('Registre o motivo da decisão.','Record the decision reason.'),note)
          const draft=await requestCurrent(isCurrent,'task.prevention-followup-prepare',{...input,digest:preview.digest,note:note.value,confirm:true})
          if(draft)await inspect(draft.id)
        }),button(copy('Cancelar','Cancel'),invalidate,'quiet'))
      },'quiet'))
    }
    if(offset)reportArea.append(button(copy('Primeira página','First page'),()=>readReport(),'quiet'))
    if(report.nextOffset!=null)reportArea.append(button(copy('Mais ocorrências','More occurrences'),()=>readReport(report.nextOffset,report.digest),'quiet'))
  }
  list.onchange=()=>guard(()=>readReport())
  const loadHistory=async(offset=0,reading=++historyVersion)=>{
    const result=await requestCurrent(()=>reading===historyVersion && contextCurrent(),'task.prevention-list',{projectId,...(offset && {offset})})
    if(!result)return
    for(const row of result.activities)addOption(row.id)
    paging.replaceChildren()
    if(result.nextOffset!=null)paging.append(button(copy('Mais atividades','More activities'),()=>loadHistory(result.nextOffset),'quiet'))
  }
  append(picker,list,paging,reportArea,confirmation)
  append(panel,el('h3',copy('Prevenção de recorrências','Review prevention')))
  if(task.prevention)panel.append(el('p',copy('Causas recorrentes registradas','Recorded recurring causes')+' · '+task.prevention.recurrenceCount))
  if(task.preventionFollowup)panel.append(button(copy('Abrir atividade de origem','Open source activity'),()=>inspect(task.preventionFollowup.sourceId),'quiet'))
  panel.append(button(copy('Consultar histórico de prevenção','Browse prevention history'),async()=>{
    picker.hidden=false
    const reading=++historyVersion
    await readReport()
    await loadHistory(0,reading)
  },'quiet'),picker)
  body.append(panel)
}
function renderReviewReport(body,task,report){
  const panel=el('section',undefined,'card section');panel.dataset.reviewReport=''
  append(panel,el('h3',report.complete?'Parecer consolidado':'Parecer parcial'),task.handoff?.reviewStatus ? null : el('p',report.verdict),el('p',task.target==='read'?'Quality e Code Review registram dúvidas para o autor sem interromper a análise. Concluir a revisão não aprova o PR.':'Parecer das etapas de revisão. Correções e decisões continuam sujeitas às aprovações da atividade.','muted'))
  const hasResults=report.stages?.some(stage=>stage.result)
  if(hasResults&&report.baseline&&report.baseline!==task.baseline){
    const message=el('p',undefined,'muted')
    message.dataset.historicalReviewHtml=''
    message.redraw=()=>{message.textContent=validationCopy('Exportação em HTML indisponível para este parecer histórico.','HTML export is unavailable for this historical review.')}
    message.redraw();panel.append(message)
  }else if(hasResults){
    const tools=el('div',undefined,'actions')
    const prepare=button('Relatório em HTML',async()=>{
      const file=await api('task.review-html',{id:task.id,includeHtml:true,locale})
      const standalone=URL.createObjectURL(new Blob([file.html],{type:'text/html;charset=utf-8'}))
      // The preview inherits the app CSP. Load its assets from the same origin.
      const preview=file.html.replace(/<style>[\s\S]*?<\/style>/,'<link rel="stylesheet" href="'+location.origin+'/review-report.css">')
        .replace(/<script>[\s\S]*?<\/script>/,'<script src="'+location.origin+'/review-report.js"></script>')
      const url=URL.createObjectURL(new Blob([preview],{type:'text/html;charset=utf-8'}))
      const open=Object.assign(el('a','Abrir HTML'),{href:url,target:'_blank',rel:'noopener noreferrer'})
      const download=Object.assign(el('a','Baixar HTML'),{href:standalone,download:file.filename})
      tools.replaceChildren(open,download)
      dialog.addEventListener('close',()=>{URL.revokeObjectURL(url);URL.revokeObjectURL(standalone)},{once:true})
    },'quiet')
    tools.append(prepare);panel.append(tools)
  }
  for(const stage of report.stages||[]){
    const assessment=stage.result?.reviewAssessment
    if(!assessment)continue
    const section=advanced(panel,'Gates · '+(stageLabels[stage.stage]||stage.stage)),table=el('table'),head=el('tr')
    for(const label of ['Gate','Resultado','Motivo'])head.append(el('th',label));table.append(append(el('thead'),head));const rows=el('tbody');table.append(rows)
    const states={pass:'Atendido',fail:'Reprovado',pending:'Evidência pendente',not_applicable:'Não aplicável'}
    for(const gate of assessment.gates){
      const name=el('td')
      name.dataset.reviewGate=gate.name
      name.redraw=()=>{name.textContent=reviewGateName(gate.name)??gate.name}
      name.redraw()
      rows.append(append(el('tr'),name,el('td',states[gate.status]||gate.status),el('td',gate.reason)))
    }
    section.append(table)
    code(section,'Cobertura e evidências',assessment.coverage);if(assessment.remainingChecks.length)code(section,'Inspeções pendentes',assessment.remainingChecks)
    if(assessment.priorFindings.length)code(section,'Situação dos apontamentos anteriores',assessment.priorFindings)
  }
  for(const [group,title] of Object.entries(report.findingGroups || {historical:'Apontamentos consolidados'})){
    const findings=(report.findings||[]).filter(item=>(item.group||'historical')===group)
    if(findings.length)panel.append(el('h3',title+' · '+findings.length))
    for(const finding of findings){
      const card=el('section',undefined,'card section')
      append(card,el('h4',finding.title),el('p','Identificado em: '+finding.stages.map(stage=>stageLabels[stage]||stage).join(' + ')))
      renderFindingDetails(card,finding)
      for(const item of finding.occurrences||[]){
        const a=item.attribution
        if(a)append(card,el('strong',(report.attributionLabels?.[a.kind]||'Comparação')+' · '+stageLabels[item.stage]),el('p','Base: '+a.baseEvidence),el('p','Head: '+a.headEvidence),el('p',a.explanation))
      }
      findingQuestions(card,task,report,finding)
      code(card,'Evidências e registros das etapas',finding.occurrences);panel.append(card)
    }
  }
  if(report.questions.length){panel.append(el('h4','Perguntas para o autor'));report.questions.forEach(question=>panel.append(el('p',question)))}
  if(report.digest&&(report.questions.length||report.findings?.length))panel.append(button('Registrar resposta do autor',()=>reviewResponseForm(task,report),'quiet'))
  if(report.responses?.length)code(panel,'Respostas registradas',report.responses)
  const share=advanced(panel,'Compartilhar parecer');const text=field(share,'Resultado para compartilhar','reviewReport',report.markdown,'textarea');text.readOnly=true
  share.append(button('Copiar parecer',async()=>{try{await window.navigator.clipboard.writeText(report.markdown);notice('Parecer copiado.')}catch{text.focus();text.select();notice('Use Ctrl+C para copiar o parecer.')}},'quiet'))
  const links=[...new Set([task.reviewProvenance?.pullUrl,...(task.source?.items||[]).map(item=>item.url)].filter(Boolean))].join('\n')
  panel.append(button('Revisar após ajustes',()=>taskForm({profile:'code-review',parentTask:task,title:task.title+' · nova revisão',sourceUrl:links,goal:'Revisar a versão atualizada do PR e verificar os apontamentos anteriores.\n\n'+report.markdown}),'quiet'))
  panel.append(el('p','Na nova revisão, importe os links novamente para conferir os commits atualizados. O parecer anterior permanece preservado.','muted'));body.append(panel)
}
function checkoutLabel(reference) {
  return reference ? (reference.branch || 'HEAD destacado (sem branch)')+' · commit '+reference.commit+(reference.dirty?' · com alterações locais':'') : 'Branch e commit indisponíveis'
}
function taskBranchLabel(task) {
  const branch=task.codeReference?.branch||task.reviewProvenance?.headBranch
  const base=task.reviewProvenance?.baseBranch||task.baseBranch
  return (branch?'Branch: '+branch:'Branch não registrada')+(base?' · base: '+base:'')
}
function taskCodeLabel(task) {
  return task.codeReference ? 'Código na criação: '+checkoutLabel(task.codeReference) : 'Commit na criação: '+(task.baseSha||'não registrado')+' · branch não registrada nesta atividade antiga'
}
function renderUsage(body,usage,task){
  if(!usage)return
  const panel=el('section',undefined,'card section');panel.dataset.usage=''
  if(task?.kind==='pr-fix'){
    const lint=task.lintEvidence?.baseline===task.baseline?task.lintEvidence:null
    const tests=task.testEvidence?.baseline===task.baseline?task.testEvidence:null
    const tier=task.results?.at(-1)?.requestedRuntime
    panel.append(el('p',[
      tier?.provider==='codex'?serviceTierLabel(tier):null,
      copy('Chamadas','Calls')+' '+(usage.stages?.length||0),
      copy('Tempo dos modelos','Model time')+' '+(usage.stages||[]).reduce((sum,row)=>sum+(row.seconds||0),0)+' s',
      lint?copy('Lint nas linhas alteradas','Changed-line diagnostics')+' '+lint.onChangedLines:null,
      copy('Testes isolados','Isolated tests')+' '+(tests?.status || (task.testBeforeReview?copy('pendentes','pending'):copy('sem execução','not run')))
    ].filter(Boolean).join(' · '),'muted'))
  }
  append(panel,el('h3','Consumo por etapa'),el('p','Entrada sem cache, contexto reaproveitado e saída gerada. São tokens processados, não uma estimativa de custo financeiro.','muted'))
  const table=el('table'),head=el('tr');for(const label of ['Etapa','Provedor da etapa','Velocidade do Codex','Entrada sem cache','Cache','Saída','Total bruto','Duração','Motivo da falha ou repetição'])head.append(el('th',label));table.append(append(el('thead'),head))
  const rows=el('tbody'),number=value=>value===null||value===undefined?'Não informado':value.toLocaleString(fmtLocale())
  for(const record of usage.stages){const row=el('tr');for(const value of [stageLabels[record.stage]||record.stage,record.provider||'—',serviceTierLabel(record),number(record.usage?.uncached),number(record.usage?.cached),number(record.usage?.output),number(record.usage?.total),record.seconds == null ? '—' : record.seconds+' s', record.reason || '—'])row.append(el('td',value));rows.append(row)}
  for(const record of usage.stages)if(record.promptCharacters)panel.append(el('p',(stageLabels[record.stage]||record.stage)+': contexto inicial de '+record.promptCharacters.toLocaleString(fmtLocale())+' caracteres (não equivale a tokens).','muted'))
  table.append(rows);const scroll=el('div',undefined,'usage-table');scroll.append(table);panel.append(scroll)
  panel.append(el('p',connectionText('Total bruto','Gross total')+' · '+number(usage.total)+' · '+connectionText('Cache confirmado','Confirmed cache')+' · '+number(usage.cached)+' · '+connectionText('Tokens contabilizados','Counted tokens')+' · '+number(usage.budgetTokens)+(task?.limits?.tokens!==undefined?' / '+tokenLimitLabel(task.limits.tokens):'')))
  if(usage.unattributed||usage.unknownCacheInput)panel.append(el('p','Há consumo histórico sem detalhamento completo. A parcela de cache desconhecida continua contando integralmente no orçamento.','muted'))
  const milestone=task?.limits?.tokens==='unlimited'?0:usage.warningMilestone??Math.floor(usage.budgetTokens/1000000)
  if(milestone>0)panel.append(el('p','Aviso de consumo: '+(milestone*1000000).toLocaleString(fmtLocale())+' tokens atingidos. Próximo aviso em '+((milestone+1)*1000000).toLocaleString(fmtLocale())+'. A execução não é bloqueada por tokens.','callout'))
  body.append(panel)
}
function budgetFields(body,task){
  const unlimited=task.limits.tokens==='unlimited'
  const policy=unlimited?tokenLimitLabel('unlimited'):task.limits.tokenPolicy==='pause_before_call'
    ? connectionText('Pausa antes da próxima chamada ao atingir o limite.','Pauses before the next call at the limit.')
    : connectionText('A cada milhão de tokens há apenas um aviso. Tokens não bloqueiam a execução.','Each million tokens triggers a warning only. Tokens do not block execution.')
  body.append(el('p',connectionText('Uso acumulado','Total usage')+' · '+(task.usage?.total ?? task.tokens).toLocaleString(fmtLocale())+' tokens · '+task.attempts+' '+connectionText('etapas','stages')+' · '+policy,'muted'))
  const change=unlimited?null:select(body,connectionText('Limite de tokens da atividade','Activity token limit'),[
    {id:'keep',label:connectionText('Manter','Keep')+' · '+tokenLimitLabel(task.limits.tokens)},
    {id:'finite',label:connectionText('Aumentar limite','Increase limit')},
    {id:'unlimited',label:tokenLimitLabel('unlimited')}])
  const amount=change?field(body,connectionText('Novo limite de tokens','New token limit'),'increasedTokenLimit',task.limits.tokens,'number'):null
  if(change){
    change.name='budgetTokenMode';amount.min=task.limits.tokens;amount.max=10000000;amount.step=1
    change.onchange=()=>{amount.parentElement.hidden=change.value!=='finite'};change.onchange()
  }
  const basis=select(body,connectionText('Contagem de tokens','Token accounting'),[{id:'total',label:connectionText('Total processado (inclui cache)','Total processed (includes cache)')},{id:'uncached_output',label:connectionText('Entrada sem cache + saída','Uncached input + output')}],task.limits.tokenBasis||'total');basis.name='tokenBasis'
  body.append(el('p','Mudar a contagem não apaga consumo nem estima preço. Apenas cache confirmado pode ser descontado; limites de etapas e tempo continuam valendo.','muted'))
  const fields={}
  for(const [name,label,max] of [...(task.limits.maxCallsPerProvider?[['maxCallsPerProvider',connectionText('Chamadas por provedor','Calls per provider'),50]]:[]),['maxAttempts','Limite total de etapas',50],['minutes','Minutos por etapa',180],...(task.remediationRounds >= task.limits.maxRemediationRounds && task.profile!=='hotfix' ? [['maxRemediationRounds','Rodadas de correção',5]] : [])]){
    const node=field(body,label,name,task.limits[name],'number');node.min=task.limits[name];node.max=max;node.step=1;fields[name]=node
  }
  return ()=>{const limits=Object.fromEntries(Object.entries(fields).map(([key,node])=>[key,Number(node.value)]));for(const [key,node] of Object.entries(fields))if(!Number.isInteger(limits[key])||limits[key]<Number(node.min)||limits[key]>Number(node.max))invalid('Informe um limite inteiro entre '+node.min+' e '+node.max+'.',node);limits.tokenBasis=basis.value;if(change?.value==='unlimited')limits.tokens='unlimited';if(change?.value==='finite'){const tokens=Number(amount.value);if(!Number.isSafeInteger(tokens)||tokens<=task.limits.tokens||tokens>10000000)invalid(connectionText('Informe um limite maior até 10000000.','Enter a higher limit up to 10000000.'),amount);limits.tokens=tokens}if(limits.maxAttempts<=task.attempts)invalid('O limite deve superar as etapas já executadas.',fields.maxAttempts);return limits}
}
async function budgetForm(task){
  const view=await api('task.inspect',{id:task.id});task=view.task
  const body=modal('Limites e avisos · '+task.title),readLimits=budgetFields(body,{...task,usage:view.usage}),note=field(body,'Motivo do ajuste','budgetNote','','textarea')
  body.append(el('p','O ajuste preserva o consumo e o histórico. Não reinicia nem desbloqueia automaticamente outras pendências.','muted'),button('Salvar limites e avisos',async()=>{if(!note.value.trim())invalid('Informe o motivo do ajuste.',note);await api('task.budget',{taskId:task.id,digest:view.budget.digest,limits:readLimits(),note:note.value});await inspect(task.id)}))
}
async function recoveryForm(task){
  const packet=await api('task.recovery-preview',{taskId:task.id})
  const body=modal('Recuperar proposta nesta atividade')
  body.append(el('p','A atividade, a branch e o ambiente serão mantidos. Esta decisão disponibiliza a proposta retida para revisão; não aplica arquivos nem chama o modelo.'))
  code(body,'Plano e aprovação que serão reconfirmados',packet.plan)
  if(packet.runtimeChanged)body.append(el('p','O executor mudou desde esta atividade. A recuperação exige aceitar a versão atual e reconfirmar o mesmo plano; as instruções congeladas e a aprovação anterior ficam preservadas no histórico.','callout'))
  if(packet.runtimeChanged)code(body,'Versões do executor: anterior e atual',{anterior:packet.previousRuntime,atual:packet.currentRuntime})
  const classifications=packet.remainingWork.map((text,index)=>{const node=select(body,text,[{id:'',label:'Classifique esta pendência'},{id:'unfinished',label:'Ainda falta implementar — manter bloqueada'},{id:'host_approval',label:'Aprovação e aplicação pelo fluxo'},{id:'later_stage',label:'Trabalho reservado para uma etapa posterior'},{id:'external_validation',label:'Validação externa / operador / CI'}]);node.name='remaining-'+index;return node})
  for(const proposal of packet.proposals){const section=el('section',undefined,'section');append(section,el('h3',proposal.title),el('p',proposal.reason));for(const change of proposal.changes){const detail=append(el('details'),literal('summary',change.path));section.append(detail);code(detail,validationCopy('Antes','Before'),change.before,literal);code(detail,validationCopy('Proposto','Proposed'),change.after,literal)}body.append(section)}
  const readLimits=budgetFields(body,{...task,...packet.budget})
  const complete=field(body,'Confirmo que a implementação desta etapa está completa nas propostas exibidas e reconfirmo o plano','confirmComplete','','checkbox')
  const runtime=packet.runtimeChanged?field(body,'Aceito usar a versão atual do executor para as próximas etapas','acceptRuntime','','checkbox'):null
  const note=field(body,'Justificativa da recuperação','recoveryNote','','textarea')
  body.append(button('Disponibilizar proposta para aprovação',async()=>{
    if(!complete.checked)invalid('Confirme a completude da etapa e o plano.',complete)
    if(runtime&&!runtime.checked)invalid('Confirme a versão do executor exibida.',runtime)
    for(const node of classifications)if(!node.value||node.value==='unfinished')invalid('Trabalho ainda incompleto deve permanecer bloqueado. Classifique apenas pendências externas a esta etapa.',node)
    if(!note.value.trim())invalid('Registre a justificativa da recuperação.',note)
    await api('task.recover-delivery',{taskId:task.id,digest:packet.digest,confirmComplete:true,acceptRuntime:runtime?.checked||false,classifications:classifications.map(node=>node.value),limits:readLimits(),note:note.value});await inspect(task.id)
  }))
}
async function omitDocumentationForm(task,parent){
  const preview=await api('task.documentation-omit-preview',{taskId:task.id})
  const body=parent||modal('Continuar sem esta documentação');if(parent)parent.replaceChildren(el('h3','Continuar sem esta documentação'))
  append(body,el('p','A proposta permanece rejeitada e esses arquivos não serão alterados. A decisão será registrada para as próximas revisões, mantendo a mesma atividade e o plano original no histórico.'))
  for(const proposal of preview.proposals)append(body,el('p',proposal.paths.join(', '),'path'),el('p','Rejeição registrada: '+proposal.rejection.note))
  if(preview.previousRuntime?.digest!==preview.currentRuntime.digest)body.append(el('p','A retomada usará o executor atualizado, preservando as aprovações anteriores.','muted'))
  const note=field(body,'Motivo para continuar sem esta documentação','omissionNote',preview.proposals.map(proposal=>proposal.rejection.note).join('\n'),'textarea')
  body.append(button('Confirmar dispensa e continuar',async()=>{if(!note.value.trim())invalid('Registre o motivo da dispensa.',note);await api('task.omit-documentation',{taskId:task.id,digest:preview.digest,acceptRuntime:true,note:note.value});await inspect(task.id)}))
}
function nextActionText(task){
  if(['closed','archived'].includes(task.organization?.state))return 'Atividade encerrada · consulte o histórico'
  if(task.status==='revision_required'&&task.stage==='documentation')return 'Decida sobre a documentação para continuar'
  return {awaiting_split_decision:'Confira a divisão sugerida e decida',awaiting_parts:'Continue pelas partes abaixo',draft:'Tudo pronto para começar',running:'Trabalho em andamento · nenhuma ação necessária',queued:'Na fila · a execução continuará automaticamente',awaiting_answers:'Responda para continuar',awaiting_plan_approval:'Confira o plano e autorize a execução',awaiting_changes_approval:'Confira as alterações e decida',awaiting_findings_decision:'Decida como tratar os apontamentos',awaiting_artifacts:'Importe o arquivo gerado para continuar',awaiting_artifact_approval:'Confira e aprove a importação',revision_required:'Resolva a pendência para continuar',failed:'A execução falhou · confira o motivo e tente novamente',blocked:'Resolva o bloqueio para retomar',interrupted:'Retome de onde a atividade parou',recovery_required:'Confira os arquivos e recupere a aplicação',ready_for_manual_review:'Entrega pronta para sua revisão',completed:'Atividade concluída',incomplete:'Confira o que faltou na inspeção'}[task.status]||labels[task.status]||task.status
}
const genericPlannerAnswerPattern = /^(continue|continuar|ok|okay)[\s.!?,…]*$/i
function isGenericPlannerAnswer(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return lines.length > 0 && lines.every(line => genericPlannerAnswerPattern.test(line))
}
function renderAnswerForm(parent,task){
  const fields=(task.questions||[]).map((question,index) => {
    const input = field(parent, tr('Pergunta') + ' ' + (index + 1) + ': ' + question, 'answer-' + index, '', 'textarea')
    const checkpoint = task.questionCheckpoints?.find(entry => entry.text === question && entry.baseline === task.baseline && entry.status === 'open')
    if (task.target === 'workspace' && checkpoint) parent.append(button('Responder e revisar plano', async () => {
      if (!input.value.trim()) invalid('Descreva a decisão de escopo.', input)
      await api('task.revise-plan', {taskId:task.id, digest:task.plan?.digest, questionId:checkpoint.id, note:input.value, continue:true})
      await inspect(task.id)
    }, 'quiet'))
    const report = task.results?.at(-1)
    if (checkpoint && ['quality','review'].includes(task.stage) && report?.baseline === task.baseline &&
        report.stage === task.stage && report.result.questions.includes(question)) {
      const findings = report.result.findings.filter(item => item.id && item.rootCauseKey)
      if (findings.length) {
        const finding = select(parent,'Apontamento relacionado',[{id:'',label:'Selecione para registrar uma decisão de entrega'},...findings.map(item=>({id:item.id,label:item.title}))])
        const effect = select(parent,'Efeito na entrega',[{id:'',label:'Selecione o efeito'},{id:'future_debt',label:'Débito futuro, sem bloquear merge'},{id:'before_merge',label:'Tratar separadamente antes do merge'}])
        return {question,input,checkpoint,finding,effect}
      }
    }
    return {question,input,checkpoint}
  })
  parent.append(button('Responder e continuar',async()=>{
    for(const item of fields){
      if(!item.input.value.trim())invalid('Responda esta pergunta para continuar.',item.input)
      if(task.stage==='plan'&&isGenericPlannerAnswer(item.input.value))invalid('Respostas genéricas como ok ou continuar não resolvem perguntas do planejador. Informe uma decisão ou resposta concreta.',item.input)
    }
    if(!fields.length)invalid('Atualize a atividade para conferir as perguntas pendentes.')
    if (fields.some(item=>item.finding?.value || item.effect?.value)) {
      for (const item of fields) {
        if (Boolean(item.finding?.value) !== Boolean(item.effect?.value)) invalid('Selecione o apontamento e o efeito na entrega.',item.input)
        if (!item.checkpoint) invalid('Atualize a atividade para conferir as decisões.',item.input)
      }
      for (const item of fields) {
        await api('question.resolve',{taskId:task.id,questionId:item.checkpoint.id,kind:'operator_decision',note:item.input.value.trim(),continue:true,
          ...(item.finding?.value && {findingDecision:{findingId:item.finding.value,effect:item.effect.value}})})
      }
      return inspect(task.id)
    }
    await api('task.answer',{id:task.id,text:fields.map(item=>item.question+'\n'+item.input.value.trim()).join('\n\n')});await inspect(task.id)
  }))
}
function renderProjection(parent,task,projection,checkboxes=[]){
  if(!projection?.rows)return
  const panel=el('section',undefined,'callout')
  panel.dataset.stageProjection=''
  parent.append(panel)
  const copy=validationCopy
  const update=()=>{
    panel.replaceChildren()
    const selected=new Set(checkboxes.filter(input=>input.checked).map(input=>input.value))
    const available=new Set(checkboxes.map(input=>input.value))
    const includesStage=stage=>!available.has(stage)||selected.has(stage)
    const rows=projection.rows.filter(row=>includesStage(row.stage) &&
      (!['documentation','openapi'].includes(row.stage) || includesStage('documentation-check')))
    const limits=task.limits||{}
    const calls=new Map()
    let low=0,high=0,unknown=0
    for(const row of rows){
      const count=calls.get(row.provider)||[0,0]
      if(!row.conditional)count[0]++
      count[1]++
      calls.set(row.provider,count)
      if(!row.sample)unknown++
      else {if(!row.conditional)low+=row.sample.low;high+=row.sample.high}
    }
    // The server also accounts for provider changes after documentation
    // resequencing. Keep the local calculation for unsaved stage exclusions.
    if(rows.length===projection.rows.length && projection.calls && projection.minimumCalls){
      calls.clear()
      for(const [provider,max] of Object.entries(projection.calls))calls.set(provider,[projection.minimumCalls[provider]||0,max])
      if(projection.tokens){
        low=projection.tokens.low
        high=projection.tokens.observedHigh
        unknown=projection.tokens.unknownStages
      }
    }
    const range=(a,b)=>a===b?String(a):a+'–'+b
    const minimum=(task.attempts||0)+rows.filter(row=>!row.conditional).length
    const maximum=(task.attempts||0)+rows.length
    const risks=[]
    if(maximum>limits.maxAttempts)risks.push(copy('tentativas','attempts'))
    if(projection.rounds>limits.maxRemediationRounds)risks.push(copy('rodadas','rounds'))
    if(limits.tokens!=='unlimited'&&projection.countedTokens+high>limits.tokens)risks.push('tokens')
    const providers=[...calls].map(([provider,[min,max]])=>{
      const used=projection.used?.[provider]||0
      const cap=limits.maxCallsPerProvider
      if(cap&&used+max>cap)risks.push(provider)
      return provider+' '+range(min,max)+(cap?' ('+used+'/'+cap+' '+copy('usadas','used')+')':'')
    })
    append(panel,el('strong',copy('Previsão até a revisão humana','Projection to human review')),
      el('p',copy('Etapas restantes','Remaining stages')+' · '+(rows.map(row=>tr(stageLabel(row.stage,task))+(row.conditional?' *':'')).join(' → ')||'—')),
      el('p',copy('Chamadas previstas','Projected calls')+' · '+(providers.join(' · ')||'0')),
      el('p',copy('Tentativas acumuladas','Cumulative attempts')+' '+range(minimum,maximum)+' / '+(limits.maxAttempts??'—')+' · '+copy('Rodadas','Rounds')+' '+projection.rounds+' / '+(limits.maxRemediationRounds??'—')),
      el('p',copy('Tokens contabilizados','Counted tokens')+' '+projection.countedTokens+' / '+tokenLimitLabel(limits.tokens)+' · '+copy('Adicionais','Additional')+' '+(unknown?copy('desconhecidos','unknown')+' ('+unknown+' '+copy('etapas sem amostra','stages without samples')+')':range(low,high))))
    const sampled=rows.filter(row=>row.sample)
    panel.append(el('p',copy('Etapas com amostras comparáveis','Stages with comparable samples')+' '+sampled.length+'/'+rows.length+
      ' · '+copy('Amostras por etapa','Samples per stage')+' '+rows.map(row=>row.sample?.count??0).join(' / ')+
      (projection.tokens?.uncertain?' · '+copy('Estimativa incerta','Uncertain estimate'):''),'muted'))
    if(risks.length)panel.append(el('p',copy('Risco de limite insuficiente','Risk of insufficient limits')+' · '+risks.join(', '),'stop-reason'))
    panel.append(el('small',copy('* Etapas condicionais. Uma chamada por etapa. O histórico pode ser insuficiente. Novas correções, tentativas e mudanças de rota podem aumentar o consumo.','* Conditional stages. One call per stage. Historical data may be insufficient. Further corrections, retries and route changes can increase usage.')))
  }
  for(const input of checkboxes)input.addEventListener('change',update)
  update()
}

function renderFeedbackBehavior(parent,plan){
  if(!plan?.feedback)return
  const labels={coverage:connectionText('Cobertura','Coverage'),behavior:connectionText('Comportamento','Behavior'),mixed:connectionText('Misto','Mixed'),ambiguous:connectionText('Ambíguo','Ambiguous')}
  parent.append(el('h4',connectionText('Comportamento da discussão','Discussion behavior')))
  for(const item of plan.feedback.assessments){
    parent.append(literal('strong',item.kind+' #'+item.id+' · '+labels[item.intent]+' · '+item.applicability))
    parent.append(literal('p',connectionText('Observado','Observed')+' — '+item.observed))
    parent.append(literal('p',connectionText('Pretendido','Intended')+' — '+item.intended))
    if(item.coverage)parent.append(literal('p',connectionText('Cobertura','Coverage')+' — '+item.coverage))
    parent.append(literal('p',item.explanation))
    parent.append(literal('p',connectionText('Referências','References')+' — '+item.support.join(', ')))
    if(item.contrary.length)parent.append(literal('p',connectionText('Evidência contrária','Contrary evidence')+' — '+item.contrary.join(', ')))
    if(item.impact==='change')parent.append(el('strong',connectionText('Altera o contrato público','Changes the public contract')))
  }
  if(plan.feedback.evidence.truncated)parent.append(el('p',connectionText('A pesquisa de referências atingiu o limite. Confira as limitações registradas.','Reference search reached its limit. Check the recorded limitations.')))
  parent.append(el('p',connectionText('Cada proposta desta discussão exige conferência humana do comportamento, inclusive correções de lint.','Each proposal for this discussion requires human behavior confirmation, including lint fixes.'),'callout'))
}
function renderPlanDecision(parent,task,projection,operatorDigest,runnerChange){
  const plan=task.plan
  if(plan.summary)parent.append(el('p',plan.summary,'message'))
  for(const [key,title] of [['acceptanceCriteria','O que será entregue'],['risks','Riscos'],['exclusions','Fora do escopo']]){
    if(!plan.details?.[key]?.length)continue
    const list=el('ul');for(const item of plan.details[key])list.append(el('li',item));append(parent,el('h4',title),list)
  }
  const paths=el('ul');for(const path of plan.paths||[])paths.append(literal('li',path));append(parent,el('h4','Arquivos autorizados'),paths)
  const previous=task.planRevisions?.at(-1)?.plan
  if(previous) {
    const ownership=(p,stage)=>stage==='implementation'?p.paths.filter(path=>!['openApi','other'].some(k=>p.documentation?.[k]?.paths.includes(path))):p.documentation?.[stage]?.paths||[]
    for(const [stage,label] of [['implementation','Implementação'],['openApi','OpenAPI'],['other','Documentação']]){
      const before=ownership(previous,stage),after=ownership(plan,stage)
      code(parent,label+' · revisão do escopo',{mantidos:before.filter(path=>after.includes(path)),adicionados:after.filter(path=>!before.includes(path)),removidos:before.filter(path=>!after.includes(path))})
    }
  }
  // The exact approved payload remains visible before a digest-bound decision.
  code(parent,'Conferir plano completo',plan)
  renderFeedbackBehavior(parent,plan)
  const displayedDigest=plan.digest
  let contractCheck,contractReason
  if(plan.feedback?.assessments.some(item=>item.impact==='change')){
    contractCheck=el('input');contractCheck.type='checkbox';contractCheck.name='confirmPublicContract';contractCheck.checked=false
    parent.append(append(el('label'),contractCheck,el('span',connectionText('Autorizo a mudança de contrato público descrita neste plano.','I authorize the public contract change described in this plan.'))))
    contractReason=field(parent,connectionText('Motivo da decisão contratual','Contract decision reason'),'contractDecisionReason','','textarea')
  }
  let runnerCheck
  if(runnerChange){
    code(parent,connectionText('Mudança de executor','Runner change'),runnerChange)
    runnerCheck=el('input');runnerCheck.type='checkbox';runnerCheck.name='confirmRunner';runnerCheck.checked=false
    parent.append(append(el('label'),runnerCheck,el('span',connectionText(
      'Autorizo este executor para a primeira aprovação do plano exibido. Manter modelo, limites, etapas e as duas revisões.',
      'I authorize this runner for the first approval of the displayed plan. Keep the model, limits, stages and both reviews.'))))
  }
  const route=!runnerChange && task.recommendedStageRoute
  let stageCheckboxes=[],lintCheck=null,testCheck=null
  if(route?.details?.length){
    const box=el('fieldset',undefined,'stage-route-picker')
    const legend=el('legend','Etapas propostas após a implementação')
    box.append(legend,el('p',(locale==='en'?route.labelEn:route.label)+' · '+(route.skippedStages?.length?(locale==='en'?'Lean route pre-selected — adjust if needed.':'Fluxo enxuto pré-selecionado — ajuste se quiser.'):(locale==='en'?'Full pipeline recommended for this change.':'Pipeline completo recomendado para esta alteração.')),'muted'))
    for(const item of route.details){
      const input=el('input');input.type='checkbox';input.name='approvedStage';input.value=item.stage;input.checked=Boolean(item.recommended)
      if(plan.feedback && ['quality','review'].includes(item.stage)){input.checked=true;input.disabled=true}
      const labelNode=el('label')
      append(labelNode,input,el('strong',stageLabel(item.stage,task)),el('small',' — '+(locale==='en'?item.reasonEn:item.reason),'muted'))
      box.append(labelNode)
      stageCheckboxes.push(input)
    }
    lintCheck=el('input');lintCheck.type='checkbox';lintCheck.name='approvedLintBeforeReview';lintCheck.checked=Boolean(route.lintBeforeReview)
    box.append(append(el('label'),lintCheck,el('span','ESLint antes da revisão (determinístico, sem tokens)')))
    if(task.project?.testRecipes?.isolated){
      testCheck=el('input');testCheck.type='checkbox';testCheck.name='approvedTestBeforeReview';testCheck.checked=Boolean(route.testBeforeReview)
      box.append(append(el('label'),testCheck,el('span','Testes unitários isolados antes da revisão (bwrap, 0 tokens se passar)')))
    }
    parent.append(box)
  }
  const revised=task.planRevisions?.some(revision=>revision.plan?.approval)
  const mode=revised
    ? task.autoConduct && task.delegateProposals ? 'automatic' : task.assistedConduct && task.delegateProposals ? 'assisted' : 'manual'
    : task.requestedConduct
  const modeLabel=mode==='automatic' ? connectionText('Automática','Automatic')
    : mode==='assisted' ? connectionText('Assistida','Assisted') : connectionText('Manual','Manual')
  if(plan.feedback){
    if(revised || mode && mode!=='manual'){
      parent.append(el('p',[
        connectionText('Preferência de condução','Conduct preference')+' · '+modeLabel,
        mode==='automatic' && plan.feedback.allowDelegation && !contractCheck
          ? connectionText('Delegar apenas propostas verificadas que preservem o comportamento aprovado, inclusive lint.','Delegate only verified proposals preserving approved behavior, including lint.')
          : connectionText('A aprovação mantém a preferência. Nesta discussão, você precisa confirmar cada proposta antes da aplicação, inclusive as correções do ESLint.','Approval keeps the preference. In this discussion, you must confirm each proposal before application, including ESLint fixes.'),
      ].join(' — '),'callout'))
    }
  }else if(revised){
    const enabled=value=>value?connectionText('sim','yes'):connectionText('não','no')
    parent.append(el('p',[
      connectionText('Condução vigente','Current conduct')+' · '+modeLabel,
      connectionText('Propostas delegadas','Delegated proposals')+' · '+enabled(task.delegateProposals),
      connectionText('Correções automáticas do ESLint','Automatic ESLint fixes')+' · '+enabled(task.delegateLintFixes),
      connectionText('A aprovação mantém estas permissões até a revisão humana.','Approval preserves these permissions through human review.'),
    ].join(' — '),'callout'))
  }else if(task.requestedConduct && task.requestedConduct!=='manual'){
    parent.append(el('p',task.requestedConduct==='automatic'
      ? connectionText('A aprovação permite aplicar propostas, lint e correções obrigatórias no plano até a revisão humana.','Approval allows proposals, lint and mandatory fixes in the plan through human review.')
      : connectionText('A aprovação permite aplicar propostas e lint no plano. Você decide os achados.','Approval allows in-plan proposals and lint. You decide findings.'),'callout'))
  }
  const guideChecks=[]
  if(!runnerChange && !revised && (mode==='automatic' || !mode && task.autoConduct) && plan.guideOffer?.files?.length){
    const box=el('fieldset')
    box.append(el('legend',connectionText('Ampliação documental opcional','Optional documentation extension')),
      el('p',connectionText('Autorize uma única ampliação para os guias marcados. Mantenha todos desmarcados para decidir depois.','Allow one extension for the checked guides. Leave all unchecked to decide later.')),
      literal('p','documentation · '+plan.guideOffer.provider))
    for(const file of plan.guideOffer.files){
      const input=el('input');input.type='checkbox';input.name='approvedGuide';input.value=file.path;input.checked=false
      guideChecks.push(input)
      box.append(append(el('label'),input,literal('span',file.path+' · '+file.sha256)))
    }
    parent.append(box)
  }
  renderProjection(parent,task,projection,stageCheckboxes)
  const note=field(parent,'Observação da aprovação','planApprovalNote','Aprovo o plano exibido.','textarea')
  parent.append(button('Aprovar este plano',async()=>{
    if(!note.value.trim())invalid('Registre sua decisão.',note)
    let stagePayload={}
    if(stageCheckboxes.length){
      const selectedStages=stageCheckboxes.filter(node=>node.checked).map(node=>node.value)
      if(!selectedStages.length)invalid('Selecione ao menos uma etapa de verificação após a implementação.',stageCheckboxes[0])
      stagePayload={selectedStages,lintBeforeReview:Boolean(lintCheck?.checked),...(testCheck?{testBeforeReview:Boolean(testCheck.checked)}:{})}
    }
    const input={id:task.id,digest:plan.digest,note:note.value,...(!revised && task.requestedConduct && {conduct:task.requestedConduct}),...stagePayload}
    const guides=guideChecks.filter(node=>node.checked).map(node=>node.value)
    if(guides.length){
      if(stagePayload.selectedStages && !['documentation-check','review'].every(stage=>stagePayload.selectedStages.includes(stage)))invalid(connectionText('Mantenha a análise documental e a revisão para autorizar guias.','Keep documentation assessment and review enabled to authorize guides.'),guideChecks[0])
      input.guideSelection={digest:displayedDigest,paths:guides}
    }
    if(contractCheck){
      if(!contractCheck.checked)invalid(connectionText('Confirme a mudança de contrato público.','Confirm the public contract change.'),contractCheck)
      if(!contractReason.value.trim())invalid(connectionText('Registre o motivo da decisão contratual.','Record the contract decision reason.'),contractReason)
      input.contractDecision={confirmed:true,digest:displayedDigest,reason:contractReason.value.trim()}
    }
    if(runnerChange){
      if(!runnerCheck.checked)invalid(connectionText('Confirme o executor exibido.','Confirm the displayed runner.'),runnerCheck)
      input.runnerChange=runnerChange
    }
    if(runnerChange || plan.feedback || input.guideSelection || (revised && operatorDigest)){
      const current=await api('task.inspect',{id:task.id})
      if((runnerChange && (current.runnerChange?.to!==runnerChange.to || current.runnerChange?.from!==runnerChange.from)) ||
        (operatorDigest && current.operatorDigest!==operatorDigest) || current.instructions?.changed || ((plan.feedback || input.guideSelection) && (current.task?.plan?.digest!==displayedDigest || current.task.status!=='awaiting_plan_approval'))){
        invalid(connectionText('A atividade ou as instruções mudaram. Reabra o plano antes de aprovar.','The activity or instructions changed. Reopen the plan before approving.'))
      }
    }
    await api('task.approve-plan',input)
    await inspect(task.id)
  }))
}
async function retryDocumentationForm(parent,task){
  const preview=await api('task.documentation-retry-preview',{taskId:task.id})
  const panel=el('section');parent.append(panel)
  append(panel,el('p',preview.reuseAssessment?'A conferência documental já foi concluída. Retomar a próxima etapa com essa evidência e o executor atual.':'Repetir apenas a análise documental, na mesma atividade, usando o executor atual. O plano e as alterações aprovadas serão preservados.'))
  const note=field(panel,'Orientação para a retomada','retryNote','Repetir a análise documental preservando o escopo aprovado.','textarea')
  panel.append(button('Confirmar e retomar análise documental',async()=>{if(!note.value.trim())invalid('Informe o motivo da retomada.',note);await api('task.retry-documentation',{taskId:task.id,digest:preview.digest,acceptRuntime:true,note:note.value});await inspect(task.id)}))
}
function renderScopeHold(body,task,usage){
  if(task.status!=='revision_required')return
  const record=task.results.at(-1),result=record?.result,delivery=result?.deliveryDetails
  const panel=el('section',undefined,'callout');panel.dataset.scopeHold=''
  if(task.stage==='documentation'){append(panel,el('h3','Documentação rejeitada'),el('p','Você rejeitou a proposta. Se ela não é necessária, confirme a dispensa para seguir às revisões na mesma atividade.'),button('Continuar sem esta documentação',()=>omitDocumentationForm(task,panel)));body.append(panel);return}
  append(panel,el('h3','Por que esta atividade parou'),el('p',task.error||'A etapa precisa de revisão antes de continuar.'))
  if(task.stage==='documentation-check' && task.error?.startsWith('Documentation scope expanded')) {
    panel.append(button(connectionText('Conferir acréscimo ao plano','Review plan extension'),async()=>{
      const preview=await api('task.scope-preview',{taskId:task.id})
      code(panel,connectionText('Plano vigente','Current plan'),preview.currentPlan || task.plan)
      code(panel,connectionText('Arquivos mantidos, adicionados e removidos por etapa','Retained, added and removed files by stage'),preview.scope)
      code(panel,connectionText('Alvos e evidências da ampliação','Extension targets and evidence'),preview.impact)
      code(panel,connectionText('Plano proposto','Proposed plan'),preview.plan)
      code(panel,connectionText('Versão do workspace','Workspace baseline'),preview.baseline)
      panel.append(el('p',connectionText('A análise documental será reaproveitada. Próximas verificações','The documentation assessment will be reused. Next checks')+' · '+preview.checks.stagesAfterDocumentation.map(stage=>stageLabels[stage]||stage).join(', ')))
      code(panel,connectionText('Versão a aprovar','Digest to approve'),preview.digest)
      const note=field(panel,connectionText('Motivo da ampliação','Reason for the extension'),'scopeApprovalNote','','textarea')
      panel.append(button(connectionText('Aprovar acréscimo e retomar documentação','Approve extension and resume documentation'),async()=>{
        if(!note.value.trim())invalid(connectionText('Registre o motivo da ampliação.','Record the reason for the extension.'),note)
        await api('task.scope-amend',{taskId:task.id,digest:preview.digest,note:note.value.trim()})
        await inspect(task.id)
      }))
    }))
  }
  const evidence=advanced(panel,'Conferir o resultado e as propostas retidas')
  if(record)evidence.append(el('p','Etapa: '+(stageLabels[record.stage]||record.stage)))
  if(result?.summary)append(evidence,el('h4','O que a etapa informou'),el('p',result.summary,'message'))
  for(const [title,items] of [['Itens preparados',delivery?.completedItems],['Desvios informados',delivery?.deviations],['Pendências informadas pelo modelo',delivery?.remainingWork],['Inspeção ainda pendente',result?.reviewAssessment?.remainingChecks]]){
    if(!items?.length)continue
    const list=el('ul');for(const item of items)list.append(el('li',typeof item==='string'?item:JSON.stringify(item)));append(evidence,el('h4',title),list)
  }
  const retained=delivery?.remainingWork?.length&&task.error==='A etapa informou trabalho pendente. Confira os desvios e crie uma continuação.'?result.proposals||[]:[]
  if(retained.length){
    evidence.append(el('h4','Propostas retidas nesta etapa'),el('p','O conteúdo abaixo é a proposta retornada pelo modelo. Esta etapa parou antes de disponibilizá-la para aprovação; esse conteúdo não foi aplicado pelo fluxo.','message'))
    for(const proposal of retained){
      const section=el('section');append(section,el('strong',proposal.title),el('p',proposal.reason))
      for(const change of proposal.changes||[])code(section,change.path+validationCopy(' · conteúdo proposto',' · proposed content'),change.edits||(change.content===null?validationCopy('Exclusão proposta','Proposed deletion'):change.content),literal)
      evidence.append(section)
    }
  }
  const exhausted=task.limits&&task.attempts>=task.limits.maxAttempts
  if(exhausted)panel.append(el('p','Limite de etapas esgotado: '+task.attempts+' / '+task.limits.maxAttempts+' etapas. Revisar o plano não renova esse orçamento.','message'))
  append(panel,el('h4','Como continuar'),el('p',retained.length?'Se a implementação está completa e as pendências pertencem à aprovação, às próximas etapas ou à validação externa, recupere a proposta na mesma atividade. Confira o conteúdo e ajuste o orçamento; a aplicação dos arquivos terá aprovação separada.':'Se ainda falta implementação ou o escopo mudou, revise o plano ou prepare uma continuação.'))
  if(task.pendingOutput && task.error==='Restam arquivos da proposta para transmitir.') {
    code(panel,'Arquivos pendentes',task.pendingOutput.missing)
    panel.append(button('Retomar arquivos pendentes',async()=>{await api('task.resume-output',{id:task.id,digest:task.plan.digest});await inspect(task.id)}))
  }
  if(task.stage==='execute' && task.plan?.approval && task.error==='A code proposal was rejected. Create a continuation with revised scope.') {
    panel.append(button('Reutilizar plano para nova execução',async()=>{
      const child=await api('task.retry-rejected',{id:task.id,digest:task.plan.digest})
      await inspect(child.id)
    }))
  }
  if(retained.length)evidence.before(button('Recuperar nesta atividade',()=>recoveryForm(task)))
  advanced(panel,'Alterar o escopo ou iniciar trabalho separado').append(button('Preparar continuação',()=>taskForm({title:task.title+' · continuação',profile:task.profile,workspaceId:task.workspaceId,parentTask:task,goal:task.goal+'\n\nContinuar a atividade '+task.id+'. Revisar o resultado anterior e concluir somente o escopo aprovado.\nPendências relatadas: '+(delivery?.remainingWork||[]).join('; ')}),'quiet'))
  body.append(panel)
}
function renderCodeReference(body,task,currentCheckout){
  const panel=el('section',undefined,'card section');panel.dataset.codeReference=''
  append(panel,el('h3','Código e branch da atividade'),el('p',taskCodeLabel(task),'path'),el('p','Ambiente: '+task.cwd,'path'))
  if(task.reviewProvenance)panel.append(el('p','Branch de origem: '+task.reviewProvenance.headBranch+' · base de comparação: '+task.reviewProvenance.baseBranch,'path'))
  else if(task.baseBranch)panel.append(el('p','Referência de comparação: '+task.baseBranch,'muted'))
  if(task.implementationBase){
    const details=advanced(panel,'Decisão de base registrada');showImplementationBase(details,task.implementationBase)
    details.append(el('p',task.implementationBase.actor+' · '+task.implementationBase.at,'path'))
  }
  if(task.status==='draft'&&task.target==='workspace'){
    const delegation=el('section');delegationSummary(delegation,{autoConduct:task.autoConduct,proposals:task.delegateProposals,lintFixes:task.lintBeforeReview&&task.delegateLintFixes});panel.append(delegation)
  }
  if(currentCheckout)panel.append(el('p','Checkout atual do ambiente: '+checkoutLabel(currentCheckout),'path'))
  if(currentCheckout&&task.baseSha&&currentCheckout.commit!==task.baseSha)panel.append(el('p','O commit atual difere do registrado na criação. O histórico da atividade foi preservado.','callout'))
  if(data.profiles.find(item=>item.id===task.profile)?.target!=='instructions'){
    panel.append(button('Nova atividade em outra branch',()=>taskForm({title:task.title,goal:task.goal,profile:task.profile,parentTask:task,chooseBranch:true}),'quiet'),el('p','Escolha e confira a nova branch antes de criar. Esta atividade e suas aprovações serão preservadas. Anexe novamente as imagens necessárias.','muted'))
  }
  body.append(panel)
}
async function inspect(key,{background=false}={}){const generation=++modalGeneration;currentTask=key;let result;try{result=await api('task.inspect',{id:key})}catch(error){if(generation===modalGeneration&&!(error instanceof ObsoleteResponse))showError(error);return}if(generation!==modalGeneration||(background&&(dialog.dataset.dirty||pendingActions)))return;const task=result.task;const body=modal(task.title,literal);if(task.checkoutUnavailable)body.append(el('p',validationCopy('Ambiente indisponível. O histórico da atividade foi preservado.','Workspace unavailable. Activity history was preserved.'),'callout'));const next=append(el('section',undefined,'next-action'),el('h3',nextActionText(task)));next.dataset.nextAction='';const context=advanced(body,'Código, branch e contexto');const history=advanced(body,'Histórico das etapas e decisões');const options=advanced(body,'Mais opções');const technical=advanced(body,'Consumo e detalhes técnicos');body.querySelector('h2').after(next);next.append(el('p',(stageLabels[task.stage]||task.stage)+' · '+taskBranchLabel(task),'muted'));const latest=el(['awaiting_answers','awaiting_plan_approval','awaiting_changes_approval','revision_required'].includes(task.status)?'details':'section',undefined,'latest-result');if(latest.tagName==='DETAILS')latest.append(el('summary','Resultado da última etapa'));next.after(latest);options.append(button('Organizar atividade',()=>organizationForm(task),'quiet'));if(task.organization?.state&&task.organization.state!=='active')body.append(el('p',task.organization.state==='archived'?'Atividade arquivada. Reabra para alterar sua execução.':task.organization.deliveryId?'Atividade encerrada após os commits.':'Atividade encerrada manualmente. O resultado técnico abaixo permanece preservado.','callout'));if(result.reviewReport)renderReviewReport(latest,task,result.reviewReport);if(task.workspaceId&&!['feature-decompose','feature-split-prs'].includes(task.profile)){append(options,button('Avaliar divisão da feature',()=>taskForm({profile:'feature-decompose',workspaceId:task.workspaceId,parentTask:task,goal:task.goal}),'quiet'),button('Avaliar divisão em PRs',()=>taskForm({profile:'feature-split-prs',workspaceId:task.workspaceId,parentTask:task,goal:'Avalie a divisão do diff desta atividade em PRs menores. '+task.goal}),'quiet'))}if(task.featureAnalysis)renderFeatureAnalysis(task.status==='awaiting_split_decision'?next:latest,task.featureAnalysis,result.analysisFreshness);renderSplitActions(next,task,result);dialog.dataset.taskId=key;dialog.dataset.taskStatus=task.status;dialog.dataset.taskStage=task.stage;dialog.dataset.taskOrganization=task.organization?.state??'active';dialog.dataset.taskCounters=JSON.stringify([task.attempts,task.tokens]);if(!['closed','archived'].includes(task.organization?.state))renderOutsideDelivery(next,result.outsideDelivery);data.tasks=data.tasks.map(item=>item.id===key?{...task,outsideDelivery:result.outsideDelivery}:item);updateActivityCards();append(context,badge(task.status),el('p',task.goal,'message'));const guidance=artifactGuidance(task.status);if(guidance)append(next,el('p',guidance,'callout'));renderScopeHold(next,task,result.usage);if(task.documentationDecisions?.length)code(history,'Documentação dispensada pelo operador',task.documentationDecisions);const hookRuns=(result.events||[]).filter(event=>event.type==='project_change_hook'||event.type==='model'&&event.data.type==='project_hooks');if(hookRuns.length)code(history,'Hooks do agente por execução',hookRuns.map(event=>({at:event.at,...event.data})));if(task.patternReview)code(history,'Verificação de padrões do projeto',task.patternReview);if(task.lintEvidence)code(history,'ESLint antes da revisão',task.lintEvidence);if(task.testEvidence)code(history,'Testes unitários antes da revisão',task.testEvidence);renderUsage(technical,result.usage,task);if(result.budget&&!['running','queued','completed','ready_for_manual_review'].includes(task.status))(task.attempts>=task.limits?.maxAttempts?next:options).append(button('Ajustar limites e avisos',()=>budgetForm(task),'quiet'));history.append(stageCards(task));renderCodeReference(context,task,result.currentCheckout);if(task.images?.length){context.append(el('p','Imagens anexadas: '+task.images.map((image,index)=>image.name||'Imagem '+(index+1)).join(', '),'muted'));const geminiOmitted=(result.events||[]).some(event=>event.type==='model'&&event.data?.type==='images_omitted')||task.project?.providerPolicy?.provider==='gemini'||Object.values(task.project?.providerPolicy?.stages||{}).includes('gemini');if(geminiOmitted)append(next,el('p','Aviso do Gemini (agy): esta integração aceita somente texto. As imagens anexadas não foram enviadas ao modelo e a conferência visual permanece pendente.','callout'))}append(context,el('small','INSTRUÇÕES'),el('p',result.instructions.source,'path'),el('p',result.instructions.changed?'A fonte mudou. Esta tarefa mantém a versão capturada; crie uma continuação para adotar a atualização.':'Versão das instruções preservada.','muted'));if(result.instructions.revision)context.append(el('p','Commit das instruções: '+result.instructions.revision,'path'));const environment=data.workspaces.find(item=>item.id===task.workspaceId);if(environment?.origin)context.append(el('p',environment.origin==='created'?'Worktree criada pela Atividade.':'Worktree existente registrada na Atividade.','muted'));if(environment?.hooksAtSetup?.missingSetup)context.append(el('p','Hooks pendentes no checkout principal durante a preparação inicial. A prontidão será conferida no plano de commits.','muted'));if(environment?.kind==='project-worktree')context.append(el('p',environment.bootstrap==='operator_pending'?'Ambiente local: preparação ou conferência de dependências pendente.':'Preparação: '+(environment.bootstrap==='operator_confirmed'?'conferida pelo operador.':'wrapper do projeto concluído; testes ainda não validados.'),'muted')); code(technical,'Proveniência e limites',{snapshot:result.instructions,workspace:task.cwd,baseline:task.baseline,limits:task.limits,dependencies:task.dependencies});if(task.error){const reason=task.stage==='documentation'&&task.status==='revision_required'?'A documentação foi rejeitada. Decida se ela deve ser dispensada ou se o plano precisa de ajuste.':task.stage==='documentation-check'&&task.status==='failed'?'A análise documental não foi concluída. Você pode tentar novamente nesta atividade.':task.error;next.append(el('p',reason,'stop-reason'));code(technical,'Erro registrado',task.error)}
  if(task.target==='workspace'){
    const forecast=['closed','archived'].includes(task.organization?.state)?connectionText('Atividade encerrada.','Activity closed.'):
      task.status==='completed'?connectionText('Atividade concluída.','Activity completed.'):
      task.status==='ready_for_manual_review'
      ?connectionText('Revisão humana pendente. Um parecer do agente não substitui o aceite.','Human review pending. An agent opinion does not replace approval.')
      :task.fullAuto?connectionText('Full Auto · exceções de política, novos caminhos e revisão humana podem exigir ação.',
        'Full Auto · policy exceptions, new paths and human review may require action.')
      :connectionText('Aprovações possíveis · plano, propostas sem delegação, ampliação documental e revisão final.',
        'Possible decisions · plan, undelegated proposals, documentation extensions and final review.')
    history.append(el('p',forecast,'muted'))
    if(task.agentReview)history.append(el('p',(result.agentReviewCurrent?connectionText('Parecer atual · ','Current opinion · '):
      connectionText('Parecer desatualizado · ','Outdated opinion · '))+
      (task.agentReview.verdict==='hold'?connectionText('Aguardar','Hold'):connectionText('Recomendar','Recommend')),'callout'))
  }
  renderReviewPrevention(history,task)
  if(task.lintEvidence?.reportId)history.append(button('Consultar relatório integral do ESLint',async()=>{
    const report=await api('task.lint-report',{taskId:task.id,baseline:task.lintEvidence.baseline})
    code(history,'Diagnósticos da versão verificada',report)
  },'quiet'))
  if(task.testEvidence?.reportId)history.append(button('Consultar relatório integral dos testes',async()=>{
    const report=await api('task.test-report',{taskId:task.id,baseline:task.testEvidence.baseline,mode:task.testEvidence.mode||'isolated'})
    code(history,'Saída completa dos testes isolados',report)
  },'quiet'))
  if(task.plan?.approval && task.target==='workspace' && !['running','queued','completed','ready_for_manual_review'].includes(task.status)) {
    if(task.automaticHold) next.append(el('p',task.automaticHold,'callout'))
    options.append(button(task.autoConduct?'Desativar condução automática':'Conduzir até revisão humana',async()=>{
      await api('task.delegation',{id:task.id,planDigest:task.plan.digest,enabled:true,autoConduct:!task.autoConduct});await inspect(task.id)
    }))
    options.append(button(task.delegateProposals?'Revogar delegação de propostas':'Delegar propostas do plano ao agente',async()=>{
      await api('task.delegation',{id:task.id,planDigest:task.plan.digest,enabled:!task.delegateProposals});await inspect(task.id)
    }))
    options.append(button(task.delegateLintFixes?'Revogar aplicação automática do ESLint':'Aplicar correções do ESLint automaticamente',async()=>{
      await api('task.delegation',{id:task.id,planDigest:task.plan.digest,enabled:Boolean(task.delegateProposals),autoConduct:Boolean(task.autoConduct),lintFixes:!task.delegateLintFixes});await inspect(task.id)
    }))
  }
  const projection=result.budget?.projection
  const finished=['completed','ready_for_manual_review','incomplete'].includes(task.status)||['closed','archived'].includes(task.organization?.state)
  const currentStage=stageLabel(task.stage,task)
  const observed=task.results?.length||0
  next.append(el('p',validationCopy('Etapa atual','Current stage')+' · '+tr(currentStage||'—')+' · '+validationCopy('Resultados registrados','Recorded results')+' '+observed+' · '+validationCopy('Tentativas','Attempts')+' '+(task.attempts??'—'),'muted'))
  if(!finished && result.budget?.stopReason)next.append(el('p',validationCopy('Limite atingido. Confira o orçamento antes de retomar.','Limit reached. Review the budget before resuming.'),'stop-reason'))
  if(!finished && task.automaticHold)next.append(el('p',validationCopy('Condução pausada. Confira a decisão pendente.','Automatic conduct paused. Review the pending decision.'),'stop-reason'))
  if(!finished && ['draft','failed','blocked','interrupted'].includes(task.status))renderProjection(next,task,projection)
  if(finished && task.projectId)next.append(button(validationCopy('Analisar a conclusão','Analyze completion'),()=>{
    improvementScope={projectId:task.projectId,id:task.id}
    if(dialog.open)dialog.close()
    if(location.hash==='#improvements')renderPage()
    else location.hash='#improvements'
  },'quiet'))
  if(!finished && ['awaiting_changes_approval','awaiting_findings_decision'].includes(task.status)){
    renderProjection(next,task,projection)
    const projectedAttempts=result.budget?.remediationEstimate?.projectedAttempts
    if(task.status==='awaiting_changes_approval' && !projection && Number.isSafeInteger(projectedAttempts))
      next.append(el('p',validationCopy('Tentativas acumuladas previstas','Projected cumulative attempts')+' '+projectedAttempts))
  }
  else if(!finished && task.status!=='awaiting_plan_approval' && projection?.rows.length)next.append(el('p',validationCopy('Trabalho restante','Remaining work')+' · '+projection.rows.map(row=>tr(stageLabel(row.stage,task))).join(' → ')))
  if(task.profile==='backlog-triage' && task.results.at(-1)?.result.cards){
    const statuses={covered:'Candidato a encerramento',partial:'Parcial',pending:'Pendente',unclear:'Inconclusivo'}
    const efforts={easy:'Fácil',normal:'Normal',hard:'Difícil',unknown:'A esclarecer',none:'Sem trabalho restante'}
    const triageBranch='origin/'+(task.baseBranch||task.project?.baseBranch||'develop')
    latest.append(el('h3','Triagem em '+triageBranch),el('p',task.baseSha,'path'))
    const rows=task.results.at(-1).result.cards
    const promoted=task.promotedCards||{}
    const selectedChecks=[]
    const readyKeys = task.source.items
      .filter(card => rows[card.key]?.readiness === 'ready' && rows[card.key]?.status !== 'covered' && !promoted[card.key])
      .map(card => card.key)
    const batchBar=el('section',undefined,'card section')
    const startAuto=el('input');startAuto.type='checkbox';startAuto.name='startPromoted'
    const batchActions=el('div',undefined,'actions')
    const promotion=el('section')
    let manualPromotion=false
    const selectPromotion=(keys,manual=false)=>{
      if(!keys.length)invalid('Selecione ao menos um card para colocar na esteira.')
      promotion.replaceChildren()
      manualPromotion=manual
      const request={taskId:task.id,keys,start:startAuto.checked}
      const localRevisions=new Map(keys.map(key=>[key,field(promotion,tr('Revisão local opcional')+' · '+key,'promotionRevision','')]))
      const result=el('div')
      const view=modalGeneration
      const active=()=>result.isConnected&&view===modalGeneration&&request.start===startAuto.checked
      let generation=0
      for(const input of localRevisions.values())input.oninput=()=>{generation++;result.replaceChildren()}
      promotion.append(button('Conferir promoção',async()=>{
        if(!active())return
        const current=++generation
        const choices=Object.fromEntries([...localRevisions].filter(([,input])=>input.value.trim()).map(([key,input])=>[key,{baseOrigin:'local',revision:input.value.trim()}]))
        result.replaceChildren()
        const packet=await api('task.triage-promote-preview',{...request,choices})
        if(current!==generation||!active())return
        const confirmations=new Map()
        for(const row of packet.cards){
          const panel=el('section',undefined,'card');panel.append(el('h3',row.title));result.append(panel)
          if(!row.base){panel.append(el('p',tr('Perfil')+' · '+row.profile));continue}
          const base=row.base;showImplementationBase(panel,base);delegationSummary(append(panel,el('div')).lastChild,base.delegation)
          const note=base.conflicts.length?field(panel,'Justifique a exceção de base','promotionOverride','','textarea'):null
          confirmations.set(row.key,{base,note})
        }
        result.append(button('Confirmar promoção',async()=>{
          if(current!==generation||!active())return
          for(const [key,{base,note}] of confirmations){
            if(note&&!note.value.trim())invalid('Confira a base e justifique a exceção.',note)
            choices[key]={...choices[key],baseOrigin:base.origin,profile:base.profile,gitSnapshotId:base.snapshotId,
              gitSnapshotDigest:base.snapshotDigest,baseChoiceDigest:base.digest,baseOverrideNote:note?.value.trim()}
          }
          const res=await api('task.triage-promote',{...request,choices})
          notice(res.created.length+' atividade(s) colocada(s) na esteira.');await refresh(false);if(view===modalGeneration)await inspect(task.id)
        }))
      }),result)
    }
    startAuto.onchange=()=>promotion.replaceChildren()
    batchActions.append(
      button('Colocar selecionadas na esteira',()=>selectPromotion(selectedChecks.filter(check=>check.checked).map(check=>check.value),true)),
      button('Colocar prontas na esteira ('+readyKeys.length+')',()=>selectPromotion(readyKeys),'quiet')
    )
    if(!readyKeys.length)batchActions.lastChild.disabled=true
    append(batchBar,el('strong','Colocar resultados da triagem na esteira'),append(el('label','Iniciar atividades automaticamente após criar'),startAuto),batchActions,promotion)
    latest.append(batchBar)
    for(const status of Object.keys(statuses)){
      for(const card of task.source.items){
        const row=rows[card.key]
        if(row.status!==status)continue
        const section=el('section',undefined,'card section')
        const revisions=task.triageEstimates?.[card.key]||[]
        const effort=revisions.at(-1)?.effort||row.effort
        const already=promoted[card.key]
        if(status!=='covered'&&!already){
          const chk=el('input');chk.type='checkbox';chk.value=card.key;chk.checked=row.readiness==='ready'
          chk.onchange=()=>{if(manualPromotion)promotion.replaceChildren()}
          selectedChecks.push(chk)
          section.append(append(el('label',card.key+' · '+card.title),chk))
        }else{
          section.append(el('h3',card.key+' · '+card.title))
        }
        append(section,el('strong',statuses[status]+' · '+efforts[effort]),...(already?[el('span','Já na esteira','badge good')]:[]),...(row.readiness ? [el('p',({ready:'Pode iniciar',partially_ready:'Pode iniciar parte',needs_decision:'Precisa de decisão',no_work:'Sem desenvolvimento pendente'})[row.readiness])] : []), ...(row.decision ? [el('p',row.decision)] : []),el('p',row.remaining),el('p',row.rationale),el('p',row.evidence),el('p',row.paths.join(', '),'path'))
        if(already){
          section.append(button('Abrir atividade na esteira',()=>inspect(already.taskId),'quiet'))
          const childStatus=data.tasks.find(item=>item.id===already.taskId)?.status??already.status
          if(already.startRequested===true&&childStatus==='draft')section.append(button('Retomar início da atividade',async()=>{
            const view=modalGeneration
            await api('task.triage-promote',{taskId:task.id,keys:[card.key],start:true})
            await refresh(false)
            if(view===modalGeneration)await inspect(task.id)
          }))
        }
        if(revisions.length)code(section,'Histórico da estimativa',revisions)
        if(status!=='covered')section.append(button('Reestimar esforço',()=>{
          const form=el('section')
          const choice=select(form,'Esforço restante',Object.entries(efforts).filter(([key])=>key!=='none').map(([id,label])=>({id,label})))
          choice.value=effort
          const note=field(form,'Evidência que mudou a estimativa','estimateNote','','textarea')
          form.append(button('Salvar estimativa',async()=>{await api('task.triage-effort',{taskId:task.id,key:card.key,previous:effort,effort:choice.value,note:note.value});await inspect(task.id)}))
          section.append(form)
        },'quiet'))
        if(status!=='covered'&&!already)section.append(button('Preparar atividade · '+card.key,()=>taskForm({
          profile:row.readiness==='needs_decision'||status==='unclear'?'question':'feature',title:card.key+' · '+card.title,sourceUrl:card.url,
          goal:[row.remaining,row.evidence,...row.paths,'Triagem em '+triageBranch+' · '+task.baseSha].join('\n')
        }),'quiet'))
        latest.append(section)
      }
    }
  }
  if(task.preparation){
    const names=task.preparation.topics.map(topic=>({architecture:'Arquitetura',testing:'Testes'}[topic]||topic))
    context.append(el('p','Preparação geral'+(names.length?' · '+names.join(' e '):'')),el('small','Versão dos roteiros'),el('p',task.preparation.digest,'path'))
  }
  if (!['ready_for_manual_review','completed','incomplete'].includes(task.status)) {
    const settings = advanced(options, 'Modelo e velocidade desta atividade')
    const current = task.project?.activityModel
    const scheduled = result.scheduledModel
    const read = activityModelFields(settings, scheduled ?? {
      ...current, serviceTier: current?.serviceTierConfigured === true ? current.serviceTier : undefined,
    })
    if (scheduled) {
      const tier = scheduled.serviceTier
      settings.append(el('p',tr('Velocidade agendada')+' · '+tr(tier ? serviceTierLabel({serviceTier:tier}) : 'Herdar velocidade'),'muted'))
    }
    if (task.status === 'running') settings.append(el('p','A mudança vale a partir da próxima etapa.','muted'))
    settings.append(button('Salvar configuração da atividade',async()=>{
      await api('task.model',{id:task.id,activityModel:read()}); await inspect(task.id)
    }))
  }
  if (task.documentationReuse) code(history,'Documentação conferida na atividade anterior',{
    'Atividade':task.documentationReuse.parentId,'Arquivos de teste':task.documentationReuse.tests
  })
  if (task.timing) {
    const t=task.timing
    history.append(el('p','Execução de etapas '+minutes(t.executionSeconds)+' · Espera por decisão '+minutes(t.decisionSeconds)+' · Espera por recuperação '+minutes(t.recoverySeconds)+(t.reviewToCommitSeconds==null?'':' · Revisão até commit '+minutes(t.reviewToCommitSeconds))))
  }
  if (result.objectiveMetrics) code(technical,'Ciclo completo do objetivo',{
    'Segundos até a primeira revisão humana':result.objectiveMetrics.firstHumanReviewSeconds,
    'Tempo observado do objetivo (segundos)':result.objectiveMetrics.observedSeconds,
    'Atividades vinculadas':result.objectiveMetrics.activities,
    'Continuações':result.objectiveMetrics.continuations,
    'Etapas repetidas com o mesmo conteúdo':result.objectiveMetrics.repeatedStagesOnSameBaseline
  })
  if (result.flowMetrics) code(technical,'Tempo até a primeira proposta e repetições',{
    'Chegou à revisão humana sem retrabalho registrado':result.flowMetrics.firstPassHandoff,
    'Motivos de retrabalho registrados':result.flowMetrics.reworkCauses,
    'Duração das verificações (ms) e dos commits com hooks':result.flowMetrics.deliveryChecks,
    'Primeira proposta (segundos)':result.flowMetrics.firstProposalSeconds,
    'Criação da primeira proposta posteriormente aplicada (segundos)':result.flowMetrics.firstUsableProposalSeconds,
    'Primeira conclusão do fluxo (segundos)':result.flowMetrics.firstHandoffSeconds,
    'Criação até a primeira aplicação (segundos)':result.flowMetrics.firstAppliedSeconds,
    'Criação até a última aplicação (segundos)':result.flowMetrics.lastAppliedSeconds,
    'Última aplicação até a revisão humana (segundos)':result.flowMetrics.lastApplicationToHumanReviewSeconds,
    'Arquivos e achados por revisão':result.flowMetrics.reviewPasses?.map(r=>({etapa:r.stage,inspecionados:r.inspectedPaths,herdados:r.inheritedPaths,novos:r.newFindings,repetidos:r.repeatedFindings,comparaçãoComQualidade:r.comparison})),
    'Replanejamentos':result.flowMetrics.replans,'Repetições por etapa':result.flowMetrics.repeatedStages,
    'Espera por decisões (segundos)':task.timing?.decisionSeconds,
    'Tentativas descartadas (segundos)':result.flowMetrics.discardedAttemptSeconds,
    'Segundos medidos por etapa':result.flowMetrics.measuredStageSeconds,'Propostas revisadas':result.flowMetrics.proposalRevisions
  })
  const runtimeDetails=advanced(technical,'Modelos e execução');const modelPanel=el('section');runtimeDetails.append(modelPanel);renderModels(modelPanel,result.modelPreview,task.stages);for(const record of task.results||[])if(record.requestedRuntime)code(modelPanel,tr('Modelo solicitado')+' · '+stageLabel(record.stage,task),{...record.requestedRuntime,requestedModel:record.requestedModel||record.requestedRuntime.model||null,reportedModel:record.reportedModel||null})
  if(result.restart) next.append(el('p',result.restart.outcome==='queued_before_dispatch'
    ? connectionText('Interrompida na fila antes do envio. Confira a prévia e confirme a retomada.','Interrupted in the queue before dispatch. Review the preview and confirm resumption.')
    : connectionText('Resultado incerto. Confira os recibos, as propostas e os arquivos antes de retomar.','Uncertain outcome. Inspect receipts, proposals and files before resuming.'),'callout'))
  const actions=el('div',undefined,'actions');next.append(actions);if(task.deliveryPreparation?.status==='running')append(next,el('p','Preparando a entrega nesta worktree…'),button('Interromper preparação',async()=>{await api('task.stop',{id:key});await inspect(key)},'quiet'));if(task.deliveryPreparation?.status==='failed')append(next,el('p','A preparação da entrega falhou. Confira o motivo e tente novamente.'),el('p',task.deliveryPreparation.error,'stop-reason'))

  if(task.plan && ((task.stage==='execute' && task.status==='failed') || task.status==='awaiting_plan_approval') && !task.proposalIds?.length && !task.pendingOutput) {
    options.append(button('Preparar continuação com o mesmo plano',async()=>{
      const child=await api('task.continue-plan',{id:task.id,digest:task.plan.digest})
      await inspect(child.id)
    }))
  }
  if(task.stage==='documentation-check'&&(task.status==='failed'||result.canReuseDocumentationAssessment))actions.append(button('Retomar análise documental nesta atividade',()=>retryDocumentationForm(next,task)))
  else if(['draft','failed','blocked','interrupted'].includes(task.status))actions.append(button(task.status==='draft'?(task.stage==='plan'?'Iniciar planejamento':'Iniciar atividade'):task.error?.includes('hook verification failed')?'Retomar validação na etapa '+(stageLabels[task.stage]||task.stage):'Iniciar / retomar',async()=>{
    if(task.status==='draft' && task.workspaceValidation && task.lintBeforeReview){
      const report=await api('task.validation-check',{id:key})
      const lint=report.checks?.eslint
      if(lint && !['ready','not_declared','inconclusive'].includes(lint.status)){
        await inspect(key)
        notice(connectionText('Confira as dependências antes de iniciar','Check dependencies before starting')+' · '+(lint.reason||lint.status))
        return
      }
    }
    await api('task.start',{id:key});await inspect(key)
  }))
  if(['running','queued'].includes(task.status))actions.append(button('Interromper',async()=>{await api('task.stop',{id:key});await inspect(key)},'danger'))
  options.append(button('Atualizar',()=>inspect(key),'quiet'));options.append(button('Anexar evidência',()=>evidenceForm(task),'quiet'));code(history,'Evidências de validação',task.validationEvidence||[]);const currentProgress=progressFromInspection(result)
  if(task.progress===undefined&&currentProgress)previousServerProgress.set(key,{key:previousServerProgressKey(task),progress:currentProgress})
  else previousServerProgress.delete(key)
  const live=el('p',progressText(task,currentProgress),'muted');live.id='live-task-progress';next.append(live)
  options.append(button('Criar continuação',()=>taskForm({title:task.title+' · continuação',goal:task.goal+'\n\nContinuar a atividade '+task.id,profile:task.profile,workspaceId:task.workspaceId,parentTask:task}),'quiet'))
  if(task.dependencies.length&&['draft','blocked','interrupted'].includes(task.status))actions.append(button('Registrar integração',async()=>{const note=window.prompt('Descreva a revisão e como as mudanças predecessoras foram integradas neste clone:');if(note){await api('task.integrate',{id:key,note});await inspect(key)}},'quiet'))
  if(task.status==='awaiting_answers')renderAnswerForm(next,task)
  const assessed = task.results?.at(-1)
  if (['awaiting_answers','awaiting_findings_decision'].includes(task.status) && assessed?.baseline===task.baseline &&
      (assessed.result.questions?.length || assessed.result.findings?.length>1)) {
    next.append(button('Consultar classificação no Decisions',async()=>{
      const advisory=await api('decisions.advise',{taskId:task.id})
      code(next,'Classificação consultiva',advisory)
    },'quiet'))
  }
  if(task.plan){code(history,'Plano e arquivos autorizados',task.plan);if(task.status==='awaiting_plan_approval')renderPlanDecision(next,task,projection,result.operatorDigest,result.runnerChange)}
  if(task.status==='awaiting_findings_decision'){
    if(task.limits && task.remediationRounds >= task.limits.maxRemediationRounds && task.profile!=='hotfix' && task.limits.maxRemediationRounds<5)next.append(button('Rever limite de correções',()=>budgetForm(task),'quiet'))
    const estimate = result.budget?.remediationEstimate
    if (!projection && estimate?.minimumAttempts) next.append(el('p',validationCopy('Etapas acumuladas previstas','Projected cumulative stages')+' '+estimate.minimumAttempts+'–'+estimate.projectedAttempts+' · '+estimate.conditionalStages.map(s=>tr(stageLabel(s,task))).join(', ')))
    if (estimate?.additionalAttempts) next.append(el('p',`Corrigir os apontamentos obrigatórios e repetir as etapas configuradas projeta ${estimate.projectedAttempts} execuções. O limite atual é ${task.limits.maxAttempts}.`,'callout'),button('Rever limite de etapas',()=>budgetForm(task),'quiet'))
    const note=field(next,'Como deseja tratar os apontamentos?','findingNote','','textarea')
    const findings=pendingFindings(task)
    const decide=async decision=>{
      if(decision==='remediate' && needsFindingScope(task,findings))return findingScopeForm(task,findings,note.value)
      if(!note.value.trim())invalid('Explique sua decisão.',note)
      return submitFindingDecision(result,findings,decision,note.value,true)
    }
    const required=findings.filter(item=>item.severity==='required')
    if(required.length<findings.length && findingScopeHold(task,required)){
      next.append(button('Revisar escopo dos ajustes obrigatórios',()=>findingScopeForm(task,required,note.value)))
    }
    const specialized=findings.some(item=>item.remediationSkill==='repo-openapi-docs')
    if (specialized && findings.some(item => item.remediationSkill !== 'repo-openapi-docs')) {
      next.append(button('Corrigir implementação e documentação', async () => {
        if (!note.value.trim()) invalid('Explique sua decisão.', note)
        if(needsFindingScope(task,findings))return findingScopeForm(task,findings,note.value)
        await submitFindingDecision(result,findings,'remediate',note.value)
      }))
    }
    if(specialized){
      for(const [skill,label] of [['repo-execute','Corrigir implementação'],['repo-openapi-docs','Corrigir documentação OpenAPI']]){
        const selected=findings.filter(item=>(item.remediationSkill||'repo-execute')===skill)
        const roots=new Set(selected.map(item=>item.rootCauseKey||item.id))
        if(!selected.length || findings.some(item=>roots.has(item.rootCauseKey||item.id) && !selected.includes(item)))continue
        next.append(button(label,async()=>{
          if(!note.value.trim())invalid('Explique sua decisão.',note)
          if(needsFindingScope(task,selected))return findingScopeForm(task,selected,note.value)
          await submitFindingDecision(result,selected,'remediate',note.value)
        }))
      }
      next.append(button('Aceitar com justificativa',()=>decide('accept'),'quiet'))
    }
    else next.append(button('Solicitar ajustes',()=>decide('remediate')),button('Aceitar com justificativa',()=>decide('accept'),'quiet'))
  }
  task.results.forEach((record,index)=>{const section=el('section',undefined,'section');section.dataset.resultStage=record.stage;append(section,el('h3',stageLabel(record.stage,task)),el('p',record.result.summary,'message'));(result.reviewReport&&['quality','review'].includes(record.stage)?[]:record.result.findings).forEach(finding=>{const card=el('div',undefined,'card');append(card,el('strong',finding.title),badge(finding.severity));renderFindingDetails(card,finding);code(card,'Evidências',finding.evidence);card.append(button('Registrar feedback',()=>feedbackForm({origin:'automatic',text:finding.title+'\n'+finding.recommendation,evidence:finding.evidence.join('\n')}),'quiet'));section.append(card)});for(const [key,label] of [['planDetails','Plano: critérios, passos e riscos'],['answerDetails','Resposta: evidências e incertezas'],['deliveryDetails','Entrega: realizado, desvios e pendências'],['reviewAssessment','Gates e cobertura da revisão']])if(record.result[key])code(section,label,record.result[key]);if(record.result.questions?.length)code(section,'Perguntas e esclarecimentos',record.result.questions);if(record.result.understanding){if(record.baseline!==task.baseline)append(section,el('p','Explicação histórica: o conteúdo mudou depois desta etapa.','muted'));const titles={objective:'Objetivo e comportamento',changes:'Onde mudou',decisions:'Por que foi feito assim',flow:'Como funciona',troubleshooting:'Como investigar problemas',validation:'Evidências e pendências',risks:'Riscos e limites',questions:'Perguntas para manutenção'};for(const [key,title] of Object.entries(titles))append(section,el('h4',title),el('p',record.result.understanding[key],'message'));code(section,'Fontes consultadas',record.result.paths)}if(record.result.pullRequest)code(section,'Rascunho de PR',record.result.pullRequest);if(record.result.documentation)code(section,'Impacto documental',record.result.documentation);if(record.result.validationGaps?.length)code(section,'Evidências pendentes',record.result.validationGaps);(index===task.results.length-1&&(!result.reviewReport||!['quality','review'].includes(record.stage))?latest:history).append(section)})
  if(task.reviewBacklog?.length)code(history,'Melhorias futuras',task.reviewBacklog)
  const pendingBatch=result.proposals.filter(p=>p.taskId===task.id && p.target==='workspace' && ['pending','deferred'].includes(p.status))
  if(task.status==='awaiting_changes_approval' && pendingBatch.length>1 && !task.lintProposalId && result.operatorDigest){
    const panel=advanced(next,'Decidir propostas em conjunto')
    const selection=choices(panel,'Propostas selecionadas',pendingBatch.map(p=>({id:p.id,label:p.title+' · '+p.digest})),[])
    const reason=field(panel,'Motivo da decisão','batchReason','','textarea')
    async function decideGroup(decision,all=false){
      const ids=selection()
      const batch=pendingBatch.filter(p=>all || ids.includes(p.id)).map(({id,digest})=>({id,digest}))
      if(!batch.length)invalid('Selecione propostas.')
      if(!reason.value.trim())invalid('Registre a aprovação.',reason)
      const protectedBatch=task.plan?.feedback && decision==='approve'
      if(protectedBatch && !window.confirm(connectionText('Confirmo que todas as propostas selecionadas seguem o comportamento aprovado.','I confirm all selected proposals follow the approved behavior.')))return
      await api('proposal.decide',{...batch[0],batch,decision,note:reason.value.trim(),
        ...(protectedBatch && {feedbackBatch:{confirmed:true,planDigest:task.plan.digest,proposals:batch}}),
        operatorDigest:result.operatorDigest,operatorTaskId:task.id,projectId:task.projectId})
      await inspect(task.id)
    }
    panel.append(button('Aprovar todas',()=>decideGroup('approve',true)),
      button('Aprovar selecionadas',()=>decideGroup('approve')),button('Adiar selecionadas',()=>decideGroup('defer')),
      button('Rejeitar selecionadas',()=>decideGroup('reject')))
  }
  result.proposals.filter(proposal=>proposal.id!==task.prDraft?.fileProposalId&&!(result.artifacts||[]).some(item=>item.proposalId===proposal.id&&item.status==='pending')).forEach(proposal=>renderProposal(['pending','deferred'].includes(proposal.status)?next:history,proposal,task.plan))
  if (result.delivery) renderDelivery(next, task, result.delivery)
  const related=data.tasks.filter(item=>item.objectiveId===task.objectiveId&&item.id!==task.id);if(!result.delivery && related.length){const group=el('div',undefined,'section');group.append(el('h3','Execuções relacionadas'));related.forEach(item=>group.append(button(item.title+' · '+(labels[item.status]||item.status),()=>inspect(item.id),'quiet')));history.append(group)}
  lifecycleActions(options,task,result,next);code(technical,'Avaliações Decisions',task.decisionAssessments||[]);code(history,'Histórico de eventos',result.events)
  renderHandoff(next,task)
  activityDetailHeader(body,task,next,history)
}
function renderDelivery(parent, task, delivery) {
  const group = advanced(parent, 'Entrega e decisões')
  group.append(el('p', delivery.approvedPlans + ' planos aprovados · ' + delivery.applied + ' propostas aplicadas · ' + delivery.revised + ' propostas substituídas'))
  if (delivery.outsideScopeRevisions) group.append(el('p', 'Revisões marcadas por conteúdo fora do escopo: ' + delivery.outsideScopeRevisions))
  if (delivery.triages || delivery.scopeAnswers) group.append(el('p', 'Triagens: ' + delivery.triages + ' · Respostas registradas: ' + delivery.scopeAnswers))
  if (delivery.firstEvidenceAt) {
    const minutes = Math.max(0, Math.round((Date.parse(delivery.firstEvidenceAt) - Date.parse(delivery.startedAt)) / 60000))
    group.append(el('p', 'Primeiro resultado de validação registrado após ' + minutes + ' min.'))
  }
  for (const item of delivery.activities) {
    const description = item.title + ' · ' + (labels[item.status] || item.status) + (item.branch ? ' · ' + item.branch : '') + ' · Aplicadas: ' + item.applied
    group.append(item.id === task.id ? el('p', description) : button(description, () => inspect(item.id), 'quiet'))
  }
  const children = delivery.activities.filter(item => item.parentTaskId === task.id)
  for (const child of children) parent.append(button('Continuação: ' + child.title, () => inspect(child.id), 'quiet'))
  if (task.target !== 'workspace' && !(task.results || []).some(record => record.result.reviewAssessment)) return
  const evidence = (task.validationEvidence || []).filter(item => item.digest === task.baseline)
  const validation = el('section', undefined, 'section')
  validation.append(el('h4', 'Validação desta versão'))
  for (const item of evidence) validation.append(el('p', item.category + ' · ' + ({passed:'Passou',failed:'Falhou',pending:'Pendente'}[item.status] || item.status) + ' · ' + item.reference))
  if (!evidence.length) validation.append(el('p', 'Sem evidência de execução registrada para este diff.', 'muted'))
  const gaps = [...new Set((task.results || []).filter(record => record.baseline === task.baseline).at(-1)?.result.validationGaps || [])]
  if (gaps.length) {
    const list = el('ul')
    for (const gap of gaps) list.append(el('li', gap))
    validation.append(list)
  }
  if (!['archived','closed'].includes(task.organization?.state) && !['running','queued'].includes(task.status)) validation.append(button('Registrar validação desta versão', () => evidenceForm(task), 'quiet'))
  parent.append(validation)
}

async function findingDecision(task,decision){const note=window.prompt('Registre a decisão sobre os apontamentos:');if(note){await api('task.findings',{id:task.id,decision,note});await inspect(task.id)}}
function proposalFilePreview(change,suffix=''){
  const before=change.before??validationCopy('(arquivo novo)','(new file)')
  const after=change.after??validationCopy('(excluir arquivo)','(delete file)')
  return append(el('details'),literal('summary',change.path+suffix),
    append(el('div',undefined,'split'),literal('pre',before,'before'),literal('pre',after,'after')))
}
async function transferForm(proposal){
  const candidates=(await api('workspace.existing',{projectId:proposal.projectId})).filter(item=>item.path!==proposal.root)
  const body=modal('Transferir proposta aprovada')
  if(!candidates.length){body.append(el('p','Nenhuma outra worktree disponível neste projeto.'));return}
  const selected=select(body,'Worktree de destino',candidates.map(item=>({id:item.path,label:item.branch+' · '+item.path})))
  const details=el('section');selected.onchange=()=>details.replaceChildren()
  body.append(button('Conferir origem, destino e diff',async()=>{
    const path=selected.value
    const view=await api('proposal.transfer-preview',{id:proposal.id,path})
    if(path!==selected.value)return
    details.replaceChildren()
    details.append(el('p','Origem: '+view.source.branch+' · '+view.source.head+' · '+view.source.path,'path'),el('p','Destino: '+view.target.branch+' · '+view.target.head+' · '+view.target.path,'path'))
    for(const change of view.changes){
      details.append(proposalFilePreview(change,change.present?validationCopy(' · Já aplicado',' · Already applied'):''))
    }
    code(details,'Digest da transferência',view.digest)
    if(view.changes.some(item=>!item.present))details.append(button('Aprovar e transferir',async()=>{
      await api('proposal.transfer',{id:proposal.id,path,digest:view.digest,note:'Transferência conferida e aprovada pelo operador.'})
      await inspect(proposal.taskId);notice('Proposta transferida para '+view.target.branch+'.')
    }))
  }),details)
}
function renderProposal(parent,proposal,plan){const card=el('article',undefined,'card proposal');append(card,append(el('div',undefined,'row between'),literal('h3',proposal.title),badge(proposal.status)),literal('p',proposal.reason));code(card,tr('Evidência e causa'),{evidence:proposal.evidence,cause:proposal.cause,digest:proposal.digest},literal);proposal.changes.forEach(change=>card.append(proposalFilePreview(change)));if(['pending','deferred'].includes(proposal.status)){renderFeedbackBehavior(card,plan);const note=field(card,'Observação da decisão (obrigatória para rejeitar ou adiar)','proposalNote','','textarea');const row=el('div',undefined,'actions');[['approve','Aprovar e aplicar'],['reject','Rejeitar'],['defer','Adiar']].forEach(([decision,label])=>row.append(button(label,async()=>{if(decision!=='approve'&&!note.value.trim())invalid('Explique o que precisa mudar ou por que não é necessário.',note);const match=decision==='approve'?confirmFeedbackMatch(plan,proposal):{};if(!match)return;await api('proposal.decide',{id:proposal.id,decision,digest:proposal.digest,note:note.value.trim()||'Aprovo as alterações exibidas.',...match});await inspect(proposal.taskId)},decision==='approve'?'':'quiet')));row.append(button('Revisar por trecho',()=>reviewHunks(proposal,plan),'quiet'));row.append(button('Editar diff',()=>editProposal(proposal),'quiet'));row.append(button('Reformular proposta',()=>taskForm({profile:proposal.target==='instructions'?'improvement':'feature',title:'Reformular: '+proposal.title,goal:'Reformular a proposta '+proposal.id+'. Alterações desejadas: ',feedbackIds:[]}),'quiet'));card.append(row)}if(proposal.status==='applied'&&proposal.target==='workspace'&&data.tasks.some(item=>item.id===proposal.taskId&&item.status==='ready_for_manual_review'&&item.proposalIds?.includes(proposal.id)))card.append(button('Transferir para outra worktree',()=>transferForm(proposal),'quiet'));if(proposal.status==='applied'&&proposal.target==='instructions')card.append(button('Propor reversão',async()=>{const task=await api('proposal.revert',{id:proposal.id});await refresh(false);await inspect(task.id)},'quiet'));parent.append(card)}

function fileLines(text) {
  return text?.match(/[^\n]*\n|[^\n]+$/g) || []
}

function confirmFeedbackMatch(plan,proposal){
  if(!plan?.feedback)return {}
  const behavior=plan.feedback.assessments.map(item=>'#'+item.id+' · '+item.intended).join('\n')
  if(!window.confirm(connectionText('Confirmo que este diff corresponde ao comportamento aprovado e não introduz outra mudança contratual.','I confirm this diff matches the approved behavior and introduces no other contract change.')+'\n'+behavior+'\n'+plan.digest+'\n'+proposal.digest))return null
  return {feedbackMatch:{confirmed:true,planDigest:plan.digest,proposalDigest:proposal.digest}}
}
async function reviewHunks(proposal,plan) {
  const files = await api('proposal.hunks', { id: proposal.id, digest: proposal.digest })
  const body = modal('Revisar por trecho')
  const edits = []
  for (const [index, file] of files.entries()) {
    const change = proposal.changes[index]
    const section = el('section', undefined, 'section')
    section.append(literal('h3', file.path, 'path'))
    body.append(section)
    const before = fileLines(change.before), after = fileLines(change.after)
    const hunks = file.wholeFile ? [{ beforeStart: 0, removed: before.length, afterStart: 0, added: after.length }] : file.hunks
    const keep = hunks.map((hunk, index) => {
      const checkbox = el('input')
      checkbox.type = 'checkbox'
      checkbox.checked = true
      const title = file.wholeFile ? (change.before === null ? 'Manter criação' : 'Manter exclusão') : 'Manter trecho · linha ' + (hunk.beforeStart + 1)
      const label = el('label', title)
      label.prepend(checkbox)
      section.append(label)
      const preview = el('pre', undefined, 'proposal-lines')
      const display = (lines, start, length, prefix, style) => {
        if (!length) return
        const text = lines.slice(start, start + length).map(line => prefix + line.replace(/\r?\n$/, '')).join('\n')
        preview.append(literal('span', text, style))
      }
      const previous = hunks[index - 1]
      const start = Math.max(previous ? previous.beforeStart + previous.removed : 0, hunk.beforeStart - 2)
      display(before, start, hunk.beforeStart - start, '  ', 'diff-context')
      display(before, hunk.beforeStart, hunk.removed, '− ', 'diff-removed')
      display(after, hunk.afterStart, hunk.added, '+ ', 'diff-added')
      const end = hunk.beforeStart + hunk.removed
      const nextStart = hunks[index + 1]?.beforeStart ?? before.length
      display(before, end, Math.min(2, nextStart - end), '  ', 'diff-context')
      section.append(preview)
      return checkbox
    })
    edits.push(() => {
      if (keep.every(input => input.checked)) return { path: file.path, content: change.after }
      if (file.wholeFile || keep.every(input => !input.checked)) return null
      const pieces = []
      let cursor = 0
      hunks.forEach((hunk, i) => {
        pieces.push(before.slice(cursor, hunk.beforeStart).join(''))
        cursor = hunk.beforeStart + hunk.removed
        pieces.push(keep[i].checked ? after.slice(hunk.afterStart, hunk.afterStart + hunk.added).join('') : before.slice(hunk.beforeStart, cursor).join(''))
      })
      return { path: file.path, content: pieces.join('') + before.slice(cursor).join('') }
    })
  }
  const note = field(body, 'Motivo da revisão', 'note', '', 'textarea')
  const outsideScope = el('input')
  outsideScope.type = 'checkbox'
  outsideScope.name = 'outsideScope'
  body.append(append(el('label', 'Registrar descarte de trecho fora do escopo'), outsideScope))
  const selectionBoxes = [...body.querySelectorAll('section input[type=checkbox]')]
  const partial = () => selectionBoxes.some(box => !box.checked)
  const approve = button('Aprovar todos os trechos', async () => {
    if (partial()) invalid('Salve a seleção para revisar o novo diff.', note)
    const match=confirmFeedbackMatch(plan,proposal)
    if(!match)return
    await api('proposal.decide', {id: proposal.id, digest: proposal.digest, decision: 'approve', note: note.value.trim() || 'Aprovo todos os trechos exibidos.',...match})
    await inspect(proposal.taskId)
  })
  for (const checkbox of selectionBoxes) checkbox.onchange = () => {
    approve.disabled = partial()
    outsideScope.disabled = !partial()
    if (outsideScope.disabled) outsideScope.checked = false
  }
  outsideScope.disabled = true
  body.append(approve, button('Salvar seleção para aprovação', async () => {
    if (!note.value.trim()) invalid('Descreva a revisão.', note)
    const changes = edits.map(read => read()).filter(Boolean)
    if (!changes.length) invalid('Selecione pelo menos um trecho ou rejeite a proposta original.', note)
    if (!partial()) invalid('Desmarque os trechos que deseja descartar.', note)
    await api('proposal.revise', { id: proposal.id, digest: proposal.digest, changes, note: note.value, outsideScope: outsideScope.checked })
    await inspect(proposal.taskId)
  }), button('Voltar à proposta', () => inspect(proposal.taskId), 'quiet'))
}

function editProposal(proposal) {
  const body = modal('Editar proposta')
  const fields = proposal.changes.map(change => {
    const content = field(body, '', 'content', change.after ?? '', 'textarea')
    content.before(change.path)
    const deleted = el('input'); deleted.type = 'checkbox'; deleted.checked = change.after === null
    body.append(append(el('label', 'Excluir este arquivo'), deleted))
    return { path: change.path, content, deleted }
  })
  const note = field(body, 'Motivo da revisão', 'note', '', 'textarea')
  body.append(button('Salvar nova proposta', async () => {
    await api('proposal.revise', { id: proposal.id, digest: proposal.digest, note: note.value,
      changes: fields.map(item => ({ path: item.path, content: item.deleted.checked ? null : item.content.value })) })
    await inspect(proposal.taskId)
  }))
}

let improvementScope={}
function improvementsPage(){
  const copy=validationCopy
  if(improvementScope.projectId && !improvementScope.id && improvementScope.projectId!==selected)improvementScope={}
  const scope=improvementScope
  const changeScope=value=>{improvementScope=value;renderPage()}
  const choices=el('div',undefined,'actions')
  choices.append(button(copy('Todos os projetos','All projects'),()=>changeScope({}),'quiet'))
  if(selected)choices.append(button(copy('Projeto selecionado','Selected project'),()=>changeScope({projectId:selected}),'quiet'))
  if(scope.id)choices.append(button(copy('Abrir atividade','Open activity'),()=>inspect(scope.id),'quiet'))
  const label=scope.id?copy('Conclusão da atividade','Activity completion'):scope.projectId?copy('Projeto selecionado','Selected project'):copy('Todos os projetos','All projects')
  append(view,el('p',copy('Análise local sob demanda','On-demand local analysis')+' · '+label,'muted'),choices)
  const holder=el('div',undefined,'section');view.append(holder)
  const generation=viewGeneration, requestedLocale=locale
  const current=()=>generation===viewGeneration && requestedLocale===locale && scope===improvementScope && location.hash==='#improvements' && holder.isConnected
  guard(async()=>{
    const ready=await persistLocale(requestedLocale)
    if(!current())return
    if(!ready){
      holder.append(el('p',copy('Não foi possível salvar o idioma. Use Atualizar para tentar novamente.','Could not save the language. Use Refresh to try again.'),'error'))
      return
    }
    const report=await api('product.improvements',scope)
    if(!current())return
    if(report.totals){
      const totals=report.totals,unknown=copy('desconhecido','unknown')
      const summary=el('article',undefined,'card section')
      const coverage=count=>' ('+count+'/'+report.totalActivities+')'
      const comparison=report.completion?.comparison
      const estimate=comparison?(comparison.low??unknown)+'–'+(comparison.high??unknown):
        totals.comparedActivities?totals.estimatedLow+'–'+totals.estimatedHigh:unknown
      const actual=comparison?(comparison.additional??unknown):totals.comparedActivities?totals.actualAdditional:unknown
      append(summary,el('h2',copy('Uso e interrupções','Usage and interruptions')),
        el('p',copy('Reservas registradas','Recorded reservations')+' '+totals.calls+' · '+copy('Interrupções','Interruptions')+' '+totals.interruptions),
        el('p',copy('Tempo observado','Elapsed time')+' '+(totals.timedActivities?totals.elapsedSeconds+' s':unknown)+coverage(totals.timedActivities)+' · '+copy('Tokens contabilizados','Counted tokens')+' '+(totals.measuredActivities?totals.countedTokens:unknown)+coverage(totals.measuredActivities)),
        el('p',copy('Tokens adicionais previstos','Projected additional tokens')+' '+estimate+' · '+copy('Observados','Observed')+' '+actual),
        el('p',copy('Atividades comparáveis','Comparable activities')+' '+totals.comparedActivities+'/'+report.totalActivities+' · '+copy('Estimativas incertas','Uncertain estimates')+' '+totals.uncertainActivities,'muted'))
      if(totals.repeatedStages!==undefined)append(summary,
        el('p',copy('Etapas repetidas','Repeated stages')+' '+totals.repeatedStages+' · '+copy('Na mesma revisão','On the same revision')+' '+totals.repeatedRevision),
        el('p',copy('Decisões repetidas','Repeated decisions')+' '+totals.repeatedDecisions+' · '+copy('Ferramentas ausentes','Missing tools')+' '+totals.missingTools))
      if(comparison)summary.append(el('p',copy('Tentativas previstas','Projected attempts')+' '+(comparison.minimumAttempts??unknown)+'–'+(comparison.projectedAttempts??unknown)))
      holder.append(summary)
    }
    append(holder,el('p',copy(`${report.affectedActivities} de ${report.totalActivities} atividades com sinais para investigar · ${report.activitiesWithHistory} com histórico disponível.`,`${report.affectedActivities} of ${report.totalActivities} activities with signals to investigate · ${report.activitiesWithHistory} with history.`)))
    const activities=new Map(data.tasks.map(task=>[task.id,task]))
    if(report.delivery?.handoffs || Object.keys(report.delivery?.operations || {}).length){
      const metrics=advanced(holder,copy('Retrabalho e custo das entregas','Delivery rework and effort'))
      metrics.append(el('p',report.delivery.firstPassHandoffs+copy(' de ',' of ')+report.delivery.handoffs+copy(' atividades chegaram à primeira revisão humana sem retrabalho registrado.',' activities reached human review without recorded rework.')))
      code(metrics,copy('Ocorrências por motivo','Occurrences by reason'),report.delivery.reworkCauses)
      code(metrics,copy('Execuções e tempo total por operação (ms)','Runs and total time by operation (ms)'),report.delivery.operations)
    }
    if(!report.observations.length)append(holder,el('h2',copy('Nenhum sinal recorrente identificado','No recurring signal identified')),el('p',copy('O histórico disponível ainda não aponta oportunidades pelas regras analisadas. Isso não comprova ausência de problemas.','The available history shows no matching signals. Problems may still exist.'),'muted'))
    for(const item of report.observations){
      const card=el('article',undefined,'card section')
      append(card,el('h2',item.title),el('p',item.affectedActivities+copy(' atividades · ',' activities · ')+item.occurrences+copy(' ocorrências',' occurrences')))
      if(item.evidence){
        const {calls,elapsedSeconds,timedActivities,countedTokens,measuredActivities}=item.evidence
        const unknown=copy('desconhecido','unknown')
        card.append(el('p',copy('Reservas registradas','Recorded reservations')+' '+calls+' · '+copy('Tempo observado','Elapsed time')+' '+(timedActivities?elapsedSeconds+' s ('+timedActivities+'/'+item.affectedActivities+')':unknown)+' · '+copy('Tokens contabilizados','Counted tokens')+' '+(measuredActivities?countedTokens.toLocaleString(fmtLocale())+' ('+measuredActivities+'/'+item.affectedActivities+')':unknown),'muted'))
      }
      append(card,el('h3',copy('Melhoria sugerida','Suggested improvement')),el('p',item.suggestion),el('h3',copy('Como verificar','How to validate')),el('p',item.validation))
      const evidence=advanced(card,copy('Ver atividades relacionadas','View related activities'))
      for(const [index,reference] of item.activities.entries()){
        const task=activities.get(reference.taskId)
        if(!task || (scope.projectId && task.projectId!==scope.projectId) || (scope.id && task.id!==scope.id))continue
        evidence.append(button(copy('Revisar atividade','Review activity')+' '+(index+1)+' · '+reference.occurrences,()=>inspect(task.id),'quiet'))
        if(!scope.id && task.projectId)evidence.append(button(copy('Analisar atividade','Analyze activity')+' '+(index+1),
          ()=>changeScope({projectId:task.projectId,id:task.id}),'quiet'))
      }
      holder.append(card)
    }
    append(holder,el('p',report.limitation,'muted'),el('p',copy('As sugestões não alteram arquivos nem iniciam atividades automaticamente. Use Atualizar para analisar novamente o histórico local.','Suggestions do not change files or start activities. Refresh to analyze local history again.'),'muted'))
  })
}

function feedbackForm(value={}){const body=modal('Feedback do projeto');const origin=select(body,'Origem',[{id:'manual',label:'Review manual'},{id:'automatic',label:'Review automático'}],value.origin);const status=select(body,'Triagem',[{id:'untriaged',label:'Ainda não avaliado'},{id:'accepted',label:'Apontamento aceito'},{id:'rejected',label:'Apontamento rejeitado'},{id:'optional',label:'Sugestão opcional'}],value.status);const text=field(body,'Apontamento','text',value.text,'textarea'),evidence=field(body,'Evidências (arquivos, revisão, links)','evidence',value.evidence,'textarea'),correction=field(body,'Correção aceita','correction',value.correction,'textarea'),cause=field(body,'Causa ou categoria (opcional)','cause',value.cause);append(body,button('Salvar feedback',async()=>{await api('feedback.save',{id:value.id,projectId:selected,origin:origin.value,status:status.value,text:text.value,evidence:evidence.value,correction:correction.value,cause:cause.value});dialog.close();await refresh()}))}
function connectionLabel(value={}) {
  const labels={connected:'Conectado · verificação de acesso concluída',authenticated:'Autenticado · execução ainda não testada',credentials_present_not_verified:'Credenciais salvas · verificar acesso',login_required:'Não conectado',authorization_required:'Aguardando autorização',unavailable:'Indisponível · verifique ou reconecte',not_verified:'Ainda não verificado'}
  return (labels[value.status]||'Ainda não verificado')+(value.checkedAt?' · '+new Date(value.checkedAt).toLocaleString(fmtLocale()):'')
}
function copyField(body,label,value,copyLabel='Copiar '+label.toLowerCase()){
  const input=field(body,label,'',value);input.readOnly=true;input.onclick=()=>input.select()
  body.append(button(copyLabel,async()=>{try{await window.navigator.clipboard.writeText(value);notice('Copiado.')}catch{input.focus();input.select();notice('Use Ctrl+C para copiar o texto selecionado.')}},'quiet'))
}
function runtimeCard(){
  const copy=(pt,en)=>locale==='en'?en:pt
  const section=append(el('section',undefined,'card'),el('h2','Versões dos clientes'),el('p','A consulta é local e não instala nem atualiza clientes.','muted'))
  section.dataset.providerRuntimes=''
  const results=el('div')
  results.setAttribute('aria-live','polite')
  const fieldFor=(label,value)=>copyField(results,label,value,copy('Copiar ','Copy ')+label)
  const show=report=>{
    const {codexSdk:sdk,codexCli,agy,claude,guidance}=report
    const statuses={installed:copy('Instalado','Installed'),missing:copy('Ausente','Missing'),unavailable:copy('Indisponível','Unavailable')}
    const row=(label,item)=>results.append(el('p',label+' · '+statuses[item.status]+(item.version?' · '+item.version:'')))
    results.replaceChildren()
    row('Codex SDK',sdk)
    results.append(el('p',copy('Versão fixada','Pinned version')+' · '+(sdk.pin||'—')+' · '+copy('Em disco','On disk')+' · '+(sdk.version||'—')+' · '+copy('Carregada no processo','Loaded in process')+' · '+(sdk.loadedVersion||copy('Ainda não carregada','Not loaded yet'))))
    row(copy('CLI do SDK Codex','Codex SDK CLI'),codexCli)
    if(sdk.installRequired)results.append(el('p','Instale as dependências para usar a versão fixada e a CLI correspondente.','callout'))
    if(sdk.restartRequired)results.append(el('p','Reinicie a Factory quando estiver ociosa, antes de iniciar novas atividades.','callout'))
    results.append(el('p',copy('No diretório da Factory, restaure o SDK opcional e a CLI com a versão fixada. Para mudar a versão, substitua X.Y.Z pela versão aprovada, execute os dois comandos de atualização e revise o manifesto e os dois lockfiles em conjunto.',guidance.sdk)))
    fieldFor(copy('instalação fixada','pinned installation'),sdk.installCommand)
    for(const [index,command] of sdk.updateCommands.entries())fieldFor(copy('atualização do SDK ','SDK update ')+(index+1),command)
    results.append(el('p',copy('Se a versão fixada mudou desde a inicialização ou se o SDK carregado difere da versão instalada ou fixada, conclua a instalação das dependências e reinicie a Factory quando estiver ociosa, antes de iniciar novas atividades. Consulte as versões novamente após reiniciar.',guidance.restart),'muted'))
    results.append(el('p',copy('Use o comando de atualização somente em instalações nativas confirmadas. Nos demais casos, siga o guia oficial ou use o gerenciador original.',guidance.native)))
    for(const [label,item] of [['Antigravity agy',agy],['Claude Code',claude]]){
      row(label,item)
      const installation={native:copy('Instalação nativa','Native installation'),managed:copy('Instalação gerenciada','Managed installation'),unknown:copy('Origem não confirmada','Unconfirmed installation')}
      results.append(el('p',installation[item.installation],'muted'))
      if(item.updateCommand)fieldFor(label,item.updateCommand)
      else fieldFor(copy('guia oficial de ','official guide for ')+label,item.officialUrl)
    }
    results.append(el('p',copy('Escolha o modelo separadamente. Atualizar um cliente não seleciona provedor nem modelo.',guidance.models)),el('p',copy('OpenAI-compatible usa um endpoint informado pelo operador. Esta consulta não acessa esse endpoint.',guidance.endpoint)))
  }
  const check=button('Consultar versões',async()=>{
    results.replaceChildren(el('p','Consultando versões…'))
    try{show(await api('factory.runtimes',{}))}
    catch(error){
      if(error instanceof ObsoleteResponse)throw error
      results.replaceChildren(el('p','Não foi possível consultar as versões. Tente novamente.','callout'))
    }finally{check.textContent=tr('Consultar novamente')}
  })
  return append(section,check,results)
}
const connectionText=(pt,en)=>locale==='en'?en:pt
function addConnection(){
  const t=connectionText,body=modal(t('Adicionar conexão','Add connection'))
  append(body,el('p',t('Escolha o tipo de integração. Nenhuma ferramenta será executada ao cadastrar ou descobrir uma conexão.','Choose a connection type. Registering or discovering a connection runs no tools.')),
    button(t('MCP remoto · HTTPS','Remote MCP · HTTPS'),remoteConnection),
    button(t('MCP local · stdio','Local MCP · stdio'),()=>localProfiles('stdio'),'quiet'),
    button(t('Conta CLI','CLI account'),()=>localProfiles('cli'),'quiet'),
    button(t('GitHub, Jira ou Linear','GitHub, Jira or Linear'),()=>connectorForm('github'),'quiet'))
}
const connectionVariable=/^EF_CONNECTION_[A-Z][A-Z0-9_]{0,63}$/
function rebindConnection(connection){
  const t=connectionText,body=modal(t('Recuperar conexão · ','Recover connection · ')+connection.name)
  append(body,el('p',connection.endpoint,'path'),el('p',t('Cadastre uma variável EF_CONNECTION_* para este endpoint em bindings no arquivo privado connection-profiles.json. Informe somente o nome, nunca o valor.','Register an EF_CONNECTION_* variable for this endpoint in bindings in the private connection-profiles.json. Enter only the name, never the value.')),el('p',t('O mapeamento de tarefas será mantido. A troca remove as autorizações anteriores. Verifique a conexão e selecione as leituras novamente.','The task mapping will be kept. Replacing the reference clears previous authorizations. Verify the connection and select reads again.')))
  const tokenEnv=field(body,t('Nome da variável autorizada','Authorized variable name'),'tokenEnv')
  tokenEnv.placeholder='EF_CONNECTION_EXAMPLE'
  body.append(button(t('Substituir referência','Replace reference'),async()=>{
    if(!connectionVariable.test(tokenEnv.value))invalid(t('Use somente o nome da variável autorizada.','Use only the authorized variable name.'),tokenEnv)
    await api('connector.rebind',{id:connection.id,revision:connection.revision??null,tokenEnv:tokenEnv.value})
    await refresh()
    notice(t('Referência substituída. Verifique a conexão e selecione as leituras novamente.','Reference replaced. Verify the connection and select reads again.'))
  }))
}
function remoteConnection(){
  const t=connectionText,body=modal(t('Adicionar MCP remoto','Add remote MCP'))
  body.append(el('p',t('Informe o endpoint Streamable HTTP do servidor escolhido. Use HTTPS público, sem credenciais ou parâmetros. OAuth requer a mesma origem do servidor.','Enter the chosen Streamable HTTP endpoint. Use public HTTPS without credentials or query parameters. OAuth requires the server origin.')))
  const name=field(body,t('Nome','Name'),'name'),endpoint=field(body,'Endpoint HTTPS','endpoint')
  endpoint.placeholder='https://mcp.example.com/mcp'
  const auth=select(body,t('Autorização','Authorization'),[{id:'oauth',label:'OAuth'},{id:'env',label:t('Referência de ambiente','Environment reference')}])
  const tokenEnv=field(body,t('Nome da variável autorizada','Authorized variable name'),'tokenEnv')
  tokenEnv.placeholder='EF_CONNECTION_EXAMPLE'
  const help=el('p',t('Cadastre a referência em bindings no arquivo privado connection-profiles.json e defina a variável no ambiente da Factory. Nunca cole o valor aqui.','Add the reference to bindings in the private connection-profiles.json and set the variable in the Factory environment. Never paste the value here.'))
  const sample=el('pre',JSON.stringify({version:1,profiles:[],bindings:[{endpoint:'https://mcp.example.com/mcp',tokenEnv:'EF_CONNECTION_EXAMPLE'}]},null,2))
  append(body,help,sample)
  auth.onchange=()=>{tokenEnv.parentElement.hidden=help.hidden=sample.hidden=auth.value!=='env';tokenEnv.value=''};auth.onchange()
  body.append(button(t('Cadastrar servidor','Register server'),async()=>{
    if(!endpoint.value.trim())invalid(t('Informe o endpoint HTTPS.','Enter the HTTPS endpoint.'),endpoint)
    if(auth.value==='env'&&!connectionVariable.test(tokenEnv.value))invalid(t('Use somente o nome da variável autorizada.','Use only the authorized variable name.'),tokenEnv)
    const saved=await api('connector.save',{kind:'mcp',name:name.value.trim(),endpoint:endpoint.value.trim(),...(auth.value==='env'?{tokenEnv:tokenEnv.value}:{})})
    await refresh(false);manualConnection(saved)
  }))
}
function localProfiles(kind){
  const t=connectionText,body=modal(kind==='cli'?t('Contas CLI','CLI accounts'):t('Servidores MCP locais','Local MCP servers'))
  const example={id:'demo',kind,account:'demo-user',executable:kind==='cli'?'/opt/example/bin/account-client':'/opt/example/bin/mcp-server',args:[],cwd:'demo',env:[],...(kind==='cli'?{status:['auth','status','--json'],reads:[{name:'listIssues',args:['issues','list','--json']}]}:{})}
  body.append(el('p',t('No terminal, abra a pasta privada de dados já inicializada da Factory. Use apenas um executável confiável, fora dos projetos, com caminho absoluto sem links simbólicos. Mescle o exemplo ao registro existente e preserve os outros perfis.','In your terminal, open the initialized private Factory data directory. Use a trusted absolute executable outside projects without symbolic links. Merge the example into the existing registry and preserve other profiles.')))
  body.append(el('pre','umask 077\nmkdir -p connection-work/demo\nchmod 700 connection-work connection-work/demo\n${EDITOR:-vi} connection-profiles.json\nchmod 600 connection-profiles.json'))
  body.append(el('pre',JSON.stringify({version:1,profiles:[example],bindings:[]},null,2)))
  body.append(el('p',t('Adapte os exemplos no terminal. Use somente nomes EF_CONNECTION_* na lista env. O navegador nunca recebe executáveis ou argumentos do registro.','Adapt the examples in your terminal. Only EF_CONNECTION_* names are allowed in env. Executables and registry arguments stay out of the browser.')))
  if(kind==='cli')body.append(el('p',t('Faça login com o comando nativo do cliente no terminal, usando a mesma configuração privada. Exemplo fictício: account-client auth login. O status fixo deve retornar JSON com authenticated igual a true e account igual à conta cadastrada. A instalação sozinha não confirma a sessão.','Sign in using the native client in your terminal with the same private configuration. Fictional example: account-client auth login. The fixed status command must return JSON with authenticated set to true and account matching the registered account. Installation alone does not verify a session.')))
  const list=el('div');let sequence=0
  const load=async()=>{
    const current=++sequence;list.replaceChildren(el('p',t('Consultando registro…','Reading registry…')))
    let profiles
    try{profiles=await api('connector.profiles')}catch(error){if(error instanceof ObsoleteResponse)throw error;if(current===sequence)list.replaceChildren(el('p',t('Registro inválido. Confira o JSON, o proprietário, os caminhos e as permissões privadas.','Invalid registry. Check JSON, ownership, paths and private permissions.'),'error'));return}
    if(current!==sequence)return
    const items=profiles.filter(item=>item.kind===kind);list.replaceChildren()
    if(!items.length)list.append(el('p',t('Nenhum perfil disponível. Cadastre um perfil no terminal e atualize a lista.','No profiles available. Register one in your terminal and refresh.')))
    for(const item of items){
      const card=el('article',undefined,'card section'),label=item.profileId+' · '+item.account
      append(card,el('h3',label),el('p',item.connection?manualStatus(item.connection.status):t('Executável disponível · conta não verificada','Executable available · account unverified')))
      card.append(button(item.connection?t('Abrir conexão','Open connection'):t('Selecionar perfil','Select profile'),async()=>{
        const connection=item.connection||await api('connector.select',{profileId:item.profileId,revision:item.revision})
        if(current===sequence)manualConnection({...connection,kind,name:label,connection:{status:connection.status}})
      }));list.append(card)
    }
  }
  append(body,button(t('Atualizar perfis','Refresh profiles'),load),list)
  return load()
}
function manualStatus(status){
  const t=connectionText
  return ({connected:t('Acesso verificado','Access verified'),authorization_required:t('Aguardando autorização','Awaiting authorization'),unavailable:t('Indisponível · verifique a conta e reconecte','Unavailable · verify the account and reconnect'),not_verified:t('Ainda não verificado','Not verified yet')})[status]||t('Verificação necessária','Verification required')
}
function manualConnection(connection){
  const t=connectionText,body=modal(t('Conexão · ','Connection · ')+connection.name),local=connection.kind!=='mcp'
  const status=el('p',manualStatus(connection.connection?.status)),panel=el('div')
  let revision=connection.revision,sequence=0
  const request=async(action,input={})=>{
    const current=++sequence
    try{
      const value=await api('connector.'+action,{id:connection.id,...(action==='disconnect'&&!local?{}:{revision}),...input})
      if(current!==sequence)return null
      if(value.revision)revision=value.revision
      if(!local&&action!=='read')await refresh(false)
      return current===sequence?value:null
    }catch(error){
      if(error instanceof ObsoleteResponse)throw error
      if(current===sequence){status.textContent=t('Falha na conexão. Confira a configuração e reabra a conexão para verificar novamente.','Connection failed. Check the configuration and reopen the connection to verify again.');panel.replaceChildren();if(!local)await refresh(false)}
      return null
    }
  }
  const reads=(tools,selected)=>{
    panel.replaceChildren()
    if(!selected.length){panel.append(el('p',t('Nenhuma leitura autorizada.','No reads authorized.')));return}
    const tool=select(panel,t('Leitura autorizada','Authorized read'),selected.map(id=>({id,label:id}))),form=el('div'),output=el('pre')
    const render=()=>{
      sequence++;form.replaceChildren();output.textContent=''
      const selectedTool=tools.find(item=>item.name===tool.value),inputs=[]
      for(const item of selectedTool?.parameters||[]){
        const node=field(form,item.name+(item.required?' *':''),item.name,'',item.type==='integer'?'number':'text')
        if(item.type==='boolean')node.placeholder='true / false'
        inputs.push({item,node})
      }
      form.append(button(t('Executar leitura','Run read'),async()=>{
        const args={}
        for(const {item,node} of inputs){
          if(!node.value){if(item.required)invalid(t('Preencha este campo.','Complete this field.'),node);continue}
          if(item.type==='boolean'&&!['true','false'].includes(node.value))invalid(t('Use true ou false.','Use true or false.'),node)
          args[item.name]=item.type==='integer'?Number(node.value):item.type==='boolean'?node.value==='true':node.value
        }
        output.textContent=''
        const result=await request('read',{tool:tool.value,...(connection.kind==='cli'?{}:{arguments:args})})
        if(result)output.textContent=result.text
      }))
    }
    tool.onchange=render;append(panel,form,output);render()
  }
  const verify=async()=>{
    panel.replaceChildren();status.textContent=t('Verificando acesso e descobrindo leituras…','Verifying access and discovering reads…')
    const result=await request('connect');if(!result)return
    status.textContent=manualStatus(result.status)
    if(result.status==='authorization_required'){
      const link=el('a',t('Autorizar conexão','Authorize connection'),'button');link.href=result.authorizationUrl;link.target='_blank';link.rel='noopener noreferrer'
      append(panel,el('p',t('Abra o provedor e volte para verificar o acesso.','Open the provider and return to verify access.')),link);return
    }
    const tools=result.tools||[]
    if(!tools.length){panel.append(el('p',t('Nenhuma leitura compatível foi descoberta.','No compatible reads were discovered.')));return}
    panel.append(el('p',t('Autorize somente leituras conhecidas de servidores confiáveis. Descoberta e autorização não executam ferramentas.','Authorize only known reads from trusted servers. Discovery and authorization do not execute tools.')))
    const allowed=choices(panel,t('Leituras permitidas','Allowed reads'),tools.map(tool=>({id:tool.name,label:tool.name})),result.readTools||[])
    panel.append(button(t('Salvar leituras selecionadas','Save selected reads'),async()=>{
      const saved=await request('tools',{readTools:allowed()});if(saved)reads(tools,saved.readTools)
    }))
  }
  append(body,status,button(t('Testar / conectar','Test / connect'),verify),button(t('Desconectar','Disconnect'),async()=>{
    const result=await request('disconnect');if(!result)return
    if(local)await localProfiles(connection.kind);else{dialog.close();await refresh()}
  },'quiet'),panel)
  return verify
}
function connectionsPage(){
  view.append(button(connectionText('Adicionar conexão','Add connection'),addConnection),button(connectionText('Perfis MCP locais','Local MCP profiles'),()=>localProfiles('stdio'),'quiet'),button(connectionText('Contas CLI','CLI accounts'),()=>localProfiles('cli'),'quiet'))
  view.append(runtimeCard())
  const section=append(el('section',undefined,'card'),el('h2','Executor da Factory'))
  const saved=data.factoryRouting
  const names=[{id:'codex',label:'Codex'},{id:'claude',label:'Claude'},{id:'gemini',label:'Gemini · Antigravity'},{id:'openai-compatible',label:'OpenAI-compatible (Ollama / vLLM)'}]
  const provider=select(section,'Provedor principal',names,saved?.defaultProvider||data.defaultProvider||'codex')
  provider.name='routingProvider'
  const mode=select(section,'Modo de roteamento',[{id:'primary',label:'Somente o provedor principal'},{id:'mixed',label:'Misto com substituições por etapa'}],saved&&saved.mode!=='primary'?'mixed':'primary')
  mode.name='routingMode'
  const primaryModel=field(section,'Modelo principal (vazio usa o padrão do executor)','routingModel',saved?.defaultModel||'')
  section.append(el('p','Ao trocar o principal, as substituições anteriores são removidas. Escolha o modo misto para configurar novas substituições.','muted'))
  section.append(el('p','Para Claude, use claude auth login e desative o uso extra na conta. Para Gemini, entre na sua conta Google pelo agy. Para Ollama / vLLM, configure o endpoint local abaixo e use em qualquer etapa.'))
  view.append(section)
  const routingCard=append(el('section',undefined,'card'),el('h2','Roteamento por etapa'))
  routingCard.append(el('p','A disponibilidade não altera sua seleção. Uma etapa indisponível será bloqueada.','muted'),el('p','Herdar esforço preserva a política do projeto. Automático por etapa e risco solicita o cálculo automático mesmo com um esforço padrão fixado no projeto.','muted'),el('p',effortHelp,'muted'))
  if(saved)code(routingCard,'Defaults ativos da Factory por etapa',saved)
  const editor=advanced(routingCard,'Editar esforço e substituições por etapa')
  const routingResult=el('div'),routingActions=el('div',undefined,'actions')
  let generation=0
  const invalidate=()=>{generation++;routingResult.replaceChildren()}
  const rows=Object.entries(stageLabels).filter(([stage])=>stage!=='done').map(([stage,label])=>{
    const initial=saved?.stages?.[stage]
    const box=append(el('section',undefined,'card'),el('h3',label));editor.append(box)
    const worker=select(box,'Provedor da etapa',[{id:'',label:'Herdar principal'},...names],initial?.provider===provider.value?'':initial?.provider)
    worker.name='routingProvider-'+stage
    const model=field(box,'Modelo da etapa','routingModel-'+stage,initial?.model||'')
    const effort=select(box,'Esforço solicitado',[{id:'',label:'Herdar esforço'},{id:'auto',label:'Automático por etapa e risco'},{id:'default',label:'Padrão do executor'},...reasoningOptions],initial?.reasoning??'')
    effort.name='routingEffort-'+stage
    const reset=()=>{model.value='';effort.value=''}
    worker.onchange=()=>{reset();invalidate()}
    effort.onchange=model.oninput=invalidate
    return {stage,worker,model,effort,reset}
  })
  const syncMode=()=>{
    const primary=mode.value==='primary'
    for(const {worker,model,reset} of rows){
      if(primary&&worker.value&&worker.value!==provider.value){worker.value='';reset()}
      worker.parentElement.hidden=model.parentElement.hidden=primary
    }
    invalidate()
  }
  mode.onchange=syncMode
  provider.onchange=()=>{
    primaryModel.value='';mode.value='primary'
    for(const {worker,reset} of rows){worker.value='';reset()}
    syncMode()
  }
  primaryModel.oninput=invalidate
  syncMode()
  const readRouting=()=>{
    const stages={}
    const mixed=mode.value==='mixed'
    for(const {stage,worker,model,effort} of rows){
      const stageProvider=mixed?worker.value:''
      const stageModel=mixed?model.value.trim():''
      if(!effort.value&&!stageProvider&&!stageModel)continue
      stages[stage]={...(effort.value?{reasoning:effort.value}:{}),...(stageProvider?{provider:stageProvider}:{}),...(stageModel?{model:stageModel}:{})}
    }
    return {mode:mode.value,defaultProvider:provider.value,defaultModel:primaryModel.value.trim()||null,stages}
  }
  routingActions.append(button('Conferir roteamento',async()=>{
    invalidate()
    const token=generation,choices=readRouting(),fingerprint=JSON.stringify(choices)
    const current=()=>generation===token&&fingerprint===JSON.stringify(readRouting())
    let preview
    try{preview=await api('factory.routing.preview',choices)}catch(error){
      if(current()&&!(error instanceof ObsoleteResponse))notice(tr('Confira o provedor e o identificador do modelo.'),true)
      return
    }
    if(!current())return
    const box=append(el('section'),el('h3','Escolhas para novas atividades'),el('p',preview.digest,'path'))
    for(const item of preview.detected){
      box.append(el('p',item.provider+' · '+tr(item.status==='ready'?'Disponível':'Indisponível')+(item.reason?' · '+item.reason:'')))
    }
    const table=el('table'),head=el('tr')
    for(const label of ['Etapa','Provedor','Modelo solicitado','Esforço solicitado','Esforço enviado'])head.append(el('th',label))
    table.append(head)
    for(const [stage,spec] of Object.entries(preview.effectiveStages)){
      const row=el('tr')
      row.append(el('td',stageLabel(stage)),el('td',spec.provider),modelCell(spec.model,'Padrão do executor'),el('td',spec.reasoning),el('td',spec.appliedReasoning||'—'))
      table.append(row)
    }
    box.append(table,button('Confirmar roteamento exibido',async()=>{
      if(!current())return
      invalidate()
      try{await api('factory.routing.apply',{digest:preview.digest})}catch(error){
        if(!(error instanceof ObsoleteResponse))notice(tr('A prévia perdeu a validade. Confira novamente o roteamento.'),true)
        return
      }
      await refresh();notice('Defaults de roteamento aplicados na Factory.')
    }))
    routingResult.replaceChildren(box)
  }))
  if(saved){
    routingActions.append(button('Limpar roteamento por etapa',async()=>{
      await api('factory.routing.clear',{})
      await refresh();notice('Roteamento por etapa removido.')
    },'quiet'))
  }
  routingCard.append(routingActions,routingResult)
  view.append(routingCard)
  const localEndpoint=advanced(view,'Endpoint local / OpenAI-compatible (Ollama / vLLM)')
  const savedLocal=data.openaiCompatible||{}
  if(data.compatibleModel)localEndpoint.append(el('p',tr('Modelo efetivo da conexão')+' · '+data.compatibleModel,'muted'))
  const baseUrl=field(localEndpoint,'URL base (ex.: http://127.0.0.1:11434/v1)','openaiBaseUrl',savedLocal.baseUrl||'')
  const localModel=field(localEndpoint,'Modelo (ex.: qwen3:8b)','openaiModel',savedLocal.model||'')
  const apiKeyEnv=field(localEndpoint,'Variável de ambiente da chave (opcional)','openaiApiKeyEnv',savedLocal.apiKeyEnv||'')
  localEndpoint.append(el('p','Aceita HTTPS ou loopback (127.0.0.1 / localhost). Apenas o nome da variável da chave é salvo; o segredo nunca entra em logs ou overview.','muted'))
  localEndpoint.append(button('Salvar endpoint local',async()=>{
    await api('factory.openai-compatible',{baseUrl:baseUrl.value,model:localModel.value,apiKeyEnv:apiKeyEnv.value})
    await refresh();notice('Endpoint local salvo.')
  },'quiet'))
  const settings=data.localIntegrations||{codex:{mode:'isolated'},github:{mode:'isolated'}}
  const hasLocal=Object.values(settings).some(item=>item.mode==='local')
  append(view,el('p','Escolha como conectar seus serviços ao Engineer Factory. Recomendamos conectar as contas diretamente para manter o acesso independente do seu terminal.','connection-intro'))
  const current=el('div',undefined,'connection-status');current.setAttribute('role','status')
  for(const [service,label] of [['codex','Codex'],['github','GitHub']])current.append(el('span',label+': '+connectionLabel(data.connectionStatus?.[service]||{status:data.auth[service]})+' · '+(settings[service].mode==='local'?'ambiente local selecionado':'conexão própria')+(settings[service].account?' · '+settings[service].account:'')))
  for(const connector of data.connectors)current.append(el('span',connector.name+': '+connectionLabel(connector.connection)))
  current.append(button('Verificar Codex e GitHub',async()=>{await Promise.all(['codex','github'].map(kind=>api('auth.verify',{kind})));await refresh()},'quiet'))
  view.append(current)
  const options=el('fieldset',undefined,'connection-options');options.append(el('legend','Como você prefere configurar as conexões?'));view.append(options)
  const own=el('section',undefined,'card connection-option'),local=el('section',undefined,'card connection-option')
  const ownBody=el('div'),localBody=localIntegrationCard();ownBody.id='connection-own-controls';localBody.id='connection-local-controls'
  const choice=(card,title,label,value,description,body)=>{
    const header=el('div',undefined,'row between');header.append(el('h2',title));if(value==='isolated')header.append(el('span','Recomendado','connection-recommended'));card.append(header)
    const text=el('p',description,'muted');text.id='connection-description-'+value;card.append(text)
    const radio=el('input');radio.type='radio';radio.name='connection-mode';radio.value=value;radio.checked=value===(connectionModeChoice||(hasLocal?'local':'isolated'));radio.setAttribute('aria-controls',body.id);radio.setAttribute('aria-describedby',text.id)
    const row=el('label',undefined,'connection-choice');append(row,radio,el('span',label));append(card,row,body);options.append(card);return radio
  }
  const ownRadio=choice(own,'Conta do executor','Usar contas próprias','isolated','Melhor opção para o uso diário. Autorize cada serviço uma vez; os logins ficam salvos entre reinícios e podem ser renovados conforme as regras do provedor.',ownBody)
  const localRadio=choice(local,'Ambiente local','Explorar reaproveitamento local','local','Alternativa para quem já configurou o terminal. Depende das sessões locais; o Jira via plugin pode exigir uma conexão própria.',localBody)
  ownBody.append(el('p',data.auth.codex==='login_required'?'Selecione acima o executor padrão. Para usar Claude ou Gemini, faça login no CLI correspondente.':hasLocal?'Selecione a conexão própria do serviço antes de iniciar um novo login.':'Credenciais do executor presentes. A disponibilidade será confirmada ao executar uma etapa.','muted'))
  const actions=el('div',undefined,'actions')
  for(const [service,label,kind] of [['codex','Codex','codex'],['github','GitHub CLI','github']]){
    actions.append(settings[service].mode==='local'?button('Usar conexão própria · '+label,async()=>{await api('local.select',{service,mode:'isolated'});await refresh()},'quiet'):button(((data.connectionStatus?.[service]?.status||data.auth[service]||'login_required')==='login_required'?'Conectar ':'Reconectar ')+label,()=>login(kind),service==='codex'?'':'quiet'))
  }
  append(actions,button(data.connectors.some(c=>c.kind==='jira')?'Adicionar outra conexão Jira':'Conectar Jira MCP',()=>connectorForm('jira'),'quiet'),button('Adicionar outras integrações',addConnection,'quiet'));ownBody.append(actions)
  const updateChoice=()=>{ownBody.hidden=!ownRadio.checked;localBody.hidden=!localRadio.checked;own.classList.toggle('selected',ownRadio.checked);local.classList.toggle('selected',localRadio.checked)}
  ownRadio.onchange=()=>{connectionModeChoice='isolated';updateChoice()};localRadio.onchange=()=>{connectionModeChoice='local';updateChoice()};updateChoice()
  options.append(el('p','Escolher uma opção mostra seus controles. As conexões ativas só mudam quando você confirma a ação de cada serviço.','muted connection-choice-note'))
  if(data.connectors.length)view.append(el('h2','Integrações cadastradas','section'))
  data.connectors.forEach(connector=>{
    const card=el('article',undefined,'card section'),manual=connector.kind==='mcp'
    append(card,el('h3',connector.name),el('p',connector.endpoint||'GitHub CLI'),el('p',manual?manualStatus(connector.connection?.status):connectionLabel(connector.connection)),append(el('div',undefined,'actions'),button(connectionText('Verificar / autorizar','Verify / authorize'),()=>manual?manualConnection(connector)():configureConnection(connector)),manual?button(connectionText('Gerenciar leituras','Manage reads'),()=>manualConnection(connector),'quiet'):button('Ler tarefa',()=>readItem(connector),'quiet')))
    if(manual&&connector.tokenEnv&&!connectionVariable.test(connector.tokenEnv))card.append(button(connectionText('Recuperar referência de ambiente','Recover environment reference'),()=>rebindConnection(connector),'quiet'))
    view.append(card)
  })
  view.append(el('h2','Recursos opcionais','section'));decisionsCard()
}

function connectorForm(service='github'){const body=modal(service==='jira'?'Cadastrar Jira MCP':'Adicionar integração');const kind=select(body,'Serviço',[{id:'github',label:'GitHub CLI'},{id:'jira',label:'Jira MCP'},{id:'linear',label:'Linear MCP'}],service);const name=field(body,'Nome','name',service==='jira'?'Jira MCP':''),endpoint=field(body,'Endpoint MCP HTTPS (não é o link do site Jira)','endpoint',service==='jira'?'https://mcp.atlassian.com/v2/mcp':''),tokenEnv=field(body,'Variável de token (opcional; vazio usa OAuth)','tokenEnv');append(body,button('Adicionar',async()=>{await api('connector.save',{kind:kind.value,name:name.value,endpoint:endpoint.value,tokenEnv:tokenEnv.value});dialog.close();await refresh()}))}
function readItem(connector){if(connector.kind==='jira'&&connector.jiraSite)return readJira(connector);const body=modal('Ler tarefa · '+connector.name);const url=field(body,'Link da tarefa','url');const tool=select(body,'Ferramenta MCP (GitHub ignora)',connector.readTools.map(id=>({id,label:id})));const args=field(body,'Argumentos JSON da ferramenta','args','{}','textarea');append(body,button('Consultar',async()=>{const result=await api('connector.read',{id:connector.id,url:url.value,tool:tool.value,arguments:JSON.parse(args.value),includeReviews:true});code(body,'Conteúdo recebido',result);if(result.status!=='authorization_required'){body.append(button('Usar como objetivo',()=>taskForm({title:result.title||'Tarefa importada',goal:JSON.stringify(result,null,2)})));body.append(button('Registrar como feedback',()=>feedbackForm({origin:'manual',text:JSON.stringify(result,null,2),evidence:url.value}),'quiet'))}}))}
async function login(kind){
  await api('auth.start',{kind});const body=modal('Conectar '+kind),status=el('p','Aguardando autorização…'),instructions=el('div'),output=el('pre','Iniciando autenticação…');append(body,status,instructions,output)
  const generation=modalGeneration;let polling=false,last=''
  const timer=setInterval(()=>guard(async()=>{
    if(!dialog.open||generation!==modalGeneration){clearInterval(timer);return}if(polling)return;polling=true
    try{
      const result=await api('auth.inspect',{kind});if(!dialog.open||generation!==modalGeneration){clearInterval(timer);return}
      output.textContent=result.output||''
      const signature=JSON.stringify([result.authorizationUrl,result.deviceCode])
      if(signature!==last){last=signature;instructions.replaceChildren();if(result.authorizationUrl){const link=el('a','Abrir página de autorização','button');link.href=result.authorizationUrl;link.target='_blank';link.rel='noopener noreferrer';instructions.append(link);copyField(instructions,'Link',result.authorizationUrl)}if(result.deviceCode)copyField(instructions,'Código',result.deviceCode)}
      status.textContent=({running:'Aguardando autorização no navegador…',completed:'Login concluído. Verificando conexão…',failed:'Não foi possível concluir o login. Tente reconectar.',expired:'O código expirou. Inicie uma nova conexão.'})[result.status]||result.status
      if(result.status!=='running'){clearInterval(timer);if(result.status==='completed'){const check=await api('auth.verify',{kind});if(generation===modalGeneration)status.textContent=connectionLabel(check)}await refresh(false)}
    }finally{polling=false}
  }),1500)
}
dialog.addEventListener('close',()=>{clearNotice();modalGeneration++;delete dialog.dataset.taskId;if(location.hash==='#connections'){view.replaceChildren();connectionsPage()}})
document.querySelectorAll('.locale-switch button[data-locale]').forEach(btn=>{btn.onclick=()=>setLocale(btn.dataset.locale)})
syncChromeLocale()
$('#project').onchange=()=>{selectProject($('#project').value);renderPage()}
let improvementsRefresh = 0
$('#refresh').onclick=()=>guard(async()=>{
  if(location.hash!=='#improvements')return refresh(true,true)
  // A monitor read may supersede the overview without cancelling the user's
  // request for a report. Navigation and newer explicit requests still win.
  const request=++improvementsRefresh, page=viewGeneration
  await refresh(false,true)
  if(request===improvementsRefresh && page===viewGeneration && location.hash==='#improvements')renderPage()
})
window.onhashchange=()=>guard(async()=>{resetActivityFilters();await refresh(false);renderPage()})
await guard(async()=>{const response=await fetch('/api/session');token=(await response.json()).token;await refresh()
  const params=new URLSearchParams(location.search), requested=params.get('activity')
  const question=new URLSearchParams(location.hash.slice(1)).get('question') || ''
  if(requested){
    const task=data.tasks.find(item=>item.id===requested)
    if(task){
      await openTask(task)
      if(params.has('finding')){
        const panel=[...content.querySelectorAll('[data-finding]')].find(node=>node.dataset.finding===params.get('finding') && node.dataset.report===params.get('report'))
        if(panel){panel.open=true;const field=panel.querySelector('textarea');field.value=question.slice(0,4000);field.focus();dialog.dataset.dirty='true'}
        else notice('Este achado ou parecer mudou. Confira o relatório atual.',true)
      }
    }
    else notice('A atividade deste aviso já não está disponível.',true)
  }
})
// Serialize background reads; never replace an edited dialog with a polling result.
content.addEventListener('input',()=>{dialog.dataset.dirty='true'})
content.addEventListener('change',()=>{dialog.dataset.dirty='true'})
async function pollActivities(){
  const panel = dialog.open ? content.querySelector('[data-workspace-validation]') : null
  if(polling||(pendingActions&&!panel?.approving))return
  polling=true
  try{await guard(async()=>{
    if(!pendingActions)await refresh(false)
    if(dialog.open){
      const key=dialog.dataset.taskId,generation=modalGeneration;if(!key)return
      const revision = panel?.revision
      const progress=await api('task.progress',{id:key})
      if(!dialog.open||dialog.dataset.taskId!==key||generation!==modalGeneration)return
      if(panel?.isConnected&&panel.revision===revision)panel.observe(progress)
      if(pendingActions)return
      const card=data.tasks.find(task=>task.id===key)
      const organizationChanged=card&&(card.organization?.state??'active')!==dialog.dataset.taskOrganization
      const changed=organizationChanged||progress.status!==dialog.dataset.taskStatus||progress.stage!==dialog.dataset.taskStage||(progress.attempts!==undefined&&JSON.stringify([progress.attempts,progress.tokens])!==dialog.dataset.taskCounters)
      if(changed){
        if(dialog.dataset.dirty){
          if(!content.querySelector('[data-state-update]')){
            const panel=el('div',undefined,'callout');panel.dataset.stateUpdate=''
            append(panel,el('p','Esta atividade mudou em outro cliente. Seu rascunho foi preservado.'),button('Atualizar atividade e descartar rascunho',()=>inspect(key),'quiet'));content.querySelector('h2').after(panel)
          }
        }else{await inspect(key,{background:true});return}
      }
      const live=$('#live-task-progress')
      if(live){
        let current=progress.progress
        if(current===undefined){
          current=previousServerProgress.get(key)?.progress
          const event=progress.lastEvent
          if(progress.status==='running'&&current&&event?.type==='model'&&event.data.type==='activity'&&['command_execution','mcp_tool_call','web_search'].includes(event.data.itemType)){
            current.lastAction={kind:event.data.itemType,at:event.at,phase:'started'}
          }
        }else previousServerProgress.delete(key)
        live.textContent=tr(progressText(progress,current))
      }
      return
    }
    if(location.hash==='#tasks'){await loadPreviousServerProgress();updateActivityCards();return}
    if(location.hash==='#improvements'||$('#production-floor'))return
    const active=data?.tasks.some(task=>['running','queued'].includes(task.status))
    const canRefresh=!view.querySelector('input,textarea,select') && !view.contains(document.activeElement)
    if(active&&canRefresh)renderPage()
  })}finally{polling=false}
}

// Keep the periodic refresh for clocks, model events and older servers. A single
// outstanding wait wakes the same draft-safe refresh on saved stage transitions.
let watchingActivities = false
async function watchActivities(){
  if(watchingActivities || !data?.activityRevision)return
  watchingActivities = true
  let revision = data.activityRevision
  try {
    while(!document.hidden){
      const next = await api('activity.wait',{revision})
      if(!next.revision)return
      if(next.revision !== revision && data.activityRevision !== next.revision)await pollActivities()
      revision = next.revision
    }
  } catch {
    // The interval resumes monitoring after a network error or server restart.
  } finally { watchingActivities = false }
}
void watchActivities()
setInterval(async()=>{await pollActivities();void watchActivities()},4000)

function evidenceForm(task) {
  const copy = validationCopy
  const body = modal(copy('Evidência externa','External evidence'))
  const validation = task.handoff?.mergeValidation
  const checks = validation && validation.baseline === task.baseline ? validation.checks || [] : []
  const choices = checks.filter(item => item.kind === 'condition' ||
    (item.kind === 'local' && item.status !== 'not_applicable' && (item.id === 'eslint' || item.recipeDigest)))
  const target = choices.length ? select(body,copy('Item de validação','Validation item'),[
    {id:'',label:copy('Registro avulso','Unlinked evidence')},
    ...choices.map(item=>({id:item.id,label:validationLabel(item, task.handoff?.reviewStatus)})),
  ]) : null
  const category = select(body,copy('Categoria','Category'),['unit','integration','typecheck','openapi','lint','migration','provider','manual'].map(id=>({id,label:validationNames[id] ? validationLabel({id}) : id})))
  const status = select(body,copy('Resultado','Result'),[
    {id:'passed',label:copy('Passou','Passed')}, {id:'code',label:copy('Falhou no código','Code failed')},
    {id:'environment',label:copy('Ambiente interrompeu a execução','Environment interrupted the run')},
    {id:'not_started',label:copy('Não iniciou','Did not start')}, {id:'unknown',label:copy('Falhou com causa indeterminada','Failed with unknown cause')},
    {id:'pending',label:copy('Pendente','Pending')},
  ])
  const reference = field(body,copy('Identificador ou URL HTTPS da execução','Run ID or HTTPS run URL'),'reference')
  const suite = field(body,copy('Suíte (opcional)','Suite (optional)'),'suite')
  const environment = field(body,copy('Ambiente da execução (opcional)','Run environment (optional)'),'environment')
  const revision = field(body,copy('SHA testado (opcional)','Tested SHA (optional)'),'revision')
  const note = field(body,copy('Observações','Notes'),'note','','textarea')
  const covers = target ? field(body,copy('Confirmo que o resultado cobre todo o item selecionado','I confirm the result covers the entire selected item'),'coversItem','','checkbox') : null
  const selectedRecipeDigest = () => choices.find(item=>item.id===target?.value)?.recipeDigest
  if (target) {
    const recipe = el('p',undefined,'path')
    body.append(recipe)
    const update = () => {
      covers.checked = false; covers.parentElement.hidden = !target.value
      const expected = {eslint:'lint',isolated:'unit',integration:'integration',full:'unit',typecheck:'typecheck',openapi:'openapi'}[target.value]
      category.disabled = Boolean(expected)
      if (expected) category.value = expected
      const recipeDigest = selectedRecipeDigest()
      recipe.hidden = !recipeDigest
      recipe.textContent = recipeDigest ? copy('Digest da receita','Recipe digest')+' · '+recipeDigest : ''
    }
    target.onchange = update; update()
  }
  if (task.baseline) body.append(el('p',task.baseline,'path'))
  body.append(button(copy('Registrar para este diff','Record for this baseline'),async()=>{
    if (target?.value && !covers.checked) invalid(copy('Confirme o escopo do resultado.','Confirm the result covers the item.'),covers)
    const failed = !['passed','pending'].includes(status.value)
    const recipeDigest = selectedRecipeDigest()
    await api('task.evidence',{id:task.id,category:category.value,status:failed?'failed':status.value,
      ...(failed ? {failureKind:status.value} : {}),
      reference:reference.value,suite:suite.value,environment:environment.value,revision:revision.value,note:note.value,
      digest:target?.value ? validation.baseline : task.baseline,
      ...(target?.value ? {validationItemId:target.value,coversItem:true} : {}),
      ...(recipeDigest ? {recipeDigest} : {})})
    await inspect(task.id)
  }))
}

function decisionsCard(){
  const status=data.decisions||{enabled:false,mode:'shadow',operations:[],maxCallsPerTask:12,escalatedModel:''}
  const card=el('section',undefined,'card section');append(card,el('h2','OpenAI Decisions'),el('p',status.keyPresent?'Chave configurada ('+status.keySource+').':'Chave ainda não configurada.'),el('p',status.enabled?'Integração habilitada · '+status.mode:'Integração desabilitada'),el('p','Decisions auxilia classificações. Aprovações, perguntas e findings continuam sob controle humano. Somente o roteamento de modelo pode atuar automaticamente.','muted'))
  append(card,button('Configurar Decisions',()=>{
    const body=modal('OpenAI Decisions');const enabled=select(body,'Integração',[{id:'false',label:'Desabilitada'},{id:'true',label:'Habilitada'}],String(status.enabled));const mode=select(body,'Modo',[{id:'shadow',label:'Shadow: somente observar'},{id:'active',label:'Ativo: permitir escalada de modelo'}],status.mode);const escalated=field(body,'Modelo para escalada (opcional)','escalated',status.escalatedModel);const budget=field(body,'Limite de consultas por tarefa','decisionBudget',status.maxCallsPerTask,'number');
    const names={model_routing:'Roteamento de modelo',planning_resolution:'Perguntas (sob demanda)',review_duplicates:'Findings duplicados (sob demanda)',execution_blocker:'Bloqueios (sob demanda)',qna_reuse:'Reaproveitamento de evidência de QnA'};const choices=Object.entries(names).map(([id,label])=>{const input=el('input');input.type='checkbox';input.checked=status.operations.includes(id);const row=el('label',label);row.prepend(input);body.append(row);return {id,input}})
    body.append(button('Salvar configuração',async()=>{await api('decisions.configure',{enabled:enabled.value==='true',mode:mode.value,operations:choices.filter(x=>x.input.checked).map(x=>x.id),escalatedModel:escalated.value.trim(),maxCallsPerTask:Number(budget.value)});dialog.close();await refresh()}))
  }),button('Adicionar / substituir chave',()=>{
    const body=modal('Chave OpenAI Decisions');const key=field(body,'API key','decisionKey','','password');key.autocomplete='new-password';append(body,el('p','Armazenada apenas no diretório privado local. Não será devolvida pela API nem incluída nos prompts. Não há importação automática do ambiente antigo.','muted'),button('Salvar chave',async()=>{const value=key.value;key.value='';await api('decisions.key',{key:value});dialog.close();await refresh()}))
  },'quiet'),button('Verificar Decisions (consulta à API)',async()=>{const result=await api('decisions.verify');const body=modal('Verificação Decisions');code(body,'Resultado da consulta sintética',result)},'quiet'),button('Remover chave local',async()=>{const note=window.prompt('Digite REMOVER para apagar somente a chave local de Decisions:');if(note==='REMOVER'){await api('decisions.key',{remove:true});await refresh()}},'danger'))
  card.append(button('Calibrar avaliações com exemplos humanos',()=>calibrationForm(),'quiet'))
  if(status.verification)code(card,'Última verificação',status.verification)
  view.append(card)
}

function gitPrepareForm(){
  const p=project(),body=modal('Preparar revisão Git isolada');append(body,el('p','Busca as branches em armazenamento próprio e fixa os SHAs. Não altera seu checkout.'))
  const base=field(body,'Branch base','base',p.baseBranch||'develop'),head=field(body,'Branch de trabalho / revisão','head',p.baseBranch||'develop')
  body.append(button('Buscar e fixar revisões',async()=>{const record=await api('git.prepare',{projectId:p.id,baseBranch:base.value,headBranch:head.value});code(body,'Revisões fixadas',record);body.append(button('Criar ambiente desses SHAs',async()=>{await api('git.checkout',{snapshotId:record.id,digest:record.digest});dialog.close();await refresh()}))}))
}
function lifecycleActions(body,task,result,next=body){
  const active=['awaiting_findings_decision','awaiting_artifacts','awaiting_artifact_approval','recovery_required','ready_for_manual_review'].includes(task.status)
  const group=active?append(next,el('section')):advanced(body,'Planejamento, evidências e entrega')
  if(task.status==='draft'&&task.dependencies.length&&!task.plan)group.append(button('Preparar integração das dependências',async()=>{const record=await api('dependencies.prepare',{taskId:task.id});const view=modal('Integrar dependências revisadas');code(view,'Alterações e fontes',record);view.append(button('Aprovar integração',async()=>{const note=window.prompt('Autorize estas alterações das dependências:');if(note){await api('dependencies.approve',{id:record.id,digest:record.digest,note});await inspect(task.id)}}))},'quiet'))
  const utilities=active?advanced(group,'Outras ações da atividade'):group
  if(result.review)code(utilities,'Proveniência da revisão',result.review)
  utilities.append(button('Relatório e handoff',async()=>{const data=await api('task.report',{id:task.id});const output=modal('Relatório da atividade');code(output,'Ciclos, evidências e decisões',data)},'quiet'))
  if(configuredFocusedModes(task).length){
    utilities.append(button('Executar testes focados',()=>focusedTestsForm(task),'quiet'))
  }
  if(task.focusedTests?.length)code(utilities,'Testes focados registrados ('+task.focusedTests.length+')',task.focusedTests)
  if(['awaiting_plan_approval','revision_required','awaiting_answers'].includes(task.status)&&task.target==='workspace')group.append(button('Revisar plano',async()=>{const note=window.prompt('Descreva a alteração de escopo para o novo plano:');if(note){await api('task.revise-plan',{taskId:task.id,digest:task.plan?.digest,note,continue:true});await inspect(task.id)}},'quiet'))
  if(task.currentResearch)group.append(button('Interromper investigação',async()=>{await api('question.cancel',{taskId:task.id});await inspect(task.id)},'danger'))
  for(const question of result.checkpoints||[]){
    const card=el('section',undefined,'card');append(card,el('strong',question.text));code(card,'Evidências e resolução',question)
    if(question.status==='open'&&task.status==='awaiting_answers'){
      card.append(button('Investigar pergunta',async()=>{const followup=window.prompt('Complemento da investigação (opcional):');if(followup!==null){await api('question.research',{taskId:task.id,questionId:question.id,followup});await inspect(task.id)}}))
      const kind=select(card,'Tipo da resolução',[{id:'operator_decision',label:'Decisão humana'},{id:'source_fact',label:'Fato comprovado nas fontes'}]);const note=field(card,'Resposta / justificativa','resolution','','textarea')
      card.append(button('Reaproveitar investigação anterior',()=>reuseQuestionForm(task,question),'quiet'))
      card.append(button('Resolver pergunta',async()=>{await api('question.resolve',{taskId:task.id,questionId:question.id,kind:kind.value,note:note.value,continue:true});await inspect(task.id)}))
    }group.append(card)
  }
  if(task.status==='awaiting_findings_decision'){
    const triage=advanced(group,'Decidir apontamentos individualmente');const findings=pendingFindings(task);const clusters=[...new Set(findings.map(item=>item.rootCauseKey||item.id))].map(key=>({id:key,label:findings.filter(item=>(item.rootCauseKey||item.id)===key).map(item=>item.title).join(' / ')}));const selectClusters=choices(triage,'Causas e apontamentos selecionados',clusters,[]);const selected=()=>findings.filter(item=>selectClusters().includes(item.rootCauseKey||item.id)).map(item=>item.id);const decision=select(triage,'Decisão sobre selecionados',[{id:'remediate',label:'Corrigir'},{id:'accept',label:'Aceitar com ressalva'},{id:'false_positive',label:'Falso positivo'},{id:'out_of_scope',label:'Fora do escopo'}]);const note=field(triage,'Justificativa da triagem','triage','','textarea')
    triage.append(button('Aplicar decisão aos selecionados',async()=>{
      const ids=new Set(selected())
      const items=findings.filter(item=>ids.has(item.id))
      if(decision.value==='remediate'&&needsFindingScope(task,items))return findingScopeForm(task,items,note.value)
      await submitFindingDecision(result,items,decision.value,note.value)
    }))
  }
  if(task.target==='workspace'&&task.plan?.approval&&!['running','queued','awaiting_changes_approval','awaiting_artifact_approval'].includes(task.status)){
    if(task.status==='awaiting_artifacts' && task.plan.externalArtifacts?.length)group.append(button('Conferir arquivo gerado na worktree',()=>generatedArtifactForm(task)))
    ;(task.status==='awaiting_artifacts'?group:utilities).append(button('Importar artefato externo',()=>artifactForm(task),'quiet'))
    utilities.append(button('Registrar falha de validação',()=>validationFailureForm(task),'quiet'))
    utilities.append(button('Promover decisão ao contexto',()=>contextForm(task),'quiet'))
  }
  for(const item of result.artifacts||[])if(item.status==='pending'&&task.pendingArtifact===item.id){
    code(group,'Artefato pendente',item);group.append(button('Revisar importação '+item.path,async()=>{const response=await api('task.inspect',{id:task.id});const proposal=response.proposals.find(p=>p.id===item.proposalId);const view=modal('Aprovar artefato');code(view,'Proveniência',item);code(view,'Alteração exata',proposal);view.append(button('Aprovar e importar',async()=>{const note=window.prompt('Motivo da aprovação deste artefato:');if(note){await api('artifact.approve',{id:item.id,digest:item.digest,proposalDigest:proposal?.digest||null,note});await inspect(task.id)}}))}))
  }
  for(const proposal of result.proposals||[]){
    if(proposal.status==='applied'&&proposal.target==='workspace'&&!['running','queued','awaiting_changes_approval','awaiting_artifact_approval'].includes(task.status))utilities.append(button('Propor reversão: '+proposal.title,async()=>{const note=window.prompt('Motivo da reversão:');if(note){await api('proposal.reverse',{id:proposal.id,note});await inspect(task.id)}},'quiet'))
    if(['recovery_required','applying'].includes(proposal.status)&&proposal.target==='workspace')group.append(button('Recuperar aplicação interrompida',async()=>{const view=await api('proposal.recover',{id:proposal.id});const target=modal('Recuperação');code(target,'Estado dos arquivos',view);for(const [action,label] of [['finish','Concluir aplicação'],['rollback','Desfazer aplicação parcial']])target.append(button(label,async()=>{const note=window.prompt('Justifique a recuperação sobre este estado:');if(note){await api('proposal.recover',{id:proposal.id,digest:view.digest,action,note});await inspect(task.id)}}))},'quiet'))
  }
  if (task.target==='workspace' && task.plan?.approval && ['queued','running'].includes(task.status) && ['quality','review','understanding'].includes(task.stage)) {
    if (result.earlyCommitStatus==='running') group.append(el('p','Preparando o plano de commit durante a revisão.'))
    else if (result.earlyCommitStatus==='waiting') group.append(el('p','Plano de commit preparado. Aguardando a conclusão da revisão.'))
    else group.append(button('Preparar commits durante a revisão',()=>deliveryForm(task,'commits')))
  }
  if(task.status==='ready_for_manual_review'&&task.target==='workspace'){group.append(button('Preparar commits com o agente',()=>deliveryForm(task,'commits')),button('Preparar rascunho de PR',()=>deliveryForm(task,'pr'),'quiet'));if(task.commitPlanning?.groups?.length&&!task.commitPlanning.deliveryId)renderCommitPlan(group,task.commitPlanning);if(task.commitPlanning?.questions?.length){for(const question of task.commitPlanning.questions)group.append(el('p',question));group.append(button('Responder e preparar commits',()=>deliveryForm(task,'commits')))}if(task.prDraft){code(group,'Rascunho de PR',task.prDraft.title+'\n\n'+task.prDraft.body);group.append(button('Salvar pr-description.md',()=>savePrDraft(task),'quiet'))}}
  for(const delivery of result.deliveries||[]){
    if(delivery.status==='pending'){
      const panel=renderCommitPlan(group,delivery);group.prepend(panel)
      if(delivery.hooks?.files?.length)code(panel,'Arquivos vinculados à aprovação dos hooks',delivery.hooks.files)
      if(delivery.hooks?.missingSetup){
        panel.append(el('p','Prepare os hooks no checkout principal e gere um novo plano. '+(delivery.hooks.missingHelpers||[]).join(', '),'stop-reason'))
        continue
      }
      const note=field(panel,'Observação da aprovação','commitApprovalNote','Aprovo os commits exibidos e a execução dos hooks do projeto.','textarea')
      panel.append(button('Aprovar commits e hooks',async()=>{if(!note.value.trim())invalid('Registre a aprovação.',note);await api('git.commit',{id:delivery.id,digest:delivery.digest,hooksAuthorized:true,note:note.value});await inspect(task.id)}))
    }else code(group,'Plano de commits · '+delivery.status,delivery)
    if(delivery.status==='failed')group.append(button('Resolver falha e replanejar',()=>replanCommits(delivery),'quiet'))
    if(delivery.status==='completed')group.append(button('Enviar branch ao GitHub',()=>publishForm(delivery),'quiet'))
  }

  for(const publication of result.publications||[])if(publication.status==='published')group.append(button('Preparar PR para publicação',()=>prForm(publication),'quiet'))
  for(const pr of result.pullRequests||[]){code(group,'PR preparado',pr);if(pr.status==='pending')group.append(button('Autorizar publicação do PR draft',async()=>{const note=window.prompt('Autorize explicitamente a criação do PR draft exibido:');if(note){await api('pr.publish',{id:pr.id,digest:pr.digest,note});await inspect(task.id)}}))}
  for(const publication of result.publications||[])if(publication.status==='pending'){code(group,'Publicação pendente',publication);group.append(button('Autorizar push deste commit',async()=>{const note=window.prompt('Autorize explicitamente o envio para o remoto e branch exibidos:');if(note){await api('git.publish',{id:publication.id,digest:publication.digest,note});await inspect(task.id)}}))}
}
function pendingFindings(task) {
  const disposed=new Set((task.findingDecisions||[])
    .filter(item=>item.baseline===task.baseline && item.decision!=='remediate')
    .flatMap(item=>item.ids))
  return (task.results.at(-1)?.result.findings||[]).filter(item=>!disposed.has(item.id))
}
async function submitFindingDecision(result,findings,decision,note,whole=false) {
  const {task,operatorDigest}=result
  if(operatorDigest && (await api('task.inspect',{id:task.id})).operatorDigest!==operatorDigest){
    invalid(validationCopy('A atividade mudou. Reabra a atividade antes de decidir.','The activity changed. Reopen the activity before deciding.'))
  }
  if(whole && findings.length===(task.results.at(-1)?.result.findings||[]).length){
    await api('task.findings',{id:task.id,decision,note})
  }else{
    await api('findings.select',{taskId:task.id,ids:[...new Set(findings.map(item=>item.id))],decision,note})
  }
  await inspect(task.id)
}
function reviewFindingDecision(task) {
  return task.results.at(-1)?.stage!=='validation.failure' && task.plan?.approval && ['quality','review'].includes(task.stage)
}
function findingScopeHold(task,findings) {
  const hold=task.automaticHoldContext
  if(!reviewFindingDecision(task) || !task.automaticHold ||
      hold?.kind!=='finding_scope' || !hold.digest || hold.message!==task.automaticHold)return null
  // The stored digest covers the original mandatory selection, not a later subset.
  const required=task.results.at(-1)?.result.findings.filter(item=>item.severity==='required')||[]
  return required.length && required.length===findings.length && required.every((item,index)=>item.id===findings[index].id) ? hold : null
}
function needsFindingScope(task,findings) {
  return Boolean(findingScopeHold(task,findings)) || reviewFindingDecision(task) && findings.some(item =>
    item.repairPaths?.some(path => !task.plan.paths?.includes(path) || task.plan.documentation?.other?.paths?.includes(path) ||
      (item.remediationSkill === 'repo-openapi-docs') !== Boolean(task.plan.documentation?.openApi?.paths?.includes(path))))
}
async function findingScopeForm(task,findings,note) {
  const hold=findingScopeHold(task,findings)
  const ids=[...new Set(findings.map(item=>item.id))]
  const input={taskId:task.id,ids}
  const preview=await api('findings.scope-preview',input)
  if(hold && preview.digest!==hold.digest)invalid(validationCopy('O escopo da correção mudou. Reabra a atividade antes de decidir.','The correction scope changed. Reopen the activity before deciding.'))
  const body=modal('Revisar escopo da correção')
  body.append(literal('p',preview.digest,'path'))
  for(const [stage,items] of Object.entries(preview.routes)) {
    if(items.length)code(body,stageLabels[stage]||stage,items.map(item=>item.title+' · '+item.path))
  }
  code(body,'Arquivos acrescentados',preview.added)
  const reason=field(body,'Motivo da decisão','reason',note,'textarea')
  body.append(button('Aprovar escopo e corrigir',async()=>{
    await api('findings.scope-approve',{...input,digest:preview.digest,note:reason.value})
    await inspect(task.id)
  }))
}
function generatedArtifactForm(task) {
  const body=modal('Conferir arquivo gerado na worktree')
  const options=task.plan.externalArtifacts.filter(item=>!task.externalArtifacts?.some(record=>record.path===item.path && record.status==='applied')).map(item=>({id:item.path,label:item.path}))
  const reservation=select(body,'Caminho reservado',options)
  const path=field(body,'Caminho real relativo à worktree','path',reservation.value)
  reservation.onchange=()=>{path.value=reservation.value}
  const provenance=field(body,'Procedimento de geração','provenance','')
  const reference=field(body,'Referência da evidência','reference','')
  body.append(button('Conferir conteúdo e caminho',async()=>{
    const input={taskId:task.id,reservedPath:reservation.value,path:path.value,provenance:provenance.value,reference:reference.value}
    const preview=await api('artifact.path-preview',input)
    const review=modal('Aprovar arquivo gerado')
    code(review,'Reserva, caminho e conteúdo',preview)
    const note=field(review,'Motivo da aprovação','note','')
    review.append(button('Aprovar e registrar geração',async()=>{
      const updated=await api('artifact.path-approve',{...input,digest:preview.digest,note:note.value})
      if(updated.status==='draft')await api('task.start',{id:task.id})
      await inspect(task.id)
    }))
  }))
}
function artifactForm(task){const body=modal('Importar artefato gerado pelo operador');const source=field(body,'Arquivo externo','source',''),path=field(body,'Caminho de destino aprovado','path',''),provenance=field(body,'Gerador e procedimento usado','provenance','','textarea'),reference=field(body,'Referência da evidência','reference','');body.append(button('Preparar diff de importação',async()=>{await api('artifact.import',{taskId:task.id,source:source.value,path:path.value,provenance:provenance.value,reference:reference.value});await inspect(task.id)}))}
function validationFailureForm(task){const body=modal('Falha de validação externa');const reference=field(body,'Referência CI / operador','reference',''),title=field(body,'Falha observada','title',''),recommendation=field(body,'Correção solicitada','recommendation','','textarea'),paths=field(body,'Arquivos aprovados afetados (um por linha)','paths','','textarea');body.append(button('Registrar para triagem',async()=>{await api('validation.failure',{taskId:task.id,digest:task.baseline,reference:reference.value,failures:[{title:title.value,recommendation:recommendation.value,paths:paths.value.split('\n').filter(Boolean)}]});await inspect(task.id)}))}
function contextForm(task){const body=modal('Promover contexto com autorização');const note=field(body,'Decisão ou conhecimento estável','note','','textarea'),paths=field(body,'Fontes que sustentam a afirmação (uma por linha)','paths','','textarea');body.append(button('Autorizar promoção',async()=>{await api('context.promote',{taskId:task.id,kind:'decision',note:note.value,paths:paths.value.split('\n').filter(Boolean)});await inspect(task.id)}))}
function renderCommitPlan(parent,plan){
  const panel=el('section',undefined,'card section');panel.dataset.commitPlan=''
  const count=(plan.groups||[]).reduce((total,group)=>total+group.paths.length,0)
  append(panel,el('h3','Plano de commits · '+plan.groups.length+' commits · '+count+' arquivos'),el('p','Confira a ordem, as mensagens e os arquivos. Os commits serão criados somente após sua aprovação.'))
  const list=el('ol')
  for(const group of plan.groups||[]){
    const item=el('li')
    const message=el('strong',undefined,'message')
    message.style.overflowWrap='anywhere'
    message.textContent=group.message
    append(item,message,group.reason?el('p',group.reason):null)
    const files=advanced(item,'Arquivos deste commit ('+group.paths.length+')')
    const paths=el('ul')
    for(const path of group.paths)paths.append(literal('li',path,'path'))
    files.append(paths)
    list.append(item)
  }
  panel.append(list)
  if(plan.excluded?.length){append(panel,el('h4','Arquivos excluídos'));for(const item of plan.excluded)panel.append(el('p',item.path+' — '+item.reason))}
  if(plan.summary)code(panel,'Contexto e verificações do planejamento',plan.summary)
  parent.append(panel);return panel
}
function configuredFocusedModes(task){
  const current=task.target==='workspace'&&task.projectId
    ? data.projects.find(item=>item.id===task.projectId)??task.project
    : task.project
  return ['isolated','integration'].filter(mode=>current?.testRecipes?.[mode])
}
function focusedTestsForm(task){
  const body=modal('Testes focados (isolado / integração)')
  const available=configuredFocusedModes(task).map(id=>({id,label:validationLabel({id})}))
  const mode=select(body,'Modo de execução',available,available[0]?.id||'isolated')
  const triageProviders=[{id:'',label:'Padrão da etapa test-triage'},{id:'openai-compatible',label:'OpenAI-compatible (Ollama / vLLM)'},{id:'codex',label:'Codex'},{id:'gemini',label:'Gemini (agy)'},{id:'claude',label:'Claude'}]
  const triageProvider=select(body,'Modelo para triagem de falhas (só executa se falhar)',triageProviders,'')
  const triageReasoning=select(body,'Esforço da triagem',[{id:'',label:'Padrão da etapa'},{id:'default',label:'Padrão do executor'},...reasoningOptions],'')
  body.append(el('p',effortHelp,'muted'))
  const runTriage=el('input');runTriage.type='checkbox';runTriage.checked=true
  body.append(append(el('label','Resumir falhas via IA se os testes falharem (se passar: 0 tokens)'),runTriage))
  const previewBox=el('div',undefined,'section')
  body.append(button('Gerar preview dos testes',async()=>{
    const preview=await api('task.tests.preview',{id:task.id,mode:mode.value})
    previewBox.replaceChildren()
    code(previewBox,'Comando, arquivos focados e digest',preview)
    let confirmBox=null
    if(preview.requiresDependencyConfirmation){
      if(preview.prerequisites)previewBox.append(el('p','Pré-requisitos: '+preview.prerequisites,'callout'))
      confirmBox=el('input');confirmBox.type='checkbox';confirmBox.name='confirmDependenciesReady'
      previewBox.append(append(el('label','Confirmo que Docker, banco e serviços locais estão rodando'),confirmBox))
    }
    previewBox.append(button('Executar testes agora',async()=>{
      if(confirmBox&&!confirmBox.checked)invalid('Confirme que os serviços locais estão rodando antes de executar testes de integração.',confirmBox)
      const outcome=await api('task.tests.run',{
        id:task.id,mode:preview.mode,digest:preview.digest,
        confirmDependenciesReady:Boolean(confirmBox?.checked),
        runTriage:runTriage.checked,
        ...(triageProvider.value?{triageProvider:triageProvider.value}:{}),
        ...(triageReasoning.value?{triageReasoning:triageReasoning.value}:{}),
      })
      previewBox.replaceChildren(badge(outcome.status==='passed'?'completed':'failed'),code(previewBox,'Resultado dos testes focados',outcome),button('Voltar para a atividade',()=>inspect(task.id),'quiet'))
    }))
  },'quiet'),previewBox)
}
function deliveryForm(task,kind){
  const body=modal(kind==='commits'?'Preparar commits':'Preparar rascunho de PR')
  append(body,el('p','O agente analisará a worktree desta atividade e apresentará uma proposta. A execução depende da sua aprovação.'))
  const notes=field(body,'Orientações ou respostas às dúvidas (opcional)','deliveryNotes','','textarea')
  if(task.commitPlanning?.questions?.length&&kind==='commits')for(const question of task.commitPlanning.questions)body.append(el('p',question))
  body.append(button('Analisar e preparar',async()=>{body.append(el('p','Analisando a worktree…','muted'));await api(kind==='commits'?'git.suggest':'pr.draft',{taskId:task.id,notes:notes.value});await inspect(task.id)}))
  if(kind==='commits'&&task.commitPlanning)body.append(button('Refazer análise',async()=>{body.append(el('p','Analisando a worktree…','muted'));await api('git.suggest',{taskId:task.id,notes:notes.value,refresh:true});await inspect(task.id)}))
  if(kind==='commits')advanced(body,'Preparação manual').append(button('Definir grupos manualmente',()=>manualCommitForm(task),'quiet'))
}
async function savePrDraft(task){const proposal=await api('pr.draft-file-preview',{taskId:task.id});const body=modal('Salvar pr-description.md');code(body,validationCopy('Arquivo proposto','Proposed file'),proposal.changes,literal);body.append(button('Aprovar e salvar Markdown',async()=>{await api('pr.save-draft',{taskId:task.id,digest:proposal.digest,note:'Aprovo salvar o Markdown exibido.'});await inspect(task.id)}))}
async function replanCommits(delivery){
  const packet=await api('git.replan-preview',{id:delivery.id});const body=modal('Replanejar commits restantes')
  append(body,el('p',packet.error),el('p','Confira as alterações. Os commits já criados serão preservados; somente o staging dos arquivos exibidos será desfeito.'))
  code(body,'Diff e commits atuais',packet);body.append(el('p','A correção pelo agente usa o executor atual, fica limitada aos arquivos aprovados e passa novamente por aprovação e revisões.'));const note=field(body,'Confirmação da inspeção e correção','replanNote','','textarea')
  body.append(button('Propor correção da falha nesta atividade',async()=>{if(!note.value.trim())invalid('Registre o que precisa corrigir.',note);await api('git.correct-hook',{id:delivery.id,digest:packet.digest,acceptRuntime:true,note:note.value});await inspect(packet.taskId)}));body.append(button('Confirmar estado e preparar novo plano',async()=>{if(!note.value.trim())invalid('Registre o que foi conferido.',note);const task=await api('git.replan',{id:delivery.id,digest:packet.digest,note:note.value});deliveryForm(task,'commits')}))
}
function manualCommitForm(task){const body=modal('Planejar commits revisáveis');append(body,el('p','Distribua todos os arquivos alterados em grupos sem sobreposição. O planejamento não faz staging nem commit.'));const groups=[];const add=()=>{const group=el('div',undefined,'card');const message=field(group,'Mensagem do commit','message','','textarea'),paths=field(group,'Arquivos deste commit (um por linha)','paths','','textarea');groups.push({message,paths});body.append(group)};add();body.append(button('Adicionar grupo',add,'quiet'));body.append(button('Preparar plano de commits',async()=>{await api('git.plan',{taskId:task.id,groups:groups.map(item=>({message:item.message.value,paths:item.paths.value.split('\n').filter(Boolean)}))});await inspect(task.id)}))}
function publishForm(delivery){const body=modal('Enviar branch ao GitHub');const remote=field(body,'Remoto de destino (HTTPS ou SSH)','remote',''),branch=field(body,'Branch de destino','branch','');body.append(button('Preparar aprovação do push',async()=>{await api('git.publish-plan',{deliveryId:delivery.id,remote:remote.value,branch:branch.value});await inspect(delivery.taskId)}))}

function prForm(publication){const body=modal('Preparar PR draft');const draft=data.tasks.find(item=>item.id===publication.taskId)?.prDraft;const title=field(body,'Título do PR','title',draft?.title||''),description=field(body,'Descrição revisada','body',draft?.body||'','textarea'),base=field(body,'Branch de destino','base',data.tasks.find(item=>item.id===publication.taskId)?.baseBranch||data.tasks.find(item=>item.id===publication.taskId)?.reviewProvenance?.baseBranch||project().baseBranch||'develop');body.append(button('Preparar aprovação do PR',async()=>{await api('pr.plan',{publicationId:publication.id,title:title.value,body:description.value,baseBranch:base.value});await inspect(publication.taskId)}))}

async function reuseQuestionForm(task,question){const body=modal('Reaproveitar evidência de pergunta');const source=select(body,'Atividade anterior',data.tasks.filter(item=>item.projectId===task.projectId&&item.id!==task.id).map(item=>({id:item.id,label:item.title})));const holder=el('div');body.append(holder);const load=async()=>{holder.replaceChildren();if(!source.value)return;const record=await api('task.inspect',{id:source.value});const candidates=(record.checkpoints||[]).filter(item=>item.text===question.text&&item.research.length);const selected=select(holder,'Pergunta com evidência',candidates.map(item=>({id:item.id,label:item.text})));holder.append(button('Verificar evidência para reaproveitamento',async()=>{await api('question.reuse',{taskId:task.id,questionId:question.id,sourceTaskId:source.value,sourceQuestionId:selected.value});await inspect(task.id)}))};source.onchange=()=>guard(load);await load()}
function calibrationForm(){const body=modal('Calibração Decisions');const records=data.tasks.flatMap(task=>(task.decisionAssessments||[]).filter(item=>item.choice).map(item=>({...item,taskTitle:task.title})));const selected=select(body,'Avaliação',records.map(item=>({id:item.id,label:item.taskTitle+' · '+item.operation+' · '+item.choice})));const expected=field(body,'Classificação correta','expected',''),note=field(body,'Justificativa humana','note','','textarea');body.append(button('Registrar exemplo e medir',async()=>{const record=await api('decisions.calibrate',{labels:[{id:selected.value,expected:expected.value,note:note.value}]});code(body,'Resultado da amostra',record)}))}

function serviceTierField(parent,name,value){
  const node=select(parent,'Velocidade do Codex',[
    {id:'',label:'Herdar velocidade'}, {id:'default',label:'Padrão do Codex'}, {id:'fast',label:'Fast'},
  ],value)
  node.name=name
  return node
}

function previewServiceTier(provider, requestedServiceTier) {
  const serviceTierApplied = provider === 'codex'
  return {
    requestedServiceTier,
    serviceTier: serviceTierApplied ? requestedServiceTier ?? 'default' : null,
    serviceTierApplied,
  }
}

function serviceTierLabel(record){
  if(record.serviceTierApplied===false){
    if(!record.requestedServiceTier)return 'Não se aplica'
    const choice=record.requestedServiceTier==='fast'?'Fast':'Padrão do Codex'
    return tr('Não aplicado')+' · '+tr(choice)
  }
  if(record.serviceTier==='fast')return 'Fast'
  if(record.serviceTier==='default')return 'Padrão do Codex'
  return '—'
}

function readModelSettings(model, reasoning, tier) {
  const modelId = model.value.trim()
  return {
    ...(modelId ? { model: modelId } : {}),
    ...(reasoning.value ? { reasoning: reasoning.value } : {}),
    ...(tier.value ? { serviceTier: tier.value } : {}),
  }
}

function compatiblePreviewModel(provider, model, primary) {
  // Keep the browser overlay for unsaved input aligned with modelProviderHint in model-policy.mjs.
  const hints = [
    ['gemini', /^gemini(?:$|-|\.)/i],
    ['claude', /^(?:claude(?:$|-|\.)|haiku(?:$|-)|sonnet(?:$|-)|opus(?:$|-))/i],
    ['codex', /^(?:gpt-|o[134](?:$|-)|codex(?:$|-))/i],
  ]
  const hint = /[/:]/.test(model || '') ? null : hints.find(([, pattern]) => pattern.test(model || ''))?.[0]
  return (hint || primary) === provider
}

function factoryStageProvider(stage) {
  return data.factoryRouting?.stages?.[stage]?.provider ?? data.factoryRouting?.defaultProvider ?? data.defaultProvider ?? 'codex'
}

function modelFields(parent,project){
  const values=project.stageModels||{}
  const panel=el('details');append(panel,el('summary','Modelos por etapa'));parent.append(panel)
  panel.append(el('p','Informe o identificador do modelo disponível no executor. Vazio herda o modelo padrão; disponibilidade não é verificada aqui.','muted'))
  const fields=Object.entries({intake:'Conversa / intake',...stageLabels}).filter(([stage])=>!['done'].includes(stage)).map(([stage,label])=>{
    const row=el('div',undefined,'card');panel.append(row)
    const model=field(row,label+' · modelo','model-'+stage,values[stage]?.model||'')
    const reasoning=select(row,'Esforço · '+label,[{id:'',label:'Herdar política do projeto'},...['low','medium','high','xhigh'].map(id=>({id,label:id}))],values[stage]?.reasoning||'')
    const tier=serviceTierField(row,'serviceTier-'+stage,project.stageServiceTierConfigured===true?values[stage]?.serviceTier:undefined)
    const provider=project.modelPreviews?.yellow?.find(record=>record.stage===stage)?.provider ?? factoryStageProvider(stage)
    const preview=el('small',undefined,'muted')
    tier.onchange=()=>{
      const label=serviceTierLabel(previewServiceTier(provider, tier.value || null))
      preview.textContent=tr('Provedor da etapa')+' · '+provider+' · '+tr(label)
    }
    tier.onchange()
    row.append(preview)
    return {stage,model,reasoning,tier}
  })
  const renderedStages = new Set(fields.map(({ stage }) => stage))
  const unrendered = Object.entries(values).filter(([stage]) => !renderedStages.has(stage))
    .map(([stage, { serviceTier, ...settings }]) => [
      stage, project.stageServiceTierConfigured === true && serviceTier !== undefined ? { ...settings, serviceTier } : settings,
    ])
  return () => {
    const edited = fields.map(({ stage, model, reasoning, tier }) => [stage, readModelSettings(model, reasoning, tier)])
    return Object.fromEntries([...unrendered, ...edited].filter(([, settings]) => Object.keys(settings).length > 0))
  }
}
function activityModelFields(parent, initial = {}, changed = () => {}) {
  const model = field(parent, 'Modelo (vazio usa a regra do projeto)', 'activityModel', initial.model || '')
  const effort = select(parent, 'Esforço de raciocínio', [{ id: '', label: 'Regra do projeto' }, ...reasoningOptions], initial.reasoning)
  parent.append(el('p',effortHelp,'muted'))
  const tier=serviceTierField(parent,'activityServiceTier',initial.serviceTier)
  model.oninput = effort.onchange = tier.onchange = changed
  return () => readModelSettings(model, effort, tier)
}

function modelCell(model,fallback){
  const cell=el('td')
  cell.textContent=model||tr(fallback)
  return cell
}

function renderModels(parent,records,stages){
  parent.replaceChildren(el('h3','Modelos por etapa'))
  if(!records){parent.append(el('p','Atualize a página para carregar a prévia dos modelos.','muted'));return}
  const reasons={planning:'planejamento',replanning:'replanejamento','required-fix':'correção obrigatória de alta prioridade','high-risk':'risco alto','after-remediation':'ajuste anterior','recurring-finding':'achado obrigatório recorrente','documentation-fix':'correção documental',delivery:'documentação ou entrega',standard:'etapa de rotina'}
  const sources={automatic:'Seleção automática',activity:'Escolha da atividade',stage:'Configuração da etapa',custom_step:'Configuração do passo',project:'Padrão do projeto',executor:'Padrão do executor',risk:'Regra de risco',decisions:'Decisions',factory_routing:'Roteamento da Factory',connection:'Modelo efetivo da conexão'}
  const table=el('table');const header=el('tr');['Etapa','Modelo solicitado','Esforço solicitado','Velocidade do Codex','Origem','Provedor'].forEach(text=>header.append(el('th',text)));table.append(header)
  records.filter(record=>stages.includes(record.stage)).forEach(record=>{
    const row=el('tr')
    const model=modelCell(record.model,'Decidido pelo executor')
    const source=tr(sources[record.source]||record.source)+(record.source==='automatic' && reasons[record.reason] ? ' · '+tr(reasons[record.reason]) : '')
    row.append(literal('td',stepLabel(record)),model,el('td',record.reasoning||'—'),el('td',serviceTierLabel(record)),el('td',source),el('td',record.provider||'codex'))
    table.append(row)
    if(record.escalation){const note=el('tr');const cell=el('td','Decisions pode selecionar '+record.escalation+' nesta etapa.');cell.colSpan=6;note.append(cell);table.append(note)}
  })
  const scroll=el('div',undefined,'model-table');scroll.append(table);parent.append(scroll,el('p','Prévia da configuração, não confirmação de disponibilidade. OpenAPI, documentação e ajustes só entram quando necessários.','muted'))
}

function jiraGuidance({status,reason}={}){
  const t=connectionText
  if(reason==='access_denied')return t('Acesso recusado. Confira a conta e o consentimento antes de tentar novamente.','Access denied. Check your account and consent before retrying.')
  if(reason==='authorization_failed')return t('Falha na autorização. Confira a conta e retome esta conexão.','Authorization failed. Check your account and resume this connection.')
  return ({
    pending:t('Aguardando autorização na aba existente.','Waiting for authorization in the existing tab.'),
    connecting:t('Verificação em andamento. Aguarde.','Verification in progress. Please wait.'),
    expired:t('Autorização expirada. Inicie uma nova autorização nesta conexão.','Authorization expired. Start a new authorization in this connection.'),
    cancelled:t('Autorização cancelada. Retome esta conexão quando desejar.','Authorization cancelled. Resume this connection when ready.'),
    authorized:t('Autorização concluída. Verifique o acesso ao site.','Authorization completed. Check site access.'),
    connected:t('Conexão verificada. Confira o site e teste a leitura.','Connection verified. Check the site and test read access.')
  })[status]||t('Não foi possível verificar o Jira. Confira a rede e o acesso da conta.','Could not verify Jira. Check the network and account access.')
}
function jiraAuthorization(body,connector,result,generation){
  const t=connectionText,active=()=>generation===modalGeneration&&dialog.open
  const challenge=el('section');body.append(challenge)
  showAuthorization(challenge,result)
  const waiting=el('p',jiraGuidance({status:'pending'}));body.append(waiting)
  let attempts=0
  const poll=async()=>{
    if(!active())return
    let progress
    try{progress=await api('connector.jira.progress',{id:connector.id})}catch{progress={status:'unavailable'}}
    if(!active())return
    if(progress.status==='authorized')return configureConnection(connector)
    waiting.textContent=jiraGuidance(progress)
    if(['pending','connecting'].includes(progress.status)&&++attempts<400){setTimeout(poll,1500);return}
    challenge.remove()
    body.append(button(t('Verificar esta conexão','Check this connection'),()=>configureConnection(connector)))
  }
  setTimeout(poll,1500)
}
async function configureConnection(connector){
  const t=connectionText
  const body=modal('Conexão · '+connector.name)
  if(connector.kind==='jira'&&connector.endpoint&&new URL(connector.endpoint).hostname.endsWith('.atlassian.net')){
    body.append(el('p','Este endereço é o site Jira, não o servidor MCP. Use o endpoint oficial: https://mcp.atlassian.com/v2/mcp. A autorização anterior deste conector será reiniciada.'))
    body.append(button('Corrigir endpoint e conectar',async()=>{const saved=await api('connector.endpoint',{id:connector.id});await refresh(false);await configureConnection(saved)}));return
  }
  const pending=el('p','Verificando conexão…');body.append(pending);const generation=modalGeneration
  let result
  try{result=await api('connector.connect',{id:connector.id})}catch(error){
    if(generation!==modalGeneration||!dialog.open)return
    let label=t('Tentar novamente','Retry')
    if(connector.kind==='jira'){
      const progress=await api('connector.jira.progress',{id:connector.id}).catch(()=>null)
      if(generation!==modalGeneration||!dialog.open)return
      const busy=progress?.status==='connecting'
      pending.textContent=jiraGuidance({status:busy?'connecting':'unavailable'})
      if(busy)label=t('Verificar esta conexão','Check this connection')
    }else pending.textContent=error.message
    body.append(button(label,()=>configureConnection(connector)))
    await refresh(false);return
  }
  await refresh(false);if(generation!==modalGeneration||!dialog.open)return;pending.remove()
  if(connector.kind==='jira'&&result.status==='authorization_required')return jiraAuthorization(body,connector,result,generation)
  if(showAuthorization(body,result)){body.append(button(t('Já autorizei · verificar conexão','Check authorization'),()=>configureConnection(connector)));return}
  body.append(el('p',connector.kind==='jira'?jiraGuidance(result):connectionLabel({status:result.status})))
  if(result.jira?.supported){
    const reads=[t('tarefas','issues')]
    if(result.tools?.some(tool=>tool.name==='listJiraIssueComments'))reads.push(t('comentários','comments'))
    if(result.tools?.some(tool=>tool.name==='searchJiraIssuesUsingJql'))reads.push(t('pesquisa JQL','JQL search'))
    append(body,literal('p',t('Selecione o site. A configuração guiada habilita a leitura de tarefas e, quando disponíveis, comentários e pesquisa JQL. Leituras disponíveis agora: ','Select a site. Guided setup enables issue reads and, when available, comments and JQL search. Currently available reads: ')+reads.join(', ')+'.'))
    const site=select(body,'Site Jira',result.jira.sites.map(item=>({id:item.id,label:item.name+' · '+item.url})),connector.jiraSite?.id);site.name='jiraSite'
    if(!result.jira.sites.length)body.append(el('p',t('Nenhum site acessível foi retornado. Confira a conta Atlassian e as permissões do site.','No accessible sites returned. Check your Atlassian account and site permissions.')))
    else {
      const recovery=el('section')
      const active=()=>generation===modalGeneration&&dialog.open&&site.isConnected
      const useSite=button(t('Usar este site','Use this site'),async()=>{
        if(!active())return
        recovery.replaceChildren();site.disabled=true
        let saved
        try{saved=await api('connector.jira.configure',{id:connector.id,siteId:site.value})}
        catch{
          if(active())recovery.replaceChildren(el('p',t('Não foi possível confirmar o site. Confira a permissão de leitura e atualize a lista.','Could not confirm the site. Check read access and refresh the list.')),button(t('Atualizar sites','Refresh sites'),()=>configureConnection(connector)))
          return
        }finally{if(active())site.disabled=false}
        if(!active())return
        if(saved.status==='authorization_required'){body.replaceChildren();return jiraAuthorization(body,connector,saved,generation)}
        await refresh(false);if(active())readJira(saved)
      })
      body.append(useSite,recovery)
    }
  }else if(connector.kind==='jira')body.append(el('p',t('As ferramentas deste servidor não são compatíveis com a configuração guiada. Confira o catálogo e use as opções avançadas.','This server lacks compatible guided Jira tools. Check the catalog and use advanced settings.')))
  const panel=advanced(body);code(panel,'Ferramentas disponíveis',result.tools||[])
  if(result.tools){
    const allowed=choices(panel,'Ferramentas de leitura autorizadas',result.tools.map(tool=>({id:tool.name,label:tool.name})),connector.readTools)
    const taskTool=select(panel,'Ferramenta para links',[{id:'',label:'Nenhuma'},...result.tools.map(tool=>({id:tool.name,label:tool.name}))],connector.taskTool)
    const template=field(panel,'Argumentos para links (JSON; use $url e $key)','template',JSON.stringify(connector.taskArguments||{},null,2),'textarea')
    panel.append(button('Salvar configuração avançada',async()=>{await api('connector.tools',{id:connector.id,readTools:allowed(),taskTool:taskTool.value,taskArguments:JSON.parse(template.value)});dialog.close();await refresh()}))
  }
}
function showAuthorization(body,result){
  if(result.status!=='authorization_required')return false
  const t=connectionText
  const link=el('a',result.reused?t('Retomar autorização existente','Resume existing authorization'):t('Autorizar conexão','Authorize connection'),'button');link.href=result.authorizationUrl;link.target='_blank';link.rel='noopener noreferrer'
  append(body,el('p',t('Abra o provedor e conclua a autorização. Depois volte para verificar a conexão.','Complete authorization with the provider, then return to check the connection.')),link);copyField(body,'Link',result.authorizationUrl);return true
}
function readJira(connector){
  const t=connectionText,body=modal(t('Testar link Jira · ','Test Jira link · ')+connector.name),generation=modalGeneration
  append(body,el('p',t('Site selecionado: ','Selected site: ')+connector.jiraSite.url))
  const url=field(body,t('Link da tarefa Jira','Jira issue link'),'jiraUrl');const output=el('section');body.append(output)
  let reading=false
  body.append(button(t('Consultar tarefa Jira','Read Jira issue'),async()=>{
    if(reading)return
    const requested=url.value.trim()
    let result
    reading=true
    try{result=await api('connector.resolve',{id:connector.id,url:requested})}
    catch{
      if(generation===modalGeneration&&dialog.open)output.replaceChildren(el('p',t('Confira o link, o site e a permissão para ler a tarefa. Retome a conexão se a autorização expirou.','Check the link, site and issue read permission. Resume the connection if authorization expired.')),button(t('Verificar conexão','Check connection'),()=>configureConnection(connector)))
      return
    }finally{reading=false}
    if(generation!==modalGeneration||!dialog.open||requested!==url.value.trim())return
    output.replaceChildren(el('h3',result.title||'Tarefa recebida'),el('p',result.body||'Sem descrição.','message'))
    output.append(button('Criar atividade com esta tarefa',()=>taskForm({title:result.title,goal:result.body||result.title,sourceUrl:requested,connectorId:connector.id})))
  }))
}

function localIntegrationCard(){
  const panel=el('div')
  append(panel,el('p','A verificação identifica o que pode ser reaproveitado, sem ativar serviços nem alterar seus logins. A consulta ao GitHub identifica a conta atual.','muted'),button('Usar ambiente local',localIntegrationForm,'quiet'));return panel
}

async function localIntegrationForm(){
  const result=await api('local.inspect');const body=modal('Integrar com o ambiente local')
  append(body,el('p','Escolha cada serviço explicitamente. Configurações, instruções e MCPs pessoais não serão herdados pelo executor.'),el('p','Esta verificação vale por cinco minutos. O login reconhecido pelo Codex não comprova disponibilidade de modelos.','muted'))
  for(const [service,label] of [['codex','Codex'],['github','GitHub CLI']]){
    const item=result[service],panel=el('section',undefined,'card section')
    append(panel,el('h3',label),el('p',item.ready?'Disponível · '+item.account:'Não disponível para reaproveitamento'),el('p',item.source,'muted'))
    if(item.ready)panel.append(button('Usar '+label+' local',async()=>{await api('local.select',{service,mode:'local',digest:result.digest});dialog.close();await refresh()}))
    body.append(panel)
  }
  const jira=el('section',undefined,'card section');append(jira,el('h3','Jira MCP'),el('p',result.jira.source))
  if(!result.jira.candidates.length)jira.append(el('p','Nenhuma conexão Jira direta compatível foi encontrada no Codex local. Sua conexão pode existir apenas no aplicativo/plugin.','muted'))
  for(const candidate of result.jira.candidates){
    const row=el('section',undefined,'section');append(row,el('p',candidate.endpoint,'path'),el('p',candidate.reusable?'Variável '+candidate.tokenEnv+' disponível; a conexão ainda precisa ser verificada.':'Endpoint encontrado, mas este login OAuth não pode ser reaproveitado diretamente.'))
    row.append(button(candidate.reusable?'Reaproveitar referência Jira':'Configurar conexão própria neste endpoint',async()=>{const connector=await api('local.jira',{digest:result.digest,candidateId:candidate.id});await refresh(false);await configureConnection(connector)}));jira.append(row)
  }
  jira.append(button('Adicionar conexão Jira própria',()=>connectorForm('jira'),'quiet'));body.append(jira)
}


async function readinessForm(projectId){
  const body=modal('Configuração e disponibilidade do projeto'),generation=modalGeneration
  body.append(el('p','Conferindo a fonte selecionada…'))
  const report=await api('project.readiness',{id:projectId})
  if(generation!==modalGeneration)return
  body.replaceChildren()
  append(body,el('p','Fonte: '+report.source+' · '+(report.ref||'arquivos da pasta/worktree')+' · '+(report.revision?.slice(0,12)||'sem revisão disponível'),'path'))
  if(report.contextBuilder){
    const generate=button('Gerar contexto do repositório',async()=>{
      generate.disabled=true
      try { code(body,'Contexto gerado',await api('skill.context-build',{projectId,digest:report.contextBuilder.digest})) }
      finally { generate.disabled=false }
    },'quiet')
    body.append(generate)
  }
  if(Object.hasOwn(report,'prTemplate'))body.append(el('p',report.prTemplateError || (report.prTemplate ? 'Modelo de PR selecionado: '+report.prTemplate : 'Rascunho de PR usa as instruções da skill, sem arquivo de modelo separado.'),report.prTemplateError?'callout':'muted'))
  if(report.sourceError)body.append(el('p',report.sourceError,'callout'))
  body.append(button('Conferir hooks do agente',async()=>{
    const hooks=await api('project.hooks-preview',{id:projectId})
    const panel=el('section',undefined,'card section')
    panel.append(el('strong',hooks.enabled?'Hooks autorizados':'Hooks do projeto'))
    panel.append(el('p',hooks.digest?hooks.events.join(', ')+' · '+hooks.digest:'Nenhum manifesto na fonte selecionada. Use Preparar projeto para propor regras específicas.'))
    if(hooks.authorizedDigest)panel.append(button('Desativar para novas atividades',async()=>{
      await api('project.hooks-disable',{id:projectId,digest:hooks.authorizedDigest})
      panel.replaceChildren(el('p','Hooks desativados para novas atividades.'))
    }))
    if(hooks.files.length)code(panel,'Arquivos executáveis selecionados',hooks.files)
    if(hooks.digest&&!hooks.enabled)panel.append(button('Autorizar esta revisão para novas atividades',async()=>{
      await api('project.hooks-enable',{id:projectId,digest:hooks.digest,authorizeExecution:true})
      panel.replaceChildren(el('p','Revisão autorizada para novas atividades.'))
    }))
    body.append(panel)
  },'quiet'))
  body.append(el('h3','Conexões'))
  for(const [kind,label] of [['codex','Codex'],['github','GitHub']])body.append(el('p',label+': '+connectionLabel(report.connections?.[kind]||{status:'not_verified'})))
  for(const connector of report.connectors||[])body.append(el('p',connector.name+': '+connectionLabel(connector.connection)))
  append(body,el('p','Codex executa as etapas. GitHub e Jira são necessários apenas para os fluxos que usam esses serviços.','muted'),button('Configurar ou verificar conexões',()=>{dialog.close();location.hash='connections'},'quiet'),el('h3','Atividades e skills'))
  for(const item of report.activities){
    const card=el('section',undefined,'card section');append(card,el('strong',item.label+' · '+(item.available?'Skills disponíveis':'Configuração pendente')))
    for(const message of [...item.configuration,...item.missing.map(value=>value.message)])card.append(el('p',message))
    if(item.missing.length)card.append(el('p','Adicione a skill na fonte selecionada ou ajuste o vínculo em Configuração avançada → Skills por etapa. Depois atualize esta conferência.','muted'))
    body.append(card)
  }
  if(report.inventory){
    const section=advanced(body,'Arquivos de instruções e referências')
    if(report.inventory.skillScripts?.length)code(section,'Scripts encontrados nas skills do projeto',report.inventory.skillScripts)
    if(report.inventory.catalogError)section.append(el('p',report.inventory.catalogError,'callout'))
    for(const item of [...report.inventory.documents,...report.inventory.skills]){
      section.append(el('p',(item.stage ? item.stage+' · ' : '')+item.path+' · '+({present:'presente',empty:'vazio',missing:'ausente na seleção'}[item.status])))
    }
    for(const item of report.inventory.references)section.append(el('p',item.source+' → '+item.path+' · '+(item.status==='empty'?'vazio':'ausente na seleção')))
  }
  append(body,el('p',report.note,'muted'),button('Configurar fonte e skills',()=>projectForm(data.projects.find(item=>item.id===projectId)),'quiet'),button('Conferir novamente',async()=>{await refresh(false);await readinessForm(projectId)}))
}
