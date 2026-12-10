# Rádio Família V2.1.1 — Sound Lab

Branch experimental, derivada da V2.1 PIN4. Preserva V1.1 e V2.1. Pacote Android independente para testes lado a lado. Servidor permanece o mesmo da V2.1; nenhuma alteração no Render.

Cinco WAVs PCM originais, mono, 44.1 kHz, 16 bits, verificados contra o pacote Sound Lab V1.0 por Git blob SHA. Reprodução local via SoundPool: autorização após grant e inicialização do microfone; fim após soltura; recebimento antes do primeiro frame remoto; ocupado após busy; erro de conexão/microfone com limite de repetição. Captura local durante o sinal de autorização é descartada para evitar retransmissão do efeito. Não é uma revisão completa de estabilidade nem homologação; verificar latência, áudio e erros em aparelhos físicos. Botão físico de volume e nova interface ficam para etapas seguintes.
