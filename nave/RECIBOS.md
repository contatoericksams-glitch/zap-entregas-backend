# NAVE — recibo de corrida
A emissão usa uma corrida comercial concluída, registros de GPS coletados no PWA durante o percurso e Pix conciliado pelo operador autorizado. Um recibo por corrida (chave primária); o total não é recalculado pelo GPS. A cotação original é verificada pela fórmula Primeira Classe publicada; se os dados não fecharem, a emissão fica pendente. O PDF contém a trajetória desenhada a partir dos pontos reais, não um mapa-base ou uma rota prevista. Não substitui documento fiscal.
 
## Operação
- Aplicar as duas migrações em ordem: trip_gps e ride_receipts.
- NAVE_COMMERCIAL_TRIP_GPS=true habilita o GPS de primeiro plano (consentimento do motorista, painel aberto). NAVE_RIDE_RECEIPTS=true habilita a entrega do PDF somente quando o despacho comercial estiver autorizado. Não ligar despacho comercial por causa desta alteração.
- A central confere o crédito no extrato bancário e a referência Pix, então registra a conciliação pelo SQL Editor restrito (futuramente interface admin autenticada). Nunca executar com identificador inventado, print de comprovante ou valor estimado:
 
```sql
-- modelo de assinatura, preencher apenas com dados conferidos no banco:
-- select public.nave_reconcile_ride_pix(<uuid real>, <referência Pix real>, <centavos>, <data/hora real>, <operador>);
```
 
- Se o Pix chegar primeiro, a geração ocorre automaticamente ao encerrar a viagem; se chegar depois, ocorre ao reconciliar. A central pode consultar nave_ride_receipts (privado), e chamar nave_generate_ride_receipt(uuid) novamente para obter o estado sem duplicar a emissão. pending_gps nunca significa percurso medido: investigar GPS incompleto, sem inventar medição.
- O worker tenta entregar o PDF por WhatsApp no contato vinculado à corrida, dentro da janela recente de atendimento. O estado accepted significa aceitação da Meta, não leitura do destinatário. Uma resposta HTTP ambígua fica uncertain/attempted sem reenvio automático; o passageiro pode escrever RECIBO para a última corrida concluída. Nenhum link público nem e-mail novo.
- Privacidade: consulta restrita a service_role e central; não expor GPS, identificação de pagamento ou documentos em URL pública. Não coletar GPS fora da viagem. Validar no telefone real, política de retenção e requisitos legais antes de habilitar a operação comercial.
