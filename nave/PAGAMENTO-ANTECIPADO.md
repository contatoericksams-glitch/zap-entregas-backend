# NAVE — pagamento antecipado obrigatório
A solicitação apresenta duas escolhas: Pix ou cartão à vista. Primeiro é reservada uma Nave disponível; só então o passageiro recebe o link de pagamento hospedado. Assim não se cobra se nenhum motorista aceitar. A confirmação exige a consulta autenticada e creditada do Mercado Pago para a corrida, método, valor e referência corretos.
 
O motorista reservado vê "aguardando pagamento", sem endereço exato de embarque enquanto não houver confirmação. A API e o SQL recusam registrar chegada/início sem a confirmação. Não há opção de dinheiro, Pix avulso, recebimento direto pelo motorista ou confirmação manual de novos pedidos.
 
Reservas sem checkout iniciado expiram em 10 minutos; se uma tentativa já foi iniciada, aguarda-se o estado final do provedor. Resultados confirmadamente expirados/rejeitados/cancelados liberam reservas sem pagamento; resposta ambígua exige revisão da central. Reversões após pagamento bloqueiam partida/início se ainda não iniciados e não fazem reembolso automático. O recibo mantém a regra de conclusão + confirmação + GPS íntegro. Pagamento em cartão é à vista (uma parcela).
 
Esta publicação não habilita despacho comercial nem cobrança real. Configurar e validar webhook, credenciais de produção, Pix, cartão, credenciamento e motorista real antes de ativar NAVE_MP_PAYMENTS/NAVE_COMMERCIAL_DISPATCH.
