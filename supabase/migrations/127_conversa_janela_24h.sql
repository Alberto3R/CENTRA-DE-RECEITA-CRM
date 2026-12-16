-- ============================================================
-- 127_conversa_janela_24h.sql — quando o cliente escreveu por último
--
-- A janela de 24h da Meta abre a cada mensagem do CLIENTE. Até aqui ela
-- só era calculada dentro da conversa aberta (a partir das mensagens
-- carregadas), então a lista não conseguia filtrar "janela aberta".
-- Esta coluna guarda a hora da última mensagem do cliente em cada
-- conversa, mantida por gatilho em messages (vale para todo caminho de
-- entrada: webhook da Meta, Z-API, Instagram), e é preenchida a partir
-- do histórico.
-- Aditiva e compatível: pode ser aplicada antes do deploy.
-- ============================================================

alter table public.conversations
  add column if not exists last_customer_message_at timestamptz;

comment on column public.conversations.last_customer_message_at is
  'Hora da última mensagem do cliente (sender_type=customer). A janela de 24h da Meta está aberta enquanto now() - isto < 24h.';

create or replace function public.conversations_touch_last_customer_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.sender_type = 'customer' then
    update public.conversations
       set last_customer_message_at = new.created_at
     where id = new.conversation_id
       and (last_customer_message_at is null
            or last_customer_message_at < new.created_at);
  end if;
  return new;
end;
$$;

drop trigger if exists messages_touch_last_customer_message on public.messages;
create trigger messages_touch_last_customer_message
  after insert on public.messages
  for each row
  execute function public.conversations_touch_last_customer_message();

-- Histórico. O gatilho de updated_at fica desligado só durante a carga,
-- para não marcar todas as conversas como alteradas agora.
alter table public.conversations disable trigger set_updated_at;

update public.conversations c
   set last_customer_message_at = m.ultima
  from (
    select conversation_id, max(created_at) as ultima
      from public.messages
     where sender_type = 'customer'
     group by conversation_id
  ) m
 where m.conversation_id = c.id
   and (c.last_customer_message_at is distinct from m.ultima);

alter table public.conversations enable trigger set_updated_at;

create index if not exists idx_conversations_last_customer_message
  on public.conversations (account_id, last_customer_message_at desc);

revoke all on function public.conversations_touch_last_customer_message() from public, anon, authenticated;
