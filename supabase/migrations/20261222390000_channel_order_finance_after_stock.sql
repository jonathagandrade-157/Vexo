-- =====================================================================
-- Título do repasse do canal depois da baixa de estoque (JON-222)
-- =====================================================================
-- PDV e pedido externo disputando a última unidade travavam um ao outro
-- (deadlock, 40P01) em cerca de metade das corridas no laboratório:
--
--   PDV:   trava o saldo (product_inventory) → numera o título financeiro
--          (finance_counters do lojista);
--   canal: insere o pedido → o gatilho finance_from_channel_order numera o
--          título → só então tenta baixar o saldo.
--
-- Ordem invertida, ciclo fechado. O estoque nunca ficava errado, mas o
-- pedido externo terminava 'error' (db_40P01) em vez de 'pending' por falta
-- de saldo, e o lojista precisava reprocessar à mão.
--
-- O gatilho passa a ser de restrição adiado para o fim da transação: o
-- título nasce no commit, depois da baixa, e as duas operações travam na
-- mesma ordem (saldo → contador). A função não muda e já é idempotente por
-- (fonte, parcela); os eventos adiados rodam na ordem em que ocorreram.
--
-- Rollback: recriar o gatilho comum como na migration 20261222290000.

drop trigger finance_from_channel_order on public.sales_channel_orders;

create constraint trigger finance_from_channel_order
  after insert or update of vexo_status, paid_amount on public.sales_channel_orders
  deferrable initially deferred
  for each row execute function private.finance_from_channel_order();
