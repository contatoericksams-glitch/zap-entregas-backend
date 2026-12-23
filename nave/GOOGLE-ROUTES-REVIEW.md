# NAVE — Google Routes, revisão de arquitetura (não ativar)

Este adapter é preparado para destinos novos que só o Google conhece. Não está ligado ao fluxo comercial, pois o RPC vigente nave_dispatch_commercial rejeita pickup_lat e destination_lat nulos. Confirmado no esquema: ambos são anuláveis, mas a função exige valores. Forçar coordenadas de origem Google para o OSRM não é a solução.

## Contrato e integração pendente

1. Guardar os identificadores Google place IDs de embarque e destino em novos campos próprios de nave_wa_ride_requests; IDs não substituem o endereço escrito informado pelo passageiro. Candidato somente de município atendido, número e rua validados, ROOFTOP ou RANGE_INTERPOLATED; resultado só de rua precisa de complemento. O aceite por cartão deve vincular o hash ao ID do local e à revisão, sem coordenadas inventadas. Um embarque via GPS do passageiro pode ser latitude/longitude com proveniência própria.
2. Para qualquer trecho Google-only, calcular via createGoogleRouteClient com os dois pontos confirmados. Não usar OSRM, dados Google nem polyline num mapa não-Google. Cotação exibida com Fonte: Google Maps. O adapter usa TRAFFIC_UNAWARE, retorna distância e duração; não gera tarifa nem grava dados. O servidor atual calcula a regra Primeira Classe. Incluir confirmação separada antes de qualquer oferta.
3. Adaptar RPC commercial para aceitar place ID validado por confirmação específica quando faltarem coordenadas independentes; manter todas as verificações de motorista/veículo, disponibilidade, cobrança e assinatura. Não substituir por coordenadas dummy. Registrar somente fatos próprios do negócio: preço aceito, estado, horário, endereço digitado pelo passageiro e IDs. Não persistir endereço retornado pelo Google ou distance/duration sem revisão de licenciamento/retenção. Consultar Details/Routes novamente quando necessário em contexto de Google.
4. Motorista usa googleNavigationLink com destino_place_id em Google Maps. GPS real do motorista pertence a fluxo separado; não misturar dados da plataforma em mapa de terceiros. Aviso e histórico deverão distinguir fonte. Confirmar política de retenção, privacidade, atribuição e formato de recibos antes de ativar.

## Configuração — nenhuma API paga adicional habilitada

- Na homologação, habilitar Routes API no projeto Google, criar/restringir chave de servidor a Routes API; guardar em NAVE_GOOGLE_ROUTES_API_KEY, definir teto e quotas do Google.
- NAVE_GOOGLE_ROUTES_LOOKUP=true apenas depois da integração de confirmação/RPC/PWA acima. O adapter retorna null enquanto desligado. Não ativar esta flag por si só; ela ainda não é consumida pelo fluxo ao vivo.
- Places e Geocoding mantêm suas permissões separadas. Não exibir nem registrar chaves.
- Preço publicado para Compute Routes Essentials: 10.000 usos/mês sem cobrança do SKU e depois US$5 por mil no primeiro escalão (consumo efetivo e elegibilidade dependem da conta); Places e Geocoding são outros SKUs. Confirmar configuração e faturamento. Fonte: https://developers.google.com/maps/billing-and-pricing/pricing
- API: https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes
- Política: https://developers.google.com/maps/documentation/routes/policies e https://cloud.google.com/maps-platform/terms/maps-service-terms (6.2 e Places/Routes: uso sem mapa permitido; conteúdo com mapa não-Google proibido e cache restrito; Place IDs são exceção).

Validação sem rede: dez verificações sintéticas do adapter, incluindo configuração desativada, parâmetros/field mask, conversão de duração, distância, rejeição de coordenadas Google e links por Place ID. Sem teste real, pagamento, oferta ou mudança na produção.
