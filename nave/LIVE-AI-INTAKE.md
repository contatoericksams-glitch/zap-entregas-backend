# Entrada natural por IA em cotação NAVE — revisão isolada

A IA interpreta uma frase real do passageiro, com Responses API / GPT-6 Luna e saída estruturada. Só recebe etapa e forma gramatical da frase (palavras públicas fixas e marcadores X/NUM). Não recebe palavras de endereço privadas, números, identificadores, telefone, chave no prompt, histórico ou dados de negócio. Retorna papel provável e índices inclusivos em uma faixa contígua no texto que continua local. A máquina determinística exige direção explícita, valida sintaxe do endereço e não deixa a IA confirmar, definir preço, pagamento, motorista, coordenadas ou despacho. Endereços continuam no Google/catalogo local. Saudações levam a pergunta única de embarque, sem exigir COTAR. Quando a API falha, limite é alcançado, ou a interpretação não é inequívoca, aplica-se o fluxo local.

Antes de habilitar, revisar/aplicar migration isolada do contador diário e validar RPC com service_role. O contador atômico guarda somente data BRT e chamadas reservadas; não guarda contato, texto nem dados pessoais, e sobrevive a restart. Nenhuma chamada de IA ocorre quando RPC está ausente, falha ou nega reserva. Limite por conversa em memória (padrão 6 por 30 min, entre 1 e 12); teto global diário persistente e teto de orçamento por estimativa (reserva conservadora US$0,001/chamada). Não é limite monetário exato da fatura; configurar também limite rígido da chave/conta, alertas, e validar uso antes de ativar.

Flags, não configuradas: NAVE_LIVE_AI_INTAKE=true; OPENAI_API_KEY server-only;
NAVE_LIVE_AI_MAX_CALLS_PER_CONVERSATION (padrão 6);
NAVE_LIVE_AI_MAX_CALLS_PER_DAY (padrão 300, máximo 5000);
NAVE_LIVE_AI_MAX_DAILY_USD (padrão 0.30, máximo 5);
timeout 2s para modelo, 96 tokens de saída, sem repetição automática.
Saúde liveAiIntakeConfigured apenas indica configuração, não comprova autorização da RPC nem execução da API.

Validação local: 50 testes da suíte completa, mais integração direta do fluxo mostrando linguagem menos rígida converte a intenção em destino escrito, conserva a cotação pendente e não permite confirmação sem ponto. Nenhuma API paga, corrida, mensagem real ou DB foram alterados. O teste de contador persistente usou reserva simulada compartilhada; SQL real ainda exige homologação. Ainda necessária aprovação de deployment, migration e teto da chave antes de ligar.
