# Auditoria do CRM Oboya (22/12/2026): diagnóstico e correções

Método: navegação real no CRM de produção, com a sessão já autenticada do Chrome (usuário Super Admin), só em **modo leitura**. Nada foi criado, editado, excluído ou enviado. O inventário pelo código está em `AUDITORIA-CRM-INVENTARIO.md`.

## 1. O que foi percorrido na interface

Dashboard, busca global (Ctrl+K), notificações, Leads (3 abas, filtros, tabela), Contas, Contatos, Oportunidades (lista e kanban), Tarefas, Produtos, Eventos, Captura, Casos, Campanhas, E-mail, Relatórios, Previsão, Notícias do setor, Automação, Setup: Usuários, Países, Empresas, Log de auditoria. Console do navegador sem erros em todas as páginas visitadas. Verificação automática de acessibilidade no dashboard.

**Não coberto** (e por quê):
- Celular e tablet: o Chrome não deixou redimensionar a janela, então a responsividade não foi testada na tela. Só há a revisão do código.
- Formulários de criação, arrastar no kanban, envio de e-mail e campanhas, editor de relatórios e importação: exigiriam gravar dados ou disparar envios, que não foram autorizados.
- Setup: Papéis, Acesso, Etapas, Listas, Atribuição de leads; perfil; troca de idioma e de empresa.
- Páginas de detalhe de registro.

## 2. Problemas confirmados

### Dados e configuração (precisam da sua autorização)

**D1. P1/P2. Usuários de demonstração ativos em produção, recebendo leads de entrada.**
Em Setup > Usuários há 7 usuários com e-mail `demo.*@example.com` (Camila Rocha, Javier Morales, Lucas Pereira, Pieter Bakker, Ricardo Souza, Sanne de Vries, Wei Zhang). Todos estão ativos e 4 estão marcados "Leads de entrada" (Camila, Javier, Lucas, Pieter). Na lista de Leads, 49 dos 50 leads conferidos pertencem a eles, e 22 dos 23 "SLAs vencidos" do dashboard também. Efeito: um lead real que o rodízio entregar a um deles fica com alguém que não existe, sem aviso. Os números do dashboard (41 leads em aberto, 23 SLAs vencidos) também ficam inflados por dados de demonstração. O último lead real (20/12) foi para Hong Hong Li, mas a roleta ainda inclui os 4 falsos.
Correção proposta: desmarcar "Leads de entrada" e desativar os 7 usuários demo, e arquivar ou reatribuir os leads e oportunidades demo. É mudança de dados reais, então só com a sua autorização.

**D2. P3. Um nome de oportunidade com caractere quebrado.**
"JUMA-AGRO INDUSTRIA E COMERCIO LTDA â€" Atlas" aparece no dashboard, no kanban e na lista. O código atual monta o nome certo ("— Atlas", `src/lib/crm/atlas/service.ts:375`); as outras duas oportunidades estão corretas. É um registro antigo gravado com a codificação errada. Correção: um `UPDATE` do nome dessa oportunidade, que também depende de autorização.

**D3. P3. Dados de teste misturados aos reais.** Leads "TESTE Fase5 CRM" e "Patrick Teste Fase 5", equipes "Demo · Brazil / Europe & Africa / Asia & Latin America" e países com nome igual ao código (AT, CY, GE, JO, MY, RO, RU, RW, SG, SN, TN).

### Interface e experiência

**U1. P2. Aba "Meus registros" vazia culpa os filtros (corrigido no código).**
Em Leads, Contatos, Casos e as demais listas, a aba padrão abre vazia com a mensagem "Nenhum registro corresponde a estes filtros", sem nenhum filtro ligado. O dashboard diz 41 leads em aberto e a pessoa acha que o sistema está vazio. Agora a mensagem é "Você ainda não tem registros nesta lista", com a dica e o botão "Ver todos os registros". Arquivo: `src/components/crm/list/ObjectListView.tsx`.

**U2. P3. Nomes de país sem tradução ou iguais ao código (corrigido no código).** Setup > Países mostrava "Brasil" e "United States" misturados e "AT AT". Agora o nome vem na língua da tela. Arquivo: `src/components/crm/setup/CountriesSetup.tsx`.

**U3. P3. Log de auditoria com tipos sem nome (corrigido no código).** 14 tipos aparecem em inglês técnico ("user_country", "event_member"...). Agora têm nome nos 4 idiomas e entram no filtro "Objeto". Arquivos: `src/lib/crm/setup/audit.ts`, `messages/*/setup.json`. Ainda falta mostrar o nome do registro em vez do código de 8 letras (proposta abaixo).

**U4. P3. Produtos: categoria aparece como código** ("category-1788882198645-218 / clamshells-and-punnets") e o filtro de categoria também. O CRM só recebe o código da categoria do site, não o nome. Correção depende de trazer os nomes na sincronização de produtos.

**U5. P3. Previsão de vendas confunde.** "Oportunidades em aberto: 24" ao lado das 33 do dashboard: a previsão não conta as 3 atrasadas e as 6 sem data (3+6+24 = 33), que aparecem em cartões separados. Total em 12 meses (US$ 3,63 mi) também difere do pipeline (US$ 4,46 mi) pelo mesmo motivo. Os meses saem como "dez. de 26", que parece dia 26. Proposta: rótulo "no prazo", nota explicando a diferença e "dez/2026".

