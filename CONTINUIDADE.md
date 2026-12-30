# Continuidade — zap-entregas-backend

Atualização: 2026-12-30. Branch `cursor/nave-pedido-sem-pagamento-b281`.

## Estado
O pedido pelo app do passageiro pode buscar motorista sem liberar cobrança. O pagamento continua desligado. Reserva aceita e não paga expira em 10 minutos e libera o motorista.

## Testes
Checagens locais do portão de pedido e das contas do passageiro. Render e banco de produção não foram alterados.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`. Eric aplica as variáveis e o SQL de liberação.
