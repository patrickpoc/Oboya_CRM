# Auditoria do CRM Oboya: inventário (parte 1, pelo código)

Data: 22/12/2026. Esta parte foi feita só lendo o código. Nada foi verificado na interface ainda: tudo abaixo marcado "a confirmar" depende da exploração no Chrome autenticado.

## 1. Tamanho do código

- 601 arquivos TypeScript/TSX (sem testes), cerca de 58 mil linhas.
- 823 testes automatizados (Vitest) passam.
- Sem `console.log`, sem `dangerouslySetInnerHTML`, sem `any` explícito encontrado.
- 22 arquivos com `eslint-disable` (a revisar caso a caso), 2 com TODO/FIXME, 2 com `catch` vazio (a revisar: erro engolido em silêncio).
- Maiores arquivos: `casdoor-session.ts` (739 linhas), `UsersSetup.tsx` (706), `IndustryNewsConfigEditor.tsx` (685), `EmailView.tsx` (615), `ReportBuilder.tsx` (592). São candidatos a divisão, mas só se houver bug ligado a eles.

## 2. Navegação (menu lateral)

Definida em `src/lib/crm/navigation.ts`, filtrada por permissão (`can(module, "view")`).

| Grupo | Itens no ar | Itens "Em breve" |
|---|---|---|
| Home | Dashboard | |
| Sales | Leads, Accounts, Account pool, Contacts, Capture, Events, Pipeline, Opportunities, Tasks & activities, Products | Quotes, Orders |
| Service | Cases | |
| Marketing | Campaigns, Email | |
| Insights | Reports, Industry news, Forecasting | Sales management, AI assistant |
| Platform | Automation | Approvals, Integrations, Duplicates |
| Setup | Users, Roles, Access, Countries, Companies, Pipeline stages, Picklists, Data import, Lead assignment, Audit log | |

Observações a confirmar na tela:
- "Countries" usa o módulo de permissão `setup_users` (não tem módulo próprio): quem vê Users vê Countries.
- "Capture" e "Events" usam o mesmo módulo (`events`).
- Itens "Em breve" ficam num grupo "Later", visíveis para todos, e abrem páginas que existem na rota. A confirmar o que o usuário vê ao clicar.

## 3. Rotas de tela (66)

Autenticação: login, forgot-password, reset-password, change-password, mfa, select-country, callback.

CRM (grupo `(crm)`): dashboard, profile, leads (lista, detalhe), accounts (lista, detalhe, pool), contacts (lista, detalhe), opportunities (pipeline, lista, detalhe), activities (lista, detalhe), tasks, events (lista, detalhe), capture, cases (lista, detalhe), products (lista, detalhe), campaigns (lista, novo, detalhe, log, suppressions), email, reports (lista, novo, detalhe, edição, dashboards), industry-news, forecasting, automation, quotes, orders, approvals, ai-assistant, integrations, duplicates, sales-management.

Setup: users, roles, access, countries, companies, pipeline, picklists, import, lead-assignment, audit-log, e a página inicial de setup.

## 4. API (cerca de 130 rotas)

- `/api/crm/*`: objetos genéricos (`objects/[object]`, export), leads (assign, convert, status), oportunidades (stage, pipeline, forecast), contas (assign, claim, pool e pedidos), campanhas (dispatch, preview, recipients, schedule, templates, test, audience, suppressions), e-mail (accounts, send, sync, search, flags, attachment, matches, presets, test), relatórios e dashboards, automação (regras, execuções, cron), importação, captura (Atlas e commit), notícias do setor, países, papéis, usuários, notificações, busca global, auditoria.
- `/api/inbound/*`: integração com o Atlas (accounts, lookup, send, entities, stages), leads de entrada e descadastro. São as rotas assinadas por HMAC que o Atlas usa.
- `/api/auth/casdoor/*`: login, logout e logout em segundo plano do SSO.
- Rotas de cron: campanhas, automação, produtos, notícias do setor (a confirmar como são protegidas; ver a auditoria anterior, que testou o acesso sem login).

## 5. Componentes por área (`src/components/crm`)

setup (14 arquivos), layout (11), capture (10), campaigns (9), record (9), reports (9), account-pool (8), automation (8), common (8), dashboard (8), email (7), activities (6), events (6), import (6), products (6), pipeline (4), home (4), insights (3). Há uma tabela de dados genérica (`data-table/DataTable.tsx`, 422 linhas) e uma página de registro genérica (`record`), o que é bom para consistência: os problemas de UX em listas e detalhes tendem a estar nesses dois pontos.

## 6. O que fica para a exploração na interface

Fluxos a percorrer no Chrome autenticado, em modo leitura:
1. Dashboard e widgets; busca global; notificações; perfil.
2. Cada lista (leads, contas, contatos, oportunidades, atividades, eventos, casos, produtos): colunas, filtros, ordenação, paginação, estado vazio, exportação.
3. Cada detalhe e o formulário de criação (sem salvar): validação, ordem dos campos, obrigatórios.
4. Pipeline (kanban): arrastar sem confirmar.
5. Campanhas, e-mail, relatórios, automação, setup: só leitura.
6. Console do navegador e requisições com erro; tempo de carregamento; responsividade (notebook, tablet, celular).
7. Teclado e foco nas janelas.

Regras desta auditoria: nenhum registro real é criado, editado ou excluído sem autorização; nenhum e-mail, campanha ou notificação externa é disparado.
