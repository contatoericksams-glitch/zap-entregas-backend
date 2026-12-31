# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu a taxa zero diária. `main` está sendo sincronizada.

## Estado
Programa de taxa zero por dia: 20 vagas, meta de 6 horas online no dia anterior, rodízio entre motoristas aprovados. Taxa normal 15%. A taxa de cada corrida é gravada no aceite. O programa começa ligado e a Central pode desligar.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. Render e banco não foram alterados.

## Testes
Regras de elegibilidade, virada do dia em America/Sao_Paulo, rodízio, empates e programa desligado. A página de campanha mostra a regra sem contador de vagas.

## Próxima ação
Aplicar `20261231200000_zero_fee_daily_slots.sql`. Sem essa migração, o painel de taxa e a gravação da taxa no aceite não funcionam.
