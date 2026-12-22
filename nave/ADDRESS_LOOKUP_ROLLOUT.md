# Busca de endereços da NAVE

Branch de preparação, sem publicar, alterar o WhatsApp oficial ou chamar motorista.

- A flag de servidor NAVE_GOOGLE_LIVE_LOOKUP só pode ser ligada após a migração
  SQL e após confirmar o projeto/chave do Google (Places API New e Geocoding API).
- A confirmação usa Google quando disponível; a rota existente só recebe
  coordenadas do passageiro ou do catálogo independente. Não transformar
  centro geométrico em endereço exato. Não gravar consulta ou resposta bruta.
- IDs de opções podem ser consultados novamente no Google; endereços e coordenadas
  retornados pelo Google não formam um cache permanente.
- Esta mudança é da busca. O código atual continua sendo cotação; não há
  nesta branch ativação de despacho, cobrança, ou acesso de motorista real.
- O Render hoje publica nave-whatsapp-mvp por commit; não apontar para o ramo
  padrão sem uma migração deliberada. Não ativar a flag antes dos pré-requisitos.
