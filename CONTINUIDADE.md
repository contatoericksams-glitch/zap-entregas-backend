# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-passageiro-acompanhamento-b281`.

## Estado
O app `/passageiro/` acompanha a corrida depois do aceite: mapa, tempo de partida, cartão do motorista e contato pelo WhatsApp da NAVE. O motorista envia a posição enquanto a corrida está aceita, a caminho ou em andamento. A regra de pagamento antecipado para marcar chegada não mudou.

## Testes
Testes locais de distância, estimativa, progresso, avaliação, contato e faixa de status. A folha de acompanhamento foi aberta no navegador em tela de celular. Render e banco de produção não foram alterados.

## Próxima ação
Mesclar e aplicar `20261231210000_passenger_live_tracking.sql`. Para o mapa do Google, ativar Maps JavaScript API e definir `NAVE_GOOGLE_MAPS_JS_KEY`.
