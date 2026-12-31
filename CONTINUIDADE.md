# Continuidade — zap-entregas-backend

<<<<<<< HEAD
Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu a taxa zero diária. `main` está sendo sincronizada.
=======
Atualização: 2026-12-31. Branch `cursor/nave-passageiro-acompanhamento-b281`.
>>>>>>> origin/nave-whatsapp-mvp

## Estado
O app `/passageiro/` acompanha a corrida depois do aceite: mapa, tempo de partida, cartão do motorista e contato pelo WhatsApp da NAVE. O motorista envia a posição enquanto a corrida está aceita, a caminho ou em andamento. A regra de pagamento antecipado para marcar chegada não mudou.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. Render e banco não foram alterados.

## Testes
<<<<<<< HEAD
Regras de elegibilidade, virada do dia em America/Sao_Paulo, rodízio, empates e programa desligado. A página de campanha mostra a regra sem contador de vagas.

## Próxima ação
Aplicar `20261231200000_zero_fee_daily_slots.sql`. Sem essa migração, o painel de taxa e a gravação da taxa no aceite não funcionam.
=======
Testes locais de distância, estimativa, progresso, avaliação, contato e faixa de status. A folha de acompanhamento foi aberta no navegador em tela de celular. Render e banco de produção não foram alterados.

## Próxima ação
Mesclar e aplicar `20261231210000_passenger_live_tracking.sql`. Para o mapa do Google, ativar Maps JavaScript API e definir `NAVE_GOOGLE_MAPS_JS_KEY`.
>>>>>>> origin/nave-whatsapp-mvp
