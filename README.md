# Engineer Factory

**[Versão estável mais recente · Latest stable release](https://github.com/ayrtonmsa/engineer-factory/releases/latest)** · [First run, grouped reviews and PR feedback](docs/GUIDED_OPERATIONS.md). Verify the release, package and checksum before installing or upgrading. Keep your existing installation if any of these checks cannot be completed.

**[MCP quickstart · Guia prático de MCP (English)](docs/MCP_GUIDE.md)** · Connect an assistant, share a project, and follow an activity through local review.

**Optional experimental assistants** · [Windows and macOS preview](docs/MULTIPLATFORM.md) · The Windows wizard targets WSL 2 with Ubuntu-24.04 on amd64. The Mac assistant transfers the package to a Linux VM. Both offer Codex and Claude Code setup and manual OpenBot details. The Ubuntu shortcut offers [updates and offline backups](docs/MULTIPLATFORM.md#updates-and-recovery-in-ubuntu). Automatic checks require opt-in. Windows and macOS host acceptance tests remain pending.

Engineer Factory is a local service that turns a pull request or issue into a reviewable engineering activity. Connect a Git checkout, bring in the context, and review the evidence before anything ships. Each developer uses their own accounts. The local dashboard supports **Portuguese (`PT-BR`)** and **English (`EN`)** via a sidebar language toggle.

**Project-owned workflows.** The Factory itself runs on Node.js, but your project does not have to. Each repository owns its architecture, commands, tests, skills, and hooks. A workflow still needs the project-specific setup and tools it uses.

Choose **Codex**, **Gemini through Google Antigravity (`agy`)**, **Claude Code**, or an **OpenAI-compatible** endpoint (Ollama / vLLM) as your primary worker. Use one provider and model with different effort settings by stage, or deliberately mix providers and models. Native workers can choose their own model when you leave the ID blank. Compatible endpoints use their configured model. **Codex, Gemini (`agy`) and Claude Code are validated in live usage; local Ollama (`openai-compatible`) is partially validated live (`readiness`, structured `test-triage`, and read-only `question` on `qwen2.5-coder:7b`, while heavier multi-stage `plan`/`execute`/`code-review` flows are best kept on Codex/Gemini or larger-context models).**

![Engineer Factory animated architecture flow showing feature delivery with digest-bound human approvals and read-only GitHub PR review.](docs/assets/engineer-factory-flow.gif)

*Engineer Factory at a glance: feature delivery flows from Jira/Linear issues or local Git checkouts through frozen instructions, isolated worktrees, Bubblewrap (`bwrap`) sandboxes, digest-bound human approvals, and selectable subscription and local workers; read-only PR reviews (`Revisar`) run Quality and independent Code Review on a pinned snapshot without modifying files or posting to GitHub. Also available as a [static SVG diagram](docs/assets/engineer-factory-architecture.svg) and [MP4 video](docs/assets/engineer-factory-flow.mp4).*

## Local desktop and MCP pilot

**PT-BR** — O [piloto local](docs/LOCAL_PILOT.md) inclui o pacote para Ubuntu Desktop 24.04 ou posterior em amd64 e arm64, um plugin local do Claude Code e um servidor MCP por projeto. No atalho, selecione **Conectar ou verificar assinatura** e escolha o projeto ou um exemplo privado, confira os provedores e selecione uma revisão ou implementação. Reabra a atividade para decidir sobre o plano e as alterações. Em uma validação anterior do piloto, o pacote foi instalado em um contêiner limpo do Ubuntu 24.04. Na VM Ubuntu 24.04.5, o GDebi instalou o pacote e o atalho abriu a seleção de projetos. Os testes isolados passaram após ativar o perfil AppArmor opcional da Factory na VM. O primeiro login gráfico continua pendente.

**EN** — The [local pilot](docs/LOCAL_PILOT.md) includes the package for Ubuntu Desktop 24.04 and newer on amd64 and arm64, a local Claude Code plugin and a project-scoped MCP server. In the launcher select **Connect or check subscription**, choose a project or a private example, check providers and select review or implementation. Reopen the activity for plan and change decisions. Earlier pilot validation included a successful package installation in a clean Ubuntu 24.04 container. In an Ubuntu 24.04.5 VM, GDebi installed the package and the launcher opened project selection. Offline checks passed after enabling the optional Factory AppArmor profile in the VM. First graphical sign-in remains unverified.

### Instalar e configurar pelo chat · Install and set up in chat

**PT-BR** — Abra **Engineer Factory** e escolha **Conectar assistente**. Se já passou dessa tela, use **Conectar ou gerenciar assistentes**. Selecione Codex, Claude Code ou Gemini (agy), confira o perfil e autorize o cadastro de MCP. Reabra o cliente. Para o OpenBot, adicione um servidor local stdio com o nome e o comando exibidos, sem argumentos. A conexão começa sem projetos compartilhados.

> Use factory_onboard e me ajude a configurar a Factory. Quero escolher um projeto existente, conferir as skills e verificar minha assinatura. Não inicie atividades.

O cliente de conversa e o provedor de cada etapa são independentes. Para testar sem projeto real, peça um exemplo privado. Confira as permissões nas janelas da Factory. Para uma esteira completa, combine o limite de chamadas por provedor antes de iniciar. O padrão do assistente é uma chamada por provedor. Uma revisão com um único provedor precisa de duas. Para corrigir uma conexão, selecione o nome dela e **Testar e reparar**. Para bloquear pedidos futuros, use **Revogar acesso**.

**EN** — Open **Engineer Factory** and choose **Connect assistant** on first use or **Connect or manage assistants** later. Select an installed Codex, Claude Code or agy CLI, review the profile and approve MCP registration. Reopen the client. For OpenBot add a local stdio server using the displayed name and command with no arguments. No projects are shared initially.

> Use factory_onboard to help me set up the Factory. Let me select an existing project, check its skills and verify my subscription. Do not start activities.

Choose workers independently of the chat client. Ask for a private example to try setup. Review permissions in the local Factory windows. Agree on the call cap per worker before starting. The assistant defaults to one call per worker. A single-worker review needs two. Select a connection to **Test and repair** or **Revoke access**. See [tools and validation](docs/ORCHESTRATOR_CHECKLIST.md).

### Destaques desde a 0.2.0 · Highlights since 0.2.0

**PT-BR** — Um cliente móvel confiável pode exibir confirmações para decisões autorizadas. Uma política persistente de Full Auto pode continuar válida após reiniciar o serviço ou reconectar o MCP. Ela se limita ao cliente, ao projeto e aos caminhos aprovados, com nova conferência das condições a cada uso. O Full Auto para na revisão humana. A opção de tokens ilimitados remove o teto de tokens da atividade, mantém a contabilização e os demais limites e não autoriza créditos pagos. Revisões elegíveis registram recorrências sem uma chamada extra ao provedor e podem embasar um rascunho de prevenção separado. [Guia de MCP](docs/MCP_GUIDE.md) · [Prevenção de recorrências](docs/HOW_TO_USE.md#turn-recurring-review-findings-into-a-follow-up) · [Changelog](CHANGELOG.md).

**EN** — A trusted mobile client can display confirmations for authorized decisions. A persistent Full Auto policy can remain valid after a service restart or MCP reconnection. It is limited to the approved client, project and paths, with conditions checked again on each use. Full Auto stops at human review. Unlimited tokens remove the activity token cap, preserve usage accounting and other limits, and grant no paid credits. Eligible reviews record recurring findings without an extra provider call and can inform a separate prevention draft. [MCP guide](docs/MCP_GUIDE.md) · [Review prevention](docs/HOW_TO_USE.md#turn-recurring-review-findings-into-a-follow-up) · [Changelog](CHANGELOG.md).

### Escolha como começar · Choose your entry point

| Caminho / Entry point | PT-BR | EN |
| --- | --- | --- |
| Ubuntu Desktop amd64 / arm64 | Baixe o pacote correspondente e `SHA256SUMS` da mesma [versão estável](https://github.com/ayrtonmsa/engineer-factory/releases/latest). Siga o [guia do Ubuntu](#ubuntu-desktop). | Download the matching package and `SHA256SUMS` from the same [stable release](https://github.com/ayrtonmsa/engineer-factory/releases/latest). Follow the [Ubuntu guide](#ubuntu-desktop). |
| Código-fonte / Source | Use [o checkout local](#start-the-dashboard-yourself) para desenvolvimento. O padrão usa a porta 4328 e `.data`. | Use the [source checkout](#start-the-dashboard-yourself) for development. It defaults to port 4328 and `.data`. |
| MCP por projeto / Project MCP | Selecione o projeto → **Conexão MCP deste projeto**. No cliente stdio, use o comando, argumentos e variáveis exibidos. | Select a project → **MCP connection for this project**. Copy the displayed command, arguments and environment into your stdio client. |
| Claude Code | Use o [plugin local](docs/LOCAL_PILOT.md#local-connections) com o mesmo diretório de dados e ID do projeto. | Load the [local plugin](docs/LOCAL_PILOT.md#local-connections) with the same data directory and project ID. |

**PT-BR** — No atalho, verifique as skills e a assinatura. Cadastre a pasta Git e indique a fonte de instruções. Para uma revisão, selecione **GitHub PR** e confira os provedores. Para uma melhoria local, selecione **Implementação em ambiente isolado**, informe a base e escolha uma branch nova, por exemplo `feature/FACTORY-1-diagnostic`. A revisão não publica comentários por padrão. O pacote usa a porta 14328 e o diretório privado `~/.local/share/engineer-factory/desktop`. Um piloto local com o mesmo diretório precisa estar parado antes de iniciar o serviço do pacote. O histórico de `.data` permanece separado.

**EN** — Check the skills and subscription in the launcher. Register a Git folder and choose its instruction source. For a review select **GitHub PR** and check both providers. For a local improvement select **Implementation in an isolated workspace**, enter the base and choose a fresh branch such as `feature/FACTORY-1-diagnostic`. The packaged service uses port 14328 and `~/.local/share/engineer-factory/desktop`. Stop any pilot using that directory before starting the package. The source checkout's `.data` history stays separate.

**Project-scoped MCP** — Start the service first. Test with `factory_activities`, then `factory_progress` and `factory_report` using a returned activity ID. Omit `--interactive` for read-only access. With a trusted local display, interactive mode adds `factory_request_review`, `factory_request_feature`, `factory_request_action` and `factory_request_settings`. The operator completes the local dialogs. Do not share session files or add an entire private workspace as an MCP resource.

### Ubuntu Desktop

**PT-BR** — Os pacotes estáveis destinam-se ao Ubuntu Desktop nativo 24.04 ou posterior, incluindo 26.04. Confira a arquitetura com `dpkg --print-architecture`. Na [página da versão estável mais recente](https://github.com/ayrtonmsa/engineer-factory/releases/latest), confirme a versão desejada e baixe o pacote correspondente e `SHA256SUMS` dessa mesma versão. Na tabela, substitua `<version>` pelo número da versão, sem o prefixo `v`. Para instalar a 0.4.4, aguarde até que os artefatos dessa versão estejam disponíveis. Pare se faltar algum arquivo ou se a origem, a arquitetura ou o checksum não puderem ser verificados.

**EN** — Stable packages target native Ubuntu Desktop 24.04 and newer, including 26.04. Check your architecture with `dpkg --print-architecture`. Confirm your intended version on the [latest stable release page](https://github.com/ayrtonmsa/engineer-factory/releases/latest) and download the matching package and `SHA256SUMS` from that same release. In the table, replace `<version>` with the version number without the `v` prefix. To install 0.4.4, wait until its artifacts are available. Stop if either file is missing or you cannot verify the source, architecture or checksum.

| Arquitetura / Architecture | Pacote / Package |
| --- | --- |
| amd64 | `engineer-factory_<version>_amd64.deb` |
| arm64 | `engineer-factory_<version>_arm64.deb` |

`Factory.exe` (Windows) and `Factory.zip` (macOS) are optional experimental host assistants. See the [platform requirements](docs/MULTIPLATFORM.md) before using them. The native Ubuntu version range does not change the guided Windows guest requirement or extend the optional Ubuntu 24.04 AppArmor exception.

**PT-BR · Instalar pela primeira vez**

1. Confira a origem, a versão e o SHA-256 do arquivo. Seu agente local pode calcular o hash e comparar com o valor publicado. Se faltar a referência ou houver diferença, pare. O Ubuntu pode precisar de internet para instalar dependências.
2. Em **Arquivos**, clique com o botão direito no `.deb` e escolha **Abrir com → App Center**. O duplo clique pode abrir o gerenciador de compactados. Confira o aviso de pacote de terceiros, escolha **Instalar** e digite a senha somente na janela do Ubuntu. O App Center pode mostrar editor ou licença desconhecidos. Confira a [licença do projeto](LICENSE).
3. Pressione **Super**, procure **Engineer Factory** e escolha **Conectar assistente**. No OpenBot, use o nome e o comando exibidos para MCP stdio, sem argumentos. Peça `factory_onboard` e confira quais projetos estão compartilhados antes de iniciar atividades.

**EN · First installation**

1. Verify the source, version and SHA-256 of the downloaded file against the published checksum. A local assistant can compare the hashes. Stop if the checksum is missing or differs. Ubuntu may need internet access for dependencies.
2. In **Files**, right-click the `.deb` and choose **Open With → App Center**. Double-clicking may open Archive Manager. Review the third-party warning, select **Install** and enter the password only in the Ubuntu prompt. App Center may show an unknown publisher or license. Check the [project license](LICENSE).
3. Press **Super**, find **Engineer Factory** and choose **Connect assistant**. In OpenBot, enter the displayed MCP stdio name and command with no arguments. Ask for `factory_onboard` and check shared projects before starting work.

### Atualizações · Updates

**PT-BR** — A consulta automática é opcional e vem desativada. Em segundo plano, ela só informa se há uma versão disponível. A instalação exige confirmação explícita e um pacote publicado. Para migrar da 0.2.0, use o [procedimento manual no Ubuntu nativo](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu).

1. Conclua as atividades, desative as políticas automáticas e feche os clientes MCP. Em **Atualizações e backup**, pare o serviço ocioso e crie um backup privado verificado. Se o menu estiver indisponível, siga a [atualização manual](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu).
2. Confira a origem, a versão e o SHA-256. Revise a simulação do APT e confirme a instalação localmente. Se o instalador antigo exigir Ubuntu 24.04 em um sistema mais recente, use o [procedimento manual com o helper da nova versão](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu). Não ignore a recusa nem remova a instalação anterior.
3. Peça ao agente local que confira a versão instalada com `dpkg-query -W engineer-factory`. O App Center pode mostrar a versão do arquivo mesmo com a versão anterior instalada. Reabra o atalho e reconecte o cliente MCP. Na conexão administrativa, use `factory_onboard` para conferir os projetos compartilhados. Na conexão por projeto, use `factory_activities {}` e compare o `projectId` retornado com o projeto configurado. Use **Testar e reparar** se necessário. Confira também as skills e os provedores por etapa. Antes de retomar a automação, revogue as políticas obsoletas e confirme uma nova autorização para as que ainda precisar. Se aparecer `updateAvailable`, revise as diferenças antes de atualizar a cópia privada do código.

**EN** — Automatic checks are optional and off by default. A background check only reports that a version is available. Installation requires explicit confirmation and a published package. To migrate from 0.2.0, use the [manual native Ubuntu procedure](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu).

1. Finish activities, disable automatic policies and close MCP clients. In **Updates and backup**, stop the idle service and create a verified private backup. If the menu is unavailable, follow the [manual upgrade procedure](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu).
2. Verify the source, version and SHA-256. Review the simulated APT changes and confirm installation locally. If an older installer requires Ubuntu 24.04 on a newer system, follow the [manual procedure using the new release helper](docs/MULTIPLATFORM.md#first-manual-upgrade-on-native-ubuntu). Respect the refusal and keep the previous installation in place.
3. Ask your local assistant to check the installed version with `dpkg-query -W engineer-factory`. App Center can display the file version while the old package is still installed. Relaunch and reconnect the MCP client. For an administrative connection, use `factory_onboard` to verify the shared projects. For a project-scoped connection, use `factory_activities {}` and compare the returned `projectId` with the configured project. Use **Test and repair** if needed. Check skills and stage routing as well. Before resuming automation, revoke stale policies and confirm a fresh authorization for any you still need. Review any `updateAvailable` differences before changing the private source checkout.

[Validação do piloto · Pilot validation](docs/LOCAL_PILOT.md#packaging-and-validation)

**Maintainers** — Use a reviewed branch and a passing CI run. Assign a new version in the package manifest, npm lockfile and plugin manifest. Both MCP servers and generated plugin directories read the package version. From the reviewed clean revision, build and [test the package](docs/LOCAL_PILOT.md#packaging-and-validation). Match the Git tag to that version, for example `v0.4.4`. Before publication, complete the [distribution and history checks](docs/LOCAL_PILOT.md#packaging-and-validation) on the standalone release revision and confirm its tree matches the reviewed tree. Publish both tested Debian packages, `SHA256SUMS`, release notes and migration instructions together. Include experimental host assistants only after their separate checks. Never attach private data, session files or local reports. The current validation workflow does not publish releases.

### Espaço em disco · Disk space

**PT-BR** — Mover uma worktree para recuperação mantém seus arquivos no disco. Para reduzir o espaço ocupado, abra as configurações do projeto e selecione **Compactar ou restaurar dependências recuperadas**. Confira a prévia. Após a confirmação, a Factory compara a cópia compactada com a pasta original antes de substituí-la. A restauração cria uma cópia separada. Dependências compartilhadas ou alteradas após a recuperação ficam protegidas.

**EN** — Moving worktrees to recovery retains the files on disk. In project settings select **Compress or restore recovered dependencies**. Review the preview and approve the exact selection. The Factory compares each archive against the original before replacing it. Restoration creates a separate copy. Shared or subsequently changed trees stay protected. See [local maintenance](docs/LOCAL_PILOT.md).

## Troubleshooting and improving the Factory

**PT-BR** — No primeiro início pelo pacote Ubuntu, a Factory registra uma cópia privada do seu código e verifica as dez skills. Abra **Verificar instalação e skills da Factory**. Se aparecer um erro durante o uso, selecione **Engineer Factory → Implementação em ambiente isolado** e crie uma atividade com o passo a passo, resultado esperado, erro observado e versão. Use a branch local `main` do projeto instalado. Você também pode pedir ao agente que investigue. Remova dados privados, tokens e código de clientes antes de compartilhar o diagnóstico. Se o serviço não iniciar, use um agente externo para investigar a instalação.

**EN** — The Ubuntu package registers a private source checkout on first user-service startup. A default source installation started with npm or pnpm registers its own checkout. Select **Check Factory installation and skills** to inspect the ten repository skills. To report a bug locally, choose **Engineer Factory → Implementation in an isolated workspace**, describe how to reproduce it, what you expected, what happened and the version. Use the installed project's local `main` branch. You can also ask your agent to investigate. Remove credentials, customer code and private paths first. If the service cannot start, ask an external agent to inspect the installation.

| Symptom | What to check |
| --- | --- |
| Factory project missing | Select **Check Factory installation and skills** or run `node factory/cli.mjs factory.self-register` against the intended local service. Look for `ready` and an empty `missing` list. |
| Skill missing or installation changed | Inspect the configured instruction source and the named SKILL.md file. Preserve local edits. Package upgrades retain the project checkout and flag changed package sources with `updateAvailable`. |
| Provider unavailable | Check the account from the launcher and verify included usage. A signed-in chat client alone does not establish worker access. |
| Activity paused by a limit | Inspect the stage, token basis and call counts. Review any change and explicitly resume. A running call can exceed the token threshold. |
| No Jira activity appeared | Check the selected site, exact Jira account ID, project key, To Do category and active policy. For queue search reselect the Jira site if the connector now offers JQL. Inspect existing runs before starting anything manually. |
| Independent verification unavailable | Use **Check test isolation** and review the local administrator prompt if needed. Prepare verifier dependencies separately. Keep publication blocked until checks pass. |

## Optional Jira automation

**PT-BR** — Para conectar o GitHub ou o Jira, abra **Configuração local → Conectar GitHub ou Jira** ou peça ao assistente `factory_configure` com `section=connections`. Confirme a conta e o site na janela local. Para uma fila, confira a disponibilidade de busca JQL. Nunca envie códigos de acesso no chat. Se uma remoção falhar, use **Recuperar movimentação interrompida**. Se o serviço anterior impedir a atualização, conclua as atividades e interrompa o serviço anterior antes de reabrir.

**EN** — Open **Local settings → Connect GitHub or Jira**, or request `factory_configure` with `section=connections`. Confirm the account and site locally. Check JQL availability before selecting a queue. Keep sign-in codes out of chat. Use **Recover interrupted moves** if worktree removal failed. Finish active work and stop the earlier service before upgrading.

**PT-BR** — Em **Configuração local → Automação do Jira**, escolha um link ou uma fila por responsável. Confira projeto, arquivos permitidos, provedor, limites e destino. A política aprovada pode conduzir até **revisão humana** ou até **PR em rascunho**. O segundo modo autoriza também hooks, commit e push. A Factory confere no GitHub se o PR está aberto em rascunho e corresponde ao repositório, às branches, ao commit, ao título e à descrição aprovados. Consulte o link verificado ou o motivo da pausa com `factory_policies` no MCP administrativo. Não há merge automático. A automação fica desligada até a confirmação local.

**EN** — In **Local settings → Jira automation**, select one issue or the assignee's To Do queue. Review the allowed files, provider, limits and destination. A confirmed policy can finish at **human review** or authorize hooks, a local commit, push and **draft GitHub PR**. The Factory checks the open draft against the approved repository, branches, commit, title and body on GitHub. Use `factory_policies` on the administrative MCP connection for the verified link or stop reason. There is no automatic merge. The default is off. See [scope and stop conditions](docs/LOCAL_PILOT.md#jira-automation).

## Token accounting

**PT-BR** — O limite padrão de novas atividades considera entrada sem cache confirmado e saída. O total processado continua visível. Em **Configuração local → Uso de tokens e cache por fluxo**, compare os dois valores e as etapas de maior consumo. Nenhum dos dois valores informa o saldo da assinatura.

**EN** — New default budgets count input minus verified cache reads, plus output. Cache creation and unknown input still count. Historical activities keep their chosen basis. Use **Local settings → Token usage and cache by workflow** to compare processed volume, adjusted volume and high-volume stages. Neither figure measures remaining subscription allowance.

## Two ways to use it

### Review a GitHub pull request

![GitHub PR link enters the Factory, passes through Quality and independent Code Review, and produces a review report.](docs/assets/pr-review-flow.svg)

Import the PR link and any connected issue context you want the review to consider. Use **Revisar** for a read-only activity. **Quality** checks correctness, scope, contracts and available evidence; **Code Review** checks regressions and consumer impact. Read the consolidated findings in the dashboard or export an HTML report. This flow does not change the reviewed files, post comments, approve the PR, or merge it.

### Take a Jira or Linear issue to human review

![A Jira or Linear issue enters the Factory, moves through planning and approved code changes, then goes to Quality, Code Review, and a human handoff.](docs/assets/feature-delivery-flow.svg)

Import an issue with a configured Jira or Linear connection, select the project, and start **Implementar**. Approve the plan, review the proposed changes before they are applied to the worktree, and inspect the final diff and evidence after the quality checks and code review. The handoff is **ready for human review**, not a merge or release.

> **Backlog triage across projects:** You can also import 1–10 Jira or Linear links into **Triar backlog** (`backlog-triage`) against any project's configured base branch, see which cards are already covered vs ready to implement, and review each implementation's base before promoting selected or ready cards to the activity pipeline (`task.triage-promote-preview`, then `task.triage-promote`).

## Dashboard previews

| Activities & bespoke stage visuals (`EN` / `PT-BR`) | Digest-bound diff approval gate |
| --- | --- |
| ![Activities dashboard with EN/PT-BR switcher and Engineer Factory stage visuals.](docs/assets/dashboard-activities.png) | ![Digest-bound diff approval modal showing the Worktree & Digest Forge stage banner and exact before/after patch.](docs/assets/dashboard-digest-gate.png) |

![Read-only PR review handoff modal showing the Quality and Independent Code Review Lab stage banner and validation gaps.](docs/assets/dashboard-pr-review.png)

*Real dashboard captures generated against a synthetic demo project (`acme-payments-api`). You can also inspect a [sample exported HTML PR review report](docs/assets/sample-pr-review-report.html).*

## Start with a coding assistant

This repository ships an interactive [`/install-factory`](skills/install-factory/SKILL.md) skill (also wired under `.claude/skills/install-factory/SKILL.md`). Open **Codex, Gemini (`agy`), or Claude Code inside this Engineer Factory checkout** and run `/install-factory`, or paste:

> Help me set up Engineer Factory and configure my projects. Read README.md and docs/HOW_TO_USE.md, check prerequisites, check which workers are installed or connected and let me choose my primary provider, model and stage effort settings, install dependencies accordingly, start the local dashboard, and configure Connections (primary worker, optional local Ollama/OpenAI-compatible endpoint, and GitHub/Jira/Linear connectors). Then ask which local Git projects I want to register, inspect them read-only (`AGENTS.md`, skills under `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, or `skills/`, worktree scripts, and unit/integration test suites), and help me configure the projects, custom activities, and focused test recipes. Let me review and approve every proposed change before anything is modified.

### Try a read-only PR review in 60 seconds

You do not need to modify a target repository to try Engineer Factory:

1. Start the dashboard (`pnpm start` or `npm start`) and open **http://127.0.0.1:4328** (switch to **EN** in the sidebar if preferred).
2. Under **Connections**, choose Codex, Gemini (`agy`), Claude Code or a configured OpenAI-compatible endpoint. Select **Primary provider only**, preview the routing and confirm the displayed choices.
3. Register any local Git checkout under **Projects**, then open **Factory Reviews** (or start **Revisar** with a GitHub PR link) to inspect the pinned snapshot and generate a consolidated review report + HTML export — with zero writes to the repository and nothing posted to GitHub.

## Start the dashboard yourself

Use Linux, Git, Node.js 24+ and pnpm 12.21.0. Install the required CLI for your chosen native worker or configure an OpenAI-compatible endpoint. Linux features such as isolated lint, project hooks and script calculators also use Bubblewrap (`bwrap`).

```sh
pnpm install --frozen-lockfile
pnpm start
```

**Linux is validated.** The [platform guide](docs/VALIDATION.md#platform-setup) documents two additional setups: Windows with WSL 2 and macOS with a Linux VM. Both await testing on their respective hosts.

Alternatively, use `npm ci` and `npm start`. Open **http://127.0.0.1:4328**. To check the running server from a second terminal, run `node scripts/http-smoke.mjs`.

## Connect your first project

1. Clone your project locally and check out the branch you want to prepare. It needs at least one commit.
2. The dashboard opens on **Projects** (`Projetos`). Choose **Add project** (`Adicionar projeto`) and enter the project's checkout root.
3. **First time using the Factory in this repo?** For an external instruction source, enter its existing directory under **Pasta externa das instruções e skills**. Select **Preparar este repositório para a Factory**. This registers the current local folder and opens a preparation request. Review the goal, create the activity and start it. Approve the proposed instructions you want. Use the project's normal Git workflow to commit the approved files.
4. **Already have project instructions?** Select the local instruction branch (for example `main` or `develop`), then expand **Project options** (`Opções do projeto`) to choose the activity base. Features and hotfixes share the project's `baseBranch`, which defaults to `develop`. To use a separate base for hotfixes, explicitly set `hotfixBaseBranch` to the exact branch name. Click **Conferir branch** to see the exact revision and missing procedures. For a prepared folder registration, open **Project options → Configure** on that project's card and choose **Usar instruções de uma branch**. Plain Git worktrees are the default when the branch has no wrapper. Missing stage skills appear in the preview and can be added when your team needs those activities. A project with a custom wrapper uses its verified procedure. Save the displayed configuration.
5. Select your project and choose **New activity** (`Nova atividade`) on **Projects** or **Activities**. Search by name or stage across built-in profiles, saved project flows and available workflow templates. The chooser lists the most used options in this project first. Select **New feature** (`Nova funcionalidade`) or another option, describe the goal and expand the settings you need. Check any required base confirmation, create the draft and review its details before starting. **Activities → Execution settings → Check project readiness** checks available flows without a model call.

On **Projects**, select **Planning**, **Implementation** or **Review** to see the active project's open work at that station. The attention summary brings together pending actions across projects. In **Activities**, press `/` to search titles and goals, then narrow the results by status. See [Search and filter activities](docs/HOW_TO_USE.md#search-and-filter-activities) for shortcuts and archived history.

To ask the assistant for a custom wrapper, select **Propor scripts/worktree.cjs** in **Preparar projeto**. Describe which local templates, dependencies or generated files a fresh worktree needs. Review the proposed copy rules, commit the approved wrapper through your project workflow and check the branch again to enable it.

New registrations and their previews select these instruction paths by default, in order: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `CONTRIBUTING.md`, `.codex/skills`, `.claude/skills`, `.agents/skills`, `.gemini/skills`, `skills`, `docs/ARCHITECTURE.md`, `docs/CONVENTIONS.md`, `docs/TESTING.md`, and `docs/API_CONTRACT.md`.

`AGENTS.md` is the default entry instruction. Missing optional paths do not block setup. Existing registrations keep their saved instruction selection unless you explicitly change it. The guided preview checks the entry instruction, required paths, project skills and worktree procedure. Each project owns its architecture, tests, dependency setup and delivery rules. Keep local state and credentials in the private data directory (default `.data/`). Use `ENGINEER_FACTORY_DATA` for another private directory and `ENGINEER_FACTORY_PORT` for another port.

For a complete step-by-step walkthrough (starting from scratch, onboarding an existing repo with `AGENTS.md`/skills, configuring GitHub CLI / Jira MCP / Linear MCP / Ollama, and running deterministic focused tests), see the **[How to Use guide](docs/HOW_TO_USE.md)**.

For assistant or CLI access, run `node factory/cli.mjs --help` and use the running server's application commands. See [how to use](docs/HOW_TO_USE.md), [operations](docs/OPERATIONS.md), the [command contract](docs/API_CONTRACT.md), [validation](docs/VALIDATION.md), and the [workflow diagrams](docs/workflow-diagrams.md).

## How to get the most out of Engineer Factory

Engineer Factory shines most when you treat it as a **parallel engineering control plane** rather than a single-turn chat box.

### 1. Dashboard vs. opening your coding assistant inside `engineer-factory`
- **Use your preferred assistant (`Codex`, `Gemini / agy`, or `Claude Code`) inside this folder** for **setup and batch operations**: initial installation (`/install-factory`), inspecting repositories read-only to configure `project.test-recipes`, binding existing skills (`project.bind-skill`), building custom flows (`project.custom-activities`), or driving batch CLI commands via `node factory/cli.mjs`.
- **Use the local dashboard (`http://127.0.0.1:4328`)** for **daily execution and review**: running multiple activities concurrently (default up to 10 stages in parallel, configurable to unlimited), approving plans/diffs, inspecting consolidated PR reports, and running contextual Q&A on findings.

### 2. Recommended daily loop: Triage → Auto-Conduct → Human Review
1. **Start with Backlog Triage (`Triar backlog`):** Paste 1–10 Jira or Linear links against the project's base branch. Factory checks what is already covered, what needs a product decision, and what is ready — then preview the selected or ready cards. Confirm each implementation's Git refs and full commits before promoting it. New implementation workspaces default to a pinned remote snapshot. If the fetch fails, retry it or explicitly choose and confirm a local revision.
2. **Enable `autoConduct` to run almost hands-free after plan approval:**
   - **What runs automatically with `autoConduct` enabled:** once you approve the initial **`plan`** (locking the exact file allowlist and post-execute stages), the server automatically applies verified in-scope proposals, runs isolated `bwrap` ESLint, runs Quality + Code Review, and auto-remediates required in-scope findings (up to `maxRemediationRounds`) until the activity reaches **`ready_for_manual_review`**.
   - The operator approves the displayed plan digest. `delegateProposals` allows an authorized agent to decide in-plan proposals, and `delegateLintFixes` covers eligible ESLint corrections. Decisions use the applicable digests. Automation stops at **`ready_for_manual_review`** for the operator's review. On eligible automatic feature plans, the operator can select existing Markdown guides at plan approval to allow one later documentation extension. Blocking questions and other scope extensions require human decisions. Eligible documentation holds can be reviewed through administrative MCP using the desktop dialog or a trusted mobile form. Git delivery requires separate authorization.
   - **Enable desktop notifications** under **Activities → Execution settings** (`settings.notifications`) so you can run 3–5 independent activities in parallel across separate worktrees and only step in when notified.
3. **Keep lean tasks fast without weakening production code:** On plan approval, Factory automatically recommends a lean route (`execute → ESLint → review`, skipping redundant stages) for **`test_only`** and **`docs_only`** changes, while keeping the full pipeline pre-selected for any production code edit — and automatically re-enabling `documentation-check` + `quality` if `execute` touches production files unexpectedly.

### 3. Mix workers and deterministic tests for higher quality at lower cost
- **Independent PR reviews.** In **Factory Reviews** (`Reviews da Factory`), run **Quality** and **Code Review** on the same provider or choose different recipients. For example, select **Codex** for Quality and **Gemini (`agy`)** for Code Review. Inspect the frozen snapshot and both selections before authorizing the run.
- **Zero-token passing tests + local failure triage:** Configure `project.test-recipes` (`isolated` in `bwrap` for unit tests and `integration` with explicit operator confirmation for Docker/DB suites). Passing runs spend **0 AI tokens**; failing runs can route `test-triage` to a local **Ollama (`openai-compatible`)** model (such as `qwen2.5-coder:7b`) or a low-effort worker so your primary model only receives compact failure causes instead of raw logs.
- **Configurable merge validation.** Enable integration, typecheck and OpenAPI validation per project through [validation recipes](docs/HOW_TO_USE.md#project-validation-recipes). Explicitly select typecheck and OpenAPI after review, inspect the command, workspace directory and prerequisites, then approve the displayed digest. Both run in a read-only sandbox. Integration retains host execution and separate service confirmation. The [merge validation handoff](docs/HOW_TO_USE.md#check-merge-validation-after-human-review) links results to individual attempts and supports external evidence without a configured executor. OpenAPI validation checks an existing specification without generating documentation.
- **Keep your strongest primary worker on heavy stages:** Use **Codex** or **Gemini (`agy`)** for `plan`, `execute`, and `review`, and reserve local 7B models for lightweight stages (`test-triage`, `question`).

**Optional worktree cleanup.** Open **Projects → Project options → Clean up worktrees** or use the same action after closing or archiving an activity. Review blockers and private preservation details, select eligible linked checkouts and explicitly confirm removal. Cleanup never runs automatically. Branches and activity history remain available. See the [UI and CLI guide](docs/HOW_TO_USE.md#optional-worktree-cleanup) and [recovery procedure](docs/OPERATIONS.md#recover-from-worktree-cleanup).

### 4. Compound quality over time
- **Reuse skills you already have:** Open **Projects → Project options → Skills & flows** to turn existing skills in `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, or `skills/` into 1-click activities or reusable multi-step project pipelines.
- **Investigate recurring work.** Open **Factory Improvements** (`product.improvements`) on demand to review `firstPassHandoffs`, `reworkCauses`, repeated stages, plan revisions, automatic holds and budget pauses. The report also flags activities spanning at least an hour or reaching one million counted tokens. Ranked observations include aggregate evidence, a suggested investigation and a validation step.
- **Compare equivalent workflows.** Check stage calls, counted tokens and elapsed time alongside review coverage. Elapsed time includes waits, groups can overlap and incomplete histories can undercount usage. The [operations guide](docs/OPERATIONS.md#compare-equivalent-synthetic-runs) describes reproducible synthetic comparisons. These signals establish neither cause nor monetary cost.
- **Keep investigations local.** Suggestions exclude project content, prompts and identifiers. Activity references remain separate for inspection. The report adds no model calls, background polling, external telemetry or source changes. Use **Improve project instructions** (`improvement`) separately for explicitly triaged findings.

## Context, custom project skills and PR drafts

- **Multi-directory project skills & custom activities:** Engineer Factory discovers project-owned `SKILL.md` files across `.codex/skills/`, `.claude/skills/`, `.agents/skills/`, `.gemini/skills/`, and `skills/` from the configured instruction source (read-only discovery; no scripts are executed). In **Projects → Project options → Skills & flows** (or via `project.custom-activities` and `project.bind-skill`), operators can convert any discovered skill into a 1-click activity, bind an existing skill to a standard stage (`plan`, `review`, `draft-pr`, etc.), or compose reusable **project custom activities**. Open **New activity → Create new flow** (`Criar novo fluxo`) to name a flow, insert and reorder built-in stages and `skill:<name>` stages, and optionally set the provider, model and effort for each step. The visual path marks reviews and approvals. Read-only skills cannot propose edits. Workspace flows require `plan` before any write stage or `documentation-check`. The plan requires human approval, and file edits follow the existing digest-bound proposal controls. Saving a flow makes it available by name in the project chooser. Select it to create a draft, then start the activity separately.
- **Context builder:** If the project provides a context builder, open **Atividades → Configurações de execução → Ver o que falta configurar → Gerar contexto do repositório**. For a registered worktree, open the activity form, choose the worktree, select `repo-agent-context` under **Escolher skill especializada** and click **Gerar contexto no checkout selecionado**. The result lists the private directory and generated files. This action runs locally without starting an activity.
- **PR drafts:** Open **Atividades → Configurações de execução → Ver o que falta configurar** to see the selected template or the reason it could not be selected. New activities freeze the template together with the PR skill. Projects with an inline PR format can keep using it.

## Subscription and local workers

| Worker | CLI / SDK / Endpoint | Validation status | Notes |
| --- | --- | --- | --- |
| **Codex** | Optional OpenAI Codex SDK and its CLI | **Validated** | Initial selection on an unconfigured installation. Installed with `npm ci` / `pnpm install`. Supports native hooks and optional model selection. The live preflight requires explicit personal included usage and no available credits. Check automatic reload separately. |
| **Gemini (Antigravity)** | `agy` CLI | **Native sessions with synthetic data. Clean Gemini-only onboarding pending.** | Sign in interactively with `agy`. Runs headless with an explicit model or the native `agy` default (`useG1Credits: false`), text-only streaming input (attached images are omitted with an explicit notice and validation gap rather than blocking the flow), and workspace hooks. |
| **Claude Code** | `claude` CLI | **Validated** | Validated live across all activity profiles, delivery planning, test triage and Factory Reviews. Requires `claude auth login` with extra usage disabled on Linux file-backed OAuth sessions, supports approved PNG/JPEG/WebP attachments, and uses native hook settings. |
| **OpenAI-compatible** | Ollama / vLLM / HTTP | **Partially validated (Ollama)** | Live-validated on local Ollama (`qwen2.5-coder:7b`) for `readiness`, structured `test-triage`, and read-only `question`; full multi-stage `plan`/`execute`/`code-review` flows require larger context windows than Ollama's 4096-token default and stronger models than 7B (recommended for lightweight stages while keeping Codex/Gemini as primary). Configure in **Connections → Local / OpenAI-compatible endpoint** (or via `ENGINEER_FACTORY_OPENAI_BASE_URL`, `ENGINEER_FACTORY_OPENAI_MODEL`, and optional `ENGINEER_FACTORY_OPENAI_API_KEY`). Requires HTTPS or loopback HTTP, runs read-only with tools disabled. |

### Manual connections

Open **Connections → Add connection** (`Conexões → Adicionar conexão`) to register a generic remote Streamable HTTP MCP server with OAuth or an authorized environment reference, select a local stdio MCP server or verify a native CLI account. Discover compatible reads, approve the ones you trust and run them explicitly. These connections do not change worker routing or grant agents additional tools.

Local clients use fixed commands in an operator-owned private registry. The browser selects registered profiles and never accepts executable definitions or raw credentials. See [Add a manual connection](docs/HOW_TO_USE.md#c-add-a-manual-connection), [Private connection profiles](docs/OPERATIONS.md#private-connection-profiles) and the [command contract](docs/CONNECTION_CONTRACT.md#manual-mcp-and-cli-connections) for setup, examples and compatibility limits.

### Installation and routing

- **Optional dependencies.** The Factory pins `@openai/codex-sdk` to `0.177.1`. A normal `pnpm install --frozen-lockfile` or `npm ci` includes the optional SDK and its CLI. Use `npm ci --omit=optional` if you do not need Codex.
- **Client versions.** With the server running, open [Connections → Client versions](docs/HOW_TO_USE.md#check-client-versions) or run `node factory/cli.mjs factory.runtimes`. Review detected versions, installation and restart notices, and [manual update instructions](docs/OPERATIONS.md#manual-client-updates). The check never runs updates or changes your provider or model.
- **One provider or mixed routing.** In **Connections** (`Conexões`), choose **Primary provider only** or **Mixed with per-stage overrides**. Enter an optional model ID, including a local ID such as `organization/model:tag`, and edit stage effort. Preview the routing, check availability and confirm the displayed digest. Changing the primary resets previous overrides in the editor. An unavailable worker stays selected until you restore it or choose another.
- **Activity settings.** New activities freeze their resolved routing at creation. Project settings, flow and stage selections, custom steps and activity overrides can affect the effective model. Saved flow templates can retain provider choices. Review the activity preview before starting. Codex, Gemini and Claude receive supported effort settings. Gemini can receive an explicit `none`. Codex also supports `minimal`, `ultra` and `persistent`. Compatible endpoints omit effort, and only Codex receives a speed tier. Check **Applied effort** in the routing preview for the value the adapter will send.
- **CLI commands.** Use `factory.routing.preview` with choices such as `{"mode":"primary","defaultProvider":"gemini","stages":{"plan":{"reasoning":"high"}}}`, then `factory.routing.apply` with the displayed `digest`. Preview again after editing. Saving `factory.provider` with `{"provider":"gemini"}` clears previous Factory routing defaults. For an explicit flow override, `task.create` accepts `provider` and `stageProviders`, for example `{"provider":"gemini","stageProviders":{"review":"codex"}}`. Existing activities retain their saved routing. See the [routing contract](docs/API_CONTRACT.md#factory-routing) and [setup guide](docs/HOW_TO_USE.md).
- **Folder-based preparation:** **Adicionar projeto → Usar arquivos de uma pasta local** accepts separate absolute paths for the Git checkout and its project-owned instruction directory (which can start empty). Run **Preparar projeto**, review the proposed files, and approve their displayed digest.
- **Read-only model boundary and hooks:** Model stages receive frozen instructions and bounded source evidence. Eligible Gemini and Claude sessions can use the read-only `factory_read` MCP tools to inspect checkout evidence. Project hooks run inside a private per-stage workspace through the read-only Bubblewrap dispatcher and require callback evidence before a result is accepted. See [operations](docs/OPERATIONS.md) and the [command contract](docs/API_CONTRACT.md) for provider-specific hook and authentication details.

## Contributing

Contributions, bug fixes, and workflow improvements are welcome — and we strongly encourage **dogfooding Engineer Factory on itself** to build, review, and measure your change before opening a PR:

1. **Register your local `engineer-factory` checkout in Engineer Factory:**
   - Start your local Factory instance (`pnpm start`) and register the `engineer-factory` repo under **Projects → Add project** (using `AGENTS.md`, `docs/`, and the bundled `.codex/skills/`).
   - Because write activities always run inside a **private isolated clone or separate Git worktree**, working on Engineer Factory through Engineer Factory never mutates the live checkout serving your dashboard and never self-restarts or auto-commits.
   - All core profiles (**Implementar**, **Corrigir**, **Revisar**, **Entender**, **Rascunho de PR**, and **Plano de commits**) work out of the box via the bundled `.codex/skills/` — and you can also configure focused test recipes (`project.test-recipes` with `node --test {paths}`) or compose custom flows under **Projects → Project options → Skills & flows**.
2. **Prove your fix or improvement with behavioral tests and Factory metrics:**
   - Add or update behavioral tests with `makeSut` in `tests/` covering state transitions, stale digests, filesystem boundaries, or recovery paths (see [AGENTS.md](AGENTS.md)).
   - Run standalone validation and include the output in your PR:
     ```sh
     pnpm test
     node scripts/http-smoke.mjs
     ```
   - Include **evidence and metrics from Engineer Factory** in your PR description:
     - Activity summary from `task.inspect` (stages run, timing, token usage, and consolidated Quality / Code Review verdict or exported HTML highlights);
     - For reliability or workflow improvements, include before/after operational signals from **Factory Improvements** (`node factory/cli.mjs product.improvements` — `firstPassHandoffs`, `reworkCauses`, `deliveryChecks`, and failure/retry counts).
3. **Keep PRs clean and product-independent:**
   - Follow [AGENTS.md](AGENTS.md): keep Engineer Factory independent of any target project's ORM, framework, or validation rules; never commit `.data/`, credentials, or local machine paths; report real-provider validation honestly.

## License

Engineer Factory is **source-available** under the [Functional Source License, Version 1.1, MIT Future License (`FSL-1.1-MIT`)](LICENSE).

- **Permitted:** You may use, copy, modify, and redistribute the software for internal use (personal or inside an organization), non-commercial education, non-commercial research, and non-competing professional services.
- **Restricted:** You may not offer the software to others as a competing commercial product or service.
- **Future open-source conversion:** Each released version automatically converts to the MIT License two years after it is made available.
