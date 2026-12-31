# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu o acompanhamento do passageiro. `main` está sendo sincronizada.

## Estado
O app `/passageiro/` acompanha a corrida depois do aceite: mapa, tempo de partida, cartão do motorista e contato pelo WhatsApp da NAVE. O motorista envia a posição enquanto a corrida está aceita, a caminho ou em andamento. A regra de pagamento antecipado para marcar chegada não mudou.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. Render e banco não foram alterados.

## Testes
Testes locais de distância, estimativa, progresso, avaliação, contato e faixa de status. A folha de acompanhamento foi aberta no navegador em tela de celular.

## Próxima ação
Aplicar `20261231210000_passenger_live_tracking.sql`. Para o mapa do Google, ativar Maps JavaScript API e definir `NAVE_GOOGLE_MAPS_JS_KEY`.
