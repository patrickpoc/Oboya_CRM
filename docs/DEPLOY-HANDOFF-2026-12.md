# Passo a passo para quem tem acesso aos servidores (dezembro/2026)

Tudo abaixo já está no GitHub (CRM e Atlas). Faça **na ordem**. Cada bloco diz onde fazer e como conferir.

> **Atualização 17/12/2026:** a primeira migration de países escondeu clientes de outros países. Leia `docs/COUNTRY-INCIDENT-2026-12-17.md` e aplique também `20261217000000_crm_country_repair.sql` (passo 1.2) **antes** de configurar países.

## 1. Supabase (banco do CRM) - uma vez

1. Abra o projeto do CRM no Supabase > **SQL Editor**.
2. As migrations novas devem ser aplicadas **na ordem do nome do arquivo** (as que já estão aplicadas são ignoradas por quem usa `supabase db push`):
   `supabase/migrations/20261214*` (pool de contas, campanhas, eventos) e `20261216000000_crm_verify_current_password.sql`, e por último
   **`20261216000100_crm_country_access.sql`** (países) e **`20261217000000_crm_country_repair.sql`** (47 países e acesso de volta; veja o relatório de 17/12).
   Com a CLI: `supabase db push`. Sem a CLI: cole cada arquivo no SQL Editor e execute, um por vez, na ordem.
3. Conferir: `select code, name from crm_countries;` deve listar BR, US, ZA, e `select count(*) from crm_user_countries;` deve ser maior que zero.
4. O que a migration de países **assume** (confira se é verdade antes de rodar):
   - todo registro existente sem país é do **Brasil (BR)**;
   - todo usuário existente que não é super_admin passa a trabalhar no **Brasil**, país padrão;
   - a empresa "Oboya Horticulture" passa a ser dos **EUA (US)**.
   Se algo for diferente, corrija depois em CRM > Setup > Países e Setup > Empresas.

## 2. Vercel (CRM)

1. Projeto do CRM > Settings > Environment Variables.
2. Corrija **`NEXT_PUBLIC_SITE_URL` = `https://crm.oboya-horticulture.com`** (estava `crm.horticulture.com`, que não existe e quebrava o link da conta enviado pelo Atlas).
3. Confirme que existem os segredos do Atlas: `ATLAS_INTEGRATION_SECRET` (ou um por país: `ATLAS_INTEGRATION_SECRET_BR`, `_US`, `_ZA`).
4. Faça **Redeploy** do último commit de `main`.
5. Conferir: abrir `https://crm.oboya-horticulture.com`, entrar; quem tem mais de um país vê a tela "Escolha o país", quem tem um entra direto.

## 3. CRM - configurar países (pelo navegador, como super_admin)

0. A migration de reparo já devolve a cada pessoa os países dos clientes que ela podia abrir antes. Ao **cadastrar** uma pessoa nova (Setup > Usuários) ou aprovar um acesso do Casdoor, escolha os países dela no próprio formulário.
1. **Setup > Países**: ajuste ou marque em quais países cada pessoa trabalha e qual é o padrão. Quem logar pela primeira vez (Casdoor) e não tiver país vê "sem acesso" até isso ser feito.
2. **Setup > Empresas**: cada empresa deve ter o seu país (as empresas sem país não aparecem para nenhum Atlas).
3. (Opcional) **Setup > Etapas do pipeline**, com o país ativo no topo: botão "Criar o funil de XX" para um funil próprio do país. Sem isso o país usa o funil compartilhado.

## 4. Atlas (servidor Linux, host lenovoe14, `/opt/docker/oboyaatlas`)

1. Copiar para o servidor o binário novo: `dist/amd64/linux/oboya-atlas` (gerado com `build.bat`; versão 2026.12.16-*), no mesmo lugar do anterior.
2. No servidor: `cd /opt/docker/oboyaatlas && ./docker-update.sh`
3. Conferir: `docker compose ps` mostra o container "running"; no Atlas, ao enviar uma empresa para o CRM aparece o seletor de etapa do funil.
4. O Atlas é um site só para os três países: no `config.toml`, seção `[crm]`, precisa de `enabled = true`, `base_url = "https://crm.oboya-horticulture.com"`, `secret` (o do país principal) e, para os países com segredo próprio no CRM, `secrets = { US = "...", ZA = "..." }` (o valor de `ATLAS_INTEGRATION_SECRET_<PAÍS>` da Vercel). Sem segredo para um país, o CRM responde 401 para ele.

## 5. Teste final (5 minutos)

1. No CRM, com um usuário só do Brasil: não vê contas dos EUA.
2. No Atlas dos EUA: enviar uma empresa para o CRM escolhendo a etapa; abrir o link recebido (deve abrir em `crm.oboya-horticulture.com/accounts/...`).
3. No CRM, mudar para o país US (seletor no topo): a conta aparece na etapa escolhida.

## 6. Segurança - trocar segredos que foram expostos

Casdoor `client_secret`, o segredo do Atlas/CRM de cada país e a senha de administrador "admin" do Atlas local.

## Se algo der errado

- **CRM sem dados / "sem acesso"**: o usuário não tem país em Setup > Países.
- **Atlas diz "no_owner"**: o e-mail do vendedor não é um usuário ativo do CRM **naquele país**.
- **Voltar o Atlas**: guarde o binário anterior antes de substituir e rode `./docker-update.sh` de novo com ele.
- **Voltar o CRM**: na Vercel, promova o deploy anterior (a migration de países não precisa ser desfeita; o CRM antigo ignora as colunas novas, mas não vê o muro por país).