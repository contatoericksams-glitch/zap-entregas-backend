const endpoint = 'wss://nextapp-homologacao.onrender.com/radio';
const get = id => document.getElementById(id);
const talk = get('ptt');
const status = get('status');
const toneNames = ['start', 'end', 'receive', 'busy', 'error'];
let socket, context, microphone, recorder, installPrompt;
let id, target, request = 0, sequence = 0, playAt = 0;
let held = false, transmitting = false, receiving = false, joined = false;
let tones = {};
let key = localStorage.getItem('nextapp-web-key');
if (!key) {
  key = Array.from(crypto.getRandomValues(new Uint8Array(32)), value =>
    value.toString(16).padStart(2, '0')).join('');
  localStorage.setItem('nextapp-web-key', key);
}
const tell = message => { status.textContent = message; };
function send(type, fields = {}) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type, ...fields}));
}
function update() {
  talk.disabled = !joined || !context || !target?.online || receiving;
  talk.dataset.mode = transmitting ? 'talking' : receiving ? 'receiving' : '';
  talk.querySelector('span').textContent = transmitting ? 'Transmitindo' : receiving ? 'Recebendo' : 'Segure para falar';
  get('find').disabled = !joined || receiving || held;
}
function play(buffer, when = context.currentTime) {
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start(when);
}
function tone(name) {
  const clip = tones[name];
  if (!clip || context?.state !== 'running') return 0;
  play(clip);
  return clip.duration;
}
function playback(packet) {
  if (!receiving || context?.state !== 'running' || packet.byteLength % 2) return;
  const view = new DataView(packet);
  const buffer = context.createBuffer(1, packet.byteLength / 2, 16000);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  playAt = Math.max(playAt, context.currentTime + 0.025);
  play(buffer, playAt);
  playAt += buffer.duration;
}
function select(contact) {
  target = contact.missing ? null : contact;
  const card = get('contact');
  card.hidden = !target;
  card.textContent = target ? ((target.online ? '● ' : '○ ') + target.name + ' · ID ' + target.id +
    (target.online ? ' · Online' : ' · Offline')) : '';
  card.classList.toggle('online', Boolean(target?.online));
  if (!receiving && !held) tell(target ? 'Direto com ' + target.name : 'ID não encontrado');
}
function release() {
  if (!held && !transmitting) return;
  if (transmitting) tone('end');
  held = transmitting = false;
  microphone?.getAudioTracks().forEach(track => { track.enabled = false; });
  send('release');
  update();
}
function connect() {
  socket = new WebSocket(endpoint);
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => send('join', {key, name:'Nextapp Web'});
  socket.onclose = event => {
    finishAccount('Conexão interrompida. Tente novamente.');
    release();
    joined = receiving = false;
    target = null;
    get('contact').hidden = true;
    update();
    if (event.code === 4003) tell('Sessão encerrada. Feche outras abas do Nextapp e recarregue.');
    else {
      tell('Reconectando…');
      setTimeout(connect, 2500);
    }
  };
  socket.onmessage = async ({data}) => {
    if (data instanceof ArrayBuffer) return playback(data);
    const message = JSON.parse(data);
    switch (message.type) {
      case 'account':
        receiveAccount(message);
        break;
      case 'joined':
        if (id !== message.id) {
          target = null;
          get('contact').hidden = true;
        }
        id = message.id;
        joined = true;
        get('id').textContent = id;
        get('share').disabled = false;
        tell(context ? 'Busque um ID para falar' : 'Ative o áudio para ouvir e falar');
        break;
      case 'contact':
        if (!message.request || message.request === request) select(message);
        break;
      case 'lookup_limited':
        tell('Busca indisponível agora');
        break;
      case 'speaker':
        receiving = Boolean(message.incoming);
        if (receiving) {
          const duration = tone('receive');
          playAt = context ? context.currentTime + duration : 0;
          tell(context ? message.name + ' está falando' : 'Ative o áudio para ouvir');
        } else {
          release();
          if (target) tell('Direto com ' + target.name);
        }
        break;
      case 'granted': {
        if (!held || sequence !== message.sequence) break;
        const duration = tone('start');
        const current = sequence;
        if (duration) await new Promise(resolve => setTimeout(resolve, duration * 1000 + 30));
        if (!held || sequence !== current) break;
        microphone.getAudioTracks().forEach(track => { track.enabled = true; });
        transmitting = true;
        tell('Transmitindo');
        break;
      }
      case 'busy':
      case 'unavailable':
        if (message.sequence !== sequence) break;
        release();
        tone(message.type === 'busy' ? 'busy' : 'error');
        tell(message.type === 'busy' ? 'Canal ocupado' : 'Contato indisponível');
        break;
    }
    update();
  };
}
get('audio').onclick = async () => {
  const button = get('audio');
  button.disabled = true;
  let pending;
  let stream;
  try {
    pending = new AudioContext();
    await pending.resume();
    await pending.audioWorklet.addModule('./capture.js');
    stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1, echoCancellation:true}});
    stream.getAudioTracks().forEach(track => { track.enabled = false; });
    recorder = new AudioWorkletNode(pending, 'capture', {numberOfOutputs:0});
    pending.createMediaStreamSource(stream).connect(recorder);
    recorder.port.onmessage = ({data}) => {
      if (transmitting && socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 32768) socket.send(data);
    };
    context = pending;
    microphone = stream;
    button.hidden = true;
    tell(target ? 'Direto com ' + target.name : 'Busque um ID para falar');
    update();
    await Promise.allSettled(toneNames.map(async name => {
      const response = await fetch('./ptt_' + name + '.wav');
      if (response.ok) tones[name] = await context.decodeAudioData(await response.arrayBuffer());
    }));
  } catch {
    stream?.getTracks().forEach(track => track.stop());
    await pending?.close();
    tell('Libere o microfone no navegador e tente de novo');
  } finally {
    button.disabled = false;
  }
};
get('search').onsubmit = event => {
  event.preventDefault();
  const value = Number(get('target').value);
  if (value === id) return tell('Esse é o seu ID');
  if (!joined || held || receiving) return;
  target = null;
  get('contact').hidden = true;
  send('lookup', {id:value, request:++request});
  tell('Buscando ID…');
  update();
};
get('share').onclick = async () => {
  const text = 'Meu ID no Nextapp é ' + id + '. ' + location.href;
  try {
    if (navigator.share) await navigator.share({text});
    else {
      await navigator.clipboard.writeText(text);
      tell('ID copiado');
    }
  } catch (error) {
    if (error.name !== 'AbortError') tell('Seu ID é ' + id);
  }
};
function press() {
  if (talk.disabled || held) return;
  if (context.state !== 'running') {
    context.resume();
    return tell('Áudio reativado. Segure novamente para falar.');
  }
  held = true;
  send('talk', {target:target.id, sequence:++sequence});
  update();
}
talk.onpointerdown = event => {
  if (event.button !== 0) return;
  talk.setPointerCapture(event.pointerId);
  press();
};
talk.onpointerup = talk.onpointercancel = talk.onlostpointercapture = release;
talk.oncontextmenu = event => event.preventDefault();
talk.onkeydown = event => {
  if (event.code !== 'Space' && event.code !== 'Enter') return;
  event.preventDefault();
  if (!event.repeat) press();
};
talk.onkeyup = event => {
  if (event.code === 'Space' || event.code === 'Enter') release();
};
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
const installButton = get('install');
const installHelp = get('install-help');
const standalone = matchMedia('(display-mode: standalone)');
function updateInstallButton() {
  installButton.hidden = standalone.matches || navigator.standalone === true;
}
updateInstallButton();
standalone.addEventListener('change', updateInstallButton);
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  installButton.hidden = true;
});
installButton.onclick = async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    try {
      await prompt.prompt();
      return;
    } catch {
      // Some browser contexts reject the native install prompt.
    }
  }
  installHelp.showModal();
};
const accountDialog = get('account-dialog');
const accountForm = get('account-form');
const accountAction = get('account-action');
const accountSubmit = get('account-submit');
let accountTimer;

