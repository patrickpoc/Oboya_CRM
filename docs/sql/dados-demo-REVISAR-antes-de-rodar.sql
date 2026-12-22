-- REVISAR ANTES DE RODAR. Nada aqui foi executado.
-- Não está em supabase/migrations de propósito: não deve ser aplicado automaticamente.
-- Rode no SQL Editor do Supabase do CRM, um bloco por vez. Os SELECT são só leitura.
-- Origem: auditoria de 22/12/2026 (itens D1 e D2 de docs/AUDITORIA-CRM-2026-12-22.md).

-- ---------------------------------------------------------------------------
-- D1. Usuários de demonstração que recebem leads de entrada
-- ---------------------------------------------------------------------------

-- 1) Quem são (esperado: 7 usuários @example.com, 4 com receives_inbound = true)
select id, full_name, email, status, receives_inbound, team_id
from crm_users
where email ilike '%@example.com'
order by full_name;

-- 2) Quantos registros cada um tem (leads, oportunidades abertas, contas)
select u.full_name,
       (select count(*) from crm_leads l where l.owner_id = u.id)                               as leads,
       (select count(*) from crm_opportunities o where o.owner_id = u.id)                       as oportunidades,
       (select count(*) from crm_accounts a where a.owner_id = u.id)                            as contas
from crm_users u
where u.email ilike '%@example.com'
order by u.full_name;

-- 3) PASSO MÍNIMO E SEGURO: tira os demo da roleta de leads de entrada.
--    Não apaga nem desativa ninguém; os registros continuam onde estão.
-- update crm_users
--    set receives_inbound = false
--  where email ilike '%@example.com' and receives_inbound;

-- 4) PASSO MAIOR (decidir antes): desativar os usuários demo.
--    Eles perdem o acesso; os registros deles continuam com o nome deles até serem reatribuídos.
-- update crm_users
--    set status = 'disabled', receives_inbound = false
--  where email ilike '%@example.com';

-- 5) O que fazer com os leads/oportunidades demo (reatribuir, arquivar ou apagar) é decisão do negócio:
--    liste primeiro e decida. Exemplo de listagem dos leads de demo:
select l.id, l.full_name, l.company, l.status, l.created_at, u.full_name as dono
from crm_leads l
join crm_users u on u.id = l.owner_id
where u.email ilike '%@example.com'
order by l.created_at desc;

-- ---------------------------------------------------------------------------
-- D2. Nome de oportunidade com caractere quebrado ("â€" Atlas")
-- ---------------------------------------------------------------------------

-- 1) Confirmar qual registro é (esperado: 1 linha, JUMA-AGRO)
select id, name, account_id, created_at
from crm_opportunities
where name like '%â€%';

-- 2) Corrigir. Troca a sequência quebrada pelo travessão correto, só nesse registro.
-- update crm_opportunities
--    set name = replace(name, 'â€"', '—')
--  where name like 'JUMA-AGRO%â€%';
-- Depois do update, rode o SELECT acima de novo: deve voltar 0 linhas.
