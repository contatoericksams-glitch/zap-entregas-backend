# Confirmação de embarque e destino (WhatsApp)
Mudança de homologação, sem destino comercial, cobranças ou alterações de número. O pino nativo do WhatsApp sai como uma mensagem; Confirmar/Corrigir saem na seguinte. Se a entrega de localização falhar, o bot devolve link do pino. Se o menu interativo falhar, os comandos de texto incluem o código daquele pino. Não aceitar confirmação de uma sugestão antiga.
Antes de subir um serviço isolado, aplicar `nave/migrations/confirmacao-pinos-piloto.sql` na base de testes especificamente autorizada. Sem as colunas novas o código não deve ser ligado. Use número e webhook de homologação próprios. Não apontar o webhook que está em uso para este branch. Reiniciar uma conversa que já estava exibindo cotação antiga; seus pontos não contam como confirmados.
Por padrão, endereço digitado sem cidade pede esclarecimento; endereço completo só é resolvido se houver um geocodificador Nominatim compatível e privado configurado em `NAVE_PILOT_PRIVATE_GEOCODER_URL` (endpoint HTTPS de busca). Rejeita cidade, rua e número divergentes ou candidatos múltiplos. Sem serviço privado, o usuário confirma pelo pino. Não enviar endereços privados para serviços públicos. Use apenas pontos públicos sem dados pessoais no teste de roteamento. Este branch não é uma validação definitiva de área operacional.
A tarifa é calculada apenas depois da confirmação dos dois pontos. Rotas acima de 35 km são bloqueadas neste piloto; o limite não é uma regra comercial. A tabela de fórmulas não foi mudada. Testar novamente saída para rota de 45,1 km e uma rota curta com dois pontos públicos.
Teste local: `node --test nave/point-confirmation.test.js`. O teste usa banco e cálculo simulados; não fala com a Meta, Supabase ou motores de mapas.

## Proteções obrigatórias deste branch
Configure somente em um laboratório. Antes de inserir credenciais, confira no painel que o projeto Supabase é dedicado ao teste e não coincide com nenhum banco em uso. A checagem do host no código não substitui essa conferência.
- `NAVE_LAB_WABA_ID`: conta de mensagens de teste que contém apenas o telefone de teste.
- `NAVE_LAB_PHONE_ID`: ID do número de teste, deve coincidir com `META_PHONE_NUMBER_ID`.
- `NAVE_LAB_RECIPIENT`: único telefone de teste autorizado, com código de país, só dígitos.
- `NAVE_LAB_SUPABASE_REF`: referência do projeto de homologação; o host HTTPS deve coincidir com `SUPABASE_URL`.

Sem essas configurações e as credenciais isoladas, o webhook recusa a conexão. Não coloque token, telefone do participante ou segredo em arquivo, commit ou chat. Use as variáveis protegidas do laboratório. O recebimento é filtrado antes da primeira escrita no banco; o envio também é restrito ao participante autorizado. O teste não pode registrar passageiros nem disparar ofertas de motoristas reais.
No Meta, nunca altere o callback padrão de um app compartilhado. Só conecte uma alternativa específica da conta de teste depois de confirmar que ela não contém o número atual. Verifique com uma nova mensagem na qual o laboratório mostre os dois pinos, os botões e a tarifa estimada somente após ambas as confirmações.
