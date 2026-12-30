# Despacho WhatsApp com endereço Google

A cotação pelo WhatsApp e pelo app do passageiro já usa Google Maps em Toledo. Antes desta correção, uma cotação com Place ID nunca virava pedido: o fluxo marcava a corrida como somente teste e o banco exigia latitude e longitude.

## O que mudou

- Cotação WhatsApp confirmada, com Place ID ou pino próprio, pode oferecer Pix ou cartão quando o despacho, o aceite do motorista e o pagamento estiverem prontos.
- A tarifa continua sendo calculada no servidor. Distância e duração usadas no preço passam a ser gravadas também na cotação Google comercial, porque o recibo confere esses números. Coordenadas do Google continuam fora do banco.
- A função `nave_dispatch_commercial` aceita ponto confirmado por Place ID, sem exigir coordenada do Google.
- Depois do pagamento, o motorista recebe o link do Google Maps também na corrida pedida pelo WhatsApp.

## O que o Eric precisa aplicar

1. Revisar e aplicar `nave/migrations/20261230120000_whatsapp_google_commercial_dispatch.sql` no Supabase da NAVE. Este repositório não aplica migração em produção.
2. Publicar este código no serviço `nave-whatsapp-backend`.
3. Só então ligar, se a operação estiver pronta: `NAVE_COMMERCIAL_DISPATCH=true`, `NAVE_COMMERCIAL_DRIVER_ACCEPTANCE=true`, `NAVE_MP_PAYMENTS=true`, `NAVE_MP_ALLOW_CARD=true`.
4. O pedido pelo app do passageiro continua separado: exige `NAVE_PASSENGER_WEB_COMMERCIAL=true` e a liberação `nave_web_dispatch_release` no banco, hoje desligada.

O serviço antigo em `zap-entregas-backend.onrender.com` ainda responde só com a saudação do `main`. O atendimento real da NAVE está em `nave-whatsapp-backend.onrender.com`.
