# Relatório: clientes que sumiram depois da lógica de países

Data: 17/12/2026. Escrito em português simples; os termos técnicos estão entre parênteses.

## 1. O que você viu

Depois da atualização de países (migration `20261216000100_crm_country_access.sql` + o código novo), os clientes que já estavam no CRM deixaram de aparecer.

## 2. O que aconteceu (causa)

**Os dados não foram apagados.** A migration não tem nenhum `delete` nem `drop` de dados. Os registros continuam no banco; o CRM é que passou a escondê-los. Foram três coisas somadas, todas por uma suposição errada que eu fiz:

1. **Eu supus que o CRM era só do Brasil e conhecia só 3 países (BR, US, ZA).**
   Na prática o CRM já tinha clientes e leads de muitos países: o formulário do site manda qualquer país (`countryCode`, ex.: `NL`), a importação XBB traz vários países, e o campo país da conta aceita qualquer código ISO. Eu só preenchi os registros **sem** país (viraram Brasil). Os que já tinham país (Argentina, Equador, Holanda...) ficaram como estavam, mas esses países **não existiam** na lista nova.

2. **A trava nova no banco (RLS restritiva) só deixa ver registros de países que a pessoa tem.**
   Cada usuário que já existia recebeu **só o Brasil**. Então, para qualquer pessoa que não é super_admin, tudo que não é do Brasil ficou invisível, mesmo sendo dono do registro. Antes dessa atualização não existia trava por país: cada um via o que o seu perfil (dono/time/todos) permitia, de qualquer país.

3. **As telas passaram a mostrar um país de cada vez.**
   Mesmo o super_admin (que no banco enxerga tudo) via só o país escolhido no topo. Não havia "todos os países". Quem cuida de vários países ficou sem como ver tudo junto, e todo registro de país fora de BR/US/ZA nunca aparecia em nenhuma tela.

Efeito: parecia que "sumiu tudo". Na verdade só ficou visível o Brasil, para quem entrou como Brasil.

## 3. O que está corrigido no código (commit local, ainda não enviado)

| Problema | Correção |
|---|---|
| Só 3 países | Nova migration `20261217000000_crm_country_repair.sql`: cria os **47 países do menu do Atlas** (BR, US, ZA primeiro), todos abertos, mesmo sem dados. Também cria qualquer outro código de país que já exista nos dados (nome = o código, um admin renomeia). |
| Pessoas só com Brasil | A mesma migration devolve a cada pessoa **os países dos clientes que ela já podia abrir antes**: os que ela é dona, os do time (se for gerente) ou todos os que têm dados (se o perfil enxerga tudo). O Brasil continua como país padrão. Quem um admin configurou à mão e os super_admins **não são alterados**. Depois um admin ajusta em Setup > Países. |
| Cadastro de gente nova | Ao cadastrar uma pessoa (Setup > Usuários) ou aprovar um acesso do Casdoor, **quem cadastra escolhe os países** em que ela trabalha (e o país padrão); é isso que define quais contas ela abre. Ao cadastrar uma conta, lead ou contato, o campo País já vem com o país em que você está trabalhando e você pode trocar. |
| Uma tela por país | Nova opção **"Todos os meus países"** no seletor do topo e na tela de escolha: lista, quadro, painel e contadores juntam os países que a pessoa tem. O país "de trabalho" (onde nascem os novos registros) continua sendo o padrão da pessoa. |
| 47 países na tela | O seletor ganhou **busca** e rolagem; em Setup > Países cada pessoa tem botões **"Todos os países" / "Nenhum"** e a coluna do nome fica fixa. |
| Teste que faltava | Teste novo reproduz o problema (registro da Noruega invisível, depois visível após o reparo; acesso configurado por admin preservado; reparo pode rodar duas vezes). |

Atlas: nada a mudar. O CRM já aceita qualquer país nas chamadas do Atlas (basta o segredo; o compartilhado vale para todos).

## 4. Como resolver em produção (para quem tem acesso ao Supabase)

Faça **nesta ordem** e confira em cada passo.

1. **Diagnóstico (só leitura, no SQL Editor)** - confirma a causa:
   ```sql
   -- registros por país e se o país existe na lista
   select a.country_code, count(*) as contas, (c.code is not null) as pais_cadastrado
   from crm_accounts a left join crm_countries c on c.code = a.country_code
   where a.deleted_at is null group by 1, 3 order by 2 desc;
   -- quem tem acesso a quê
   select u.email, u.role, count(uc.*) as paises from crm_users u
   left join crm_user_countries uc on uc.user_id = u.id group by 1, 2 order by 3;
   -- registros sem país (só super_admin vê)
   select (select count(*) from crm_accounts where country_code is null and deleted_at is null) as contas,
          (select count(*) from crm_leads where country_code is null and deleted_at is null) as leads,
          (select count(*) from crm_contacts where country_code is null and deleted_at is null) as contatos;
   ```
   O esperado: contas em países com `pais_cadastrado = false`, e quase todos os usuários com 1 país.
2. **Aplique `supabase/migrations/20261217000000_crm_country_repair.sql`** (`supabase db push`, ou cole no SQL Editor). É seguro rodar mais de uma vez e não apaga nem altera nenhum registro.
3. **Faça deploy do CRM** (Vercel) com o código novo (seletor "Todos os meus países").
4. Entre no CRM, escolha **"Todos os meus países"** e confira se os clientes voltaram.
5. Em **Setup > Países**, ajuste quem precisa de mais (ou menos) países e renomeie países que ficaram só com o código.

Quem não é dono de nada (por exemplo, quem só olha) fica só com o Brasil até um admin marcar outros países em Setup > Países.

Se mesmo assim algo continuar sumido, rode o diagnóstico 1 de novo e me mande o resultado: o que sobrar é registro sem país (`country_code` nulo, só super_admin vê) ou usuário sem nenhum país.

## 5. O que mudou na regra (para ninguém ser surpreendido de novo)

- Quem foi **criado depois** pela tela de usuários ganha o país do admin que criou; quem entra pela primeira vez pelo Casdoor fica **sem acesso** até um admin marcar países.
- Registros criados por rotinas (cron, importação, Atlas) **sem** país só aparecem para super_admin até alguém definir o país.
- Um país **fechado** (desligado) some para todos menos super_admin; nada é apagado.

## 6. Lições e o que eu mudo no processo

- A migration assumia dados que eu não tinha como ver. Daqui em diante, mudança que **esconde** dados (trava, filtro) só vai para produção junto de um **diagnóstico de leitura** para conferir o impacto antes.
- Qualquer lista de "valores permitidos" nasce de **todos os valores já existentes** nos dados, não de uma suposição.