**U6. P3. Notícias do setor.** "00:00–00:00 · 13 aparições" e "Pontuação 0" em todos os itens são ruído: o horário é o da coleta noturna. Proposta: esconder horário e pontuação quando não informam nada.

**U7. P3. Idiomas misturados.** Na tela em português aparecem origens do lead, tags e etapas do funil em inglês ("Website contact form", "Trade show", "Prospecting"), e nomes de país em inglês no Setup. As listas de opções são editáveis (Setup > Listas); traduzir é decisão sua.

**U8. P3.** O sino mostra "Marcar todas como lidas" mesmo vazio. O título da página e o menu estão bem.

### Acessibilidade e desempenho

- Boas práticas já presentes: sem botão ou campo sem nome, idioma da página correto (pt-BR), marcos de navegação, título por página.
- A corrigir: não há link "pular para o conteúdo"; cartões do dashboard saltam de H1 para H3; 10 textos abaixo de 12 px; 2 alvos de clique pequenos.
- Desempenho: uma única medição do dashboard deu 5,7 s até o carregamento completo, com 72 requisições. É um dado isolado (primeira carga, aba nova), sem base para nota. Vale medir de novo com o aplicativo já em uso.

## 3. Alterações feitas (commit local no repositório do CRM)

| Item | Arquivos |
|---|---|
| U1 estado vazio de "Meus registros" | `ObjectListView.tsx`, `messages/*/listViews.json` |
| U2 nomes de país | `CountriesSetup.tsx` |
| U3 nomes dos tipos de auditoria | `audit.ts`, `messages/*/setup.json` |

Validação: 823 testes, `tsc`, `eslint`, `i18n:check` e `next build` passaram. **Não vi essas três mudanças funcionando na tela**: a produção só as terá depois do deploy, e não tenho como rodar o CRM local contra o banco real. Depois do deploy, conferir: Leads > Meus registros (mensagem e botão), Setup > Países (nomes) e Log de auditoria (filtro "Objeto" e tipos).

### Segunda rodada (mesmo dia, depois da aprovação)

| Item | O que mudou | Arquivos |
|---|---|---|
| U5 Previsão | Cartão "Em aberto no período", nota explicando que atrasadas e sem data ficam fora dos totais, meses como "12/2026" | `ForecastView.tsx`, `ForecastChart.tsx`, `messages/*/forecasting.json` |
| U6 Notícias | Esconde "00:00–00:00" e "Pontuação 0" | `IndustryNewsFeed.tsx` |
| U8 Sino | "Marcar todas como lidas" só aparece se há não lidas | `NotificationBell.tsx` |
| A11y | Link "Ir para o conteúdo" (primeiro Tab) e âncora no `main` | `CrmShell.tsx`, `messages/*/shell.json` |
| Auditoria | Nome do registro (lead, conta, contato, oportunidade, atividade) ao lado do código | `audit-logs/route.ts`, `AuditLogSetup.tsx`, `rows.ts`, `audit.ts` |
| D1/D2 | Roteiro SQL **só para revisão**, não executado e fora de `supabase/migrations` | `docs/sql/dados-demo-REVISAR-antes-de-rodar.sql` |

Não feito de propósito: trocar `CardTitle` de H3 para H2 (componente usado em muitas telas, risco de regressão sem ver cada uma); tradução das listas de opções e categorias de produto (dependem de dados); abrir "Todos" automaticamente quando "Meus registros" está vazio (o botão "Ver todos" já resolve, sem mudar o padrão); colunas redimensionáveis e densidade de tabela (obra maior que merece desenho próprio).

## 4. Propostas de evolução (as não listadas acima seguem pendentes)

1. **Log de auditoria legível:** mostrar o nome do registro (conta, lead...) com link, no lugar do código curto. Exige juntar o nome na consulta.
2. **Dashboard sem dados de demonstração:** depois de D1, os KPIs refletem só o trabalho real.
3. **Lista "Meus registros" inteligente:** se a pessoa não tem registros mas a equipe tem, abrir direto em "Todos".
4. **Componentes de lista com colunas redimensionáveis e densidade (compacta/confortável):** hoje datas longas ("20 de dez. de 2026, 12:06") quebram em duas linhas e a tabela de Leads ocupa muita altura.
5. **Design system:** o CRM já tem tokens e componentes compartilhados (`EmptyState`, `DataTable`, `FilterBar`); o que falta é padronizar textos de estado vazio e formatos de data entre telas.

## 5. Scorecard (parcial, só onde há evidência)

| Critério | Nota | Base |
|---|---|---|
| Funcionalidade | 8 | Nada quebrado nas telas lidas; problemas são de dados |
| UX | 6,5 | Estados vazios e rótulos confusos (U1, U5), idiomas misturados |
| UI | 8 | Visual consistente nas telas vistas |
| Acessibilidade | 7,5 | Boa base; faltam pular-conteúdo e hierarquia de títulos |
| Segurança | sem nota nova | Ver a auditoria de 22/12 (rotas protegidas, cabeçalhos completos) |
| Desempenho | sem nota | Uma medição só |
| Consistência | 7 | Idioma misturado e formatos de data |
| Produtividade | sem nota | Formulários e fluxos de escrita não foram percorridos |

Depois do deploy das correções, U1 a U3 sobem a UX e a consistência, mas só o teste na tela confirma.
