package br.com.radiofamilia.ptt;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.media.*;
import android.os.*;
import android.util.Log;
import org.json.*;
import okhttp3.*;
import okio.ByteString;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public class PttService extends Service {
    public interface Listener {
        void onStatus(String status, boolean connected, boolean talking, boolean receiving,
                      int ownId, String ownName, int contactId, String contactName, boolean contactOnline);
    }
    public class LocalBinder extends Binder { public PttService getService() { return PttService.this; } }

    private static final long START_SOUND_DELAY_MS = 220;
    private final IBinder binder = new LocalBinder();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable beginTransmission = this::startRecording;
    private final Set<Listener> listeners = new CopyOnWriteArraySet<>();
    private final ArrayBlockingQueue<byte[]> audio = new ArrayBlockingQueue<>(36);
    private final AtomicBoolean recording = new AtomicBoolean(false);

    private PttSounds sounds;
    private OkHttpClient http;
    private volatile WebSocket socket;
    private AudioRecord mic;
    private AudioTrack track;
    private Thread playThread;
    private volatile boolean playing, talking;
    private boolean connected, receiving, held, stopped = true, contactOnline;
    private String status = "Conectando…", url, key, ownName = "", contactName;
    private int ownId, contactId, desiredContact, retries, lookupRequest, sequence;
    private final Runnable reconnect = this::open;

    @Override public void onCreate() {
        super.onCreate();
        sounds = new PttSounds(this);
        http = new OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS)
                .connectTimeout(15, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build();
        NotificationManager nm = (NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel("radio", "Nextapp", NotificationManager.IMPORTANCE_LOW));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        PendingIntent openApp = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(this, "radio")
                .setContentTitle("Nextapp ativo")
                .setContentText("Abra o rádio para falar.")
                .setContentIntent(openApp)
                .setSmallIcon(R.drawable.ic_radio).setOngoing(true).build();
        startForeground(77, notification);
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return binder; }
    public void addListener(Listener listener) { listeners.add(listener); notifyOne(listener); }
    public void removeListener(Listener listener) { listeners.remove(listener); }

    private void notifyOne(Listener listener) {
        listener.onStatus(status, connected, talking, receiving, ownId, ownName,
                contactId, contactName, contactOnline);
    }

    private void update(String message) {
        status = message;
        for (Listener listener : listeners) notifyOne(listener);
    }

    public void connect(String address, String credential, String name, int savedId) {
        if (!stopped && address.equals(url)) return;
        disconnect();
        url = address;
        key = credential;
        ownName = name;
        ownId = savedId;
        retries = 0;
        stopped = false;
        open();
    }

    private void open() {
        if (stopped) return;
        update("Conectando…");
        try {
            socket = http.newWebSocket(new Request.Builder().url(url).build(), new WebSocketListener() {
                @Override public void onOpen(WebSocket ws, Response response) {
                    handler.post(() -> {
                        if (socket == ws) send("join", "key", key, "name", ownName);
                    });
                }
                @Override public void onMessage(WebSocket ws, String json) {
                    handler.post(() -> { if (socket == ws) handle(json); });
                }
                @Override public void onMessage(WebSocket ws, ByteString data) {
                    handler.post(() -> {
                        if (socket == ws && receiving) {
                            byte[] frame = data.toByteArray();
                            if (!audio.offer(frame)) {
                                audio.poll();
                                audio.offer(frame);
                            }
                        }
                    });
                }
                @Override public void onClosing(WebSocket ws, int code, String reason) { ws.close(1000, null); }
                @Override public void onClosed(WebSocket ws, int code, String reason) {
                    handler.post(() -> { if (socket == ws) connectionEnded(code != 4003); });
                }
                @Override public void onFailure(WebSocket ws, Throwable error, Response response) {
                    handler.post(() -> { if (socket == ws) connectionEnded(true); });
                }
            });
        } catch (IllegalArgumentException error) {
            connectionEnded(false);
        }
    }

    private void handle(String text) {
        try {
            JSONObject message = new JSONObject(text);
            switch (message.optString("type")) {
                case "joined":
                    ownId = message.getInt("id");
                    ownName = message.getString("name");
                    if (!connected) startPlaying();
                    connected = true;
                    retries = 0;
                    if (desiredContact != 0 && contactId == 0) lookup(desiredContact);
                    else update(contactStatus());
                    break;
                case "contact":
                    if (message.has("request") && message.optInt("request") != lookupRequest) break;
                    contactId = message.getInt("id");
                    desiredContact = contactId;
                    contactName = message.optString("name", null);
                    contactOnline = message.optBoolean("online");
                    if (message.optBoolean("missing")) {
                        contactId = desiredContact = 0;
                        contactName = null;
                        update("ID não encontrado");
                    } else if (!talking && !receiving) update(contactStatus());
                    break;
                case "lookup_limited":
                    if (message.optInt("request") == lookupRequest) update("Busca indisponível agora");
                    break;
                case "granted":
                    if (held && message.optInt("sequence") == sequence) {
                        if (sounds.play(R.raw.ptt_start)) handler.postDelayed(beginTransmission, START_SOUND_DELAY_MS);
                        else startRecording();
                    }
                    break;
                case "speaker":
                    if (message.optBoolean("incoming")) {
                        receiving = true;
                        sounds.play(R.raw.ptt_receive);
                        update(message.optString("name") + " está falando");
                    } else {
                        receiving = false;
                        handler.removeCallbacks(beginTransmission);
                        finishTransmission();
                        update(contactStatus());
                    }
                    break;
                case "busy":
                    if (held && message.optInt("sequence") == sequence) {
                        sounds.play(R.raw.ptt_busy);
                        update("Canal ocupado");
                    }
                    break;
                case "unavailable":
                    if (message.optInt("sequence") == sequence) {
                        sounds.play(R.raw.ptt_error);
                        update("Contato indisponível");
                    }
                    break;
            }
        } catch (JSONException error) {
            Log.w("Nextapp", "Mensagem inválida");
        }
    }

    private String contactStatus() {
        if (contactName == null) return "Busque um ID para falar";
        return contactOnline ? "Direto com " + contactName : contactName + " está offline";
    }

    private void connectionEnded(boolean retry) {
        handler.removeCallbacks(beginTransmission);
        socket = null;
        connected = receiving = held = contactOnline = false;
        contactId = 0;
        stopRecording();
        stopPlaying();
        if (retries == 0) sounds.play(R.raw.ptt_error);
        if (retry && !stopped) {
            update("Sem conexão. Reconectando…");
            handler.postDelayed(reconnect, Math.min(20000, 2000L << Math.min(retries++, 4)));
        } else {
            stopped = true;
            update("Não foi possível entrar no rádio");
        }
    }

    private void send(String type, Object... fields) {
        WebSocket ws = socket;
        if (ws == null) return;
        try {
            JSONObject packet = new JSONObject().put("type", type);
            for (int i = 0; i < fields.length; i += 2) packet.put((String) fields[i], fields[i + 1]);
            ws.send(packet.toString());
        } catch (JSONException error) {
            Log.w("Nextapp", "Não foi possível enviar o comando");
        }
    }

    public void lookup(int id) {
        if (!connected || receiving || held || id == ownId) return;
        send("lookup", "id", id, "request", ++lookupRequest);
        contactOnline = false;
        update("Buscando ID…");
    }

    public void rename(String name) {
        if (connected) send("rename", "name", name);
    }

    public void talkDown() {
        if (!connected || !contactOnline || receiving || held) return;
        held = true;
        send("talk", "target", contactId, "sequence", ++sequence);
    }

    public void talkUp() {
        if (!held) return;
        held = false;
        handler.removeCallbacks(beginTransmission);
        finishTransmission();
        send("release");
        if (connected && !receiving) update(contactStatus());
    }

    private synchronized void startRecording() {
        if(!connected || !held || recording.get() ||
                checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
            send("release"); return;
        }
        try {
            int min=AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            // Captura normal do microfone: não coloca o áudio no perfil de chamada telefônica.
            mic=new AudioRecord(MediaRecorder.AudioSource.MIC,16000,
                    AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,Math.max(min,4096));
            if(mic.getState()!=AudioRecord.STATE_INITIALIZED) {
                mic.release(); mic=null; update("Microfone indisponível"); send("release"); return;
            }
            mic.startRecording();
            recording.set(true); talking=true; update("Transmitindo...");
            AudioRecord input=mic;
            Thread recordThread = new Thread(() -> {
                byte[] frame=new byte[640];
                while(recording.get()) {
                    int n;
                    try { n=input.read(frame,0,frame.length); }
                    catch(Exception e) { break; }
                    WebSocket ws=socket;
                    if(n>0 && recording.get() && ws!=null)
                        ws.send(ByteString.of(Arrays.copyOf(frame,n)));
                }
            },"radio-microfone");
            recordThread.start();
        } catch(Exception e) {
            recording.set(false); talking=false; update("Erro ao iniciar microfone");
            send("release");
        }
    }
    private synchronized void finishTransmission() {
        boolean wasRecording = recording.get();
        stopRecording();
        if (wasRecording) sounds.play(R.raw.ptt_end);
    }

    private synchronized void stopRecording() {
        recording.set(false); talking=false;
        AudioRecord old=mic; mic=null;
        if(old!=null) {
            try { old.stop(); } catch(Exception ignored) {}
            try { old.release(); } catch(Exception ignored) {}
        }
    }
    private synchronized void startPlaying() {
        stopPlaying();
        try {
            int min=AudioTrack.getMinBufferSize(16000,AudioFormat.CHANNEL_OUT_MONO,AudioFormat.ENCODING_PCM_16BIT);
            track=new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                    // Uso MEDIA envia a voz para o alto-falante externo do celular, não para o auricular de chamada.
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(16000)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(Math.max(min,8192))
                .setTransferMode(AudioTrack.MODE_STREAM).build();
            // Prefere explicitamente o alto-falante principal, mesmo em aparelhos com rota
            // de voz configurada para o auricular. Se o aparelho não aceitar a preferência,
            // USAGE_MEDIA mantém a rota normal de mídia como alternativa.
            AudioManager manager=(AudioManager)getSystemService(AUDIO_SERVICE);
            if(manager!=null) {
                for(AudioDeviceInfo output: manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    if(output.getType()==AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                        if(!track.setPreferredDevice(output))
                            Log.w("RadioFamilia","Sistema não aceitou a rota preferida de alto-falante");
                        break;
                    }
                }
            }
            track.play();
            playing=true;
            AudioTrack output=track;
            playThread=new Thread(() -> {
                while(playing) {
                    try {
                        byte[] frame=audio.poll(200,TimeUnit.MILLISECONDS);
                        if(frame!=null && playing) output.write(frame,0,frame.length);
                    } catch(InterruptedException e) { break; }
                    catch(Exception e) { break; }
                }
            },"radio-recepcao");
            playThread.start();
        } catch(Exception e) { update("Falha no alto-falante"); }
    }
    private synchronized void stopPlaying() {
        playing=false; audio.clear();
        if(playThread!=null) playThread.interrupt();
        playThread=null;
        AudioTrack old=track; track=null;
        if(old!=null) {
            try { old.pause(); } catch(Exception ignored) {}
            try { old.flush(); } catch(Exception ignored) {}
            try { old.release(); } catch(Exception ignored) {}
        }
    }
    private void disconnect() {
        stopped = true;
        handler.removeCallbacks(reconnect);
        handler.removeCallbacks(beginTransmission);
        held = connected = receiving = contactOnline = false;
        contactId = desiredContact = 0;
        contactName = null;
        stopRecording();
        stopPlaying();
        WebSocket previous = socket;
        socket = null;
        if (previous != null) previous.close(1000, "Saindo");
    }

    @Override public void onDestroy() {
        disconnect();
        sounds.release();
        http.dispatcher().executorService().shutdown();
        http.connectionPool().evictAll();
        super.onDestroy();
    }
}
