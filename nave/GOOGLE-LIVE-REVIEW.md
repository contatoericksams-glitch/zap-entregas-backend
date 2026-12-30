# NAVE: busca Google na cotação e no piloto

Base: deploy confirmado 99e12f92cd1a85cf963b7f40c0323fa34e91cd99 (23/12/2026). A chave Google e as opções de prévia existem no Render. A lista de nomes das variáveis não tinha NAVE_GOOGLE_LIVE_LOOKUP; a cotação regular não entrava no bloco Google. A prévia de IA é separada, por remetente e no prazo, e não entra quando o despacho comercial está habilitado.

- Rua parcial: Places Autocomplete. A seleção guarda somente ID do resultado e aceita o número na mensagem seguinte. Pode ler Place Details novamente, sem guardar endereço extraído do Google no estado.
- Rua e número: Geocoding v3 com viés regional e filtros de país/estado/cidade, tipo/nome da rua e número. Reconhece ROOFTOP/RANGE_INTERPOLATED; GEOMETRIC_CENTER/APPROXIMATE não provam o número. Bairro informado depois recompõe rua/número/cidade do passageiro. Locais públicos passam pelo Places Text Search com viés fixo de cidade, não com o embarque do passageiro.
- A cotação exige coordenadas verificadas pelo catálogo independente ou localização de embarque enviada pelo passageiro. O resultado apenas Google pode ser exibido com atribuição, não usado para inventar rota. Destino não pede pino; pede uma referência conhecida. Os logs contêm provedor/status/tipo de precisão, sem consulta bruta, chave, número residencial, telefone ou coordenadas.
- Sem mudanças no pagamento, motorista, número ou painel. IA comercial não foi ligada; a prévia de contexto continua opcional/isolada.

## Ativação a confirmar, não realizada

1. Confirmar chave de servidor restrita a Places API (New) e Geocoding API, cotas/faturamento, termos de aplicação e privacidade. [Políticas de Geocoding](https://developers.google.com/maps/documentation/geocoding/policies), [Autocomplete](https://developers.google.com/maps/documentation/places/web-service/place-autocomplete), [termos por serviço](https://cloud.google.com/maps-platform/terms/maps-service-terms).
2. As colunas address_attempts, address_options e a RPC agregada nave_record_address_search_failure já são esperadas pelo código. Habilitar NAVE_GOOGLE_LIVE_LOOKUP=true primeiro em ambiente de homologação; saúde googleLiveLookupConfigured confirma configuração, não chamada. Prévia de IA com geocodificação precisa de NAVE_GOOGLE_PREVIEW_GEOCODING=true além das flags existentes.
3. Depois da aprovação, testar cinco endereços autorizados (3 válidos, 2 inexistentes), registrando só evidência de provedor/status e percurso independente. O WhatsApp sugere após envio do texto, não por tecla. Migrar coordenadas/roteamento para Google é um trabalho separado, com revisão de cache, atribuição e uso com mapas de outros provedores.
4. Rodar node --test *.test.js. O webhook assinado usa imitadores de Google, Supabase, Meta e roteador, sem acessar rede ou testar cobrança.