function finishAccount(message) {
  if (!accountTimer) return;
  clearTimeout(accountTimer);
  accountTimer = undefined;
  accountSubmit.disabled = accountAction.disabled = false;
  get('account-status').textContent = message;
}

function receiveAccount({ action, ok, error }) {
  const success = {
    login: 'Sessão iniciada.',
    register: 'Se o cadastro estiver disponível, o código será enviado ao e-mail informado.',
    recover: 'Se houver uma conta com esse e-mail, o código será enviado.',
    verify: 'E-mail confirmado. Você já pode entrar com seu NEXT ID.',
    reset: 'Senha atualizada. Entre com seu NEXT ID.'
  };
  const failure = {
    login: 'Confira o NEXT ID e a senha.',
    register: 'Confira o e-mail e use uma senha de pelo menos 12 caracteres.',
    recover: 'Confira o endereço de e-mail.',
    verify: 'Código inválido ou expirado.',
    reset: 'Confira o código e use uma senha de pelo menos 12 caracteres.'
  };
  finishAccount(ok ? success[action] : ({
    unavailable: 'Cadastro e recuperação estão indisponíveis agora.',
    rate_limit: 'Aguarde um minuto e tente novamente.'
  }[error] || failure[action]));
}

accountAction.onchange = () => {
  for (const label of accountForm.querySelectorAll('[data-actions]')) {
    label.hidden = !label.dataset.actions.split(' ').includes(accountAction.value);
    label.querySelector('input').disabled = label.hidden;
  }
  accountForm.elements.password.autocomplete =
    accountAction.value === 'login' ? 'current-password' : 'new-password';
  get('account-status').textContent = '';
};
get('open-account').onclick = () => accountDialog.showModal();
accountForm.onsubmit = event => {
  event.preventDefault();
  if (accountTimer) return;
  if (!joined || held || receiving || socket.readyState !== WebSocket.OPEN) {
    get('account-status').textContent = 'Aguarde o rádio ficar disponível.';
    return;
  }
  const data = Object.fromEntries(new FormData(accountForm));
  if (data.id) data.id = Number(data.id);
  accountForm.elements.password.value = '';
  accountForm.elements.token.value = '';
  get('account-status').textContent = 'Aguarde…';
  accountSubmit.disabled = accountAction.disabled = true;
  accountTimer = setTimeout(() => finishAccount('Sem resposta do servidor. Tente novamente.'), 15000);
  send('account', data);
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.warn);
connect();
